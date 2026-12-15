// Escrituras del carrito en la base del equipo: en serie, con reintento. Si el equipo no puede
// guardar (memoria llena, base cerrada) NO se sigue como si nada: `fallo` enciende el cartel
// que tapa la pantalla (ui-guardado.tsx) hasta que se pueda guardar.

import { Emisor, type Db } from "@gm/core"

export class Escritor {
  private emisor = new Emisor()
  private pendientes = new Map<string, unknown>()
  private corriendo: Promise<void> | null = null
  fallo: string | null = null

  constructor(private db: () => Db, private esperasMs: number[] = [150, 800]) {}

  suscribir = (fn: () => void) => this.emisor.suscribir(fn)

  /** `valor` undefined = borrar. Rechaza si no se pudo guardar (queda pendiente para reintentar). */
  escribir(clave: string, valor: unknown): Promise<void> {
    this.pendientes.delete(clave)
    this.pendientes.set(clave, valor)
    return this.reintentar()
  }

  async reintentar(): Promise<void> {
    while (this.pendientes.size) {
      this.corriendo ??= this.bucle().finally(() => {
        this.corriendo = null
      })
      await this.corriendo
    }
  }

  private async bucle() {
    for (;;) {
      const sig = this.pendientes.entries().next().value
      if (!sig) return
      const [clave, valor] = sig
      try {
        await this.una(clave, valor)
      } catch (e) {
        this.avisar((e as Error)?.name === "QuotaExceededError" ? "El teléfono se quedó sin lugar." : "El teléfono no pudo guardar el último cambio.")
        throw e
      }
      if (this.pendientes.get(clave) === valor) this.pendientes.delete(clave)
      this.avisar(null)
    }
  }

  private avisar(f: string | null) {
    if (f === this.fallo) return
    this.fallo = f
    this.emisor.emitir()
  }

  private async una(clave: string, valor: unknown) {
    for (let i = 0; ; i++) {
      try {
        // "strict": recién termina cuando está en el disco, no en un búfer (batería que muere)
        const tx = this.db().transaction("kv", "readwrite", { durability: "strict" })
        await Promise.all([valor === undefined ? tx.store.delete(clave) : tx.store.put(valor, clave), tx.done])
        return
      } catch (e) {
        if (i >= this.esperasMs.length) throw e
        await new Promise((ok) => setTimeout(ok, this.esperasMs[i]))
      }
    }
  }
}
