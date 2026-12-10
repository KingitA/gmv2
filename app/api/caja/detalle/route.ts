import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { fecha } from "@/lib/formato"

/**
 * GET /api/caja/detalle?pago_id=… | ?kardex_id=…
 * Para el detalle de una línea de la Caja del día: a qué comprobantes se aplicó el cobro (o qué
 * pagó la orden de pago) y el historial (cargado, confirmado, visto por el banco). Solo lectura.
 */
export async function GET(req: NextRequest) {
  const auth = await requirePermiso("caja")
  if (auth.error) return auth.error
  try {
    const db = createAdminClient()
    const sp = new URL(req.url).searchParams
    const pagoId = sp.get("pago_id")
    const kardexId = sp.get("kardex_id")
    const historial: { at: string | null; texto: string }[] = []
    const aplicado: { texto: string; monto: number }[] = []
    const nombres = async (ids: (string | null | undefined)[]) => {
      const xs = [...new Set(ids.filter(Boolean) as string[])]
      const out = new Map<string, string>()
      if (!xs.length) return out
      const [u, p] = await Promise.all([
        db.from("usuarios").select("id, nombre").in("id", xs),
        db.from("profiles").select("id, nombre").in("id", xs),
      ])
      for (const x of u.data ?? []) out.set(x.id, x.nombre)
      for (const x of p.data ?? []) if (x.nombre) out.set(x.id, x.nombre)
      return out
    }

    if (pagoId) {
      const [{ data: pago }, { data: imps }, { data: vinc }, { data: ped }] = await Promise.all([
        db.from("pagos_clientes").select("id, monto, estado, created_at, creado_por, cobrador_tipo, fecha_confirmacion, verificado_por, verificado_at, numero_recibo, observaciones").eq("id", pagoId).maybeSingle(),
        db.from("imputaciones").select("monto_imputado, estado, created_at, comprobante:comprobantes_venta!imputaciones_comprobante_id_fkey(tipo_comprobante, numero_comprobante)").eq("pago_id", pagoId).neq("estado", "anulado"),
        db.from("banco_transferencias_vinculos").select("created_at, origen").eq("pago_id", pagoId).limit(1),
        db.from("pedidos").select("numero_pedido").eq("anticipo_pago_id", pagoId).limit(1),
      ])
      if (!pago) return NextResponse.json({ error: "No se encontró el cobro." }, { status: 404 })
      const n = await nombres([pago.creado_por, pago.verificado_por])
      for (const i of (imps ?? []) as any[]) {
        const c = i.comprobante
        aplicado.push({ texto: c ? `${c.tipo_comprobante ?? ""} ${c.numero_comprobante ?? ""}`.trim() : "Comprobante", monto: Number(i.monto_imputado) })
      }
      const usado = aplicado.reduce((s, x) => s + x.monto, 0)
      const resto = Number(pago.monto) - usado
      if (resto > 0.009) aplicado.push({ texto: ped?.[0] ? `Anticipo del pedido ${ped[0].numero_pedido} (espera la factura)` : "A cuenta (sin aplicar)", monto: resto })
      historial.push({ at: pago.created_at, texto: `Cargado${pago.creado_por && n.get(pago.creado_por) ? ` por ${n.get(pago.creado_por)}` : ""}${pago.cobrador_tipo ? ` (${pago.cobrador_tipo})` : ""}` })
      if (pago.estado === "confirmado" || pago.estado === "anulado") historial.push({ at: pago.fecha_confirmacion ?? null, texto: `Confirmado${pago.numero_recibo ? ` · recibo ${pago.numero_recibo}` : ""}` })
      if (vinc?.[0]) historial.push({ at: vinc[0].created_at, texto: "Lo vio el banco y quedó vinculado" })
      if (pago.verificado_at) historial.push({ at: pago.verificado_at, texto: `Controlado${pago.verificado_por && n.get(pago.verificado_por) ? ` por ${n.get(pago.verificado_por)}` : ""}` })
      if (pago.estado === "anulado") historial.push({ at: null, texto: "Anulado" })
      return NextResponse.json({ aplicado, historial, observaciones: pago.observaciones ?? null })
    }

    if (kardexId) {
      const { data: k } = await db.from("kardex_contable").select("id, created_at, cobrador_id, verificado, verificado_por, verificado_at, referencia_tipo, referencia_id, concepto").eq("id", kardexId).maybeSingle()
      if (!k) return NextResponse.json({ error: "No se encontró el movimiento." }, { status: 404 })
      const [{ data: mov }, opRes] = await Promise.all([
        db.from("banco_extractos_movimientos").select("fecha, estado_matching, descripcion").eq("kardex_id", kardexId).limit(1),
        k.referencia_tipo === "orden_pago" && k.referencia_id
          ? db.from("ordenes_pago_imputaciones").select("*, comprobantes_compra(tipo_comprobante, numero_comprobante), vencimientos(concepto, fecha_vencimiento)").eq("orden_pago_id", k.referencia_id)
          : Promise.resolve({ data: null as any[] | null }),
      ])
      for (const it of (opRes.data ?? []) as any[]) {
        const c = it.comprobantes_compra
        const v = it.vencimientos
        const texto = c ? `${c.tipo_comprobante ?? ""} ${c.numero_comprobante ?? ""}`.trim() : v ? `${v.concepto ?? "Vencimiento"} (vence ${fecha(v.fecha_vencimiento)})` : "Comprobante"
        aplicado.push({ texto, monto: Number(it.monto_imputado ?? it.monto ?? 0) })
      }
      const n = await nombres([k.cobrador_id, k.verificado_por])
      historial.push({ at: k.created_at, texto: `Cargado${k.cobrador_id && n.get(k.cobrador_id) ? ` por ${n.get(k.cobrador_id)}` : ""}` })
      if (mov?.[0]) historial.push({ at: null, texto: `El banco lo mostró el ${fecha(mov[0].fecha)}` })
      if (k.verificado) historial.push({ at: k.verificado_at, texto: `Confirmado${k.verificado_por && n.get(k.verificado_por) ? ` por ${n.get(k.verificado_por)}` : ""}` })
      return NextResponse.json({ aplicado, historial, observaciones: null })
    }
    return NextResponse.json({ aplicado, historial, observaciones: null })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
