import { useNoEnviados, useOnline, useRuntime, useSesion, type ItemOutbox } from "@gm/core"
import type { Borrador } from "../../datos/borradores"
import { opsDe, pedidoPerdido, situacion, type SituacionVivo } from "../../datos/en-vivo"
import { pedidoEnVivo } from "../../datos/en-vivo-servicio"
import { usePedidoEnCurso } from "./contexto"

// ¿La oficina ya ve lo que cargué? (Juan, 15/12/2026). Una línea, siempre a la vista mientras
// se levanta el pedido, y un aviso cuando la oficina tocó el mismo pedido.

function textoDe(s: SituacionVivo, b: Borrador | null, online: boolean): { texto: string; clase: string; icono: string } | null {
  const n = b?.vivo?.numero ? ` · Nº ${b.vivo.numero}` : ""
  switch (s) {
    case "subido":
      return { icono: "✓", texto: `La oficina lo ve${n}`, clase: "border-emerald-200 bg-emerald-50 text-emerald-800" }
    case "pendiente":
      return online
        ? { icono: "⇪", texto: "Subiendo a la oficina…", clase: "border-lavanda-200 bg-lavanda-50 text-lavanda-700" }
        : { icono: "⇪", texto: "Sin señal: guardado, se sube solo", clase: "border-amber-300 bg-amber-50 text-amber-900" }
    case "sin_cotizar": {
      const c = b?.vivo?.sinCotizar.length ?? 0
      return { icono: "!", texto: `${c === 1 ? "1 artículo todavía no sube" : `${c} artículos todavía no suben`}: falta lista, facturación o precio`, clase: "border-amber-300 bg-amber-50 text-amber-900" }
    }
    case "cliente_nuevo":
      return { icono: "⇪", texto: "Guardado: sube a la oficina al cargar los datos del cliente", clase: "border-amber-300 bg-amber-50 text-amber-900" }
    case "aviso":
      return { icono: "!", texto: "No se está subiendo", clase: "border-red-200 bg-red-50 text-red-700" }
    default:
      return null
  }
}

/** Con señal de verdad: conectado y sin un envío de este pedido que ya haya fallado ("4G sin datos"). */
const llega = (online: boolean, b: Borrador | null, ops: ItemOutbox[]) => online && !(b && opsDe(ops, b.localId).some((o) => o.intentos > 0))

/** Versión corta para las tarjetas de "pedido a medio cargar" (Inicio y Mis pedidos). */
export function TextoSubida({ b }: { b: Borrador }) {
  const ops = useNoEnviados()
  const t = textoDe(situacion(b, ops), b, llega(useOnline(), b, ops))
  return <>{t ? t.texto : "tocá para seguir"}</>
}

export function EstadoSubida() {
  const { borrador, compartido } = usePedidoEnCurso()
  const ops = useNoEnviados()
  const online = useOnline()
  if (compartido?.confirmo && borrador?.vivo?.aviso?.codigo === "PEDIDO_TOMADO") return null
  const t = textoDe(situacion(borrador, ops), borrador, llega(online, borrador, ops))
  if (!t) return null
  return (
    <p role="status" className={`rounded-xl border px-3 py-2 text-sm font-bold ${t.clase}`}>
      <span aria-hidden className="mr-1.5">{t.icono}</span>{t.texto}
    </p>
  )
}

/** La oficina eliminó, tomó o cambió este pedido mientras se cargaba. El carrito no se pierde nunca. */
export function AvisoVivo() {
  const p = usePedidoEnCurso()
  const rt = useRuntime()
  const uid = useSesion().sesion?.user.id ?? ""
  const aviso = p.borrador?.vivo?.aviso
  if (!aviso) return null
  const perdido = pedidoPerdido(p.borrador?.vivo)
  // Que el otro vendedor haya confirmado es lo normal en un pedido compartido, no un problema
  const confirmoElOtro = aviso.codigo === "PEDIDO_TOMADO" && !!p.compartido?.confirmo
  const suave = aviso.codigo === "OFICINA" || confirmoElOtro
  return (
    <div role="alert" className={`mb-3 rounded-xl border-2 p-3 ${suave ? "border-lavanda-200 bg-lavanda-50" : "border-red-200 bg-red-50"}`}>
      <p className={`text-sm font-bold ${suave ? "text-lavanda-700" : "text-red-700"}`}>{aviso.mensaje}</p>
      {perdido ? (
        <button onClick={() => void pedidoEnVivo(rt).seguirComoNuevo(uid, p.clienteId)} className="mt-2 min-h-11 w-full rounded-xl bg-emerald-600 text-sm font-bold text-white">
          Seguir como pedido nuevo
        </button>
      ) : suave && !confirmoElOtro ? (
        <button onClick={() => void pedidoEnVivo(rt).cerrarAviso(uid, p.clienteId)} className="mt-1 min-h-11 text-sm font-bold text-lavanda-700 underline">Entendido</button>
      ) : null}
    </div>
  )
}
