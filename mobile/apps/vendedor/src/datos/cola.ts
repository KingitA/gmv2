// Reglas de la cola de envíos propias de esta app (se las pasa main.tsx al core: Outbox O12 y O14).

import type { ItemOutbox } from "@gm/core"
import type { OpPedido } from "../datasets"

/** Pedidos confirmados (nuevos o ediciones): lo que el vendedor no puede perder. */
export const esPedidoConfirmado = (it: Pick<ItemOutbox, "tipo">) => it.tipo === "pedido.crear" || it.tipo === "pedido.editar"
/** Se guardan también en la segunda copia. El alta va con su pedido: sin ella el pedido no entra. */
export const seResguarda = (it: Pick<ItemOutbox, "tipo">) => esPedidoConfirmado(it) || it.tipo === "cliente.crear" || it.tipo === "pedido.descartar_vivo"
/** Ningún botón genérico los borra: solo "Descartar" en el pedido, con confirmación. */
export const protegida = (it: ItemOutbox) => esPedidoConfirmado(it)

/**
 * Carril = cliente. Alta → pedido → cobro del mismo cliente van en orden; los demás no esperan.
 * null (retiros, rendiciones, cobros a varios clientes): esperan a todo lo anterior.
 */
export function grupoDe(it: ItemOutbox): string | null {
  const p = (it.payload ?? {}) as { id?: string; cliente_id?: string; clientes?: Array<{ cliente_id?: string }>; pedido_id?: string }
  if (it.tipo === "cliente.crear") return p.id ?? null
  // Consulta al BCRA: no depende de nada del sistema, ni nada depende de ella
  if (it.tipo === "bcra.consultar") return "bcra"
  if (p.cliente_id) return p.cliente_id
  const ids = new Set((p.clientes ?? []).map((c) => c.cliente_id).filter(Boolean) as string[])
  return ids.size === 1 ? [...ids][0]! : null
}

export interface ResultadoPedido {
  pedido_id?: string | null
  numero_pedido?: string | null
  confirmado?: boolean
  renglones?: Array<{ articulo_id: string; cantidad: number }>
  afuera?: Array<{ articulo_id: string; motivo: string }>
  sacados?: Array<{ articulo_id: string; descripcion: string | null; cantidad: number }>
}

/** ¿El servidor tiene el pedido COMPLETO? Mismos artículos, mismas cantidades y confirmado. null = sí. */
export function verificar(it: ItemOutbox, resultado: unknown): string | null {
  if (!esPedidoConfirmado(it)) return null
  const p = it.payload as OpPedido
  const r = (resultado ?? {}) as ResultadoPedido
  if (!r.pedido_id) return "El sistema no confirmó que recibió el pedido. Sigue entero en este equipo."
  // Servidor anterior a este control (o respuesta guardada de entonces): aplicaba todo o rechazaba
  if (!Array.isArray(r.renglones)) return null
  if (p.confirmar !== false && r.confirmado !== true) return "El pedido llegó pero no quedó confirmado. Sigue entero en este equipo."
  const hay = new Map<string, number>()
  for (const x of r.renglones) hay.set(x.articulo_id, (hay.get(x.articulo_id) ?? 0) + Number(x.cantidad))
  const afuera = new Set((r.afuera ?? []).map((a) => a.articulo_id))
  const mal = p.items.filter((i) => !afuera.has(i.articulo_id) && Math.abs((hay.get(i.articulo_id) ?? 0) - Number(i.cantidad)) > 0.01)
  return mal.length ? `El pedido no entró completo en el sistema (${mal.length === 1 ? `falta ${mal[0]!.descripcion || "un artículo"}` : `faltan ${mal.length} artículos`}). Sigue entero en este equipo.` : null
}
