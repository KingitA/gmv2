// Pruebas del motor de inversiones: `node --test lib/inversiones/motor.test.ts` (Node 22.18+ ejecuta TS).
// Datos: la captura de Valiant Bursátil del 04/12/2026 (comitente 30795).
// @ts-nocheck — se corre con node:test, fuera del build de Next
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  inferirFactor, validarLectura, unirLecturas, compararCartera, planificarImportacion, aplicarOperacion, ajusteCostoPorClasificacion,
  twr, xirr, resultadoPeriodo, calcularAlertas, contenidoCanonico, tipoProbable, monedaProbable,
} from "./motor.ts"

const it = (ticker, categoria, cantidad, precio, importe, costo = null) =>
  ({ ticker, nombre: ticker, categoria, cantidad, precio, importe, porcentaje: null, costo, var_pct: null, resultado: null, moneda_denominacion: null })

const VALIANT = {
  items: [
    { ...it("ARS", "Cuenta Corriente", null, null, 8252.70), es_moneda: true },
    { ...it("USD", "Cuenta Corriente", 166.58, 1657.103, 276040.22), es_moneda: true },
    it("PAMP", "Acciones", 5200, 4300, 22360000, 3395.749),
    it("TGSU2", "Acciones", 1813, 7125, 12917625, 1472.539),
    it("YPFD", "Acciones", 2860, 5695, 16287700, 870.952),
    it("T30A7", "Titulos Publicos", 30167500, 140.76, 42463773, 141.85),
    it("TMVE8", "Titulos Publicos", 9800, 149790, 14679420, 149568.144),
    it("TXMD8", "Titulos Publicos", 15143618, 96.24, 14574217.96, 96.73),
    it("TZX27", "Titulos Publicos", 10637259, 425.9, 45304086.08, 342.09),
    it("TZXM7", "Titulos Publicos", 10225000, 239.6, 24499100, 197.087),
    it("VAHA", "Fondos Comunes", 4477675.84, 13.203946, 59122990.06, 12.180839),
    it("BPOD7", "Titulos Publicos U$S", 17118, 173200, 29648376, 44570.519),
  ],
  subtotales: [
    { categoria: "Acciones", importe: 51565325 },
    { categoria: "Titulos Publicos", importe: 141520597.04 },
    { categoria: "Fondos Comunes", importe: 59122990.06 },
  ],
  total: null, tipo_cambio: 1657.10, fecha_valuacion: "2026-12-04T15:00:00-03:00", comitente: "30795", plataforma: "Valiant", parece_completa: false,
}

test("factor de cotización: acciones por unidad, bonos cada 100 VN, FCI por cuotaparte", () => {
  assert.equal(inferirFactor(5200, 4300, 22360000).factor, 1)
  assert.equal(inferirFactor(30167500, 140.76, 42463773).factor, 100)
  assert.equal(inferirFactor(17118, 173200, 29648376).factor, 100)
  assert.equal(inferirFactor(4477675.84, 13.203946, 59122990.06).factor, 1)
  const raro = inferirFactor(10, 3, 999)
  assert.equal(raro.cierra, false)
})

test("1-3: la captura de Valiant valida y los subtotales cierran", () => {
  const avisos = validarLectura(VALIANT)
  assert.deepEqual(avisos.filter((a) => a.nivel === "error"), [])
  assert.equal(avisos.filter((a) => a.codigo === "subtotal").length, 0, JSON.stringify(avisos))
  assert.equal(avisos.filter((a) => a.codigo === "no_cierra").length, 0)
})

test("validación: subtotal que no cierra y ticker faltante", () => {
  const l = { ...VALIANT, items: VALIANT.items.filter((i) => i.ticker !== "YPFD").concat([it("", "Acciones", 1, 1, 1)]) }
  const avisos = validarLectura(l)
  assert.ok(avisos.some((a) => a.codigo === "subtotal"))
  assert.ok(avisos.some((a) => a.codigo === "sin_ticker"))
})

test("tipo y moneda probables", () => {
  assert.equal(tipoProbable("Subtotal Obligaciones Negociables U$S", "YM38O ON YPF", "YM38O"), "ON")
  assert.equal(tipoProbable("Cedears", "VIST CEDEAR", "VIST"), "CEDEAR")
  assert.equal(monedaProbable("Titulos Publicos U$S", "BPOD7 BOPREAL"), "USD")
  assert.equal(monedaProbable("Acciones", "PAMP"), "ARS")
})

test("varias capturas: une sin duplicar y avisa cantidades distintas", () => {
  const a = { ...VALIANT, items: VALIANT.items.slice(0, 6) }
  const b = { ...VALIANT, items: VALIANT.items.slice(4) }
  const { lectura, avisos } = unirLecturas([a, b])
  assert.equal(lectura.items.length, VALIANT.items.length)
  assert.equal(avisos.length, 0)
  const c = { ...VALIANT, items: [{ ...VALIANT.items[4], cantidad: 1 }] }
  assert.ok(unirLecturas([a, c]).avisos.some((x) => x.codigo === "duplicado_distinto"))
})

test("hash de contenido: mismo contenido en otro orden = mismo texto", () => {
  const x = contenidoCanonico(VALIANT.items, VALIANT.fecha_valuacion)
  const y = contenidoCanonico([...VALIANT.items].reverse(), VALIANT.fecha_valuacion)
  assert.equal(x, y)
})

// ── Importaciones sucesivas ─────────────────────────────────────────────────
const res = (id, cantidad, precio, factor = 1, costo = null) =>
  ({ instrumento_id: id, ticker: id, tipo: id === "ARS" ? "MONEDA" : "ACCION", cantidad, precio, moneda_precio: "ARS", factor, importe_ars: (cantidad * precio) / factor, porcentaje: null, costo_informado: costo, resultado_informado: null, var_pct_informada: null, categoria: null })

const plan = (previas, items, alcance = "completa", fecha = "2026-12-04", ultima = null, hay = false) =>
  planificarImportacion({ importacionId: "imp1", previas, items, alcance, fechaValuacion: fecha, ultimaValuacion: ultima, haySnapshots: hay, tipoCambio: null })

test("2: primera importación = posición inicial, no compras; costo del bróker como referencia", () => {
  const p = plan([], [res("PAMP", 5200, 4300, 1, 3395.749), res("YPFD", 2860, 5695)])
  assert.equal(p.esInicial, true)
  assert.ok(p.movimientos.every((m) => m.tipo === "POSICION_INICIAL" && m.estado === "confirmado"))
  const pamp = p.posiciones.find((x) => x.instrumento_id === "PAMP")
  assert.equal(pamp.costo_ars, 17657894.8)
  assert.equal(pamp.costo_origen, "broker")
  assert.equal(p.posiciones.find((x) => x.instrumento_id === "YPFD").costo_ars, null)
})

const pos = (id, cantidad, precio, costo) => ({ instrumento_id: id, ticker: id, cantidad, costo_ars: costo, costo_usd: null, costo_origen: "broker", precio, precio_moneda: "ARS", factor: 1, valuacion_ars: cantidad * precio, precio_at: "2026-12-01", precio_fuente: "captura", cantidad_at: "2026-12-01", cantidad_fuente: "captura", resultado_realizado_ars: 0, cobrado_ars: 0, cerrada: false, cerrada_at: null })

test("4: solo cambia el precio → sin movimientos", () => {
  const p = plan([pos("PAMP", 5200, 4300, 1000)], [res("PAMP", 5200, 4500)], "completa", "2026-12-05", "2026-12-04", true)
  assert.equal(p.movimientos.length, 0)
  assert.equal(p.posiciones[0].valuacion_ars, 23400000)
  assert.equal(p.posiciones[0].costo_ars, 1000)
})

test("5-6: ejemplo del pedido: +800 PAMP, −860 YPFD, activo nuevo; sin resultado realizado", () => {
  const prev = [pos("PAMP", 5200, 4300, 5200 * 3000), pos("YPFD", 2860, 5695, 2860 * 800)]
  const p = plan(prev, [res("PAMP", 6000, 4400), res("YPFD", 2000, 5700), res("NUEVO", 1000, 50)], "completa", "2026-12-05", "2026-12-04", true)
  const m = Object.fromEntries(p.movimientos.map((x) => [x.instrumento_id, x]))
  assert.equal(m.PAMP.tipo, "INGRESO_INFERIDO"); assert.equal(m.PAMP.cantidad, 800); assert.equal(m.PAMP.estado, "pendiente")
  assert.equal(m.YPFD.tipo, "EGRESO_INFERIDO"); assert.equal(m.YPFD.cantidad, -860)
  assert.equal(m.YPFD.costo_asignado_ars, 860 * 800)
  assert.equal(m.NUEVO.tipo, "INGRESO_INFERIDO"); assert.equal(m.NUEVO.cantidad, 1000)
  assert.ok(p.movimientos.every((x) => x.precio_es_referencia && !x.fecha_exacta))
  assert.equal(p.posiciones.find((x) => x.instrumento_id === "YPFD").costo_ars, 2000 * 800)
})

test("7: cartera completa sin un activo → se cierra con su historial (no se borra)", () => {
  const p = plan([pos("PAMP", 10, 1, 10), pos("YPFD", 5, 1, 5)], [res("PAMP", 10, 1)], "completa", "2026-12-05", "2026-12-04", true)
  const y = p.posiciones.find((x) => x.instrumento_id === "YPFD")
  assert.equal(y.cerrada, true); assert.equal(y.cantidad, 0)
  assert.equal(p.movimientos.find((x) => x.instrumento_id === "YPFD").tipo, "EGRESO_INFERIDO")
})

test("8: captura parcial → lo que no aparece no se toca", () => {
  const p = plan([pos("PAMP", 10, 1, 10), pos("YPFD", 5, 1, 5)], [res("PAMP", 10, 1)], "parcial", "2026-12-05", "2026-12-04", true)
  assert.equal(p.posiciones.some((x) => x.instrumento_id === "YPFD"), false)
  assert.equal(p.movimientos.length, 0)
  assert.equal(p.cambios.find((c) => c.instrumento_id === "YPFD").tipo, "no_aparece")
})

test("10: captura vieja → histórica, no cambia la posición actual", () => {
  const p = plan([pos("PAMP", 10, 1, 10)], [res("PAMP", 3, 1)], "completa", "2026-11-01", "2026-12-04", true)
  assert.equal(p.esHistorica, true)
  assert.equal(p.posiciones.length, 0); assert.equal(p.movimientos.length, 0)
})

test("9: misma importación dos veces → mismas idem_key (la base no duplica)", () => {
  const a = plan([pos("PAMP", 10, 1, 10)], [res("PAMP", 12, 1)], "completa", "2026-12-05", "2026-12-04", true)
  const b = plan([pos("PAMP", 10, 1, 10)], [res("PAMP", 12, 1)], "completa", "2026-12-05", "2026-12-04", true)
  assert.deepEqual(a.movimientos.map((m) => m.idem_key), b.movimientos.map((m) => m.idem_key))
})

// ── Operaciones manuales ────────────────────────────────────────────────────
const vacia = (id) => ({ ...pos(id, 0, null, null), cerrada: true, valuacion_ars: 0 })

test("11: compra manual → costo total, promedio y posición", () => {
  let p = vacia("VAHA")
  p = aplicarOperacion(p, { tipo: "COMPRA", cantidad: 100, precio: 10, factor: 1, gastos: 5, tc: 1000, moneda: "ARS", fecha: "2026-12-01" }).posicion
  p = aplicarOperacion(p, { tipo: "COMPRA", cantidad: 100, precio: 20, factor: 1, gastos: 5, tc: 1000, moneda: "ARS", fecha: "2026-12-02" }).posicion
  assert.equal(p.cantidad, 200); assert.equal(p.costo_ars, 3010); assert.equal(p.costo_ars / p.cantidad, 15.05)
})

test("venta: resultado realizado por promedio ponderado; bono a precio cada 100", () => {
  let p = vacia("AL30")
  p = aplicarOperacion(p, { tipo: "COMPRA", cantidad: 1000, precio: 50000, factor: 100, gastos: 0, tc: null, moneda: "ARS", fecha: "2026-11-01" }).posicion
  assert.equal(p.costo_ars, 500000)
  const e = aplicarOperacion(p, { tipo: "VENTA", cantidad: 400, precio: 60000, factor: 100, gastos: 1000, tc: null, moneda: "ARS", fecha: "2026-12-01" })
  assert.equal(e.costo_asignado_ars, 200000); assert.equal(e.resultado_realizado_ars, 39000); assert.equal(e.posicion.costo_ars, 300000)
})

test("18: egreso sin costo conocido → resultado no calculable, no se inventa", () => {
  const e = aplicarOperacion({ ...pos("X", 10, 5, null) }, { tipo: "VENTA", cantidad: 5, precio: 5, factor: 1, gastos: 0, tc: null, moneda: "ARS", fecha: "2026-12-01" })
  assert.equal(e.resultado_realizado_ars, null); assert.ok(e.motivo_sin_resultado)
})

test("amortización: devuelve capital, no es ganancia", () => {
  const e = aplicarOperacion(pos("BONO", 100, 1, 1000), { tipo: "AMORTIZACION", cantidad: 0, precio: null, importe: 400, factor: 1, gastos: 0, tc: null, moneda: "ARS", fecha: "2026-12-01" })
  assert.equal(e.resultado_realizado_ars, null); assert.equal(e.posicion.costo_ars, 600)
})

test("compra en dólares exige tipo de cambio", () => {
  assert.throws(() => aplicarOperacion(vacia("YM38O"), { tipo: "COMPRA", cantidad: 100, precio: 100, factor: 100, gastos: 0, tc: null, moneda: "USD", fecha: "2026-12-01" }))
})

test("clasificar con precio real corrige el costo cargado con la referencia", () => {
  assert.equal(ajusteCostoPorClasificacion({ cantidad: 800, precio_ref: 4400, precio_real: 4350, factor: 1, gastos: 100 }), -39900)
})

// ── Rentabilidad ────────────────────────────────────────────────────────────
test("17: un aporte no es rentabilidad (100 M + 50 M aportados ≠ 50 %)", () => {
  const r = twr([{ fecha: "2026-01-01", valor: 100e6, flujo: 0 }, { fecha: "2026-02-01", valor: 150e6, flujo: 50e6 }])
  assert.equal(r.valor, 0)
  const r2 = twr([{ fecha: "2026-01-01", valor: 100, flujo: 0 }, { fecha: "2026-02-01", valor: 110, flujo: 0 }, { fecha: "2026-03-01", valor: 121, flujo: 0 }])
  assert.equal(r2.valor, 21)
  assert.equal(resultadoPeriodo(100e6, 155e6, 50e6), 5e6)
  assert.equal(twr([{ fecha: "2026-01-01", valor: 1, flujo: 0 }]).valor, null)
})

test("XIRR: 10 % anual", () => {
  const r = xirr([{ fecha: "2025-01-01", monto: -1000 }, { fecha: "2026-01-01", monto: 1100 }])
  assert.ok(Math.abs(r.valor - 10) < 0.05, String(r.valor))
  assert.equal(xirr([{ fecha: "2025-01-01", monto: 1 }]).valor, null)
})

test("alertas: concentración por emisor, cuentas viejas y sin duplicados", () => {
  const a = calcularAlertas({
    hoy: "2026-12-04", umbrales: {}, total: 100, porEmisor: [{ emisor: "YPF", valor: 40 }, { emisor: "YPF", valor: 40 }],
    porActivo: [], cuentas: [{ nombre: "Daniel", ultima: "2026-11-01", metodo: "manual" }, { nombre: "MP", ultima: null, metodo: "banco" }],
    vencimientos: [{ ticker: "T30A7", fecha: "2026-12-20", tipo: "VENCIMIENTO" }], pendientes: 2, transferenciasPendientes: [],
  })
  assert.equal(a.filter((x) => x.clave === "emisor:YPF").length, 1)
  assert.ok(a.some((x) => x.clave === "cuenta:Daniel"))
  assert.ok(!a.some((x) => x.clave === "cuenta:MP"))
  assert.ok(a.some((x) => x.clave.startsWith("venc:T30A7")))
  assert.ok(a.some((x) => x.clave === "pendientes"))
})
