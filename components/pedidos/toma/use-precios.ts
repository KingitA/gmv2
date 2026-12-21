"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { RenglonContado } from "@/lib/pedidos/contado-mostrador"
import { pedirJson } from "./red"

export interface PrecioMostrador extends RenglonContado {
  articulo_id: string
  precioNeto: number
  contado: number
  ivaIncluido: boolean
  especial: { bruto: number; oferta_pct: number } | null
  bonifViajantePct: number
  bonifGeneralPct: number
}

const TANDA = 120

/**
 * Precios del cliente para los artículos que se van mostrando, de a tandas y sin repetir.
 * `firma` = condiciones que cambian el precio, en JSON (null = todavía no se puede cotizar);
 * si cambia, se descarta todo y se vuelve a pedir.
 * precioDe: undefined = calculando · null = sin precio.
 */
export function usePrecios(clienteId: string, firma: string | null) {
  const [estado, setEstado] = useState<{ firma: string | null; m: Map<string, PrecioMostrador | null> }>({ firma: null, m: new Map() })
  const [error, setError] = useState<string | null>(null)
  const cola = useRef(new Set<string>())
  const pedidos = useRef(new Set<string>())
  const fallados = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const vigente = useRef(firma)

  // Antes que los efectos de las filas (corren los hijos primero): el reinicio va en render
  if (vigente.current !== firma) {
    vigente.current = firma
    cola.current = new Set()
    pedidos.current = new Set()
    fallados.current = new Set()
    clearTimeout(timer.current)
  }

  useEffect(() => setError(null), [firma])

  const vaciar = useCallback(async () => {
    const ids = [...cola.current]
    cola.current = new Set()
    if (!ids.length || firma === null) return
    const condiciones = JSON.parse(firma)
    for (let i = 0; i < ids.length; i += TANDA) {
      const tanda = ids.slice(i, i + TANDA)
      try {
        const { precios } = await pedirJson<{ precios: PrecioMostrador[] }>("/api/mostrador/precios", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cliente_id: clienteId, ids: tanda, condiciones }),
        })
        if (vigente.current !== firma) return
        const porId = new Map(precios.map((p) => [p.articulo_id, p]))
        setEstado((prev) => {
          const m = new Map(prev.firma === firma ? prev.m : [])
          for (const id of tanda) {
            const p = porId.get(id)
            m.set(id, p && p.precio > 0 ? p : null)
          }
          return { firma, m }
        })
      } catch (e: any) {
        if (vigente.current !== firma) return
        for (const id of tanda) { pedidos.current.delete(id); fallados.current.add(id) }
        setError(e?.message || "No se pudieron calcular los precios")
      }
    }
  }, [clienteId, firma])

  const pedir = useCallback((ids: string[]) => {
    if (firma === null || vigente.current !== firma) return
    let nuevos = false
    for (const id of ids) {
      if (pedidos.current.has(id)) continue
      pedidos.current.add(id)
      cola.current.add(id)
      nuevos = true
    }
    if (!nuevos) return
    clearTimeout(timer.current)
    // Junta las filas que aparecen juntas; y si se está tipeando un %, espera a que termine
    timer.current = setTimeout(() => void vaciar(), 250)
  }, [firma, vaciar])

  const reintentar = useCallback(() => {
    setError(null)
    const ids = [...fallados.current]
    fallados.current = new Set()
    pedir(ids)
  }, [pedir])

  const m = estado.firma === firma ? estado.m : null
  const precioDe = useCallback((id: string) => m?.get(id), [m])
  return { precioDe, pedir, error, reintentar }
}
