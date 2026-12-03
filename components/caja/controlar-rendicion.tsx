"use client"

// Control físico de una rendición desde la Caja del Día (Etapa 3).
// Cuando el chofer/viajante trae el sobre: se coteja cheque por cheque y el
// efectivo contra lo declarado, CON LA PERSONA ADELANTE. Confirmar dispara el
// RPC rendicion_confirmar (efectivo a la caja elegida, transferencias a
// conciliación, diferencia auditada con forzar explícito).

import { SelectNativo } from "@/components/ui/select-buscable"
import { useEffect, useMemo, useState } from "react"
import { createClient } from "@/lib/supabase/client"
import { useToast } from "@/hooks/use-toast"
import { Loader2 } from "lucide-react"
import { CargaProgreso } from "@/components/ui/carga-progreso"
import type { CuentaFondos } from "./registrar-cobro"
import { InputMonto } from "@/components/ui/input-monto"
import { fecha, moneda, redondear } from "@/lib/formato"
import { parsearMarcaAjuste } from "@/lib/cobranzas/ajuste"
import { GastosRendicion } from "./gastos-rendicion"
import type { DecisionGasto } from "@/lib/viajes/gastos-rendicion"

const NUM = { fontVariantNumeric: "tabular-nums" } as const

interface ChequeFisico {
  key: string
  /** El papel: un cheque compartido entre varios clientes es UN papel con un detalle por cobro (P2-36) */
  papel: string
  pago_id: string
  cliente: string
  banco: string
  numero: string
  vencimiento: string | null
  monto: number
  color: string | null
}

export function ControlarRendicion({
  rendicionId,
  cuentas,
  onCerrar,
  onListo,
}: {
  rendicionId: string
  cuentas: CuentaFondos[]
  onCerrar: () => void
  onListo: () => void
}) {
  const { toast } = useToast()
  const [cargando, setCargando] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [rendicion, setRendicion] = useState<any>(null)
  const [cheques, setCheques] = useState<ChequeFisico[]>([])
  const [digitales, setDigitales] = useState<{ desc: string; monto: number }[]>([])
  const [pagosDigitales, setPagosDigitales] = useState<string[]>([])
  const [pagosSinColor, setPagosSinColor] = useState<{ pago_id: string; cliente: string }[]>([])
  const [checks, setChecks] = useState<Record<string, boolean>>({})
  const [colores, setColores] = useState<Record<string, "BLANCO" | "NEGRO">>({})
  const [efectivoContado, setEfectivoContado] = useState("")
  const [cajaDestino, setCajaDestino] = useState("")
  const [requiereForzar, setRequiereForzar] = useState(false)
  // Pagos declarados (para rechazar uno que no llegó / está mal / era prueba)
  const [pagosDeclarados, setPagosDeclarados] = useState<{ id: string; cliente: string; monto: number; medios: string; ajuste: number }[]>([])
  const [rechazando, setRechazando] = useState<string | null>(null)
  // Detalle uno por uno (gastos, fondos, retiros de comisión): misma fuente que
  // el historial de Cobros (rendiciones-resumen) — informativo, no bloquea.
  const [detalle, setDetalle] = useState<any | null>(null)
  const [recarga, setRecarga] = useState(0)
  // #43: decisiones sobre los gastos del viaje (se aplican al confirmar)
  const [decisionesGastos, setDecisionesGastos] = useState<Record<string, DecisionGasto>>({})

  const cajas = useMemo(() => cuentas.filter((c) => c.grupo === "EFECTIVO"), [cuentas])
  const bancos = useMemo(() => cuentas.filter((c) => c.grupo === "BANCOS"), [cuentas])

  useEffect(() => {
    const cargar = async () => {
      try {
        const supabase = createClient()
        const { data: rend, error: rendErr } = await supabase
          .from("rendiciones")
          .select("*, rendicion_items(pago_id)")
          .eq("id", rendicionId)
          .single()
        if (rendErr) throw rendErr
        const pagoIds = (rend.rendicion_items || []).map((i: any) => i.pago_id)
        const { data: pagosAll, error: pagErr } = await supabase
          .from("pagos_clientes")
          .select("id, monto, estado, cliente_id, observaciones, clientes(nombre), pagos_detalle(*)")
          .in("id", pagoIds.length ? pagoIds : ["00000000-0000-0000-0000-000000000000"])
        if (pagErr) throw pagErr
        // Un pago ya rechazado/anulado no forma parte de lo que se rinde
        const pagos = (pagosAll || []).filter((p: any) => ["pendiente", "pendiente_rendicion"].includes(p.estado))

        // Fondos ("a cuenta viaje") y gastos del viaje: parte del esperado en
        // mano (esperado = cobrado + fondos − gastos). Se usan los valores
        // CONGELADOS en la rendición al declararla (columnas fondos_viaje /
        // gastos_viaje, migración 20260929); si la rendición es anterior a la
        // migración, se leen en vivo. Rendiciones sin viaje (vendedor): 0.
        let fondosViaje = Number(rend.fondos_viaje ?? 0)
        let gastosViaje = Number(rend.gastos_viaje ?? 0)
        if (rend.viaje_id && rend.fondos_viaje == null) {
          const [{ data: vf }, { data: vg }] = await Promise.all([
            supabase.from("viajes_fondos").select("monto").eq("viaje_id", rend.viaje_id),
            supabase.from("viajes_gastos").select("monto").eq("viaje_id", rend.viaje_id).neq("estado", "rechazado"),
          ])
          fondosViaje = (vf || []).reduce((s: number, f: any) => s + Number(f.monto), 0)
          gastosViaje = (vg || []).reduce((s: number, g: any) => s + Number(g.monto), 0)
        }
        setFondos(redondear(fondosViaje))
        setGastos(redondear(gastosViaje))

        // Retiros que el vendedor hizo de lo cobrado: rendicion_crear v4 los
        // descuenta del esperado (ya están debitados en su cuenta personal).
        // Sin esto el panel mostraba "retiene" lo que en realidad retiró.
        const { data: rets } = await supabase
          .from("billetera_movimientos")
          .select("monto")
          .eq("rendicion_id", rendicionId)
          .eq("referencia_tipo", "retiro_efectivo")
        setRetiros(redondear((rets || []).reduce((s: number, m: any) => s - Number(m.monto || 0), 0)))

        fetch("/api/pagos-clientes/rendiciones-resumen")
          .then((r) => r.json())
          .then((d) => setDetalle((d.rendiciones || []).find((x: any) => x.id === rendicionId) || null))
          .catch(() => {})

        const fisicos: ChequeFisico[] = []
        const digs: { desc: string; monto: number }[] = []
        const digPagos: string[] = []
        const sinColor: { pago_id: string; cliente: string }[] = []
        const declarados: { id: string; cliente: string; monto: number; medios: string; ajuste: number }[] = []
        for (const p of pagos || []) {
          const cliente = (p as any).clientes?.nombre ?? "Cliente"
          declarados.push({
            id: p.id,
            cliente,
            monto: Number(p.monto),
            medios: ((p as any).pagos_detalle || []).map((d: any) => `${d.tipo_pago} ${moneda(Number(d.monto))}`).join(" + "),
            // P2-37: ajuste por redondeo del cobro ([AJUSTE:x], + faltó / − sobró). Se asienta
            // solo al aceptar la rendición (≤ 1 %) y cae en la caja de ajustes: acá se muestra.
            ajuste: parsearMarcaAjuste((p as any).observaciones),
          })
          let soloDigital = true
          for (const d of (p as any).pagos_detalle || []) {
            const esEcheq = d.tipo_pago === "cheque" && d.color_cheque === "ECHEQ"
            if (d.tipo_pago === "cheque" && !esEcheq) {
              soloDigital = false
              fisicos.push({
                key: d.id,
                papel: d.cheque_id || (d.numero_cheque ? `${d.banco}|${d.numero_cheque}|${d.cuit_emisor ?? ""}|${d.fecha_cheque ?? ""}` : d.id),
                pago_id: p.id,
                cliente,
                banco: d.banco ?? "—",
                numero: d.numero_cheque ?? "—",
                vencimiento: d.fecha_cheque,
                monto: Number(d.monto),
                color: d.color_cheque,
              })
              if (!d.color_cheque || d.color_cheque === "PENDIENTE") {
                if (!sinColor.some((s) => s.pago_id === p.id)) sinColor.push({ pago_id: p.id, cliente })
              }
            } else if (d.tipo_pago === "efectivo") {
              soloDigital = false
            } else {
              digs.push({
                desc: `${esEcheq ? "⚡ Echeq" : d.tipo_pago === "transferencia" ? "🏦 Transferencia" : "🏧 Depósito"} · ${cliente}`,
                monto: Number(d.monto),
              })
            }
          }
          if (soloDigital) digPagos.push(p.id)
        }
        setRendicion(rend)
        setCheques(fisicos)
        setDigitales(digs)
        setPagosDigitales(digPagos)
        setPagosSinColor(sinColor)
        setPagosDeclarados(declarados)
        setEfectivoContado(String(Number(rend.efectivo_declarado ?? 0)))
      } catch (e: any) {
        toast({ variant: "destructive", title: "Error", description: e.message })
        onCerrar()
      } finally {
        setCargando(false)
      }
    }
    cargar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendicionId, recarga])

  // Rechazar un cobro declarado: nunca tocó libro ni caja, se descarta limpio
  // (pago → rechazado, imputaciones pendientes fuera, cheques ANULADO). Si la
  // rendición queda vacía, se cancela sola y desaparece de "Esperando la plata".
  const rechazarPago = async (p: { id: string; cliente: string; monto: number }) => {
    const motivo = window.prompt(`Rechazar el cobro de ${p.cliente} por ${moneda(p.monto)}.\n¿Motivo? (no llegó la plata, mal cargado, prueba…)`)
    if (motivo === null) return
    if (!motivo.trim()) {
      toast({ variant: "destructive", title: "Indicá el motivo del rechazo" })
      return
    }
    setRechazando(p.id)
    try {
      const res = await fetch(`/api/finanzas/rendiciones/${rendicionId}/rechazar-pago`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pago_id: p.id, motivo: motivo.trim() }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "No se pudo rechazar")
      toast({ title: "Pago rechazado", description: data.mensaje })
      if (data.rendicion_cancelada) onListo()
      else setRecarga((n) => n + 1)
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message })
    } finally {
      setRechazando(null)
    }
  }

  // P2-36: se muestra (y se tilda) por papel; un cheque compartido es una sola fila repartida
  const papeles = [...cheques.reduce((m, c) => {
    const g = m.get(c.papel) || { papel: c.papel, banco: c.banco, numero: c.numero, vencimiento: c.vencimiento, total: 0, partes: [] as ChequeFisico[] }
    g.total = redondear(g.total + c.monto)
    g.partes.push(c)
    return m.set(c.papel, g)
  }, new Map<string, { papel: string; banco: string; numero: string; vencimiento: string | null; total: number; partes: ChequeFisico[] }>()).values()]
  const papelTildado = (g: (typeof papeles)[number]) => g.partes.every((c) => checks[c.key])
  const chequesFaltantes = papeles.filter((g) => !papelTildado(g))
  const [fondos, setFondos] = useState(0)
  const [gastos, setGastos] = useState(0)
  const [retiros, setRetiros] = useState(0)
  const efectivoDeclarado = Number(rendicion?.efectivo_declarado ?? 0)
  // Lo que los COBROS dicen que entró en efectivo (Σ pagos_detalle efectivo).
  // Es contra esto que se mide la diferencia: si el vendedor cobró 1.241.200 y
  // trae 1.241.000, faltan 200 aunque él haya "declarado" 1.241.000.
  const efectivoRegistrado = Number(rendicion?.efectivo_registrado ?? 0)
  const contadoNum = Number(efectivoContado) || 0
  // Esperado en mano = cobrado + a cuenta viaje − gastos declarados − retiros.
  // Dos ejes (mismos que el SQL): retención = esperado − declarado (ya
  // asentada en la CC del cobrador al declarar) y diferencia de oficina =
  // contado − declarado (lo que decide "confirmar con diferencia").
  const esperado = redondear(efectivoRegistrado + fondos - gastos - retiros)
  const difEfectivo = redondear(contadoNum - efectivoDeclarado)
  const retencion = redondear(esperado - efectivoDeclarado)

  const confirmar = async (forzar: boolean) => {
    if (!cajaDestino) {
      toast({ variant: "destructive", title: "Falta el destino", description: "Elegí a qué caja o banco entra el efectivo" })
      return
    }
    const faltanColores = pagosSinColor.filter((s) => !colores[s.pago_id])
    if (faltanColores.length) {
      toast({
        variant: "destructive",
        title: "Cheques sin color",
        description: `Asigná BLANCO o NEGRO a: ${faltanColores.map((f) => f.cliente).join(", ")}`,
      })
      return
    }
    const rechazoSinMotivo = Object.values(decisionesGastos).some((d) => !d.aprobar && !d.motivo?.trim())
    if (rechazoSinMotivo) {
      toast({ variant: "destructive", title: "Falta el motivo", description: "Escribí por qué se rechaza el gasto" })
      return
    }
    setGuardando(true)
    try {
      // Verificados: TODOS los cobros declarados, salvo los que traen cheques
      // físicos sin tildar. (Antes solo entraban los que tenían cheques o eran
      // 100% digitales: un cobro solo en efectivo nunca se verificaba y el RPC
      // cortaba con "ningún pago verificado".)
      const pagosVerificados = pagosDeclarados
        .map((p) => p.id)
        .filter((pid) => cheques.filter((c) => c.pago_id === pid).every((c) => checks[c.key]))
      // Los que NO se verifican (cheque sin tildar) no se confirman y vuelven
      // calladitos a la billetera del cobrador como plata en mano (auditoría
      // 21/10). Que la oficina lo sepa antes, y que elija rechazar si el
      // cheque no existe.
      const sinVerificar = pagosDeclarados.filter((p) => !pagosVerificados.includes(p.id))
      if (
        sinVerificar.length &&
        !window.confirm(
          `Estos cobros NO se confirman porque falta tildar su cheque:\n\n` +
            sinVerificar.map((p) => `• ${p.cliente} — ${moneda(p.monto)}`).join("\n") +
            `\n\nVuelven a la billetera del cobrador como plata en mano: tiene que traerlos en la próxima rendición.` +
            `\nSi el cheque no existe o está mal cargado, cancelá y usá "Rechazar" en ese cobro.\n\n¿Confirmar el resto?`,
        )
      ) {
        setGuardando(false)
        return
      }
      const res = await fetch(`/api/finanzas/rendiciones/${rendicionId}/confirmar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caja_destino_tipo: cajaDestino.split(":")[0] || "CAJA",
          caja_destino_id: cajaDestino.split(":")[1] || cajaDestino,
          efectivo_declarado: contadoNum,
          pagos_verificados: pagosVerificados,
          forzar_diferencia: forzar,
          colores_cheque: Object.keys(colores).length ? colores : undefined,
          gastos: Object.values(decisionesGastos),
        }),
      })
      const data = await res.json()
      if (res.status === 409 && data.requiere_forzar) {
        setRequiereForzar(true)
        toast({
          variant: "destructive",
          title: "Hay diferencia de efectivo",
          description: "Revisala con el cobrador. Si es real, confirmá CON diferencia (queda auditada).",
        })
        return
      }
      if (!res.ok) throw new Error(data.error || "Error confirmando la rendición")
      if (data.gastos_errores?.length) {
        toast({ variant: "destructive", title: "Rendición confirmada, pero algún gasto no se pudo resolver", description: `${data.gastos_errores[0]}. Resolvelo desde el viaje (arqueo).` })
      }
      toast({
        title: "Rendición confirmada",
        description:
          "El efectivo entró a la caja y las transferencias pasaron a conciliación." +
          (sinVerificar.length ? ` ${sinVerificar.length} cobro(s) sin verificar volvieron a la billetera del cobrador.` : ""),
      })
      onListo()
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message })
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCerrar}>
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {cargando ? (
          <CargaProgreso compacto mensajes={["Buscando la rendición…", "Sumando efectivo y cheques…", "Revisando gastos y fondos…", "Ya casi está…"]} className="mx-auto max-w-sm py-10" />
        ) : (
          <>
            <h3 className="text-base font-bold tracking-tight text-azul-900">
              Controlar rendición — {rendicion?.cobrador_tipo}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Cotejá lo que te entregó contra lo declarado, con la persona adelante. Las
              transferencias y echeqs ya viajan por su canal — esto es solo lo físico.
            </p>

            {/* Sin pagos vigentes: todos rechazados/anulados por otra vía —
                no hay nada que recibir, solo cancelarla para que no quede
                "en viaje" para siempre del lado del cobrador. */}
            {pagosDeclarados.length === 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-semibold text-amber-800">
                  Esta rendición quedó sin pagos vigentes (fueron rechazados o anulados).
                </p>
                <p className="mt-0.5 text-xs text-amber-700">No hay plata para recibir — cancelala para cerrarla.</p>
                <button
                  onClick={async () => {
                    setGuardando(true)
                    try {
                      const res = await fetch(`/api/finanzas/rendiciones/${rendicionId}/cancelar`, { method: "POST" })
                      const data = await res.json()
                      if (!res.ok) throw new Error(data.error || "No se pudo cancelar")
                      toast({ title: "Rendición cancelada" })
                      onListo()
                    } catch (e: any) {
                      toast({ variant: "destructive", title: "Error", description: e.message })
                    } finally {
                      setGuardando(false)
                    }
                  }}
                  disabled={guardando}
                  className="mt-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  Cancelar rendición
                </button>
              </div>
            )}

            {/* Se declaró mal (p.ej. efectivo 0): vuelve al cobrador para que
                rinda de nuevo, sin tocar los cobros. */}
            {pagosDeclarados.length > 0 && (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <p className="text-xs text-slate-600">
                  ¿Declaró mal? Devolvésela: los cobros quedan en su mano y vuelve a rendir con el arqueo correcto.
                </p>
                <button
                  onClick={async () => {
                    const motivo = prompt("¿Por qué se devuelve? (lo ve el cobrador)") ?? ""
                    if (!motivo.trim()) return
                    setGuardando(true)
                    try {
                      const res = await fetch(`/api/finanzas/rendiciones/${rendicionId}/devolver`, {
                        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ motivo }),
                      })
                      const data = await res.json()
                      if (!res.ok) throw new Error(data.error || "No se pudo devolver")
                      toast({ title: "Rendición devuelta al cobrador", description: "Los cobros siguen en su billetera; el viaje volvió a en curso." })
                      onListo()
                    } catch (e: any) {
                      toast({ variant: "destructive", title: "Error", description: e.message })
                    } finally {
                      setGuardando(false)
                    }
                  }}
                  disabled={guardando}
                  className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Devolver al cobrador
                </button>
              </div>
            )}

            {/* Pagos declarados: qué cobros trae, con opción de rechazar uno */}
            {pagosDeclarados.length > 0 && (
              <div className="mt-4">
                <div className="text-sm font-bold text-azul-900">
                  Cobros declarados ({pagosDeclarados.length})
                </div>
                <div className="mt-1.5 flex flex-col gap-1">
                  {pagosDeclarados.map((p) => (
                    <div key={p.id} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm">
                      <span className="flex-1 min-w-0 truncate">
                        {p.cliente} <span className="text-xs text-slate-400">· {p.medios || "sin detalle"}</span>
                      </span>
                      {Math.abs(p.ajuste) > 0.005 && (
                        <span
                          className="shrink-0 rounded-full bg-ambar-50 px-2 py-0.5 text-[11px] font-semibold text-ambar-800"
                          title={p.ajuste > 0 ? "Faltó plata: se le perdona al cliente (en contra de la empresa)" : "Sobró plata: no le queda a favor al cliente"}
                        >
                          Ajuste por redondeo {p.ajuste > 0 ? "" : "(sobrante) "}<span style={NUM}>{moneda(Math.abs(p.ajuste))}</span> — va a la caja de ajustes
                        </span>
                      )}
                      <span className="font-semibold" style={NUM}>{moneda(p.monto)}</span>
                      <button
                        type="button"
                        onClick={() => rechazarPago(p)}
                        disabled={rechazando === p.id || guardando}
                        title="No llegó la plata / mal cargado / prueba: el cobro se descarta, no entra a caja ni a la cuenta del cliente"
                        className="rounded-md border border-red-200 px-2 py-0.5 text-[11px] font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        {rechazando === p.id ? "…" : "✕ Rechazar"}
                      </button>
                    </div>
                  ))}
                </div>
                {pagosDeclarados.some((p) => Math.abs(p.ajuste) > 0.005) && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Ajustes por redondeo de esta rendición:{" "}
                    <b style={NUM}>{moneda(redondear(pagosDeclarados.reduce((s, p) => s + Math.abs(p.ajuste), 0)))}</b>. Se asientan al aceptar la rendición
                    (hasta el 1 % de cada cobro) y quedan en la caja de ajustes de Finanzas.
                  </p>
                )}
              </div>
            )}

            {/* Cheques físicos */}
            {cheques.length > 0 && (
              <div className="mt-4">
                <div className="text-sm font-bold text-azul-900">
                  Cheques en el sobre — tildá los que están
                </div>
                <div className="mt-1.5 flex flex-col gap-1.5">
                  {papeles.map((g) => (
                    <label
                      key={g.papel}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${
                        papelTildado(g) ? "border-green-300 bg-green-50" : "border-slate-200 bg-slate-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={papelTildado(g)}
                        onChange={(e) => setChecks((prev) => ({ ...prev, ...Object.fromEntries(g.partes.map((c) => [c.key, e.target.checked])) }))}
                        className="h-4 w-4"
                      />
                      <span className="flex-1 min-w-0">
                        <span className="block truncate">
                          📄 {g.banco} {g.numero}
                          {g.vencimiento ? ` · venc ${fecha(g.vencimiento)}` : ""}
                          {g.partes.length === 1 && <> · <span className="text-slate-500">{g.partes[0].cliente}</span></>}
                        </span>
                        {g.partes.length > 1 && (
                          <span className="block truncate text-xs text-slate-500" title="Un solo cheque que paga a varios clientes">
                            Compartido: {g.partes.map((c) => `${c.cliente} ${moneda(c.monto)}`).join(" · ")}
                          </span>
                        )}
                      </span>
                      <span className="font-semibold" style={NUM}>
                        {moneda(g.total)}
                      </span>
                    </label>
                  ))}
                </div>
                {chequesFaltantes.length > 0 && (
                  <p className="mt-1.5 text-xs font-semibold text-amber-700">
                    ⚠ {chequesFaltantes.length} cheque{chequesFaltantes.length > 1 ? "s" : ""} sin
                    tildar: su cobro NO se confirma y vuelve a la billetera del cobrador (lo trae en
                    la próxima rendición). Si el cheque no existe, rechazá ese cobro.
                  </p>
                )}
              </div>
            )}

            {/* Colores pendientes */}
            {pagosSinColor.length > 0 && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs font-semibold text-amber-800">
                  Cheques a cuenta sin color — elegí el circuito de cada pago:
                </p>
                {pagosSinColor.map((s) => (
                  <div key={s.pago_id} className="mt-2 flex items-center gap-2 text-sm">
                    <span className="flex-1 truncate">{s.cliente}</span>
                    {(["BLANCO", "NEGRO"] as const).map((c) => (
                      <button
                        key={c}
                        onClick={() => setColores((prev) => ({ ...prev, [s.pago_id]: c }))}
                        className={`rounded-lg border px-3 py-1 text-xs font-bold ${
                          colores[s.pago_id] === c
                            ? c === "BLANCO"
                              ? "border-slate-800 bg-white ring-2 ring-slate-800"
                              : "border-slate-900 bg-slate-900 text-white ring-2 ring-slate-900"
                            : "border-slate-300 bg-white text-slate-500"
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {/* Efectivo: desglose del esperado en mano + control contra lo declarado */}
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="grid max-w-xs grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-sm" style={NUM}>
                <span className="text-slate-600">💵 Cobrado en efectivo</span>
                <span className="text-right font-semibold">{moneda(efectivoRegistrado)}</span>
                {fondos > 0 && (
                  <>
                    <span className="text-slate-600">+ A cuenta del viaje</span>
                    <span className="text-right font-semibold">{moneda(fondos)}</span>
                  </>
                )}
                {gastos > 0 && (
                  <>
                    <span className="text-slate-600">− Gastos declarados</span>
                    <span className="text-right font-semibold">{moneda(gastos)}</span>
                  </>
                )}
                {retiros > 0 && (
                  <>
                    <span className="text-slate-600">− Retiró para él (ya en su cuenta)</span>
                    <span className="text-right font-semibold">{moneda(retiros)}</span>
                  </>
                )}
                <span className="border-t border-slate-300 pt-0.5 font-bold text-slate-800">= Esperado en mano</span>
                <span className="border-t border-slate-300 pt-0.5 text-right font-bold">{moneda(esperado)}</span>
              </div>
              <p className="mt-2 text-sm">
                Declaró enviar: <b style={NUM}>{moneda(efectivoDeclarado)}</b>
                {Math.abs(retencion) > 0.005 && (
                  <span className={`ml-1.5 text-xs font-semibold ${retencion > 0 ? "text-amber-700" : "text-sky-700"}`} style={NUM}>
                    {retencion > 0
                      ? `(retiene ${moneda(retencion)} — ya debitado en su cuenta al declarar)`
                      : `(entregó ${moneda(-retencion)} de más — ya a su favor)`}
                  </span>
                )}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                <span className="flex items-center gap-1.5">
                  Contado por vos:
                  <InputMonto
                    value={efectivoContado}
                    onChange={(n) => setEfectivoContado(n == null ? "" : String(n))}
                    soloPositivos
                    className="w-32 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-right text-sm font-semibold outline-none focus:border-blue-500"
                    style={NUM}
                  />
                </span>
                {difEfectivo === 0 ? (
                  <span className="rounded-full bg-green-100 px-3 py-0.5 text-[11px] font-bold text-green-700">
                    ✓ coincide con lo declarado
                  </span>
                ) : (
                  <span className="rounded-full bg-red-100 px-3 py-0.5 text-[11px] font-bold text-red-700" style={NUM}>
                    {difEfectivo > 0 ? "sobra" : "falta"} {moneda(Math.abs(difEfectivo))} vs lo declarado
                  </span>
                )}
              </div>
              {difEfectivo !== 0 && (
                <p className="mt-2 text-xs text-slate-500">
                  Si confirmás con diferencia: a la caja entra lo que contaste y la diferencia con lo declarado
                  {difEfectivo < 0 ? " le queda debiendo en su cuenta" : " queda a favor suyo en su cuenta"} (auditada).
                  Si la plata tiene que aparecer ahora, no confirmes: dejá la rendición esperando.
                </p>
              )}
            </div>

            {/* Digitales informativos */}
            {digitales.length > 0 && (
              <div className="mt-3 text-xs text-slate-400">
                Ya asentado aparte:{" "}
                {digitales.map((d) => `${d.desc} ${moneda(d.monto)}`).join(" · ")}
              </div>
            )}

            {/* Detalle del viaje: gastos y fondos uno por uno, retiros, observaciones */}
            {detalle && ((detalle.gastos?.length ?? 0) + (detalle.fondos?.length ?? 0) + (detalle.retiros?.length ?? 0) > 0 || detalle.observaciones) && (
              <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 md:grid-cols-3">
                {[
                  { titulo: "Fondos del viaje", items: detalle.fondos },
                  { titulo: "Gastos del viaje", items: detalle.gastos },
                  { titulo: "Retiros de comisión del período", items: detalle.retiros },
                ].map(
                  (sec) =>
                    (sec.items?.length ?? 0) > 0 && (
                      <div key={sec.titulo}>
                        <p className="text-xs font-semibold text-neutro-500">{sec.titulo}</p>
                        {sec.items.map((m: any, i: number) => (
                          <div key={i} className="flex items-center justify-between text-[11px] text-slate-600">
                            <span className="truncate">{m.concepto || m.descripcion || "—"}</span>
                            <span style={NUM}>{moneda(Math.abs(Number(m.monto)))}</span>
                          </div>
                        ))}
                      </div>
                    )
                )}
                {detalle.observaciones && (
                  <p className="text-[11px] text-slate-500 md:col-span-3">💬 {detalle.observaciones}</p>
                )}
              </div>
            )}

            {/* #43: gastos del viaje — aprobar o rechazar al aceptar la rendición */}
            {rendicion?.viaje_id && (
              <GastosRendicion viajeId={rendicion.viaje_id} decisiones={decisionesGastos} onChange={setDecisionesGastos} />
            )}

            {/* Caja destino + acciones */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-500">Destino del efectivo:</span>
              <SelectNativo
                value={cajaDestino}
                onChange={(e) => setCajaDestino(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-blue-500"
              >
                <option value="">Elegir destino…</option>
                <optgroup label="Cajas">
                  {cajas.map((c) => (
                    <option key={c.cuenta_id} value={`CAJA:${c.cuenta_id}`}>
                      💵 {c.nombre}
                    </option>
                  ))}
                </optgroup>
                {/* Depósito directo del efectivo en el banco (lo tenía el
                    historial de Cobros; el RPC ya acepta BANCO) */}
                <optgroup label="Bancos">
                  {bancos.map((c) => (
                    <option key={c.cuenta_id} value={`BANCO:${c.cuenta_id}`}>
                      🏦 {c.nombre}
                    </option>
                  ))}
                </optgroup>
              </SelectNativo>
              {!cajaDestino && (
                <span className="text-xs font-semibold text-amber-600">← Falta indicar destino</span>
              )}
            </div>

            <div className="mt-4 flex items-center gap-2">
              {requiereForzar || difEfectivo !== 0 ? (
                <button
                  onClick={() => confirmar(true)}
                  disabled={guardando || !cajaDestino}
                  title={!cajaDestino ? "Falta indicar el destino del efectivo" : undefined}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
                  Confirmar CON diferencia (queda auditada)
                </button>
              ) : (
                <button
                  onClick={() => confirmar(false)}
                  disabled={guardando || !cajaDestino}
                  title={!cajaDestino ? "Falta indicar el destino del efectivo" : undefined}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                >
                  {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
                  ✓ Confirmar — el efectivo entra al arqueo
                </button>
              )}
              <button
                onClick={onCerrar}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"
              >
                Cancelar
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
