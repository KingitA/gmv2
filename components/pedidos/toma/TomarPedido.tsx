"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, Check, CloudOff, Loader2, SlidersHorizontal, TriangleAlert } from "lucide-react"
import { CondicionesPedidoPanel, useCondicionesPedido } from "@/components/pedidos/CondicionesPedidoPanel"
import { SelectNativo } from "@/components/ui/select-buscable"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { useConfirmar } from "@/components/ui/confirmar"
import { ZoomImageOverlay } from "@/components/vendedor/zoom-image"
import { moneda } from "@/lib/formato"
import { crearPedidoMostrador, type ResultadoMostrador } from "@/lib/actions/pedido-mostrador"
import { conItem, sinItem, type ArticuloMostrador, type BorradorMostrador } from "@/lib/pedidos/borrador-mostrador"
import { SEGS, listaEfectiva, metodoEfectivo } from "@/lib/pedidos/condiciones-form"
import { conContadoTodo, contadoPorDefecto, descuentoContadoPedido, mercaderiaPctDeArticulo } from "@/lib/pedidos/contado-mostrador"
import { aSumarConMinimo, minimoDe } from "@/lib/pedidos/pasos-cantidad"
import { Catalogo } from "./Catalogo"
import { datosCliente } from "./ElegirCliente"
import { FichaArticulo } from "./FichaArticulo"
import { FilaArticulo } from "./FilaArticulo"
import { useBorrador } from "./use-borrador"
import { usePrecios } from "./use-precios"

const ENTREGAS = [
  { value: "retira_mostrador", label: "Retira en mostrador" },
  { value: "transporte", label: "Envío por transporte" },
  { value: "entregamos_nosotros", label: "Entregamos nosotros" },
]

/** Levantar el pedido de un cliente: catálogo a la izquierda, pedido siempre a la vista a la derecha. */
export function TomarPedido({ uid, inicial, onVolver }: { uid: string; inicial: BorradorMostrador; onVolver: () => void }) {
  const router = useRouter()
  const { b, cambiar, enPc, copia, yaCreado, cerrar, descartar, sinCopiaEnSistema } = useBorrador(uid, inicial)
  const cond = useCondicionesPedido(b.cliente.id)
  const [verCondiciones, setVerCondiciones] = useState(false)
  const [abierto, setAbierto] = useState<ArticuloMostrador | null>(null)
  const [foto, setFoto] = useState<ArticuloMostrador | null>(null)
  const [creando, setCreando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { confirmar, dialogo } = useConfirmar()

  // ── Condiciones: las del borrador retomado se ponen apenas carga la ficha ──
  const { form, setForm, setAlcance, alcance, cambio } = cond
  const [listo, setListo] = useState(false)
  useEffect(() => {
    if (!form || listo) return
    if (inicial.form) { setForm(inicial.form); setAlcance(inicial.alcance) }
    setListo(true)
  }, [form, listo, inicial, setForm, setAlcance])
  // …y lo que se cambie queda en el borrador (sin cambios = null: rige la ficha)
  const conMercaderia = !!form && Object.values(form.mercaderia).some((a) => a.length)
  const formGuardar = cambio || conMercaderia ? form : null
  const firmaForm = JSON.stringify([formGuardar, formGuardar ? alcance : null])
  const firmaGuardada = useRef(JSON.stringify([inicial.form, inicial.form ? inicial.alcance : null]))
  useEffect(() => {
    if (!listo || firmaForm === firmaGuardada.current) return
    firmaGuardada.current = firmaForm
    const [f, al] = JSON.parse(firmaForm)
    cambiar((x) => ({ ...x, form: f, alcance: al }))
  }, [listo, firmaForm, cambiar])

  // ── Precios (mismo motor que graba el pedido) ──
  const firmaPrecios = useMemo(() => {
    if (!form || cond.errorLista) return null
    const { mercaderia_bonificada: _regalos, ...c } = cond.condiciones()
    return JSON.stringify(c)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, cond.errorLista, cond.condiciones])
  const { precioDe, pedir, error: errorPrecios, reintentar } = usePrecios(b.cliente.id, firmaPrecios)

  // ── Renglones ──
  const cantidades = useMemo(() => new Map(b.items.map((i) => [i.articulo.id, i.cantidad])), [b.items])
  const agregar = useCallback((a: ArticuloMostrador, u: number) => cambiar((x) => {
    const ya = x.items.find((i) => i.articulo.id === a.id)?.cantidad ?? 0
    return { ...x, items: conItem(x.items, a, ya + aSumarConMinimo(ya, u, minimoDe(a))) }
  }), [cambiar])
  const poner = useCallback((a: ArticuloMostrador, u: number) => cambiar((x) => ({ ...x, items: conItem(x.items, a, Math.max(u, minimoDe(a))) })), [cambiar])
  const quitar = useCallback((id: string) => cambiar((x) => ({ ...x, items: sinItem(x.items, id) })), [cambiar])

  const fila = (a: ArticuloMostrador, opciones: { renglon?: boolean; enFicha?: boolean } = {}) => {
    const p = precioDe(a.id)
    return (
      <FilaArticulo
        a={a} precio={p} faltaLista={!!form && !!cond.errorLista} renglon={opciones.renglon} enPedido={cantidades.get(a.id)} onPrecio={pedir}
        mercaderiaPct={p && form ? mercaderiaPctDeArticulo(p, form) : 0}
        onAbrir={() => { if (!opciones.enFicha) setAbierto(a) }}
        onZoom={() => { if (a.imagen_url) { setAbierto(null); setFoto(a) } }}
        onAgregar={(u) => agregar(a, u)} onActualizar={(u) => poner(a, u)} onQuitar={() => quitar(a.id)}
      />
    )
  }

  // ── Totales y contado ──
  const renglones = b.items.flatMap((i) => { const p = precioDe(i.articulo.id); return p ? [{ precio: p, cantidad: i.cantidad }] : [] })
  const subtotal = renglones.reduce((s, r) => s + r.precio.precio * r.cantidad, 0)
  const defecto = form ? contadoPorDefecto(form) : "nada"
  const contado = b.contadoTodo ?? (defecto === "todo")
  const contadoParcial = b.contadoTodo === null && defecto === "parcial"
  const descuento = form ? descuentoContadoPedido(renglones, form, b.contadoTodo) : 0
  const total = subtotal - descuento
  const sinPrecio = b.items.filter((i) => precioDe(i.articulo.id) === null)
  const calculando = firmaPrecios !== null && !errorPrecios && b.items.some((i) => precioDe(i.articulo.id) === undefined)
  const totalTexto = calculando ? "Calculando…" : moneda(total)

  // Cambiar el contado en las condiciones manda sobre la tilde del final (si no, no se vería)
  const estadoPanel = {
    ...cond,
    setForm: ((f: any) => {
      if (form && f && typeof f === "object" && JSON.stringify(f.contado) !== JSON.stringify(form.contado)) cambiar((x) => ({ ...x, contadoTodo: null }))
      setForm(f)
    }) as typeof setForm,
  }

  const nombreLista = (id: string) => cond.listas.find((l) => l.id === id)?.nombre || "Sin lista"
  const condicionesCorto = !form ? "Cargando condiciones…" : [...new Set(SEGS.map((s) => `${nombreLista(listaEfectiva(form, s))} · ${metodoEfectivo(form, s) || "Sin método"}`))].join("  /  ")

  // ── Cerrar el pedido ──
  const traba = (form && cond.bloqueo) || (sinPrecio.length ? `Hay ${sinPrecio.length} ${sinPrecio.length === 1 ? "artículo" : "artículos"} sin precio: quitalos para poder confirmar.` : null)
  const crear = async () => {
    if (!b.items.length || creando) return
    if (cond.bloqueo) { setVerCondiciones(true); return }
    setCreando(true)
    setError(null)
    let r: ResultadoMostrador
    try {
      await cond.guardarFichaSiCorresponde()
    } catch (e: any) {
      setError(`No se pudieron guardar las condiciones en la ficha del cliente: ${e?.message || "error de conexión"}. El pedido sigue acá.`)
      setCreando(false)
      return
    }
    try {
      r = await crearPedidoMostrador(b, conContadoTodo(cond.condiciones(), b.contadoTodo))
    } catch {
      // Se cortó la conexión: no se sabe si llegó a crearse
      r = { ok: false, error: sinCopiaEnSistema()
        ? "Se cortó la conexión. Antes de volver a confirmar, fijate en la lista de pedidos si ya entró."
        : "Se cortó la conexión. El pedido sigue acá: volvé a tocar Confirmar (si ya había entrado, no se duplica)." }
    }
    if (!r.ok) { setError(r.error); setCreando(false); return }
    cerrar()
    if (r.aviso) await confirmar({ titulo: `Pedido ${r.numero ?? ""} creado`, detalle: r.aviso, confirmar: "Entendido", cancelar: "Cerrar" })
    // replace: "atrás" no vuelve al formulario de alta (P2-21)
    router.replace(`/clientes-pedidos/${r.pedidoId}`)
  }

  const tirar = async () => {
    if (!(await confirmar({ titulo: "¿Descartar este pedido?", detalle: `Se borra lo cargado para ${b.cliente.nombre} (${b.items.length} artículos).`, confirmar: "Descartar", peligro: true }))) return
    await descartar().catch(() => { /* de la PC ya se borró; la copia del sistema se puede descartar después */ })
    onVolver()
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-24 lg:pb-6">
      <header className="sticky top-0 z-20 border-b bg-white shadow-sm">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 lg:px-6">
          <button type="button" onClick={onVolver} aria-label="Cambiar de cliente" title="Volver: el pedido queda guardado" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"><ArrowLeft className="h-5 w-5" /></button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-bold text-slate-900">{b.cliente.nombre}</h1>
            <p className="truncate text-xs text-slate-500">{datosCliente(b.cliente)}</p>
          </div>
          <button type="button" onClick={() => setVerCondiciones(true)}
            className={`flex max-w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm ${cond.bloqueo && form ? "border-red-300 bg-red-50 text-red-800" : cambio ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"}`}>
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate font-bold">{condicionesCorto}</span>
              <span className="block text-xs">{cambio ? (alcance === "ficha" ? "Cambiado: se guarda en la ficha" : alcance === "pedido" ? "Cambiado: solo este pedido" : "Cambiado: falta elegir dónde se aplica") : "Cambiar lista, método o descuentos"}</span>
            </span>
          </button>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1600px] gap-5 px-4 py-5 lg:grid-cols-[minmax(0,1fr)_420px] lg:px-6">
        <div className="min-w-0">
          {cond.errorLista && (
            <button type="button" onClick={() => setVerCondiciones(true)} className="mb-4 flex w-full items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-left text-sm font-bold text-red-800">
              <TriangleAlert className="h-4 w-4 shrink-0" />{cond.errorLista} Tocá acá para elegirlo.
            </button>
          )}
          {errorPrecios && (
            <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <span>No se pudieron calcular algunos precios ({errorPrecios}).</span>
              <button type="button" onClick={reintentar} className="shrink-0 font-bold underline">Reintentar</button>
            </div>
          )}
          <Catalogo clienteId={b.cliente.id} precioDe={precioDe} pedirPrecios={pedir} fila={fila} />
        </div>

        <aside id="pedido" className="scroll-mt-24 lg:sticky lg:top-[88px] lg:self-start">
          <div className="flex flex-col rounded-2xl border border-slate-200 bg-white lg:max-h-[calc(100dvh-192px)]">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
              <h2 className="font-bold text-slate-900">Pedido {b.items.length > 0 && <span className="font-normal text-slate-500">· {b.items.length} {b.items.length === 1 ? "artículo" : "artículos"}</span>}</h2>
              {b.items.length > 0 && <EstadoCopiaTexto enPc={enPc} copia={copia} />}
            </div>
            <div className="min-h-[120px] flex-1 space-y-1.5 overflow-y-auto p-2">
              {!b.items.length
                ? <p className="px-4 py-10 text-center text-sm text-slate-500">Todavía no hay artículos. Escribí la cantidad o tocá + en el catálogo.</p>
                : b.items.map((i) => <div key={i.articulo.id}>{fila(i.articulo, { renglon: true })}</div>)}
            </div>
            <div className="space-y-3 border-t border-slate-200 p-4">
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs text-slate-600">Entrega
                  <SelectNativo value={b.entrega} onChange={(e) => { const v = e.target.value; cambiar((x) => ({ ...x, entrega: v })) }} className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900">
                    <option value="">La del cliente</option>
                    {ENTREGAS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
                  </SelectNativo>
                </label>
                <label className="text-xs text-slate-600">Observaciones
                  <input value={b.observaciones} onChange={(e) => { const v = e.target.value; cambiar((x) => ({ ...x, observaciones: v })) }} placeholder="Opcional" className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900" />
                </label>
              </div>
              <label className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm font-bold ${contado || contadoParcial ? "border-emerald-500 bg-emerald-50 text-emerald-800" : "border-slate-200 text-slate-700"}`}>
                <input type="checkbox" className="h-4 w-4 accent-emerald-600" checked={contado} ref={(el) => { if (el) el.indeterminate = contadoParcial }} disabled={!form}
                  onChange={(e) => { const v = e.target.checked; cambiar((x) => ({ ...x, contadoTodo: v })) }} />
                <span className="flex-1">Paga contado: 10 % de descuento
                  {contadoParcial && <span className="block text-xs font-normal">Según la ficha, solo una parte va de contado</span>}
                </span>
              </label>
              {b.items.length > 0 && cond.sinArticulos.length > 0 && (
                <button type="button" onClick={() => setVerCondiciones(true)} className="w-full rounded-lg bg-amber-50 px-3 py-2 text-left text-xs text-amber-800">
                  Falta elegir qué mercadería se regala ({cond.sinArticulos.join(", ")}). <span className="font-bold underline">Elegirla</span>
                </button>
              )}
              <div className="flex items-end justify-between">
                <span className="text-sm text-slate-600">Total</span>
                <span className="text-right">
                  <span className="block text-2xl font-bold text-slate-900">{totalTexto}</span>
                  {!calculando && descuento > 0.005 && <span className="block text-xs text-slate-500">{moneda(subtotal)} − contado {moneda(descuento)}</span>}
                </span>
              </div>
              {descuento > 0.005 && <p className="text-xs text-slate-500">El 10 % no va en la factura: sale en una nota de crédito o reversa aparte al facturar.</p>}
              {traba && b.items.length > 0 && <p className="text-sm font-medium text-red-700">{traba}</p>}
              {yaCreado && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-bold text-amber-800">Este pedido ya se había confirmado. Fijate en la lista de pedidos: lo que cambies acá no se agrega.</p>}
              {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-bold text-red-700">{error}</p>}
              <button type="button" onClick={crear} disabled={creando || !b.items.length || calculando || !!errorPrecios || sinPrecio.length > 0 || !form}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-base font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300">
                {creando && <Loader2 className="h-5 w-5 animate-spin" />}{creando ? "Confirmando…" : "Confirmar pedido"}
              </button>
              {b.items.length > 0 && <button type="button" onClick={tirar} disabled={creando} className="w-full text-center text-sm text-red-600 hover:underline">Descartar este pedido</button>}
            </div>
          </div>
        </aside>
      </main>

      {/* Pantalla angosta: el pedido queda abajo, este botón lleva */}
      {b.items.length > 0 && (
        <a href="#pedido" className="fixed inset-x-4 bottom-4 z-20 flex items-center justify-between rounded-xl bg-emerald-600 px-4 py-3 font-bold text-white shadow-lg lg:hidden">
          <span>Ver pedido ({b.items.length})</span><span>{totalTexto}</span>
        </a>
      )}

      <Dialog open={verCondiciones} onOpenChange={setVerCondiciones}>
        <DialogContent className="max-w-2xl" aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogTitle>Condiciones de {b.cliente.nombre}</DialogTitle>
          <CondicionesPedidoPanel estado={estadoPanel} />
          <button type="button" onClick={() => setVerCondiciones(false)} className="h-11 w-full rounded-xl bg-indigo-600 font-bold text-white hover:bg-indigo-700">Listo</button>
        </DialogContent>
      </Dialog>
      {abierto && <FichaArticulo a={abierto} fila={fila(abierto, { enFicha: true })} onCerrar={() => setAbierto(null)} />}
      {foto?.imagen_url && <ZoomImageOverlay src={foto.imagen_url} alt={foto.descripcion} onClose={() => setFoto(null)} />}
      {dialogo}
    </div>
  )
}

function EstadoCopiaTexto({ enPc, copia }: { enPc: boolean; copia: "ok" | "subiendo" | "sin_red" | "pc" }) {
  if (!enPc && copia !== "ok") return <span role="alert" className="text-xs font-bold text-red-700">Esta PC no puede guardar el borrador: no cierres la pantalla</span>
  if (copia === "sin_red") return <span className="flex items-center gap-1 text-xs text-amber-700"><CloudOff className="h-3.5 w-3.5" />Guardado en esta PC, sin conexión</span>
  if (copia === "subiendo") return <span className="text-xs text-slate-500">Guardando…</span>
  return <span className="flex items-center gap-1 text-xs text-emerald-700"><Check className="h-3.5 w-3.5" />{copia === "pc" ? "Guardado en esta PC" : "Guardado"}</span>
}
