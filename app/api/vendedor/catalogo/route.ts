import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireVendedor } from "@/lib/vendedor/session"
import { taxonomiaCatalogo } from "@/lib/vendedor/catalogo-servidor"

// GET /api/vendedor/catalogo
// Devuelve la taxonomía completa (rubros → categorías → subcategorías)
// con el conteo de artículos activos de cada nodo. Solo lectura.
export async function GET() {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    // P2-49: es igual para todos los vendedores; se arma una vez cada 5 minutos
    const rubros = await taxonomiaCatalogo(await createClient())
    return NextResponse.json({ rubros })
  } catch (error: any) {
    console.error("[vendedor] Error en GET /api/vendedor/catalogo:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

