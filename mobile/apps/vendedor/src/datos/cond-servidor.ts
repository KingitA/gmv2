// Condiciones "solo este pedido": forma del borrador ↔ forma del payload del outbox.
// Funciones PURAS (las usan el carrito, el pedido en vivo y los tests).

import { normalizarCondicion } from "@gm/condicion-pago"
import type { CondPedido, OpPedido } from "../datasets"
import { segsDesdeServidor, segsParaServidor } from "./segmentos"

export const bonifVacia = (b: CondPedido["bonif"]) => !b || (["general", "viajante", "mercaderia", "contado"] as const).every((t) => !b[t] || !Object.keys(b[t]!).length)

/** Condiciones de un pedido guardado sin enviar (payload del outbox) → las del pedido en curso. */
export function condDesdePayload(c: OpPedido["cond"] | null | undefined): CondPedido {
  const merc: NonNullable<CondPedido["mercaderia"]> = {}
  for (const e of c?.mercaderia_bonificada ?? []) merc[e.origen] = e.articulo_ids.map((id) => ({ id, descripcion: "", sku: null }))
  return {
    metodo: c?.metodo_facturacion_pedido || "",
    lista: c?.lista_precio_pedido_id || "",
    bonif: c?.bonif_pedido ?? null,
    ...(Array.isArray(c?.condiciones_proveedor) ? { condProv: c!.condiciones_proveedor } : {}),
    ...(Array.isArray(c?.condiciones_marca) ? { condMarca: c!.condiciones_marca } : {}),
    ...(Object.keys(merc).length ? { mercaderia: merc } : {}),
    ...(segsDesdeServidor(c) ? { segs: segsDesdeServidor(c) } : {}),
    ...(c?.condicion_pago_pedido ? { condPago: c.condicion_pago_pedido } : {}),
  }
}

export function condParaServidor(cond: CondPedido): NonNullable<OpPedido["cond"]> {
  const b = cond.bonif
  const merc = Object.entries(cond.mercaderia ?? {}).filter(([, arts]) => arts.length).map(([origen, arts]) => ({ origen, articulo_ids: arts.map((a) => a.id) }))
  return {
    metodo_facturacion_pedido: cond.metodo || null,
    lista_precio_pedido_id: cond.lista || null,
    // contado_todo (V1) viaja aunque no haya otros descuentos del pedido
    bonif_pedido: bonifVacia(b) ? (typeof b?.contado_todo === "boolean" ? { contado_todo: b.contado_todo } : null) : b,
    // v0.4.0 (solo pedidos nuevos; el servidor los ignora al editar)
    ...(Array.isArray(cond.condProv) ? { condiciones_proveedor: cond.condProv } : {}),
    ...(Array.isArray(cond.condMarca) ? { condiciones_marca: cond.condMarca } : {}),
    ...(merc.length ? { mercaderia_bonificada: merc } : {}),
    // Lista/método por segmento solo este pedido (03/11/2026): viajan si se tocaron
    ...segsParaServidor(cond.segs),
    // Condición de pago solo este pedido (fase 4): solo si se cambió
    ...(cond.condPago ? { condicion_pago_pedido: normalizarCondicion(cond.condPago) } : {}),
  }
}
