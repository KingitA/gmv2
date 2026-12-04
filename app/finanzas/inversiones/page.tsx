"use client"

// Finanzas → Inversiones (docs/inversiones/PLAN.md). Dónde está la plata invertida, cuánto rindió,
// qué se movió y qué se puede recuperar. Todos los números salen del backend (lib/inversiones):
// esta pantalla no calcula rentabilidad ni costos, solo los muestra y explica cuando no se pueden calcular.

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { AlertTriangle, ArrowDownToLine, ArrowLeft, BadgeInfo, Camera, Download, History, Loader2, Plus, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { InputMonto } from "@/components/ui/input-monto"
import { ImportarCarteraDialog } from "@/components/inversiones/importar-dialog"
import { OperacionDialog, type ModoOperacion } from "@/components/inversiones/operacion-dialog"
import { JarvisPanel, type JarvisPanelRef } from "@/components/playroom/jarvis-panel"
import { cn } from "@/lib/utils"
import { fecha, fechaCorta, fechaHora, hoyISO, moneda, numero, numeroPlano, porcentaje } from "@/lib/formato"

type R = any
const PESTANAS = [
  ["resumen", "Resumen"], ["carteras", "Carteras"], ["activos", "Activos"], ["movimientos", "Movimientos"], ["rendimientos", "Rendimientos"],
  ["liquidez", "Liquidez y vencimientos"], ["historial", "Historial"], ["ia", "Análisis IA"], ["config", "Configuración"],
] as const
type Pestana = (typeof PESTANAS)[number][0]
const PERIODOS: [string, string][] = [
  ["hoy", "Hoy"], ["ultimos_7_dias", "7 días"], ["ultimos_30_dias", "30 días"], ["mes_actual", "Mes actual"], ["mes_anterior", "Mes anterior"],
  ["ultimos_3_meses", "3 meses"], ["ultimos_6_meses", "6 meses"], ["anio_actual", "Año"], ["ultimos_12_meses", "12 meses"], ["inicio", "Desde el inicio"],
]
const NOMBRE_TIPO_MOV: Record<string, string> = {
  POSICION_INICIAL: "Posición inicial", COMPRA: "Compra", VENTA: "Venta", SUSCRIPCION: "Suscripción", RESCATE: "Rescate", INGRESO_INFERIDO: "Entró (captura)",
  EGRESO_INFERIDO: "Salió (captura)", AJUSTE: "Ajuste", INTERES: "Intereses", DIVIDENDO: "Dividendos", AMORTIZACION: "Amortización", RENDIMIENTO: "Rendimiento",
  GASTO: "Gasto", COMISION: "Comisión", APORTE: "Aporte", RETIRO: "Retiro", TRANSFERENCIA_ENTRADA: "Transferencia recibida", TRANSFERENCIA_SALIDA: "Transferencia enviada", VENCIMIENTO: "Vencimiento",
}
const TRAMOS: [string, string][] = [["inmediata", "Disponible ya"], ["24h", "Hasta 24 h"], ["48h", "Hasta 48 h"], ["mas", "Más de 48 h"], ["restringida", "Con restricciones"], ["sin_dato", "Sin plazo cargado"]]
const COLORES = ["#4549B5", "#22A9C9", "#B47C0F", "#15805A", "#C8641A", "#7C7FD0", "#545871", "#D2364B"]
const corto = (n: number) => { const a = Math.abs(n), s = n < 0 ? "-" : ""; return a >= 1e6 ? `${s}$${numero(a / 1e6, 1)} M` : a >= 1e3 ? `${s}$${numero(a / 1e3, 0)} K` : moneda(n, 0) }
const signo = (v: number | null | undefined) => (v == null ? "text-neutro-400" : v < 0 ? "text-error-600" : v > 0 ? "text-exito-700" : "text-neutro-700")

async function post(body: any) {
  const r = await fetch("/api/finanzas/inversiones/acciones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.error ?? "No se pudo")
  return d
}

export default function InversionesPage() {
  const [pestana, setPestana] = useState<Pestana>("resumen")
  const [periodo, setPeriodo] = useState("ultimos_12_meses")
  const [data, setData] = useState<R | null>(null)
  const [error, setError] = useState<{ msg: string; migracion?: boolean } | null>(null)
  const [cargando, setCargando] = useState(true)
  const [importar, setImportar] = useState<{ id: string; nombre: string } | null>(null)
  const [op, setOp] = useState<ModoOperacion | null>(null)
  const [bancos, setBancos] = useState<{ id: string; nombre: string }[]>([])
  const [usd, setUsd] = useState(false)

  const cargar = async () => {
    setCargando(true)
    const r = await fetch(`/api/finanzas/inversiones?periodo=${periodo}`)
    const d = await r.json().catch(() => ({}))
    if (!r.ok) setError({ msg: d.error ?? "No se pudo cargar", migracion: d.falta_migracion })
    else { setData(d); setError(null) }
    setCargando(false)
  }
  useEffect(() => { cargar() }, [periodo]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    fetch("/api/finanzas/cajas").then((r) => r.json()).then((d) => setBancos((d.cuentas ?? []).filter((c: any) => c.grupo === "BANCOS").map((c: any) => ({ id: c.cuenta_id, nombre: c.nombre })))).catch(() => {})
  }, [])

  if (error) return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <Link href="/finanzas" className="mb-4 inline-flex items-center gap-1 text-sm text-azul-600"><ArrowLeft className="h-4 w-4" />Finanzas</Link>
      <div className="rounded-xl border border-ambar-200 bg-ambar-50 p-5 text-ambar-900">
        <b>{error.migracion ? "Falta instalar el módulo de inversiones en la base." : "No se pudo cargar."}</b>
        <div className="mt-1 text-sm">{error.msg}</div>
      </div>
    </div>
  )
  if (!data) return <div className="flex h-[60vh] items-center justify-center text-neutro-500"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Cargando inversiones…</div>
  const t = data.totales
  const capturables = data.cuentas.filter((c: R) => !c.archivada && c.metodo_actualizacion !== "banco")

  return (
    <div className="mx-auto w-full max-w-[1700px] space-y-4 px-4 py-4 sm:px-6">
      {/* Encabezado + acciones rápidas */}
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/finanzas" className="text-neutro-400 hover:text-azul-600"><ArrowLeft className="h-5 w-5" /></Link>
        <h1 className="mr-2 text-2xl font-bold tracking-tight text-azul-900">Inversiones</h1>
        <span className="text-xs text-neutro-500">{t.ultima_actualizacion ? `Actualizado ${fechaHora(t.ultima_actualizacion)}` : "Sin valuaciones todavía"}</span>
        {t.desactualizado && <span className="rounded-full bg-ambar-50 px-2 py-0.5 text-xs font-semibold text-ambar-800">Hay carteras desactualizadas</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" className="h-9 gap-1.5" onClick={() => setImportar(capturables.find((c: R) => c.metodo_actualizacion === "captura") ?? capturables[0])}><Camera className="h-4 w-4" />Pegar captura</Button>
          <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => setOp({ modo: "operacion" })}><Plus className="h-4 w-4" />Registrar operación</Button>
          <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => setOp({ modo: "retiro" })}><ArrowDownToLine className="h-4 w-4" />Retirar a banco</Button>
          <Button size="sm" variant="ghost" className="h-9" onClick={cargar} disabled={cargando}><RefreshCw className={cn("h-4 w-4", cargando && "animate-spin")} /></Button>
        </div>
      </div>

      {/* Pestañas */}
      <div className="-mx-1 flex gap-1 overflow-x-auto border-b border-neutro-200 px-1">
        {PESTANAS.map(([k, l]) => (
          <button key={k} type="button" onClick={() => setPestana(k)}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-semibold", pestana === k ? "border-azul-600 text-azul-700" : "border-transparent text-neutro-500 hover:text-neutro-800")}>
            {l}{k === "movimientos" && data.pendientes.length ? <span className="ml-1 rounded-full bg-ambar-100 px-1.5 text-[11px] text-ambar-800">{data.pendientes.length}</span> : null}
          </button>
        ))}
      </div>

      {(pestana === "resumen" || pestana === "rendimientos") && (
        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          <span className="text-neutro-500">Período:</span>
          {PERIODOS.map(([k, l]) => <button key={k} type="button" onClick={() => setPeriodo(k)} className={cn("rounded-full border px-2.5 py-0.5 font-semibold", periodo === k ? "border-azul-300 bg-azul-50 text-azul-700" : "border-neutro-200 text-neutro-500")}>{l}</button>)}
          <span className="ml-2 text-xs text-neutro-500">{data.rentabilidad.desde ? `Datos del ${fecha(data.rentabilidad.desde)} al ${fecha(data.rentabilidad.hasta)}` : "Sin valuaciones en el período"}</span>
        </div>
      )}

      {pestana === "resumen" && <Resumen data={data} usd={usd} setUsd={setUsd} irA={setPestana} />}
      {pestana === "carteras" && <Carteras data={data} onImportar={setImportar} onOp={setOp} />}
      {pestana === "activos" && <Activos data={data} onOp={setOp} />}
      {pestana === "movimientos" && <Movimientos data={data} onOp={setOp} />}
      {pestana === "rendimientos" && <Rendimientos data={data} />}
      {pestana === "liquidez" && <Liquidez data={data} recargar={cargar} />}
      {pestana === "historial" && <Historial data={data} recargar={cargar} />}
      {pestana === "ia" && <AnalisisIA />}
      {pestana === "config" && <Configuracion data={data} bancos={bancos} recargar={cargar} />}

      {importar && <ImportarCarteraDialog open={!!importar} onOpenChange={(o) => { if (!o) { setImportar(null); cargar() } }} cuentaId={importar.id} cuentaNombre={importar.nombre} onAplicada={() => {}} />}
      <OperacionDialog abierto={op} onClose={() => setOp(null)} cuentas={data.cuentas} instrumentos={data.instrumentos} bancos={bancos} onGuardado={cargar} />
    </div>
  )
}

// ─── Piezas chicas ───────────────────────────────────────────────────────────

function Kpi({ titulo, valor, nota, tono, ayuda }: { titulo: string; valor: React.ReactNode; nota?: React.ReactNode; tono?: string; ayuda?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-neutro-200 bg-white px-3.5 py-3" title={ayuda}>
      <div className="text-xs font-semibold text-neutro-500">{titulo}</div>
      <div className={cn("text-[20px] font-extrabold leading-tight tracking-tight tabular-nums text-azul-900", tono)}>{valor}</div>
      {nota && <div className="mt-0.5 text-[11px] text-neutro-500">{nota}</div>}
    </div>
  )
}
const NoCalc = ({ motivo }: { motivo?: string | null }) => <span className="text-base font-semibold text-neutro-400" title={motivo ?? undefined}>no disponible</span>

function Barras({ titulo, filas, max = 8 }: { titulo: string; filas: { nombre: string; valor: number; pct: number }[]; max?: number }) {
  const vis = filas.slice(0, max), resto = filas.slice(max)
  const lista = resto.length ? [...vis, { nombre: `Otros (${resto.length})`, valor: resto.reduce((t, x) => t + x.valor, 0), pct: resto.reduce((t, x) => t + x.pct, 0) }] : vis
  return (
    <section className="rounded-xl border border-neutro-200 bg-white p-4">
      <h3 className="mb-2 text-sm font-bold text-azul-900">{titulo}</h3>
      {!lista.length && <div className="text-sm text-neutro-400">Sin datos</div>}
      <div className="space-y-1.5">
        {lista.map((f, i) => (
          <div key={f.nombre} title={`${f.nombre}: ${moneda(f.valor, 0)} (${porcentaje(f.pct)})`}>
            <div className="flex justify-between text-[12px]"><span className="truncate text-neutro-700">{f.nombre}</span><span className="tabular-nums text-neutro-500">{porcentaje(f.pct, 1)}</span></div>
            <div className="h-2 rounded-full bg-neutro-100"><div className="h-2 rounded-full" style={{ width: `${Math.max(1, Math.min(100, f.pct))}%`, background: COLORES[i % COLORES.length] }} /></div>
          </div>
        ))}
      </div>
    </section>
  )
}

// ─── Resumen ─────────────────────────────────────────────────────────────────

function Resumen({ data, usd, setUsd, irA }: { data: R; usd: boolean; setUsd: (v: boolean) => void; irA: (p: Pestana) => void }) {
  const t = data.totales, r = data.rentabilidad
  const serie = data.evolucion.map((e: R) => ({ ...e, valor: usd ? e.total_usd : e.total_ars }))
  const faltaUsd = usd && serie.some((e: R) => e.valor == null)
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-5">
        <Kpi titulo="Patrimonio invertido" valor={moneda(t.patrimonio_ars, 0)} nota={t.mp_contado_en_bancos_ars ? `Incluye Mercado Pago ${moneda(t.mp_contado_en_bancos_ars, 0)} (ya está en Bancos)` : "Solo fondos de la distribuidora"} />
        <Kpi titulo="En dólares" valor={t.patrimonio_usd != null ? `US$ ${numero(t.patrimonio_usd, 0)}` : <NoCalc motivo="Falta un tipo de cambio" />} nota={t.tipo_cambio ? `TC ${numero(t.tipo_cambio.valor, 2)} del ${fecha(t.tipo_cambio.fecha)}` : "Sin tipo de cambio cargado"} />
        <Kpi titulo="Líquido en las cuentas" valor={moneda(t.liquidez_ars, 0)} nota={`Colocado en instrumentos: ${moneda(t.colocado_ars, 0)}`} />
        <Kpi titulo="Resultado no realizado" valor={t.resultado_no_realizado_ars == null ? <NoCalc /> : moneda(t.resultado_no_realizado_ars, 0)} tono={signo(t.resultado_no_realizado_ars)}
          nota={t.costo_cubre_pct != null ? `Sobre el ${numero(t.costo_cubre_pct, 0)} % de lo colocado (el resto no tiene costo conocido)` : undefined} ayuda="Valuación actual menos costo conocido" />
        <Kpi titulo="Costo de adquisición conocido" valor={moneda(t.costo_conocido_ars, 0)} />
        <Kpi titulo="Resultado realizado" valor={moneda(t.resultado_realizado_ars, 0)} tono={signo(t.resultado_realizado_ars)} nota="Ventas y rescates confirmados con precio" />
        <Kpi titulo="Intereses, dividendos y rendimientos" valor={moneda(t.cobrado_ars, 0)} nota="Cobrados (incluye rendimientos de MP del período)" />
        <Kpi titulo={`Resultado del período`} valor={r.resultado_ars == null ? <NoCalc motivo={r.twr_motivo} /> : moneda(r.resultado_ars, 0)} tono={signo(r.resultado_ars)}
          nota={r.resultado_ars != null ? `Sin contar aportes/retiros (${moneda(r.flujos_netos, 0)})` : r.twr_motivo} />
        <Kpi titulo="Rentabilidad (TWR)" valor={r.twr_pct == null ? <NoCalc motivo={r.twr_motivo} /> : porcentaje(r.twr_pct, 2)} tono={signo(r.twr_pct)}
          nota={<>{r.twr_usd_pct != null ? `En dólares: ${porcentaje(r.twr_usd_pct, 2)}` : `En dólares: ${r.twr_usd_motivo ?? "—"}`}{r.estimada ? " · estimada" : ""}</>} ayuda={r.metodo} />
        <Kpi titulo="Variación vs valuación anterior" valor={t.variacion_ars == null ? "—" : moneda(t.variacion_ars, 0)} tono={signo(t.variacion_ars)} nota={t.variacion_desde ? `Desde el ${fecha(t.variacion_desde)} (incluye aportes y retiros)` : undefined} />
      </div>
      {r.avisos?.length > 0 && <div className="flex items-start gap-2 rounded-lg bg-ambar-50 px-3 py-2 text-[13px] text-ambar-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{r.avisos.join(" ")} <button className="ml-1 font-semibold underline" onClick={() => irA("movimientos")}>Clasificar</button></div>}

      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-bold text-azul-900">Evolución del patrimonio invertido</h3>
          <div className="ml-auto inline-flex rounded-lg bg-neutro-100 p-0.5 text-[12px] font-semibold">
            {[false, true].map((v) => <button key={String(v)} type="button" onClick={() => setUsd(v)} className={cn("rounded-md px-2.5 py-0.5", usd === v ? "bg-white text-azul-700 shadow-sm" : "text-neutro-500")}>{v ? "US$" : "$"}</button>)}
          </div>
        </div>
        {serie.length < 2 ? <div className="py-10 text-center text-sm text-neutro-400">Hace falta más de una valuación para ver la evolución. Se arma sola con cada actualización.</div> : (
          <div className="h-[260px]">
            <ResponsiveContainer>
              <AreaChart data={serie} margin={{ left: 8, right: 8, top: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                <XAxis dataKey="fecha" tickFormatter={(v) => fechaCorta(v)} tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v) => (usd ? `US$${numero(v / 1000, 0)}K` : corto(v))} tick={{ fontSize: 11 }} width={70} />
                <Tooltip formatter={(v: any) => (v == null ? "—" : usd ? `US$ ${numero(v, 0)}` : moneda(v, 0))} labelFormatter={(l) => `Valuación al ${fecha(l)} (última conocida de cada cuenta)`} />
                <Area type="stepAfter" dataKey="valor" stroke="#4549B5" fill="#4549B5" fillOpacity={0.12} strokeWidth={2} connectNulls={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {faltaUsd && <div className="text-xs text-neutro-500">Algunas fechas no tienen tipo de cambio: no se convierten (no se usa el de hoy para el pasado).</div>}
      </section>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Barras titulo="Por tipo de instrumento" filas={data.distribucion.tipo} />
        <Barras titulo="Por cuenta" filas={data.distribucion.cuenta} />
        <Barras titulo="Por emisor" filas={data.distribucion.emisor} />
        <Barras titulo="Exposición por moneda" filas={data.distribucion.moneda} />
      </div>
      <Barras titulo="Concentración por activo" filas={data.distribucion.activo} max={12} />

      {data.alertas.length > 0 && (
        <section className="rounded-xl border border-neutro-200 bg-white p-4">
          <h3 className="mb-2 text-sm font-bold text-azul-900">Alertas</h3>
          <div className="grid gap-1.5 md:grid-cols-2">
            {data.alertas.map((a: R) => (
              <div key={a.clave} className={cn("rounded-md px-2.5 py-1.5 text-[13px]", a.nivel === "advertencia" ? "bg-ambar-50 text-ambar-900" : "bg-azul-50 text-azul-900")}>
                <b>{a.titulo}</b> <span className="text-neutro-600">· {a.detalle}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

// ─── Carteras ────────────────────────────────────────────────────────────────

function Carteras({ data, onImportar, onOp }: { data: R; onImportar: (c: { id: string; nombre: string }) => void; onOp: (m: ModoOperacion) => void }) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {data.cuentas.filter((c: R) => !c.archivada).map((c: R) => (
        <div key={c.id} className="flex flex-col rounded-xl border border-neutro-200 bg-white p-4">
          <div className="flex items-start gap-2">
            <div className="min-w-0">
              <div className="truncate font-bold text-azul-900">{c.nombre}</div>
              <div className="text-xs text-neutro-500">Titular: {c.titular ?? "—"} · Custodia: {c.custodio ?? "—"} · Dueño: {c.propietario_economico}{!c.es_propia && " (no suma)"}</div>
            </div>
            {c.desactualizada && <span className="ml-auto shrink-0 rounded-full bg-ambar-50 px-2 py-0.5 text-[11px] font-semibold text-ambar-800">Desactualizada</span>}
          </div>
          <div className="mt-2 text-2xl font-extrabold tabular-nums text-azul-900">{moneda(c.total_ars, 0)}</div>
          <div className="text-xs text-neutro-500">{c.total_usd != null ? `US$ ${numero(c.total_usd, 0)} · ` : ""}{c.ultima_valuacion ? `al ${fechaHora(c.ultima_valuacion)}` : "sin valuaciones"}</div>
          <div className="mt-2 space-y-0.5 text-[13px]">
            <div className="flex justify-between"><span className="text-neutro-600">Líquido</span><b className="tabular-nums">{moneda(c.liquidez_ars, 0)}</b></div>
            {!c.contado_en_bancos && <div className="flex justify-between"><span className="text-neutro-600">Resultado no realizado</span><b className={cn("tabular-nums", signo(c.resultado_no_realizado_ars))}>{c.resultado_no_realizado_ars == null ? "no calculable" : moneda(c.resultado_no_realizado_ars, 0)}</b></div>}
            {c.variacion_ars != null && <div className="flex justify-between"><span className="text-neutro-600">Vs. valuación anterior</span><b className={cn("tabular-nums", signo(c.variacion_ars))}>{moneda(c.variacion_ars, 0)}</b></div>}
            {!c.contado_en_bancos && <div className="flex justify-between"><span className="text-neutro-600">Activos</span><b>{c.posiciones}</b></div>}
            {c.contado_en_bancos && <div className="rounded bg-azul-50 px-2 py-1 text-[12px] text-azul-800">Es la cuenta de Mercado Pago de Bancos: su saldo sale de ahí y no se suma dos veces. Acá se miden sus rendimientos.</div>}
          </div>
          <div className="mt-auto flex flex-wrap gap-2 pt-3">
            {!c.contado_en_bancos && <Button size="sm" className="h-8 gap-1" onClick={() => onImportar({ id: c.id, nombre: c.nombre })}><Camera className="h-3.5 w-3.5" />Actualizar con captura</Button>}
            {!c.contado_en_bancos && <Button size="sm" variant="outline" className="h-8" onClick={() => onOp({ modo: "operacion", cuentaId: c.id })}>Operación</Button>}
            {!c.contado_en_bancos && <Button size="sm" variant="outline" className="h-8" onClick={() => onOp({ modo: "retiro", cuentaId: c.id })}>Retirar</Button>}
          </div>
        </div>
      ))}
    </div>
  )
}

// ─── Activos (tabla consolidada) ─────────────────────────────────────────────

const COLUMNAS: { k: string; l: string; f?: (p: R) => React.ReactNode; num?: boolean; csv?: (p: R) => string }[] = [
  { k: "ticker", l: "Ticker", f: (p) => <Link href={`/finanzas/inversiones/activo/${p.instrumento_id}`} className="font-semibold text-azul-700 hover:underline">{p.ticker}</Link> },
  { k: "nombre", l: "Instrumento", f: (p) => <span className="block max-w-[260px] truncate" title={p.nombre}>{p.nombre}</span> },
  { k: "cuenta", l: "Cuenta" }, { k: "tipo", l: "Tipo" },
  { k: "cantidad", l: "Cantidad", num: true, f: (p) => numero(p.cantidad, 0, 4), csv: (p) => numeroPlano(p.cantidad, 4) },
  { k: "ppc", l: "Precio prom. compra", num: true, f: (p) => (p.ppc == null ? "—" : numero(p.ppc, 2, 4)), csv: (p) => numeroPlano(p.ppc, 4) },
  { k: "precio", l: "Precio actual", num: true, f: (p) => (p.precio == null ? "—" : numero(p.precio, 2, 6)), csv: (p) => numeroPlano(p.precio, 6) },
  { k: "costo_ars", l: "Capital invertido conocido", num: true, f: (p) => (p.costo_ars == null ? "—" : moneda(p.costo_ars, 0)), csv: (p) => numeroPlano(p.costo_ars) },
  { k: "valuacion_ars", l: "Valuación", num: true, f: (p) => moneda(p.valuacion_ars, 0), csv: (p) => numeroPlano(p.valuacion_ars) },
  { k: "resultado_ars", l: "Resultado $", num: true, f: (p) => <span className={signo(p.resultado_ars)}>{p.resultado_ars == null ? "—" : moneda(p.resultado_ars, 0)}</span>, csv: (p) => numeroPlano(p.resultado_ars) },
  { k: "valuacion_usd", l: "Valuación US$", num: true, f: (p) => (p.valuacion_usd == null ? "—" : numero(p.valuacion_usd, 0)), csv: (p) => numeroPlano(p.valuacion_usd) },
  { k: "resultado_pct", l: "Rentab. %", num: true, f: (p) => <span className={signo(p.resultado_pct)}>{p.resultado_pct == null ? "—" : porcentaje(p.resultado_pct, 2)}</span>, csv: (p) => numeroPlano(p.resultado_pct) },
  { k: "participacion_pct", l: "% cartera", num: true, f: (p) => porcentaje(p.participacion_pct, 2), csv: (p) => numeroPlano(p.participacion_pct) },
  { k: "precio_at", l: "Últ. actualización", f: (p) => (p.precio_at ? fechaCorta(p.precio_at) : "—"), csv: (p) => (p.precio_at ? fecha(p.precio_at) : "") },
  { k: "vencimiento", l: "Próx. vencimiento", f: (p) => (p.proximo_flujo ? `${fecha(p.proximo_flujo.fecha)} (${p.proximo_flujo.tipo.toLowerCase()})` : p.vencimiento ? fecha(p.vencimiento) : "—"), csv: (p) => (p.vencimiento ? fecha(p.vencimiento) : "") },
]

function Activos({ data, onOp }: { data: R; onOp: (m: ModoOperacion) => void }) {
  const [q, setQ] = useState("")
  const [orden, setOrden] = useState<{ k: string; asc: boolean }>({ k: "valuacion_ars", asc: false })
  const [agrupar, setAgrupar] = useState<"" | "cuenta" | "ticker" | "emisor" | "tipo">("")
  const [cerradas, setCerradas] = useState(false)
  const [consolidar, setConsolidar] = useState(false)
  const [ocultas, setOcultas] = useState<Set<string>>(new Set(["valuacion_usd", "nombre"]))
  const [tipo, setTipo] = useState("")

  const filas = useMemo(() => {
    let xs: R[] = cerradas ? data.cerradas : data.posiciones
    if (consolidar && !cerradas) {
      const m = new Map<string, R>()
      for (const p of xs) {
        const a = m.get(p.instrumento_id)
        if (!a) { m.set(p.instrumento_id, { ...p, cuenta: p.cuenta }); continue }
        a.cuenta = `${a.cuenta}, ${p.cuenta}`; a.cantidad += p.cantidad; a.valuacion_ars += p.valuacion_ars
        a.valuacion_usd = a.valuacion_usd != null && p.valuacion_usd != null ? a.valuacion_usd + p.valuacion_usd : null
        a.costo_ars = a.costo_ars != null && p.costo_ars != null ? a.costo_ars + p.costo_ars : null
        a.resultado_ars = a.costo_ars != null ? a.valuacion_ars - a.costo_ars : null
        a.resultado_pct = a.costo_ars ? (a.resultado_ars / a.costo_ars) * 100 : null
        a.ppc = a.costo_ars != null && a.cantidad ? (a.costo_ars * a.factor) / a.cantidad : null
        a.participacion_pct += p.participacion_pct
      }
      xs = [...m.values()]
    }
    const s = q.trim().toLowerCase()
    if (s) xs = xs.filter((p) => `${p.ticker} ${p.nombre} ${p.cuenta} ${p.emisor ?? ""}`.toLowerCase().includes(s))
    if (tipo) xs = xs.filter((p) => p.tipo === tipo)
    return [...xs].sort((a, b) => {
      const va = a[orden.k], vb = b[orden.k]
      const c = typeof va === "number" || typeof vb === "number" ? (Number(va ?? -Infinity) - Number(vb ?? -Infinity)) : String(va ?? "").localeCompare(String(vb ?? ""))
      return orden.asc ? c : -c
    })
  }, [data, q, orden, cerradas, consolidar, tipo])

  const grupos = useMemo(() => {
    if (!agrupar) return [{ clave: "", filas }]
    const m = new Map<string, R[]>()
    for (const p of filas) { const k = String(p[agrupar] ?? "Sin dato"); m.set(k, [...(m.get(k) ?? []), p]) }
    return [...m].map(([clave, fs]) => ({ clave, filas: fs })).sort((a, b) => b.filas.reduce((t, x) => t + x.valuacion_ars, 0) - a.filas.reduce((t, x) => t + x.valuacion_ars, 0))
  }, [filas, agrupar])

  const cols = COLUMNAS.filter((c) => !ocultas.has(c.k))
  const exportar = () => {
    const enc = COLUMNAS.map((c) => c.l).join(";")
    const lineas = filas.map((p) => COLUMNAS.map((c) => (c.csv ? c.csv(p) : String(p[c.k] ?? "")).replace(/;/g, ",")).join(";"))
    const blob = new Blob(["﻿" + [enc, ...lineas].join("\r\n")], { type: "text/csv;charset=utf-8" })
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `inversiones-${hoyISO()}.csv`; a.click()
  }
  const tipos = [...new Set([...data.posiciones, ...data.cerradas].map((p: R) => p.tipo))] as string[]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar ticker, nombre, cuenta, emisor…" className="h-9 w-[260px] rounded-md border border-neutro-300 px-2" />
        <select value={tipo} onChange={(e) => setTipo(e.target.value)} className="h-9 rounded-md border border-neutro-300 px-2"><option value="">Todos los tipos</option>{tipos.map((t) => <option key={t}>{t}</option>)}</select>
        <select value={agrupar} onChange={(e) => setAgrupar(e.target.value as any)} className="h-9 rounded-md border border-neutro-300 px-2">
          <option value="">Sin agrupar</option><option value="cuenta">Agrupar por cuenta</option><option value="ticker">Agrupar por instrumento</option><option value="emisor">Agrupar por emisor</option><option value="tipo">Agrupar por tipo</option>
        </select>
        <label className="flex items-center gap-1"><input type="checkbox" checked={consolidar} onChange={(e) => setConsolidar(e.target.checked)} />Sumar un mismo activo de todas las cuentas</label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={cerradas} onChange={(e) => setCerradas(e.target.checked)} />Posiciones cerradas</label>
        <details className="relative">
          <summary className="cursor-pointer rounded-md border border-neutro-300 px-2 py-1.5">Columnas</summary>
          <div className="absolute z-10 mt-1 grid w-56 gap-1 rounded-md border border-neutro-200 bg-white p-2 shadow">
            {COLUMNAS.map((c) => <label key={c.k} className="flex items-center gap-1.5"><input type="checkbox" checked={!ocultas.has(c.k)} onChange={() => setOcultas((s) => { const n = new Set(s); n.has(c.k) ? n.delete(c.k) : n.add(c.k); return n })} />{c.l}</label>)}
          </div>
        </details>
        <Button size="sm" variant="outline" className="ml-auto h-9 gap-1.5" onClick={exportar}><Download className="h-4 w-4" />Excel (CSV)</Button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-neutro-200 bg-white">
        <table className="w-full min-w-[1100px] text-[13px]">
          <thead className="bg-neutro-50 text-xs text-neutro-500">
            <tr>{cols.map((c) => (
              <th key={c.k} className={cn("cursor-pointer select-none px-2 py-2 font-semibold", c.num ? "text-right" : "text-left")} onClick={() => setOrden((o) => ({ k: c.k, asc: o.k === c.k ? !o.asc : false }))}>
                {c.l}{orden.k === c.k ? (orden.asc ? " ▲" : " ▼") : ""}
              </th>))}<th /></tr>
          </thead>
          <tbody>
            {grupos.map((g) => (
              <FilasGrupo key={g.clave} g={g} cols={cols} onOp={onOp} />
            ))}
            {!filas.length && <tr><td colSpan={cols.length + 1} className="py-8 text-center text-neutro-400">Sin activos</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-neutro-500">Precio promedio de compra y resultado: por precio promedio ponderado. "—" = costo desconocido (no se inventa). Los precios de bonos y ON son cada 100 nominales cuando así cotizan.</div>
    </div>
  )
}

function FilasGrupo({ g, cols, onOp }: { g: { clave: string; filas: R[] }; cols: typeof COLUMNAS; onOp: (m: ModoOperacion) => void }) {
  return <>
    {g.clave && <tr className="border-t border-neutro-200 bg-azul-50/40"><td colSpan={cols.length + 1} className="px-2 py-1.5 font-bold text-azul-900">{g.clave} <span className="font-normal text-neutro-500">· {moneda(g.filas.reduce((t, x) => t + x.valuacion_ars, 0), 0)}</span></td></tr>}
    {g.filas.map((p) => (
      <tr key={`${p.cuenta_id}:${p.instrumento_id}`} className="border-t border-neutro-100 hover:bg-neutro-50">
        {cols.map((c) => <td key={c.k} className={cn("px-2 py-1.5", c.num && "text-right tabular-nums")}>{c.f ? c.f(p) : p[c.k] ?? "—"}</td>)}
        <td className="px-2 text-right">{!p.cerrada && p.tipo !== "MONEDA" && !String(p.cuenta).includes(",") && <button className="text-xs font-semibold text-azul-600 hover:underline" onClick={() => onOp({ modo: "precio", cuentaId: p.cuenta_id, posicion: p })}>Cotización</button>}</td>
      </tr>
    ))}
  </>
}

// ─── Movimientos ─────────────────────────────────────────────────────────────

function Movimientos({ data, onOp }: { data: R; onOp: (m: ModoOperacion) => void }) {
  const [cuenta, setCuenta] = useState("")
  const pend = data.pendientes.filter((m: R) => !cuenta || m.cuenta_id === cuenta)
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold text-azul-900">Pendientes de clasificar</h3>
          <span className="text-xs text-neutro-500">Cambios de cantidad que detectó una captura. La cartera ya está valuada con ellos; falta decir qué fueron.</span>
          <select value={cuenta} onChange={(e) => setCuenta(e.target.value)} className="ml-auto h-8 rounded-md border border-neutro-300 px-2 text-[13px]"><option value="">Todas las cuentas</option>{data.cuentas.map((c: R) => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select>
        </div>
        {!pend.length ? <div className="py-4 text-sm text-neutro-400">No hay nada pendiente.</div> : (
          <table className="w-full text-[13px]">
            <thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Fecha</th><th className="text-left">Cuenta</th><th className="text-left">Activo</th><th className="text-left">Qué pasó</th><th className="text-right">Cantidad</th><th className="text-right">Precio captura</th><th /></tr></thead>
            <tbody>{pend.map((m: R) => (
              <tr key={m.id} className="border-t border-neutro-100">
                <td className="py-1.5">{fecha(m.fecha)}{!m.fecha_exacta && <span className="text-neutro-400" title="Fecha de la captura, no de la operación"> ~</span>}</td>
                <td>{m.cuenta}</td><td className="font-semibold">{m.ticker}</td><td>{NOMBRE_TIPO_MOV[m.tipo]}</td>
                <td className={cn("text-right tabular-nums", Number(m.cantidad) < 0 ? "text-error-600" : "text-exito-700")}>{Number(m.cantidad) > 0 ? "+" : ""}{numero(m.cantidad, 0, 4)}</td>
                <td className="text-right tabular-nums text-neutro-500">{m.precio != null ? numero(m.precio, 2, 6) : "—"}</td>
                <td className="text-right"><Button size="sm" variant="outline" className="h-7" onClick={() => onOp({ modo: "clasificar", movimiento: m })}>Clasificar</Button></td>
              </tr>))}</tbody>
          </table>
        )}
      </section>
      <MovimientosTodos data={data} cuenta={cuenta} />
    </div>
  )
}

function MovimientosTodos({ data, cuenta }: { data: R; cuenta: string }) {
  const [movs, setMovs] = useState<R[] | null>(null)
  const [instr, setInstr] = useState("")
  useEffect(() => {
    if (!instr) { setMovs(null); return }
    post({ accion: "activo", id: instr }).then((d) => setMovs(d.movimientos)).catch(() => setMovs([]))
  }, [instr])
  const lista = (movs ?? []).filter((m: R) => !cuenta || m.cuenta_id === cuenta).reverse()
  return (
    <section className="rounded-xl border border-neutro-200 bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold text-azul-900">Historial de movimientos por activo</h3>
        <select value={instr} onChange={(e) => setInstr(e.target.value)} className="ml-auto h-8 rounded-md border border-neutro-300 px-2 text-[13px]">
          <option value="">Elegí un activo…</option>{data.instrumentos.map((i: R) => <option key={i.id} value={i.id}>{i.ticker} · {i.nombre}</option>)}
        </select>
      </div>
      {movs == null ? <div className="text-sm text-neutro-400">Elegí un activo para ver compras, ventas, transferencias, ajustes y cobros (con quién y cuándo).</div> : <TablaMovs movs={lista} />}
    </section>
  )
}

function TablaMovs({ movs }: { movs: R[] }) {
  if (!movs.length) return <div className="text-sm text-neutro-400">Sin movimientos</div>
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-[13px]">
        <thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Fecha</th><th className="text-left">Cuenta</th><th className="text-left">Tipo</th><th className="text-left">Estado</th><th className="text-right">Cantidad</th><th className="text-right">Precio</th><th className="text-right">Importe $</th><th className="text-right">Resultado</th><th className="text-left">Notas</th></tr></thead>
        <tbody>{movs.map((m: R) => (
          <tr key={m.id} className={cn("border-t border-neutro-100", m.estado === "anulado" && "text-neutro-400 line-through")}>
            <td className="py-1.5">{fecha(m.fecha)}</td><td>{m.cuenta}</td><td>{NOMBRE_TIPO_MOV[m.tipo] ?? m.tipo}</td>
            <td>{m.estado === "confirmado" ? "Confirmado" : m.estado === "anulado" ? "Anulado" : "Pendiente"}</td>
            <td className="text-right tabular-nums">{m.cantidad != null ? numero(m.cantidad, 0, 4) : "—"}</td>
            <td className="text-right tabular-nums">{m.precio != null ? `${numero(m.precio, 2, 6)}${m.precio_es_referencia ? " (ref.)" : ""}` : "—"}</td>
            <td className="text-right tabular-nums">{m.importe_ars != null ? moneda(m.importe_ars, 0) : "—"}</td>
            <td className={cn("text-right tabular-nums", signo(m.resultado_realizado_ars))}>{m.resultado_realizado_ars != null ? moneda(m.resultado_realizado_ars, 0) : "—"}</td>
            <td className="max-w-[280px] truncate text-neutro-500" title={m.observaciones ?? ""}>{m.observaciones}</td>
          </tr>))}</tbody>
      </table>
    </div>
  )
}

// ─── Rendimientos ────────────────────────────────────────────────────────────

function Rendimientos({ data }: { data: R }) {
  const mp = data.mercadopago
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Resultados por mes (todas las carteras)</h3>
        {data.mensual.length < 2 ? <div className="py-6 text-sm text-neutro-400">Hace falta al menos dos meses con valuaciones.</div> : (
          <div className="h-[240px]"><ResponsiveContainer>
            <BarChart data={data.mensual}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="mes" tick={{ fontSize: 11 }} /><YAxis tickFormatter={corto} tick={{ fontSize: 11 }} width={70} />
              <Tooltip formatter={(v: any, n: any) => [v == null ? "—" : moneda(v, 0), n === "resultado" ? "Resultado de mercado (sin aportes/retiros)" : n === "cobrado" ? "Intereses, dividendos y rendimientos" : "Aportes − retiros"]} />
              <ReferenceLine y={0} stroke="#9ca3af" />
              <Bar dataKey="resultado" fill="#4549B5" /><Bar dataKey="cobrado" fill="#15805A" /><Bar dataKey="flujos" fill="#B47C0F" />
            </BarChart>
          </ResponsiveContainer></div>
        )}
      </section>
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-1 text-sm font-bold text-azul-900">Mercado Pago</h3>
        {!mp ? <div className="text-sm text-neutro-400">No hay una cartera de Mercado Pago vinculada a su cuenta de Bancos (Configuración).</div> : <>
          {mp.sin_clasificacion && <div className="mb-2 rounded bg-ambar-50 p-2 text-[13px] text-ambar-800">{mp.sin_clasificacion}</div>}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Kpi titulo="Saldo" valor={moneda(mp.saldo, 0)} nota={`${mp.fuente_saldo}${mp.al ? ` · ${fechaHora(mp.al)}` : ""}`} />
            <Kpi titulo="Rendimientos del período" valor={moneda(mp.rendimientos_periodo, 0)} />
            <Kpi titulo="Últimos 30 días" valor={moneda(mp.rendimientos_30d, 0)} nota={mp.ultimo_dia ? `Último: ${moneda(mp.ultimo_dia.monto, 2)} el ${fecha(mp.ultimo_dia.fecha)}` : undefined} />
            <Kpi titulo="Últimos 12 meses" valor={moneda(mp.rendimientos_12m, 0)} nota={`Año actual: ${moneda(mp.rendimientos_anio, 0)}`} />
            <Kpi titulo="Tasa efectiva anual" valor={mp.tasa_efectiva_anual_pct == null ? <NoCalc motivo={mp.tasa_motivo} /> : porcentaje(mp.tasa_efectiva_anual_pct, 2)} nota={mp.tasa_motivo} />
          </div>
          <div className="mt-2 text-xs text-neutro-500">Solo cuentan los movimientos del banco clasificados como "Rendimientos": transferencias de clientes y cobranzas no. {mp.capital_remunerado.motivo}</div>
          {mp.mensual.length > 0 && <div className="mt-3 h-[200px]"><ResponsiveContainer>
            <BarChart data={mp.mensual}><CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" /><XAxis dataKey="mes" tick={{ fontSize: 11 }} /><YAxis tickFormatter={corto} tick={{ fontSize: 11 }} width={60} />
              <Tooltip formatter={(v: any) => moneda(v, 0)} /><Bar dataKey="monto" name="Rendimientos" fill="#22A9C9" /></BarChart>
          </ResponsiveContainer></div>}
        </>}
      </section>
    </div>
  )
}

// ─── Liquidez y vencimientos ─────────────────────────────────────────────────

function Liquidez({ data, recargar }: { data: R; recargar: () => void }) {
  const l = data.liquidez
  const [acreditando, setAcreditando] = useState<R | null>(null)
  const [creditos, setCreditos] = useState<R[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const abrir = async (t: R) => { setAcreditando(t); setMsg(null); setCreditos(null); const d = await post({ accion: "creditos_candidatos", id: t.id }).catch(() => ({ creditos: [] })); setCreditos(d.creditos) }
  const acreditar = async (bm: string | null) => {
    try { await post({ accion: "acreditar", id: acreditando.id, banco_movimiento_id: bm }); setAcreditando(null); recargar() } catch (e: any) { setMsg(e.message) }
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {TRAMOS.map(([k, n]) => <Kpi key={k} titulo={n} valor={moneda(l.tramos[k] ?? 0, 0)} />)}
      </div>
      <div className="text-xs text-neutro-500">{l.nota}</div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi titulo="Vence en 30 / 60 / 90 días" valor={moneda(l.vence_30, 0)} nota={`60 d: ${moneda(l.vence_60, 0)} · 90 d: ${moneda(l.vence_90, 0)}`} />
        <Kpi titulo="Transferencias sin acreditar" valor={moneda(l.transferencias_pendientes, 0)} />
        <Kpi titulo="Expuesto a precios de mercado" valor={moneda(l.expuesto_mercado, 0)} />
        <Kpi titulo="En cuentas de terceros" valor={moneda(l.en_terceros, 0)} nota="Custodia de personas (Daniel, Fabián…)" />
      </div>
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Vencimientos, cupones y amortizaciones conocidos</h3>
        {!data.vencimientos.length ? <div className="text-sm text-neutro-400">No hay fechas cargadas. Se cargan en Configuración → Instrumentos (vencimiento) o como flujos (cupones y amortizaciones).</div> : (
          <table className="w-full text-[13px]"><thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Fecha</th><th className="text-left">Activo</th><th className="text-left">Qué</th><th className="text-right">Tenencia</th><th className="text-right">Monto estimado</th></tr></thead>
            <tbody>{data.vencimientos.map((v: R, i: number) => <tr key={i} className="border-t border-neutro-100"><td className="py-1.5">{fecha(v.fecha)}</td><td className="font-semibold">{v.ticker}</td><td>{v.tipo.toLowerCase()}</td><td className="text-right tabular-nums">{numero(v.cantidad, 0, 4)}</td><td className="text-right tabular-nums">{v.monto_estimado != null ? `${v.moneda === "USD" ? "US$ " : "$"}${numero(v.monto_estimado, 2)}` : "—"}</td></tr>)}</tbody></table>
        )}
      </section>
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Retiros hacia bancos</h3>
        {!data.transferencias.length ? <div className="text-sm text-neutro-400">Sin retiros registrados.</div> : (
          <table className="w-full text-[13px]"><thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Fecha</th><th className="text-left">Desde</th><th className="text-right">Monto</th><th className="text-left">Estado</th><th /></tr></thead>
            <tbody>{data.transferencias.map((t: R) => <tr key={t.id} className="border-t border-neutro-100"><td className="py-1.5">{fecha(t.fecha)}</td><td>{t.cuenta}</td><td className="text-right tabular-nums">{moneda(t.monto)}</td>
              <td>{t.estado === "pendiente" ? <span className="text-ambar-700">Pendiente de acreditación</span> : t.estado === "acreditada" ? <span className="text-exito-700">Acreditada {t.acreditada_at ? fechaCorta(t.acreditada_at) : ""}</span> : "Anulada"}</td>
              <td className="text-right">{t.estado === "pendiente" && <Button size="sm" variant="outline" className="h-7" onClick={() => abrir(t)}>Llegó al banco</Button>}</td></tr>)}</tbody></table>
        )}
        {acreditando && (
          <div className="mt-3 rounded-lg border border-azul-200 bg-azul-50 p-3 text-[13px]">
            <div className="mb-1 font-semibold">¿Ya aparece el crédito en el banco? Elegilo para vincularlo (así no se cuenta dos veces):</div>
            {creditos == null ? <Loader2 className="h-4 w-4 animate-spin" /> : creditos.length === 0 ? <div className="text-neutro-600">No hay créditos sin conciliar por {moneda(acreditando.monto)}. Si confirmás igual, la conciliación lo va a emparejar sola cuando se lea el banco.</div> :
              creditos.map((c) => <div key={c.id} className="flex items-center gap-2 py-0.5"><span>{fecha(c.fecha)} · {c.descripcion} · {moneda(c.monto)}</span><Button size="sm" className="h-7" onClick={() => acreditar(c.id)}>Es este</Button></div>)}
            <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" className="h-7" onClick={() => acreditar(null)}>Confirmar sin vincular</Button><Button size="sm" variant="ghost" className="h-7" onClick={() => setAcreditando(null)}>Cancelar</Button></div>
            {msg && <div className="mt-1 text-error-700">{msg}</div>}
          </div>
        )}
      </section>
    </div>
  )
}

// ─── Historial ───────────────────────────────────────────────────────────────

function Historial({ data, recargar }: { data: R; recargar: () => void }) {
  const [a, setA] = useState(hoyISO())
  const [b, setB] = useState("")
  const [res, setRes] = useState<R | null>(null)
  const [cargando, setCargando] = useState(false)
  const consultar = async () => {
    setCargando(true)
    const r = await fetch(`/api/finanzas/inversiones?fecha=${a}${b ? `&comparar=${b}` : ""}`); setRes(await r.json()); setCargando(false)
  }
  const anular = async (i: R) => {
    const motivo = window.prompt("¿Por qué se anula esta importación? (la cartera vuelve a como estaba antes)")
    if (!motivo) return
    try { await post({ accion: "anular_importacion", id: i.id, motivo }); recargar() } catch (e: any) { window.alert(e.message) }
  }
  const verArchivo = async (path: string) => { const d = await post({ accion: "archivo", path }); if (d.url) window.open(d.url, "_blank") }
  const fila = (c: R) => new Map((c.items ?? []).map((i: R) => [i.ticker, i]))
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Cartera a una fecha</h3>
        <div className="flex flex-wrap items-end gap-2 text-[13px]">
          <label className="space-y-1"><span className="block text-xs text-neutro-500">Fecha</span><DateInputAR value={a} onChange={(v) => v && setA(v)} className="w-[130px]" /></label>
          <label className="space-y-1"><span className="block text-xs text-neutro-500">Comparar con (opcional)</span><DateInputAR value={b} onChange={setB} className="w-[130px]" /></label>
          <Button size="sm" className="h-9" onClick={consultar} disabled={cargando}>{cargando && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Ver</Button>
        </div>
        {res?.a && <div className="mt-3 space-y-3">
          <div className="text-[13px]"><b>{fecha(res.a.fecha)}</b>: {moneda(res.a.total_ars, 0)}{res.b && <> · <b>{fecha(res.b.fecha)}</b>: {moneda(res.b.total_ars, 0)} · diferencia <b className={signo(res.b.total_ars - res.a.total_ars)}>{moneda(res.b.total_ars - res.a.total_ars, 0)}</b> (incluye aportes y retiros)</>}</div>
          <div className="text-xs text-neutro-500">{res.a.nota}</div>
          {res.a.cuentas.map((c: R, k: number) => {
            const cb = res.b?.cuentas[k]; const ma = fila(c), mb = cb ? fila(cb) : null
            const tickers = [...new Set([...ma.keys(), ...(mb?.keys() ?? [])])] as string[]
            return (
              <div key={c.cuenta_id} className="rounded-lg border border-neutro-200 p-2">
                <div className="text-[13px] font-semibold">{c.cuenta} <span className="font-normal text-neutro-500">{c.snapshot ? `· valuación del ${fechaHora(c.snapshot.fecha_valuacion)}${c.snapshot.es_exacta ? "" : " (última conocida a esa fecha)"}` : "· sin datos a esa fecha"}</span>
                  {cb && <span className="font-normal text-neutro-500"> → {cb.snapshot ? fechaHora(cb.snapshot.fecha_valuacion) : "sin datos"}</span>}</div>
                {tickers.length > 0 && <table className="mt-1 w-full text-[12px]"><thead className="text-neutro-500"><tr><th className="text-left">Activo</th><th className="text-right">Cantidad</th><th className="text-right">Valuación</th>{mb && <><th className="text-right">Cantidad</th><th className="text-right">Valuación</th><th className="text-right">Dif. cantidad</th></>}</tr></thead>
                  <tbody>{tickers.map((tk) => { const x: R = ma.get(tk), y: R = mb?.get(tk); return <tr key={tk} className="border-t border-neutro-100"><td>{tk}</td><td className="text-right tabular-nums">{x ? numero(x.cantidad, 0, 4) : "—"}</td><td className="text-right tabular-nums">{x ? moneda(x.importe_ars, 0) : "—"}</td>
                    {mb && <><td className="text-right tabular-nums">{y ? numero(y.cantidad, 0, 4) : "—"}</td><td className="text-right tabular-nums">{y ? moneda(y.importe_ars, 0) : "—"}</td><td className="text-right tabular-nums">{numero((Number(y?.cantidad) || 0) - (Number(x?.cantidad) || 0), 0, 4)}</td></>}</tr> })}</tbody></table>}
              </div>
            )
          })}
          {res.a.mercadopago && <div className="text-[13px]">Mercado Pago: {res.a.mercadopago.saldo != null ? `${moneda(res.a.mercadopago.saldo, 0)} (saldo del ${fechaHora(res.a.mercadopago.al)})` : "sin saldo leído a esa fecha"}</div>}
        </div>}
      </section>
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-azul-900"><History className="h-4 w-4" />Importaciones</h3>
        <table className="w-full text-[13px]"><thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Cargada</th><th className="text-left">Cuenta</th><th className="text-left">Valuación</th><th className="text-left">Estado</th><th className="text-left">Archivos</th><th /></tr></thead>
          <tbody>{data.importaciones.map((i: R) => (
            <tr key={i.id} className="border-t border-neutro-100">
              <td className="py-1.5">{fechaHora(i.created_at)}</td><td>{i.cuenta}</td><td>{i.fecha_valuacion ? fechaHora(i.fecha_valuacion) : "—"}{i.es_historica ? " (histórica)" : ""}{i.alcance ? ` · ${i.alcance}` : ""}</td>
              <td>{i.estado === "confirmada" ? "Aplicada" : i.estado === "leida" ? "Sin confirmar" : i.estado === "descartada" ? "Descartada" : i.estado}</td>
              <td>{(i.archivos ?? []).map((f: R) => <button key={f.path} className="mr-2 text-azul-600 hover:underline" onClick={() => verArchivo(f.path)}>{f.nombre}</button>)}</td>
              <td className="text-right">{i.estado === "confirmada" && <button className="text-xs font-semibold text-error-600 hover:underline" onClick={() => anular(i)}>Anular</button>}</td>
            </tr>))}</tbody></table>
        <div className="mt-1 text-xs text-neutro-500">Anular deja todo registrado (quién, cuándo y por qué) y devuelve la cartera a como estaba. Solo la última de cada cartera.</div>
      </section>
    </div>
  )
}

// ─── Análisis IA (Jarvis) ────────────────────────────────────────────────────

const PREGUNTAS = [
  "¿Cómo evolucionaron nuestras inversiones en los últimos tres meses?", "¿Dónde tenemos concentrado el capital?", "¿Cuánto podemos recuperar en 48 horas?",
  "¿Qué inversiones vencen en los próximos seis meses?", "¿Cuánto generó Mercado Pago este año?", "¿Qué movimientos están pendientes de clasificar?",
  "¿Qué activos tienen cotizaciones desactualizadas?", "¿Cuánto capital tenemos en cuentas de terceros?",
]
function AnalisisIA() {
  const ref = useRef<JarvisPanelRef>(null)
  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <div className="space-y-2">
        <div className="flex items-start gap-2 rounded-lg bg-azul-50 p-3 text-[13px] text-azul-900"><BadgeInfo className="mt-0.5 h-4 w-4 shrink-0" />Jarvis consulta la cartera en modo solo lectura: los números los calcula el sistema y él los explica, con fecha y fuente. No compra, no vende ni mueve plata.</div>
        {PREGUNTAS.map((p) => <button key={p} type="button" onClick={() => ref.current?.preguntar(p)} className="block w-full rounded-lg border border-neutro-200 bg-white px-3 py-2 text-left text-[13px] hover:border-azul-300 hover:bg-azul-50">{p}</button>)}
      </div>
      <JarvisPanel ref={ref} onFijar={() => {}} className="h-[640px]" />
    </div>
  )
}

// ─── Configuración ───────────────────────────────────────────────────────────

function Configuracion({ data, bancos, recargar }: { data: R; bancos: { id: string; nombre: string }[]; recargar: () => void }) {
  const [cuenta, setCuenta] = useState<R | null>(null)
  const [instr, setInstr] = useState<R | null>(null)
  const [flujo, setFlujo] = useState<R | null>(null)
  const [tc, setTc] = useState<{ valor: number | null; fecha: string; tipo: string }>({ valor: null, fecha: hoyISO(), tipo: "MEP" })
  const [msg, setMsg] = useState<string | null>(null)
  const [q, setQ] = useState("")
  const guardar = async (body: R, cerrar: () => void) => { setMsg(null); try { await post(body); cerrar(); recargar() } catch (e: any) { setMsg(e.message) } }
  const inp = "h-8 w-full rounded-md border border-neutro-300 px-2 text-[13px]"
  return (
    <div className="space-y-4">
      {msg && <div className="rounded bg-error-50 p-2 text-sm text-error-700">{msg}</div>}
      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <div className="mb-2 flex items-center"><h3 className="text-sm font-bold text-azul-900">Cuentas de inversión</h3><Button size="sm" variant="outline" className="ml-auto h-8" onClick={() => setCuenta({ es_propia: true, metodo_actualizacion: "manual", propietario_economico: "Distribuidora" })}>Nueva cuenta</Button></div>
        <table className="w-full text-[13px]"><thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Nombre</th><th className="text-left">Titular</th><th className="text-left">Custodio</th><th className="text-left">Dueño económico</th><th className="text-left">Actualización</th><th /></tr></thead>
          <tbody>{data.cuentas.map((c: R) => <tr key={c.id} className={cn("border-t border-neutro-100", c.archivada && "text-neutro-400")}><td className="py-1.5 font-semibold">{c.nombre}{c.archivada && " (archivada)"}</td><td>{c.titular}</td><td>{c.custodio}</td><td>{c.propietario_economico}{!c.es_propia && " · no suma"}</td><td>{c.metodo_actualizacion}</td>
            <td className="text-right"><button className="mr-2 text-xs font-semibold text-azul-600" onClick={() => setCuenta({ ...c })}>Editar</button><button className="text-xs font-semibold text-neutro-500" onClick={() => guardar({ accion: "archivar_cuenta", id: c.id, archivar: !c.archivada }, () => {})}>{c.archivada ? "Reactivar" : "Archivar"}</button></td></tr>)}</tbody></table>
        {cuenta && <div className="mt-3 grid gap-2 rounded-lg border border-azul-200 bg-azul-50 p-3 sm:grid-cols-3">
          {[["nombre", "Nombre"], ["titular", "Titular de la cuenta"], ["custodio", "Custodio / quién la administra"], ["propietario_economico", "Dueño económico de los fondos"], ["descripcion", "Descripción"]].map(([k, l]) => <label key={k} className="text-xs">{l}<input className={inp} value={cuenta[k] ?? ""} onChange={(e) => setCuenta({ ...cuenta, [k]: e.target.value })} /></label>)}
          <label className="text-xs">Se actualiza por<select className={inp} value={cuenta.metodo_actualizacion} onChange={(e) => setCuenta({ ...cuenta, metodo_actualizacion: e.target.value })}><option value="captura">Capturas</option><option value="manual">Carga manual</option><option value="mixto">Mixto</option><option value="banco">Cuenta de Bancos (MP)</option></select></label>
          {cuenta.metodo_actualizacion === "banco" && <label className="text-xs">Cuenta de Bancos<select className={inp} value={cuenta.cuenta_bancaria_id ?? ""} onChange={(e) => setCuenta({ ...cuenta, cuenta_bancaria_id: e.target.value || null })}><option value="">—</option>{bancos.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}</select></label>}
          <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={!!cuenta.es_propia} onChange={(e) => setCuenta({ ...cuenta, es_propia: e.target.checked })} />Los fondos son de la distribuidora (suman al patrimonio)</label>
          <div className="flex gap-2 sm:col-span-3"><Button size="sm" onClick={() => guardar({ accion: "guardar_cuenta", cuenta }, () => setCuenta(null))}>Guardar</Button><Button size="sm" variant="ghost" onClick={() => setCuenta(null)}>Cancelar</Button></div>
        </div>}
      </section>

      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2"><h3 className="text-sm font-bold text-azul-900">Catálogo de instrumentos</h3>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar…" className="h-8 w-[200px] rounded-md border border-neutro-300 px-2 text-[13px]" />
          <Button size="sm" variant="outline" className="ml-auto h-8" onClick={() => setInstr({ tipo: "OTRO", moneda_denominacion: "ARS", moneda_cotizacion: "ARS", factor_cotizacion: 1 })}>Nuevo instrumento</Button></div>
        <div className="max-h-[360px] overflow-y-auto"><table className="w-full text-[13px]"><thead className="sticky top-0 bg-white text-xs text-neutro-500"><tr><th className="py-1 text-left">Ticker</th><th className="text-left">Nombre</th><th className="text-left">Tipo</th><th className="text-left">Emisor</th><th className="text-left">Moneda</th><th className="text-right">Cotiza cada</th><th className="text-left">Vence</th><th className="text-right">Plazo rescate</th><th /></tr></thead>
          <tbody>{data.instrumentos.filter((i: R) => !q || `${i.ticker} ${i.nombre} ${i.emisor ?? ""}`.toLowerCase().includes(q.toLowerCase())).map((i: R) => <tr key={i.id} className="border-t border-neutro-100"><td className="py-1 font-semibold">{i.ticker}</td><td className="max-w-[260px] truncate">{i.nombre}</td><td>{i.tipo}{i.ajuste ? ` · ${i.ajuste}` : ""}</td><td>{i.emisor ?? <span className="text-ambar-700">falta</span>}</td><td>{i.moneda_denominacion}</td><td className="text-right">{numero(i.factor_cotizacion, 0)}</td><td>{i.vencimiento ? fecha(i.vencimiento) : "—"}</td><td className="text-right">{i.plazo_liquidez_dias != null ? `${i.plazo_liquidez_dias} d` : <span className="text-ambar-700">falta</span>}</td>
            <td className="text-right"><button className="mr-2 text-xs font-semibold text-azul-600" onClick={() => setInstr({ ...i })}>Editar</button><button className="text-xs font-semibold text-azul-600" onClick={() => setFlujo({ instrumento_id: i.id, ticker: i.ticker, tipo: "CUPON", fecha: "", moneda: i.moneda_denominacion })}>+ Flujo</button></td></tr>)}</tbody></table></div>
        {instr && <div className="mt-3 grid gap-2 rounded-lg border border-azul-200 bg-azul-50 p-3 sm:grid-cols-4">
          {[["ticker", "Ticker"], ["nombre", "Nombre"], ["emisor", "Emisor (empresa o Estado)"], ["sector", "Sector"], ["pais", "País"], ["isin", "ISIN"], ["restriccion_liquidez", "Restricción de liquidez (texto)"]].map(([k, l]) => <label key={k} className="text-xs">{l}<input className={inp} value={instr[k] ?? ""} onChange={(e) => setInstr({ ...instr, [k]: e.target.value })} /></label>)}
          <label className="text-xs">Tipo<select className={inp} value={instr.tipo} onChange={(e) => setInstr({ ...instr, tipo: e.target.value })}>{["ACCION", "CEDEAR", "BONO", "LETRA", "ON", "FCI", "CAUCION", "MONEDA", "ETF", "PLAZO_FIJO", "OTRO"].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Ajuste / tasa<select className={inp} value={instr.ajuste ?? ""} onChange={(e) => setInstr({ ...instr, ajuste: e.target.value })}><option value="">—</option>{["CER", "TASA_FIJA", "TASA_VARIABLE", "DUAL", "DOLAR_LINKED", "HARD_DOLLAR", "TAMAR", "UVA", "OTRO"].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Moneda de emisión<select className={inp} value={instr.moneda_denominacion} onChange={(e) => setInstr({ ...instr, moneda_denominacion: e.target.value })}><option value="ARS">Pesos</option><option value="USD">Dólares</option><option value="OTRA">Otra</option></select></label>
          <label className="text-xs">Cotiza cada (nominales)<select className={inp} value={instr.factor_cotizacion} onChange={(e) => setInstr({ ...instr, factor_cotizacion: Number(e.target.value) })}>{[1, 10, 100, 1000, 10000].map((x) => <option key={x} value={x}>{numero(x, 0)}</option>)}</select></label>
          <label className="text-xs">Vencimiento<DateInputAR value={instr.vencimiento ?? ""} onChange={(v) => setInstr({ ...instr, vencimiento: v })} /></label>
          <label className="text-xs">Tasa / cupón anual %<InputMonto value={instr.tasa_cupon} onChange={(v) => setInstr({ ...instr, tasa_cupon: v })} decimales={2} /></label>
          <label className="text-xs">Días para tener la plata (0 = inmediato)<InputMonto value={instr.plazo_liquidez_dias} onChange={(v) => setInstr({ ...instr, plazo_liquidez_dias: v })} decimales={0} soloPositivos /></label>
          <div className="flex gap-2 sm:col-span-4"><Button size="sm" onClick={() => guardar({ accion: "guardar_instrumento", instrumento: instr }, () => setInstr(null))}>Guardar</Button><Button size="sm" variant="ghost" onClick={() => setInstr(null)}>Cancelar</Button></div>
        </div>}
        {flujo && <div className="mt-3 grid gap-2 rounded-lg border border-azul-200 bg-azul-50 p-3 sm:grid-cols-5">
          <div className="text-sm font-semibold sm:col-span-5">Flujo conocido de {flujo.ticker} (cupón, amortización, vencimiento o dividendo)</div>
          <label className="text-xs">Tipo<select className={inp} value={flujo.tipo} onChange={(e) => setFlujo({ ...flujo, tipo: e.target.value })}>{["CUPON", "AMORTIZACION", "VENCIMIENTO", "DIVIDENDO"].map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="text-xs">Fecha<DateInputAR value={flujo.fecha} onChange={(v) => setFlujo({ ...flujo, fecha: v })} /></label>
          <label className="text-xs">Monto por cada 1 nominal<InputMonto value={flujo.monto_por_vn} onChange={(v) => setFlujo({ ...flujo, monto_por_vn: v })} decimales={6} /></label>
          <label className="text-xs">Fuente<input className={inp} value={flujo.fuente ?? ""} onChange={(e) => setFlujo({ ...flujo, fuente: e.target.value })} placeholder="Prospecto, bróker…" /></label>
          <div className="flex items-end gap-2"><Button size="sm" onClick={() => guardar({ accion: "guardar_flujo", ...flujo }, () => setFlujo(null))}>Guardar</Button><Button size="sm" variant="ghost" onClick={() => setFlujo(null)}>Cancelar</Button></div>
        </div>}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-neutro-200 bg-white p-4">
          <h3 className="mb-2 text-sm font-bold text-azul-900">Alertas</h3>
          {data.umbrales.map((u: R) => <UmbralFila key={u.clave} u={u} guardar={(valor, activa) => guardar({ accion: "guardar_umbral", clave: u.clave, valor, activa }, () => {})} />)}
        </section>
        <section className="rounded-xl border border-neutro-200 bg-white p-4">
          <h3 className="mb-2 text-sm font-bold text-azul-900">Tipo de cambio</h3>
          <div className="text-xs text-neutro-500">Se usa para pasar a dólares. Las capturas de Valiant cargan solas el que informa el bróker. Para fechas sin tipo de cambio no se convierte (no se usa el de hoy).</div>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="text-xs">Fecha<DateInputAR value={tc.fecha} onChange={(v) => setTc({ ...tc, fecha: v })} className="w-[130px]" /></label>
            <label className="text-xs">Tipo<select className={inp} value={tc.tipo} onChange={(e) => setTc({ ...tc, tipo: e.target.value })}><option>MEP</option><option>CCL</option><option>OFICIAL</option></select></label>
            <label className="text-xs">Valor<InputMonto value={tc.valor} onChange={(v) => setTc({ ...tc, valor: v })} decimales={2} soloPositivos className="w-[120px]" /></label>
            <Button size="sm" onClick={() => tc.valor && guardar({ accion: "tipo_cambio", ...tc }, () => setTc({ ...tc, valor: null }))}>Agregar</Button>
          </div>
          {data.totales.tipo_cambio && <div className="mt-2 text-[13px]">Vigente: {numero(data.totales.tipo_cambio.valor, 2)} del {fecha(data.totales.tipo_cambio.fecha)}</div>}
        </section>
      </div>
    </div>
  )
}

function UmbralFila({ u, guardar }: { u: R; guardar: (valor: number, activa: boolean) => void }) {
  const [v, setV] = useState<number | null>(Number(u.valor))
  return (
    <div className="flex items-center gap-2 border-t border-neutro-100 py-1.5 text-[13px]">
      <input type="checkbox" checked={u.activa} onChange={(e) => guardar(Number(v), e.target.checked)} />
      <span className="flex-1">{u.descripcion}</span>
      <InputMonto value={v} onChange={setV} decimales={0} soloPositivos className="h-8 w-[80px]" onBlur={() => v != null && v !== Number(u.valor) && guardar(v, u.activa)} />
    </div>
  )
}
