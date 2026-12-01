import type { SupabaseClient } from "@supabase/supabase-js"

// Lista Especial sin 10 % contado (Juan 01/12/2026): la NC/REV del contado es el 10 %
// del total del comprobante (regla 07/10), pero lo que se vendió con lista Especial
// no lleva ningún descuento. Se saca de la base la parte especial del comprobante,
// en proporción a su neto (renglones del comprobante cuyo artículo el pedido cotizó
// con la lista Especial). Comprobante sin pedido o sin renglones especiales → 1.

/** Parte puramente aritmética: fracción del neto que NO es de lista Especial (0..1). */
export function fraccionSinEspecialDe(lineas: Array<{ neto: number; especial: boolean }>): number {
  const total = lineas.reduce((s, l) => s + Math.abs(Number(l.neto) || 0), 0)
  if (total <= 0.005) return 1
  const especial = lineas.filter((l) => l.especial).reduce((s, l) => s + Math.abs(Number(l.neto) || 0), 0)
  return Math.max(0, Math.min(1, 1 - especial / total))
}

/** Por comprobante: fracción de su total que admite el 10 % contado. */
export async function fraccionSinEspecial(supabase: SupabaseClient, comprobanteIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!comprobanteIds.length) return out
  try {
    const [{ data: comps }, { data: lineas }, { data: especiales }] = await Promise.all([
      supabase.from("comprobantes_venta").select("id, pedido_id").in("id", comprobanteIds),
      supabase.from("comprobantes_venta_detalle").select("comprobante_id, articulo_id, precio_total").in("comprobante_id", comprobanteIds),
      supabase.from("listas_precio").select("id").eq("codigo", "especial"),
    ])
    const idsEspecial = new Set(((especiales || []) as any[]).map((l) => l.id))
    if (!idsEspecial.size) return out
    const pedidoDe = new Map(((comps || []) as any[]).map((c) => [c.id, c.pedido_id as string | null]))
    const pedidoIds = [...new Set([...pedidoDe.values()].filter(Boolean))] as string[]
    if (!pedidoIds.length) return out
    const { data: renglones } = await supabase
      .from("pedidos_detalle")
      .select("pedido_id, articulo_id, lista_precio_id")
      .in("pedido_id", pedidoIds)
      .in("lista_precio_id", [...idsEspecial])
    const especial = new Set(((renglones || []) as any[]).map((r) => `${r.pedido_id}|${r.articulo_id}`))
    if (!especial.size) return out
    const porComp = new Map<string, Array<{ neto: number; especial: boolean }>>()
    for (const l of (lineas || []) as any[]) {
      const ped = pedidoDe.get(l.comprobante_id)
      const arr = porComp.get(l.comprobante_id) || []
      arr.push({ neto: Number(l.precio_total) || 0, especial: !!ped && especial.has(`${ped}|${l.articulo_id}`) })
      porComp.set(l.comprobante_id, arr)
    }
    for (const [id, ls] of porComp) {
      const f = fraccionSinEspecialDe(ls)
      if (f < 1) out.set(id, f)
    }
  } catch (e: any) {
    console.error("[contado sin especial]", e?.message || e)
  }
  return out
}
