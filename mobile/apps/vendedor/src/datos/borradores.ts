// BORRADOR del pedido en curso, durable en el equipo (IndexedDB · kv).
//
// En la web el carrito ES un pedido "en_venta" en la base, guardado ítem a ítem: sin
// señal eso no existe. Acá cada cambio del carrito se persiste en el acto (clave
// `borrador:<usuario>:<cliente>`), así matar la app a mitad de un pedido no pierde
// nada. Desde la 0.4.23 (Juan, 15/12/2026) además se va SUBIENDO solo mientras se carga
// (datos/en-vivo.ts): la oficina lo ve "en venta"; sin señal queda en la cola. La
// confirmación sigue siendo una operación (pedido.crear / pedido.editar). Un borrador por cliente, igual que la web retoma
// el "en_venta" abierto del cliente en vez de duplicar.
//
// El borrador guarda artículos y cantidades, NUNCA precios: el precio se calcula al
// mostrarlo con el motor (MOBILE.md §5).

import { useCallback, useMemo, useSyncExternalStore } from "react"
import { Emisor, useRuntime, useSesion, uuidv4, type Runtime } from "@gm/core"
import { COND_VACIA, type CondPedido } from "../datasets"
import type { EstadoVivo } from "./en-vivo"
import { Escritor } from "./escritor"
import type { Respaldo } from "./respaldo"
import type { FichaListas } from "./segmentos"

export interface ItemBorrador {
  articuloId: string
  cantidad: number
  /** Renglón del pedido en el servidor (solo al editar uno existente) */
  detalleId?: string | null
  /**
   * Precio YA guardado del renglón (pedido confirmado que se edita). Vale mientras no
   * cambien las condiciones del pedido: igual que la web, que solo re-precia si cambian.
   */
  precioFijo?: { precio: number; precioNeto: number } | null
  /** Lo mínimo para mostrar la línea aunque el artículo salga del catálogo */
  art: { descripcion: string; sku: string | null; unidades_por_bulto: number | null; imagen_url: string | null }
}

/**
 * Venta a cliente NUEVO (decisión del dueño, 09/10/2026): el vendedor arranca la venta
 * antes de tener los datos. El borrador se crea con un id de cliente que todavía no
 * existe; acá viven la lista/método que se van eligiendo (será la ficha) y las columnas
 * para comparar listas. Al cerrar se cargan los datos y se encolan el alta y el pedido.
 */
export interface Prospecto {
  ficha: FichaListas
  combos: Array<{ lista_id: string; metodo: string }>
  /** Datos ya cargados de un alta que el servidor rechazó: el formulario abre con ellos */
  datos?: Record<string, unknown>
}

export interface Borrador {
  /** Id del pedido en el equipo (⇒ pedidos.movil_local_id). No cambia al re-editar. */
  localId: string
  clienteId: string
  clienteNombre: string
  /** Presente = se están editando los renglones de un pedido que ya existe en el servidor */
  pedidoId: string | null
  numeroPedido: string | null
  estadoPedido: string | null
  items: ItemBorrador[]
  cond: CondPedido
  /** Condiciones con las que está guardado el pedido que se edita (null = pedido nuevo / en_venta) */
  condOriginal?: CondPedido | null
  obs: string
  /** Observación con la que estaba el pedido que se edita */
  obsOriginal?: string | null
  actualizadoAt: string
  /** Presente = venta a un cliente que todavía no existe (ver Prospecto) */
  prospecto?: Prospecto | null
  /** Viaje del calendario para el que se levanta (03/11/2026): el pedido sale con viaje_id */
  viaje?: { id: string; nombre: string; fecha: string } | null
  /** Lo que ya subió de este pedido (datos/en-vivo.ts). Ausente = todavía nada */
  vivo?: EstadoVivo | null
}

const PREFIJO = "borrador:"

export class AlmacenBorradores {
  private emisor = new Emisor()
  private mapa = new Map<string, Borrador>()
  private lista: Borrador[] = []
  private carga: Promise<void> | null = null
  /** false = todavía no se leyó lo guardado: no se puede saber si el cliente tiene carrito */
  listo = false
  readonly escritor: Escritor

  constructor(private rt: Pick<Runtime, "db">, private respaldo: Respaldo | null = null, escritor?: Escritor) {
    this.escritor = escritor ?? new Escritor(() => rt.db)
  }

  suscribir = (fn: () => void) => this.emisor.suscribir(fn)
  todos = () => this.lista

  private clave(uid: string, clienteId: string) {
    return `${PREFIJO}${uid}:${clienteId}`
  }

  /** Lee todos los borradores del equipo (una vez; milisegundos, sin red). */
  cargar(): Promise<void> {
    this.carga ??= (async () => {
      const db = this.rt.db
      const claves = (await db.getAllKeys("kv")).filter((k) => typeof k === "string" && k.startsWith(PREFIJO)) as string[]
      for (const k of claves) {
        const b = (await db.get("kv", k)) as Borrador | undefined
        // Lo que ya se tocó en esta apertura es más nuevo que lo leído
        if (b?.clienteId && !this.mapa.has(k)) this.mapa.set(k, b)
      }
      this.listo = true
      this.publicar()
    })().catch((e) => {
      this.carga = null // se vuelve a intentar: un error de lectura no es "no hay nada"
      throw e
    })
    return this.carga
  }

  private publicar() {
    this.lista = [...this.mapa.values()]
    this.emisor.emitir()
  }

  de(uid: string, clienteId: string): Borrador | null {
    return this.mapa.get(this.clave(uid, clienteId)) ?? null
  }

  deUsuario(uid: string): Borrador[] {
    return [...this.mapa].filter(([k]) => k.startsWith(`${PREFIJO}${uid}:`)).map(([, b]) => b)
  }

  conUsuario(): Array<[string, Borrador]> {
    return [...this.mapa].map(([k, b]) => [k.slice(PREFIJO.length).split(":")[0]!, b])
  }

  /**
   * Persiste y publica. La escritura es secuencial: el último estado siempre gana. Rechaza si el
   * equipo no pudo guardar (y enciende el cartel: Escritor.fallo).
   */
  guardar(uid: string, b: Borrador): Promise<void> {
    const k = this.clave(uid, b.clienteId)
    // Siempre posterior al anterior, aunque se atrase el reloj: decide qué copia es la última
    const previo = Date.parse(this.mapa.get(k)?.actualizadoAt ?? "") || 0
    const fila = { ...b, actualizadoAt: new Date(Math.max(Date.now(), previo + 1)).toISOString() }
    this.mapa.set(k, fila)
    this.publicar()
    this.respaldo?.poner(`b:${uid}:${b.clienteId}`, fila)
    return this.escritor.escribir(k, fila)
  }

  /**
   * Saca el carrito del cliente. NO es "Descartar": solo se llama cuando el pedido ya está en
   * otro lado del equipo (la cola, Descartados u otro cliente).
   */
  async soltar(uid: string, clienteId: string): Promise<void> {
    const k = this.clave(uid, clienteId)
    this.mapa.delete(k)
    this.publicar()
    await this.escritor.escribir(k, undefined)
    this.respaldo?.quitar(`b:${uid}:${clienteId}`)
  }
}

const almacenes = new WeakMap<object, AlmacenBorradores>()
/** El respaldo se conecta al abrir la app (recuperacion.ts), antes de la primera pantalla. */
export function almacenBorradores(rt: Pick<Runtime, "db">, respaldo: Respaldo | null = null): AlmacenBorradores {
  let a = almacenes.get(rt)
  if (!a) {
    almacenes.set(rt, (a = new AlmacenBorradores(rt, respaldo)))
    void a.cargar().catch((e) => console.error("[borradores]", e))
  }
  return a
}

export function nuevoBorrador(clienteId: string, clienteNombre: string, extra: Partial<Borrador> = {}): Borrador {
  return {
    localId: uuidv4(), clienteId, clienteNombre, pedidoId: null, numeroPedido: null, estadoPedido: null,
    items: [], cond: COND_VACIA, obs: "", actualizadoAt: new Date().toISOString(), ...extra,
  }
}

/** Todos los borradores del usuario logueado (para "tenés un pedido a medio cargar"). */
export function useBorradores(): Borrador[] {
  const rt = useRuntime()
  const { sesion } = useSesion()
  const almacen = almacenBorradores(rt)
  const todos = useSyncExternalStore(almacen.suscribir, almacen.todos)
  const uid = sesion?.user.id ?? ""
  // Las claves llevan el usuario; acá alcanza con filtrar por lo que el almacén le devuelve a ESE usuario
  return useMemo(() => todos.filter((b) => almacen.de(uid, b.clienteId) === b), [todos, almacen, uid])
}

export interface ManejoBorrador {
  borrador: Borrador | null
  /** Aplica un cambio (crea el borrador si no existía) y lo persiste en el acto. */
  cambiar(fn: (b: Borrador) => Borrador, base?: () => Borrador): void
}

export function useBorrador(clienteId: string | undefined, clienteNombre = ""): ManejoBorrador {
  const rt = useRuntime()
  const { sesion } = useSesion()
  const uid = sesion?.user.id ?? ""
  const almacen = almacenBorradores(rt)
  const todos = useSyncExternalStore(almacen.suscribir, almacen.todos)
  const borrador = useMemo(() => (clienteId ? almacen.de(uid, clienteId) : null), [todos, almacen, uid, clienteId]) // eslint-disable-line react-hooks/exhaustive-deps

  const cambiar = useCallback(
    (fn: (b: Borrador) => Borrador, base?: () => Borrador) => {
      if (!clienteId || !uid) return
      const aplicar = () => {
        const actual = almacen.de(uid, clienteId) ?? base?.() ?? nuevoBorrador(clienteId, clienteNombre)
        // (si falla la escritura, el cartel de Escritor.fallo frena la pantalla)
        return almacen.guardar(uid, fn(actual))
      }
      // Recién abierta la app: primero leer lo guardado, para no empezar un carrito encima de otro
      void (almacen.listo ? aplicar() : almacen.cargar().then(aplicar)).catch((e) => console.error("[borradores]", e))
    },
    [almacen, uid, clienteId, clienteNombre],
  )
  return { borrador, cambiar }
}

// ── Operaciones puras sobre el carrito (mismas reglas que la web) ──

/** Agregar: si el artículo ya está, SUMA la cantidad (igual que agregarArticuloAlPedido). */
export function conArticulo(b: Borrador, item: ItemBorrador): Borrador {
  const ya = b.items.find((i) => i.articuloId === item.articuloId)
  return {
    ...b,
    items: ya ? b.items.map((i) => (i.articuloId === item.articuloId ? { ...i, cantidad: i.cantidad + item.cantidad } : i)) : [...b.items, item],
  }
}

/** Cantidad TOTAL de la línea (absoluta). Menos de 1 no se acepta (para quitar está sinArticulo). */
export function conCantidad(b: Borrador, articuloId: string, cantidad: number): Borrador {
  if (!(cantidad > 0)) return b
  return { ...b, items: b.items.map((i) => (i.articuloId === articuloId ? { ...i, cantidad } : i)) }
}

/**
 * Cantidad mínima de un artículo = su FRACCIÓN (Juan, 03/11/2026: no es lo mismo, pero se usa
 * así). Fracción 12 ⇒ anotar 6 sube a 12; sin fracción (o 1) cualquier cantidad.
 */
export const minimoDe = (a: { cantidad_fraccion?: number | null } | null | undefined): number =>
  Number(a?.cantidad_fraccion) > 1 ? Math.trunc(Number(a!.cantidad_fraccion)) : 1

/**
 * Botón "+" del catálogo (Juan, 09/12/2026): salta de a una fracción (o de a un bulto si está
 * tildado "bultos"). Vacío o 0 ⇒ la primera fracción/bulto; con unidades ⇒ una más.
 */
export const pasoMas = (a: { cantidad_fraccion?: number | null; unidades_por_bulto?: number | null }, bultos: boolean): number =>
  bultos && Number(a.unidades_por_bulto) > 1 ? Math.trunc(Number(a.unidades_por_bulto)) : minimoDe(a)
export const sumarPaso = (actual: number, paso: number): number => (actual > 0 ? actual : 0) + Math.max(1, paso)
/**
 * Botón "−" de Confirmar pedido (Juan, 09/12/2026): resta de a una fracción (o bulto) sin bajar
 * de la primera fracción/bulto; para sacar el artículo está el 🗑.
 */
export const restarPaso = (actual: number, paso: number): number => Math.max(Math.max(1, paso), actual - Math.max(1, paso))

/** Unidades a sumar para que la línea (lo que ya tenía + lo nuevo) llegue al mínimo. */
export const aSumarConMinimo = (yaTenia: number, nuevas: number, minimo: number): number =>
  Math.max(nuevas, minimo - yaTenia)

export const sinArticulo = (b: Borrador, articuloId: string): Borrador => ({ ...b, items: b.items.filter((i) => i.articuloId !== articuloId) })
