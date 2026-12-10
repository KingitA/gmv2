// ─── Saldar cuota automático (dueño 10/12/2026) ──────────────────────────────────────────────
// Después de cada lectura del banco (API, captura, extracto): un débito que nadie cargó y que es
// del MISMO monto (al centavo) que un vencimiento pendiente sin proveedor (débitos automáticos,
// servicios, seguros, VEP de ARCA…) salda ese vencimiento solo: egreso en el libro con la categoría
// del vencimiento, vencimiento pagado y movimiento conciliado (RPC extracto_saldar_vencimiento).
// Condiciones: el débito entre 10 días antes y 7 después del vencimiento, y una sola coincidencia de
// cada lado (si hay dos cuotas iguales o dos débitos iguales, no se toca: queda para hacerlo a mano).
// Los vencimientos de proveedores van por orden de pago y acá no se tocan. Nunca lanza.

import type { SupabaseClient } from "@supabase/supabase-js"
import { CORTE_CAJA } from "@/lib/caja/confirmacion"
import { egresoDeCategoria } from "@/lib/finanzas/categorias-gasto"
import { sumarDiasISO } from "@/lib/formato"

const cent = (n: unknown) => Math.round(Math.abs(Number(n ?? 0)) * 100)

export interface ResultadoSaldarAuto { saldados: number; errores: string[] }

export async function saldarCuotasAuto(db: SupabaseClient, usuarioId: string | null = null): Promise<ResultadoSaldarAuto> {
  const out: ResultadoSaldarAuto = { saldados: 0, errores: [] }
  try {
    const desde = sumarDiasISO(CORTE_CAJA, -1)
    const [{ data: movs, error: e1 }, { data: vencs, error: e2 }] = await Promise.all([
      db.from("banco_extractos_movimientos")
        .select("id, fecha, monto, estado_matching, kardex_id, pago_id")
        .in("estado_matching", ["PENDIENTE", "SUGERIDO"]).is("kardex_id", null).is("pago_id", null)
        .lt("monto", 0).gte("fecha", desde).limit(2000),
      db.from("vencimientos")
        .select("id, tipo, monto, fecha_vencimiento, proveedor_id, es_estimado, estado")
        .eq("estado", "pendiente").is("proveedor_id", null)
        .gte("fecha_vencimiento", sumarDiasISO(desde, -7)).limit(2000),
    ])
    if (e1 || e2) { out.errores.push((e1 || e2)!.message); return out }
    const vs = (vencs ?? []).filter((v: any) => !v.es_estimado && cent(v.monto) > 0)
    if (!vs.length || !(movs ?? []).length) return out

    const candidatos = (m: any) => vs.filter((v: any) =>
      cent(v.monto) === cent(m.monto) &&
      String(m.fecha) >= sumarDiasISO(String(v.fecha_vencimiento), -10) &&
      String(m.fecha) <= sumarDiasISO(String(v.fecha_vencimiento), 7))

    const usados = new Set<string>()
    for (const m of movs ?? []) {
      const cs = candidatos(m)
      if (cs.length !== 1) continue
      const v = cs[0]
      // Del otro lado también tiene que ser único: un solo débito para ese vencimiento
      const rivales = (movs ?? []).filter((x: any) => candidatos(x).some((c: any) => c.id === v.id))
      if (rivales.length !== 1 || usados.has(v.id)) continue
      usados.add(v.id)
      const { data, error } = await db.rpc("extracto_saldar_vencimiento", {
        p_mov_id: m.id,
        p_vencimiento_id: v.id,
        p_categoria: egresoDeCategoria(v.tipo),
        p_usuario_id: usuarioId,
      })
      if (error) out.errores.push(`${m.id}: ${error.message}`)
      else {
        out.saldados++
        // Lo vio el banco: la línea del libro nace confirmada
        const kid = (data as any)?.kardex_id
        if (kid) await db.from("kardex_contable").update({ verificado: true, verificado_por: usuarioId, verificado_at: new Date().toISOString() }).eq("id", kid)
      }
    }
  } catch (e: any) {
    out.errores.push(e?.message ?? String(e))
  }
  return out
}
