// Agrupar una lista ya cargada en rubro › categoría › subcategoría, en el orden de la taxonomía
// del ERP (filtros y proveedor). Lo comparten la app del vendedor y el mostrador. Módulo PURO.

export interface ArbolSub { id: string; nombre: string; cantidad: number }
export interface ArbolCat { id: string; nombre: string; cantidad: number; subcategorias: ArbolSub[] }
export interface ArbolRubro { id: string; nombre: string; cantidad?: number; categorias: ArbolCat[] }

/** Lo que hace falta de un artículo para ubicarlo en el árbol. */
export interface ArticuloDeArbol {
  rubro_id?: string | null
  rubro_nombre?: string | null
  categoria_id?: string | null
  categoria_nombre?: string | null
  subcategoria_id?: string | null
  subcategoria_nombre?: string | null
}

const claveCategoria = (a: ArticuloDeArbol) => a.categoria_id || (a.categoria_nombre ? `n:${a.categoria_nombre}` : "otros")
export const claveSubcategoria = (a: ArticuloDeArbol) => a.subcategoria_id || (a.subcategoria_nombre ? `n:${a.subcategoria_nombre}` : null)

export function agruparEnArbol<T extends ArticuloDeArbol>(lista: T[], taxonomia: ArbolRubro[]): { rubros: ArbolRubro[]; artsPorCat: Map<string, T[]> } {
  const posR = new Map<string, number>(), posC = new Map<string, number>(), posS = new Map<string, number>()
  let i = 0, j = 0
  taxonomia.forEach((r, k) => {
    posR.set(r.id, k)
    posR.set(`n:${r.nombre}`, k)
    for (const c of r.categorias) {
      posC.set(c.id, i); posC.set(`n:${c.nombre}`, i); i++
      for (const s of c.subcategorias) { posS.set(s.id, j); posS.set(`n:${s.nombre}`, j); j++ }
    }
  })
  const pos = (m: Map<string, number>, k: string) => m.get(k) ?? Number.MAX_SAFE_INTEGER
  type CatAcc = { id: string; nombre: string; cantidad: number; subs: Map<string, ArbolSub> }
  const rubrosAcc = new Map<string, { id: string; nombre: string; cantidad: number; cats: Map<string, CatAcc> }>()
  const artsPorCat = new Map<string, T[]>()
  for (const a of lista) {
    const rk = a.rubro_id || (a.rubro_nombre ? `n:${a.rubro_nombre}` : "otros")
    let r = rubrosAcc.get(rk)
    if (!r) rubrosAcc.set(rk, (r = { id: rk, nombre: a.rubro_nombre || "Otros", cantidad: 0, cats: new Map() }))
    r.cantidad++
    const ck = claveCategoria(a)
    let c = r.cats.get(ck)
    if (!c) r.cats.set(ck, (c = { id: ck, nombre: a.categoria_nombre || "Otros", cantidad: 0, subs: new Map() }))
    c.cantidad++
    const sk = claveSubcategoria(a)
    if (sk) {
      const s = c.subs.get(sk)
      if (s) s.cantidad++
      else c.subs.set(sk, { id: sk, nombre: a.subcategoria_nombre || "—", cantidad: 1 })
    }
    const l = artsPorCat.get(ck)
    if (l) l.push(a)
    else artsPorCat.set(ck, [a])
  }
  const rubros = [...rubrosAcc.values()]
    .sort((a, b) => pos(posR, a.id) - pos(posR, b.id))
    .map((r) => ({
      id: r.id, nombre: r.nombre, cantidad: r.cantidad,
      categorias: [...r.cats.values()].sort((a, b) => pos(posC, a.id) - pos(posC, b.id)).map((c) => ({
        id: c.id, nombre: c.nombre, cantidad: c.cantidad,
        subcategorias: [...c.subs.values()].sort((a, b) => pos(posS, a.id) - pos(posS, b.id)),
      })),
    }))
  return { rubros, artsPorCat }
}
