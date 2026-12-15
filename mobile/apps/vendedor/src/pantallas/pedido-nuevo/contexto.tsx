import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router"
import { ordenarArticulos, type OrdenArticulos } from "@gm/vendedor"
import type { Segmento } from "@gm/pricing"
import { useRuntime, useSesion } from "@gm/core"
import { COND_VACIA, type Articulo, type Cliente, type CondPedido, type OpPedido, type PedidoCompartido } from "../../datasets"
import { aSumarConMinimo, conArticulo, conCantidad, minimoDe, nuevoBorrador, sinArticulo, useBorrador, type Borrador, type ItemBorrador, type Prospecto } from "../../datos/borradores"
import type { IndiceCatalogo } from "../../datos/busqueda"
import { pedidoEnVivo } from "../../datos/en-vivo-servicio"
import { useCatalogo, useCliente, usePedidoCompartido, useVentas } from "../../datos/hooks"
import { faltaListaMetodo, type FaltaListaMetodo } from "@gm/pricing"
import { overridesDe, useInsumosBase, useMotoresLista, useMotorCliente, type MotorLocal } from "../../datos/precios"
import { contadoInicial, descuentoContado, mercaderiaPctDe, useCondicionesFicha } from "../../datos/condiciones"
import { clienteListasDe, fichaListasDe, useSegmentosCliente, type ResumenSegmentos } from "../../datos/segmentos"

// Estado COMPARTIDO por todas las pantallas del pedido en curso (/pedido/nuevo/:clienteId/*).
// En la web era un solo componente con ~40 useState; acá cada pantalla es una ruta, así
// que lo que tiene que sobrevivir al cambio de pantalla vive en el borrador durable
// (datos/borradores.ts) o en la URL, y esto solo lo junta.

export interface LineaCarrito extends ItemBorrador {
  precio: { precio: number; precioNeto: number; segmento?: Segmento; sinLista?: boolean; sinMetodo?: boolean } | null
  /** true = precio ya guardado del renglón (pedido confirmado, condiciones sin cambios) */
  fijo: boolean
}

export interface DescuentosArticulo { general: number; viajante: number; mercaderia: number }

export interface PedidoEnCurso {
  clienteId: string
  cliente: Cliente | null
  cargandoCliente: boolean
  borrador: Borrador | null
  cond: CondPedido
  motor: MotorLocal
  indice: IndiceCatalogo
  catalogoVacio: boolean
  ventas: Record<string, number>
  orden: OrdenArticulos
  setOrden(o: OrdenArticulos): void
  ordenar<T extends Articulo>(arts: T[]): T[]
  /** Venta a cliente nuevo: ficha que se va eligiendo + columnas de comparación (null = cliente de la cartera) */
  prospecto: Prospecto | null
  setProspecto(p: Prospecto): void
  /** Un motor por columna de comparación del prospecto (lista × método, sin condiciones) */
  motoresComparar: MotorLocal[]
  /** Lista y método por segmento con lo elegido para este pedido (null = sin datos del cliente) */
  segmentos: ResumenSegmentos | null
  /** Segmentos de los renglones SIN lista o SIN método: así el pedido no se puede cerrar (regla del dueño 09/10/2026) */
  falta: FaltaListaMetodo | null
  lineas: LineaCarrito[]
  /** Suma de los renglones (precio de lista del pedido, sin el 10 % contado) */
  total: number
  /**
   * 10 % por pago contado (V1, #13): cómo arranca el checkbox para este cliente, si el vendedor
   * lo tildó/destildó (null = sin tocar: cada artículo según su condición) y cuánto baja el total.
   */
  contado: { inicial: "todo" | "parcial" | "nada"; todo: boolean | null; descuento: number }
  setContadoTodo(v: boolean | null): void
  /** Total con el 10 % contado ya descontado: lo que se ve en vivo */
  totalFinal: number
  totalItems: number
  /** Cliente de dos vendedores: con quién, y lo que el otro cargó en el mismo pedido (null = no se comparte) */
  compartido: (PedidoCompartido & { numero: string | null }) | null
  /** Descuentos del cliente sobre un artículo, en % (para mostrarlos en el catálogo; null = ninguno) */
  descuentos(articuloId: string): DescuentosArticulo | null
  /** Unidades de un artículo ya en el pedido (undefined = no está) */
  enCarrito(articuloId: string): number | undefined
  agregar(a: Articulo, unidades: number): boolean
  setCantidad(articuloId: string, unidades: number): void
  quitar(articuloId: string): void
  setCond(c: CondPedido): void
  setObs(o: string): void
  /** Viaje del calendario para el que se levanta (null = pedido suelto, lo asigna la oficina) */
  setViaje(v: { id: string; nombre: string; fecha: string } | null): void
  /** Descarta lo cargado; si ya había subido "en venta", también lo borra de la oficina */
  /** `pasoA`: lo cargado siguió en otro cliente (no va a Descartados) */
  descartar(pasoA?: boolean): Promise<void>
  /** Encola la confirmación (detrás de lo que ya subió) y suelta el borrador */
  confirmar(op: { tipo: string; payload: OpPedido; etiqueta: string }): Promise<void>
  /** Reemplaza el borrador entero (retomar un pedido del servidor / uno pendiente de enviar) */
  cargarBorrador(b: Borrador): void
}

const Ctx = createContext<PedidoEnCurso | null>(null)

export function usePedidoEnCurso(): PedidoEnCurso {
  const v = useContext(Ctx)
  if (!v) throw new Error("usePedidoEnCurso fuera del pedido en curso")
  return v
}

const CLAVE_ORDEN = "gm.vendedor.orden"
const PREFIJO_ARBOL = "gm.vendedor.arbol:"
const SIN_COMBOS: Array<{ lista_id: string; metodo: string }> = []

/** Cliente "de mentira" de una venta a cliente nuevo (hasta que se cargan los datos). */
function clienteProspecto(id: string): Cliente {
  return {
    id, nombre: "Cliente nuevo", razon_social: null, cuit: null, codigo_cliente: null, direccion: null, localidad: null, localidad_id: null,
    provincia: null, telefono: null, mail: null, condicion_iva: null, condicion_pago: null, condicion_entrega: null, metodo_facturacion: null,
    vendedor_id: null, lista_precio_id: null, saldo_actual: 0, saldo_proyectado: 0, pagos_sin_rendir: 0,
    bonificaciones: { viajante: {}, mercaderia: {} }, sinEnviar: true,
  }
}

/**
 * P2-13 (29/10): cada pedido arranca con el catálogo LIMPIO (rubros, categorías y subcategorías
 * cerrados, también en Novedades, Ofertas, Habituales y Proveedor). Lo abierto se recuerda solo
 * mientras dura ese pedido (sessionStorage `gm.vendedor.arbol:*`).
 */
export function limpiarArbolesCatalogo(almacen: Pick<Storage, "length" | "key" | "removeItem"> = sessionStorage) {
  const claves: string[] = []
  for (let i = 0; i < almacen.length; i++) {
    const k = almacen.key(i)
    if (k?.startsWith(PREFIJO_ARBOL)) claves.push(k)
  }
  for (const k of claves) almacen.removeItem(k)
}

export function ProveedorPedido({ clienteId, children }: { clienteId: string; children: ReactNode }) {
  // Antes de que el catálogo lea lo abierto (inicializador, no efecto)
  useState(() => { try { limpiarArbolesCatalogo() } catch { /* sin storage */ } return true })
  const { cliente: clienteCartera, cargando: cargandoCliente } = useCliente(clienteId)
  const { borrador, cambiar } = useBorrador(clienteId, clienteCartera?.nombre || "Cliente nuevo")
  const rt = useRuntime()
  const uid = useSesion().sesion?.user.id ?? ""
  // Descartar y confirmar pasan por el servicio del pedido en vivo: se ordenan con lo que ya subió
  const descartar = useCallback((pasoA = false) => (uid ? pedidoEnVivo(rt).descartar(uid, clienteId, pasoA) : Promise.resolve()), [rt, uid, clienteId])
  const confirmar = useCallback((op: { tipo: string; payload: OpPedido; etiqueta: string }) => pedidoEnVivo(rt).confirmar(uid, clienteId, op), [rt, uid, clienteId])
  // Venta a cliente nuevo: el cliente todavía no existe (ni en la cartera ni encolado)
  const prospecto = !clienteCartera ? borrador?.prospecto ?? null : null
  const cliente = useMemo(() => clienteCartera ?? (prospecto ? clienteProspecto(clienteId) : null), [clienteCartera, prospecto, clienteId])
  const setProspecto = useCallback((pr: Prospecto) => cambiar((b) => ({ ...b, prospecto: pr })), [cambiar])
  const { indice, vacio: catalogoVacio } = useCatalogo()
  const ventas = useVentas()
  const cond = borrador?.cond ?? COND_VACIA
  // Cliente dado de alta acá que todavía no está en la réplica de precios: nace con su lista y método
  const fichaLocal = useMemo(
    () => (prospecto ? clienteListasDe(prospecto.ficha) : cliente?.sinEnviar ? clienteListasDe(fichaListasDe(cliente as unknown as Record<string, unknown>)) : null),
    [cliente, prospecto],
  )
  const motor = useMotorCliente(clienteId, cond, fichaLocal)
  const motoresComparar = useMotoresLista(prospecto?.combos ?? SIN_COMBOS)

  // Orden de los listados: persiste durante la sesión (igual que la web)
  const [orden, setOrdenState] = useState<OrdenArticulos>(() => {
    try { return (sessionStorage.getItem(CLAVE_ORDEN) as OrdenArticulos) || "default" } catch { return "default" }
  })
  const setOrden = useCallback((o: OrdenArticulos) => {
    setOrdenState(o)
    try { sessionStorage.setItem(CLAVE_ORDEN, o) } catch { /* noop */ }
  }, [])
  const ordenar = useCallback(<T extends Articulo>(arts: T[]) => ordenarArticulos(arts, orden, (a) => motor.precio(a.id)?.precio, ventas), [orden, motor, ventas])

  const base = useCallback(() => nuevoBorrador(clienteId, cliente?.nombre || ""), [clienteId, cliente?.nombre])

  // Editando un pedido ya confirmado, los renglones que ya tenía conservan SU precio
  // mientras no cambien las condiciones (la web solo re-precia si cambian método/lista/bonif)
  const condIntacta = !!borrador?.condOriginal && JSON.stringify(borrador.condOriginal) === JSON.stringify(cond)
  const lineas = useMemo<LineaCarrito[]>(
    () => (borrador?.items || []).map((i) => (condIntacta && i.precioFijo ? { ...i, precio: i.precioFijo, fijo: true } : { ...i, precio: motor.precio(i.articuloId), fijo: false })),
    [borrador?.items, motor, condIntacta],
  )
  const total = useMemo(() => lineas.reduce((s, l) => s + (l.precio?.precio || 0) * l.cantidad, 0), [lineas])
  const totalItems = useMemo(() => lineas.reduce((s, l) => s + l.cantidad, 0), [lineas])
  const ficha = useCondicionesFicha(clienteId)
  const { articulos: artsMotor } = useInsumosBase()
  const contado = useMemo(() => {
    const todo = typeof cond.bonif?.contado_todo === "boolean" ? cond.bonif.contado_todo : null
    const ls = lineas.flatMap((l) => {
      const art = artsMotor.get(l.articuloId)
      return art && l.precio ? [{ art, cantidad: l.cantidad, precio: l.precio.precio, listaEspecial: !!motor.precio(l.articuloId)?.listaEspecial }] : []
    })
    return { inicial: contadoInicial(ficha, cond), todo, descuento: descuentoContado(ls, ficha, cond) }
  }, [lineas, artsMotor, motor, ficha, cond])
  const totalFinal = Math.round((total - contado.descuento) * 100) / 100
  // General y viajante ya están en el precio del motor; la mercadería va por cupo (aparte)
  const mercDe = useMemo(() => mercaderiaPctDe(ficha, cond), [ficha, cond])
  const descuentos = useCallback((id: string): DescuentosArticulo | null => {
    const pr = motor.precio(id)
    const art = artsMotor.get(id)
    // Lista Especial (con o sin precio especial cargado): ningún descuento (Juan 01/12/2026)
    if (!pr || pr.listaEspecial || !art) return null
    const d = { general: pr.bonifGeneralPct || 0, viajante: pr.bonifViajantePct || 0, mercaderia: mercDe(art) }
    return d.general > 0 || d.viajante > 0 || d.mercaderia > 0 ? d : null
  }, [motor, artsMotor, mercDe])
  const segmentos = useSegmentosCliente(clienteId, overridesDe(cond), fichaLocal)
  // Solo los renglones que cotiza el motor ahora (los de precio fijo ya los cerró el servidor)
  const falta = useMemo(
    () => faltaListaMetodo(lineas.map((l) => (l.fijo || !l.precio?.segmento ? null : (l.precio as { segmento: Segmento; sinLista: boolean; sinMetodo: boolean })))),
    [lineas],
  )
  const filaCompartida = usePedidoCompartido(clienteId, borrador?.vivo?.pedidoId ?? borrador?.pedidoId, !!cliente?.compartido_con || !!borrador?.vivo?.compartido)
  const compartido = useMemo<PedidoEnCurso["compartido"]>(() => {
    const c = filaCompartida?.pedido.compartido
    if (c) return { ...c, numero: filaCompartida!.pedido.numero_pedido }
    return cliente?.compartido_con ? { con: cliente.compartido_con, otros: [], confirmo: null, yo_confirme: false, se_suma: false, numero: null } : null
  }, [filaCompartida, cliente?.compartido_con])
  const cantidades = useMemo(() => new Map((borrador?.items || []).map((i) => [i.articuloId, i.cantidad])), [borrador?.items])

  const valor = useMemo<PedidoEnCurso>(
    () => ({
      clienteId, cliente, cargandoCliente, borrador, cond, motor, indice, catalogoVacio, ventas, orden, setOrden, ordenar, prospecto, setProspecto, motoresComparar, segmentos, falta, lineas, total, totalItems,
      contado, totalFinal, descuentos, compartido,
      // contado_todo vive en bonif_pedido (= servidor); null = quitarlo (cada artículo según su condición)
      setContadoTodo: (v) => cambiar((b) => {
        const { contado_todo: _, ...resto } = b.cond.bonif ?? {}
        const bonif = v === null ? (Object.keys(resto).length ? resto : null) : { ...resto, contado_todo: v }
        return { ...b, cond: { ...b.cond, bonif } }
      }, base),
      enCarrito: (id) => cantidades.get(id),
      agregar(a, unidades) {
        const p = motor.precio(a.id)
        // Mismas guardas que agregarRapido de la web: sin precio no se vende
        if (!(unidades > 0) || !p || p.precio <= 0) return false
        // Fracción = cantidad mínima: anotar 6 de un artículo de fracción 12 carga 12
        const sumar = aSumarConMinimo(cantidades.get(a.id) ?? 0, unidades, minimoDe(a))
        cambiar((b) => conArticulo(b, { articuloId: a.id, cantidad: sumar, art: { descripcion: a.descripcion, sku: a.sku ?? null, unidades_por_bulto: a.unidades_por_bulto ?? null, imagen_url: a.imagen_url ?? null } }), base)
        return true
      },
      setCantidad: (id, u) => cambiar((b) => conCantidad(b, id, u > 0 ? Math.max(u, minimoDe(indice.porId.get(id))) : u), base),
      quitar: (id) => cambiar((b) => sinArticulo(b, id), base),
      setCond: (c) => cambiar((b) => ({ ...b, cond: c }), base),
      setObs: (o) => cambiar((b) => ({ ...b, obs: o }), base),
      setViaje: (v) => cambiar((b) => ({ ...b, viaje: v }), base),
      descartar, confirmar,
      cargarBorrador: (b) => cambiar(() => b, () => b),
    }),
    [clienteId, cliente, cargandoCliente, borrador, cond, motor, indice, catalogoVacio, ventas, orden, setOrden, ordenar, prospecto, setProspecto, motoresComparar, segmentos, falta, lineas, total, totalItems, contado, totalFinal, descuentos, compartido, cantidades, cambiar, base, descartar, confirmar],
  )
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>
}

// ─── Overlays con parámetro (?ver=articulo:<id>) ─────────────────────────────

/**
 * Overlay como entrada de historial (misma convención que useOverlay del core) pero
 * con valor dinámico: `?ver=articulo:<id>`. abrir() hace push; cerrar() vuelve atrás si
 * lo abrimos nosotros, o limpia la URL si se entró directo.
 */
export function useVer() {
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const ver = sp.get("ver")
  const abrir = useCallback(
    (valor: string, opts: { replace?: boolean } = {}) => {
      const n = new URLSearchParams(location.search)
      n.set("ver", valor)
      navigate({ pathname: location.pathname, search: `?${n}` }, { state: { overlay: true }, replace: opts.replace })
    },
    [location.pathname, location.search, navigate],
  )
  const cerrar = useCallback(() => {
    if (!ver) return
    if ((location.state as { overlay?: boolean } | null)?.overlay) navigate(-1)
    else {
      const n = new URLSearchParams(location.search)
      n.delete("ver")
      navigate({ pathname: location.pathname, search: n.size ? `?${n}` : "" }, { replace: true })
    }
  }, [ver, location.pathname, location.search, location.state, navigate])
  return { ver, abrir, cerrar }
}

/** Estado de un acordeón que sobrevive a ir al carrito y volver (en la web el carrito era un overlay y el árbol no se desmontaba). */
export function useAbiertos(clave: string, inicial: string[] = []): [Set<string>, (id: string) => void] {
  const k = `${PREFIJO_ARBOL}${clave}`
  const [set, setSet] = useState<Set<string>>(() => {
    try {
      const v = sessionStorage.getItem(k)
      return new Set<string>(v ? JSON.parse(v) : inicial)
    } catch {
      return new Set(inicial)
    }
  })
  useEffect(() => {
    try { sessionStorage.setItem(k, JSON.stringify([...set])) } catch { /* noop */ }
  }, [k, set])
  const alternar = useCallback((id: string) => {
    setSet((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }, [])
  return [set, alternar]
}
