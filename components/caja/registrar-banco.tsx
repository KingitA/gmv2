"use client"

// "Registrar" un movimiento que trajo el banco y nadie había cargado (Caja del día).
//  · Transferencia de un cliente: se elige el cliente (sugeridos por CUIT / por quién pagó antes, o
//    buscándolo) o la transferencia que alguien ya informó → el cobro queda confirmado de una (el banco
//    ya lo vio) y después se elige a qué comprobantes va.
//  · Débito u otro crédito: se registra como egreso / ingreso con su categoría, o se descarta.

import { useEffect, useState } from "react"
import { Loader2, X } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { moneda, fecha as fmtFecha } from "@/lib/formato"
import type { FilaCaja } from "@/components/caja/tipos"

const CATEGORIAS = [
  ["OPERATIVO", "Gasto operativo / proveedor"],
  ["IMPUESTOS", "Impuestos"],
  ["SUELDOS", "Sueldos"],
  ["CREDITO", "Préstamo / crédito"],
  ["INVERSION", "Inversión"],
  ["OTROS", "Otros"],
] as const

export function RegistrarBanco({
  fila,
  onCerrar,
  onListo,
}: {
  fila: FilaCaja
  onCerrar: () => void
  /** pago_id: el cobro creado (para elegir a qué comprobantes va) */
  onListo: (r?: { pago_id?: string; cliente_id?: string; monto?: number; quien?: string }) => void
}) {
  const { toast } = useToast()
  const b = fila.banco_mov!
  const credito = b.monto > 0
  const [modo, setModo] = useState<"cliente" | "egreso" | "ingreso">(credito ? "cliente" : "egreso")
  const [q, setQ] = useState("")
  const [resultados, setResultados] = useState<{ id: string; nombre: string; localidad?: string | null }[]>([])
  const [categoria, setCategoria] = useState("OPERATIVO")
  const [concepto, setConcepto] = useState(b.nombre || b.concepto || "")
  const [ocupado, setOcupado] = useState<string | null>(null)

  useEffect(() => {
    const t = q.trim()
    if (t.length < 2) { setResultados([]); return }
    const h = setTimeout(() => {
      fetch(`/api/clientes/buscar?q=${encodeURIComponent(t)}&limit=8`).then((r) => r.json()).then((d) => setResultados(Array.isArray(d) ? d : [])).catch(() => {})
    }, 250)
    return () => clearTimeout(h)
  }, [q])

  const vincular = async (clave: string, body: Record<string, unknown>, quien: string) => {
    setOcupado(clave)
    try {
      const r = await fetch("/api/bancos/transferencias", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "vincular", movimiento_id: b.movimiento_id, ...body }) })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || "No se pudo registrar")
      toast({ title: "Registrado y confirmado", description: d.numero_recibo ? `Recibo ${d.numero_recibo}` : undefined })
      onListo({ pago_id: d.pago_id, cliente_id: d.cliente_id, monto: b.monto, quien })
    } catch (e: any) {
      toast({ variant: "destructive", title: "No se registró", description: e.message })
    } finally {
      setOcupado(null)
    }
  }

  const accion = async (clave: string, body: Record<string, unknown>, ok: string) => {
    setOcupado(clave)
    try {
      const r = await fetch("/api/finanzas/extractos/acciones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mov_id: b.movimiento_id, ...body }) })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || "No se pudo")
      toast({ title: ok })
      onListo()
    } catch (e: any) {
      toast({ variant: "destructive", title: "No se registró", description: e.message })
    } finally {
      setOcupado(null)
    }
  }

  const Opcion = ({ clave, titulo, sub, onClick }: { clave: string; titulo: string; sub?: string | null; onClick: () => void }) => (
    <button
      onClick={onClick}
      disabled={!!ocupado}
      className="flex w-full items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-left hover:border-azul-600 hover:bg-azul-50 disabled:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold text-slate-900">{titulo}</span>
        {sub && <span className="block truncate text-xs text-slate-500">{sub}</span>}
      </span>
      {ocupado === clave ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : <span className="text-xs font-semibold text-azul-700">Elegir</span>}
    </button>
  )

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-14" onClick={onCerrar}>
      <div className="w-full max-w-xl rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-slate-200 px-5 py-4">
          <h3 className="text-lg font-bold text-azul-900">Registrar movimiento del banco</h3>
          <button onClick={onCerrar} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="px-5 py-4 text-sm">
          <p className="text-slate-700">
            El banco <b>{b.cuenta}</b> informa el {fmtFecha(fila.fecha)}: <b>{fila.quien}</b>
            {b.cuit ? ` · CUIT ${b.cuit}` : ""} · <b className={credito ? "text-green-700" : "text-red-700"}>{credito ? "+" : "−"}{moneda(Math.abs(b.monto))}</b>. Nadie lo había cargado.
          </p>

          <div className="mt-3 inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
            {credito && <button onClick={() => setModo("cliente")} className={`rounded-md px-3 py-1.5 ${modo === "cliente" ? "bg-white shadow-sm" : "text-slate-500"}`}>Es de un cliente</button>}
            {credito && <button onClick={() => setModo("ingreso")} className={`rounded-md px-3 py-1.5 ${modo === "ingreso" ? "bg-white shadow-sm" : "text-slate-500"}`}>Otro ingreso</button>}
            {!credito && <button onClick={() => setModo("egreso")} className={`rounded-md px-3 py-1.5 ${modo === "egreso" ? "bg-white shadow-sm" : "text-slate-500"}`}>Es un pago / gasto</button>}
          </div>

          {modo === "cliente" && (
            <div className="mt-3 flex flex-col gap-1.5">
              {b.propuesta && (
                <Opcion clave="prop" titulo={`Cobro informado de ${b.propuesta.cliente}`} sub={`coincide ${b.propuesta.por}`}
                  onClick={() => vincular("prop", { pago_id: b.propuesta!.pago_id, detalle_id: b.propuesta!.detalle_id }, b.propuesta!.cliente)} />
              )}
              {b.informadas.filter((i) => i.pago_id !== b.propuesta?.pago_id).map((i) => (
                <Opcion key={i.detalle_id} clave={i.detalle_id} titulo={`Transferencia informada de ${i.cliente}`} sub={`${fmtFecha(i.fecha)} · ${i.banco}`}
                  onClick={() => vincular(i.detalle_id, { pago_id: i.pago_id, detalle_id: i.detalle_id }, i.cliente)} />
              ))}
              {b.sugerencias.map((s) => (
                <Opcion key={s.cliente_id} clave={s.cliente_id} titulo={s.nombre} sub={[s.localidad, s.por].filter(Boolean).join(" · ")}
                  onClick={() => vincular(s.cliente_id, { cliente_id: s.cliente_id }, s.nombre)} />
              ))}
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar otro cliente…"
                autoComplete="off"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
              {resultados.map((c) => (
                <Opcion key={c.id} clave={c.id} titulo={c.nombre} sub={c.localidad ?? null} onClick={() => vincular(c.id, { cliente_id: c.id }, c.nombre)} />
              ))}
              <p className="mt-1 text-xs text-slate-500">Como el banco ya lo vio, queda <b>confirmado</b>. Después elegís a qué comprobantes va.</p>
            </div>
          )}

          {(modo === "egreso" || modo === "ingreso") && (
            <div className="mt-3">
              {modo === "egreso" && (
                <>
                  <label className="text-xs font-bold text-slate-500">Qué es</label>
                  <select value={categoria} onChange={(e) => setCategoria(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    {CATEGORIAS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </>
              )}
              <label className="mt-2 block text-xs font-bold text-slate-500">Concepto</label>
              <input value={concepto} onChange={(e) => setConcepto(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <p className="mt-2 text-xs text-slate-500">Queda asentado en el libro y confirmado (lo vio el banco).</p>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-slate-200 px-5 py-3">
          <button
            onClick={() => window.confirm("¿Descartar este movimiento? Usalo solo si es un duplicado o no corresponde.") && accion("ignorar", { action: "ignorar" }, "Descartado")}
            disabled={!!ocupado}
            className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-500 hover:bg-slate-100"
          >
            Descartar
          </button>
          <span className="flex-1" />
          <button onClick={onCerrar} className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancelar</button>
          {modo === "egreso" && (
            <button onClick={() => accion("egreso", { action: "egreso", categoria, concepto: concepto || null }, "Egreso registrado")} disabled={!!ocupado}
              className="inline-flex items-center gap-1.5 rounded-lg bg-azul-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-azul-800 disabled:opacity-50">
              {ocupado === "egreso" && <Loader2 className="h-4 w-4 animate-spin" />}Registrar
            </button>
          )}
          {modo === "ingreso" && (
            <button onClick={() => accion("ingreso", { action: "ingreso", concepto: concepto || null }, "Ingreso registrado")} disabled={!!ocupado}
              className="inline-flex items-center gap-1.5 rounded-lg bg-azul-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-azul-800 disabled:opacity-50">
              {ocupado === "ingreso" && <Loader2 className="h-4 w-4 animate-spin" />}Registrar
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
