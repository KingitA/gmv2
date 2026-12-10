"use client"

// ─── La Caja del Día (rediseño 10/12/2026) ───────────────────────────────────
// UNA lista con todos los movimientos de plata: cobros (vendedores, mostrador, caja), pagos a
// proveedores, gastos, movimientos entre cuentas, rendiciones, lo que trae el banco y los impuestos /
// gastos bancarios (pestaña aparte). Cada línea: hora, movimiento, monto, estado y un botón
// (Confirmar / Registrar / Imputar / Controlar). Tocando la línea se abre el detalle.
// "Pendientes" muestra todo lo que falta confirmar, de cualquier fecha. Cómo se confirma cada cosa:
// lib/caja/confirmacion.ts. Arriba: Cargar, Movimiento entre cuentas, Arqueo y Actualizar bancos.

import { useCallback, useEffect, useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, Loader2, RefreshCw, Search, X } from "lucide-react"
import { CargaProgreso } from "@/components/ui/carga-progreso"
import { createBrowserClient } from "@supabase/ssr"
import { FechaInput } from "@/components/finanzas/fecha-input"
import { RegistrarCobro, type CuentaFondos } from "@/components/caja/registrar-cobro"
import { MoverPlata } from "@/components/caja/mover-plata"
import { ConfirmarDialog, type PagoAConfirmar } from "@/components/caja/confirmar-dialog"
import { ControlarRendicion } from "@/components/caja/controlar-rendicion"
import { PorRendir } from "@/components/caja/por-rendir"
import { TareasFallidas } from "@/components/caja/tareas-fallidas"
import { CerrarDia } from "@/components/caja/cerrar-dia"
import { ImputarPago, type PagoAImputar } from "@/components/caja/imputar-pago"
import { DetalleMovimiento, type AccionCaja } from "@/components/caja/detalle-movimiento"
import { RegistrarBanco } from "@/components/caja/registrar-banco"
import { ActualizarBancos } from "@/components/caja/actualizar-bancos"
import { ETIQUETA_ESTADO, montoDe, type FeedCaja, type FilaCaja } from "@/components/caja/tipos"
import { useToast } from "@/hooks/use-toast"
import { todayArgentina } from "@/lib/utils"
import { localMatch } from "@/lib/search/local-match"
import { useUrlParams } from "@/lib/hooks/use-url-state"
import { useRealtime } from "@/lib/hooks/use-realtime"
import { fecha as fmtFecha, fechaISO, hora, moneda, sumarDiasISO } from "@/lib/formato"

const TABS = [
  { key: "todo", label: "Todo" },
  { key: "cobro", label: "Cobros" },
  { key: "transferencia", label: "Transferencias" },
  { key: "echeq", label: "Echeqs" },
  { key: "proveedor", label: "Proveedores" },
  { key: "rendicion", label: "Rendiciones" },
  { key: "devolucion", label: "Devoluciones" },
  { key: "interno", label: "Internos" },
  { key: "gasto", label: "Gastos bancarios" },
] as const
type TabKey = (typeof TABS)[number]["key"]

const NUM = { fontVariantNumeric: "tabular-nums" } as const
const DIAS_LARGOS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"]
const MESES_LARGOS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
function fechaLarga(iso: string) {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`)
  return `${DIAS_LARGOS[d.getUTCDay()]} ${Number(iso.slice(8, 10))} de ${MESES_LARGOS[Number(iso.slice(5, 7)) - 1]}`
}
const MENSAJES_CAJA = ["Abriendo la caja del día…", "Sumando cobros y pagos…", "Revisando lo que trajo el banco…", "Cruzando rendiciones…", "Ya casi está…"]

/** Botón de cada línea (null = sin botón) */
function botonDe(f: FilaCaja): { texto: string; accion: AccionCaja } | null {
  if (f.est === "sin") return { texto: "Registrar", accion: "registrar" }
  if (f.est === "imputar") return { texto: "Imputar", accion: "imputar" }
  if (f.est === "plata") return { texto: "Controlar", accion: "controlar" }
  if (f.fuente === "devolucion") return { texto: "Ver", accion: "ver_devolucion" }
  if (f.fuente === "vep") return null // se firma en Credicoop y lo salda el débito del banco
  if (f.est === "pend" || f.est === "firma") {
    if (f.fuente === "pago" && !f.confirmable) return null
    if (f.fuente === "cargo") return { texto: "Registrar", accion: "confirmar" }
    return { texto: "Confirmar", accion: "confirmar" }
  }
  return null
}

type Cuenta = CuentaFondos & { saldos?: { BLANCO: number; NEGRO: number }; banco_saldo?: { saldo: number; al: string } | null; ultima_lectura?: string | null }

export default function CajaDelDiaPage() {
  const url = useUrlParams()
  const hoy = todayArgentina()
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(url.get("fecha")) ? url.get("fecha") : hoy
  const setFecha = (f: string) => url.set({ fecha: f }, "push", { fecha: hoy })
  const tabParam = url.get("tab", "todo")
  const tab: TabKey = (TABS.some((t) => t.key === tabParam) ? tabParam : "todo") as TabKey
  const setTab = (t: TabKey) => url.set({ tab: t }, "replace", { tab: "todo" })
  const vista = url.get("ver", "todos") === "pendientes" ? "pendientes" : "todos"
  const setVista = (v: "todos" | "pendientes") => url.set({ ver: v }, "replace", { ver: "todos" })

  const [feed, setFeed] = useState<FeedCaja | null>(null)
  const [extra, setExtra] = useState<{ imputar: FilaCaja[]; devoluciones: FilaCaja[] }>({ imputar: [], devoluciones: [] })
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busqueda, setBusqueda] = useState("")
  const [cuentaFiltro, setCuentaFiltro] = useState("")
  const [cuentas, setCuentas] = useState<Cuenta[]>([])
  const [usuarioId, setUsuarioId] = useState("")
  const [refrescoPR, setRefrescoPR] = useState(0)
  const { toast } = useToast()

  // Modales
  const [detalle, setDetalle] = useState<FilaCaja | null>(null)
  const [registrarBanco, setRegistrarBanco] = useState<FilaCaja | null>(null)
  const [pagoAConfirmar, setPagoAConfirmar] = useState<PagoAConfirmar | null>(null)
  const [rendicionAControlar, setRendicionAControlar] = useState<string | null>(null)
  const [pagoAImputar, setPagoAImputar] = useState<PagoAImputar | null>(null)
  const [pagoAAnular, setPagoAAnular] = useState<{ pago_id: string; quien: string } | null>(null)
  const [motivoAnulacion, setMotivoAnulacion] = useState("")
  const [anulando, setAnulando] = useState(false)
  const [arqueo, setArqueo] = useState(false)
  const [actualizarBancos, setActualizarBancos] = useState(false)
  const [cargar, setCargar] = useState<null | "cobro" | "gasto">(null)
  const [mover, setMover] = useState(false)
  const [ocupado, setOcupado] = useState<string | null>(null)

  const recargar = useCallback(async (f: string, silencioso = false) => {
    if (!silencioso) setCargando(true)
    setError(null)
    try {
      const [res, pend] = await Promise.all([fetch(`/api/caja?fecha=${f}`), fetch("/api/pendientes").catch(() => null)])
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Error al cargar la caja")
      setFeed(data)
      // Entregas a cuenta sin decidir y devoluciones (la bandeja de pendientes de siempre)
      const p = pend && pend.ok ? await pend.json() : null
      const corte = String(data.corte ?? "")
      const imputar: FilaCaja[] = (p?.a_cuenta_sin_decidir ?? [])
        .filter((x: any) => (fechaISO(x.desde) || "") >= corte)
        .map((x: any) => ({
          id: `i-${x.pago_id}`, fuente: "kardex", categoria: "cobro", hora: x.desde, fecha: fechaISO(x.desde) || f, quien: x.cliente,
          sub: "Entrega a cuenta", medio: "", entrada: Number(x.disponible), salida: null, neutro: null,
          estado: { tipo: "accion", texto: "Imputar" }, est: "imputar", via: null, como: "confirmado; falta elegir a qué comprobantes va",
          cuenta_txt: "", forma: "", cargo: null, desde_donde: null, num: null, cuentas: [],
          pago_id: x.pago_id, cliente_id: x.cliente_id, imputable: true, imputacion_disponible: Number(x.disponible),
        }))
      const dev = (x: any, sinNc: boolean): FilaCaja => ({
        id: `d-${x.devolucion_id}`, fuente: "devolucion", categoria: "devolucion", hora: x.desde, fecha: fechaISO(x.desde) || f,
        quien: `Devolución ${x.cliente}`, sub: x.numero ? `Devolución ${x.numero}` : "Devolución", medio: "",
        entrada: null, salida: Number(x.monto), neutro: null, estado: { tipo: "info", texto: sinNc ? "Falta la nota de crédito" : "Espera el depósito" },
        est: "pend", via: "devolucion", como: sinNc ? "falta hacer la nota de crédito" : "falta que el depósito reciba la mercadería y se haga la nota de crédito",
        cuenta_txt: "cuenta corriente del cliente", forma: "Nota de crédito", cargo: x.aceptada_por ?? null, desde_donde: null, num: x.numero ? String(x.numero) : null, cuentas: [],
        cliente_id: x.cliente_id, devolucion_id: x.devolucion_id,
      })
      setExtra({
        imputar,
        devoluciones: [...(p?.devoluciones_en_deposito ?? []).map((x: any) => dev(x, false)), ...(p?.devoluciones_sin_nc ?? []).map((x: any) => dev(x, true))],
      })
      setRefrescoPR((n) => n + 1)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setCargando(false)
    }
  }, [])

  useEffect(() => { recargar(fecha) }, [fecha, recargar])
  useRealtime(
    ["pagos_clientes", "pagos_detalle", "imputaciones", "kardex_contable", "ordenes_pago", "cheques", "banco_extractos_movimientos"],
    () => recargar(fecha, true),
    { esperaMs: 1500 },
  )
  const cargarCuentas = useCallback(() => {
    fetch("/api/finanzas/cajas").then((r) => r.json()).then((d) => setCuentas(d.cuentas || [])).catch(() => {})
  }, [])
  useEffect(() => {
    cargarCuentas()
    const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
    supabase.auth.getUser().then(({ data }) => setUsuarioId(data.user?.id ?? ""))
  }, [cargarCuentas])
  const listo = () => { recargar(fecha, true); cargarCuentas() }

  const esHoy = fecha === hoy

  // ── Armado de la lista ──
  const imputarExtra = useMemo(() => {
    if (!feed) return []
    const ya = new Set([...feed.pendientes, ...feed.filas].filter((f) => f.est === "imputar" || f.est === "pend").map((f) => f.pago_id).filter(Boolean))
    return extra.imputar.filter((f) => !ya.has(f.pago_id))
  }, [feed, extra])

  const todas = useMemo(() => {
    if (!feed) return [] as FilaCaja[]
    if (vista === "pendientes") {
      const ya = new Set(feed.pendientes.map((f) => f.id))
      return [...feed.pendientes, ...feed.rendiciones_abiertas.filter((f) => !ya.has(f.id)), ...imputarExtra, ...extra.devoluciones]
    }
    return [
      ...feed.filas,
      ...(esHoy ? feed.rendiciones_abiertas : feed.rendiciones_abiertas.filter((f) => f.fecha === fecha)),
      ...extra.devoluciones.filter((f) => f.fecha === fecha),
    ]
  }, [feed, extra, imputarExtra, vista, esHoy, fecha])

  const pendientesCount = feed ? feed.pendientes.length + feed.rendiciones_abiertas.filter((r) => !feed.pendientes.some((x) => x.id === r.id)).length + imputarExtra.length + extra.devoluciones.length : 0

  const porCuenta = useMemo(() => (cuentaFiltro ? todas.filter((f) => f.cuentas.includes(cuentaFiltro)) : todas), [todas, cuentaFiltro])
  const contar = (k: TabKey) => (k === "todo" ? porCuenta.filter((f) => f.categoria !== "gasto").length : porCuenta.filter((f) => f.categoria === k).length)

  const lista = useMemo(() => {
    let out = tab === "todo" ? porCuenta.filter((f) => f.categoria !== "gasto") : porCuenta.filter((f) => f.categoria === tab)
    const q = busqueda.trim()
    if (q) out = out.filter((f) => localMatch(q, `${f.quien} ${f.sub} ${f.medio} ${f.cuenta_txt} ${f.num ?? ""} ${f.cargo ?? ""}`))
    return [...out].sort((a, b) => `${a.fecha}${a.hora ?? ""}`.localeCompare(`${b.fecha}${b.hora ?? ""}`))
  }, [porCuenta, tab, busqueda])

  // En "Todo": los gastos e impuestos del banco van en UNA línea por banco (el detalle, en su pestaña)
  const resumenGastos = useMemo(() => {
    if (tab !== "todo" || busqueda.trim()) return [] as [string, { total: number; n: number; pend: number }][]
    const m = new Map<string, { total: number; n: number; pend: number }>()
    for (const f of porCuenta.filter((x) => x.categoria === "gasto")) {
      const k = f.cuentas[0] ?? "Banco"
      const v = m.get(k) ?? { total: 0, n: 0, pend: 0 }
      v.total += (f.entrada ?? 0) - (f.salida ?? 0)
      v.n++
      if (f.est !== "ok") v.pend++
      m.set(k, v)
    }
    return [...m.entries()]
  }, [porCuenta, tab, busqueda])

  // ── Acciones ──
  const accion = async (f: FilaCaja, a: AccionCaja) => {
    if (a === "registrar") { setDetalle(null); setRegistrarBanco(f); return }
    if (a === "controlar" && f.rendicion_id) { setDetalle(null); setRendicionAControlar(f.rendicion_id); return }
    if (a === "imputar" && f.pago_id && f.cliente_id) {
      setDetalle(null)
      setPagoAImputar({ pago_id: f.pago_id, cliente_id: f.cliente_id, quien: f.quien, disponible: f.imputacion_disponible ?? f.entrada ?? 0 })
      return
    }
    if (a === "ver_devolucion") { window.location.href = "/revision-devoluciones"; return }
    if (a === "anular" && f.pago_id) { setDetalle(null); setPagoAAnular({ pago_id: f.pago_id, quien: f.quien }); return }
    if (a !== "confirmar") return
    // Cobros: con su diálogo (imputación, color del cheque)
    if (f.fuente === "pago" && f.pago_id) {
      setDetalle(null)
      setPagoAConfirmar({
        pago_id: f.pago_id, quien: f.quien, monto: f.entrada ?? f.neutro ?? 0, detalles: f.detalles_resumen ?? [],
        requiere_color: f.requiere_color ?? false, accion_texto: f.estado.texto, cliente_id: f.cliente_id ?? null,
        sin_imputaciones: f.sin_imputaciones ?? false, observaciones: f.observaciones ?? null,
      })
      return
    }
    // Impuestos / gastos del banco: se asientan en el libro
    if (f.fuente === "cargo" && f.cargo_mov_id) {
      setOcupado(f.id)
      try {
        const r = await fetch("/api/finanzas/control-bancos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "registrar", ids: [f.cargo_mov_id] }) })
        const d = await r.json()
        if (!r.ok || (d.errores || []).length) throw new Error(d.error || (d.errores || []).join(" · ") || "No se pudo registrar")
        toast({ title: "Registrado en el libro" })
        setDetalle(null)
        listo()
      } catch (e: any) {
        toast({ variant: "destructive", title: "No se registró", description: e.message })
      } finally {
        setOcupado(null)
      }
      return
    }
    // Pagos a proveedores, gastos, movimientos entre cuentas: a mano
    if (f.kardex_id) {
      const m = montoDe(f)
      if (!window.confirm(`¿Confirmar a mano "${f.quien}" (${m.signo}${moneda(m.valor)})?\n\nNormalmente se confirma ${f.como ?? "solo"}. Queda a tu nombre y después ya no se vuelve a confirmar.`)) return
      setOcupado(f.id)
      try {
        const r = await fetch("/api/caja/confirmar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kardex_id: f.kardex_id }) })
        const d = await r.json()
        if (!r.ok) throw new Error(d.error || "No se pudo confirmar")
        toast({ title: d.ya_estaba ? "Ya estaba confirmado" : "Confirmado a mano" })
        setDetalle(null)
        listo()
      } catch (e: any) {
        toast({ variant: "destructive", title: "No se confirmó", description: e.message })
      } finally {
        setOcupado(null)
      }
    }
  }

  const anularRecibo = async () => {
    if (!pagoAAnular) return
    setAnulando(true)
    try {
      const res = await fetch(`/api/pagos-clientes/${pagoAAnular.pago_id}/anular`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ motivo: motivoAnulacion || undefined }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Error anulando el recibo")
      toast({ title: "Recibo anulado", description: `${pagoAAnular.quien}: imputaciones revertidas y la plata salió de la caja.` })
      setPagoAAnular(null)
      setMotivoAnulacion("")
      listo()
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message })
    } finally {
      setAnulando(false)
    }
  }

  const totales = useMemo(() => {
    const dia = (feed?.filas ?? []).filter((f) => f.fuente === "kardex" || f.est === "ok")
    return { entra: dia.reduce((s, f) => s + (f.entrada ?? 0), 0), sale: dia.reduce((s, f) => s + (f.salida ?? 0), 0) }
  }, [feed])
  const cuentaSel = cuentas.find((c) => c.nombre === cuentaFiltro)

  const renderFila = (f: FilaCaja) => {
    const m = montoDe(f)
    const et = ETIQUETA_ESTADO[f.est]
    const b = botonDe(f)
    return (
      <tr key={f.id} className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50" onClick={() => setDetalle(f)}>
        <td className="w-[120px] whitespace-nowrap px-4 py-2.5 text-[12.5px] text-slate-400" style={NUM}>
          {f.fecha !== fecha ? <span className="mr-1 font-semibold text-slate-500">{fmtFecha(f.fecha).slice(0, 5)}</span> : null}
          {f.hora ? hora(f.hora) : "—"}
        </td>
        <td className="px-4 py-2.5"><span className="text-[13.5px] font-bold text-slate-900">{f.quien}</span></td>
        <td className={`w-[170px] whitespace-nowrap px-4 py-2.5 text-right text-[13.5px] font-bold ${m.signo === "+" ? "text-green-700" : m.signo === "−" ? "text-red-700" : "text-slate-700"}`} style={NUM}>
          {m.signo}{moneda(m.valor)}
        </td>
        <td className="w-[200px] whitespace-nowrap px-4 py-2.5">
          <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-bold ${et.cls}`}>{f.fuente === "devolucion" ? f.estado.texto : et.texto}</span>
        </td>
        <td className="w-[110px] whitespace-nowrap px-4 py-2.5 text-right">
          {b && (
            <button
              onClick={(e) => { e.stopPropagation(); accion(f, b.accion) }}
              disabled={ocupado === f.id}
              className="rounded-md border border-azul-700 px-2.5 py-0.5 text-[12px] font-bold text-azul-700 hover:bg-azul-700 hover:text-white disabled:opacity-50"
            >
              {ocupado === f.id ? <Loader2 className="inline h-3 w-3 animate-spin" /> : b.texto}
            </button>
          )}
        </td>
      </tr>
    )
  }

  const anteriores = vista === "pendientes" ? lista.filter((f) => f.fecha < fecha) : []
  const delDia = vista === "pendientes" ? lista.filter((f) => f.fecha >= fecha) : lista
  const Separador = ({ texto }: { texto: string }) => (
    <tr><td colSpan={5} className="bg-slate-50 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">{texto}</td></tr>
  )

  return (
    <div className="min-h-screen bg-slate-100">
      <div className="mx-auto max-w-[1200px] px-6 py-5">
        {/* ── Encabezado ── */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button onClick={() => setFecha(sumarDiasISO(fecha, -1))} className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-50" aria-label="Día anterior">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <h1 className="text-2xl font-bold tracking-tight text-azul-900 sm:text-3xl">{fechaLarga(fecha)}</h1>
          <button onClick={() => setFecha(sumarDiasISO(fecha, 1))} disabled={esHoy} className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40" aria-label="Día siguiente">
            <ChevronRight className="h-4 w-4" />
          </button>
          <FechaInput value={fecha} onChange={(iso) => iso && setFecha(iso)} containerClassName="w-[130px]" />
          {!esHoy && <button onClick={() => setFecha(hoy)} className="text-xs font-semibold text-blue-600 hover:underline">Ir a hoy</button>}
          <span className="flex-1" />
          <button onClick={() => setCargar("cobro")} className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">+ Cargar</button>
          <button onClick={() => setMover(true)} className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">⇄ Movimiento entre cuentas</button>
          {esHoy && feed?.arqueo.caja_chica_id && (
            <button onClick={() => setArqueo(true)} className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Arqueo caja chica</button>
          )}
          <button onClick={() => setActualizarBancos(true)} className="rounded-lg bg-azul-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-azul-800">↻ Actualizar bancos</button>
        </div>

        {/* ── Pestañas + Pendientes/Todos + cuenta ── */}
        <div className="mb-2 inline-flex flex-wrap rounded-lg bg-slate-200 p-0.5">
          {TABS.map((t) => {
            const n = contar(t.key)
            return (
              <button key={t.key} onClick={() => setTab(t.key)} className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${tab === t.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
                {t.label}{n ? <span className="ml-1 text-[10.5px] text-slate-400">{n}</span> : null}
              </button>
            )
          })}
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-full border border-slate-300 bg-white text-xs font-bold">
            <button onClick={() => setVista("todos")} className={`px-3.5 py-1.5 ${vista === "todos" ? "bg-slate-900 text-white" : "text-slate-500"}`}>Todos</button>
            <button onClick={() => setVista("pendientes")} className={`px-3.5 py-1.5 ${vista === "pendientes" ? "bg-slate-900 text-white" : "text-slate-500"}`}>
              Pendientes{pendientesCount > 0 && <span className="ml-1.5 rounded-full bg-red-600 px-1.5 text-[10.5px] text-white">{pendientesCount}</span>}
            </button>
          </div>
          <select value={cuentaFiltro} onChange={(e) => setCuentaFiltro(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm">
            <option value="">Todas las cuentas</option>
            {cuentas.filter((c) => c.cuenta_tipo !== "BILLETERA").map((c) => <option key={`${c.cuenta_tipo}:${c.cuenta_id}`} value={c.nombre}>{c.nombre}</option>)}
          </select>
          <span className="flex-1" />
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar cliente, proveedor, número…" autoComplete="off"
              className="w-64 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-sm outline-none focus:border-blue-500" />
          </div>
          <button onClick={() => recargar(fecha)} className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50" title="Actualizar">
            <RefreshCw className={`h-4 w-4 ${cargando ? "animate-spin" : ""}`} />
          </button>
        </div>

        {cuentaSel && (
          <div className="mb-3 flex flex-wrap gap-6 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-500">
            <span>Cuenta <b className="text-slate-900">{cuentaSel.nombre}</b></span>
            <span>Saldo en el sistema <b className="text-slate-900" style={NUM}>{moneda((cuentaSel.saldos?.BLANCO ?? 0) + (cuentaSel.saldos?.NEGRO ?? 0))}</b></span>
            {cuentaSel.banco_saldo && <span>Saldo del banco <b className="text-slate-900" style={NUM}>{moneda(cuentaSel.banco_saldo.saldo)}</b> ({fmtFecha(cuentaSel.banco_saldo.al)})</span>}
            {cuentaSel.ultima_lectura && <span>Banco actualizado <b className="text-slate-900">{fmtFecha(cuentaSel.ultima_lectura)} {hora(cuentaSel.ultima_lectura)}</b></span>}
          </div>
        )}

        {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

        {tab === "rendicion" && vista === "todos" && <PorRendir recarga={refrescoPR} />}

        {/* ── La lista ── */}
        {cargando && !feed ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-8"><CargaProgreso compacto mensajes={MENSAJES_CAJA} className="mx-auto max-w-sm" /></div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  <th className="px-4 py-2">Hora</th><th className="px-4 py-2">Movimiento</th><th className="px-4 py-2 text-right">Monto</th><th className="px-4 py-2">Estado</th><th />
                </tr>
              </thead>
              <tbody>
                {anteriores.length > 0 && <Separador texto="De días anteriores" />}
                {anteriores.map(renderFila)}
                {anteriores.length > 0 && delDia.length > 0 && <Separador texto={esHoy ? "Hoy" : fmtFecha(fecha)} />}
                {delDia.map(renderFila)}
                {resumenGastos.map(([cta, v]) => (
                  <tr key={`g-${cta}`} className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50" onClick={() => setTab("gasto")}>
                    <td className="px-4 py-2.5 text-slate-300">—</td>
                    <td className="px-4 py-2.5"><span className="text-[13.5px] font-bold text-slate-500">Gastos e impuestos {cta}</span> <span className="text-xs text-slate-400">· {v.n}</span></td>
                    <td className={`px-4 py-2.5 text-right text-[13.5px] font-bold ${v.total < 0 ? "text-red-700" : "text-green-700"}`} style={NUM}>{v.total < 0 ? "−" : "+"}{moneda(Math.abs(v.total))}</td>
                    <td className="px-4 py-2.5"><span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-bold ${v.pend ? ETIQUETA_ESTADO.pend.cls : ETIQUETA_ESTADO.ok.cls}`}>{v.pend ? `${v.pend} sin registrar` : "Confirmado"}</span></td>
                    <td />
                  </tr>
                ))}
                {lista.length === 0 && resumenGastos.length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-400">{vista === "pendientes" ? "No hay nada pendiente" : "Sin movimientos en el día"}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-3 flex flex-wrap justify-end gap-6 text-sm text-slate-500">
          <span>Entró {esHoy ? "hoy" : "en el día"} <b className="text-green-700" style={NUM}>{moneda(totales.entra)}</b></span>
          <span>Salió <b className="text-red-700" style={NUM}>{moneda(totales.sale)}</b></span>
          <span>Pendientes <b className="text-slate-900">{pendientesCount}</b></span>
        </div>
        <div className="mt-3"><TareasFallidas /></div>
      </div>

      {/* ── Modales ── */}
      {detalle && <DetalleMovimiento fila={detalle} onCerrar={() => setDetalle(null)} onAccion={accion} />}
      {registrarBanco && (
        <RegistrarBanco
          fila={registrarBanco}
          onCerrar={() => setRegistrarBanco(null)}
          onListo={(r) => {
            setRegistrarBanco(null)
            listo()
            if (r?.pago_id && r.cliente_id) setPagoAImputar({ pago_id: r.pago_id, cliente_id: r.cliente_id, quien: r.quien ?? "", disponible: r.monto ?? 0 })
          }}
        />
      )}
      {pagoAConfirmar && (
        <ConfirmarDialog pago={pagoAConfirmar} usuarioId={usuarioId} onCerrar={() => setPagoAConfirmar(null)} onListo={() => { setPagoAConfirmar(null); listo() }} />
      )}
      {rendicionAControlar && (
        <ControlarRendicion rendicionId={rendicionAControlar} cuentas={cuentas} onCerrar={() => setRendicionAControlar(null)} onListo={() => { setRendicionAControlar(null); listo() }} />
      )}
      {pagoAImputar && (
        <ImputarPago pago={pagoAImputar} usuarioId={usuarioId} onCerrar={() => setPagoAImputar(null)} onListo={() => { setPagoAImputar(null); listo() }} />
      )}
      {arqueo && feed?.arqueo.caja_chica_id && (
        <CerrarDia
          fecha={fecha}
          cajaChicaId={feed.arqueo.caja_chica_id}
          cajaChicaNombre={feed.arqueo.caja_chica_nombre ?? "Caja chica"}
          pendientes={[...feed.pendientes, ...feed.filas.filter((f) => f.est !== "ok")].filter((f, i, xs) => xs.findIndex((x) => x.id === f.id) === i)}
          onCerrar={() => setArqueo(false)}
          onListo={() => { setArqueo(false); listo() }}
        />
      )}
      {actualizarBancos && <ActualizarBancos onCerrar={() => setActualizarBancos(false)} onActualizado={listo} />}
      {cargar && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-14" onClick={() => setCargar(null)}>
          <div className="w-full max-w-5xl rounded-xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center gap-3">
              <h3 className="text-lg font-bold text-azul-900">Cargar</h3>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                <button onClick={() => setCargar("cobro")} className={`rounded-md px-3 py-1.5 ${cargar === "cobro" ? "bg-white shadow-sm" : "text-slate-500"}`}>Cobro</button>
                <button onClick={() => setCargar("gasto")} className={`rounded-md px-3 py-1.5 ${cargar === "gasto" ? "bg-white shadow-sm" : "text-slate-500"}`}>Gasto</button>
              </div>
              <button onClick={() => setCargar(null)} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            {cargar === "cobro" ? (
              <RegistrarCobro cuentas={cuentas} onRegistrado={() => { setCargar(null); listo() }} />
            ) : (
              <MoverPlata key="gasto" cuentas={cuentas} siempreAbierto modoInicial="egreso" onCerrar={() => setCargar(null)} onMovido={() => { setCargar(null); listo() }} />
            )}
          </div>
        </div>
      )}
      {mover && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-14" onClick={() => setMover(false)}>
          <div className="w-full max-w-5xl rounded-xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-1 text-lg font-bold text-azul-900">Movimiento entre cuentas</div>
            <p className="mb-3 text-xs text-slate-500">Queda como una línea en la lista. Si toca la caja chica se confirma con el arqueo; si toca un banco o la Bolsa, cuando lo ve el banco. Siempre se puede confirmar a mano.</p>
            <MoverPlata cuentas={cuentas} siempreAbierto modoInicial="transferencia" onCerrar={() => setMover(false)} onMovido={() => { setMover(false); listo() }} />
          </div>
        </div>
      )}
      {pagoAAnular && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => setPagoAAnular(null)}>
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-bold tracking-tight text-azul-900">Anular recibo — {pagoAAnular.quien}</h3>
            <p className="mt-1 text-xs text-slate-500">
              Se revierten las imputaciones (los comprobantes vuelven a quedar con saldo), la plata sale de la caja/banco en el libro y
              si había cheques quedan anulados. El recibo queda registrado como anulado en el historial.
            </p>
            <textarea value={motivoAnulacion} onChange={(e) => setMotivoAnulacion(e.target.value)} placeholder="Motivo (opcional)" rows={2}
              className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500" />
            <div className="mt-4 flex items-center gap-2">
              <button onClick={anularRecibo} disabled={anulando} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50">
                {anulando && <Loader2 className="h-4 w-4 animate-spin" />}Anular recibo
              </button>
              <button onClick={() => setPagoAAnular(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
