import { importePorOrigen, type ValorDevolucionResult } from "../cobranzas/valor-devolucion"

/**
 * Cuánto descuenta CADA renglón de una devolución (app Chofer, 21/12/2026: "una línea por artículo:
 * descripción, cantidad, total a descontar"). Reparte el valor de la regla única (neto + IVA + su
 * parte de las percepciones, que son solo de lo facturado): la suma da el total al centavo.
 * `fiscal[i]` = el renglón i va por factura (NC) o por presupuesto (REV).
 */
export function valorPorRenglon(v: ValorDevolucionResult, fiscal: boolean[]): number[] {
  // Los de presupuesto van sin neto para que no se lleven parte de las percepciones; los
  // facturados al final, así el centavo de redondeo cae en uno de ellos
  const orden = fiscal.map((_, i) => i).sort((a, b) => Number(fiscal[a]) - Number(fiscal[b]))
  const m = importePorOrigen(
    orden.map((i) => ({ origen_id: String(i), neto: fiscal[i] ? v.netoPorRenglon[i]! : 0, iva: fiscal[i] ? v.ivaPorRenglon[i]! : v.netoPorRenglon[i]! })),
    v.percepciones,
  )
  return fiscal.map((_, i) => m.get(String(i)) ?? 0)
}
