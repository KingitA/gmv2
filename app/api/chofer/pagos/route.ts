import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { comoUtc } from "@/lib/viajes/cliente-viaje"
import { numeroVisible } from "@/lib/viajes/hoja-ruta"
import { fechaCorta } from "@/lib/formato"

// GET /api/chofer/pagos — los pagos que cobró ESTE chofer (en un viaje o fuera), con su detalle:
// cómo pagó, a qué se imputó y en qué está cada uno. App → Pagos (14/12/2026). Últimos 200.
export type SituacionPago = "en_mano" | "en_rendicion" | "confirmado" | "a_confirmar" | "rechazado"

export async function GET() {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from("pagos_clientes")
      .select(`id, cliente_id, viaje_id, monto, estado, observaciones, created_at, idempotency_key,
        clientes(nombre, razon_social, nombre_razon_social), viajes(nombre),
        pagos_detalle(tipo_pago, monto, banco, numero_cheque, fecha_cheque, color_cheque, numero_comprobante_pago),
        imputaciones(monto_imputado, estado, comprobantes_venta!imputaciones_comprobante_id_fkey(tipo_comprobante, punto_venta, numero_comprobante)),
        rendicion_items(rendiciones(estado))`)
      .eq("creado_por", auth.user.id)
      .eq("cobrador_tipo", "chofer")
      .neq("estado", "anulado")
      .order("created_at", { ascending: false })
      .limit(200)
    if (error) throw error

    const pagos = ((data || []) as any[]).map((p) => {
      const declarado = (p.rendicion_items || []).some((i: any) => i.rendiciones?.estado === "abierta")
      const situacion: SituacionPago =
        p.estado === "confirmado" ? "confirmado" : p.estado === "rechazado" ? "rechazado" : p.estado === "pendiente" ? "a_confirmar" : declarado ? "en_rendicion" : "en_mano"
      const imputaciones = (p.imputaciones || []).filter((i: any) => i.estado !== "anulado").map((i: any) => ({
        comprobante: i.comprobantes_venta ? `${i.comprobantes_venta.tipo_comprobante} ${numeroVisible(i.comprobantes_venta.punto_venta, i.comprobantes_venta.numero_comprobante)}` : "Comprobante",
        monto: Number(i.monto_imputado) || 0,
      }))
      return {
        id: p.id,
        cliente_id: p.cliente_id,
        cliente: p.clientes?.nombre_razon_social || p.clientes?.razon_social || p.clientes?.nombre || "Cliente",
        viaje_id: p.viaje_id,
        viaje: p.viajes?.nombre || "",
        fecha: comoUtc(p.created_at),
        monto: Number(p.monto) || 0,
        situacion,
        contado_10: String(p.observaciones || "").includes("[10% CONTADO]"),
        metodos: (p.pagos_detalle || []).map((d: any) => ({
          tipo: d.tipo_pago === "cheque" && d.color_cheque === "ECHEQ" ? "echeq" : d.tipo_pago,
          monto: Number(d.monto) || 0,
          detalle: d.tipo_pago === "cheque" ? [d.banco, d.numero_cheque, d.fecha_cheque ? `vto ${fechaCorta(d.fecha_cheque)}` : ""].filter(Boolean).join(" · ") : d.numero_comprobante_pago || "",
        })),
        imputaciones,
        a_cuenta: Math.round(Math.max(0, Number(p.monto) - imputaciones.reduce((s: number, i: any) => s + i.monto, 0)) * 100) / 100,
        idempotency_key: p.idempotency_key || null,
      }
    })
    return NextResponse.json({ pagos })
  } catch (error: any) {
    console.error("[chofer] Error en GET pagos:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
