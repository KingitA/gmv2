import { NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createClient } from "@/lib/supabase/server"
import { proveedoresCatalogo, taxonomiaCatalogo, ventasPorArticulo } from "@/lib/vendedor/catalogo-servidor"

// GET /api/mostrador/catalogo → { rubros, proveedores, ventas }: lo que no depende del cliente.
// Sale de la memoria del servidor (5 min; ventas 30 min), igual que en la app del vendedor.
export async function GET() {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  try {
    const sb = await createClient()
    const [rubros, proveedores, ventas] = await Promise.all([
      taxonomiaCatalogo(sb),
      proveedoresCatalogo(sb),
      // Sin la vista de ventas el orden "más vendidos" queda neutro; lo demás anda
      ventasPorArticulo(sb).catch((e) => { console.warn("[mostrador/catalogo] ventas:", e?.message); return {} }),
    ])
    return NextResponse.json({ rubros, proveedores, ventas })
  } catch (error: any) {
    console.error("[mostrador/catalogo]", error)
    return NextResponse.json({ error: error?.message || "No se pudo traer el catálogo" }, { status: 500 })
  }
}
