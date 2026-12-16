// "El pedido está expresado en bultos" (Juan, 16/12/2026): con el tilde puesto, cada cantidad
// del archivo son BULTOS y se carga en unidades con el bulto del artículo (1 trapo de bulto
// 120 = 120 unidades).
//
// La conversión se hace UNA sola vez porque nunca se guarda a medias: el renglón conserva lo
// leído (`cantidadLeida`, en bultos) y las unidades se calculan siempre desde ahí, con el
// artículo que tenga vinculado en ese momento. Cambiar el artículo o corregir los bultos
// recalcula; no multiplica lo ya multiplicado. Módulo PURO.

import { ajustarAFraccion } from "./fraccion-minima"

export type AvisoBulto =
  /** El artículo no tiene cargado cuántas unidades trae el bulto: las unidades van a mano */
  | "sin_bulto"
  /** El bulto figura de 1 unidad: puede estar sin cargar de verdad, hay que mirarlo */
  | "bulto_de_uno"
  /** Los bultos leídos no dan un número entero de unidades (medio bulto de 25) */
  | "no_entero"

export interface RenglonEnBultos {
  quantity: number
  cantidadLeida?: number
  matchedProduct?: { unidades_por_bulto?: number | string | null; cantidad_fraccion?: number | string | null } | null
  /** Unidades escritas a mano en la revisión (solo cuando el bulto no alcanza para calcularlas) */
  unidadesAMano?: number | null
}

export interface Conversion {
  bultos: number
  porBulto: number | null
  /** null = no se puede saber todavía: no se inventa un número */
  unidades: number | null
  aviso: AvisoBulto | null
}

export function convertirBultos(r: RenglonEnBultos): Conversion {
  const bultos = Number(r.cantidadLeida ?? r.quantity) || 0
  const ub = Number(r.matchedProduct?.unidades_por_bulto)
  const porBulto = Number.isFinite(ub) && ub >= 1 ? ub : null
  const aMano = Number(r.unidadesAMano) > 0 ? Number(r.unidadesAMano) : null
  if (!porBulto) return { bultos, porBulto: null, unidades: aMano, aviso: "sin_bulto" }
  const unidades = Math.round(bultos * porBulto * 10_000) / 10_000
  if (!Number.isInteger(unidades)) return { bultos, porBulto, unidades: aMano, aviso: "no_entero" }
  return {
    bultos, porBulto,
    unidades: ajustarAFraccion(unidades, r.matchedProduct?.cantidad_fraccion),
    aviso: porBulto === 1 ? "bulto_de_uno" : null,
  }
}
