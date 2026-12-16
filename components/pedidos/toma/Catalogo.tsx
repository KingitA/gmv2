"use client"

// Catálogo del mostrador: el mismo recorrido que la app del vendedor (pedido-nuevo/Pantallas.tsx).
// Buscador · Novedades / Ofertas / Habituales / Proveedores · rubro › categoría › subcategoría.
// Cada vista trae solo lo suyo (nunca el catálogo entero) y se guarda mientras dura el pedido.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, Search, X } from "lucide-react"
import { CatalogoArbol } from "@/components/vendedor/CatalogoArbol"
import { OrdenSelector } from "@/components/vendedor/OrdenSelector"
import { CargaProgreso } from "@/components/ui/carga-progreso"
import { useDebounced } from "@/lib/hooks/use-debounced"
import { localMatch } from "@/lib/search/local-match"
import { agruparEnArbol, type ArbolRubro } from "@/lib/vendedor/arbol-catalogo"
import { ordenarArticulos, type OrdenArticulos } from "@/lib/vendedor/orden-articulos"
import { tinteRubro, TINTE_HABITUALES, TINTE_NOVEDADES, TINTE_OFERTAS, type Tinte } from "@/lib/vendedor/tintes-catalogo"
import type { ArticuloMostrador } from "@/lib/pedidos/borrador-mostrador"
import { pedirJson } from "./red"
import type { PrecioMostrador } from "./use-precios"

type Filtro = "novedades" | "ofertas" | "habituales"
type Vista = { tipo: "inicio" } | { tipo: Filtro } | { tipo: "proveedores" } | { tipo: "proveedor"; id: string; nombre: string }
interface Proveedor { id: string; nombre: string; sigla: string | null; cantidad: number }
interface Base { rubros: ArbolRubro[]; proveedores: Proveedor[]; ventas: Record<string, number> }

const TINTE_PROVEEDORES: Tinte = { bg: "#F0F1F7", bgSoft: "#F7F8FC", ink: "#31354A", accent: "#5E6480", border: "#E3E5EF" }
const FILTROS: Record<Filtro, { label: string; sub: string; tinte: Tinte; icono: string; vacio: string }> = {
  novedades: { label: "Novedades", sub: "Últimos ingresos", tinte: TINTE_NOVEDADES, icono: "✨", vacio: "No hay ingresos recientes en el catálogo." },
  ofertas: { label: "Ofertas", sub: "Con descuento", tinte: TINTE_OFERTAS, icono: "🏷", vacio: "No hay artículos en oferta en este momento." },
  habituales: { label: "Habituales", sub: "Lo de siempre", tinte: TINTE_HABITUALES, icono: "⭐", vacio: "Este cliente todavía no tiene artículos habituales. Buscá desde el inicio para armar su primer pedido." },
}

const traer = (params: Record<string, string>) =>
  pedirJson<{ articulos: ArticuloMostrador[] }>(`/api/mostrador/articulos?${new URLSearchParams(params)}`).then((r) => r.articulos)

export function Catalogo({ clienteId, precioDe, pedirPrecios, fila }: {
  clienteId: string
  precioDe: (id: string) => PrecioMostrador | null | undefined
  pedirPrecios: (ids: string[]) => void
  fila: (a: ArticuloMostrador) => ReactNode
}) {
  const [base, setBase] = useState<Base | null>(null)
  const [errorBase, setErrorBase] = useState<string | null>(null)
  const [vista, setVista] = useState<Vista>({ tipo: "inicio" })
  const [q, setQ] = useState("")
  const [orden, setOrden] = useState<OrdenArticulos>("default")
  const tope = useRef<HTMLDivElement>(null)

  const cargarBase = useCallback(() => {
    setErrorBase(null)
    pedirJson<Base>("/api/mostrador/catalogo").then(setBase).catch((e) => setErrorBase(e.message))
  }, [])
  useEffect(cargarBase, [cargarBase])

  // Ordenar por precio necesita el precio de TODO lo que está en la lista, no solo de lo visible
  const conocidos = useRef(new Set<string>())
  const porPrecio = orden === "precio_asc" || orden === "precio_desc"
  const registrar = useCallback((arts: ArticuloMostrador[]) => {
    for (const a of arts) conocidos.current.add(a.id)
    if (porPrecio) pedirPrecios(arts.map((a) => a.id))
    return arts
  }, [porPrecio, pedirPrecios])
  useEffect(() => { if (porPrecio) pedirPrecios([...conocidos.current]) }, [porPrecio, pedirPrecios])

  const ordenar = useCallback(
    (arts: ArticuloMostrador[]) => ordenarArticulos(arts, orden, (a) => precioDe(a.id)?.precio, base?.ventas),
    [orden, precioDe, base?.ventas],
  )

  const ir = (v: Vista) => {
    setVista(v)
    setQ("")
    if ((tope.current?.getBoundingClientRect().top ?? 0) < 0) tope.current?.scrollIntoView({ block: "start" })
  }
  // En el inicio se busca en todo el catálogo; dentro de un filtro o proveedor, solo ahí
  const enInicio = vista.tipo === "inicio"
  const titulo = vista.tipo === "inicio" ? "" : vista.tipo === "proveedores" ? "Proveedores" : vista.tipo === "proveedor" ? vista.nombre : FILTROS[vista.tipo].label

  return (
    <div ref={tope} className="scroll-mt-20 space-y-4">
      <div className="z-10 -mt-2 flex items-center gap-2 bg-slate-50 py-2 lg:sticky lg:top-[76px]">
        {!enInicio && (
          <button type="button" onClick={() => ir(vista.tipo === "proveedor" ? { tipo: "proveedores" } : { tipo: "inicio" })}
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 hover:bg-slate-50">
            <ArrowLeft className="h-4 w-4" />Volver
          </button>
        )}
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus
            placeholder={enInicio ? "Buscar artículo, SKU o código de barras…" : `Buscar en ${titulo}…`} aria-label="Buscar artículos"
            className="h-11 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-10 text-base text-slate-900 outline-none focus:border-indigo-500" />
          {q && <button type="button" onClick={() => setQ("")} aria-label="Borrar la búsqueda" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>}
        </div>
        {vista.tipo !== "proveedores" && <OrdenSelector value={orden} onChange={setOrden} className="shrink-0" />}
      </div>

      {errorBase && <Fallo texto={errorBase} onReintentar={cargarBase} />}

      {enInicio && q.trim().length >= 2 && <Busqueda q={q} registrar={registrar} ordenar={ordenar} fila={fila} />}

      {/* El inicio queda montado: al volver de un filtro, el árbol sigue abierto donde estaba */}
      <div className={enInicio && q.trim().length < 2 ? "space-y-5" : "hidden"}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(FILTROS) as Filtro[]).map((t) => <Tarjeta key={t} {...FILTROS[t]} onClick={() => ir({ tipo: t })} />)}
          <Tarjeta label="Proveedores" sub="Catálogo completo" icono="📦" tinte={TINTE_PROVEEDORES} onClick={() => ir({ tipo: "proveedores" })} />
        </div>
        <div>
          <p className="mb-2 px-1 text-xs font-bold text-slate-500">Catálogo por rubro, categoría y subcategoría</p>
          {base ? (
            <CatalogoArbol rubros={base.rubros} cargarCategoria={(id) => traer({ vista: "categoria", categoria: id }).then(registrar)} renderArticulo={fila} ordenar={ordenar} tinte={tinteRubro} />
          ) : !errorBase && <CargaProgreso compacto className="max-w-sm py-2" />}
        </div>
      </div>

      {vista.tipo === "proveedores" && base && <Proveedores lista={base.proveedores} q={q} onElegir={(p) => ir({ tipo: "proveedor", id: p.id, nombre: p.nombre })} />}

      {(vista.tipo === "novedades" || vista.tipo === "ofertas" || vista.tipo === "habituales" || vista.tipo === "proveedor") && (
        <Listado
          key={vista.tipo === "proveedor" ? vista.id : vista.tipo}
          params={vista.tipo === "proveedor" ? { vista: "proveedor", proveedor: vista.id } : { vista: vista.tipo, cliente: clienteId }}
          vacio={vista.tipo === "proveedor" ? "Este proveedor no tiene artículos activos con precio." : FILTROS[vista.tipo].vacio}
          q={q} taxonomia={base?.rubros || []} registrar={registrar} ordenar={ordenar} fila={fila}
          onBuscarEnTodo={() => setVista({ tipo: "inicio" })}
        />
      )}
    </div>
  )
}

function Tarjeta({ label, sub, icono, tinte, onClick }: { label: string; sub: string; icono: string; tinte: Tinte; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-3 rounded-2xl border p-3 text-left transition-shadow hover:shadow-md" style={{ background: tinte.bg, borderColor: tinte.border, color: tinte.ink }}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/70 text-lg">{icono}</span>
      <span className="min-w-0">
        <span className="block text-sm font-bold leading-tight">{label}</span>
        <span className="mt-0.5 block text-xs opacity-80">{sub}</span>
      </span>
    </button>
  )
}

const Aviso = ({ children }: { children: ReactNode }) => <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">{children}</div>

function Fallo({ texto, onReintentar }: { texto: string; onReintentar: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      <span>{texto}</span>
      <button type="button" onClick={onReintentar} className="shrink-0 font-bold underline">Reintentar</button>
    </div>
  )
}

interface ListaProps {
  registrar: (a: ArticuloMostrador[]) => ArticuloMostrador[]
  ordenar: (a: ArticuloMostrador[]) => ArticuloMostrador[]
  fila: (a: ArticuloMostrador) => ReactNode
}

/** Trae una lista; descarta la respuesta si mientras tanto cambió lo que se pedía. */
function useLista(params: Record<string, string>) {
  const clave = JSON.stringify(params)
  const [r, setR] = useState<{ clave: string; lista?: ArticuloMostrador[]; error?: string } | null>(null)
  const [intento, setIntento] = useState(0)
  useEffect(() => {
    let vivo = true
    traer(JSON.parse(clave)).then((lista) => { if (vivo) setR({ clave, lista }) }, (e) => { if (vivo) setR({ clave, error: e.message }) })
    return () => { vivo = false }
  }, [clave, intento])
  return { actual: r?.clave === clave ? r : null, reintentar: () => { setR(null); setIntento((n) => n + 1) } }
}

function Busqueda({ q, registrar, ordenar, fila }: ListaProps & { q: string }) {
  const texto = useDebounced(q.trim(), 300)
  const { actual, reintentar } = useLista({ vista: "buscar", q: texto })
  const lista = actual?.lista
  useEffect(() => { if (lista) registrar(lista) }, [lista, registrar])
  if (actual?.error) return <Fallo texto={actual.error} onReintentar={reintentar} />
  if (!lista) return <CargaProgreso compacto className="max-w-sm py-2" />
  if (!lista.length) return <Aviso>Sin resultados para “{texto}”. Probá con otra palabra, SKU o código de barras.</Aviso>
  return (
    <div className="space-y-2">
      <p className="px-1 text-xs text-slate-500">{lista.length} resultados</p>
      {ordenar(lista).map((a) => <div key={a.id}>{fila(a)}</div>)}
    </div>
  )
}

function Listado({ params, vacio, q, taxonomia, registrar, ordenar, fila, onBuscarEnTodo }: ListaProps & {
  params: Record<string, string>
  vacio: string
  q: string
  taxonomia: ArbolRubro[]
  onBuscarEnTodo: () => void
}) {
  const { actual, reintentar } = useLista(params)
  const lista = actual?.lista
  useEffect(() => { if (lista) registrar(lista) }, [lista, registrar])
  const filtro = q.trim()
  const arbol = useMemo(() => agruparEnArbol(
    (lista || []).filter((a) => !filtro || localMatch(filtro, a.descripcion, a.sku, a.marca, a.proveedor, a.categoria_nombre, a.subcategoria_nombre, a.ean13)),
    taxonomia,
  ), [lista, filtro, taxonomia])
  if (actual?.error) return <Fallo texto={actual.error} onReintentar={reintentar} />
  if (!lista) return <CargaProgreso compacto className="max-w-sm py-2" />
  if (!lista.length) return <Aviso>{vacio}</Aviso>
  if (!arbol.rubros.length) return <Aviso>Nada con “{filtro}” acá. <button type="button" onClick={onBuscarEnTodo} className="font-bold text-indigo-700 underline">Buscar en todo el catálogo</button></Aviso>
  // Buscando, o con pocos artículos: todos a la vista. Si no, el árbol.
  const total = [...arbol.artsPorCat.values()].reduce((s, l) => s + l.length, 0)
  if (filtro || total <= 30) {
    const enOrden = arbol.rubros.flatMap((r) => r.categorias.flatMap((c) => arbol.artsPorCat.get(c.id) || []))
    return (
      <div className="space-y-2">
        <p className="px-1 text-xs text-slate-500">{total} {total === 1 ? "artículo" : "artículos"}</p>
        {ordenar(enOrden).slice(0, 150).map((a) => <div key={a.id}>{fila(a)}</div>)}
        {total > 150 && <p className="px-1 text-xs text-slate-500">Se muestran 150: escribí algo más para achicar la lista.</p>}
      </div>
    )
  }
  return <CatalogoArbol rubros={arbol.rubros} articulosDe={(id) => arbol.artsPorCat.get(id) || []} renderArticulo={fila} ordenar={ordenar} tinte={tinteRubro} />
}

function Proveedores({ lista, q, onElegir }: { lista: Proveedor[]; q: string; onElegir: (p: Proveedor) => void }) {
  const visibles = lista.filter((p) => !q.trim() || localMatch(q, p.nombre, p.sigla))
  if (!visibles.length) return <Aviso>{q.trim() ? `Ningún proveedor con “${q.trim()}”.` : "No hay proveedores con artículos activos."}</Aviso>
  return (
    <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-3">
      {visibles.map((p) => (
        <button type="button" key={p.id} onClick={() => onElegir(p)} className="rounded-2xl border p-3.5 text-left transition-shadow hover:shadow-md" style={{ background: TINTE_PROVEEDORES.bgSoft, borderColor: TINTE_PROVEEDORES.border }}>
          <p className="text-sm font-bold leading-snug text-slate-900">{p.nombre}</p>
          <p className="mt-1 text-xs" style={{ color: TINTE_PROVEEDORES.accent }}>{p.cantidad} {p.cantidad === 1 ? "artículo" : "artículos"}</p>
        </button>
      ))}
    </div>
  )
}
