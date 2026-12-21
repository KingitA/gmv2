import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { ErrorDeposito } from "@/lib/deposito/picking"
import { esUuid } from "@/lib/mobile/uuid"
import { esTripulante } from "@/lib/viajes/chofer"
import { editarDevolucionDelViaje, ErrorEditarDevolucion } from "@/lib/viajes/devolucion-editar"
import { MENSAJE_PARADA_REABIERTA, reabrirParadaSiNoCumple } from "@/lib/viajes/reabrir-parada"

// PATCH /api/chofer/viaje/[id]/devolucion/[devolucionId]
// Body: { articulo_id, item: { cantidad, precio_venta_original, motivo, condicion } | null }
// Cambia (o quita, con item null) un artículo de una devolución ya registrada, mientras el viaje
// esté abierto. Reglas en lib/viajes/devolucion-editar.ts.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string; devolucionId: string }> }) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()
    const { id: viajeId, devolucionId } = await params
    const { articulo_id, item } = await request.json()
    if (!esUuid(devolucionId) || !esUuid(articulo_id)) return NextResponse.json({ error: "Devolución inválida" }, { status: 400 })
    if (item && !(Number(item.cantidad) > 0)) return NextResponse.json({ error: "La cantidad tiene que ser mayor a cero" }, { status: 400 })

    const { data: viaje } = await supabase.from("viajes").select("id, chofer_id, estado").eq("id", viajeId).single()
    if (!viaje || !(await esTripulante(supabase, viajeId, auth.user.id, viaje.chofer_id))) return NextResponse.json({ error: "No autorizado" }, { status: 403 })
    if (!["despachado", "en_curso"].includes(viaje.estado)) return NextResponse.json({ error: "El viaje ya se cerró: la devolución la corrige la oficina." }, { status: 409 })

    const { data: perfil } = await supabase.from("usuarios").select("nombre").eq("id", auth.user.id).maybeSingle()
    const r = await editarDevolucionDelViaje(createAdminClient(), {
      viajeId,
      devolucionId,
      articuloId: articulo_id,
      item: item || null,
      usuarioId: auth.user.id,
      usuarioNombre: perfil?.nombre || "Chofer",
    })
    // Sin lo que se quitó, una parada "NO ENTREGAR SIN COBRAR" ya cerrada puede no cumplir
    const reabierta = r.cliente_id ? await reabrirParadaSiNoCumple(supabase, viajeId, r.cliente_id) : false
    return NextResponse.json({ success: true, ...(r.quitada ? { quitada: true } : {}), ...(reabierta ? { parada_reabierta: true, mensaje: MENSAJE_PARADA_REABIERTA } : {}) })
  } catch (error: any) {
    if (error instanceof ErrorEditarDevolucion) return NextResponse.json({ error: error.message, codigo: error.codigo }, { status: error.status })
    if (error instanceof ErrorDeposito) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("[chofer] Error en PATCH devolucion:", error)
    return NextResponse.json({ error: error?.message || "No se pudo corregir la devolución" }, { status: 500 })
  }
}
