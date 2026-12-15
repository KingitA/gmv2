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

import { parteDe, partesDe, type Partes } from "./vendedores-renglon"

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
  /** Cliente con dos vendedores: el otro, si ya confirmó este pedido */
  confirmo?: string | null,
): { codigo: CodigoVivo; mensaje: string } | null {
  if (!ped) return null
  const n = ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""
  if (ped.eliminado_at || ped.estado === "eliminado")
    return { codigo: "PEDIDO_ELIMINADO", mensaje: `La oficina eliminó el pedido${n} mientras lo cargabas. Lo que tenés en el equipo no se perdió.` }
  if (ped.estado === "en_venta") return null
  if (esEditable(ped.estado) && confirmo)
    return { codigo: "PEDIDO_TOMADO", mensaje: `${confirmo} ya confirmó el pedido${n}. Lo que te falte subir se suma al tocar Confirmar.` }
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

// ─── Dos vendedores en un mismo pedido (docs/DOS-VENDEDORES.md) ──────────────
// Cada equipo ve y manda SOLO la parte de su vendedor: todo lo de arriba trabaja con esas
// cantidades, así que confirmar, editar o sacar nunca toca lo del otro.

export interface Soy {
  yo: string
  /** Vendedor del pedido: los renglones sin partes (los que carga la oficina) son suyos */
  principal: string | null
}

/** Quién es este usuario en un cliente o pedido COMPARTIDO. null = lo tiene un solo vendedor. */
export function quienSoy(misVendedores: readonly string[], de: { vendedor_id?: string | null; vendedor2_id?: string | null } | null | undefined): Soy | null {
  if (!de?.vendedor2_id) return null
  const yo = misVendedores.find((v) => v === de.vendedor_id || v === de.vendedor2_id) ?? de.vendedor_id
  return yo ? { yo, principal: de.vendedor_id ?? null } : null
}

/** Los renglones con MI cantidad (0 = es solo del otro). Primero los que tienen mercadería: ahí se suma lo mío. */
export function conMiParte<T extends { cantidad: number; vendedores?: Partes | null; es_bonificado?: boolean | null }>(filas: T[], soy: Soy | null): T[] {
  if (!soy) return filas
  return [...filas].sort((a, b) => Number(Number(b.cantidad) > 0) - Number(Number(a.cantidad) > 0))
    .map((d) => (d.es_bonificado ? d : { ...d, cantidad: parteDe(d, [soy.yo], soy.principal) }))
}

/** ¿Queda algo del otro vendedor o de la oficina si saco lo mío? (sin partes = lo cargó la oficina) */
export function quedaDeOtros(filas: Array<{ cantidad: number; vendedores?: Partes | null; es_bonificado?: boolean | null }>, soy: Soy): boolean {
  return filas.some((d) => !d.es_bonificado && Number(d.cantidad) > 0 && (!d.vendedores || Object.entries(d.vendedores).some(([id, n]) => id !== soy.yo && Number(n) > 0)))
}

const vacioANull = (v: unknown): unknown => {
  if (v === undefined || v === null || v === "") return null
  if (Array.isArray(v)) return v.map(vacioANull)
  if (typeof v !== "object") return v
  const e = Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, vacioANull(x)] as const).filter(([, x]) => x !== null).sort(([a], [b]) => a.localeCompare(b))
  return e.length ? Object.fromEntries(e) : null
}
const distinto = (a: unknown, b: unknown) => JSON.stringify(vacioANull(a)) !== JSON.stringify(vacioANull(b))

/**
 * SOLO las condiciones que este vendedor cambió respecto de lo que conocía (`base`): las demás
 * pueden ser del otro y no se tocan. Sin base (app 0.4.22, o recién se suma): lo que eligió, nunca lo vacío.
 */
export function condTocada<T extends object>(cond: T | null | undefined, base: object | null | undefined): Partial<T> {
  const b = (base ?? {}) as Record<string, any>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(cond ?? {}) as Array<[string, any]>) {
    if (k === "bonif_pedido") {
      const tipos = new Set([...Object.keys(v ?? {}), ...Object.keys(b[k] ?? {})])
      const t = [...tipos].filter((x) => distinto(v?.[x], b[k]?.[x])).map((x) => [x, v?.[x] ?? null] as const)
      if (t.length) out[k] = Object.fromEntries(t)
    } else if (distinto(v, b[k])) out[k] = v
  }
  return out as Partial<T>
}

/** Observación del pedido cuando escriben los dos: cada uno cambia la suya y la del otro queda. */
export function fusionarObs(actual: string | null | undefined, mia: string | null | undefined, base: string | null | undefined): string {
  const a = (actual ?? "").trim(), m = (mia ?? "").trim(), b = (base ?? "").trim()
  if (m === b || a === m) return a
  if (!a || a === b) return m
  // Lo que había escrito antes está adentro: se cambia esa parte
  if (b && a.includes(b)) return a.replace(b, () => m).replace(/^ · | · $/g, "").replace(" ·  · ", " · ").trim()
  return !m || a.split(" · ").includes(m) ? a : `${a} · ${m}`
}

export interface CandidatoCompartido {
  id: string
  estado: string
  vendedor_id: string | null
  movil_local_id: string | null
  observaciones?: string | null
}
export interface EquipoDelPedido { movil_local_id: string; pedido_id: string; vendedor_id: string; confirmado_at: string | null }

/**
 * ¿A este pedido abierto se suma lo que carga `yo`? Los que levantan los vendedores y que él
 * todavía no confirmó. Los que armó la oficina (mail, Excel) no: ese es otro pedido.
 */
export function seSuma(p: CandidatoCompartido, equipos: EquipoDelPedido[], yo: string, esEditable: (e: string) => boolean, descartado: (p: CandidatoCompartido) => boolean): boolean {
  if (!esEditable(p.estado) || descartado(p)) return false
  const suyos = equipos.filter((x) => x.pedido_id === p.id)
  if (suyos.some((x) => x.vendedor_id === yo && x.confirmado_at)) return false
  if (p.estado === "en_venta" || suyos.length) return true
  // De antes de compartir el cliente: lo tomó (y confirmó) el vendedor del pedido
  return !!p.movil_local_id && p.vendedor_id !== yo
}

/** Con qué id conoce este pedido el teléfono de `yo`. */
export function miLocalId(p: Pick<CandidatoCompartido, "id" | "vendedor_id" | "movil_local_id">, equipos: EquipoDelPedido[], yo: string): string | null {
  const suyos = equipos.filter((x) => x.pedido_id === p.id)
  const mio = suyos.filter((x) => x.vendedor_id === yo).sort((a, b) => Number(!!a.confirmado_at) - Number(!!b.confirmado_at))[0]
  if (mio) return mio.movil_local_id
  return p.vendedor_id === yo && !suyos.some((x) => x.movil_local_id === p.movil_local_id) ? p.movil_local_id : null
}

/**
 * El pedido compartido como lo tiene que ver el equipo de `yo`: `pedidos_detalle` trae SOLO lo
 * suyo (es lo que se edita; así la 0.4.22 tampoco puede mandar lo del otro) y lo de los demás va aparte.
 */
export function vistaCompartida(pedido: Record<string, any>, soy: Soy, equipos: EquipoDelPedido[], extra: { seSuma: boolean }) {
  const nombres = new Map<string, string>(((pedido.vendedores ?? []) as Array<{ id: string; nombre: string }>).map((v) => [v.id, v.nombre]))
  const nombre = (id: string) => nombres.get(id) ?? "el otro vendedor"
  const mio: any[] = []
  const otros: any[] = []
  for (const d of (pedido.pedidos_detalle ?? []) as any[]) {
    if (d.es_bonificado) { mio.push(d); continue }
    for (const [id, n] of Object.entries(partesDe(d, soy.principal))) {
      const parte = { ...d, cantidad: n, subtotal: Math.round((Number(d.precio_final) || 0) * n * 100) / 100 }
      if (id === soy.yo) mio.push(parte)
      else otros.push({ detalle_id: d.id, articulo_id: d.articulo_id, cantidad: n, vendedor: nombre(id), precio_final: Number(d.precio_final) || 0, descripcion: d.articulos?.descripcion ?? null, sku: d.articulos?.sku ?? null, imagen_url: d.articulos?.imagen_url ?? null })
    }
  }
  const confirmados = equipos.filter((x) => x.pedido_id === pedido.id && x.confirmado_at)
  return {
    ...pedido,
    movil_local_id: miLocalId(pedido as CandidatoCompartido, equipos, soy.yo),
    pedidos_detalle: mio,
    compartido: {
      con: [pedido.vendedor_id, pedido.vendedor2_id].filter((v) => v && v !== soy.yo).map(nombre).join(", "),
      otros,
      /** El otro ya lo confirmó (nombre) */
      confirmo: confirmados.filter((x) => x.vendedor_id !== soy.yo).map((x) => nombre(x.vendedor_id))[0] ?? null,
      yo_confirme: confirmados.some((x) => x.vendedor_id === soy.yo),
      se_suma: extra.seSuma,
    },
  }
}
