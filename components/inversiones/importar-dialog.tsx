"use client"

// Actualizar una cartera desde capturas: pegar (Ctrl+V), arrastrar o elegir archivos (PNG, JPG, WEBP,
// PDF, Excel, CSV; varias capturas de la misma cartera). La IA solo TRANSCRIBE: acá se revisa y
// corrige cada renglón, se ven los avisos y los cambios detectados, y recién al confirmar se aplica.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, CheckCircle2, ClipboardPaste, FileUp, Info, Loader2, Trash2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { InputMonto } from "@/components/ui/input-monto"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { cn } from "@/lib/utils"
import { fecha, fechaHora, fechaISO, hora, hoyISO, moneda, numero } from "@/lib/formato"

type Item = {
  ticker: string; nombre: string; instrumento_id: string | null; nuevo_en_catalogo: boolean; tipo: string; moneda_denominacion: string
  categoria: string | null; cantidad: number; precio: number | null; factor: number; factor_cierra: boolean; importe_ars: number
  porcentaje: number | null; costo_informado: number | null; resultado_informado: number | null; var_pct_informada: number | null; confianza: string; texto: string
}
type Aviso = { nivel: "error" | "advertencia" | "info"; codigo: string; mensaje: string; ticker?: string }
type Cambio = { ticker: string; tipo: string; mensaje: string; diferencia: number }
type Vista = {
  importacion_id: string; cuenta: { id: string; nombre: string; version: number }; archivos: { nombre: string }[]; items: Item[]; avisos: Aviso[]
  total_informado: number | null; subtotales: { categoria: string; importe: number }[]; tipo_cambio: number | null; fecha_valuacion: string | null
  plataforma: string | null; comitente: string | null; alcance_sugerido: "completa" | "parcial"; es_historica: boolean; es_inicial: boolean
  ultima_valuacion: string | null; cambios: { completa: Cambio[]; parcial: Cambio[] }
}

const TIPOS = ["ACCION", "CEDEAR", "BONO", "LETRA", "ON", "FCI", "CAUCION", "MONEDA", "ETF", "PLAZO_FIJO", "OTRO"]
const COLOR_CAMBIO: Record<string, string> = {
  inicial: "bg-azul-50 text-azul-700", sin_cambio: "bg-neutro-100 text-neutro-600", aumento: "bg-exito-50 text-exito-700",
  nuevo: "bg-exito-50 text-exito-700", disminucion: "bg-ambar-50 text-ambar-800", cerrada: "bg-error-50 text-error-700", no_aparece: "bg-neutro-100 text-neutro-500",
}
const NOMBRE_CAMBIO: Record<string, string> = { inicial: "Inicial", sin_cambio: "Solo precio", aumento: "Entró", nuevo: "Nuevo", disminucion: "Salió", cerrada: "Se cierra", no_aparece: "No aparece (se mantiene)" }

/** Achica la captura (JPEG, 2400 px de ancho como mucho): Vercel corta los pedidos de más de 4,5 MB. */
async function achicar(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/") || file.size < 900_000) return file
  try {
    const bmp = await createImageBitmap(file)
    const escala = Math.min(1, 2400 / bmp.width)
    const canvas = document.createElement("canvas")
    canvas.width = Math.round(bmp.width * escala)
    canvas.height = Math.round(bmp.height * escala)
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((ok) => canvas.toBlob((b) => ok(b ?? file), "image/jpeg", 0.9))
  } catch {
    return file
  }
}

export function ImportarCarteraDialog({ open, onOpenChange, cuentaId, cuentaNombre, onAplicada }: {
  open: boolean; onOpenChange: (o: boolean) => void; cuentaId: string; cuentaNombre: string; onAplicada: (r: any) => void
}) {
  const [vista, setVista] = useState<Vista | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [alcance, setAlcance] = useState<"completa" | "parcial">("parcial")
  const [fechaVal, setFechaVal] = useState(hoyISO())
  const [horaVal, setHoraVal] = useState("")
  const [tc, setTc] = useState<number | null>(null)
  const [leyendo, setLeyendo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [aplicando, setAplicando] = useState(false)
  const [resultado, setResultado] = useState<any>(null)
  const [arrastrando, setArrastrando] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const vistaRef = useRef<Vista | null>(null)
  vistaRef.current = vista

  useEffect(() => {
    if (!open) { setVista(null); setItems([]); setError(null); setResultado(null); setLeyendo(null); setAlcance("parcial"); setFechaVal(hoyISO()); setHoraVal(""); setTc(null) }
  }, [open])

  const subir = useCallback(async (files: File[]) => {
    setError(null)
    for (const f of files) {
      setLeyendo(f.name || "captura")
      try {
        const fd = new FormData()
        const blob = await achicar(f)
        fd.append("file", blob, f.name || `captura-${Date.now()}.${blob.type.includes("jpeg") ? "jpg" : "png"}`)
        fd.append("cuenta_id", cuentaId)
        if (vistaRef.current) fd.append("importacion_id", vistaRef.current.importacion_id)
        const r = await fetch("/api/finanzas/inversiones/importar", { method: "POST", body: fd })
        const d = await r.json()
        if (!r.ok) { setError(d.error ?? "No se pudo leer"); continue }
        const v = d as Vista
        setVista(v)
        setItems(v.items)
        setAlcance(v.alcance_sugerido)
        if (v.fecha_valuacion) { setFechaVal(fechaISO(v.fecha_valuacion)); setHoraVal(v.fecha_valuacion.length > 10 ? hora(v.fecha_valuacion).slice(0, 5) : "") }
        if (v.tipo_cambio) setTc(v.tipo_cambio)
      } catch (e: any) {
        setError(e?.message ?? "No se pudo leer")
      }
    }
    setLeyendo(null)
  }, [cuentaId])

  // Ctrl+V con el diálogo abierto
  useEffect(() => {
    if (!open || resultado) return
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/") || f.type === "application/pdf")
      if (files.length) { e.preventDefault(); subir(files) }
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [open, subir, resultado])

  const editar = (i: number, cambio: Partial<Item>) => setItems((xs) => xs.map((x, k) => (k === i ? { ...x, ...cambio } : x)))
  const suma = items.reduce((t, i) => t + (Number(i.importe_ars) || 0), 0)
  const problemas = useMemo(() => {
    const p: string[] = []
    const vistos = new Set<string>()
    for (const i of items) {
      const t = i.ticker.trim().toUpperCase()
      if (!t) p.push("Hay un renglón sin ticker")
      else if (vistos.has(t)) p.push(`${t} está repetido`)
      vistos.add(t)
      if (!Number.isFinite(Number(i.cantidad))) p.push(`${t}: falta la cantidad`)
      if (!Number.isFinite(Number(i.importe_ars))) p.push(`${t}: falta el importe`)
    }
    if (fechaVal > hoyISO()) p.push("La fecha no puede ser futura")
    if (vista?.avisos.some((a) => a.codigo === "archivo_repetido")) p.push("Ese archivo ya se aplicó en esta cartera")
    return p
  }, [items, fechaVal, vista])

  const aplicar = async () => {
    if (!vista) return
    setAplicando(true); setError(null)
    try {
      const hora = /^\d{1,2}:\d{2}$/.test(horaVal) ? horaVal.padStart(5, "0") : "12:00"
      const r = await fetch("/api/finanzas/inversiones/acciones", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "confirmar_importacion", importacion_id: vista.importacion_id, items, alcance, fecha_valuacion: `${fechaVal}T${hora}:00-03:00`, tipo_cambio: tc, total_informado: vista.total_informado, version: vista.cuenta.version }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? "No se pudo aplicar")
      setResultado(d)
      onAplicada(d)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setAplicando(false)
    }
  }

  const descartar = async () => {
    if (vista) await fetch("/api/finanzas/inversiones/acciones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "descartar_importacion", id: vista.importacion_id }) })
    onOpenChange(false)
  }

  const actualizarOtra = async (o: any) => {
    const r = await fetch("/api/finanzas/inversiones/acciones", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion: "precio", cuenta_id: o.cuenta_id, instrumento_id: o.instrumento_id, precio: o.precio_nuevo, factor: o.factor, moneda: "ARS", at: o.at, fuente: "otra_cuenta" }) })
    const d = await r.json()
    setResultado((x: any) => ({ ...x, otras_cuentas: x.otras_cuentas.map((y: any) => (y === o ? { ...y, hecho: r.ok, error: r.ok ? null : d.error } : y)) }))
  }

  const cambios = vista ? vista.cambios[alcance] : []

  return (
    <Dialog open={open} onOpenChange={(o) => (!o && vista && !resultado ? descartar() : onOpenChange(o))}>
      <DialogContent className="max-h-[92vh] w-[min(1200px,96vw)] max-w-none overflow-y-auto sm:max-w-none">
        <DialogHeader>
          <DialogTitle>Actualizar cartera · {cuentaNombre}</DialogTitle>
          <DialogDescription>Pegá la captura con Ctrl+V, arrastrala acá o elegí archivos. Si la cartera no entra en una pantalla, agregá todas las capturas: se juntan en una sola actualización.</DialogDescription>
        </DialogHeader>

        {resultado ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2 rounded-lg border border-exito-200 bg-exito-50 p-3 text-sm text-exito-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <b>Cartera actualizada.</b>{" "}
                {resultado.plan.esHistorica ? "Se guardó como valuación histórica (no cambió la cartera actual)." :
                  resultado.plan.esInicial ? "Quedó cargada la posición inicial." :
                  resultado.plan.movimientos ? `${resultado.plan.movimientos} cambio${resultado.plan.movimientos === 1 ? "" : "s"} de cantidad quedaron en Movimientos para clasificar.` : "Solo cambiaron las cotizaciones."}
              </div>
            </div>
            {resultado.otras_cuentas?.length > 0 && (
              <div className="rounded-lg border border-azul-200 bg-azul-50 p-3 text-sm">
                <div className="mb-2 font-semibold text-azul-900">Estos activos también están en otras carteras con una cotización más vieja. ¿Actualizo su valuación (sin tocar la cantidad)?</div>
                {resultado.otras_cuentas.map((o: any, k: number) => (
                  <div key={k} className="flex flex-wrap items-center gap-2 py-1">
                    <span className="font-semibold">{o.ticker}</span><span className="text-neutro-600">en {o.cuenta}: {numero(o.precio_actual ?? 0, 2, 6)} → {numero(o.precio_nuevo, 2, 6)}</span>
                    {o.hecho ? <span className="text-exito-700">Actualizado</span> : <Button size="sm" variant="outline" className="h-7" onClick={() => actualizarOtra(o)}>Actualizar</Button>}
                    {o.error && <span className="text-error-600">{o.error}</span>}
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-end"><Button onClick={() => onOpenChange(false)}>Listo</Button></div>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              onDragOver={(e) => { e.preventDefault(); setArrastrando(true) }} onDragLeave={() => setArrastrando(false)}
              onDrop={(e) => { e.preventDefault(); setArrastrando(false); subir([...e.dataTransfer.files]) }}
              className={cn("flex flex-wrap items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-5 text-sm", arrastrando ? "border-azul-400 bg-azul-50" : "border-neutro-300 bg-neutro-50")}>
              {leyendo ? <span className="flex items-center gap-2 text-azul-700"><Loader2 className="h-4 w-4 animate-spin" />Leyendo {leyendo}…</span> : <>
                <ClipboardPaste className="h-5 w-5 text-neutro-400" />
                <span className="text-neutro-600">{vista ? "Pegá o soltá otra captura de la misma cartera" : "Pegá (Ctrl+V) o soltá la captura acá"}</span>
                <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()}><FileUp className="mr-1.5 h-4 w-4" />Elegir archivos</Button>
                <input ref={inputRef} type="file" multiple hidden accept="image/png,image/jpeg,image/webp,application/pdf,.xlsx,.xls,.csv" onChange={(e) => { subir([...(e.target.files ?? [])]); e.target.value = "" }} />
              </>}
            </div>
            {vista && <div className="text-xs text-neutro-500">Archivos: {vista.archivos.map((a) => a.nombre).join(" · ")}{vista.plataforma ? ` · ${vista.plataforma}` : ""}{vista.comitente ? ` · comitente ${vista.comitente}` : ""}</div>}
            {error && <div className="flex items-center gap-2 rounded-lg bg-error-50 p-2.5 text-sm text-error-700"><XCircle className="h-4 w-4" />{error}</div>}

            {vista && <>
              {/* Avisos */}
              {vista.avisos.length > 0 && (
                <div className="space-y-1">
                  {vista.avisos.map((a, k) => (
                    <div key={k} className={cn("flex items-start gap-2 rounded-md px-2.5 py-1.5 text-[13px]",
                      a.nivel === "error" ? "bg-error-50 text-error-700" : a.nivel === "advertencia" ? "bg-ambar-50 text-ambar-800" : "bg-azul-50 text-azul-800")}>
                      {a.nivel === "info" ? <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}{a.mensaje}
                    </div>
                  ))}
                </div>
              )}

              {/* Datos de la valuación */}
              <div className="flex flex-wrap items-end gap-3 rounded-lg border border-neutro-200 p-3 text-sm">
                <label className="space-y-1"><span className="block text-xs font-semibold text-neutro-500">Fecha de la valuación</span>
                  <DateInputAR value={fechaVal} onChange={(v) => v && setFechaVal(v)} className="w-[130px]" /></label>
                <label className="space-y-1"><span className="block text-xs font-semibold text-neutro-500">Hora (hh:mm)</span>
                  <input value={horaVal} onChange={(e) => setHoraVal(e.target.value.replace(/[^\d:]/g, "").slice(0, 5))} placeholder="hh:mm" className="h-9 w-[80px] rounded-md border border-neutro-300 px-2" /></label>
                <label className="space-y-1"><span className="block text-xs font-semibold text-neutro-500">Tipo de cambio del bróker</span>
                  <InputMonto value={tc} onChange={setTc} decimales={2} soloPositivos className="h-9 w-[120px]" /></label>
                <div className="space-y-1">
                  <span className="block text-xs font-semibold text-neutro-500">¿Qué muestran las capturas?</span>
                  <div className="inline-flex rounded-lg bg-neutro-100 p-0.5 text-[13px] font-semibold">
                    {(["completa", "parcial"] as const).map((a) => (
                      <button key={a} type="button" onClick={() => setAlcance(a)} className={cn("rounded-md px-3 py-1", alcance === a ? "bg-white text-azul-700 shadow-sm" : "text-neutro-500")}>
                        {a === "completa" ? "Toda la cartera" : "Una parte"}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="ml-auto text-right text-[13px]">
                  <div>Suma de renglones: <b className="tabular-nums">{moneda(suma)}</b></div>
                  {vista.total_informado != null && <div>Total informado: <b className="tabular-nums">{moneda(vista.total_informado)}</b></div>}
                </div>
              </div>
              {alcance === "completa" && <div className="text-xs text-ambar-800">Con "Toda la cartera", lo que tenías y no aparece se toma como salido (venta, vencimiento, rescate o transferencia) y queda para clasificar. Si falta una captura, elegí "Una parte".</div>}

              {/* Renglones editables */}
              <div className="overflow-x-auto rounded-lg border border-neutro-200">
                <table className="w-full min-w-[980px] text-[13px]">
                  <thead className="bg-neutro-50 text-xs text-neutro-500">
                    <tr>{["Ticker", "Tipo", "Cantidad", "Precio", "Cada", "Importe ($)", "Costo informado", "Cambio", ""].map((h) => <th key={h} className="px-2 py-1.5 text-left font-semibold">{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {items.map((it, i) => {
                      const c = cambios.find((x) => x.ticker === it.ticker.toUpperCase())
                      return (
                        <tr key={i} className={cn("border-t border-neutro-100", it.confianza === "baja" && "bg-ambar-50/60")}>
                          <td className="px-2 py-1">
                            <input value={it.ticker} onChange={(e) => editar(i, { ticker: e.target.value.toUpperCase() })} className="h-8 w-[90px] rounded border border-neutro-300 px-1.5 font-semibold" />
                            <div className="max-w-[220px] truncate text-[11px] text-neutro-500" title={it.texto}>{it.nombre}{it.nuevo_en_catalogo && <span className="ml-1 font-semibold text-azul-600">· nuevo</span>}</div>
                          </td>
                          <td className="px-2 py-1">
                            <select value={it.tipo} onChange={(e) => editar(i, { tipo: e.target.value })} disabled={!it.nuevo_en_catalogo} className="h-8 rounded border border-neutro-300 px-1 disabled:bg-neutro-50">
                              {TIPOS.map((t) => <option key={t}>{t}</option>)}
                            </select>
                          </td>
                          <td className="px-2 py-1"><InputMonto value={it.cantidad} onChange={(v) => editar(i, { cantidad: v ?? 0 })} decimales={2} className="h-8 w-[130px]" /></td>
                          <td className="px-2 py-1"><InputMonto value={it.precio} onChange={(v) => editar(i, { precio: v })} decimales={2} className="h-8 w-[110px]" /></td>
                          <td className="px-2 py-1">
                            <select value={it.factor} onChange={(e) => editar(i, { factor: Number(e.target.value) })} className={cn("h-8 rounded border px-1", it.factor_cierra ? "border-neutro-300" : "border-ambar-400 bg-ambar-50")} title="Nominales por los que se cotiza el precio">
                              {[1, 10, 100, 1000, 10000].map((f) => <option key={f} value={f}>{numero(f, 0)}</option>)}
                            </select>
                          </td>
                          <td className="px-2 py-1"><InputMonto value={it.importe_ars} onChange={(v) => editar(i, { importe_ars: v ?? 0 })} decimales={2} className="h-8 w-[140px]" /></td>
                          <td className="px-2 py-1"><InputMonto value={it.costo_informado} onChange={(v) => editar(i, { costo_informado: v })} decimales={2} className="h-8 w-[110px]" /></td>
                          <td className="px-2 py-1">{c && <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", COLOR_CAMBIO[c.tipo])} title={c.mensaje}>{NOMBRE_CAMBIO[c.tipo]}{c.diferencia ? ` ${c.diferencia > 0 ? "+" : ""}${numero(c.diferencia, 0, 4)}` : ""}</span>}</td>
                          <td className="px-1"><button type="button" onClick={() => setItems((xs) => xs.filter((_, k) => k !== i))} className="text-neutro-400 hover:text-error-600" title="Quitar renglón"><Trash2 className="h-4 w-4" /></button></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {cambios.filter((c) => c.tipo === "cerrada" || c.tipo === "no_aparece").length > 0 && (
                <div className="text-[13px] text-neutro-600">{cambios.filter((c) => c.tipo === "cerrada" || c.tipo === "no_aparece").map((c) => <div key={c.ticker}>• {c.mensaje}</div>)}</div>
              )}
              {vista.ultima_valuacion && <div className="text-xs text-neutro-500">Última valuación de la cartera: {fechaHora(vista.ultima_valuacion)}{vista.es_historica ? ` · esta captura es del ${fecha(fechaVal)}: va al historial` : ""}</div>}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-neutro-200 pt-3">
                {problemas.length > 0 && <span className="mr-auto text-[13px] text-error-600">{problemas[0]}{problemas.length > 1 ? ` (y ${problemas.length - 1} más)` : ""}</span>}
                <Button variant="outline" onClick={descartar} disabled={aplicando}>Descartar</Button>
                <Button onClick={aplicar} disabled={aplicando || !!leyendo || problemas.length > 0}>{aplicando && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Confirmar y aplicar</Button>
              </div>
            </>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
