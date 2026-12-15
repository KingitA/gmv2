import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireVendedor } from "@/lib/vendedor/session"
import { cargarComprados } from "@/lib/vendedor/comprados"
import { contextoDevolucion } from "@/lib/cobranzas/origen-devolucion"
import { localMatch } from "@/lib/search/local-match"

// GET /api/vendedor/cliente/[id]/comprados?q=
// Artículos que el cliente COMPRÓ (facturados en comprobantes_venta), con el
// último precio al que se LE FACTURÓ y el comprobante de origen — es la base
// de la pantalla de devoluciones: se devuelve lo que se vendió, al precio
// facturado, y la NC después se asocia a ese comprobante.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    const supabase = await createClient()
    const { id } = await params
    const q = new URL(request.url).searchParams.get("q")?.trim() || ""

    const { data: cliente } = await supabase
      .from("clientes")
      .select("id")
      .eq("id", id)
      .overlaps("vendedores_ids", session.vendedorIds)
      .maybeSingle()
    if (!cliente) {
      return NextResponse.json({ error: "Cliente inexistente o no asignado a vos." }, { status: 404 })
    }

    // contexto: alícuota IIBB vigente y comprobantes más recientes (lo que no está en ninguno)
    let [comprados, contexto] = await Promise.all([cargarComprados(supabase, id), contextoDevolucion(supabase, id)])
    if (!comprados.length) return NextResponse.json({ comprados: [], contexto })

    if (q) {
      comprados = comprados.filter((c: any) =>
        localMatch(q, c.descripcion, c.sku, Array.isArray(c.ean13) ? c.ean13 : String(c.ean13 || ""))
      )
    }

    comprados.sort((a: any, b: any) => (b.ultima_fecha || "").localeCompare(a.ultima_fecha || ""))
    return NextResponse.json({ comprados: comprados.slice(0, 100), contexto })
  } catch (error: any) {
    console.error("[vendedor] Error en GET /api/vendedor/cliente/[id]/comprados:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
