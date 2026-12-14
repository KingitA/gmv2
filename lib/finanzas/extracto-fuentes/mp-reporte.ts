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
import { moneda, normalizarCuit } from "@/lib/formato"

const API = "https://api.mercadopago.com"

async function mp(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, cache: "no-store" })
  return r
}

/** Columnas que no vienen por defecto: quién paga y a qué cuenta salió la plata. */
const COLUMNAS_EXTRA = ["PAYER_NAME", "PAYER_ID_TYPE", "PAYER_ID_NUMBER", "PAYOUT_BANK_ACCOUNT_NUMBER"]

/** Se asegura de que el reporte de la cuenta traiga las columnas de la contraparte (no toca el resto). */
export async function prepararReporteMP(token: string): Promise<void> {
  const r = await mp("/v1/account/release_report/config", token)
  if (!r.ok) return
  const c = await r.json().catch(() => null)
  const claves = ((c?.columns ?? []) as { key: string }[]).map((x) => x.key)
  const faltan = COLUMNAS_EXTRA.filter((k) => !claves.includes(k))
  if (!claves.length || !faltan.length) return
  const g = await mp("/v1/account/release_report/config", token, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...c, columns: [...claves, ...faltan].map((key) => ({ key })) }),
  })
  if (!g.ok) console.warn("[bancos] MP: no se pudieron agregar las columnas del reporte", g.status)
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

/** El reporte listo más nuevo que empieza en `desde` (AAAA-MM-DD) o antes, o null: uno más corto dejaría días sin leer. */
export async function ultimoReporteMP(token: string, desde: string): Promise<ReporteListado | null> {
  const r = await mp("/v1/account/release_report/list", token)
  if (!r.ok) throw new Error(`MercadoPago: no se pudo listar los reportes (HTTP ${r.status})`)
  const lista = ((await r.json()) ?? []) as ReporteListado[]
  const listos = lista.filter((x) => x.file_name && /\.csv$/i.test(x.file_name) && String(x.begin_date).slice(0, 10) <= desde)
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
  payment: (c) => (c ? "Transferencia recibida" : "Pago con MercadoPago"),
  payout: () => "Transferencia enviada",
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
 *
 * MP informa el neto; acá cada operación se abre como en un banco: el importe real (bruto, el que
 * informó el cliente o el de la orden de pago) y, aparte, sus impuestos y la comisión, que siguen
 * el circuito de gastos bancarios. `mantener` = claves netas que ya se resolvieron así: no se abren.
 */
export interface ReporteLeido extends Lectura {
  /** Operaciones abiertas: la clave del renglón neto de antes y la del importe real */
  abiertas: { neta: string; bruta: string }[]
}

/** La misma clave que arma lib/bancos/lectura/identidad.ts para MP con saldo corrido. */
const claveMP = (fecha: string, monto: number, saldo: number) => `mp:${fecha}|${monto}|s${saldo}`

const IMPUESTO = (detalle: string, entidad: string, entra: boolean): string => {
  if (entidad === "debitos_creditos") return `Impuesto Ley 25.413 s/${entra ? "créditos" : "débitos"}`
  if (entidad === "sircupa") return "Recaudación IIBB SIRCUPA"
  if (/sirtac/.test(detalle)) return "Recaudación IIBB SIRTAC"
  return `Impuesto ${[detalle, entidad].filter(Boolean).join(" ").replace(/_/g, " ")}`
}

export function leerReporteMP(csv: string, mantener: ReadonlySet<string> = new Set()): ReporteLeido {
  const lineas = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim())
  if (!lineas.length) return { nombre: "Reporte MercadoPago", origen: "archivo", orden: "viejo_primero", filas: [], abiertas: [] }
  const sep = lineas[0].includes(";") ? ";" : ","
  const cab = campos(lineas[0], sep).map((c) => c.trim().toUpperCase())
  const i = (n: string) => cab.indexOf(n)
  const iF = i("DATE"), iS = i("SOURCE_ID"), iT = i("RECORD_TYPE"), iD = i("DESCRIPTION"), iC = i("NET_CREDIT_AMOUNT"), iDb = i("NET_DEBIT_AMOUNT")
  const iB = i("GROSS_AMOUNT"), iPN = i("PAYER_NAME"), iPC = i("PAYER_ID_NUMBER"), iCta = i("PAYOUT_BANK_ACCOUNT_NUMBER"), iSub = i("SUB_UNIT"), iPos = i("POS_ID")
  const dato = (c: string[], n: number) => (n < 0 ? "" : (c[n] ?? "").trim())
  if (iF < 0 || iC < 0 || iDb < 0) throw new Error("El reporte de MercadoPago no tiene las columnas esperadas")

  let saldoInicial: number | null = null, saldoFinal: number | null = null
  let saldo = 0
  const filas: FilaLeida[] = []
  const abiertas: { neta: string; bruta: string }[] = []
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
    const antes = saldo
    saldo += centavos(monto)
    const f = (c[iF] ?? "").trim()  // 2026-12-09T11:22:52.000-03:00 (ya en hora argentina)
    const fecha = f.slice(0, 10), hora = f.slice(11, 19)
    desde ??= fecha
    hasta = fecha
    // Quién: en lo que entra, el pagador; en lo que sale el "pagador" somos nosotros (no sirve).
    const pagador = desc === "payment" && monto > 0 ? dato(c, iPN) : ""
    const cbu = dato(c, iCta).replace(/\D/g, "")
    let concepto = (NOMBRE[desc]?.(monto > 0)) ?? (desc || "Movimiento")
    if (desc === "payment" && monto > 0) {
      if (dato(c, iSub) === "QR" || dato(c, iPos)) concepto = "Cobro con QR"
      else if (iPN >= 0 && !pagador) concepto = "Transferencia de otro banco"
    }
    const bruto = centavos(Number(dato(c, iB) || 0))
    const op = (c[iS] ?? "").trim()
    // Descuentos: impuestos (uno por uno) + comisión. Si no explican la diferencia exacta, no se abre.
    const descuentos: { concepto: string; monto: number }[] = []
    if (bruto && bruto !== centavos(monto) && Math.sign(bruto) === Math.sign(monto)) {
      const impuestos = centavos(Number(dato(c, i("TAXES_AMOUNT")) || 0))
      const uno = [...dato(c, i("TAXES_DISAGGREGATED")).matchAll(/"?amount"?:\s*(-?[\d.]+),\s*"?detail"?:\s*"?(\w+)"?,\s*"?financial_entity"?:\s*"?(\w+)"?/g)]
        .map((x) => ({ concepto: IMPUESTO(x[2], x[3], monto > 0), monto: centavos(Number(x[1])) }))
      if (uno.reduce((a, x) => a + x.monto, 0) === impuestos) descuentos.push(...uno)
      else descuentos.push({ concepto: "Impuestos MercadoPago", monto: impuestos })
      const comision = ["MP_FEE_AMOUNT", "FINANCING_FEE_AMOUNT", "SHIPPING_FEE_AMOUNT", "COUPON_AMOUNT"]
        .reduce((a, k) => a + centavos(Number(dato(c, i(k)) || 0)), 0)
      descuentos.push({ concepto: "Comisión MercadoPago", monto: comision })
    }
    const neta = claveMP(fecha, centavos(monto), saldo)
    const abrir = descuentos.length > 0 && !mantener.has(neta) && bruto + descuentos.reduce((a, x) => a + x.monto, 0) === centavos(monto)
    const importe = abrir ? bruto / 100 : monto
    if (abrir) { saldo = antes + bruto; abiertas.push({ neta, bruta: claveMP(fecha, bruto, saldo) }) }
    filas.push({
      fecha, hora, concepto,
      detalle: [
        pagador,
        abrir ? `${monto > 0 ? "acreditó" : "debitó"} ${moneda(Math.abs(monto))} con impuestos${monto > 0 ? " y comisión" : ""}` : "",
        op ? `N° ${op}` : "",
      ].filter(Boolean).join(" · "),
      contraparte_nombre: pagador,
      contraparte_cuit: pagador ? normalizarCuit(dato(c, iPC)) : null,
      contraparte_cbu: cbu.length === 22 ? cbu : null,
      referencia: op || null,
      monto: importe,
      saldo: saldo / 100,
    })
    if (abrir) for (const d of descuentos) {
      if (!d.monto) continue
      saldo += d.monto
      filas.push({
        fecha, hora, concepto: d.concepto, detalle: [pagador, op ? `N° ${op}` : ""].filter(Boolean).join(" · "),
        contraparte_nombre: "", referencia: op || null, monto: d.monto / 100, saldo: saldo / 100,
      })
    }
  }
  if (saldoInicial != null && saldoFinal != null && centavos(saldoFinal) !== saldo) {
    throw new Error(`El reporte de MercadoPago no cierra: saldo calculado ${saldo / 100} y MP informa ${saldoFinal}`)
  }
  return {
    nombre: "Reporte MercadoPago", origen: "archivo", orden: "viejo_primero", filas,
    saldo_inicial: saldoInicial, saldo_final: saldoFinal, periodo_desde: desde, periodo_hasta: hasta, abiertas,
  }
}
