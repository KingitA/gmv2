// SEGUNDA COPIA de lo que no puede perderse (Juan, 15/12/2026: "NO SE PUEDE perder ningún
// pedido"). La principal es IndexedDB; ésta son archivos privados de la app (uno por pedido,
// escritos de forma atómica y con fsync: plugin GmArchivos.respaldo*). Si la base del WebView
// falta o está dañada, al abrir se recupera sola desde acá (recuperacion.ts).
//
// Claves: b:<usuario>:<cliente> carrito · o:<key> operación confirmada sin recibir ·
//         g:<usuario>:<id> guardado aparte (descartados, recuperados).
//
// Una copia se borra SOLO cuando el pedido está entero en el servidor, cuando pasó a otra
// copia (del carrito a la cola) o cuando venció en Descartados.

import { Emisor, type CajaRespaldo } from "@gm/core"

export class Respaldo {
  private emisor = new Emisor()
  private pendientes = new Map<string, string | null>()
  private escrito = new Map<string, string>()
  private corriendo: Promise<void> | null = null
  private abierto = false
  /** La última escritura falló (equipo sin lugar) */
  fallo = false

  constructor(private caja: CajaRespaldo, private esperasMs: number[] = [200, 1500]) {}

  suscribir = (fn: () => void) => this.emisor.suscribir(fn)

  /** Lee todo. Nada se escribe hasta que esto termina: una copia sin leer nunca se pisa. */
  async abrir(): Promise<Map<string, unknown>> {
    const out = new Map<string, unknown>()
    try {
      for (const a of await this.caja.leer()) {
        try {
          const { clave, dato } = JSON.parse(a.texto) as { clave: string; dato: unknown }
          if (!clave || !dato) continue
          out.set(clave, dato)
          this.escrito.set(clave, JSON.stringify(dato))
        } catch {
          // Archivo dañado: se deja donde está, no se puede usar
          console.error("[respaldo] archivo ilegible:", a.nombre)
        }
      }
    } finally {
      this.abierto = true
      void this.vaciar()
    }
    return out
  }

  /** Las escrituras salen en el orden en que se pidieron (la cola antes de soltar el carrito). */
  poner(clave: string, dato: unknown) {
    const texto = JSON.stringify(dato)
    if (!this.pendientes.has(clave) && this.escrito.get(clave) === texto) return
    this.pendientes.delete(clave)
    this.pendientes.set(clave, texto)
    void this.vaciar()
  }

  quitar(clave: string) {
    if (this.abierto && !this.pendientes.has(clave) && !this.escrito.has(clave)) return
    this.pendientes.delete(clave)
    this.pendientes.set(clave, null)
    void this.vaciar()
  }

  /** Termina cuando todo lo pedido hasta ahora está en el archivo (o falló). */
  async asentado(): Promise<boolean> {
    await this.vaciar()
    return !this.fallo
  }

  private vaciar(): Promise<void> {
    if (!this.abierto) return Promise.resolve()
    this.corriendo ??= this.bucle().finally(() => {
      this.corriendo = null
    })
    return this.corriendo
  }

  private async bucle() {
    for (;;) {
      const sig = this.pendientes.entries().next().value
      if (!sig) break
      const [clave, texto] = sig
      const ok = await this.escribir(clave, texto)
      if (this.fallo !== !ok) {
        this.fallo = !ok
        this.emisor.emitir()
      }
      if (!ok) return // queda pendiente: el próximo cambio (o "Reintentar") lo vuelve a probar
      if (texto === null) this.escrito.delete(clave)
      else this.escrito.set(clave, texto)
      if (this.pendientes.get(clave) === texto) this.pendientes.delete(clave)
    }
  }

  private async escribir(clave: string, texto: string | null): Promise<boolean> {
    for (let i = 0; ; i++) {
      try {
        if (texto === null) await this.caja.borrar(nombreDe(clave))
        else await this.caja.guardar(nombreDe(clave), `{"clave":${JSON.stringify(clave)},"dato":${texto}}`)
        return true
      } catch (e) {
        console.error("[respaldo] no se pudo escribir", e)
        if (i >= this.esperasMs.length) return false
        await new Promise((ok) => setTimeout(ok, this.esperasMs[i]))
      }
    }
  }
}

const nombreDe = (clave: string) => `${clave.replace(/[^A-Za-z0-9-]/g, "_")}.json`
