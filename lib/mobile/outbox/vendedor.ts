// Mutaciones de la app Vendedor (outbox). Ver MOBILE.md → "Vendedor" y §6.
//
// Cada handler ejecuta la MISMA lógica que la web:
//  - pedidos: las server actions de lib/actions/pedidos.ts, dentro del contexto de
//    captura (precios vigentes cuando el vendedor los vio: lib/mobile/contexto-captura.ts);
//  - clientes, cobros, devoluciones, viajes: el route handler de la web, invocado en
//    proceso con la sesión (bearer) del request original. Cero duplicación de reglas.
// Y devuelve `replica`: las filas ya actualizadas de los datasets afectados.
//
// Errores: respuesta 4xx de la web / regla de negocio ⇒ RechazoNegocio (definitivo, el
// vendedor lo ve). Cualquier otra cosa (5xx, red, base) ⇒ transitorio, se reintenta.

import { POST as clientesPOST } from "@/app/api/vendedor/clientes/route"
import { errorCuit } from "@/lib/formato"
import { PATCH as clientePATCH } from "@/app/api/vendedor/cliente/[id]/route"
import { PUT as bonificacionesPUT } from "@/app/api/vendedor/cliente/[id]/bonificaciones/route"
import { PATCH as viajePATCH } from "@/app/api/vendedor/viajes/[id]/route"
import { POST as cobroPOST } from "@/app/api/viajante/cobro/route"
import { DELETE as cobroDELETE } from "@/app/api/viajante/cobro/[id]/route"
import { POST as devolucionPOST } from "@/app/api/viajante/devolucion/route"
import {
  actualizarCantidadItem,
  agregarItemBonificado,
  agregarItemPedido,
  aplicarCondicionesPedidoVendedor,
  confirmarPedidoVendedor,
  createPedido,
  eliminarItemPedido,
  guardarCondicionesPedido,
  softDeletePedido,
} from "@/lib/actions/pedidos"
import { ESTADO_LABEL, ESTADOS_EDITABLES, esPedidoEditable, estadoInicialPedidoVendedor, motivoBloqueo } from "@/lib/pedidos/estados"
import {
  bonifCompleta, condTocada, conMiParte, frenoGuardadoVivo, fusionarObs, fusionarRegalos, fusionarRenglones, mismasCondiciones, mismosRenglones, quedaDeOtros, quienSoy, seSuma,
  type CambioRenglon, type CandidatoCompartido, type EquipoDelPedido, type RenglonServidor, type Soy,
} from "@/lib/pedidos/carrito-vivo"
import { eliminarSiDescartado, esDescartadoPorVendedor, MARCA_DESCARTADO, preparacionEmpezada } from "@/lib/deposito/en-venta"
import { leerFichaComercial } from "@/lib/pedidos/condiciones-pedido"
import { esErrorReglaPedido, MSG_SIN_LISTA } from "@/lib/pedidos/errores"
import { limpiarCentinela, type CondicionMarca, type CondicionProveedor } from "@/lib/pricing/resolver"
import { faltaListaMetodo, mensajeFaltaListaMetodo, prepararMotorCliente } from "@/lib/pricing/motor"
import { esApkVendedorVieja, compatOverridesApkVieja, SEGS_COMPAT } from "@/lib/vendedor/compat-apk"
import { listasPermitidasDe } from "@/lib/vendedor/session"
import type { BonifPedido } from "@/lib/pricing/segmento"
import { vigenciaDelPedido } from "@/lib/vendedor/vigencia-precios"
import type { FilaReplica } from "../contrato"
import { capturaActual, conCaptura, type CapturaPedido } from "../contexto-captura"
import { insumosAFecha, verificarPreciosCapturados } from "../precios-integridad"
import { cargarClientesVendedor, cargarCuentaCliente, cargarPedidosVendedor, cargarViajeVendedor, filasBilleteraCaja, vendedorIdsDe } from "../sync/vendedor"
import { esUuid } from "../uuid"
import { fechaISO } from "@/lib/formato"
import { subirFotosPendientes } from "@/lib/cobranzas/fotos"
import { ErrorRetiro, registrarRetiro } from "@/lib/cuenta-corriente/retiro"
import { asignarPedidoAlViaje } from "@/lib/vendedor/viajes-reparto"
import { llamarRuta } from "./rutas"
import { RechazoNegocio, type CtxOutbox, type HandlerDef } from "./tipos"
import { COLS_CONDICION_CLIENTE, columnasPedido, condicionDeFicha } from "@/lib/pedidos/condicion-pago-pedido"
import { chequesRepetidos, mismoCheque } from "@/lib/cheques/duplicados"
import type { CondicionPago } from "@/lib/clientes/condicion-pago"

const ROLES = ["vendedor"]

interface ParcheReplica {
  dataset: string
  upserts: FilaReplica[]
  deletes: string[]
}

// ─── Infraestructura ─────────────────────────────────────────────────────────

// llamarRuta (ejecutar un route handler de la web en proceso): lib/mobile/outbox/rutas.ts

async function sesionVendedor(ctx: CtxOutbox) {
  const vendedorIds = await vendedorIdsDe(ctx.supabase, ctx.sesion.user.id)
  if (!vendedorIds.length) throw new RechazoNegocio("Tu usuario no está vinculado a ningún vendedor.")
  return { vendedorIds, user: { id: ctx.sesion.user.id } }
}

/**
 * Cartera y cuenta corriente son parches INDEPENDIENTES: si uno no se puede armar, el otro
 * viaja igual (visto contra producción: una consulta rota de la cuenta corriente dejaba al
 * equipo sin enterarse del cliente recién creado). Lo que falte llega en el próximo sync.
 */
async function parcheCliente(ctx: CtxOutbox, clienteId: string): Promise<ParcheReplica[]> {
  const sesion = await sesionVendedor(ctx)
  const [fila, cc] = await Promise.allSettled([
    cargarClientesVendedor(ctx, [clienteId]),
    cargarCuentaCliente(ctx.supabase, sesion, clienteId),
  ])
  const out: ParcheReplica[] = []
  if (fila.status === "fulfilled") out.push({ dataset: "vendedor_clientes", upserts: fila.value, deletes: fila.value.length ? [] : [clienteId] })
  else console.error("[outbox/vendedor] parche vendedor_clientes:", fila.reason)
  if (cc.status === "fulfilled") out.push({ dataset: "vendedor_cc", upserts: cc.value ? [cc.value] : [], deletes: cc.value ? [] : [clienteId] })
  else console.error("[outbox/vendedor] parche vendedor_cc:", cc.reason)
  return out
}

async function parchePedido(ctx: CtxOutbox, pedidoId: string): Promise<ParcheReplica> {
  const { vendedorIds } = await sesionVendedor(ctx)
  const filas = await cargarPedidosVendedor(ctx, vendedorIds, [pedidoId])
  return { dataset: "vendedor_pedidos", upserts: filas, deletes: filas.length ? [] : [pedidoId] }
}

/** Un parche que falla no debe convertir en "transitoria" una operación YA aplicada. */
/** Billetera y rendición propuesta al instante (V4): la plata en mano no queda vieja. */
async function parcheBilletera(ctx: CtxOutbox): Promise<ParcheReplica> {
  return { dataset: "vendedor_billetera", upserts: await filasBilleteraCaja(ctx), deletes: [] }
}

async function parches(...fns: Array<() => Promise<ParcheReplica | ParcheReplica[]>>): Promise<ParcheReplica[]> {
  const out: ParcheReplica[] = []
  for (const fn of fns) {
    try {
      const r = await fn()
      out.push(...(Array.isArray(r) ? r : [r]))
    } catch (e) {
      console.error("[outbox/vendedor] parche de réplica:", e)
    }
  }
  return out
}

// ─── Pedidos ─────────────────────────────────────────────────────────────────

interface ItemPedido {
  articulo_id: string
  cantidad: number
  /** Precio unitario al cliente que mostró el equipo */
  precio: number
  /** Renglón existente (al editar un pedido que ya está en el servidor) */
  detalle_id?: string | null
  /**
   * true = el equipo mostró el precio YA GUARDADO del renglón (pedido confirmado que se
   * edita sin cambiar condiciones: la web tampoco lo re-precia). No se verifica contra
   * el motor: ese precio lo fijó el servidor cuando se tomó el renglón.
   */
  precio_fijo?: boolean
}

interface CondPedido {
  metodo_facturacion_pedido?: string | null
  lista_precio_pedido_id?: string | null
  /** general / viajante / mercadería / contado "solo este pedido" (v0.4.0: también general y contado) */
  bonif_pedido?: BonifPedido | null
  /** Condiciones por proveedor / marca de ESTE pedido: lista COMPLETA (ausente = las de la ficha). Solo pedidos nuevos */
  condiciones_proveedor?: CondicionProveedor[] | null
  condiciones_marca?: CondicionMarca[] | null
  /** Mercadería a regalar por cupo (origen = "todo" | "seg:x" | "prov:id" | "marca:id"). Solo pedidos nuevos */
  mercaderia_bonificada?: Array<{ origen: string; articulo_ids: string[] }> | null
  /** Lista/método POR SEGMENTO solo este pedido (v0.4.11, "Confirmar pedido"). Ausentes = no se tocan */
  lista_limpieza_pedido_id?: string | null; metodo_limpieza_pedido?: string | null
  lista_perf0_pedido_id?: string | null; metodo_perf0_pedido?: string | null
  lista_perf_plus_pedido_id?: string | null; metodo_perf_plus_pedido?: string | null
  /**
   * Condición y forma de pago SOLO este pedido (condiciones de pago, fase 4 — 19/11/2026).
   * Ausente = la de la ficha (la copia createPedido). Nunca frena el pedido.
   */
  condicion_pago_pedido?: Partial<CondicionPago> | null
}

/** Columnas de lista/método por segmento del pedido (mismo nombre en el payload y en la tabla) */
const COLS_SEG_PEDIDO = [
  "lista_limpieza_pedido_id", "metodo_limpieza_pedido",
  "lista_perf0_pedido_id", "metodo_perf0_pedido",
  "lista_perf_plus_pedido_id", "metodo_perf_plus_pedido",
] as const
const segsDelPayload = (c?: CondPedido | null): Partial<Record<(typeof COLS_SEG_PEDIDO)[number], string | null>> => {
  const out: Partial<Record<(typeof COLS_SEG_PEDIDO)[number], string | null>> = {}
  for (const k of COLS_SEG_PEDIDO) if (c && k in c) out[k] = limpiarCentinela(c[k]) || null
  return out
}

interface PayloadPedido {
  /** Id del pedido en el equipo. Misma clave lógica entre reintentos y re-ediciones. */
  local_id: string
  /** Presente = edición de un pedido que ya existe en el servidor */
  pedido_id?: string | null
  cliente_id: string
  items: ItemPedido[]
  cond?: CondPedido | null
  observaciones?: string | null
  /** Cliente compartido: lo que el equipo conocía antes de los cambios de este vendedor (solo se aplica la diferencia) */
  cond_base?: CondPedido | null
  obs_base?: string | null
  /**
   * Hora (servidor) de los precios que el equipo tenía a la vista: la frescura más
   * VIEJA de sus datasets precios_*. Ver MOBILE.md §18 "Vigencia de precios".
   */
  precios_al?: string | null
  /**
   * false = solo guardar renglones (edición de cantidades desde el detalle del pedido:
   * la web tampoco confirma ahí). Default true = "Confirmar pedido" / "Guardar cambios".
   */
  confirmar?: boolean
  /** Viaje del calendario desde el que se levantó (03/11/2026): el pedido se sube a ese viaje */
  viaje_id?: string | null
  /**
   * Pedido de una app que sube EN VIVO (≥ 0.4.24). Al confirmar, el pedido queda IGUAL al
   * carrito (manda la app, Juan 15/12/2026). `quitados` = los que el vendedor sacó a propósito:
   * solo sirve para no avisarle como novedad que se sacaron.
   */
  en_vivo?: boolean
  /** Pedido "en_venta" que ya subió (el equipo lo conoce por el guardado en vivo) */
  pedido_vivo_id?: string | null
  quitados?: string[]
  /** Condiciones y observación que ya subieron y el vendedor no volvió a tocar (si la oficina las cambió, quedan) */
  sin_cambios?: { cond?: boolean; obs?: boolean }
  /**
   * La app sabe qué hacer con los artículos que no entran (≥ 0.4.24): uno con problemas no
   * frena a los demás, vuelve informado en `afuera`. Sin esto, el pedido se rechaza entero.
   */
  acepta_parcial?: boolean
}

/** Artículo que no entró en el pedido y por qué (queda guardado en el equipo). */
interface ItemAfuera {
  articulo_id: string
  motivo: string
}

const CANTIDAD_MAXIMA = 1_000_000
const problemaDeItem = (i: ItemPedido): string | null =>
  !(Number(i.cantidad) > 0) || !Number.isFinite(Number(i.cantidad)) ? "Cantidad inválida" : Number(i.cantidad) > CANTIDAD_MAXIMA ? "La cantidad es demasiado grande (¿mal tipeada?)" : !(Number(i.precio) >= 0) ? "Precio inválido" : null

function validarPedido(p: PayloadPedido): string | null {
  if (!esUuid(p?.local_id)) return "Pedido inválido"
  if (!esUuid(p?.cliente_id)) return "Cliente inválido"
  if (p.pedido_id != null && !esUuid(p.pedido_id)) return "Pedido inválido"
  if (p.pedido_vivo_id != null && !esUuid(p.pedido_vivo_id)) return "Pedido inválido"
  if (!Array.isArray(p.items) || !p.items.length) return "El pedido no tiene artículos"
  if (p.items.length > 600) return "Demasiados artículos en un pedido"
  const vistos = new Set<string>()
  for (const i of p.items) {
    if (!esUuid(i?.articulo_id)) return "Artículo inválido"
    const mal = p.acepta_parcial ? null : problemaDeItem(i)
    if (mal) return mal
    if (vistos.has(i.articulo_id)) return "Artículo repetido en el pedido"
    vistos.add(i.articulo_id)
  }
  return null
}

const fechaArgentina = (iso: string) => fechaISO(iso) // día argentino del instante

const overridesDe = (c?: CondPedido | null) => ({
  ...(c?.metodo_facturacion_pedido ? { metodo_facturacion_pedido: c.metodo_facturacion_pedido } : {}),
  ...(c?.lista_precio_pedido_id ? { lista_precio_pedido_id: c.lista_precio_pedido_id } : {}),
  ...(c?.bonif_pedido ? { bonif_pedido: c.bonif_pedido } : {}),
  ...Object.fromEntries(Object.entries(segsDelPayload(c)).filter(([, v]) => !!v)),
  // Lista completa del pedido (igual que el ERP): el motor reemplaza las de la ficha
  ...(Array.isArray(c?.condiciones_proveedor) ? { condiciones_proveedor: c!.condiciones_proveedor } : {}),
  ...(Array.isArray(c?.condiciones_marca) ? { condiciones_marca: c!.condiciones_marca } : {}),
})

/** Neco + las listas que imponen los viajantes del usuario (las únicas que se usan desde la app). */
async function listasPermitidasVendedor(ctx: CtxOutbox, vendedorIds: string[]): Promise<string[]> {
  const [{ data: neco }, { data: vends }] = await Promise.all([
    ctx.supabase.from("listas_precio").select("id").eq("codigo", "neco").maybeSingle(),
    ctx.supabase.from("vendedores").select("lista_precio_id").in("id", vendedorIds),
  ])
  return listasPermitidasDe(neco?.id ?? null, vends || [])
}

/**
 * ¿El cliente lo dio de alta un vendedor desde la app (en la calle)? Queda registrado en
 * el outbox: la mutación "cliente.crear" aplicada devuelve su cliente_id.
 */
async function altaDesdeLaApp(ctx: CtxOutbox, clienteId: string): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("mobile_idempotencia")
    .select("idempotency_key")
    .eq("tipo", "cliente.crear")
    .eq("resultado->>cliente_id", clienteId)
    .limit(1)
  if (error) throw new Error(`alta del cliente: ${error.message}`)
  return !!data?.length
}

// ─── Pedido en vivo (Juan 15/12/2026) ────────────────────────────────────────
//
// Reglas en lib/pedidos/carrito-vivo.ts. El pedido sube "en_venta" con el primer artículo
// (pedido.en_vivo), se cierra con pedido.crear (en_vivo: true) y, si no va, se borra con
// pedido.descartar_vivo. El equipo manda todo por la misma fila FIFO: el cierre siempre
// llega después del último guardado.

/** ¿Es el primer pedido de un cliente dado de alta en la calle? ⇒ en_revision (09/10 y 14/11/2026). */
async function esPrimerPedidoDeAltaEnLaCalle(ctx: CtxOutbox, clienteId: string, exceptoPedidoId: string | null): Promise<boolean> {
  if (!(await altaDesdeLaApp(ctx, clienteId))) return false
  let q = ctx.admin
    .from("pedidos")
    .select("id", { count: "exact", head: true })
    .eq("cliente_id", clienteId)
    .is("eliminado_at", null)
    .neq("estado", "eliminado")
  // El "en_venta" que se está cerrando es ESTE pedido, no uno anterior
  if (exceptoPedidoId) q = q.neq("id", exceptoPedidoId)
  const { count, error } = await q
  if (error) throw new Error(`pedidos previos del cliente: ${error.message}`)
  return estadoInicialPedidoVendedor({ altaDesdeLaApp: true, pedidosPrevios: count ?? 0 }) === "en_revision"
}

interface ClienteDelPedido { id: string; nombre: string; activo: boolean | null; vendedor_id: string | null; vendedor2_id: string | null; vendedores_ids: string[] | null }

async function exigirClienteDelVendedor(ctx: CtxOutbox, vendedorIds: string[], clienteId: string): Promise<ClienteDelPedido> {
  const { data, error } = await ctx.supabase.from("clientes").select("id, nombre, activo, vendedor_id, vendedor2_id, vendedores_ids").eq("id", clienteId).maybeSingle()
  if (error) throw error // no se pudo leer: se reintenta, nunca se rechaza un pedido por esto
  const cliente = data as ClienteDelPedido | null
  // (Cliente dado de alta en la calle cuya alta se rechazó, p. ej. CUIT repetido: el pedido no tiene a quién ir)
  if (!cliente) throw new RechazoNegocio("El cliente de este pedido no existe en el sistema (si lo diste de alta acá, revisá si el alta fue rechazada). El pedido no se cargó.")
  if (cliente.activo === false) throw new RechazoNegocio(`${cliente.nombre} fue dado de baja: el pedido no se puede tomar.`)
  if (!ctx.sesion.roles.includes("admin") && !esMio(vendedorIds, cliente)) {
    throw new RechazoNegocio(`${cliente.nombre} ya no está asignado a vos: el pedido no se puede tomar.`)
  }
  return cliente
}
const esMio = (vendedorIds: string[], x: { vendedores_ids?: string[] | null }) => (x.vendedores_ids ?? []).some((v) => vendedorIds.includes(v))

/** Renglones del pedido; en uno compartido, con la cantidad que cargó ESTE vendedor (0 = es solo del otro). */
async function filasDelPedido(ctx: CtxOutbox, pedidoId: string, soy: Soy | null) {
  const { data, error } = await ctx.supabase.from("pedidos_detalle").select(`id, articulo_id, cantidad, es_bonificado${soy ? ", vendedores" : ""}`).eq("pedido_id", pedidoId)
  if (error) throw error
  return conMiParte((data || []) as RenglonServidor[], soy)
}

/**
 * Aplica los cambios del equipo (con `completo`, deja el pedido igual a ellos). Devuelve los
 * artículos que no se pudieron agregar por una regla (sin lista, sin precio); `estricto` rechaza.
 */
async function fusionarEnPedido(ctx: CtxOutbox, pedidoId: string, cambios: CambioRenglon[], soy: Soy | null, opts: { completo?: boolean; estricto?: boolean } = {}): Promise<ItemAfuera[]> {
  if (!cambios.length) return []
  const pasos = fusionarRenglones(await filasDelPedido(ctx, pedidoId, soy), cambios, opts)
  const afuera: ItemAfuera[] = []
  // Primero lo que suma: si se corta en el medio, al pedido le sobra algo pero nunca le falta
  for (const a of pasos.agregar) {
    try {
      await agregarItemPedido(pedidoId, a.articulo_id, a.cantidad)
    } catch (e) {
      if (opts.estricto || !esErrorReglaPedido(e)) throw e
      afuera.push({ articulo_id: a.articulo_id, motivo: (e as Error).message })
    }
  }
  for (const a of pasos.actualizar) await actualizarCantidadItem(a.id, pedidoId, a.cantidad, { deVendedor: true })
  for (const id of pasos.eliminar) await eliminarItemPedido(id, pedidoId, { deVendedor: true })
  return afuera
}

/** Condición de pago del pedido. Best effort: si falla, el pedido queda con la que tenía. */
async function guardarCondicionPago(ctx: CtxOutbox, pedidoId: string, c: Partial<CondicionPago>) {
  const { error } = await ctx.supabase.from("pedidos").update(columnasPedido(c)).eq("id", pedidoId)
  if (error) console.error("[outbox vendedor] condición de pago del pedido:", error.message)
}

/** Pedido compartido: lista, método y descuentos que cambió este vendedor (condTocada). Lo ausente no se toca. */
async function aplicarTocadas(pedidoId: string, cond: CondPedido) {
  const c = {
    ...("metodo_facturacion_pedido" in cond ? { metodo_facturacion_pedido: cond.metodo_facturacion_pedido || null } : {}),
    ...("lista_precio_pedido_id" in cond ? { lista_precio_pedido_id: cond.lista_precio_pedido_id || null } : {}),
    ...(cond.bonif_pedido ? { bonif_pedido: cond.bonif_pedido } : {}),
    ...segsDelPayload(cond),
  }
  if (Object.keys(c).length) await aplicarCondicionesPedidoVendedor(pedidoId, c)
}

/**
 * Condiciones "solo este pedido" sobre un pedido que ya subió: lo que createPedido resuelve al
 * crear, acá se alinea con lo último que eligió el vendedor. En condiciones por proveedor/marca
 * y condición de pago: null = volver a lo de la ficha, ausente = no se toca.
 */
async function alinearCondicionesVivo(ctx: CtxOutbox, pedidoId: string, clienteId: string, cond: CondPedido, soy: Soy | null) {
  if (soy) await aplicarTocadas(pedidoId, cond)
  else await aplicarCondicionesPedidoVendedor(pedidoId, {
    metodo_facturacion_pedido: cond.metodo_facturacion_pedido || null,
    lista_precio_pedido_id: cond.lista_precio_pedido_id || null,
    bonif_pedido: bonifCompleta(cond.bonif_pedido as Record<string, unknown> | null) as BonifPedido,
    ...segsDelPayload(cond),
  })
  if (cond.condiciones_proveedor !== undefined || cond.condiciones_marca !== undefined) {
    const [prov, marca, ficha] = await Promise.all([
      ctx.supabase.from("pedido_proveedor_condicion").select("*").eq("pedido_id", pedidoId),
      ctx.supabase.from("pedido_marca_condicion").select("*").eq("pedido_id", pedidoId),
      leerFichaComercial(ctx.supabase, clienteId),
    ])
    if (prov.error || marca.error) throw prov.error || marca.error
    const proveedor = (cond.condiciones_proveedor === undefined ? prov.data : cond.condiciones_proveedor ?? ficha.condicionesProveedor) as CondicionProveedor[]
    const deMarca = (cond.condiciones_marca === undefined ? marca.data : cond.condiciones_marca ?? ficha.condicionesMarca) as CondicionMarca[]
    if (!mismasCondiciones("proveedor_id", prov.data, proveedor) || !mismasCondiciones("marca_id", marca.data, deMarca)) {
      await guardarCondicionesPedido(pedidoId, { proveedor, marca: deMarca })
    }
  }
  if (cond.condicion_pago_pedido === null) {
    const { data: cli } = await ctx.supabase.from("clientes").select(COLS_CONDICION_CLIENTE.join(", ")).eq("id", clienteId).maybeSingle()
    await guardarCondicionPago(ctx, pedidoId, condicionDeFicha(cli))
  } else if (cond.condicion_pago_pedido && typeof cond.condicion_pago_pedido === "object") {
    await guardarCondicionPago(ctx, pedidoId, cond.condicion_pago_pedido)
  }
}

/**
 * Mercadería a regalar por cupo. Un cupo existe recién cuando algún renglón lo aporta: lo que
 * falta se agrega en cada guardado; sacar, solo si el vendedor cambió la elección.
 */
async function alinearRegalos(ctx: CtxOutbox, pedidoId: string, cond: CondPedido | null | undefined, puedeSacar: boolean, soy: Soy | null, base?: CondPedido | null) {
  const elegidos = (cond?.mercaderia_bonificada ?? []).filter((e) => e?.origen && Array.isArray(e.articulo_ids))
  if (!elegidos.length && !puedeSacar) return
  const { data, error } = await ctx.supabase.from("pedidos_detalle").select("id, articulo_id, es_bonificado, bonif_merc_origen").eq("pedido_id", pedidoId)
  if (error) throw error
  const filas = (data || []) as Array<{ id: string; articulo_id: string; es_bonificado: boolean | null; bonif_merc_origen: string | null }>
  const cupos = new Set(filas.filter((d) => !d.es_bonificado && d.bonif_merc_origen).map((d) => d.bonif_merc_origen!))
  const f = fusionarRegalos(filas.filter((d) => d.es_bonificado), elegidos, cupos)
  let sacar = puedeSacar ? f.eliminar : []
  if (soy) {
    // De los regalos, solo se sacan los que había elegido ESTE vendedor
    const eran = new Set((base?.mercaderia_bonificada ?? []).flatMap((e) => (e.articulo_ids ?? []).map((a) => `${e.origen}|${a}`)))
    sacar = sacar.filter((id) => { const d = filas.find((x) => x.id === id)!; return eran.has(`${d.bonif_merc_origen}|${d.articulo_id}`) })
  }
  // Los regalos son del pedido, no de un vendedor: se sacan enteros
  const captura = capturaActual()
  if (sacar.length) await (captura ? conCaptura({ ...captura, vendedorId: null }, sacarRegalos) : sacarRegalos())
  for (const a of f.agregar) await agregarItemBonificado(pedidoId, a.articulo_id, 0, a.origen)
  async function sacarRegalos() { for (const id of sacar) await eliminarItemPedido(id, pedidoId) }
}

/** Lo que tiene el pedido en el servidor (en uno compartido, SOLO lo de este vendedor): con esto el equipo sabe qué subió. */
async function renglonesDelPedido(ctx: CtxOutbox, pedidoId: string, soy: Soy | null) {
  const { data, error } = await ctx.supabase
    .from("pedidos_detalle")
    .select(`id, articulo_id, cantidad, es_bonificado${soy ? ", vendedores" : ""}, articulos:articulo_id(descripcion, sku, unidades_por_bulto, imagen_url)`)
    .eq("pedido_id", pedidoId)
  if (error) throw error
  return conMiParte((data || []) as any[], soy).filter((d) => !d.es_bonificado && Number(d.cantidad) > 0).map((d) => ({
    detalle_id: d.id as string, articulo_id: d.articulo_id as string, cantidad: Number(d.cantidad),
    descripcion: d.articulos?.descripcion ?? null, sku: d.articulos?.sku ?? null,
    unidades_por_bulto: d.articulos?.unidades_por_bulto ?? null, imagen_url: d.articulos?.imagen_url ?? null,
  }))
}

interface PedidoDelEquipo { id: string; numero_pedido: string | null; estado: string; eliminado_at: string | null; vendedor_id: string | null; vendedor2_id: string | null; vendedores_ids: string[] | null; movil_local_id: string | null; observaciones: string | null; cliente_id: string; descartado?: boolean }
const COLS_PEDIDO_EQUIPO = "id, numero_pedido, estado, eliminado_at, vendedor_id, vendedor2_id, vendedores_ids, movil_local_id, cliente_id, observaciones"

/** El pedido del equipo: por id si lo conoce, si no por el id con que lo tiene el teléfono. null = todavía no subió. */
async function pedidoDelEquipo(ctx: CtxOutbox, localId: string, pedidoId?: string | null) {
  const buscar = async (col: string, v: string) => {
    const { data, error } = await ctx.admin.from("pedidos").select(COLS_PEDIDO_EQUIPO).eq(col, v).maybeSingle()
    if (error) throw new Error(`pedido del equipo: ${error.message}`)
    return data as PedidoDelEquipo | null
  }
  let data: PedidoDelEquipo | null
  if (pedidoId) data = await buscar("id", pedidoId)
  else {
    // Pedido de dos vendedores: cada teléfono lo conoce con su propio id
    const { data: eq, error } = await ctx.admin.from("pedidos_equipos").select("pedido_id").eq("movil_local_id", localId).maybeSingle()
    if (error) throw new Error(`pedidos_equipos: ${error.message}`)
    data = eq ? await buscar("id", eq.pedido_id) : await buscar("movil_local_id", localId)
  }
  // Descartado por el vendedor, esperando que el depósito devuelva lo que separó: para el equipo ya no existe
  if (data && esDescartadoPorVendedor(data)) return { ...data, estado: "eliminado", descartado: true } as PedidoDelEquipo
  return (data ?? null) as null | PedidoDelEquipo
}

// ─── Dos vendedores en un mismo pedido (docs/DOS-VENDEDORES.md) ──────────────

const equiposDe = async (ctx: CtxOutbox, pedidoIds: string[]): Promise<EquipoDelPedido[]> => {
  if (!pedidoIds.length) return []
  const { data, error } = await ctx.admin.from("pedidos_equipos").select("movil_local_id, pedido_id, vendedor_id, confirmado_at").in("pedido_id", pedidoIds)
  if (error) throw new Error(`pedidos_equipos: ${error.message}`)
  return data || []
}

/** Anota con qué id conoce el pedido este teléfono (y, al confirmar, que este vendedor ya terminó). */
async function registrarEquipo(ctx: CtxOutbox, localId: string, pedidoId: string, soy: Soy, confirmo = false) {
  const { error } = await ctx.admin.from("pedidos_equipos").upsert(
    { movil_local_id: localId, pedido_id: pedidoId, vendedor_id: soy.yo, ...(confirmo ? { confirmado_at: new Date().toISOString() } : {}) },
    { onConflict: "movil_local_id" },
  )
  if (error) throw new Error(`pedidos_equipos: ${error.message}`)
}

/** El otro vendedor, si ya confirmó este pedido (nombre). */
async function confirmoElOtro(ctx: CtxOutbox, pedidoId: string, soy: Soy): Promise<string | null> {
  const otro = (await equiposDe(ctx, [pedidoId])).find((x) => x.confirmado_at && x.vendedor_id !== soy.yo)
  if (!otro) return null
  const { data } = await ctx.supabase.from("vendedores").select("nombre").eq("id", otro.vendedor_id).maybeSingle()
  return data?.nombre || "El otro vendedor"
}

/** El pedido abierto del cliente al que se suma lo de este vendedor (seSuma): el más reciente. */
async function pedidoParaSumarse(ctx: CtxOutbox, clienteId: string, soy: Soy): Promise<PedidoDelEquipo | null> {
  const { data, error } = await ctx.admin.from("pedidos").select(`${COLS_PEDIDO_EQUIPO}, created_at`)
    .eq("cliente_id", clienteId).is("eliminado_at", null).in("estado", [...ESTADOS_EDITABLES]).order("created_at", { ascending: false })
  if (error) throw new Error(`pedidos del cliente: ${error.message}`)
  const abiertos = (data || []) as PedidoDelEquipo[]
  const equipos = await equiposDe(ctx, abiertos.map((p) => p.id))
  return abiertos.find((p) => seSuma(p as CandidatoCompartido, equipos, soy.yo, esPedidoEditable, esDescartadoPorVendedor)) ?? null
}

interface Ubicado { ped: PedidoDelEquipo | null; soy: Soy | null; soltar: () => Promise<void> }

/**
 * A qué pedido va lo que manda el equipo. Cliente de un solo vendedor: el suyo o uno nuevo, como
 * siempre. Compartido: el que ya conoce, si no el que está abierto, y si hay que CREARLO pide
 * turno (si lo tiene el otro teléfono, error transitorio: reintenta y lo encuentra creado).
 */
async function ubicarPedido(ctx: CtxOutbox, vendedorIds: string[], cliente: ClienteDelPedido, p: { local_id: string; pedido_id?: string | null; fijo?: boolean }): Promise<Ubicado> {
  let ped = await pedidoDelEquipo(ctx, p.local_id, p.pedido_id)
  const soy = quienSoy(vendedorIds, cliente.vendedor2_id ? cliente : ped)
  let soltar = async () => {}
  if (!soy) return { ped, soy, soltar }
  // El otro lo descartó antes de que yo tuviera algo adentro: no me lo eliminaron a mí, sigo en otro
  const ido = !!ped && (ped.estado === "eliminado" || !!ped.eliminado_at)
  if (ido && !p.fijo && ped!.movil_local_id !== p.local_id && !(await filasDelPedido(ctx, ped!.id, soy)).some((d) => !d.es_bonificado && Number(d.cantidad) > 0)) ped = null
  else if (ido || (!ped && p.fijo)) return { ped, soy, soltar }
  ped ??= await pedidoParaSumarse(ctx, cliente.id, soy)
  if (!ped) {
    const { data: turno, error } = await ctx.admin.rpc("pedido_compartido_turno", { p_cliente: cliente.id, p_local: p.local_id })
    if (error) throw new Error(`turno del pedido compartido: ${error.message}`)
    if (!turno) throw new Error("El otro vendedor está creando el pedido en este momento: se reintenta solo.")
    soltar = async () => {
      const { error: e } = await ctx.admin.rpc("pedido_compartido_turno_soltar", { p_cliente: cliente.id, p_local: p.local_id })
      if (e) console.error("[outbox vendedor] soltar turno (vence solo):", e.message)
    }
    try {
      ped = (await pedidoDelEquipo(ctx, p.local_id).then((x) => (x?.eliminado_at || x?.estado === "eliminado" ? null : x))) ?? (await pedidoParaSumarse(ctx, cliente.id, soy))
    } catch (e) {
      await soltar()
      throw e
    }
  }
  if (ped) await registrarEquipo(ctx, p.local_id, ped.id, soy)
  return { ped, soy: ped ? { ...soy, principal: ped.vendedor_id } : soy, soltar }
}

/** Captura mínima para trabajar con la PARTE de un vendedor fuera de un guardado (descartar, eliminar). */
async function comoVendedor<T>(ctx: CtxOutbox, clienteId: string, localId: string | null, soy: Soy, fn: () => Promise<T>): Promise<T> {
  const vigenciaAt = new Date().toISOString()
  const r = await insumosAFecha(ctx.admin, clienteId, ["00000000-0000-0000-0000-000000000000"], vigenciaAt)
  return conCaptura({ clienteId, vigenciaAt, insumos: r.insumos, articulos: new Map(), localId, vendedorId: soy.yo }, fn)
}

/**
 * Descartar o eliminar en un pedido compartido: saca SOLO lo de este vendedor. El pedido se
 * elimina únicamente si no queda nada del otro ni de la oficina. true = se eliminó.
 */
async function sacarLoMio(ctx: CtxOutbox, ped: { id: string; cliente_id: string; estado: string; vendedor_id: string | null }, soy: Soy, localId: string | null): Promise<boolean> {
  const { data, error } = await ctx.supabase.from("pedidos_detalle").select("id, articulo_id, cantidad, es_bonificado, vendedores").eq("pedido_id", ped.id)
  if (error) throw error
  const filas = (data || []) as Array<RenglonServidor & { vendedores: Record<string, number> | null }>
  // Ningún renglón con dueño: es de antes de compartir el cliente, entero del vendedor del pedido
  const deAntes = !filas.some((d) => d.vendedores) && soy.yo === ped.vendedor_id
  return comoVendedor(ctx, ped.cliente_id, localId, soy, async () => {
    if (deAntes || !quedaDeOtros(filas, soy)) {
      if (ped.estado !== "en_venta" || !(await descartarConMercaderiaSeparada(ctx, ped.id))) await softDeletePedido(ped.id)
      return true
    }
    for (const d of filas) if (!d.es_bonificado && Number(d.vendedores?.[soy.yo]) > 0) await eliminarItemPedido(d.id, ped.id, { deVendedor: true })
    return false
  })
}

interface PayloadVivo {
  local_id: string
  /** Pedido ya conocido por el equipo (el que subió antes, o un "en_venta" retomado) */
  pedido_id?: string | null
  cliente_id: string
  /** SOLO lo que cambió desde el último guardado (cantidad 0 = lo sacó) */
  cambios: CambioRenglon[]
  /** Condiciones de ESTE pedido. Siempre vienen completas; `cond_cambio` = hay que aplicarlas */
  cond?: CondPedido | null
  cond_cambio?: boolean
  /** Ausente = no cambió */
  observaciones?: string | null
  /** Cliente compartido: lo que el equipo conocía antes (solo se aplica la diferencia) */
  cond_base?: CondPedido | null
  obs_base?: string | null
  precios_al?: string | null
}

/**
 * "pedido.en_vivo": el vendedor está levantando el pedido. Crea el "en_venta" con lo primero
 * que carga y después aplica lo que cambia. NO confirma, no verifica los precios que mostró el
 * equipo (se cierran al confirmar) y no se frena por un dato que todavía se puede completar:
 * los artículos sin lista, método o precio quedan afuera y se informan.
 */
async function aplicarVivo(ctx: CtxOutbox, m: { payload: PayloadVivo; capturado_at: string }) {
  const { vendedorIds } = await sesionVendedor(ctx)
  const cliente = await exigirClienteDelVendedor(ctx, vendedorIds, m.payload.cliente_id)
  const u = await ubicarPedido(ctx, vendedorIds, cliente, m.payload)
  try {
    return await guardarVivo(ctx, m, vendedorIds, u)
  } finally {
    await u.soltar()
  }
}

async function guardarVivo(ctx: CtxOutbox, m: { payload: PayloadVivo; capturado_at: string }, vendedorIds: string[], { ped: previo, soy }: Ubicado) {
  const p = m.payload
  if (p.pedido_id && !previo && !soy) throw new RechazoNegocio("La oficina eliminó el pedido mientras lo cargabas. Lo que tenés en el equipo no se perdió.", "PEDIDO_ELIMINADO")
  if (previo && previo.cliente_id !== p.cliente_id) throw new RechazoNegocio("El pedido es de otro cliente.")
  const confirmo = soy && previo && previo.estado !== "en_venta" ? await confirmoElOtro(ctx, previo.id, soy) : null
  const freno = frenoGuardadoVivo(previo, esPedidoEditable, (e) => ESTADO_LABEL[e] || e, confirmo)
  if (freno) {
    throw new RechazoNegocio(freno.mensaje, freno.codigo, {
      estado: previo!.estado, numero_pedido: previo!.numero_pedido,
      ...(soy ? { compartido: true, pedido_id: previo!.id, renglones: previo!.eliminado_at || previo!.descartado ? [] : await renglonesDelPedido(ctx, previo!.id, soy) } : {}),
    })
  }

  const cond = p.cond ?? {}
  if (p.cond_cambio) {
    const listas = [cond.lista_precio_pedido_id, cond.lista_limpieza_pedido_id, cond.lista_perf0_pedido_id, cond.lista_perf_plus_pedido_id]
      .map((x) => limpiarCentinela(x)).filter((x): x is string => !!x)
    if (listas.length) {
      const permitidas = await listasPermitidasVendedor(ctx, vendedorIds)
      if (listas.some((l) => !permitidas.includes(l))) throw new RechazoNegocio("La lista elegida no está habilitada para vos: se asigna desde el ERP.")
    }
  }

  const suman = p.cambios.filter((c) => Number(c.cantidad) > 0)
  const { vigenciaAt } = vigenciaDelPedido(m.capturado_at, p.precios_al)
  const ids = suman.map((c) => c.articulo_id)
  // `.in("id", [])` no es un filtro válido: sin artículos igual hacen falta listas y reglas
  const reconstruido = await insumosAFecha(ctx.admin, p.cliente_id, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"], vigenciaAt)
  const arts = new Map<string, any>(reconstruido.articulos.map((a: any) => [a.id, a]))
  const captura: CapturaPedido = {
    clienteId: p.cliente_id, vigenciaAt, insumos: reconstruido.insumos, articulos: arts,
    localId: p.local_id, fecha: fechaArgentina(m.capturado_at),
    ...(soy ? { vendedorId: soy.yo } : {}),
  }
  const afuera = new Set<string>()

  const ped = await conCaptura(captura, async (): Promise<{ id: string; numero_pedido: string | null } | null> => {
    if (previo) {
      if (p.cond_cambio) {
        try {
          await alinearCondicionesVivo(ctx, previo.id, p.cliente_id, soy ? condTocada(cond, p.cond_base) : cond, soy)
        } catch (e) {
          // Condiciones a medio elegir (lista sin método…): se cierran al confirmar
          if (!esErrorReglaPedido(e)) throw e
        }
      }
      // Vaciar un pedido es SOLO con "Descartar": un carrito vacío que llega así es un error del
      // equipo, nunca una orden de borrar todo (Juan 15/12/2026)
      if (!suman.length && p.cambios.length) {
        const vivos = (await filasDelPedido(ctx, previo.id, soy)).filter((d) => !d.es_bonificado && Number(d.cantidad) > 0)
        const pasos = fusionarRenglones(vivos, p.cambios)
        if (pasos.eliminar.length && pasos.eliminar.length >= vivos.length) {
          throw new RechazoNegocio("Este guardado dejaba el pedido vacío: no se aplicó. Si el pedido no va, usá Descartar.", "CARRITO_VACIO")
        }
      }
      for (const a of await fusionarEnPedido(ctx, previo.id, p.cambios, soy)) afuera.add(a.articulo_id)
      if (p.observaciones !== undefined) {
        const obs = soy ? fusionarObs(previo.observaciones, p.observaciones, p.obs_base) : p.observaciones?.trim()
        const { error } = await ctx.supabase.from("pedidos").update({ observaciones: obs || null }).eq("id", previo.id)
        if (error) throw error
      }
      await alinearRegalos(ctx, previo.id, cond, !!p.cond_cambio && "mercaderia_bonificada" in cond, soy, p.cond_base)
      return previo
    }
    // createPedido rechaza el pedido ENTERO por un artículo sin lista, método o precio: se crea
    // con los que ya se pueden cotizar y el resto espera
    const motor = prepararMotorCliente(reconstruido.insumos, overridesDe(cond))
    const listos = suman.filter((c) => {
      let ok = false
      try {
        const pr = arts.has(c.articulo_id) ? motor.precio(arts.get(c.articulo_id)) : null
        ok = !!pr && !pr.sinLista && !pr.sinMetodo && pr.precio > 0
      } catch { /* sin precio */ }
      if (!ok) afuera.add(c.articulo_id)
      return ok
    })
    if (!listos.length) return null
    try {
      const nuevo: any = await createPedido({
        cliente_id: p.cliente_id,
        items: listos.map((c) => ({ producto_id: c.articulo_id, cantidad: Number(c.cantidad), precio_unitario: 0, descuento: 0 })),
        observaciones: p.observaciones || undefined,
        estado_inicial: "en_venta",
        ...overridesDe(cond),
        ...(cond.mercaderia_bonificada?.length ? { mercaderia_bonificada: cond.mercaderia_bonificada } : {}),
      })
      if (soy) await registrarEquipo(ctx, p.local_id, nuevo.id, soy)
      if (cond.condicion_pago_pedido) await guardarCondicionPago(ctx, nuevo.id, cond.condicion_pago_pedido)
      return { id: nuevo.id, numero_pedido: nuevo.numero_pedido ?? null }
    } catch (e) {
      if (!esErrorReglaPedido(e)) throw e
      for (const c of listos) afuera.add(c.articulo_id)
      return null
    }
  })

  return {
    pedido_id: ped?.id ?? null,
    numero_pedido: ped?.numero_pedido ?? null,
    renglones: ped ? await renglonesDelPedido(ctx, ped.id, soy) : [],
    // Compartido: al instante se ve lo que cargó el otro (va en la fila de "Mis pedidos")
    ...(soy ? { compartido: true, ...(ped ? { replica: await parches(() => parchePedido(ctx, ped.id)) } : {}) } : {}),
    /** Artículos que la oficina todavía no ve: les falta lista, método o precio */
    sin_cotizar: [...afuera],
  }
}

const pedidoEnVivo: HandlerDef<PayloadVivo> = {
  tipo: "pedido.en_vivo",
  roles: ROLES,
  validar(p) {
    if (!esUuid(p?.local_id) || (p.pedido_id != null && !esUuid(p.pedido_id))) return "Pedido inválido"
    if (!esUuid(p?.cliente_id)) return "Cliente inválido"
    if (!Array.isArray(p.cambios) || p.cambios.length > 600) return "Cambios inválidos"
    const vistos = new Set<string>()
    for (const c of p.cambios) {
      if (!esUuid(c?.articulo_id) || vistos.has(c.articulo_id)) return "Artículo inválido"
      if (!Number.isFinite(Number(c.cantidad)) || Number(c.cantidad) < 0) return "Cantidad inválida"
      vistos.add(c.articulo_id)
    }
    return null
  },
  aplicar: (ctx, m) => aplicarVivo(ctx, m),
}

/**
 * "pedido.descartar_vivo": el vendedor descartó un pedido que no llegó a confirmar.
 * Si el depósito ya había separado algo, el pedido queda a la vista de ellos ("devolver todo al
 * estante") y se elimina solo cuando marcan el último renglón (lib/deposito/en-venta.ts).
 * Solo borra un "en_venta": si la oficina ya lo pasó a otro estado, es de la oficina.
 */
const pedidoDescartarVivo: HandlerDef<{ local_id: string; pedido_id?: string | null; cliente_id: string; explicito?: boolean }> = {
  tipo: "pedido.descartar_vivo",
  roles: ROLES,
  // `explicito`: el vendedor tocó Descartar y lo confirmó. Sin eso no se borra nada.
  validar: (p) => (!esUuid(p?.local_id) || (p.pedido_id != null && !esUuid(p.pedido_id)) ? "Pedido inválido" : p.explicito === true ? null : "El pedido no se borró: falta la confirmación del vendedor"),
  async aplicar(ctx, m) {
    const { vendedorIds } = await sesionVendedor(ctx)
    const ped = await pedidoDelEquipo(ctx, m.payload.local_id, m.payload.pedido_id)
    if (!ped) return { ya_eliminado: true }
    if (!ctx.sesion.roles.includes("admin") && !esMio(vendedorIds, ped)) throw new RechazoNegocio("El pedido no está asignado a vos.")
    const soy = quienSoy(vendedorIds, ped)
    if (soy && ped.estado !== "eliminado" && !ped.eliminado_at) {
      const n = ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""
      if (!esPedidoEditable(ped.estado)) throw new RechazoNegocio(`El pedido${n} ya está ${(ESTADO_LABEL[ped.estado] || ped.estado).toLowerCase()}: lo que habías subido sigue en el pedido. Si no va, avisales.`, "PEDIDO_CERRADO")
      if (ped.estado !== "en_venta" && !(await equiposDe(ctx, [ped.id])).some((x) => x.confirmado_at)) throw new RechazoNegocio(`La oficina ya tomó el pedido${n} (${ESTADO_LABEL[ped.estado] || ped.estado}): no se sacó nada. Si no va, avisales.`, "PEDIDO_TOMADO")
      const eliminado = await sacarLoMio(ctx, ped, soy, m.payload.local_id)
      const { error } = await ctx.admin.from("pedidos_equipos").delete().eq("movil_local_id", m.payload.local_id)
      if (error) throw new Error(`pedidos_equipos: ${error.message}`)
      return { pedido_id: ped.id, replica: eliminado ? [{ dataset: "vendedor_pedidos", upserts: [], deletes: [ped.id] }] : await parches(() => parchePedido(ctx, ped.id)) }
    }
    if (ped.estado !== "eliminado" && !ped.eliminado_at) {
      if (ped.estado !== "en_venta") {
        throw new RechazoNegocio(`La oficina ya tomó el pedido${ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""} (${ESTADO_LABEL[ped.estado] || ped.estado}): no se eliminó. Si no va, avisales.`, "PEDIDO_TOMADO")
      }
      if (!(await descartarConMercaderiaSeparada(ctx, ped.id))) await softDeletePedido(ped.id)
    }
    return { pedido_id: ped.id, replica: [{ dataset: "vendedor_pedidos", upserts: [], deletes: [ped.id] }] }
  },
}

/** Hay mercadería separada: se marca y los renglones pasan a "devolver". false = no había nada que devolver. */
async function descartarConMercaderiaSeparada(ctx: CtxOutbox, pedidoId: string): Promise<boolean> {
  if (!(await preparacionEmpezada(ctx.supabase, pedidoId))) return false
  const { data, error } = await ctx.supabase.from("pedidos_detalle").select("id, articulo_id, cantidad, es_bonificado").eq("pedido_id", pedidoId)
  if (error) throw error
  for (const d of (data || []) as RenglonServidor[]) if (!d.es_bonificado && Number(d.cantidad) > 0) await eliminarItemPedido(d.id, pedidoId, { deVendedor: true })
  const { data: ped } = await ctx.supabase.from("pedidos").select("observaciones").eq("id", pedidoId).maybeSingle()
  const { error: e2 } = await ctx.supabase.from("pedidos").update({ observaciones: `${MARCA_DESCARTADO}${ped?.observaciones ? ` · ${ped.observaciones}` : ""}` }).eq("id", pedidoId)
  if (e2) throw e2
  await eliminarSiDescartado(ctx.supabase, pedidoId) // abierto en depósito pero sin nada separado: se va ya
  return true
}

/**
 * Artículos que no pueden entrar en el pedido. Con una app que lo sabe manejar quedan afuera
 * (con el motivo) y el resto entra; las viejas reciben el rechazo del pedido entero, como siempre.
 */
function separarItems(p: PayloadPedido, articulos: Map<string, any>, motor: ReturnType<typeof prepararMotorCliente> | null): { items: ItemPedido[]; afuera: ItemAfuera[] } {
  const afuera: ItemAfuera[] = []
  const items = p.items.filter((i) => {
    let motivo = problemaDeItem(i) ?? (articulos.has(i.articulo_id) ? null : "Ya no existe en el catálogo")
    if (!motivo && motor) {
      try {
        const pr = motor.precio(articulos.get(i.articulo_id))
        motivo = !pr || pr.sinLista ? "No tiene lista de precios" : pr.sinMetodo ? "Falta elegir el método de facturación" : pr.precio > 0 ? null : "No tiene precio"
      } catch { motivo = "No tiene precio" }
    }
    if (motivo) afuera.push({ articulo_id: i.articulo_id, motivo })
    return !motivo
  })
  if (!items.length) {
    const unico = new Set(afuera.map((a) => a.motivo))
    throw new RechazoNegocio(unico.size === 1 ? `No se pudo cargar ningún artículo: ${afuera[0]!.motivo.toLowerCase()}.` : "No se pudo cargar ningún artículo del pedido.", "SIN_ARTICULOS", { afuera })
  }
  return { items, afuera }
}

async function aplicarPedido(ctx: CtxOutbox, m: { payload: PayloadPedido; capturado_at: string; idempotency_key: string; device_id: string; tipo: string; app_version?: string }) {
  const p = m.payload
  const sesion = await sesionVendedor(ctx)
  const cliente = await exigirClienteDelVendedor(ctx, sesion.vendedorIds, p.cliente_id)
  // ¿Ya existe? (reintento tras un corte, re-edición de un pedido que sí había llegado, o uno
  // que está levantando el otro vendedor). Si no se puede saber, queda pendiente en el equipo.
  const u = await ubicarPedido(ctx, sesion.vendedorIds, cliente, { local_id: p.local_id, pedido_id: p.pedido_id || (p.en_vivo && p.pedido_vivo_id) || null, fijo: !!p.pedido_id })
  try {
    return await guardarPedido(ctx, m, sesion, u)
  } finally {
    await u.soltar()
  }
}

async function guardarPedido(
  ctx: CtxOutbox, m: { payload: PayloadPedido; capturado_at: string; idempotency_key: string; device_id: string; tipo: string; app_version?: string },
  sesion: { vendedorIds: string[] }, { ped: previo, soy }: Ubicado,
) {
  const p = m.payload
  let pedidoId: string | null = previo?.id ?? p.pedido_id ?? (soy ? null : (p.en_vivo && p.pedido_vivo_id) || null)
  let obsActual: string | null = null
  let estadoPrevio: string | null = null
  let listaActualPedido: string | null = null
  let listasActualesPedido: string[] = []
  /** Se está CERRANDO un carrito que ya estaba arriba "en_venta" (no es una edición) */
  let cierraCarrito = false
  if (pedidoId) {
    const { data: ped } = await ctx.supabase.from("pedidos").select("id, numero_pedido, total, estado, vendedor_id, cliente_id, eliminado_at, observaciones, lista_precio_pedido_id, lista_limpieza_pedido_id, lista_perf0_pedido_id, lista_perf_plus_pedido_id").eq("id", pedidoId).maybeSingle()
    if (!ped || ped.eliminado_at || ped.estado === "eliminado" || esDescartadoPorVendedor(ped)) {
      throw new RechazoNegocio(
        p.acepta_parcial ? "La oficina eliminó este pedido. Lo que cargaste sigue entero en este equipo: lo podés mandar como pedido nuevo." : "El pedido fue eliminado: los cambios no se aplicaron.",
        "PEDIDO_ELIMINADO",
      )
    }
    if (ped.cliente_id !== p.cliente_id) throw new RechazoNegocio("El pedido es de otro cliente.")
    obsActual = ped.observaciones
    estadoPrevio = ped.estado
    if (!esPedidoEditable(ped.estado)) {
      // Reintento de una confirmación que SÍ había llegado (se perdió la respuesta y el depósito
      // ya lo terminó): el pedido está entero, no hay nada que rechazar ni que tocar
      const renglones = await renglonesDelPedido(ctx, ped.id, soy)
      if (p.en_vivo && mismosRenglones(renglones, p.items)) {
        if (soy) await registrarEquipo(ctx, p.local_id, ped.id, soy, true)
        return { pedido_id: ped.id, numero_pedido: ped.numero_pedido, total: Number(ped.total) || 0, creado: false, confirmado: true, renglones, afuera: [], sacados: [] }
      }
    }
    if (!esPedidoEditable(ped.estado) && soy && !p.pedido_id) {
      const n = ped.numero_pedido ? ` Nº ${ped.numero_pedido}` : ""
      throw new RechazoNegocio(`El pedido${n} que compartís ya está ${(ESTADO_LABEL[ped.estado] || ped.estado).toLowerCase()} y no se le puede sumar nada. Lo que faltó sigue en este equipo: tocá Editar para mandarlo como pedido nuevo.`, "PEDIDO_CERRADO", { compartido: true, renglones: await renglonesDelPedido(ctx, ped.id, soy) })
    }
    if (!esPedidoEditable(ped.estado)) throw new RechazoNegocio(motivoBloqueo(ped.estado) || "El pedido ya no se puede modificar.", "PEDIDO_CERRADO")
    cierraCarrito = ped.estado === "en_venta" && p.confirmar !== false
    listaActualPedido = ped.lista_precio_pedido_id ?? null
    listasActualesPedido = [ped.lista_limpieza_pedido_id, ped.lista_perf0_pedido_id, ped.lista_perf_plus_pedido_id].filter(Boolean)
  }

  /** Condiciones a aplicar sobre un pedido que ya está: en uno compartido, solo las que cambió este vendedor */
  const condAplicar: CondPedido = soy ? condTocada(p.cond, p.cond_base) : p.cond ?? {}
  const obsAplicar = soy ? fusionarObs(obsActual, p.observaciones, p.obs_base) : p.observaciones ?? ""

  // Lista "solo este pedido": solo las del vendedor (Neco + las de sus viajantes).
  // La que el pedido ya tenía (p. ej. puesta desde el ERP) se acepta al editar.
  const listaPedida = limpiarCentinela(p.cond?.lista_precio_pedido_id) || null
  const segsPedido = segsDelPayload(p.cond)
  const listasSeg = [segsPedido.lista_limpieza_pedido_id, segsPedido.lista_perf0_pedido_id, segsPedido.lista_perf_plus_pedido_id]
    .filter((x): x is string => !!x && !listasActualesPedido.includes(x))
  if ((listaPedida && listaPedida !== listaActualPedido) || listasSeg.length) {
    const permitidas = await listasPermitidasVendedor(ctx, sesion.vendedorIds)
    if ((listaPedida && listaPedida !== listaActualPedido && !permitidas.includes(listaPedida)) || listasSeg.some((l) => !permitidas.includes(l))) {
      throw new RechazoNegocio("La lista elegida no está habilitada para vos: se asigna desde el ERP.")
    }
  }

  // Precios: los vigentes cuando el vendedor los vio (mismo motor, insumos reconstruidos).
  // TOPE de 24 hs: con precios más viejos que eso al capturar, rige el precio del sistema
  // al INGRESAR el pedido y la diferencia con lo que mostró el equipo es esperable (la app
  // se lo avisó con un cartel): no es una alerta de integridad. lib/vendedor/vigencia-precios.ts
  const { vigenciaAt, garantizada } = vigenciaDelPedido(m.capturado_at, p.precios_al)
  const articuloIds = [...new Set(p.items.map((i) => i.articulo_id))]
  const reconstruido = await insumosAFecha(ctx.admin, p.cliente_id, articuloIds, vigenciaAt)
  const articulos = new Map<string, any>(reconstruido.articulos.map((a: any) => [a.id, a]))
  if (!p.acepta_parcial && articuloIds.some((id) => !articulos.has(id))) throw new RechazoNegocio("Hay artículos del pedido que ya no existen en el catálogo.")
  // Nunca un pedido nuevo sin lista de precios (regla del dueño, 06/10/2026)
  const cli = reconstruido.insumos.cliente as Record<string, any>
  const tieneLista = !!(listaPedida || listasSeg.length || cli?.lista_precio_id || cli?.lista_limpieza_id || cli?.lista_perf0_id || cli?.lista_perf_plus_id)
  // Cerrar un pedido que subió en vivo exige lo mismo que crearlo entero
  const exigeCompleto = !pedidoId || (!!p.en_vivo && cierraCarrito)
  if (exigeCompleto && !tieneLista) throw new RechazoNegocio(MSG_SIN_LISTA)
  const apkVieja = esApkVendedorVieja(m.app_version)
  const overrides = apkVieja ? compatOverridesApkVieja(overridesDe(p.cond), cli) : overridesDe(p.cond)
  // Regla del dueño (09/10/2026): ni lista ni método en blanco, en NINGÚN segmento del pedido.
  // Antes el método vacío se cotizaba "Final" sin avisar. Mismo cálculo que hace la app
  // antes de dejar confirmar (motor compartido): acá es la red de seguridad.
  let items = p.items
  const afuera: ItemAfuera[] = []
  if (p.acepta_parcial) {
    const s = separarItems(p, articulos, exigeCompleto ? prepararMotorCliente(reconstruido.insumos, overrides) : null)
    items = s.items
    afuera.push(...s.afuera)
  } else if (exigeCompleto) {
    const motor = prepararMotorCliente(reconstruido.insumos, overrides)
    const falta = faltaListaMetodo(p.items.map((i) => {
      const a = articulos.get(i.articulo_id)
      try { return a ? motor.precio(a) : null } catch { return null }
    }))
    if (falta) throw new RechazoNegocio(mensajeFaltaListaMetodo(falta))
  }
  const verificacion = !garantizada ? null : await verificarPreciosCapturados(ctx.admin, {
    clienteId: p.cliente_id,
    capturadoAt: vigenciaAt,
    overrides,
    items: items.filter((i) => !i.precio_fijo).map((i) => ({ articulo_id: i.articulo_id, precio: Number(i.precio) })),
    contexto: { usuarioId: ctx.sesion.user.id, deviceId: m.device_id, idempotencyKey: m.idempotency_key, tipo: m.tipo },
    precargado: reconstruido,
  })

  const captura: CapturaPedido = {
    clienteId: p.cliente_id,
    vigenciaAt,
    insumos: reconstruido.insumos,
    articulos,
    localId: p.local_id,
    fecha: fechaArgentina(m.capturado_at),
    ...(soy ? { vendedorId: soy.yo } : {}),
  }

  const creado = !pedidoId
  // Revisión de oficina (decisión del dueño, 09/10/2026): el primer pedido de un cliente que
  // el vendedor DIO DE ALTA EN LA CALLE nace "en_revision": depósito no lo ve hasta que la
  // oficina revisa cliente y pedido y lo pasa a "pendiente".
  // Juan 14/11/2026: SOLO esos. Antes entraba cualquier cliente sin pedidos vivos en el
  // sistema: los de la cartera vieja (historial en "sistema viejo" eliminado, o sin pedidos
  // todavía) caían en revisión siempre (002151, LI LIJUAN).
  // 15/12/2026: igual para el que ya estaba arriba "en_venta" y se confirma ahora.
  const estadoInicial: "pendiente" | "en_revision" =
    (creado || cierraCarrito) && (await esPrimerPedidoDeAltaEnLaCalle(ctx, p.cliente_id, pedidoId)) ? "en_revision" : "pendiente"
  const cambios = (): CambioRenglon[] => items.map((i) => ({ articulo_id: i.articulo_id, cantidad: Number(i.cantidad), detalle_id: i.detalle_id }))
  /** Deja el pedido IGUAL a lo que mandó el equipo. Con la app nueva, lo que no puede entrar queda afuera. */
  const igualarRenglones = async (id: string) => {
    const no = await fusionarEnPedido(ctx, id, cambios(), soy, { completo: true, estricto: !p.acepta_parcial })
    if (!no.length) return
    afuera.push(...no)
    items = items.filter((i) => !no.some((a) => a.articulo_id === i.articulo_id))
    if (!items.length) throw new RechazoNegocio(`No se pudo cargar ningún artículo: ${no[0]!.motivo}`, "SIN_ARTICULOS", { afuera })
  }
  /** El pedido pasa a la oficina SOLO si entró entero. Si no, sigue "en_venta" y el equipo lo conserva. */
  const exigirEntero = async (id: string) => {
    for (let vuelta = 0; ; vuelta++) {
      if (mismosRenglones(await renglonesDelPedido(ctx, id, soy), items)) return
      if (vuelta === 1) throw new RechazoNegocio("El pedido no entró completo en el sistema. Sigue entero en este equipo: tocá Reintentar.", "INCOMPLETO")
      await igualarRenglones(id)
    }
  }
  // Lo que cargó la oficina y no está en el carrito: se saca (manda la app) y se le cuenta al vendedor
  const conocidos = new Set([...p.items.map((i) => i.articulo_id), ...(p.quitados ?? [])])
  const sacados = pedidoId && p.acepta_parcial
    ? (await renglonesDelPedido(ctx, pedidoId, soy)).filter((r) => !conocidos.has(r.articulo_id)).map((r) => ({ articulo_id: r.articulo_id, descripcion: r.descripcion, cantidad: r.cantidad }))
    : []
  // Compartido: este vendedor ya terminó con este pedido, lo próximo que cargue es otro. Se anota
  // ANTES del cambio de estado, que es con lo que se entera el teléfono del otro.
  const yaTermino = async (id: string) => { if (soy) await registrarEquipo(ctx, p.local_id, id, soy, true) }
  const resultado = await conCaptura(captura, async () => {
   try {
    if (!pedidoId) {
      const pedido: any = await createPedido({
        cliente_id: p.cliente_id,
        items: items.map((i) => ({ producto_id: i.articulo_id, cantidad: Number(i.cantidad), precio_unitario: 0, descuento: 0 })),
        observaciones: p.observaciones || undefined,
        // Nace "en_venta" y pasa a la oficina recién cuando está entero: createPedido no es
        // transaccional y, si se cortaba a la mitad, quedaba un pendiente que parecía completo
        estado_inicial: "en_venta",
        ...overrides,
        ...(Array.isArray(p.cond?.mercaderia_bonificada) && p.cond!.mercaderia_bonificada!.length ? { mercaderia_bonificada: p.cond!.mercaderia_bonificada! } : {}),
      })
      pedidoId = pedido.id as string
      if (soy) await registrarEquipo(ctx, p.local_id, pedidoId, soy)
      // Si se cortó antes de acá, el reintento lo encuentra "en_venta" (movil_local_id), completa
      // los renglones que falten y lo confirma por la rama de abajo.
      await exigirEntero(pedidoId)
      await yaTermino(pedidoId)
      const { error } = await ctx.supabase.from("pedidos").update({ estado: estadoInicial }).eq("id", pedidoId).eq("estado", "en_venta")
      if (error) throw error
      return { numero_pedido: pedido.numero_pedido as string | null, total: Number(pedido.total) }
    }
    if (p.en_vivo) {
      if (cierraCarrito) {
        // La ficha se congela y el pedido se fecha AL CONFIRMAR, como cuando se creaba entero
        const { snapshot } = await leerFichaComercial(ctx.supabase, p.cliente_id)
        const { error } = await ctx.supabase.from("pedidos").update({ condiciones_cliente: snapshot, fecha: fechaArgentina(m.capturado_at) }).eq("id", pedidoId)
        if (error) throw error
      }
      // Lo que no va se saca ANTES de mover condiciones: un artículo sin precio haría fallar el repreciado
      const van = new Set(items.map((i) => i.articulo_id))
      for (const r of await renglonesDelPedido(ctx, pedidoId, soy)) if (!van.has(r.articulo_id)) await eliminarItemPedido(r.detalle_id, pedidoId, { deVendedor: true })
      if (!p.sin_cambios?.cond) await alinearCondicionesVivo(ctx, pedidoId, p.cliente_id, condAplicar, soy)
      await igualarRenglones(pedidoId)
      await alinearRegalos(ctx, pedidoId, p.cond, !p.sin_cambios?.cond, soy, p.cond_base)
      await exigirEntero(pedidoId)
      await yaTermino(pedidoId)
      const r = await confirmarPedidoVendedor(pedidoId, {
        ...(p.sin_cambios?.obs ? {} : { observaciones: obsAplicar }),
        a_revision: estadoInicial === "en_revision",
      })
      return { numero_pedido: r.numero_pedido, total: Number(r.total) }
    }
    if (apkVieja) {
      // Misma compatibilidad al editar: la ficha por segmento se fija en el pedido
      const segCols: Record<string, any> = {}
      for (const [, , listaPed, metodoPed] of SEGS_COMPAT) {
        if ((overrides as any)[listaPed]) segCols[listaPed] = (overrides as any)[listaPed]
        if ((overrides as any)[metodoPed]) segCols[metodoPed] = (overrides as any)[metodoPed]
      }
      if (Object.keys(segCols).length) await ctx.supabase.from("pedidos").update(segCols).eq("id", pedidoId)
    }
    if (soy) await aplicarTocadas(pedidoId, condAplicar)
    else await aplicarCondicionesPedidoVendedor(pedidoId, {
      metodo_facturacion_pedido: p.cond?.metodo_facturacion_pedido || null,
      lista_precio_pedido_id: p.cond?.lista_precio_pedido_id || null,
      bonif_pedido: p.cond?.bonif_pedido || null,
      // Por segmento: solo si la app los mandó (APK ≥ 0.4.11 y tocados en "Confirmar pedido")
      ...segsPedido,
    })
    await igualarRenglones(pedidoId)
    await exigirEntero(pedidoId)
    if (p.confirmar === false) {
      const { data: ped } = await ctx.supabase.from("pedidos").select("numero_pedido, total").eq("id", pedidoId).maybeSingle()
      return { numero_pedido: (ped?.numero_pedido ?? null) as string | null, total: Number(ped?.total) || 0 }
    }
    await yaTermino(pedidoId)
    const r = await confirmarPedidoVendedor(pedidoId, {
      observaciones: obsAplicar,
      ...(soy ? {} : { metodo_facturacion_pedido: p.cond?.metodo_facturacion_pedido || "" }),
      a_revision: estadoInicial === "en_revision",
    })
    return { numero_pedido: r.numero_pedido, total: Number(r.total) }
   } catch (e) {
    // Regla de negocio (sin lista, etc.): rechazo definitivo, nunca reintento eterno
    if (esErrorReglaPedido(e)) throw new RechazoNegocio(e.message)
    throw e
   }
  })
  if (p.confirmar === false && estadoPrevio !== "en_venta") await yaTermino(pedidoId!)

  // Condición de pago solo este pedido (fase 4): pisa la copiada de la ficha. Best effort:
  // si algo falla el pedido igual queda tomado (con la condición de la ficha).
  // (Pedido en vivo que ya estaba arriba: la aplicó alinearCondicionesVivo, si cambió.)
  const condPago = (creado ? p.cond : condAplicar)?.condicion_pago_pedido
  if (condPago && typeof condPago === "object" && (creado || !p.en_vivo)) {
    await guardarCondicionPago(ctx, pedidoId!, condPago)
  }

  // Levantado desde un viaje del calendario: queda en ese viaje. Si ya no se puede (salió,
  // está en otro), el pedido queda suelto (la oficina lo asigna) y se avisa el motivo.
  let viaje: { asignado: boolean; motivo?: string } | undefined
  if (esUuid(p.viaje_id)) {
    // ctx.admin: lectura del viaje y alta de viaje_id con los filtros de asignarPedidoAlViaje
    const r = await asignarPedidoAlViaje(ctx.supabase, ctx.admin, sesion.vendedorIds, pedidoId!, p.viaje_id!)
    viaje = r.ok ? { asignado: true } : { asignado: false, motivo: r.motivo }
  }

  return {
    pedido_id: pedidoId,
    ...(viaje ? { viaje } : {}),
    numero_pedido: resultado.numero_pedido,
    total: resultado.total,
    creado,
    ...(creado || cierraCarrito ? { estado: estadoInicial } : {}),
    precios_garantizados: garantizada,
    precios_verificados: verificacion ? verificacion.ok : null,
    /** Con esto el equipo comprueba que el pedido está entero antes de borrar su copia */
    confirmado: p.confirmar !== false,
    renglones: await renglonesDelPedido(ctx, pedidoId!, soy),
    afuera,
    sacados,
    replica: await parches(
      () => parchePedido(ctx, pedidoId!),
      () => parcheCliente(ctx, p.cliente_id),
      ...(viaje?.asignado ? [() => parcheViaje(ctx, p.viaje_id!)] : []),
    ),
  }
}

const pedidoCrear: HandlerDef<PayloadPedido> = {
  tipo: "pedido.crear",
  roles: ROLES,
  validar: (p) => validarPedido({ ...p, pedido_id: null }),
  aplicar: (ctx, m) => aplicarPedido(ctx, { ...m, payload: { ...m.payload, pedido_id: null } }),
}

const pedidoEditar: HandlerDef<PayloadPedido> = {
  tipo: "pedido.editar",
  roles: ROLES,
  validar: (p) => (esUuid(p?.pedido_id) ? validarPedido(p) : "Pedido inválido"),
  aplicar: (ctx, m) => aplicarPedido(ctx, m),
}

const pedidoEliminar: HandlerDef<{ pedido_id: string }> = {
  tipo: "pedido.eliminar",
  roles: ROLES,
  validar: (p) => (esUuid(p?.pedido_id) ? null : "Pedido inválido"),
  async aplicar(ctx, m) {
    const { vendedorIds } = await sesionVendedor(ctx)
    const { data: ped } = await ctx.supabase.from("pedidos").select("id, estado, vendedor_id, vendedor2_id, vendedores_ids, cliente_id").eq("id", m.payload.pedido_id).maybeSingle()
    if (!ped) return { ya_eliminado: true, replica: [{ dataset: "vendedor_pedidos", upserts: [], deletes: [m.payload.pedido_id] }] }
    if (!ctx.sesion.roles.includes("admin") && !esMio(vendedorIds, ped)) throw new RechazoNegocio("El pedido no está asignado a vos.")
    const soy = quienSoy(vendedorIds, ped)
    if (ped.estado !== "eliminado") {
      if (!esPedidoEditable(ped.estado)) throw new RechazoNegocio(motivoBloqueo(ped.estado) || "El pedido ya no se puede eliminar.")
      try {
        if (soy) await sacarLoMio(ctx, ped, soy, null)
        else await softDeletePedido(ped.id)
      } catch (e: any) {
        // Única regla de negocio propia de softDeletePedido: comprobante vivo
        if (/comprobante/i.test(e?.message || "")) throw new RechazoNegocio(e.message)
        throw e
      }
    }
    return { replica: await parches(() => parchePedido(ctx, ped.id), () => parcheCliente(ctx, ped.cliente_id)) }
  },
}

// ─── Clientes ────────────────────────────────────────────────────────────────

const clienteCrear: HandlerDef<Record<string, any>> = {
  tipo: "cliente.crear",
  roles: ROLES,
  validar: (p) => (esUuid(p?.id) && String(p?.nombre || p?.razon_social || "").trim() ? null : "Datos del cliente incompletos"),
  async aplicar(ctx, m) {
    const { data: previo } = await ctx.admin.from("clientes").select("id").eq("id", m.payload.id).maybeSingle()
    if (!previo) {
      // La ruta rechaza un CUIT inválido. Un alta offline de una APK vieja (sin validar el
      // CUIT) no debe perder el cliente ni trabar sus pedidos: se crea sin CUIT y oficina
      // lo completa en la ficha.
      const body = errorCuit(m.payload.cuit) ? { ...m.payload, cuit: null } : m.payload
      await llamarRuta(clientesPOST, ctx, {
        ruta: "/api/vendedor/clientes",
        method: "POST",
        body,
        rechazo: (status, body) => (status === 409 ? `${body?.error || "Ya existe un cliente con ese CUIT"}. Buscalo en tu cartera o pedile a oficina que te lo asigne.` : null),
      })
    }
    return { cliente_id: m.payload.id, replica: await parches(() => parcheCliente(ctx, m.payload.id)) }
  },
}

/** Compare-and-set por campo (MOBILE.md §6): lo que otro cambió mientras tanto NO se pisa. */
const clienteEditar: HandlerDef<{ cliente_id: string; cambios: Record<string, { antes: unknown; despues: unknown }> }> = {
  tipo: "cliente.editar",
  roles: ROLES,
  validar: (p) => (esUuid(p?.cliente_id) && p?.cambios && typeof p.cambios === "object" && Object.keys(p.cambios).length ? null : "Cambios inválidos"),
  async aplicar(ctx, m) {
    const { cliente_id, cambios } = m.payload
    const campos = Object.keys(cambios)
    const { data: actual } = await ctx.supabase.from("clientes").select("*").eq("id", cliente_id).maybeSingle()
    if (!actual) throw new RechazoNegocio("El cliente ya no existe o no está asignado a vos.")
    const igual = (a: unknown, b: unknown) => (a ?? "") === (b ?? "") || String(a ?? "").trim() === String(b ?? "").trim()
    const aplicables: Record<string, unknown> = {}
    const pisados: string[] = []
    for (const c of campos) {
      if (igual(actual[c], cambios[c]!.despues)) continue // ya está como lo quería
      if (igual(actual[c], cambios[c]!.antes)) aplicables[c] = cambios[c]!.despues
      else pisados.push(c)
    }
    // CUIT inválido (APK vieja sin validación): se aplica el resto y el CUIT no
    const cuitInvalido = "cuit" in aplicables && !!errorCuit(aplicables.cuit as string)
    if (cuitInvalido) delete aplicables.cuit
    if (Object.keys(aplicables).length) {
      await llamarRuta(clientePATCH, ctx, { ruta: `/api/vendedor/cliente/${cliente_id}`, method: "PATCH", params: { id: cliente_id }, body: aplicables })
    }
    const replica = await parches(() => parcheCliente(ctx, cliente_id))
    if (cuitInvalido) {
      throw new RechazoNegocio(`El CUIT ${String(cambios.cuit?.despues ?? "")} no es válido: no se guardó (el resto de los cambios sí). Corregilo en la ficha.`, "cas_parcial")
    }
    if (pisados.length) {
      // Lo aplicable quedó aplicado; el rechazo informa qué NO se tocó
      throw new RechazoNegocio(`Otra persona cambió ${pisados.join(", ")} mientras estabas sin señal: esos campos no se modificaron. Revisá la ficha.`, "cas_parcial")
    }
    return { replica }
  },
}

const clienteBonificaciones: HandlerDef<{ cliente_id: string; viajante?: Record<string, number>; mercaderia?: Record<string, number> }> = {
  tipo: "cliente.bonificaciones",
  roles: ROLES,
  validar: (p) => (esUuid(p?.cliente_id) && (p.viajante || p.mercaderia) ? null : "Bonificaciones inválidas"),
  async aplicar(ctx, m) {
    const { cliente_id, ...body } = m.payload
    await llamarRuta(bonificacionesPUT, ctx, { ruta: `/api/vendedor/cliente/${cliente_id}/bonificaciones`, method: "PUT", params: { id: cliente_id }, body })
    return { replica: await parches(() => parcheCliente(ctx, cliente_id)) }
  },
}

// ─── Cobros y devoluciones ───────────────────────────────────────────────────

/**
 * Cheques repetidos (27/11/2026, cobro de GENTILI): no dos cheques con el mismo número del
 * mismo cliente salvo bancos distintos (banco normalizado). Dentro del cobro y contra los
 * cheques ya cargados del cliente. Un REINTENTO del mismo cobro (ya creó su pago) no se
 * controla: sus cheques son los suyos.
 */
async function controlarChequesRepetidos(ctx: CtxOutbox, payload: Record<string, any>, idemKey: string) {
  const cheques: Array<{ banco?: string; numero_cheque?: string; tipo?: string }> = (payload.metodos || []).filter((m: any) => m?.tipo === "cheque")
  if (!cheques.length) return
  const enElCobro = chequesRepetidos(cheques)
  if (enElCobro.length) throw new RechazoNegocio(`El cheque ${cheques[enElCobro[0]!]!.numero_cheque} está dos veces en este cobro.`, "CHEQUE_REPETIDO")

  const clienteIds: string[] = [...new Set<string>((payload.clientes || []).map((c: any) => c.cliente_id).filter(esUuid))]
  if (!clienteIds.length) return
  // ¿Reintento? (mismas claves que arma POST /api/viajante/cobro por cliente)
  const claves = clienteIds.length === 1 ? [idemKey] : clienteIds.map((_, i) => idemKey.slice(0, 14) + "e" + idemKey.slice(15, 34) + String(10 + i))
  const { data: previo } = await ctx.admin.from("pagos_clientes").select("id").in("idempotency_key", claves).limit(1)
  if (previo?.length) return

  const { data: yaCargados, error } = await ctx.admin
    .from("cheques")
    .select("banco, numero, estado, cliente_origen_id")
    .in("cliente_origen_id", clienteIds)
    .limit(2000)
  if (error) throw new Error(`cheques del cliente: ${error.message}`)
  for (const ch of cheques) {
    const igual = (yaCargados || []).find((y: any) => !/^ANULAD/i.test(y.estado || "") && mismoCheque({ banco: y.banco, numero: y.numero }, { banco: ch.banco, numero: ch.numero_cheque }))
    if (igual) throw new RechazoNegocio(`El cheque ${ch.numero_cheque} (${igual.banco}) ya está cargado para este cliente: no se carga dos veces.`, "CHEQUE_REPETIDO")
  }
}

/** Payload = body de POST /api/viajante/cobro (la clave de idempotencia es la de la operación). */
const cobroRegistrar: HandlerDef<Record<string, any>> = {
  tipo: "cobro.registrar",
  roles: ROLES,
  validar: (p) => (Array.isArray(p?.clientes) && p.clientes.length && Array.isArray(p?.metodos) && p.metodos.length ? null : "Cobro incompleto"),
  async aplicar(ctx, m) {
    // Fotos capturadas SIN señal: viajan en base64 dentro del cobro (fotos_pendientes) y
    // se suben acá, antes de registrar, para que queden en pago_comprobantes como las demás.
    const { fotos_pendientes, ...resto } = m.payload
    await controlarChequesRepetidos(ctx, m.payload, m.idempotency_key)
    const subidas = await subirFotosPendientes(ctx.admin, fotos_pendientes)
    const comprobante_urls = [...(Array.isArray(resto.comprobante_urls) ? resto.comprobante_urls : []), ...subidas.map((f) => f.url)]
    const r = await llamarRuta(cobroPOST, ctx, { ruta: "/api/viajante/cobro", method: "POST", body: { ...resto, comprobante_urls, idempotency_key: m.idempotency_key } })
    const clienteIds: string[] = [...new Set<string>(m.payload.clientes.map((c: any) => c.cliente_id).filter(esUuid))]
    return { ...r, replica: await parches(...clienteIds.map((id) => () => parcheCliente(ctx, id)), () => parcheBilletera(ctx)) }
  },
}

const cobroAnular: HandlerDef<{ pago_id: string; cliente_id: string }> = {
  tipo: "cobro.anular",
  roles: ROLES,
  validar: (p) => (esUuid(p?.pago_id) && esUuid(p?.cliente_id) ? null : "Cobro inválido"),
  async aplicar(ctx, m) {
    const { pago_id, cliente_id } = m.payload
    const { data: pago } = await ctx.supabase.from("pagos_clientes").select("id, estado").eq("id", pago_id).maybeSingle()
    // Ya anulado (reintento tras un corte): éxito, no un rechazo
    if (pago && pago.estado !== "anulado") {
      await llamarRuta(cobroDELETE, ctx, { ruta: `/api/viajante/cobro/${pago_id}`, method: "DELETE", params: { id: pago_id } })
    }
    return { replica: await parches(() => parcheCliente(ctx, cliente_id)) }
  },
}

/** Payload = body de POST /api/viajante/devolucion + `id` generado en el equipo. */
const devolucionRegistrar: HandlerDef<Record<string, any>> = {
  tipo: "devolucion.registrar",
  roles: ROLES,
  validar: (p) => (esUuid(p?.id) && esUuid(p?.cliente_id) && Array.isArray(p?.items) && p.items.length ? null : "Devolución incompleta"),
  async aplicar(ctx, m) {
    const { data: previa } = await ctx.admin.from("devoluciones").select("id, numero_devolucion").eq("id", m.payload.id).maybeSingle()
    const r = previa
      ? { devolucion_id: previa.id, numero_devolucion: previa.numero_devolucion }
      : await llamarRuta(devolucionPOST, ctx, { ruta: "/api/viajante/devolucion", method: "POST", body: m.payload })
    return { ...r, replica: await parches(() => parcheCliente(ctx, m.payload.cliente_id)) }
  },
}

// ─── Viajes ──────────────────────────────────────────────────────────────────

async function parcheViaje(ctx: CtxOutbox, id: string): Promise<ParcheReplica> {
  const fila = await cargarViajeVendedor(ctx, id)
  // El detalle del calendario trae el resumen del viaje en `viaje` (lib/vendedor/viajes-reparto.ts)
  const resumen = (fila as any)?.viaje
  return { dataset: "vendedor_viajes", upserts: fila ? [{ ...fila, resumen }] : [], deletes: fila ? [] : [id] }
}

const viajeCrear: HandlerDef<Record<string, any>> = {
  tipo: "viaje.crear",
  roles: ROLES,
  validar: (p) => (esUuid(p?.id) && p?.fecha_inicio && Array.isArray(p?.zona_ids) && p.zona_ids.length ? null : "Viaje incompleto"),
  async aplicar(ctx, m) {
    const { data: previo } = await ctx.admin.from("viajes").select("id").eq("id", m.payload.id).maybeSingle()
    // 03/11/2026: los viajes los programa la oficina (calendario). Una APK vieja que todavía
    // crea un "levantamiento" recibe un rechazo claro; uno ya creado antes se completa igual.
    if (!previo) throw new RechazoNegocio("Los viajes los programa la oficina: actualizá la app y cargá los pedidos desde el viaje del calendario.", "VIAJES_LOS_PROGRAMA_OFICINA")
    else {
      // Alta cortada entre el viaje y sus zonas: completar (viaje_zonas no es transaccional en la web)
      const { data: vz } = await ctx.admin.from("viaje_zonas").select("zona_id").eq("viaje_id", m.payload.id)
      const tiene = new Set((vz || []).map((z: any) => z.zona_id))
      const faltan = (m.payload.zona_ids as string[]).filter((z) => !tiene.has(z))
      if (faltan.length) {
        const { error } = await ctx.admin.from("viaje_zonas").insert(faltan.map((zona_id) => ({ viaje_id: m.payload.id, zona_id })))
        if (error) throw error
      }
    }
    return { viaje_id: m.payload.id, replica: await parches(() => parcheViaje(ctx, m.payload.id)) }
  },
}

/** Valor ABSOLUTO (va / no va): reenviar es inocuo. */
const viajeClienteNoVa: HandlerDef<{ viaje_id: string; cliente_id: string; no_va: boolean }> = {
  tipo: "viaje.cliente_no_va",
  roles: ROLES,
  validar: (p) => (esUuid(p?.viaje_id) && esUuid(p?.cliente_id) && typeof p?.no_va === "boolean" ? null : "Datos inválidos"),
  async aplicar(ctx, m) {
    const { viaje_id, cliente_id, no_va } = m.payload
    await llamarRuta(viajePATCH, ctx, { ruta: `/api/vendedor/viajes/${viaje_id}`, method: "PATCH", params: { id: viaje_id }, body: { accion: "cliente_no_va", cliente_id, no_va } })
    return { replica: await parches(() => parcheViaje(ctx, viaje_id)) }
  },
}

/** Transición idempotente: completar dos veces = una. */
const viajeEstado: HandlerDef<{ viaje_id: string; estado: "completado" | "en_curso" }> = {
  tipo: "viaje.estado",
  roles: ROLES,
  validar: (p) => (esUuid(p?.viaje_id) && ["completado", "en_curso"].includes(p?.estado) ? null : "Estado inválido"),
  async aplicar(ctx, m) {
    const { viaje_id, estado } = m.payload
    await llamarRuta(viajePATCH, ctx, { ruta: `/api/vendedor/viajes/${viaje_id}`, method: "PATCH", params: { id: viaje_id }, body: { accion: "estado", estado } })
    return { replica: await parches(() => parcheViaje(ctx, viaje_id)) }
  },
}

// ─── Retiro de efectivo (cuenta personal, regla del dueño 19/10/2026) ─────────

/**
 * El vendedor retira efectivo de lo que tiene en la mano (también sin señal). Misma función
 * que POST /api/vendedor/retiro (lib/cuenta-corriente/retiro.ts): se debita en su cuenta
 * personal y baja la plata de la empresa que tiene que rendir. Idempotente por la clave de
 * la operación. Sin cuenta vinculada o pidiendo más efectivo del que tiene: rechazo definitivo.
 */
const retiroRegistrar: HandlerDef<{ monto: number; observaciones?: string | null }> = {
  tipo: "retiro.registrar",
  roles: ROLES,
  validar: (p) => (Number(p?.monto) > 0 && Number.isFinite(Number(p?.monto)) ? null : "Monto de retiro inválido"),
  async aplicar(ctx, m) {
    const { vendedorIds } = await sesionVendedor(ctx)
    try {
      const r = await registrarRetiro(ctx.supabase, {
        usuarioId: ctx.sesion.user.id,
        vendedorIds,
        monto: Number(m.payload.monto),
        observaciones: m.payload.observaciones || null,
        idempotencyKey: m.idempotency_key,
      })
      return { ...r, replica: await parches(() => parcheBilletera(ctx)) }
    } catch (e) {
      if (e instanceof ErrorRetiro && e.status < 500) throw new RechazoNegocio(e.message, e.codigo)
      throw e
    }
  },
}

export const HANDLERS_VENDEDOR: HandlerDef[] = [
  pedidoCrear, pedidoEditar, pedidoEliminar,
  pedidoEnVivo, pedidoDescartarVivo,
  clienteCrear, clienteEditar, clienteBonificaciones,
  cobroRegistrar, cobroAnular, devolucionRegistrar,
  viajeCrear, viajeClienteNoVa, viajeEstado,
  retiroRegistrar,
]
