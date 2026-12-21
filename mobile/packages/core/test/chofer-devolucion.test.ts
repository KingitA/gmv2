import { describe, expect, it } from "vitest"
import type { OrigenDevolucion } from "@gm/vendedor"
import type { ItemOutbox } from "../src/db/idb"
import { claveItem, type ItemBorrador } from "../../../apps/chofer/src/datos/borrador-devolucion"
import { buscarDevolucion, indiceDevolucion, porCodigo, renglonesDelPedido } from "../../../apps/chofer/src/datos/buscar-devolucion"
import { valorEstimadoDevolucion, valuarDevolucion } from "../../../apps/chofer/src/datos/cuenta-cobro"
import { agruparPorPedido, devueltoSinEnviar, lineasDeDevolucion, renglonRegistrado, trabaParaCorregir, valuarBorrador } from "../../../apps/chofer/src/datos/devolucion"
import { topeDevolucion } from "../../../apps/chofer/src/datos/devolucion-tope"
import { clienteVisible, viajeVisible } from "../../../apps/chofer/src/datos/overlay"
import type { Articulo, ClienteViajeRow, Comprado, DetallePedido, DevolucionRow, OpDevolucionEditar, ViajeDetalle } from "../../../apps/chofer/src/datasets"

// App Chofer — devolver desde el pedido (Juan, 21/12/2026): modal por artículo, búsqueda por texto o
// escaneo (este pedido → lo que compró → toda la tabla) y las devoluciones en una línea por artículo.

const art = (id: string, descripcion: string, extra: Partial<Articulo> = {}): Articulo => ({ id, sku: `S${id}`, ean13: null, descripcion, imagen_url: null, unidades_por_bulto: 12, ...extra })
const det = (id: string, articulo_id: string, cantidad: number, extra: Partial<DetallePedido> = {}): DetallePedido => ({ id, articulo_id, cantidad, precio_final: 100, subtotal: cantidad * 100, articulos: { sku: `S${articulo_id}`, descripcion: `SHAMPOO ${articulo_id}` }, ...extra })
const origen = (extra: Partial<OrigenDevolucion> = {}): OrigenDevolucion => ({ comprobante_venta_id: "fa1", tipo_comprobante: "FA", numero_comprobante: "0003-1", fiscal: true, percepcion_iva: false, bonificado_contado: false, exacto: true, precio: 100, iva_unitario: 21, ...extra })
const item = (articulo_id: string, cantidad: number, pedido_id: string | null, o = origen()): ItemBorrador => ({ articulo_id, sku: null, descripcion: articulo_id, cantidad, precio_venta_original: 100, motivo: "otro", condicion: "vendible", origen: pedido_id ? "pedido" : "vieja", comprobante_venta_id: o.comprobante_venta_id, origen_comp: o, pedido_id })

describe("Buscar un artículo para devolver", () => {
  const articulos = [
    art("cat", "SHAMPOO VIEJO", { ean13: "7790000000009", baja: true }),
    art("comp", "SHAMPOO COMPRADO", { ean13: ["0779000000001", "7790000000002"], marca: "Plusbelle" }),
    art("a", "SHAMPOO a", { ean13: ["7790000000003"], codigo_bulto: "17790000000000" }),
  ]
  const comprados = [{ articulo_id: "comp", sku: "Scomp", descripcion: "SHAMPOO COMPRADO", imagen_url: null, ultimo_precio: 50, ultima_fecha: "2026-08-20", comprobante_venta_id: "x", numero_comprobante: "1", tipo_comprobante: "FA", cantidad_total: 3 }] as Comprado[]
  const ix = indiceDevolucion({ detalle: [det("r1", "a", 6), det("r2", "a", 1, { es_bonificado: true, precio_final: 0 })], pedidoId: "ped1", comprados, articulos })

  it("prioriza este pedido, después lo que compró y al final toda la tabla (con los dados de baja)", () => {
    const r = buscarDevolucion(ix, "shampoo")
    expect(r.map((x) => [x.articulo_id, x.grupo])).toEqual([["a", "pedido"], ["comp", "comprado"], ["cat", "catalogo"]])
    expect(r[0]).toMatchObject({ pedido_id: "ped1", cantidad: 7 })
    expect(r[2]).toMatchObject({ pedido_id: null, baja: true })
  })
  it("palabras en cualquier orden, sin acentos, también por marca", () => {
    expect(buscarDevolucion(ix, "plusbelle shámpoo").map((x) => x.articulo_id)).toEqual(["comp"])
    expect(buscarDevolucion(ix, "inexistente")).toEqual([])
    expect(buscarDevolucion(ix, "  ")).toEqual([])
  })
  it("escaneo: EAN, código de bulto, SKU y el cero que se come el lector", () => {
    expect(porCodigo(ix, "7790000000003")[0]).toMatchObject({ articulo_id: "a", grupo: "pedido" })
    expect(porCodigo(ix, "17790000000000")[0]!.articulo_id).toBe("a")
    expect(porCodigo(ix, "779000000001")[0]!.articulo_id).toBe("comp")
    expect(porCodigo(ix, "Scat")[0]!.articulo_id).toBe("cat")
    expect(porCodigo(ix, "123")).toEqual([])
    expect(porCodigo(ix, "")).toEqual([])
  })
  it("dos pedidos en la parada: cada renglón conserva el suyo", () => {
    expect(renglonesDelPedido([det("1", "a", 2, { pedido_id: "p1" }), det("2", "a", 3, { pedido_id: "p2" })], "p1").map((r) => [r.pedido_id, r.cantidad])).toEqual([["p1", 2], ["p2", 3]])
  })
})

describe("Total a descontar por línea", () => {
  it("la suma de las líneas da el total de la regla única, mezclando factura con percepciones y presupuesto", () => {
    const items = [
      item("a", 3, "p", origen({ percepcion_iva: true, iva_unitario: 21 })),
      item("b", 7, "p", origen({ fiscal: false, tipo_comprobante: "PRES", iva_unitario: null })),
      { ...item("c", 1, "p", origen({ percepcion_iva: true, iva_unitario: null })), precio_venta_original: 33.33 },
    ]
    const v = valuarDevolucion(items, [], 3.5)
    expect(v.total).toBe(valorEstimadoDevolucion(items, [], 3.5))
    expect(Math.round(v.porRenglon.reduce((s, x) => s + x, 0) * 100)).toBe(Math.round(v.total * 100))
    // El de presupuesto vale su precio, sin percepciones
    expect(v.porRenglon[1]).toBe(700)
    // 300 + 63 de IVA + 9 de percepción IVA + 10,50 de IIBB
    expect(v.porRenglon[0]).toBeCloseTo(382.5, 2)
  })

  it("se registra uno por pedido de origen; lo viejo va con el de la parada", () => {
    const items = [item("a", 1, "p1"), item("b", 1, null), item("c", 1, "p0")]
    expect(agruparPorPedido(items, "p1").map((g) => [g.pedido_id, g.items.map((i) => i.articulo_id)])).toEqual([["p1", ["a", "b"]], ["p0", ["c"]]])
    const v = valuarBorrador(items, { pedido: { id: "p1" }, comprados: [], contexto_devolucion: null } as never)
    expect(v.total).toBe(363)
    expect(v.porClave.get(claveItem(items[1]!))).toBe(121)
  })

  it("lo registrado sale en una línea por artículo aunque el servidor lo haya partido; rechazado aparte", () => {
    const r = (articulo_id: string, cantidad: number, valor?: number, estado_renglon: string | null = null) => ({ id: articulo_id + cantidad, articulo_id, cantidad, precio_venta_original: 1, motivo: "", condicion: "", valor, estado_renglon, articulos: { sku: null, descripcion: articulo_id } })
    expect(lineasDeDevolucion({ devoluciones_detalle: [r("a", 24, 240), r("a", 12, 120), r("b", 1, undefined, "rechazado"), r("c", 2)] }).map((l) => [l.descripcion, l.cantidad, l.valor, l.rechazado])).toEqual([
      ["a", 36, 360, false], ["b", 1, null, true], ["c", 2, null, false],
    ])
  })

  it("registrada sin señal: la ficha ya muestra cuánto descuenta cada artículo", () => {
    const op: ItemOutbox = { key: "k", seq: 1, tipo: "viaje.devolucion", capturadoAt: "2026-12-21T12:00:00Z", estado: "pendiente", intentos: 0, proximoIntentoAt: 0, error: null, resultado: null, enviadoAt: null, usuarioId: "yo", etiqueta: null,
      payload: { viaje_id: "v", id: "d", cliente_id: "c", pedido_id: "p1", items: [item("a", 2, "p1")], valor_estimado: 242 } }
    const fila = { viaje_id: "v", cliente_id: "c", devoluciones: [], pagos_registrados: [], comprobantes_pendientes: [], comprados: [], contexto_devolucion: null, pedido: null, resumen: { total_devuelto: 0, total_a_cobrar: 1000, total_cobrado: 0 }, cobro: { comprobantes: [], pedidos: [] } } as unknown as ClienteViajeRow
    const c = clienteVisible(fila, [op])
    expect(c.resumen).toMatchObject({ total_devuelto: 242, total_a_cobrar: 758 })
    expect(lineasDeDevolucion(c.devoluciones[0]!)).toEqual([{ clave: "a|false", articulo_id: "a", descripcion: "a", cantidad: 2, valor: 242, rechazado: false }])
  })
})

describe("Corregir una devolución ya registrada (viaje abierto)", () => {
  let seq = 0
  const op = (tipo: string, payload: unknown, estado: ItemOutbox["estado"] = "pendiente"): ItemOutbox => ({ key: `k${++seq}`, seq, tipo, capturadoAt: "2026-12-21T12:00:00Z", estado, intentos: 0, proximoIntentoAt: 0, error: null, resultado: null, enviadoAt: null, usuarioId: "yo", etiqueta: null, payload })
  const reg = (articulo_id: string, cantidad: number, valor: number) => ({ id: `r${articulo_id}`, articulo_id, cantidad, precio_venta_original: 100, motivo: "otro", condicion: "vendible", valor, comprobante_venta_id: "fa1", articulos: { sku: null, descripcion: articulo_id } })
  const dev = (extra: Partial<DevolucionRow> = {}): DevolucionRow => ({ id: "d", numero_devolucion: "DEV-00001", estado: "pendiente", pedido_id: "p1", monto_total: 500, valor_cobro: 605, devoluciones_detalle: [reg("a", 3, 363), reg("b", 2, 242)], ...extra })
  const ficha = (devoluciones: DevolucionRow[], total = 605) => ({ viaje_id: "v", cliente_id: "c", devoluciones, pagos_registrados: [], comprobantes_pendientes: [], comprados: [], contexto_devolucion: null, pedido: null, resumen: { total_devuelto: total, total_a_cobrar: 1000 - total, total_cobrado: 0 }, cobro: { comprobantes: [], pedidos: [] } }) as unknown as ClienteViajeRow
  const editar = (articulo_id: string, cantidad: number | null, antes: number, valor_antes: number): OpDevolucionEditar => ({
    viaje_id: "v", cliente_id: "c", devolucion_id: "d", articulo_id, item: cantidad === null ? null : item(articulo_id, cantidad, "p1"),
    antes: [{ articulo_id, cantidad: antes, comprobante_venta_id: "fa1" }], valor_antes, valor_despues: (cantidad ?? 0) * 121,
  })

  it("cambiar la cantidad: la línea queda en su lugar y los totales se mueven por la diferencia", () => {
    const c = clienteVisible(ficha([dev()]), [op("viaje.devolucion_editar", editar("a", 1, 3, 363))])
    expect(lineasDeDevolucion(c.devoluciones[0]!).map((l) => [l.articulo_id, l.cantidad, l.valor])).toEqual([["a", 1, 121], ["b", 2, 242]])
    expect(c.devoluciones[0]).toMatchObject({ valor_cobro: 363, editada: true })
    expect(c.resumen).toMatchObject({ total_devuelto: 363, total_a_cobrar: 637 })
  })
  it("quitar un artículo y después el último: la devolución desaparece y no descuenta nada", () => {
    const una = [op("viaje.devolucion_editar", editar("a", null, 3, 363))]
    expect(clienteVisible(ficha([dev()]), una).resumen.total_devuelto).toBe(242)
    const c = clienteVisible(ficha([dev()]), [...una, op("viaje.devolucion_editar", editar("b", null, 2, 242))])
    expect(c.devoluciones).toEqual([])
    expect(c.resumen).toMatchObject({ total_devuelto: 0, total_a_cobrar: 1000 })
  })
  it("si la réplica ya trae el cambio (el servidor contestó y la operación sigue en la cola), no lo cuenta dos veces", () => {
    const c = clienteVisible(ficha([dev({ valor_cobro: 363, devoluciones_detalle: [reg("a", 1, 121), reg("b", 2, 242)] })], 363), [op("viaje.devolucion_editar", editar("a", 1, 3, 363))])
    expect(c.resumen.total_devuelto).toBe(363)
    expect(clienteVisible(ficha([], 0), [op("viaje.devolucion_editar", editar("a", null, 3, 363))]).resumen.total_devuelto).toBe(0)
  })
  it("registrada y corregida sin señal; si el alta fue rechazada, la corrección no vale", () => {
    const alta = { viaje_id: "v", id: "d", cliente_id: "c", pedido_id: "p1", items: [item("a", 3, "p1")], valor_estimado: 363 }
    const c = clienteVisible(ficha([], 0), [op("viaje.devolucion", alta), op("viaje.devolucion_editar", editar("a", 1, 3, 363))])
    expect(c.resumen.total_devuelto).toBe(121)
    const v = { id: "v", viaje: { id: "v", estado: "en_curso" }, dinero: null, paradas: [{ id: "pa", cliente_id: "c", pagos: [], cobrado: 0, devuelto: 0, total_a_cobrar: 1000, minimo_exigido: 0, estado: "pendiente", pedidos: [] }] } as unknown as ViajeDetalle
    expect(viajeVisible(v, [op("viaje.devolucion", alta, "rechazado"), op("viaje.devolucion_editar", editar("a", 1, 3, 363))]).paradas[0]).toMatchObject({ devuelto: 0, total_a_cobrar: 1000 })
    expect(viajeVisible(v, [op("viaje.devolucion", alta), op("viaje.devolucion_editar", editar("a", 1, 3, 363))]).paradas[0]).toMatchObject({ devuelto: 121, total_a_cobrar: 879 })
  })
  it("parada NO ENTREGAR SIN COBRAR cubierta por la devolución: al quitarla vuelve a pendiente", () => {
    const v = { id: "v", viaje: { id: "v", estado: "en_curso" }, dinero: null, paradas: [{ id: "pa", cliente_id: "c", pagos: [], cobrado: 637, devuelto: 363, total_a_cobrar: 637, minimo_exigido: 637, bloquear_entrega: true, estado: "entregado", pedidos: [] }] } as unknown as ViajeDetalle
    expect(viajeVisible(v, [op("viaje.devolucion_editar", editar("a", null, 3, 363))]).paradas[0]).toMatchObject({ estado: "pendiente", minimo_exigido: 1000, reabiertaPorAnulacion: true })
    expect(viajeVisible(v, [op("viaje.devolucion_editar", editar("a", 4, 3, 363))]).paradas[0]!.estado).toBe("entregado")
  })
  it("cuándo no se puede: descontada en un cobro, revisada por depósito o viaje cerrado", () => {
    expect(trabaParaCorregir(dev(), true)).toBeNull()
    expect(trabaParaCorregir(dev(), false)).toMatch(/viaje/)
    expect(trabaParaCorregir(dev({ valor_descontado: 605 }), true)).toMatch(/anulá ese cobro/)
    expect(trabaParaCorregir(dev({ estado: "confirmado" }), true)).toMatch(/Depósito/)
  })
  it("cargada Y cobrada sin señal: queda descontada (ni se corrige ni se descuenta en otro cobro)", () => {
    const alta = { viaje_id: "v", id: "d", cliente_id: "c", pedido_id: "p1", items: [item("a", 3, "p1")], valor_estimado: 363 }
    const cobro = { viaje_id: "v", cliente_id: "c", monto_total: 100, metodos: [{ tipo: "efectivo", monto: 100 }], imputaciones: [], devolucion_ids: ["d"] }
    const c = clienteVisible(ficha([], 0), [op("viaje.devolucion", alta), op("viaje.cobrar", cobro)])
    expect(trabaParaCorregir(c.devoluciones[0]!, true)).toMatch(/anulá ese cobro/)
  })
  it("tope al corregir: lo propio no cuenta como ya devuelto, y lo corregido sin enviar tampoco dos veces", () => {
    const devolvible = [{ comprobante_venta_id: "fa1", articulo_id: "a", vendido: 6, devuelto: 3 }]
    const ops = [op("viaje.devolucion_editar", editar("a", 5, 3, 363))]
    expect(topeDevolucion(devolvible, item("a", 1, "p1"), devueltoSinEnviar(ops, "c"))).toMatchObject({ devuelto: 5, maximo: 1 })
    expect(renglonRegistrado(dev(), "a")).toMatchObject({ cantidad: 3, motivo: "otro", condicion: "vendible" })
    expect(renglonRegistrado(dev(), "zz")).toBeNull()
  })
})
