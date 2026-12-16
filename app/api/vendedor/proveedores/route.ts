import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireVendedor } from "@/lib/vendedor/session"
import { proveedoresCatalogo } from "@/lib/vendedor/catalogo-servidor"

// GET /api/vendedor/proveedores
// Proveedores que tienen artículos activos en el catálogo, con su cantidad —
// alimenta la navegación "por proveedor" del catálogo del vendedor.
export async function GET() {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    return NextResponse.json({ proveedores: await proveedoresCatalogo(await createClient()) })
  } catch (error: any) {
    console.error("[vendedor] Error en GET /api/vendedor/proveedores:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
