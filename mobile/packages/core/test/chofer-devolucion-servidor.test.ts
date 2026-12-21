import { beforeEach, describe, expect, it, vi } from "vitest"

// Servidor: corregir una devolución ya registrada en el viaje (lib/viajes/devolucion-editar.ts), con
// una base de mentira en memoria. El origen/precio y la revisión tienen sus propios tests.
const revisar = vi.hoisted(() => vi.fn())
const preparar = vi.hoisted(() => vi.fn())
const excede = vi.hoisted(() => vi.fn())
vi.mock("@/lib/deposito/devoluciones", () => ({ revisarDevolucion: revisar }))
vi.mock("@/lib/cobranzas/origen-devolucion", () => ({ prepararRenglonesDevolucion: preparar }))
vi.mock("@/lib/cobranzas/tope-devolucion", async (orig) => ({ ...(await orig<object>()), excedeTopeDevolucion: excede }))

// Ruta en una variable: el tsc de mobile/ no conoce los alias "@/" del ERP (lo tipa el tsc del repo)
const RUTA = new URL("../../../../lib/viajes/devolucion-editar.ts", import.meta.url).href
const { editarDevolucionDelViaje, MOTIVO_QUITADA } = await import(/* @vite-ignore */ RUTA)

type Fila = Record<string, any>
let T: Record<string, Fila[]>
let fallaInsert: { message: string } | null
let n = 0
/** Lo mínimo de supabase-js que usa la función */
const sb = {
  from(tabla: string) {
    let accion = "select", datos: any = null, uno = false
    const filtros: Array<(f: Fila) => boolean> = []
    const q: any = {
      select: () => q, limit: () => q,
      eq: (c: string, v: unknown) => (filtros.push((f) => f[c] === v), q),
      in: (c: string, v: unknown[]) => (filtros.push((f) => v.includes(f[c])), q),
      delete: () => ((accion = "delete"), q),
      update: (d: Fila) => ((accion = "update"), (datos = d), q),
      insert: (d: Fila[]) => ((accion = "insert"), (datos = d), q),
      maybeSingle: () => ((uno = true), q),
      then(ok: (r: any) => unknown) {
        const pasa = (f: Fila) => filtros.every((x) => x(f))
        const filas = T[tabla]!.filter(pasa)
        if (accion === "delete") T[tabla] = T[tabla]!.filter((f) => !pasa(f))
        if (accion === "update") filas.forEach((f) => Object.assign(f, datos))
        if (accion === "insert") {
          if (fallaInsert) { const error = fallaInsert; fallaInsert = null; return ok({ data: null, error }) }
          T[tabla]!.push(...datos.map((d: Fila) => ({ id: `n${++n}`, ...d })))
        }
        return ok({ data: uno ? (filas[0] ?? null) : filas, error: null })
      },
    }
    return q
  },
} as any

const editar = (articuloId: string, item: any) => editarDevolucionDelViaje(sb, { viajeId: "v", devolucionId: "d", articuloId, item, usuarioId: "u", usuarioNombre: "Chofer" })
const arts = () => T.devoluciones_detalle!.map((x) => [x.articulo_id, x.cantidad])

beforeEach(() => {
  fallaInsert = null
  revisar.mockReset()
  excede.mockReset().mockResolvedValue(null)
  preparar.mockReset().mockImplementation(async (_s, _c, items) => items.map((i: any) => ({ ...i, precio_venta_original: 100, comprobante_venta_id: "fa1" })))
  T = {
    devoluciones: [{ id: "d", numero_devolucion: "DEV-00007", estado: "pendiente", viaje_id: "v", cliente_id: "c", pedido_id: "p", observaciones: null, motivo_rechazo: null, monto_total: 500 }],
    devoluciones_detalle: [{ id: "r1", devolucion_id: "d", articulo_id: "a", cantidad: 3, precio_venta_original: 100 }, { id: "r2", devolucion_id: "d", articulo_id: "b", cantidad: 2, precio_venta_original: 100 }],
    devoluciones_descuentos: [],
  }
})

describe("editarDevolucionDelViaje", () => {
  it("cambia la cantidad, recalcula el total y no cuenta lo propio en el tope; reenviarlo da lo mismo", async () => {
    const item = { cantidad: 1, motivo: "rotura", condicion: "no_vendible" }
    await editar("a", item)
    await editar("a", item)
    expect(arts()).toEqual([["b", 2], ["a", 1]])
    expect(T.devoluciones_detalle![1]).toMatchObject({ es_vendible: false, motivo: "rotura", comprobante_venta_id: "fa1" })
    expect(T.devoluciones![0]!.monto_total).toBe(300)
    expect(preparar.mock.calls[0]![3]).toEqual({ pedidoId: "p", excluirDevolucionId: "d" })
    expect(excede.mock.calls[0]![2]).toEqual({ excluirDevolucionId: "d" })
  })
  it("quita un artículo; el último deja la devolución rechazada (no la borra)", async () => {
    await editar("a", null)
    expect(arts()).toEqual([["b", 2]])
    expect(T.devoluciones![0]!.monto_total).toBe(200)
    expect(revisar).not.toHaveBeenCalled()
    expect(await editar("b", null)).toMatchObject({ quitada: true })
    expect(revisar.mock.calls[0]![1]).toMatchObject({ devolucionId: "d", renglones: [{ id: "r2", aceptar: false }], motivoGeneral: MOTIVO_QUITADA })
    // Reintento tras un corte: ya está hecho
    Object.assign(T.devoluciones![0]!, { estado: "rechazado", motivo_rechazo: MOTIVO_QUITADA })
    expect(await editar("b", null)).toMatchObject({ quitada: true })
    expect(revisar).toHaveBeenCalledTimes(1)
  })
  it("no toca nada si ya se descontó en un cobro, la revisó depósito, es de otro viaje o pasa el tope", async () => {
    const intacto = async (r: RegExp) => { await expect(editar("a", { cantidad: 1 })).rejects.toThrow(r); expect(arts()).toEqual([["a", 3], ["b", 2]]) }
    T.devoluciones_descuentos = [{ id: "x", devolucion_id: "d" }]
    await intacto(/anulá ese cobro/)
    T.devoluciones_descuentos = []
    T.devoluciones![0]!.estado = "confirmado"
    await intacto(/Depósito ya revisó/)
    T.devoluciones![0]!.estado = "pendiente"
    excede.mockResolvedValueOnce("No se puede devolver más de lo vendido.")
    await intacto(/más de lo vendido/)
    T.devoluciones![0]!.viaje_id = "otro"
    await intacto(/no es de este viaje/)
  })
  it("si la base frena el renglón nuevo, vuelve a poner el que estaba", async () => {
    fallaInsert = { message: "TOPE_DEVOLUCION: se vendieron 3 y ya se devolvieron 3" }
    await expect(editar("a", { cantidad: 9 })).rejects.toMatchObject({ status: 409 })
    expect(arts().sort()).toEqual([["a", 3], ["b", 2]])
    expect(T.devoluciones![0]!.monto_total).toBe(500)
  })
})
