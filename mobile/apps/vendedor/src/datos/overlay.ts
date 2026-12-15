// Overlay optimista (MOBILE.md §4.2): lo que ve el vendedor = réplica + sus
// operaciones que todavía no llegaron al servidor. Funciones PURAS (tests en
// packages/core/test/vendedor.test.ts). Cuando la operación se aplica, el servidor
// devuelve las filas actualizadas (parche de réplica) y el overlay deja de hacer falta.

import type { ItemOutbox } from "@gm/core"
import { redondear } from "@gm/formato"
import type {
  Cliente, ClienteViaje, CuentaCliente, OpBonificaciones, OpClienteEditar, OpCobroAnular, OpPedido, PedidoCompartido, PedidoDelViaje,
  PedidoVendedor, ViajeVendedor,
} from "../datasets"

const r2 = (n: number) => redondear(n)
const de = <P,>(ops: ItemOutbox[], tipo: string) => ops.filter((o) => o.tipo === tipo).map((o) => ({ op: o, p: o.payload as P }))
/** Una operación RECHAZADA no se aplicó ni se va a aplicar: no forma parte de lo que "va a pasar". */
const vivas = (ops: ItemOutbox[]) => ops.filter((o) => o.estado !== "rechazado")

// ─── Pedidos ─────────────────────────────────────────────────────────────────

export type EstadoLocal = "pendiente" | "enviando" | "rechazado"

/** Fila de "Mis pedidos": un pedido del servidor o uno tomado acá que todavía no salió. */
export interface PedidoVista {
  id: string
  numero_pedido: string | null
  fecha: string
  estado: string
  total: number
  cliente: { id: string; nombre: string } | null
  /** Tomado en este equipo y todavía no está en el servidor */
  local: null | { opKey: string; estado: EstadoLocal; error: string | null; payload: OpPedido; capturadoAt: string }
  /** Pedido del servidor con cambios hechos acá que todavía no salieron */
  cambios: null | { opKey: string; estado: EstadoLocal; error: string | null; payload: OpPedido }
  fila: PedidoVendedor | null
}

/** Lo que cargó el otro vendedor en un pedido compartido, en plata. */
export const totalDelOtro = (c: PedidoCompartido | null | undefined) => r2((c?.otros ?? []).reduce((s, o) => s + o.precio_final * o.cantidad, 0))

/**
 * El pedido compartido al que va lo que se carga para este cliente: el que ya conoce el equipo o,
 * si todavía no subió nada, al que el servidor lo va a sumar (mismo criterio: se_suma, el más nuevo).
 */
export function pedidoCompartidoDe(filas: PedidoVendedor[], clienteId: string, pedidoId: string | null | undefined): PedidoVendedor | null {
  const suyos = filas.filter((f) => f.pedido.compartido && f.pedido.cliente_id === clienteId)
  if (pedidoId) return suyos.find((f) => f.id === pedidoId) ?? null
  return suyos.filter((f) => f.pedido.compartido!.se_suma).sort((a, b) => b.pedido.created_at.localeCompare(a.pedido.created_at))[0] ?? null
}

export const idLocal = (localId: string) => `local:${localId}`
export const esIdLocal = (id: string | undefined) => !!id && id.startsWith("local:")

export function pedidosVisibles(filas: PedidoVendedor[], ops: ItemOutbox[]): PedidoVista[] {
  const eliminados = new Set(de<{ pedido_id: string }>(vivas(ops), "pedido.eliminar").map((x) => x.p.pedido_id))
  // Pedido en vivo (15/12/2026): el "en venta" que subió este equipo no se muestra aparte de
  // su confirmación pendiente, ni después de descartarlo
  const tapados = new Set<string>()
  for (const { p } of de<{ local_id: string; pedido_id?: string | null }>(vivas(ops), "pedido.descartar_vivo")) { tapados.add(p.local_id); if (p.pedido_id) tapados.add(p.pedido_id) }
  for (const { p } of de<OpPedido>(ops, "pedido.crear")) { tapados.add(p.local_id); if (p.pedido_vivo_id) tapados.add(p.pedido_vivo_id) }
  // La ÚLTIMA edición pendiente de cada pedido es la que vale (estado final)
  const ediciones = new Map<string, { op: ItemOutbox; p: OpPedido }>()
  for (const x of de<OpPedido>(ops, "pedido.editar")) if (x.p.pedido_id) ediciones.set(x.p.pedido_id, x)

  const out: PedidoVista[] = []
  for (const f of filas) {
    if (eliminados.has(f.id)) continue
    if (f.pedido.estado === "en_venta" && (tapados.has(f.id) || tapados.has(f.pedido.movil_local_id || ""))) continue
    const e = ediciones.get(f.id)
    out.push({
      id: f.id,
      numero_pedido: f.pedido.numero_pedido,
      fecha: f.pedido.fecha,
      estado: f.pedido.estado,
      total: e && e.op.estado !== "rechazado" ? r2(e.p.vista.total + totalDelOtro(f.pedido.compartido)) : Number(f.pedido.total) || 0,
      cliente: f.pedido.clientes ? { id: f.pedido.clientes.id, nombre: f.pedido.clientes.nombre } : null,
      local: null,
      cambios: e ? { opKey: e.op.key, estado: e.op.estado as EstadoLocal, error: e.op.error, payload: e.p } : null,
      fila: f,
    })
  }
  for (const { op, p } of de<OpPedido>(ops, "pedido.crear")) {
    out.push({
      id: idLocal(p.local_id),
      numero_pedido: null,
      fecha: op.capturadoAt.slice(0, 10),
      estado: "pendiente",
      total: p.vista.total,
      cliente: { id: p.cliente_id, nombre: p.vista.cliente_nombre },
      local: { opKey: op.key, estado: op.estado as EstadoLocal, error: op.error, payload: p, capturadoAt: op.capturadoAt },
      cambios: null,
      fila: null,
    })
  }
  // Más nuevo primero; los tomados acá (sin número todavía) arriba de todo
  return out.sort((a, b) => (a.local && !b.local ? -1 : !a.local && b.local ? 1 : 0) || (b.fila?.pedido.created_at || b.fecha).localeCompare(a.fila?.pedido.created_at || a.fecha))
}

/** Los "en venta" que este equipo está cargando ya se ven arriba como pedido a medio cargar: no se repiten. */
export function sinLosQueSeEstanCargando(pedidos: PedidoVista[], borradores: Array<{ localId: string; vivo?: { pedidoId: string | null } | null }>): PedidoVista[] {
  const propios = new Set(borradores.flatMap((b) => [b.localId, b.vivo?.pedidoId]).filter((x): x is string => !!x))
  return pedidos.filter((p) => !p.fila || p.estado !== "en_venta" || !(propios.has(p.id) || propios.has(p.fila.pedido.movil_local_id || "")))
}

// ─── Clientes ────────────────────────────────────────────────────────────────

const CLIENTE_VACIO: Omit<Cliente, "id" | "nombre"> = {
  razon_social: null, cuit: null, codigo_cliente: null, direccion: null, localidad: null, localidad_id: null, provincia: null, telefono: null, mail: null,
  condicion_iva: null, condicion_pago: null, condicion_entrega: null, metodo_facturacion: null, vendedor_id: null, lista_precio_id: null, lista: null,
  saldo_actual: 0, saldo_proyectado: 0, pagos_sin_rendir: 0, bonificaciones: { viajante: {}, mercaderia: {} },
}

function conEdiciones(c: Cliente, ops: ItemOutbox[]): Cliente {
  let out = c
  for (const { p } of de<OpClienteEditar>(vivas(ops), "cliente.editar")) {
    if (p.cliente_id !== c.id) continue
    const cambios: Record<string, unknown> = {}
    for (const [campo, v] of Object.entries(p.cambios)) cambios[campo] = v.despues
    out = { ...out, ...cambios }
  }
  for (const { p } of de<OpBonificaciones>(vivas(ops), "cliente.bonificaciones")) {
    if (p.cliente_id === c.id) out = { ...out, bonificaciones: { viajante: { ...p.viajante }, mercaderia: { ...p.mercaderia } } }
  }
  return out
}

/** Plata cobrada acá y todavía sin enviar, por cliente (para el saldo proyectado del listado). */
function cobradoSinEnviar(ops: ItemOutbox[]): Map<string, { monto: number; cantidad: number }> {
  const m = new Map<string, { monto: number; cantidad: number }>()
  for (const { p } of de<any>(vivas(ops), "cobro.registrar")) {
    for (const c of p.clientes || []) {
      const monto = montoDeCobro(c)
      const a = m.get(c.cliente_id) || { monto: 0, cantidad: 0 }
      m.set(c.cliente_id, { monto: a.monto + monto, cantidad: a.cantidad + 1 })
    }
  }
  return m
}

/** Lo que un cobro va a descontar del saldo al confirmarse (= lo que proyecta el servidor). */
function montoDeCobro(c: any): number {
  const suma = (l: any[] | undefined) => (l || []).reduce((s, x) => s + Number(x.monto || 0), 0)
  // Servidor (lib/cuenta-corriente/saldo.ts): proyectado = real − (monto del pago + 10% contado +
  // ajuste) − devoluciones en proceso. El monto del pago es imputado + anticipos + a cuenta −
  // bonificación − ajuste − créditos − devoluciones descontadas; la devolución en sí ya baja el
  // proyectado por su cuenta (una sola vez) ⇒ el cobro baja:
  return r2(suma(c.imputaciones) + suma(c.pedidos) + Number(c.pago_a_cuenta || 0) - suma(c.creditos) - suma(c.devoluciones))
}

/** Valor de una devolución sin enviar: el que calculó el equipo al cargarla (regla del servidor); APK viejas: bruto. */
const valorDevolucionLocal = (p: any) =>
  p.valor_estimado != null ? r2(Number(p.valor_estimado)) : r2((p.items || []).reduce((s: number, i: any) => s + Number(i.cantidad || 0) * Number(i.precio_venta_original || 0), 0))

/** Devoluciones cargadas acá sin enviar, por cliente: ya descuentan del proyectado (regla del dueño 16/10). */
function devueltoSinEnviar(ops: ItemOutbox[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const { p } of de<any>(vivas(ops), "devolucion.registrar")) {
    const total = valorDevolucionLocal(p)
    m.set(p.cliente_id, r2((m.get(p.cliente_id) || 0) + total))
  }
  return m
}

export function clientesVisibles(filas: Cliente[], ops: ItemOutbox[]): Cliente[] {
  const cobrado = cobradoSinEnviar(ops)
  const devuelto = devueltoSinEnviar(ops)
  const ids = new Set(filas.map((c) => c.id))
  const out = filas.map((c) => {
    let e = conEdiciones(c, ops)
    const k = cobrado.get(c.id)
    if (k) e = { ...e, saldo_proyectado: r2(e.saldo_proyectado - k.monto), pagos_sin_rendir: e.pagos_sin_rendir + k.cantidad }
    const d = devuelto.get(c.id)
    if (d) e = { ...e, saldo_proyectado: r2(e.saldo_proyectado - d) }
    return e
  })
  for (const { p } of de<any>(vivas(ops), "cliente.crear")) {
    if (ids.has(p.id)) continue
    // P2-10: como lo guarda el servidor (lib/clientes/nombre-cliente.ts → limpiarNombreCliente):
    // sin espacios de más y en MAYÚSCULAS; así no cambia de golpe cuando llega el parche
    const nombre = String(p.nombre || p.razon_social || "").replace(/\s+/g, " ").trim().toLocaleUpperCase("es-AR")
    out.push(conEdiciones({ ...CLIENTE_VACIO, ...p, id: p.id, nombre, sinEnviar: true }, ops))
  }
  return out.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
}

// ─── Cuenta corriente ────────────────────────────────────────────────────────

/**
 * Cuenta corriente + cobros/devoluciones hechos acá sin enviar. Lo cobrado sin señal
 * se RESERVA igual que hace el servidor con `en_cobro`: sin esto el vendedor podría
 * cobrar dos veces el mismo comprobante antes de recuperar la red.
 */
export function cuentaVisible(cc: CuentaCliente, ops: ItemOutbox[], marcaContado = "[10% CONTADO]"): CuentaCliente {
  const anulando = new Set(de<OpCobroAnular>(vivas(ops), "cobro.anular").map((x) => x.p.pago_id))
  // Un cobro anulado acá deja de bajar el proyectado: el cliente vuelve a deber (aprox. por el
  // monto; el 10% y el ajuste exactos llegan con la próxima sincronización)
  const vuelve = cc.pagos_recientes.filter((p) => anulando.has(p.id) && p.estado !== "confirmado").reduce((s, p) => s + Number(p.monto || 0), 0)
  let out: CuentaCliente = {
    ...cc,
    pagos_recientes: cc.pagos_recientes.filter((p) => !anulando.has(p.id)),
    cliente: vuelve ? { ...cc.cliente, saldo_proyectado: r2(Number(cc.cliente.saldo_proyectado ?? cc.cliente.saldo_actual) + vuelve) } : cc.cliente,
  }

  for (const { op, p } of de<any>(vivas(ops), "cobro.registrar")) {
    for (const c of (p.clientes || []).filter((x: any) => x.cliente_id === cc.id)) {
      const contado = String(p.observaciones || "").includes(marcaContado)
      const imp = new Map<string, number>((c.imputaciones || []).map((i: any) => [i.comprobante_id, Number(i.monto) || 0]))
      const ped = new Map<string, any>((c.pedidos || []).map((x: any) => [x.pedido_id, x]))
      const dev = new Map<string, number>((c.devoluciones || []).map((d: any) => [d.devolucion_id, Number(d.monto) || 0]))
      const cred = new Map<string, number>((c.creditos || []).map((x: any) => [`${x.tipo}:${x.id}`, Number(x.monto) || 0]))
      const totalMetodos = (p.metodos || []).reduce((s: number, m: any) => s + Number(m.monto || 0), 0)
      out = {
        ...out,
        comprobantes: out.comprobantes.map((k) =>
          imp.has(k.id) ? { ...k, en_cobro: r2(k.en_cobro + imp.get(k.id)!), en_cobro_contado: r2(k.en_cobro_contado + (contado ? imp.get(k.id)! : 0)) } : k,
        ),
        pedidos_cobro: out.pedidos_cobro.map((k) => (ped.has(k.id) ? { ...k, anticipo_pago_id: `local:${op.key}`, cobrable: false, pago_contado_10: !!ped.get(k.id).contado } : k)),
        devoluciones_pendientes: out.devoluciones_pendientes.map((d) => (dev.has(d.id) ? { ...d, restante: Math.max(0, r2(d.restante - dev.get(d.id)!)) } : d)),
        creditos: out.creditos.map((k) => (cred.has(`nc:${k.id}`) ? { ...k, saldo_pendiente: Math.min(0, r2(k.saldo_pendiente + cred.get(`nc:${k.id}`)!)) } : k)),
        a_cuenta: out.a_cuenta.map((k) => (cred.has(`ac:${k.pago_id}`) ? { ...k, disponible: Math.max(0, r2(k.disponible - cred.get(`ac:${k.pago_id}`)!)) } : k)),
        pagos_recientes: [
          { id: `local:${op.key}`, fecha_pago: op.capturadoAt.slice(0, 10), monto: r2(totalMetodos), estado: "sin_enviar", forma_pago: null, verificado: false, eliminable: false },
          ...out.pagos_recientes,
        ],
        cliente: { ...out.cliente, saldo_proyectado: r2(Number(out.cliente.saldo_proyectado ?? out.cliente.saldo_actual) - montoDeCobro(c)) },
      }
    }
  }
  for (const { p } of de<any>(vivas(ops), "devolucion.registrar")) {
    if (p.cliente_id !== cc.id || out.devoluciones_pendientes.some((d) => d.id === p.id)) continue
    const total = valorDevolucionLocal(p)
    out = {
      ...out,
      devoluciones_pendientes: [{ id: p.id, numero_devolucion: "Sin enviar", pedido_id: p.pedido_id ?? null, monto_total: total, restante: total }, ...out.devoluciones_pendientes],
      // Ya descuenta del proyectado (regla del dueño 16/10), igual que en el servidor
      cliente: { ...out.cliente, saldo_proyectado: r2(Number(out.cliente.saldo_proyectado ?? out.cliente.saldo_actual) - total) },
    }
  }
  return out
}

/** Cuenta corriente vacía de un cliente dado de alta acá (o que todavía no se descargó). */
export function cuentaVacia(c: Cliente): CuentaCliente {
  return { id: c.id, cliente: c, comprobantes: [], creditos: [], a_cuenta: [], total_a_favor: 0, pedidos_cobro: [], devoluciones_pendientes: [], pagos_recientes: [], comprados: [], habituales: [] }
}

// ─── Viajes ──────────────────────────────────────────────────────────────────

/**
 * Pedidos levantados acá para un viaje del calendario y todavía sin enviar: ya se ven en el
 * viaje (en su cliente) y suman a "mis pedidos" del resumen.
 */
export function viajesVisibles(filas: ViajeVendedor[], ops: ItemOutbox[]): ViajeVendedor[] {
  const locales = de<OpPedido>(vivas(ops), "pedido.crear").filter((x) => !!x.p.viaje_id)
  if (!locales.length) return filas
  return filas.map((v): ViajeVendedor => {
    const mios = locales.filter((x) => x.p.viaje_id === v.id)
    if (!mios.length) return v
    const nuevo = (x: (typeof mios)[number]): PedidoDelViaje => ({ id: `local:${x.p.local_id}`, numero_pedido: null, estado: "pendiente", total: x.p.vista?.total ?? 0, cliente_id: x.p.cliente_id, sinEnviar: true })
    const total = mios.reduce((s, x) => s + (x.p.vista?.total ?? 0), 0)
    const resumen = { ...v.resumen, mis_pedidos: v.resumen.mis_pedidos + mios.length, mis_total: r2(v.resumen.mis_total + total) }
    const clientes = v.clientes?.map((c): ClienteViaje => {
      const suyos = mios.filter((x) => x.p.cliente_id === c.id)
      return suyos.length ? { ...c, pedidos: [...c.pedidos, ...suyos.map(nuevo)] } : c
    })
    const totales = v.totales && { ...v.totales, pedidos: v.totales.pedidos + mios.length, total: r2(v.totales.total + total) }
    return { ...v, resumen, ...(v.viaje ? { viaje: { ...v.viaje, mis_pedidos: resumen.mis_pedidos, mis_total: resumen.mis_total } } : {}), clientes, totales }
  })
}
