// Servicio que sube el pedido a medida que se carga (reglas: en-vivo.ts). Vive fuera de las
// pantallas: arranca con la app, así un pedido que quedó a medio cargar sube solo al volver
// la señal aunque la app se haya cerrado y nadie entre a ese pedido.

import { uuidv4, type ItemOutbox, type Runtime } from "@gm/core"
import { DS, type OpPedido, type PedidoVendedor } from "../datasets"
import { almacenBorradores, type AlmacenBorradores, type Borrador } from "./borradores"
import { borradorDeOperacion } from "./borrador-de-operacion"
import type { ResultadoPedido } from "./cola"
import type { AlmacenGuardados } from "./guardados"
import { resguardoDe } from "./recuperacion"
import {
  comoPedidoNuevo, conCierre, conCompartido, conRechazo, conRespuesta, esEnVivo, firmaDe, hayQueBorrar, novedadDeOficina, opsDe, pedirEstado, planear,
  TIPO_DESCARTAR, TIPO_VIVO, servidorSinActualizar, sinSubir, VIVO_VACIO, type DatosRechazo, type OpVivo, type ResultadoVivo,
} from "./en-vivo"
import { condDeFila } from "./cond-servidor"
import { preciosAl } from "./precios"

/** Se juntan los toques de este rato en un guardado: en segundos en la oficina, sin un envío por toque. */
const ESPERA_MS = 900

const PAUSA_SERVIDOR_VIEJO_MS = 10 * 60_000

export class PedidoEnVivo {
  private serie: Promise<unknown> = Promise.resolve()
  private reloj: ReturnType<typeof setTimeout> | null = null
  /** ERP sin actualizar: no se suben guardados hasta esta hora (confirmar anda igual, va entero) */
  private pausaHasta = 0

  constructor(private rt: Runtime, private almacen: AlmacenBorradores, private guardados: AlmacenGuardados, private esperaMs = ESPERA_MS, private vigencia: () => string | null = () => preciosAl(rt)) {}

  iniciar() {
    this.rt.outbox.onAplicado((item) => this.alAplicar(item))
    this.rt.replica.suscribir(DS.pedidos, () => this.programar())
    this.almacen.suscribir(() => this.programar())
    this.rt.outbox.suscribir(() => this.programar())
    this.rt.auth.suscribir(() => this.programar())
    this.programar()
  }

  /** El primer cambio arranca el reloj; los que siguen viajan con él (no lo corren: tocando sin parar también sube). */
  private programar() {
    if (this.reloj) return
    this.reloj = setTimeout(() => {
      this.reloj = null
      void this.subirTodo().catch((e) => console.error("[pedido en vivo]", e))
    }, this.esperaMs)
  }

  /** Todo lo que toca la cola y el borrador a la vez va en serie: confirmar nunca se cruza con un guardado. */
  private enSerie<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.serie.then(fn, fn)
    this.serie = p.catch(() => {})
    return p
  }

  subirTodo(): Promise<void> {
    return this.enSerie(async () => {
      const uid = this.rt.auth.sesion?.user.id
      if (!uid) return
      await this.almacen.cargar()
      await this.procesarRechazos(uid)
      if (Date.now() < this.pausaHasta) return
      for (const b of this.almacen.deUsuario(uid)) await this.subir(uid, b.clienteId)
    })
  }

  private async subir(uid: string, clienteId: string): Promise<void> {
    // Dos vueltas alcanzan: si el guardado a reemplazar salió justo, la segunda encola detrás
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const b = this.almacen.de(uid, clienteId)
      if (!b) return
      const plan = planear(b, await this.rt.outbox.noEnviados(), this.vigencia())
      if (plan.accion === "nada") return this.buscarNovedades(uid, b)
      // La firma se anota ANTES de encolar: si la app muere en el medio no hay guardado en la
      // cola ni firma cerrada, y al volver a abrir se vuelve a planear
      const actual = this.almacen.de(uid, clienteId)
      if (actual?.localId !== b.localId) return
      const firma = firmaDe(b)
      await this.almacen.guardar(uid, { ...actual, vivo: { ...(actual.vivo ?? VIVO_VACIO), firma, ...(plan.accion === "al_dia" && plan.cerrar ? { firmaCerrada: firma } : {}) } })
      if (plan.accion === "al_dia") return
      if (plan.accion === "retirar") {
        if (await this.rt.outbox.retirarSinSalir(plan.key)) {
          const x = this.almacen.de(uid, clienteId)
          if (x?.vivo && x.localId === b.localId && !opsDe(await this.rt.outbox.noEnviados(), b.localId).length) await this.almacen.guardar(uid, { ...x, vivo: { ...x.vivo, firmaCerrada: x.vivo.firma } })
          return
        }
        continue
      }
      const etiqueta = `Pedido en curso · ${b.clienteNombre || "cliente"} · ${b.items.length} ${b.items.length === 1 ? "artículo" : "artículos"}`
      if (plan.accion === "encolar") {
        await this.rt.outbox.encolar({ tipo: TIPO_VIVO, payload: plan.payload, etiqueta })
        return
      }
      if (await this.rt.outbox.reemplazar(plan.key, { payload: plan.payload, etiqueta })) return
    }
  }

  /** El pedido ya está arriba: si la oficina le tocó algo, traerlo. */
  private async buscarNovedades(uid: string, b: Borrador) {
    if (!b.vivo?.pedidoId) return
    const fila = await this.rt.replica.una<PedidoVendedor>(DS.pedidos, b.vivo.pedidoId).catch(() => null)
    const ped = fila?.pedido
    if (ped?.compartido) {
      const hoy = this.almacen.de(uid, b.clienteId)
      if (hoy?.localId !== b.localId) return
      const quedan = opsDe(await this.rt.outbox.noEnviados(), b.localId).length > 0
      const n = conCompartido(hoy, { estado: ped.estado, numero_pedido: ped.numero_pedido, confirmo: ped.compartido.confirmo, cond: condDeFila(ped), obs: ped.observaciones || "" }, quedan)
      if (n) return this.almacen.guardar(uid, n)
    }
    if (fila?.pedido.estado !== "en_venta") return
    const renglones = fila.pedido.pedidos_detalle.filter((d) => !d.es_bonificado && Number(d.cantidad) > 0).map((d) => ({ articulo_id: d.articulo_id, cantidad: Number(d.cantidad) }))
    const actual = this.almacen.de(uid, b.clienteId)
    if (actual?.localId !== b.localId) return
    const vista = novedadDeOficina(actual, await this.rt.outbox.noEnviados(), renglones)
    if (!vista) return
    await this.almacen.guardar(uid, { ...actual, vivo: { ...actual.vivo!, vista } })
    await this.rt.outbox.encolar({ tipo: TIPO_VIVO, payload: pedirEstado(actual, this.vigencia()), etiqueta: `Pedido en curso · ${b.clienteNombre || "cliente"}` })
  }

  /** Corre ANTES de que la operación quede "enviada" (Outbox O9). */
  private async alAplicar(item: ItemOutbox) {
    if (!item.usuarioId) return
    if (item.tipo === "pedido.crear" || item.tipo === "pedido.editar") return this.guardarLoQueNoEntro(item)
    if (item.tipo !== TIPO_VIVO) return
    const op = item.payload as OpVivo
    const quedan = opsDe(await this.rt.outbox.noEnviados(), op.local_id).some((o) => o.key !== item.key)
    const b = this.almacen.deUsuario(item.usuarioId).find((x) => x.localId === op.local_id)
    if (b && item.resultado) await this.almacen.guardar(item.usuarioId, conRespuesta(b, op, item.resultado as ResultadoVivo, quedan))
  }

  /** Pedido recibido: los artículos que el servidor no pudo cargar, o los de la oficina que no iban, quedan a la vista. */
  private async guardarLoQueNoEntro(item: ItemOutbox) {
    const p = item.payload as OpPedido
    const r = (item.resultado ?? {}) as ResultadoPedido
    const n = r.numero_pedido ? ` Nº ${r.numero_pedido}` : ""
    const base = () => ({ ...borradorDeOperacion(p), localId: uuidv4(), pedidoId: null, numeroPedido: null, estadoPedido: null, condOriginal: null, vivo: null })
    if (r.afuera?.length) {
      const no = new Map(r.afuera.map((a) => [a.articulo_id, a.motivo]))
      const b = base()
      const items = b.items.filter((i) => no.has(i.articuloId)).map((i) => ({ ...i, detalleId: null, precioFijo: null }))
      await this.guardados.agregar({
        id: `resto:${p.local_id}`, uid: item.usuarioId!, clase: "resto", borrador: { ...b, items },
        motivo: `El pedido${n} entró, pero sin: ${items.map((i) => `${i.art.descripcion} (${no.get(i.articuloId)!.replace(/\.$/, "").toLowerCase()})`).join(", ")}.`,
      })
    }
    if (r.sacados?.length) {
      await this.guardados.agregar({
        id: `oficina:${p.local_id}`, uid: item.usuarioId!, clase: "oficina",
        borrador: { ...base(), items: r.sacados.map((s) => ({ articuloId: s.articulo_id, cantidad: s.cantidad, art: { descripcion: s.descripcion || "Artículo", sku: null, unidades_por_bulto: null, imagen_url: null } })) },
        motivo: `La oficina había agregado al pedido${n}: ${r.sacados.map((s) => `${s.descripcion || "un artículo"} (${s.cantidad})`).join(", ")}. No estaba en tu carrito y quedó afuera.`,
      })
    }
  }

  /** Un guardado rechazado se cuenta en el pedido (no queda como "operación rechazada" suelta). */
  private async procesarRechazos(uid: string) {
    for (const o of await this.rt.outbox.noEnviados()) {
      if (o.estado !== "rechazado" || o.usuarioId !== uid) continue
      const viejo = servidorSinActualizar(o)
      if (viejo && o.tipo === TIPO_DESCARTAR) {
        if (Date.now() >= this.pausaHasta) await this.rt.outbox.reencolar(o.key)
        this.pausar()
        continue
      }
      if (o.tipo !== TIPO_VIVO) continue
      const b = this.almacen.deUsuario(uid).find((x) => x.localId === (o.payload as OpVivo).local_id)
      if (viejo) {
        this.pausar()
        if (b) await this.almacen.guardar(uid, sinSubir(b))
      } else if (b) await this.almacen.guardar(uid, conRechazo(b, (o.resultado as { codigo?: string } | null)?.codigo, o.error || "La oficina no pudo recibir este pedido.", (o.resultado as { datos?: DatosRechazo } | null)?.datos))
      await this.rt.outbox.descartar(o.key)
    }
  }

  private pausar() {
    if (Date.now() < this.pausaHasta) return
    this.pausaHasta = Date.now() + PAUSA_SERVIDOR_VIEJO_MS
    setTimeout(() => this.programar(), PAUSA_SERVIDOR_VIEJO_MS + 1000)
  }

  /** Retira los guardados que no salieron. Devuelve los que sí (su resultado no se conoce). */
  private async soltarGuardados(localId: string): Promise<ItemOutbox[]> {
    for (const o of opsDe(await this.rt.outbox.noEnviados(), localId)) await this.rt.outbox.retirarSinSalir(o.key)
    return opsDe(await this.rt.outbox.noEnviados(), localId)
  }

  private async borrarDelServidor(b: Pick<Borrador, "localId" | "clienteId" | "clienteNombre" | "vivo">) {
    const salieron = await this.soltarGuardados(b.localId)
    if (!hayQueBorrar(b.vivo, salieron)) return
    await this.rt.outbox.encolar({
      tipo: TIPO_DESCARTAR,
      payload: { local_id: b.localId, pedido_id: b.vivo?.pedidoId ?? null, cliente_id: b.clienteId, explicito: true },
      etiqueta: `Descartar pedido en curso · ${b.clienteNombre || "cliente"}`,
    })
  }

  // ─── Acciones del vendedor ───────────────────────────────────────────────

  /** Confirmar: los guardados que no salieron se van con esta operación, que queda última en la fila. */
  confirmar(uid: string, clienteId: string, op: { tipo: string; payload: OpPedido; etiqueta: string }): Promise<void> {
    return this.enSerie(async () => {
      const b = this.almacen.de(uid, clienteId)
      let payload = op.payload
      if (b && esEnVivo(b)) {
        const salieron = await this.soltarGuardados(b.localId)
        // Releer: pudo contestar un guardado mientras se retiraban los demás
        payload = conCierre(payload, this.almacen.de(uid, clienteId) ?? b, salieron)
      }
      // Durable ANTES de soltar el borrador: si la app muere acá, el pedido ya está en la cola
      await this.rt.outbox.encolar({ tipo: op.tipo, payload, etiqueta: op.etiqueta })
      await this.almacen.soltar(uid, clienteId)
    })
  }

  /**
   * Descartar el pedido en curso (el vendedor lo confirmó): también el "en_venta" que ya subió.
   * Primero queda en Descartados, después se borra. `pasoA` = lo cargado siguió en otro cliente.
   */
  descartar(uid: string, clienteId: string, pasoA = false): Promise<void> {
    return this.enSerie(async () => {
      const b = this.almacen.de(uid, clienteId)
      if (b?.items.length && !pasoA) await this.aDescartados(uid, b)
      if (b && esEnVivo(b)) await this.borrarDelServidor(b)
      await this.almacen.soltar(uid, clienteId)
    })
  }

  private aDescartados(uid: string, b: Borrador) {
    return this.guardados.agregar({ id: `descartado:${b.localId}`, uid, clase: "descartado", borrador: b, motivo: "Lo descartaste." })
  }

  /** Vuelve a poner en el carrito un pedido guardado aparte. "ocupado" = ese cliente ya tiene otro en curso. */
  recuperar(uid: string, id: string): Promise<"ok" | "ocupado" | "no_esta"> {
    return this.enSerie(async () => {
      const g = this.guardados.uno(uid, id)
      if (!g) return "no_esta"
      await this.almacen.cargar()
      if (this.almacen.de(uid, g.borrador.clienteId)?.items.length) return "ocupado"
      // El descartado se borró del servidor: vuelve como pedido nuevo. El recuperado sigue siendo el mismo.
      await this.almacen.guardar(uid, g.clase === "recuperado" ? g.borrador : comoPedidoNuevo(g.borrador))
      await this.guardados.quitar(uid, id)
      return "ok"
    })
  }

  /** "Entendido" en un aviso (lo que no entró / lo de la oficina): pasa a Descartados, no se borra. */
  async visto(uid: string, id: string): Promise<void> {
    const g = this.guardados.uno(uid, id)
    if (!g) return
    await this.guardados.agregar({ ...g, id: `visto:${g.id}`, clase: "descartado", at: undefined })
    await this.guardados.quitar(uid, id)
  }

  /** Alta del cliente que el servidor rechazó (el pedido que la necesita no puede entrar sin ella). */
  private async altaRechazada(clienteId: string) {
    return (await this.rt.outbox.noEnviados()).find((o) => o.tipo === "cliente.crear" && o.estado === "rechazado" && (o.payload as { id?: string }).id === clienteId) ?? null
  }

  /** Reintentar un pedido que no se pudo enviar. Misma hora de captura: los precios son los que vio el vendedor. */
  reintentar(op: ItemOutbox): Promise<boolean> {
    return this.enSerie(async () => {
      const p = op.payload as OpPedido
      const alta = await this.altaRechazada(p.cliente_id)
      if (alta) await this.rt.outbox.reencolar(alta.key)
      const codigo = (op.resultado as { codigo?: string } | null)?.codigo
      if (codigo !== "PEDIDO_ELIMINADO") return !!(await this.rt.outbox.reencolar(op.key))
      // La oficina lo eliminó: va de nuevo, entero, como otro pedido
      const { equipo: _e, pedido_vivo_id: _v, quitados: _q, sin_cambios: _s, ...resto } = p
      const payload: OpPedido = {
        ...resto, local_id: uuidv4(), pedido_id: null, confirmar: true,
        items: p.items.map((i) => ({ ...i, detalle_id: null, precio_fijo: undefined })),
        vista: { ...p.vista, numero_pedido: null, estado: null },
      }
      return !!(await this.rt.outbox.reencolar(op.key, { tipo: "pedido.crear", payload, conservarCaptura: true }))
    })
  }

  /**
   * Volver a abrir en el carrito un pedido confirmado que no entró (o que todavía no salió).
   * "ocupado" = el cliente ya tiene otro a medio cargar; "enviando" = justo está saliendo.
   */
  async editar(uid: string, op: ItemOutbox): Promise<"ok" | "ocupado" | "enviando"> {
    await this.almacen.cargar()
    const p = op.payload as OpPedido
    const previo = this.almacen.de(uid, p.cliente_id)
    if (previo?.items.length && previo.localId !== p.local_id) return "ocupado"
    let b = borradorDeOperacion(p)
    const { codigo, datos } = (op.resultado ?? {}) as { codigo?: string; datos?: DatosRechazo | null }
    // Compartido y cerrado: lo mío que ya estaba adentro queda allá, sigue solo lo que faltó
    if (codigo === "PEDIDO_CERRADO" && datos?.compartido) b = conRechazo(b, codigo, "", { ...datos, pedido_id: datos.pedido_id ?? "compartido" })
    // La oficina lo eliminó o ya no se puede tocar: lo cargado sigue como pedido nuevo
    if (codigo === "PEDIDO_ELIMINADO" || (codigo === "PEDIDO_CERRADO" && !!p.en_vivo)) b = { ...comoPedidoNuevo(b), pedidoId: null, estadoPedido: null, condOriginal: null }
    const alta = await this.altaRechazada(p.cliente_id)
    if (alta) {
      const d = alta.payload as Record<string, unknown>
      const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "")
      b = { ...b, vivo: null, prospecto: { combos: [], datos: d, ficha: {
        lista_precio_id: s("lista_precio_id"), metodo_facturacion: s("metodo_facturacion"), lista_limpieza_id: s("lista_limpieza_id"), metodo_limpieza: s("metodo_limpieza"),
        lista_perf0_id: s("lista_perf0_id"), metodo_perf0: s("metodo_perf0"), lista_perf_plus_id: s("lista_perf_plus_id"), metodo_perf_plus: s("metodo_perf_plus"),
      } } }
    }
    return (await this.reabrir(uid, b, op.key)) ? "ok" : "enviando"
  }

  /** El pedido del servidor ya no está: lo cargado sigue como pedido nuevo. */
  seguirComoNuevo(uid: string, clienteId: string): Promise<void> {
    return this.enSerie(async () => {
      const b = this.almacen.de(uid, clienteId)
      if (b) await this.almacen.guardar(uid, comoPedidoNuevo(b))
    })
  }

  async cerrarAviso(uid: string, clienteId: string): Promise<void> {
    const b = this.almacen.de(uid, clienteId)
    if (b?.vivo?.aviso) await this.almacen.guardar(uid, { ...b, vivo: { ...b.vivo, aviso: null } })
  }

  /** Volver a editar un pedido confirmado que no salió. false = justo se está enviando. */
  reabrir(uid: string, b: Borrador, key: string): Promise<boolean> {
    return this.enSerie(async () => {
      // 1º el borrador (durable), 2º se retira la operación: si la app muere en el medio
      // quedan los dos y el servidor los une por local_id — nunca se pierde ni se duplica.
      await this.almacen.guardar(uid, b)
      if (await this.rt.outbox.retirar(key)) return true
      await this.almacen.soltar(uid, b.clienteId)
      return false
    })
  }

  /** Descartar un pedido confirmado que no salió (o que fue rechazado): con él, el "en_venta" que había subido. */
  descartarConfirmado(op: ItemOutbox): Promise<boolean> {
    return this.enSerie(async () => {
      const p = op.payload as OpPedido
      const uid = op.usuarioId ?? ""
      const b = borradorDeOperacion(p)
      await this.aDescartados(uid, b)
      if (!(await this.rt.outbox.retirar(op.key))) {
        await this.guardados.quitar(uid, `descartado:${b.localId}`)
        return false
      }
      const codigo = (op.resultado as { codigo?: string } | null)?.codigo
      if (p.en_vivo && codigo !== "PEDIDO_ELIMINADO" && codigo !== "PEDIDO_CERRADO") {
        await this.borrarDelServidor({ localId: p.local_id, clienteId: p.cliente_id, clienteNombre: p.vista.cliente_nombre, vivo: p.equipo ? { ...VIVO_VACIO, ...p.equipo } : null })
      }
      return true
    })
  }
}

const servicios = new WeakMap<Runtime, PedidoEnVivo>()
/** El servicio de esta app (lo arranca main.tsx; las pantallas usan el mismo). */
export function pedidoEnVivo(rt: Runtime): PedidoEnVivo {
  let s = servicios.get(rt)
  if (!s) {
    servicios.set(rt, (s = new PedidoEnVivo(rt, almacenBorradores(rt), resguardoDe(rt).guardados)))
    s.iniciar()
  }
  return s
}
