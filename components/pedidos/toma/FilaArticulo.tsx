"use client"

import { useEffect, useState } from "react"
import { Trash2 } from "lucide-react"
import { moneda, numero, parseMonto, redondear } from "@/lib/formato"
import { minimoDe, pasoMas, restarPaso, sumarPaso } from "@/lib/pedidos/pasos-cantidad"
import type { ArticuloMostrador } from "@/lib/pedidos/borrador-mostrador"
import type { PrecioMostrador } from "./use-precios"

/**
 * Renglón de artículo: el mismo de la app del vendedor (FilaArticulo de
 * mobile/apps/vendedor/.../piezas.tsx) para la PC. Foto · descripción · -oferta% · SKU · mínimo ·
 * marca · x bulto · CC / Contado, y a la derecha − cantidad + con "bultos".
 * Lo escrito se carga al salir de la casilla (o Enter). Verde = ya está en el pedido.
 */
export function FilaArticulo({ a, precio, faltaLista, mercaderiaPct = 0, enPedido, renglon, onPrecio, onAbrir, onZoom, onAgregar, onActualizar, onQuitar }: {
  a: ArticuloMostrador
  /** undefined = calculando · null = sin precio */
  precio: PrecioMostrador | null | undefined
  /** El cliente no tiene lista: no hay precio hasta que se elija */
  faltaLista?: boolean
  mercaderiaPct?: number
  enPedido?: number
  /** En el panel del pedido: precio c/u y total del renglón, más angosto */
  renglon?: boolean
  onPrecio?: (ids: string[]) => void
  onAbrir: () => void
  onZoom: () => void
  onAgregar: (unidades: number) => void
  onActualizar: (unidades: number) => void
  onQuitar: () => void
}) {
  const [cant, setCant] = useState("")
  const [bultos, setBultos] = useState(false)
  const [editando, setEditando] = useState(false)
  useEffect(() => { onPrecio?.([a.id]) }, [onPrecio, a.id])

  const ub = Number(a.unidades_por_bulto) > 1 ? Number(a.unidades_por_bulto) : 1
  // La casilla refleja lo que ya está en el pedido; mientras se edita manda lo tipeado
  useEffect(() => {
    if (editando) return
    if (enPedido && bultos && ub > 1 && enPedido % ub === 0) setCant(numero(enPedido / ub, 0, 3))
    else {
      setCant(enPedido ? numero(enPedido, 0, 3) : "")
      if (enPedido) setBultos(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enPedido, editando])

  const sinPrecio = precio === null
  const n = parseMonto(cant)
  const unidades = n && n > 0 ? (bultos ? n * ub : n) : 0
  const actual = editando ? unidades : enPedido || 0
  const paso = pasoMas(a, bultos)

  const poner = (u: number) => {
    setEditando(false)
    setCant(numero(bultos && ub > 1 ? u / ub : u, 0, 3))
    if (!enPedido) onAgregar(u)
    else if (u !== enPedido) onActualizar(u)
  }
  // Escribir la cantidad alcanza; borrar el número y salir NO quita el artículo (eso es el tacho)
  const alSalir = () => {
    if (!editando) return
    setEditando(false)
    if (unidades > 0 && unidades !== enPedido) {
      if (enPedido) onActualizar(unidades)
      else onAgregar(unidades)
    }
    if (unidades <= 0) setBultos(false)
  }
  const sinRobarFoco = (e: { preventDefault(): void }) => e.preventDefault()
  const boton = "flex h-9 w-8 items-center justify-center rounded-lg text-lg font-bold leading-none transition-colors"

  return (
    <div className={`flex w-full items-center gap-2.5 rounded-lg border bg-white p-1.5 ${enPedido && !renglon ? "border-emerald-500" : "border-slate-200"}`}>
      <button type="button" onClick={onZoom} disabled={!a.imagen_url} title={a.imagen_url ? "Ver la foto grande" : undefined}
        className={`${renglon ? "h-11 w-11" : "h-16 w-16"} flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-50 enabled:cursor-zoom-in`}>
        {a.imagen_url ? <img src={a.imagen_url} alt="" loading="lazy" className="h-full w-full object-contain" /> : <span className="text-lg text-slate-300">📦</span>}
      </button>
      <button type="button" onClick={onAbrir} className="min-w-0 flex-1 text-left" title="Ver la ficha del artículo">
        <p className={`${renglon ? "text-xs" : "text-sm"} font-bold leading-snug text-slate-900`}>
          {a.descripcion}
          {a.descuento_propio > 0 && <span className="ml-1.5 inline-block rounded bg-[#FFB71B] px-1.5 align-middle text-[11px] font-bold text-[#171A45]">-{numero(a.descuento_propio, 0, 2)}%</span>}
        </p>
        <p className="truncate text-xs text-slate-500">
          <span className="font-mono">{a.sku || "—"}</span>
          {minimoDe(a) > 1 && <span className="font-bold text-amber-700"> · mín. {minimoDe(a)} u</span>}
          {a.marca ? ` · ${a.marca}` : ""}
          {ub > 1 ? ` · x${ub}` : ""}
        </p>
        <div className="text-xs">
          {faltaLista ? <span className="font-bold text-red-600">Elegí la lista para ver el precio</span>
            : precio === undefined ? <span className="text-slate-400">Calculando precio…</span>
            : precio === null ? <span className="font-bold text-red-600">Sin precio</span>
            : renglon ? (
              <>
                <span className="whitespace-nowrap text-slate-500">{moneda(precio.precio)} c/u</span>
                <span className="whitespace-nowrap font-bold text-slate-900"> · {moneda(precio.precio * (enPedido || 0))}</span>
              </>
            ) : <Precios p={precio} mercaderia={mercaderiaPct} />}
        </div>
      </button>
      <div className="flex shrink-0 flex-col items-center gap-0.5">
        <div className="flex items-center gap-1">
          <button type="button" onMouseDown={sinRobarFoco} onClick={() => poner(restarPaso(actual, paso))} disabled={sinPrecio || actual <= paso}
            className={`${boton} bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:text-slate-300`} aria-label={bultos ? "Restar un bulto" : "Restar"}>−</button>
          <input value={cant} inputMode="decimal" placeholder="0" aria-label="Cantidad" disabled={sinPrecio}
            onFocus={(e) => e.target.select()}
            onChange={(e) => { setEditando(true); setCant(e.target.value.replace(/[^\d.,]/g, "")) }}
            onBlur={alSalir}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() } }}
            className={`h-9 w-16 rounded-md border px-1 text-center text-sm font-bold ${enPedido ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-slate-300 text-slate-900"}`} />
          <button type="button" onMouseDown={sinRobarFoco} onClick={() => poner(sumarPaso(actual, paso))} disabled={sinPrecio}
            className={`${boton} bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400`} aria-label={bultos ? "Sumar un bulto" : "Sumar"}>+</button>
        </div>
        <div className="flex h-5 items-center gap-2 text-[11px] text-slate-600">
          {ub > 1 && (
            <label onMouseDown={sinRobarFoco} className="flex cursor-pointer select-none items-center gap-1">
              <input type="checkbox" checked={bultos} disabled={sinPrecio} className="h-3.5 w-3.5 accent-emerald-600" onChange={(e) => {
                const v = e.target.checked
                setBultos(v)
                // Con algo ya cargado y la casilla quieta, solo cambia cómo se ve
                if (!editando && enPedido) setCant(!v ? numero(enPedido, 0, 3) : enPedido % ub === 0 ? numero(enPedido / ub, 0, 3) : "")
              }} />
              bultos{bultos && actual > 0 ? ` (=${numero(actual, 0, 3)} u)` : ""}
            </label>
          )}
          {!!enPedido && (
            <button type="button" onMouseDown={sinRobarFoco} onClick={onQuitar} className="text-red-600 hover:text-red-800" aria-label="Quitar del pedido" title="Quitar del pedido"><Trash2 className="h-3.5 w-3.5" /></button>
          )}
        </div>
      </div>
    </div>
  )
}

const CHIP = { general: "bg-slate-100 text-slate-700", viajante: "bg-orange-100 text-orange-700", mercadería: "bg-green-100 text-green-800" } as const

/** Cuenta corriente y contado; con descuentos del cliente, el de lista arriba y cada uno al lado. */
export function Precios({ p, mercaderia }: { p: PrecioMostrador; mercaderia: number }) {
  if (p.especial) return <span className="font-bold text-slate-700">{moneda(p.precioNeto)} <span className="text-orange-600">+IVA</span></span>
  const chips = ([["general", p.bonifGeneralPct], ["viajante", p.bonifViajantePct], ["mercadería", mercaderia]] as const).filter(([, v]) => v > 0)
  const enPrecio = (1 - (p.bonifGeneralPct || 0) / 100) * (1 - (p.bonifViajantePct || 0) / 100) || 1
  const merc = 1 - mercaderia / 100
  return (
    <>
      <span className="font-bold text-slate-900">Cta. cte. {moneda(redondear(p.precio * merc))}</span>
      <span className="font-bold text-emerald-700"> · Contado {moneda(redondear(p.contado * merc))}</span>
      {chips.length > 0 && (
        <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px]">
          <span className="text-slate-500">Lista {moneda(redondear(p.precio / enPrecio))}</span>
          {chips.map(([k, v]) => <span key={k} className={`rounded px-1 font-bold ${CHIP[k]}`}>−{numero(v, 0, 2)}% {k}</span>)}
        </span>
      )}
    </>
  )
}
