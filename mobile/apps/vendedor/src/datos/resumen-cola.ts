// Textos de "lo que falta enviar": la notificación de Android y la franja de avance. PURO.

import type { ItemOutbox } from "@gm/core"
import { esPedidoConfirmado } from "./cola"
import { TIPO_DESCARTAR, TIPO_VIVO, type OpVivo } from "./en-vivo"

export interface ResumenCola { pedidos: number; cobros: number; otros: number }

/** Un pedido cuenta una vez aunque tenga varios guardados en la cola. Las consultas al BCRA no cuentan. */
export function resumir(ops: ItemOutbox[]): ResumenCola {
  const pedidos = new Set<string>()
  let cobros = 0
  let otros = 0
  for (const o of ops) {
    if (o.estado === "rechazado" || o.estado === "enviado" || o.tipo === "bcra.consultar" || o.tipo === TIPO_DESCARTAR) continue
    if (esPedidoConfirmado(o) || o.tipo === TIPO_VIVO) pedidos.add((o.payload as OpVivo).local_id)
    else if (o.tipo.startsWith("cobro.")) cobros++
    else otros++
  }
  return { pedidos: pedidos.size, cobros, otros }
}

const n = (c: number, uno: string, varios: string) => (c ? [`${c} ${c === 1 ? uno : varios}`] : [])

/** "12 pedidos y 3 cobros" · null = no hay nada */
export function textoResumen(r: ResumenCola): string | null {
  const t = [...n(r.pedidos, "pedido", "pedidos"), ...n(r.cobros, "cobro", "cobros"), ...n(r.otros, "cambio", "cambios")]
  if (!t.length) return null
  return t.length === 1 ? t[0]! : `${t.slice(0, -1).join(", ")} y ${t[t.length - 1]}`
}

export function avisoInternet(ops: ItemOutbox[]): { titulo: string; texto: string } | null {
  const t = textoResumen(resumir(ops))
  return t ? { titulo: "Volvió internet", texto: `Tocá para enviar ${t}` } : null
}

/**
 * Avance de una tanda. `vistos` = claves de esta tanda (no baja cuando algo sale). Los guardados
 * del pedido en curso van y vienen todo el tiempo: no son una tanda.
 */
export const cuentanEnTanda = (ops: ItemOutbox[]) => ops.filter((o) => o.estado !== "rechazado" && o.estado !== "enviado" && o.tipo !== TIPO_VIVO && o.tipo !== TIPO_DESCARTAR && o.tipo !== "bcra.consultar")
