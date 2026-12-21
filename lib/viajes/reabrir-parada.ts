import type { SupabaseClient } from "@supabase/supabase-js"
import { efectoAnulacionEnParada } from "@/lib/cobranzas/reglas-cobro"
import { armarHojaRuta } from "./hoja-ruta"

export const MENSAJE_PARADA_REABIERTA = "La parada era \"NO ENTREGAR SIN COBRAR\": volvió a pendiente. Cobrá de nuevo o marcá \"no entregado\"."

/**
 * R4: con el viaje en curso, una parada "NO ENTREGAR SIN COBRAR" cerrada como
 * entregada que dejó de cumplir lo exigido (se anuló un cobro, o se quitó una
 * devolución que lo cubría) vuelve a "pendiente". Devuelve si la reabrió.
 */
export async function reabrirParadaSiNoCumple(supabase: SupabaseClient, viajeId: string, clienteId: string): Promise<boolean> {
  try {
    const p = (await armarHojaRuta(supabase, viajeId))?.paradas.find((x) => x.cliente_id === clienteId)
    if (!p) return false
    const efecto = efectoAnulacionEnParada({
      estado: p.estado,
      bloqueada: p.bloquear_entrega,
      minimoExigido: p.minimo_exigido,
      cobradoSin: p.cobrado,
      descuentos: p.descuentos_cobro,
      viajeEnCurso: true,
    })
    if (efecto !== "reabrir") return false
    const { error } = await supabase
      .from("viajes_paradas")
      .update({ estado: "pendiente", bultos_entregados: null, motivo_no_cobro: null, motivo_no_entrega: null, resuelto_at: null, resuelto_por: null })
      .eq("id", p.id)
      .eq("viaje_id", viajeId)
      .in("estado", ["entregado", "solo_cobro"])
    if (error) console.error("[chofer] no se pudo reabrir la parada:", error.message)
    return !error
  } catch (e: any) {
    console.error("[chofer] reabrir parada:", e?.message)
    return false
  }
}
