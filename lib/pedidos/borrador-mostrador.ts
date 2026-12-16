// Borrador de un pedido de MOSTRADOR. "Los pedidos nunca se pierden, siempre queda un borrador"
// (Juan): cada cambio se guarda EN EL ACTO en la PC (localStorage, sin esperar a la red) y
// después sube una segunda copia al servidor (/api/mostrador/borradores). Se borra recién
// cuando el pedido está creado o la persona lo descarta.
//
// Guarda artículos y cantidades, NUNCA precios: el precio se calcula al mostrarlo.

import type { ArticuloElegido, CondicionesForm } from "./condiciones-form"

export interface ClienteMostrador {
  id: string
  nombre: string
  cuit: string | null
  direccion: string | null
  localidad: string | null
  condicion_iva: string | null
  condicion_entrega: string | null
}

/** Lo que se necesita para mostrar el renglón aunque el artículo no esté cargado en pantalla. */
export interface ArticuloMostrador {
  id: string
  sku: string | null
  descripcion: string
  marca: string | null
  proveedor: string | null
  imagen_url: string | null
  ean13: string[] | string | null
  unidades_por_bulto: number | null
  tipo_fraccion: string | null
  cantidad_fraccion: number | null
  descuento_propio: number
  stock_disponible: number
  rubro_id: string | null
  rubro_nombre: string | null
  categoria_id: string | null
  categoria_nombre: string | null
  subcategoria_id: string | null
  subcategoria_nombre: string | null
  veces_pedido?: number
  cantidad_habitual?: number
}

export interface ItemMostrador { articulo: ArticuloMostrador; cantidad: number }

export interface BorradorMostrador {
  id: string
  cliente: ClienteMostrador
  items: ItemMostrador[]
  /** Condiciones cambiadas respecto de la ficha (null = rige la ficha como esté hoy) */
  form: CondicionesForm | null
  alcance: "pedido" | "ficha" | null
  /** 10 % contado: tildado / destildado a mano; null = según la ficha del cliente */
  contadoTodo: boolean | null
  entrega: string
  observaciones: string
  actualizadoAt: string
}

export type MercaderiaElegida = Record<string, ArticuloElegido[]>

// ── Cambios del carrito (puros) ─────────────────────────────────────────────

export const conItem = (items: ItemMostrador[], articulo: ArticuloMostrador, cantidad: number): ItemMostrador[] =>
  items.some((i) => i.articulo.id === articulo.id)
    ? items.map((i) => (i.articulo.id === articulo.id ? { ...i, cantidad } : i))
    : [...items, { articulo, cantidad }]

export const sinItem = (items: ItemMostrador[], id: string): ItemMostrador[] => items.filter((i) => i.articulo.id !== id)

/** Vale la pena guardarlo: tiene algún artículo. */
export const tieneAlgo = (b: BorradorMostrador | null | undefined): boolean => !!b?.items?.length

/** Copias de la PC y del servidor en una sola lista: de cada pedido, la más nueva. */
export function unirBorradores(enPc: BorradorMostrador[], enServidor: BorradorMostrador[], cerrados: readonly string[] = []): BorradorMostrador[] {
  const m = new Map<string, BorradorMostrador>()
  for (const b of [...enServidor, ...enPc]) {
    if (!tieneAlgo(b) || cerrados.includes(b.id)) continue
    const ya = m.get(b.id)
    if (!ya || b.actualizadoAt >= ya.actualizadoAt) m.set(b.id, b)
  }
  return [...m.values()].sort((a, b) => b.actualizadoAt.localeCompare(a.actualizadoAt))
}

// ── En la PC ────────────────────────────────────────────────────────────────

const PREFIJO = "gm.mostrador.borrador:"
const USUARIO = "gm.mostrador.usuario"
type Almacen = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">
const clave = (uid: string, id: string) => `${PREFIJO}${uid}:${id}`

/** Último usuario que tomó pedidos en esta PC: con él se encuentran sus borradores sin internet. */
export function usuarioDePc(almacen: Almacen = localStorage): string {
  try { return almacen.getItem(USUARIO) || "sin-usuario" } catch { return "sin-usuario" }
}

export function recordarUsuario(uid: string, almacen: Almacen = localStorage) {
  try { almacen.setItem(USUARIO, uid) } catch { /* sin almacén: se pide de nuevo la próxima */ }
}

/** false = la PC no lo pudo guardar (disco lleno, navegador en privado): hay que avisar. */
export function guardarEnPc(uid: string, b: BorradorMostrador, almacen: Almacen = localStorage): boolean {
  try {
    if (tieneAlgo(b)) almacen.setItem(clave(uid, b.id), JSON.stringify(b))
    else almacen.removeItem(clave(uid, b.id))
    return true
  } catch {
    return false
  }
}

export function borrarDePc(uid: string, id: string, almacen: Almacen = localStorage) {
  try { almacen.removeItem(clave(uid, id)) } catch { /* sin almacén no hay nada que borrar */ }
}

export function leerDePc(uid: string, almacen: Almacen = localStorage): BorradorMostrador[] {
  const out: BorradorMostrador[] = []
  try {
    for (let i = 0; i < almacen.length; i++) {
      const k = almacen.key(i)
      if (!k?.startsWith(`${PREFIJO}${uid}:`)) continue
      try {
        const b = JSON.parse(almacen.getItem(k) || "null") as BorradorMostrador | null
        if (b?.id && b.cliente?.id && Array.isArray(b.items)) out.push(b)
      } catch { /* una copia ilegible no tapa a las demás */ }
    }
  } catch { /* navegador sin almacén */ }
  return out
}
