// Lo que el vendedor ve de "un pedido nunca se pierde" (Juan, 15/12/2026): franja de envío,
// cartel si el teléfono no puede guardar, y los pedidos que no entraron con Reintentar y Editar.

import { useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router"
import { useNoEnviados, useRuntime, useSesion, type ItemOutbox } from "@gm/core"
import { fechaHora } from "@gm/formato"
import type { OpPedido } from "./datasets"
import { almacenBorradores } from "./datos/borradores"
import { esPedidoConfirmado } from "./datos/cola"
import { pedidoEnVivo } from "./datos/en-vivo-servicio"
import { useGuardados, type Guardado } from "./datos/guardados"
import { resguardoDe } from "./datos/recuperacion"
import { tandaDe } from "./datos/tanda"

const boton = "min-h-11 rounded-lg px-4 text-sm font-bold"
const MSG_OCUPADO = "Ya hay otro pedido a medio cargar de ese cliente. Confirmalo o descartalo y volvé a tocar acá: este no se borra."

// ─── Franja de envío (va en todas las pantallas) ─────────────────────────────

export function FranjaEnvio() {
  const tanda = tandaDe(useRuntime())
  const navigate = useNavigate()
  const e = useSyncExternalStore(tanda.suscribir, () => tanda.estado)
  if (!e) return null
  if (e.fase === "enviando") {
    return (
      <div role="status" className="bg-lavanda-700 px-4 py-2 text-sm font-bold text-white">
        {e.pedidos ? "Enviando pedidos…" : "Enviando…"} {Math.min(e.hechos + 1, e.total)} de {e.total}
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/30"><div className="h-full rounded-full bg-white" style={{ width: `${(e.hechos / e.total) * 100}%` }} /></div>
      </div>
    )
  }
  if (e.fase === "listo") return <button role="status" onClick={tanda.cerrar} className="min-h-11 w-full bg-emerald-600 px-4 text-left text-sm font-bold text-white">✓ Listo, todo enviado <span className="float-right">✕</span></button>
  return (
    <div role="alert" className="bg-red-600 px-4 py-2 text-sm text-white">
      <p className="font-extrabold">Se enviaron {e.total - e.fallaron.length} de {e.total}. {e.fallaron.length === 1 ? "Este no entró" : "Estos no entraron"} y {e.fallaron.length === 1 ? "sigue" : "siguen"} en el teléfono:</p>
      {e.fallaron.slice(0, 4).map((f) => <p key={f.key} className="mt-0.5 truncate">• {f.nombre}: {f.motivo}</p>)}
      <div className="mt-1 flex gap-2">
        <button onClick={() => { tanda.cerrar(); navigate("/") }} className={`${boton} bg-white text-red-700`}>Ver</button>
        <button onClick={tanda.cerrar} className={`${boton} border border-white`}>Cerrar</button>
      </div>
    </div>
  )
}

// ─── El teléfono no puede guardar ────────────────────────────────────────────

/** Tapa la pantalla: no se sigue cargando como si estuviera guardado. */
export function CartelNoGuarda() {
  const { escritor } = almacenBorradores(useRuntime())
  const fallo = useSyncExternalStore(escritor.suscribir, () => escritor.fallo)
  const [probando, setProbando] = useState(false)
  if (!fallo) return null
  return (
    <div role="alertdialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center">
        <p className="text-5xl">⚠</p>
        <p className="mt-2 text-lg font-extrabold text-red-700">No se pudo guardar el pedido en el teléfono</p>
        <p className="mt-2 text-sm text-gray-700">{fallo} No cierres la app: borrá fotos o videos para hacer lugar y tocá Reintentar.</p>
        <button
          disabled={probando}
          onClick={() => { setProbando(true); void escritor.reintentar().catch(() => {}).finally(() => setProbando(false)) }}
          className="mt-4 w-full rounded-xl bg-emerald-600 py-4 text-lg font-bold text-white disabled:bg-gray-300"
        >
          {probando ? "Probando…" : "Reintentar"}
        </button>
      </div>
    </div>
  )
}

// ─── Pedidos que no entraron ─────────────────────────────────────────────────

/** Reintentar y Editar de un pedido que está en la cola. `error` = por qué no se pudo. */
export function useAccionesPedido() {
  const rt = useRuntime()
  const navigate = useNavigate()
  const uid = useSesion().sesion?.user.id ?? ""
  const [error, setError] = useState<string | null>(null)
  const falla = () => setError("El teléfono no pudo hacerlo. El pedido sigue guardado: probá de nuevo.")
  return {
    error,
    reintentar: (op: ItemOutbox) => void pedidoEnVivo(rt).reintentar(op).then(() => setError(null), falla),
    editar: (op: ItemOutbox) => void pedidoEnVivo(rt).editar(uid, op).then((r) => {
      if (r === "ok") navigate(`/pedido/nuevo/${(op.payload as OpPedido).cliente_id}/carrito`)
      else setError(r === "ocupado" ? MSG_OCUPADO : "El pedido se está enviando en este momento.")
    }, falla),
  }
}

export function PedidosNoEnviados({ filtro }: { filtro?: (p: OpPedido) => boolean }) {
  const ops = useNoEnviados().filter((o) => o.estado === "rechazado" && esPedidoConfirmado(o) && (!filtro || filtro(o.payload as OpPedido)))
  const a = useAccionesPedido()
  if (!ops.length) return null
  return (
    <div className="border-b border-red-200 bg-red-50 px-4 py-3">
      <p className="font-extrabold text-red-700">⚠ {ops.length === 1 ? "Un pedido no se pudo enviar" : `${ops.length} pedidos no se pudieron enviar`}</p>
      <p className="text-[13px] text-gray-600">{ops.length === 1 ? "Está entero" : "Están enteros"} en este teléfono.</p>
      {a.error && <p className="mt-1 text-sm font-bold text-red-700">{a.error}</p>}
      {ops.map((o) => {
        const p = o.payload as OpPedido
        return (
          <div key={o.key} className="mt-2 rounded-xl border border-red-200 bg-white p-3">
            <p className="text-sm font-bold text-gray-900">{o.etiqueta || "Pedido"}</p>
            <p className="text-xs text-gray-500">{p.items.length} {p.items.length === 1 ? "artículo" : "artículos"} · {fechaHora(o.capturadoAt)}</p>
            <p className="mt-0.5 text-sm text-red-700">{o.error}</p>
            <div className="mt-2 flex gap-2">
              <button onClick={() => a.reintentar(o)} className={`${boton} flex-1 bg-emerald-600 text-white`}>Reintentar</button>
              <button onClick={() => a.editar(o)} className={`${boton} flex-1 border border-gray-300 bg-white text-gray-800`}>Editar</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ─── Guardados aparte ────────────────────────────────────────────────────────

const TITULO: Record<Guardado["clase"], string> = {
  descartado: "Descartado", recuperado: "Pedido recuperado", resto: "Artículos que no entraron", oficina: "Lo que había agregado la oficina",
}

export const useGuardadosPedido = () => useGuardados((rt) => resguardoDe(rt).guardados)

export function TarjetaGuardado({ g }: { g: Guardado }) {
  const rt = useRuntime()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [abierto, setAbierto] = useState(false)
  const falla = () => setError("El teléfono no pudo hacerlo. Probá de nuevo.")
  const b = g.borrador
  const cargar = () => void pedidoEnVivo(rt).recuperar(g.uid, g.id).then((r) => {
    if (r === "ok") navigate(`/pedido/nuevo/${b.clienteId}/carrito`)
    else if (r === "ocupado") setError(MSG_OCUPADO)
  }, falla)
  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4">
      <p className="font-bold text-gray-900">{TITULO[g.clase]} · {b.clienteNombre || "cliente"}</p>
      <p className="text-xs text-gray-500">{fechaHora(g.at)} · {b.items.length} {b.items.length === 1 ? "artículo" : "artículos"}</p>
      {g.clase !== "descartado" && <p className="mt-1 text-sm text-gray-700">{g.motivo}</p>}
      {abierto && b.items.map((i) => <p key={i.articuloId} className="mt-0.5 text-sm text-gray-700">{i.cantidad} × {i.art.descripcion}</p>)}
      {error && <p className="mt-1 text-sm font-bold text-red-700">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={cargar} className={`${boton} bg-emerald-600 text-white`}>{g.clase === "descartado" || g.clase === "recuperado" ? "Recuperar" : "Cargarlos en otro pedido"}</button>
        <button onClick={() => setAbierto(!abierto)} className={`${boton} border border-gray-300 bg-white text-gray-800`}>{abierto ? "Ocultar" : "Ver artículos"}</button>
        {(g.clase === "resto" || g.clase === "oficina") && <button onClick={() => void pedidoEnVivo(rt).visto(g.uid, g.id).catch(falla)} className={`${boton} border border-gray-300 bg-white text-gray-800`}>Entendido</button>}
      </div>
    </div>
  )
}

/** Lo guardado aparte que necesita que el vendedor lo mire (lo descartado va en su pantalla). */
export function GuardadosParaVer() {
  const lista = useGuardadosPedido().filter((g) => g.clase !== "descartado")
  return <>{lista.map((g) => <TarjetaGuardado key={g.id} g={g} />)}</>
}
