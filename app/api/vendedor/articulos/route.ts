import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireVendedor } from "@/lib/vendedor/session"
import { articulosDeVista } from "@/lib/vendedor/catalogo-servidor"

// GET /api/vendedor/articulos?vista=habituales|ofertas|novedades|categoria|buscar&cliente=&q=&categoria=&subcategoria=
// - habituales: artículos más pedidos por el cliente (derivado de pedidos_detalle)
// - ofertas: artículos activos con descuento_propio > 0 (filtros opcionales categoria/subcategoria)
// - novedades: últimos artículos cargados al sistema (filtros opcionales categoria/subcategoria)
// - categoria: catálogo completo de una categoría (requiere categoria, subcategoria opcional)
// - buscar: motor híbrido (trigram + vector) sobre el catálogo completo
export async function GET(request: Request) {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    const supabase = await createClient()
    const { searchParams } = new URL(request.url)
    const vista = searchParams.get("vista") || "buscar"
    const clienteId = searchParams.get("cliente")
    const q = searchParams.get("q")?.trim() || ""
    const categoriaId = searchParams.get("categoria") || ""
    const subcategoriaId = searchParams.get("subcategoria") || ""

    if (vista === "habituales") {
      if (!clienteId) return NextResponse.json({ error: "Se requiere cliente." }, { status: 400 })

      const { data: cliente } = await supabase
        .from("clientes")
        .select("id")
        .eq("id", clienteId)
        .overlaps("vendedores_ids", session.vendedorIds)
        .maybeSingle()
      if (!cliente) return NextResponse.json({ error: "Cliente no asignado a vos." }, { status: 404 })

      return NextResponse.json({ articulos: await articulosDeVista(supabase, "habituales", { clienteId }) })
    }

    const proveedorId = searchParams.get("proveedor") || ""
    if (vista === "proveedor" && !proveedorId) return NextResponse.json({ error: "Se requiere proveedor." }, { status: 400 })
    if (vista === "categoria" && !categoriaId) return NextResponse.json({ error: "Se requiere categoría." }, { status: 400 })
    const conocida = vista === "ofertas" || vista === "novedades" || vista === "proveedor" || vista === "categoria" ? vista : "buscar"
    return NextResponse.json({ articulos: await articulosDeVista(supabase, conocida, { q, proveedorId, categoriaId, subcategoriaId }) })
  } catch (error: any) {
    console.error("[vendedor] Error en GET /api/vendedor/articulos:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
