// Pedido EN VIVO (Juan, 15/12/2026): "a medida que vayan levantando el pedido me aparezca;
// si no hay señal que quede en la cola hasta que reciba señal el celular".
//
// El borrador sigue siendo la verdad del equipo (durable, instantáneo). Este módulo decide
// QUÉ falta subir comparando el borrador con lo que el servidor ya tiene. Reglas:
//
//  V1. Un pedido = un local_id, del primer guardado a la confirmación. Las cantidades son
//      absolutas ⇒ repetir un guardado no duplica ni suma.
//  V2. Viaja SOLO lo que cambió (por renglón). Lo que cargó la oficina no se nombra ⇒ no se toca.
//  V3. A lo sumo un guardado que ya salió + uno sin salir: mientras no salió, se reemplaza por
//      el estado más nuevo (Outbox.reemplazar). Cien toques sin señal = un solo envío.
//  V4. La confirmación y el descarte van DETRÁS en la misma fila FIFO, y los guardados que no
//      salieron se retiran antes: un guardado viejo nunca llega después de confirmar.
//  V5. MANDA LA APP (Juan, 15/12/2026: "el responsable del pedido es el usuario de la app").
//      Lo que AGREGA la oficina aparece en el carrito (el vendedor lo puede sacar). Lo que la
//      oficina saca o cambia NO toca el carrito: se avisa y vuelve a subir lo del vendedor.
//  V6. Un carrito vacío NO sube nunca: puede ser un accidente. Borrar el pedido del servidor es
//      solo con "Descartar".
//
// Funciones PURAS: tests en packages/core/test/pedido-en-vivo.test.ts. El servicio que las
// ejecuta (fuera de las pantallas, también al abrir la app) es en-vivo-servicio.ts.

import { uuidv4, type ItemOutbox } from "@gm/core"
import type { OpPedido } from "../datasets"
import type { Borrador, ItemBorrador } from "./borradores"
import { condParaServidor } from "./cond-servidor"

export type CondServidor = NonNullable<OpPedido["cond"]>

/** PEDIDO_*: el servidor no acepta más guardados en vivo de este pedido (lib/pedidos/carrito-vivo.ts) */
export type CodigoAviso = "PEDIDO_ELIMINADO" | "PEDIDO_CERRADO" | "PEDIDO_TOMADO" | "OFICINA" | "ERROR"

/** Lo que el equipo sabe del pedido en el servidor. Vive en el borrador. */
export interface EstadoVivo {
  /** Pedido "en_venta" en el servidor (null = todavía no subió) */
  pedidoId: string | null
  numero: string | null
  /** Cantidad por artículo que el servidor confirmó tener */
  servidor: Record<string, number>
  cond: CondServidor | null
  obs: string
  /** Último estado del borrador que se mandó (o se intentó) */
  firma: string | null
  /** `firma` cuyo envío ya terminó (bien o rechazado): no se vuelve a mandar lo mismo */
  firmaCerrada: string | null
  aviso: { codigo: CodigoAviso; mensaje: string } | null
  /** Artículos que la oficina no ve porque les falta lista, método o precio */
  sinCotizar: string[]
  /** Firma que ya se volvió a mandar tras un cambio de la oficina: se insiste una vez, no en bucle */
  insistida?: string | null
  /** Cambio de la oficina visto en la réplica por el que ya se pidió el pedido (ver novedadDeOficina) */
  vista?: string | null
  /** Salió un guardado y no se sabe si llegó: puede haber un "en_venta" aunque pedidoId sea null */
  incierto?: boolean
  /** Pedido de dos vendedores: `servidor` es solo lo mío; descartar saca solo lo mío */
  compartido?: boolean
}

export const VIVO_VACIO: EstadoVivo = {
  pedidoId: null, numero: null, servidor: {}, cond: null, obs: "", firma: null, firmaCerrada: null, aviso: null, sinCotizar: [],
}

export interface OpVivo {
  local_id: string
  pedido_id: string | null
  cliente_id: string
  cambios: Array<{ articulo_id: string; cantidad: number; detalle_id?: string | null }>
  cond: CondServidor
  cond_cambio: boolean
  observaciones?: string | null
  /** Lo que el servidor tenía de este equipo: en un pedido compartido aplica solo la diferencia */
  cond_base?: CondServidor | null
  obs_base?: string | null
  precios_al: string | null
}

export interface ResultadoVivo {
  pedido_id: string | null
  numero_pedido: string | null
  renglones: Array<{ detalle_id: string; articulo_id: string; cantidad: number; descripcion: string | null; sku: string | null; unidades_por_bulto: number | null; imagen_url: string | null }>
  sin_cotizar?: string[]
  compartido?: boolean
}

export const TIPO_VIVO = "pedido.en_vivo"
export const TIPO_DESCARTAR = "pedido.descartar_vivo"

/**
 * ¿Este borrador se sube en vivo? Los pedidos nuevos (y los "en_venta" retomados) sí. La
 * edición de uno ya confirmado sigue viajando entera al tocar Guardar. La venta a un cliente
 * nuevo espera a que se carguen sus datos: sin cliente no hay a quién cargarle el pedido, y
 * ahí salen el alta y el pedido, en ese orden.
 */
export const esEnVivo = (b: Pick<Borrador, "pedidoId" | "prospecto">) => !b.pedidoId && !b.prospecto

const DETIENEN: ReadonlySet<CodigoAviso> = new Set<CodigoAviso>(["PEDIDO_ELIMINADO", "PEDIDO_CERRADO", "PEDIDO_TOMADO"])
export const detenido = (v: EstadoVivo | null | undefined) => !!v?.aviso && DETIENEN.has(v.aviso.codigo)
/** El pedido del servidor no sirve más: hay que seguir como pedido nuevo o descartar. */
export const pedidoPerdido = (v: EstadoVivo | null | undefined) => v?.aviso?.codigo === "PEDIDO_ELIMINADO" || v?.aviso?.codigo === "PEDIDO_CERRADO"

/** Guardados en vivo de este pedido que todavía no terminaron, en orden. */
export const opsDe = (ops: ItemOutbox[], localId: string) =>
  ops.filter((o) => o.tipo === TIPO_VIVO && o.estado !== "rechazado" && o.estado !== "enviado" && (o.payload as OpVivo).local_id === localId)

// ─── Comparar ────────────────────────────────────────────────────────────────

function sinNulos(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sinNulos)
  if (!v || typeof v !== "object") return v
  const e = Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, sinNulos(x)] as const)
    .filter(([, x]) => x !== null && x !== undefined && x !== "" && !(typeof x === "object" && !Array.isArray(x) && !Object.keys(x as object).length))
    .sort(([a], [b]) => a.localeCompare(b))
  return Object.fromEntries(e)
}
const firmaCond = (c: CondServidor | null | undefined) => JSON.stringify(sinNulos(c ?? {}))
export const mismaCond = (a: CondServidor | null | undefined, b: CondServidor | null | undefined) => firmaCond(a) === firmaCond(b)

/**
 * Condiciones con lo que se SACÓ explícito en null. Ausente para el servidor es "no se toca":
 * si antes se mandaron condiciones por proveedor y ahora no hay, hay que decirle que vuelva a la ficha.
 */
export function condConBajas(actual: CondServidor, anteriores: Array<CondServidor | null | undefined>): CondServidor {
  const out: Record<string, unknown> = { ...actual }
  for (const a of anteriores) for (const [k, v] of Object.entries(a ?? {})) if (v !== null && v !== undefined && !(k in out)) out[k] = null
  return out as CondServidor
}

export const firmaDe = (b: Pick<Borrador, "items" | "cond" | "obs">): string =>
  JSON.stringify([b.items.map((i) => [i.articuloId, i.cantidad]).sort(([x], [y]) => String(x).localeCompare(String(y))), firmaCond(condParaServidor(b.cond)), b.obs.trim()])

/** Cantidades que el servidor va a tener cuando terminen los guardados que ya salieron. */
function esperado(servidor: Record<string, number>, ops: ItemOutbox[]): Map<string, number> {
  const m = new Map(Object.entries(servidor))
  for (const o of ops) for (const c of (o.payload as OpVivo).cambios) if (c.cantidad > 0) m.set(c.articulo_id, c.cantidad); else m.delete(c.articulo_id)
  return m
}

const nuncaSalio = (o: ItemOutbox) => o.estado === "pendiente" && !o.salio && o.intentos === 0

// ─── Qué subir ───────────────────────────────────────────────────────────────

export type PlanVivo =
  | { accion: "nada" }
  /** No hay diferencias con el servidor: solo se anota que este estado ya está arriba */
  | { accion: "al_dia"; cerrar: boolean }
  /** Los cambios se deshicieron antes de salir: el guardado pendiente sobra */
  | { accion: "retirar"; key: string }
  | { accion: "encolar"; payload: OpVivo }
  | { accion: "reemplazar"; key: string; payload: OpVivo }

export function planear(b: Borrador, opsCola: ItemOutbox[], preciosAl: string | null): PlanVivo {
  if (!esEnVivo(b) || detenido(b.vivo)) return { accion: "nada" }
  const v = b.vivo ?? VIVO_VACIO
  const ops = opsDe(opsCola, b.localId)
  if (!b.items.length) return { accion: "nada" } // V6
  const firma = firmaDe(b)
  if (firma === v.firma && (ops.length > 0 || v.firmaCerrada === firma)) return { accion: "nada" }

  // V3: el último guardado, si no salió, se rehace entero contra lo que queda delante
  const ultimo = ops[ops.length - 1]
  const pisar = ultimo && nuncaSalio(ultimo) ? ultimo : null
  const antes = pisar ? ops.slice(0, -1) : ops

  const base = esperado(v.servidor, antes)
  // No se sabe si lo último llegó: va todo el carrito de nuevo (son cantidades finales, repetir no duplica)
  if (v.incierto) for (const id of base.keys()) base.set(id, -1)
  const cambios: OpVivo["cambios"] = []
  for (const i of b.items) if (base.get(i.articuloId) !== i.cantidad) cambios.push({ articulo_id: i.articuloId, cantidad: i.cantidad, ...(i.detalleId ? { detalle_id: i.detalleId } : {}) })
  const enCarrito = new Set(b.items.map((i) => i.articuloId))
  for (const id of base.keys()) if (!enCarrito.has(id)) cambios.push({ articulo_id: id, cantidad: 0 })

  const conds = antes.map((o) => (o.payload as OpVivo).cond)
  const condAntes = conds.length ? conds[conds.length - 1]! : v.cond
  const condAhora = condParaServidor(b.cond)
  // Sin nada arriba todavía, el primer guardado siempre lleva las condiciones
  const condCambio = condAntes === null || !mismaCond(condAhora, condAntes)
  const obs = b.obs.trim()
  const conObs = antes.filter((o) => (o.payload as OpVivo).observaciones !== undefined)
  const obsAntes = conObs.length ? (conObs[conObs.length - 1]!.payload as OpVivo).observaciones || "" : v.obs

  if (!cambios.length && !condCambio && obs === obsAntes) return pisar ? { accion: "retirar", key: pisar.key } : { accion: "al_dia", cerrar: !antes.length }
  const payload: OpVivo = {
    local_id: b.localId, pedido_id: v.pedidoId, cliente_id: b.clienteId, cambios,
    cond: condConBajas(condAhora, [v.cond, ...conds]), cond_cambio: condCambio, cond_base: condAntes,
    ...(obs !== obsAntes ? { observaciones: obs || null, obs_base: obsAntes || null } : {}),
    precios_al: preciosAl,
  }
  return pisar ? { accion: "reemplazar", key: pisar.key, payload } : { accion: "encolar", payload }
}

// ─── Respuesta del servidor ──────────────────────────────────────────────────

/** Un guardado se aplicó: actualiza lo que el servidor tiene y suma lo que cargó la oficina (V5). */
export function conRespuesta(b: Borrador, op: OpVivo, r: ResultadoVivo, quedanOps: boolean): Borrador {
  const v = b.vivo ?? VIVO_VACIO
  const pensado = new Map(Object.entries(v.servidor))
  for (const c of op.cambios) if (c.cantidad > 0) pensado.set(c.articulo_id, c.cantidad); else pensado.delete(c.articulo_id)
  const real = new Map<string, ResultadoVivo["renglones"][number]>()
  for (const x of r.renglones) if (!real.has(x.articulo_id)) real.set(x.articulo_id, x)
  const afuera = new Set(r.sin_cotizar ?? [])

  let items = b.items
  const agrego: string[] = []
  const toco: string[] = []
  for (const id of new Set([...pensado.keys(), ...real.keys()])) {
    const hay = real.get(id)?.cantidad ?? 0
    if (hay === (pensado.get(id) ?? 0) || (hay === 0 && afuera.has(id))) continue
    const tengo = items.find((i) => i.articuloId === id)
    // V5: lo nuevo entra al carrito; si el vendedor ya lo había cargado o sacado, vale lo suyo
    if (!tengo) {
      if (pensado.has(id)) continue
      const x = real.get(id)!
      items = [...items, itemDeRenglon(x)]
      agrego.push(`${x.descripcion || "un artículo"} (${x.cantidad})`)
    } else if (tengo.cantidad !== hay) toco.push(hay ? `cambió ${tengo.art.descripcion} a ${hay}: en tu carrito sigue en ${tengo.cantidad}` : `sacó ${tengo.art.descripcion}: en tu carrito sigue`)
  }
  items = items.map((i) => { const d = real.get(i.articuloId)?.detalle_id; return d && d !== i.detalleId ? { ...i, detalleId: d } : i })

  const pedidoId = r.pedido_id ?? v.pedidoId
  const novedades = [...(agrego.length ? [`agregó ${agrego.join(", ")}: ya está en el carrito, sacalo si no va`] : []), ...toco]
  const aviso = novedades.length
    ? { codigo: "OFICINA" as const, mensaje: `La oficina ${novedades.join(". También ")}.` }
    : v.aviso?.codigo === "ERROR" ? null : v.aviso
  // Lo que la oficina sacó o cambió vuelve a subir como lo tiene el vendedor (una vez por estado)
  const insistir = toco.length > 0 && v.insistida !== v.firma
  const nuevo: Borrador = {
    ...b, items, numeroPedido: r.numero_pedido ?? b.numeroPedido,
    vivo: {
      ...v, incierto: false, compartido: !!r.compartido, pedidoId, numero: r.numero_pedido ?? v.numero,
      servidor: Object.fromEntries([...real].map(([id, x]) => [id, x.cantidad])),
      // Sin pedido creado (todo sin cotizar) el servidor no guardó condiciones ni observaciones
      cond: pedidoId ? op.cond : null,
      obs: pedidoId ? (op.observaciones !== undefined ? op.observaciones || "" : v.obs) : "",
      firmaCerrada: quedanOps ? v.firmaCerrada : insistir ? null : v.firma, aviso, sinCotizar: [...afuera],
      insistida: insistir ? v.firma : v.insistida ?? null,
    },
  }
  // Si lo único distinto es lo que trajo la oficina, el borrador ya está al día
  if (agrego.length && !toco.length && !quedanOps && firmaDe(b) === v.firma) nuevo.vivo = { ...nuevo.vivo!, firma: firmaDe(nuevo), firmaCerrada: firmaDe(nuevo) }
  return nuevo
}

const itemDeRenglon = (x: ResultadoVivo["renglones"][number]): ItemBorrador => ({
  articuloId: x.articulo_id, cantidad: x.cantidad, detalleId: x.detalle_id,
  art: { descripcion: x.descripcion || "Artículo", sku: x.sku, unidades_por_bulto: x.unidades_por_bulto, imagen_url: x.imagen_url },
})

/**
 * ¿La oficina tocó el pedido mientras el equipo no mandaba nada? La réplica de "Mis pedidos"
 * avisa; el dato bueno se pide con un guardado sin cambios (la réplica puede venir atrasada, así
 * que nunca se usa para tocar el carrito). Devuelve la firma de lo visto, o null.
 */
export function novedadDeOficina(b: Borrador, opsCola: ItemOutbox[], enReplica: Array<{ articulo_id: string; cantidad: number }> | null): string | null {
  const v = b.vivo
  if (!enReplica || !v?.pedidoId || !b.items.length || !esEnVivo(b) || detenido(v) || opsDe(opsCola, b.localId).length || v.firmaCerrada !== firmaDe(b)) return null
  const hay = new Map(enReplica.map((r) => [r.articulo_id, r.cantidad]))
  const igual = hay.size === Object.keys(v.servidor).length && [...hay].every(([id, c]) => v.servidor[id] === c)
  if (igual) return null
  const firma = JSON.stringify([...hay].sort(([x], [y]) => x.localeCompare(y)))
  return firma === v.vista ? null : firma
}

/** Guardado sin cambios: solo trae cómo está el pedido en el servidor. */
export const pedirEstado = (b: Borrador, preciosAl: string | null): OpVivo =>
  ({ local_id: b.localId, pedido_id: b.vivo!.pedidoId, cliente_id: b.clienteId, cambios: [], cond: b.vivo!.cond ?? condParaServidor(b.cond), cond_cambio: false, precios_al: preciosAl })

/** Lo que manda el servidor al rechazar algo de un pedido compartido. */
export interface DatosRechazo { compartido?: boolean; pedido_id?: string; numero_pedido?: string | null; renglones?: Array<{ articulo_id: string; cantidad: number }> }

/** Un guardado fue rechazado. El carrito no se toca nunca; si el pedido ya no está en venta, se deja de subir. */
export function conRechazo(b: Borrador, codigo: string | undefined, mensaje: string, datos?: DatosRechazo | null): Borrador {
  const v = b.vivo ?? VIVO_VACIO
  const c = DETIENEN.has(codigo as CodigoAviso) ? (codigo as CodigoAviso) : "ERROR"
  // Compartido: se puede enterar recién acá de que el otro ya tenía un pedido
  const sabe = datos?.compartido && datos.pedido_id
    ? { compartido: true, pedidoId: datos.pedido_id, numero: datos.numero_pedido ?? v.numero, servidor: Object.fromEntries((datos.renglones ?? []).map((r) => [r.articulo_id, r.cantidad])) }
    : {}
  return { ...b, ...("numero" in sabe ? { numeroPedido: sabe.numero ?? b.numeroPedido } : {}), vivo: { ...v, ...sabe, firmaCerrada: v.firma, aviso: { codigo: c, mensaje } } }
}

/**
 * El pedido compartido cambió del lado del otro: si ya lo confirmó se avisa, y las condiciones y
 * la observación que este vendedor NO tocó se ponen como están en el pedido (mismos precios los
 * dos). null = nada que cambiar.
 */
export function conCompartido(b: Borrador, ped: { estado: string; numero_pedido: string | null; confirmo: string | null; cond: Pick<Borrador["cond"], "metodo" | "lista" | "bonif" | "segs">; obs: string }, quedanOps: boolean): Borrador | null {
  const v = b.vivo
  if (!v?.pedidoId || !esEnVivo(b) || detenido(v)) return null
  if (ped.estado !== "en_venta") {
    if (!ped.confirmo) return null
    return conRechazo(b, "PEDIDO_TOMADO", `${ped.confirmo} ya confirmó el pedido${ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""}. Tocá Confirmar vos también: lo que te falte subir se suma.`)
  }
  if (quedanOps) return null
  let cond = b.cond
  if (v.cond && mismaCond(condParaServidor(b.cond), v.cond)) {
    const { segs: _s, ...resto } = b.cond
    const del = { ...resto, ...ped.cond }
    if (!mismaCond(condParaServidor(del), v.cond)) cond = del
  }
  const obs = b.obs.trim() === v.obs ? ped.obs : b.obs
  if (cond === b.cond && obs.trim() === b.obs.trim()) return null
  const n = { ...b, cond, obs }
  // Sigue "subido" si lo estaba: esto ya es lo que tiene el servidor
  const estabaAlDia = v.firmaCerrada === firmaDe(b)
  return { ...n, vivo: { ...v, cond: condParaServidor(cond), obs: obs.trim(), ...(estabaAlDia ? { firma: firmaDe(n), firmaCerrada: firmaDe(n) } : {}) } }
}

/**
 * El servidor todavía no conoce esta operación (app nueva contra un ERP sin actualizar). No es un
 * problema del pedido: el carrito sigue como pendiente y se vuelve a intentar más tarde.
 */
export const servidorSinActualizar = (o: Pick<ItemOutbox, "estado" | "error">) => o.estado === "rechazado" && /^Operación desconocida/i.test(o.error || "")
export const sinSubir = (b: Borrador): Borrador => ({ ...b, vivo: { ...(b.vivo ?? VIVO_VACIO), firma: null, firmaCerrada: null } })

/**
 * El pedido del servidor se eliminó o se cerró: lo cargado sigue como un pedido NUEVO. Si era
 * compartido y se cerró, lo mío que ya estaba adentro sigue ahí (lo confirmó el otro): va solo lo que falta.
 */
export const comoPedidoNuevo = (b: Borrador): Borrador => {
  const adentro = b.vivo?.compartido && b.vivo.aviso?.codigo === "PEDIDO_CERRADO" ? b.vivo.servidor : {}
  return {
    ...b, localId: uuidv4(), numeroPedido: null, vivo: null,
    items: b.items.map((i) => ({ ...i, detalleId: null, cantidad: i.cantidad - (adentro[i.articuloId] ?? 0) })).filter((i) => i.cantidad > 0),
  }
}

// ─── Confirmar ───────────────────────────────────────────────────────────────

/** Foto de lo que el servidor tenía al confirmar: si se vuelve a editar sin que haya salido, se retoma desde acá. */
export type FotoVivo = Pick<EstadoVivo, "pedidoId" | "numero" | "servidor" | "cond" | "obs" | "incierto" | "compartido">

/**
 * Completa la confirmación de un pedido que se fue subiendo. El servidor lo deja igual al carrito
 * (V5). `salieron` = los guardados que ya salieron y no contestaron; `quitados` = lo que el
 * vendedor conocía y no va (lo demás que haya allá es novedad de la oficina y se le cuenta).
 */
export function conCierre(payload: OpPedido, b: Borrador, salieron: ItemOutbox[]): OpPedido {
  const v = b.vivo ?? VIVO_VACIO
  const inciertos = new Set(salieron.flatMap((o) => (o.payload as OpVivo).cambios.map((c) => c.articulo_id)))
  const enCarrito = new Set(b.items.map((i) => i.articuloId))
  const conds = salieron.map((o) => (o.payload as OpVivo).cond)
  const cond = condParaServidor(b.cond)
  const foto: FotoVivo = {
    pedidoId: v.pedidoId, numero: v.numero, servidor: Object.fromEntries(esperado(v.servidor, salieron)),
    cond: conds.length ? conds[conds.length - 1]! : v.cond, obs: v.obs,
    ...(salieron.length || v.incierto ? { incierto: true } : {}),
    ...(v.compartido ? { compartido: true } : {}),
  }
  const obsSalida = salieron.map((o) => (o.payload as OpVivo).observaciones).filter((o) => o !== undefined)
  return {
    ...payload,
    en_vivo: true,
    pedido_vivo_id: v.pedidoId,
    cond: condConBajas(cond, [v.cond, ...conds]),
    quitados: [...new Set([...Object.keys(v.servidor), ...inciertos])].filter((id) => !enCarrito.has(id)),
    sin_cambios: {
      cond: !!v.pedidoId && !salieron.some((o) => (o.payload as OpVivo).cond_cambio) && mismaCond(cond, v.cond),
      obs: !!v.pedidoId && !salieron.some((o) => (o.payload as OpVivo).observaciones !== undefined) && b.obs.trim() === v.obs,
    },
    cond_base: foto.cond,
    obs_base: (obsSalida.length ? obsSalida[obsSalida.length - 1] : v.obs) || null,
    equipo: foto,
  }
}

/**
 * ¿Hay algo en el servidor para borrar si se descarta? Lo que ya tomó la oficina no es del
 * vendedor; en un pedido compartido que confirmó el otro, lo mío se saca igual.
 */
export const hayQueBorrar = (v: FotoVivo | EstadoVivo | null | undefined, salieron: ItemOutbox[]) =>
  !(v && "aviso" in v && detenido(v) && !(v.compartido && v.aviso?.codigo === "PEDIDO_TOMADO")) && (!!v?.pedidoId || !!v?.incierto || salieron.length > 0)

// ─── Lo que ve el vendedor ───────────────────────────────────────────────────

export type SituacionVivo = "no_aplica" | "cliente_nuevo" | "vacio" | "subido" | "pendiente" | "sin_cotizar" | "aviso"

export function situacion(b: Borrador | null, opsCola: ItemOutbox[]): SituacionVivo {
  if (!b || b.pedidoId) return "no_aplica"
  if (b.prospecto) return b.items.length ? "cliente_nuevo" : "vacio"
  if (detenido(b.vivo) || b.vivo?.aviso?.codigo === "ERROR") return "aviso"
  if (!b.items.length) return "vacio"
  const v = b.vivo
  if (!v || opsDe(opsCola, b.localId).length || firmaDe(b) !== v.firma || v.firmaCerrada !== v.firma) return "pendiente"
  return v.sinCotizar.length ? "sin_cotizar" : "subido"
}
