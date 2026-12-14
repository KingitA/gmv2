import { useMemo } from "react"
import { useNavigate, useParams } from "react-router"
import { useOnline } from "@gm/core"
import { ESTADO_LABEL } from "@gm/vendedor"
import { DS, type ParadaHoja, type ViajeDetalle } from "../datasets"
import { pdfPedido, usePdf } from "../datos/comprobantes-pdf"
import { useCalendario, useConservada, useRefrescarFilas, useViaje } from "../datos/hooks"
import { ESTADO_PARADA, EstadoViaje, fechaHora, fechaViaje, formatCurrency, formatResta, Linea, NecesitaConexion, nombreGasto, Pantalla, RenglonesDevolucion, SinDescargar, useToast } from "../ui"
import { Viaje } from "./Viaje"

// Entrada a un viaje (/viajes/:id), 14/12/2026:
//  · despachado, en curso o en rendición → la hoja de ruta de siempre (Viaje.tsx)
//  · programado  → SOLO CONSULTA: clientes cargados, cada pedido con su estado. No lo inicia.
//  · completado  → SOLO CONSULTA: qué entregó, qué devolvieron, qué se cobró y cómo se rindió.
// Un viaje que no está en el equipo se baja al entrar (necesita señal esa vez).

export function ViajeRuta() {
  const { viajeId = "" } = useParams<{ viajeId: string }>()
  const online = useOnline()
  const { viaje, cargando } = useViaje(viajeId)
  const { filas: calendario } = useCalendario()
  const v = useConservada(viajeId, viaje)
  // Solo hay que pedirlo si no está; con él en pantalla, cada vista hace su propio refresco
  useRefrescarFilas(DS.viajes, [viaje ? undefined : viajeId])
  if (!v) {
    const nombre = calendario.find((x) => x.id === viajeId)?.nombre
    return (
      <Pantalla titulo={nombre || "Viaje"}>
        {cargando ? null : online ? <SinDescargar que="este viaje" /> : <NecesitaConexion que="ver este viaje" />}
      </Pantalla>
    )
  }
  if (v.viaje.estado === "programado") return <ViajeProximo v={v} />
  if (v.viaje.estado === "completado") return <ViajeAnterior v={v} />
  return <Viaje />
}

const CAJA = "rounded-2xl border border-gray-200 bg-white p-4 shadow-sm"

function Cabecera({ v }: { v: ViajeDetalle }) {
  return (
    <section className={CAJA}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-gray-900">{fechaViaje(v.viaje.fecha)}</p>
          {v.viaje.zona_nombre && <p className="text-sm text-blue-700">📍 {v.viaje.zona_nombre}</p>}
          {v.tripulacion.length > 1 && <p className="text-sm text-gray-500">{v.tripulacion.map((t) => t.nombre).filter(Boolean).join(" · ")}</p>}
        </div>
        <EstadoViaje estado={v.viaje.estado} />
      </div>
    </section>
  )
}

// ─── Próximo ─────────────────────────────────────────────────────────────────

interface ClienteCargado { id: string; nombre: string; lugar: string; pedidos: Array<{ id: string; numero: string; estado: string; bultos: number }> }

function ViajeProximo({ v }: { v: ViajeDetalle }) {
  useRefrescarFilas(DS.viajes, [v.id])
  // Por cliente, en el orden de la hoja si la oficina ya lo armó
  const clientes = useMemo(() => {
    const orden = new Map(v.paradas.map((p) => [p.cliente_id, p.orden]))
    const m = new Map<string, ClienteCargado>()
    const de = (p: { cliente_id: string; cliente_nombre: string; direccion: string; localidad: string }) => {
      const c = m.get(p.cliente_id) ?? { id: p.cliente_id, nombre: p.cliente_nombre, lugar: [p.direccion, p.localidad].filter(Boolean).join(", "), pedidos: [] }
      m.set(p.cliente_id, c)
      return c
    }
    for (const p of v.paradas) {
      const c = de(p)
      for (const x of p.pedidos) if (!c.pedidos.some((y) => y.id === x.id)) c.pedidos.push({ id: x.id, numero: x.numero, estado: x.estado, bultos: x.bultos })
    }
    for (const p of v.pedidos ?? []) {
      if (p.estado === "eliminado") continue
      const c = de(p)
      if (!c.pedidos.some((x) => x.id === p.id)) c.pedidos.push({ id: p.id, numero: p.numero, estado: p.estado, bultos: p.bultos })
    }
    return [...m.values()].sort((a, b) => (orden.get(a.id) ?? 9999) - (orden.get(b.id) ?? 9999) || a.nombre.localeCompare(b.nombre))
  }, [v])
  return (
    <Pantalla titulo={v.viaje.nombre || "Viaje"} dataset={DS.viajes}>
      <div className="space-y-3 p-4">
        <Cabecera v={v} />
        {clientes.length === 0 ? (
          <div className={`${CAJA} py-10 text-center`}><p className="mb-2 text-4xl">📦</p><p className="text-lg text-gray-500">Sin pedidos cargados</p></div>
        ) : (
          <>
            <p className="px-1 text-base font-bold text-gray-700">Clientes cargados ({clientes.length})</p>
            {clientes.map((c) => (
              <div key={c.id} className={CAJA}>
                <p className="text-lg font-bold text-gray-900">{c.nombre}</p>
                {c.lugar && <p className="text-sm text-gray-500">{c.lugar}</p>}
                {c.pedidos.length === 0 && <p className="mt-2 text-sm text-gray-500">Sin pedido: solo para cobrar</p>}
                {c.pedidos.map((p) => (
                  <div key={p.id} className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-gray-50 px-3 py-2">
                    <span className="text-sm text-gray-700"><b>#{p.numero}</b>{p.bultos > 0 ? ` · ${p.bultos} ${p.bultos === 1 ? "bulto" : "bultos"}` : ""}</span>
                    <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-800">{ESTADO_LABEL[p.estado] || p.estado}</span>
                  </div>
                ))}
              </div>
            ))}
          </>
        )}
      </div>
    </Pantalla>
  )
}

// ─── Anterior ────────────────────────────────────────────────────────────────

const MEDIO: Record<string, string> = { efectivo: "Efectivo", cheque: "Cheque", transferencia: "Transferencia", deposito: "Depósito" }

function ViajeAnterior({ v }: { v: ViajeDetalle }) {
  const navigate = useNavigate()
  const { toast, mostrar } = useToast()
  const pdf = usePdf(mostrar)
  useRefrescarFilas(DS.viajes, [v.id])
  const pagos = v.paradas.flatMap((p) => p.pagos)
  const cobrado = pagos.reduce((s, p) => s + p.monto, 0)
  const porMedio = new Map<string, number>()
  for (const m of pagos.flatMap((p) => p.metodos)) porMedio.set(m.tipo, (porMedio.get(m.tipo) || 0) + m.monto)
  const entregadas = v.paradas.filter((p) => p.estado === "entregado" || p.estado === "entregado_parcial").length
  const devDe = (clienteId: string) => (v.devoluciones ?? []).filter((d) => d.cliente_id === clienteId)

  const parada = (p: ParadaHoja) => {
    const est = ESTADO_PARADA[p.estado] || ESTADO_PARADA.pendiente!
    return (
      <div key={p.id} className={`${CAJA} space-y-2`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-lg font-bold leading-tight text-gray-900">{p.cliente_nombre}</p>
            {p.localidad && <p className="text-sm text-gray-500">{p.localidad}</p>}
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${est.cls}`}>{est.label}</span>
        </div>
        {p.bultos > 0 && p.bultos_entregados != null && <p className="text-sm text-gray-700">📦 {p.bultos_entregados} de {p.bultos} {p.bultos === 1 ? "bulto" : "bultos"}</p>}
        {p.motivo_no_entrega && <p className="text-sm text-red-700">No se entregó: {p.motivo_no_entrega}</p>}
        {p.motivo_no_cobro && <p className="text-sm text-amber-800">No se cobró: {p.motivo_no_cobro}</p>}
        {p.pedidos.map((x) => (
          <button key={x.id} onClick={() => void pdf.abrir(pdfPedido({ id: x.id, numero: x.numero }))} disabled={pdf.ocupado || !x.comprobantes.length} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-gray-50 px-3 text-left text-sm">
            <span className="font-bold text-gray-800">Pedido #{x.numero}</span>
            <span className="text-gray-600">{formatCurrency(x.total)}{x.comprobantes.length > 0 && <span className="ml-2 text-sky-700">📄</span>}</span>
          </button>
        ))}
        {devDe(p.cliente_id).map((d) => (
          <div key={d.id} className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <p className="font-bold">↩ Devolvió · {d.numero_devolucion}</p>
            <RenglonesDevolucion renglones={d.devoluciones_detalle} className="text-amber-900" />
          </div>
        ))}
        {p.pagos.map((x) => (
          <div key={x.id} className="rounded-xl bg-green-50 px-3 py-2 text-sm text-green-900">
            <p className="flex justify-between gap-2 font-bold"><span>Cobrado</span><span>{formatCurrency(x.monto)}</span></p>
            {x.metodos.map((m, i) => <p key={i} className="flex justify-between gap-2 text-xs"><span>{MEDIO[m.tipo] || m.tipo}{m.detalle ? ` · ${m.detalle}` : ""}</span><span>{formatCurrency(m.monto)}</span></p>)}
          </div>
        ))}
      </div>
    )
  }

  return (
    <Pantalla titulo={v.viaje.nombre || "Viaje"} dataset={DS.viajes}>
      {toast}
      <div className="space-y-3 p-4">
        <Cabecera v={v} />
        <section className={`${CAJA} space-y-1.5 text-sm`}>
          <Linea etiqueta="Clientes entregados" valor={`${entregadas} de ${v.paradas.length}`} />
          <Linea etiqueta="Cobrado" valor={formatCurrency(cobrado)} fuerte />
          {[...porMedio].map(([t, m]) => <Linea key={t} etiqueta={`· ${MEDIO[t] || t}`} valor={formatCurrency(m)} />)}
          {!!v.devoluciones?.length && <Linea etiqueta="Devoluciones" valor={String(v.devoluciones.length)} />}
        </section>

        <section className={`${CAJA} space-y-1.5 text-sm`}>
          <p className="text-base font-bold text-gray-700">Rendición</p>
          {v.dinero && v.dinero.fondo_entregado > 0 && <Linea etiqueta="Plata a cuenta del viaje" valor={formatCurrency(v.dinero.fondo_entregado)} />}
          {v.dinero?.gastos.filter((g) => g.estado !== "rechazado").map((g) => <Linea key={g.id} etiqueta={`Gasto · ${nombreGasto(g.categoria)}`} valor={formatResta(g.monto)} />)}
          {(v.rendiciones ?? []).map((r) => (
            <div key={r.id} className="space-y-1.5 border-t border-gray-100 pt-2">
              <Linea etiqueta={`Rendido el ${fechaHora(r.created_at)}`} valor={r.estado === "confirmada" ? "✓ Confirmada" : "Esperando oficina"} />
              {!!r.sueltos && <Linea etiqueta="Incluye cobros fuera del viaje" valor={formatCurrency(r.sueltos)} />}
              <Linea etiqueta="Efectivo que entregaste" valor={formatCurrency(Number(r.efectivo_declarado))} fuerte />
              {Math.abs(Number(r.diferencia)) > 0.01 && <Linea etiqueta="Diferencia" valor={`${formatCurrency(Math.abs(Number(r.diferencia)))} ${Number(r.diferencia) < 0 ? "de menos" : "de más"}`} rojo={Number(r.diferencia) < 0} />}
            </div>
          ))}
          {!(v.rendiciones ?? []).length && <p className="text-gray-500">Este viaje no tiene una rendición registrada.</p>}
        </section>

        {v.paradas.length === 0 ? <p className="py-8 text-center text-gray-500">Este viaje no tuvo clientes.</p> : v.paradas.map(parada)}
        <button onClick={() => navigate("/pagos")} className="min-h-11 w-full text-sm font-bold text-blue-700">Ver todos mis pagos</button>
      </div>
    </Pantalla>
  )
}
