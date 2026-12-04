/**
 * Motor DETERMINÍSTICO del módulo de inversiones (docs/inversiones/PLAN.md §3).
 *
 * Sin IA, sin base de datos y sin imports de la app: funciones puras, probadas en motor.test.ts
 * (`node --test lib/inversiones/motor.test.ts`). La IA solo transcribe la captura; TODO lo que
 * se calcula (factor de cotización, validaciones, diferencias de cantidad, costo promedio,
 * resultados, TWR, XIRR, liquidez, alertas) sale de acá.
 *
 * Reglas que no se rompen:
 *  - No se inventan precios de ejecución, fechas, comisiones ni ganancias: un aumento o una baja
 *    de cantidad detectada en una captura es un movimiento INFERIDO pendiente de clasificar.
 *  - La primera importación es POSICIÓN INICIAL, no compras.
 *  - Un activo que no aparece se cierra SOLO si la importación es de la cartera completa.
 *  - Una captura con fecha anterior a la última valuación es histórica: no cambia la posición actual.
 *  - Costo por PRECIO PROMEDIO PONDERADO por cuenta × instrumento.
 *  - Lo que no se puede calcular se devuelve null con el motivo, nunca un número aproximado escondido.
 */

// ─── Tipos ───────────────────────────────────────────────────────────────────

export type Moneda = "ARS" | "USD" | "OTRA"
export type TipoInstrumento = "ACCION" | "CEDEAR" | "BONO" | "LETRA" | "ON" | "FCI" | "CAUCION" | "MONEDA" | "ETF" | "PLAZO_FIJO" | "OTRO"
export type Alcance = "completa" | "parcial"
export type NivelAviso = "error" | "advertencia" | "info"

export interface Aviso { nivel: NivelAviso; codigo: string; mensaje: string; ticker?: string }

/** Un renglón tal como lo leyó la IA (ya con montos parseados a número). */
export interface ItemLeido {
  ticker: string
  nombre: string
  categoria: string | null
  cantidad: number | null
  precio: number | null
  importe: number | null
  porcentaje: number | null
  costo: number | null
  var_pct: number | null
  resultado: number | null
  /** USD si el nombre / la categoría dicen U$S, USD, "dólar"… (moneda del activo, no de la valuación) */
  moneda_denominacion: Moneda | null
  es_moneda?: boolean
  confianza?: "alta" | "media" | "baja"
  texto?: string
}

export interface LecturaCartera {
  items: ItemLeido[]
  subtotales: { categoria: string; importe: number }[]
  total: number | null
  tipo_cambio: number | null
  fecha_valuacion: string | null
  comitente: string | null
  plataforma: string | null
  /** La IA cree que se ve la cartera entera (total al pie, sin cortes). La persona confirma. */
  parece_completa: boolean
}

/** Renglón ya resuelto contra el catálogo (lo que se confirma). */
export interface ItemResuelto {
  instrumento_id: string
  ticker: string
  tipo: TipoInstrumento
  cantidad: number
  precio: number | null
  moneda_precio: Moneda
  factor: number
  importe_ars: number
  porcentaje: number | null
  costo_informado: number | null
  resultado_informado: number | null
  var_pct_informada: number | null
  categoria: string | null
  texto?: string
}

export interface PosicionActual {
  instrumento_id: string
  ticker?: string
  tipo?: TipoInstrumento
  cantidad: number
  costo_ars: number | null
  costo_usd: number | null
  costo_origen: string | null
  precio: number | null
  precio_moneda: string | null
  factor: number
  valuacion_ars: number
  precio_at: string | null
  precio_fuente: string | null
  cantidad_at: string | null
  cantidad_fuente: string | null
  resultado_realizado_ars: number
  cobrado_ars: number
  cerrada: boolean
  cerrada_at: string | null
}

export type TipoCambioDetectado = "sin_cambio" | "aumento" | "disminucion" | "nuevo" | "no_aparece" | "cerrada" | "inicial"

export interface CambioDetectado {
  instrumento_id: string
  ticker: string
  tipo: TipoCambioDetectado
  cantidad_anterior: number
  cantidad_nueva: number
  diferencia: number
  precio_anterior: number | null
  precio_nuevo: number | null
  mensaje: string
}

const EPS = 1e-6
export const redondear = (n: number, d = 2) => {
  const f = 10 ** d
  return Math.round((n + Math.sign(n) * Number.EPSILON) * f) / f
}
const igualCantidad = (a: number, b: number) => Math.abs(a - b) <= Math.max(EPS, Math.abs(a) * 1e-9)
export const normalizarTicker = (t: string) => t.trim().toUpperCase().replace(/\s+/g, "")

// ─── 1. Factor de cotización ─────────────────────────────────────────────────

const FACTORES = [1, 100, 1000, 10, 10000]

/**
 * ¿Por cuántos nominales viene el precio? Prueba cantidad × precio / factor contra el importe.
 * Bonos y ON cotizan cada 100 VN; acciones y FCI por unidad. Si el catálogo ya trae un factor
 * y cierra, se respeta. Si ninguno cierra, devuelve el del catálogo (o 1) con cierra = false.
 */
export function inferirFactor(cantidad: number | null, precio: number | null, importe: number | null, factorCatalogo?: number | null, tolPct = 1):
  { factor: number; cierra: boolean; diferenciaPct: number | null } {
  const base = factorCatalogo && factorCatalogo > 0 ? factorCatalogo : 1
  if (!cantidad || !precio || !importe) return { factor: base, cierra: false, diferenciaPct: null }
  const dif = (f: number) => (Math.abs((cantidad * precio) / f - importe) / Math.abs(importe)) * 100
  const orden = [base, ...FACTORES.filter((f) => f !== base)]
  for (const f of orden) if (dif(f) <= tolPct) return { factor: f, cierra: true, diferenciaPct: redondear(dif(f), 4) }
  // Ninguno cierra: el más cercano solo como dato
  const mejor = orden.reduce((a, f) => (dif(f) < dif(a) ? f : a), base)
  return { factor: base, cierra: false, diferenciaPct: redondear(dif(mejor), 4) }
}

/** Tipo probable a partir de lo que dice la captura (el catálogo manda si ya existe). */
export function tipoProbable(categoria: string | null, nombre: string, ticker: string): TipoInstrumento {
  const t = `${categoria ?? ""} ${nombre}`.toUpperCase()
  if (/^(ARS|USD|PESOS|U\$S|DOLARES|DÓLARES)$/.test(normalizarTicker(ticker))) return "MONEDA"
  if (/CEDEAR/.test(t)) return "CEDEAR"
  if (/FONDO|F\.?C\.?I/.test(t)) return "FCI"
  if (/OBLIGACION|\bON\b/.test(t)) return "ON"
  if (/LETRA|LECAP|LEDE/.test(t)) return "LETRA"
  if (/TITULO|BONO|BOPREAL|TESORO/.test(t)) return "BONO"
  if (/CAUCI/.test(t)) return "CAUCION"
  if (/ACCION/.test(t)) return "ACCION"
  return "OTRO"
}

/** Moneda en la que está emitido el activo (no la de la valuación del bróker). */
export function monedaProbable(categoria: string | null, nombre: string): Moneda {
  const t = `${categoria ?? ""} ${nombre}`.toUpperCase()
  if (/U\$S|USD|D[OÓ]LAR|HARD DOLLAR/.test(t)) return "USD"
  return "ARS"
}

// ─── 2. Unir varias capturas de la misma cartera ─────────────────────────────

/**
 * Varias capturas (la cartera no entra en una pantalla). Un mismo ticker en dos capturas con la
 * misma cantidad es el mismo renglón; con cantidades distintas es un error que decide la persona.
 */
export function unirLecturas(lecturas: LecturaCartera[]): { lectura: LecturaCartera; avisos: Aviso[] } {
  const avisos: Aviso[] = []
  const porTicker = new Map<string, ItemLeido>()
  const subt = new Map<string, number>()
  let total: number | null = null, tc: number | null = null, fecha: string | null = null, comitente: string | null = null, plataforma: string | null = null
  let completa = false
  for (const l of lecturas) {
    for (const it of l.items) {
      const k = normalizarTicker(it.ticker || it.nombre)
      const prev = porTicker.get(k)
      if (!prev) { porTicker.set(k, it); continue }
      if (prev.cantidad != null && it.cantidad != null && !igualCantidad(prev.cantidad, it.cantidad)) {
        avisos.push({ nivel: "error", codigo: "duplicado_distinto", ticker: k, mensaje: `${k} aparece en dos capturas con cantidades distintas (${prev.cantidad} y ${it.cantidad}). Corregí cuál vale.` })
      }
    }
    for (const s of l.subtotales) if (!subt.has(s.categoria)) subt.set(s.categoria, s.importe)
    if (l.total != null) {
      if (total != null && Math.abs(total - l.total) > 0.5) avisos.push({ nivel: "advertencia", codigo: "totales_distintos", mensaje: "Las capturas muestran totales distintos: ¿son del mismo momento?" })
      total = l.total
    }
    tc ??= l.tipo_cambio
    if (l.fecha_valuacion && fecha && l.fecha_valuacion.slice(0, 10) !== fecha.slice(0, 10)) {
      avisos.push({ nivel: "advertencia", codigo: "fechas_distintas", mensaje: "Las capturas son de días distintos." })
    }
    fecha ??= l.fecha_valuacion
    comitente ??= l.comitente
    plataforma ??= l.plataforma
    completa = completa || l.parece_completa
  }
  return {
    lectura: { items: [...porTicker.values()], subtotales: [...subt].map(([categoria, importe]) => ({ categoria, importe })), total, tipo_cambio: tc, fecha_valuacion: fecha, comitente, plataforma, parece_completa: completa },
    avisos,
  }
}

// ─── 3. Validaciones ─────────────────────────────────────────────────────────

export function validarLectura(l: LecturaCartera, tolPct = 1): Aviso[] {
  const avisos: Aviso[] = []
  const vistos = new Set<string>()
  for (const it of l.items) {
    const k = normalizarTicker(it.ticker || "")
    if (!k) avisos.push({ nivel: "error", codigo: "sin_ticker", mensaje: `Un renglón no tiene ticker: "${it.nombre}". Completalo.` })
    else if (vistos.has(k)) avisos.push({ nivel: "error", codigo: "ticker_repetido", ticker: k, mensaje: `${k} está dos veces.` })
    vistos.add(k)
    if (it.importe == null) avisos.push({ nivel: "error", codigo: "sin_importe", ticker: k, mensaje: `${k}: no se leyó el importe.` })
    if (it.cantidad == null && !it.es_moneda) avisos.push({ nivel: "error", codigo: "sin_cantidad", ticker: k, mensaje: `${k}: no se leyó la cantidad.` })
    if (it.cantidad != null && it.cantidad < 0) avisos.push({ nivel: "advertencia", codigo: "cantidad_negativa", ticker: k, mensaje: `${k}: cantidad negativa (¿descubierto?).` })
    if (!it.es_moneda && it.cantidad && it.precio && it.importe) {
      const f = inferirFactor(it.cantidad, it.precio, it.importe, null, tolPct)
      if (!f.cierra) avisos.push({ nivel: "advertencia", codigo: "no_cierra", ticker: k, mensaje: `${k}: cantidad × precio no da el importe con ningún factor (1, 100, 1.000). Se usa el importe que informa el bróker.` })
    }
    if (it.confianza === "baja") avisos.push({ nivel: "advertencia", codigo: "baja_confianza", ticker: k, mensaje: `${k}: lectura dudosa, revisala contra la captura.` })
  }
  // Subtotales por categoría
  for (const s of l.subtotales) {
    const suma = l.items.filter((i) => mismaCategoria(i.categoria, s.categoria)).reduce((t, i) => t + (i.importe ?? 0), 0)
    if (suma === 0) continue
    if (Math.abs(suma - s.importe) > Math.max(1, Math.abs(s.importe) * 0.0001)) {
      avisos.push({ nivel: "advertencia", codigo: "subtotal", mensaje: `${s.categoria}: los renglones suman ${redondear(suma)} y el subtotal dice ${s.importe}. Puede faltar un renglón.` })
    }
  }
  // Total
  if (l.total != null) {
    const suma = l.items.reduce((t, i) => t + (i.importe ?? 0), 0)
    if (Math.abs(suma - l.total) > Math.max(1, Math.abs(l.total) * 0.0001)) {
      avisos.push({ nivel: l.parece_completa ? "advertencia" : "info", codigo: "total", mensaje: `Los renglones suman ${redondear(suma)} y el total informado es ${l.total}.` })
    }
  }
  if (!l.fecha_valuacion) avisos.push({ nivel: "info", codigo: "sin_fecha", mensaje: "La captura no muestra fecha: se toma la de hoy. Cambiala si es de otro día." })
  return avisos
}

const mismaCategoria = (a: string | null, b: string) => {
  const n = (s: string) => s.toUpperCase().replace(/SUBTOTAL/g, "").replace(/[^A-Z$]/g, "")
  return !!a && n(a) === n(b)
}

/** Texto canónico del contenido (para el hash anti-duplicados): mismo contenido ⇒ mismo texto. */
export function contenidoCanonico(items: { ticker: string; cantidad: number | null; importe: number | null }[], fecha: string | null): string {
  const filas = items
    .map((i) => `${normalizarTicker(i.ticker)}|${i.cantidad == null ? "" : redondear(i.cantidad, 6)}|${i.importe == null ? "" : redondear(i.importe, 2)}`)
    .sort()
  return `${(fecha ?? "").slice(0, 10)}\n${filas.join("\n")}`
}

// ─── 4. Comparación con la última posición ───────────────────────────────────

export function compararCartera(previas: PosicionActual[], nuevas: ItemResuelto[], alcance: Alcance, esInicial: boolean): CambioDetectado[] {
  const out: CambioDetectado[] = []
  const prev = new Map(previas.map((p) => [p.instrumento_id, p]))
  const vistos = new Set<string>()
  for (const n of nuevas) {
    vistos.add(n.instrumento_id)
    const p = prev.get(n.instrumento_id)
    const antes = p && !p.cerrada ? p.cantidad : 0
    const base = { instrumento_id: n.instrumento_id, ticker: n.ticker, cantidad_anterior: antes, cantidad_nueva: n.cantidad, diferencia: n.cantidad - antes, precio_anterior: p?.precio ?? null, precio_nuevo: n.precio }
    if (esInicial) out.push({ ...base, tipo: "inicial", mensaje: `${n.ticker}: posición inicial de ${n.cantidad}` })
    else if (!p || p.cerrada) out.push({ ...base, tipo: "nuevo", mensaje: `${n.ticker}: activo nuevo, ${n.cantidad} unidades (posible ingreso)` })
    else if (igualCantidad(antes, n.cantidad)) out.push({ ...base, diferencia: 0, tipo: "sin_cambio", mensaje: `${n.ticker}: misma cantidad, se actualiza la cotización` })
    else if (n.cantidad > antes) out.push({ ...base, tipo: "aumento", mensaje: `${n.ticker}: entraron ${redondear(n.cantidad - antes, 8)} (posible compra, transferencia o capitalización)` })
    else out.push({ ...base, tipo: "disminucion", mensaje: `${n.ticker}: salieron ${redondear(antes - n.cantidad, 8)} (posible venta, rescate, amortización o transferencia)` })
  }
  for (const p of previas) {
    if (p.cerrada || vistos.has(p.instrumento_id) || igualCantidad(p.cantidad, 0)) continue
    const base = { instrumento_id: p.instrumento_id, ticker: p.ticker ?? "", cantidad_anterior: p.cantidad, precio_anterior: p.precio, precio_nuevo: null }
    if (alcance === "completa") out.push({ ...base, tipo: "cerrada", cantidad_nueva: 0, diferencia: -p.cantidad, mensaje: `${p.ticker}: no aparece en la cartera completa → posible venta total, vencimiento, rescate o transferencia` })
    else out.push({ ...base, tipo: "no_aparece", cantidad_nueva: p.cantidad, diferencia: 0, mensaje: `${p.ticker}: no aparece, pero la captura es parcial → no se toca` })
  }
  return out
}

// ─── 5. Plan de una importación confirmada ──────────────────────────────────

export interface PlanImportacion {
  esHistorica: boolean
  esInicial: boolean
  cambios: CambioDetectado[]
  posiciones: PosicionActual[]
  movimientos: MovimientoPlan[]
  total_ars: number
  liquidez_ars: number
}

export interface MovimientoPlan {
  instrumento_id: string
  tipo: "POSICION_INICIAL" | "INGRESO_INFERIDO" | "EGRESO_INFERIDO"
  estado: "confirmado" | "pendiente"
  cantidad: number
  precio: number | null
  precio_es_referencia: boolean
  moneda: Moneda
  factor: number
  costo_asignado_ars: number | null
  fecha_exacta: boolean
  observaciones: string
  idem_key: string
}

/**
 * Qué escribir al confirmar una importación. No inventa: los cambios de cantidad son movimientos
 * pendientes de clasificar, con el precio de la captura solo como REFERENCIA.
 *  - Aumento / activo nuevo: el costo suma cantidad × precio de captura (marcado "referencia").
 *  - Disminución / cerrada: sale el costo PROPORCIONAL (promedio ponderado), sin resultado realizado.
 *  - Monedas ($ / US$): solo se actualiza el saldo (su cambio lo explican las otras operaciones).
 */
export function planificarImportacion(args: {
  importacionId: string
  previas: PosicionActual[]
  items: ItemResuelto[]
  alcance: Alcance
  fechaValuacion: string
  ultimaValuacion: string | null
  haySnapshots: boolean
  tipoCambio: number | null
}): PlanImportacion {
  const { importacionId, previas, items, alcance, fechaValuacion, ultimaValuacion, tipoCambio } = args
  const esHistorica = !!ultimaValuacion && fechaValuacion < ultimaValuacion
  const abiertas = previas.filter((p) => !p.cerrada && !igualCantidad(p.cantidad, 0))
  const esInicial = !args.haySnapshots && abiertas.length === 0
  const cambios = compararCartera(previas, items, alcance, esInicial)
  const total_ars = redondear(items.reduce((t, i) => t + i.importe_ars, 0))
  const liquidez_ars = redondear(items.filter((i) => i.tipo === "MONEDA").reduce((t, i) => t + i.importe_ars, 0))
  if (esHistorica) return { esHistorica, esInicial: false, cambios, posiciones: [], movimientos: [], total_ars, liquidez_ars }

  const prev = new Map(previas.map((p) => [p.instrumento_id, p]))
  const posiciones: PosicionActual[] = []
  const movimientos: MovimientoPlan[] = []
  const idem = (id: string, tipo: string) => `imp:${importacionId}:${id}:${tipo}`

  for (const it of items) {
    const p = prev.get(it.instrumento_id)
    const c = cambios.find((x) => x.instrumento_id === it.instrumento_id)!
    const costoBroker = it.costo_informado != null ? redondear((it.cantidad * it.costo_informado) / it.factor) : null
    let costo = p && !p.cerrada ? p.costo_ars : null
    let costoUsd = p && !p.cerrada ? p.costo_usd : null
    let origen = p && !p.cerrada ? p.costo_origen : null
    const esMoneda = it.tipo === "MONEDA"
    const precioRef = it.precio

    if (esMoneda) {
      costo = it.importe_ars; origen = "moneda"
    } else if (c.tipo === "inicial") {
      costo = costoBroker; origen = costoBroker != null ? "broker" : null
      costoUsd = null // el costo histórico en US$ no se sabe: no se convierte con el TC de hoy
      movimientos.push(mov(it, "POSICION_INICIAL", "confirmado", it.cantidad, precioRef, null, true, idem(it.instrumento_id, "inicial"),
        costoBroker != null ? "Posición inicial. Costo informado por el bróker (referencia)." : "Posición inicial (sin costo conocido)."))
    } else if (c.tipo === "nuevo" || c.tipo === "aumento") {
      const dq = c.diferencia
      const agrega = precioRef != null ? redondear((dq * precioRef) / it.factor) : null
      // Activo nuevo sin costo propio: si el bróker informa costo, se usa como referencia
      if (c.tipo === "nuevo") {
        costo = costoBroker ?? agrega; origen = costoBroker != null ? "broker" : agrega != null ? "referencia" : null; costoUsd = null
      } else {
        costo = costo != null && agrega != null ? redondear(costo + agrega) : null
        origen = origen === "operaciones" || origen === "broker" ? "mixto" : origen ?? "referencia"
        costoUsd = null
      }
      movimientos.push(mov(it, "INGRESO_INFERIDO", "pendiente", dq, precioRef, null, false, idem(it.instrumento_id, "ingreso"),
        `Detectado por captura: ${c.tipo === "nuevo" ? "activo nuevo" : "aumentó la cantidad"}. Precio de la captura como referencia, no de ejecución.`))
    } else if (c.tipo === "disminucion") {
      const sale = c.cantidad_anterior - c.cantidad_nueva
      const costoSale = costo != null && c.cantidad_anterior ? redondear((costo * sale) / c.cantidad_anterior) : null
      costo = costo != null && costoSale != null ? redondear(costo - costoSale) : null
      if (costoUsd != null && c.cantidad_anterior) costoUsd = redondear(costoUsd * (c.cantidad_nueva / c.cantidad_anterior))
      movimientos.push(mov(it, "EGRESO_INFERIDO", "pendiente", -sale, precioRef, costoSale, false, idem(it.instrumento_id, "egreso"),
        "Detectado por captura: bajó la cantidad. Clasificalo (venta, rescate, amortización, transferencia…)."))
    }
    // Activo cuyo costo informado por el bróker cambió sin cambio de cantidad: se respeta el nuestro.

    posiciones.push({
      instrumento_id: it.instrumento_id, cantidad: it.cantidad, costo_ars: costo, costo_usd: costoUsd, costo_origen: origen,
      precio: it.precio, precio_moneda: it.moneda_precio, factor: it.factor, valuacion_ars: it.importe_ars,
      precio_at: fechaValuacion, precio_fuente: "captura", cantidad_at: fechaValuacion, cantidad_fuente: "captura",
      resultado_realizado_ars: p?.resultado_realizado_ars ?? 0, cobrado_ars: p?.cobrado_ars ?? 0, cerrada: false, cerrada_at: null,
    })
  }

  for (const c of cambios.filter((x) => x.tipo === "cerrada")) {
    const p = prev.get(c.instrumento_id)!
    movimientos.push({
      instrumento_id: c.instrumento_id, tipo: "EGRESO_INFERIDO", estado: "pendiente", cantidad: -p.cantidad, precio: p.precio, precio_es_referencia: true,
      moneda: (p.precio_moneda as Moneda) ?? "ARS", factor: p.factor, costo_asignado_ars: p.costo_ars, fecha_exacta: false,
      idem_key: idem(c.instrumento_id, "cierre"),
      observaciones: "No aparece en la cartera completa: posible venta total, vencimiento, rescate o transferencia. Clasificalo.",
    })
    posiciones.push({ ...p, cantidad: 0, costo_ars: 0, costo_usd: 0, valuacion_ars: 0, cantidad_at: fechaValuacion, cantidad_fuente: "captura", cerrada: true, cerrada_at: fechaValuacion })
  }
  return { esHistorica, esInicial, cambios, posiciones, movimientos, total_ars, liquidez_ars }
}

function mov(it: ItemResuelto, tipo: MovimientoPlan["tipo"], estado: MovimientoPlan["estado"], cantidad: number, precio: number | null,
  costo: number | null, exacta: boolean, idem_key: string, observaciones: string): MovimientoPlan {
  return { instrumento_id: it.instrumento_id, tipo, estado, cantidad, precio, precio_es_referencia: true, moneda: it.moneda_precio, factor: it.factor,
    costo_asignado_ars: costo, fecha_exacta: exacta, observaciones, idem_key }
}

// ─── 6. Operaciones manuales: costo promedio ponderado ──────────────────────

export type TipoOperacion =
  | "COMPRA" | "SUSCRIPCION" | "VENTA" | "RESCATE" | "AMORTIZACION" | "INTERES" | "DIVIDENDO" | "RENDIMIENTO"
  | "GASTO" | "COMISION" | "APORTE" | "RETIRO" | "AJUSTE" | "POSICION_INICIAL" | "TRANSFERENCIA_ENTRADA" | "TRANSFERENCIA_SALIDA"

export const ENTRA_ACTIVO: TipoOperacion[] = ["COMPRA", "SUSCRIPCION", "POSICION_INICIAL", "TRANSFERENCIA_ENTRADA"]
export const SALE_ACTIVO: TipoOperacion[] = ["VENTA", "RESCATE", "TRANSFERENCIA_SALIDA"]
export const COBROS: TipoOperacion[] = ["INTERES", "DIVIDENDO", "RENDIMIENTO"]
/** Plata que entra o sale de la empresa hacia la cartera: NO es rentabilidad. */
export const FLUJOS_EXTERNOS: string[] = ["APORTE", "RETIRO", "TRANSFERENCIA_ENTRADA", "TRANSFERENCIA_SALIDA"]

export interface EfectoOperacion {
  posicion: PosicionActual
  costo_asignado_ars: number | null
  resultado_realizado_ars: number | null
  importe_ars: number
  motivo_sin_resultado?: string
}

/**
 * Aplica una operación confirmada a la posición (precio promedio ponderado).
 *  - Compra / suscripción: costo += cantidad × precio / factor + gastos.
 *  - Venta / rescate: resultado = neto cobrado − costo promedio × cantidad (si el costo es conocido).
 *  - Amortización: devolución de capital → baja el costo por lo cobrado; no es ganancia.
 *  - Interés / dividendo / rendimiento: cobrado (no cambia cantidad ni costo).
 * Los importes vienen en la moneda del precio: tc convierte a $ (obligatorio si moneda = USD).
 */
export function aplicarOperacion(p: PosicionActual, op: { tipo: TipoOperacion; cantidad: number; precio: number | null; factor: number; gastos: number; importe?: number | null; tc: number | null; moneda: Moneda; fecha: string }): EfectoOperacion {
  const aArs = (v: number) => (op.moneda === "ARS" ? v : op.tc ? v * op.tc : NaN)
  const pos: PosicionActual = { ...p }
  const bruto = op.importe != null ? Math.abs(op.importe) : op.precio != null ? (Math.abs(op.cantidad) * op.precio) / op.factor : null
  const brutoArs = bruto != null ? aArs(bruto) : null
  if (brutoArs != null && Number.isNaN(brutoArs)) throw new Error("Falta el tipo de cambio para pasar la operación a pesos")
  const gastosArs = aArs(op.gastos || 0)

  if (ENTRA_ACTIVO.includes(op.tipo)) {
    const q = Math.abs(op.cantidad)
    if (op.tipo !== "POSICION_INICIAL" && brutoArs == null) throw new Error("Una compra necesita precio o importe")
    const costoAgrega = brutoArs != null ? brutoArs + gastosArs : null
    pos.costo_ars = pos.cerrada || pos.cantidad === 0 ? costoAgrega : pos.costo_ars != null && costoAgrega != null ? pos.costo_ars + costoAgrega : null
    pos.costo_usd = op.tc && costoAgrega != null && (pos.cantidad === 0 || pos.costo_usd != null) ? (pos.cantidad === 0 ? 0 : pos.costo_usd ?? 0) + costoAgrega / op.tc : null
    pos.costo_origen = pos.cantidad === 0 || pos.costo_origen == null || pos.costo_origen === "operaciones" ? "operaciones" : "mixto"
    pos.cantidad += q
    pos.cerrada = false; pos.cerrada_at = null
    return { posicion: redondearPos(pos), costo_asignado_ars: null, resultado_realizado_ars: null, importe_ars: -(costoAgrega ?? 0) }
  }

  if (SALE_ACTIVO.includes(op.tipo)) {
    const q = Math.abs(op.cantidad)
    if (q - pos.cantidad > EPS) throw new Error(`No hay tantas unidades: la posición tiene ${pos.cantidad}`)
    const costoSale = pos.costo_ars != null && pos.cantidad ? (pos.costo_ars * q) / pos.cantidad : null
    const costoUsdSale = pos.costo_usd != null && pos.cantidad ? (pos.costo_usd * q) / pos.cantidad : null
    const neto = brutoArs != null ? brutoArs - gastosArs : null
    const esTransfer = op.tipo === "TRANSFERENCIA_SALIDA"
    const resultado = !esTransfer && neto != null && costoSale != null ? neto - costoSale : null
    pos.costo_ars = costoSale != null && pos.costo_ars != null ? pos.costo_ars - costoSale : pos.costo_ars
    pos.costo_usd = costoUsdSale != null && pos.costo_usd != null ? pos.costo_usd - costoUsdSale : pos.costo_usd
    pos.cantidad -= q
    if (resultado != null) pos.resultado_realizado_ars += resultado
    if (igualCantidad(pos.cantidad, 0)) { pos.cantidad = 0; pos.cerrada = true; pos.cerrada_at = op.fecha; pos.valuacion_ars = 0; pos.costo_ars = pos.costo_ars != null ? 0 : null }
    else if (pos.precio != null) pos.valuacion_ars = (pos.cantidad * pos.precio) / pos.factor * (pos.precio_moneda === "USD" && op.tc ? op.tc : 1)
    return {
      posicion: redondearPos(pos), costo_asignado_ars: costoSale != null ? redondear(costoSale) : null,
      resultado_realizado_ars: resultado != null ? redondear(resultado) : null, importe_ars: neto != null ? redondear(neto) : 0,
      motivo_sin_resultado: esTransfer ? "Una transferencia no genera resultado" : resultado == null ? (neto == null ? "Falta el importe cobrado" : "El costo de la tenencia es desconocido") : undefined,
    }
  }

  if (op.tipo === "AMORTIZACION") {
    if (brutoArs == null) throw new Error("La amortización necesita el importe cobrado")
    // Devolución de capital: baja el costo, no es ganancia. Si cobra más que el costo, el excedente sí es resultado.
    const neto = brutoArs - gastosArs
    let resultado: number | null = null
    if (pos.costo_ars != null) {
      const nuevo = pos.costo_ars - neto
      if (nuevo < 0) { resultado = -nuevo; pos.resultado_realizado_ars += resultado; pos.costo_ars = 0 } else pos.costo_ars = nuevo
    }
    if (op.cantidad) pos.cantidad = Math.max(0, pos.cantidad - Math.abs(op.cantidad)) // amortización con baja de VN
    return { posicion: redondearPos(pos), costo_asignado_ars: redondear(Math.min(neto, p.costo_ars ?? neto)), resultado_realizado_ars: resultado != null ? redondear(resultado) : null, importe_ars: redondear(neto) }
  }

  if (COBROS.includes(op.tipo)) {
    if (brutoArs == null) throw new Error("Falta el importe cobrado")
    const neto = brutoArs - gastosArs
    pos.cobrado_ars += neto
    return { posicion: redondearPos(pos), costo_asignado_ars: null, resultado_realizado_ars: null, importe_ars: redondear(neto) }
  }

  // GASTO / COMISION / APORTE / RETIRO / AJUSTE: no cambian la tenencia del instrumento acá
  return { posicion: p, costo_asignado_ars: null, resultado_realizado_ars: null, importe_ars: brutoArs != null ? redondear(brutoArs) : 0 }
}

const redondearPos = (p: PosicionActual): PosicionActual => ({
  ...p, cantidad: redondear(p.cantidad, 8),
  costo_ars: p.costo_ars != null ? redondear(p.costo_ars) : null, costo_usd: p.costo_usd != null ? redondear(p.costo_usd) : null,
  valuacion_ars: redondear(p.valuacion_ars), resultado_realizado_ars: redondear(p.resultado_realizado_ars), cobrado_ars: redondear(p.cobrado_ars),
})

/** Clasificar un movimiento inferido con su precio real: corrige el costo que se había sumado con la referencia. */
export function ajusteCostoPorClasificacion(m: { cantidad: number; precio_ref: number | null; precio_real: number | null; factor: number; gastos: number }): number | null {
  if (m.precio_real == null) return null
  const real = (Math.abs(m.cantidad) * m.precio_real) / m.factor + (m.gastos || 0)
  const ref = m.precio_ref != null ? (Math.abs(m.cantidad) * m.precio_ref) / m.factor : 0
  return redondear(real - ref)
}

// ─── 7. Rentabilidad ─────────────────────────────────────────────────────────

export interface PuntoValuacion { fecha: string; valor: number; /** aportes − retiros desde el punto anterior hasta este */ flujo: number }
export interface Metrica { valor: number | null; motivo?: string; estimada?: boolean }

/**
 * Rentabilidad ponderada por tiempo (TWR): encadena los subperíodos entre valuaciones,
 * descontando los aportes y retiros (Dietz simple: el flujo a mitad del subperíodo).
 * Así, aportar $50 M a una cartera de $100 M NO da 50 %.
 */
export function twr(puntos: PuntoValuacion[]): Metrica {
  const ps = [...puntos].sort((a, b) => a.fecha.localeCompare(b.fecha))
  if (ps.length < 2) return { valor: null, motivo: "Hace falta al menos dos valuaciones en el período" }
  let acum = 1
  for (let i = 1; i < ps.length; i++) {
    const v0 = ps[i - 1].valor, v1 = ps[i].valor, f = ps[i].flujo
    const base = v0 + f / 2
    if (base <= 0) return { valor: null, motivo: `No se puede calcular: la cartera valía 0 al ${ps[i - 1].fecha}` }
    acum *= 1 + (v1 - v0 - f) / base
  }
  return { valor: redondear((acum - 1) * 100, 4) }
}

/** XIRR (rentabilidad ponderada por dinero). Flujos desde la cartera: aporte = negativo, retiro y valor final = positivo. */
export function xirr(flujos: { fecha: string; monto: number }[]): Metrica {
  const fs = flujos.filter((f) => f.monto !== 0).sort((a, b) => a.fecha.localeCompare(b.fecha))
  if (fs.length < 2 || !fs.some((f) => f.monto < 0) || !fs.some((f) => f.monto > 0)) return { valor: null, motivo: "Hacen falta flujos de entrada y de salida (o valor inicial y final)" }
  const t0 = Date.parse(fs[0].fecha)
  const años = fs.map((f) => (Date.parse(f.fecha) - t0) / (365 * 864e5))
  if (años[años.length - 1] < 1 / 365) return { valor: null, motivo: "El período es menor a un día" }
  const npv = (r: number) => fs.reduce((s, f, i) => s + f.monto / (1 + r) ** años[i], 0)
  let lo = -0.9999, hi = 100
  if (npv(lo) * npv(hi) > 0) return { valor: null, motivo: "No converge (flujos sin solución única)" }
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2
    if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid
  }
  return { valor: redondear(((lo + hi) / 2) * 100, 4) }
}

/** Resultado del período separando mercado de aportes: valorFinal − valorInicial − flujos netos. */
export function resultadoPeriodo(valorInicial: number, valorFinal: number, flujosNetos: number): number {
  return redondear(valorFinal - valorInicial - flujosNetos)
}

// ─── 8. Liquidez ─────────────────────────────────────────────────────────────

export type TramoLiquidez = "inmediata" | "24h" | "48h" | "mas" | "restringida" | "sin_dato"
export function tramoLiquidez(p: { tipo: TipoInstrumento; plazo_liquidez_dias: number | null; restriccion: string | null }): TramoLiquidez {
  if (p.restriccion) return "restringida"
  if (p.tipo === "MONEDA") return "inmediata"
  if (p.plazo_liquidez_dias == null) return "sin_dato"
  if (p.plazo_liquidez_dias <= 0) return "inmediata"
  if (p.plazo_liquidez_dias <= 1) return "24h"
  if (p.plazo_liquidez_dias <= 2) return "48h"
  return "mas"
}

// ─── 9. Alertas ──────────────────────────────────────────────────────────────

export interface Alerta { clave: string; nivel: NivelAviso; titulo: string; detalle: string }

export function calcularAlertas(args: {
  hoy: string
  umbrales: Record<string, number>
  total: number
  porEmisor: { emisor: string; valor: number }[]
  porActivo: { ticker: string; valor: number; precio_at: string | null; variacion_pct: number | null }[]
  cuentas: { nombre: string; ultima: string | null; metodo: string }[]
  vencimientos: { ticker: string; fecha: string; tipo: string }[]
  pendientes: number
  transferenciasPendientes: { fecha: string; monto: number; destino: string }[]
}): Alerta[] {
  const a: Alerta[] = []
  const u = (k: string, def: number) => args.umbrales[k] ?? def
  const dias = (iso: string) => Math.floor((Date.parse(args.hoy) - Date.parse(iso.slice(0, 10))) / 864e5)
  if (args.total > 0) {
    for (const e of args.porEmisor) {
      const pct = (e.valor / args.total) * 100
      if (pct > u("concentracion_emisor_pct", 25)) a.push({ clave: `emisor:${e.emisor}`, nivel: "advertencia", titulo: `Concentración en ${e.emisor}`, detalle: `${redondear(pct, 1)} % del patrimonio invertido` })
    }
    for (const x of args.porActivo) {
      const pct = (x.valor / args.total) * 100
      if (pct > u("concentracion_activo_pct", 20)) a.push({ clave: `activo:${x.ticker}`, nivel: "advertencia", titulo: `Concentración en ${x.ticker}`, detalle: `${redondear(pct, 1)} % del patrimonio invertido` })
    }
  }
  for (const x of args.porActivo) {
    if (x.precio_at && dias(x.precio_at) > u("dias_precio_viejo", 5)) a.push({ clave: `precio:${x.ticker}`, nivel: "info", titulo: `Precio viejo: ${x.ticker}`, detalle: `Última cotización hace ${dias(x.precio_at)} días` })
    if (x.variacion_pct != null && Math.abs(x.variacion_pct) >= u("variacion_pct", 10)) a.push({ clave: `var:${x.ticker}`, nivel: "info", titulo: `${x.ticker} ${x.variacion_pct > 0 ? "subió" : "bajó"} ${redondear(Math.abs(x.variacion_pct), 1)} %`, detalle: "Entre las dos últimas valuaciones" })
  }
  for (const c of args.cuentas) {
    if (c.metodo === "banco") continue
    if (!c.ultima) a.push({ clave: `cuenta:${c.nombre}`, nivel: "info", titulo: `${c.nombre} sin cargar`, detalle: "Todavía no tiene ninguna valuación" })
    else if (dias(c.ultima) > u("dias_sin_actualizar", 7)) a.push({ clave: `cuenta:${c.nombre}`, nivel: "advertencia", titulo: `${c.nombre} desactualizada`, detalle: `Última actualización hace ${dias(c.ultima)} días` })
  }
  for (const v of args.vencimientos) {
    const d = -dias(v.fecha)
    if (d >= 0 && d <= u("dias_vencimiento", 30)) a.push({ clave: `venc:${v.ticker}:${v.fecha}:${v.tipo}`, nivel: "info", titulo: `${v.ticker}: ${v.tipo.toLowerCase()} en ${d} días`, detalle: v.fecha })
  }
  if (args.pendientes > 0) a.push({ clave: "pendientes", nivel: "advertencia", titulo: `${args.pendientes} movimiento${args.pendientes === 1 ? "" : "s"} sin clasificar`, detalle: "Detectados en capturas: decí si fueron compras, ventas, rescates o transferencias" })
  for (const t of args.transferenciasPendientes) {
    if (dias(t.fecha) > u("dias_transferencia_pendiente", 3)) a.push({ clave: `transf:${t.fecha}:${t.monto}`, nivel: "advertencia", titulo: `Transferencia sin acreditar a ${t.destino}`, detalle: `Hace ${dias(t.fecha)} días` })
  }
  // sin duplicados por clave
  return [...new Map(a.map((x) => [x.clave, x])).values()]
}
