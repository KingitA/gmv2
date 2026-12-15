// Pedido EN VIVO (Juan, 15/12/2026): "a medida que vayan levantando el pedido me aparezca, si
// no hay señal que quede en la cola hasta que reciba señal el celular".
//
// De punta a punta: la cola REAL del equipo (IndexedDB), el servicio de la app y los handlers
// REALES del servidor (lib/mobile/outbox/vendedor.ts), contra una base en memoria. Lo único
// simulado es la base, las server actions de pedidos (mismas reglas, sin Postgres) y el motor.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { Outbox } from "../src/sync/outbox"
import type { Db } from "../src/db/idb"
import { apiFalsa, dbNueva } from "./helpers"
import { AlmacenBorradores, conArticulo, conCantidad, nuevoBorrador, sinArticulo, type Borrador } from "../../../apps/vendedor/src/datos/borradores"
import { PedidoEnVivo } from "../../../apps/vendedor/src/datos/en-vivo-servicio"
import { condConBajas, esEnVivo, opsDe, pedidoPerdido, situacion, type OpVivo } from "../../../apps/vendedor/src/datos/en-vivo"
import { condDesdePayload, condParaServidor } from "../../../apps/vendedor/src/datos/cond-servidor"
import { pedidosVisibles, sinLosQueSeEstanCargando } from "../../../apps/vendedor/src/datos/overlay"
import { borradorEnVenta } from "../../../apps/vendedor/src/pantallas/pedido-nuevo/Marco"
import { Respaldo } from "../../../apps/vendedor/src/datos/respaldo"
import { Escritor } from "../../../apps/vendedor/src/datos/escritor"
import { AlmacenGuardados, DIAS_DESCARTADOS } from "../../../apps/vendedor/src/datos/guardados"
import { recuperar, vigilarCola } from "../../../apps/vendedor/src/datos/recuperacion"
import { grupoDe, protegida, verificar } from "../../../apps/vendedor/src/datos/cola"
import { avisoInternet } from "../../../apps/vendedor/src/datos/resumen-cola"
import { Tanda } from "../../../apps/vendedor/src/datos/tanda"
import type { OpPedido, PedidoVendedor } from "../../../apps/vendedor/src/datasets"

// ─── Base en memoria ─────────────────────────────────────────────────────────

const base = vi.hoisted(() => {
  const S = { t: {} as Record<string, any[]>, n: 0, verificaciones: 0, viajes: [] as string[], turno: null as null | string, sinTurno: false, antesDe: null as null | ((que: string) => void) }
  // antesDe("renglon"): corta el servidor en el medio de los renglones; "confirmar": justo antes del cambio de estado
  const uuid = () => { S.n++; return `00000000-0000-4000-8000-${String(S.n).padStart(12, "0")}` }
  const tabla = (n: string) => (S.t[n] ??= [])
  // Lo justo de PostgREST que usan los handlers
  function from(nombre: string) {
    const filtros: Array<(f: any) => boolean> = []
    let cambio: any = null, borrar = false, contar = false, uno = false, tope = Infinity
    let orden: null | { c: string; desc: boolean } = null
    const valor = (f: any, c: string) => (c.includes("->>") ? f[c.split("->>")[0]!]?.[c.split("->>")[1]!] : f[c]) ?? null
    const q: any = {
      select(_c?: string, o?: any) { contar = !!o?.count; return q },
      eq(c: string, v: any) { filtros.push((f) => valor(f, c) === v); return q },
      neq(c: string, v: any) { filtros.push((f) => valor(f, c) !== v); return q },
      is(c: string, v: any) { filtros.push((f) => valor(f, c) === v); return q },
      order(c: string, o?: any) { orden = { c, desc: o?.ascending === false }; return q },
      upsert(v: any, o: any) { const f = tabla(nombre).find((x) => x[o.onConflict] === v[o.onConflict]); if (f) Object.assign(f, v); else tabla(nombre).push({ confirmado_at: null, ...v }); filtros.push((x) => x[o.onConflict] === v[o.onConflict]); return q },
      in(c: string, v: any[]) { filtros.push((f) => v.includes(valor(f, c))); return q },
      limit(x: number) { tope = x; return q },
      update(v: any) { cambio = v; return q },
      delete() { borrar = true; return q },
      insert(v: any) { const f = { id: uuid(), ...v }; tabla(nombre).push(f); filtros.push((x) => x === f); return q },
      maybeSingle() { uno = true; return q },
      single() { uno = true; return q },
      then(ok: any, mal: any) {
        let filas = tabla(nombre).filter((f) => filtros.every((x) => x(f)))
        if (cambio) for (const f of filas) Object.assign(f, cambio)
        if (borrar) S.t[nombre] = tabla(nombre).filter((f) => !filas.includes(f))
        if (nombre === "pedidos_detalle") filas = filas.map((f) => ({ ...f, articulos: tabla("articulos").find((a) => a.id === f.articulo_id) ?? null }))
        if (orden) filas = [...filas].sort((a, b) => String(a[orden!.c]).localeCompare(String(b[orden!.c])) * (orden!.desc ? -1 : 1))
        filas = filas.slice(0, tope).map((f) => ({ ...f }))
        return Promise.resolve(contar ? { count: filas.length, error: null } : { data: uno ? filas[0] ?? null : filas, error: null }).then(ok, mal)
      },
    }
    return q
  }
  // Las RPC de 20261215b_dos_vendedores.sql: el turno para crear el pedido compartido
  const rpc = async (fn: string, a: any) => {
    if (fn === "pedido_compartido_turno") {
      S.antesDe?.("turno")
      if (S.sinTurno || (S.turno && S.turno !== a.p_local)) return { data: false, error: null }
      S.turno = a.p_local
      return { data: true, error: null }
    }
    if (S.turno === a.p_local) S.turno = null
    return { data: null, error: null }
  }
  return { S, uuid, tabla, cliente: { from, rpc } }
})
const { S, uuid, tabla } = base

vi.mock("@/lib/actions/pedidos", async () => {
  const { capturaActual } = await vi.importActual<any>("../../../../lib/mobile/contexto-captura")
  const { ErrorReglaPedido, MSG_SIN_LISTA } = await import("../../../../lib/pedidos/errores")
  const { esPedidoEditable } = await import("../../../../lib/pedidos/estados")
  const { avisarCambioDeCantidad, confirmarEstadoEnVenta, dejarParaDevolver } = await vi.importActual<any>("../../../../lib/deposito/en-venta")
  const { tabla, uuid, S } = base
  const ped = (id: string) => tabla("pedidos").find((p) => p.id === id)
  const art = (id: string) => tabla("articulos").find((a) => a.id === id)
  const total = (id: string) => { ped(id).total = tabla("pedidos_detalle").filter((d) => d.pedido_id === id && !d.es_bonificado).reduce((s, d) => s + d.cantidad * art(d.articulo_id).precio, 0); return ped(id).total }
  const compartido = (cliente: string) => { const c = tabla("clientes").find((x) => x.id === cliente); return { vendedor_id: c?.vendedor_id ?? "vend", vendedor2_id: c?.vendedor2_id ?? null, vendedores_ids: [c?.vendedor_id ?? "vend", c?.vendedor2_id].filter(Boolean) } }
  const yo = () => capturaActual()?.vendedorId ?? null
  /** pedido_renglon_parte: cambia SOLO lo de este vendedor; devuelve la cantidad entera */
  const parte = (d: string, cantidad: number) => {
    const f = tabla("pedidos_detalle").find((x) => x.id === d)
    const p = { ...(f.vendedores ?? (f.cantidad > 0 ? { [ped(f.pedido_id).vendedor_id]: f.cantidad } : {})), [yo()]: cantidad }
    f.vendedores = Object.fromEntries(Object.entries(p).filter(([, n]) => Number(n) > 0))
    f.cantidad = Object.values(f.vendedores as Record<string, number>).reduce((s, n) => s + n, 0)
    return f.cantidad
  }
  /** Regla de exigirCargaDesdeLaApp: tocar un pedido de dos vendedores sin captura es un error nuestro */
  const exigirApp = (id: string) => { if (!yo() && ped(id)?.vendedor2_id && !capturaActual()?.localId) throw new ErrorReglaPedido("cargá desde la app") }
  const renglon = (pedido_id: string, articulo_id: string, cantidad: number) => {
    if (!(art(articulo_id)?.precio > 0)) throw new ErrorReglaPedido("sin precio")
    S.antesDe?.("renglon")
    tabla("pedidos_detalle").push({ id: uuid(), pedido_id, articulo_id, cantidad, es_bonificado: false, bonif_merc_origen: null, ...(yo() ? { vendedores: { [yo()]: cantidad } } : {}) })
  }
  const editable = (id: string) => { if (!esPedidoEditable(ped(id)?.estado)) throw new Error("no editable") }
  return {
    async createPedido(d: any) {
      const cap = capturaActual(d.cliente_id)
      if (cap?.localId && tabla("pedidos").some((p) => p.movil_local_id === cap.localId)) throw Object.assign(new Error("duplicate key"), { code: "23505" })
      for (const i of d.items) if (!(art(i.producto_id)?.precio > 0)) throw new ErrorReglaPedido(MSG_SIN_LISTA)
      const p = { id: uuid(), numero_pedido: `00${2000 + tabla("pedidos").length}`, cliente_id: d.cliente_id, ...compartido(d.cliente_id), created_at: String(S.n).padStart(9, "0"), movil_local_id: cap?.localId ?? null, estado: d.estado_inicial, observaciones: d.observaciones ?? null, eliminado_at: null, metodo_facturacion_pedido: d.metodo_facturacion_pedido ?? null, fecha: cap?.fecha, creado_con: d }
      tabla("pedidos").push(p)
      S.antesDe?.("renglones")
      for (const i of d.items) renglon(p.id, i.producto_id, i.cantidad)
      total(p.id)
      return p
    },
    async agregarItemPedido(id: string, a: string, c: number) {
      editable(id)
      const fila = yo() && tabla("pedidos_detalle").find((x) => x.pedido_id === id && x.articulo_id === a && !x.es_bonificado && x.cantidad > 0)
      if (fila) { S.antesDe?.("renglon"); parte(fila.id, c) } else { exigirApp(id); renglon(id, a, c) }
      total(id)
    },
    async actualizarCantidadItem(d: string, id: string, c: number, o: any = {}) { editable(id); if (yo()) parte(d, c); else { exigirApp(id); tabla("pedidos_detalle").find((x) => x.id === d).cantidad = c } if (o.deVendedor) await avisarCambioDeCantidad(base.cliente, d); total(id) },
    async eliminarItemPedido(d: string, id: string, o: any = {}) { editable(id); if (yo()) { if (parte(d, 0) > 0) return void total(id) } else exigirApp(id); if (!o.deVendedor || !(await dejarParaDevolver(base.cliente, d))) { const t = tabla("pedidos_detalle"); t.splice(t.findIndex((x) => x.id === d), 1) } total(id) },
    async agregarItemBonificado() {},
    async guardarCondicionesPedido(id: string, c: any) { ped(id).condiciones = c },
    async aplicarCondicionesPedidoVendedor(id: string, c: any) { editable(id); exigirApp(id); for (const k of ["metodo_facturacion_pedido", "lista_precio_pedido_id", "bonif_pedido"]) if (k in c) ped(id)[k] = k === "bonif_pedido" && ped(id).vendedor2_id ? { ...ped(id)[k], ...c[k] } : c[k]; ped(id).veces_cond = (ped(id).veces_cond ?? 0) + 1 },
    async confirmarPedidoVendedor(id: string, o: any) {
      editable(id)
      const p = ped(id)
      if (o.observaciones !== undefined) p.observaciones = o.observaciones || null
      S.antesDe?.("confirmar")
      if (p.estado === "en_venta") await confirmarEstadoEnVenta(base.cliente, id, !!o.a_revision)
      return { numero_pedido: p.numero_pedido, estado: p.estado, total: total(id) }
    },
    async softDeletePedido(id: string) { ped(id).estado = "eliminado"; ped(id).eliminado_at = "2026-12-15T12:00:00Z" },
  }
})
vi.mock("@/lib/utils", () => ({ nowArgentina: () => "2026-12-15T12:00:00-03:00" }))
vi.mock("@/lib/pricing/motor", async () => ({
  ...(await vi.importActual<any>("../../../../lib/pricing/motor")),
  prepararMotorCliente: (_i: any, o: any) => ({ precio: (a: any) => ({ precio: a.precio, segmento: "limpieza_bazar", sinLista: false, sinMetodo: !!a.pide_metodo && !o.metodo_facturacion_pedido }) }),
}))
vi.mock("@/lib/mobile/precios-integridad", () => ({
  insumosAFecha: async (_a: any, _c: string, ids: string[]) => ({ insumos: { cliente: { lista_precio_id: "neco", metodo_facturacion: "Factura" }, condicionesProveedor: [], condicionesMarca: [], bonificaciones: [] }, articulos: base.tabla("articulos").filter((a) => ids.includes(a.id)) }),
  verificarPreciosCapturados: async () => { base.S.verificaciones++; return { ok: true } },
}))
vi.mock("@/lib/pedidos/condiciones-pedido", () => ({ leerFichaComercial: async () => ({ snapshot: { congelada: true }, condicionesProveedor: [], condicionesMarca: [] }) }))
const VENDEDOR: Record<string, string> = { u1: "vend", u2: "vend2" }
const NOMBRES = [{ id: "vend", nombre: "Fabián" }, { id: "vend2", nombre: "Daniel" }]
/** Lo mismo que baja el dataset de pedidos para uno compartido (lib/mobile/sync/vendedor.ts) */
const filaDePedido = vi.hoisted(() => ({ de: null as any }))
vi.mock("@/lib/mobile/sync/vendedor", () => ({
  vendedorIdsDe: async (_s: any, uid: string) => [uid === "u2" ? "vend2" : "vend"], cargarClientesVendedor: async () => [], cargarCuentaCliente: async () => null,
  cargarPedidosVendedor: async (_c: any, mios: string[], ids: string[]) => ids.map((id) => filaDePedido.de(id, mios)).filter(Boolean),
  cargarViajeVendedor: async () => null, filasBilleteraCaja: async () => [],
}))
vi.mock("@/lib/vendedor/viajes-reparto", () => ({ asignarPedidoAlViaje: async (_s: any, _a: any, _v: any, pedidoId: string, viajeId: string) => { base.S.viajes.push(`${pedidoId}:${viajeId}`); return { ok: true } } }))
vi.mock("@/lib/vendedor/session", () => ({ listasPermitidasDe: () => ["neco"] }))
vi.mock("@/lib/cobranzas/fotos", () => ({ subirFotosPendientes: async () => [] }))
vi.mock("@/lib/cuenta-corriente/retiro", () => ({ ErrorRetiro: class extends Error {}, registrarRetiro: async () => ({}) }))
vi.mock("@/lib/mobile/outbox/rutas", async () => {
  const { RechazoNegocio } = await vi.importActual<any>("../../../../lib/mobile/outbox/tipos")
  return {
    llamarRuta: async (_h: any, _c: any, o: any) => {
      if (o.ruta === "/api/vendedor/clientes") {
        if (base.tabla("clientes").some((c) => c.cuit && c.cuit === o.body.cuit)) throw new RechazoNegocio("Ya existe un cliente con ese CUIT")
        base.tabla("clientes").push({ id: o.body.id, nombre: o.body.nombre, cuit: o.body.cuit, activo: true, vendedor_id: "vend", vendedor2_id: null, vendedores_ids: ["vend"] })
      }
      return {}
    },
  }
})
vi.mock("@/app/api/vendedor/clientes/route", () => ({ POST: null }))
vi.mock("@/app/api/vendedor/cliente/[id]/route", () => ({ PATCH: null }))
vi.mock("@/app/api/vendedor/cliente/[id]/bonificaciones/route", () => ({ PUT: null }))
vi.mock("@/app/api/vendedor/viajes/[id]/route", () => ({ PATCH: null }))
vi.mock("@/app/api/viajante/cobro/route", () => ({ POST: null }))
vi.mock("@/app/api/viajante/cobro/[id]/route", () => ({ DELETE: null }))
vi.mock("@/app/api/viajante/devolucion/route", () => ({ POST: null }))

// importActual: el tsc de mobile/ no tiene los tipos del ERP (Next, Supabase); esos archivos los chequea el del repo
const { HANDLERS_VENDEDOR } = await vi.importActual<any>("../../../../lib/mobile/outbox/vendedor")
const { vistaCompartida, seSuma, quienSoy, condTocada, fusionarObs } = await vi.importActual<any>("../../../../lib/pedidos/carrito-vivo")
const { esPedidoEditable } = await vi.importActual<any>("../../../../lib/pedidos/estados")
const { esDescartadoPorVendedor } = await vi.importActual<any>("../../../../lib/deposito/en-venta")
filaDePedido.de = (id: string, mios: string[]) => {
  const p = base.tabla("pedidos").find((x) => x.id === id)
  const soy = p && !p.eliminado_at ? quienSoy(mios, p) : null
  if (!soy) return null // uno solo: como antes, sin réplica en estas pruebas
  const detalle = base.tabla("pedidos_detalle").filter((d) => d.pedido_id === id).map((d) => ({ ...d, precio_final: 100, articulos: base.tabla("articulos").find((a) => a.id === d.articulo_id) }))
  const equipos = base.tabla("pedidos_equipos")
  return { id, pedido: vistaCompartida({ ...p, pedidos_detalle: detalle, vendedores: NOMBRES, total: p.total }, soy, equipos, { seSuma: seSuma(p, equipos, soy.yo, esPedidoEditable, esDescartadoPorVendedor) }) }
}

// ─── Equipo + servidor ───────────────────────────────────────────────────────

const CLIENTE = "11111111-1111-4111-8111-111111111111"
const VIAJE = "22222222-2222-4222-8222-222222222222"
const A = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`
const item = (n: number, cantidad: number) => ({ articuloId: A(n), cantidad, art: { descripcion: `ART ${n}`, sku: String(n), unidades_por_bulto: 12, imagen_url: null } })

/** Igual que app/api/mobile/outbox/route.ts: idempotencia por clave, rechazo 422, transitorio 503. */
const claves = new Map<string, { status: number; body: any }>()
async function servidor(m: any, uid = "u1"): Promise<{ status: number; body: any }> {
  const previa = claves.get(m.idempotency_key)
  if (previa) return previa
  const h = HANDLERS_VENDEDOR.find((x: any) => x.tipo === m.tipo)!
  const invalida = h.validar?.(m.payload)
  if (invalida) return { status: 422, body: { estado: "rechazado", error: invalida } }
  let r: { status: number; body: any }
  try {
    const ctx = { request: null, supabase: base.cliente, admin: base.cliente, sesion: { user: { id: uid }, roles: ["vendedor"] } } as any
    r = { status: 200, body: { estado: "aplicado", resultado: await h.aplicar(ctx, m) } }
  } catch (e: any) {
    if (e?.constructor?.name !== "RechazoNegocio") return { status: 503, body: { error: e.message } }
    r = { status: 422, body: { estado: "rechazado", error: e.message, codigo: e.codigo, datos: e.datos } }
  }
  claves.set(m.idempotency_key, r)
  return r
}

/** Archivos de la segunda copia: viven fuera de la base del equipo. */
class CajaFalsa {
  archivos = new Map<string, string>()
  llena = false
  leer = async () => [...this.archivos].map(([nombre, texto]) => ({ nombre, texto }))
  guardar = async (n: string, t: string) => { if (this.llena) throw new Error("ENOSPC"); this.archivos.set(n, t) }
  borrar = async (n: string) => void this.archivos.delete(n)
}

class Equipo {
  caja = new CajaFalsa()
  respaldo!: Respaldo
  guardados!: AlmacenGuardados
  replica = new Map<string, any>()
  /** Qué le pasa a cada envío; undefined = normal */
  corte: null | ((n: number, body: any) => "red" | "pierde" | { status: number; body: any } | undefined) = null
  conSenal = true
  /** El servidor aplica pero la respuesta se pierde (corte justo después) */
  pierdeRespuesta = false
  llamadas!: ReturnType<typeof apiFalsa>["llamadas"]
  outbox!: Outbox
  almacen!: AlmacenBorradores
  vivo!: PedidoEnVivo
  private constructor(public db: Db, public uid = "u1") {}
  static async nuevo(uid = "u1") { const e = new Equipo(await dbNueva(), uid); await e.abrirApp(); return e }
  /** Abrir (o volver a abrir) la app sobre la misma base del equipo. */
  async abrirApp() {
    let envios = 0
    const { api, llamadas } = apiFalsa((async ({ body }: any) => {
      if (!this.conSenal) return "red"
      const c = this.corte?.(++envios, body)
      if (c === "red") return "red"
      if (c && c !== "pierde") return c
      const r = await servidor(body, this.uid)
      if (c === "pierde") return "red"
      return this.pierdeRespuesta ? "red" : r
    }) as any)
    this.llamadas = llamadas
    const yo = this
    this.outbox = new Outbox(this.db, api, { app: "vendedor", deviceId: "d", appVersion: "0.4.23", usuarioActual: () => this.uid, autoEnviar: false, grupoDe, protegida, verificar })
    await this.outbox.iniciar()
    // Igual que armarResguardo (datos/recuperacion.ts)
    this.respaldo = new Respaldo(this.caja, [])
    const escritor = new Escritor(() => this.db, [])
    this.almacen = new AlmacenBorradores({ db: this.db }, this.respaldo, escritor)
    this.guardados = new AlmacenGuardados({ db: this.db }, escritor, this.respaldo)
    const copia = await this.respaldo.abrir()
    await this.almacen.cargar()
    await this.guardados.cargar()
    await recuperar(copia, { outbox: this.outbox, borradores: this.almacen, guardados: this.guardados, respaldo: this.respaldo })
    vigilarCola(this.outbox, this.respaldo)
    const rt = { db: this.db, outbox: this.outbox, auth: { get sesion() { return { user: { id: yo.uid } } }, suscribir: () => () => {} }, replica: { suscribir: () => () => {}, una: async (_d: string, id: string) => this.replica.get(id) ?? null } } as any
    this.vivo = new PedidoEnVivo(rt, this.almacen, this.guardados, 1e9, () => "2026-12-15T11:00:00Z")
    this.vivo.iniciar()
  }
  get b() { return this.almacen.de(this.uid, CLIENTE)! }
  cambiar(fn: (b: Borrador) => Borrador, cliente = CLIENTE) { return this.almacen.guardar(this.uid, fn(this.almacen.de(this.uid, cliente) ?? nuevoBorrador(cliente, "Don José"))) }
  /** La base del WebView desaparece (dañada, borrada por Android). Los archivos de la app quedan. */
  async perderBase() { await this.respaldo.asentado(); this.db = await dbNueva(); await this.abrirApp() }
  /** Pasó el ratito de agrupado: planea y manda lo que haya. */
  async pasarUnRato() { await this.vivo.subirTodo(); await this.outbox.enviar({ forzar: true }); await this.vivo.subirTodo(); await this.outbox.enviar({ forzar: true }) }
  pendientes() { return this.outbox.noEnviados() }
  async confirmar(cliente = CLIENTE) {
    const b = this.almacen.de(this.uid, cliente)!
    const payload: OpPedido = {
      acepta_parcial: true,
      local_id: b.localId, pedido_id: null, cliente_id: cliente, items: b.items.map((i) => ({ articulo_id: i.articuloId, cantidad: i.cantidad, precio: 100, detalle_id: i.detalleId ?? null, descripcion: i.art.descripcion })),
      cond: condParaServidor(b.cond), observaciones: b.obs || null, precios_al: null, ...(b.viaje ? { viaje_id: b.viaje.id } : {}), vista: { cliente_nombre: "Don José", total: 1 },
    }
    await this.vivo.confirmar(this.uid, cliente, { tipo: "pedido.crear", payload, etiqueta: "Pedido" })
  }
}

const pedidos = () => tabla("pedidos")
const renglones = (id = pedidos()[0]?.id) => Object.fromEntries(tabla("pedidos_detalle").filter((d) => d.pedido_id === id).map((d) => [Number(d.articulo_id.slice(-4)), d.cantidad]))
const oficina = {
  agrega: (n: number, cantidad: number) => tabla("pedidos_detalle").push({ id: uuid(), pedido_id: pedidos()[0].id, articulo_id: A(n), cantidad, es_bonificado: false, bonif_merc_origen: null }),
  cambia: (n: number, cantidad: number) => { tabla("pedidos_detalle").find((d) => d.articulo_id === A(n)).cantidad = cantidad },
  saca: (n: number) => { const t = tabla("pedidos_detalle"); t.splice(t.findIndex((d) => d.articulo_id === A(n)), 1) },
}

let e: Equipo
beforeEach(async () => {
  S.t = {}; S.n = 0; S.verificaciones = 0; S.viajes = []; S.antesDe = null; S.turno = null; S.sinTurno = false; claves.clear()
  tabla("clientes").push({ id: CLIENTE, nombre: "Don José", activo: true, vendedor_id: "vend", vendedor2_id: null, vendedores_ids: ["vend"] })
  tabla("vendedores").push(...NOMBRES)
  for (let n = 1; n <= 200; n++) tabla("articulos").push({ id: A(n), descripcion: `ART ${n}`, sku: String(n), precio: 100 })
  e = await Equipo.nuevo()
})

describe("con señal", () => {
  it("al primer artículo la oficina ya tiene el pedido EN VENTA, y después cada cambio", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0]).toMatchObject({ estado: "en_venta", movil_local_id: e.b.localId })
    expect(renglones()).toEqual({ 1: 3 })
    expect(e.b.numeroPedido).toBe(pedidos()[0].numero_pedido)
    expect(situacion(e.b, await e.pendientes())).toBe("subido")

    await e.cambiar((b) => conCantidad(conArticulo(b, item(2, 6)), A(1), 9))
    expect(situacion(e.b, await e.pendientes())).toBe("pendiente")
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 9, 2: 6 })
    // V2: solo viajó lo que cambió
    expect(e.llamadas.at(-1)!.body.payload.cambios.map((c: any) => [c.articulo_id, c.cantidad])).toEqual([[A(1), 9], [A(2), 6]])

    await e.cambiar((b) => sinArticulo(b, A(1)))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 2: 6 })
    expect(e.llamadas.at(-1)!.body.payload.cambios).toEqual([{ articulo_id: A(1), cantidad: 0 }])
    expect(pedidos()).toHaveLength(1)
  })

  it("la condición y la observación del pedido también suben", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => ({ ...b, cond: { ...b.cond, metodo: "Final" }, obs: "dejar en portería" }))
    await e.pasarUnRato()
    expect(pedidos()[0]).toMatchObject({ metodo_facturacion_pedido: "Final", observaciones: "dejar en portería", estado: "en_venta" })
  })

  it("sin nada nuevo no se manda nada (ni al reabrir la app)", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n)
    await e.abrirApp()
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(0)
  })

  it("guardar en vivo no dispara alertas de precios ni sube el pedido al viaje: eso es al confirmar", async () => {
    await e.cambiar((b) => ({ ...conArticulo(b, item(1, 3)), viaje: { id: VIAJE, nombre: "V", fecha: "2026-12-16" } }))
    await e.pasarUnRato()
    expect(S.verificaciones).toBe(0)
    expect(S.viajes).toEqual([])
    await e.confirmar()
    await e.pasarUnRato()
    expect(S.verificaciones).toBe(1)
    expect(S.viajes).toEqual([`${pedidos()[0].id}:${VIAJE}`])
  })
})

describe("sin señal", () => {
  it("queda en la cola y sube sola al volver la señal, sin confirmar y con la app cerrada en el medio", async () => {
    e.conSenal = false
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => conArticulo(b, item(2, 12)))
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(0)
    expect(situacion(e.b, await e.pendientes())).toBe("pendiente")
    await e.abrirApp()
    expect(e.b.items).toHaveLength(2)
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(renglones()).toEqual({ 1: 3, 2: 12 })
    expect(await e.pendientes()).toHaveLength(0)
  })

  it("la app se cerró antes de llegar a encolar: al abrirla sube igual", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    expect(await e.pendientes()).toHaveLength(0)
    await e.abrirApp()
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 3 })
  })

  it("muchos toques = a lo sumo un guardado que ya salió y uno con el último estado", async () => {
    e.conSenal = false
    await e.cambiar((b) => conArticulo(b, item(1, 1)))
    await e.pasarUnRato() // este salió (y falló)
    for (let c = 2; c <= 60; c++) {
      await e.cambiar((b) => conArticulo(conCantidad(b, A(1), c), item(c, 1)))
      await e.vivo.subirTodo()
      expect((await e.pendientes()).length).toBeLessThanOrEqual(2)
    }
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(renglones()[1]).toBe(60)
    expect(Object.keys(renglones())).toHaveLength(60)
  })

  it("cambios que se deshacen antes de salir: no se manda nada", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => conCantidad(b, A(1), 8))
    await e.vivo.subirTodo()
    expect(await e.pendientes()).toHaveLength(1)
    await e.cambiar((b) => conCantidad(b, A(1), 3))
    await e.vivo.subirTodo()
    expect(await e.pendientes()).toHaveLength(0)
    expect(situacion(e.b, [])).toBe("subido")
  })

  it("se perdió la respuesta: el reintento no duplica pedido ni renglones", async () => {
    e.pierdeRespuesta = true
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    await e.cambiar((b) => conArticulo(b, item(2, 4)))
    await e.abrirApp()
    e.pierdeRespuesta = false
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(renglones()).toEqual({ 1: 3, 2: 4 })
  })

  it("el servidor se cortó creando el pedido a la mitad: el reintento lo completa", async () => {
    S.antesDe = () => { S.antesDe = null; throw new Error("corte") }
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(2, 5)))
    await e.pasarUnRato()
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(renglones()).toEqual({ 1: 3, 2: 5 })
  })
})

describe("confirmar", () => {
  it("el mismo pedido pasa a pendiente, con lo último que cargó", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => conArticulo(sinArticulo(b, A(1)), item(2, 6)))
    await e.confirmar()
    expect(e.b).toBeNull()
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0]).toMatchObject({ estado: "pendiente", condiciones_cliente: { congelada: true } })
    expect(renglones()).toEqual({ 2: 6 })
  })

  it("sin señal de principio a fin: un solo envío, como siempre", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.vivo.subirTodo()
    expect((await e.pendientes()).map((o) => o.tipo)).toEqual(["pedido.en_vivo"])
    await e.confirmar()
    expect((await e.pendientes()).map((o) => o.tipo)).toEqual(["pedido.crear"])
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("pendiente")
  })

  it("un guardado viejo que ya había salido va SIEMPRE antes que la confirmación y no la pisa", async () => {
    e.conSenal = false
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(9, 1)))
    await e.pasarUnRato()
    await e.cambiar((b) => conCantidad(sinArticulo(b, A(9)), A(1), 20))
    await e.pasarUnRato()
    await e.confirmar()
    expect((await e.pendientes()).map((o) => o.tipo)).toEqual(["pedido.en_vivo", "pedido.crear"])
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(renglones()).toEqual({ 1: 20 })
  })

  it("red de seguridad: un guardado que llegara después de confirmar se rechaza y no toca nada", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    const viejo = e.llamadas[0]!.body
    await e.confirmar()
    await e.pasarUnRato()
    const r = await servidor({ ...viejo, idempotency_key: uuid(), payload: { ...viejo.payload, cambios: [{ articulo_id: A(1), cantidad: 999 }] } })
    expect(r).toMatchObject({ status: 422, body: { codigo: "PEDIDO_TOMADO" } })
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(renglones()).toEqual({ 1: 3 })
  })

  it("editar un confirmado que no salió: sigue siendo el mismo pedido y lo que se saca, se saca", async () => {
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(2, 2)))
    await e.pasarUnRato()
    e.conSenal = false
    await e.confirmar()
    const op = (await e.pendientes())[0]!
    const p = op.payload as OpPedido
    expect(await e.vivo.reabrir("u1", nuevoBorrador(CLIENTE, "Don José", { localId: p.local_id, items: p.items.map((i) => item(Number(i.articulo_id.slice(-4)), i.cantidad)), cond: condDesdePayload(p.cond), vivo: { pedidoId: null, numero: null, servidor: {}, cond: null, obs: "", firma: null, firmaCerrada: null, aviso: null, sinCotizar: [], ...p.equipo } }), op.key)).toBe(true)
    await e.cambiar((b) => sinArticulo(b, A(2)))
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(renglones()).toEqual({ 1: 3 })
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("pendiente")
  })
})

describe("descartar", () => {
  it("borra también el en_venta que ya había subido; sin señal, cuando vuelve", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    e.conSenal = false
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(e.b).toBeNull()
    expect(pedidos()[0].estado).toBe("en_venta")
    await e.abrirApp()
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
  })

  it("confirmado sin señal, rechazado, vuelto a editar y descartado: el en_venta que había llegado también se borra", async () => {
    e.conSenal = false
    await cargar(e)
    await e.pasarUnRato() // salió y no contestó
    await e.confirmar()
    e.conSenal = true
    e.corte = (_n, body) => (body.tipo === "pedido.crear" ? { status: 422, body: { estado: "rechazado", error: "no" } } : undefined)
    await e.outbox.enviar({ forzar: true })
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(await e.vivo.editar("u1", (await e.pendientes())[0]!)).toBe("ok")
    e.corte = null
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos().map((p) => p.estado)).toEqual(["eliminado"])
  })

  it("lo mismo sin descartar: al volver a editarlo el equipo averigua qué pedido es y no duplica", async () => {
    e.conSenal = false
    await cargar(e)
    await e.pasarUnRato()
    await e.confirmar()
    e.conSenal = true
    e.corte = (_n, body) => (body.tipo === "pedido.crear" ? { status: 422, body: { estado: "rechazado", error: "no" } } : undefined)
    await e.outbox.enviar({ forzar: true })
    await e.vivo.editar("u1", (await e.pendientes())[0]!)
    e.corte = null
    await e.pasarUnRato()
    expect(e.b.vivo).toMatchObject({ pedidoId: pedidos()[0].id, incierto: false })
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n)
    expect(pedidos()).toHaveLength(1)
    expect(renglones()).toEqual(CARRITO)
  })

  it("descartado sin señal y después se pierde la base: el en_venta se borra igual", async () => {
    await cargar(e)
    await e.pasarUnRato()
    e.conSenal = false
    await e.vivo.descartar("u1", CLIENTE)
    await e.perderBase()
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
    expect(e.guardados.deUsuario("u1")).toHaveLength(1)
  })

  it("si nunca subió, no se manda nada", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.vivo.subirTodo()
    await e.vivo.descartar("u1", CLIENTE)
    expect(await e.pendientes()).toHaveLength(0)
  })

  it("un guardado salió y no contestó: el descarte va detrás y lo borra", async () => {
    e.pierdeRespuesta = true
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.vivo.descartar("u1", CLIENTE)
    e.pierdeRespuesta = false
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("eliminado")
  })

  it("carrito vacío: NO borra nada en el servidor (puede ser un accidente); sigue siendo el mismo pedido", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => sinArticulo(b, A(1)))
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n)
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(renglones()).toEqual({ 1: 3 })
    await e.cambiar((b) => conArticulo(b, item(2, 1)))
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(renglones()).toEqual({ 2: 1 })
  })

  it("descartar un confirmado que no salió borra también lo que había subido", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    e.conSenal = false
    await e.confirmar()
    expect(await e.vivo.descartarConfirmado((await e.pendientes())[0]!)).toBe(true)
    e.conSenal = true
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
  })

  it("si la oficina ya lo tomó, no se elimina", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    pedidos()[0].estado = "impreso"
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("impreso")
    expect((await e.pendientes())[0]).toMatchObject({ estado: "rechazado", tipo: "pedido.descartar_vivo" })
  })
})

describe("primer pedido de un cliente dado de alta en la calle", () => {
  it("sube en venta y al confirmar pasa a EN REVISIÓN (no cuenta al propio en_venta como anterior)", async () => {
    tabla("mobile_idempotencia").push({ tipo: "cliente.crear", resultado: { cliente_id: CLIENTE } })
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_revision")
    // El segundo ya no
    await e.cambiar((b) => conArticulo(b, item(2, 3)))
    await e.pasarUnRato()
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[1].estado).toBe("pendiente")
  })

  it("cliente nuevo sin datos todavía: no se sube nada hasta cargarlos", async () => {
    const ficha = {} as any
    expect(esEnVivo({ pedidoId: null, prospecto: { ficha, combos: [] } })).toBe(false)
    await e.cambiar((b) => ({ ...conArticulo(b, item(1, 3)), prospecto: { ficha, combos: [] } }))
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(0)
    expect(situacion(e.b, [])).toBe("cliente_nuevo")
  })
})

describe("la oficina toca el mismo pedido", () => {
  beforeEach(async () => {
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(2, 6)))
    await e.pasarUnRato()
  })

  it("lo que agregó no se borra, y el vendedor lo ve en el carrito", async () => {
    oficina.agrega(50, 7)
    await e.cambiar((b) => conCantidad(b, A(1), 4))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 4, 2: 6, 50: 7 })
    expect(e.b.items.find((i) => i.articuloId === A(50))).toMatchObject({ cantidad: 7, art: { descripcion: "ART 50" } })
    expect(e.b.vivo!.aviso).toMatchObject({ codigo: "OFICINA" })
    expect(situacion(e.b, await e.pendientes())).toBe("subido")
  })

  it("agregó o cambió algo justo antes de confirmar: manda el carrito, y lo que se sacó se le cuenta al vendedor", async () => {
    oficina.agrega(50, 7)
    oficina.cambia(2, 60)
    await e.cambiar((b) => conCantidad(b, A(1), 4))
    await e.confirmar()
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 4, 2: 6 })
    expect(pedidos()[0].estado).toBe("pendiente")
    const g = e.guardados.deUsuario("u1")[0]!
    expect(g).toMatchObject({ clase: "oficina" })
    expect(g.motivo).toContain("ART 50 (7)")
    expect(g.borrador.items).toMatchObject([{ articuloId: A(50), cantidad: 7 }])
  })

  it("cambió la condición y el vendedor no la tocó: no se pisa al confirmar", async () => {
    pedidos()[0].metodo_facturacion_pedido = "Presupuesto"
    pedidos()[0].observaciones = "nota de oficina"
    const veces = pedidos()[0].veces_cond
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0]).toMatchObject({ metodo_facturacion_pedido: "Presupuesto", observaciones: "nota de oficina" })
    expect(pedidos()[0].veces_cond).toBe(veces)
  })

  it("los dos tocaron el mismo artículo: vale lo último del vendedor", async () => {
    oficina.cambia(1, 100)
    await e.cambiar((b) => conCantidad(b, A(1), 5))
    await e.pasarUnRato()
    expect(renglones()[1]).toBe(5)
  })

  it("sacó o cambió un artículo: el carrito NO cambia, se avisa y vuelve a subir lo del vendedor", async () => {
    oficina.saca(2)
    await e.cambiar((b) => conCantidad(b, A(1), 5))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 5, 2: 6 })
    expect(e.b.items).toHaveLength(2)
    expect(e.b.vivo!.aviso!.codigo).toBe("OFICINA")
    expect(e.b.vivo!.aviso!.mensaje).toContain("sacó ART 2")
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n) // insiste una vez, no en bucle
  })

  it("lo que agregó se ve en el carrito aunque el vendedor no toque nada, y si lo saca se va", async () => {
    oficina.agrega(50, 7)
    e.replica.set(pedidos()[0].id, { pedido: { ...pedidos()[0], pedidos_detalle: tabla("pedidos_detalle").map((d) => ({ ...d })) } })
    await e.pasarUnRato()
    expect(e.b.items.map((i) => i.cantidad)).toEqual([3, 6, 7])
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n)
    await e.cambiar((b) => sinArticulo(b, A(50)))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 3, 2: 6 })
  })

  it("lo ELIMINÓ: avisa, no pierde el carrito y puede seguir como pedido nuevo", async () => {
    pedidos()[0].estado = "eliminado"; pedidos()[0].eliminado_at = "x"
    await e.cambiar((b) => conArticulo(b, item(3, 1)))
    await e.pasarUnRato()
    await e.vivo.subirTodo()
    expect(pedidoPerdido(e.b.vivo)).toBe(true)
    expect(e.b.vivo!.aviso!.mensaje).toContain("eliminó")
    expect(e.b.items).toHaveLength(3)
    expect(await e.pendientes()).toHaveLength(0) // no queda como operación rechazada suelta
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n) // no insiste
    await e.vivo.seguirComoNuevo("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos().map((p) => p.estado)).toEqual(["eliminado", "en_venta"])
    expect(renglones(pedidos()[1].id)).toEqual({ 1: 3, 2: 6, 3: 1 })
  })

  it("lo pasó a pendiente: deja de subir, avisa, y al confirmar llegan los cambios", async () => {
    pedidos()[0].estado = "pendiente"
    await e.cambiar((b) => conArticulo(b, item(3, 1)))
    await e.pasarUnRato()
    await e.vivo.subirTodo()
    expect(e.b.vivo!.aviso!.codigo).toBe("PEDIDO_TOMADO")
    expect(renglones()).toEqual({ 1: 3, 2: 6 })
    await e.confirmar()
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 3, 2: 6, 3: 1 })
    expect(pedidos()).toHaveLength(1)
  })

  it("lo eliminó justo antes de confirmar: la confirmación se rechaza con el motivo y el pedido completo queda en el equipo", async () => {
    pedidos()[0].estado = "eliminado"; pedidos()[0].eliminado_at = "x"
    await e.confirmar()
    await e.pasarUnRato()
    const op = (await e.pendientes())[0]!
    expect(op).toMatchObject({ estado: "rechazado", resultado: { codigo: "PEDIDO_ELIMINADO" } })
    expect((op.payload as OpPedido).items).toHaveLength(2)
  })
})

describe("retomar un en_venta que está en el servidor (levantado en la web)", () => {
  it("abrirlo no manda nada; después viaja solo lo que cambia y se confirma el MISMO pedido", async () => {
    const id = uuid()
    tabla("pedidos").push({ id, numero_pedido: "003000", cliente_id: CLIENTE, vendedor_id: "vend", movil_local_id: null, estado: "en_venta", observaciones: "web", eliminado_at: null, metodo_facturacion_pedido: "Final" })
    for (const [n, c] of [[1, 3], [2, 6]]) tabla("pedidos_detalle").push({ id: uuid(), pedido_id: id, articulo_id: A(n!), cantidad: c, es_bonificado: false, bonif_merc_origen: null })
    const fila = { id, pedido: { ...pedidos()[0], pedidos_detalle: tabla("pedidos_detalle").map((d) => ({ ...d, articulos: { descripcion: "X", sku: "1" } })) } } as any
    await e.almacen.guardar("u1", borradorEnVenta(CLIENTE, "Don José", fila))
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(0)
    expect(situacion(e.b, [])).toBe("subido")
    await e.cambiar((b) => sinArticulo(conCantidad(b, A(1), 30), A(2)))
    await e.pasarUnRato()
    expect(renglones(id)).toEqual({ 1: 30 })
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0]).toMatchObject({ estado: "pendiente", observaciones: "web", metodo_facturacion_pedido: "Final" })
  })
})

describe("datos que todavía faltan", () => {
  it("un artículo sin método no frena a los demás; al elegirlo, sube", async () => {
    tabla("articulos").find((a) => a.id === A(7)).pide_metodo = true
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(7, 2)))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 3 })
    expect(e.b.vivo!.sinCotizar).toEqual([A(7)])
    expect(e.b.items).toHaveLength(2)
    expect(situacion(e.b, await e.pendientes())).toBe("sin_cotizar")
    const n = e.llamadas.length
    await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(n) // no insiste solo
    await e.cambiar((b) => ({ ...b, cond: { ...b.cond, metodo: "Final" } }))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 3, 7: 2 })
    expect(situacion(e.b, await e.pendientes())).toBe("subido")
  })

  it("todo sin método: no crea un pedido vacío ni avisa un error", async () => {
    tabla("articulos").find((a) => a.id === A(7)).pide_metodo = true
    await e.cambiar((b) => conArticulo(b, item(7, 2)))
    await e.pasarUnRato()
    expect(pedidos()).toHaveLength(0)
    expect(e.b.vivo!.aviso).toBeNull()
    await e.cambiar((b) => ({ ...b, cond: { ...b.cond, metodo: "Final" } }))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 7: 2 })
    expect(pedidos()[0].metodo_facturacion_pedido).toBe("Final")
  })

  it("confirmar con un artículo sin método: entra lo demás y ese queda guardado con el motivo", async () => {
    tabla("articulos").find((a) => a.id === A(7)).pide_metodo = true
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(7, 2)))
    await e.pasarUnRato()
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(renglones()).toEqual({ 1: 3 })
    expect(e.guardados.deUsuario("u1")[0]).toMatchObject({ clase: "resto", borrador: { items: [{ articuloId: A(7), cantidad: 2 }] } })
    expect(await e.vivo.recuperar("u1", e.guardados.deUsuario("u1")[0]!.id)).toBe("ok")
    expect(e.b.items).toMatchObject([{ articuloId: A(7), cantidad: 2 }])
  })

  it("sacar las condiciones por proveedor vuelve a la ficha (viaja null, no ausente)", () => {
    const con = condParaServidor({ metodo: "", lista: "", bonif: null, condProv: [{ proveedor_id: "p" } as any] })
    const sin = condParaServidor({ metodo: "", lista: "", bonif: null })
    expect(condConBajas(sin, [con])).toMatchObject({ condiciones_proveedor: null })
    expect("condiciones_proveedor" in condConBajas(sin, [null])).toBe(false)
  })
})

describe("app vieja (0.4.22) contra el servidor nuevo", () => {
  const payload = (extra: any = {}) => ({ local_id: "33333333-3333-4333-8333-333333333333", pedido_id: null, cliente_id: CLIENTE, items: [{ articulo_id: A(1), cantidad: 3, precio: 100 }, { articulo_id: A(2), cantidad: 1, precio: 100 }], cond: { metodo_facturacion_pedido: null, lista_precio_pedido_id: null, bonif_pedido: null }, observaciones: "hola", precios_al: null, vista: {}, ...extra })
  const mandar = (tipo: string, p: any) => servidor({ idempotency_key: uuid(), tipo, payload: p, capturado_at: "2026-12-15T12:00:00Z", app_version: "0.4.22", device_id: "v" })

  it("pedido.crear entero sigue naciendo pendiente, y el reintento no duplica", async () => {
    expect((await mandar("pedido.crear", payload())).body.resultado).toMatchObject({ creado: true, estado: "pendiente" })
    await mandar("pedido.crear", payload())
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0]).toMatchObject({ estado: "pendiente", observaciones: "hola" })
    expect(renglones()).toEqual({ 1: 3, 2: 1 })
  })

  it("editar manda el estado final completo: lo que no viene se saca, como siempre", async () => {
    const id = (await mandar("pedido.crear", payload())).body.resultado.pedido_id
    await mandar("pedido.editar", payload({ pedido_id: id, items: [{ articulo_id: A(2), cantidad: 5, precio: 100 }], observaciones: null }))
    expect(renglones()).toEqual({ 2: 5 })
    expect(pedidos()[0]).toMatchObject({ estado: "pendiente", observaciones: null })
  })

  it("puede terminar un en_venta que subió la app nueva", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await mandar("pedido.editar", payload({ pedido_id: pedidos()[0].id }))
    expect(pedidos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("pendiente")
  })
})

describe("lo que se ve en Mis pedidos", () => {
  const fila = (over: any): PedidoVendedor => ({ id: "p1", comprobantes: [], remitos: [], descuentos: {} as any, pedido: { id: "p1", numero_pedido: "002000", fecha: "2026-12-15", estado: "en_venta", total: 1, created_at: "x", clientes: null, pedidos_detalle: [], cliente_id: CLIENTE, movil_local_id: "loc", ...over } as any })

  it("el en_venta propio no se repite con el pedido a medio cargar ni con su confirmación pendiente", async () => {
    const vistos = pedidosVisibles([fila({})], [])
    expect(sinLosQueSeEstanCargando(vistos, [{ localId: "loc", vivo: null }])).toHaveLength(0)
    expect(sinLosQueSeEstanCargando(vistos, [{ localId: "otro", vivo: null }])).toHaveLength(1)
    const crear = { key: "k", tipo: "pedido.crear", estado: "pendiente", capturadoAt: "2026-12-15T12:00:00Z", payload: { local_id: "loc", cliente_id: CLIENTE, items: [], vista: { total: 5, cliente_nombre: "Don José" } } } as any
    expect(pedidosVisibles([fila({})], [crear]).map((p) => p.id)).toEqual(["local:loc"])
    const borrar = { key: "k", tipo: "pedido.descartar_vivo", estado: "pendiente", payload: { local_id: "x", pedido_id: "p1" } } as any
    expect(pedidosVisibles([fila({})], [borrar])).toHaveLength(0)
    expect(pedidosVisibles([fila({ estado: "pendiente" })], [crear])).toHaveLength(2)
  })
})

it("los guardados de un pedido no se mezclan con los de otro", async () => {
  await e.cambiar((b) => conArticulo(b, item(1, 3)))
  await e.vivo.subirTodo()
  const ops = await e.pendientes()
  expect(opsDe(ops, e.b.localId)).toHaveLength(1)
  expect(opsDe(ops, "otro")).toHaveLength(0)
  expect((ops[0]!.payload as OpVivo).cond_cambio).toBe(true)
})

// ─── REQUISITO N.º 1 (Juan, 15/12/2026): "NO SE PUEDE perder ningún pedido" ──

/** Cantidades por artículo de un pedido, en el equipo: carrito, cola o guardado aparte. */
function enElEquipo(eq: Equipo, cliente = CLIENTE): Record<string, number> | null {
  const n = (id: string) => Number(id.slice(-4))
  const b = eq.almacen.de("u1", cliente)
  if (b?.items.length) return Object.fromEntries(b.items.map((i) => [n(i.articuloId), i.cantidad]))
  const op = eq.outbox.noEnviadosSync.find((o) => (o.tipo === "pedido.crear" || o.tipo === "pedido.editar") && (o.payload as OpPedido).cliente_id === cliente)
  if (op) return Object.fromEntries((op.payload as OpPedido).items.map((i) => [n(i.articulo_id), i.cantidad]))
  const g = eq.guardados.todos().find((x) => x.borrador.clienteId === cliente)
  return g ? Object.fromEntries(g.borrador.items.map((i) => [n(i.articuloId), i.cantidad])) : null
}
const enElServidor = (cliente = CLIENTE) => pedidos().filter((p) => p.cliente_id === cliente && ["pendiente", "en_preparacion", "en_revision"].includes(p.estado))

/** La regla: entero en el servidor (y confirmado) o entero en el equipo. Nunca ninguno, nunca a medias. */
function nuncaSePierde(eq: Equipo, esperado: Record<string, number>, cliente = CLIENTE) {
  const arriba = enElServidor(cliente)
  for (const p of arriba) expect(renglones(p.id)).toEqual(esperado) // lo confirmado está SIEMPRE entero
  expect(arriba.length).toBeLessThanOrEqual(1)
  if (!arriba.length) expect(enElEquipo(eq, cliente)).toEqual(esperado)
}

const CARRITO = { 1: 3, 2: 6, 3: 9, 4: 12 }
const cargar = (eq: Equipo, cliente = CLIENTE) => eq.cambiar((b) => Object.entries(CARRITO).reduce((x, [n, c]) => conArticulo(x, item(Number(n), c)), b), cliente)
const OTRO = "11111111-1111-4111-8111-222222222222"

describe("N.º 1 · cortes en cada paso del envío", () => {
  const cortarEn = (que: string, vez: number) => { let n = 0; S.antesDe = (q) => { if (q === que && ++n === vez) { S.antesDe = null; throw new Error("corte") } } }
  const pasos: Array<[string, (eq: Equipo) => void]> = [
    ["antes de salir", (eq) => { eq.corte = (n) => (n === 1 ? "red" : undefined) }],
    ["llegó y se perdió la respuesta", (eq) => { eq.corte = (n) => (n === 1 ? "pierde" : undefined) }],
    ["el servidor se cortó en el 1.er renglón", () => cortarEn("renglon", 1)],
    ["el servidor se cortó en la mitad de los renglones", () => cortarEn("renglon", 3)],
    ["entre los renglones y la confirmación", () => cortarEn("confirmar", 1)],
    ["una WiFi con portal contesta 200 con cualquier cosa", (eq) => { eq.corte = (n) => (n === 1 ? { status: 200, body: { html: "Aceptá los términos" } } : undefined) }],
    ["el servidor contesta 500", (eq) => { eq.corte = (n) => (n === 1 ? { status: 500, body: { error: "x" } } : undefined) }],
    ["el servidor contesta 401 (sesión vencida)", (eq) => { eq.corte = (n) => (n === 1 ? { status: 401, body: { error: "x" } } : undefined) }],
  ]
  for (const modo of ["sin señal hasta confirmar", "subido en vivo"]) {
    for (const [nombre, cortar] of pasos) {
      it(`${modo}: ${nombre}`, async () => {
        await cargar(e)
        if (modo === "subido en vivo") { await e.pasarUnRato(); await e.cambiar((b) => sinArticulo(conArticulo(b, item(5, 1)), A(5))); await e.cambiar((b) => conCantidad(b, A(1), 99)) }
        if (modo === "subido en vivo") await e.cambiar((b) => conCantidad(b, A(1), 3))
        await e.confirmar()
        e.corte = null
        await e.abrirApp()
        cortar(e)
        await e.outbox.enviar({ forzar: true }).catch(() => {})
        nuncaSePierde(e, CARRITO)
        await e.abrirApp() // y encima se cierra la app
        e.corte = null
        nuncaSePierde(e, CARRITO)
        await e.pasarUnRato()
        expect(enElServidor()).toHaveLength(1)
        expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
        expect(pedidos()).toHaveLength(1)
        expect(await e.pendientes()).toHaveLength(0)
        expect(e.caja.archivos.size).toBe(0) // la copia se borra recién acá
      })
    }
  }

  it("el servidor dice que sí pero le falta un renglón: no se da por enviado y se reenvía", async () => {
    await cargar(e)
    await e.confirmar()
    e.corte = (n, body) => (n === 1 ? { status: 200, body: { estado: "aplicado", resultado: { pedido_id: "p", confirmado: true, renglones: body.payload.items.slice(1), afuera: [] } } } : undefined)
    await e.outbox.enviar({ forzar: true })
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
    expect(e.llamadas[0]!.body.idempotency_key).not.toBe(e.llamadas[1]!.body.idempotency_key)
  })

  it("si insiste en que falta, queda como pedido no enviado con el motivo", async () => {
    await cargar(e)
    await e.confirmar()
    e.corte = (_n, body) => ({ status: 200, body: { estado: "aplicado", resultado: { pedido_id: "p", confirmado: true, renglones: body.payload.items.slice(1), afuera: [] } } })
    await e.outbox.enviar({ forzar: true })
    const [op] = await e.pendientes()
    expect(op).toMatchObject({ estado: "rechazado", resultado: { codigo: "INCOMPLETO" } })
    expect(op!.error).toContain("falta ART 1")
    expect(e.llamadas).toHaveLength(3)
    nuncaSePierde(e, CARRITO)
    e.corte = null
    expect(await e.vivo.reintentar(op!)).toBe(true)
    await e.pasarUnRato()
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
  })
})

describe("N.º 1 · cualquier rechazo deja el pedido entero y se puede reintentar o editar", () => {
  const motivos: Array<[string, () => void, () => void]> = [
    ["cliente dado de baja", () => { tabla("clientes")[0].activo = false }, () => { tabla("clientes")[0].activo = true }],
    ["cliente de otro vendedor", () => { tabla("clientes")[0].vendedores_ids = ["otro"] }, () => { tabla("clientes")[0].vendedores_ids = ["vend"] }],
    ["el cliente no existe", () => { S.t.clientes = [] }, () => { tabla("clientes").push({ id: CLIENTE, nombre: "Don José", activo: true, vendedor_id: "vend", vendedores_ids: ["vend"] }) }],
    ["ningún artículo existe", () => { (S as any).arts = S.t.articulos; S.t.articulos = [] }, () => { S.t.articulos = (S as any).arts }],
  ]
  for (const [nombre, romper, arreglar] of motivos) {
    it(nombre, async () => {
      await cargar(e)
      await e.confirmar()
      romper()
      await e.pasarUnRato()
      const [op] = await e.pendientes()
      expect(op!.estado).toBe("rechazado")
      expect(op!.error).toBeTruthy()
      nuncaSePierde(e, CARRITO)
      // Ni el botón genérico ni el tiempo lo borran
      expect(await e.outbox.descartar(op!.key)).toBe(false)
      await e.abrirApp()
      nuncaSePierde(e, CARRITO)
      arreglar()
      expect(await e.vivo.reintentar((await e.pendientes())[0]!)).toBe(true)
      const nuevo = (await e.pendientes())[0]!
      expect(nuevo.capturadoAt).toBe(op!.capturadoAt) // mismos precios que vio el vendedor
      await e.pasarUnRato()
      expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
    })
  }

  it("app nueva contra un servidor sin actualizar: sigue como borrador, sin error ni insistir, y sube cuando se actualiza", async () => {
    const viejo = (_n: number, body: any) => (/vivo/.test(body.tipo) ? { status: 422, body: { estado: "rechazado", error: `Operación desconocida: ${body.tipo}` } } : undefined)
    e.corte = viejo
    await cargar(e)
    for (let i = 0; i < 4; i++) await e.pasarUnRato()
    expect(e.llamadas).toHaveLength(1)
    expect(await e.pendientes()).toHaveLength(0)
    expect(e.b.vivo!.aviso).toBeNull()
    expect(situacion(e.b, [])).toBe("pendiente")
    nuncaSePierde(e, CARRITO)
    e.corte = null // se actualizó
    ;(e.vivo as any).pausaHasta = 0
    await e.pasarUnRato()
    expect(renglones()).toEqual(CARRITO)
    // Descartar contra el viejo: tampoco se pierde la orden
    e.corte = viejo
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    e.corte = null
    ;(e.vivo as any).pausaHasta = 0
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
  })

  it("confirmar contra un servidor sin actualizar: entra entero", async () => {
    e.corte = (_n, body) => (/vivo/.test(body.tipo) ? { status: 422, body: { estado: "rechazado", error: "Operación desconocida: x" } } : undefined)
    await cargar(e)
    await e.pasarUnRato()
    await e.confirmar()
    await e.pasarUnRato()
    nuncaSePierde(e, CARRITO)
    expect(enElServidor()).toHaveLength(1)
  })

  it("app vieja (426), 403 o cualquier 4xx sin explicación", async () => {
    for (const status of [400, 403, 404, 413, 426]) {
      e = await Equipo.nuevo()
      await cargar(e)
      await e.confirmar()
      e.corte = () => ({ status, body: "<html>" })
      await e.outbox.enviar({ forzar: true })
      expect((await e.pendientes())[0]!.estado).toBe("rechazado")
      nuncaSePierde(e, CARRITO)
    }
  })

  it("el servidor falla más de un día: queda como no enviado, no se borra", async () => {
    await cargar(e)
    await e.confirmar()
    const [op] = await e.pendientes()
    await e.db.put("outbox", { ...op!, fallosServidor: 500, primerFalloServidorAt: "2020-01-01T00:00:00Z" })
    e.corte = () => ({ status: 500, body: { error: "x" } })
    await e.outbox.enviar({ forzar: true })
    const [r] = await e.pendientes()
    expect(r!.estado).toBe("rechazado")
    expect(r!.error).toContain("Reintentar")
    nuncaSePierde(e, CARRITO)
  })

  it("Editar lo devuelve entero al carrito; con otro en curso avisa y no pisa ninguno", async () => {
    await cargar(e)
    await e.confirmar()
    tabla("clientes")[0].activo = false
    await e.pasarUnRato()
    await e.cambiar((b) => conArticulo(b, item(9, 1)))
    const [op] = await e.pendientes().then((l) => l.filter((o) => o.tipo === "pedido.crear"))
    expect(await e.vivo.editar("u1", op!)).toBe("ocupado")
    expect(e.b.items).toHaveLength(1)
    await e.vivo.descartar("u1", CLIENTE)
    expect(await e.vivo.editar("u1", op!)).toBe("ok")
    expect(Object.fromEntries(e.b.items.map((i) => [Number(i.articuloId.slice(-4)), i.cantidad]))).toEqual(CARRITO)
  })

  it("un artículo que ya no existe no tira a los demás, y queda a la vista con el motivo", async () => {
    await cargar(e)
    await e.confirmar()
    S.t.articulos = tabla("articulos").filter((a) => a.id !== A(3))
    await e.pasarUnRato()
    expect(renglones(enElServidor()[0].id)).toEqual({ 1: 3, 2: 6, 4: 12 })
    expect(e.guardados.deUsuario("u1")).toMatchObject([{ clase: "resto", borrador: { items: [{ articuloId: A(3), cantidad: 9 }] } }])
    expect(e.guardados.deUsuario("u1")[0]!.motivo).toContain("ART 3")
    await e.vivo.visto("u1", e.guardados.deUsuario("u1")[0]!.id) // "Entendido": sigue recuperable
    expect(e.guardados.deUsuario("u1")).toMatchObject([{ clase: "descartado" }])
  })

  it("la oficina eliminó el pedido: Reintentar lo manda entero como pedido nuevo", async () => {
    await cargar(e)
    await e.pasarUnRato()
    await e.confirmar()
    pedidos()[0].estado = "eliminado"; pedidos()[0].eliminado_at = "x"
    await e.pasarUnRato()
    nuncaSePierde(e, CARRITO)
    await e.vivo.reintentar((await e.pendientes())[0]!)
    await e.pasarUnRato()
    expect(enElServidor()).toHaveLength(1)
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
    expect(pedidos()).toHaveLength(2)
  })

  it("cliente nuevo con el alta rechazada: alta y pedido siguen; Editar abre los datos y se corrigen", async () => {
    tabla("clientes").push({ id: uuid(), nombre: "Ya estaba", cuit: "20-12345678-6", vendedor_id: "vend", vendedores_ids: ["vend"] })
    await e.outbox.encolar({ tipo: "cliente.crear", payload: { id: OTRO, nombre: "Nuevo", cuit: "20-12345678-6", lista_precio_id: "neco", metodo_facturacion: "Factura" } })
    await cargar(e, OTRO)
    await e.confirmar(OTRO)
    await e.outbox.enviar({ forzar: true })
    expect((await e.pendientes()).map((o) => [o.tipo, o.estado])).toEqual([["cliente.crear", "rechazado"], ["pedido.crear", "rechazado"]])
    nuncaSePierde(e, CARRITO, OTRO)
    const pedido = (await e.pendientes())[1]!
    expect(await e.vivo.editar("u1", pedido)).toBe("ok")
    const b = e.almacen.de("u1", OTRO)!
    expect(b.prospecto).toMatchObject({ datos: { nombre: "Nuevo", cuit: "20-12345678-6" }, ficha: { lista_precio_id: "neco" } })
    // Corrige el CUIT: el alta se reemplaza en su lugar y el pedido va detrás
    const alta = (await e.pendientes())[0]!
    await e.outbox.reencolar(alta.key, { payload: { ...(alta.payload as any), cuit: "20-12345679-4" } })
    await e.confirmar(OTRO)
    await e.outbox.enviar({ forzar: true })
    expect(renglones(enElServidor(OTRO)[0].id)).toEqual(CARRITO)
    expect(await e.pendientes()).toHaveLength(0)
  })

  it("alta rechazada y después aceptable: Reintentar el pedido reintenta también el alta, en orden", async () => {
    tabla("clientes").push({ id: uuid(), nombre: "Ya estaba", cuit: "20-12345678-6", vendedor_id: "vend", vendedores_ids: ["vend"] })
    await e.outbox.encolar({ tipo: "cliente.crear", payload: { id: OTRO, nombre: "Nuevo", cuit: "20-12345678-6" } })
    await cargar(e, OTRO)
    await e.confirmar(OTRO)
    await e.outbox.enviar({ forzar: true })
    tabla("clientes").pop()
    await e.vivo.reintentar((await e.pendientes())[1]!)
    await e.outbox.enviar({ forzar: true })
    expect(renglones(enElServidor(OTRO)[0].id)).toEqual(CARRITO)
  })
})

describe("N.º 1 · el teléfono", () => {
  it("la base desaparece con un pedido a medio cargar, uno confirmado y uno descartado: vuelven los tres", async () => {
    e.conSenal = false
    await cargar(e)
    await e.confirmar()
    await e.cambiar((b) => conArticulo(b, item(7, 2)))
    await cargar(e, OTRO)
    await e.vivo.descartar("u1", OTRO)
    const antes = (await e.pendientes()).find((o) => o.tipo === "pedido.crear")!
    await e.perderBase()
    expect(e.b.items).toMatchObject([{ articuloId: A(7), cantidad: 2 }])
    const despues = (await e.pendientes()).find((o) => o.tipo === "pedido.crear")!
    expect(despues).toMatchObject({ key: antes.key, capturadoAt: antes.capturadoAt, payload: antes.payload })
    expect(e.guardados.deUsuario("u1")).toMatchObject([{ clase: "descartado", borrador: { clienteId: OTRO } }])
    e.conSenal = true
    await e.outbox.enviar({ forzar: true })
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
  })

  it("el alta del cliente nuevo también vuelve, y sale antes que su pedido", async () => {
    e.conSenal = false
    await e.outbox.encolar({ tipo: "cliente.crear", payload: { id: OTRO, nombre: "Nuevo" } })
    await cargar(e, OTRO)
    await e.confirmar(OTRO)
    await e.perderBase()
    expect((await e.pendientes()).map((o) => o.tipo)).toEqual(["cliente.crear", "pedido.crear"])
    e.conSenal = true
    await e.outbox.enviar({ forzar: true })
    expect(renglones(enElServidor(OTRO)[0].id)).toEqual(CARRITO)
  })

  it("ya había llegado y se pierde la base antes de enterarse: no se duplica", async () => {
    await cargar(e)
    await e.confirmar()
    e.corte = () => "pierde"
    await e.outbox.enviar({ forzar: true })
    e.corte = null
    await e.perderBase()
    await e.outbox.enviar({ forzar: true })
    expect(pedidos()).toHaveLength(1)
    expect(renglones()).toEqual(CARRITO)
    expect(await e.pendientes()).toHaveLength(0)
  })

  it("lo ya enviado no resucita al abrir la app ni al perder la base", async () => {
    await cargar(e)
    await e.confirmar()
    await e.pasarUnRato()
    await e.abrirApp()
    expect(enElEquipo(e)).toBeNull()
    await e.perderBase()
    expect(enElEquipo(e)).toBeNull()
  })

  it("se cerró justo entre poner en la cola y soltar el carrito: un solo pedido", async () => {
    await cargar(e)
    const b = e.b
    await e.confirmar()
    await e.almacen.guardar("u1", b) // el carrito quedó sin borrar
    await e.pasarUnRato()
    expect(pedidos().filter((p) => p.estado !== "eliminado")).toHaveLength(1)
    nuncaSePierde(e, CARRITO)
  })

  it("memoria llena: avisa en el momento, no pierde lo que hay en pantalla y se guarda al hacer lugar", async () => {
    await cargar(e)
    const bueno = e.db
    const llena = { ...({} as any), transaction: () => { throw Object.assign(new Error("lleno"), { name: "QuotaExceededError" }) } }
    e.db = llena
    e.caja.llena = true
    await expect(e.cambiar((b) => conArticulo(b, item(5, 1)))).rejects.toThrow()
    expect(e.almacen.escritor.fallo).toContain("sin lugar")
    expect(e.b.items).toHaveLength(5)
    e.db = bueno
    e.caja.llena = false
    await e.almacen.escritor.reintentar()
    expect(e.almacen.escritor.fallo).toBeNull()
    await e.abrirApp()
    expect(e.b.items).toHaveLength(5)
  })

  it("la base no guardó el último cambio pero la copia sí: al abrir vale el último", async () => {
    await cargar(e)
    const bueno = e.db
    e.db = { transaction: () => { throw new Error("cerrada") } } as any
    await e.cambiar((b) => conArticulo(b, item(5, 1))).catch(() => {})
    await e.respaldo.asentado()
    e.db = bueno
    await e.abrirApp()
    expect(e.b.items).toHaveLength(5)
  })

  it("confirmar sin poder guardar: el carrito sigue entero", async () => {
    await cargar(e)
    ;(e.outbox as any).db = { transaction: () => { throw new Error("lleno") } }
    await expect(e.confirmar()).rejects.toThrow()
    nuncaSePierde(e, CARRITO)
  })

  it("un archivo de la copia dañado no impide recuperar los demás", async () => {
    e.conSenal = false
    await cargar(e)
    await cargar(e, OTRO)
    await e.respaldo.asentado()
    e.caja.archivos.set([...e.caja.archivos.keys()].find((k) => k.includes(OTRO))!, '{"clave":"b:u1')
    await e.perderBase()
    expect(e.b.items).toHaveLength(4)
  })

  it("actualización desde la 0.4.22 con borradores y pedidos en la cola: todo sigue y sale", async () => {
    e.conSenal = false
    const local = "44444444-4444-4444-8444-444444444444"
    // Como los dejaba la 0.4.22: sin `vivo`, sin `acepta_parcial`, sin copia en archivos
    await e.db.put("kv", { localId: "55555555-5555-4555-8555-555555555555", clienteId: OTRO, clienteNombre: "Otro", pedidoId: null, numeroPedido: null, estadoPedido: null, items: [item(8, 4)], cond: { metodo: "", lista: "", bonif: null }, obs: "", actualizadoAt: "2026-12-14T12:00:00Z" }, `borrador:u1:${OTRO}`)
    await e.db.put("outbox", { key: uuid(), seq: 1, tipo: "pedido.crear", capturadoAt: "2026-12-14T12:00:00Z", estado: "pendiente", intentos: 3, proximoIntentoAt: 0, error: "Sin red", resultado: null, enviadoAt: null, etiqueta: "Pedido", usuarioId: "u1",
      payload: { local_id: local, pedido_id: null, cliente_id: CLIENTE, items: Object.entries(CARRITO).map(([n, c]) => ({ articulo_id: A(Number(n)), cantidad: c, precio: 100 })), cond: null, observaciones: null, precios_al: null, vista: { cliente_nombre: "Don José", total: 1 } } } as any)
    tabla("clientes").push({ id: OTRO, nombre: "Otro", activo: true, vendedor_id: "vend", vendedores_ids: ["vend"] })
    await e.abrirApp()
    await e.perderBase() // ya quedó con copia
    e.conSenal = true
    await e.pasarUnRato()
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
    expect(pedidos().find((p) => p.cliente_id === OTRO)).toMatchObject({ estado: "en_venta" })
  })

  it("otro usuario en el mismo teléfono: lo del primero queda y vuelve con él", async () => {
    e.conSenal = false
    await cargar(e)
    e.uid = "u2"
    await e.pasarUnRato()
    expect(e.almacen.deUsuario("u2")).toHaveLength(0)
    await e.perderBase()
    e.uid = "u1"
    e.conSenal = true
    await e.pasarUnRato()
    expect(renglones()).toEqual(CARRITO)
  })
})

describe("N.º 1 · descartar", () => {
  it("queda en Descartados y vuelve entero, como pedido nuevo", async () => {
    await cargar(e)
    await e.pasarUnRato()
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
    await e.abrirApp()
    const [g] = e.guardados.deUsuario("u1")
    expect(await e.vivo.recuperar("u1", g!.id)).toBe("ok")
    expect(e.guardados.deUsuario("u1")).toHaveLength(0)
    await e.confirmar()
    await e.pasarUnRato()
    expect(renglones(enElServidor()[0].id)).toEqual(CARRITO)
  })

  it("si el cliente tiene otro en curso no pisa ninguno", async () => {
    await cargar(e)
    await e.vivo.descartar("u1", CLIENTE)
    await e.cambiar((b) => conArticulo(b, item(9, 1)))
    expect(await e.vivo.recuperar("u1", e.guardados.deUsuario("u1")[0]!.id)).toBe("ocupado")
    expect(e.b.items).toHaveLength(1)
    expect(e.guardados.deUsuario("u1")).toHaveLength(1)
  })

  it("vence a los 15 días; lo que no entró o se recuperó no vence nunca", async () => {
    await cargar(e)
    const borrador = e.b
    const at = new Date(Date.now() - (DIAS_DESCARTADOS + 1) * 86_400_000).toISOString()
    await e.guardados.agregar({ id: "d", uid: "u1", clase: "descartado", borrador, motivo: "", at })
    await e.guardados.agregar({ id: "r", uid: "u1", clase: "resto", borrador, motivo: "", at })
    await e.abrirApp()
    expect(e.guardados.deUsuario("u1").map((g) => g.id)).toEqual(["r"])
  })

  it("el servidor no borra sin la marca de que el vendedor lo confirmó, ni acepta un guardado que vacía", async () => {
    await cargar(e)
    await e.pasarUnRato()
    const m = (tipo: string, payload: any) => servidor({ idempotency_key: uuid(), tipo, payload, capturado_at: "2026-12-15T12:00:00Z", device_id: "v" })
    expect((await m("pedido.descartar_vivo", { local_id: e.b.localId, cliente_id: CLIENTE })).status).toBe(422)
    const vaciar = await m("pedido.en_vivo", { local_id: e.b.localId, pedido_id: pedidos()[0].id, cliente_id: CLIENTE, cambios: Object.keys(CARRITO).map((n) => ({ articulo_id: A(Number(n)), cantidad: 0 })) })
    expect(vaciar).toMatchObject({ status: 422, body: { codigo: "CARRITO_VACIO" } })
    expect(renglones()).toEqual(CARRITO)
  })
})

describe("un día entero sin señal", () => {
  const cli = (n: number) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`
  const N = 30
  const deCliente = (n: number) => Object.fromEntries(Array.from({ length: 40 }, (_, k) => [k + 1 + (n % 5), n + k + 1]))

  it("30 pedidos de 40 renglones: cortes, uno rechazado y app cerrada en el medio; cada uno entra una vez y entero", async () => {
    e.conSenal = false
    // El 7 es cliente nuevo con cobro; el 12 está dado de baja
    for (let n = 1; n <= N; n++) if (n !== 7) tabla("clientes").push({ id: cli(n), nombre: `C${n}`, activo: n !== 12, vendedor_id: "vend", vendedores_ids: ["vend"] })
    await e.outbox.encolar({ tipo: "cliente.crear", payload: { id: cli(7), nombre: "C7" } })
    for (let n = 1; n <= N; n++) {
      await e.cambiar((b) => Object.entries(deCliente(n)).reduce((x, [a, c]) => conArticulo(x, item(Number(a), c)), b), cli(n))
      await e.vivo.subirTodo()
      await e.confirmar(cli(n))
    }
    await e.outbox.encolar({ tipo: "viaje.no_va", payload: { viaje_id: VIAJE, cliente_id: cli(7), no_va: true } })
    // Un solo envío por pedido, con su último estado
    expect((await e.pendientes()).filter((o) => o.tipo.startsWith("pedido.")).map((o) => o.tipo)).toEqual(Array(N).fill("pedido.crear"))

    e.conSenal = true
    let enCurso = 0, maximo = 0
    e.corte = (n) => { maximo = Math.max(maximo, ++enCurso); enCurso--; return n === 5 ? "pierde" : n === 9 ? { status: 503, body: { error: "x" } } : n >= 15 ? "red" : undefined }
    await e.outbox.enviar({ forzar: true })
    expect(maximo).toBe(1)
    for (let n = 1; n <= N; n++) nuncaSePierde(e, deCliente(n), cli(n))
    expect(enElServidor(cli(1))).toHaveLength(1)

    e.corte = null
    await e.abrirApp()
    e.corte = null
    await e.outbox.enviar({ forzar: true })
    const quedan = (await e.pendientes()).filter((o) => o.tipo.startsWith("pedido."))
    expect(quedan).toHaveLength(1) // solo el del cliente dado de baja, con el motivo
    expect(quedan[0]).toMatchObject({ estado: "rechazado", payload: { cliente_id: cli(12) } })
    for (let n = 1; n <= N; n++) {
      nuncaSePierde(e, deCliente(n), cli(n))
      expect(enElServidor(cli(n))).toHaveLength(n === 12 ? 0 : 1)
    }
    expect(pedidos()).toHaveLength(N - 1)
    expect(new Set(pedidos().map((p) => p.numero_pedido)).size).toBe(N - 1)
    // El alta salió antes que su pedido
    const tipos = [...claves.values()].length
    expect(tipos).toBeGreaterThanOrEqual(N)
  })

  it("un cliente trabado (el servidor falla con él) no frena a los demás", async () => {
    for (let n = 1; n <= 4; n++) { tabla("clientes").push({ id: cli(n), nombre: `C${n}`, activo: true, vendedor_id: "vend", vendedores_ids: ["vend"] }); await cargar(e, cli(n)); await e.confirmar(cli(n)) }
    e.corte = (_n, body) => (body.payload.cliente_id === cli(2) ? { status: 503, body: { error: "x" } } : undefined)
    await e.outbox.enviar({ forzar: true })
    expect([1, 2, 3, 4].map((n) => enElServidor(cli(n)).length)).toEqual([1, 0, 1, 1])
    nuncaSePierde(e, CARRITO, cli(2))
  })

  it("textos del aviso y franja de avance", async () => {
    e.conSenal = false
    for (let n = 1; n <= 3; n++) { tabla("clientes").push({ id: cli(n), nombre: `C${n}`, activo: n !== 2, vendedor_id: "vend", vendedores_ids: ["vend"] }); await cargar(e, cli(n)); await e.confirmar(cli(n)) }
    expect(avisoInternet(await e.pendientes())!.texto).toBe("Tocá para enviar 3 pedidos")
    await e.outbox.encolar({ tipo: "cobro.registrar", payload: { clientes: [{ cliente_id: cli(1) }] } })
    expect(avisoInternet(await e.pendientes())!.texto).toBe("Tocá para enviar 3 pedidos y 1 cobro")
    await e.outbox.retirar((await e.pendientes()).find((o) => o.tipo === "cobro.registrar")!.key)
    const vistos: any[] = []
    const t = new Tanda({ outbox: e.outbox, red: { online: true, suscribir: () => () => {} } } as any)
    t.suscribir(() => vistos.push(t.estado))
    // WiFi conectada pero sin internet: no se queda diciendo "Enviando…"
    for (let i = 0; i < 3; i++) await e.outbox.enviar({ forzar: true })
    expect(t.estado).toBeNull()
    expect(vistos.filter((v) => v?.fase === "enviando").length).toBeLessThanOrEqual(1)
    vistos.length = 0
    e.conSenal = true
    await e.outbox.enviar({ forzar: true })
    expect(vistos).toContainEqual({ fase: "enviando", hechos: 1, total: 3, pedidos: true })
    expect(vistos.at(-1)).toMatchObject({ fase: "con_fallas", total: 3, fallaron: [{ motivo: expect.stringContaining("dado de baja") }] })
    expect(avisoInternet(await e.pendientes())).toBeNull()
    await e.vivo.editar("u1", (await e.pendientes())[0]!)
    expect(t.estado).toBeNull()
  })
})

// ─── El depósito prepara mientras el vendedor carga (Juan, 15/12/2026) ───────

const picking = await vi.importActual<any>("../../../../lib/deposito/picking")
const { comoLoVeElDeposito } = await vi.importActual<any>("../../../../lib/deposito/en-venta")

describe("depósito prepara un pedido en venta", () => {
  const ANA = { id: "ana", nombre: "Ana", email: "ana@gm" }
  const reng = (n: number) => tabla("pedidos_detalle").find((d) => d.articulo_id === A(n))
  const marcar = (n: number, cantidad: number) => picking.aplicarPickingItem(base.cliente, { pedido_detalle_id: reng(n).id, cantidad_preparada: cantidad, es_faltante: cantidad === 0, exigirPedidoAbierto: true }, ANA)
  /** Lo que ve la app de Depósito ya instalada: nombre del cliente y descripción de cada artículo */
  const ve = () => {
    const p = pedidos()[0]
    const v = comoLoVeElDeposito({ ...p, clientes: { nombre: "Don José" }, pedidos_detalle: tabla("pedidos_detalle").map((d) => ({ ...d, articulos: { descripcion: `ART ${Number(d.articulo_id.slice(-4))}` } })) })
    return { cliente: v.clientes.nombre, art: Object.fromEntries(v.pedidos_detalle.map((d: any) => [Number(d.articulo_id.slice(-4)), d.articulos.descripcion])) }
  }
  const cerrar = () => picking.cerrarPicking(base.cliente, pedidos()[0].id, { bultos: 1 })

  beforeEach(async () => {
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 10)), item(2, 6)))
    await e.pasarUnRato()
    await picking.abrirPicking(base.cliente, pedidos()[0].id, ANA)
    await marcar(1, 10)
  })

  it("abrirlo y marcar no le cambia el estado: el vendedor sigue cargando", async () => {
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(ve().cliente).toContain("EL VENDEDOR SIGUE CARGANDO")
    expect(reng(1)).toMatchObject({ estado_item: "COMPLETO", cantidad_preparada: 10 })
    await e.cambiar((b) => conArticulo(b, item(3, 4)))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 10, 2: 6, 3: 4 })
    expect(reng(1)).toMatchObject({ estado_item: "COMPLETO", cantidad_preparada: 10 })
    expect(reng(3).estado_item ?? "PENDIENTE").toBe("PENDIENTE")
  })

  it("no se puede cerrar hasta que el vendedor confirme; al confirmar sigue EN PREPARACIÓN y ahí sí", async () => {
    await marcar(2, 6)
    await expect(cerrar()).rejects.toMatchObject({ status: 409 })
    expect(pedidos()[0].estado).toBe("en_venta")
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_preparacion")
    expect(reng(1)).toMatchObject({ estado_item: "COMPLETO", cantidad_preparada: 10 })
    await cerrar()
    expect(pedidos()[0].estado).toBe("pendiente_facturacion")
  })

  it("más cantidad de algo ya separado: vuelve a pendiente con el aviso de cuánto falta", async () => {
    await e.cambiar((b) => conCantidad(b, A(1), 15))
    await e.pasarUnRato()
    expect(reng(1)).toMatchObject({ estado_item: "PENDIENTE", cantidad: 15, cantidad_preparada: 10 })
    expect(ve().art[1]).toContain("AHORA SON 15 (separaste 10)")
    await marcar(1, 15)
    expect(reng(1)).toMatchObject({ estado_item: "COMPLETO", cantidad_preparada: 15 })
  })

  it("menos cantidad: avisa que hay que devolver la diferencia", async () => {
    await e.cambiar((b) => conCantidad(b, A(1), 4))
    await e.pasarUnRato()
    expect(ve().art[1]).toContain("AHORA SON 4 (separaste 10)")
    await marcar(1, 10) // no se enteró y vuelve a poner lo mismo: sigue pendiente
    expect(reng(1).estado_item).toBe("PENDIENTE")
    await marcar(1, 4)
    expect(reng(1)).toMatchObject({ estado_item: "COMPLETO", cantidad_preparada: 4 })
  })

  it("sacado después de separarlo: queda a la vista para devolver y se va al ponerlo en 0", async () => {
    await e.cambiar((b) => sinArticulo(b, A(1)))
    await e.pasarUnRato()
    expect(ve().art[1]).toContain("DEVOLVER 10 AL ESTANTE")
    expect(e.b.items.map((i) => i.articuloId)).toEqual([A(2)]) // al vendedor no le vuelve
    await expect(marcar(1, 10)).rejects.toMatchObject({ status: 409 })
    await marcar(1, 0)
    expect(reng(1)).toBeUndefined()
    await e.confirmar()
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 2: 6 })
  })

  it("sacado y confirmado sin que todavía lo devuelvan: el pedido entra igual y entero", async () => {
    await e.cambiar((b) => sinArticulo(b, A(1)))
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_preparacion")
    expect(await e.pendientes()).toHaveLength(0)
    expect(renglones()).toEqual({ 1: 0, 2: 6 })
  })

  it("lo saca y lo vuelve a cargar igual: no hay nada que rehacer", async () => {
    await e.cambiar((b) => sinArticulo(b, A(1)))
    await e.pasarUnRato()
    await e.cambiar((b) => conArticulo(b, item(1, 10)))
    await e.pasarUnRato()
    expect(tabla("pedidos_detalle")).toHaveLength(2)
    expect(reng(1)).toMatchObject({ cantidad: 10, cantidad_preparada: 10, estado_item: "COMPLETO" })
  })

  it("descartado con mercadería separada: el depósito la devuelve y recién ahí desaparece", async () => {
    await e.vivo.descartar("u1", CLIENTE)
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(ve().cliente).toContain("DEVOLVER TODO AL ESTANTE")
    expect(reng(2)).toBeUndefined() // lo que no se había separado se va solo
    await expect(cerrar()).rejects.toMatchObject({ status: 409 })
    await marcar(1, 0)
    expect(pedidos()[0].estado).toBe("eliminado")
    // y recuperado es un pedido nuevo
    await e.vivo.recuperar("u1", e.guardados.deUsuario("u1")[0]!.id)
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos().map((p) => p.estado)).toEqual(["eliminado", "pendiente"])
  })

  it("el depósito lo suelta: sigue en venta, como si nadie lo hubiera abierto", async () => {
    await picking.soltarPedido(base.cliente, pedidos()[0].id, { usuario: ANA })
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(reng(1)).toMatchObject({ cantidad_preparada: 0, estado_item: "PENDIENTE" })
    await e.confirmar()
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("pendiente")
  })
})

// ─── Dos vendedores, un pedido (Juan 15/12/2026, docs/DOS-VENDEDORES.md) ─────
// Fabián (u1, "vend", el principal) y Daniel (u2, "vend2"), cada uno con su teléfono.

describe("cliente de dos vendedores", () => {
  let f: Equipo, d: Equipo
  /** Lo que tiene guardado ese teléfono: el carrito o, si ya confirmó, la cola */
  const enElTelefono = async (q: Equipo) => Object.fromEntries(q.b ? q.b.items.map((i) => [Number(i.articuloId.slice(-4)), i.cantidad]) : (await q.pendientes()).flatMap((o) => (o.payload as OpPedido).items ?? []).map((i) => [Number(i.articulo_id.slice(-4)), i.cantidad]))
  const partes = (id = pedidos()[0]?.id) => Object.fromEntries(tabla("pedidos_detalle").filter((x) => x.pedido_id === id && x.cantidad > 0).map((x) => [Number(x.articulo_id.slice(-4)), x.vendedores ?? null]))
  const vivos = () => pedidos().filter((p) => p.estado !== "eliminado")
  /** Baja "Mis pedidos" en ese teléfono, como la sincronización */
  const baja = (q: Equipo) => { q.replica.clear(); for (const p of pedidos()) { const fila = filaDePedido.de(p.id, [VENDEDOR[q.uid]!]); if (fila) q.replica.set(p.id, fila) } }
  const carga = (q: Equipo, n: number, c: number) => q.cambiar((b) => conArticulo(b, item(n, c)))
  const compartir = () => Object.assign(tabla("clientes")[0], { vendedor2_id: "vend2", vendedores_ids: ["vend", "vend2"] })
  beforeEach(async () => { compartir(); f = e; d = await Equipo.nuevo("u2") })

  it("los dos a la vez: un solo pedido, cada renglón con su dueño, y cada teléfono ve solo lo suyo", async () => {
    await Promise.all([carga(f, 1, 3), carga(d, 2, 6)])
    await Promise.all([f.pasarUnRato(), d.pasarUnRato()])
    await Promise.all([f.pasarUnRato(), d.pasarUnRato()]) // el que no tenía el turno reintenta
    expect(pedidos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
    expect(S.turno).toBeNull()
    expect(f.b.vivo).toMatchObject({ compartido: true, servidor: { [A(1)]: 3 } })
    expect(d.b.vivo).toMatchObject({ compartido: true, servidor: { [A(2)]: 6 } })
    expect(situacion(f.b, await f.pendientes())).toBe("subido")
    expect(situacion(d.b, await d.pendientes())).toBe("subido")
    baja(f)
    const v = f.replica.get(pedidos()[0].id).pedido
    expect(v.pedidos_detalle.map((x: any) => [x.articulo_id, x.cantidad])).toEqual([[A(1), 3]])
    expect(v.compartido).toMatchObject({ con: "Daniel", confirmo: null, se_suma: true, otros: [{ articulo_id: A(2), cantidad: 6, vendedor: "Daniel" }] })
  })

  it("el otro tiene el turno para crearlo: no se rechaza nada, queda en la cola y entra al soltarlo", async () => {
    S.sinTurno = true
    await carga(d, 2, 6)
    await d.pasarUnRato()
    expect(pedidos()).toHaveLength(0)
    expect((await d.pendientes()).every((o) => o.estado !== "rechazado")).toBe(true)
    expect(await enElTelefono(d)).toEqual({ 2: 6 })
    S.sinTurno = false
    await d.pasarUnRato()
    expect(partes()).toEqual({ 2: { vend2: 6 } })
  })

  it("el otro lo crea mientras pido el turno: me sumo a ese", async () => {
    await carga(f, 1, 3); await carga(d, 2, 6)
    S.antesDe = (que) => { if (que === "turno") { S.antesDe = null; tabla("pedidos").push({ id: uuid(), numero_pedido: "009", cliente_id: CLIENTE, vendedor_id: "vend", vendedor2_id: "vend2", vendedores_ids: ["vend", "vend2"], movil_local_id: f.b.localId, estado: "en_venta", observaciones: null, eliminado_at: null, created_at: "1" }) } }
    await d.pasarUnRato(); await f.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
  })

  it("el mismo artículo por los dos: un renglón con las dos partes, y cada uno cambia y saca lo suyo", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 1, 6); await d.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend: 3, vend2: 6 } })
    expect(renglones()).toEqual({ 1: 9 })
    await f.cambiar((b) => conCantidad(b, A(1), 10)); await carga(f, 2, 1); await f.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend: 10, vend2: 6 }, 2: { vend: 1 } })
    await f.cambiar((b) => sinArticulo(b, A(1))); await f.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend2: 6 }, 2: { vend: 1 } })
    expect(d.b.items).toHaveLength(1)
  })

  for (const [primero, quien] of [["Fabián", 0], ["Daniel", 1]] as const) {
    it("confirman los dos, primero " + primero + ": un pedido entero, sin sacar lo del otro ni contarlo como sacado", async () => {
      const [a, b] = quien ? [d, f] : [f, d]
      await carga(f, 1, 3); await f.pasarUnRato()
      await carga(d, 2, 6); await carga(d, 1, 1); await d.pasarUnRato()
      await a.confirmar(); await a.pasarUnRato()
      expect(a.b).toBeNull()
      expect(pedidos()[0].estado).toBe("pendiente")
      expect(partes()).toEqual({ 1: { vend: 3, vend2: 1 }, 2: { vend2: 6 } })
      // El segundo todavía estaba cargando: lo que faltaba entra al confirmar
      await carga(b, 5, 2); await b.pasarUnRato()
      expect(b.b.vivo!.aviso).toMatchObject({ codigo: "PEDIDO_TOMADO", mensaje: expect.stringContaining(primero + " ya confirmó") })
      expect(await enElTelefono(b)).toEqual(quien ? { 1: 3, 5: 2 } : { 1: 1, 2: 6, 5: 2 })
      await b.confirmar(); await b.pasarUnRato()
      expect(b.b).toBeNull()
      expect(await b.pendientes()).toHaveLength(0)
      expect(vivos()).toHaveLength(1)
      expect(partes()).toEqual({ 1: { vend: 3, vend2: 1 }, 2: { vend2: 6 }, 5: { [VENDEDOR[b.uid]!]: 2 } })
      expect(tabla("pedidos_equipos").every((x) => x.confirmado_at)).toBe(true)
      expect([...claves.values()].flatMap((r) => r.body.resultado?.sacados ?? [])).toEqual([])
    })
  }

  it("uno sin señal, el otro confirma: al volver la señal lo suyo se suma al mismo pedido", async () => {
    d.conSenal = false
    await carga(d, 2, 6); await d.pasarUnRato()
    await carga(f, 1, 3); await f.confirmar(); await f.pasarUnRato()
    await d.confirmar()
    expect(await enElTelefono(d)).toEqual({ 2: 6 })
    d.conSenal = true
    await d.pasarUnRato()
    expect(vivos()).toHaveLength(1)
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
  })

  it("los dos sin señal todo el día y vuelven a la vez: un solo pedido", async () => {
    f.conSenal = d.conSenal = false
    await carga(f, 1, 3); await carga(d, 2, 6); await f.confirmar(); await d.confirmar()
    f.conSenal = d.conSenal = true
    await Promise.all([f.pasarUnRato(), d.pasarUnRato()])
    await Promise.all([f.pasarUnRato(), d.pasarUnRato()])
    expect(vivos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
    expect(await f.pendientes()).toHaveLength(0)
    expect(await d.pendientes()).toHaveLength(0)
  })

  it("descarta uno: se va solo lo suyo; si después descarta el otro, recién ahí se elimina", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 1, 6); await carga(d, 2, 1); await d.pasarUnRato()
    await f.vivo.descartar("u1", CLIENTE); await f.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(partes()).toEqual({ 1: { vend2: 6 }, 2: { vend2: 1 } })
    await carga(d, 3, 4); await d.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend2: 6 }, 2: { vend2: 1 }, 3: { vend2: 4 } })
    // El que descartó puede volver a cargar: se suma otra vez al mismo
    await f.cambiar(() => conArticulo(nuevoBorrador(CLIENTE, "Don José"), item(4, 1))); await f.pasarUnRato()
    expect(pedidos()).toHaveLength(1)
    expect(partes()[4]).toEqual({ vend: 1 })
    await f.vivo.descartar("u1", CLIENTE); await f.pasarUnRato()
    await d.vivo.descartar("u2", CLIENTE); await d.pasarUnRato()
    expect(vivos()).toHaveLength(0)
  })

  it("descartar no borra lo que cargó la oficina", async () => {
    await carga(d, 2, 6); await d.pasarUnRato()
    oficina.agrega(7, 2)
    await d.vivo.descartar("u2", CLIENTE); await d.pasarUnRato()
    expect(pedidos()[0].estado).toBe("en_venta")
    expect(renglones()).toEqual({ 7: 2 })
  })

  it("el otro ya confirmó y yo descarto: sale lo mío, el pedido sigue", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 2, 6); await d.pasarUnRato()
    await f.confirmar(); await f.pasarUnRato()
    baja(d); await d.vivo.subirTodo() // se entera por la sincronización
    expect(d.b.vivo!.aviso?.codigo).toBe("PEDIDO_TOMADO")
    await d.vivo.descartar("u2", CLIENTE); await d.pasarUnRato()
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(partes()).toEqual({ 1: { vend: 3 } })
  })

  it("el otro descartó el pedido antes de que entrara lo mío: voy en uno nuevo, sin avisos", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 2, 6)
    // Daniel llegó a sumarse pero el servidor se cortó antes de guardar sus renglones
    S.antesDe = (q) => { if (q === "renglon") { S.antesDe = null; throw new Error("corte") } }
    await d.outbox.enviar({ forzar: true }); await d.vivo.subirTodo(); await d.outbox.enviar({ forzar: true })
    S.antesDe = null
    await f.vivo.descartar("u1", CLIENTE); await f.pasarUnRato()
    await d.pasarUnRato()
    expect(vivos()).toHaveLength(1)
    expect(partes(vivos()[0].id)).toEqual({ 2: { vend2: 6 } })
    expect(d.b.vivo!.aviso).toBeFalsy()
  })

  it("el depósito ya lo cerró: lo que faltaba queda en el teléfono y se manda como pedido nuevo, sin repetir lo que entró", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 2, 6); await d.pasarUnRato()
    await f.confirmar(); await f.pasarUnRato()
    pedidos()[0].estado = "listo"
    await d.cambiar((b) => conArticulo(conCantidad(b, A(2), 8), item(5, 2)))
    await d.confirmar(); await d.pasarUnRato()
    const op = (await d.pendientes())[0]!
    expect(op).toMatchObject({ estado: "rechazado", resultado: { codigo: "PEDIDO_CERRADO" } })
    expect((op.payload as OpPedido).items).toHaveLength(2)
    await d.vivo.editar("u2", op)
    expect(d.b.items.map((i) => [i.articuloId, i.cantidad])).toEqual([[A(2), 2], [A(5), 2]])
    await d.confirmar(); await d.pasarUnRato()
    expect(partes(pedidos()[0].id)).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
    expect(pedidos()).toHaveLength(2)
    expect(partes(pedidos()[1].id)).toEqual({ 2: { vend2: 2 }, 5: { vend2: 2 } })
  })

  it("después de confirmar, lo próximo que carga es otro pedido (y el otro sigue en el primero)", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    await carga(d, 2, 6); await d.pasarUnRato()
    await f.confirmar(); await f.pasarUnRato()
    await carga(f, 9, 1); await f.pasarUnRato()
    expect(pedidos()).toHaveLength(2)
    expect(partes(pedidos()[1].id)).toEqual({ 9: { vend: 1 } })
    await d.confirmar(); await d.pasarUnRato()
    expect(partes(pedidos()[0].id)).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
    expect(partes(pedidos()[1].id)).toEqual({ 9: { vend: 1 } })
  })

  it("reintentos: se pierden las respuestas de los dos en cada paso y nada se duplica ni se pisa", async () => {
    f.pierdeRespuesta = d.pierdeRespuesta = true
    await carga(f, 1, 3); await carga(d, 1, 5)
    await f.pasarUnRato(); await d.pasarUnRato()
    await carga(f, 2, 2); await f.confirmar(); await d.confirmar()
    await f.pasarUnRato(); await d.pasarUnRato()
    f.pierdeRespuesta = d.pierdeRespuesta = false
    await f.abrirApp(); await d.abrirApp()
    await d.pasarUnRato(); await f.pasarUnRato()
    expect(vivos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 3, vend2: 5 }, 2: { vend: 2 } })
    expect((await f.pendientes()).length + (await d.pendientes()).length).toBe(0)
  })

  it("el servidor se corta en cada renglón: el pedido termina entero, uno solo", async () => {
    let n = 0
    S.antesDe = (q) => { if (q === "renglon" && ++n % 2) throw new Error("corte") }
    await carga(f, 1, 1); await carga(f, 2, 2); await carga(d, 2, 3); await carga(d, 3, 4)
    await f.confirmar(); await d.confirmar()
    for (let i = 0; i < 12; i++) { await f.pasarUnRato(); await d.pasarUnRato() }
    expect(vivos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 1 }, 2: { vend: 2, vend2: 3 }, 3: { vend2: 4 } })
    expect(S.turno).toBeNull()
  })

  it("condiciones y observación: cada uno aplica solo lo que cambió", async () => {
    await carga(f, 1, 3); await f.cambiar((b) => ({ ...b, cond: { ...b.cond, metodo: "Final" }, obs: "dejar en portería" })); await f.pasarUnRato()
    await carga(d, 2, 6); await d.pasarUnRato()
    expect(pedidos()[0]).toMatchObject({ metodo_facturacion_pedido: "Final", observaciones: "dejar en portería" })
    baja(d); await d.vivo.subirTodo()
    expect(d.b).toMatchObject({ cond: { metodo: "Final" }, obs: "dejar en portería" }) // Daniel ve los mismos precios
    expect(await d.pendientes()).toHaveLength(0)
    await d.cambiar((b) => ({ ...b, obs: b.obs + " · llamar antes" })); await d.pasarUnRato()
    await f.confirmar(); await f.pasarUnRato()
    await d.confirmar(); await d.pasarUnRato()
    expect(pedidos()[0]).toMatchObject({ metodo_facturacion_pedido: "Final", observaciones: "dejar en portería · llamar antes" })
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
  })

  it("compartido desde antes: el pedido viejo del principal queda suyo y el otro se suma", async () => {
    Object.assign(tabla("clientes")[0], { vendedor2_id: null, vendedores_ids: ["vend"] })
    await carga(f, 1, 3); await f.pasarUnRato()
    expect(partes()).toEqual({ 1: null })
    compartir(); Object.assign(pedidos()[0], { vendedor2_id: "vend2", vendedores_ids: ["vend", "vend2"] })
    await carga(d, 1, 2); await d.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend: 3, vend2: 2 } })
    await carga(f, 4, 1); await f.confirmar(); await f.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend: 3, vend2: 2 }, 4: { vend: 1 } })
  })

  it("el pedido que armó la oficina (mail) no se mezcla con lo que carga el vendedor", async () => {
    tabla("pedidos").push({ id: uuid(), numero_pedido: "001", cliente_id: CLIENTE, vendedor_id: "vend", vendedor2_id: "vend2", vendedores_ids: ["vend", "vend2"], movil_local_id: null, estado: "pendiente", observaciones: null, eliminado_at: null, created_at: "1" })
    await carga(d, 2, 6); await d.pasarUnRato()
    expect(pedidos()).toHaveLength(2)
    expect(renglones(pedidos()[0].id)).toEqual({})
  })

  it("0.4.22 (manda el pedido entero, sin saber de partes): tampoco saca ni duplica lo del otro", async () => {
    await carga(f, 1, 3); await f.pasarUnRato()
    const local = uuid()
    const viejo = (k: string, tipo: string, extra: any = {}) => servidor({ tipo, idempotency_key: k, device_id: "d2", app_version: "0.4.22", capturado_at: "2026-12-15T15:00:00Z", payload: { local_id: local, pedido_id: null, cliente_id: CLIENTE, items: [{ articulo_id: A(2), cantidad: 6, precio: 100 }], cond: { metodo_facturacion_pedido: null, lista_precio_pedido_id: null, bonif_pedido: null }, observaciones: null, precios_al: null, ...extra } }, "u2")
    expect((await viejo("k1", "pedido.crear")).status).toBe(200)
    expect((await viejo("k2", "pedido.crear")).status).toBe(200)
    expect(pedidos()).toHaveLength(1)
    expect(partes()).toEqual({ 1: { vend: 3 }, 2: { vend2: 6 } })
    // Edita desde "Mis pedidos": lo que bajó es solo lo suyo
    expect((await viejo("k3", "pedido.editar", { pedido_id: pedidos()[0].id, items: [{ articulo_id: A(5), cantidad: 1, precio: 100 }] })).status).toBe(200)
    expect(partes()).toEqual({ 1: { vend: 3 }, 5: { vend2: 1 } })
    expect((await servidor({ tipo: "pedido.eliminar", idempotency_key: "k4", device_id: "d2", app_version: "0.4.22", capturado_at: "2026-12-15T15:00:00Z", payload: { pedido_id: pedidos()[0].id } }, "u2")).status).toBe(200)
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(partes()).toEqual({ 1: { vend: 3 } })
    await f.confirmar(); await f.pasarUnRato()
    expect(partes()).toEqual({ 1: { vend: 3 } })
  })

  it("un vendedor que no comparte el cliente no puede cargarle", async () => {
    Object.assign(tabla("clientes")[0], { vendedor2_id: null, vendedores_ids: ["vend"] })
    await carga(d, 2, 6); await d.confirmar(); await d.pasarUnRato()
    expect(pedidos()).toHaveLength(0)
    expect(await enElTelefono(d)).toEqual({ 2: 6 })
  })

  it("no se puede leer el cliente: se reintenta, nunca se rechaza el pedido", async () => {
    const { from } = base.cliente
    base.cliente.from = (t: string) => (t === "clientes" ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: new Error("timeout") }) }) }) } : from(t)) as any
    await carga(d, 2, 6); await d.confirmar(); await d.pasarUnRato()
    base.cliente.from = from
    expect((await d.pendientes())[0]!.estado).not.toBe("rechazado")
    await d.pasarUnRato()
    expect(partes()).toEqual({ 2: { vend2: 6 } })
  })
})

describe("cliente de un solo vendedor: nada cambia", () => {
  it("no pide turno, no anota equipos ni partes, y la respuesta es la de siempre", async () => {
    S.sinTurno = true
    await e.cambiar((b) => conArticulo(b, item(1, 3))); await e.pasarUnRato()
    await e.confirmar(); await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("pendiente")
    expect(tabla("pedidos_equipos")).toEqual([])
    expect(tabla("pedidos_detalle")[0]).not.toHaveProperty("vendedores")
    expect([...claves.values()].every((r) => !("compartido" in r.body.resultado))).toBe(true)
  })
})

describe("qué cambió cada vendedor (puro)", () => {
  it("condTocada: solo lo distinto a lo que conocía; sin base, lo que eligió", () => {
    const base0 = { metodo_facturacion_pedido: "Final", lista_precio_pedido_id: null, bonif_pedido: { general: 5, viajante: 2 } }
    expect(condTocada(base0, base0)).toEqual({})
    expect(condTocada({ ...base0, metodo_facturacion_pedido: null }, base0)).toEqual({ metodo_facturacion_pedido: null })
    expect(condTocada({ ...base0, bonif_pedido: { general: 5, viajante: 3 } }, base0)).toEqual({ bonif_pedido: { viajante: 3 } })
    expect(condTocada({ metodo_facturacion_pedido: null, lista_precio_pedido_id: "neco", bonif_pedido: null }, null)).toEqual({ lista_precio_pedido_id: "neco" })
  })
  it("fusionarObs: nadie pisa la del otro", () => {
    expect(fusionarObs("portería", "", "")).toBe("portería")
    expect(fusionarObs("portería", "llamar", "")).toBe("portería · llamar")
    expect(fusionarObs("portería · llamar", "llamar ya", "llamar")).toBe("portería · llamar ya")
    expect(fusionarObs("portería · llamar", "", "llamar")).toBe("portería")
    expect(fusionarObs("portería", "timbre", "portería")).toBe("timbre")
    expect(fusionarObs(null, "llamar", null)).toBe("llamar")
  })
})
