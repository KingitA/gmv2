"use client"

// Arqueo de caja chica (Caja del día, rediseño 10/12/2026).
// Se cuenta el efectivo (billete por billete o el total). Al confirmar:
//  1. los cobros en efectivo / cheque físico cargados y sin confirmar que se tildan se confirman
//     (POST /api/pagos/confirmar-lote),
//  2. se cierra la caja (RPC cierre_caja_confirmar: segunda firma de los cobros y ajuste auditado si
//     hay diferencia, con nota obligatoria),
//  3. las líneas del libro de la caja chica (gastos en efectivo, movimientos con la caja grande)
//     quedan confirmadas (verificar_caja_id).
// Pestaña Historial: los últimos cierres de la caja chica.

import { useEffect, useMemo, useState } from "react"
import { useToast } from "@/hooks/use-toast"
import { Loader2, X } from "lucide-react"
import { InputMonto } from "@/components/ui/input-monto"
import { fecha as fmtFecha, moneda } from "@/lib/formato"
import type { FilaCaja } from "@/components/caja/tipos"

const NUM = { fontVariantNumeric: "tabular-nums" } as const
const BILLETES = [20000, 10000, 2000, 1000, 500, 200, 100, 50, 20, 10]

export function CerrarDia({
  fecha,
  cajaChicaId,
  cajaChicaNombre,
  pendientes,
  onCerrar,
  onListo,
}: {
  fecha: string
  cajaChicaId: string
  cajaChicaNombre: string
  /** Lo pendiente que confirma el arqueo (cobros sin confirmar y líneas del libro de la caja chica) */
  pendientes: FilaCaja[]
  onCerrar: () => void
  onListo: () => void
}) {
  const { toast } = useToast()
  const [pestana, setPestana] = useState<"contar" | "historial">("contar")
  const [teorico, setTeorico] = useState<number | null>(null)
  const [sinVerificar, setSinVerificar] = useState<{ id: string; desc: string; monto: number }[]>([])
  const [historial, setHistorial] = useState<any[]>([])
  const [seleccion, setSeleccion] = useState<Record<string, boolean>>({})
  const [billetes, setBilletes] = useState<Record<string, number | null>>({})
  const [total, setTotal] = useState<number | null>(null)
  const [notas, setNotas] = useState("")
  const [guardando, setGuardando] = useState(false)

  // Cobros cargados sin confirmar que entran con el arqueo (efectivo / cheque físico en la oficina)
  const cobrosPend = useMemo(() => pendientes.filter((f) => f.fuente === "pago" && f.via === "arqueo" && f.confirmable && f.pago_id), [pendientes])
  const lineas = useMemo(() => pendientes.filter((f) => f.fuente === "kardex" && f.via === "arqueo"), [pendientes])
  const efectivoDe = (f: FilaCaja) => (f.detalles_resumen ?? []).filter((d) => d.tipo === "efectivo").reduce((s, d) => s + d.monto, 0)

  useEffect(() => {
    fetch(`/api/finanzas/cierres?fecha=${fecha}`)
      .then((r) => r.json())
      .then((d) => {
        const caja = (d.cajas || []).find((c: any) => c.cuenta_id === cajaChicaId)
        setTeorico(caja ? Number(caja.saldos?.BLANCO ?? 0) : null)
        const pagos = (d.pagos_sin_verificar || [])
          .filter((p: any) => (p.pagos_detalle || []).some((det: any) => !["transferencia", "deposito"].includes(det.tipo_pago)))
          .map((p: any) => ({ id: p.id, desc: p.clientes?.nombre ?? "pago", monto: Number(p.monto) }))
        setSinVerificar(pagos)
        setHistorial((d.historial || []).filter((h: any) => h.cuenta_id === cajaChicaId))
        setSeleccion((prev) => ({ ...Object.fromEntries(pagos.map((p: any) => [p.id, true])), ...prev }))
      })
      .catch(() => {})
  }, [fecha, cajaChicaId])
  useEffect(() => {
    setSeleccion((prev) => ({ ...Object.fromEntries(cobrosPend.map((f) => [`p:${f.pago_id}`, !f.requiere_color])), ...prev }))
  }, [cobrosPend])

  const sumaBilletes = BILLETES.reduce((s, b) => s + (billetes[b] ?? 0) * b, 0) + (billetes.monedas ?? 0)
  const usaBilletes = BILLETES.some((b) => (billetes[b] ?? 0) > 0) || (billetes.monedas ?? 0) > 0
  const contado = usaBilletes ? sumaBilletes : total
  const cobrosElegidos = cobrosPend.filter((f) => seleccion[`p:${f.pago_id}`])
  const esperado = teorico == null ? null : teorico + cobrosElegidos.reduce((s, f) => s + efectivoDe(f), 0)
  const diferencia = esperado != null && contado != null ? Math.round((contado - esperado) * 100) / 100 : null

  const cerrar = async () => {
    if (contado == null) {
      toast({ variant: "destructive", title: "Falta el conteo", description: "Contá los billetes o escribí el total" })
      return
    }
    if (diferencia !== null && diferencia !== 0 && !notas.trim()) {
      toast({ variant: "destructive", title: "Hay diferencia — contá el motivo", description: "Antes de cerrar con diferencia, dejá una nota (queda auditada en el ajuste)." })
      return
    }
    setGuardando(true)
    try {
      // 1. Cobros cargados que se confirman con el arqueo
      let confirmados: string[] = []
      const ids = cobrosElegidos.map((f) => f.pago_id as string)
      if (ids.length) {
        const r = await fetch("/api/pagos/confirmar-lote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pago_ids: ids }) })
        const d = await r.json()
        if (!r.ok) throw new Error(d.error || "No se pudieron confirmar los cobros")
        confirmados = d.pago_ids_confirmados || []
        if ((d.errores || []).length) toast({ variant: "destructive", title: "Algunos cobros no se confirmaron", description: (d.errores || []).join(" · ") })
      }
      // 2. Cierre de la caja (+ 3. líneas del libro de la caja chica)
      const abrirRes = await fetch("/api/finanzas/cierres", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "abrir", fecha, cuenta_id: cajaChicaId }) })
      const abrir = await abrirRes.json()
      if (!abrirRes.ok) throw new Error(abrir.error || "No se pudo abrir el cierre")
      const desglose = usaBilletes ? { ...Object.fromEntries(BILLETES.filter((b) => (billetes[b] ?? 0) > 0).map((b) => [String(b), billetes[b]])), monedas: billetes.monedas ?? 0 } : null
      const confRes = await fetch("/api/finanzas/cierres", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirmar",
          cierre_id: abrir.cierre_id,
          saldo_contado: contado,
          desglose,
          pago_ids: [...Object.entries(seleccion).filter(([k, v]) => v && !k.startsWith("p:")).map(([id]) => id), ...confirmados],
          notas: notas || null,
          verificar_caja_id: cajaChicaId,
          fecha,
        }),
      })
      const conf = await confRes.json()
      if (!confRes.ok) throw new Error(conf.error || "No se pudo confirmar el cierre")
      toast({
        title: "Arqueo hecho",
        description: `${diferencia ? `Cerrada con ajuste auditado de ${moneda(Math.abs(diferencia))}. ` : "La caja da bien. "}${confirmados.length + (conf.lineas_confirmadas ?? 0)} movimientos confirmados.`,
      })
      onListo()
    } catch (e: any) {
      toast({ variant: "destructive", title: "El arqueo no se completó", description: e.message })
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-10" onClick={onCerrar}>
      <div className="w-full max-w-3xl rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-slate-200 px-5 py-4">
          <h3 className="text-lg font-bold text-azul-900">Arqueo de {cajaChicaNombre} · {fmtFecha(fecha)}</h3>
          <button onClick={onCerrar} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex gap-1 border-b border-slate-200 px-5">
          {(["contar", "historial"] as const).map((p) => (
            <button key={p} onClick={() => setPestana(p)} className={`border-b-2 px-3 py-2.5 text-sm font-bold ${pestana === p ? "border-azul-700 text-slate-900" : "border-transparent text-slate-400"}`}>
              {p === "contar" ? "Contar" : "Historial de cierres"}
            </button>
          ))}
        </div>

        {pestana === "historial" ? (
          <div className="px-5 py-4">
            {historial.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">Sin cierres todavía</div>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-[11px] uppercase tracking-wide text-slate-400">
                    <th className="py-2">Fecha</th><th className="py-2 text-right">Tenía que haber</th><th className="py-2 text-right">Contado</th><th className="py-2 text-right">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  {historial.map((h) => {
                    const d = Number(h.diferencia ?? Number(h.saldo_contado) - Number(h.saldo_teorico))
                    return (
                      <tr key={h.id} className="border-b border-slate-100" style={NUM}>
                        <td className="py-1.5">{fmtFecha(h.fecha)}</td>
                        <td className="py-1.5 text-right">{moneda(h.saldo_teorico)}</td>
                        <td className="py-1.5 text-right">{moneda(h.saldo_contado)}</td>
                        <td className={`py-1.5 text-right font-semibold ${Math.abs(d) < 0.01 ? "text-slate-400" : "text-red-700"}`}>{Math.abs(d) < 0.01 ? "—" : `${d > 0 ? "+" : "−"}${moneda(Math.abs(d))}`}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        ) : (
          <>
            <div className="grid gap-5 px-5 py-4 md:grid-cols-[230px_1fr]">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Billetes</div>
                <table className="mt-1 text-sm">
                  <tbody>
                    {BILLETES.map((b) => (
                      <tr key={b}>
                        <td className="w-20 py-0.5 text-right font-semibold" style={NUM}>{moneda(b, 0)}</td>
                        <td className="px-2 text-slate-400">×</td>
                        <td className="py-0.5">
                          <InputMonto value={billetes[b] == null ? "" : String(billetes[b])} onChange={(n) => setBilletes((p) => ({ ...p, [b]: n == null ? null : Math.round(n) }))} soloPositivos decimales={0} placeholder="0"
                            className="w-20 rounded-md border border-slate-300 px-2 py-1 text-right text-sm outline-none focus:border-blue-500" style={NUM} />
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td className="py-0.5 text-right text-slate-500">Monedas</td>
                      <td className="px-2 text-slate-400">$</td>
                      <td className="py-0.5">
                        <InputMonto value={billetes.monedas == null ? "" : String(billetes.monedas)} onChange={(n) => setBilletes((p) => ({ ...p, monedas: n }))} soloPositivos placeholder="0"
                          className="w-20 rounded-md border border-slate-300 px-2 py-1 text-right text-sm outline-none focus:border-blue-500" style={NUM} />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="text-sm">
                <div className="rounded-lg border border-slate-200">
                  <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">Saldo de la caja en el sistema</span><b style={NUM}>{teorico != null ? moneda(teorico) : "…"}</b></div>
                  {cobrosElegidos.filter((f) => efectivoDe(f) > 0).map((f) => (
                    <div key={f.id} className="flex justify-between px-3 py-1 text-[13px]"><span className="truncate text-slate-600">+ {f.quien} (sin confirmar)</span><span className="text-green-700" style={NUM}>+{moneda(efectivoDe(f))}</span></div>
                  ))}
                  <div className="flex justify-between border-t border-slate-200 px-3 py-1.5"><b>Tendría que haber</b><b style={NUM}>{esperado != null ? moneda(esperado) : "…"}</b></div>
                </div>

                <label className="mt-3 block text-xs font-bold text-slate-500">Total contado {usaBilletes ? "(suma de los billetes)" : "(o contá los billetes)"}</label>
                {usaBilletes ? (
                  <div className="mt-1 rounded-lg bg-slate-50 px-3 py-2 text-lg font-bold" style={NUM}>{moneda(sumaBilletes)}</div>
                ) : (
                  <InputMonto value={total == null ? "" : String(total)} onChange={(n) => setTotal(n)} soloPositivos placeholder="$ contado"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-right text-base font-semibold outline-none focus:border-blue-500" style={NUM} />
                )}
                {diferencia === null ? null : diferencia === 0 ? (
                  <div className="mt-2 rounded-lg bg-green-50 px-3 py-2 font-bold text-green-700">✓ Da justo</div>
                ) : (
                  <div className="mt-2 rounded-lg bg-red-50 px-3 py-2 font-bold text-red-700" style={NUM}>{diferencia > 0 ? "Sobra" : "Falta"} {moneda(Math.abs(diferencia))}</div>
                )}

                {(cobrosPend.length > 0 || sinVerificar.length > 0) && (
                  <>
                    <div className="mt-4 text-[11px] font-bold uppercase tracking-wide text-slate-400">Se confirman con el arqueo</div>
                    <div className="mt-1 flex flex-col gap-1">
                      {cobrosPend.map((f) => (
                        <label key={f.id} className={`flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5 ${f.requiere_color ? "opacity-60" : "cursor-pointer"}`} title={f.requiere_color ? "Cheque sin color: confirmalo desde la lista" : undefined}>
                          <input type="checkbox" disabled={f.requiere_color} checked={!!seleccion[`p:${f.pago_id}`]} onChange={(e) => setSeleccion((p) => ({ ...p, [`p:${f.pago_id}`]: e.target.checked }))} className="h-4 w-4" />
                          <span className="flex-1 truncate">{f.quien} · {f.forma}</span>
                          <span className="font-semibold" style={NUM}>{moneda(f.entrada ?? 0)}</span>
                        </label>
                      ))}
                      {sinVerificar.map((p) => (
                        <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5">
                          <input type="checkbox" checked={!!seleccion[p.id]} onChange={(e) => setSeleccion((prev) => ({ ...prev, [p.id]: e.target.checked }))} className="h-4 w-4" />
                          <span className="flex-1 truncate">{p.desc}</span>
                          <span className="font-semibold" style={NUM}>{moneda(p.monto)}</span>
                        </label>
                      ))}
                    </div>
                  </>
                )}
                {lineas.length > 0 && (
                  <div className="mt-2 text-xs text-slate-500">
                    También se confirman {lineas.length} gasto{lineas.length > 1 ? "s" : ""} / movimiento{lineas.length > 1 ? "s" : ""} de la caja chica ({lineas.map((l) => l.quien).slice(0, 4).join(", ")}{lineas.length > 4 ? "…" : ""}).
                  </div>
                )}

                <textarea
                  value={notas}
                  onChange={(e) => setNotas(e.target.value)}
                  placeholder={diferencia ? "Motivo de la diferencia (obligatorio)" : "Notas (opcional)"}
                  rows={2}
                  className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button onClick={onCerrar} disabled={guardando} className="rounded-lg border border-slate-300 px-3.5 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancelar</button>
              <button
                onClick={cerrar}
                disabled={guardando || contado == null}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50 ${diferencia ? "bg-amber-600 hover:bg-amber-700" : "bg-green-600 hover:bg-green-700"}`}
              >
                {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
                {diferencia ? `Confirmar con diferencia de ${moneda(Math.abs(diferencia))}` : "Da bien · confirmar"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
