"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { borrarDePc, guardarEnPc, tieneAlgo, type BorradorMostrador } from "@/lib/pedidos/borrador-mostrador"
import { pedirJson } from "./red"

const URL_BORRADORES = "/api/mostrador/borradores"

/** "pc" = solo en esta PC (falta la tabla) · "subiendo" · "ok" = también en el sistema · "sin_red" */
export type EstadoCopia = "ok" | "subiendo" | "sin_red" | "pc"

/**
 * Borrador vivo del pedido: cada cambio queda en la PC EN EL ACTO y, un momento después,
 * también en el sistema (reintenta solo si no hay internet).
 */
export function useBorrador(uid: string, inicial: BorradorMostrador) {
  const [b, setB] = useState(inicial)
  const [enPc, setEnPc] = useState(true)
  const [copia, setCopia] = useState<EstadoCopia>("ok")
  const [yaCreado, setYaCreado] = useState<string | null>(null)
  const actual = useRef(inicial)
  // Uno retomado se vuelve a subir: la copia de la PC puede ser más nueva que la del sistema
  const subida = useRef(tieneAlgo(inicial) ? "" : inicial.actualizadoAt)
  const subiendo = useRef(false)
  const cerrado = useRef(false)
  const sinTabla = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const subir = useCallback(async () => {
    clearTimeout(timer.current)
    if (subiendo.current || cerrado.current || sinTabla.current || subida.current === actual.current.actualizadoAt) return
    subiendo.current = true
    const enviado = actual.current
    let espera = 0
    try {
      const r = await pedirJson<{ disponible: boolean }>(URL_BORRADORES, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ borrador: enviado }),
      })
      subida.current = enviado.actualizadoAt
      if (!r.disponible) sinTabla.current = true
      setCopia(r.disponible ? "ok" : "pc")
    } catch (e: any) {
      if (e?.status === 409) { subida.current = enviado.actualizadoAt; setYaCreado(enviado.id) }
      else { setCopia("sin_red"); espera = 15_000 }
    } finally {
      subiendo.current = false
    }
    if (!cerrado.current && subida.current !== actual.current.actualizadoAt) timer.current = setTimeout(() => void subir(), espera || 800)
  }, [])

  const cambiar = useCallback((fn: (b: BorradorMostrador) => BorradorMostrador) => {
    if (cerrado.current) return
    const n = { ...fn(actual.current), actualizadoAt: new Date().toISOString() }
    actual.current = n
    setB(n)
    setEnPc(guardarEnPc(uid, n))
    if (!sinTabla.current) setCopia("subiendo")
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void subir(), 1500)
  }, [uid, subir])

  useEffect(() => {
    const ya = () => void subir()
    ya()
    const alOcultar = () => { if (document.visibilityState === "hidden") void subir() }
    window.addEventListener("online", ya)
    document.addEventListener("visibilitychange", alOcultar)
    return () => {
      window.removeEventListener("online", ya)
      document.removeEventListener("visibilitychange", alOcultar)
      void subir() // al salir de la pantalla, lo último también sube
    }
  }, [subir])

  /** El pedido ya está creado o se descartó: se deja de guardar. */
  const cerrar = useCallback(() => {
    cerrado.current = true
    clearTimeout(timer.current)
    borrarDePc(uid, actual.current.id)
  }, [uid])

  const descartar = useCallback(async () => {
    cerrar()
    await pedirJson(`${URL_BORRADORES}?id=${actual.current.id}`, { method: "DELETE" })
  }, [cerrar])

  return { b, cambiar, enPc, copia, yaCreado, cerrar, descartar, sinCopiaEnSistema: () => sinTabla.current }
}
