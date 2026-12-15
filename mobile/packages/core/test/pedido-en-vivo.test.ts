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
import type { OpPedido, PedidoVendedor } from "../../../apps/vendedor/src/datasets"

// ─── Base en memoria ─────────────────────────────────────────────────────────

const base = vi.hoisted(() => {
  const S = { t: {} as Record<string, any[]>, n: 0, verificaciones: 0, viajes: [] as string[], antesDe: null as null | ((que: string) => void) }
  const uuid = () => { S.n++; return `00000000-0000-4000-8000-${String(S.n).padStart(12, "0")}` }
  const tabla = (n: string) => (S.t[n] ??= [])
  // Lo justo de PostgREST que usan los handlers
  function from(nombre: string) {
    const filtros: Array<(f: any) => boolean> = []
    let cambio: any = null, contar = false, uno = false, tope = Infinity
    const valor = (f: any, c: string) => (c.includes("->>") ? f[c.split("->>")[0]!]?.[c.split("->>")[1]!] : f[c]) ?? null
    const q: any = {
      select(_c?: string, o?: any) { contar = !!o?.count; return q },
      eq(c: string, v: any) { filtros.push((f) => valor(f, c) === v); return q },
      neq(c: string, v: any) { filtros.push((f) => valor(f, c) !== v); return q },
      is(c: string, v: any) { filtros.push((f) => valor(f, c) === v); return q },
      in(c: string, v: any[]) { filtros.push((f) => v.includes(valor(f, c))); return q },
      limit(x: number) { tope = x; return q },
      update(v: any) { cambio = v; return q },
      maybeSingle() { uno = true; return q },
      single() { uno = true; return q },
      then(ok: any, mal: any) {
        let filas = tabla(nombre).filter((f) => filtros.every((x) => x(f)))
        if (cambio) for (const f of filas) Object.assign(f, cambio)
        if (nombre === "pedidos_detalle") filas = filas.map((f) => ({ ...f, articulos: tabla("articulos").find((a) => a.id === f.articulo_id) ?? null }))
        filas = filas.slice(0, tope).map((f) => ({ ...f }))
        return Promise.resolve(contar ? { count: filas.length, error: null } : { data: uno ? filas[0] ?? null : filas, error: null }).then(ok, mal)
      },
    }
    return q
  }
  return { S, uuid, tabla, cliente: { from } }
})
const { S, uuid, tabla } = base

vi.mock("@/lib/actions/pedidos", async () => {
  const { capturaActual } = await vi.importActual<any>("../../../../lib/mobile/contexto-captura")
  const { ErrorReglaPedido, MSG_SIN_LISTA } = await import("../../../../lib/pedidos/errores")
  const { esPedidoEditable } = await import("../../../../lib/pedidos/estados")
  const { tabla, uuid, S } = base
  const ped = (id: string) => tabla("pedidos").find((p) => p.id === id)
  const art = (id: string) => tabla("articulos").find((a) => a.id === id)
  const total = (id: string) => { ped(id).total = tabla("pedidos_detalle").filter((d) => d.pedido_id === id && !d.es_bonificado).reduce((s, d) => s + d.cantidad * art(d.articulo_id).precio, 0); return ped(id).total }
  const renglon = (pedido_id: string, articulo_id: string, cantidad: number) => {
    if (!(art(articulo_id)?.precio > 0)) throw new ErrorReglaPedido("sin precio")
    tabla("pedidos_detalle").push({ id: uuid(), pedido_id, articulo_id, cantidad, es_bonificado: false, bonif_merc_origen: null })
  }
  const editable = (id: string) => { if (!esPedidoEditable(ped(id)?.estado)) throw new Error("no editable") }
  return {
    async createPedido(d: any) {
      const cap = capturaActual(d.cliente_id)
      if (cap?.localId && tabla("pedidos").some((p) => p.movil_local_id === cap.localId)) throw Object.assign(new Error("duplicate key"), { code: "23505" })
      for (const i of d.items) if (!(art(i.producto_id)?.precio > 0)) throw new ErrorReglaPedido(MSG_SIN_LISTA)
      const p = { id: uuid(), numero_pedido: `00${2000 + tabla("pedidos").length}`, cliente_id: d.cliente_id, vendedor_id: "vend", movil_local_id: cap?.localId ?? null, estado: d.estado_inicial, observaciones: d.observaciones ?? null, eliminado_at: null, metodo_facturacion_pedido: d.metodo_facturacion_pedido ?? null, fecha: cap?.fecha, creado_con: d }
      tabla("pedidos").push(p)
      S.antesDe?.("renglones")
      for (const i of d.items) renglon(p.id, i.producto_id, i.cantidad)
      total(p.id)
      return p
    },
    async agregarItemPedido(id: string, a: string, c: number) { editable(id); renglon(id, a, c); total(id) },
    async actualizarCantidadItem(d: string, id: string, c: number) { editable(id); tabla("pedidos_detalle").find((x) => x.id === d).cantidad = c; total(id) },
    async eliminarItemPedido(d: string, id: string) { editable(id); const t = tabla("pedidos_detalle"); t.splice(t.findIndex((x) => x.id === d), 1); total(id) },
    async agregarItemBonificado() {},
    async guardarCondicionesPedido(id: string, c: any) { ped(id).condiciones = c },
    async aplicarCondicionesPedidoVendedor(id: string, c: any) { editable(id); ped(id).metodo_facturacion_pedido = c.metodo_facturacion_pedido; ped(id).bonif_pedido = c.bonif_pedido; ped(id).veces_cond = (ped(id).veces_cond ?? 0) + 1 },
    async confirmarPedidoVendedor(id: string, o: any) {
      editable(id)
      const p = ped(id)
      if (p.estado === "en_venta") p.estado = o.a_revision ? "en_revision" : "pendiente"
      if (o.observaciones !== undefined) p.observaciones = o.observaciones || null
      return { numero_pedido: p.numero_pedido, estado: p.estado, total: total(id) }
    },
    async softDeletePedido(id: string) { ped(id).estado = "eliminado"; ped(id).eliminado_at = "2026-12-15T12:00:00Z" },
  }
})
vi.mock("@/lib/pricing/motor", async () => ({
  ...(await vi.importActual<any>("../../../../lib/pricing/motor")),
  prepararMotorCliente: (_i: any, o: any) => ({ precio: (a: any) => ({ precio: a.precio, segmento: "limpieza_bazar", sinLista: false, sinMetodo: !!a.pide_metodo && !o.metodo_facturacion_pedido }) }),
}))
vi.mock("@/lib/mobile/precios-integridad", () => ({
  insumosAFecha: async (_a: any, _c: string, ids: string[]) => ({ insumos: { cliente: { lista_precio_id: "neco", metodo_facturacion: "Factura" }, condicionesProveedor: [], condicionesMarca: [], bonificaciones: [] }, articulos: base.tabla("articulos").filter((a) => ids.includes(a.id)) }),
  verificarPreciosCapturados: async () => { base.S.verificaciones++; return { ok: true } },
}))
vi.mock("@/lib/pedidos/condiciones-pedido", () => ({ leerFichaComercial: async () => ({ snapshot: { congelada: true }, condicionesProveedor: [], condicionesMarca: [] }) }))
vi.mock("@/lib/mobile/sync/vendedor", () => ({
  vendedorIdsDe: async () => ["vend"], cargarClientesVendedor: async () => [], cargarCuentaCliente: async () => null, cargarPedidosVendedor: async () => [],
  cargarViajeVendedor: async () => null, filasBilleteraCaja: async () => [],
}))
vi.mock("@/lib/vendedor/viajes-reparto", () => ({ asignarPedidoAlViaje: async (_s: any, _a: any, _v: any, pedidoId: string, viajeId: string) => { base.S.viajes.push(`${pedidoId}:${viajeId}`); return { ok: true } } }))
vi.mock("@/lib/vendedor/session", () => ({ listasPermitidasDe: () => ["neco"] }))
vi.mock("@/lib/cobranzas/fotos", () => ({ subirFotosPendientes: async () => [] }))
vi.mock("@/lib/cuenta-corriente/retiro", () => ({ ErrorRetiro: class extends Error {}, registrarRetiro: async () => ({}) }))
vi.mock("@/lib/mobile/outbox/rutas", () => ({ llamarRuta: async () => ({}) }))
vi.mock("@/app/api/vendedor/clientes/route", () => ({ POST: null }))
vi.mock("@/app/api/vendedor/cliente/[id]/route", () => ({ PATCH: null }))
vi.mock("@/app/api/vendedor/cliente/[id]/bonificaciones/route", () => ({ PUT: null }))
vi.mock("@/app/api/vendedor/viajes/[id]/route", () => ({ PATCH: null }))
vi.mock("@/app/api/viajante/cobro/route", () => ({ POST: null }))
vi.mock("@/app/api/viajante/cobro/[id]/route", () => ({ DELETE: null }))
vi.mock("@/app/api/viajante/devolucion/route", () => ({ POST: null }))

// importActual: el tsc de mobile/ no tiene los tipos del ERP (Next, Supabase); esos archivos los chequea el del repo
const { HANDLERS_VENDEDOR } = await vi.importActual<any>("../../../../lib/mobile/outbox/vendedor")

// ─── Equipo + servidor ───────────────────────────────────────────────────────

const CLIENTE = "11111111-1111-4111-8111-111111111111"
const VIAJE = "22222222-2222-4222-8222-222222222222"
const A = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`
const item = (n: number, cantidad: number) => ({ articuloId: A(n), cantidad, art: { descripcion: `ART ${n}`, sku: String(n), unidades_por_bulto: 12, imagen_url: null } })

/** Igual que app/api/mobile/outbox/route.ts: idempotencia por clave, rechazo 422, transitorio 503. */
const claves = new Map<string, { status: number; body: any }>()
async function servidor(m: any): Promise<{ status: number; body: any }> {
  const previa = claves.get(m.idempotency_key)
  if (previa) return previa
  const h = HANDLERS_VENDEDOR.find((x: any) => x.tipo === m.tipo)!
  const invalida = h.validar?.(m.payload)
  if (invalida) return { status: 422, body: { estado: "rechazado", error: invalida } }
  let r: { status: number; body: any }
  try {
    const ctx = { request: null, supabase: base.cliente, admin: base.cliente, sesion: { user: { id: "u1" }, roles: ["vendedor"] } } as any
    r = { status: 200, body: { estado: "aplicado", resultado: await h.aplicar(ctx, m) } }
  } catch (e: any) {
    if (e?.constructor?.name !== "RechazoNegocio") return { status: 503, body: { error: e.message } }
    r = { status: 422, body: { estado: "rechazado", error: e.message, codigo: e.codigo, datos: e.datos } }
  }
  claves.set(m.idempotency_key, r)
  return r
}

class Equipo {
  conSenal = true
  /** El servidor aplica pero la respuesta se pierde (corte justo después) */
  pierdeRespuesta = false
  llamadas!: ReturnType<typeof apiFalsa>["llamadas"]
  outbox!: Outbox
  almacen!: AlmacenBorradores
  vivo!: PedidoEnVivo
  private constructor(public db: Db) {}
  static async nuevo() { const e = new Equipo(await dbNueva()); await e.abrirApp(); return e }
  /** Abrir (o volver a abrir) la app sobre la misma base del equipo. */
  async abrirApp() {
    const { api, llamadas } = apiFalsa((async ({ body }: any) => {
      if (!this.conSenal) return "red"
      const r = await servidor(body)
      return this.pierdeRespuesta ? "red" : r
    }) as any)
    this.llamadas = llamadas
    this.outbox = new Outbox(this.db, api, { app: "vendedor", deviceId: "d", appVersion: "0.4.23", usuarioActual: () => "u1", autoEnviar: false })
    await this.outbox.iniciar()
    this.almacen = new AlmacenBorradores({ db: this.db })
    await this.almacen.cargar()
    const rt = { db: this.db, outbox: this.outbox, auth: { sesion: { user: { id: "u1" } }, suscribir: () => () => {} } } as any
    this.vivo = new PedidoEnVivo(rt, this.almacen, 1e9, () => "2026-12-15T11:00:00Z")
    this.vivo.iniciar()
  }
  get b() { return this.almacen.de("u1", CLIENTE)! }
  cambiar(fn: (b: Borrador) => Borrador) { return this.almacen.guardar("u1", fn(this.almacen.de("u1", CLIENTE) ?? nuevoBorrador(CLIENTE, "Don José"))) }
  /** Pasó el ratito de agrupado: planea y manda lo que haya. */
  async pasarUnRato() { await this.vivo.subirTodo(); await this.outbox.enviar({ forzar: true }); await this.vivo.subirTodo(); await this.outbox.enviar({ forzar: true }) }
  pendientes() { return this.outbox.noEnviados() }
  async confirmar() {
    const b = this.b
    const payload: OpPedido = {
      local_id: b.localId, pedido_id: null, cliente_id: CLIENTE, items: b.items.map((i) => ({ articulo_id: i.articuloId, cantidad: i.cantidad, precio: 100, detalle_id: i.detalleId ?? null })),
      cond: condParaServidor(b.cond), observaciones: b.obs || null, precios_al: null, ...(b.viaje ? { viaje_id: b.viaje.id } : {}), vista: { cliente_nombre: "Don José", total: 1 },
    }
    await this.vivo.confirmar("u1", CLIENTE, { tipo: "pedido.crear", payload, etiqueta: "Pedido" })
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
  S.t = {}; S.n = 0; S.verificaciones = 0; S.viajes = []; S.antesDe = null; claves.clear()
  tabla("clientes").push({ id: CLIENTE, nombre: "Don José", activo: true, vendedor_id: "vend" })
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

  it("carrito vacío: no queda un en_venta colgado, y lo próximo es otro pedido", async () => {
    await e.cambiar((b) => conArticulo(b, item(1, 3)))
    await e.pasarUnRato()
    await e.cambiar((b) => sinArticulo(b, A(1)))
    await e.pasarUnRato()
    expect(pedidos()[0].estado).toBe("eliminado")
    await e.cambiar((b) => conArticulo(b, item(2, 1)))
    await e.pasarUnRato()
    expect(pedidos().map((p) => p.estado)).toEqual(["eliminado", "en_venta"])
    expect(renglones(pedidos()[1].id)).toEqual({ 2: 1 })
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

  it("agregó o cambió algo justo antes de confirmar: queda lo de la oficina en lo que el vendedor no tocó", async () => {
    oficina.agrega(50, 7)
    oficina.cambia(2, 60)
    await e.cambiar((b) => conCantidad(b, A(1), 4))
    await e.confirmar()
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 4, 2: 60, 50: 7 })
    expect(pedidos()[0].estado).toBe("pendiente")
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

  it("sacó un artículo que el vendedor no volvió a tocar: se va del carrito, avisando", async () => {
    oficina.saca(2)
    await e.cambiar((b) => conCantidad(b, A(1), 5))
    await e.pasarUnRato()
    expect(renglones()).toEqual({ 1: 5 })
    expect(e.b.items.map((i) => i.articuloId)).toEqual([A(1)])
    expect(e.b.vivo!.aviso!.codigo).toBe("OFICINA")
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

  it("confirmar un pedido que subió en vivo exige lista y método en todos los renglones", async () => {
    tabla("articulos").find((a) => a.id === A(7)).pide_metodo = true
    await e.cambiar((b) => conArticulo(conArticulo(b, item(1, 3)), item(7, 2)))
    await e.pasarUnRato()
    await e.confirmar()
    await e.pasarUnRato()
    expect((await e.pendientes())[0]).toMatchObject({ estado: "rechazado", tipo: "pedido.crear" })
    expect(pedidos()[0].estado).toBe("en_venta")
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
