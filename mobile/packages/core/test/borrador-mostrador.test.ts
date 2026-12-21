import { describe, expect, it } from "vitest"
import { borrarDePc, conItem, guardarEnPc, leerDePc, sinItem, unirBorradores, type BorradorMostrador } from "../../../../lib/pedidos/borrador-mostrador"
import { conContadoTodo, contadoPorDefecto, descuentoContadoPedido, mercaderiaPctDeArticulo } from "../../../../lib/pedidos/contado-mostrador"
import { formDesdeFicha } from "../../../../lib/pedidos/condiciones-form"

// Pedido por mostrador (16/12/2026): el borrador nunca se pierde, y el contado se calcula con
// los mismos resolvers que graban el pedido.

const art = (id: string) => ({ id, descripcion: id }) as any
const borrador = (id: string, hora: string, cantidad = 1): BorradorMostrador => ({
  id, cliente: { id: "c1" } as any, items: cantidad ? [{ articulo: art("a1"), cantidad }] : [], form: null, alcance: null,
  contadoTodo: null, entrega: "", observaciones: "", actualizadoAt: `2026-12-16T${hora}:00.000Z`,
})
const almacen = () => {
  const m = new Map<string, string>()
  return {
    get length() { return m.size }, key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k),
  }
}

describe("borrador del mostrador", () => {
  it("cada usuario recupera solo los suyos, y una copia rota no tapa a las demás", () => {
    const a = almacen()
    guardarEnPc("u1", borrador("b1", "10:00"), a)
    guardarEnPc("u2", borrador("b2", "10:00"), a)
    a.setItem("gm.mostrador.borrador:u1:roto", "{no es json")
    expect(leerDePc("u1", a).map((b) => b.id)).toEqual(["b1"])
    borrarDePc("u1", "b1", a)
    expect(leerDePc("u1", a)).toEqual([])
  })
  it("si la PC no puede guardar, lo dice", () => {
    const lleno = { ...almacen(), setItem: () => { throw new Error("QuotaExceeded") } }
    expect(guardarEnPc("u1", borrador("b1", "10:00"), lleno as any)).toBe(false)
  })
  it("entre la PC y el sistema gana la copia más nueva, venga de donde venga", () => {
    const nuevaEnPc = unirBorradores([borrador("b1", "11:00", 5)], [borrador("b1", "10:00", 2)])
    expect(nuevaEnPc[0].items[0].cantidad).toBe(5)
    const nuevaEnSistema = unirBorradores([borrador("b1", "10:00", 2)], [borrador("b1", "11:00", 7)])
    expect(nuevaEnSistema[0].items[0].cantidad).toBe(7)
  })
  it("no ofrece los ya creados o descartados, ni los vacíos; el último tocado va primero", () => {
    const l = unirBorradores([borrador("b1", "10:00"), borrador("b2", "12:00"), borrador("b3", "13:00"), borrador("b4", "14:00", 0)], [], ["b3"])
    expect(l.map((b) => b.id)).toEqual(["b2", "b1"])
  })
  it("agregar, cambiar y quitar renglones", () => {
    let items = conItem([], art("a1"), 12)
    items = conItem(items, art("a2"), 1)
    items = conItem(items, art("a1"), 24)
    expect(items.map((i) => [i.articulo.id, i.cantidad])).toEqual([["a1", 24], ["a2", 1]])
    expect(sinItem(items, "a1").map((i) => i.articulo.id)).toEqual(["a2"])
  })
})

describe("contado al final del pedido", () => {
  const ficha = (bonificaciones: any[], proveedor: any[] = []) => formDesdeFicha({ cliente: {}, bonificaciones, proveedor, marca: [] })
  const r = (segmento: "limpieza" | "perf0", extra: any = {}) => ({ precio: { precio: 1000, segmento, listaEspecial: false, proveedor_id: null, marca_id: null, ...extra }, cantidad: 2 })
  it("cliente sin contado: la tilde suma el 10 % a todo, menos a lo de lista especial", () => {
    const f = ficha([])
    expect(contadoPorDefecto(f)).toBe("nada")
    expect(descuentoContadoPedido([r("limpieza")], f, null)).toBe(0)
    expect(descuentoContadoPedido([r("limpieza"), r("perf0", { listaEspecial: true })], f, true)).toBe(200)
  })
  it("cliente de contado: arranca tildado y se puede destildar", () => {
    const f = ficha([{ tipo: "contado", segmento: null, porcentaje: 10 }])
    expect(contadoPorDefecto(f)).toBe("todo")
    expect(descuentoContadoPedido([r("limpieza")], f, null)).toBe(200)
    expect(descuentoContadoPedido([r("limpieza")], f, false)).toBe(0)
  })
  it("contado solo en un segmento: parcial", () => {
    const f = ficha([{ tipo: "contado", segmento: "perf0", porcentaje: 10 }])
    expect(contadoPorDefecto(f)).toBe("parcial")
    expect(descuentoContadoPedido([r("limpieza"), r("perf0")], f, null)).toBe(200)
  })
  it("la tilde no pisa los demás descuentos del pedido", () => {
    expect(conContadoTodo({ bonif_pedido: { general: { perf0: 5 } } }, true)).toEqual({ bonif_pedido: { general: { perf0: 5 }, contado_todo: true } })
    expect(conContadoTodo({ a: 1 }, null)).toEqual({ a: 1 })
  })
  it("mercadería: la del proveedor manda sobre la general", () => {
    const f = ficha([{ tipo: "mercaderia", segmento: null, porcentaje: 5 }], [{ ref_id: "p1", nombre: "P", dto_mercaderia_pct: 8 }])
    expect(mercaderiaPctDeArticulo(r("limpieza").precio, f)).toBe(5)
    expect(mercaderiaPctDeArticulo(r("limpieza", { proveedor_id: "p1" }).precio, f)).toBe(8)
  })
})
