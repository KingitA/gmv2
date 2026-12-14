/**
 * Lectura de movimientos y saldo del banco: lo que toca la base. SOLO SERVIDOR.
 * La lógica (claves, control por saldo, sin duplicar) está en lib/bancos/lectura (pura, con pruebas).
 *
 * Nada de esto toca cuentas corrientes ni el saldo interno (saldos_financieros): solo guarda
 * movimientos del banco (banco_extractos_movimientos, vía importarExtracto → extracto_matchear)
 * y el saldo que informa el banco (banco_saldos, migración 20261127a).
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { ahoraISO, finDiaAR, hoyISO, sumarDiasISO } from "@/lib/formato"
import { importarExtracto } from "@/lib/finanzas/extractos-import"
import { fetchMovimientosMP, saldoMP } from "@/lib/finanzas/extracto-fuentes/mp"
import { completarNombresMP, repasarCuentas } from "@/lib/finanzas/extracto-fuentes/mp-nombres"
import { bajarReporteMP, leerReporteMP, pedirReporteMP, prepararReporteMP, ultimoReporteMP } from "@/lib/finanzas/extracto-fuentes/mp-reporte"
import { faltaLaColumna } from "@/lib/utils/migracion-pendiente"
import { aMovImport, bancoDeCuenta, prepararLote, type BancoLectura, type Lectura, type MovExistente, type ResultadoLote, type SaldoLeido } from "./lectura"

type Fila = Record<string, any>

/** ¿Falta la tabla / vista (migración sin aplicar)? */
const faltaTabla = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null
  return !!x && (x.code === "42P01" || x.code === "PGRST205" || /does not exist|could not find the table/i.test(String(x.message ?? "")))
}

export async function cuentaBancaria(db: SupabaseClient, id: string): Promise<(Fila & { banco_lectura: BancoLectura }) | null> {
  const { data, error } = await db.from("cuentas_bancarias").select("*").eq("id", id).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? { ...data, banco_lectura: bancoDeCuenta(data) } : null
}

/** Movimientos ya guardados de la cuenta entre dos fechas (para no duplicar y para controlar el saldo). */
export async function movimientosExistentes(db: SupabaseClient, cuentaId: string, desde: string, hasta: string): Promise<MovExistente[]> {
  const leer = (cols: string) => {
    const filas: Fila[] = []
    const pagina = async (de: number): Promise<{ error: unknown }> => {
      const { data, error } = await db.from("banco_extractos_movimientos").select(cols)
        .eq("cuenta_bancaria_id", cuentaId).gte("fecha", desde).lte("fecha", hasta).order("fecha").range(de, de + 999)
      if (error) return { error }
      filas.push(...((data ?? []) as unknown as Fila[]))
      return (data ?? []).length === 1000 ? pagina(de + 1000) : { error: null }
    }
    return pagina(0).then((r) => ({ filas, error: r.error }))
  }
  let r = await leer("referencia_externa, fecha, monto, fuente_detalle, saldo_banco")
  if (r.error && faltaLaColumna(r.error)) r = await leer("referencia_externa, fecha, monto")
  if (r.error) throw new Error((r.error as { message?: string }).message ?? "No se pudieron leer los movimientos")
  return r.filas.map((f) => ({
    referencia_externa: String(f.referencia_externa), fecha: String(f.fecha), monto: Number(f.monto),
    fuente_detalle: (f.fuente_detalle ?? null) as MovExistente["fuente_detalle"], saldo_banco: f.saldo_banco == null ? null : Number(f.saldo_banco),
  }))
}

/** Guarda el saldo que informa el banco. Sin la migración 20261127a no hace nada (no frena la lectura). */
export async function guardarSaldoBanco(db: SupabaseClient, p: { cuentaId: string; saldo: number; al: string; fuente: string; detalle?: string | null; usuarioId?: string | null }) {
  const { error } = await db.from("banco_saldos").insert({
    cuenta_bancaria_id: p.cuentaId, saldo: p.saldo, al: p.al, fuente: p.fuente, detalle: p.detalle ?? null, registrado_por: p.usuarioId ?? null,
  })
  if (error && !faltaTabla(error)) console.warn("[bancos] no se pudo guardar el saldo del banco:", error.message)
}

/** "ahora" → instante actual; un día → fin de ese día en hora argentina. */
const instanteDe = (s: SaldoLeido) => (s.al === "ahora" ? ahoraISO() : finDiaAR(s.al))

/** Rango de fechas del lote, con unos días antes para encontrar el saldo anterior. */
function rangoDe(lecturas: Lectura[], banco: BancoLectura) {
  const fechas: string[] = []
  const lote = prepararLote(banco, lecturas, [])
  for (const f of lote.filas) if (f.fecha) fechas.push(f.fecha)
  fechas.sort()
  if (!fechas.length) return null
  return { desde: sumarDiasISO(fechas[0], -10), hasta: fechas[fechas.length - 1] }
}

export interface ResultadoGuardado {
  lote: ResultadoLote
  guardados: number
  extracto_id: string | null
  matching: unknown
  saldo_guardado: boolean
}

/**
 * Vista previa (guardar = false) o guardado de un lote de capturas / archivos de UNA cuenta.
 * Al guardar entran los "nuevo" y los "sin control" que no estén en `excluir` (claves).
 * Se recalcula todo en el servidor contra la base (nunca se confía en lo que mandó la pantalla).
 */
export async function procesarLote(db: SupabaseClient, p: { cuentaId: string; lecturas: Lectura[]; guardar: boolean; excluir?: string[]; usuarioId?: string | null }): Promise<ResultadoGuardado> {
  const cuenta = await cuentaBancaria(db, p.cuentaId)
  if (!cuenta) throw new Error("No se encontró la cuenta")
  const banco = cuenta.banco_lectura
  const rango = rangoDe(p.lecturas, banco)
  const existentes = rango ? await movimientosExistentes(db, cuenta.id, rango.desde, rango.hasta) : []
  const lote = prepararLote(banco, p.lecturas, existentes)
  // MercadoPago ya entra solo por el reporte (con los impuestos aparte): un Excel o una captura del
  // mismo período traería los mismos movimientos con el neto, duplicados.
  if (banco === "mp" && mpConectado() && p.lecturas.some((l) => l.nombre !== "Reporte MercadoPago") && lote.filas.some((f) => f.fecha >= DESDE_REPORTE_MP)) {
    throw new Error("MercadoPago ya se lee solo desde el 15/10/2026: esos movimientos ya están en el sistema.")
  }
  if (!p.guardar) return { lote, guardados: 0, extracto_id: null, matching: null, saldo_guardado: false }

  const excluir = new Set(p.excluir ?? [])
  const aGuardar = lote.filas.filter((f) => (f.estado === "nuevo" || f.estado === "sin_control") && !excluir.has(f.clave))
  let guardados = 0, extracto_id: string | null = null, matching: unknown = null
  if (aGuardar.length) {
    const origenes = new Set(aGuardar.map((f) => f.origen))
    const fuente = origenes.has("captura") ? "captura" : origenes.has("pdf") ? "pdf" : "excel"
    const archivo = p.lecturas.find((l) => l.origen !== "captura")
    const res = await importarExtracto(db, {
      cuenta_bancaria_id: cuenta.id, fuente, movimientos: aGuardar.map(aMovImport),
      periodo_desde: archivo?.periodo_desde ?? null, periodo_hasta: archivo?.periodo_hasta ?? null,
      saldo_inicial: archivo?.saldo_inicial ?? null, saldo_final: archivo?.saldo_final ?? null,
      importado_por: p.usuarioId ?? null,
    })
    guardados = res.importados
    extracto_id = res.extracto_id
    matching = res.matching
  }
  let saldo_guardado = false
  if (lote.saldo) {
    await guardarSaldoBanco(db, { cuentaId: cuenta.id, saldo: lote.saldo.saldo, al: instanteDe(lote.saldo), fuente: lote.saldo.fuente, usuarioId: p.usuarioId })
    saldo_guardado = true
  }
  return { lote, guardados, extracto_id, matching, saldo_guardado }
}

// ─── MercadoPago por API ─────────────────────────────────────────────────────

/** Primer día leído por el reporte de MercadoPago */
const DESDE_REPORTE_MP = "2026-10-15"
export const mpConectado = () => !!process.env.MP_ACCESS_TOKEN

/**
 * Lee MercadoPago. Camino principal: el reporte de "Dinero disponible" (todo lo que entra y sale,
 * con saldo; ver extracto-fuentes/mp-reporte.ts). MP lo arma en segundo plano, así que cada vuelta
 * importa el último listo y pide uno nuevo de los últimos `dias` días. Si la cuenta no deja usar
 * reportes, queda el camino viejo (solo los cobros que entran, por la API de pagos).
 */
export async function leerMercadoPago(db: SupabaseClient, o: { dias?: number; desde?: string; hasta?: string; usuarioId?: string | null } = {}) {
  if (!mpConectado()) return { conectado: false as const, mensaje: "MercadoPago no conectado" }
  const { data: cuenta } = await db.from("cuentas_bancarias").select("id, nombre").ilike("banco", "%mercado%pago%").eq("activo", true).limit(1).maybeSingle()
  if (!cuenta) return { conectado: true as const, mensaje: "No hay cuenta bancaria MercadoPago activa" }
  const hasta = o.hasta ?? hoyISO()
  const desde = o.desde ?? (await desdeMP(db, cuenta.id, hasta, o.dias ?? 7))
  const token = process.env.MP_ACCESS_TOKEN!

  await prepararReporteMP(token).catch((e) => console.warn("[bancos] MP: columnas del reporte", e))
  let ultimo: Awaited<ReturnType<typeof ultimoReporteMP>> = null
  try { ultimo = await ultimoReporteMP(token, desde) } catch (e) { console.error("[bancos] MP sin reportes, uso la API de pagos", e) }
  if (ultimo !== null || (await pedirReporteMP(token, desde)).ok) {
    let r: ResultadoGuardado | null = null
    let reporte: string | null = null
    // Solo reportes recientes (de las últimas 48 h): uno viejo ya se importó.
    if (ultimo && Date.now() - Date.parse(ultimo.date_created) < 48 * 3600e3) {
      const csv = await bajarReporteMP(token, ultimo.file_name)
      const lectura = await abrirOperacionesMP(db, cuenta.id, csv)
      reporte = ultimo.file_name
      if (lectura.filas.length || lectura.saldo_final != null) {
        await completarNombresMP(db, token, lectura).catch((e) => console.warn("[bancos] MP: nombres", e))
        r = await procesarLote(db, { cuentaId: cuenta.id, lecturas: [lectura], guardar: true, usuarioId: o.usuarioId ?? null })
        // Un reporte pedido antes de agregar las columnas no trae nombres: no debe borrar los que hay
        if (csv.slice(0, 3000).includes("PAYER_NAME")) await completarContrapartes(db, cuenta.id, r.lote)
        await repasarCuentas(db, cuenta.id).catch((e) => console.warn("[bancos] MP: repaso de cuentas", e))
        if (lectura.periodo_desde) await apagarPagosApiMP(db, cuenta.id, lectura.periodo_desde, lectura.periodo_hasta ?? hasta)
      }
    }
    const pedido = ultimo ? await pedirReporteMP(token, desde) : { ok: true }
    const saldo = r?.lote.saldo?.saldo ?? null
    return {
      conectado: true as const, cuenta: cuenta.nombre, desde, hasta, fuente_detalle: "release_report", reporte,
      traidos: r?.lote.filas.length ?? 0, importados: r?.guardados ?? 0, duplicados: r ? r.lote.filas.length - r.guardados : 0,
      matching: r?.matching ?? null, saldo, reporte_pedido: pedido.ok,
      mensaje: reporte ? null : "MercadoPago está armando el reporte (tarda unos 20 minutos). Lo trae la próxima lectura.",
    }
  }

  const { movimientos, fuente_detalle } = await fetchMovimientosMP(desde, hasta)
  const res = movimientos.length
    ? await importarExtracto(db, { cuenta_bancaria_id: cuenta.id, fuente: "api_mp", movimientos, periodo_desde: desde, periodo_hasta: hasta, importado_por: o.usuarioId ?? null })
    : null
  const saldo = await saldoMP().catch(() => null)
  if (saldo != null) await guardarSaldoBanco(db, { cuentaId: cuenta.id, saldo, al: ahoraISO(), fuente: "api_mp", usuarioId: o.usuarioId })
  return { conectado: true as const, cuenta: cuenta.nombre, desde, hasta, fuente_detalle, traidos: movimientos.length, importados: res?.importados ?? 0, duplicados: res?.duplicados ?? 0, matching: res?.matching ?? null, saldo }
}

/**
 * Lee el reporte con cada operación abierta en importe real + impuestos + comisión. Los renglones
 * que se habían guardado con el neto y nadie resolvió pasan al importe real (sus impuestos entran
 * como renglones nuevos); los ya resueltos quedan como están, con el neto.
 */
async function abrirOperacionesMP(db: SupabaseClient, cuentaId: string, csv: string) {
  const todas = leerReporteMP(csv)
  const netas = todas.abiertas.map((a) => a.neta)
  const previos: Fila[] = []
  for (let i = 0; i < netas.length; i += 80) {
    const { data, error } = await db.from("banco_extractos_movimientos").select("id, referencia_externa, estado_matching, pago_id, vencimiento_id")
      .eq("cuenta_bancaria_id", cuentaId).in("referencia_externa", netas.slice(i, i + 80))
    if (error) throw new Error(error.message)
    previos.push(...((data ?? []) as Fila[]))
  }
  if (!previos.length) return todas
  const sinResolver = (m: Fila) => ["PENDIENTE", "SUGERIDO"].includes(m.estado_matching) && !m.pago_id && !m.vencimiento_id
  const mantener = new Set(previos.filter((m) => !sinResolver(m)).map((m) => String(m.referencia_externa)))
  const lectura = mantener.size ? leerReporteMP(csv, mantener) : todas
  const bruta = new Map(lectura.abiertas.map((a) => [a.neta, a.bruta]))
  const aCambiar = previos.filter((m) => sinResolver(m) && bruta.has(m.referencia_externa))
  for (let i = 0; i < aCambiar.length; i += 10) {
    const rs = await Promise.all(aCambiar.slice(i, i + 10).map((m) => {
      const clave = bruta.get(m.referencia_externa)!
      const [, monto, saldo] = clave.split("|")
      return db.from("banco_extractos_movimientos")
        .update({ referencia_externa: clave, monto: Number(monto) / 100, saldo_banco: Number(saldo.slice(1)) / 100, estado_matching: "PENDIENTE", kardex_id: null })
        .eq("id", m.id).eq("estado_matching", m.estado_matching).eq("referencia_externa", m.referencia_externa)
    }))
    for (const x of rs) if (x.error) throw new Error(`MercadoPago: no se pudo separar un movimiento: ${x.error.message}`)
  }
  if (aCambiar.length) console.log("[bancos] MP: movimientos pasados al importe real", aCambiar.length)
  return lectura
}

/**
 * Los movimientos que ya estaban reciben el nombre / CUIT / CBU que ahora sí se conoce (p. ej. se
 * cargó el CBU del proveedor después). Solo los que nadie resolvió; no toca importes ni estados.
 */
async function completarContrapartes(db: SupabaseClient, cuentaId: string, lote: ResultadoLote) {
  const porClave = new Map(lote.filas.filter((f) => !f.problema && f.clave).map((f) => [f.clave, f]))
  const claves = [...porClave.keys()]
  let cambiados = 0
  for (let i = 0; i < claves.length; i += 80) {
    const { data, error } = await db.from("banco_extractos_movimientos")
      .select("id, referencia_externa, descripcion, concepto_banco, contraparte_nombre, contraparte_cuit, contraparte_cbu")
      .eq("cuenta_bancaria_id", cuentaId).in("referencia_externa", claves.slice(i, i + 80)).in("estado_matching", ["PENDIENTE", "SUGERIDO"])
    if (error) { console.warn("[bancos] MP: contrapartes", error.message); return }
    const cambios = ((data ?? []) as Fila[]).flatMap((m) => {
      const n = aMovImport(porClave.get(m.referencia_externa)!)
      const nuevo = { descripcion: n.descripcion, concepto_banco: n.concepto_banco, contraparte_nombre: n.contraparte_nombre, contraparte_cuit: n.contraparte_cuit, contraparte_cbu: n.contraparte_cbu }
      return (Object.keys(nuevo) as (keyof typeof nuevo)[]).some((k) => (m[k] ?? null) !== (nuevo[k] ?? null)) ? [{ id: m.id as string, nuevo }] : []
    })
    for (let j = 0; j < cambios.length; j += 10) {
      const rs = await Promise.all(cambios.slice(j, j + 10).map((c) => db.from("banco_extractos_movimientos").update(c.nuevo).eq("id", c.id)))
      for (const x of rs) { if (x.error) console.warn("[bancos] MP: contrapartes", x.error.message); else cambiados++ }
    }
  }
  if (cambiados) console.log("[bancos] MP: contrapartes completadas", cambiados)
}

/**
 * Desde qué día pedir el reporte: los últimos `dias`, o desde el último movimiento completo que
 * tenemos si la lectura estuvo parada más tiempo (hasta 60 días), para que no queden días sin leer.
 */
async function desdeMP(db: SupabaseClient, cuentaId: string, hasta: string, dias: number): Promise<string> {
  const normal = sumarDiasISO(hasta, -dias)
  const { data, error } = await db.from("banco_extractos_movimientos").select("fecha").eq("cuenta_bancaria_id", cuentaId)
    .not("referencia_externa", "like", "mp:pay:%").not("referencia_externa", "like", "mp:fee:%")
    .order("fecha", { ascending: false }).limit(1).maybeSingle()
  if (error || !data?.fecha) return normal
  const ultimo = sumarDiasISO(String(data.fecha).slice(0, 10), -1)
  const tope = sumarDiasISO(hasta, -60)
  if (ultimo >= normal) return normal
  return ultimo < tope ? tope : ultimo
}

/**
 * Enciende la lectura automática: la base necesita la dirección del sistema y la clave de las
 * tareas programadas (bancos_consulta_ajustes). Si faltan, las completa; si alguien la apagó
 * (activo = false) no la toca. Solo en producción. Devuelve lo que contestó la base, o null.
 */
export async function encenderLecturaAutomatica(db: SupabaseClient): Promise<string | null> {
  const secreto = process.env.CRON_SECRET?.trim(), host = process.env.VERCEL_PROJECT_PRODUCTION_URL
  if (process.env.VERCEL_ENV !== "production" || !secreto || !host) return null
  const { data, error } = await db.from("bancos_consulta_ajustes").select("url, secreto, activo").eq("id", true).maybeSingle()
  if (error) return `no se pudo leer la configuración: ${error.message}`
  if (data && !data.activo) return "apagada a mano"
  if (data?.url?.trim() && data?.secreto?.trim() === secreto) return "ya estaba encendida"
  const { error: e2 } = await db.from("bancos_consulta_ajustes").upsert({
    id: true, url: data?.url?.trim() || `https://${host}/api/cron/bancos-credicoop`, secreto, actualizado_at: ahoraISO(),
  })
  if (e2) return `no se pudo encender: ${e2.message}`
  const { data: r, error: e3 } = await db.rpc("bancos_lectura_periodica")
  return e3 ? `encendida, pero la base no pudo llamar: ${e3.message}` : `encendida: ${r}`
}

/**
 * Lo que entró por la API de pagos (mp:pay / mp:fee) en el período que ya cubre el reporte queda
 * repetido: se marca IGNORADO si nadie lo tocó (sin conciliar, sin kardex ni pago).
 */
async function apagarPagosApiMP(db: SupabaseClient, cuentaId: string, desde: string, hasta: string) {
  for (const pref of ["mp:pay:%", "mp:fee:%"]) {
    const { error } = await db.from("banco_extractos_movimientos").update({ estado_matching: "IGNORADO" })
      .eq("cuenta_bancaria_id", cuentaId).like("referencia_externa", pref).gte("fecha", desde).lte("fecha", hasta)
      .in("estado_matching", ["PENDIENTE", "SUGERIDO"]).is("kardex_id", null).is("pago_id", null)
    if (error) console.error("[bancos] MP: no se pudieron apagar los pagos repetidos", error)
  }
}
