import { NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * POST /api/caja/confirmar { kardex_id }
 * Confirmación a mano de una línea del libro (pago a proveedor, egreso, movimiento entre cuentas).
 * Una sola vez: si ya estaba confirmada (por el banco, el arqueo o a mano) no hace nada.
 * Los cobros se confirman con su propio diálogo (PATCH /api/pagos/[id]/confirmar).
 */
export async function POST(req: Request) {
  const auth = await requirePermiso("caja")
  if (auth.error) return auth.error
  try {
    const body = await req.json().catch(() => ({}))
    const id = typeof body?.kardex_id === "string" ? body.kardex_id : ""
    if (!id) return NextResponse.json({ error: "Falta el movimiento." }, { status: 400 })
    const db = createAdminClient()
    const { data, error } = await db
      .from("kardex_contable")
      .update({ verificado: true, verificado_por: auth.user.id, verificado_at: new Date().toISOString() })
      .eq("id", id)
      .eq("verificado", false)
      .select("id")
    if (error) throw error
    return NextResponse.json({ success: true, ya_estaba: !data?.length })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
