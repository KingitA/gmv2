// Lista Especial sin ningún descuento (Juan 01/12/2026): un artículo que se vende con la
// lista Especial se cobra exactamente al precio de esa lista: ni general, ni viajante, ni
// mercadería, ni el 10 % contado — aunque vengan cargados en la ficha, el pedido o el
// segmento por proveedor/marca, y aunque el artículo no tenga precio especial propio.
import { describe, expect, it } from "vitest"
import { precioArticuloParaCliente, type ArticuloMotor, type InsumosCliente } from "@gm/pricing"
import { resolverContadoItem, resolverMercaderiaItem } from "../../../../lib/pricing/resolver"
import { fraccionSinEspecialDe } from "../../../../lib/cobranzas/contado-sin-especial"

const LISTA_NECO = { id: "L-neco", codigo: "neco", recargo_limpieza_bazar: 20, recargo_perfumeria_negro: 10, recargo_perfumeria_blanco: 15 }
const LISTA_ESP = { id: "L-esp", codigo: "especial", recargo_limpieza_bazar: 0, recargo_perfumeria_negro: 0, recargo_perfumeria_blanco: 0 }
const DESCUENTOS = [
  { tipo: "general", segmento: null, porcentaje: 10 },
  { tipo: "viajante", segmento: null, porcentaje: 5 },
]

const insumos = (extra: Partial<InsumosCliente> = {}): InsumosCliente => ({
  cliente: { lista_precio_id: "L-neco", metodo_facturacion: "Factura" },
  listas: [LISTA_NECO, LISTA_ESP],
  reglas: [],
  condicionesProveedor: [],
  condicionesMarca: [],
  bonificaciones: DESCUENTOS,
  ...extra,
})
const art = (extra: Partial<ArticuloMotor> = {}): ArticuloMotor => ({
  id: "A1", precio_compra: 0, precio_base: 1000, categoria: "LIMPIEZA", iva_compras: "factura", iva_ventas: "factura",
  descuentos: [], proveedor_id: "P1", marca_id: "M1", ...extra,
})
const condEspecial = { proveedor_id: "P1", lista_precio_id: "L-esp", metodo_facturacion: "Factura", dto_general_pct: 20, dto_viajante_pct: 10, dto_mercaderia_pct: 5, contado: true }

describe("lista Especial: precio de la lista, sin descuentos", () => {
  it("con precio especial cargado: el neto especial, aunque el segmento traiga descuentos", () => {
    const p = precioArticuloParaCliente(insumos({ condicionesProveedor: [condEspecial] }), art({ precio_lista_especial: 800 }))
    expect(p.listaId).toBe("L-esp")
    expect(p.precioNeto).toBe(800)
    expect(p.bonifGeneralPct).toBe(0)
    expect(p.bonifViajantePct).toBe(0)
    expect(p.contado).toBe(p.precio)
  })

  it("SIN precio especial cargado: el precio de la lista sin general ni viajante (antes se aplicaban)", () => {
    const p = precioArticuloParaCliente(insumos({ condicionesProveedor: [condEspecial] }), art())
    expect(p.listaId).toBe("L-esp")
    expect(p.precioNeto).toBe(1000) // recargo 0 de la lista, sin el 10 % general ni el 5 % viajante
    expect(p.bonifGeneralPct).toBe(0)
    expect(p.bonifViajantePct).toBe(0)
    expect(p.contado).toBe(p.precio) // sin precio contado
  })

  it("el mismo cliente con otra lista sigue llevando sus descuentos", () => {
    const p = precioArticuloParaCliente(insumos(), art())
    expect(p.precioNeto).toBe(1026) // 1200 × 0,9 × 0,95
  })

  it("ni contado ni mercadería bonificada en el renglón", () => {
    expect(resolverContadoItem(condEspecial as any, { contado_todo: true } as any, [], "limpieza", true)).toBe(false)
    expect(resolverMercaderiaItem(condEspecial as any, "prov:P1", null, 10, [], "limpieza", true)).toEqual({ origen: null, pct: 0 })
  })
})

describe("10 % contado del cobro: la parte especial del comprobante no bonifica", () => {
  it("comprobante mixto: solo bonifica la parte no especial", () => {
    expect(fraccionSinEspecialDe([{ neto: 600, especial: false }, { neto: 400, especial: true }])).toBe(0.6)
  })
  it("todo especial → 0; nada especial → 1", () => {
    expect(fraccionSinEspecialDe([{ neto: 500, especial: true }])).toBe(0)
    expect(fraccionSinEspecialDe([{ neto: 500, especial: false }])).toBe(1)
  })
})

describe("el motor avisa que el renglón va con lista Especial (para la app)", () => {
  it("listaEspecial true con o sin precio especial; false con otra lista", () => {
    expect(precioArticuloParaCliente(insumos({ condicionesProveedor: [condEspecial] }), art()).listaEspecial).toBe(true)
    expect(precioArticuloParaCliente(insumos({ condicionesProveedor: [condEspecial] }), art({ precio_lista_especial: 800 })).listaEspecial).toBe(true)
    expect(precioArticuloParaCliente(insumos(), art()).listaEspecial).toBe(false)
  })
})
