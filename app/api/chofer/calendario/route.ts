import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { viajesDelChofer } from "@/lib/viajes/chofer"
import { fechaFin } from "@/lib/viajes/hoja-ruta"
import { hoyISO, sumarDiasISO } from "@/lib/formato"

// GET /api/chofer/calendario — TODOS los viajes del chofer (titular o acompañante): los programados,
// el que está en curso y los del último año. Solo el renglón del calendario; el detalle de cada
// viaje se lee al entrar (GET viaje/[id]). App → Mis viajes (14/12/2026).
const DIAS_HISTORIAL = 366
const EN_TANDAS = 100

export async function GET() {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()
    const ids = await viajesDelChofer(supabase, auth.user.id)
    const viajes: any[] = []
    const clientesDe = new Map<string, Set<string>>()
    for (let i = 0; i < ids.length; i += EN_TANDAS) {
      const { data, error } = await supabase
        .from("viajes")
        .select("id, nombre, fecha, dias, estado, chofer_id, zonas!zona_id(nombre), viaje_zonas(zonas(nombre))")
        .in("id", ids.slice(i, i + EN_TANDAS))
        .neq("estado", "cancelado")
        .gte("fecha", sumarDiasISO(hoyISO(), -DIAS_HISTORIAL))
      if (error) throw error
      viajes.push(...(data || []))
    }
    const visibles = viajes.map((v) => v.id as string)
    for (let i = 0; i < visibles.length; i += EN_TANDAS) {
      // Paginado: cien viajes pasan fácil de los 1.000 pedidos que devuelve una consulta
      const tanda = visibles.slice(i, i + EN_TANDAS)
      const pedidos = await fetchAllRows<{ viaje_id: string; cliente_id: string }>(() =>
        supabase.from("pedidos").select("id, viaje_id, cliente_id").in("viaje_id", tanda).neq("estado", "eliminado"))
      for (const p of pedidos) clientesDe.set(p.viaje_id, (clientesDe.get(p.viaje_id) || new Set()).add(p.cliente_id))
    }
    return NextResponse.json({
      viajes: viajes
        .map((v) => {
          const zonas = (v.viaje_zonas || []).map((z: any) => z.zonas?.nombre).filter(Boolean) as string[]
          return {
            id: v.id,
            nombre: v.nombre,
            fecha: String(v.fecha).slice(0, 10),
            fecha_fin: fechaFin(v.fecha, v.dias),
            estado: v.estado,
            zonas: zonas.length ? zonas : v.zonas?.nombre ? [v.zonas.nombre] : [],
            es_titular: v.chofer_id === auth.user.id,
            clientes: clientesDe.get(v.id)?.size ?? 0,
          }
        })
        .sort((a, b) => a.fecha.localeCompare(b.fecha)),
    })
  } catch (error: any) {
    console.error("[chofer] Error en GET calendario:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
