import { useMemo } from "react"
import { useNavigate, useSearchParams } from "react-router"
import { useParamEstado } from "@gm/core"
import { hoyISO } from "@gm/formato"
import { DS, type ViajeCalendario } from "../datasets"
import { DIAS_CORTOS, limitesCalendario, mesDe, nombreMes, semanasDelMes, sumarMeses, viajeEnDia, viajeEnMes } from "../datos/calendario"
import { useCalendario, useRefrescarAlEntrar } from "../datos/hooks"
import { EstadoViaje, formatDateAR, Pantalla, SinDescargar } from "../ui"

// MIS VIAJES (pedido de Juan, 14/12/2026): calendario con todos los viajes del chofer, los que vienen y
// los anteriores. Tocar un día filtra; tocar un viaje entra (/viajes/:id). El mes y el día van en la
// URL con replace: atrás vuelve al inicio.

const rango = (v: ViajeCalendario) => (v.fecha_fin > v.fecha ? `${formatDateAR(v.fecha)} al ${formatDateAR(v.fecha_fin)}` : formatDateAR(v.fecha))

function TarjetaViaje({ v }: { v: ViajeCalendario }) {
  const navigate = useNavigate()
  return (
    <button onClick={() => navigate(`/viajes/${v.id}`)} className="w-full rounded-2xl border border-gray-200 bg-white p-4 text-left shadow-sm active:bg-gray-50">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-lg font-bold text-gray-900">{v.nombre || v.zonas.join(" + ") || "Viaje"}</p>
          <p className="mt-0.5 text-sm text-gray-500">{rango(v)}{v.es_titular ? "" : " · acompañante"}</p>
        </div>
        <EstadoViaje estado={v.estado} />
      </div>
      <p className="mt-2 text-sm text-gray-600">{v.clientes > 0 ? `${v.clientes} ${v.clientes === 1 ? "cliente" : "clientes"}` : "Sin pedidos cargados"}</p>
    </button>
  )
}

const colorDia = (estado: string) =>
  estado === "programado" ? "bg-blue-100 text-blue-800" : estado === "completado" ? "bg-gray-200 text-gray-600" : estado === "en_rendicion" ? "bg-amber-100 text-amber-800" : "bg-green-600 text-white"

export function MisViajes() {
  useRefrescarAlEntrar(DS.calendario)
  const { filas: viajes, cargando } = useCalendario()
  const hoy = hoyISO()
  const limites = useMemo(() => limitesCalendario(viajes, hoy), [viajes, hoy])
  const [sp, setSp] = useSearchParams()
  const mes = sp.get("mes") || mesDe(hoy)
  const [dia, setDia] = useParamEstado("dia", "")
  const delMes = useMemo(() => viajes.filter((v) => viajeEnMes(v, mes)).sort((a, b) => a.fecha.localeCompare(b.fecha)), [viajes, mes])
  const lista = dia ? delMes.filter((v) => viajeEnDia(v, dia)) : delMes
  const irA = (n: number) => {
    const m = sumarMeses(mes, n)
    if (m < limites.desde || m > limites.hasta) return
    setSp((prev) => { const x = new URLSearchParams(prev); x.set("mes", m); x.delete("dia"); return x }, { replace: true })
  }

  return (
    <Pantalla titulo="Mis viajes" dataset={DS.calendario}>
      {cargando ? null : (
        <div className="mx-auto w-full max-w-2xl space-y-3 p-4">
          <div className="flex items-center justify-between rounded-2xl border border-gray-200 bg-white p-2">
            <button onClick={() => irA(-1)} disabled={mes <= limites.desde} className="h-12 w-12 rounded-xl text-2xl font-bold text-gray-600 disabled:opacity-30" aria-label="Mes anterior">‹</button>
            <p className="text-lg font-bold text-gray-900">{nombreMes(mes)}</p>
            <button onClick={() => irA(1)} disabled={mes >= limites.hasta} className="h-12 w-12 rounded-xl text-2xl font-bold text-gray-600 disabled:opacity-30" aria-label="Mes siguiente">›</button>
          </div>

          <div className="rounded-2xl border border-gray-200 bg-white p-2">
            <div className="grid grid-cols-7 gap-1 pb-1 text-center text-[11px] font-bold uppercase text-gray-400">
              {DIAS_CORTOS.map((d) => <span key={d}>{d}</span>)}
            </div>
            {semanasDelMes(mes).map((sem, i) => (
              <div key={i} className="mt-1 grid grid-cols-7 gap-1">
                {sem.map((d, j) => {
                  if (!d) return <span key={j} />
                  const delDia = delMes.filter((v) => viajeEnDia(v, d))
                  return (
                    <button
                      key={d}
                      onClick={() => setDia(dia === d ? "" : d)}
                      aria-label={`${formatDateAR(d)}${delDia.length ? `: ${delDia.map((v) => v.nombre || "Viaje").join(", ")}` : ""}`}
                      className={`flex min-h-[60px] min-w-0 flex-col items-stretch rounded-lg border p-0.5 ${dia === d ? "border-blue-600 bg-blue-50" : d === hoy ? "border-blue-400" : "border-gray-100"}`}
                    >
                      <span className={`text-center text-xs font-bold ${d === hoy ? "text-blue-700" : d < hoy ? "text-gray-400" : "text-gray-700"}`}>{Number(d.slice(8))}</span>
                      {delDia.slice(0, 2).map((v) => (
                        <span key={v.id} className={`mt-0.5 truncate rounded px-0.5 text-[10px] font-bold leading-tight ${colorDia(v.estado)}`}>{v.zonas[0] || v.nombre || "Viaje"}</span>
                      ))}
                      {delDia.length > 2 && <span className="text-center text-[10px] font-bold text-gray-500">+{delDia.length - 2}</span>}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>

          <p className="px-1 text-sm font-bold text-gray-500">{dia ? `Viajes del ${formatDateAR(dia)}` : `Viajes de ${nombreMes(mes).toLowerCase()}`}</p>
          {viajes.length === 0 ? (
            <SinDescargar que="los viajes" />
          ) : lista.length === 0 ? (
            <div className="rounded-2xl border border-gray-200 bg-white p-6 text-center text-gray-500">{dia ? "Ese día no tenés viajes." : "No tenés viajes este mes."}</div>
          ) : (
            <div className="space-y-2">{lista.map((v) => <TarjetaViaje key={v.id} v={v} />)}</div>
          )}
        </div>
      )}
    </Pantalla>
  )
}
