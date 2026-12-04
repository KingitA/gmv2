import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { armarResumen, carteraAFecha, FaltaMigracionInversiones } from "@/lib/inversiones/servidor"

/**
 * GET /api/finanzas/inversiones — tablero del módulo de inversiones (solo lectura).
 *   ?periodo=ultimos_12_meses | mes_actual | … | inicio   (o ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD)
 *   ?fecha=AAAA-MM-DD            → cartera a esa fecha (Historial)
 *   ?fecha=…&comparar=AAAA-MM-DD → dos carteras para comparar
 *   ?tarjeta=1                   → solo lo de la tarjeta del panel de Finanzas
 */
export async function GET(request: NextRequest) {
  const auth = await requirePermiso("inversiones")
  if (auth.error) return auth.error
  const sp = request.nextUrl.searchParams
  const db = createAdminClient()
  try {
    const fecha = sp.get("fecha")
    if (fecha) {
      const a = await carteraAFecha(db, fecha)
      const comparar = sp.get("comparar")
      return NextResponse.json(comparar ? { a, b: await carteraAFecha(db, comparar) } : { a })
    }
    const r = await armarResumen(db, { periodo: sp.get("periodo"), desde: sp.get("desde"), hasta: sp.get("hasta") })
    if (sp.get("tarjeta")) return NextResponse.json({ totales: r.totales, alertas: r.alertas.length, pendientes: r.pendientes.length, cuentas: r.cuentas.filter((c) => !c.archivada).map((c) => ({ nombre: c.nombre, total_ars: c.total_ars, desactualizada: c.desactualizada, contado_en_bancos: c.contado_en_bancos })) })
    return NextResponse.json(r)
  } catch (e: any) {
    if (e instanceof FaltaMigracionInversiones) return NextResponse.json({ error: e.message, falta_migracion: true }, { status: 503 })
    console.error("[inversiones] GET", e)
    return NextResponse.json({ error: e.message ?? "Error" }, { status: 500 })
  }
}
