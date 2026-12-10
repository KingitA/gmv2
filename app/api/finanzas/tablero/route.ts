import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { conNombreCobrador } from "@/lib/finanzas/nombres-cobradores"
import { hoyISO, sumarDiasISO } from "@/lib/formato"

/**
 * GET /api/finanzas/tablero — todos los KPIs de tesorería en una llamada.
 * Solo SELECT sobre las vistas de la migración 20260725_h1.
 */
export async function GET(req: Request) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()

    const [posicion, cheques, verificacion, rendiciones, calle, cierres, costos, proyeccion, aging] =
      await Promise.all([
        supabase.from("v_posicion_tesoreria").select("*"),
        supabase.from("v_cheques_vencimientos").select("*"),
        supabase.from("v_verificacion_pendiente").select("*").single(),
        supabase.from("v_rendicion_diferencias").select("*"),
        supabase.from("v_dias_calle").select("*"),
        supabase.from("v_cierres_resumen").select("*"),
        supabase.from("v_costo_cheques").select("*").limit(6),
        proyeccionHasta(supabase, new URL(req.url).searchParams.get("hasta")),
        supabase.from("v_aging_clientes").select("corriente, dias_30_59, dias_60_89, mas_90, saldo_total"),
      ])

    const err = [posicion, cheques, rendiciones, calle, cierres, costos, proyeccion, aging].find((r) => r.error)
    if (err?.error) throw err.error

    // Aging agregado (la vista es por cliente)
    const agingTotal = (aging.data || []).reduce(
      (acc, r: any) => ({
        corriente: acc.corriente + Number(r.corriente || 0),
        dias_30_59: acc.dias_30_59 + Number(r.dias_30_59 || 0),
        dias_60_89: acc.dias_60_89 + Number(r.dias_60_89 || 0),
        mas_90: acc.mas_90 + Number(r.mas_90 || 0),
        saldo_total: acc.saldo_total + Number(r.saldo_total || 0),
      }),
      { corriente: 0, dias_30_59: 0, dias_60_89: 0, mas_90: 0, saldo_total: 0 }
    )

    return NextResponse.json({
      posicion: await sinCarterasDeInversion(supabase, (posicion.data || []) as any[]),
      cheques: cheques.data || [],
      verificacion: verificacion.data || null,
      // #40: los choferes son usuarios, no vendedores: la vista mostraba un pedazo del id
      rendiciones: await conNombreCobrador(supabase, (rendiciones.data || []) as any[]),
      dias_calle: await conNombreCobrador(supabase, (calle.data || []) as any[]),
      cierres: cierres.data || [],
      costo_cheques: costos.data || [],
      proyeccion: proyeccion.data || [],
      aging: agingTotal,
    })
  } catch (error: any) {
    console.error("[finanzas/tablero] error:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

/** Las carteras del módulo de inversiones se valúan en Finanzas → Inversiones, no por su saldo de kardex. */
async function sinCarterasDeInversion(supabase: any, filas: any[]): Promise<any[]> {
  const { data } = await supabase.from("cuentas_inversion").select("*")
  const carteras = new Set(((data ?? []) as any[]).filter((c) => c.es_cartera).map((c) => c.id))
  return carteras.size ? filas.filter((f) => !(f.cuenta_tipo === "INVERSION" && carteras.has(f.cuenta_id))) : filas
}

/**
 * Proyección por semana (lunes a domingo) desde la semana actual hasta la fecha de análisis
 * (?hasta=AAAA-MM-DD; por defecto 12 semanas). Misma cuenta que la vista v_proyeccion_caja:
 * cheques de terceros en cartera a cobrar, vencimientos pendientes y cheques propios a debitar.
 */
async function proyeccionHasta(supabase: any, hastaParam: string | null): Promise<{ data: any[]; error: any }> {
  const hoy = hoyISO()
  const dow = new Date(`${hoy}T12:00:00Z`).getUTCDay() // 0 = domingo
  const lunes = sumarDiasISO(hoy, -((dow + 6) % 7))
  let hasta = /^\d{4}-\d{2}-\d{2}$/.test(hastaParam ?? "") ? hastaParam! : sumarDiasISO(lunes, 83)
  if (hasta < lunes) hasta = sumarDiasISO(lunes, 6)
  if (hasta > sumarDiasISO(lunes, 7 * 104)) hasta = sumarDiasISO(lunes, 7 * 104) // hasta 2 años
  const fin = sumarDiasISO(hasta, 1)
  const [ct, vv, cp] = await Promise.all([
    supabase.from("cheques").select("monto, fecha_vencimiento").eq("tipo", "TERCERO").eq("estado", "EN_CARTERA").gte("fecha_vencimiento", lunes).lt("fecha_vencimiento", fin).limit(10000),
    supabase.from("vencimientos").select("monto, fecha_vencimiento").eq("estado", "pendiente").gte("fecha_vencimiento", lunes).lt("fecha_vencimiento", fin).limit(10000),
    supabase.from("cheques").select("monto, fecha_vencimiento").eq("tipo", "PROPIO").eq("estado", "ENTREGADO_A_PROVEEDOR").is("fecha_debito", null).gte("fecha_vencimiento", lunes).lt("fecha_vencimiento", fin).limit(10000),
  ])
  const error = ct.error || vv.error || cp.error
  if (error) return { data: [], error }
  const semanas: { semana: string; cheques_a_cobrar: number; pagos_comprometidos: number; cheques_propios_a_debitar: number }[] = []
  for (let s = lunes; s <= hasta; s = sumarDiasISO(s, 7)) semanas.push({ semana: s, cheques_a_cobrar: 0, pagos_comprometidos: 0, cheques_propios_a_debitar: 0 })
  const idx = (f: string) => Math.floor((Date.parse(`${String(f).slice(0, 10)}T12:00:00Z`) - Date.parse(`${lunes}T12:00:00Z`)) / (7 * 86400000))
  const sumar = (rows: any[], k: "cheques_a_cobrar" | "pagos_comprometidos" | "cheques_propios_a_debitar") => {
    for (const r of rows ?? []) { const i = idx(r.fecha_vencimiento); if (semanas[i]) semanas[i][k] += Number(r.monto ?? 0) }
  }
  sumar(ct.data, "cheques_a_cobrar"); sumar(vv.data, "pagos_comprometidos"); sumar(cp.data, "cheques_propios_a_debitar")
  return { data: semanas, error: null }
}
