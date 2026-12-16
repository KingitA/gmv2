import { NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { faltaTablaBorradores } from "@/lib/pedidos/borrador-servidor"

// Segunda copia de los pedidos a medio cargar en el mostrador (la primera está en la PC:
// lib/pedidos/borrador-mostrador.ts). Cada usuario ve los suyos.
//   GET             → { usuario, disponible, borradores, cerrados }
//   PUT { borrador } → guarda; 409 si de ese borrador ya salió un pedido
//   DELETE ?id=      → lo marca descartado (no se borra la fila)
// `disponible: false` = falta correr 20261216a_pedidos_borradores.sql: queda solo en la PC.

const DIAS = 60
const esId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v)
const sinTabla = () => NextResponse.json({ disponible: false, borradores: [], cerrados: [] })

export async function GET() {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  const { data, error } = await createAdminClient()
    .from("pedidos_borradores")
    .select("id, datos, pedido_id, descartado_at")
    .eq("usuario_id", auth.user.id)
    .gte("actualizado_at", new Date(Date.now() - DIAS * 86_400_000).toISOString())
    .order("actualizado_at", { ascending: false })
    .limit(200)
  if (error) return faltaTablaBorradores(error) ? NextResponse.json({ usuario: auth.user.id, disponible: false, borradores: [], cerrados: [] }) : NextResponse.json({ error: error.message }, { status: 500 })
  const filas = data || []
  return NextResponse.json({
    usuario: auth.user.id,
    disponible: true,
    borradores: filas.filter((f) => !f.pedido_id && !f.descartado_at).map((f) => f.datos),
    cerrados: filas.filter((f) => f.pedido_id || f.descartado_at).map((f) => f.id),
  })
}

export async function PUT(request: Request) {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  const b = (await request.json().catch(() => null))?.borrador
  if (!esId(b?.id) || !esId(b?.cliente?.id) || !Array.isArray(b?.items) || Number.isNaN(Date.parse(b?.actualizadoAt))) {
    return NextResponse.json({ error: "Borrador inválido" }, { status: 400 })
  }
  const sb = createAdminClient()
  const fila = { cliente_id: b.cliente.id, datos: b, actualizado_at: b.actualizadoAt }
  // Nuevo: se inserta. Si ya estaba, se pisa solo con una copia más nueva.
  const alta = await sb.from("pedidos_borradores").insert({ id: b.id, usuario_id: auth.user.id, ...fila })
  if (!alta.error) return NextResponse.json({ disponible: true })
  if (faltaTablaBorradores(alta.error)) return sinTabla()
  if (alta.error.code !== "23505") return NextResponse.json({ error: alta.error.message }, { status: 500 })

  const { data: actual, error } = await sb.from("pedidos_borradores").select("pedido_id").eq("id", b.id).eq("usuario_id", auth.user.id).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!actual) return NextResponse.json({ error: "Ese borrador es de otro usuario." }, { status: 403 })
  if (actual.pedido_id) return NextResponse.json({ disponible: true, pedido_id: actual.pedido_id }, { status: 409 })
  const { error: upd } = await sb.from("pedidos_borradores").update(fila)
    .eq("id", b.id).eq("usuario_id", auth.user.id).is("pedido_id", null).is("descartado_at", null).lte("actualizado_at", b.actualizadoAt)
  if (upd) return NextResponse.json({ error: upd.message }, { status: 500 })
  return NextResponse.json({ disponible: true })
}

export async function DELETE(request: Request) {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  const id = new URL(request.url).searchParams.get("id")
  if (!esId(id)) return NextResponse.json({ error: "Falta el borrador" }, { status: 400 })
  const { error } = await createAdminClient().from("pedidos_borradores")
    .update({ descartado_at: new Date().toISOString() })
    .eq("id", id).eq("usuario_id", auth.user.id).is("pedido_id", null)
  if (error && !faltaTablaBorradores(error)) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ disponible: !error })
}
