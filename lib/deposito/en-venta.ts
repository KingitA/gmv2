// Preparar un pedido que el vendedor TODAVÍA está cargando (Juan, 15/12/2026): "el depósito
// puede preparar mientras está en venta". Reglas:
//  - El pedido sigue "en_venta" mientras se prepara: así el vendedor lo sigue cargando y el
//    estado no va y viene. Al confirmar, si ya se empezó a preparar, pasa a "en_preparacion".
//  - No se puede cerrar la preparación (ni facturar) hasta que el vendedor confirme.
//  - Un renglón ya separado que cambia de cantidad vuelve a PENDIENTE y queda libre, pero
//    recuerda cuánto se había separado; uno que se saca queda con cantidad 0 hasta que el
//    depósito marca que devolvió la mercadería al estante.
//  - Los avisos van en el nombre del cliente y en la descripción del artículo: son los dos
//    textos que muestra la app de Depósito que ya está instalada (no hace falta actualizarla).

import { nowArgentina } from "@/lib/utils"

export const AVISO_SIGUE_CARGANDO = "EL VENDEDOR SIGUE CARGANDO"
/** Va al principio de `observaciones` de un pedido descartado que tiene mercadería separada. */
export const MARCA_DESCARTADO = "DESCARTADO POR EL VENDEDOR"
export const AVISO_DESCARTADO = "DESCARTADO: DEVOLVER TODO AL ESTANTE"

export const esDescartadoPorVendedor = (p: { observaciones?: string | null } | null | undefined) => !!p?.observaciones?.startsWith(MARCA_DESCARTADO)

interface RenglonDeposito {
  cantidad?: number | string | null
  cantidad_preparada?: number | string | null
  estado_item?: string | null
  es_bonificado?: boolean | null
}

const num = (v: unknown) => Number(v) || 0
const cant = (n: number) => String(n).replace(".", ",")

/** Renglón que el vendedor sacó y el depósito ya había separado: espera la devolución al estante. */
export const esParaDevolver = (d: RenglonDeposito) => !d.es_bonificado && num(d.cantidad) <= 0

/** Aviso de un renglón ya separado que el vendedor cambió o sacó (null = nada que avisar). */
export function avisoRenglon(d: RenglonDeposito): string | null {
  const separada = num(d.cantidad_preparada)
  const pedida = num(d.cantidad)
  if (d.es_bonificado || separada <= 0 || (d.estado_item && d.estado_item !== "PENDIENTE")) return null
  if (pedida <= 0) return `↩ DEVOLVER ${cant(separada)} AL ESTANTE (poné 0)`
  if (pedida < separada) return `↩ AHORA SON ${cant(pedida)} (separaste ${cant(separada)})`
  if (pedida > separada) return `＋ AHORA SON ${cant(pedida)} (separaste ${cant(separada)})`
  return null
}

/** Nombre del cliente con el aviso a la vista mientras el vendedor no confirmó. */
export function avisoPedido(p: { estado?: string | null; observaciones?: string | null }): string | null {
  if (p.estado !== "en_venta") return null
  return esDescartadoPorVendedor(p) ? AVISO_DESCARTADO : AVISO_SIGUE_CARGANDO
}

/** El pedido como lo tiene que ver el depósito (cola, detalle y réplica de la app). No modifica el original. */
export function comoLoVeElDeposito<T extends Record<string, any>>(p: T): T {
  const aviso = avisoPedido(p)
  const c = p.clientes
  const con = (n: unknown) => (n ? `${n} (${aviso})` : n)
  const detalle = p.pedidos_detalle
  return {
    ...p,
    ...(aviso && c ? { clientes: { ...c, nombre: con(c.nombre || "Sin cliente"), ...("razon_social" in c ? { razon_social: con(c.razon_social) } : {}) } } : {}),
    ...(Array.isArray(detalle)
      ? {
          pedidos_detalle: detalle.map((d: any) => {
            const a = avisoRenglon(d)
            return a && d.articulos ? { ...d, articulos: { ...d.articulos, descripcion: `${a} · ${d.articulos.descripcion ?? ""}` } } : d
          }),
        }
      : {}),
  }
}

// ─── Cambios del vendedor sobre lo ya separado ───────────────────────────────

type FilaSeparada = { id: string; cantidad: number; cantidad_preparada: number | null; estado_item: string | null; es_bonificado: boolean | null }

async function renglonSeparado(supabase: any, itemId: string): Promise<FilaSeparada | null> {
  const { data, error } = await supabase.from("pedidos_detalle").select("id, cantidad, cantidad_preparada, estado_item, es_bonificado").eq("id", itemId).maybeSingle()
  if (error) throw error
  return data && !data.es_bonificado && num(data.cantidad_preparada) > 0 ? data : null
}

/** Queda pendiente y sin dueño (cualquiera lo puede resolver), recordando lo que se separó. */
async function soltarRenglon(supabase: any, itemId: string, cambios: Record<string, unknown>) {
  const { error } = await supabase.from("pedidos_detalle").update({ ...cambios, estado_item: "PENDIENTE" }).eq("id", itemId)
  if (error) throw error
  const { error: e2 } = await supabase.from("picking_items").delete().eq("pedido_detalle_id", itemId)
  if (e2) throw e2
}

/** El vendedor sacó el renglón. true = ya estaba separado: queda en 0 para que el depósito lo devuelva (no borrarlo). */
export async function dejarParaDevolver(supabase: any, itemId: string): Promise<boolean> {
  if (!(await renglonSeparado(supabase, itemId))) return false
  await soltarRenglon(supabase, itemId, { cantidad: 0, subtotal: 0 })
  return true
}

/** El vendedor cambió la cantidad (ya grabada) de un renglón: si estaba separado, el depósito lo vuelve a ver. */
export async function avisarCambioDeCantidad(supabase: any, itemId: string): Promise<void> {
  const d = await renglonSeparado(supabase, itemId)
  if (!d) return
  if (num(d.cantidad) === num(d.cantidad_preparada)) {
    // Justo lo que ya está separado: no hay nada que hacer
    const { error } = await supabase.from("pedidos_detalle").update({ estado_item: "COMPLETO" }).eq("id", itemId)
    if (error) throw error
    return
  }
  await soltarRenglon(supabase, itemId, {})
}

/** Renglones del pedido sin los regalos. */
async function renglonesDeVenta(supabase: any, pedidoId: string): Promise<FilaSeparada[]> {
  const { data, error } = await supabase.from("pedidos_detalle").select("id, cantidad, cantidad_preparada, estado_item, es_bonificado").eq("pedido_id", pedidoId)
  if (error) throw error
  return ((data || []) as FilaSeparada[]).filter((d) => !d.es_bonificado)
}

/** ¿El depósito ya empezó a prepararlo? (alguien lo tiene abierto o hay renglones resueltos) */
export async function preparacionEmpezada(supabase: any, pedidoId: string): Promise<boolean> {
  const { data: ses, error } = await supabase.from("picking_sesiones").select("id").eq("pedido_id", pedidoId).eq("estado", "EN_PROGRESO").limit(1)
  if (error) throw error
  if (ses?.length) return true
  return (await renglonesDeVenta(supabase, pedidoId)).some((d) => num(d.cantidad_preparada) > 0)
}

const SIN_COLUMNA_ESTADO_ANTES = /estado_antes_preparacion/i

/** Estado de un "en_venta" que el vendedor confirma: si ya se está preparando, sigue en preparación. */
export async function confirmarEstadoEnVenta(supabase: any, pedidoId: string, aRevision: boolean): Promise<string> {
  const estado = aRevision ? "en_revision" : (await preparacionEmpezada(supabase, pedidoId)) ? "en_preparacion" : "pendiente"
  const escribir = (fila: Record<string, unknown>) => supabase.from("pedidos").update(fila).eq("id", pedidoId).eq("estado", "en_venta")
  let { error } = await escribir(estado === "en_preparacion" ? { estado, estado_antes_preparacion: "pendiente" } : { estado })
  if (error && SIN_COLUMNA_ESTADO_ANTES.test(error.message || "")) ({ error } = await escribir({ estado }))
  if (error) throw error
  return estado
}

// ─── Devoluciones al estante ─────────────────────────────────────────────────

/** Los renglones en 0 ya se devolvieron: se borran. Si el pedido estaba descartado y no queda nada, se elimina. */
export async function limpiarDevueltos(supabase: any, pedidoId: string, itemId?: string): Promise<void> {
  const ids = (await renglonesDeVenta(supabase, pedidoId)).filter((d) => esParaDevolver(d) && (!itemId || d.id === itemId)).map((d) => d.id)
  if (ids.length) {
    const { error } = await supabase.from("pedidos_detalle").delete().in("id", ids)
    if (error) throw error
  }
  await eliminarSiDescartado(supabase, pedidoId)
}

/** Pedido descartado por el vendedor: se elimina cuando ya no queda mercadería separada. */
export async function eliminarSiDescartado(supabase: any, pedidoId: string): Promise<boolean> {
  const { data: p, error } = await supabase.from("pedidos").select("id, estado, observaciones").eq("id", pedidoId).maybeSingle()
  if (error) throw error
  if (!p || p.estado !== "en_venta" || !esDescartadoPorVendedor(p)) return false
  if ((await renglonesDeVenta(supabase, pedidoId)).length) return false
  const { error: e3 } = await supabase.from("pedidos").update({ estado: "eliminado", eliminado_at: nowArgentina() }).eq("id", pedidoId).eq("estado", "en_venta")
  if (e3) throw e3
  await supabase.from("picking_sesiones").update({ estado: "TERMINADO", fin_at: nowArgentina() }).eq("pedido_id", pedidoId).eq("estado", "EN_PROGRESO")
  await supabase.from("kardex").update({ pedido_eliminado: true }).eq("pedido_id", pedidoId)
  return true
}
