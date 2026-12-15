import type { AppMovil, MutacionOutbox, ResultadoOutbox } from "@gm/contrato"
import type { Db, ItemOutbox } from "../db/idb"
import { Emisor, uuidv4 } from "../emitter"
import type { Api } from "../net/api"
import { ErrorHttp, ErrorSesion } from "../net/errores"

export interface ContextoOutbox {
  app: AppMovil
  deviceId: string
  appVersion: string
  /** Usuario de la sesión actual (null = sin sesión: no se envía nada) */
  usuarioActual: () => string | null
  /** Enviar apenas se encola (default true; los tests lo apagan para controlar el orden) */
  autoEnviar?: boolean
  /**
   * Token de OTRO usuario del mismo equipo cuya sesión quedó aparcada (cambio de
   * turno con pendientes, ver Auth.aparcar). null ⇒ sus operaciones esperan a que
   * vuelva a ingresar. Sin esta función, solo se envía lo del usuario logueado.
   */
  tokenDe?: (usuarioId: string, forzar?: boolean) => Promise<string | null>
  /**
   * Carril de la operación (p. ej. el cliente): lo trabado de un carril no frena a los demás.
   * null = depende de todo lo anterior (espera a que salga, y lo que sigue la espera a ella).
   * Sin esta función hay un solo carril por usuario: FIFO estricto.
   */
  grupoDe?: (item: ItemOutbox) => string | null
  /** Operaciones que "descartar" no borra nunca (los pedidos): solo se van con retirar(), una acción propia de la app. */
  protegida?: (item: ItemOutbox) => boolean
  /** Comprueba que el servidor aplicó TODO lo que se mandó. Devuelve qué falta (null = está completo). O14 */
  verificar?: (item: ItemOutbox, resultado: unknown) => string | null
}

export interface ContadoresOutbox {
  pendientes: number
  rechazados: number
  enviando: boolean
}

/** Retención de enviados para el historial visible */
const RETENCION_ENVIADOS_MS = 7 * 24 * 3600_000

/** Cortes de red seguidos en una pasada a partir de los que se asume que no hay señal (con carriles). */
const CORTES_SEGUIDOS = 2
/** Reenvíos automáticos de una operación que el servidor aplicó incompleta (O14). */
const REENVIOS_INCOMPLETO = 2

/**
 * Tope de reintentos (O10). Una operación que el servidor no puede aplicar nunca
 * (ej. la recepción "faltante" que la base rechazó del 18/09 al 20/10/2026: 1.156
 * intentos cada 15 s) frenaba la fila FIFO para siempre y no se podía descartar.
 * Pasa a "rechazado" recién con las DOS condiciones: muchos fallos en que el
 * servidor contestó Y más de un día fallando. Así una caída de producción de unas
 * horas nunca rechaza una operación válida.
 */
export const TOPE_FALLOS_SERVIDOR = 30
export const TOPE_FALLOS_MS = 24 * 3600_000

/** Pendiente que nunca se intentó enviar (O11): nadie fuera del equipo la conoce. */
export const sinSalir = (i: Pick<ItemOutbox, "estado" | "salio" | "intentos">) => i.estado === "pendiente" && !i.salio && i.intentos === 0

export function backoffMs(intentos: number, azar = Math.random()): number {
  const base = Math.min(5 * 60_000, 2_000 * 2 ** Math.max(0, intentos - 1))
  return Math.round(base * (0.75 + azar * 0.5))
}

/**
 * Outbox de escrituras (ver MOBILE.md → "Outbox").
 *
 * Invariantes (test/outbox.test.ts):
 *  O1. encolar() persiste en IndexedDB ANTES de devolver: si la app muere
 *      después, la operación sigue ahí. Nunca se pierde una escritura aceptada.
 *  O2. La idempotency_key se genera una vez al encolar y NUNCA cambia: todos
 *      los reintentos mandan la misma ⇒ el servidor la aplica una sola vez.
 *  O3. Envío FIFO estricto por seq. Si el primero falla por error transitorio,
 *      los siguientes esperan (preserva causalidad: cliente nuevo → su pedido).
 *  O4. Un rechazo definitivo (422 / conflicto de clave) se marca "rechazado" y
 *      no se reintenta nunca; no bloquea a los siguientes. El usuario lo ve y lo
 *      descarta (o corrige y genera una operación NUEVA, con clave nueva).
 *  O5. Un solo envío en vuelo (single-flight).
 *  O6. Tras un crash, los "enviando" vuelven a "pendiente" (misma clave ⇒ si el
 *      servidor ya la había aplicado, responde "duplicado" y queda enviado).
 *  O7. Error de sesión (401 sin poder renovar) detiene el envío sin tocar los items.
 *  O8. Cada item guarda el usuario que lo capturó y solo se envía con la sesión
 *      de ESE usuario: la activa, o la suya aparcada (ctx.tokenDe). El FIFO es
 *      por usuario: lo trabado de uno no frena lo de otro.
 *  O9. Los callbacks onAplicado (parche de réplica) corren ANTES de marcar el
 *      item "enviado": la UI nunca ve el item enviado sin su efecto en la réplica.
 * O10. Tope de reintentos: con TOPE_FALLOS_SERVIDOR fallos 5xx Y más de TOPE_FALLOS_MS
 *      desde el primero, el item pasa a "rechazado" (deja de frenar la fila; el
 *      usuario lo ve y lo descarta). Ya con el tope de fallos, `forzar` respeta el
 *      backoff: no se le pega al servidor cada 15 s con algo que no va a entrar.
 * O11. reemplazar() cambia el contenido de un item que NUNCA salió (salio = false) sin
 *      perder su lugar en la fila: agrupa guardados seguidos del mismo objeto (pedido en
 *      vivo). Con un solo intento de envío ya no se puede: el servidor pudo haberlo
 *      recibido. El envío relee el item dentro de la transacción que lo marca
 *      "enviando": nunca viaja un contenido reemplazado ni un item retirado.
 * O12. Carriles (ctx.grupoDe): O3 vale DENTRO de cada carril. Un día entero sin señal deja
 *      muchos pedidos: si uno no entra, los de los otros clientes salen igual. Siempre de a uno.
 * O13. Un 200 que no dice "aplicado"/"duplicado" no es una respuesta nuestra (portal de una
 *      WiFi, proxy): es transitorio, la operación sigue en la fila.
 * O14. Lo aplicado se compara con lo mandado (ctx.verificar) ANTES de darla por enviada. Si no
 *      coincide se reenvía con clave nueva (la vieja devolvería la misma respuesta) y, si
 *      insiste, queda "rechazada" con el motivo: nunca se borra algo que no llegó entero.
 */
export class Outbox {
  private emisor = new Emisor()
  private enVuelo: Promise<void> | null = null
  private _contadores: ContadoresOutbox = { pendientes: 0, rechazados: 0, enviando: false }
  private _noEnviados: ItemOutbox[] = []
  private alAplicar = new Set<(item: ItemOutbox) => void | Promise<void>>()
  private alSoltar = new Set<(key: string) => void>()

  constructor(
    private db: Db,
    private api: Api,
    private ctx: ContextoOutbox,
    private ahora: () => number = Date.now,
  ) {}

  suscribir = (fn: () => void) => this.emisor.suscribir(fn)
  get contadores() {
    return this._contadores
  }
  /** Copia en memoria de noEnviados() (se refresca en cada cambio): lectura sincrónica para la UI. */
  get noEnviadosSync(): ItemOutbox[] {
    return this._noEnviados
  }

  /** Se llama con cada item aplicado en el servidor (p. ej. para re-sincronizar un dataset). */
  onAplicado(fn: (item: ItemOutbox) => void | Promise<void>) {
    this.alAplicar.add(fn)
    return () => void this.alAplicar.delete(fn)
  }

  /** Se llama con la clave de cada operación que se sacó A PROPÓSITO de la fila (retirada, reemplazada, descartada). */
  onSoltada(fn: (key: string) => void) {
    this.alSoltar.add(fn)
    return () => void this.alSoltar.delete(fn)
  }

  /** No se puede borrar con un botón genérico (ctx.protegida). */
  esProtegida(it: ItemOutbox): boolean {
    return !!this.ctx.protegida?.(it)
  }

  private soltar(key: string) {
    for (const fn of this.alSoltar) fn(key)
  }

  /** Recuperación de arranque (O6) + limpieza de enviados viejos. */
  async iniciar(): Promise<void> {
    const tx = this.db.transaction("outbox", "readwrite")
    let cur = await tx.store.openCursor()
    while (cur) {
      const it = cur.value
      if (it.estado === "enviando") await cur.update({ ...it, estado: "pendiente" })
      else if (it.estado === "enviado" && it.enviadoAt && this.ahora() - Date.parse(it.enviadoAt) > RETENCION_ENVIADOS_MS) await cur.delete()
      cur = await cur.continue()
    }
    await tx.done
    await this.recontar()
  }

  async encolar<P>(args: { tipo: string; payload: P; etiqueta?: string }): Promise<ItemOutbox> {
    const usuarioId = this.ctx.usuarioActual()
    if (!usuarioId) throw new Error("No hay sesión: no se puede registrar la operación")
    // "strict": el commit llega al disco antes de seguir (un corte de batería no se lleva lo confirmado)
    const tx = this.db.transaction("outbox", "readwrite", { durability: "strict" })
    const ultimo = await tx.store.index("seq").openCursor(null, "prev")
    const item: ItemOutbox = {
      key: uuidv4(),
      seq: (ultimo?.value.seq ?? 0) + 1,
      tipo: args.tipo,
      payload: args.payload,
      capturadoAt: new Date(this.ahora()).toISOString(),
      estado: "pendiente",
      intentos: 0,
      proximoIntentoAt: 0,
      error: null,
      resultado: null,
      enviadoAt: null,
      etiqueta: args.etiqueta ?? null,
      usuarioId,
    }
    await tx.store.add(item)
    await tx.done // O1: recién acá está durable
    await this.recontar()
    if (this.ctx.autoEnviar !== false) void this.enviar().catch(() => {})
    return item
  }

  async lista(): Promise<ItemOutbox[]> {
    return this.db.getAllFromIndex("outbox", "seq")
  }

  /** Todo lo que NO está enviado (pendiente, enviando, rechazado), en orden. Barato: va por índice. */
  async noEnviados(): Promise<ItemOutbox[]> {
    const tx = this.db.transaction("outbox", "readonly")
    const idx = tx.store.index("estado")
    const [a, b, c] = await Promise.all([idx.getAll("pendiente"), idx.getAll("enviando"), idx.getAll("rechazado")])
    await tx.done
    return [...a, ...b, ...c].sort((x, y) => x.seq - y.seq)
  }

  /** Usuarios con operaciones sin enviar (para saber qué sesiones aparcadas siguen haciendo falta). */
  async usuariosConPendientes(): Promise<Set<string>> {
    const out = new Set<string>()
    for (const i of await this.noEnviados()) if (i.estado !== "rechazado" && i.usuarioId) out.add(i.usuarioId)
    return out
  }

  async item(key: string) {
    return (await this.db.get("outbox", key)) ?? null
  }

  /** Descarta un rechazado (el usuario ya lo vio). Ni lo pendiente ni lo protegido se puede descartar así. */
  async descartar(key: string): Promise<boolean> {
    const it = await this.db.get("outbox", key)
    const ok = it?.estado === "rechazado" && !this.ctx.protegida?.(it)
    if (ok) {
      await this.db.delete("outbox", key)
      this.soltar(key)
    }
    await this.recontar()
    return ok
  }

  /**
   * Retira una operación que TODAVÍA NO SALIÓ para que el usuario la corrija (un pedido
   * "pendiente de enviar" es editable hasta que sincroniza). Solo pendiente o rechazada:
   * una que está viajando no se toca (devuelve null). La corrección se encola como
   * operación NUEVA (clave nueva, O2 intacto). Si un envío anterior llegó al servidor
   * y se perdió la respuesta, quien evita el duplicado es el id lógico del payload
   * (p. ej. pedido.local_id ⇒ pedidos.movil_local_id UNIQUE), no esta clave.
   */
  async retirar(key: string): Promise<ItemOutbox | null> {
    const tx = this.db.transaction("outbox", "readwrite")
    const it = await tx.store.get(key)
    const ok = !!it && (it.estado === "pendiente" || it.estado === "rechazado")
    if (ok) await tx.store.delete(key)
    await tx.done
    if (ok) this.soltar(key)
    await this.recontar()
    return ok ? it! : null
  }

  /**
   * Vuelve a poner en la fila una operación rechazada o pendiente, con clave NUEVA, en UNA
   * transacción: en ningún momento deja de existir (a diferencia de retirar + encolar). Sin
   * `payload` es "Reintentar": mismo contenido y misma hora de captura (los precios siguen
   * siendo los que vio el vendedor). null = no existe o se está enviando justo ahora.
   */
  async reencolar(key: string, args: { tipo?: string; payload?: unknown; etiqueta?: string; conservarCaptura?: boolean } = {}): Promise<ItemOutbox | null> {
    const tx = this.db.transaction("outbox", "readwrite")
    const it = await tx.store.get(key)
    let nuevo: ItemOutbox | null = null
    if (it && (it.estado === "pendiente" || it.estado === "rechazado")) {
      nuevo = {
        ...it, key: uuidv4(), tipo: args.tipo ?? it.tipo, payload: args.payload ?? it.payload, etiqueta: args.etiqueta ?? it.etiqueta,
        capturadoAt: args.payload === undefined || args.conservarCaptura ? it.capturadoAt : new Date(this.ahora()).toISOString(),
        estado: "pendiente", intentos: 0, proximoIntentoAt: 0, error: null, resultado: null, fallosServidor: 0, primerFalloServidorAt: null, incompletos: 0, reemplazaA: key,
      }
      await tx.store.delete(key)
      await tx.store.add(nuevo)
    }
    await tx.done
    await this.recontar()
    if (nuevo) {
      this.soltar(key)
      if (this.ctx.autoEnviar !== false) void this.enviar().catch(() => {})
    }
    return nuevo
  }

  /**
   * Repone una operación desde la copia de seguridad del equipo, con SU clave (si ya había
   * llegado, el servidor contesta "duplicado"). false = ya está, o se había reemplazado por otra.
   */
  async restaurar(item: ItemOutbox): Promise<boolean> {
    const tx = this.db.transaction("outbox", "readwrite")
    const todos = await tx.store.getAll()
    const ok = !todos.some((i) => i.key === item.key || i.reemplazaA === item.key)
    if (ok) {
      const ocupado = todos.some((i) => i.seq === item.seq)
      await tx.store.add({ ...item, seq: ocupado ? Math.max(...todos.map((i) => i.seq)) + 1 : item.seq, estado: item.estado === "rechazado" ? "rechazado" : "pendiente", salio: true })
    }
    await tx.done
    await this.recontar()
    return ok
  }

  /**
   * Reemplaza el contenido de una operación que NUNCA salió por otro más nuevo (O11):
   * conserva el lugar en la fila y toma clave y hora de captura nuevas. null = ya salió
   * (o no existe): el que llama encola una operación nueva detrás.
   */
  async reemplazar<P>(key: string, args: { payload: P; etiqueta?: string }): Promise<ItemOutbox | null> {
    const tx = this.db.transaction("outbox", "readwrite")
    const it = await tx.store.get(key)
    let nuevo: ItemOutbox | null = null
    if (it && sinSalir(it)) {
      nuevo = { ...it, key: uuidv4(), payload: args.payload, capturadoAt: new Date(this.ahora()).toISOString(), etiqueta: args.etiqueta ?? it.etiqueta, reemplazaA: key }
      await tx.store.delete(key)
      await tx.store.add(nuevo)
    }
    await tx.done
    await this.recontar()
    if (nuevo) this.soltar(key)
    if (nuevo && this.ctx.autoEnviar !== false) void this.enviar().catch(() => {})
    return nuevo
  }

  /** Retira una operación SOLO si nunca salió (a diferencia de retirar(), que acepta reintentos). */
  async retirarSinSalir(key: string): Promise<boolean> {
    const tx = this.db.transaction("outbox", "readwrite")
    const it = await tx.store.get(key)
    const ok = !!it && sinSalir(it)
    if (ok) await tx.store.delete(key)
    await tx.done
    if (ok) this.soltar(key)
    await this.recontar()
    return ok
  }

  /**
   * Envía todo lo pendiente en orden. Seguro de llamar muchas veces (O5).
   * `forzar`: ignora el backoff en esta pasada. Lo usa el sincronizador cuando
   * SABE que el servidor responde (volvió la red, la app volvió a primer plano, el
   * sondeo contestó): tras 10 minutos sin señal en un pasillo el backoff llega a
   * 5 min, y el operario no tiene por qué esperarlo al recuperar el WiFi.
   */
  enviar(opts: { forzar?: boolean } = {}): Promise<void> {
    if (!this.enVuelo) {
      this._contadores = { ...this._contadores, enviando: true }
      this.emisor.emitir()
      this.enVuelo = this.bucle(!!opts.forzar).finally(async () => {
        this.enVuelo = null
        await this.recontar()
      })
    }
    return this.enVuelo
  }

  /**
   * Las que pueden salir ahora: la primera de cada carril (O3 + O8 + O12). Una sin carril
   * espera a todo lo anterior de su usuario, y todo lo que sigue la espera a ella.
   */
  private cabezas(lista: ItemOutbox[]): ItemOutbox[] {
    const out: ItemOutbox[] = []
    const vistos = new Map<string, Set<string>>()
    const cerrados = new Set<string>()
    for (const i of lista) {
      if (i.estado !== "pendiente") continue
      const u = i.usuarioId ?? ""
      if (cerrados.has(u)) continue
      const carriles = vistos.get(u) ?? new Set<string>()
      vistos.set(u, carriles)
      const g = this.ctx.grupoDe?.(i) ?? null
      if (g === null) {
        if (!carriles.size) out.push(i)
        cerrados.add(u)
      } else if (!carriles.has(g)) {
        carriles.add(g)
        out.push(i)
      }
    }
    return out
  }

  private async bucle(forzar = false): Promise<void> {
    const trabadas = new Set<string>() // claves: frenan su carril
    const frenados = new Set<string>() // usuarios: frenan todo lo suyo
    const cortes = new Map<string, number>()
    // Esperando su backoff. Si en esta pasada el servidor contesta, es que volvió la señal: las
    // que se habían cortado por red salen ya (con 12 pedidos en la fila, no de a uno cada 5 min)
    const enEspera = new Set<string>()
    let hayServidor = false
    for (;;) {
      const usuario = this.ctx.usuarioActual()
      if (!usuario) return // O7: sin sesión no se envía
      const siguiente = this.cabezas(await this.noEnviados()).find((i) => !trabadas.has(i.key) && !frenados.has(i.usuarioId ?? "") && (!enEspera.has(i.key) || (hayServidor && i.corteDeRed)))
      if (!siguiente) return
      const duenio = siguiente.usuarioId ?? ""
      const insistente = (siguiente.fallosServidor ?? 0) >= TOPE_FALLOS_SERVIDOR // O10
      if ((!forzar || insistente) && siguiente.proximoIntentoAt > this.ahora() && !(hayServidor && siguiente.corteDeRed && !insistente)) {
        ;(insistente ? trabadas : enEspera).add(siguiente.key) // O3: espera su backoff
        continue
      }
      let token: string | null | undefined
      if (duenio !== usuario) {
        // O8: lo capturó otro usuario ⇒ solo con SU sesión aparcada
        token = this.ctx.tokenDe ? await this.ctx.tokenDe(duenio).catch(() => null) : null
        if (!token) {
          frenados.add(duenio)
          continue
        }
      }
      const r = await this.enviarUno(siguiente, token ?? undefined)
      hayServidor = r === "ok" || r === "servidor"
      if (r === "ok") cortes.delete(duenio)
      else {
        trabadas.add(siguiente.key)
        if (r === "sesion") frenados.add(duenio) // O7
        else if (r === "red") {
          // Un corte puede ser de esa operación (un pedido muy grande); dos seguidos, es que no hay señal
          const n = (cortes.get(duenio) ?? 0) + 1
          cortes.set(duenio, n)
          if (n >= CORTES_SEGUIDOS) frenados.add(duenio)
        } else cortes.delete(duenio)
      }
      await this.recontar() // la UI ve bajar el contador operación por operación
    }
  }

  /** "ok" = terminó (bien o rechazada); lo demás es transitorio y frena su carril (o todo, si es la sesión) */
  private async enviarUno(leido: ItemOutbox, tokenAparcado?: string): Promise<"ok" | "red" | "servidor" | "sesion"> {
    // Se relee en la MISMA transacción que lo marca: entre la lectura de la fila y acá lo
    // pudieron retirar o reemplazar (O11)
    const tx = this.db.transaction("outbox", "readwrite")
    const actual = await tx.store.get(leido.key)
    if (!actual || actual.estado !== "pendiente") {
      await tx.done
      return "ok"
    }
    const it: ItemOutbox = { ...actual, salio: true }
    await tx.store.put({ ...it, estado: "enviando" })
    await tx.done
    const m: MutacionOutbox = {
      idempotency_key: it.key, // O2
      tipo: it.tipo,
      payload: it.payload,
      capturado_at: it.capturadoAt,
      device_id: this.ctx.deviceId,
      app: this.ctx.app,
      app_version: this.ctx.appVersion,
    }
    try {
      const post = (token?: string) =>
        this.api.post<ResultadoOutbox>("/api/mobile/outbox", m, {
          timeoutMs: 45_000,
          ...(token ? { auth: false, headers: { Authorization: `Bearer ${token}` } } : {}),
        })
      let r: ResultadoOutbox
      try {
        r = await post(tokenAparcado)
      } catch (e) {
        // Sesión aparcada con el token vencido: renovar una vez y reintentar
        if (!(tokenAparcado && e instanceof ErrorHttp && e.status === 401 && this.ctx.tokenDe && it.usuarioId)) throw e
        const nuevo = await this.ctx.tokenDe(it.usuarioId, true)
        if (!nuevo) throw new ErrorSesion("Se enviará cuando ese usuario vuelva a ingresar")
        r = await post(nuevo)
      }
      if (r?.estado !== "aplicado" && r?.estado !== "duplicado") throw new Error("La respuesta no es del sistema (¿una WiFi que pide iniciar sesión?)") // O13
      const falta = this.ctx.verificar?.(it, "resultado" in r ? r.resultado : null) ?? null
      if (falta) {
        // O14: no llegó entero. Clave nueva: con la misma, el servidor devolvería esta respuesta
        const veces = (it.incompletos ?? 0) + 1
        const tx2 = this.db.transaction("outbox", "readwrite")
        const otra: ItemOutbox = { ...it, key: uuidv4(), reemplazaA: it.key, incompletos: veces, intentos: it.intentos + 1, estado: "pendiente", error: falta }
        await tx2.store.delete(it.key)
        await tx2.store.add(veces > REENVIOS_INCOMPLETO ? { ...otra, estado: "rechazado", resultado: { codigo: "INCOMPLETO", datos: null } } : otra)
        await tx2.done
        await this.recontar()
        this.soltar(it.key)
        return "ok"
      }
      const final: ItemOutbox = {
        ...it,
        estado: "enviado",
        intentos: it.intentos + 1,
        error: null,
        resultado: r && "resultado" in r ? r.resultado : null,
        enviadoAt: new Date(this.ahora()).toISOString(),
      }
      // O9: primero el efecto en la réplica, después "enviado"
      for (const fn of this.alAplicar) {
        try {
          await fn(final)
        } catch (e) {
          console.error(e)
        }
      }
      await this.db.put("outbox", final)
      return "ok"
    } catch (e: any) {
      const definitivo = e instanceof ErrorHttp && !e.reintentable && e.status !== 401
      if (definitivo) {
        // codigo/datos del rechazo: la app puede reaccionar distinto según el motivo
        const codigo = e.body?.codigo
        await this.db.put("outbox", { ...it, estado: "rechazado", intentos: it.intentos + 1, error: e.message, ...(codigo ? { resultado: { codigo, datos: e.body?.datos ?? null } } : {}) })
        return "ok" // O4
      }
      const intentos = it.intentos + 1
      // O10: solo cuentan los fallos en que el servidor contestó (5xx), no los cortes de red
      const delServidor = e instanceof ErrorHttp && e.status >= 500
      const fallosServidor = (it.fallosServidor ?? 0) + (delServidor ? 1 : 0)
      const primerFalloServidorAt = it.primerFalloServidorAt ?? (delServidor ? new Date(this.ahora()).toISOString() : null)
      if (
        delServidor &&
        fallosServidor >= TOPE_FALLOS_SERVIDOR &&
        primerFalloServidorAt &&
        this.ahora() - Date.parse(primerFalloServidorAt) >= TOPE_FALLOS_MS
      ) {
        await this.db.put("outbox", {
          ...it,
          estado: "rechazado",
          intentos,
          fallosServidor,
          primerFalloServidorAt,
          error: `El servidor no pudo aplicarla en ${fallosServidor} intentos durante más de un día (${e.message}). ${this.ctx.protegida?.(it) ? "Avisá a la oficina y tocá Reintentar." : "Avisá a la oficina y descartala."}`,
        })
        return "ok" // O10: deja de frenar a los siguientes
      }
      await this.db.put("outbox", {
        ...it,
        estado: "pendiente",
        intentos,
        fallosServidor,
        primerFalloServidorAt,
        error: e instanceof ErrorSesion ? "Sesión vencida: se enviará al volver a ingresar" : e?.message || String(e),
        corteDeRed: !(e instanceof ErrorHttp || e instanceof ErrorSesion),
        proximoIntentoAt: e instanceof ErrorSesion ? 0 : this.ahora() + backoffMs(intentos),
      })
      return e instanceof ErrorSesion ? "sesion" : e instanceof ErrorHttp ? "servidor" : "red" // O3 / O7
    }
  }

  /** ms hasta el próximo reintento programado (para el scheduler), o null */
  async proximoReintentoEn(): Promise<number | null> {
    const p = this.cabezas(await this.noEnviados())
    if (!p.length) return null
    return Math.max(0, Math.min(...p.map((i) => i.proximoIntentoAt)) - this.ahora())
  }

  private async recontar() {
    let pendientes = 0
    let rechazados = 0
    const lista = await this.noEnviados()
    for (const i of lista) {
      if (i.estado === "pendiente" || i.estado === "enviando") pendientes++
      else if (i.estado === "rechazado") rechazados++
    }
    this._noEnviados = lista
    this._contadores = { pendientes, rechazados, enviando: !!this.enVuelo }
    this.emisor.emitir()
  }
}
