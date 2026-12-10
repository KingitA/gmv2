/**
 * MercadoPago por el reporte de "Dinero disponible" (release report). SOLO SERVIDOR.
 *
 * La API de pagos solo da lo que entra; el reporte trae TODO lo que mueve la plata disponible:
 * cobros, pagos y transferencias que salen (payout), rendimientos (asset_management), impuestos,
 * y el saldo inicial y final del período. MP lo arma en segundo plano (≈ 20-30 minutos), así que
 * la lectura periódica hace dos cosas cada vez:
 *   1. importa el último reporte ya listo (lo repetido no vuelve a entrar), y
 *   2. pide uno nuevo de los últimos días, que estará listo para la vuelta siguiente.
 */
import type { Lectura, FilaLeida } from "@/lib/bancos/lectura/tipos"

const API = "https://api.mercadopago.com"

async function mp(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, cache: "no-store" })
  return r
}

/** Pide a MP que arme el reporte desde el día `desde` (ISO, día argentino) hasta ahora. */
export async function pedirReporteMP(token: string, desde: string): Promise<{ ok: boolean; status: number; id?: number }> {
  const r = await mp("/v1/account/release_report", token, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ begin_date: `${desde}T03:00:00Z`, end_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") }),
  })
  const j = await r.json().catch(() => null)
  return { ok: r.ok, status: r.status, id: j?.id }
}

interface ReporteListado { file_name: string; begin_date: string; end_date: string; date_created: string; status?: string }

/** El reporte listo más nuevo (por fecha de creación), o null. */
export async function ultimoReporteMP(token: string): Promise<ReporteListado | null> {
  const r = await mp("/v1/account/release_report/list", token)
  if (!r.ok) throw new Error(`MercadoPago: no se pudo listar los reportes (HTTP ${r.status})`)
  const lista = ((await r.json()) ?? []) as ReporteListado[]
  const listos = lista.filter((x) => x.file_name && /\.csv$/i.test(x.file_name))
  listos.sort((a, b) => Date.parse(b.date_created) - Date.parse(a.date_created))
  return listos[0] ?? null
}

export async function bajarReporteMP(token: string, archivo: string): Promise<string> {
  const r = await mp(`/v1/account/release_report/${encodeURIComponent(archivo)}`, token)
  if (!r.ok) throw new Error(`MercadoPago: no se pudo bajar el reporte (HTTP ${r.status})`)
  return r.text()
}

/** Separa una línea del CSV de MP (";" y comillas dobles). */
function campos(linea: string, sep: string): string[] {
  const out: string[] = []
  let cur = "", q = false
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i]
    if (q) {
      if (c === '"' && linea[i + 1] === '"') { cur += '"'; i++ } else if (c === '"') q = false
      else cur += c
    } else if (c === '"') q = true
    else if (c === sep) { out.push(cur); cur = "" }
    else cur += c
  }
  out.push(cur)
  return out
}

const NOMBRE: Record<string, (credito: boolean) => string> = {
  payment: (c) => (c ? "Cobro" : "Pago"),
  payout: () => "Transferencia / retiro",
  asset_management: (c) => (c ? "Rendimientos" : "Rendimientos (débito)"),
  refund: () => "Devolución",
  chargeback: () => "Contracargo",
  fee: () => "Comisión",
  tax: () => "Impuesto",
}

const centavos = (n: number) => Math.round(n * 100)

/**
 * Convierte el CSV en una Lectura (mismo circuito que el Excel de "Dinero disponible").
 * Las reservas (reserve_for_payout / reserve_for_payment) vienen de a pares que se anulan:
 * se saltean. El saldo de cada renglón se calcula desde el saldo inicial del reporte, y al
 * final tiene que dar el total que informa MP.
 */
export function leerReporteMP(csv: string): Lectura {
  const lineas = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim())
  if (!lineas.length) return { nombre: "Reporte MercadoPago", origen: "archivo", orden: "viejo_primero", filas: [] }
  const sep = lineas[0].includes(";") ? ";" : ","
  const cab = campos(lineas[0], sep).map((c) => c.trim().toUpperCase())
  const i = (n: string) => cab.indexOf(n)
  const iF = i("DATE"), iS = i("SOURCE_ID"), iT = i("RECORD_TYPE"), iD = i("DESCRIPTION"), iC = i("NET_CREDIT_AMOUNT"), iDb = i("NET_DEBIT_AMOUNT")
  if (iF < 0 || iC < 0 || iDb < 0) throw new Error("El reporte de MercadoPago no tiene las columnas esperadas")

  let saldoInicial: number | null = null, saldoFinal: number | null = null
  let saldo = 0
  const filas: FilaLeida[] = []
  let desde: string | null = null, hasta: string | null = null
  for (const l of lineas.slice(1)) {
    const c = campos(l, sep)
    const tipo = (c[iT] ?? "").trim(), desc = (c[iD] ?? "").trim()
    const cred = Number(c[iC] || 0), deb = Number(c[iDb] || 0)
    if (tipo === "initial_available_balance") { saldoInicial = cred - deb; saldo = centavos(saldoInicial); continue }
    if (tipo === "total") { saldoFinal = cred - deb; continue }
    if (tipo !== "release" || desc.startsWith("reserve_for_")) continue
    const monto = cred - deb
    if (!monto) continue
    saldo += centavos(monto)
    const f = (c[iF] ?? "").trim()  // 2026-12-09T11:22:52.000-03:00 (ya en hora argentina)
    const fecha = f.slice(0, 10), hora = f.slice(11, 19)
    desde ??= fecha
    hasta = fecha
    filas.push({
      fecha, hora,
      concepto: (NOMBRE[desc]?.(monto > 0)) ?? (desc || "Movimiento"),
      detalle: c[iS] ? `MP ${desc} ${c[iS]}` : desc,
      referencia: (c[iS] ?? "").trim() || null,
      monto,
      saldo: saldo / 100,
    })
  }
  if (saldoInicial != null && saldoFinal != null && centavos(saldoFinal) !== saldo) {
    throw new Error(`El reporte de MercadoPago no cierra: saldo calculado ${saldo / 100} y MP informa ${saldoFinal}`)
  }
  return {
    nombre: "Reporte MercadoPago", origen: "archivo", orden: "viejo_primero", filas,
    saldo_inicial: saldoInicial, saldo_final: saldoFinal, periodo_desde: desde, periodo_hasta: hasta,
  }
}
