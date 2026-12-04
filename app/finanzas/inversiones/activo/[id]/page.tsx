"use client"

// Ficha de un activo (Finanzas → Inversiones → Activos). Tenencia por cuenta, evolución de la
// cotización con las operaciones confirmadas marcadas, valuación en el tiempo, flujos y movimientos.

import { use, useEffect, useState } from "react"
import Link from "next/link"
import { CartesianGrid, Line, LineChart, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { ArrowLeft, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { fecha, fechaCorta, fechaHora, moneda, numero } from "@/lib/formato"

type R = any
const COLOR_OP: Record<string, string> = { COMPRA: "#15805A", SUSCRIPCION: "#15805A", POSICION_INICIAL: "#4549B5", VENTA: "#D2364B", RESCATE: "#D2364B", INTERES: "#B47C0F", DIVIDENDO: "#B47C0F", AMORTIZACION: "#C8641A" }
const NOMBRE: Record<string, string> = { COMPRA: "Compra", VENTA: "Venta", SUSCRIPCION: "Suscripción", RESCATE: "Rescate", POSICION_INICIAL: "Posición inicial", INTERES: "Intereses", DIVIDENDO: "Dividendos", AMORTIZACION: "Amortización", INGRESO_INFERIDO: "Entró (captura)", EGRESO_INFERIDO: "Salió (captura)", AJUSTE: "Ajuste", TRANSFERENCIA_ENTRADA: "Transferencia recibida", TRANSFERENCIA_SALIDA: "Transferencia enviada", VENCIMIENTO: "Vencimiento", RENDIMIENTO: "Rendimiento", GASTO: "Gasto", COMISION: "Comisión" }

export default function FichaActivoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [d, setD] = useState<R | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    fetch("/api/finanzas/inversiones/acciones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "activo", id }) })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? "No se pudo cargar"); setD(j) })
      .catch((e) => setError(e.message))
  }, [id])

  if (error) return <div className="p-8 text-error-700">{error}</div>
  if (!d) return <div className="flex h-[60vh] items-center justify-center text-neutro-500"><Loader2 className="mr-2 h-5 w-5 animate-spin" />Cargando…</div>
  const i = d.instrumento
  const abiertas = d.posiciones.filter((p: R) => !p.cerrada && Number(p.cantidad) !== 0)
  // Un precio por fecha (el último del día); las operaciones confirmadas con precio se marcan encima
  const porFecha = new Map<string, number>()
  for (const p of d.precios) porFecha.set(String(p.fecha).slice(0, 10), Number(p.precio))
  const serie = [...porFecha].sort(([a], [b]) => a.localeCompare(b)).map(([f, precio]) => ({ fecha: f, precio }))
  const marcas = d.movimientos.filter((m: R) => m.estado === "confirmado" && m.precio != null && COLOR_OP[m.tipo])
  const totalQ = abiertas.reduce((t: number, p: R) => t + Number(p.cantidad), 0)
  const totalV = abiertas.reduce((t: number, p: R) => t + Number(p.valuacion_ars), 0)
  const costos = abiertas.map((p: R) => p.costo_ars).filter((c: R) => c != null)
  const costo = costos.length === abiertas.length && abiertas.length ? costos.reduce((t: number, c: R) => t + Number(c), 0) : null

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/finanzas/inversiones" className="text-neutro-400 hover:text-azul-600"><ArrowLeft className="h-5 w-5" /></Link>
        <h1 className="text-2xl font-bold tracking-tight text-azul-900">{i.ticker}</h1>
        <span className="text-neutro-600">{i.nombre}</span>
        <span className="rounded-full bg-neutro-100 px-2 py-0.5 text-xs font-semibold text-neutro-700">{i.tipo}{i.ajuste ? ` · ${i.ajuste}` : ""}</span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Dato t="Tenencia total" v={numero(totalQ, 0, 4)} />
        <Dato t="Valuación" v={moneda(totalV, 0)} />
        <Dato t="Costo conocido" v={costo == null ? "no calculable" : moneda(costo, 0)} n={costo == null ? "Falta el costo en alguna cuenta (no se inventa)" : undefined} />
        <Dato t="Resultado no realizado" v={costo == null ? "—" : moneda(totalV - costo, 0)} c={costo == null ? "" : totalV - costo < 0 ? "text-error-600" : "text-exito-700"} />
        <Dato t="Último precio" v={i.ultimo_precio != null ? numero(i.ultimo_precio, 2, 6) : "—"} n={i.ultimo_precio_at ? `${fechaHora(i.ultimo_precio_at)} · cada ${numero(i.factor_cotizacion, 0)} nominales` : undefined} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section className="rounded-xl border border-neutro-200 bg-white p-4">
          <h3 className="mb-2 text-sm font-bold text-azul-900">Cotización y operaciones</h3>
          {serie.length < 2 ? <div className="py-10 text-center text-sm text-neutro-400">Hacen falta al menos dos cotizaciones registradas.</div> : (
            <div className="h-[280px]"><ResponsiveContainer>
              <LineChart data={serie} margin={{ left: 8, right: 8, top: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                <XAxis dataKey="fecha" tickFormatter={(v) => fechaCorta(v)} tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v) => numero(v, 0)} tick={{ fontSize: 11 }} width={70} domain={["auto", "auto"]} />
                <Tooltip formatter={(v: any) => numero(v, 2, 6)} labelFormatter={(l) => fecha(l)} />
                <Line type="monotone" dataKey="precio" stroke="#4549B5" strokeWidth={2} dot={false} />
                {marcas.map((m: R) => <ReferenceDot key={m.id} x={m.fecha} y={Number(m.precio)} r={5} fill={COLOR_OP[m.tipo]} stroke="white" ifOverflow="extendDomain" />)}
              </LineChart>
            </ResponsiveContainer></div>
          )}
          {marcas.length > 0 && <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-neutro-600">{[...new Set(marcas.map((m: R) => m.tipo))].map((t: any) => <span key={t} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: COLOR_OP[t] }} />{NOMBRE[t]}</span>)}</div>}
        </section>
        <section className="rounded-xl border border-neutro-200 bg-white p-4 text-[13px]">
          <h3 className="mb-2 text-sm font-bold text-azul-900">Datos del instrumento</h3>
          {[["Emisor", i.emisor], ["Sector", i.sector], ["País", i.pais], ["ISIN", i.isin], ["Moneda de emisión", i.moneda_denominacion], ["Vencimiento", i.vencimiento ? fecha(i.vencimiento) : null],
            ["Tasa / cupón", i.tasa_cupon != null ? `${numero(i.tasa_cupon, 2)} %` : null], ["Plazo para tener la plata", i.plazo_liquidez_dias != null ? `${i.plazo_liquidez_dias} días` : null], ["Restricción", i.restriccion_liquidez]]
            .map(([k, v]) => <div key={k} className="flex justify-between border-t border-neutro-100 py-1"><span className="text-neutro-500">{k}</span><span className={cn(!v && "text-neutro-400")}>{v ?? "sin cargar"}</span></div>)}
        </section>
      </div>

      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Tenencia por cuenta</h3>
        <table className="w-full text-[13px]"><thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Cuenta</th><th className="text-right">Cantidad</th><th className="text-right">Precio</th><th className="text-right">Valuación</th><th className="text-right">Costo</th><th className="text-left">Actualizado</th></tr></thead>
          <tbody>{d.posiciones.map((p: R) => <tr key={p.cuenta_id} className={cn("border-t border-neutro-100", p.cerrada && "text-neutro-400")}><td className="py-1.5">{p.cuenta}{p.cerrada ? " (cerrada)" : ""}{p.es_propia === false ? " · no suma" : ""}</td>
            <td className="text-right tabular-nums">{numero(p.cantidad, 0, 4)}</td><td className="text-right tabular-nums">{p.precio != null ? numero(p.precio, 2, 6) : "—"}</td><td className="text-right tabular-nums">{moneda(p.valuacion_ars, 0)}</td>
            <td className="text-right tabular-nums">{p.costo_ars != null ? moneda(p.costo_ars, 0) : "—"}</td><td>{p.precio_at ? `${fechaHora(p.precio_at)} (${p.precio_fuente ?? ""})` : "—"}</td></tr>)}</tbody></table>
      </section>

      {d.flujos.length > 0 && <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Cupones, amortizaciones y vencimientos cargados</h3>
        <table className="w-full text-[13px]"><tbody>{d.flujos.map((f: R) => <tr key={f.id} className="border-t border-neutro-100"><td className="py-1">{fecha(f.fecha)}</td><td>{String(f.tipo).toLowerCase()}</td><td className="text-right tabular-nums">{f.monto_por_vn != null ? `${numero(f.monto_por_vn, 2, 6)} por nominal` : "—"}</td><td className="text-neutro-500">{f.fuente}</td></tr>)}</tbody></table>
      </section>}

      <section className="rounded-xl border border-neutro-200 bg-white p-4">
        <h3 className="mb-2 text-sm font-bold text-azul-900">Movimientos</h3>
        {!d.movimientos.length ? <div className="text-sm text-neutro-400">Sin movimientos.</div> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-[13px]">
            <thead className="text-xs text-neutro-500"><tr><th className="py-1 text-left">Fecha</th><th className="text-left">Cuenta</th><th className="text-left">Tipo</th><th className="text-left">Estado</th><th className="text-right">Cantidad</th><th className="text-right">Precio</th><th className="text-right">Importe</th><th className="text-left">Notas</th></tr></thead>
            <tbody>{[...d.movimientos].reverse().map((m: R) => <tr key={m.id} className={cn("border-t border-neutro-100", m.estado === "anulado" && "text-neutro-400 line-through")}>
              <td className="py-1.5">{fecha(m.fecha)}{!m.fecha_exacta && <span title="Fecha de la captura, no de la operación"> ~</span>}</td><td>{m.cuenta}</td><td>{NOMBRE[m.tipo] ?? m.tipo}</td>
              <td>{m.estado === "confirmado" ? "Confirmado" : m.estado === "anulado" ? "Anulado" : "Pendiente"}</td>
              <td className="text-right tabular-nums">{m.cantidad != null ? numero(m.cantidad, 0, 4) : "—"}</td>
              <td className="text-right tabular-nums">{m.precio != null ? `${numero(m.precio, 2, 6)}${m.precio_es_referencia ? " (ref.)" : ""}` : "—"}</td>
              <td className="text-right tabular-nums">{m.importe_ars != null ? moneda(m.importe_ars, 0) : "—"}</td>
              <td className="max-w-[300px] truncate text-neutro-500" title={m.observaciones ?? ""}>{m.observaciones}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>
    </div>
  )
}

function Dato({ t, v, n, c }: { t: string; v: React.ReactNode; n?: string; c?: string }) {
  return (
    <div className="rounded-xl border border-neutro-200 bg-white px-3.5 py-3">
      <div className="text-xs font-semibold text-neutro-500">{t}</div>
      <div className={cn("text-[20px] font-extrabold tabular-nums text-azul-900", c)}>{v}</div>
      {n && <div className="text-[11px] text-neutro-500">{n}</div>}
    </div>
  )
}
