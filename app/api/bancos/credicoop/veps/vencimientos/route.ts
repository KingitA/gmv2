import { NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { requirePermiso } from "@/lib/auth"
import { respuestaErrorBanco } from "@/lib/bancos/respuesta"
import { pagarVencimientoVep, traerVepsAVencimientos } from "@/lib/bancos/veps-vencimientos"

/**
 * VEP de ARCA en el calendario de vencimientos (Panel de Finanzas). Solo admin.
 * POST { accion: "traer", originante? }        → crea un vencimiento por cada VEP pendiente del banco
 * POST { accion: "pagar", vencimiento_id }      → manda a firmar en Credicoop el pago de ese VEP
 */
export async function POST(req: Request) {
  const auth = await requirePermiso("ordenes_pago_confirmar")
  if (auth.error) return auth.error
  try {
    const body = await req.json().catch(() => ({}))
    const db = createAdminClient()
    if (body?.accion === "traer") {
      const originante = typeof body.originante === "string" ? body.originante : null
      return NextResponse.json({ ok: true, ...(await traerVepsAVencimientos(db, originante, auth.user.id)) })
    }
    if (body?.accion === "pagar") {
      if (typeof body.vencimiento_id !== "string") return NextResponse.json({ error: "Falta el vencimiento." }, { status: 400 })
      const o = await pagarVencimientoVep(db, body.vencimiento_id, auth.user.id)
      return NextResponse.json({ ok: true, operacion: { id: o.id, estado: o.estado } })
    }
    return NextResponse.json({ error: "Acción inválida" }, { status: 400 })
  } catch (e) {
    return respuestaErrorBanco(e, "VEP")
  }
}
