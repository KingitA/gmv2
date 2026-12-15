import type { AppMovil } from "@gm/contrato"
import { Auth } from "./auth/auth"
import { abrirDb, kvGet, kvSet, type Db } from "./db/idb"
import { uuidv4 } from "./emitter"
import { Api } from "./net/api"
import { crearAlmacenSeguro } from "./platform/almacen-seguro"
import { alCambiarPrimerPlano } from "./platform/ciclo-vida"
import { plataformaActualizacion } from "./platform/archivos"
import { Actualizador } from "./actualizacion/actualizador"
import { RegistroAlarma } from "./platform/alarma"
import { crearConectividad, type Conectividad } from "./platform/conectividad"
import { Outbox, type ContextoOutbox } from "./sync/outbox"
import { Reloj } from "./sync/reloj"
import { Replica } from "./sync/replica"
import { Sincronizador, type DefDataset } from "./sync/sincronizador"

export interface ConfigApp {
  app: AppMovil
  /** URL del ERP (VITE_API_BASE). Ej: https://gmv2.vercel.app */
  apiBase: string
  /** versionName del APK (lo inyecta el build) */
  version: string
  /** versionCode del APK (lo inyecta el build): con él se ofrece la actualización */
  versionCode?: number
  datasets: DefDataset[]
  /**
   * true (default): los datasets dependen del usuario ⇒ al ingresar otro usuario se
   * limpia la réplica del anterior. false: todos ven lo mismo (depósito) ⇒ el cambio
   * de turno no re-descarga nada.
   */
  replicaPorUsuario?: boolean
  /** Reglas de la cola propias de la app (Outbox O12 y O14) */
  cola?: Pick<ContextoOutbox, "grupoDe" | "protegida" | "verificar">
  /** Se ejecuta antes de la primera pantalla y del primer envío (p. ej. recuperar la segunda copia). No debe tirar. */
  alArmar?: (rt: Runtime) => Promise<void>
}

export interface Runtime {
  config: ConfigApp
  db: Db
  deviceId: string
  api: Api
  auth: Auth
  replica: Replica
  outbox: Outbox
  sync: Sincronizador
  reloj: Reloj
  red: Conectividad
  /** Actualización de la app con un botón (franja del inicio) */
  actualizacion: Actualizador
  /** Hacer sonar un equipo perdido: token de Firebase + permiso de avisos */
  alarma: RegistroAlarma
  /** Cierra sesión. Falla si hay operaciones sin enviar (nunca se pierden datos). */
  salir(): Promise<void>
  /**
   * Cambio de turno en un equipo compartido: vuelve al login SIEMPRE. Si el que se
   * va tiene operaciones sin enviar, su sesión queda aparcada y el outbox las
   * termina de enviar con ella (Auth.aparcar); si no, es un logout normal.
   */
  cambiarUsuario(): Promise<void>
}

/** Forma de `resultado.replica` que devuelven los handlers del outbox (parche de réplica). */
interface ParcheReplica {
  dataset: string
  upserts?: Array<{ id: string; [k: string]: unknown }>
  deletes?: string[]
}

/**
 * La base del equipo. Si no se puede abrir (archivo dañado), la app arranca con una base nueva
 * AL LADO y sigue con ella: la original no se borra. Si el sistema la cierra por su cuenta, se
 * vuelve a abrir la app (una vez por minuto como máximo: nunca queda recargando).
 */
export async function abrirBaseDeLaApp(app: string): Promise<Db> {
  const clave = `gm.${app}.base`
  const ls = (globalThis as { localStorage?: Storage }).localStorage
  const nombre = ls?.getItem(clave) || `gm-${app}`
  const alTerminar = () => {
    const ult = Number(ls?.getItem(`${clave}.recarga`)) || 0
    if (Date.now() - ult < 60_000) return
    ls?.setItem(`${clave}.recarga`, String(Date.now()))
    globalThis.location?.reload()
  }
  for (let i = 0; ; i++) {
    try {
      return await abrirDb(nombre, { alTerminar })
    } catch (e) {
      console.error("[base] no abre", nombre, e)
      if (i >= 2) break
      await new Promise((ok) => setTimeout(ok, 300 * (i + 1)))
    }
  }
  const otra = `gm-${app}-${Date.now().toString(36)}`
  const db = await abrirDb(otra, { alTerminar })
  ls?.setItem(clave, otra)
  return db
}

/**
 * Arma el runtime de una app. Todo lo que necesita la UI para arrancar SIN RED
 * sale de IndexedDB y del almacén seguro: esta función no hace ningún request.
 */
export async function crearRuntime(config: ConfigApp): Promise<Runtime> {
  const db = await abrirBaseDeLaApp(config.app)
  let deviceId = await kvGet<string>(db, "deviceId")
  if (!deviceId) {
    deviceId = uuidv4()
    await kvSet(db, "deviceId", deviceId)
  }
  const red = await crearConectividad()
  const reloj = new Reloj(db)
  await reloj.cargar()

  const api = new Api({ base: config.apiBase.replace(/\/+$/, ""), deviceId, appVersion: config.version, appVersionCode: config.versionCode })
  const auth = new Auth(api, crearAlmacenSeguro(`gm.${config.app}`), config.app)
  const replica = new Replica(db, api)
  const outbox = new Outbox(
    db,
    api,
    {
      app: config.app,
      deviceId,
      appVersion: config.version,
      usuarioActual: () => auth.sesion?.user.id ?? null,
      tokenDe: (uid, forzar) => auth.tokenAparcado(uid, forzar),
      ...config.cola,
    },
    reloj.ahora,
  )
  const sync = new Sincronizador(api, replica, outbox, red, reloj, { datasets: config.datasets })

  await Promise.all([auth.iniciar(), replica.cargarMetas(), outbox.iniciar()])

  // El servidor devuelve las filas ya actualizadas al aplicar una operación: se
  // vuelcan a la réplica ANTES de marcarla enviada (Outbox O9).
  const declarados = new Set(config.datasets.map((d) => d.nombre))
  outbox.onAplicado(async (item) => {
    const parches = (item.resultado as { replica?: ParcheReplica[] } | null)?.replica
    if (!Array.isArray(parches)) return
    for (const p of parches) {
      if (p && declarados.has(p.dataset)) await replica.parchear(p.dataset, p.upserts ?? [], p.deletes ?? [])
    }
  })

  // Un rechazo significa que el servidor tiene otra verdad: re-leer ya.
  // Y las sesiones aparcadas que ya no tienen nada pendiente se descartan.
  let rechazadosVistos = outbox.contadores.rechazados
  let limpiando = false
  outbox.suscribir(() => {
    const c = outbox.contadores
    if (c.rechazados > rechazadosVistos && red.online) void sync.todo()
    rechazadosVistos = c.rechazados
    if (c.enviando || limpiando) return
    limpiando = true
    void (async () => {
      try {
        const aparcadas = await auth.aparcadas()
        if (aparcadas.length) {
          const conPendientes = await outbox.usuariosConPendientes()
          for (const u of aparcadas) if (!conPendientes.has(u.id)) await auth.descartarAparcada(u.id, true)
        }
      } finally {
        limpiando = false
      }
    })()
  })

  // Otro usuario en el mismo equipo: la réplica del anterior no le corresponde
  auth.suscribir(() => {
    const uid = auth.sesion?.user.id
    if (!uid) {
      sync.detener()
      return
    }
    void (async () => {
      const previo = await kvGet<string>(db, "ultimoUsuario")
      if (previo && previo !== uid && config.replicaPorUsuario !== false) for (const d of config.datasets) await replica.limpiar(d.nombre)
      await kvSet(db, "ultimoUsuario", uid)
      sync.iniciar()
    })()
  })
  alCambiarPrimerPlano((activo) => sync.setPrimerPlano(activo))

  // Actualización con un botón: al abrir, al volver a primer plano y cada 30 min (con señal y sesión)
  const actualizacion = new Actualizador({
    app: config.app,
    get: (path) => api.get(path),
    online: () => red.online,
    autenticado: () => auth.estado === "autenticado",
    plataforma: plataformaActualizacion(),
  })
  if (config.versionCode) {
    actualizacion.iniciar()
    auth.suscribir(() => void actualizacion.chequear())
    red.suscribir(() => void actualizacion.chequear())
    alCambiarPrimerPlano((activo) => void (activo && actualizacion.alVolver()))
  }

  // Hacer sonar un equipo perdido: el token de Firebase va al servidor al iniciar sesión y cuando cambia
  const alarma = new RegistroAlarma({
    app: config.app,
    post: (path, body) => api.post(path, body),
    online: () => red.online,
    usuario: () => (auth.estado === "autenticado" ? auth.sesion?.user.id ?? null : null),
    leer: (k) => kvGet<string>(db, k),
    guardar: (k, v) => kvSet(db, k, v),
  })
  alarma.iniciar()
  auth.suscribir(() => void alarma.enviarToken())
  red.suscribir(() => void alarma.enviarToken())
  // Al volver a la app: permiso (pudo darlo en Ajustes) y token (si todavía no llegó al servidor)
  alCambiarPrimerPlano((activo) => {
    if (!activo) return
    void alarma.revisarPermiso()
    void alarma.enviarToken()
  })

  const rt: Runtime = {
    config, db, deviceId, api, auth, replica, outbox, sync, reloj, red, actualizacion, alarma,
    async salir() {
      if (outbox.contadores.pendientes > 0) {
        throw new Error(`Hay ${outbox.contadores.pendientes} operación(es) sin enviar. Conectate a internet y esperá a que se envíen antes de salir.`)
      }
      await auth.salir()
    },
    async cambiarUsuario() {
      const uid = auth.sesion?.user.id
      if (uid && (await outbox.usuariosConPendientes()).has(uid)) await auth.aparcar()
      else await auth.salir()
    },
  }
  if (config.alArmar) await config.alArmar(rt).catch((e) => console.error("[arranque]", e))
  if (auth.estado === "autenticado") sync.iniciar()
  return rt
}
