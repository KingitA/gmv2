import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { checkUserRole, requireAuth } from "@/lib/auth"

// POST /api/chofer/rendir — el chofer rinde la plata que cobró SIN viaje (14/12/2026). Declara una
// rendición 'abierta' sin viaje (rendicion_crear, p_viaje_id null); la confirma la oficina desde la
// Caja del Día al recibir la plata, igual que las demás. Los cobros de un viaje NO entran acá: se
// rinden con el viaje (viaje/[id]/finalizar). Body: { efectivo_declarado?, observaciones? }.
export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  if (!(await checkUserRole(auth.user.id, ["chofer", "admin"]))) return NextResponse.json({ error: "No autorizado" }, { status: 403 })
  try {
    const supabase = await createClient()
    const body: any = await request.json().catch(() => ({}))
    const userId = auth.user.id

    const { data: pagos, error } = await supabase
      .from("pagos_clientes")
      .select("id, pagos_detalle(tipo_pago, monto), rendicion_items(rendiciones(estado))")
      .is("viaje_id", null)
      .eq("cobrador_tipo", "chofer")
      .eq("creado_por", userId)
      .eq("estado", "pendiente_rendicion")
    if (error) throw error
    // Los que ya están en una rendición abierta van camino a la oficina
    const sueltos = (pagos || []).filter((p: any) => !(p.rendicion_items || []).some((i: any) => i.rendiciones?.estado === "abierta"))
    if (!sueltos.length) {
      return NextResponse.json({ error: "No tenés plata para rendir fuera de un viaje." }, { status: 400 })
    }
    const registrado = sueltos.flatMap((p: any) => p.pagos_detalle || []).filter((d: any) => d.tipo_pago === "efectivo").reduce((s: number, d: any) => s + Number(d.monto), 0)
    const { data, error: rpcErr } = await supabase.rpc("rendicion_crear", {
      p_cobrador_id: userId,
      p_cobrador_tipo: "chofer",
      p_pago_ids: sueltos.map((p: any) => p.id),
      p_efectivo_declarado: body.efectivo_declarado != null ? Number(body.efectivo_declarado) : registrado,
      p_viaje_id: null,
      p_observaciones: body.observaciones || null,
      p_usuario_id: userId,
    })
    if (rpcErr) throw new Error(rpcErr.message)
    return NextResponse.json({
      success: true,
      rendicion_id: data?.rendicion_id ?? null,
      pagos_declarados: sueltos.length,
      mensaje: "Rendición enviada: oficina la confirma al recibir la plata.",
    })
  } catch (error: any) {
    console.error("[chofer/rendir] error:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
