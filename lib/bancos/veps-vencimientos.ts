// ─── VEP de ARCA como vencimientos (dueño 10/12/2026) ────────────────────────────────────────
// Los VEP que se generan en ARCA (los informa Credicoop) entran al calendario de vencimientos como
// "Impuestos" y se pagan desde el Panel: "Pagar con Credicoop" manda el pago a firmar (token) y en la
// Caja del día queda "Pendiente de firma". Cuando el débito aparece en el banco, el saldar cuota
// automático (lib/caja/saldar-auto) marca el vencimiento pagado con el monto real.
// Marca del vencimiento: referencia_tipo = "vep" y observaciones = "VEP <número>".

import type { SupabaseClient } from "@supabase/supabase-js"
import { hoyISO } from "@/lib/formato"
import { cuentasCredicoopDelSistema, enviarPagoVep, ErrorOperacion, vepsPendientes } from "@/lib/bancos/operaciones"

export const marcaVep = (numero: string) => `VEP ${numero}`
export const numeroDeVep = (obs: string | null | undefined) => String(obs ?? "").match(/VEP\s+(\d+)/)?.[1] ?? null

export interface ResultadoTraerVeps { nuevos: number; actualizados: number; total: number }

/** Trae los VEP pendientes del banco y crea (o actualiza el monto de) su vencimiento. */
export async function traerVepsAVencimientos(db: SupabaseClient, originante: string | null, usuarioId: string | null): Promise<ResultadoTraerVeps> {
  const veps = await vepsPendientes(db, originante)
  const out: ResultadoTraerVeps = { nuevos: 0, actualizados: 0, total: veps.length }
  if (!veps.length) return out
  const { data: existentes } = await db.from("vencimientos").select("id, observaciones, monto, estado").eq("referencia_tipo", "vep")
  for (const v of veps) {
    if (!(Number(v.monto) > 0)) continue
    const ya = (existentes ?? []).find((e: any) => numeroDeVep(e.observaciones) === v.numeroVep)
    if (ya) {
      if (ya.estado === "pendiente" && Math.abs(Number(ya.monto) - Number(v.monto)) > 0.005) {
        await db.from("vencimientos").update({ monto: v.monto, actualizado_por: usuarioId }).eq("id", ya.id)
        out.actualizados++
      }
      continue
    }
    const que = [v.descripcion || v.concepto, v.periodoFiscal ? `(${v.periodoFiscal})` : ""].filter(Boolean).join(" ").trim()
    const { error } = await db.from("vencimientos").insert({
      tipo: "impuestos",
      concepto: `VEP ${v.numeroVep}${que ? ` · ${que}` : ""}`,
      monto: v.monto,
      moneda: "ARS",
      fecha_vencimiento: v.vence || hoyISO(),
      referencia_tipo: "vep",
      observaciones: marcaVep(v.numeroVep),
      forma_pago: "transferencia",
      dias_alerta: 3,
      estado: "pendiente",
      creado_por: usuarioId,
      actualizado_por: usuarioId,
    })
    if (!error) out.nuevos++
  }
  return out
}

/** Manda a firmar en Credicoop el pago del VEP de ese vencimiento. */
export async function pagarVencimientoVep(db: SupabaseClient, vencimientoId: string, usuarioId: string | null) {
  const { data: v, error } = await db.from("vencimientos").select("id, monto, estado, observaciones, referencia_tipo").eq("id", vencimientoId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!v || v.referencia_tipo !== "vep") throw new ErrorOperacion("Ese vencimiento no es un VEP.")
  if (v.estado !== "pendiente") throw new ErrorOperacion("Ese VEP ya no está pendiente.")
  const numero = numeroDeVep(v.observaciones)
  if (!numero) throw new ErrorOperacion("No se encuentra el número del VEP.")
  const cuentas = await cuentasCredicoopDelSistema(db)
  if (!cuentas.length) throw new ErrorOperacion("No hay una cuenta de Credicoop habilitada para operar.")
  return enviarPagoVep(db, { numeroVep: numero, cuentaBancariaId: cuentas[0].id, montoVisto: Number(v.monto), vencimientoId: v.id }, usuarioId)
}
