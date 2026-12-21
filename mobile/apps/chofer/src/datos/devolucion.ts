import { useCallback, useMemo, useRef, useState } from "react"
import { useNoEnviados, useOnline, useRuntime } from "@gm/core"
import { elegirOrigenDevolucion, origenDesdeComprado, type OrigenDevolucion } from "@gm/vendedor"
import { esEnCurso, type DevolucionRow, type OpDevolucion } from "../datasets"
import { claveItem, useBorradorDevolucion, type ItemBorrador } from "./borrador-devolucion"
import { valuarDevolucion } from "./cuenta-cobro"
import { primerExceso, topeDevolucion, type RenglonParaTope } from "./devolucion-tope"
import { useClienteViaje, useEncolar, useViaje, uuidv4 } from "./hooks"
import type { ClienteVista } from "./overlay"

// Devolución en el reparto (21/12/2026, pedido de Juan): se carga artículo por artículo desde el
// pedido (modal), se junta en una lista y se registra toda junta. Este archivo tiene la lógica;
// la pantalla está en pantallas/DevolucionHoja.tsx.

/** Un registro por pedido de origen: el servidor resuelve lo de cada pedido contra SU comprobante. Lo viejo viaja con el pedido de la parada. */
export function agruparPorPedido<T extends { pedido_id: string | null }>(items: T[], pedidoParada: string | null): Array<{ pedido_id: string | null; items: T[] }> {
  const m = new Map<string | null, T[]>()
  for (const i of items) {
    const k = i.pedido_id ?? pedidoParada
    m.set(k, [...(m.get(k) ?? []), i])
  }
  return [...m].map(([pedido_id, its]) => ({ pedido_id, items: its }))
}

/** Lo que descuenta la lista cargada, en total y por línea (cada registro se valúa por separado, como en el servidor). */
export function valuarBorrador(items: ItemBorrador[], data: Pick<ClienteVista, "pedido" | "comprados" | "contexto_devolucion"> | null | undefined): { total: number; porClave: Map<string, number>; porPedido: Map<string | null, number> } {
  const porClave = new Map<string, number>()
  const porPedido = new Map<string | null, number>()
  let cent = 0
  for (const g of agruparPorPedido(items, data?.pedido?.id ?? null)) {
    const v = valuarDevolucion(g.items, data?.comprados ?? [], data?.contexto_devolucion?.alicuota_iibb ?? 0)
    g.items.forEach((i, n) => porClave.set(claveItem(i), v.porRenglon[n]!))
    porPedido.set(g.pedido_id, v.total)
    cent += Math.round(v.total * 100)
  }
  return { total: cent / 100, porClave, porPedido }
}

/** Una devolución ya registrada, en una línea por artículo (el servidor puede haber partido uno en dos comprobantes). valor null = la réplica no lo trae. */
export function lineasDeDevolucion(d: Pick<DevolucionRow, "devoluciones_detalle">): Array<{ clave: string; descripcion: string; cantidad: number; valor: number | null; rechazado: boolean }> {
  const m = new Map<string, { clave: string; descripcion: string; cantidad: number; valor: number | null; rechazado: boolean }>()
  for (const r of d.devoluciones_detalle ?? []) {
    const rechazado = r.estado_renglon === "rechazado"
    const k = `${r.articulo_id}|${rechazado}`
    const x = m.get(k) ?? { clave: k, descripcion: r.articulos?.descripcion || r.articulos?.sku || "Artículo", cantidad: 0, valor: rechazado ? null : 0, rechazado }
    x.cantidad += Number(r.cantidad) || 0
    x.valor = x.valor === null || r.valor === undefined ? null : Math.round((x.valor + r.valor) * 100) / 100
    m.set(k, x)
  }
  return [...m.values()]
}

export function useDevolucionCliente(viajeId: string, clienteId: string) {
  const { api } = useRuntime()
  const online = useOnline()
  const encolar = useEncolar()
  const ops = useNoEnviados()
  const { cliente: data } = useClienteViaje(viajeId, clienteId)
  const { viaje } = useViaje(viajeId)
  const [items, setItems] = useBorradorDevolucion(viajeId, clienteId)
  const [registrando, setRegistrando] = useState(false)
  const ocupado = useRef(false)

  const enCurso = esEnCurso(viaje?.viaje.estado || data?.viaje_estado || "") && !!viaje?.paradas.some((p) => p.cliente_id === clienteId)
  const clienteNombre = data?.cliente?.razon_social || data?.cliente?.nombre || "Cliente"
  // #25: lo devuelto desde este equipo que todavía no salió también cuenta para el tope
  const sinEnviar = useMemo<RenglonParaTope[]>(
    () => ops.filter((o) => o.tipo === "viaje.devolucion" && o.estado !== "rechazado" && (o.payload as OpDevolucion).cliente_id === clienteId).flatMap((o) => (o.payload as OpDevolucion).items),
    [ops, clienteId],
  )
  const tope = (r: RenglonParaTope) => topeDevolucion(data?.devolvible, r, sinEnviar)
  const valor = useMemo(() => valuarBorrador(items, data), [items, data])

  // Precio y comprobante de origen (regla del dueño 21/10 y 21/12/2026, = servidor): el último precio
  // de venta a ESTE cliente (lo del pedido, contra el comprobante de ESE pedido); si nunca se le
  // vendió, el precio al que le iría hoy. Con señal lo dice el ERP; sin señal, lo replicado, y si no
  // hay nada queda en 0: se carga a mano o lo pone el servidor al enviar.
  const resolver = useCallback(
    async (articuloId: string, pedidoId: string | null, precioPedido = 0): Promise<{ precio: number; origen: OrigenDevolucion; delSistema: boolean }> => {
      if (online) {
        try {
          const ped = pedidoId ?? data?.pedido?.id
          const d = await api.get<{ precio?: number | null; origen?: OrigenDevolucion | null }>(`/api/chofer/articulo/precio-historico?clienteId=${clienteId}&articuloId=${articuloId}${ped ? `&pedidoId=${ped}` : ""}`, { timeoutMs: 8_000 })
          if (d?.origen) return { precio: Number(d.precio) || (d.origen.fiscal ? 0 : precioPedido), origen: d.origen, delSistema: true }
        } catch { /* sin respuesta: lo replicado */ }
      }
      const comprado = data?.comprados?.find((c) => c.articulo_id === articuloId)
      if (comprado) {
        const origen = origenDesdeComprado(comprado)
        return { precio: origen.precio ?? comprado.ultimo_precio, origen, delSistema: false }
      }
      const origen = elegirOrigenDevolucion(null, data?.contexto_devolucion, "factura")
      return { precio: precioPedido, origen, delSistema: false }
    },
    [api, online, clienteId, data],
  )

  const guardar = (item: ItemBorrador) =>
    setItems((prev) => (prev.some((x) => claveItem(x) === claveItem(item)) ? prev.map((x) => (claveItem(x) === claveItem(item) ? item : x)) : [...prev, item]))
  const quitar = (clave: string) => setItems((prev) => prev.filter((x) => claveItem(x) !== clave))

  /** Registra todo lo cargado. Devuelve el aviso para mostrar. */
  const registrar = async (): Promise<{ ok: boolean; texto: string }> => {
    if (!items.length || ocupado.current) return { ok: false, texto: "" }
    if (!enCurso) return { ok: false, texto: "El viaje no está en curso." }
    ocupado.current = true
    setRegistrando(true)
    try {
      // Cargado sin señal y sin precio: si ahora hay, se completa antes de registrar
      let lista = items
      if (online && lista.some((i) => !(i.precio_venta_original > 0))) {
        lista = await Promise.all(lista.map(async (i) => {
          if (i.precio_venta_original > 0) return i
          const r = await resolver(i.articulo_id, i.pedido_id)
          return { ...i, precio_venta_original: r.precio, comprobante_venta_id: r.origen.comprobante_venta_id, origen_comp: r.origen }
        }))
        const completos = lista
        setItems(() => completos)
      }
      const exceso = primerExceso(data?.devolvible, lista, sinEnviar)
      if (exceso) return { ok: false, texto: exceso }
      const v = valuarBorrador(lista, data)
      for (const g of agruparPorPedido(lista, data?.pedido?.id ?? null)) {
        const monto = v.porPedido.get(g.pedido_id) ?? 0
        const payload: OpDevolucion = { viaje_id: viajeId, id: uuidv4(), cliente_id: clienteId, pedido_id: g.pedido_id, items: g.items.map(({ pedido_id: _p, ...i }) => i), valor_estimado: monto }
        await encolar("viaje.devolucion", payload, `Devolución ${clienteNombre}`)
        const claves = new Set(g.items.map(claveItem))
        setItems((prev) => prev.filter((x) => !claves.has(claveItem(x))))
      }
      return { ok: true, texto: online ? "↩ Devolución registrada. Depósito la revisa; la nota de crédito la emite oficina." : "↩ Devolución guardada en el equipo: se envía al volver la señal." }
    } catch {
      return { ok: false, texto: "No se pudo guardar la devolución en el equipo." }
    } finally {
      ocupado.current = false
      setRegistrando(false)
    }
  }

  return { data, enCurso, clienteNombre, items, valor, tope, resolver, guardar, quitar, registrar, registrando, online }
}
