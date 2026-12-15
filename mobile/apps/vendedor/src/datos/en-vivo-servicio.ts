// Servicio que sube el pedido a medida que se carga (reglas: en-vivo.ts). Vive fuera de las
// pantallas: arranca con la app, así un pedido que quedó a medio cargar sube solo al volver
// la señal aunque la app se haya cerrado y nadie entre a ese pedido.

import type { ItemOutbox, Runtime } from "@gm/core"
import type { OpPedido } from "../datasets"
import { almacenBorradores, type AlmacenBorradores, type Borrador } from "./borradores"
import {
  comoPedidoNuevo, conCierre, conRechazo, conRespuesta, esEnVivo, firmaDe, hayQueBorrar, opsDe, planear,
  TIPO_DESCARTAR, TIPO_VIVO, VIVO_VACIO, type OpVivo, type ResultadoVivo,
} from "./en-vivo"
import { preciosAl } from "./precios"

/** Se juntan los toques de este rato en un guardado: en segundos en la oficina, sin un envío por toque. */
const ESPERA_MS = 900

export class PedidoEnVivo {
  private serie: Promise<unknown> = Promise.resolve()
  private reloj: ReturnType<typeof setTimeout> | null = null

  constructor(private rt: Runtime, private almacen: AlmacenBorradores, private esperaMs = ESPERA_MS, private vigencia: () => string | null = () => preciosAl(rt)) {}

  iniciar() {
    this.rt.outbox.onAplicado((item) => this.alAplicar(item))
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
      await this.procesarRechazos(uid)
      for (const b of this.almacen.deUsuario(uid)) await this.subir(uid, b.clienteId)
    })
  }

  private async subir(uid: string, clienteId: string): Promise<void> {
    // Dos vueltas alcanzan: si el guardado a reemplazar salió justo, la segunda encola detrás
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const b = this.almacen.de(uid, clienteId)
      if (!b) return
      const plan = planear(b, await this.rt.outbox.noEnviados(), this.vigencia())
      if (plan.accion === "nada") return
      if (plan.accion === "vaciar") {
        await this.borrarDelServidor(b)
        // Lo próximo que cargue es otro pedido: el anterior ya no existe
        const actual = this.almacen.de(uid, clienteId)
        if (actual?.localId === b.localId) await this.almacen.guardar(uid, comoPedidoNuevo(actual))
        return
      }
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

  /** Corre ANTES de que el guardado quede "enviado" (Outbox O9). */
  private async alAplicar(item: ItemOutbox) {
    if (item.tipo !== TIPO_VIVO || !item.usuarioId) return
    const op = item.payload as OpVivo
    const quedan = opsDe(await this.rt.outbox.noEnviados(), op.local_id).some((o) => o.key !== item.key)
    const b = this.almacen.deUsuario(item.usuarioId).find((x) => x.localId === op.local_id)
    if (b && item.resultado) await this.almacen.guardar(item.usuarioId, conRespuesta(b, op, item.resultado as ResultadoVivo, quedan))
  }

  /** Un guardado rechazado se cuenta en el pedido (no queda como "operación rechazada" suelta). */
  private async procesarRechazos(uid: string) {
    for (const o of await this.rt.outbox.noEnviados()) {
      if (o.tipo !== TIPO_VIVO || o.estado !== "rechazado" || o.usuarioId !== uid) continue
      const b = this.almacen.deUsuario(uid).find((x) => x.localId === (o.payload as OpVivo).local_id)
      if (b) await this.almacen.guardar(uid, conRechazo(b, (o.resultado as { codigo?: string } | null)?.codigo, o.error || "La oficina no pudo recibir este pedido."))
      await this.rt.outbox.descartar(o.key)
    }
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
      payload: { local_id: b.localId, pedido_id: b.vivo?.pedidoId ?? null, cliente_id: b.clienteId },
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
      await this.almacen.descartar(uid, clienteId)
    })
  }

  /** Descartar el pedido en curso: también el "en_venta" que ya subió (sin señal queda en la cola). */
  descartar(uid: string, clienteId: string): Promise<void> {
    return this.enSerie(async () => {
      const b = this.almacen.de(uid, clienteId)
      if (b && esEnVivo(b)) await this.borrarDelServidor(b)
      await this.almacen.descartar(uid, clienteId)
    })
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
      await this.almacen.descartar(uid, b.clienteId)
      return false
    })
  }

  /** Descartar un pedido confirmado que no salió (o que fue rechazado): con él, el "en_venta" que había subido. */
  descartarConfirmado(op: ItemOutbox): Promise<boolean> {
    return this.enSerie(async () => {
      if (!(await this.rt.outbox.retirar(op.key))) return false
      const p = op.payload as OpPedido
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
    servicios.set(rt, (s = new PedidoEnVivo(rt, almacenBorradores(rt))))
    s.iniciar()
  }
  return s
}
