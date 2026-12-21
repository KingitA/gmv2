import { NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { previewPreciosArticulos } from "@/lib/actions/pedidos"

// POST /api/mostrador/precios { cliente_id, ids, condiciones } → { precios }
// Precios del catálogo del mostrador con el motor de siempre (previewPreciosArticulos =
// lib/pricing/motor.ts, el mismo de la app y del que graba el pedido). Va por ruta y no por
// server action porque las actions de una pantalla se atienden de a una: confirmar el pedido
// tendría que esperar a que terminen los precios.
const TOPE = 200

export async function POST(request: Request) {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  const body = await request.json().catch(() => null)
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x: unknown) => typeof x === "string") : []
  if (!body?.cliente_id || !ids.length || ids.length > TOPE) return NextResponse.json({ error: "Pedido de precios inválido" }, { status: 400 })
  try {
    return NextResponse.json({ precios: await previewPreciosArticulos(body.cliente_id, ids, body.condiciones || {}) })
  } catch (error: any) {
    console.error("[mostrador/precios]", error)
    return NextResponse.json({ error: error?.message || "No se pudieron calcular los precios" }, { status: 500 })
  }
}
