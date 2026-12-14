import { describe, expect, it } from "vitest"
import type { ItemOutbox } from "../src/db/idb"
import { billeteraVisible, clienteDesdeCatalogo, clienteVisible, pagosVisibles } from "../../../apps/chofer/src/datos/overlay"
import { limitesCalendario } from "../../../apps/chofer/src/datos/calendario"
import { SIN_VIAJE, type BilleteraData, type OpCobrar, type PagoChofer } from "../../../apps/chofer/src/datasets"

// App Chofer — Pagos fuera de un viaje y Mis viajes (14/12/2026)

const V = "viaje-1", C = "cli-1"
let seq = 0
const op = (tipo: string, payload: unknown, estado: ItemOutbox["estado"] = "pendiente"): ItemOutbox => {
  seq++
  return { seq, key: `k${seq}`, tipo, payload, etiqueta: "", estado, intentos: 0, error: estado === "rechazado" ? "comprobante anulado" : null, capturadoAt: new Date(Date.UTC(2026, 11, 14, 12, seq)).toISOString() } as unknown as ItemOutbox
}
const cobro = (viaje: string, metodos: OpCobrar["metodos"], extra: Partial<OpCobrar> = {}) => ({
  viaje_id: viaje, cliente_id: C, cliente_nombre: "Cliente 1", monto_total: metodos.reduce((s, m) => s + m.monto, 0), metodos, imputaciones: [], ...extra,
})
const efectivo = (monto: number) => ({ tipo: "efectivo", monto }) as OpCobrar["metodos"][number]
const cheque = (monto: number, echeq = false) => ({ tipo: "cheque", monto, numero_cheque: "123", ...(echeq ? { color_cheque: "ECHEQ", es_echeq: true } : {}) }) as OpCobrar["metodos"][number]

// En el servidor: $ 20.000 de un viaje + $ 5.000 y un cheque de $ 3.000 cobrados fuera
const bill = (): BilleteraData => ({
  id: "billetera", efectivo: 25000, desglose: { cobros_efectivo: 25000, fondo_viaje: 0, gastos: 0, cheques_monto: 3000, transferencias: 0, en_rendicion: 0 }, cheques_cantidad: 1, saldo_cuenta_corriente: 0,
  sin_viaje: { pagos: 2, efectivo: 5000, cheques_cantidad: 1, cheques_monto: 3000 },
  cobros: [
    { id: "s1", fecha: "2026-12-14", cliente: "Cliente 1", viaje: "", sin_viaje: true, monto: 5000, metodos: ["Efectivo"], estado: "en_mano" },
    { id: "s2", fecha: "2026-12-14", cliente: "Cliente 2", viaje: "", sin_viaje: true, monto: 3000, metodos: ["Cheque Macro"], estado: "en_mano" },
    { id: "v1", fecha: "2026-12-13", cliente: "Cliente 3", viaje: "Reparto", monto: 20000, metodos: ["Efectivo"], estado: "en_mano" },
  ],
  gastos: [], fondos: [],
})

describe("Chofer · cobro fuera de un viaje en la billetera", () => {
  it("el efectivo y el cheque suman aparte; el echeq y la transferencia no son plata en mano", () => {
    const b = billeteraVisible(bill(), [op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(1000), cheque(700), cheque(900, true), { tipo: "transferencia", monto: 400 } as OpCobrar["metodos"][number]]))])
    expect(b.sin_viaje).toEqual({ pagos: 3, efectivo: 6000, cheques_cantidad: 2, cheques_monto: 3700 })
    expect(b.efectivo).toBe(26000)
    expect(b.cheques_cantidad).toBe(2)
    expect(b.desglose.cheques_monto).toBe(3700)
    expect(b.desglose.transferencias).toBe(1300)
  })

  it("un cobro del viaje no entra en lo que se rinde aparte", () => {
    const b = billeteraVisible(bill(), [op("viaje.cobrar", cobro(V, [efectivo(1000)]))])
    expect(b.sin_viaje).toMatchObject({ pagos: 2, efectivo: 5000 })
    expect(b.efectivo).toBe(26000)
  })

  it("rendir sin señal saca SOLO lo suelto; la plata del viaje sigue en mano", () => {
    const b = billeteraVisible(bill(), [op("pagos.rendir", { efectivo_declarado: 5000 })])
    expect(b.sin_viaje).toEqual({ pagos: 0, efectivo: 0, cheques_cantidad: 0, cheques_monto: 0 })
    expect(b.efectivo).toBe(20000)
    expect(b.cheques_cantidad).toBe(0)
    expect(b.desglose.en_rendicion).toBe(8000)
    expect(b.cobros.map((c) => c.estado)).toEqual(["en_rendicion", "en_rendicion", "en_mano"])
  })

  it("cobrar, rendir y volver a cobrar sin señal: queda en mano solo lo último", () => {
    const b = billeteraVisible(bill(), [op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(1000)])), op("pagos.rendir", { efectivo_declarado: 6000 }), op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(250)]))])
    expect(b.sin_viaje).toEqual({ pagos: 1, efectivo: 250, cheques_cantidad: 0, cheques_monto: 0 })
    expect(b.efectivo).toBe(20250)
    expect(b.desglose.en_rendicion).toBe(9000)
  })

  it("cerrar el viaje sin señal rinde todo junto; lo cobrado después queda en mano", () => {
    const b = billeteraVisible(bill(), [
      op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(1000)])), op("viaje.cobrar", cobro(V, [efectivo(500)])),
      op("viaje.finalizar", { viaje_id: V, efectivo_declarado: 26500, incluye_sueltos: true }),
      op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(250)])),
    ])
    expect(b.efectivo).toBe(250)
    expect(b.sin_viaje).toEqual({ pagos: 1, efectivo: 250, cheques_cantidad: 0, cheques_monto: 0 })
    expect(b.cheques_cantidad).toBe(0)
    expect(b.desglose).toMatchObject({ cobros_efectivo: 250, cheques_monto: 0, en_rendicion: 29500 })
    expect(b.cobros.filter((c) => c.estado === "en_mano")).toEqual([])
  })

  it("anular sin señal un cobro suelto lo descuenta de las dos cuentas", () => {
    const b = billeteraVisible(bill(), [op("viaje.cobro_anular", { viaje_id: SIN_VIAJE, pago_id: "s1", cliente_id: C })])
    expect(b.sin_viaje).toMatchObject({ pagos: 1, efectivo: 0, cheques_monto: 3000 })
    expect(b.efectivo).toBe(20000)
  })

  it("anular y después rendir no descuenta dos veces", () => {
    const b = billeteraVisible(bill(), [op("viaje.cobro_anular", { viaje_id: SIN_VIAJE, pago_id: "s1", cliente_id: C }), op("pagos.rendir", { efectivo_declarado: 0 })])
    expect(b.sin_viaje).toEqual({ pagos: 0, efectivo: 0, cheques_cantidad: 0, cheques_monto: 0 })
    expect(b.efectivo).toBe(20000)
    expect(b.desglose.en_rendicion).toBe(3000)
  })
})

describe("Chofer · lista de pagos", () => {
  const pago = (id: string, extra: Partial<PagoChofer> = {}): PagoChofer => ({ id, cliente_id: C, cliente: "Cliente 1", viaje_id: null, viaje: "", fecha: "2026-12-14T10:00:00Z", monto: 100, situacion: "en_mano", contado_10: false, metodos: [], imputaciones: [], a_cuenta: 0, ...extra })

  it("suma lo que todavía no salió, marca lo rechazado y no duplica lo ya registrado", () => {
    const a = op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(1000)])), b = op("viaje.cobrar", cobro(V, [cheque(500, true)]), "rechazado"), ya = op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(100)]))
    const r = pagosVisibles([pago("srv", { idempotency_key: ya.key })], [a, b, ya], () => "Reparto")
    expect(r.map((p) => [p.situacion, p.viaje, p.monto])).toEqual([["no_registrado", "Reparto", 500], ["sin_enviar", "", 1000], ["en_mano", "", 100]])
    expect(r[0]!.metodos[0]!.tipo).toBe("echeq")
  })

  it("rendir lo suelto no marca como rendido lo del viaje, ni lo digital", () => {
    const r = pagosVisibles([pago("a"), pago("b", { viaje_id: V }), pago("c", { situacion: "a_confirmar" })], [op("pagos.rendir", { efectivo_declarado: 1 })])
    expect(Object.fromEntries(r.map((p) => [p.id, p.situacion]))).toEqual({ a: "en_rendicion", b: "en_mano", c: "a_confirmar" })
  })

  it("cerrar el viaje rinde todo junto: lo del viaje y lo suelto; sin la marca, solo lo del viaje", () => {
    const pagos = [pago("a"), pago("b", { viaje_id: V }), pago("c", { situacion: "a_confirmar" })]
    const estados = (p: object) => Object.fromEntries(pagosVisibles(pagos, [op("viaje.finalizar", { viaje_id: V, efectivo_declarado: 1, ...p })]).map((x) => [x.id, x.situacion]))
    expect(estados({ incluye_sueltos: true })).toEqual({ a: "en_rendicion", b: "en_rendicion", c: "a_confirmar" })
    expect(estados({})).toEqual({ a: "en_mano", b: "en_rendicion", c: "a_confirmar" })
  })

  it("el pago anulado sin señal sale de la lista", () => {
    expect(pagosVisibles([pago("a"), pago("b")], [op("viaje.cobro_anular", { viaje_id: SIN_VIAJE, pago_id: "a", cliente_id: C })]).map((p) => p.id)).toEqual(["b"])
  })
})

describe("Chofer · cliente sin viaje y calendario", () => {
  it("sin señal se arma con la lista de clientes y toma lo cobrado sin viaje, no lo cobrado en el viaje", () => {
    const ficha = clienteDesdeCatalogo({ id: C, nombre: "Cliente 1", razon_social: null, nombre_razon_social: null, direccion: null, cuit: null, saldo_actual: 900 })
    const c = clienteVisible(ficha, [op("viaje.cobrar", cobro(SIN_VIAJE, [efectivo(300)])), op("viaje.cobrar", cobro(V, [efectivo(50)]))])
    expect(c.id).toBe(`${SIN_VIAJE}:${C}`)
    expect(c.resumen.saldo_proyectado).toBe(900)
    expect(c.pagos_registrados.map((p) => p.monto)).toEqual([300])
  })

  it("el calendario va del viaje más viejo al más lejano y nunca menos de un mes para cada lado", () => {
    expect(limitesCalendario([], "2026-12-14")).toEqual({ desde: "2026-11", hasta: "2027-01" })
    expect(limitesCalendario([{ fecha: "2026-03-30", fecha_fin: "2026-04-02" }, { fecha: "2027-02-27", fecha_fin: "2027-03-01" }], "2026-12-14")).toEqual({ desde: "2026-03", hasta: "2027-03" })
  })
})
