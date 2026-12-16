"use server"

import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { actualizarEncabezadoPedido, createPedido } from "@/lib/actions/pedidos"
import { faltaTablaBorradores } from "@/lib/pedidos/borrador-servidor"
import type { BorradorMostrador } from "@/lib/pedidos/borrador-mostrador"

type Condiciones = Partial<Omit<Parameters<typeof createPedido>[0], "cliente_id" | "items" | "observaciones" | "nota_origen">>

export type ResultadoMostrador =
  | { ok: true; pedidoId: string; numero: string | null; yaEstaba?: boolean; aviso?: string }
  | { ok: false; error: string }

/** Pasado este tiempo, una creación que quedó colgada se puede volver a intentar. */
const ESPERA_MS = 5 * 60_000

/**
 * Crea el pedido de un borrador del mostrador con el createPedido de siempre (mismo motor,
 * mismas condiciones). Si de ese borrador YA salió un pedido (se cortó internet justo al
 * confirmar y volvieron a tocar) devuelve ese, no crea otro. Los errores vuelven como texto:
 * en producción Next tapa el mensaje de una excepción.
 */
export async function crearPedidoMostrador(b: BorradorMostrador, condiciones: Condiciones): Promise<ResultadoMostrador> {
  const auth = await requirePermiso("tomar_pedidos")
  if (auth.error) return { ok: false, error: "No tenés permiso para tomar pedidos." }
  const items = (b.items || []).filter((i) => i?.articulo?.id && Number(i.cantidad) > 0)
  if (!b.cliente?.id || !items.length) return { ok: false, error: "El pedido no tiene artículos." }

  const sb = createAdminClient()
  const fila = () => sb.from("pedidos_borradores")
  let conTabla = true
  try {
    // El borrador, con lo último, y el turno para crearlo (uno solo a la vez)
    const alta = await fila().insert({ id: b.id, usuario_id: auth.user.id, cliente_id: b.cliente.id, datos: b, actualizado_at: b.actualizadoAt })
    if (alta.error && faltaTablaBorradores(alta.error)) conTabla = false
    else if (alta.error && alta.error.code !== "23505") return { ok: false, error: `No se pudo guardar el borrador: ${alta.error.message}` }
    if (conTabla) {
      const { data: turno, error } = await fila()
        .update({ creando_at: new Date().toISOString(), datos: b, cliente_id: b.cliente.id })
        .eq("id", b.id).eq("usuario_id", auth.user.id).is("pedido_id", null)
        .or(`creando_at.is.null,creando_at.lt.${new Date(Date.now() - ESPERA_MS).toISOString()}`)
        .select("id")
      if (error) return { ok: false, error: `No se pudo guardar el borrador: ${error.message}` }
      if (!turno?.length) {
        const { data: ya } = await fila().select("pedido_id").eq("id", b.id).eq("usuario_id", auth.user.id).maybeSingle()
        if (!ya?.pedido_id) return { ok: false, error: "Este pedido ya se está creando. Esperá un momento y fijate en la lista de pedidos." }
        const { data: ped } = await sb.from("pedidos").select("numero_pedido").eq("id", ya.pedido_id).maybeSingle()
        return { ok: true, pedidoId: ya.pedido_id, numero: ped?.numero_pedido ?? null, yaEstaba: true }
      }
    }
  } catch (e: any) {
    return { ok: false, error: e?.message || "No se pudo guardar el borrador" }
  }

  let pedido: { id: string; numero_pedido: string | null }
  try {
    pedido = await createPedido({
      ...condiciones,
      cliente_id: b.cliente.id,
      items: items.map((i) => ({ producto_id: i.articulo.id, cantidad: Number(i.cantidad), precio_unitario: 0, descuento: 0 })),
      observaciones: b.observaciones?.trim() || undefined,
    })
  } catch (e: any) {
    console.error("[mostrador] crear pedido:", e)
    if (conTabla) await fila().update({ creando_at: null }).eq("id", b.id).eq("usuario_id", auth.user.id)
    return { ok: false, error: e?.message || "No se pudo crear el pedido" }
  }

  // De acá en más el pedido EXISTE: nada de esto puede devolver error (volverían a crearlo)
  if (conTabla) {
    const { error } = await fila().update({ pedido_id: pedido.id }).eq("id", b.id).eq("usuario_id", auth.user.id)
    if (error) console.error("[mostrador] borrador sin cerrar:", error)
  }
  let aviso: string | undefined
  if (b.entrega && b.entrega !== b.cliente.condicion_entrega) {
    try { await actualizarEncabezadoPedido(pedido.id, { condicion_entrega: b.entrega } as any) }
    catch { aviso = "No se pudo guardar la forma de entrega: cambiala en la ficha del pedido." }
  }
  return { ok: true, pedidoId: pedido.id, numero: pedido.numero_pedido ?? null, ...(aviso ? { aviso } : {}) }
}
