// Contado y mercadería de un renglón con las condiciones del formulario del ERP, usando los
// MISMOS resolvers que createPedido y la app (@/lib/pricing). Módulo puro.
//
// Tilde "10 % descuento pago contado" = bonif_pedido.contado_todo: true = todo el pedido,
// false = nada, ausente (null acá) = cada artículo según las condiciones del cliente. El 10 %
// sale en una NC/REV aparte al facturar: el precio del renglón no cambia, el total sí.

import {
  contadoPorDefectoCliente, normalizarBonifPedido, resolverCondSegmento, resolverContadoItem, resolverMercaderiaItem,
  type CondicionMarca, type CondicionProveedor, type FilaBonifTipo, type Segmento,
} from "../pricing/isomorfico"
import { SEGS, contadoEfectivo, descEfectivo, type CondicionesForm } from "./condiciones-form"

export interface RenglonContado {
  precio: number
  segmento: Segmento
  listaEspecial: boolean
  proveedor_id: string | null
  marca_id: string | null
}

const resolverDe = (form: CondicionesForm) => {
  const prov = form.segmentacion.proveedor.map((r) => ({ ...r, proveedor_id: r.ref_id })) as unknown as CondicionProveedor[]
  const marca = form.segmentacion.marca.map((r) => ({ ...r, marca_id: r.ref_id })) as unknown as CondicionMarca[]
  return { prov, marca, condProv: new Map(prov.map((c) => [c.proveedor_id, c])), condMarca: new Map(marca.map((c) => [c.marca_id, c])) }
}
const filasDe = (form: CondicionesForm): FilaBonifTipo[] =>
  SEGS.flatMap((s) => [
    { tipo: "contado", segmento: s, porcentaje: contadoEfectivo(form, s) ? 10 : 0 },
    { tipo: "mercaderia", segmento: s, porcentaje: descEfectivo(form, s, "mercaderia") },
  ])

/** Cómo arranca la tilde con estas condiciones: "todo" (tildada), "parcial" o "nada". */
export function contadoPorDefecto(form: CondicionesForm): "todo" | "parcial" | "nada" {
  const r = resolverDe(form)
  return contadoPorDefectoCliente(filasDe(form), [...r.prov, ...r.marca])
}

/** 10 % de los renglones que van contado (lo que baja el total). */
export function descuentoContadoPedido(renglones: Array<{ precio: RenglonContado; cantidad: number }>, form: CondicionesForm, contadoTodo: boolean | null): number {
  const r = resolverDe(form)
  const filas = filasDe(form)
  const bonif = normalizarBonifPedido(contadoTodo === null ? null : { contado_todo: contadoTodo })
  let d = 0
  for (const { precio: p, cantidad } of renglones) {
    const { cond } = resolverCondSegmento(p, r.condProv, r.condMarca)
    if (resolverContadoItem(cond, bonif, filas, p.segmento, p.listaEspecial)) d += p.precio * cantidad * 0.1
  }
  return Math.round(d * 100) / 100
}

/** % de mercadería bonificada que le toca a un artículo (para mostrarlo en el catálogo). */
export function mercaderiaPctDeArticulo(p: RenglonContado, form: CondicionesForm): number {
  const r = resolverDe(form)
  const { cond, segKey } = resolverCondSegmento(p, r.condProv, r.condMarca)
  return Math.max(0, resolverMercaderiaItem(cond, segKey, null, null, filasDe(form), p.segmento, p.listaEspecial).pct)
}

/** Condiciones para createPedido con la tilde del contado encima. */
export function conContadoTodo<T extends Record<string, any>>(condiciones: T, contadoTodo: boolean | null): T {
  return contadoTodo === null ? condiciones : { ...condiciones, bonif_pedido: { ...(condiciones.bonif_pedido || {}), contado_todo: contadoTodo } }
}
