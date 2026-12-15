// Pedidos guardados APARTE del carrito (Juan, 15/12/2026). Un pedido no se borra nunca sin
// dejar rastro en el equipo:
//  - descartado: el vendedor tocó Descartar. Se recupera durante DIAS_DESCARTADOS.
//  - recuperado: apareció en la segunda copia y el cliente ya tenía otro carrito abierto.
//  - resto:      artículos que el servidor no pudo cargar en un pedido que sí entró.
//  - oficina:    artículos que había agregado la oficina y no estaban en el carrito al confirmar.

import { useMemo, useSyncExternalStore } from "react"
import { Emisor, useRuntime, useSesion, type Runtime } from "@gm/core"
import type { Borrador } from "./borradores"
import type { Escritor } from "./escritor"
import type { Respaldo } from "./respaldo"

export const DIAS_DESCARTADOS = 15
const PREFIJO = "guardado:"

export interface Guardado {
  id: string
  uid: string
  clase: "descartado" | "recuperado" | "resto" | "oficina"
  borrador: Borrador
  motivo: string
  at: string
}

export class AlmacenGuardados {
  private emisor = new Emisor()
  private mapa = new Map<string, Guardado>()
  private lista: Guardado[] = []
  private carga: Promise<void> | null = null

  constructor(private rt: Pick<Runtime, "db">, private escritor: Escritor, private respaldo: Respaldo | null, private ahora: () => number = Date.now) {}

  suscribir = (fn: () => void) => this.emisor.suscribir(fn)
  todos = () => this.lista
  deUsuario = (uid: string) => this.lista.filter((g) => g.uid === uid)
  tieneLocalId = (localId: string) => this.lista.some((g) => g.borrador.localId === localId)
  uno = (uid: string, id: string) => this.mapa.get(`${uid}:${id}`) ?? null

  cargar(): Promise<void> {
    this.carga ??= (async () => {
      const db = this.rt.db
      for (const k of await db.getAllKeys("kv")) {
        if (typeof k !== "string" || !k.startsWith(PREFIJO)) continue
        const g = (await db.get("kv", k)) as Guardado | undefined
        if (g?.borrador) this.mapa.set(`${g.uid}:${g.id}`, g)
      }
      for (const g of this.mapa.values()) if (this.vencido(g)) await this.quitar(g.uid, g.id).catch(() => {})
      this.publicar()
    })().catch((e) => {
      this.carga = null
      throw e
    })
    return this.carga
  }

  /** Solo lo descartado a propósito vence; lo demás espera a que el vendedor lo vea. */
  vencido = (g: Guardado) => g.clase === "descartado" && this.ahora() - Date.parse(g.at) > DIAS_DESCARTADOS * 86_400_000

  private publicar() {
    this.lista = [...this.mapa.values()].sort((a, b) => b.at.localeCompare(a.at))
    this.emisor.emitir()
  }

  async agregar(g: Omit<Guardado, "at"> & { at?: string }): Promise<void> {
    await this.cargar()
    const fila: Guardado = { ...g, at: g.at ?? new Date(this.ahora()).toISOString() }
    const k = `${g.uid}:${g.id}`
    this.mapa.set(k, fila)
    this.publicar()
    this.respaldo?.poner(`g:${k}`, fila)
    await this.escritor.escribir(`${PREFIJO}${k}`, fila)
  }

  async quitar(uid: string, id: string): Promise<void> {
    const k = `${uid}:${id}`
    this.mapa.delete(k)
    this.publicar()
    await this.escritor.escribir(`${PREFIJO}${k}`, undefined)
    this.respaldo?.quitar(`g:${k}`)
  }
}

export function useGuardados(almacen: (rt: Runtime) => AlmacenGuardados): Guardado[] {
  const a = almacen(useRuntime())
  const uid = useSesion().sesion?.user.id ?? ""
  const todos = useSyncExternalStore(a.suscribir, a.todos)
  return useMemo(() => todos.filter((g) => g.uid === uid), [todos, uid])
}
