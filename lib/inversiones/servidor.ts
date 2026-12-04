/**
 * Datos del módulo de inversiones (SOLO SERVIDOR, cliente admin después de requirePermiso("inversiones")).
 *
 * Lecturas: armarResumen (tablero, tarjeta de Finanzas y Jarvis), carteraAFecha, fichaActivo.
 * Escrituras: SIEMPRE por la función inv_aplicar (una transacción, control de versión). Los
 * cálculos los hace el motor (./motor.ts); acá solo se juntan los datos y se arma el pedido.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { fechaISO, hoyISO, sumarDiasISO } from "@/lib/formato"
import { faltaLaColumna } from "@/lib/utils/migracion-pendiente"
import {
  aplicarOperacion, ajusteCostoPorClasificacion, calcularAlertas, FLUJOS_EXTERNOS, planificarImportacion, redondear,
  tramoLiquidez, twr, xirr, type Alcance, type ItemResuelto, type Moneda, type PosicionActual, type TipoInstrumento, type TipoOperacion,
} from "./motor"

type Db = SupabaseClient
type Row = Record<string, any>

export class FaltaMigracionInversiones extends Error {
  name = "FaltaMigracionInversiones"
  constructor() { super("Falta aplicar la migración supabase/migrations/20261204a_inversiones.sql (módulo de inversiones).") }
}
export class ErrorInversiones extends Error { name = "ErrorInversiones" }

const n = (v: unknown) => (v == null ? 0 : Number(v))
const nn = (v: unknown): number | null => (v == null || v === "" ? null : Number(v))
const isoUTC = (v: string) => new Date(v).toISOString()

function chequear(error: any) {
  if (!error) return
  const msg = String(error.message ?? "")
  if (error.code === "42P01" || error.code === "PGRST205" || faltaLaColumna(error) || (/inv_|es_cartera/.test(msg) && /does not exist|Could not find|schema cache/i.test(msg))) throw new FaltaMigracionInversiones()
  throw new Error(msg || String(error))
}

/** Aporte (+) o retiro (−) de la empresa hacia la cartera, en pesos. Una compra con plata de afuera es un aporte. */
export function flujoDe(m: Row): number {
  const v = n(m.importe_ars ?? m.importe)
  return ["COMPRA", "SUSCRIPCION", "VENTA", "RESCATE"].includes(m.tipo) ? -v : v
}

async function todas<T = Row>(q: () => any): Promise<T[]> {
  const out: T[] = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await q().range(desde, desde + 999)
    chequear(error)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) return out
  }
}

/** Escribe por inv_aplicar. Traduce los errores conocidos a mensajes para la pantalla. */
export async function aplicar(db: Db, p: Row): Promise<Row> {
  const { data, error } = await db.rpc("inv_aplicar", { p })
  if (error) {
    const m = String(error.message ?? "")
    if (/inv_aplicar.*does not exist|Could not find the function/i.test(m)) throw new FaltaMigracionInversiones()
    if (/CONFLICTO_VERSION|YA_CONFIRMADA/.test(m)) throw new ErrorInversiones(m.replace(/^.*?(CONFLICTO_VERSION|YA_CONFIRMADA):\s*/, ""))
    throw new ErrorInversiones(m)
  }
  return data as Row
}

// ─── Lecturas base ───────────────────────────────────────────────────────────

export async function cuentasCartera(db: Db, conArchivadas = false): Promise<Row[]> {
  const { data, error } = await db.from("cuentas_inversion").select("*").eq("es_cartera", true).order("orden").order("nombre")
  chequear(error)
  return ((data ?? []) as Row[]).filter((c) => conArchivadas || !c.archivada_at)
}

export async function instrumentos(db: Db): Promise<Row[]> {
  return todas(() => db.from("inv_instrumentos").select("*").order("ticker"))
}

export async function posicionesDeCuenta(db: Db, cuentaId: string): Promise<PosicionActual[]> {
  const { data, error } = await db.from("inv_posiciones").select("*").eq("cuenta_id", cuentaId)
  chequear(error)
  return ((data ?? []) as Row[]).map(aPosicion)
}

function aPosicion(r: Row): PosicionActual & { cuenta_id: string } {
  return {
    cuenta_id: r.cuenta_id, instrumento_id: r.instrumento_id, cantidad: n(r.cantidad), costo_ars: nn(r.costo_ars), costo_usd: nn(r.costo_usd),
    costo_origen: r.costo_origen ?? null, precio: nn(r.precio), precio_moneda: r.precio_moneda ?? null, factor: n(r.factor) || 1,
    valuacion_ars: n(r.valuacion_ars), precio_at: r.precio_at ?? null, precio_fuente: r.precio_fuente ?? null, cantidad_at: r.cantidad_at ?? null,
    cantidad_fuente: r.cantidad_fuente ?? null, resultado_realizado_ars: n(r.resultado_realizado_ars), cobrado_ars: n(r.cobrado_ars),
    cerrada: !!r.cerrada, cerrada_at: r.cerrada_at ?? null,
  }
}

/** Saldo de MercadoPago: el que informó el banco (última lectura) o, si no hay, el del sistema. */
async function saldoBanco(db: Db, cuentaBancariaId: string): Promise<{ saldo: number; al: string | null; fuente: string }> {
  const { data } = await db.from("banco_saldo_actual").select("saldo, al, fuente").eq("cuenta_bancaria_id", cuentaBancariaId).maybeSingle()
  if (data) return { saldo: n((data as Row).saldo), al: (data as Row).al, fuente: `banco (${(data as Row).fuente})` }
  const { data: s } = await db.from("saldos_financieros").select("saldo, updated_at").eq("cuenta_tipo", "BANCO").eq("cuenta_id", cuentaBancariaId)
  const filas = (s ?? []) as Row[]
  return { saldo: filas.reduce((t, x) => t + n(x.saldo), 0), al: filas.map((x) => x.updated_at).sort().pop() ?? null, fuente: "sistema" }
}

// ─── Períodos ────────────────────────────────────────────────────────────────

export const PERIODOS_INV = ["hoy", "ultimos_7_dias", "ultimos_30_dias", "mes_actual", "mes_anterior", "ultimos_3_meses", "ultimos_6_meses", "anio_actual", "ultimos_12_meses", "inicio"] as const
export function rangoPeriodo(periodo: string | null | undefined, hoy: string, desde?: string | null, hasta?: string | null): { desde: string; hasta: string; etiqueta: string } {
  if (desde && hasta) return { desde, hasta, etiqueta: `del ${desde} al ${hasta}` }
  const mes = hoy.slice(0, 7)
  // Mismo día k meses atrás (aritmética de calendario sobre AAAA-MM-DD; si el día no existe, el último del mes)
  const restarMeses = (k: number) => {
    const [y, mm, dd] = hoy.split("-").map(Number)
    const total = y * 12 + (mm - 1) - k, ay = Math.floor(total / 12), am = (total % 12) + 1
    const ultimo = new Date(Date.UTC(ay, am, 0)).getUTCDate()
    return `${ay}-${String(am).padStart(2, "0")}-${String(Math.min(dd, ultimo)).padStart(2, "0")}`
  }
  switch (periodo) {
    case "hoy": return { desde: hoy, hasta: hoy, etiqueta: "hoy" }
    case "ultimos_7_dias": return { desde: sumarDiasISO(hoy, -7), hasta: hoy, etiqueta: "últimos 7 días" }
    case "ultimos_30_dias": return { desde: sumarDiasISO(hoy, -30), hasta: hoy, etiqueta: "últimos 30 días" }
    case "mes_actual": return { desde: `${mes}-01`, hasta: hoy, etiqueta: "mes actual" }
    case "mes_anterior": { const d = restarMeses(1).slice(0, 7); return { desde: `${d}-01`, hasta: sumarDiasISO(`${mes}-01`, -1), etiqueta: "mes anterior" } }
    case "ultimos_3_meses": return { desde: restarMeses(3), hasta: hoy, etiqueta: "últimos 3 meses" }
    case "ultimos_6_meses": return { desde: restarMeses(6), hasta: hoy, etiqueta: "últimos 6 meses" }
    case "anio_actual": return { desde: `${hoy.slice(0, 4)}-01-01`, hasta: hoy, etiqueta: "año actual" }
    case "ultimos_12_meses": return { desde: restarMeses(12), hasta: hoy, etiqueta: "últimos 12 meses" }
    default: return { desde: "2000-01-01", hasta: hoy, etiqueta: "desde el inicio" }
  }
}

// ─── Resumen (tablero) ───────────────────────────────────────────────────────

export interface Resumen {
  hoy: string
  periodo: { desde: string; hasta: string; etiqueta: string }
  cuentas: Row[]
  totales: Row
  posiciones: Row[]
  cerradas: Row[]
  distribucion: Record<"tipo" | "cuenta" | "activo" | "emisor" | "moneda", { nombre: string; valor: number; pct: number }[]>
  evolucion: Row[]
  rentabilidad: Row
  mensual: Row[]
  liquidez: Row
  vencimientos: Row[]
  mercadopago: Row | null
  pendientes: Row[]
  transferencias: Row[]
  alertas: Row[]
  importaciones: Row[]
  umbrales: Row[]
  instrumentos: Row[]
}

export async function armarResumen(db: Db, opts: { periodo?: string | null; desde?: string | null; hasta?: string | null } = {}): Promise<Resumen> {
  const hoy = hoyISO()
  const periodo = rangoPeriodo(opts.periodo ?? "ultimos_12_meses", hoy, opts.desde, opts.hasta)
  const cuentas = await cuentasCartera(db, true)
  const activas = cuentas.filter((c) => !c.archivada_at)
  const [instr, posRows, snaps, movs, transf, flujos, umbrales, tcs, imps] = await Promise.all([
    instrumentos(db),
    todas(() => db.from("inv_posiciones").select("*")),
    todas(() => db.from("inv_snapshots").select("id, cuenta_id, fecha_valuacion, fecha, total_ars, liquidez_ars, tipo_cambio, fuente, alcance, es_inicial, es_historica, importacion_id, created_at").eq("anulado", false).order("fecha_valuacion")),
    todas(() => db.from("inv_movimientos").select("*").neq("estado", "anulado").order("fecha")),
    todas(() => db.from("inv_transferencias").select("*").order("fecha", { ascending: false })),
    todas(() => db.from("inv_flujos").select("*").gte("fecha", hoy).order("fecha")),
    todas(() => db.from("inv_alertas_config").select("*")),
    todas(() => db.from("inv_tipos_cambio").select("fecha, tipo, valor, fuente").order("fecha")),
    db.from("inv_importaciones").select("id, cuenta_id, estado, alcance, fecha_valuacion, es_historica, created_at, confirmado_at, archivos, advertencias, snapshot_id").order("created_at", { ascending: false }).limit(40).then((r: any) => { chequear(r.error); return (r.data ?? []) as Row[] }),
  ])
  const iById = new Map(instr.map((i) => [i.id, i]))
  const cById = new Map(cuentas.map((c) => [c.id, c]))
  const tcA = (fecha: string): { valor: number; fecha: string } | null => {
    let r: Row | null = null
    for (const t of tcs) if (t.fecha <= fecha) r = t
    return r ? { valor: n(r.valor), fecha: r.fecha } : null
  }
  const tcHoy = tcA(hoy)

  // MercadoPago: su valuación sale del banco (no hay posiciones), y ya está en Bancos
  let mercadopago: Row | null = null
  const mpCuenta = activas.find((c) => c.metodo_actualizacion === "banco" && c.cuenta_bancaria_id)
  if (mpCuenta) mercadopago = await datosMercadoPago(db, mpCuenta, hoy, periodo)

  // Posiciones abiertas de cuentas activas
  const posiciones: Row[] = []
  const cerradas: Row[] = []
  for (const r of posRows) {
    const c = cById.get(r.cuenta_id)
    const i = iById.get(r.instrumento_id)
    if (!c || !i || c.archivada_at) continue
    const p = aPosicion(r)
    const costo = p.costo_ars
    const resultado = costo != null && !p.cerrada && i.tipo !== "MONEDA" ? p.valuacion_ars - costo : null
    const prox = flujos.find((f) => f.instrumento_id === i.id) ?? null
    const fila = {
      cuenta_id: c.id, cuenta: c.nombre, es_propia: c.es_propia, instrumento_id: i.id, ticker: i.ticker, nombre: i.nombre, tipo: i.tipo, ajuste: i.ajuste,
      emisor: i.emisor, sector: i.sector, moneda_denominacion: i.moneda_denominacion, cantidad: p.cantidad, precio: p.precio, precio_moneda: p.precio_moneda,
      factor: p.factor, valuacion_ars: p.valuacion_ars, valuacion_usd: tcHoy ? redondear(p.valuacion_ars / tcHoy.valor) : null,
      costo_ars: costo, costo_origen: p.costo_origen, ppc: costo != null && p.cantidad ? (costo * p.factor) / p.cantidad : null,
      resultado_ars: resultado != null ? redondear(resultado) : null,
      resultado_pct: resultado != null && costo ? redondear((resultado / costo) * 100, 2) : null,
      resultado_realizado_ars: p.resultado_realizado_ars, cobrado_ars: p.cobrado_ars,
      precio_at: p.precio_at, precio_fuente: p.precio_fuente, cantidad_at: p.cantidad_at, cantidad_fuente: p.cantidad_fuente,
      cerrada: p.cerrada, cerrada_at: p.cerrada_at, vencimiento: i.vencimiento, proximo_flujo: prox ? { fecha: prox.fecha, tipo: prox.tipo } : null,
      tramo_liquidez: tramoLiquidez({ tipo: i.tipo as TipoInstrumento, plazo_liquidez_dias: i.plazo_liquidez_dias, restriccion: i.restriccion_liquidez }),
      participacion_pct: 0,
    }
    if (p.cerrada) cerradas.push(fila)
    else if (Math.abs(p.cantidad) > 0 || p.valuacion_ars !== 0) posiciones.push(fila)
  }
  const propias = posiciones.filter((p) => p.es_propia)
  const totalPosiciones = propias.reduce((t, p) => t + p.valuacion_ars, 0)
  const mpTotal = mercadopago && mpCuenta?.es_propia ? n(mercadopago.saldo) : 0
  const total = totalPosiciones + mpTotal
  for (const p of posiciones) p.participacion_pct = total ? redondear((p.valuacion_ars / total) * 100, 2) : 0

  // Cuentas
  const snapsPorCuenta = new Map<string, Row[]>()
  for (const s of snaps) (snapsPorCuenta.get(s.cuenta_id) ?? snapsPorCuenta.set(s.cuenta_id, []).get(s.cuenta_id)!).push(s)
  const cuentasOut = cuentas.map((c) => {
    const ps = posiciones.filter((p) => p.cuenta_id === c.id)
    const ss = (snapsPorCuenta.get(c.id) ?? []).filter((s) => !s.es_historica)
    const ult = ss[ss.length - 1] ?? null, ant = ss[ss.length - 2] ?? null
    const esMp = mpCuenta && c.id === mpCuenta.id
    const totalC = esMp ? n(mercadopago?.saldo) : redondear(ps.reduce((t, p) => t + p.valuacion_ars, 0))
    const conCosto = ps.filter((p) => p.costo_ars != null && p.tipo !== "MONEDA")
    const ultimaAct = esMp ? mercadopago?.al ?? null : [ult?.fecha_valuacion, ...ps.map((p) => p.precio_at)].filter(Boolean).sort().pop() ?? null
    return {
      id: c.id, nombre: c.nombre, titular: c.titular, custodio: c.custodio, propietario_economico: c.propietario_economico, es_propia: c.es_propia,
      metodo_actualizacion: c.metodo_actualizacion, cuenta_bancaria_id: c.cuenta_bancaria_id, descripcion: c.descripcion, archivada: !!c.archivada_at,
      responsable_id: c.responsable_id, version: c.version, orden: c.orden,
      total_ars: totalC, total_usd: tcHoy ? redondear(totalC / tcHoy.valor) : null,
      liquidez_ars: esMp ? totalC : redondear(ps.filter((p) => p.tipo === "MONEDA").reduce((t, p) => t + p.valuacion_ars, 0)),
      costo_conocido_ars: redondear(conCosto.reduce((t, p) => t + (p.costo_ars ?? 0), 0)),
      resultado_no_realizado_ars: conCosto.length ? redondear(conCosto.reduce((t, p) => t + (p.resultado_ars ?? 0), 0)) : null,
      ultima_valuacion: ultimaAct, valuacion_anterior: ant ? n(ant.total_ars) : null,
      variacion_ars: ult && ant ? redondear(n(ult.total_ars) - n(ant.total_ars)) : null,
      posiciones: ps.length, contado_en_bancos: !!esMp,
      desactualizada: !esMp && (!ultimaAct || diasDesde(ultimaAct, hoy) > umbral(umbrales, "dias_sin_actualizar", 7)),
    }
  })

  // Distribuciones (solo lo propio; MP como "Cuenta remunerada")
  const dist = (clave: (p: Row) => string) => {
    const m = new Map<string, number>()
    for (const p of propias) m.set(clave(p), (m.get(clave(p)) ?? 0) + p.valuacion_ars)
    return m
  }
  const conMp = (m: Map<string, number>, nombre: string) => { if (mpTotal) m.set(nombre, (m.get(nombre) ?? 0) + mpTotal); return m }
  const aLista = (m: Map<string, number>) => [...m].map(([nombre, valor]) => ({ nombre, valor: redondear(valor), pct: total ? redondear((valor / total) * 100, 2) : 0 })).sort((a, b) => b.valor - a.valor)
  const NOMBRE_TIPO: Record<string, string> = { ACCION: "Acciones", CEDEAR: "CEDEARs", BONO: "Bonos", LETRA: "Letras", ON: "Obligaciones negociables", FCI: "Fondos comunes", CAUCION: "Cauciones", MONEDA: "Liquidez", ETF: "ETF", PLAZO_FIJO: "Plazo fijo", OTRO: "Otros" }
  const distribucion = {
    tipo: aLista(conMp(dist((p) => NOMBRE_TIPO[p.tipo] ?? p.tipo), "Cuenta remunerada (MP)")),
    cuenta: aLista(conMp(dist((p) => p.cuenta), mpCuenta?.nombre ?? "Mercado Pago")),
    activo: aLista(conMp(dist((p) => p.ticker), "Mercado Pago")),
    emisor: aLista(conMp(dist((p) => p.tipo === "MONEDA" ? "Liquidez" : p.emisor || `${p.ticker} (sin emisor cargado)`), "Mercado Pago")),
    moneda: aLista(conMp(dist((p) => (p.moneda_denominacion === "USD" ? "Dólar" : p.ajuste === "CER" || p.ajuste === "UVA" ? "Pesos ajustados por inflación" : p.ajuste === "DUAL" ? "Dual" : p.ajuste === "DOLAR_LINKED" ? "Dólar linked" : "Pesos")), "Pesos")),
  }

  // Evolución: última valuación conocida de cada cuenta en cada fecha con datos
  const evolucion = armarEvolucion(snaps.filter((s) => cById.get(s.cuenta_id)?.es_propia && !cById.get(s.cuenta_id)?.archivada_at), mercadopago?.historial ?? [], cuentas, tcA, periodo.desde)

  // Rentabilidad del período (consolidado, sin MP: su rendimiento se informa aparte)
  const flujosExt = movs.filter((m) => m.estado === "confirmado" && (m.es_flujo_externo || FLUJOS_EXTERNOS.includes(m.tipo)) && cById.get(m.cuenta_id)?.es_propia)
  const pendientesPeriodo = movs.filter((m) => (m.estado === "pendiente" || m.estado === "inferido") && m.fecha >= periodo.desde && m.fecha <= periodo.hasta).length
  const rentabilidad = calcularRentabilidad(evolucion, flujosExt, periodo, tcA, pendientesPeriodo)
  const mensual = resultadosMensuales(evolucion, flujosExt, movs.filter((m) => m.estado === "confirmado"), mercadopago)

  // Liquidez y vencimientos
  const tramos: Record<string, number> = { inmediata: mpTotal, "24h": 0, "48h": 0, mas: 0, restringida: 0, sin_dato: 0 }
  for (const p of propias) tramos[p.tramo_liquidez] = (tramos[p.tramo_liquidez] ?? 0) + p.valuacion_ars
  const tenencia = new Map<string, number>()
  for (const p of propias) tenencia.set(p.instrumento_id, (tenencia.get(p.instrumento_id) ?? 0) + p.cantidad)
  const vencimientos = flujos.filter((f) => tenencia.has(f.instrumento_id)).map((f) => {
    const i = iById.get(f.instrumento_id)!
    const q = tenencia.get(f.instrumento_id) ?? 0
    return { fecha: f.fecha, ticker: i.ticker, nombre: i.nombre, tipo: f.tipo, moneda: f.moneda, cantidad: q,
      monto_estimado: f.monto_por_vn != null ? redondear(q * n(f.monto_por_vn)) : null, fuente: f.fuente }
  })
  for (const i of instr) if (i.vencimiento && i.vencimiento >= hoy && tenencia.has(i.id) && !vencimientos.some((v) => v.ticker === i.ticker && v.fecha === i.vencimiento)) {
    vencimientos.push({ fecha: i.vencimiento, ticker: i.ticker, nombre: i.nombre, tipo: "VENCIMIENTO", moneda: i.moneda_denominacion, cantidad: tenencia.get(i.id) ?? 0, monto_estimado: null, fuente: "catálogo" })
  }
  vencimientos.sort((a, b) => a.fecha.localeCompare(b.fecha))
  const valorVence = (dias: number) => {
    const tope = sumarDiasISO(hoy, dias), vistos = new Set<string>()
    let t = 0
    for (const v of vencimientos) if (v.fecha <= tope && v.tipo === "VENCIMIENTO" && !vistos.has(v.ticker)) { vistos.add(v.ticker); t += propias.filter((p) => p.ticker === v.ticker).reduce((s, p) => s + p.valuacion_ars, 0) }
    return redondear(t)
  }
  const transfPend = transf.filter((t) => t.estado === "pendiente")
  const liquidez = {
    tramos: Object.fromEntries(Object.entries(tramos).map(([k, v]) => [k, redondear(v)])),
    vence_30: valorVence(30), vence_60: valorVence(60), vence_90: valorVence(90),
    transferencias_pendientes: redondear(transfPend.reduce((t, x) => t + n(x.monto), 0)),
    rescates_pendientes: movs.filter((m) => m.estado !== "confirmado" && m.tipo === "EGRESO_INFERIDO").length,
    expuesto_mercado: redondear(propias.filter((p) => p.tipo !== "MONEDA" && p.tipo !== "CAUCION" && p.tipo !== "PLAZO_FIJO").reduce((t, p) => t + p.valuacion_ars, 0)),
    en_terceros: redondear(cuentasOut.filter((c) => c.es_propia && !c.archivada && c.custodio && !/distribuidora|valiant|mercado ?pago/i.test(String(c.custodio))).reduce((t, c) => t + c.total_ars, 0)),
    nota: "Los plazos salen del plazo de liquidez cargado en cada instrumento (Configuración). \"Sin dato\" = no está cargado: no se asume por categoría.",
  }

  // Totales
  const liquidezArs = redondear(propias.filter((p) => p.tipo === "MONEDA").reduce((t, p) => t + p.valuacion_ars, 0) + mpTotal)
  const conCosto = propias.filter((p) => p.costo_ars != null && p.tipo !== "MONEDA")
  const colocado = propias.filter((p) => p.tipo !== "MONEDA")
  const ultimaEvo = evolucion[evolucion.length - 1], antEvo = evolucion[evolucion.length - 2]
  const ultimaAct = cuentasOut.filter((c) => !c.archivada && c.ultima_valuacion).map((c) => c.ultima_valuacion as string).sort().pop() ?? null
  const totales = {
    patrimonio_ars: redondear(total),
    patrimonio_sin_bancos_ars: redondear(totalPosiciones),
    mp_contado_en_bancos_ars: redondear(mpTotal),
    patrimonio_usd: tcHoy ? redondear(total / tcHoy.valor) : null,
    tipo_cambio: tcHoy,
    liquidez_ars: liquidezArs,
    colocado_ars: redondear(colocado.reduce((t, p) => t + p.valuacion_ars, 0)),
    costo_conocido_ars: redondear(conCosto.reduce((t, p) => t + (p.costo_ars ?? 0), 0)),
    costo_cubre_pct: colocado.length ? redondear((conCosto.reduce((t, p) => t + p.valuacion_ars, 0) / Math.max(1, colocado.reduce((t, p) => t + p.valuacion_ars, 0))) * 100, 1) : null,
    resultado_no_realizado_ars: conCosto.length ? redondear(conCosto.reduce((t, p) => t + (p.resultado_ars ?? 0), 0)) : null,
    resultado_realizado_ars: redondear([...propias, ...cerradas.filter((c) => c.es_propia)].reduce((t, p) => t + p.resultado_realizado_ars, 0)),
    cobrado_ars: redondear([...propias, ...cerradas.filter((c) => c.es_propia)].reduce((t, p) => t + p.cobrado_ars, 0) + n(mercadopago?.rendimientos_periodo)),
    variacion_ars: ultimaEvo && antEvo ? redondear(ultimaEvo.total_ars - antEvo.total_ars) : null,
    variacion_desde: antEvo?.fecha ?? null,
    ultima_actualizacion: ultimaAct,
    desactualizado: cuentasOut.some((c) => !c.archivada && c.desactualizada && c.metodo_actualizacion !== "banco"),
    en_terceros_ars: liquidez.en_terceros,
  }

  const pendientes = movs.filter((m) => m.estado === "pendiente" || m.estado === "inferido").map((m) => ({
    ...m, ticker: iById.get(m.instrumento_id)?.ticker ?? null, instrumento: iById.get(m.instrumento_id)?.nombre ?? null, cuenta: cById.get(m.cuenta_id)?.nombre ?? null,
  })).reverse()

  const variaciones = await variacionPorActivo(db, posiciones)
  const alertas = calcularAlertas({
    hoy, umbrales: Object.fromEntries(umbrales.filter((u) => u.activa).map((u) => [u.clave, n(u.valor)])),
    total: totalPosiciones,
    porEmisor: aLista(dist((p) => p.tipo === "MONEDA" ? "" : p.emisor || "")).filter((x) => x.nombre).map((x) => ({ emisor: x.nombre, valor: x.valor })),
    porActivo: posiciones.filter((p) => p.es_propia && p.tipo !== "MONEDA").map((p) => ({ ticker: p.ticker, valor: p.valuacion_ars, precio_at: p.precio_at, variacion_pct: variaciones.get(`${p.cuenta_id}:${p.instrumento_id}`) ?? null })),
    cuentas: cuentasOut.filter((c) => !c.archivada).map((c) => ({ nombre: c.nombre, ultima: c.ultima_valuacion, metodo: c.metodo_actualizacion })),
    vencimientos: vencimientos.map((v) => ({ ticker: v.ticker, fecha: v.fecha, tipo: v.tipo })),
    pendientes: pendientes.length,
    transferenciasPendientes: transfPend.map((t) => ({ fecha: t.fecha, monto: n(t.monto), destino: t.destino_tipo === "BANCO" ? "banco" : "otra cartera" })),
  })

  return {
    hoy, periodo, cuentas: cuentasOut, totales, posiciones: posiciones.sort((a, b) => b.valuacion_ars - a.valuacion_ars), cerradas, distribucion,
    evolucion, rentabilidad, mensual, liquidez, vencimientos, mercadopago, pendientes,
    transferencias: transf.slice(0, 50).map((t) => ({ ...t, cuenta: cById.get(t.cuenta_origen_id)?.nombre ?? null })),
    alertas, importaciones: imps.map((i) => ({ ...i, cuenta: cById.get(i.cuenta_id)?.nombre ?? null })), umbrales, instrumentos: instr,
  }
}

const diasDesde = (iso: string, hoy: string) => Math.floor((Date.parse(`${hoy}T12:00:00-03:00`) - Date.parse(iso.length <= 10 ? `${iso}T12:00:00-03:00` : iso)) / 864e5)
const umbral = (us: Row[], clave: string, def: number) => { const u = us.find((x) => x.clave === clave && x.activa); return u ? n(u.valor) : def }

/** Variación % de cada posición entre sus dos últimas valuaciones con precio (para alertas). */
async function variacionPorActivo(db: Db, posiciones: Row[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const ids = [...new Set(posiciones.filter((p) => p.tipo !== "MONEDA").map((p) => p.instrumento_id))]
  if (!ids.length) return out
  const { data } = await db.from("inv_precios").select("instrumento_id, cuenta_id, fecha, precio").in("instrumento_id", ids).order("fecha", { ascending: false }).limit(2000)
  const porClave = new Map<string, number[]>()
  for (const r of (data ?? []) as Row[]) {
    const k = `${r.cuenta_id}:${r.instrumento_id}`
    const arr = porClave.get(k) ?? []
    if (arr.length < 2) arr.push(n(r.precio))
    porClave.set(k, arr)
  }
  for (const [k, [ult, ant]] of porClave) if (ult != null && ant) out.set(k, redondear(((ult - ant) / ant) * 100, 2))
  return out
}

function armarEvolucion(snaps: Row[], mpHist: Row[], cuentas: Row[], tcA: (f: string) => { valor: number } | null, desde: string): Row[] {
  const fechas = [...new Set([...snaps.map((s) => s.fecha as string), ...mpHist.map((h) => h.fecha as string)])].sort()
  const ultimo = new Map<string, number>() // cuenta → total
  const porCuentaFecha = new Map<string, Map<string, Row>>()
  for (const s of snaps) {
    const m = porCuentaFecha.get(s.fecha) ?? new Map<string, Row>()
    m.set(s.cuenta_id, s) // por orden de fecha_valuacion, queda la última del día
    porCuentaFecha.set(s.fecha, m)
  }
  const mpPorFecha = new Map(mpHist.map((h) => [h.fecha, n(h.saldo)]))
  const mpId = cuentas.find((c) => c.metodo_actualizacion === "banco" && c.cuenta_bancaria_id)?.id
  const nombre = new Map(cuentas.map((c) => [c.id, c.nombre]))
  const out: Row[] = []
  for (const f of fechas) {
    for (const [cid, s] of porCuentaFecha.get(f) ?? []) ultimo.set(cid, n(s.total_ars))
    if (mpId && mpPorFecha.has(f)) ultimo.set(mpId, mpPorFecha.get(f)!)
    if (f < desde) continue
    const total = [...ultimo.values()].reduce((t, v) => t + v, 0)
    const tc = tcA(f)
    const fila: Row = { fecha: f, total_ars: redondear(total), total_usd: tc ? redondear(total / tc.valor) : null }
    for (const [cid, v] of ultimo) fila[nombre.get(cid) ?? cid] = redondear(v)
    out.push(fila)
  }
  return out
}

function calcularRentabilidad(evo: Row[], flujos: Row[], periodo: { desde: string; hasta: string }, tcA: (f: string) => { valor: number } | null, pendientes: number): Row {
  const puntos = evo.filter((e) => e.fecha >= periodo.desde && e.fecha <= periodo.hasta)
  const flujoEntre = (a: string, b: string) => flujos.filter((m) => m.fecha > a && m.fecha <= b).reduce((t, m) => t + flujoDe(m), 0)
  const pts = puntos.map((p, i) => ({ fecha: p.fecha, valor: p.total_ars, flujo: i === 0 ? 0 : flujoEntre(puntos[i - 1].fecha, p.fecha) }))
  const r = twr(pts)
  const ini = puntos[0], fin = puntos[puntos.length - 1]
  const flujoTotal = ini && fin ? flujoEntre(ini.fecha, fin.fecha) : 0
  const x = ini && fin && ini.fecha !== fin.fecha ? xirr([{ fecha: ini.fecha, monto: -ini.total_ars }, ...flujos.filter((m) => m.fecha > ini.fecha && m.fecha <= fin.fecha).map((m) => ({ fecha: m.fecha, monto: -flujoDe(m) })), { fecha: fin.fecha, monto: fin.total_ars }]) : { valor: null, motivo: "Hace falta al menos dos valuaciones en el período" }
  // En dólares: cada punto con el TC de SU fecha; si falta alguno, no se calcula
  const ptsUsd = pts.map((p) => { const tc = tcA(p.fecha); return tc ? { fecha: p.fecha, valor: p.valor / tc.valor, flujo: p.flujo / tc.valor } : null })
  const rUsd = ptsUsd.every(Boolean) ? twr(ptsUsd as any) : { valor: null, motivo: "Falta el tipo de cambio de alguna fecha del período" }
  const avisos: string[] = []
  if (pendientes) avisos.push(`Hay ${pendientes} movimiento${pendientes === 1 ? "" : "s"} sin clasificar en el período: si alguno fue un aporte o un retiro, la rentabilidad cambia. Es una estimación.`)
  return {
    desde: ini?.fecha ?? null, hasta: fin?.fecha ?? null,
    valor_inicial: ini?.total_ars ?? null, valor_final: fin?.total_ars ?? null, flujos_netos: redondear(flujoTotal),
    resultado_ars: ini && fin ? redondear(fin.total_ars - ini.total_ars - flujoTotal) : null,
    twr_pct: r.valor, twr_motivo: r.motivo ?? null, twr_usd_pct: rUsd.valor, twr_usd_motivo: rUsd.motivo ?? null,
    xirr_pct: x.valor, xirr_motivo: x.motivo ?? null,
    inflacion: { valor: null, motivo: "No disponible: el sistema todavía no tiene la serie de inflación (IPC). No se estima." },
    estimada: pendientes > 0, avisos,
    metodo: "TWR: subperíodos entre valuaciones encadenados, aportes y retiros a mitad de cada subperíodo (Dietz). XIRR: flujos de aportes/retiros + valor inicial y final. Mercado Pago entra por su saldo.",
  }
}

function resultadosMensuales(evo: Row[], flujos: Row[], confirmados: Row[], mp: Row | null): Row[] {
  const meses = new Map<string, Row>()
  const ultimoDelMes = new Map<string, Row>()
  for (const e of evo) ultimoDelMes.set(e.fecha.slice(0, 7), e)
  const ms = [...ultimoDelMes.keys()].sort()
  ms.forEach((m, i) => {
    const fin = ultimoDelMes.get(m)!, ini = i ? ultimoDelMes.get(ms[i - 1])! : null
    const fl = flujos.filter((x) => x.fecha.slice(0, 7) === m).reduce((t, x) => t + flujoDe(x), 0)
    const cobrado = confirmados.filter((x) => x.fecha.slice(0, 7) === m && ["INTERES", "DIVIDENDO", "RENDIMIENTO"].includes(x.tipo)).reduce((t, x) => t + n(x.importe_ars ?? x.importe), 0)
      + n((mp?.mensual ?? []).find((x: Row) => x.mes === m)?.monto)
    const realizado = confirmados.filter((x) => x.fecha.slice(0, 7) === m).reduce((t, x) => t + n(x.resultado_realizado_ars), 0)
    meses.set(m, { mes: m, valor_fin: fin.total_ars, variacion: ini ? redondear(fin.total_ars - ini.total_ars) : null, flujos: redondear(fl),
      resultado: ini ? redondear(fin.total_ars - ini.total_ars - fl) : null, cobrado: redondear(cobrado), realizado: redondear(realizado) })
  })
  return [...meses.values()]
}

// ─── Mercado Pago ────────────────────────────────────────────────────────────

/**
 * Rendimientos de MercadoPago: SOLO los movimientos del banco clasificados como "rendimientos"
 * (migración 20261127b). Transferencias de clientes, cobranzas o depósitos no entran.
 * El saldo es el de Bancos: se muestra acá como clasificación, no se suma dos veces.
 */
async function datosMercadoPago(db: Db, cuenta: Row, hoy: string, periodo: { desde: string; hasta: string }): Promise<Row> {
  const cb = cuenta.cuenta_bancaria_id as string
  const [saldo, histRes, rendRes, manuales] = await Promise.all([
    saldoBanco(db, cb),
    db.from("banco_saldos").select("saldo, al").eq("cuenta_bancaria_id", cb).order("al").limit(5000),
    db.from("banco_extractos_movimientos").select("id, fecha, monto, descripcion").eq("cuenta_bancaria_id", cb).eq("concepto_id", "rendimientos").order("fecha").limit(5000),
    db.from("inv_movimientos").select("fecha, importe_ars, importe").eq("cuenta_id", cuenta.id).eq("tipo", "RENDIMIENTO").eq("estado", "confirmado").is("banco_movimiento_id", null),
  ])
  const porDia = new Map<string, number>()
  for (const h of (histRes.data ?? []) as Row[]) porDia.set(fechaISO(h.al), n(h.saldo))
  const rend = [
    ...(((rendRes.error ? [] : rendRes.data) ?? []) as Row[]).map((r) => ({ fecha: r.fecha as string, monto: n(r.monto), fuente: "banco" })),
    ...(((manuales.data ?? []) as Row[]).map((r) => ({ fecha: r.fecha as string, monto: n(r.importe_ars ?? r.importe), fuente: "manual" }))),
  ].filter((r) => r.monto > 0)
  const mensual = new Map<string, number>()
  for (const r of rend) mensual.set(r.fecha.slice(0, 7), (mensual.get(r.fecha.slice(0, 7)) ?? 0) + r.monto)
  const suma = (desde: string, hasta = hoy) => redondear(rend.filter((r) => r.fecha >= desde && r.fecha <= hasta).reduce((t, r) => t + r.monto, 0))
  const ult30 = suma(sumarDiasISO(hoy, -30))
  // Tasa efectiva: solo si hay saldos del banco suficientes para un saldo promedio del período
  const saldos30 = [...porDia].filter(([f]) => f >= sumarDiasISO(hoy, -30)).map(([, v]) => v)
  const promedio = saldos30.length >= 10 ? saldos30.reduce((t, v) => t + v, 0) / saldos30.length : null
  return {
    cuenta_id: cuenta.id, cuenta_bancaria_id: cb, saldo: saldo.saldo, al: saldo.al, fuente_saldo: saldo.fuente,
    rendimientos_periodo: suma(periodo.desde, periodo.hasta), rendimientos_30d: ult30, rendimientos_anio: suma(`${hoy.slice(0, 4)}-01-01`),
    rendimientos_12m: suma(sumarDiasISO(hoy, -365)), rendimientos_total: redondear(rend.reduce((t, r) => t + r.monto, 0)),
    ultimo_dia: rend.length ? rend[rend.length - 1] : null,
    mensual: [...mensual].map(([mes, monto]) => ({ mes, monto: redondear(monto) })),
    diarios: rend.filter((r) => r.fecha >= sumarDiasISO(hoy, -60)),
    tasa_efectiva_anual_pct: promedio && promedio > 0 ? redondear(((1 + ult30 / promedio) ** (365 / 30) - 1) * 100, 2) : null,
    tasa_motivo: promedio ? "Rendimientos de los últimos 30 días sobre el saldo promedio leído del banco, anualizado (estimación)." : "No disponible: hacen falta al menos 10 saldos leídos del banco en los últimos 30 días.",
    capital_remunerado: { valor: null, motivo: "MercadoPago no informa qué parte del saldo rinde: se toma el saldo total como referencia." },
    historial: [...porDia].map(([fecha, s]) => ({ fecha, saldo: s })),
    sin_clasificacion: rendRes.error ? "Falta la clasificación de movimientos bancarios (migración 20261127b): no se pueden leer los rendimientos." : null,
  }
}

// ─── Cartera a una fecha / comparar ─────────────────────────────────────────

export async function carteraAFecha(db: Db, fecha: string): Promise<Row> {
  const cuentas = await cuentasCartera(db, true)
  const fin = `${fecha}T23:59:59-03:00`
  const out: Row[] = []
  for (const c of cuentas.filter((x) => x.es_propia && x.metodo_actualizacion !== "banco")) {
    const { data, error } = await db.from("inv_snapshots").select("id, fecha_valuacion, fecha, total_ars, tipo_cambio, alcance, fuente")
      .eq("cuenta_id", c.id).eq("anulado", false).lte("fecha_valuacion", fin).order("fecha_valuacion", { ascending: false }).limit(1)
    chequear(error)
    const s = (data ?? [])[0] as Row | undefined
    if (!s) { out.push({ cuenta: c.nombre, cuenta_id: c.id, snapshot: null, items: [] }); continue }
    const { data: items } = await db.from("inv_snapshot_items").select("instrumento_id, cantidad, precio, factor, importe_ars, costo_informado, resultado_informado, inv_instrumentos(ticker, nombre, tipo)").eq("snapshot_id", s.id)
    out.push({ cuenta: c.nombre, cuenta_id: c.id, snapshot: { ...s, es_exacta: s.fecha === fecha }, items: ((items ?? []) as Row[]).map((i) => ({ ...i, ...(i.inv_instrumentos ?? {}), inv_instrumentos: undefined })) })
  }
  const mp = cuentas.find((c) => c.metodo_actualizacion === "banco" && c.cuenta_bancaria_id && c.es_propia)
  let mercadopago: Row | null = null
  if (mp) {
    const { data } = await db.from("banco_saldos").select("saldo, al").eq("cuenta_bancaria_id", mp.cuenta_bancaria_id).lte("al", fin).order("al", { ascending: false }).limit(1)
    const s = (data ?? [])[0] as Row | undefined
    mercadopago = s ? { cuenta: mp.nombre, saldo: n(s.saldo), al: s.al } : { cuenta: mp.nombre, saldo: null, al: null }
  }
  const total = out.reduce((t, c) => t + n(c.snapshot?.total_ars), 0) + n(mercadopago?.saldo)
  return { fecha, cuentas: out, mercadopago, total_ars: redondear(total),
    nota: "Para cada cuenta se usa la última valuación registrada hasta esa fecha (puede ser de un día anterior: se indica en cada una)." }
}

// ─── Ficha de un activo ─────────────────────────────────────────────────────

export async function fichaActivo(db: Db, instrumentoId: string): Promise<Row> {
  const [{ data: i, error }, pos, precios, movs, items, flujos] = await Promise.all([
    db.from("inv_instrumentos").select("*").eq("id", instrumentoId).maybeSingle(),
    todas(() => db.from("inv_posiciones").select("*, cuentas_inversion(nombre, es_propia)").eq("instrumento_id", instrumentoId)),
    todas(() => db.from("inv_precios").select("fecha, precio, moneda, factor, fuente, cuenta_id").eq("instrumento_id", instrumentoId).order("fecha")),
    todas(() => db.from("inv_movimientos").select("*, cuentas_inversion(nombre)").eq("instrumento_id", instrumentoId).order("fecha")),
    todas(() => db.from("inv_snapshot_items").select("cantidad, importe_ars, inv_snapshots!inner(fecha, cuenta_id, anulado, importacion_id)").eq("instrumento_id", instrumentoId)),
    todas(() => db.from("inv_flujos").select("*").eq("instrumento_id", instrumentoId).order("fecha")),
  ])
  chequear(error)
  if (!i) throw new ErrorInversiones("No existe ese instrumento")
  // Evolución de la posición: suma por fecha de la última valuación de cada cuenta
  const porFecha = new Map<string, Map<string, { q: number; v: number }>>()
  for (const it of items.filter((x) => !x.inv_snapshots.anulado)) {
    const f = it.inv_snapshots.fecha as string
    const m = porFecha.get(f) ?? new Map()
    m.set(it.inv_snapshots.cuenta_id, { q: n(it.cantidad), v: n(it.importe_ars) })
    porFecha.set(f, m)
  }
  const acum = new Map<string, { q: number; v: number }>()
  const evolucion = [...porFecha.keys()].sort().map((f) => {
    for (const [c, x] of porFecha.get(f)!) acum.set(c, x)
    const vals = [...acum.values()]
    return { fecha: f, cantidad: vals.reduce((t, x) => t + x.q, 0), valuacion_ars: redondear(vals.reduce((t, x) => t + x.v, 0)) }
  })
  const importaciones = [...new Set(movs.map((m) => m.importacion_id).filter(Boolean))]
  return {
    instrumento: i, posiciones: pos.map((p) => ({ ...p, cuenta: p.cuentas_inversion?.nombre, es_propia: p.cuentas_inversion?.es_propia, cuentas_inversion: undefined })),
    precios, evolucion, flujos,
    movimientos: movs.map((m) => ({ ...m, cuenta: m.cuentas_inversion?.nombre, cuentas_inversion: undefined })),
    operaciones_confirmadas: movs.filter((m) => m.estado === "confirmado").map((m) => ({ fecha: m.fecha, tipo: m.tipo })),
    importaciones,
  }
}

// ─── Importación: confirmar ─────────────────────────────────────────────────

export interface ItemRevisado {
  ticker: string
  nombre: string
  instrumento_id: string | null
  tipo: TipoInstrumento
  moneda_denominacion: Moneda
  categoria: string | null
  cantidad: number
  precio: number | null
  factor: number
  importe_ars: number
  porcentaje: number | null
  costo_informado: number | null
  resultado_informado: number | null
  var_pct_informada: number | null
  texto?: string
}

/** Busca o crea en el catálogo los instrumentos de la revisión (el catálogo es compartido entre cuentas). */
export async function resolverInstrumentos(db: Db, items: ItemRevisado[], usuarioId: string): Promise<Map<string, Row>> {
  const cat = await instrumentos(db)
  const porTicker = new Map(cat.map((i) => [String(i.ticker).toUpperCase(), i]))
  const out = new Map<string, Row>()
  for (const it of items) {
    const t = it.ticker.toUpperCase()
    let ins = (it.instrumento_id && cat.find((c) => c.id === it.instrumento_id)) || porTicker.get(t)
    if (!ins) {
      const { data, error } = await db.from("inv_instrumentos").insert({
        ticker: t, nombre: it.nombre || t, tipo: it.tipo, moneda_denominacion: it.moneda_denominacion,
        moneda_cotizacion: "ARS", factor_cotizacion: it.factor, creado_por: usuarioId,
      }).select("*").single()
      if (error) {
        // carrera: otro lo creó recién
        const { data: ya } = await db.from("inv_instrumentos").select("*").ilike("ticker", t).maybeSingle()
        if (!ya) chequear(error)
        ins = ya as Row
      } else ins = data as Row
      porTicker.set(t, ins)
    }
    out.set(t, ins!)
  }
  return out
}

export async function confirmarImportacion(db: Db, args: {
  importacionId: string; usuarioId: string; items: ItemRevisado[]; alcance: Alcance; fechaValuacion: string
  tipoCambio: number | null; totalInformado: number | null; version: number; hashContenido: string
}): Promise<Row> {
  const { data: imp, error } = await db.from("inv_importaciones").select("*").eq("id", args.importacionId).maybeSingle()
  chequear(error)
  if (!imp) throw new ErrorInversiones("No existe esa importación")
  if (imp.estado === "confirmada") throw new ErrorInversiones("Esa importación ya se aplicó")
  const cuentaId = imp.cuenta_id as string
  // Duplicado por contenido (otra importación ya confirmada con lo mismo)
  const { data: dup } = await db.from("inv_importaciones").select("id, confirmado_at").eq("cuenta_id", cuentaId).eq("estado", "confirmada").eq("hash_contenido", args.hashContenido).limit(1)
  if (dup?.length) throw new ErrorInversiones("Ya se aplicó una importación con exactamente el mismo contenido para esta cartera.")

  const catalogo = await resolverInstrumentos(db, args.items, args.usuarioId)
  const resueltos: ItemResuelto[] = args.items.map((it) => {
    const ins = catalogo.get(it.ticker.toUpperCase())!
    return {
      instrumento_id: ins.id, ticker: ins.ticker, tipo: ins.tipo, cantidad: it.cantidad, precio: it.precio,
      moneda_precio: ins.tipo === "MONEDA" ? (ins.ticker === "USD" ? "USD" : "ARS") : "ARS", factor: it.factor, importe_ars: it.importe_ars,
      porcentaje: it.porcentaje, costo_informado: it.costo_informado, resultado_informado: it.resultado_informado, var_pct_informada: it.var_pct_informada,
      categoria: it.categoria, texto: it.texto,
    }
  })
  const previas = await posicionesDeCuenta(db, cuentaId)
  const { data: ult } = await db.from("inv_snapshots").select("fecha_valuacion").eq("cuenta_id", cuentaId).eq("anulado", false).eq("es_historica", false).order("fecha_valuacion", { ascending: false }).limit(1)
  const fechaVal = isoUTC(args.fechaValuacion)
  const plan = planificarImportacion({
    importacionId: args.importacionId, previas, items: resueltos, alcance: args.alcance, fechaValuacion: fechaVal,
    ultimaValuacion: ult?.[0] ? isoUTC((ult[0] as Row).fecha_valuacion) : null, haySnapshots: !!ult?.length, tipoCambio: args.tipoCambio,
  })
  const fecha = fechaISO(fechaVal)
  const snapshotId = crypto.randomUUID()
  const res = await aplicar(db, {
    usuario_id: args.usuarioId, cuenta_id: cuentaId, version_esperada: args.version, importacion_id: args.importacionId,
    hash_contenido: args.hashContenido, alcance: args.alcance, es_historica: plan.esHistorica, fecha_valuacion: fechaVal,
    revisada: { items: args.items, previas, cambios: plan.cambios },
    snapshot: { id: snapshotId, cuenta_id: cuentaId, fecha_valuacion: fechaVal, fecha, fuente: "captura", alcance: args.alcance, es_inicial: plan.esInicial,
      es_historica: plan.esHistorica, importacion_id: args.importacionId, total_ars: plan.total_ars, total_informado: args.totalInformado,
      liquidez_ars: plan.liquidez_ars, tipo_cambio: args.tipoCambio, tipo_cambio_fuente: args.tipoCambio ? "bróker" : null },
    items: resueltos.map((r) => ({ instrumento_id: r.instrumento_id, cantidad: r.cantidad, precio: r.precio, moneda_precio: r.moneda_precio, factor: r.factor,
      importe_ars: r.importe_ars, porcentaje: r.porcentaje, costo_informado: r.costo_informado, resultado_informado: r.resultado_informado,
      var_pct_informada: r.var_pct_informada, categoria_broker: r.categoria, texto_original: r.texto ?? null })),
    posiciones: plan.posiciones.map((p) => ({ ...p, cuenta_id: cuentaId })),
    movimientos: plan.movimientos.map((m) => ({ ...m, cuenta_id: cuentaId, fecha, importacion_id: args.importacionId, snapshot_id: snapshotId,
      importe_ars: null, es_flujo_externo: false })),
    precios: resueltos.filter((r) => r.precio != null && r.tipo !== "MONEDA").map((r) => ({ instrumento_id: r.instrumento_id, fecha, al: fechaVal, precio: r.precio,
      moneda: r.moneda_precio, factor: r.factor, fuente: "captura", cuenta_id: cuentaId, importacion_id: args.importacionId })),
    ultimo_precio: resueltos.filter((r) => r.precio != null && r.tipo !== "MONEDA").map((r) => ({ instrumento_id: r.instrumento_id, precio: r.precio, moneda: r.moneda_precio, at: fechaVal, fuente: "captura" })),
    tipos_cambio: args.tipoCambio ? [{ fecha, tipo: "BROKER", valor: args.tipoCambio, fuente: "captura", cuenta_id: cuentaId }] : [],
  })
  // Mismo instrumento en otras cuentas (ej. VAHA en la cartera de Fabián): se OFRECE actualizar la valuación
  const otras = plan.esHistorica ? [] : await posicionesConPrecioViejo(db, cuentaId, resueltos, fechaVal)
  return { ...res, plan: { esHistorica: plan.esHistorica, esInicial: plan.esInicial, cambios: plan.cambios, movimientos: plan.movimientos.length }, otras_cuentas: otras }
}

async function posicionesConPrecioViejo(db: Db, cuentaId: string, items: ItemResuelto[], at: string): Promise<Row[]> {
  const ids = items.filter((i) => i.tipo !== "MONEDA" && i.precio != null).map((i) => i.instrumento_id)
  if (!ids.length) return []
  const { data } = await db.from("inv_posiciones").select("cuenta_id, instrumento_id, cantidad, precio, factor, precio_at, cuentas_inversion(nombre)")
    .in("instrumento_id", ids).neq("cuenta_id", cuentaId).eq("cerrada", false)
  return ((data ?? []) as Row[])
    .filter((p) => !p.precio_at || p.precio_at < at)
    .map((p) => {
      const it = items.find((i) => i.instrumento_id === p.instrumento_id)!
      return { cuenta_id: p.cuenta_id, cuenta: p.cuentas_inversion?.nombre, instrumento_id: p.instrumento_id, ticker: it.ticker, cantidad: n(p.cantidad),
        precio_actual: nn(p.precio), precio_nuevo: it.precio, factor: it.factor, mismo_factor: n(p.factor) === it.factor, at }
    })
    .filter((p) => p.mismo_factor)
}

// ─── Operaciones manuales ───────────────────────────────────────────────────

export interface Operacion {
  cuenta_id: string
  instrumento_id: string | null
  tipo: TipoOperacion
  fecha: string
  cantidad: number
  precio: number | null
  importe: number | null
  moneda: Moneda
  factor: number
  gastos: number
  tipo_cambio: number | null
  fondos: "cuenta" | "externo" | "desconocido"
  origen_fondos: string | null
  observaciones: string | null
  comprobante_path: string | null
  idem_key: string
  version: number
}

/** Compra, venta, suscripción, rescate, cobros, gastos, aportes y retiros cargados a mano. */
export async function registrarOperacion(db: Db, op: Operacion, usuarioId: string): Promise<Row> {
  const posiciones = await posicionesDeCuenta(db, op.cuenta_id)
  const cat = await instrumentos(db)
  const instr = op.instrumento_id ? cat.find((i) => i.id === op.instrumento_id) : null
  if (op.instrumento_id && !instr) throw new ErrorInversiones("No existe ese instrumento")
  const moneda = cat.find((i) => i.tipo === "MONEDA" && i.ticker === (op.moneda === "USD" ? "USD" : "ARS"))
  const vacia = (id: string): PosicionActual => ({ instrumento_id: id, cantidad: 0, costo_ars: null, costo_usd: null, costo_origen: null, precio: null, precio_moneda: null, factor: op.factor || 1, valuacion_ars: 0, precio_at: null, precio_fuente: null, cantidad_at: null, cantidad_fuente: null, resultado_realizado_ars: 0, cobrado_ars: 0, cerrada: true, cerrada_at: null })
  const aArs = (v: number) => (op.moneda === "USD" ? (op.tipo_cambio ? v * op.tipo_cambio : NaN) : v)
  const at = new Date(`${op.fecha}T12:00:00-03:00`).toISOString()
  const pedido: Row = { usuario_id: usuarioId, cuenta_id: op.cuenta_id, version_esperada: op.version, posiciones: [], movimientos: [], precios: [], ultimo_precio: [] }
  const mov: Row = {
    id: crypto.randomUUID(), cuenta_id: op.cuenta_id, instrumento_id: op.instrumento_id, tipo: op.tipo, estado: "confirmado", fecha: op.fecha, fecha_exacta: true,
    cantidad: null, precio: op.precio, moneda: op.moneda, factor: op.factor || 1, importe: null, importe_ars: null, tipo_cambio: op.tipo_cambio,
    gastos: op.gastos || 0, origen_fondos: op.origen_fondos, es_flujo_externo: FLUJOS_EXTERNOS.includes(op.tipo) || op.fondos === "externo",
    comprobante_path: op.comprobante_path, observaciones: op.observaciones, idem_key: op.idem_key,
  }
  let efectoCaja = 0 // en la moneda de la operación: + entra plata a la cartera, − sale

  if (instr && instr.tipo !== "MONEDA") {
    const prev = posiciones.find((p) => p.instrumento_id === instr.id) ?? vacia(instr.id)
    const e = aplicarOperacion(prev, { tipo: op.tipo, cantidad: op.cantidad, precio: op.precio, importe: op.importe, factor: op.factor || 1, gastos: op.gastos || 0, tc: op.tipo_cambio, moneda: op.moneda, fecha: op.fecha })
    const pos = { ...e.posicion }
    if (op.precio != null && ["COMPRA", "SUSCRIPCION", "VENTA", "RESCATE", "POSICION_INICIAL"].includes(op.tipo)) {
      pos.precio = op.precio; pos.precio_moneda = op.moneda; pos.factor = op.factor || 1; pos.precio_at = at; pos.precio_fuente = "manual"
      pos.valuacion_ars = redondear(aArs((pos.cantidad * op.precio) / (op.factor || 1)))
      pedido.precios.push({ instrumento_id: instr.id, fecha: op.fecha, al: at, precio: op.precio, moneda: op.moneda, factor: op.factor || 1, fuente: "manual", cuenta_id: op.cuenta_id })
      pedido.ultimo_precio.push({ instrumento_id: instr.id, precio: op.precio, moneda: op.moneda, at, fuente: "manual" })
    }
    if (op.tipo !== "AMORTIZACION" && op.tipo !== "INTERES" && op.tipo !== "DIVIDENDO" && op.tipo !== "RENDIMIENTO") { pos.cantidad_at = at; pos.cantidad_fuente = "manual" }
    pedido.posiciones.push({ ...pos, cuenta_id: op.cuenta_id })
    const signo = ["COMPRA", "SUSCRIPCION", "TRANSFERENCIA_ENTRADA", "POSICION_INICIAL"].includes(op.tipo) ? 1 : ["VENTA", "RESCATE", "TRANSFERENCIA_SALIDA"].includes(op.tipo) ? -1 : 0
    mov.cantidad = signo ? signo * Math.abs(op.cantidad) : op.cantidad || null
    mov.costo_asignado_ars = e.costo_asignado_ars
    mov.resultado_realizado_ars = e.resultado_realizado_ars
    mov.importe_ars = e.importe_ars
    mov.importe = op.moneda === "ARS" ? e.importe_ars : op.tipo_cambio ? redondear(e.importe_ars / op.tipo_cambio) : null
    if (e.motivo_sin_resultado) mov.observaciones = [op.observaciones, e.motivo_sin_resultado].filter(Boolean).join(" · ")
    // La plata de la operación sale de / vuelve a la liquidez de la cartera (si así se indicó)
    if (op.fondos === "cuenta" && !["TRANSFERENCIA_ENTRADA", "TRANSFERENCIA_SALIDA", "POSICION_INICIAL"].includes(op.tipo)) efectoCaja = op.moneda === "ARS" ? e.importe_ars : e.importe_ars / (op.tipo_cambio || 1)
  } else {
    // Movimiento de plata de la cartera: aporte, retiro, gasto, comisión, rendimiento sin instrumento, ajuste
    const monto = Math.abs(op.importe ?? 0)
    if (!monto) throw new ErrorInversiones("Falta el importe")
    const signo = ["APORTE", "RENDIMIENTO", "INTERES", "DIVIDENDO", "TRANSFERENCIA_ENTRADA"].includes(op.tipo) ? 1 : op.tipo === "AJUSTE" ? Math.sign(op.importe ?? 0) || 1 : -1
    mov.importe = signo * monto
    mov.importe_ars = redondear(aArs(signo * monto))
    if (Number.isNaN(mov.importe_ars)) throw new ErrorInversiones("Falta el tipo de cambio")
    mov.instrumento_id = moneda?.id ?? null
    efectoCaja = signo * monto
  }

  if (efectoCaja && moneda) {
    const prevCaja = posiciones.find((p) => p.instrumento_id === moneda.id) ?? vacia(moneda.id)
    const q = redondear(prevCaja.cantidad + efectoCaja, 2)
    pedido.posiciones.push({ ...prevCaja, cuenta_id: op.cuenta_id, cantidad: q, factor: 1, precio: op.moneda === "USD" ? op.tipo_cambio : 1, precio_moneda: "ARS",
      valuacion_ars: redondear(op.moneda === "USD" ? q * (op.tipo_cambio ?? 0) : q), costo_ars: redondear(op.moneda === "USD" ? q * (op.tipo_cambio ?? 0) : q),
      costo_origen: "moneda", cerrada: false, cerrada_at: null, cantidad_at: at, cantidad_fuente: "manual", precio_at: at, precio_fuente: "manual" })
  }
  pedido.movimientos.push(mov)
  if (op.tipo_cambio) pedido.tipos_cambio = [{ fecha: op.fecha, tipo: "MEP", valor: op.tipo_cambio, fuente: "manual", cuenta_id: op.cuenta_id }]
  const res = await aplicar(db, pedido)
  await snapshotDelSistema(db, op.cuenta_id, usuarioId, "manual")
  return { ...res, movimiento: mov }
}

/** Foto de la cartera después de un cambio manual (para el historial y la evolución). */
export async function snapshotDelSistema(db: Db, cuentaId: string, usuarioId: string, fuente: "manual" | "sistema"): Promise<void> {
  const ps = (await posicionesDeCuenta(db, cuentaId)).filter((p) => !p.cerrada && p.cantidad !== 0)
  const cat = new Map((await instrumentos(db)).map((i) => [i.id, i]))
  const ahora = new Date().toISOString()
  const { data: c } = await db.from("cuentas_inversion").select("version").eq("id", cuentaId).single()
  const tc = await tcVigente(db, hoyISO())
  await aplicar(db, {
    usuario_id: usuarioId, cuenta_id: cuentaId, version_esperada: (c as Row).version,
    snapshot: { cuenta_id: cuentaId, fecha_valuacion: ahora, fecha: hoyISO(), fuente, alcance: "completa", total_ars: redondear(ps.reduce((t, p) => t + p.valuacion_ars, 0)),
      liquidez_ars: redondear(ps.filter((p) => cat.get(p.instrumento_id)?.tipo === "MONEDA").reduce((t, p) => t + p.valuacion_ars, 0)), tipo_cambio: tc, tipo_cambio_fuente: tc ? "último registrado" : null },
    items: ps.map((p) => ({ instrumento_id: p.instrumento_id, cantidad: p.cantidad, precio: p.precio, moneda_precio: p.precio_moneda, factor: p.factor, importe_ars: p.valuacion_ars })),
  })
}

async function tcVigente(db: Db, fecha: string): Promise<number | null> {
  const { data } = await db.from("inv_tipos_cambio").select("valor").lte("fecha", fecha).order("fecha", { ascending: false }).limit(1)
  return data?.[0] ? n((data[0] as Row).valor) : null
}

/** Actualizar la cotización de una posición (manual, o la que se ofreció desde otra cuenta). No cambia cantidades. */
export async function actualizarPrecio(db: Db, a: { cuenta_id: string; instrumento_id: string; precio: number; moneda: Moneda; factor: number; tipo_cambio: number | null; at: string; fuente: string; version?: number }, usuarioId: string): Promise<Row> {
  const pos = (await posicionesDeCuenta(db, a.cuenta_id)).find((p) => p.instrumento_id === a.instrumento_id)
  if (!pos || pos.cerrada) throw new ErrorInversiones("Esa cuenta no tiene ese activo")
  const valor = (pos.cantidad * a.precio) / (a.factor || 1)
  const valuacion = a.moneda === "USD" ? (a.tipo_cambio ? valor * a.tipo_cambio : NaN) : valor
  if (Number.isNaN(valuacion)) throw new ErrorInversiones("Falta el tipo de cambio")
  const fecha = fechaISO(a.at)
  const { data: c } = await db.from("cuentas_inversion").select("version").eq("id", a.cuenta_id).single()
  const res = await aplicar(db, {
    usuario_id: usuarioId, cuenta_id: a.cuenta_id, version_esperada: a.version ?? (c as Row).version,
    posiciones: [{ ...pos, cuenta_id: a.cuenta_id, precio: a.precio, precio_moneda: a.moneda, factor: a.factor || 1, valuacion_ars: redondear(valuacion), precio_at: a.at, precio_fuente: a.fuente }],
    precios: [{ instrumento_id: a.instrumento_id, fecha, al: a.at, precio: a.precio, moneda: a.moneda, factor: a.factor || 1, fuente: a.fuente, cuenta_id: a.cuenta_id }],
    ultimo_precio: [{ instrumento_id: a.instrumento_id, precio: a.precio, moneda: a.moneda, at: a.at, fuente: a.fuente }],
  })
  await snapshotDelSistema(db, a.cuenta_id, usuarioId, "sistema")
  return res
}

/**
 * Clasificar un movimiento inferido de una captura (compra, venta, rescate, transferencia…).
 * La cantidad ya está en la posición (la puso la captura): acá solo se corrige el costo con el
 * precio real si se conoce, y se calcula el resultado realizado si es venta/rescate con precio.
 */
export async function clasificarMovimiento(db: Db, a: { id: string; tipo: string; precio: number | null; importe: number | null; gastos: number; fecha: string | null; tipo_cambio: number | null; observaciones: string | null }, usuarioId: string): Promise<Row> {
  const { data: m, error } = await db.from("inv_movimientos").select("*").eq("id", a.id).maybeSingle()
  chequear(error)
  if (!m) throw new ErrorInversiones("No existe ese movimiento")
  if (m.estado === "confirmado" || m.estado === "anulado") throw new ErrorInversiones(`Ese movimiento ya está ${m.estado}`)
  const entra = n(m.cantidad) > 0
  const permitidos = entra ? ["COMPRA", "SUSCRIPCION", "TRANSFERENCIA_ENTRADA", "AJUSTE", "INTERES", "DIVIDENDO"] : ["VENTA", "RESCATE", "AMORTIZACION", "VENCIMIENTO", "TRANSFERENCIA_SALIDA", "AJUSTE"]
  if (!permitidos.includes(a.tipo)) throw new ErrorInversiones(`Un ${entra ? "ingreso" : "egreso"} no puede ser ${a.tipo}`)
  const pos = (await posicionesDeCuenta(db, m.cuenta_id)).find((p) => p.instrumento_id === m.instrumento_id)
  const q = Math.abs(n(m.cantidad)), factor = n(m.factor) || 1
  const aArs = (v: number) => (m.moneda === "USD" ? (a.tipo_cambio ? v * a.tipo_cambio : NaN) : v)
  const cambio: Row = { id: m.id, tipo: a.tipo, estado: "confirmado", fecha: a.fecha ?? m.fecha, fecha_exacta: !!a.fecha, precio: a.precio ?? m.precio,
    precio_es_referencia: a.precio == null, gastos: a.gastos || 0, tipo_cambio: a.tipo_cambio, observaciones: [m.observaciones, a.observaciones].filter(Boolean).join(" · "),
    es_flujo_externo: a.tipo === "TRANSFERENCIA_ENTRADA" || a.tipo === "TRANSFERENCIA_SALIDA" }
  const pedido: Row = { usuario_id: usuarioId, cuenta_id: m.cuenta_id, movimientos_cambios: [cambio], posiciones: [] }
  if (entra) {
    const ajuste = a.tipo === "COMPRA" || a.tipo === "SUSCRIPCION" ? ajusteCostoPorClasificacion({ cantidad: q, precio_ref: m.precio_es_referencia ? nn(m.precio) : null, precio_real: a.precio, factor, gastos: a.gastos }) : null
    const brutoArs = a.importe != null ? aArs(a.importe) : a.precio != null ? aArs((q * a.precio) / factor) : null
    if (brutoArs != null && Number.isNaN(brutoArs)) throw new ErrorInversiones("Falta el tipo de cambio")
    cambio.importe_ars = brutoArs != null ? -redondear(brutoArs + (a.gastos || 0)) : null
    if (a.tipo === "TRANSFERENCIA_ENTRADA") cambio.importe_ars = brutoArs != null ? redondear(brutoArs) : (m.precio != null ? redondear(aArs((q * n(m.precio)) / factor)) : null)
    if (pos && ajuste != null && pos.costo_ars != null) pedido.posiciones.push({ ...pos, cuenta_id: m.cuenta_id, costo_ars: redondear(pos.costo_ars + ajuste), costo_origen: pos.costo_origen === "referencia" ? "operaciones" : "mixto" })
  } else {
    const netoArs = a.importe != null ? aArs(a.importe) - (a.gastos || 0) : a.precio != null ? aArs((q * a.precio) / factor) - (a.gastos || 0) : null
    if (netoArs != null && Number.isNaN(netoArs)) throw new ErrorInversiones("Falta el tipo de cambio")
    const costo = nn(m.costo_asignado_ars)
    const esVenta = ["VENTA", "RESCATE", "VENCIMIENTO"].includes(a.tipo)
    if (a.tipo === "AMORTIZACION") cambio.resultado_realizado_ars = netoArs != null && costo != null && netoArs > costo ? redondear(netoArs - costo) : null
    else cambio.resultado_realizado_ars = esVenta && netoArs != null && costo != null ? redondear(netoArs - costo) : null
    cambio.importe_ars = netoArs != null ? redondear(a.tipo === "TRANSFERENCIA_SALIDA" ? -netoArs : netoArs) : null
    if (a.tipo === "TRANSFERENCIA_SALIDA" && cambio.importe_ars == null && m.precio != null) cambio.importe_ars = -redondear(aArs((q * n(m.precio)) / factor))
    if (pos && cambio.resultado_realizado_ars != null) pedido.posiciones.push({ ...pos, cuenta_id: m.cuenta_id, resultado_realizado_ars: redondear(pos.resultado_realizado_ars + cambio.resultado_realizado_ars) })
  }
  if (a.tipo_cambio) pedido.tipos_cambio = [{ fecha: cambio.fecha, tipo: "MEP", valor: a.tipo_cambio, fuente: "manual", cuenta_id: m.cuenta_id }]
  return aplicar(db, pedido)
}

/** Retiro de una cartera hacia un banco de la empresa: queda pendiente de acreditación. */
export async function retirarABanco(db: Db, a: { cuenta_id: string; cuenta_bancaria_id: string; monto: number; fecha: string; observaciones: string | null; idem_key: string; descontar_liquidez: boolean }, usuarioId: string): Promise<Row> {
  if (!(a.monto > 0)) throw new ErrorInversiones("El monto tiene que ser mayor a 0")
  const { data: cb } = await db.from("cuentas_bancarias").select("id, nombre").eq("id", a.cuenta_bancaria_id).maybeSingle()
  if (!cb) throw new ErrorInversiones("No existe esa cuenta bancaria")
  const { data: c } = await db.from("cuentas_inversion").select("id, nombre, version").eq("id", a.cuenta_id).single()
  const tId = crypto.randomUUID()
  const pedido: Row = {
    usuario_id: usuarioId, cuenta_id: a.cuenta_id, version_esperada: (c as Row).version,
    transferencias: [{ id: tId, cuenta_origen_id: a.cuenta_id, destino_tipo: "BANCO", cuenta_bancaria_id: a.cuenta_bancaria_id, monto: a.monto, fecha: a.fecha, estado: "pendiente", observaciones: a.observaciones }],
    movimientos: [], posiciones: [],
  }
  const cat = await instrumentos(db)
  const ars = cat.find((i) => i.tipo === "MONEDA" && i.ticker === "ARS")
  pedido.movimientos.push({ id: crypto.randomUUID(), cuenta_id: a.cuenta_id, instrumento_id: ars?.id ?? null, tipo: "RETIRO", estado: "confirmado", fecha: a.fecha,
    importe: -a.monto, importe_ars: -a.monto, moneda: "ARS", es_flujo_externo: true, transferencia_id: tId, idem_key: a.idem_key,
    observaciones: `Retiro a ${(cb as Row).nombre}${a.observaciones ? ` · ${a.observaciones}` : ""}` })
  if (a.descontar_liquidez && ars) {
    const caja = (await posicionesDeCuenta(db, a.cuenta_id)).find((p) => p.instrumento_id === ars.id)
    if (!caja || caja.cantidad + 0.005 < a.monto) throw new ErrorInversiones(`La cartera no tiene esa liquidez en pesos (tiene ${redondear(caja?.cantidad ?? 0)}). Registrá primero la venta o el rescate.`)
    const q = redondear(caja.cantidad - a.monto)
    pedido.posiciones.push({ ...caja, cuenta_id: a.cuenta_id, cantidad: q, valuacion_ars: q, costo_ars: q, cantidad_at: new Date().toISOString(), cantidad_fuente: "manual" })
  }
  const res = await aplicar(db, pedido)
  await snapshotDelSistema(db, a.cuenta_id, usuarioId, "sistema")
  return { ...res, transferencia_id: tId }
}

/**
 * La plata llegó al banco. Se registra en el kardex como TRANSFERENCIA_INTERNA (INVERSION → BANCO),
 * igual que cualquier transferencia entre cuentas. Si el crédito del banco ya está leído, se vincula
 * con ese kardex (como hace la conciliación); si no, la conciliación lo va a emparejar sola cuando
 * se lea (monto exacto, misma cuenta). Así el ingreso no se cuenta dos veces.
 */
export async function acreditarTransferencia(db: Db, a: { id: string; banco_movimiento_id: string | null }, usuarioId: string): Promise<Row> {
  const { data: t, error } = await db.from("inv_transferencias").select("*").eq("id", a.id).maybeSingle()
  chequear(error)
  if (!t) throw new ErrorInversiones("No existe esa transferencia")
  if (t.estado !== "pendiente") throw new ErrorInversiones(`La transferencia ya está ${t.estado}`)
  if (t.destino_tipo !== "BANCO") throw new ErrorInversiones("Solo las transferencias a bancos pasan por el kardex")
  if (a.banco_movimiento_id) {
    const { data: bm } = await db.from("banco_extractos_movimientos").select("id, monto, estado_matching, cuenta_bancaria_id").eq("id", a.banco_movimiento_id).maybeSingle()
    if (!bm) throw new ErrorInversiones("No existe ese movimiento del banco")
    if ((bm as Row).cuenta_bancaria_id !== t.cuenta_bancaria_id) throw new ErrorInversiones("Ese movimiento es de otra cuenta bancaria")
    if (Math.abs(n((bm as Row).monto) - n(t.monto)) > 0.005) throw new ErrorInversiones("El importe del banco no coincide con el de la transferencia")
    if (!["PENDIENTE", "SUGERIDO"].includes((bm as Row).estado_matching)) throw new ErrorInversiones("Ese crédito del banco ya está conciliado con otra cosa")
  }
  const { data: c } = await db.from("cuentas_inversion").select("nombre").eq("id", t.cuenta_origen_id).single()
  return aplicar(db, {
    usuario_id: usuarioId,
    kardex: { concepto: `Retiro de inversiones: ${(c as Row).nombre}`, monto: n(t.monto), cuenta_inversion_id: t.cuenta_origen_id, cuenta_bancaria_id: t.cuenta_bancaria_id, transferencia_id: t.id },
    ...(a.banco_movimiento_id ? { banco_movimiento: { id: a.banco_movimiento_id } } : {}),
    transferencias_cambios: [{ id: t.id, estado: "acreditada", banco_movimiento_id: a.banco_movimiento_id }],
  })
}

/** Créditos del banco todavía sin conciliar que podrían ser esta transferencia (mismo monto, ±10 días). */
export async function creditosCandidatos(db: Db, transferenciaId: string): Promise<Row[]> {
  const { data: t } = await db.from("inv_transferencias").select("*").eq("id", transferenciaId).maybeSingle()
  if (!t || !(t as Row).cuenta_bancaria_id) return []
  const { data } = await db.from("banco_extractos_movimientos").select("id, fecha, descripcion, monto, estado_matching")
    .eq("cuenta_bancaria_id", (t as Row).cuenta_bancaria_id).in("estado_matching", ["PENDIENTE", "SUGERIDO"]).eq("monto", (t as Row).monto)
    .gte("fecha", sumarDiasISO((t as Row).fecha, -3)).lte("fecha", sumarDiasISO((t as Row).fecha, 10)).limit(20)
  return (data ?? []) as Row[]
}

/**
 * Corregir una importación equivocada: se anula su snapshot y sus movimientos inferidos, y la
 * posición vuelve a como estaba antes (guardada en la importación). Solo la ÚLTIMA de la cartera
 * y si después no se registró nada a mano. Queda todo en la auditoría.
 */
export async function anularImportacion(db: Db, importacionId: string, motivo: string, usuarioId: string): Promise<Row> {
  if (!motivo?.trim()) throw new ErrorInversiones("Escribí el motivo")
  const { data: imp } = await db.from("inv_importaciones").select("*").eq("id", importacionId).maybeSingle()
  if (!imp) throw new ErrorInversiones("No existe esa importación")
  if (imp.estado !== "confirmada" || !imp.snapshot_id) throw new ErrorInversiones("Solo se anulan importaciones aplicadas")
  const { data: posteriores } = await db.from("inv_snapshots").select("id, fuente").eq("cuenta_id", imp.cuenta_id).eq("anulado", false).gt("created_at", (await db.from("inv_snapshots").select("created_at").eq("id", imp.snapshot_id).single()).data!.created_at)
  if ((posteriores ?? []).length) throw new ErrorInversiones("Después de esta importación hubo otras actualizaciones de la cartera: anulá primero las más nuevas.")
  const { data: movs } = await db.from("inv_movimientos").select("id, estado").eq("importacion_id", importacionId).neq("estado", "anulado")
  const previas = ((imp.revisada?.previas ?? []) as PosicionActual[])
  const actuales = await posicionesDeCuenta(db, imp.cuenta_id)
  const restaurar: Row[] = imp.es_historica ? [] : [
    ...previas.map((p) => ({ ...p, cuenta_id: imp.cuenta_id })),
    ...actuales.filter((a) => !previas.some((p) => p.instrumento_id === a.instrumento_id)).map((a) => ({ ...a, cuenta_id: imp.cuenta_id, cantidad: 0, valuacion_ars: 0, costo_ars: null, cerrada: true, cerrada_at: new Date().toISOString() })),
  ]
  const { data: c } = await db.from("cuentas_inversion").select("version").eq("id", imp.cuenta_id).single()
  return aplicar(db, {
    usuario_id: usuarioId, cuenta_id: imp.cuenta_id, version_esperada: (c as Row).version,
    anular_snapshot: { id: imp.snapshot_id, motivo },
    movimientos_cambios: ((movs ?? []) as Row[]).map((m) => ({ id: m.id, estado: "anulado", anulado_motivo: `Importación anulada: ${motivo}` })),
    posiciones: restaurar,
  })
}
