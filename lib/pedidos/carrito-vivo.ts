// Pedido EN VIVO de la app del vendedor (Juan, 15/12/2026): "a medida que vayan levantando
// el pedido me aparezca; si no hay señal que quede en la cola hasta que reciba señal".
//
// El pedido sube "en_venta" con el primer artículo y después viaja SOLO LO QUE CAMBIÓ, por
// renglón y con la cantidad absoluta (0 = lo sacó).
//
// MANDA LA APP (Juan, 15/12/2026: "el responsable del pedido es el usuario de la app"):
//  - Mientras se carga, lo que agrega la oficina no se toca: baja al carrito, el vendedor lo ve
//    y, si no va, lo saca él.
//  - Al CONFIRMAR, el pedido queda igual al carrito (`completo`): lo que haya de más se saca y
//    se le informa al vendedor. Lo que la oficina cambió o sacó vuelve a como lo tiene él.
// Módulo PURO: lo usan el handler del outbox y los tests.

export interface CambioRenglon {
  articulo_id: string
  /** Cantidad final del renglón. 0 = el vendedor lo sacó */
  cantidad: number
  detalle_id?: string | null
}

export interface RenglonServidor {
  id: string
  articulo_id: string
  cantidad: number
  es_bonificado?: boolean | null
}

export interface PasosFusion {
  eliminar: string[]
  actualizar: Array<{ id: string; cantidad: number }>
  agregar: Array<{ articulo_id: string; cantidad: number }>
}

/**
 * Qué hacer en el pedido con los cambios del equipo. Los renglones que el equipo no nombra
 * no se tocan, salvo con `completo`: ahí `cambios` es el pedido entero y lo demás se saca.
 * Idempotente: aplicado dos veces no cambia nada la segunda. Un renglón en 0 ya está sacado
 * (espera que el depósito lo devuelva al estante): solo cuenta si se vuelve a pedir.
 */
export function fusionarRenglones(actuales: RenglonServidor[], cambios: CambioRenglon[], opts: { completo?: boolean } = {}): PasosFusion {
  const pasos: PasosFusion = { eliminar: [], actualizar: [], agregar: [] }
  const libres = actuales.filter((d) => !d.es_bonificado)
  const tomar = (pred: (d: RenglonServidor) => boolean) => {
    const k = libres.findIndex(pred)
    return k >= 0 ? libres.splice(k, 1)[0]! : null
  }
  for (const c of cambios) {
    const cantidad = Number(c.cantidad)
    const fila = (c.detalle_id ? tomar((d) => d.id === c.detalle_id && d.articulo_id === c.articulo_id) : null)
      ?? tomar((d) => d.articulo_id === c.articulo_id && Number(d.cantidad) > 0) ?? tomar((d) => d.articulo_id === c.articulo_id)
    if (!(cantidad > 0)) {
      if (fila && Number(fila.cantidad) > 0) pasos.eliminar.push(fila.id)
    } else if (!fila) {
      // Que falte (la oficina lo sacó, o un guardado no entró) nunca pierde lo que el vendedor tiene en el carrito
      pasos.agregar.push({ articulo_id: c.articulo_id, cantidad })
    } else if (Number(fila.cantidad) !== cantidad) {
      pasos.actualizar.push({ id: fila.id, cantidad })
    }
  }
  if (opts.completo) for (const d of libres) if (Number(d.cantidad) > 0) pasos.eliminar.push(d.id)
  return pasos
}

/** ¿El pedido del servidor tiene EXACTAMENTE estos renglones? (mismos artículos, mismas cantidades) */
export function mismosRenglones(a: Array<{ articulo_id: string; cantidad: number }>, b: Array<{ articulo_id: string; cantidad: number }>): boolean {
  const suma = (l: typeof a) => {
    const m = new Map<string, number>()
    for (const x of l) if (Number(x.cantidad) > 0) m.set(x.articulo_id, (m.get(x.articulo_id) ?? 0) + Number(x.cantidad))
    return m
  }
  const x = suma(a), y = suma(b)
  return x.size === y.size && [...x].every(([id, n]) => Math.abs(n - (y.get(id) ?? -1)) < 0.01) // la base redondea a 2 decimales
}

/** Motivos por los que un guardado en vivo no se puede aplicar nunca más a ese pedido. */
export type CodigoVivo = "PEDIDO_ELIMINADO" | "PEDIDO_CERRADO" | "PEDIDO_TOMADO"

/**
 * ¿Se puede guardar en vivo sobre este pedido? SOLO mientras está "en_venta": un guardado
 * que llegue tarde (o después de que la oficina lo pasó a otro estado) no lo toca.
 */
export function frenoGuardadoVivo(
  ped: { estado: string; eliminado_at?: string | null; numero_pedido?: string | null } | null,
  esEditable: (estado: string) => boolean,
  etiqueta: (estado: string) => string,
): { codigo: CodigoVivo; mensaje: string } | null {
  if (!ped) return null
  const n = ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""
  if (ped.eliminado_at || ped.estado === "eliminado")
    return { codigo: "PEDIDO_ELIMINADO", mensaje: `La oficina eliminó el pedido${n} mientras lo cargabas. Lo que tenés en el equipo no se perdió.` }
  if (ped.estado === "en_venta") return null
  if (esEditable(ped.estado))
    return { codigo: "PEDIDO_TOMADO", mensaje: `La oficina ya pasó el pedido${n} a "${etiqueta(ped.estado)}". Lo que cargues ahora les llega recién al tocar Confirmar.` }
  return { codigo: "PEDIDO_CERRADO", mensaje: `El pedido${n} ya está "${etiqueta(ped.estado)}" y no se puede modificar. Lo que tenés en el equipo no se perdió.` }
}

// ─── Condiciones del pedido en vivo ──────────────────────────────────────────

const TIPOS = ["general", "viajante", "mercaderia", "contado"] as const

/**
 * En vivo las condiciones viajan COMPLETAS cada vez que cambian: un tipo de descuento que no
 * viene es uno que el vendedor sacó. `aplicarCondicionesPedidoVendedor` mezcla por tipo (deja
 * lo que no viene, por las APK viejas): acá se le manda cada tipo explícito.
 */
export function bonifCompleta(b: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const t of TIPOS) out[t] = b?.[t] ?? null
  out.contado_todo = typeof b?.contado_todo === "boolean" ? b.contado_todo : null
  return out
}

const COLS_COND = ["lista_precio_id", "metodo_facturacion", "dto_general_pct", "dto_viajante_pct", "dto_mercaderia_pct", "contado"] as const
const valorCond = (k: string, v: unknown) => (v === "" || v === undefined || v === null ? null : k.endsWith("_pct") ? Number(v) : v)

/** ¿Las condiciones por proveedor/marca guardadas son las mismas que las pedidas? (orden indistinto) */
export function mismasCondiciones(clave: "proveedor_id" | "marca_id", a: Array<Record<string, any>>, b: Array<Record<string, any>>): boolean {
  const firma = (l: Array<Record<string, any>>) =>
    l.filter((c) => c?.[clave]).map((c) => JSON.stringify([c[clave], ...COLS_COND.map((k) => valorCond(k, c[k]))])).sort().join("|")
  return firma(a) === firma(b)
}

/** Artículos a regalar: qué renglones bonificados sobran y cuáles faltan (por cupo). */
export function fusionarRegalos(
  actuales: Array<{ id: string; articulo_id: string; bonif_merc_origen: string | null }>,
  elegidos: Array<{ origen: string; articulo_ids: string[] }>,
  cupos: ReadonlySet<string>,
): { eliminar: string[]; agregar: Array<{ origen: string; articulo_id: string }> } {
  const clave = (origen: string, articulo: string) => `${origen}|${articulo}`
  const quiere = new Map(elegidos.flatMap((e) => e.articulo_ids.map((a) => [clave(e.origen, a), { origen: e.origen, articulo_id: a }] as const)))
  // Los regalos sin cupo (puestos a mano por la oficina) no son del equipo
  const conCupo = actuales.filter((r) => !!r.bonif_merc_origen)
  const tiene = new Set(conCupo.map((r) => clave(r.bonif_merc_origen!, r.articulo_id)))
  return {
    eliminar: conCupo.filter((r) => !quiere.has(clave(r.bonif_merc_origen!, r.articulo_id))).map((r) => r.id),
    agregar: [...quiere].filter(([k, x]) => !tiene.has(k) && cupos.has(x.origen)).map(([, x]) => x),
  }
}
