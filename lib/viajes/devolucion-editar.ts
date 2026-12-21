import type { SupabaseClient } from "@supabase/supabase-js"
import { prepararRenglonesDevolucion } from "@/lib/cobranzas/origen-devolucion"
import { CODIGO_TOPE_DEVOLUCION, esErrorTopeDevolucion, excedeTopeDevolucion, mensajeErrorTopeDevolucion } from "@/lib/cobranzas/tope-devolucion"
import { revisarDevolucion } from "@/lib/deposito/devoluciones"
import { redondear } from "@/lib/formato"
import { comprobantesAplicados } from "@/lib/pedidos/ajuste-devoluciones"

/**
 * Corregir una devolución YA registrada en el viaje (pedido de Juan, 21/12/2026):
 * con el viaje abierto el chofer cambia o quita un artículo.
 *
 * El cambio es ABSOLUTO y por artículo: "en esta devolución, este artículo queda
 * así" (item) o "no va más" (null). Reenviarlo es inocuo.
 *
 * Se frena si depósito ya la revisó (hay stock movido) o si ya se descontó en un
 * cobro (la plata cobrada se calculó con ella: primero se anula ese cobro).
 *
 * Si se quita el último artículo, la devolución no se borra: queda rechazada con
 * MOTIVO_QUITADA. Borrarla correría la numeración DEV- (única) de las demás altas.
 */
export const MOTIVO_QUITADA = "Quitada por el chofer durante el viaje"

export class ErrorEditarDevolucion extends Error {
  constructor(message: string, readonly status: number, readonly codigo?: string) {
    super(message)
  }
}

export interface ItemEditado {
  articulo_id: string
  cantidad: number
  precio_venta_original?: number | null
  motivo?: string | null
  condicion?: string | null
}

const COLS = "id, devolucion_id, articulo_id, cantidad, precio_venta_original, motivo, es_vendible, condicion, comprobante_venta_id, fecha_venta_original"

export async function editarDevolucionDelViaje(
  /** Cliente con permiso de escritura; quien llama ya validó que el usuario es del viaje y que está abierto */
  sb: SupabaseClient,
  p: { viajeId: string; devolucionId: string; articuloId: string; item: ItemEditado | null; usuarioId: string; usuarioNombre: string },
): Promise<{ cliente_id: string | null; quitada?: boolean }> {
  const { data: dev, error } = await sb
    .from("devoluciones")
    .select("id, numero_devolucion, estado, viaje_id, cliente_id, pedido_id, observaciones, motivo_rechazo")
    .eq("id", p.devolucionId)
    .maybeSingle()
  if (error) throw error
  if (!dev) {
    if (!p.item) return { cliente_id: null } // ya no está: lo que se pedía
    throw new ErrorEditarDevolucion("Esa devolución ya no existe: cargala de nuevo.", 404)
  }
  if (dev.viaje_id !== p.viajeId) throw new ErrorEditarDevolucion("La devolución no es de este viaje.", 403)
  if (dev.estado === "rechazado" && dev.motivo_rechazo === MOTIVO_QUITADA) {
    if (!p.item) return { cliente_id: dev.cliente_id, quitada: true }
    throw new ErrorEditarDevolucion("Esa devolución ya se había quitado: cargala de nuevo.", 409)
  }
  if (dev.estado !== "pendiente") throw new ErrorEditarDevolucion(`Depósito ya revisó la devolución ${dev.numero_devolucion}: no se puede cambiar desde la app. Avisá a la oficina.`, 409, "DEVOLUCION_REVISADA")
  if (comprobantesAplicados(dev.observaciones).size) throw new ErrorEditarDevolucion(`La devolución ${dev.numero_devolucion} ya se aplicó al facturar de nuevo el pedido: la corrige la oficina.`, 409)

  const [{ data: descuentos, error: e1 }, { data: detalle, error: e2 }] = await Promise.all([
    sb.from("devoluciones_descuentos").select("id").eq("devolucion_id", dev.id).limit(1),
    sb.from("devoluciones_detalle").select(COLS).eq("devolucion_id", dev.id),
  ])
  if (e1 || e2) throw e1 || e2
  if (descuentos?.length) throw new ErrorEditarDevolucion(`La devolución ${dev.numero_devolucion} ya se descontó en un cobro: anulá ese cobro y después corregila.`, 409, "DEVOLUCION_COBRADA")

  const viejos = (detalle || []).filter((d: any) => d.articulo_id === p.articuloId)
  const otros = (detalle || []).filter((d: any) => d.articulo_id !== p.articuloId)

  if (!p.item && !otros.length && viejos.length) {
    await revisarDevolucion(sb, {
      devolucionId: dev.id,
      usuarioId: p.usuarioId,
      usuarioNombre: p.usuarioNombre,
      renglones: viejos.map((d: any) => ({ id: d.id, aceptar: false })),
      motivoGeneral: MOTIVO_QUITADA,
    })
    return { cliente_id: dev.cliente_id, quitada: true }
  }

  // Mismo camino que el alta (comprobante de origen, precio facturado, tope), sin contar esta devolución
  let nuevos: any[] = []
  if (p.item) {
    const renglones = await prepararRenglonesDevolucion(sb, dev.cliente_id, [{ ...p.item, articulo_id: p.articuloId }], { pedidoId: dev.pedido_id, excluirDevolucionId: dev.id })
    const tope = await excedeTopeDevolucion(sb, renglones, { excluirDevolucionId: dev.id })
    if (tope) throw new ErrorEditarDevolucion(tope, 409, CODIGO_TOPE_DEVOLUCION)
    nuevos = renglones.map((r) => ({
      devolucion_id: dev.id,
      articulo_id: r.articulo_id,
      cantidad: Number(r.cantidad),
      precio_venta_original: Number(r.precio_venta_original),
      motivo: r.motivo || "",
      es_vendible: r.condicion === "vendible",
      condicion: r.condicion || "vendible",
      comprobante_venta_id: r.comprobante_venta_id || null,
      fecha_venta_original: viejos[0]?.fecha_venta_original ?? null,
    }))
  }

  // Lo viejo sale antes de que entre lo nuevo: el disparador del tope cuenta lo que esté grabado
  if (viejos.length) {
    const { data: borrados, error: eDel } = await sb.from("devoluciones_detalle").delete().in("id", viejos.map((d: any) => d.id)).select("id")
    if (eDel) throw eDel
    if (borrados?.length !== viejos.length) throw new Error("no se pudieron reemplazar los renglones de la devolución")
  }
  if (nuevos.length) {
    const { error: eIns } = await sb.from("devoluciones_detalle").insert(nuevos)
    if (eIns) {
      if (viejos.length) {
        const { error: eVuelta } = await sb.from("devoluciones_detalle").insert(viejos)
        if (eVuelta) console.error("[chofer] no se pudieron reponer los renglones de la devolución", dev.id, eVuelta.message)
      }
      if (esErrorTopeDevolucion(eIns)) throw new ErrorEditarDevolucion(mensajeErrorTopeDevolucion(eIns), 409, CODIGO_TOPE_DEVOLUCION)
      throw eIns
    }
  }

  const total = redondear([...otros, ...nuevos].reduce((s, d: any) => s + (Number(d.cantidad) || 0) * (Number(d.precio_venta_original) || 0), 0))
  const { error: eTot } = await sb.from("devoluciones").update({ monto_total: total }).eq("id", dev.id).eq("estado", "pendiente")
  if (eTot) throw eTot
  return { cliente_id: dev.cliente_id }
}
