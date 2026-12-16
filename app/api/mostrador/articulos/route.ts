import { NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createClient } from "@/lib/supabase/server"
import { articulosDeVista, type VistaArticulos } from "@/lib/vendedor/catalogo-servidor"

// GET /api/mostrador/articulos?vista=habituales|ofertas|novedades|proveedor|categoria|buscar&cliente=&proveedor=&categoria=&q=
// Las mismas vistas que la app del vendedor (lib/vendedor/catalogo-servidor.ts), para la oficina.
const VISTAS: Record<VistaArticulos, string | null> = {
  habituales: "cliente", proveedor: "proveedor", categoria: "categoria", ofertas: null, novedades: null, buscar: null,
}

export async function GET(request: Request) {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return auth.error
  const sp = new URL(request.url).searchParams
  const vista = (sp.get("vista") || "buscar") as VistaArticulos
  if (!(vista in VISTAS)) return NextResponse.json({ error: "Vista desconocida" }, { status: 400 })
  const exige = VISTAS[vista]
  if (exige && !sp.get(exige)) return NextResponse.json({ error: `Falta ${exige}` }, { status: 400 })
  try {
    const articulos = await articulosDeVista(await createClient(), vista, {
      clienteId: sp.get("cliente"), proveedorId: sp.get("proveedor"), categoriaId: sp.get("categoria"), q: sp.get("q"),
    })
    return NextResponse.json({ articulos })
  } catch (error: any) {
    console.error("[mostrador/articulos]", error)
    return NextResponse.json({ error: error?.message || "No se pudieron traer los artículos" }, { status: 500 })
  }
}
