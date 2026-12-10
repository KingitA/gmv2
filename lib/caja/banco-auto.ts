// ─── Caja del día: lo que ve el banco confirma lo cargado (dueño 10/12/2026) ──────────────────
// Después de cada lectura del banco (API, captura, extracto): un débito o crédito del banco que
// coincide con UNA línea cargada en el libro y todavía sin confirmar (pago a proveedor por
// transferencia, egreso desde el banco, movimiento entre cuentas) la confirma: mismo banco, mismo
// monto al centavo, el banco entre 1 día antes y 5 días después de la carga, y una sola coincidencia
// de cada lado. Los cobros de clientes los cruza la tanda 3 (lib/bancos/transferencias) y los cheques
// la tanda 4: acá no se tocan. Nunca lanza.

import type { SupabaseClient } from "@supabase/supabase-js"
import { CORTE_CAJA } from "@/lib/caja/confirmacion"
import { sumarDiasISO } from "@/lib/formato"

const TIPOS = ["PAGO_PROVEEDOR", "TRANSFERENCIA_INTERNA", "EGRESO_GENERAL"]
const cent = (n: unknown) => Math.round(Math.abs(Number(n ?? 0)) * 100)

export interface ResultadoBancoAuto { confirmados: number; errores: string[] }

export async function confirmarConBancoAuto(db: SupabaseClient, usuarioId: string | null = null): Promise<ResultadoBancoAuto> {
  const out: ResultadoBancoAuto = { confirmados: 0, errores: [] }
  try {
    const [{ data: movs, error: e1 }, { data: kar, error: e2 }] = await Promise.all([
      db.from("banco_extractos_movimientos")
        .select("id, cuenta_bancaria_id, fecha, monto, estado_matching, kardex_id, pago_id")
        .eq("estado_matching", "PENDIENTE").is("kardex_id", null).is("pago_id", null)
        .gte("fecha", sumarDiasISO(CORTE_CAJA, -1)).limit(2000),
      db.from("kardex_contable")
        .select("id, fecha, tipo_movimiento, monto, origen_tipo, origen_id, destino_tipo, destino_id")
        .eq("verificado", false).in("tipo_movimiento", TIPOS)
        .gte("fecha", `${CORTE_CAJA}T03:00:00Z`).limit(2000),
    ])
    if (e1 || e2) { out.errores.push((e1 ?? e2)!.message); return out }

    // Movimientos del libro del lado del banco: débito = sale del banco, crédito = entra al banco
    const lineas = (kar ?? []).flatMap((k: any) => {
      if (k.tipo_movimiento === "PAGO_PROVEEDOR" && k.origen_tipo === "PROVEEDOR") return [] // reversa de OP
      const xs: { kardex_id: string; cuenta: string; signo: 1 | -1; monto: number; fecha: string }[] = []
      if (k.origen_tipo === "BANCO" && k.origen_id) xs.push({ kardex_id: k.id, cuenta: k.origen_id, signo: -1, monto: cent(k.monto), fecha: String(k.fecha).slice(0, 10) })
      if (k.destino_tipo === "BANCO" && k.destino_id) xs.push({ kardex_id: k.id, cuenta: k.destino_id, signo: 1, monto: cent(k.monto), fecha: String(k.fecha).slice(0, 10) })
      return xs
    })
    const enVentana = (fechaBanco: string, fechaLibro: string) => fechaBanco >= sumarDiasISO(fechaLibro, -1) && fechaBanco <= sumarDiasISO(fechaLibro, 5)

    const usados = new Set<string>()
    for (const m of movs ?? []) {
      const signo = Number(m.monto) < 0 ? -1 : 1
      const monto = cent(m.monto)
      const cands = lineas.filter((l) => l.cuenta === m.cuenta_bancaria_id && l.signo === signo && l.monto === monto && enVentana(m.fecha, l.fecha) && !usados.has(l.kardex_id))
      if (cands.length !== 1) continue
      // Del otro lado también tiene que ser única: otro movimiento del banco igual → no se adivina
      const gemelos = (movs ?? []).filter((x: any) => x.id !== m.id && x.cuenta_bancaria_id === m.cuenta_bancaria_id && cent(x.monto) === monto && (Number(x.monto) < 0 ? -1 : 1) === signo && enVentana(x.fecha, cands[0].fecha))
      if (gemelos.length) continue
      const k = cands[0]
      const { error: eu } = await db.from("banco_extractos_movimientos")
        .update({ kardex_id: k.kardex_id, estado_matching: "SUGERIDO" })
        .eq("id", m.id).eq("estado_matching", "PENDIENTE").is("kardex_id", null)
      if (eu) { out.errores.push(eu.message); continue }
      const { error: ec } = await db.rpc("extracto_conciliar", { p_mov_id: m.id, p_usuario_id: usuarioId })
      if (ec) { out.errores.push(ec.message); continue }
      usados.add(k.kardex_id)
      out.confirmados++
    }
  } catch (e) {
    out.errores.push(e instanceof Error ? e.message : String(e))
  }
  if (out.errores.length) console.warn("[caja] confirmar con el banco:", out.errores.slice(0, 3))
  return out
}
