// Datasets de la app Chofer (com.gm.chofer). Ver MOBILE.md → "Chofer".
//
//   chofer_me              identidad + viaje activo + historial (= GET /api/chofer/me)
//   chofer_viajes          hoja de ruta calculada de cada viaje visible (= GET viaje/[id],
//                          leído SIN iniciar el viaje: descargar ≠ abrir)
//   chofer_viaje_clientes  ficha de cada parada de los viajes operables (= GET cliente/[clienteId])
//                          + lo que el selector de cobro leía con supabase-js desde el navegador
//                          + últimos precios facturados al cliente (devolución de mercadería vieja)
//   chofer_billetera       = GET /api/chofer/billetera (fila única "billetera")
//   chofer_clientes        todos los clientes activos con su saldo (cobro conjunto en la calle)
//   chofer_articulos       TODOS los artículos, también los dados de baja (delta: articulos): una
//                          devolución vieja puede ser de algo que ya no se vende
//   chofer_calendario      = GET /api/chofer/calendario: un renglón por viaje (Mis viajes)
//   chofer_pagos           = GET /api/chofer/pagos: lo que cobró este chofer, con detalle (Pagos)
//   chofer_catalogos       cuentas bancarias destino de transferencias
//
// Regla: donde la web ya tiene un GET con la forma correcta se ENVUELVE (cero
// duplicación). Donde el GET es por viaje/cliente se usa la función extraída a
// lib/viajes/* (la misma que llama la route), para no re-autenticar N veces.

import { GET as meGET } from "@/app/api/chofer/me/route"
import { NUMERO_RESPALDO_DEVOLUCION } from "@/lib/cobranzas/respaldo-devolucion"
import { getSaldosClientes } from "@/lib/cuenta-corriente/saldo"
import { GET as viajeGET } from "@/app/api/chofer/viaje/[id]/route"
import { GET as billeteraGET } from "@/app/api/chofer/billetera/route"
import { GET as calendarioGET } from "@/app/api/chofer/calendario/route"
import { GET as pagosGET } from "@/app/api/chofer/pagos/route"
import { cargarMovimientosCliente } from "@/lib/cuenta-corriente/extracto-servidor"
import { GET as cuentasGET } from "@/app/api/chofer/cuentas-bancarias/route"
import { fetchAllRows, fetchByIds } from "@/lib/supabase/fetch-all"
import { cargarComprados } from "@/lib/vendedor/comprados"
import { condicionesDeCobro } from "./condiciones-chofer"
import { movimientosDeComprobantes } from "./cuenta-comprobantes"
import { contextoDevolucion } from "@/lib/cobranzas/origen-devolucion"
import { HEADER_SIN_INICIAR, viajesDelChofer } from "@/lib/viajes/chofer"
import { cargarClienteViaje, cargarCuentaCobro, comoUtc } from "@/lib/viajes/cliente-viaje"
import type { FilaReplica } from "../contrato"
import { llamarGET } from "../outbox/rutas"
import type { CtxSync, DatasetDef } from "./motor"
import { enParalelo } from "./vendedor"
import { esUuid } from "../uuid"

const ROLES = ["chofer"]

/** Estados en los que el chofer todavía opera el viaje (cobra, devuelve, cierra paradas, corrige cobros). */
export const ESTADOS_OPERABLES = ["despachado", "en_curso", "en_rendicion"]

/** Clave de la fila de chofer_viaje_clientes. */
export const idClienteViaje = (viajeId: string, clienteId: string) => `${viajeId}:${clienteId}`

/**
 * "Viaje" de un cobro SIN viaje (app → Pagos → Ingresar pago): la ficha del cliente se arma igual que
 * en un viaje, con la clave "suelto:<cliente>" (= SIN_VIAJE en mobile/apps/chofer/src/datasets.ts).
 */
export const SIN_VIAJE = "suelto"
/** Ningún viaje tiene este id: la ficha sale sin pedidos, paradas ni devoluciones "de este viaje". */
const VIAJE_NULO = "00000000-0000-0000-0000-000000000000"

// ─── Identidad ───────────────────────────────────────────────────────────────

const me: DatasetDef = {
  nombre: "chofer_me",
  roles: ROLES,
  async cargar(ctx) {
    return [{ id: "me", ...(await llamarGET(meGET, ctx, "/api/chofer/me")) }]
  },
}

// ─── Viajes (hoja de ruta) ───────────────────────────────────────────────────

/** = GET /api/chofer/viaje/[id] sin el efecto "iniciar". null = no existe o no es de esta tripulación. */
export async function cargarViajeChofer(ctx: { request: Request }, id: string): Promise<FilaReplica | null> {
  try {
    const d = await llamarGET(viajeGET, ctx, `/api/chofer/viaje/${id}`, { id }, { [HEADER_SIN_INICIAR]: "1" })
    return { id, ...d }
  } catch (e: any) {
    if (e.status === 404 || e.status === 403) return null
    throw e
  }
}

async function viajesVisibles(ctx: CtxSync): Promise<string[]> {
  const meData = await llamarGET(meGET, ctx, "/api/chofer/me")
  return [...new Set<string>([meData.viaje_activo?.id, ...(meData.historial || []).slice(0, 5).map((v: any) => v.id)].filter(Boolean))]
}

const viajes: DatasetDef = {
  nombre: "chofer_viajes",
  roles: ROLES,
  async cargar(ctx, ids) {
    const viajeIds = ids ?? (await viajesVisibles(ctx))
    const filas = await enParalelo(viajeIds, 3, (id) => cargarViajeChofer(ctx, id))
    return filas.filter((f): f is FilaReplica => !!f)
  },
  async porIds(ctx, ids) {
    const filas = await enParalelo(ids, 3, (id) => cargarViajeChofer(ctx, id))
    return filas.filter((f): f is FilaReplica => !!f)
  },
}

// ─── Clientes de cada viaje (la pantalla crítica) ────────────────────────────

/** Viajes del usuario que todavía se operan, con su estado. */
async function viajesOperables(ctx: CtxSync): Promise<Array<{ id: string; estado: string }>> {
  const ids = await viajesDelChofer(ctx.supabase, ctx.sesion.user.id)
  if (!ids.length) return []
  const { data, error } = await ctx.supabase.from("viajes").select("id, estado").in("id", ids).in("estado", ESTADOS_OPERABLES)
  if (error) throw error
  return data || []
}

/** Una fila = un cliente dentro de un viaje: todo lo que la ficha, el cobro y la devolución necesitan sin red. */
export async function filaClienteViaje(ctx: CtxSync, viajeId: string, clienteId: string, viajeEstado: string): Promise<FilaReplica> {
  const [ficha, cobro, comprados, contextoDev] = await Promise.all([
    cargarClienteViaje(ctx.supabase, viajeId, clienteId, viajeEstado),
    cargarCuentaCobro(ctx.supabase, clienteId),
    // Accesorio: si falla, la ficha y el cobro igual tienen que andar
    cargarComprados(ctx.supabase, clienteId).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] comprados:", e?.message || e)
      return [] as Awaited<ReturnType<typeof cargarComprados>>
    }),
    // Para valuar devoluciones sin señal igual que el servidor (IIBB vigente, comprobante más reciente)
    contextoDevolucion(ctx.supabase, clienteId).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] contexto devolución:", e?.message || e)
      return null
    }),
  ])
  return {
    id: idClienteViaje(viajeId, clienteId),
    viaje_id: viajeId,
    cliente_id: clienteId,
    ...ficha,
    cobro,
    comprados: [...comprados].sort((a: any, b: any) => (b.ultima_fecha || "").localeCompare(a.ultima_fecha || "")).slice(0, 150),
    contexto_devolucion: contextoDev,
    // #25: cuánto se puede devolver de cada artículo, por comprobante de origen (sin señal también)
    devolvible: await devolvibleDe(ctx.supabase, clienteId, ficha, comprados).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] devolvible:", e?.message || e)
      return null
    }),
    // P2-31 / P2-29: contra qué comprobante va cada renglón devuelto (y cuál es el respaldo "sistema viejo")
    comprobantes_ref: await comprobantesRefDe(ctx.supabase, ficha).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] comprobantes_ref:", e?.message || e)
      return null
    }),
    // 03/11: resumen de cuenta de cada comprobante que se cobra (pagos, devoluciones, 10 %)
    cuenta_comprobantes: await movimientosDeComprobantes(ctx.supabase, cobro.comprobantes.map((c: { id: string }) => c.id)).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] cuenta_comprobantes:", e?.message || e)
      return null
    }),
    // Condiciones de pago, fase 4 (19/11): condición del cliente y de cada pedido, vencimiento de cada comprobante
    condiciones: await condicionesDeCobro(ctx.supabase, clienteId, cobro).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] condiciones:", e?.message || e)
      return null
    }),
    // 03/11: el detalle de cada pedido que todavía se cobra (desde el cobro se abre y se devuelve)
    detalle_pedidos: await detallePedidosDe(ctx.supabase, cobro).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] detalle_pedidos:", e?.message || e)
      return null
    }),
  }
}

/** Ficha de un cliente fuera de un viaje: la del cobro + el resumen de cuenta (extracto del ERP). */
export async function filaClienteSuelto(ctx: CtxSync, clienteId: string): Promise<FilaReplica> {
  const [fila, { data: pagos, error }, movimientos] = await Promise.all([
    filaClienteViaje(ctx, VIAJE_NULO, clienteId, "en_curso"),
    ctx.supabase
      .from("pagos_clientes")
      .select("id, monto, estado, created_at, idempotency_key")
      .is("viaje_id", null)
      .eq("cliente_id", clienteId)
      .eq("cobrador_tipo", "chofer")
      .eq("creado_por", ctx.sesion.user.id)
      .in("estado", ["pendiente_rendicion", "pendiente"]),
    cargarMovimientosCliente(ctx.supabase, clienteId).catch((e) => {
      console.error("[sync/chofer_viaje_clientes] movimientos:", e?.message || e)
      return null
    }),
  ])
  if (error) throw error
  const propios = new Set((pagos || []).map((p: any) => p.id))
  return {
    ...fila,
    id: idClienteViaje(SIN_VIAJE, clienteId),
    viaje_id: SIN_VIAJE,
    pagos_registrados: (pagos || []).map((p: any) => ({ ...p, created_at: comoUtc(p.created_at) })),
    cobros_sin_confirmar: ((fila.cobros_sin_confirmar as Array<{ id: string }>) || []).filter((c) => !propios.has(c.id)),
    // Los 200 más nuevos, con el saldo que arrastraban los anteriores
    ...resumirMovimientos(movimientos),
  }
}

const TOPE_MOVIMIENTOS = 200
function resumirMovimientos(movs: Awaited<ReturnType<typeof cargarMovimientosCliente>> | null) {
  if (!movs) return { movimientos: null, saldo_previo: 0 }
  const orden = [...movs].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
  const viejos = orden.slice(0, Math.max(0, orden.length - TOPE_MOVIMIENTOS))
  return {
    movimientos: orden.slice(viejos.length),
    saldo_previo: Math.round(viejos.reduce((s, m) => s + Number(m.debe || 0) - Number(m.haber || 0), 0) * 100) / 100,
  }
}

/**
 * Renglones de los pedidos que el chofer ve en el cobro (los saldados no se muestran): sin facturar o
 * con comprobantes pendientes. Los 10 más recientes, en UNA consulta.
 */
export async function detallePedidosDe(
  supabase: CtxSync["supabase"],
  cobro: { comprobantes: Array<{ pedido_id: string | null }>; pedidos: Array<{ id: string }>; pedidos_facturados: string[] },
): Promise<Record<string, unknown[]>> {
  const conSaldo = new Set(cobro.comprobantes.map((c) => c.pedido_id).filter((x): x is string => !!x))
  const facturados = new Set(cobro.pedidos_facturados)
  const ids = cobro.pedidos.filter((p) => conSaldo.has(p.id) || !facturados.has(p.id)).map((p) => p.id).slice(-10)
  if (!ids.length) return {}
  const { data, error } = await supabase
    .from("pedidos_detalle")
    .select("id, pedido_id, cantidad, precio_final, subtotal, es_bonificado, articulo_id, articulos(sku, descripcion, unidades_por_bulto)")
    .in("pedido_id", ids)
  if (error) throw error
  const out: Record<string, unknown[]> = {}
  for (const d of (data || []) as any[]) (out[d.pedido_id] ??= []).push(d)
  return out
}

/** Tipo y número de los comprobantes de origen de las devoluciones de la ficha. Una consulta por id; nada si no hay devoluciones. */
export async function comprobantesRefDe(
  supabase: CtxSync["supabase"],
  ficha: { devoluciones?: Array<{ devoluciones_detalle?: Array<{ comprobante_venta_id?: string | null }> | null }> | null },
): Promise<Array<{ id: string; tipo_comprobante: string; numero_comprobante: string }>> {
  const ids = [...new Set((ficha.devoluciones ?? []).flatMap((d) => (d.devoluciones_detalle ?? []).map((x) => x.comprobante_venta_id)).filter((x): x is string => !!x))]
  if (!ids.length) return []
  const { data } = await supabase.from("comprobantes_venta").select("id, tipo_comprobante, numero_comprobante").in("id", ids)
  return ((data || []) as any[]).map((c) => ({ id: c.id, tipo_comprobante: c.tipo_comprobante, numero_comprobante: c.numero_comprobante }))
}

/**
 * Tope de devolución para la app (#25): por (comprobante de origen, artículo), lo vendido y lo ya
 * devuelto. MISMA regla que el servidor (`excedeTopeDevolucion`, lib/cobranzas/tope-devolucion.ts):
 * devoluciones pendientes, aceptadas o con NC; los renglones rechazados no cuentan. Solo los
 * comprobantes que la app puede elegir como origen sin señal: los de los pedidos del viaje y los
 * de los comprados replicados. Un origen que no está acá no se topea en el equipo (sí en el servidor).
 */
export async function devolvibleDe(
  supabase: CtxSync["supabase"],
  clienteId: string,
  ficha: { pedido?: { id: string; detalle?: Array<{ pedido_id?: string | null }> } | null },
  comprados: Array<{ comprobante_venta_id?: string | null }>,
): Promise<Array<{ comprobante_venta_id: string; articulo_id: string; vendido: number; devuelto: number; presupuesto: boolean }>> {
  const pedidoIds = [...new Set([ficha.pedido?.id, ...(ficha.pedido?.detalle ?? []).map((d) => d.pedido_id)].filter((x): x is string => !!x))]
  const { data: delViaje } = pedidoIds.length
    ? await supabase.from("comprobantes_venta").select("id").eq("cliente_id", clienteId).in("pedido_id", pedidoIds).is("anulado_en", null)
    : { data: [] as any[] }
  const compIds = [...new Set([...(delViaje || []).map((c: any) => c.id as string), ...comprados.map((c) => c.comprobante_venta_id).filter((x): x is string => !!x)])]
  if (!compIds.length) return []
  const [{ data: vendidos }, { data: devueltos }, { data: tipos }] = await Promise.all([
    supabase.from("comprobantes_venta_detalle").select("comprobante_id, articulo_id, cantidad").in("comprobante_id", compIds),
    supabase
      .from("devoluciones_detalle")
      .select("comprobante_venta_id, articulo_id, cantidad, estado_renglon, devolucion:devoluciones!inner(estado)")
      .in("comprobante_venta_id", compIds)
      .in("devolucion.estado", ["pendiente", "confirmado", "facturado"]),
    supabase.from("comprobantes_venta").select("id, tipo_comprobante, numero_comprobante").in("id", compIds),
  ])
  // C8: en un PRESUPUESTO (que no sea el respaldo) lo devuelto de más no se frena en la app
  const presupuestos = new Set(((tipos || []) as any[]).filter((c) => c.tipo_comprobante === "PRES" && c.numero_comprobante !== NUMERO_RESPALDO_DEVOLUCION).map((c) => c.id as string))
  const filas = new Map<string, { comprobante_venta_id: string; articulo_id: string; vendido: number; devuelto: number; presupuesto: boolean }>()
  for (const v of vendidos || []) {
    if (!v.articulo_id) continue
    const k = `${v.comprobante_id}|${v.articulo_id}`
    const f = filas.get(k) ?? { comprobante_venta_id: v.comprobante_id, articulo_id: v.articulo_id, vendido: 0, devuelto: 0, presupuesto: presupuestos.has(v.comprobante_id) }
    f.vendido += Number(v.cantidad) || 0
    filas.set(k, f)
  }
  for (const d of (devueltos || []) as any[]) {
    if (d.estado_renglon === "rechazado") continue
    const f = filas.get(`${d.comprobante_venta_id}|${d.articulo_id}`)
    if (f) f.devuelto += Number(d.cantidad) || 0
  }
  return [...filas.values()]
}

const viajeClientes: DatasetDef = {
  nombre: "chofer_viaje_clientes",
  roles: ROLES,
  async cargar(ctx) {
    const operables = await viajesOperables(ctx)
    if (!operables.length) return []
    const estadoDe = new Map(operables.map((v) => [v.id, v.estado]))
    const { data: paradas, error } = await ctx.supabase.from("viajes_paradas").select("viaje_id, cliente_id").in("viaje_id", [...estadoDe.keys()])
    if (error) throw error
    const pares = (paradas || []) as Array<{ viaje_id: string; cliente_id: string }>
    return enParalelo(pares, 6, (p) => filaClienteViaje(ctx, p.viaje_id, p.cliente_id, estadoDe.get(p.viaje_id) || "en_curso"))
  },
  async porIds(ctx, todos) {
    const sueltos = todos.filter((id) => id.startsWith(`${SIN_VIAJE}:`)).map((id) => id.slice(SIN_VIAJE.length + 1)).filter(esUuid)
    const ids = todos.filter((id) => !id.startsWith(`${SIN_VIAJE}:`))
    const filasSueltas = await enParalelo(sueltos, 3, (id) => filaClienteSuelto(ctx, id))
    if (!ids.length) return filasSueltas
    const operables = await viajesOperables(ctx)
    const estadoDe = new Map(operables.map((v) => [v.id, v.estado]))
    const pares = ids
      .map((id) => {
        const i = id.indexOf(":")
        return i > 0 ? { viaje_id: id.slice(0, i), cliente_id: id.slice(i + 1) } : null
      })
      .filter((p): p is { viaje_id: string; cliente_id: string } => !!p && estadoDe.has(p.viaje_id))
    return [...filasSueltas, ...(await enParalelo(pares, 6, (p) => filaClienteViaje(ctx, p.viaje_id, p.cliente_id, estadoDe.get(p.viaje_id)!)))]
  },
}

// ─── Billetera ───────────────────────────────────────────────────────────────

export async function filaBillletera(ctx: { request: Request }): Promise<FilaReplica> {
  return { id: "billetera", ...(await llamarGET(billeteraGET, ctx, "/api/chofer/billetera")) }
}

const billetera: DatasetDef = {
  nombre: "chofer_billetera",
  roles: ROLES,
  async cargar(ctx) {
    return [await filaBillletera(ctx)]
  },
}

// ─── Mis viajes (calendario) y Pagos ─────────────────────────────────────────

const calendario: DatasetDef = {
  nombre: "chofer_calendario",
  roles: ROLES,
  async cargar(ctx) {
    return (await llamarGET(calendarioGET, ctx, "/api/chofer/calendario")).viajes
  },
}

export async function filasPagosChofer(ctx: { request: Request }): Promise<FilaReplica[]> {
  return (await llamarGET(pagosGET, ctx, "/api/chofer/pagos")).pagos
}

const pagos: DatasetDef = {
  nombre: "chofer_pagos",
  roles: ROLES,
  cargar: (ctx) => filasPagosChofer(ctx),
}

// ─── Clientes (cobro conjunto: "Agregar cliente para cobrar") ────────────────

export const CLIENTE_COLS = "id, nombre, razon_social, nombre_razon_social, cuit, codigo_cliente, direccion, localidad, activo"

/** Filas de chofer_clientes con su saldo (fuente única: real + proyectado; el chofer lee el proyectado). */
export async function filasClientesCatalogo(ctx: CtxSync, filas: any[]): Promise<FilaReplica[]> {
  const saldos = await getSaldosClientes(ctx.supabase, filas.map((c) => c.id))
  return filas.map((c) => ({
    id: c.id,
    nombre: c.nombre,
    razon_social: c.razon_social,
    nombre_razon_social: c.nombre_razon_social,
    cuit: c.cuit,
    codigo_cliente: c.codigo_cliente,
    direccion: c.direccion,
    localidad: c.localidad,
    saldo_actual: saldos.get(c.id)?.saldo_real ?? 0,
    saldo_proyectado: saldos.get(c.id)?.saldo_proyectado ?? 0,
  }))
}

const clientes: DatasetDef = {
  nombre: "chofer_clientes",
  roles: ROLES,
  async cargar(ctx) {
    const filas = await fetchAllRows<any>(() => ctx.supabase.from("clientes").select(CLIENTE_COLS).eq("activo", true))
    return filasClientesCatalogo(ctx, filas)
  },
  // Tras un cobro o una anulación, el "debe" del buscador de "Agregar cliente" se actualiza
  // solo para los clientes tocados (antes quedaba viejo hasta el refresco periódico)
  async porIds(ctx, ids) {
    const { data } = await ctx.supabase.from("clientes").select(CLIENTE_COLS).in("id", ids).eq("activo", true)
    return filasClientesCatalogo(ctx, data || [])
  },
}

// ─── Catálogo (buscar un artículo a devolver) ────────────────────────────────

const ARTICULO_COLS = "id, sku, ean13, codigo_bulto, descripcion, unidades_por_bulto, imagen_url, activo, marca:marca_id(descripcion), proveedor:proveedor_id(nombre)"

/** Toda la tabla de artículos (pedido de Juan, 21/12/2026), con lo justo para buscar y mostrar. */
async function cargarArticulosChofer(supabase: any, ids?: string[]): Promise<FilaReplica[]> {
  const arts: any[] = ids
    ? await fetchByIds((chunk) => supabase.from("articulos").select(ARTICULO_COLS).in("id", chunk), ids)
    : await fetchAllRows(() => supabase.from("articulos").select(ARTICULO_COLS))
  return arts.map((a) => ({
    id: a.id,
    sku: a.sku,
    ean13: a.ean13,
    codigo_bulto: a.codigo_bulto || null,
    descripcion: a.descripcion,
    unidades_por_bulto: a.unidades_por_bulto,
    imagen_url: a.imagen_url || null,
    marca: a.marca?.descripcion || null,
    proveedor: a.proveedor?.nombre || null,
    ...(a.activo === false ? { baja: true } : {}),
  }))
}

const articulos: DatasetDef = {
  nombre: "chofer_articulos",
  roles: ROLES,
  tablas: ["articulos"],
  version: 2, // 21/12/2026: entran los dados de baja
  cargar: (ctx, ids) => cargarArticulosChofer(ctx.supabase, ids),
}

const catalogos: DatasetDef = {
  nombre: "chofer_catalogos",
  roles: ROLES,
  async cargar(ctx) {
    return [{ id: "cuentas", ...(await llamarGET(cuentasGET, ctx, "/api/chofer/cuentas-bancarias")) }]
  },
}

export const DATASETS_CHOFER: DatasetDef[] = [me, viajes, viajeClientes, billetera, calendario, pagos, clientes, articulos, catalogos]
