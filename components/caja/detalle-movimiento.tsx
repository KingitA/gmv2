"use client"

// Detalle de una línea de la Caja del día: cuenta, forma, quién la cargó y desde dónde, cómo se
// confirma (o cómo se confirmó), a qué comprobantes se aplicó y el historial. Los botones dependen
// del estado: Confirmar / Registrar / Imputar / Controlar / Anular recibo.

import { useEffect, useState } from "react"
import { X } from "lucide-react"
import { fecha as fmtFecha, fechaHora, hora as fmtHora, moneda } from "@/lib/formato"
import { ETIQUETA_ESTADO, montoDe, type FilaCaja } from "@/components/caja/tipos"

export type AccionCaja = "confirmar" | "registrar" | "imputar" | "controlar" | "anular" | "ver_devolucion"

const NUM = { fontVariantNumeric: "tabular-nums" } as const

export function DetalleMovimiento({ fila, onCerrar, onAccion }: { fila: FilaCaja; onCerrar: () => void; onAccion: (f: FilaCaja, a: AccionCaja) => void }) {
  const [det, setDet] = useState<{ aplicado: { texto: string; monto: number }[]; historial: { at: string | null; texto: string }[]; observaciones: string | null } | null>(null)

  useEffect(() => {
    const q = fila.pago_id ? `pago_id=${fila.pago_id}` : fila.kardex_id ? `kardex_id=${fila.kardex_id}` : null
    if (!q) { setDet({ aplicado: [], historial: [], observaciones: null }); return }
    fetch(`/api/caja/detalle?${q}`).then((r) => r.json()).then((d) => setDet(d.error ? { aplicado: [], historial: [], observaciones: null } : d)).catch(() => setDet({ aplicado: [], historial: [], observaciones: null }))
  }, [fila.pago_id, fila.kardex_id])

  const m = montoDe(fila)
  const et = ETIQUETA_ESTADO[fila.est]
  const esCobro = ["cobro", "transferencia", "echeq"].includes(fila.categoria) && !!fila.pago_id
  const botones: { a: AccionCaja; texto: string; pri?: boolean; peligro?: boolean }[] = []
  if (fila.est === "sin") botones.push({ a: "registrar", texto: "Registrar", pri: true })
  else if (fila.est === "imputar") botones.push({ a: "imputar", texto: "Imputar", pri: true })
  else if (fila.est === "plata") botones.push({ a: "controlar", texto: "Controlar rendición", pri: true })
  else if (fila.fuente === "devolucion") botones.push({ a: "ver_devolucion", texto: "Ver devolución", pri: true })
  else if (fila.fuente === "vep") { /* se firma en Credicoop; lo salda el débito del banco */ }
  else if (fila.est === "pend" || fila.est === "firma") {
    if (fila.fuente === "pago" && !fila.confirmable) { /* viaja con su rendición */ }
    else botones.push({ a: "confirmar", texto: fila.fuente === "cargo" ? "Registrar en el libro" : "Confirmar a mano", pri: true })
  }
  if (fila.est === "ok" && esCobro && fila.fuente === "kardex" && fila.estado.tipo !== "error") botones.push({ a: "anular", texto: "Anular recibo", peligro: true })

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-14" onClick={onCerrar}>
      <div className="w-full max-w-xl rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-slate-200 px-5 py-4">
          <h3 className="min-w-0 truncate text-lg font-bold text-azul-900">{fila.quien}</h3>
          <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${et.cls}`}>{et.texto}</span>
          <button onClick={onCerrar} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="px-5 py-4">
          <div className={`text-2xl font-extrabold ${m.signo === "+" ? "text-green-700" : m.signo === "−" ? "text-red-700" : "text-slate-800"}`} style={NUM}>
            {m.signo}{moneda(m.valor)}
          </div>

          <div className="mt-4 text-[11px] font-bold uppercase tracking-wide text-slate-400">Datos</div>
          <dl className="mt-1.5 grid grid-cols-[150px_1fr] gap-x-3 gap-y-1.5 text-sm">
            {fila.cuenta_txt && <><dt className="text-slate-500">Cuenta</dt><dd className="font-semibold">{fila.cuenta_txt}</dd></>}
            {fila.forma && <><dt className="text-slate-500">Forma</dt><dd>{fila.forma}{fila.num ? ` · N.º ${fila.num}` : ""}</dd></>}
            {fila.medio && <><dt className="text-slate-500">Detalle</dt><dd className="text-slate-700">{fila.medio}</dd></>}
            <dt className="text-slate-500">Cargó</dt><dd>{fila.cargo ?? "—"}</dd>
            {fila.desde_donde && <><dt className="text-slate-500">Desde</dt><dd>{fila.desde_donde}</dd></>}
            <dt className="text-slate-500">Fecha</dt><dd style={NUM}>{fmtFecha(fila.fecha)}{fila.hora ? ` ${fmtHora(fila.hora)}` : ""}</dd>
            <dt className="text-slate-500">{fila.est === "ok" ? "Confirmado" : "Se confirma"}</dt><dd>{fila.como ?? "—"}</dd>
            {fila.banco === "no_aparecio" && <><dt className="text-slate-500">Banco</dt><dd className="font-semibold text-red-700">Todavía no apareció en el banco</dd></>}
            {fila.observaciones && <><dt className="text-slate-500">Observaciones</dt><dd>{fila.observaciones}</dd></>}
          </dl>

          {fila.banco_mov && (
            <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-600">
              El banco <b>{fila.banco_mov.cuenta}</b> informa{fila.banco_mov.nombre ? <> a <b>{fila.banco_mov.nombre}</b></> : null}
              {fila.banco_mov.cuit ? ` (CUIT ${fila.banco_mov.cuit})` : ""}{fila.banco_mov.concepto ? ` · ${fila.banco_mov.concepto}` : ""}.
            </div>
          )}

          {(det?.aplicado.length ?? 0) > 0 && (
            <>
              <div className="mt-4 text-[11px] font-bold uppercase tracking-wide text-slate-400">A qué comprobantes va</div>
              <table className="mt-1.5 w-full overflow-hidden rounded-lg border border-slate-200 text-sm">
                <tbody>
                  {det!.aplicado.map((x, i) => (
                    <tr key={i} className="border-b border-slate-100 last:border-0">
                      <td className="px-3 py-1.5">{x.texto}</td>
                      <td className="px-3 py-1.5 text-right font-semibold" style={NUM}>{moneda(x.monto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {(det?.historial.length ?? 0) > 0 && (
            <>
              <div className="mt-4 text-[11px] font-bold uppercase tracking-wide text-slate-400">Historial</div>
              <div className="mt-1.5 border-l-2 border-slate-200 pl-3 text-[13px]">
                {det!.historial.map((h, i) => (
                  <div key={i} className="py-0.5">
                    <span className="mr-2 text-slate-400" style={NUM}>{h.at ? fechaHora(h.at) : "—"}</span>{h.texto}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-slate-200 px-5 py-3">
          {botones.filter((b) => b.peligro).map((b) => (
            <button key={b.a} onClick={() => onAccion(fila, b.a)} className="rounded-lg px-3 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50">{b.texto}</button>
          ))}
          <span className="flex-1" />
          <button onClick={onCerrar} className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cerrar</button>
          {botones.filter((b) => !b.peligro).map((b) => (
            <button key={b.a} onClick={() => onAccion(fila, b.a)} className="rounded-lg bg-azul-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-azul-800">{b.texto}</button>
          ))}
        </div>
      </div>
    </div>
  )
}
