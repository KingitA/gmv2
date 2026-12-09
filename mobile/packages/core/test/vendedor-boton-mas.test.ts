import { describe, expect, it } from "vitest"
import { pasoMas, restarPaso, sumarPaso } from "../../../apps/vendedor/src/datos/borradores"

// Botón "+" del catálogo del vendedor (Juan, 09/12/2026): salta de a una fracción o de a un bulto.

describe("Botón + por fracciones", () => {
  const art = { cantidad_fraccion: 6, unidades_por_bulto: 24 }
  it("vacío o 0: la primera fracción (o el primer bulto con 'bultos' tildado)", () => {
    expect(sumarPaso(0, pasoMas(art, false))).toBe(6)
    expect(sumarPaso(0, pasoMas(art, true))).toBe(24)
  })
  it("con unidades: una fracción (o bulto) más cada vez", () => {
    expect(sumarPaso(6, pasoMas(art, false))).toBe(12)
    expect(sumarPaso(12, pasoMas(art, false))).toBe(18)
    expect(sumarPaso(24, pasoMas(art, true))).toBe(48)
    expect(sumarPaso(7, pasoMas(art, false))).toBe(13)
  })
  it("sin fracción ni bulto: de a una unidad", () => {
    expect(pasoMas({ cantidad_fraccion: null, unidades_por_bulto: null }, false)).toBe(1)
    expect(pasoMas({ cantidad_fraccion: 1, unidades_por_bulto: 1 }, true)).toBe(1)
    expect(sumarPaso(3, 1)).toBe(4)
  })
})

describe("Botón − de Confirmar pedido", () => {
  const art = { cantidad_fraccion: 6, unidades_por_bulto: 24 }
  it("resta de a una fracción (o bulto) sin bajar de la primera", () => {
    expect(restarPaso(18, pasoMas(art, false))).toBe(12)
    expect(restarPaso(6, pasoMas(art, false))).toBe(6)
    expect(restarPaso(8, pasoMas(art, false))).toBe(6)
    expect(restarPaso(48, pasoMas(art, true))).toBe(24)
    expect(restarPaso(5, pasoMas({ cantidad_fraccion: null, unidades_por_bulto: null }, false))).toBe(4)
  })
})
