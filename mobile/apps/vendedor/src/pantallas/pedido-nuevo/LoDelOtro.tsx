// Pedido de dos vendedores (docs/DOS-VENDEDORES.md): lo que cargó el otro, siempre a la vista y
// nunca editable. Lo usan el carrito, el catálogo y el detalle del pedido.

import { numero } from "@gm/formato"
import type { PedidoCompartido } from "../../datasets"
import { totalDelOtro } from "../../datos/overlay"
import { formatCurrency } from "../../ui"

/** "Compartido con Daniel" en clientes y pedidos. */
export function Compartido({ con, corto }: { con: string | null | undefined; /** En listas: deja lugar al nombre del cliente */ corto?: boolean }) {
  if (!con) return null
  return <span title={`Compartido con ${con}`} className="max-w-[60%] shrink-0 truncate rounded-full bg-lavanda-100 px-2 py-0.5 text-[10px] font-bold text-lavanda-700">👥 {corto ? con : `Compartido con ${con}`}</span>
}

/** Cuánto cargó el otro de un artículo: "Cargó Daniel: 6". */
export function CargoElOtro({ otros, articuloId }: { otros: PedidoCompartido["otros"]; articuloId: string }) {
  const suyos = otros.filter((o) => o.articulo_id === articuloId)
  if (!suyos.length) return null
  return <p className="px-3 py-1 text-xs font-bold text-lavanda-700">👥 Cargó {suyos[0]!.vendedor}: {numero(suyos.reduce((s, o) => s + o.cantidad, 0), 0, 3)}</p>
}

/** Renglones del otro vendedor, de solo lectura. */
export function LoDelOtro({ c }: { c: PedidoCompartido }) {
  return (
    <section aria-label={`Lo que cargó ${c.con}`} className="rounded-xl border border-lavanda-200 bg-lavanda-50">
      <p className="flex items-center justify-between gap-2 px-3 pt-3 text-sm font-bold text-lavanda-700">
        <span>👥 Cargó {c.con}</span>
        <span>{formatCurrency(totalDelOtro(c))}</span>
      </p>
      <p className="px-3 pb-2 text-xs text-gray-600">{c.otros.length ? `Va en el mismo pedido. Solo lo cambian ${c.con} o la oficina.` : `${c.con} todavía no cargó nada.`}</p>
      {c.otros.map((o) => (
        <div key={`${o.detalle_id}:${o.vendedor}`} className="flex items-center gap-3 border-t border-lavanda-200 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-bold leading-snug text-gray-900">{o.descripcion || "Artículo"}</p>
            <p className="text-[11px] text-gray-500">{o.sku || "—"} · {formatCurrency(o.precio_final)} c/u</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-sm font-bold text-gray-900">× {numero(o.cantidad, 0, 3)}</p>
            <p className="text-[11px] text-gray-600">{formatCurrency(o.precio_final * o.cantidad)}</p>
          </div>
        </div>
      ))}
    </section>
  )
}

/** Lo propio y lo del pedido entero. */
export function TotalesCompartidos({ c, mio, factor = 1 }: { c: PedidoCompartido; mio: number; /** 10 % contado: es del pedido entero, también de lo del otro */ factor?: number }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-gray-500">Pedido entero, con lo de {c.con}</span>
      <span className="font-bold text-gray-900">{formatCurrency(mio + totalDelOtro(c) * factor)}</span>
    </div>
  )
}
