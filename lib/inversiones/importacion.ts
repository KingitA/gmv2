/**
 * Importación de una cartera desde capturas / PDF / Excel / CSV (SOLO SERVIDOR).
 *
 * Paso 1 (leerYAgregar): cada archivo se guarda en el bucket privado "inversiones" con su SHA-256,
 *   se lee (IA para imágenes y PDF; columnas para Excel/CSV) y se suma a la importación en curso.
 *   No toca la cartera.
 * Paso 2 (vistaPrevia): une las lecturas, valida (motor), resuelve contra el catálogo y compara con
 *   la última posición. Es lo que la persona revisa y corrige.
 * Paso 3: confirmarImportacion (servidor.ts) → inv_aplicar.
 */
import { createHash } from "crypto"
import * as XLSX from "xlsx"
import type { SupabaseClient } from "@supabase/supabase-js"
import { fechaISO } from "@/lib/formato"
import { leerCarteraConIA, normalizarLectura } from "./lectura-ia"
import {
  compararCartera, contenidoCanonico, inferirFactor, monedaProbable, normalizarTicker, tipoProbable, unirLecturas, validarLectura,
  type Aviso, type ItemResuelto, type LecturaCartera,
} from "./motor"
import { cuentasCartera, ErrorInversiones, instrumentos, posicionesDeCuenta } from "./servidor"

type Db = SupabaseClient
type Row = Record<string, any>
const BUCKET = "inversiones"

export async function leerYAgregar(db: Db, a: { cuentaId: string; importacionId: string | null; archivo: File; usuarioId: string }): Promise<Row> {
  const cuentas = await cuentasCartera(db)
  const cuenta = cuentas.find((c) => c.id === a.cuentaId)
  if (!cuenta) throw new ErrorInversiones("No existe esa cartera")
  const buffer = Buffer.from(await a.archivo.arrayBuffer())
  const sha256 = createHash("sha256").update(buffer).digest("hex")
  const nombre = a.archivo.name || "captura"
  const mime = a.archivo.type || mimeDe(nombre)

  // ¿Este mismo archivo ya se aplicó en esta cartera?
  const { data: previas } = await db.from("inv_importaciones").select("id, estado, confirmado_at, archivos").eq("cuenta_id", a.cuentaId).eq("estado", "confirmada").contains("archivos", [{ sha256 }])
  const yaAplicado = (previas ?? [])[0] as Row | undefined

  let imp: Row | null = null
  if (a.importacionId) {
    const { data } = await db.from("inv_importaciones").select("*").eq("id", a.importacionId).maybeSingle()
    imp = data as Row | null
    if (!imp || imp.estado !== "leida" || imp.cuenta_id !== a.cuentaId) throw new ErrorInversiones("Esa importación ya no está abierta")
    if ((imp.archivos as Row[]).some((f) => f.sha256 === sha256)) throw new ErrorInversiones("Ese archivo ya está en esta importación")
  }

  let lectura: LecturaCartera
  let modelo: string | null = null
  if (mime.startsWith("image/") || mime === "application/pdf") {
    const r = await leerCarteraConIA({ base64: buffer.toString("base64"), mime })
    lectura = r.lectura
    modelo = r.modelo
  } else if (/\.(xlsx|xls|csv|txt)$/i.test(nombre) || /sheet|excel|csv/.test(mime)) {
    lectura = leerPlanilla(buffer, /\.(csv|txt)$/i.test(nombre) || mime === "text/csv")
  } else {
    throw new ErrorInversiones("Formato no soportado: subí una imagen (PNG, JPG, WEBP), un PDF, un Excel o un CSV.")
  }
  if (!lectura.items.length) throw new ErrorInversiones("No se encontraron activos en el archivo.")

  const id = imp?.id ?? crypto.randomUUID()
  const path = `${a.cuentaId}/${id}/${sha256.slice(0, 16)}-${nombre.replace(/[^\w.\-]+/g, "_")}`
  const { error: upErr } = await db.storage.from(BUCKET).upload(path, buffer, { contentType: mime, upsert: true })
  if (upErr) throw new ErrorInversiones(`No se pudo guardar el archivo: ${upErr.message}`)
  const archivo = { path, nombre, mime, sha256, bytes: buffer.length, modelo }
  const partes = [...((imp?.lectura?.partes ?? []) as LecturaCartera[]), lectura]
  const archivos = [...((imp?.archivos ?? []) as Row[]), archivo]
  if (imp) {
    const { error } = await db.from("inv_importaciones").update({ archivos, lectura: { partes }, modelo_ia: modelo ?? imp.modelo_ia }).eq("id", id)
    if (error) throw new Error(error.message)
  } else {
    const { error } = await db.from("inv_importaciones").insert({ id, cuenta_id: a.cuentaId, estado: "leida", archivos, lectura: { partes }, modelo_ia: modelo, creado_por: a.usuarioId })
    if (error) throw new Error(error.message)
  }
  const vista = await vistaPrevia(db, id)
  if (yaAplicado) vista.avisos.unshift({ nivel: "error", codigo: "archivo_repetido", mensaje: `Ese archivo ya se aplicó en esta cartera (importación del ${fechaISO(yaAplicado.confirmado_at)}).` })
  return vista
}

/** Une, valida, resuelve contra el catálogo y compara. No escribe nada (salvo guardar los avisos). */
export async function vistaPrevia(db: Db, importacionId: string): Promise<Row & { avisos: Aviso[] }> {
  const { data: imp } = await db.from("inv_importaciones").select("*").eq("id", importacionId).maybeSingle()
  if (!imp) throw new ErrorInversiones("No existe esa importación")
  const partes = ((imp.lectura?.partes ?? []) as LecturaCartera[])
  const { lectura, avisos: avisosUnion } = unirLecturas(partes)
  const avisos = [...avisosUnion, ...validarLectura(lectura)]
  const cat = await instrumentos(db)
  const porTicker = new Map(cat.map((i) => [String(i.ticker).toUpperCase(), i]))

  const items = lectura.items.map((it) => {
    const t = normalizarTicker(it.ticker)
    const ins = porTicker.get(t)
    const esMoneda = !!it.es_moneda || ins?.tipo === "MONEDA"
    const f = esMoneda ? { factor: 1, cierra: true, diferenciaPct: null } : inferirFactor(it.cantidad, it.precio, it.importe, ins ? Number(ins.factor_cotizacion) : null)
    if (ins && !esMoneda && f.cierra && Number(ins.factor_cotizacion) !== f.factor) {
      avisos.push({ nivel: "advertencia", codigo: "factor_distinto", ticker: t, mensaje: `${t}: en el catálogo cotiza cada ${ins.factor_cotizacion} y esta captura cierra cada ${f.factor}. Revisalo.` })
    }
    return {
      ticker: t, nombre: ins?.nombre ?? it.nombre, instrumento_id: ins?.id ?? null, nuevo_en_catalogo: !ins,
      tipo: ins?.tipo ?? (esMoneda ? "MONEDA" : tipoProbable(it.categoria, it.nombre, t)),
      moneda_denominacion: ins?.moneda_denominacion ?? it.moneda_denominacion ?? monedaProbable(it.categoria, it.nombre),
      categoria: it.categoria, cantidad: it.cantidad ?? 0, precio: it.precio, factor: f.factor, factor_cierra: f.cierra,
      importe_ars: it.importe ?? 0, porcentaje: it.porcentaje, costo_informado: it.costo, resultado_informado: it.resultado,
      var_pct_informada: it.var_pct, confianza: it.confianza ?? "media", texto: it.texto ?? it.nombre,
    }
  })

  // Comparación provisoria (los nuevos con un id de mentira, solo para mostrar)
  const previas = await posicionesDeCuenta(db, imp.cuenta_id)
  const tick = new Map(cat.map((i) => [i.id, i.ticker]))
  const { data: ult } = await db.from("inv_snapshots").select("fecha_valuacion").eq("cuenta_id", imp.cuenta_id).eq("anulado", false).eq("es_historica", false).order("fecha_valuacion", { ascending: false }).limit(1)
  const ultima = (ult?.[0] as Row | undefined)?.fecha_valuacion ?? null
  const fecha = lectura.fecha_valuacion ?? new Date().toISOString()
  const esHistorica = !!ultima && new Date(fecha) < new Date(ultima)
  const esInicial = !ultima && !previas.some((p) => !p.cerrada && p.cantidad !== 0)
  const resueltos: ItemResuelto[] = items.map((i) => ({ ...i, instrumento_id: i.instrumento_id ?? `nuevo:${i.ticker}`, moneda_precio: "ARS", tipo: i.tipo }))
  const alcanceSugerido = lectura.parece_completa && !avisos.some((x) => x.codigo === "total" || x.codigo === "subtotal") ? "completa" : "parcial"
  const cambios = (alc: "completa" | "parcial") => compararCartera(previas.map((p) => ({ ...p, ticker: tick.get(p.instrumento_id) })), resueltos, alc, esInicial)
  if (esHistorica) avisos.unshift({ nivel: "advertencia", codigo: "historica", mensaje: `La captura es del ${fechaISO(fecha)}, anterior a la última valuación (${fechaISO(ultima)}). Se guarda como HISTORIAL: no cambia la cartera actual.` })
  if (esInicial) avisos.unshift({ nivel: "info", codigo: "inicial", mensaje: "Es la primera importación de esta cartera: se carga como POSICIÓN INICIAL (no son compras)." })
  if (items.some((i) => i.nuevo_en_catalogo)) avisos.push({ nivel: "info", codigo: "catalogo", mensaje: `Activos nuevos en el catálogo: ${items.filter((i) => i.nuevo_en_catalogo).map((i) => i.ticker).join(", ")}. Revisá el tipo; emisor, vencimiento y plazo de rescate se completan después en Configuración.` })

  await db.from("inv_importaciones").update({ advertencias: avisos, fecha_valuacion: lectura.fecha_valuacion, alcance: alcanceSugerido }).eq("id", importacionId)
  const { data: cuenta } = await db.from("cuentas_inversion").select("id, nombre, version").eq("id", imp.cuenta_id).single()
  return {
    importacion_id: importacionId, cuenta, archivos: imp.archivos, items, avisos,
    total_informado: lectura.total, subtotales: lectura.subtotales, tipo_cambio: lectura.tipo_cambio, fecha_valuacion: lectura.fecha_valuacion,
    comitente: lectura.comitente, plataforma: lectura.plataforma, alcance_sugerido: alcanceSugerido, es_historica: esHistorica, es_inicial: esInicial,
    ultima_valuacion: ultima, cambios: { completa: cambios("completa"), parcial: cambios("parcial") },
    suma_items: items.reduce((t, i) => t + (i.importe_ars ?? 0), 0),
  }
}

export function hashDeContenido(items: { ticker: string; cantidad: number | null; importe_ars: number | null }[], fecha: string | null): string {
  return createHash("sha256").update(contenidoCanonico(items.map((i) => ({ ticker: i.ticker, cantidad: i.cantidad, importe: i.importe_ars })), fecha)).digest("hex")
}

/** Excel / CSV de tenencia: busca columnas por encabezado (especie, cantidad, precio, importe, costo). */
function leerPlanilla(buffer: Buffer, esCsv: boolean): LecturaCartera {
  const wb = XLSX.read(buffer, { cellDates: false, raw: esCsv })
  const hoja: unknown[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" })
  const norm = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim()
  const iHead = hoja.findIndex((f) => f.some((c) => /especie|ticker|simbolo|instrumento|activo/.test(norm(c))) && f.some((c) => /cantidad|nominal|tenencia/.test(norm(c))))
  if (iHead < 0) throw new ErrorInversiones("No se encontraron las columnas (especie / ticker y cantidad) en la planilla.")
  const h = hoja[iHead].map(norm)
  const col = (re: RegExp) => h.findIndex((c) => re.test(c))
  const c = { esp: col(/especie|ticker|simbolo|instrumento|activo/), q: col(/cantidad|nominal|tenencia/), p: col(/precio|cotizacion|ultimo/), imp: col(/importe|valuacion|monto|total/), costo: col(/costo|ppc/), cat: col(/tipo|categoria/) }
  const raw = hoja.slice(iHead + 1).filter((f) => String(f[c.esp] ?? "").trim() && !/subtotal|total/i.test(String(f[c.esp])))
  return normalizarLectura({
    renglones: raw.map((f) => {
      const esp = String(f[c.esp]).trim()
      return { ticker: esp.split(/\s+/)[0], nombre: esp, categoria: c.cat >= 0 ? String(f[c.cat]) : "", cantidad: f[c.q], precio: c.p >= 0 ? f[c.p] : "", importe: c.imp >= 0 ? f[c.imp] : "",
        porcentaje: "", costo: c.costo >= 0 ? f[c.costo] : "", var_pct: "", resultado: "", es_moneda: /^(pesos|u\$s|usd|ars)$/i.test(esp), cortado: false, confianza: "alta" }
    }),
    subtotales: [], total: null, tipo_cambio: null, fecha_valuacion: "", parece_completa: false,
  })
}

const mimeDe = (nombre: string) => (/\.png$/i.test(nombre) ? "image/png" : /\.jpe?g$/i.test(nombre) ? "image/jpeg" : /\.webp$/i.test(nombre) ? "image/webp" : /\.pdf$/i.test(nombre) ? "application/pdf" : "")

/** URL firmada (10 min) para ver un archivo de respaldo. */
export async function urlArchivo(db: Db, path: string): Promise<string | null> {
  const { data } = await db.storage.from(BUCKET).createSignedUrl(path, 600)
  return data?.signedUrl ?? null
}

