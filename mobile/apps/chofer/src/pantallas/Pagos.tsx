import { useMemo, useState } from "react"
import { useNavigate, useParams } from "react-router"
import { useOnline, useOverlay, useRuntime } from "@gm/core"
import { armarExtracto, etiquetaMovimiento, esComprobanteConPdf } from "@gm/vendedor"
import { fecha } from "@gm/formato"
import { DS, nombreCliente, SIN_VIAJE, type OpCobroAnular, type PagoChofer, type SituacionPago } from "../datasets"
import { pdfComprobante, usePdf } from "../datos/comprobantes-pdf"
import { buscarClientes, useClientesTodos, useCuentaParaCobrar, useEncolar, useMe, usePagos, useRefrescarAlEntrar } from "../datos/hooks"
import { viajeDelPago } from "../datos/pago-suelto"
import { AvisosBcra, dejarAviso, fechaHora, formatCurrency, HojaConfirmar, Pantalla, round2, SinDescargar, useAvisoEntrante, useBusqueda, useToast, useVolver, Vacio } from "../ui"

// PAGOS (pedido de Juan, 14/12/2026): lo que cobró el chofer y "Ingresar pago" fuera de un viaje.
//   /pagos                          lista de pagos cobrados (en un viaje o fuera)
//   /pagos/:pagoId                  detalle: cómo pagó, a qué se imputó, en qué está; anular
//   /pagos/nuevo?q=                 buscar el cliente
//   /pagos/nuevo/:clienteId         su resumen de cuenta
//   /pagos/nuevo/:clienteId/cobrar  el MISMO cobro del viaje (Cobrar.tsx), sin viaje

const SITUACION: Record<SituacionPago, { label: string; cls: string; detalle: string }> = {
  en_mano: { label: "EN TU BILLETERA", cls: "bg-green-100 text-green-700", detalle: "Tenés la plata vos: falta rendirla." },
  en_rendicion: { label: "RENDIDO · ESPERANDO OFICINA", cls: "bg-amber-100 text-amber-700", detalle: "Ya lo rendiste: oficina lo confirma al recibir la plata." },
  a_confirmar: { label: "A CONFIRMAR EN OFICINA", cls: "bg-sky-100 text-sky-800", detalle: "No es plata en mano: lo confirma oficina cuando entra." },
  confirmado: { label: "CONFIRMADO", cls: "bg-gray-100 text-gray-500", detalle: "Oficina ya lo confirmó." },
  rechazado: { label: "RECHAZADO POR OFICINA", cls: "bg-red-100 text-red-700", detalle: "Oficina lo rechazó." },
  sin_enviar: { label: "SIN ENVIAR", cls: "border border-amber-300 bg-amber-50 text-amber-800", detalle: "Está guardado en el equipo: sale solo al volver la señal." },
  no_registrado: { label: "NO SE REGISTRÓ", cls: "bg-red-100 text-red-700", detalle: "El sistema no lo aceptó: este cobro no quedó registrado." },
}
const MEDIO: Record<string, string> = { efectivo: "Efectivo", cheque: "Cheque", echeq: "Echeq", transferencia: "Transferencia", deposito: "Depósito" }
const anuladoVisual = (s: SituacionPago) => s === "rechazado" || s === "no_registrado"

export function Pagos() {
  const navigate = useNavigate()
  const { pagos, cargando } = usePagos()
  const { toast, mostrar } = useToast()
  useAvisoEntrante(mostrar)
  useRefrescarAlEntrar(DS.pagos)
  return (
    <Pantalla
      titulo="Pagos"
      dataset={DS.pagos}
      pie={
        <div className="border-t border-gray-200 bg-white p-4">
          <button onClick={() => navigate("/pagos/nuevo")} className="min-h-14 w-full rounded-2xl bg-blue-600 py-4 text-xl font-bold text-white active:scale-95">+ Ingresar pago</button>
        </div>
      }
    >
      {toast}
      <AvisosBcra />
      <div className="space-y-2 p-4">
        {cargando ? null : pagos.length === 0 ? <Vacio icono="💵">Todavía no cobraste ningún pago.</Vacio> : pagos.map((p) => (
          <button key={p.id} onClick={() => navigate(`/pagos/${encodeURIComponent(p.id)}`)} className={`w-full rounded-2xl border bg-white px-4 py-3 text-left shadow-sm active:bg-gray-50 ${anuladoVisual(p.situacion) ? "border-red-200" : "border-gray-200"}`}>
            <span className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block truncate text-base font-bold text-gray-900">{p.cliente}</span>
                <span className="block truncate text-sm text-gray-500">{[...new Set(p.metodos.map((m) => MEDIO[m.tipo] || m.tipo))].join(" + ")}</span>
                <span className="block truncate text-sm text-gray-500">{p.viaje_id ? p.viaje || "En un viaje" : "Fuera de viaje"}</span>
                <span className="block text-xs text-gray-400">{fechaHora(p.fecha)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className={`block text-lg font-bold ${anuladoVisual(p.situacion) ? "text-red-500 line-through" : "text-green-700"}`}>{formatCurrency(p.monto)}</span>
                <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${SITUACION[p.situacion].cls}`}>{SITUACION[p.situacion].label}</span>
              </span>
            </span>
          </button>
        ))}
      </div>
    </Pantalla>
  )
}

// ─── Detalle ─────────────────────────────────────────────────────────────────

export function PagoDetalle() {
  const navigate = useNavigate()
  const { pagoId = "" } = useParams<{ pagoId: string }>()
  const { pagos, cargando } = usePagos()
  const p = pagos.find((x) => x.id === pagoId) ?? null
  if (!p) {
    return (
      <Pantalla titulo="Pago" dataset={DS.pagos}>
        {/* Un pago local cambia de id al registrarse en el sistema: está en la lista */}
        {cargando ? null : (
          <>
            <Vacio icono="💵">Este pago ya no está acá.</Vacio>
            <button onClick={() => navigate("/pagos", { replace: true })} className="min-h-11 w-full font-bold text-blue-700">Ver mis pagos</button>
          </>
        )}
      </Pantalla>
    )
  }
  return <Detalle p={p} />
}

function Detalle({ p }: { p: PagoChofer }) {
  const navigate = useNavigate()
  const rt = useRuntime()
  const online = useOnline()
  const encolar = useEncolar()
  const anular = useOverlay("anular")
  const volver = useVolver()
  const [ocupado, setOcupado] = useState(false)
  const { toast, mostrar } = useToast()
  const s = SITUACION[p.situacion]
  const puedeAnular = !p.viaje_id && (p.situacion === "en_mano" || p.situacion === "sin_enviar")

  const confirmar = async () => {
    setOcupado(true)
    try {
      if (p.local) {
        if (!(await rt.outbox.retirar(p.local.opKey))) {
          anular.cerrar()
          return mostrar("Ese cobro se está enviando ahora: esperá unos segundos y volvé a intentar.", "err")
        }
      } else {
        const payload: OpCobroAnular = { viaje_id: SIN_VIAJE, pago_id: p.id, cliente_id: p.cliente_id }
        await encolar("viaje.cobro_anular", payload, `Anular cobro ${p.cliente} ${formatCurrency(p.monto)}`)
      }
      dejarAviso(online || p.local ? "Pago anulado." : "Anulación guardada en el equipo: se envía al volver la señal.")
      volver(2) // la hoja de confirmar y este detalle
    } finally {
      setOcupado(false)
    }
  }

  return (
    <Pantalla titulo="Pago" dataset={DS.pagos}>
      {toast}
      <div className="space-y-3 p-4">
        <section className="rounded-2xl border border-gray-200 bg-white p-5 text-center shadow-sm">
          <p className="text-lg font-bold text-gray-900">{p.cliente}</p>
          <p className={`my-1 text-4xl font-bold ${anuladoVisual(p.situacion) ? "text-red-500 line-through" : "text-green-700"}`}>{formatCurrency(p.monto)}</p>
          <p className="text-sm text-gray-500">{fechaHora(p.fecha)} · {p.viaje_id ? p.viaje || "En un viaje" : "Fuera de viaje"}</p>
          <span className={`mt-3 inline-block rounded-full px-3 py-1 text-xs font-bold ${s.cls}`}>{s.label}</span>
          <p className="mt-1 text-sm text-gray-500">{p.local?.error || s.detalle}</p>
        </section>
        <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          <p className="mb-1 font-bold text-gray-700">Cómo pagó</p>
          {p.metodos.map((m, i) => (
            <div key={i} className="flex items-start justify-between gap-2 border-t border-gray-100 py-2 text-sm">
              <span className="min-w-0"><b className="text-gray-800">{MEDIO[m.tipo] || m.tipo}</b>{m.detalle && <span className="block text-gray-500">{m.detalle}</span>}</span>
              <span className="shrink-0 font-bold">{formatCurrency(m.monto)}</span>
            </div>
          ))}
        </section>
        {!p.local && (
          <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <p className="mb-1 font-bold text-gray-700">Qué pagó</p>
            {p.imputaciones.map((i, n) => <div key={n} className="flex justify-between gap-2 py-1.5 text-sm"><span>{i.comprobante}</span><span className="font-bold">{formatCurrency(i.monto)}</span></div>)}
            {p.a_cuenta > 0.005 && <div className="flex justify-between gap-2 py-1.5 text-sm"><span>A cuenta</span><span className="font-bold">{formatCurrency(p.a_cuenta)}</span></div>}
            {p.contado_10 && <p className="pt-1 text-sm font-medium text-green-700">Con 10 % contado</p>}
          </section>
        )}
        {p.viaje_id && !p.local && p.situacion === "en_mano" && (
          <button onClick={() => navigate(`/viajes/${p.viaje_id}/clientes/${p.cliente_id}`)} className="min-h-12 w-full rounded-2xl border-2 border-gray-300 bg-white font-bold text-gray-700">Ver el cliente en el viaje</button>
        )}
        {puedeAnular && <button onClick={anular.abrir} className="min-h-12 w-full rounded-2xl border-2 border-red-200 bg-white font-bold text-red-600">Anular este pago</button>}
      </div>
      <HojaConfirmar abierta={anular.abierto} onCerrar={anular.cerrar} titulo="¿Anular este pago?" confirmar="Anular" peligro ocupado={ocupado} onConfirmar={() => void confirmar()}>
        {p.local ? "Todavía no salió del equipo: se borra y no queda registrado." : `Se borra el cobro de ${formatCurrency(p.monto)} a ${p.cliente} y vuelve a deber lo que pagó.${online ? "" : " Sin señal: se envía al volver."}`}
      </HojaConfirmar>
    </Pantalla>
  )
}

// ─── Ingresar pago: buscar el cliente ────────────────────────────────────────

export function PagoBuscar() {
  const navigate = useNavigate()
  const { filas: clientes, cargando } = useClientesTodos()
  const [q, setQ] = useBusqueda("q")
  const res = useMemo(() => (q.trim().length >= 2 ? buscarClientes(clientes, q, 30) : []), [clientes, q])
  return (
    <Pantalla titulo="Ingresar pago" dataset={DS.clientes} viejoTrasMin={120}>
      <div className="space-y-3 p-4">
        <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar cliente por nombre o CUIT…" className="min-h-14 w-full rounded-2xl border-2 border-blue-300 bg-white px-4 text-lg" />
        {!cargando && clientes.length === 0 && <SinDescargar que="la lista de clientes" />}
        {q.trim().length >= 2 && clientes.length > 0 && res.length === 0 && <p className="py-8 text-center text-gray-500">Ningún cliente con ese nombre.</p>}
        {res.map((c) => {
          const debe = c.saldo_proyectado ?? c.saldo_actual
          return (
            <button key={c.id} onClick={() => navigate(`/pagos/nuevo/${c.id}`)} className="flex min-h-16 w-full items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-3 text-left shadow-sm active:bg-blue-50">
              <span className="min-w-0">
                <span className="block truncate text-base font-bold text-gray-900">{nombreCliente(c)}</span>
                <span className="block truncate text-sm text-gray-500">{[c.direccion, c.localidad].filter(Boolean).join(" · ") || "—"}</span>
              </span>
              <span className={`shrink-0 text-sm font-bold ${debe > 0.005 ? "text-red-600" : "text-gray-400"}`}>{debe > 0.005 ? `debe ${formatCurrency(debe)}` : "no debe"}</span>
            </button>
          )
        })}
      </div>
    </Pantalla>
  )
}

// ─── Resumen de cuenta del cliente ───────────────────────────────────────────

export function PagoCliente() {
  const navigate = useNavigate()
  const { clienteId = "" } = useParams<{ clienteId: string }>()
  const online = useOnline()
  const { fila: me } = useMe()
  const { cliente: data, cargando } = useCuentaParaCobrar(viajeDelPago(me?.viaje_activo?.id), clienteId)
  const { toast, mostrar } = useToast()
  useAvisoEntrante(mostrar)
  const pdf = usePdf(mostrar)
  const extracto = useMemo(() => armarExtracto(data?.movimientos ?? []).map((m) => ({ ...m, saldo: round2(m.saldo_acumulado + (data?.saldo_previo ?? 0)) })).reverse(), [data?.movimientos, data?.saldo_previo])
  if (!data) return <Pantalla titulo="Cliente">{cargando ? null : <SinDescargar que="este cliente" />}</Pantalla>
  // Lo cobrado acá y todavía sin enviar también baja lo que debe
  const sinEnviar = data.pagos_registrados.filter((p) => p.local).reduce((s, p) => s + p.monto, 0)
  const debe = round2(data.resumen.saldo_proyectado - sinEnviar)
  const sinConfirmar = [
    ...data.pagos_registrados.map((p) => ({ id: p.id, monto: p.monto, created_at: p.created_at, texto: p.local ? "guardado en el equipo, sin enviar" : "cobrado por vos, falta que oficina lo confirme" })),
    ...(data.cobros_sin_confirmar ?? []).map((p) => ({ id: p.id, monto: p.monto, created_at: p.created_at, texto: "falta que oficina lo confirme" })),
  ]
  return (
    <Pantalla
      titulo={data.cliente?.razon_social || data.cliente?.nombre || "Cliente"}
      pie={
        <div className="border-t border-gray-200 bg-white p-4">
          <button onClick={() => navigate(`/pagos/nuevo/${clienteId}/cobrar`)} className="min-h-14 w-full rounded-2xl bg-blue-600 py-4 text-xl font-bold text-white active:scale-95">💵 Ingresar pago</button>
        </div>
      }
    >
      {toast}
      <AvisosBcra />
      <div className="space-y-3 p-4">
        <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-gray-500">{debe < -0.005 ? "Tiene a favor" : "Debe"}</p>
          <p className={`text-4xl font-bold ${debe > 0.005 ? "text-red-600" : "text-green-700"}`}>{formatCurrency(Math.abs(debe))}</p>
          {data.condiciones?.cliente && <p className="mt-1 text-sm font-semibold text-indigo-700">{data.condiciones.cliente}</p>}
          {data.cliente?.direccion && <p className="mt-1 text-sm text-gray-500">📍 {data.cliente.direccion}</p>}
        </section>
        {data.parcial ? (
          <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{online ? "⏳ Bajando la cuenta de este cliente…" : "📡 Sin señal no se puede ver la cuenta. Podés ingresar el pago igual: queda a cuenta y oficina lo imputa."}</p>
        ) : (
          <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
            <p className="bg-gray-50 px-4 py-2.5 font-bold text-gray-700">Resumen de cuenta</p>
            {sinConfirmar.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 border-t border-gray-100 px-4 py-2 text-sm italic text-gray-500">
                <span>Pago del {fecha(p.created_at)}<span className="block text-xs">{p.texto}</span></span><span>−{formatCurrency(p.monto)}</span>
              </div>
            ))}
            {!data.movimientos && <p className="border-t border-gray-100 p-4 text-center text-sm text-amber-800">No se pudo leer el resumen. Volvé a entrar con señal.</p>}
            {data.movimientos && extracto.length === 0 && <p className="border-t border-gray-100 p-4 text-center text-sm text-gray-500">Sin movimientos.</p>}
            {extracto.map((m, i) => {
              const conPdf = esComprobanteConPdf(m)
              return (
                <button key={m.id ?? i} disabled={!conPdf || pdf.ocupado} onClick={() => void pdf.abrir(pdfComprobante({ id: m.referencia_id!, tipo_comprobante: m.comprobante_tipo || "", numero_comprobante: m.numero_comprobante || "" }))} className="flex min-h-14 w-full items-center gap-2 border-t border-gray-100 px-4 py-2 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-gray-900">{conPdf ? "📄 " : ""}{etiquetaMovimiento(m)}{m.numero_comprobante ? ` ${m.numero_comprobante}` : ""}</span>
                    <span className="block text-xs text-gray-400">{fecha(m.fecha)}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block text-sm font-bold ${Number(m.haber) > 0 ? "text-green-700" : "text-gray-900"}`}>{Number(m.haber) > 0 ? "−" : ""}{formatCurrency(Number(m.haber) > 0 ? Number(m.haber) : Number(m.debe))}</span>
                    <span className="block text-[11px] text-gray-500">saldo {formatCurrency(m.saldo)}</span>
                  </span>
                </button>
              )
            })}
          </section>
        )}
      </div>
    </Pantalla>
  )
}
