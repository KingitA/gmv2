// Buscar un artículo para devolver (pedido de Juan, 21/12/2026): por texto o escaneando, desde el
// pedido que se entrega. Primero lo de ESTE pedido, después lo que el cliente compró antes y al
// final toda la tabla de artículos. Funciones PURAS (tests en packages/core/test/chofer-devolucion.test.ts).

import type { Articulo, Comprado, DetallePedido } from "../datasets"

export interface Encontrado {
  articulo_id: string
  sku: string | null
  descripcion: string
  imagen_url: string | null
  /** pedido = de esta entrega · comprado = se lo vendimos antes · catalogo = no figura vendido a este cliente */
  grupo: "pedido" | "comprado" | "catalogo"
  /** Pedido del que vuelve (null = mercadería vieja) */
  pedido_id: string | null
  /** Unidades en el pedido (0 si no es de este pedido) */
  cantidad: number
  baja?: boolean
}
interface Fila extends Encontrado { codigos: string[]; texto: string; compacto: string }

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
const eans = (e: string | string[] | null | undefined) => (Array.isArray(e) ? e : e ? [e] : []).map((x) => String(x).trim()).filter(Boolean)
/** Los lectores que se comen el cero de adelante: se compara sin ceros a la izquierda. */
const codigo = (c: string) => c.trim().toLowerCase().replace(/^0+(?=.)/, "")

/** Renglones del pedido juntados por artículo (el mismo puede venir facturado y bonificado). */
export function renglonesDelPedido(detalle: DetallePedido[] | null | undefined, pedidoId: string | null) {
  const m = new Map<string, { articulo_id: string; pedido_id: string | null; sku: string | null; descripcion: string; cantidad: number; precio_final: number }>()
  for (const d of detalle ?? []) {
    const ped = d.pedido_id || pedidoId
    const k = `${d.articulo_id}|${ped}`
    const x = m.get(k)
    if (!x) m.set(k, { articulo_id: d.articulo_id, pedido_id: ped, sku: d.articulos?.sku ?? null, descripcion: d.articulos?.descripcion || "Artículo", cantidad: Number(d.cantidad) || 0, precio_final: Number(d.precio_final) || 0 })
    else {
      x.cantidad += Number(d.cantidad) || 0
      x.precio_final = Math.max(x.precio_final, Number(d.precio_final) || 0)
    }
  }
  return [...m.values()]
}

export function indiceDevolucion({ detalle, pedidoId, comprados, articulos }: { detalle?: DetallePedido[] | null; pedidoId: string | null; comprados?: Comprado[] | null; articulos: Articulo[] }): Fila[] {
  const cat = new Map(articulos.map((a) => [a.id, a]))
  const visto = new Set<string>()
  const out: Fila[] = []
  const sumar = (e: Encontrado, extra: { ean13?: string | string[] | null }) => {
    const a = cat.get(e.articulo_id)
    visto.add(e.articulo_id)
    const codigos = [...new Set([e.sku, a?.sku, a?.codigo_bulto, ...eans(extra.ean13), ...eans(a?.ean13)].filter((c): c is string => !!c).map(codigo))]
    const texto = norm([e.descripcion, e.sku, a?.marca, a?.proveedor].filter(Boolean).join(" "))
    out.push({ ...e, imagen_url: e.imagen_url ?? a?.imagen_url ?? null, ...(a?.baja ? { baja: true } : {}), codigos, texto, compacto: texto.replace(/ /g, "") })
  }
  for (const r of renglonesDelPedido(detalle, pedidoId)) sumar({ articulo_id: r.articulo_id, sku: r.sku, descripcion: r.descripcion, imagen_url: null, grupo: "pedido", pedido_id: r.pedido_id, cantidad: r.cantidad }, {})
  for (const c of comprados ?? []) if (!visto.has(c.articulo_id)) sumar({ articulo_id: c.articulo_id, sku: c.sku, descripcion: c.descripcion, imagen_url: c.imagen_url, grupo: "comprado", pedido_id: null, cantidad: 0 }, c)
  for (const a of articulos) if (!visto.has(a.id)) sumar({ articulo_id: a.id, sku: a.sku, descripcion: a.descripcion, imagen_url: a.imagen_url, grupo: "catalogo", pedido_id: null, cantidad: 0 }, a)
  return out
}

/** Texto (todas las palabras, sin acentos, en cualquier orden) o código exacto; respeta el orden pedido → comprado → catálogo. */
export function buscarDevolucion(indice: Fila[], q: string, tope = 30): Encontrado[] {
  const exactos = porCodigo(indice, q)
  if (exactos.length) return exactos.slice(0, tope)
  const ps = norm(q).split(" ").filter(Boolean)
  if (!ps.length) return []
  const out: Encontrado[] = []
  for (const f of indice) {
    if (ps.every((p) => f.texto.includes(p) || f.compacto.includes(p))) out.push(f)
    if (out.length >= tope) break
  }
  return out
}

/** Artículos con ese código (EAN, código de bulto o SKU). Lo de este pedido, primero. */
export function porCodigo(indice: Fila[], leido: string): Encontrado[] {
  const c = codigo(leido)
  return c ? indice.filter((f) => f.codigos.includes(c)) : []
}
