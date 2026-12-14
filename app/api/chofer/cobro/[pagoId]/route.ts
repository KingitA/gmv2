import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { anularCobranza } from "@/lib/actions/cobranzas"
import { ErrorReglaCobranza, mensajeParaUsuario } from "@/lib/cobranzas/errores"

/**
 * DELETE /api/chofer/cobro/[pagoId] — el chofer anula un cobro propio SIN viaje mientras tiene la
 * plata encima: 'pendiente_rendicion' y sin declarar (= DELETE /api/viajante/cobro/[id]). Los cobros
 * de un viaje se anulan por /api/chofer/viaje/[id]/cobro/[pagoId], que además mira la parada.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ pagoId: string }> }) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()
    const { pagoId } = await params
    const { data: pago } = await supabase
      .from("pagos_clientes")
      .select("id, estado, viaje_id, cobrador_tipo, creado_por")
      .eq("id", pagoId)
      .maybeSingle()
    if (!pago) return NextResponse.json({ error: "Cobro no encontrado" }, { status: 404 })
    if (pago.cobrador_tipo !== "chofer" || pago.creado_por !== auth.user.id) return NextResponse.json({ error: "No autorizado" }, { status: 403 })
    if (pago.viaje_id) return NextResponse.json({ error: "Este cobro es de un viaje: se anula desde el viaje." }, { status: 409 })
    if (pago.estado !== "pendiente_rendicion") {
      return NextResponse.json({ error: `El cobro ya fue ${pago.estado === "confirmado" ? "confirmado por oficina" : pago.estado} — no se puede eliminar` }, { status: 409 })
    }
    const { data: enRendicion } = await supabase
      .from("rendicion_items")
      .select("rendicion_id, rendiciones!inner(estado)")
      .eq("pago_id", pagoId)
      .neq("rendiciones.estado", "cancelada")
      .limit(1)
    if (enRendicion?.length) return NextResponse.json({ error: "Ya rendiste este cobro — no se puede tocar. Pedile a oficina que lo rechace." }, { status: 409 })

    // La anulación libera pedidos anticipados, devoluciones, cheques, imputaciones y billetera
    await anularCobranza(supabase, { pagoId, usuarioId: auth.user.id, motivo: "Corrección del chofer antes de rendir" })
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error("[chofer/cobro sin viaje] DELETE error:", error)
    if (error instanceof ErrorReglaCobranza) {
      return NextResponse.json({ error: error.message, mensaje: mensajeParaUsuario(error), codigo: error.codigo, reintentable: false }, { status: 422 })
    }
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
