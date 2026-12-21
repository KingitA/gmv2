import { describe, expect, it } from "vitest"
import { convertirBultos } from "../../../../lib/pedidos/bultos-importacion"

// Importar pedido con "El pedido está expresado en bultos" (Juan, 16/12/2026)
const trapo = { unidades_por_bulto: 120, cantidad_fraccion: 12 }

describe("convertirBultos", () => {
  it("1 bulto de 120 son 120 unidades, aunque la cantidad ya viniera subida al mínimo", () => {
    // quantity 12 = lo que dejó la fracción; lo leído del archivo es 1
    expect(convertirBultos({ quantity: 12, cantidadLeida: 1, matchedProduct: trapo })).toEqual({ bultos: 1, porBulto: 120, unidades: 120, aviso: null })
  })
  it("no convierte dos veces: guardar el resultado en quantity no cambia la cuenta", () => {
    const r = { quantity: 12, cantidadLeida: 3, matchedProduct: trapo }
    const una = convertirBultos(r).unidades!
    expect(convertirBultos({ ...r, quantity: una }).unidades).toBe(una)
  })
  it("al corregir el artículo se usa el bulto del nuevo", () => {
    expect(convertirBultos({ quantity: 120, cantidadLeida: 2, matchedProduct: { unidades_por_bulto: 24 } }).unidades).toBe(48)
  })
  it("sin bulto cargado no inventa: queda pendiente hasta que se escriban las unidades", () => {
    const r = { quantity: 5, cantidadLeida: 5, matchedProduct: { unidades_por_bulto: null } }
    expect(convertirBultos(r)).toMatchObject({ unidades: null, aviso: "sin_bulto" })
    expect(convertirBultos({ ...r, unidadesAMano: 60 }).unidades).toBe(60)
  })
  it("avisa si el bulto es de 1 o si no da un número entero", () => {
    expect(convertirBultos({ quantity: 4, cantidadLeida: 4, matchedProduct: { unidades_por_bulto: 1 } })).toMatchObject({ unidades: 4, aviso: "bulto_de_uno" })
    expect(convertirBultos({ quantity: 0.5, cantidadLeida: 0.5, matchedProduct: { unidades_por_bulto: 25 } })).toMatchObject({ unidades: null, aviso: "no_entero" })
    expect(convertirBultos({ quantity: 0.5, cantidadLeida: 0.5, matchedProduct: { unidades_por_bulto: 24 } }).unidades).toBe(12)
  })
})
