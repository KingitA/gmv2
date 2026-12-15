// Datasets de la app Vendedor (com.gm.vendedor). Ver MOBILE.md → "Vendedor".
//
//   vendedor_me          identidad + resumen del inicio (= GET /api/vendedor/me)
//   vendedor_articulos   catálogo vendible con la forma de la web (delta: articulos)
//   vendedor_catalogos   taxonomía, proveedores, ventas 180 d, listas, catálogos de ficha,
//                        cuentas bancarias y zonas (= los GET de la web, una fila c/u)
//   vendedor_clientes    cartera: fila del listado + ficha + bonificaciones + saldos
//   vendedor_cc          cuenta corriente por cliente (= GET cliente/[id]) + comprados + habituales
//   vendedor_pedidos     pedidos recientes con su detalle (delta: pedidos, pedidos_detalle)
//   vendedor_billetera   billetera, comisiones (+ detalle por pedido), rendiciones, estadísticas
//   vendedor_viajes      viajes de levantamiento con sus clientes (= GET viajes/[id])
//
// Los insumos de PRECIO (precios_*) son de la fundación: lib/mobile/sync/datasets.ts.
//
// Regla: donde la web ya tiene un GET con la forma correcta se ENVUELVE (cero
// duplicación). Donde el GET es por cliente/pedido se usa la función extraída a
// lib/vendedor/* (la misma que llama la route), para no re-autenticar N veces.

import { GET as meGET } from "@/app/api/vendedor/me/route"
import { GET as clientesGET } from "@/app/api/vendedor/clientes/route"
import { GET as catalogoGET } from "@/app/api/vendedor/catalogo/route"
import { GET as proveedoresGET } from "@/app/api/vendedor/proveedores/route"
import { GET as ventasGET } from "@/app/api/vendedor/articulos-ventas/route"
import { GET as preciosListasGET } from "@/app/api/vendedor/precios-listas/route"
import { GET as catalogosFichaGET } from "@/app/api/vendedor/catalogos-ficha/route"
import { GET as cuentasGET } from "@/app/api/vendedor/cuentas-bancarias/route"
import { GET as zonasGET } from "@/app/api/vendedor/zonas/route"
import { GET as billeteraGET } from "@/app/api/vendedor/billetera/route"
import { GET as pagosPendientesGET } from "@/app/api/vendedor/pagos-pendientes/route"
import { GET as estadisticasGET } from "@/app/api/vendedor/estadisticas/route"
import { GET as rendicionesGET } from "@/app/api/viajante/rendiciones/route"
import { GET as viajesGET } from "@/app/api/vendedor/viajes/route"
import { GET as viajeGET } from "@/app/api/vendedor/viajes/[id]/route"
import { fetchAllRows, fetchByIds } from "@/lib/supabase/fetch-all"
import { esDescartadoPorVendedor } from "@/lib/deposito/en-venta"
import { quienSoy, seSuma, vistaCompartida, type EquipoDelPedido } from "@/lib/pedidos/carrito-vivo"
import { esPedidoEditable } from "@/lib/pedidos/estados"
import { hoyISO, sumarDiasISO } from "@/lib/formato"
import { ARTICULO_SELECT, mapArticuloVendedor } from "@/lib/vendedor/articulos-select"
import { bonificacionesDesdeFilas } from "@/lib/vendedor/bonificaciones"
import { deudaVencidaClientes } from "@/lib/cuenta-corriente/deuda-vencida"
import { cargarMovimientosCliente, cargarMovimientosClientes } from "@/lib/cuenta-corriente/extracto-servidor"
import type { MovimientoCC } from "@/lib/cuenta-corriente/extracto"
import { cargarComprados } from "@/lib/vendedor/comprados"
import { contextoDevolucion } from "@/lib/cobranzas/origen-devolucion"
import { agruparPorComprobante, KARDEX_COMISION_COLS, mapArticuloComision } from "@/lib/vendedor/comisiones-detalle"
import { comisionGanadaPorComprobante, cuentaPersonalDe } from "@/lib/cuenta-corriente/cuenta-personal"
import { calcularComisiones } from "@/lib/vendedor/comisiones-vendedor"
import { cargarDetallePedido } from "@/lib/vendedor/detalle-pedido"
import { cargarFichaCliente } from "@/lib/vendedor/ficha-cliente"
import { frecuenciaHabituales, TOPE_HABITUALES } from "@/lib/vendedor/habituales"
import type { FilaReplica } from "../contrato"
import { memoCompartido } from "@/lib/memo-compartido"
import type { CtxSync, DatasetDef } from "./motor"

const ROLES = ["vendedor"]

/** Llama a un GET del ERP con la sesión del request original (el bearer llega solo por headers()). */
async function llamarGET(handler: (...a: any[]) => Promise<Response>, ctx: CtxSync, ruta = "/", params: Record<string, string> = {}): Promise<any> {
  const req = new Request(new URL(ruta, ctx.request.url), { headers: ctx.request.headers })
  const res = await handler(req, { params: Promise.resolve(params) })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status })
  return body
}

/** Ejecuta `fn` sobre cada item con un tope de concurrencia (no satura PostgREST). */
export async function enParalelo<T, R>(items: T[], tope: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(tope, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k]!)
      }
    }),
  )
  return out
}

/** Registros de vendedor del usuario (mismo criterio que requireVendedor). */
export async function vendedorIdsDe(supabase: any, userId: string): Promise<string[]> {
  const { data, error } = await supabase.from("vendedores").select("id").eq("usuario_id", userId).eq("activo", true)
  if (error) throw error
  return (data || []).map((v: any) => v.id)
}

// ─── Identidad ───────────────────────────────────────────────────────────────

const me: DatasetDef = {
  nombre: "vendedor_me",
  roles: ROLES,
  async cargar(ctx) {
    return [{ id: "me", ...(await llamarGET(meGET, ctx)) }]
  },
}

// ─── Catálogo ────────────────────────────────────────────────────────────────

// Forma de la web (mapArticuloVendedor) + lo que la app necesita para resolver SIN
// red lo que hoy hace el servidor: proveedor_id (vista por proveedor), created_at
// (novedades), codigo_bulto y sigla (búsqueda por código).
const ARTICULO_COLS = `${ARTICULO_SELECT}, proveedor_id, marca_id, codigo_bulto, sigla, created_at, activo, precio_base`

export async function cargarArticulosVendedor(supabase: any, ids?: string[]): Promise<FilaReplica[]> {
  const arts: any[] = ids
    ? await fetchByIds((chunk) => supabase.from("articulos").select(ARTICULO_COLS).in("id", chunk), ids)
    : await fetchAllRows(() => supabase.from("articulos").select(ARTICULO_COLS).eq("activo", true).gt("precio_base", 0))
  // Mismo filtro que todas las vistas de /api/vendedor/articulos. En delta, lo que
  // deja de cumplirlo vuelve como borrado.
  return arts
    .filter((a) => a.activo !== false && Number(a.precio_base) > 0)
    .map((a) =>
      mapArticuloVendedor(a, {
        proveedor_id: a.proveedor_id || null,
        marca_id: a.marca_id || null,
        codigo_bulto: a.codigo_bulto || null,
        sigla: a.sigla || null,
        created_at: a.created_at || null,
      }),
    )
}

const articulos: DatasetDef = {
  nombre: "vendedor_articulos",
  roles: ROLES,
  tablas: ["articulos"],
  cargar: (ctx, ids) => cargarArticulosVendedor(ctx.supabase, ids),
}

const catalogos: DatasetDef = {
  nombre: "vendedor_catalogos",
  roles: ROLES,
  async cargar(ctx) {
    // P2-49: lo que es igual para todos los vendedores se arma una vez y se
    // comparte unos minutos (catálogo y ventas ya lo hacen en su propia ruta)
    const [catalogo, proveedores, ventas, listas, ficha, cuentas, zonas] = await Promise.all([
      llamarGET(catalogoGET, ctx),
      memoCompartido("vendedor:proveedores", 5 * 60_000, () => llamarGET(proveedoresGET, ctx)),
      llamarGET(ventasGET, ctx),
      llamarGET(preciosListasGET, ctx),
      llamarGET(catalogosFichaGET, ctx),
      memoCompartido("vendedor:cuentas", 5 * 60_000, () => llamarGET(cuentasGET, ctx)),
      llamarGET(zonasGET, ctx),
    ])
    return [
      { id: "catalogo", ...catalogo },
      { id: "proveedores", ...proveedores },
      { id: "ventas", ...ventas },
      { id: "precios_listas", ...listas },
      { id: "ficha", ...ficha },
      { id: "cuentas", ...cuentas },
      { id: "zonas", ...zonas },
    ]
  },
}

// ─── Cartera ─────────────────────────────────────────────────────────────────

const CLIENTE_FICHA_COLS =
  "id, nombre, razon_social, cuit, direccion, localidad, localidad_id, provincia, telefono, mail, condicion_iva, condicion_pago, condicion_entrega, metodo_facturacion, vendedor_id, vendedor2_id, codigo_cliente, lista_precio_id, lista:lista_precio_id(nombre), " +
  // Condición y forma de pago + CP (condiciones de pago, fase 4 — 19/11/2026)
  "condicion_pago_tipo, plazo_dias, forma_pago, cheque_dias_desde, cheque_dias_hasta, codigo_postal"

/**
 * Cartera del vendedor. Cada fila = la del listado web (saldos, sin rendir) + los
 * campos de la ficha + bonificaciones por tipo/segmento. Todo en consultas por
 * lote: no crece con la cantidad de clientes.
 */
export async function cargarClientesVendedor(ctx: CtxSync, ids?: string[]): Promise<FilaReplica[]> {
  const lista = await llamarGET(clientesGET, ctx, "/api/vendedor/clientes")
  let filas: any[] = lista.clientes || []
  if (ids) filas = filas.filter((c) => ids.includes(c.id))
  const cids = filas.map((c) => c.id)
  const [fichas, bonifs, deuda] = await Promise.all([
    fetchByIds((ch) => ctx.supabase.from("clientes").select(CLIENTE_FICHA_COLS).in("id", ch), cids),
    fetchByIds(
      (ch) => ctx.supabase.from("bonificaciones").select("cliente_id, tipo, segmento, porcentaje").eq("activo", true).in("tipo", ["viajante", "mercaderia"]).in("cliente_id", ch),
      cids,
    ),
    // Deuda vencida / a vencer (v_deuda_vencimiento, una consulta por lote; sin la vista: vacío)
    deudaVencidaClientes(ctx.supabase, cids),
  ])
  const fichaPorId = new Map(fichas.map((f: any) => [f.id, f]))
  // Clientes de dos vendedores: con quién se comparte
  const pares = fichas.filter((f: any) => f.vendedor2_id).flatMap((f: any) => [f.vendedor_id, f.vendedor2_id]).filter(Boolean)
  const misVendedores = pares.length ? await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id) : []
  const nombres = new Map((await fetchByIds<{ id: string; nombre: string }>((ch) => ctx.supabase.from("vendedores").select("id, nombre").in("id", ch), [...new Set(pares)] as string[])).map((v) => [v.id, v.nombre]))
  const compartidoCon = (f: any): string | null => {
    const soy = quienSoy(misVendedores, f)
    return soy ? nombres.get(soy.yo === f.vendedor_id ? f.vendedor2_id : f.vendedor_id) ?? "otro vendedor" : null
  }
  const bonifPorCliente = new Map<string, any[]>()
  for (const b of bonifs as any[]) {
    const l = bonifPorCliente.get(b.cliente_id) || []
    l.push(b)
    bonifPorCliente.set(b.cliente_id, l)
  }
  return filas.map((c) => {
    const b = bonificacionesDesdeFilas(bonifPorCliente.get(c.id) || [])
    const d = deuda.get(c.id)
    return {
      ...(fichaPorId.get(c.id) || {}),
      ...c,
      compartido_con: compartidoCon(fichaPorId.get(c.id)),
      bonificaciones: { viajante: b.viajante, mercaderia: b.mercaderia },
      deuda_vencida: d ? d.vencida : null,
      deuda_a_vencer: d ? d.a_vencer : null,
      proximo_vencimiento: d?.proximo_vencimiento ?? null,
    }
  })
}

const clientes: DatasetDef = {
  nombre: "vendedor_clientes",
  roles: ROLES,
  cargar: (ctx) => cargarClientesVendedor(ctx),
  porIds: (ctx, ids) => cargarClientesVendedor(ctx, ids),
}

/** Cuenta corriente de UN cliente (= GET cliente/[id]) + comprados + habituales. null = no es suyo. */
export async function cargarCuentaCliente(
  supabase: any,
  sesion: { vendedorIds: string[]; user: { id: string } },
  id: string,
  /** Extracto ya cargado en lote (réplica de toda la cartera); sin esto se carga el de este cliente */
  movimientosPrecargados?: MovimientoCC[] | null,
): Promise<FilaReplica | null> {
  const ficha = await cargarFichaCliente(supabase, sesion, id)
  if (!ficha) return null
  // Comprados y habituales son ACCESORIOS de la cuenta corriente: si una consulta falla, el
  // vendedor igual tiene que poder ver la deuda y cobrar (no tumban toda la fila).
  const [comprados, frecuencia, movimientos, contextoDev] = await Promise.all([
    cargarComprados(supabase, id).catch((e) => { console.error("[sync/vendedor_cc] comprados:", e?.message || e); return [] as Awaited<ReturnType<typeof cargarComprados>> }),
    frecuenciaHabituales(supabase, id).catch((e) => { console.error("[sync/vendedor_cc] habituales:", e?.message || e); return new Map<string, { veces: number; ultCantidad: number }>() }),
    // Extracto (Cobrar → Resumen): el MISMO libro y la misma carga que el ERP. null = falló (la app lo dice)
    movimientosPrecargados !== undefined
      ? Promise.resolve(movimientosPrecargados)
      : cargarMovimientosCliente(supabase, id).catch((e) => { console.error("[sync/vendedor_cc] movimientos:", e?.message || e); return null }),
    // Para valuar devoluciones sin señal igual que el servidor (IIBB vigente, comprobante más reciente)
    contextoDevolucion(supabase, id).catch((e) => { console.error("[sync/vendedor_cc] contexto devolución:", e?.message || e); return null }),
  ])
  const habituales = [...frecuencia.entries()]
    .sort((a, b) => b[1].veces - a[1].veces)
    .slice(0, TOPE_HABITUALES)
    .map(([articulo_id, f]) => ({ articulo_id, veces_pedido: f.veces, cantidad_habitual: f.ultCantidad }))
  return {
    id,
    ...ficha,
    comprados: [...comprados].sort((a: any, b: any) => (b.ultima_fecha || "").localeCompare(a.ultima_fecha || "")).slice(0, 100),
    habituales,
    movimientos,
    contexto_devolucion: contextoDev,
  }
}

/** Extracto de muchos clientes en lote; null = falló (cada cuenta sale igual, sin extracto). */
const movimientosEnLote = (supabase: any, ids: string[]) =>
  cargarMovimientosClientes(supabase, ids).catch((e) => { console.error("[sync/vendedor_cc] movimientos:", e?.message || e); return null })

const cuentas: DatasetDef = {
  nombre: "vendedor_cc",
  roles: ROLES,
  // Lentitud 24/11: antes se recalculaba TODA la cartera cada 15 min por equipo. Ahora
  // solo los clientes marcados en el log (`cc_cliente`, triggers de
  // 20261124a_mobile_cc_delta.sql); sin esa migración, snapshot como siempre.
  tablas: ["cc_cliente"],
  requiereLogDe: ["cc_cliente"],
  // Red de seguridad: una vez por día la cartera entera (cambia la "versión" ⇒ snapshot),
  // por lo que el log no ve (precios del contexto de devolución, imputaciones sueltas).
  get version() {
    return Number(hoyISO().replace(/-/g, ""))
  },
  async cargar(ctx, ids) {
    const vendedorIds = await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id)
    if (!vendedorIds.length) return []
    const cartera = await fetchAllRows<{ id: string }>(() => ctx.supabase.from("clientes").select("id").overlaps("vendedores_ids", vendedorIds).eq("activo", true))
    // Por cambios: solo los marcados que son de su cartera (los demás salen como borrados)
    const marcados = ids ? new Set(ids) : null
    const cli = marcados ? cartera.filter((c) => marcados.has(c.id)) : cartera
    if (!cli.length) return []
    const sesion = { vendedorIds, user: { id: ctx.sesion.user.id } }
    const movs = await movimientosEnLote(ctx.supabase, cli.map((c) => c.id))
    const filas = await enParalelo(cli, 8, (c) => cargarCuentaCliente(ctx.supabase, sesion, c.id, movs ? movs.get(c.id) ?? [] : null))
    return filas.filter((f): f is FilaReplica => !!f)
  },
  async porIds(ctx, ids) {
    const sesion = { vendedorIds: await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id), user: { id: ctx.sesion.user.id } }
    const movs = await movimientosEnLote(ctx.supabase, ids)
    const filas = await enParalelo(ids, 8, (id) => cargarCuentaCliente(ctx.supabase, sesion, id, movs ? movs.get(id) ?? [] : null))
    return filas.filter((f): f is FilaReplica => !!f)
  },
}

// ─── Pedidos ─────────────────────────────────────────────────────────────────

/** Alcance: lo que el vendedor abre en la calle. El historial viejo se ve en la web. */
export const DIAS_PEDIDOS = 90
export const TOPE_PEDIDOS = 250
const ESTADOS_VIVOS = ["en_revision", "en_venta", "pendiente", "impreso", "en_preparacion"]

export async function cargarPedidosVendedor({ supabase, admin }: Pick<CtxSync, "supabase" | "admin">, vendedorIds: string[], ids?: string[]): Promise<FilaReplica[]> {
  if (!vendedorIds.length) return []
  let pedidoIds = ids
  if (!pedidoIds) {
    const corte = sumarDiasISO(hoyISO(), -DIAS_PEDIDOS)
    const { data, error } = await supabase
      .from("pedidos")
      .select("id")
      .overlaps("vendedores_ids", vendedorIds)
      .is("eliminado_at", null)
      .or(`fecha.gte.${corte},estado.in.(${ESTADOS_VIVOS.join(",")})`)
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(TOPE_PEDIDOS)
    if (error) throw error
    pedidoIds = (data || []).map((p: any) => p.id)
  }
  const filas = await enParalelo(pedidoIds!, 8, async (id) => {
    const d = await cargarDetallePedido(supabase, vendedorIds, id)
    return d ? ({ id, ...d } as FilaReplica) : null
  })
  return conLoDeCadaVendedor(admin, vendedorIds, filas.filter((f): f is FilaReplica => !!f))
}

/** Pedidos de dos vendedores: al equipo baja lo suyo para editar y lo del otro aparte (vistaCompartida). */
async function conLoDeCadaVendedor(admin: any, vendedorIds: string[], filas: FilaReplica[]): Promise<FilaReplica[]> {
  const compartidos = filas.filter((f: any) => f.pedido?.vendedor2_id)
  if (!compartidos.length) return filas
  const equipos = await fetchByIds<EquipoDelPedido>(
    (ch) => admin.from("pedidos_equipos").select("movil_local_id, pedido_id, vendedor_id, confirmado_at").in("pedido_id", ch),
    compartidos.map((f) => f.id),
  )
  return filas.map((f: any) => {
    const soy = quienSoy(vendedorIds, f.pedido)
    if (!soy) return f
    return { ...f, pedido: vistaCompartida(f.pedido, soy, equipos, { seSuma: seSuma(f.pedido, equipos, soy.yo, esPedidoEditable, esDescartadoPorVendedor) }) }
  })
}

const pedidos: DatasetDef = {
  nombre: "vendedor_pedidos",
  roles: ROLES,
  tablas: ["pedidos", "pedidos_detalle"],
  // El trigger de pedidos llegó con la migración de Depósito: sin él, snapshot
  requiereLogDe: ["pedidos"],
  async cargar(ctx, ids) {
    return cargarPedidosVendedor(ctx, await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id), ids)
  },
}

// ─── Billetera, comisiones, rendiciones, estadísticas ────────────────────────

/** Detalle de comisión de los pedidos recientes, de UNA lectura del kardex. */
async function detallesComision(ctx: CtxSync, vendedorIds: string[], pedidoIds: string[]): Promise<FilaReplica[]> {
  if (!pedidoIds.length) return []
  const rows: any[] = await fetchByIds(
    (ch) =>
      ctx.supabase
        .from("kardex")
        .select(KARDEX_COMISION_COLS)
        .in("pedido_id", ch)
        .eq("tipo_movimiento", "venta")
        .not("comision_viajante_monto", "is", null)
        .neq("comision_viajante_monto", 0)
        .eq("pedido_eliminado", false)
        .in("vendedor_id", vendedorIds)
        .limit(5000),
    pedidoIds,
    40,
  )
  const compIds = [...new Set(rows.map((r) => r.comprobante_venta_id).filter(Boolean))] as string[]
  const comps = await fetchByIds(
    (ch) => ctx.supabase.from("comprobantes_venta").select("id, numero_comprobante, tipo_comprobante, total_neto, total_iva, total_factura").in("id", ch),
    compIds,
  )
  const compMap = new Map(comps.map((c: any) => [c.id, c]))
  // V3: con la cuenta personal, lo GANADO por comprobante (= "Comisiones ganadas")
  const cuentaId = await cuentaPersonalDe(ctx.supabase, { usuarioId: ctx.sesion.user.id, vendedorIds })
  const ganada = cuentaId ? await comisionGanadaPorComprobante(ctx.supabase, cuentaId) : undefined
  const porPedido = new Map<string, any[]>()
  for (const r of rows) {
    const l = porPedido.get(r.pedido_id) || []
    l.push(r)
    porPedido.set(r.pedido_id, l)
  }
  const out: FilaReplica[] = []
  for (const [pid, filas] of porPedido) {
    out.push({ id: `detalle:vendida:${pid}`, tipo: "vendida", articulos: filas.map(mapArticuloComision) })
    const cobradas = filas.filter((r) => r.comprobante_cobrado)
    if (cobradas.length) out.push({ id: `detalle:cobrada:${pid}`, tipo: "cobrada", comprobantes: agruparPorComprobante(cobradas, compMap, ganada) })
  }
  return out
}

/**
 * Filas "billetera" y "pagos_pendientes" solas: parche BARATO que devuelven el cobro y el
 * retiro (V4, #32 del 26/10). El dataset entero (comisiones + detalles) es pesado y si su
 * re-lectura fallaba el inicio seguía mostrando la plata en mano de antes del retiro.
 */
export async function filasBilleteraCaja(ctx: CtxSync): Promise<FilaReplica[]> {
  const [bill, pendientes] = await Promise.all([
    llamarGET(billeteraGET, ctx, "/api/vendedor/billetera"),
    llamarGET(pagosPendientesGET, ctx),
  ])
  return [{ id: "billetera", ...bill }, { id: "pagos_pendientes", ...pendientes }]
}

/** Pedidos más recientes de cada lista de comisiones cuyo detalle viaja al equipo. */
export const TOPE_DETALLE_COMISIONES = 150

const billetera: DatasetDef = {
  nombre: "vendedor_billetera",
  roles: ROLES,
  async cargar(ctx) {
    // Las dos listas de comisiones salen de UNA lectura del kardex (lentitud 24/11:
    // antes se llamaba la ruta dos veces y cada una leía toda la historia)
    const vendedorIds = await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id)
    const [bill, { cobrada, vendida }, pendientes, rendiciones, estadisticas] = await Promise.all([
      llamarGET(billeteraGET, ctx, "/api/vendedor/billetera"),
      calcularComisiones(ctx.supabase, { vendedorIds, user: { id: ctx.sesion.user.id } }),
      llamarGET(pagosPendientesGET, ctx),
      llamarGET(rendicionesGET, ctx),
      llamarGET(estadisticasGET, ctx),
    ])
    const recientes = new Set<string>()
    for (const l of [cobrada.pedidos || [], vendida.pedidos || []])
      for (const p of (l as any[]).slice(0, TOPE_DETALLE_COMISIONES)) if (p.pedido_id && p.pedido_id !== "sin_pedido") recientes.add(p.pedido_id)
    const detalles = await detallesComision(ctx, vendedorIds, [...recientes])
    return [
      { id: "billetera", ...bill },
      { id: "comisiones:cobrada", ...cobrada },
      { id: "comisiones:vendida", ...vendida },
      { id: "pagos_pendientes", ...pendientes },
      { id: "rendiciones", ...rendiciones },
      { id: "estadisticas", ...estadisticas },
      ...detalles,
    ]
  },
}

// ─── Viajes ──────────────────────────────────────────────────────────────────

export async function cargarViajeVendedor(ctx: { request: Request }, id: string): Promise<FilaReplica | null> {
  try {
    const d = await llamarGET(viajeGET, ctx as CtxSync, `/api/vendedor/viajes/${id}`, { id })
    return { id, ...d }
  } catch (e: any) {
    if (e.status === 404 || e.status === 403) return null
    throw e
  }
}

const viajes: DatasetDef = {
  nombre: "vendedor_viajes",
  roles: ROLES,
  async cargar(ctx) {
    const lista = await llamarGET(viajesGET, ctx)
    const resumen: any[] = lista.viajes || []
    // Calendario de reparto (03/11/2026, Juan): detalle (clientes de la zona, pedidos,
    // paradas) de todo lo programado de hoy a fin del mes que viene y de lo que está en la
    // calle; el historial (3 meses) se baja al abrirlo con señal (porIds).
    const hoy = hoyISO()
    const conDetalle = resumen.filter((v) => ["despachado", "en_curso", "en_rendicion"].includes(v.estado) || (v.estado === "programado" && v.fecha_fin >= hoy))
    const detalles = await enParalelo(conDetalle, 4, (v) => cargarViajeVendedor(ctx, v.id))
    const porId = new Map(detalles.filter(Boolean).map((d) => [d!.id, d!]))
    return resumen.map((v) => ({ id: v.id, resumen: v, ...(porId.get(v.id) || {}) }))
  },
  async porIds(ctx, ids) {
    const lista = await llamarGET(viajesGET, ctx)
    const resumen = new Map<string, any>((lista.viajes || []).map((v: any) => [v.id, v]))
    const detalles = await enParalelo(ids.filter((id) => resumen.has(id)), 4, (id) => cargarViajeVendedor(ctx, id))
    return detalles.filter((d): d is FilaReplica => !!d).map((d) => ({ ...d, resumen: resumen.get(d.id) }))
  },
}

export const DATASETS_VENDEDOR: DatasetDef[] = [me, articulos, catalogos, clientes, cuentas, pedidos, billetera, viajes]
