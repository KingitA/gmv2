// Devoluciones cargadas y todavía sin registrar de un cliente del viaje. Viven en localStorage:
// sobreviven a cambiar de pantalla y a que Android cierre la app. No es plata todavía: recién al
// registrar entran al outbox. Las leen a la vez la ficha, el detalle de un pedido, el cobro y
// "confirmar parada", por eso es un almacén con aviso de cambios y no el estado de una pantalla.

import { useCallback, useMemo, useSyncExternalStore } from "react"
import type { ItemDevolucion } from "../datasets"

/** Renglón cargado: `pedido_id` = el pedido del que vuelve (null = mercadería vieja). */
export type ItemBorrador = ItemDevolucion & { pedido_id: string | null }

const PREFIJO = "gm.chofer.devolucion."
const clave = (viajeId: string, clienteId: string) => `${PREFIJO}${viajeId}:${clienteId}`
const oyentes = new Set<() => void>()

/** Una línea por artículo y pedido de origen. */
export const claveItem = (i: { articulo_id: string; pedido_id?: string | null }) => `${i.articulo_id}|${i.pedido_id || ""}`

const crudo = (viajeId?: string, clienteId?: string): string => {
  if (!viajeId || !clienteId) return ""
  try { return localStorage.getItem(clave(viajeId, clienteId)) || "" } catch { return "" }
}
function interpretar(t: string): ItemBorrador[] {
  try {
    const b = JSON.parse(t || "null") as { items?: ItemBorrador[] } | null
    return Array.isArray(b?.items) ? b.items : []
  } catch {
    return []
  }
}

export const leerBorrador = (viajeId?: string, clienteId?: string) => interpretar(crudo(viajeId, clienteId))

export function guardarBorrador(viajeId: string, clienteId: string, items: ItemBorrador[]) {
  try {
    if (items.length) localStorage.setItem(clave(viajeId, clienteId), JSON.stringify({ items }))
    else localStorage.removeItem(clave(viajeId, clienteId))
  } catch { /* noop */ }
  oyentes.forEach((f) => f())
}

const suscribir = (f: () => void) => { oyentes.add(f); return () => void oyentes.delete(f) }

export function useBorradorDevolucion(viajeId: string | undefined, clienteId: string | undefined) {
  const texto = useSyncExternalStore(suscribir, () => crudo(viajeId, clienteId))
  const items = useMemo(() => interpretar(texto), [texto])
  const setItems = useCallback(
    (f: (prev: ItemBorrador[]) => ItemBorrador[]) => {
      if (viajeId && clienteId) guardarBorrador(viajeId, clienteId, f(leerBorrador(viajeId, clienteId)))
    },
    [viajeId, clienteId],
  )
  return [items, setItems] as const
}
