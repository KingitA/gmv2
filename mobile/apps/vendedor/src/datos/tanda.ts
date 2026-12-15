// Franja "Enviando pedidos… 3 de 12" → "Listo, todo enviado" / cuáles fallaron (Juan, 15/12/2026).

import { Emisor, type ItemOutbox, type Runtime } from "@gm/core"
import { esPedidoConfirmado } from "./cola"
import { cuentanEnTanda } from "./resumen-cola"

export type EstadoTanda =
  | null
  | { fase: "enviando"; hechos: number; total: number; pedidos: boolean }
  | { fase: "listo"; total: number }
  | { fase: "con_fallas"; fallaron: Array<{ key: string; nombre: string; motivo: string }>; total: number }

/** Con una sola operación no hay franja: ya la muestra el contador de arriba. */
const MINIMO = 2

export class Tanda {
  private emisor = new Emisor()
  private claves = new Map<string, ItemOutbox>()
  estado: EstadoTanda = null
  private minimo = MINIMO
  /** Conectado a una red sin internet: el último intento falló. Hasta que algo entre, no se dice "Enviando…" */
  private trabada = false
  private faltaban = 0

  constructor(private rt: Pick<Runtime, "outbox" | "red">) {
    rt.outbox.suscribir(() => this.mirar())
    rt.red.suscribir(() => {
      this.trabada = false
      this.mirar()
    })
    this.mirar()
  }
  suscribir = (fn: () => void) => this.emisor.suscribir(fn)
  cerrar = () => this.poner(null)
  /** Entró por la notificación: esta tanda se muestra aunque sea de una sola operación */
  mostrarSiempre() {
    this.minimo = 1
    this.mirar()
  }

  private poner(e: EstadoTanda) {
    if (JSON.stringify(e) === JSON.stringify(this.estado)) return
    this.estado = e
    this.emisor.emitir()
  }

  private mirar() {
    const todos = this.rt.outbox.noEnviadosSync
    const faltan = cuentanEnTanda(todos)
    // Las que falló y el vendedor ya reintentó, editó o descartó salen del cartel
    if (this.estado?.fase === "con_fallas") {
      const siguen = this.estado.fallaron.filter((f) => todos.some((o) => o.key === f.key && o.estado === "rechazado"))
      if (siguen.length < this.estado.fallaron.length) this.poner(siguen.length ? { ...this.estado, fallaron: siguen, total: this.estado.total - (this.estado.fallaron.length - siguen.length) } : null)
    }
    for (const o of faltan) if (!this.claves.has(o.key)) { if (o.reemplazaA) this.claves.delete(o.reemplazaA); this.claves.set(o.key, o) }
    const quedan = new Set(faltan.map((o) => o.key))
    const enviando = this.rt.outbox.contadores.enviando
    if (faltan.length < this.faltaban) this.trabada = false
    else if (!enviando && faltan.some((o) => o.intentos > 0)) this.trabada = true
    this.faltaban = faltan.length
    if (faltan.length) {
      const hechos = [...this.claves.keys()].filter((k) => !quedan.has(k)).length
      // Sin señal no se está enviando nada: la franja aparece cuando arranca
      if (this.claves.size >= this.minimo && this.rt.red.online && !this.trabada && (enviando || hechos > 0)) {
        this.poner({ fase: "enviando", hechos, total: this.claves.size, pedidos: [...this.claves.values()].every(esPedidoConfirmado) })
      } else if (this.estado && (this.trabada || !this.rt.red.online)) this.poner(null)
      return
    }
    if (!this.claves.size) return
    const total = this.claves.size
    const fallaron = todos.filter((o) => o.estado === "rechazado" && this.claves.has(o.key)).map((o) => ({ key: o.key, nombre: o.etiqueta || o.tipo, motivo: o.error || "" }))
    this.claves.clear()
    const minimo = this.minimo
    this.minimo = MINIMO
    if (total < minimo) return this.estado?.fase === "enviando" ? this.poner(null) : undefined
    this.poner(fallaron.length ? { fase: "con_fallas", fallaron, total } : { fase: "listo", total })
  }
}

const tandas = new WeakMap<object, Tanda>()
export function tandaDe(rt: Runtime): Tanda {
  let t = tandas.get(rt)
  if (!t) tandas.set(rt, (t = new Tanda(rt)))
  return t
}
