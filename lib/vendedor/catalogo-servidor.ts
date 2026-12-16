// Catálogo para levantar pedidos (solo lectura): taxonomía, proveedores, ventas y las vistas
// habituales / ofertas / novedades / proveedor / categoría / buscar. Una sola lógica para la
// web del vendedor (/api/vendedor/*) y el mostrador del ERP (/api/mostrador/*); cada ruta pone
// su permiso. Nunca `select *` ni el catálogo entero: cada vista trae lo suyo.

import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { hybridSearchIds } from "@/lib/search/hybrid"
import { memoCompartido } from "@/lib/memo-compartido"
import { ARTICULO_SELECT as SELECT, mapArticuloVendedor as mapArticulo } from "./articulos-select"
import { frecuenciaHabituales, TOPE_HABITUALES } from "./habituales"

export type VistaArticulos = "habituales" | "ofertas" | "novedades" | "proveedor" | "categoria" | "buscar"

export interface FiltroArticulos {
  clienteId?: string | null
  proveedorId?: string | null
  categoriaId?: string | null
  subcategoriaId?: string | null
  q?: string | null
}

/** Artículos de una vista (activos y con precio: sin precio no se vende). */
export async function articulosDeVista(supabase: any, vista: VistaArticulos, f: FiltroArticulos) {
  const base = () => {
    let q = supabase.from("articulos").select(SELECT).eq("activo", true).gt("precio_base", 0)
    if (f.categoriaId) q = q.eq("categoria_id", f.categoriaId)
    if (f.subcategoriaId) q = q.eq("subcategoria_id", f.subcategoriaId)
    return q
  }
  // Por id, conservando el orden de `ids`
  const porIds = async (ids: string[], extra?: (id: string) => Record<string, any>) => {
    if (!ids.length) return []
    const { data, error } = await supabase.from("articulos").select(SELECT).in("id", ids).eq("activo", true).gt("precio_base", 0)
    if (error) throw error
    const m = new Map<string, any>((data || []).map((a: any) => [a.id, a]))
    return ids.filter((id) => m.has(id)).map((id) => mapArticulo(m.get(id), extra?.(id)))
  }

  if (vista === "habituales") {
    const frecuencia = await frecuenciaHabituales(supabase, f.clienteId!)
    const top = [...frecuencia.entries()].sort((a, b) => b[1].veces - a[1].veces).slice(0, TOPE_HABITUALES).map(([id]) => id)
    return porIds(top, (id) => ({
      veces_pedido: frecuencia.get(id)?.veces || 0,
      cantidad_habitual: frecuencia.get(id)?.ultCantidad || 1,
    }))
  }
  if (vista === "buscar") {
    const q = f.q?.trim()
    return q ? porIds(await hybridSearchIds("articulos", q, 50)) : []
  }
  if (vista === "ofertas" || vista === "novedades") {
    const { data, error } = vista === "ofertas"
      ? await base().gt("descuento_propio", 0).order("descuento_propio", { ascending: false }).limit(300)
      : await base().order("created_at", { ascending: false }).limit(80)
    if (error) throw error
    return (data || []).map((a: any) => mapArticulo(a))
  }
  // categoría / proveedor: completos (PostgREST corta en 1000)
  const filas = await fetchAllRows(() => {
    const q = vista === "proveedor" ? base().eq("proveedor_id", f.proveedorId) : base()
    return q.order("descripcion")
  }, "id")
  return filas.map((a: any) => mapArticulo(a))
}

/** Rubros › categorías › subcategorías con la cantidad de artículos de cada una. Se arma cada 5 min (P2-49). */
export const taxonomiaCatalogo = (supabase: any) => memoCompartido("vendedor:catalogo", 5 * 60_000, () => armarTaxonomia(supabase))

/** articulo_id → unidades vendidas en 180 días (vista v_articulos_ventas, se recalcula de noche). */
export async function ventasPorArticulo(supabase: any): Promise<Record<string, number>> {
  const rows = await memoCompartido("vendedor:ventas", 30 * 60_000, () => fetchAllRows(
    () => supabase.from("v_articulos_ventas").select("articulo_id, unidades_180d, pedidos_180d"),
    "articulo_id",
  ))
  const ventas: Record<string, number> = {}
  for (const r of rows as any[]) ventas[r.articulo_id] = Number(r.unidades_180d) || 0
  return ventas
}

/** Proveedores con artículos activos, y cuántos tiene cada uno. Se arma cada 5 min. */
export const proveedoresCatalogo = (supabase: any) => memoCompartido("vendedor:proveedores", 5 * 60_000, async () => {
  const arts = await fetchAllRows(
    () => supabase.from("articulos").select("id, proveedor_id").eq("activo", true).gt("precio_base", 0).not("proveedor_id", "is", null),
    "id",
  )
  const cantidad = new Map<string, number>()
  for (const a of arts as any[]) cantidad.set(a.proveedor_id, (cantidad.get(a.proveedor_id) || 0) + 1)
  if (!cantidad.size) return []
  const { data, error } = await supabase.from("proveedores").select("id, nombre, sigla").in("id", [...cantidad.keys()]).eq("activo", true)
  if (error) throw error
  return (data || [])
    .map((p: any) => ({ id: p.id as string, nombre: p.nombre as string, sigla: (p.sigla || null) as string | null, cantidad: cantidad.get(p.id) || 0 }))
    .sort((a: any, b: any) => b.cantidad - a.cantidad)
})

async function armarTaxonomia(supabase: any) {
  const [{ data: rubros }, { data: categorias }, { data: subcategorias }] = await Promise.all([
    supabase.from("rubros").select("id, nombre, slug, orden").order("orden"),
    supabase.from("categorias").select("id, rubro_id, nombre, orden").order("orden"),
    supabase.from("subcategorias").select("id, categoria_id, nombre, orden").order("orden"),
  ])

  // Descripción e imagen del rubro (best-effort: requiere la migración
  // 20260707_rubros_descripcion_imagen; hasta entonces quedan null)
  const extrasRubro = new Map<string, { descripcion: string | null; imagen_url: string | null }>()
  const { data: extras } = await supabase.from("rubros").select("id, descripcion, imagen_url")
  for (const e of extras || []) extrasRubro.set(e.id, { descripcion: e.descripcion || null, imagen_url: e.imagen_url || null })

  const countCat = new Map<string, number>()
  const countSub = new Map<string, number>()
  const arts = await fetchAllRows(
    () => supabase.from("articulos").select("id, categoria_id, subcategoria_id").eq("activo", true).gt("precio_base", 0),
    "id",
  )
  for (const a of arts as any[]) {
    if (a.categoria_id) countCat.set(a.categoria_id, (countCat.get(a.categoria_id) || 0) + 1)
    if (a.subcategoria_id) countSub.set(a.subcategoria_id, (countSub.get(a.subcategoria_id) || 0) + 1)
  }

  const subsPorCategoria = new Map<string, any[]>()
  for (const s of subcategorias || []) {
    const cant = countSub.get(s.id) || 0
    if (!cant) continue
    const list = subsPorCategoria.get(s.categoria_id) || []
    list.push({ id: s.id, nombre: s.nombre, cantidad: cant })
    subsPorCategoria.set(s.categoria_id, list)
  }

  return (rubros || []).map((r: any) => {
    const cats = (categorias || [])
      .filter((c: any) => c.rubro_id === r.id)
      .map((c: any) => ({ id: c.id, nombre: c.nombre, cantidad: countCat.get(c.id) || 0, subcategorias: subsPorCategoria.get(c.id) || [] }))
      .filter((c: any) => c.cantidad > 0)
    return {
      id: r.id, nombre: r.nombre, slug: r.slug,
      descripcion: extrasRubro.get(r.id)?.descripcion || null,
      imagen_url: extrasRubro.get(r.id)?.imagen_url || null,
      cantidad: cats.reduce((s: number, c: any) => s + c.cantidad, 0),
      categorias: cats,
    }
  })
}
