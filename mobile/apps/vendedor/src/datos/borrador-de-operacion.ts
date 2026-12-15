// Pedido confirmado que está en la cola → carrito. Nada se pierde en el camino: artículos,
// cantidades, condiciones, observación y viaje.

import type { OpPedido } from "../datasets"
import { nuevoBorrador, type Borrador } from "./borradores"
import { condDesdePayload } from "./cond-servidor"
import { VIVO_VACIO } from "./en-vivo"

export function borradorDeOperacion(p: OpPedido): Borrador {
  const cond = condDesdePayload(p.cond)
  const edicion = !!p.pedido_id
  return nuevoBorrador(p.cliente_id, p.vista.cliente_nombre, {
    localId: p.local_id,
    items: p.items.map((i) => ({
      articuloId: i.articulo_id, cantidad: i.cantidad, detalleId: i.detalle_id ?? null,
      ...(edicion && i.precio_fijo ? { precioFijo: { precio: i.precio, precioNeto: i.precio_neto ?? i.precio } } : {}),
      art: { descripcion: i.descripcion || "Artículo", sku: i.sku ?? null, unidades_por_bulto: i.unidades_por_bulto ?? null, imagen_url: i.imagen_url ?? null },
    })),
    cond,
    obs: p.observaciones || "",
    ...(edicion ? { pedidoId: p.pedido_id!, numeroPedido: p.vista.numero_pedido ?? null, estadoPedido: p.vista.estado ?? null, condOriginal: p.vista.estado === "en_venta" ? null : cond } : {}),
    ...(p.viaje_id ? { viaje: p.vista.viaje ?? { id: p.viaje_id, nombre: "del calendario", fecha: "" } } : {}),
    // Lo que ya había subido en vivo: se sigue sobre el mismo pedido
    ...(p.equipo ? { numeroPedido: p.equipo.numero, vivo: { ...VIVO_VACIO, ...p.equipo } } : {}),
  })
}
