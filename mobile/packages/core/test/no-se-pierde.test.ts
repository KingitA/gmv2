// Lo que sostiene "ningún pedido se pierde" por fuera del pedido en vivo: la base que no abre,
// el aviso de que volvió internet y los carriles de la cola para las demás apps.
import "fake-indexeddb/auto"
import { describe, expect, it, vi } from "vitest"
import { abrirBaseDeLaApp } from "../src/runtime"
import { Outbox } from "../src/sync/outbox"
import { apiFalsa, dbNueva } from "./helpers"
import { mantenerAviso } from "../../../apps/vendedor/src/datos/aviso-internet"
import { grupoDe } from "../../../apps/vendedor/src/datos/cola"

function conLocalStorage() {
  const m = new Map<string, string>()
  vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) })
  return m
}

describe("la base del equipo no abre", () => {
  it("después de 3 intentos arranca con otra, y la sigue usando al volver a abrir", async () => {
    const ls = conLocalStorage()
    const real = indexedDB.open.bind(indexedDB)
    const pedidas: string[] = []
    const espia = vi.spyOn(indexedDB, "open").mockImplementation((n: string, v?: number) => {
      pedidas.push(n)
      if (n === "gm-prueba") throw new Error("Internal error opening backing store")
      return real(n, v)
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const db = await abrirBaseDeLaApp("prueba")
    expect(pedidas.filter((n) => n === "gm-prueba")).toHaveLength(3)
    expect(db.name).toBe(ls.get("gm.prueba.base"))
    db.close()
    pedidas.length = 0
    ;(await abrirBaseDeLaApp("prueba")).close()
    expect(pedidas).toEqual([ls.get("gm.prueba.base")])
    espia.mockRestore()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
})

describe("aviso de que volvió internet", () => {
  it("se programa con lo que hay en la cola, se actualiza y se cancela al quedar vacía", async () => {
    const hechos: string[] = []
    const plat = { programar: async (_t: string, x: string) => void hechos.push(x), cancelar: async () => void hechos.push("cancelado"), abiertaPorAviso: async () => false } as any
    let hay = true
    const { api } = apiFalsa((async () => (hay ? { status: 200, body: { estado: "aplicado", resultado: {} } } : "red")) as any)
    const outbox = new Outbox(await dbNueva(), api, { app: "vendedor", deviceId: "d", appVersion: "1", usuarioActual: () => "u1", autoEnviar: false, grupoDe })
    await outbox.iniciar()
    hay = false
    mantenerAviso(outbox, plat)
    await outbox.encolar({ tipo: "pedido.crear", payload: { local_id: "a", cliente_id: "a" } })
    await outbox.encolar({ tipo: "pedido.crear", payload: { local_id: "b", cliente_id: "b" } })
    await outbox.enviar({ forzar: true })
    expect(hechos).toEqual(["cancelado", "Tocá para enviar 1 pedido", "Tocá para enviar 2 pedidos"])
    hay = true
    await outbox.enviar({ forzar: true })
    expect(hechos.at(-1)).toBe("cancelado")
  })
})

it("volvió la señal: apenas entra una, las demás cortadas por red salen sin esperar su turno de reintento", async () => {
  let ahora = 1_000_000, red = false
  const { api, llamadas } = apiFalsa((async () => (red ? { status: 200, body: { estado: "aplicado", resultado: {} } } : "red")) as any)
  const outbox = new Outbox(await dbNueva(), api, { app: "vendedor", deviceId: "d", appVersion: "1", usuarioActual: () => "u1", autoEnviar: false, grupoDe }, () => ahora)
  await outbox.iniciar()
  for (const c of ["a", "b", "c", "d"]) await outbox.encolar({ tipo: "pedido.crear", payload: { local_id: c, cliente_id: c } })
  for (let i = 0; i < 8; i++) await outbox.enviar({ forzar: true })
  llamadas.length = 0
  red = true
  await outbox.enviar()
  // "c" y "d" nunca llegaron a salir ("a" y "b" cortaron la pasada): van primero y arrastran a las otras
  expect(llamadas).toHaveLength(4)
  expect(outbox.contadores.pendientes).toBe(0)
})

it("sin carriles propios (chofer, depósito) la cola sigue siendo una sola fila estricta", async () => {
  const { api, llamadas } = apiFalsa((async ({ body }: any) => (body.tipo === "a" ? { status: 503, body: { error: "x" } } : { status: 200, body: { estado: "aplicado", resultado: {} } })) as any)
  const outbox = new Outbox(await dbNueva(), api, { app: "chofer", deviceId: "d", appVersion: "1", usuarioActual: () => "u1", autoEnviar: false })
  await outbox.iniciar()
  await outbox.encolar({ tipo: "a", payload: { cliente_id: "1" } })
  await outbox.encolar({ tipo: "b", payload: { cliente_id: "2" } })
  await outbox.enviar({ forzar: true })
  expect(llamadas.map((l: any) => l.body.tipo)).toEqual(["a"])
})
