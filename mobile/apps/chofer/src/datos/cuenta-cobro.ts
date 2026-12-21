// La CUENTA de un cliente dentro de un cobro: qué se le cobra (comprobantes, anticipos a pedidos
// sin facturar), con qué descuentos (10 % contado, devoluciones como crédito) y cuánto suma.
// Funciones PURAS (tests en packages/core/test/chofer-cuenta-cobro.test.ts): la misma lógica
// sirve para el cliente de la parada y para cada cliente AGREGADO a un cobro conjunto.

import { anticiposDeSeleccion, PEDIDO_PREFIX, pedidosContadoAEnviar, pedidosContadoAlAplicarTodo } from "@gm/cobro"
import { fecha, hoyISO, redondear } from "@gm/formato"
import { origenDesdeComprado, valorDevolucionConOrigen, valorPorRenglon, type CompradoConOrigen, type OrigenDevolucion } from "@gm/vendedor"
import type { ComprobanteCobro, ComprobanteRef, CondicionesCobro, CuentaCobro, MovimientoComprobante, PedidoCobro } from "../datasets"

const r2 = (n: number) => redondear(n)
const TIPOS_BONIFICABLES = ["FA", "FB", "FC", "PRES"]

/** Lo que el chofer eligió para UN cliente. Serializable (se guarda tal cual en el estado de la pantalla). */
export interface EstadoCuenta {
  /** { comprobante_id | "pedido:<id>": monto } */
  sel: Record<string, number>
  /** Pedidos sin facturar con el check de 10 % */
  contadoPedidos: string[]
  contadoGeneral: boolean
  incluirDevoluciones: boolean
  /** Plata que se le toma a cuenta, sin imputar (solo clientes agregados) */
  aCuenta: number
}
export const estadoCuentaVacio = (): EstadoCuenta => ({ sel: {}, contadoPedidos: [], contadoGeneral: false, incluirDevoluciones: true, aCuenta: 0 })

/** Los datos de la réplica que hacen falta para cobrarle a un cliente. */
export interface DatosCuenta {
  cobro: CuentaCobro
  /** P2-31: tipo y número de los comprobantes de origen de las devoluciones (ausente = réplica vieja) */
  comprobantes_ref?: ComprobanteRef[] | null
  /** 03/11: lo que ya le restó al total de cada comprobante (ausente = réplica vieja) */
  cuenta_comprobantes?: Record<string, MovimientoComprobante[]> | null
  /** Condiciones de pago (19/11): ausente = réplica vieja */
  condiciones?: CondicionesCobro | null
  devoluciones: Array<{
    id: string
    monto_total: number
    valor_cobro?: number
    /** La factura de origen ya tenía el 10 % contado: el valor ya viene neto */
    aplica_10?: boolean
    estado: string
    local?: boolean
    numero_devolucion?: string
    devoluciones_detalle?: Array<{ cantidad: number; precio_venta_original: number; comprobante_venta_id?: string | null; estado_renglon?: string | null; bonificado_contado?: boolean | null; articulos?: { sku: string | null; descripcion: string } | null }>
  }>
}

/**
 * #26: una devolución que todavía no tiene su NC, contra un comprobante que se cobra CONTADO en este
 * cobro, el servidor la termina revirtiendo al 90 % (la base del 10 % es lo que el cliente se queda:
 * total − devuelto, `devueltoPorComprobante`). Entonces el 10 % de ESE comprobante baja en el 10 % de
 * lo devuelto contra él. Ej.: PRES $100.000, devolución $10.000 → se cobran $81.000, no $80.000.
 * Devuelve, por comprobante, el valor de lo devuelto contra él (renglón por renglón, a su valor).
 * Una devolución que ya vino neta del 10 % (`aplica_10`) o sin origen por renglón (réplica vieja) no cuenta.
 * En una devolución mixta (renglones con y sin contado en origen) se decide POR RENGLÓN (revisión 27/10):
 * los renglones cuya factura ya tuvo el 10 % no cuentan; los demás sí.
 */
export function devueltoSinNcPorComprobante(devoluciones: DatosCuenta["devoluciones"]): Map<string, number> {
  const out = new Map<string, number>()
  for (const d of devoluciones) {
    if (d.aplica_10) continue
    const renglones = (d.devoluciones_detalle ?? []).filter((x) => x.estado_renglon !== "rechazado")
    const bruto = renglones.reduce((s, x) => s + (Number(x.cantidad) || 0) * (Number(x.precio_venta_original) || 0), 0)
    if (!(bruto > 0)) continue
    const valor = valorDeDevolucion(d)
    for (const x of renglones) {
      if (!x.comprobante_venta_id || x.bonificado_contado) continue
      const parte = (valor * (Number(x.cantidad) || 0) * (Number(x.precio_venta_original) || 0)) / bruto
      out.set(x.comprobante_venta_id, r2((out.get(x.comprobante_venta_id) ?? 0) + parte))
    }
  }
  return out
}

/**
 * Valor de una devolución cargada en el equipo (= servidor, regla del dueño 21/10/2026): cada
 * renglón tal cual fue facturado en su comprobante de origen — neto e IVA del renglón,
 * percepción IVA si esa factura la llevó, IIBB vigente del cliente, −10 % si fue contado.
 * Misma función que la app Vendedor y que la NC (valorDevolucionConOrigen).
 */
export function valorEstimadoDevolucion(
  items: Array<{ cantidad: number; precio_venta_original: number; comprobante_venta_id?: string | null; origen_comp?: OrigenDevolucion | null }>,
  comprados: Array<Partial<CompradoConOrigen> & { comprobante_venta_id: string | null; tipo_comprobante: string }>,
  alicuotaIIBB = 0,
): number {
  return valuarDevolucion(items, comprados, alicuotaIIBB).total
}

/** Ídem, con lo que descuenta cada renglón (la suma da el total al centavo). */
export function valuarDevolucion(
  items: Parameters<typeof valorEstimadoDevolucion>[0],
  comprados: Parameters<typeof valorEstimadoDevolucion>[1],
  alicuotaIIBB = 0,
): { total: number; porRenglon: number[] } {
  const renglones = items.map((i) => {
    const c = comprados.find((x) => x.comprobante_venta_id && x.comprobante_venta_id === i.comprobante_venta_id)
    const origen = i.origen_comp ?? (c ? origenDesdeComprado({ numero_comprobante: "", ultimo_precio: Number(i.precio_venta_original) || 0, ...c }) : null)
    return { cantidad: Number(i.cantidad) || 0, precio_venta_original: Number(i.precio_venta_original) || 0, origen }
  })
  const v = valorDevolucionConOrigen(renglones, alicuotaIIBB)
  return { total: v.total, porRenglon: valorPorRenglon(v, renglones.map((r) => !!r.origen?.fiscal)) }
}

/** Lo que una devolución descuenta en el cobro: su valor con la regla única (−10 % si la factura fue contado); el bruto solo en réplicas viejas. */
export const valorDeDevolucion = (d: { monto_total: number; valor_cobro?: number }) => r2(Number(d.valor_cobro ?? d.monto_total) || 0)

/**
 * NC del 10 % contado que le corresponde a un comprobante seleccionado (regla del dueño 07/10/2026):
 * el 10 % del TOTAL del comprobante, una sola vez, aunque el pago sea parcial. `nc_contado` lo manda
 * el servidor con esa regla (0 = ya la tiene o no bonifica). Réplica vieja sin `nc_contado`: regla
 * anterior (solo si se salda completo), que es lo que esas APK también mostraban.
 */
export function ncContadoDe(cp: ComprobanteCobro, imputado: number, dtosHechos: Set<string>): number {
  if (!(imputado > 0.005) || dtosHechos.has(cp.id)) return 0
  if (!TIPOS_BONIFICABLES.includes(String(cp.tipo_comprobante || "").toUpperCase())) return 0
  if (cp.nc_contado !== undefined) return r2(Number(cp.nc_contado) || 0)
  return Math.abs(imputado - cp.saldo_pendiente) < 0.01 ? r2(cp.total_factura * 0.1) : 0
}

/** Saldo cobrable HOY: el del comprobante menos lo que ya está en un cobro hecho acá sin enviar. */
export const saldoCobrable = (cp: ComprobanteCobro) => Math.max(0, r2(cp.saldo_pendiente - (cp.en_cobro || 0)))
export const montoAnticipo = (p: PedidoCobro, contado: boolean) => (contado ? r2(p.total * 0.9) : p.total)

/** Agrupa los comprobantes por pedido (= ComprobantesSelector de la web). */
export function agruparCuenta(cobro: CuentaCobro) {
  const vivos = new Set(cobro.pedidos.map((p) => p.id))
  const compsPorPedido = new Map<string, ComprobanteCobro[]>()
  const sinPedido: ComprobanteCobro[] = []
  for (const c of cobro.comprobantes) {
    if (c.pedido_id && vivos.has(c.pedido_id)) {
      if (!compsPorPedido.has(c.pedido_id)) compsPorPedido.set(c.pedido_id, [])
      compsPorPedido.get(c.pedido_id)!.push(c)
    } else sinPedido.push(c)
  }
  const facturados = new Set(cobro.pedidos_facturados)
  const pedidosSinFacturar = cobro.pedidos.filter((p) => !compsPorPedido.has(p.id) && !facturados.has(p.id))
  const esSaldado = (p: PedidoCobro) => facturados.has(p.id) && !compsPorPedido.has(p.id)
  return { compsPorPedido, sinPedido, pedidosSinFacturar, esSaldado }
}

/**
 * P2-29 (28/10, CHEN): la devolución queda atada a SU comprobante (renglón → comprobante_venta_id) y
 * el servidor imputa el cobro a lo seleccionado. Si se resta en un cobro que no incluye ese
 * comprobante, el comprobante cobrado queda debiendo lo devuelto. Entonces una devolución resta en
 * este cobro solo si TODOS sus comprobantes de origen QUE SE PUEDEN COBRAR ACÁ están seleccionados.
 * Los que no están en la cuenta (ya pagados, o el respaldo 0002-00000001 del "sistema viejo", C8)
 * no la frenan: lo devuelto contra ellos es crédito. Sin origen por renglón (réplica vieja o
 * devolución sin comprobante) se resta como antes.
 */
export function comprobantesDeDevolucion(d: DatosCuenta["devoluciones"][number]): string[] {
  const renglones = (d.devoluciones_detalle ?? []).filter((x) => x.estado_renglon !== "rechazado")
  return [...new Set(renglones.map((x) => x.comprobante_venta_id).filter((x): x is string => !!x))]
}
export function devolucionAplica(d: DatosCuenta["devoluciones"][number], sel: Record<string, number>, cobro?: CuentaCobro | null): boolean {
  const cobrables = cobro ? new Set(cobro.comprobantes.map((c) => c.id)) : null
  return comprobantesDeDevolucion(d).filter((id) => !cobrables || cobrables.has(id)).every((id) => (sel[id] ?? 0) > 0.005)
}

/** "PRES 0001-00000028"; el respaldo, "sistema viejo"; uno que no está en la cuenta ni en la réplica, "un comprobante ya pagado". */
export function etiquetaComprobante(cobro: CuentaCobro, id: string, refs?: ComprobanteRef[] | null): string {
  const c = cobro.comprobantes.find((x) => x.id === id) ?? refs?.find((x) => x.id === id)
  if (c?.numero_comprobante === "0002-00000001") return "la devolución del sistema viejo (la revisa la oficina)"
  return c ? `${c.tipo_comprobante} ${c.numero_comprobante}${cobro.comprobantes.some((x) => x.id === id) ? "" : " (ya pagado)"}` : "un comprobante ya pagado"
}

export interface ResumenCuenta {
  totalImputado: number
  bonificacionEstimada: number
  /** 10 % contado de ESTE cobro, por comprobante (para su resumen de cuenta) */
  bonificacionPorComprobante: Record<string, number>
  devTotal: number
  /** P2-29: devoluciones pendientes que NO restan en este cobro (su comprobante no está seleccionado) */
  devNoAplicadas: number
  /** Lo que hay que entregar por este cliente: seleccionado − devoluciones − 10 % + a cuenta */
  totalCobro: number
  haySeleccion: boolean
  // Lo que viaja al servidor
  imputaciones: Array<{ comprobante_id: string; monto_imputado: number }>
  devolucion_ids: string[]
  pedidos_contado: string[]
  pedidos_anticipo: Array<{ pedido_id: string; monto: number }>
  contado_general: boolean
}

export function resumenCuenta(datos: DatosCuenta | null | undefined, e: EstadoCuenta): ResumenCuenta {
  const comprobantes = datos?.cobro.comprobantes ?? []
  const dtosHechos = new Set(datos?.cobro.dtos_hechos ?? [])
  const pendientes = (datos?.devoluciones ?? []).filter((d) => d.estado === "pendiente")
  // P2-29: solo las devoluciones cuyos comprobantes se cobran acá
  const devPendientes = pendientes.filter((d) => devolucionAplica(d, e.sel, datos?.cobro))
  let bonificacion = 0
  const bonificacionPorComprobante: Record<string, number> = {}
  if (e.contadoGeneral) {
    // #26: lo devuelto en este cobro (sin NC todavía) no lleva el 10 %: sale de la base de su comprobante
    const devueltoSinNc = e.incluirDevoluciones ? devueltoSinNcPorComprobante(devPendientes) : new Map<string, number>()
    for (const cp of comprobantes) {
      const nc = ncContadoDe(cp, e.sel[cp.id] ?? 0, dtosHechos)
      const b = nc > 0 ? r2(Math.max(0, nc - r2((devueltoSinNc.get(cp.id) ?? 0) * 0.1))) : 0
      if (b > 0) bonificacionPorComprobante[cp.id] = b
      bonificacion += b
    }
  }
  bonificacion = r2(bonificacion)
  const totalImputado = r2(Object.values(e.sel).reduce((s, v) => s + v, 0))
  // Las devoluciones descuentan por su VALOR (= la NC futura), no por el bruto
  const devTotal = e.incluirDevoluciones ? r2(devPendientes.reduce((s, d) => s + valorDeDevolucion(d), 0)) : 0
  const aCuenta = Math.max(0, r2(Number(e.aCuenta) || 0))
  return {
    totalImputado,
    bonificacionEstimada: bonificacion,
    bonificacionPorComprobante,
    devTotal,
    devNoAplicadas: pendientes.length - devPendientes.length,
    totalCobro: r2(Math.max(0, r2(totalImputado - devTotal - bonificacion)) + aCuenta),
    haySeleccion: Object.keys(e.sel).length > 0,
    // Imputaciones = solo comprobantes reales. "pedido:<id>" son anticipos → quedan a cuenta.
    imputaciones: Object.entries(e.sel).filter(([k, monto]) => monto > 0 && !k.startsWith(PEDIDO_PREFIX)).map(([comprobante_id, monto_imputado]) => ({ comprobante_id, monto_imputado })),
    devolucion_ids: e.incluirDevoluciones ? devPendientes.map((d) => d.id) : [],
    // 10 % sobre pedidos sin facturar: solo los SELECCIONADOS (el servidor marca solo esos)
    pedidos_contado: pedidosContadoAEnviar(e.contadoPedidos, e.sel),
    pedidos_anticipo: anticiposDeSeleccion(e.sel),
    contado_general: e.contadoGeneral && bonificacion > 0,
  }
}

// ─── Cambios de selección (devuelven un estado nuevo) ────────────────────────

const conSel = (e: EstadoCuenta, key: string, monto: number | null): EstadoCuenta => {
  const sel = { ...e.sel }
  if (monto === null) delete sel[key]
  else sel[key] = monto
  return { ...e, sel }
}

export const fijarMonto = (e: EstadoCuenta, cp: ComprobanteCobro, monto: number): EstadoCuenta => conSel(e, cp.id, Math.min(Math.max(0, monto || 0), saldoCobrable(cp)))

export const alternarComprobante = (e: EstadoCuenta, cp: ComprobanteCobro): EstadoCuenta => conSel(e, cp.id, e.sel[cp.id] !== undefined ? null : saldoCobrable(cp))

export function alternarGrupo(e: EstadoCuenta, comps: ComprobanteCobro[]): EstadoCuenta {
  const todos = comps.every((c) => e.sel[c.id] !== undefined)
  const sel = { ...e.sel }
  for (const c of comps) {
    if (todos) delete sel[c.id]
    else if (saldoCobrable(c) > 0.005) sel[c.id] = saldoCobrable(c)
  }
  return { ...e, sel }
}

/** El 10 % es SOLO de lo seleccionado: con "10% contado a todo" activo, el pedido que se selecciona lo recibe; el que se deselecciona lo pierde. */
export function alternarAnticipo(e: EstadoCuenta, p: PedidoCobro): EstadoCuenta {
  const estaba = e.sel[PEDIDO_PREFIX + p.id] !== undefined
  const tenia = e.contadoPedidos.includes(p.id)
  const conContado = !estaba && (e.contadoGeneral ? true : tenia)
  const contadoPedidos = conContado === tenia ? e.contadoPedidos : conContado ? [...e.contadoPedidos, p.id] : e.contadoPedidos.filter((x) => x !== p.id)
  return conSel({ ...e, contadoPedidos }, PEDIDO_PREFIX + p.id, estaba ? null : montoAnticipo(p, conContado))
}

export function alternarContadoPedido(e: EstadoCuenta, p: PedidoCobro): EstadoCuenta {
  const tenia = e.contadoPedidos.includes(p.id)
  const out = { ...e, contadoPedidos: tenia ? e.contadoPedidos.filter((x) => x !== p.id) : [...e.contadoPedidos, p.id] }
  return e.sel[PEDIDO_PREFIX + p.id] !== undefined ? conSel(out, PEDIDO_PREFIX + p.id, montoAnticipo(p, !tenia)) : out
}

/**
 * Pedidos de ESTE viaje primero; el resto queda plegado en "Debe de antes" (dueño, 21/10/2026: el
 * chofer está en la puerta con el cliente, lo de hoy tiene que estar arriba). Los saldados no se listan
 * entre los del viaje (no hay nada que cobrarles).
 */
export function separarPorViaje(cobro: CuentaCobro, pedidosViaje: string[]): { delViaje: PedidoCobro[]; anteriores: PedidoCobro[] } {
  const ids = new Set(pedidosViaje)
  return {
    delViaje: cobro.pedidos.filter((p) => ids.has(p.id)),
    anteriores: cobro.pedidos.filter((p) => !ids.has(p.id)),
  }
}

export function clavesDeLaCuenta(cobro: CuentaCobro): string[] {
  return [...cobro.comprobantes.map((c) => c.id), ...agruparCuenta(cobro).pedidosSinFacturar.map((p) => PEDIDO_PREFIX + p.id)]
}

export function alternarTodo(e: EstadoCuenta, cobro: CuentaCobro): EstadoCuenta {
  const claves = clavesDeLaCuenta(cobro)
  const todo = claves.length > 0 && claves.every((k) => e.sel[k] !== undefined)
  if (todo) return { ...e, sel: {}, contadoPedidos: [] }
  const { pedidosSinFacturar } = agruparCuenta(cobro)
  // Con "10% contado a todo" activo, todo lo que se selecciona lo recibe
  const contadoPedidos = e.contadoGeneral ? pedidosSinFacturar.map((p) => p.id) : e.contadoPedidos
  const sel = { ...e.sel }
  for (const c of cobro.comprobantes) sel[c.id] = saldoCobrable(c)
  for (const p of pedidosSinFacturar) sel[PEDIDO_PREFIX + p.id] = montoAnticipo(p, contadoPedidos.includes(p.id))
  return { ...e, sel, contadoPedidos }
}

export function alternarContadoTodo(e: EstadoCuenta, cobro: CuentaCobro): EstadoCuenta {
  const activar = !e.contadoGeneral
  const { pedidosSinFacturar } = agruparCuenta(cobro)
  // Solo a los pedidos SELECCIONADOS para cobrar — nunca a toda la lista (@gm/cobro)
  const contadoPedidos = pedidosContadoAlAplicarTodo(activar, pedidosSinFacturar.map((p) => p.id), e.sel)
  const sel = { ...e.sel }
  for (const p of pedidosSinFacturar) if (sel[PEDIDO_PREFIX + p.id] !== undefined) sel[PEDIDO_PREFIX + p.id] = montoAnticipo(p, activar)
  return { ...e, sel, contadoPedidos, contadoGeneral: activar }
}

/**
 * Resumen de cuenta de un comprobante (pedido de Juan, 03/11/2026): en vez del saldo suelto,
 *   Presupuesto 0001-00000035   339.161,76
 *   Devolución DEV-00001         −8.105,08
 *   Total                       331.056,68
 *   10 % contado               −33.105,67   (el de este cobro, si se marcó)
 *   Pago 28/10                 −100.000,00
 *   Debe                        197.951,01
 * Lo que no cierra contra el saldo del servidor queda como "Otros ajustes" (la cuenta siempre da).
 * null = no hay nada que explicar (el saldo es el total).
 */
export interface RenglonResumen { concepto: string; monto: number; total?: boolean }
export function resumenComprobante(cp: ComprobanteCobro, movs: MovimientoComprobante[] | null | undefined, contadoEsteCobro = 0, nombre = `${cp.tipo_comprobante} ${cp.numero_comprobante}`): RenglonResumen[] | null {
  const lista = movs ?? []
  const enCobro = r2(cp.en_cobro || 0)
  if (!lista.length && !(contadoEsteCobro > 0) && !(enCobro > 0.005)) return null
  const cuando = (m: MovimientoComprobante) => (m.tipo === "pago" && m.fecha ? `${m.concepto.replace(/^Pago/, `Pago ${fecha(m.fecha).slice(0, 5)}`)}` : m.concepto)
  const out: RenglonResumen[] = [{ concepto: nombre, monto: r2(cp.total_factura) }]
  const devs = lista.filter((m) => m.tipo === "devolucion")
  for (const m of devs) out.push({ concepto: cuando(m), monto: -m.monto })
  if (devs.length) out.push({ concepto: "Total", monto: r2(cp.total_factura - devs.reduce((s, m) => s + m.monto, 0)), total: true })
  for (const m of lista.filter((x) => x.tipo === "contado")) out.push({ concepto: cuando(m), monto: -m.monto })
  if (contadoEsteCobro > 0) out.push({ concepto: "10 % contado", monto: -r2(contadoEsteCobro) })
  for (const m of lista.filter((x) => x.tipo === "pago" || x.tipo === "credito")) out.push({ concepto: cuando(m), monto: -m.monto })
  const otros = r2(cp.total_factura - lista.reduce((s, m) => s + m.monto, 0) - cp.saldo_pendiente)
  if (Math.abs(otros) > 0.01) out.push({ concepto: "Otros ajustes", monto: -otros })
  if (enCobro > 0.005) out.push({ concepto: "En otro cobro sin confirmar", monto: -enCobro })
  out.push({ concepto: "Debe", monto: r2(Math.max(0, saldoCobrable(cp) - contadoEsteCobro)), total: true })
  return out
}

/**
 * Condiciones de pago, fase 4 (19/11/2026): vencimiento de un comprobante para el cobro.
 * "Vence 25/11/2026" o "VENCIDO 10/11/2026" (vencido = antes de hoy, hora argentina). null = no se sabe.
 */
export function vencimientoComprobante(vence: string | null | undefined, hoy = hoyISO()): { texto: string; vencido: boolean } | null {
  if (!vence) return null
  const v = vence.slice(0, 10)
  const vencido = v < hoy
  return { texto: `${vencido ? "VENCIDO" : "Vence"} ${fecha(v)}`, vencido }
}
