import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { fechaISO, hoyISO } from "@/lib/formato"
import { hashDeContenido, urlArchivo, vistaPrevia } from "@/lib/inversiones/importacion"
import {
  acreditarTransferencia, actualizarPrecio, anularImportacion, aplicar, clasificarMovimiento, confirmarImportacion, creditosCandidatos,
  ErrorInversiones, fichaActivo, registrarOperacion, retirarABanco, type ItemRevisado,
} from "@/lib/inversiones/servidor"
import { errorJson } from "@/lib/inversiones/respuesta"

/**
 * POST /api/finanzas/inversiones/acciones — TODAS las escrituras del módulo, por { accion, ... }.
 * Cada una valida acá, calcula con el motor y escribe por inv_aplicar (una transacción).
 * La IA nunca llega acá: lo que se confirma lo revisó una persona con permiso "inversiones".
 */
export async function POST(request: NextRequest) {
  const auth = await requirePermiso("inversiones")
  if (auth.error) return auth.error
  const u = auth.user.id
  const db = createAdminClient()
  try {
    const b = await request.json()
    const num = (v: unknown) => (v == null || v === "" ? null : Number(v))
    switch (b.accion) {
      case "confirmar_importacion": {
        const items = (b.items as ItemRevisado[]).map((i) => ({ ...i, ticker: String(i.ticker).trim().toUpperCase(), cantidad: Number(i.cantidad), importe_ars: Number(i.importe_ars), factor: Number(i.factor) || 1, precio: num(i.precio), costo_informado: num(i.costo_informado) }))
        if (!items.length) throw new ErrorInversiones("No hay activos para aplicar")
        if (items.some((i) => !i.ticker || !Number.isFinite(i.cantidad) || !Number.isFinite(i.importe_ars))) throw new ErrorInversiones("Hay renglones sin ticker, cantidad o importe")
        if (new Set(items.map((i) => i.ticker)).size !== items.length) throw new ErrorInversiones("Hay tickers repetidos")
        if (!["completa", "parcial"].includes(b.alcance)) throw new ErrorInversiones("Indicá si es la cartera completa o una parte")
        const fecha = b.fecha_valuacion || new Date().toISOString()
        if (fechaISO(fecha) > hoyISO()) throw new ErrorInversiones("La fecha de valuación no puede ser futura")
        return NextResponse.json(await confirmarImportacion(db, {
          importacionId: b.importacion_id, usuarioId: u, items, alcance: b.alcance, fechaValuacion: fecha, tipoCambio: num(b.tipo_cambio),
          totalInformado: num(b.total_informado), version: Number(b.version), hashContenido: hashDeContenido(items, fecha),
        }))
      }
      case "descartar_importacion": {
        const { error } = await db.from("inv_importaciones").update({ estado: "descartada", descartado_por: u, descartado_at: new Date().toISOString() }).eq("id", b.id).eq("estado", "leida")
        if (error) throw new Error(error.message)
        return NextResponse.json({ ok: true })
      }
      case "vista_previa": return NextResponse.json(await vistaPrevia(db, b.id))
      case "anular_importacion": return NextResponse.json(await anularImportacion(db, b.id, b.motivo, u))
      case "archivo": return NextResponse.json({ url: await urlArchivo(db, b.path) })

      case "operacion": {
        if (!b.cuenta_id || !b.tipo || !b.fecha) throw new ErrorInversiones("Faltan cuenta, tipo o fecha")
        if (b.fecha > hoyISO()) throw new ErrorInversiones("La fecha no puede ser futura")
        return NextResponse.json(await registrarOperacion(db, {
          cuenta_id: b.cuenta_id, instrumento_id: b.instrumento_id || null, tipo: b.tipo, fecha: b.fecha, cantidad: Number(b.cantidad) || 0,
          precio: num(b.precio), importe: num(b.importe), moneda: b.moneda === "USD" ? "USD" : "ARS", factor: Number(b.factor) || 1, gastos: Number(b.gastos) || 0,
          tipo_cambio: num(b.tipo_cambio), fondos: b.fondos ?? "desconocido", origen_fondos: b.origen_fondos || null, observaciones: b.observaciones || null,
          comprobante_path: b.comprobante_path || null, idem_key: String(b.idem_key || crypto.randomUUID()), version: Number(b.version),
        }, u))
      }
      case "precio": return NextResponse.json(await actualizarPrecio(db, {
        cuenta_id: b.cuenta_id, instrumento_id: b.instrumento_id, precio: Number(b.precio), moneda: b.moneda === "USD" ? "USD" : "ARS", factor: Number(b.factor) || 1,
        tipo_cambio: num(b.tipo_cambio), at: b.at || new Date().toISOString(), fuente: b.fuente === "otra_cuenta" ? "captura (otra cuenta)" : "manual",
      }, u))
      case "clasificar": return NextResponse.json(await clasificarMovimiento(db, { id: b.id, tipo: b.tipo, precio: num(b.precio), importe: num(b.importe), gastos: Number(b.gastos) || 0, fecha: b.fecha || null, tipo_cambio: num(b.tipo_cambio), observaciones: b.observaciones || null }, u))
      case "anular_movimiento": {
        if (!b.motivo?.trim()) throw new ErrorInversiones("Escribí el motivo")
        const { data: m } = await db.from("inv_movimientos").select("id, tipo, estado, importacion_id").eq("id", b.id).maybeSingle()
        if (!m) throw new ErrorInversiones("No existe ese movimiento")
        if (m.importacion_id) throw new ErrorInversiones("Es de una importación: anulá la importación entera (Historial) para que la cartera vuelva a como estaba.")
        if (m.tipo !== "RENDIMIENTO" && m.tipo !== "INTERES" && m.tipo !== "DIVIDENDO" && m.tipo !== "GASTO" && m.tipo !== "COMISION")
          throw new ErrorInversiones("Una operación que cambió la tenencia se corrige con la operación contraria (queda el historial).")
        return NextResponse.json(await aplicar(db, { usuario_id: u, movimientos_cambios: [{ id: b.id, estado: "anulado", anulado_motivo: b.motivo }] }))
      }
      case "retirar": return NextResponse.json(await retirarABanco(db, { cuenta_id: b.cuenta_id, cuenta_bancaria_id: b.cuenta_bancaria_id, monto: Number(b.monto), fecha: b.fecha || hoyISO(), observaciones: b.observaciones || null, idem_key: String(b.idem_key || crypto.randomUUID()), descontar_liquidez: !!b.descontar_liquidez }, u))
      case "creditos_candidatos": return NextResponse.json({ creditos: await creditosCandidatos(db, b.id) })
      case "acreditar": return NextResponse.json(await acreditarTransferencia(db, { id: b.id, banco_movimiento_id: b.banco_movimiento_id || null }, u))
      case "anular_transferencia": {
        if (!b.motivo?.trim()) throw new ErrorInversiones("Escribí el motivo")
        return NextResponse.json(await aplicar(db, { usuario_id: u, transferencias_cambios: [{ id: b.id, estado: "anulada", motivo: b.motivo }] }))
      }
      case "activo": return NextResponse.json(await fichaActivo(db, b.id))

      // ── Configuración (catálogo y cuentas: tablas con auditoría por trigger) ──
      case "guardar_cuenta": {
        const campos = pick(b.cuenta, ["nombre", "titular", "custodio", "propietario_economico", "es_propia", "metodo_actualizacion", "descripcion", "responsable_id", "cuenta_bancaria_id", "orden"])
        if (b.cuenta.id) {
          const { error } = await db.from("cuentas_inversion").update({ ...campos, updated_at: new Date().toISOString() }).eq("id", b.cuenta.id).eq("es_cartera", true)
          if (error) throw new Error(error.message)
        } else {
          if (!campos.nombre) throw new ErrorInversiones("Falta el nombre")
          const { error } = await db.from("cuentas_inversion").insert({ ...campos, tipo_instrumento: "CARTERA", es_cartera: true })
          if (error) throw new ErrorInversiones(/duplicate/.test(error.message) ? "Ya hay una cuenta con ese nombre" : error.message)
        }
        return NextResponse.json({ ok: true })
      }
      case "archivar_cuenta": {
        const { error } = await db.from("cuentas_inversion").update(b.archivar ? { archivada_at: new Date().toISOString(), archivada_por: u } : { archivada_at: null, archivada_por: null }).eq("id", b.id).eq("es_cartera", true)
        if (error) throw new Error(error.message)
        return NextResponse.json({ ok: true })
      }
      case "guardar_instrumento": {
        const campos = pick(b.instrumento, ["ticker", "nombre", "tipo", "ajuste", "emisor", "sector", "pais", "moneda_denominacion", "moneda_cotizacion", "factor_cotizacion", "isin", "vencimiento", "tasa_cupon", "plazo_liquidez_dias", "restriccion_liquidez"])
        for (const k of ["ajuste", "emisor", "sector", "isin", "vencimiento", "restriccion_liquidez"]) if (campos[k] === "") campos[k] = null
        for (const k of ["tasa_cupon", "plazo_liquidez_dias"]) if (campos[k] === "" || campos[k] == null) campos[k] = null; else campos[k] = Number(campos[k])
        if (campos.ticker) campos.ticker = String(campos.ticker).trim().toUpperCase()
        const q = b.instrumento.id
          ? db.from("inv_instrumentos").update({ ...campos, updated_at: new Date().toISOString() }).eq("id", b.instrumento.id)
          : db.from("inv_instrumentos").insert({ ...campos, creado_por: u })
        const { data, error } = await q.select("id").single()
        if (error) throw new ErrorInversiones(/duplicate|inv_instrumentos_ticker_uq/.test(error.message) ? "Ya existe ese ticker en el catálogo" : error.message)
        return NextResponse.json({ ok: true, id: (data as any)?.id })
      }
      case "guardar_flujo": {
        const { error } = await db.from("inv_flujos").upsert({ instrumento_id: b.instrumento_id, fecha: b.fecha, tipo: b.tipo, monto_por_vn: num(b.monto_por_vn), moneda: b.moneda || "ARS", fuente: b.fuente || "manual", notas: b.notas || null, creado_por: u }, { onConflict: "instrumento_id,fecha,tipo" })
        if (error) throw new Error(error.message)
        return NextResponse.json({ ok: true })
      }
      case "guardar_umbral": {
        const { error } = await db.from("inv_alertas_config").update({ valor: Number(b.valor), activa: !!b.activa, updated_por: u, updated_at: new Date().toISOString() }).eq("clave", b.clave)
        if (error) throw new Error(error.message)
        return NextResponse.json({ ok: true })
      }
      case "tipo_cambio": {
        const { error } = await db.from("inv_tipos_cambio").insert({ fecha: b.fecha || hoyISO(), tipo: b.tipo || "MEP", valor: Number(b.valor), fuente: "manual" })
        if (error) throw new ErrorInversiones(/duplicate/.test(error.message) ? "Ya hay un tipo de cambio manual de ese tipo para esa fecha" : error.message)
        return NextResponse.json({ ok: true })
      }
      default:
        return NextResponse.json({ error: "Acción desconocida" }, { status: 400 })
    }
  } catch (e) {
    return errorJson(e)
  }
}

function pick(o: Record<string, unknown> | undefined, claves: string[]): Record<string, any> {
  const out: Record<string, any> = {}
  for (const k of claves) if (o && k in o) out[k] = o[k]
  return out
}
