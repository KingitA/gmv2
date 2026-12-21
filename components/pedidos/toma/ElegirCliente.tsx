"use client"

import { useEffect, useState } from "react"
import { Search, Trash2 } from "lucide-react"
import { fechaHora, formatCuit } from "@/lib/formato"
import { useDebounced } from "@/lib/hooks/use-debounced"
import type { BorradorMostrador, ClienteMostrador } from "@/lib/pedidos/borrador-mostrador"
import { pedirJson } from "./red"

const aCliente = (c: any): ClienteMostrador => ({
  id: c.id, nombre: c.nombre_razon_social || c.razon_social || c.nombre || "", cuit: c.cuit || null,
  direccion: c.direccion || null, localidad: c.localidad || null,
  condicion_iva: c.condicion_iva || null, condicion_entrega: c.condicion_entrega || null,
})
export const datosCliente = (c: ClienteMostrador) => [c.cuit && formatCuit(c.cuit), c.direccion, c.localidad].filter(Boolean).join(" · ")

/** Primer paso: el cliente, o seguir un pedido que quedó sin terminar. */
export function ElegirCliente({ borradores, avisoCopia, onElegir, onSeguir, onDescartar }: {
  borradores: BorradorMostrador[]
  avisoCopia: string | null
  onElegir: (c: ClienteMostrador) => void
  onSeguir: (b: BorradorMostrador) => void
  onDescartar: (b: BorradorMostrador) => void
}) {
  const [q, setQ] = useState("")
  const texto = useDebounced(q.trim(), 300)
  const [r, setR] = useState<{ q: string; lista: any[]; error?: string } | null>(null)
  useEffect(() => {
    if (texto.length < 2) return
    let vivo = true
    pedirJson<any[]>(`/api/clientes/buscar?q=${encodeURIComponent(texto)}`)
      .then((lista) => { if (vivo) setR({ q: texto, lista }) }, (e) => { if (vivo) setR({ q: texto, lista: [], error: e.message }) })
    return () => { vivo = false }
  }, [texto])
  const buscando = q.trim().length >= 2
  const lista = buscando && r?.q === q.trim() ? r : null

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <div className="relative">
          <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder="Buscar cliente por nombre, CUIT o código…" aria-label="Buscar cliente"
            onKeyDown={(e) => { if (e.key === "Enter" && lista?.lista.length === 1) onElegir(aCliente(lista.lista[0])) }}
            className="h-14 w-full rounded-2xl border border-slate-300 bg-white pl-12 pr-4 text-lg text-slate-900 outline-none focus:border-indigo-500" />
        </div>
        {buscando && (
          <div className="mt-2 divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {!lista ? <p className="p-4 text-sm text-slate-500">Buscando…</p>
              : lista.error ? <p className="p-4 text-sm text-red-700">{lista.error}</p>
              : !lista.lista.length ? <p className="p-4 text-sm text-slate-500">No hay clientes con “{q.trim()}”.</p>
              : lista.lista.map((x) => {
                const c = aCliente(x)
                return (
                  <button type="button" key={c.id} onClick={() => onElegir(c)} className="block w-full px-4 py-3 text-left hover:bg-indigo-50">
                    <span className="block font-bold text-slate-900">{c.nombre}</span>
                    <span className="block text-xs text-slate-500">{datosCliente(c)}</span>
                  </button>
                )
              })}
          </div>
        )}
      </div>

      {!buscando && borradores.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-bold text-slate-700">Pedidos sin terminar</h2>
          <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {borradores.map((b) => (
              <div key={b.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-slate-900">{b.cliente.nombre}</p>
                  <p className="text-xs text-slate-500">{b.items.length} {b.items.length === 1 ? "artículo" : "artículos"} · {fechaHora(b.actualizadoAt)}</p>
                </div>
                <button type="button" onClick={() => onSeguir(b)} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700">Seguir</button>
                <button type="button" onClick={() => onDescartar(b)} aria-label={`Descartar el pedido de ${b.cliente.nombre}`} title="Descartar" className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
        </section>
      )}
      {avisoCopia && <p className="px-1 text-xs text-amber-700">{avisoCopia}</p>}
    </div>
  )
}
