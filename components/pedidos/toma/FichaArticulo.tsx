"use client"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { numero } from "@/lib/formato"
import { minimoDe } from "@/lib/pedidos/pasos-cantidad"
import type { ArticuloMostrador } from "@/lib/pedidos/borrador-mostrador"
import type { ReactNode } from "react"

/** Ficha del artículo: foto grande, datos y la misma fila para cargar la cantidad. */
export function FichaArticulo({ a, fila, onCerrar }: { a: ArticuloMostrador; fila: ReactNode; onCerrar: () => void }) {
  const eans = (Array.isArray(a.ean13) ? a.ean13 : [a.ean13]).filter(Boolean)
  const datos: Array<[string, ReactNode]> = [
    ["SKU", a.sku],
    ["Código de barras", eans.join(", ")],
    ["Marca", a.marca],
    ["Proveedor", a.proveedor],
    ["Rubro", [a.rubro_nombre, a.categoria_nombre, a.subcategoria_nombre].filter(Boolean).join(" › ")],
    ["Mínimo", minimoDe(a) > 1 ? `${minimoDe(a)} unidades` : ""],
    ["Bulto", a.unidades_por_bulto ? `${a.unidades_por_bulto} unidades` : ""],
    ["Última compra", a.cantidad_habitual ? `${numero(a.cantidad_habitual, 0, 3)} u (lo pidió ${a.veces_pedido} ${a.veces_pedido === 1 ? "vez" : "veces"})` : ""],
  ]
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onCerrar() }}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogTitle className="pr-8 leading-snug">{a.descripcion}</DialogTitle>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex h-64 items-center justify-center rounded-xl bg-slate-50">
            {a.imagen_url ? <img src={a.imagen_url} alt={a.descripcion} className="max-h-full max-w-full object-contain" /> : <span className="text-sm text-slate-400">Sin foto</span>}
          </div>
          <dl className="space-y-1.5 text-sm">
            {datos.filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="flex gap-2"><dt className="w-32 shrink-0 text-slate-500">{k}</dt><dd className="min-w-0 font-medium text-slate-800">{v}</dd></div>
            ))}
            <div className="flex gap-2"><dt className="w-32 shrink-0 text-slate-500">Stock</dt><dd className={`font-bold ${a.stock_disponible > 0 ? "text-emerald-700" : "text-red-600"}`}>{numero(a.stock_disponible, 0, 3)}</dd></div>
          </dl>
        </div>
        {fila}
      </DialogContent>
    </Dialog>
  )
}
