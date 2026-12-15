"use client"

import { useState, useEffect, useRef } from "react"
import { useParams, useRouter } from "next/navigation"
import { createClient } from "@/lib/supabase/client"
import { CondicionPagoPedido } from "@/components/pedidos/CondicionPagoPedido"
import { CONDICION_VACIA, textoCondicionPago, type CondicionPago } from "@/lib/clientes/condicion-pago"
import { columnasPedido, condicionDeFicha, condicionDePedido } from "@/lib/pedidos/condicion-pago-pedido"
import { agregarItemPedido, eliminarItemPedido, guardarItemsPedido, actualizarEncabezadoPedido, guardarCondicionesPedido, asignarVendedorRenglon } from "@/lib/actions/pedidos"
import { partesDe } from "@/lib/pedidos/vendedores-renglon"
import { MercaderiaCuposPedido } from "@/components/pedidos/MercaderiaCuposPedido"
import { SegmentacionCondiciones, condRowsToProveedor, condRowsToMarca, EMPTY_SEGMENTACION, type SegmentacionValue } from "@/components/pedidos/SegmentacionCondiciones"
import { esPedidoEditable, puedeEditarCondiciones, puedeEditarEntrega, transicionesManuales, motivoBloqueo, ESTADO_LABEL, TIPOS_FACTURA_PEDIDO } from "@/lib/pedidos/estados"
import { SEGMENTOS_BONIF, SEGMENTO_LABEL, normalizarBonifPedido, type SegmentoBonif } from "@/lib/pricing/segmento"
import { localMatch } from "@/lib/search/local-match"
import { ArticuloResultRow } from "@/components/search/ArticuloResultRow"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { ArrowLeft, Loader2, Plus, Trash2, Search, Package, Save, ChevronDown, ChevronRight, Undo2 } from "lucide-react"
import { CargaProgreso, MENSAJES } from "@/components/ui/carga-progreso"
import { moneda, numero, porcentaje, parseMonto } from "@/lib/formato"
import { InputMonto } from "@/components/ui/input-monto"
import { pedidoPreparado, totalAFacturar, totalFacturado, textoCantidadPreparada } from "@/lib/pedidos/totales-pedido"

type ItemEdit = { precio_final: number; cantidad: number; estado_item: string }

const ESTADO_COLORS: Record<string, string> = {
  pendiente: "bg-yellow-100 text-yellow-800 border-yellow-300",
  impreso: "bg-sky-100 text-sky-800 border-sky-300",
  en_preparacion: "bg-blue-100 text-blue-800 border-blue-300",
  facturado: "bg-emerald-100 text-emerald-800 border-emerald-300",
  entregado: "bg-green-100 text-green-800 border-green-300",
  en_viaje: "bg-purple-100 text-purple-800 border-purple-300",
}

export default function PedidoEditPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const supabase = createClient()

  const [pedido, setPedido] = useState<any>(null)
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState("")
  const [found, setFound] = useState<any[]>([])
  const buscarTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const buscarSeq = useRef(0)
  const [selectedProduct, setSelectedProduct] = useState<any>(null)
  const [qty, setQty] = useState(1)
  const [saving, setSaving] = useState(false)
  const [savingAdd, setSavingAdd] = useState(false)
  // Mercadería "todo el pedido" solo para este pedido (pedidos.bonif_mercaderia_pct).
  // "" = hereda (ficha / por segmento). Solo se guarda si el usuario lo cambió.
  const [mercTodo, setMercTodo] = useState("")
  const [mercTodoInicial, setMercTodoInicial] = useState("")
  // Descuentos por segmento: ficha del cliente (general/viajante/mercadería) y
  // override "solo este pedido" (pedidos.bonif_pedido, el mismo que usa la app
  // del vendedor). Form: clave `${tipo}.${segmento}` → string ("" = hereda).
  const [bonifFicha, setBonifFicha] = useState<any[]>([])
  const [bonifPedidoForm, setBonifPedidoForm] = useState<Record<string, string>>({})
  const [condSegmento, setCondSegmento] = useState<any[]>([])
  const [headerOpen, setHeaderOpen] = useState(true)
  const [filterQuery, setFilterQuery] = useState("")
  const [showAddPanel, setShowAddPanel] = useState(false)
  const [listasPrecio, setListasPrecio] = useState<any[]>([])
  const [vendedores, setVendedores] = useState<any[]>([])
  const [comprobantes, setComprobantes] = useState<any[]>([])
  // La NC/REV espejo de una anulación lleva el pedido_id y queda viva: no factura el pedido (R1)
  const tieneFacturaViva = comprobantes.some((c: any) => !c.anulado_en && (TIPOS_FACTURA_PEDIDO as readonly string[]).includes(c.tipo_comprobante))
  const [itemEdits, setItemEdits] = useState<Record<string, ItemEdit>>({})
  // Condiciones por proveedor / marca "solo este pedido" (editor)
  const [segPedido, setSegPedido] = useState<SegmentacionValue>(EMPTY_SEGMENTACION)
  // Foto de las condiciones al cargar: "Guardar pedido" las persiste solo si cambiaron
  const [segPedidoInicial, setSegPedidoInicial] = useState<SegmentacionValue>(EMPTY_SEGMENTACION)
  const [headerForm, setHeaderForm] = useState({
    estado: "",
    metodo_facturacion_pedido: "",
    condicion_entrega: "",
    vendedor_id: "",
    lista_precio_pedido_id: "",
    lista_limpieza_pedido_id: "",
    metodo_limpieza_pedido: "",
    lista_perf0_pedido_id: "",
    metodo_perf0_pedido: "",
    lista_perf_plus_pedido_id: "",
    metodo_perf_plus_pedido: "",
    observaciones: "",
  })

  // Condición de pago solo para este pedido (fase 2, 19/11/2026)
  const [condPago, setCondPago] = useState<CondicionPago>(CONDICION_VACIA)

  useEffect(() => { loadAll() }, [id])

  async function loadAll() {
    setLoading(true)
    const [pedRes, itemsRes, listasRes, vendRes, compRes] = await Promise.all([
      supabase.from("pedidos").select(`
        id, numero_pedido, fecha, estado, total, subtotal, cliente_id, bonif_mercaderia_pct, bonif_pedido, condiciones_cliente,
        metodo_facturacion_pedido, condicion_entrega, observaciones, nota_origen,
        lista_precio_pedido_id, lista_limpieza_pedido_id, metodo_limpieza_pedido,
        lista_perf0_pedido_id, metodo_perf0_pedido,
        lista_perf_plus_pedido_id, metodo_perf_plus_pedido,
        condicion_pago_tipo_pedido, plazo_dias_pedido, forma_pago_pedido, cheque_dias_desde_pedido, cheque_dias_hasta_pedido,
        vendedor_id, vendedor2_id, vendedores_ids,
        clientes (nombre_razon_social, cuit, direccion, metodo_facturacion, lista_precio_id, condicion_entrega, vendedor_id, lista_limpieza_id, lista_perf0_id, lista_perf_plus_id,
          condicion_pago_tipo, plazo_dias, forma_pago, cheque_dias_desde, cheque_dias_hasta),
        vendedores (nombre)
      `).eq("id", id).single(),
      supabase.from("pedidos_detalle").select(`
        id, cantidad, cantidad_preparada, estado_item, precio_base, precio_final, subtotal, es_bonificado, vendedores,
        articulos (id, sku, descripcion, segmento_precio, iva_ventas, categoria, rubros:rubro_id (slug), proveedores:proveedor_id (nombre))
      `).eq("pedido_id", id).order("created_at" as any),
      supabase.from("listas_precio").select("id, nombre, codigo").eq("activo", true).order("nombre"),
      supabase.from("vendedores").select("id, nombre").eq("activo", true).order("nombre"),
      supabase.from("comprobantes_venta").select("tipo_comprobante, total_factura, anulado_en, pedido_id").eq("pedido_id", id),
    ])
    const p = pedRes.data as any
    setPedido(p)
    setItems(itemsRes.data || [])
    // Lo que se leyó del mail / la importación, por renglón (20261204c). Consulta aparte:
    // si la columna todavía no existe, la página sigue igual.
    supabase.from("pedidos_detalle").select("id, cantidad_importada").eq("pedido_id", id).then(({ data, error }: { data: any[] | null; error: any }) => {
      if (error || !data?.length) return
      const leida = new Map((data as any[]).map(r => [r.id, r.cantidad_importada]))
      setItems(prev => prev.map(i => leida.has(i.id) ? { ...i, cantidad_importada: leida.get(i.id) } : i))
    })
    setItemEdits({})
    setListasPrecio(listasRes.data || [])
    setVendedores(vendRes.data || [])
    setComprobantes(compRes.data || [])
    if (p?.cliente_id) {
      const [{ data: bonifTodas }, { data: cmPed }, { data: cpPed }, { data: cmCli }, { data: cpCli }] = await Promise.all([
        supabase.from("bonificaciones").select("id, tipo, porcentaje, segmento, proveedor_id").eq("cliente_id", p.cliente_id).eq("activo", true).in("tipo", ["general", "viajante", "mercaderia", "contado"]),
        supabase.from("pedido_marca_condicion").select("marca_id, lista_precio_id, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct, metodo_facturacion, contado").eq("pedido_id", id),
        supabase.from("pedido_proveedor_condicion").select("proveedor_id, lista_precio_id, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct, metodo_facturacion, contado").eq("pedido_id", id),
        supabase.from("cliente_marca_condicion").select("marca_id, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct, metodo_facturacion").eq("cliente_id", p.cliente_id),
        supabase.from("cliente_proveedor_condicion").select("proveedor_id, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct, metodo_facturacion").eq("cliente_id", p.cliente_id),
      ])
      // Pedido con condiciones CONGELADAS: la "ficha" es la que tenía el cliente al
      // tomarlo (pedidos.condiciones_cliente), no la actual.
      const congelada = p.condiciones_cliente && typeof p.condiciones_cliente === "object" ? p.condiciones_cliente : null
      setBonifFicha(congelada ? (congelada.bonificaciones || []) : (bonifTodas || []).filter((b: any) => !b.proveedor_id))
      const mt = p.bonif_mercaderia_pct != null ? numero(p.bonif_mercaderia_pct, 0, 2) : ""
      setMercTodo(mt)
      setMercTodoInicial(mt)

      // Override "solo este pedido" → form
      const ovr = normalizarBonifPedido(p.bonif_pedido)
      const form: Record<string, string> = {}
      for (const tipo of ["general", "viajante", "mercaderia", "contado"] as const)
        for (const seg of SEGMENTOS_BONIF) {
          const v = ovr?.[tipo]?.[seg]
          form[`${tipo}.${seg}`] = typeof v === "number" ? numero(v, 0, 2) : ""
        }
      // Checkbox "10 % contado" de todo el pedido (#13): "si" | "no" | "" (cada artículo según su condición)
      form.contado_todo = ovr?.contado_todo === true ? "si" : ovr?.contado_todo === false ? "no" : ""
      setBonifPedidoForm(form)

      // Condiciones por marca / proveedor (pedido pisa ficha), con nombre
      const marcaIds = [...new Set([...(cmPed || []), ...(cmCli || [])].map((c: any) => c.marca_id))]
      const provIds = [...new Set([...(cpPed || []), ...(cpCli || [])].map((c: any) => c.proveedor_id))]
      const [{ data: marcas }, { data: provs }] = await Promise.all([
        marcaIds.length ? supabase.from("marcas").select("id, descripcion").in("id", marcaIds) : Promise.resolve({ data: [] as any[] }),
        provIds.length ? supabase.from("proveedores").select("id, nombre").in("id", provIds) : Promise.resolve({ data: [] as any[] }),
      ])
      const nm = new Map((marcas || []).map((m: any) => [m.id, m.descripcion]))
      const np = new Map((provs || []).map((x: any) => [x.id, x.nombre]))
      const conds: any[] = []
      const vistas = new Set<string>()
      // Pedido congelado: rigen SOLO sus condiciones (las de la ficha ya se copiaron al tomarlo)
      for (const [origen, rows, ambito] of [
        ["pedido", cmPed || [], "marca"], ["pedido", cpPed || [], "proveedor"],
        ["ficha", congelada ? [] : cmCli || [], "marca"], ["ficha", congelada ? [] : cpCli || [], "proveedor"],
      ] as const) {
        for (const c of rows as any[]) {
          const refId = ambito === "marca" ? c.marca_id : c.proveedor_id
          const k = `${ambito}:${refId}`
          if (vistas.has(k)) continue
          vistas.add(k)
          conds.push({ ...c, ambito, origen, nombre: ambito === "marca" ? nm.get(refId) || "Marca" : np.get(refId) || "Proveedor" })
        }
      }
      setCondSegmento(conds)
      // Editor: solo las condiciones del PEDIDO (las de la ficha se ven, no se editan acá)
      const aRow = (c: any, refId: string, nombre: string) => ({
        ref_id: refId, nombre,
        lista_precio_id: c.lista_precio_id ?? null,
        metodo_facturacion: c.metodo_facturacion || null,
        dto_general_pct: c.dto_general_pct ?? null,
        dto_viajante_pct: c.dto_viajante_pct ?? null,
        dto_mercaderia_pct: c.dto_mercaderia_pct ?? null,
        contado: c.contado ?? null,
      })
      const segCargado = {
        proveedor: (cpPed || []).map((c: any) => aRow(c, c.proveedor_id, String(np.get(c.proveedor_id) || "Proveedor"))),
        marca: (cmPed || []).map((c: any) => aRow(c, c.marca_id, String(nm.get(c.marca_id) || "Marca"))),
      }
      setSegPedido(segCargado)
      setSegPedidoInicial(segCargado)
    }
    if (p) {
      setCondPago(condicionDePedido(p))
      setHeaderForm({
        estado: p.estado || "pendiente",
        metodo_facturacion_pedido: p.metodo_facturacion_pedido || "",
        condicion_entrega: p.condicion_entrega || "",
        vendedor_id: p.vendedor_id || "",
        lista_precio_pedido_id: p.lista_precio_pedido_id || "",
        lista_limpieza_pedido_id: p.lista_limpieza_pedido_id || "",
        metodo_limpieza_pedido: p.metodo_limpieza_pedido || "",
        lista_perf0_pedido_id: p.lista_perf0_pedido_id || "",
        metodo_perf0_pedido: p.metodo_perf0_pedido || "",
        lista_perf_plus_pedido_id: p.lista_perf_plus_pedido_id || "",
        metodo_perf_plus_pedido: p.metodo_perf_plus_pedido || "",
        observaciones: p.observaciones || "",
      })
    }
    setLoading(false)
  }

  function getDisplayItem(item: any) {
    const edit = itemEdits[item.id]
    if (!edit) return item
    return { ...item, precio_final: edit.precio_final, cantidad: edit.cantidad, estado_item: edit.estado_item }
  }

  function getBaseEdit(item: any): ItemEdit {
    return itemEdits[item.id] || {
      precio_final: item.precio_final ?? 0,
      cantidad: item.cantidad ?? 0,
      estado_item: item.estado_item || "PENDIENTE",
    }
  }

  // Pedido de dos vendedores: de quién es cada artículo (y su comisión)
  const nombreVendedor = (v: string) => vendedores.find((x) => x.id === v)?.nombre || "Vendedor dado de baja"
  const compartido = !!pedido?.vendedor2_id
  const [asignando, setAsignando] = useState<string | null>(null)

  async function asignarVendedor(item: any, vendedorId: string) {
    setAsignando(item.id)
    try {
      await asignarVendedorRenglon(item.id, id, vendedorId)
      setItems(prev => prev.map(i => i.id === item.id ? { ...i, vendedores: { [vendedorId]: Number(i.cantidad) } } : i))
    } catch (err: any) {
      alert(err.message || "No se pudo cambiar el vendedor")
    } finally {
      setAsignando(null)
    }
  }

  function revertItem(itemId: string) {
    setItemEdits(prev => { const n = { ...prev }; delete n[itemId]; return n })
  }

  function toggleFaltante(origItem: any, displayItem: any) {
    const isFaltante = displayItem.estado_item === "FALTANTE"
    if (isFaltante) {
      setItemEdits(prev => ({
        ...prev,
        [origItem.id]: {
          precio_final: displayItem.precio_final,
          cantidad: origItem.cantidad ?? 1,
          estado_item: origItem.estado_item === "FALTANTE" ? "PENDIENTE" : (origItem.estado_item || "PENDIENTE"),
        },
      }))
    } else {
      setItemEdits(prev => ({
        ...prev,
        [origItem.id]: { precio_final: displayItem.precio_final, cantidad: 0, estado_item: "FALTANTE" },
      }))
    }
  }

  async function savePedido() {
    setSaving(true)
    try {
      const headerUpdate: any = {
        estado: headerForm.estado,
        metodo_facturacion_pedido: headerForm.metodo_facturacion_pedido || null,
        condicion_entrega: headerForm.condicion_entrega || null,
        vendedor_id: headerForm.vendedor_id || null,
        lista_precio_pedido_id: headerForm.lista_precio_pedido_id || null,
        lista_limpieza_pedido_id: headerForm.lista_limpieza_pedido_id || null,
        metodo_limpieza_pedido: headerForm.metodo_limpieza_pedido || null,
        lista_perf0_pedido_id: headerForm.lista_perf0_pedido_id || null,
        metodo_perf0_pedido: headerForm.metodo_perf0_pedido || null,
        lista_perf_plus_pedido_id: headerForm.lista_perf_plus_pedido_id || null,
        metodo_perf_plus_pedido: headerForm.metodo_perf_plus_pedido || null,
        observaciones: headerForm.observaciones || null,
        bonif_pedido: bonifPedidoDesdeForm(),
      }
      // Condición de pago: solo mientras el pedido es editable (el servidor la ignora después)
      if (esPedidoEditable(pedido?.estado)) Object.assign(headerUpdate, columnasPedido(condPago))
      // Mercadería "todo el pedido": solo si se tocó ("" = hereda; 0 = sin mercadería en este pedido)
      if (mercTodo.trim() !== mercTodoInicial.trim()) {
        const n = parseMonto(mercTodo)
        headerUpdate.bonif_mercaderia_pct = mercTodo.trim() === "" || n == null ? null : n
      }
      // El servidor aplica la traba por estado: editable = todo; preparado sin
      // facturar = condiciones + entrega (#16); si no, solo condicion_entrega (y el
      // estado si es una transición válida). Si cambia una condición, el servidor
      // reprecia solo (precios de cuando se tomó el pedido) y resincroniza el kardex.
      const editableAhora = esPedidoEditable(pedido?.estado)
      const condEditableAhora = puedeEditarCondiciones(pedido?.estado, tieneFacturaViva)
      // Condiciones por proveedor/marca "solo este pedido": UN solo Guardar.
      const cambioCond = condEditableAhora && JSON.stringify(segPedido) !== JSON.stringify(segPedidoInicial)
      // Si además cambian las condiciones por proveedor/marca, reprecia guardarCondicionesPedido (una sola vez)
      await actualizarEncabezadoPedido(id, headerUpdate, { repreciar: !cambioCond })
      if (cambioCond) {
        await guardarCondicionesPedido(id, {
          proveedor: condRowsToProveedor(segPedido.proveedor),
          marca: condRowsToMarca(segPedido.marca),
        })
      }

      if (editableAhora) {
        // Precios tocados a mano: DESPUÉS del reprecio, para que no se pisen
        const changes = Object.entries(itemEdits).map(([itemId, edit]) => ({ id: itemId, ...edit }))
        if (changes.length > 0) await guardarItemsPedido(id, changes)
      }

      // P2-21: guardado, vuelve a donde estaba (el pedido abierto en la lista, con sus filtros)
      if (new URLSearchParams(window.location.search).get("volver") === "lista") router.back()
      else router.push(`/clientes-pedidos?pedido=${pedido?.numero_pedido || ""}`)
    } catch (err: any) {
      alert(err.message || "Error al guardar")
    } finally {
      setSaving(false)
    }
  }

  // Debounce de 300 ms; el número de secuencia descarta respuestas viejas
  function cancelarBusqueda() { clearTimeout(buscarTimer.current); buscarSeq.current++ }

  function buscarProductos(q: string) {
    setQuery(q)
    clearTimeout(buscarTimer.current)
    const seq = ++buscarSeq.current
    if (q.length < 2) { setFound([]); return }
    buscarTimer.current = setTimeout(async () => {
      const { searchProductos } = await import("@/lib/actions/productos")
      const res = await searchProductos(q)
      if (seq !== buscarSeq.current) return
      setFound(res || [])
    }, 300)
  }

  async function agregarItem(producto: any, cantidad: number) {
    setSavingAdd(true)
    try {
      await agregarItemPedido(id, producto.id, cantidad)
      cancelarBusqueda(); setQuery(""); setFound([]); setQty(1); setSelectedProduct(null)
      await loadAll()
    } catch (err: any) {
      alert(err.message || "Error al agregar artículo")
    } finally {
      setSavingAdd(false)
    }
  }

  // Form de descuentos por segmento → jsonb bonif_pedido (null = hereda todo de
  // la ficha congelada del pedido). contado: "10" = sí · "0" = no · "" = hereda.
  function bonifPedidoDesdeForm() {
    const out: any = {}
    for (const tipo of ["general", "viajante", "mercaderia", "contado"] as const) {
      const seg: Record<string, number> = {}
      for (const s of SEGMENTOS_BONIF) {
        const raw = (bonifPedidoForm[`${tipo}.${s}`] ?? "").trim()
        if (raw === "") continue
        const n = parseMonto(raw)
        if (n != null) seg[s] = n
      }
      if (Object.keys(seg).length) out[tipo] = seg
    }
    if (bonifPedidoForm.contado_todo === "si") out.contado_todo = true
    else if (bonifPedidoForm.contado_todo === "no") out.contado_todo = false
    return normalizarBonifPedido(out)
  }
  // % de la ficha (la congelada al tomar el pedido) para un tipo/segmento (segmento específico > "todos")
  function pctFicha(tipo: string, seg: SegmentoBonif): number | null {
    const esp = bonifFicha.find((b: any) => b.tipo === tipo && b.segmento === seg)
    if (esp) return Number(esp.porcentaje) || 0
    const todos = bonifFicha.find((b: any) => b.tipo === tipo && !b.segmento)
    return todos ? Number(todos.porcentaje) || 0 : null
  }

  async function eliminarItem(itemId: string, descripcion: string) {
    if (!confirm(`¿Quitar "${descripcion}" del pedido?`)) return
    try {
      await eliminarItemPedido(itemId, id)
      setItems(prev => prev.filter(i => i.id !== itemId))
      revertItem(itemId)
    } catch (err: any) {
      alert(err.message || "Error al eliminar")
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <CargaProgreso mensajes={MENSAJES.pedidos} titulo="Cargando pedido" />
      </div>
    )
  }

  const estadoColor = ESTADO_COLORS[pedido?.estado] || "bg-slate-100 text-slate-700 border-slate-300"
  // Trabas por estado (lib/pedidos/estados.ts): editable = todo; preparado sin facturar =
  // condiciones (lista, método, descuentos, contado) + entrega (#16); si no, solo forma de entrega.
  const editable = esPedidoEditable(pedido?.estado)
  // Sin comprobantes vivos que lo facturen (nunca facturado o anulado para refacturar,
  // en cualquier estado) las condiciones se pueden cambiar (#16, #19/#20)
  const condEditable = puedeEditarCondiciones(pedido?.estado, tieneFacturaViva)
  const entregaEditable = puedeEditarEntrega(pedido?.estado)
  const bloqueo = motivoBloqueo(pedido?.estado, tieneFacturaViva)
  const opcionesEstado = [pedido?.estado, ...transicionesManuales(pedido?.estado)].filter(Boolean) as string[]
  const puedeGuardar = editable || condEditable || entregaEditable || opcionesEstado.length > 1
  const liveTotal = items.map(i => getDisplayItem(i)).reduce((sum, i) => sum + (i.precio_final ?? 0) * (i.cantidad ?? 0), 0)
  // #14: ya facturado → total de los comprobantes; preparado → lo que sale del depósito
  const facturado = totalFacturado(comprobantes, id)
  const preparado = pedidoPreparado(items.map(i => getDisplayItem(i)))
  const totalMostrado = facturado ?? (preparado ? totalAFacturar(items.map(i => getDisplayItem(i))) : liveTotal)
  const etiquetaTotal = facturado != null ? "Facturado" : preparado ? "A facturar" : "Total del pedido"
  const hasUnsaved = Object.keys(itemEdits).length > 0

  const c = pedido?.clientes as any
  const listaName = (listId: string | null | undefined) => listasPrecio.find(lp => lp.id === listId)?.nombre || null
  const entregaLabel = (v: string | null | undefined) =>
    v === "retira_mostrador" ? "Retira en Mostrador" :
    v === "transporte" ? "Transporte" :
    v === "entregamos_nosotros" ? "Entregamos Nosotros" : null

  // "Del cliente" = la ficha CONGELADA al tomar el pedido (si la tiene)
  const fc = (pedido as any)?.condiciones_cliente?.cliente || c
  const defaultMetodo   = fc?.metodo_facturacion || "Sin método"
  const defaultLista    = listaName(fc?.lista_precio_id) || "Sin lista"
  const defaultEntrega  = entregaLabel(c?.condicion_entrega) || "—"
  const defaultVendedor = vendedores.find(v => v.id === c?.vendedor_id)?.nombre || "Sin vendedor"
  const defaultLimpiezaLista = listaName(fc?.lista_limpieza_id) || defaultLista
  const defaultPerf0Lista    = listaName(fc?.lista_perf0_id)    || defaultLista
  const defaultPerfPlusLista = listaName(fc?.lista_perf_plus_id) || defaultLista

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Sticky header */}
      <header className="sticky top-0 z-10 border-b bg-white shadow-sm">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="icon" onClick={() => router.back()}>
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="text-xl font-bold text-slate-800">Pedido #{pedido?.numero_pedido}</h1>
              <p className="text-sm text-slate-500">
                {pedido?.clientes?.nombre_razon_social}
                {pedido?.vendedores?.nombre ? ` · ${pedido.vendedores.nombre}${compartido ? ` y ${nombreVendedor(pedido.vendedor2_id)}` : ""}` : ""}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${estadoColor}`}>
              {ESTADO_LABEL[pedido?.estado] || pedido?.estado}
            </span>
            <span className="text-xl font-bold text-slate-800" title={etiquetaTotal}>
              {moneda(totalMostrado)}
            </span>
            <Button onClick={savePedido} disabled={saving || !puedeGuardar} className="gap-2">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Guardar pedido
              {hasUnsaved && <span className="ml-1 h-2 w-2 rounded-full bg-amber-400 inline-block" />}
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-6 space-y-5">

        {bloqueo && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 font-medium">
            🔒 {bloqueo}
          </div>
        )}

        {/* Encabezado del pedido */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <button
            type="button"
            className="w-full px-5 py-4 flex items-center justify-between hover:bg-slate-50/60 transition-colors"
            onClick={() => setHeaderOpen(o => !o)}
          >
            <h2 className="font-semibold text-slate-800 text-sm uppercase tracking-wide">Encabezado del pedido</h2>
            {headerOpen ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
          </button>

          {headerOpen && (
            <div className="border-t border-slate-100 px-5 py-5 space-y-5">

              {/* Row 1 */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div>
                  <Label className="text-xs text-slate-500 mb-1 block">Estado</Label>
                  {/* Solo transiciones del flujo; sin opciones = estado final o lo mueve otro proceso */}
                  <Select value={headerForm.estado} onValueChange={(v) => setHeaderForm({ ...headerForm, estado: v })} disabled={opcionesEstado.length <= 1}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {opcionesEstado.map(e => <SelectItem key={e} value={e}>{ESTADO_LABEL[e] || e}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-slate-500 mb-1 block">Facturación</Label>
                  <Select
                    value={headerForm.metodo_facturacion_pedido || "__heredar__"}
                    onValueChange={(v) => setHeaderForm({ ...headerForm, metodo_facturacion_pedido: v === "__heredar__" ? "" : v })}
                    disabled={!condEditable}
                  >
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__heredar__">{defaultMetodo} (del cliente)</SelectItem>
                      <SelectItem value="Factura">Factura (21% IVA)</SelectItem>
                      <SelectItem value="Final">Final (Mixto)</SelectItem>
                      <SelectItem value="Presupuesto">Presupuesto</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-slate-500 mb-1 block">Condición de Entrega</Label>
                  <Select value={headerForm.condicion_entrega || "__heredar__"} onValueChange={(v) => setHeaderForm({ ...headerForm, condicion_entrega: v === "__heredar__" ? "" : v })} disabled={!entregaEditable}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__heredar__">{defaultEntrega} (del cliente)</SelectItem>
                      <SelectItem value="retira_mostrador">Retira en Mostrador</SelectItem>
                      <SelectItem value="transporte">Envío por Transporte</SelectItem>
                      <SelectItem value="entregamos_nosotros">Entregamos Nosotros</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-slate-500 mb-1 block">Vendedor</Label>
                  <Select value={headerForm.vendedor_id || "__none__"} onValueChange={(v) => setHeaderForm({ ...headerForm, vendedor_id: v === "__none__" ? "" : v })} disabled={!editable}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">{defaultVendedor} (del cliente)</SelectItem>
                      {vendedores.map(v => <SelectItem key={v.id} value={v.id}>{v.nombre}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Condición de pago (solo para este pedido) */}
              <div>
                <Label className="text-xs text-slate-500 mb-1 block">Condición de pago (solo este pedido)</Label>
                <CondicionPagoPedido value={condPago} onChange={setCondPago} disabled={!editable}
                  ficha={textoCondicionPago(condicionDeFicha((pedido as any)?.clientes))} />
              </div>

              {/* Row 2 */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="md:col-span-2">
                  <Label className="text-xs text-slate-500 mb-1 block">Lista de Precio General</Label>
                  <Select
                    value={headerForm.lista_precio_pedido_id || "__heredar__"}
                    onValueChange={(v) => setHeaderForm({ ...headerForm, lista_precio_pedido_id: v === "__heredar__" ? "" : v })}
                    disabled={!condEditable}
                  >
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__heredar__">{defaultLista} (del cliente)</SelectItem>
                      {listasPrecio.filter((lp: any) => lp.codigo !== "especial").map(lp => <SelectItem key={lp.id} value={lp.id}>{lp.nombre}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="md:col-span-2">
                  <Label className="text-xs text-slate-500 mb-1 block">Observaciones</Label>
                  <Input
                    className="h-9"
                    value={headerForm.observaciones}
                    onChange={(e) => setHeaderForm({ ...headerForm, observaciones: e.target.value })}
                    placeholder="Escrita a mano: se imprime en el pedido y al pie de los comprobantes"
                    disabled={!editable}
                  />
                  {pedido?.nota_origen && (
                    <p className="mt-1 text-[11px] text-slate-500" title="Nota del sistema: no va a los comprobantes">Origen: {pedido.nota_origen}</p>
                  )}
                </div>
              </div>

              {/* Row 3: Segmentos */}
              <div>
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wide mb-3">Condiciones por Segmento</p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {[
                    { label: "Limpieza / Bazar", listaKey: "lista_limpieza_pedido_id", metodoKey: "metodo_limpieza_pedido",  defLista: defaultLimpiezaLista },
                    { label: "Perfumería Perf0", listaKey: "lista_perf0_pedido_id",    metodoKey: "metodo_perf0_pedido",     defLista: defaultPerf0Lista    },
                    { label: "Perfumería Plus",  listaKey: "lista_perf_plus_pedido_id", metodoKey: "metodo_perf_plus_pedido", defLista: defaultPerfPlusLista },
                  ].map(({ label, listaKey, metodoKey, defLista }) => (
                    <div key={listaKey} className="border rounded-lg p-3 bg-slate-50 space-y-2">
                      <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">{label}</p>
                      <Select
                        value={(headerForm as any)[metodoKey] || "__heredar__"}
                        onValueChange={(v) => setHeaderForm({ ...headerForm, [metodoKey]: v === "__heredar__" ? "" : v })}
                        disabled={!condEditable}
                      >
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__heredar__">{defaultMetodo} (general)</SelectItem>
                          <SelectItem value="Factura">Factura</SelectItem>
                          <SelectItem value="Final">Final</SelectItem>
                          <SelectItem value="Presupuesto">Presupuesto</SelectItem>
                        </SelectContent>
                      </Select>
                      <Select
                        value={(headerForm as any)[listaKey] || "__heredar__"}
                        onValueChange={(v) => setHeaderForm({ ...headerForm, [listaKey]: v === "__heredar__" ? "" : v })}
                        disabled={!condEditable}
                      >
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__heredar__">{defLista} (general)</SelectItem>
                          {listasPrecio.filter((lp: any) => lp.codigo !== "especial").map(lp => <SelectItem key={lp.id} value={lp.id}>{lp.nombre}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Row 4: Descuentos por segmento (misma columna bonif_pedido que la app del vendedor) */}
              <div>
                <div className="flex items-baseline justify-between mb-3">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-wide">Descuentos por segmento</p>
                  <p className="text-[11px] text-slate-400">
                    Vacío = hereda de la ficha (la que tenía el cliente al tomar el pedido). Al guardar se re-precian los renglones con los precios del pedido.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-wide text-slate-500">
                        <th className="text-left font-bold pb-2">Segmento</th>
                        <th className="text-center font-bold pb-2 w-36 text-indigo-700">General</th>
                        <th className="text-center font-bold pb-2 w-36 text-orange-700">Viajante</th>
                        <th className="text-center font-bold pb-2 w-36 text-green-700">Mercadería</th>
                        <th className="text-center font-bold pb-2 w-36 text-purple-700">Contado 10%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SEGMENTOS_BONIF.map((seg) => (
                        <tr key={seg} className="border-t border-slate-100">
                          <td className="py-1.5 text-slate-700">{SEGMENTO_LABEL[seg]}</td>
                          {/* General también es override "solo este pedido" (lo persiste el ERP al crear y el motor lo respeta) */}
                          {(["general", "viajante", "mercaderia"] as const).map((tipo) => {
                            const ficha = pctFicha(tipo, seg)
                            const val = bonifPedidoForm[`${tipo}.${seg}`] ?? ""
                            return (
                              <td key={tipo} className="py-1.5 px-2">
                                <div className="relative">
                                  <Input
                                    className={`h-8 text-right pr-6 tabular-nums ${val !== "" ? "border-amber-400 bg-amber-50" : ""}`}
                                    value={val}
                                    placeholder={ficha != null ? numero(ficha, 0, 2) : "0"}
                                    disabled={!condEditable}
                                    inputMode="decimal"
                                    onChange={(e) => setBonifPedidoForm((prev) => ({ ...prev, [`${tipo}.${seg}`]: e.target.value.replace(/[^\d.,]/g, "") }))}
                                  />
                                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs">%</span>
                                </div>
                              </td>
                            )
                          })}
                          <td className="py-1.5 px-2">
                            <Select
                              value={bonifPedidoForm[`contado.${seg}`] || "__hereda__"}
                              onValueChange={(v) => setBonifPedidoForm((prev) => ({ ...prev, [`contado.${seg}`]: v === "__hereda__" ? "" : v }))}
                              disabled={!condEditable}
                            >
                              <SelectTrigger className={`h-8 text-xs ${bonifPedidoForm[`contado.${seg}`] ? "border-amber-400 bg-amber-50" : ""}`}><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="__hereda__">Hereda ({(pctFicha("contado", seg) || 0) > 0 ? "sí" : "no"})</SelectItem>
                                <SelectItem value="10">Sí</SelectItem>
                                <SelectItem value="0">No</SelectItem>
                              </SelectContent>
                            </Select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <Label className="text-xs text-slate-500">10 % por pago contado en TODO el pedido</Label>
                  <Select
                    value={bonifPedidoForm.contado_todo || "__hereda__"}
                    onValueChange={(v) => setBonifPedidoForm((prev) => ({ ...prev, contado_todo: v === "__hereda__" ? "" : v }))}
                    disabled={!condEditable}
                  >
                    <SelectTrigger className={`h-8 w-56 text-xs ${bonifPedidoForm.contado_todo ? "border-amber-400 bg-amber-50" : ""}`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__hereda__">Según cada segmento / condición</SelectItem>
                      <SelectItem value="si">Sí, todo el pedido contado</SelectItem>
                      <SelectItem value="no">No, nada contado</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <Label className="text-xs text-slate-500">Mercadería bonificada en TODO el pedido</Label>
                  <div className="relative w-28">
                    <Input className={`h-8 text-right pr-6 tabular-nums ${mercTodo !== "" ? "border-amber-400 bg-amber-50" : ""}`} value={mercTodo} placeholder="hereda" disabled={!condEditable} inputMode="decimal"
                      onChange={(e) => setMercTodo(e.target.value.replace(/[^\d.,]/g, ""))} />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs">%</span>
                  </div>
                  <span className="text-[11px] text-slate-400">Vacío = hereda · los % por segmento de arriba ganan sobre este.</span>
                </div>
                {/* Condiciones por marca / proveedor: las de la FICHA se ven; las del PEDIDO se editan
                    (solo este pedido, pisan a la ficha para esa mercadería y se facturan aparte). */}
                {(condSegmento.some((c: any) => c.origen === "ficha") || condEditable) && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 space-y-2">
                    <p className="font-bold text-slate-500 uppercase tracking-wide text-[10px]">Condiciones por marca / proveedor (van en comprobante aparte)</p>
                    {condSegmento.filter((c: any) => c.origen === "ficha").map((c: any) => (
                      <p key={`${c.ambito}:${c.marca_id || c.proveedor_id}`}>
                        <span className="font-semibold">{c.nombre}</span>
                        <span className="text-slate-400"> · {c.ambito} · ficha del cliente</span>
                        {" — "}general {porcentaje(Number(c.dto_general_pct || 0))} · viajante {porcentaje(Number(c.dto_viajante_pct || 0))} · mercadería {porcentaje(Number(c.dto_mercaderia_pct || 0))}
                        {c.metodo_facturacion ? ` · ${c.metodo_facturacion}` : ""}
                        {segPedido.marca.some(r => r.ref_id === c.marca_id) || segPedido.proveedor.some(r => r.ref_id === c.proveedor_id)
                          ? <span className="text-teal-700 font-semibold"> · pisada por este pedido</span> : null}
                      </p>
                    ))}
                    {condEditable && (
                      <div className="pt-1 space-y-2">
                        <p className="text-[10px] font-semibold text-teal-700 uppercase tracking-wide">Solo este pedido</p>
                        <SegmentacionCondiciones listas={listasPrecio} value={segPedido} onChange={setSegPedido} />
                        <p className="text-[10px] text-slate-400">Se guardan con “Guardar pedido” (arriba) y re-precian las líneas.</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Mercadería bonificada por cupo (todo el pedido / segmento / proveedor / marca) */}
        <MercaderiaCuposPedido
          pedidoId={id}
          editable={editable}
          itemsBonificados={items.filter(i => i.es_bonificado)}
          onCambio={loadAll}
        />

        {/* Lista de artículos */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          {/* Toolbar: búsqueda dentro del pedido + botón agregar */}
          <div className="px-5 py-3 border-b border-slate-100 bg-white flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Buscar artículo en el pedido..."
                className="pl-9 h-9 text-sm"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
              />
            </div>
            {editable && (
              <Button
                size="sm"
                className="gap-1.5 shrink-0"
                onClick={() => { setShowAddPanel(o => !o); cancelarBusqueda(); setQuery(""); setFound([]); setSelectedProduct(null); setQty(1) }}
              >
                <Plus className="h-4 w-4" />
                Agregar artículo
              </Button>
            )}
          </div>

          {/* Panel agregar artículo (colapsable) */}
          {showAddPanel && (
            <div className="border-b border-indigo-100 bg-indigo-50/40 px-5 py-4 space-y-3">
              {/* Paso 1: buscar artículo */}
              {!selectedProduct ? (
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <Input
                    placeholder="Buscar artículo por SKU o descripción..."
                    className="pl-9 h-10 bg-white"
                    value={query}
                    onChange={(e) => buscarProductos(e.target.value)}
                    autoFocus
                  />
                  {found.length > 0 && (
                    <div className="absolute top-full left-0 w-full bg-white border border-slate-200 rounded-xl shadow-lg mt-1 z-50 max-h-[260px] overflow-auto">
                      {found.map((p: any) => (
                        <div key={p.id}
                          className="px-4 py-3 hover:bg-indigo-50 cursor-pointer border-b border-slate-100 last:border-0 transition-colors"
                          onClick={() => { cancelarBusqueda(); setSelectedProduct(p); setFound([]); setQuery(""); setQty(1) }}>
                          <ArticuloResultRow articulo={p} size="sm" />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                /* Paso 2: confirmar cantidad */
                <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0 bg-white border border-indigo-200 rounded-lg px-3 py-2">
                    <ArticuloResultRow articulo={selectedProduct} size="sm" />
                  </div>
                  <button
                    className="text-xs text-slate-400 hover:text-slate-600 shrink-0 underline"
                    onClick={() => { setSelectedProduct(null); setQty(1) }}
                  >
                    Cambiar
                  </button>
                  <InputMonto
                    decimales={0} soloPositivos
                    className="h-10 w-24 text-center font-bold text-lg bg-white shrink-0"
                    value={qty}
                    onChange={(n) => setQty(Math.trunc(n ?? 0) || 1)}
                    onKeyDown={(e) => { if (e.key === "Enter") agregarItem(selectedProduct, qty) }}
                    autoFocus
                  />
                  <span className="text-sm text-slate-500 shrink-0">uds.</span>
                  <Button
                    size="sm" className="shrink-0 gap-1.5"
                    disabled={savingAdd}
                    onClick={() => agregarItem(selectedProduct, qty)}
                  >
                    {savingAdd ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                    Agregar
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Table header */}
          <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50 grid grid-cols-12 gap-2 text-[11px] font-bold text-slate-500 uppercase tracking-wide">
            <div className="col-span-3">Artículo</div>
            <div className="col-span-2 text-right">Precio Unit.</div>
            <div className="col-span-2 text-center">Cantidad</div>
            <div className="col-span-2 text-right">Subtotal</div>
            <div className="col-span-3"></div>
          </div>

          {(() => {
            const filteredItems = filterQuery.trim()
              ? items.filter(i => localMatch(filterQuery, i.articulos?.descripcion, i.articulos?.sku))
              : items
            return filteredItems.length === 0 ? (
            <div className="py-16 text-center">
              <Package className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-500 font-medium">{filterQuery.trim() ? "Sin resultados" : "Sin artículos"}</p>
              <p className="text-slate-400 text-sm mt-1">{filterQuery.trim() ? "Probá con otro término" : "Usá el botón Agregar para sumar artículos al pedido"}</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredItems.map((item) => {
                const displayItem = getDisplayItem(item)
                const hasEdit = !!itemEdits[item.id]
                const isFaltante = displayItem.estado_item === "FALTANTE"
                const barColor = displayItem.estado_item === "COMPLETO" ? "bg-green-500" :
                  isFaltante ? "bg-red-500" :
                  displayItem.estado_item === "PARCIAL" ? "bg-orange-500" : "bg-yellow-400"
                const subtotalDisplay = (displayItem.precio_final ?? 0) * (displayItem.cantidad ?? 0)

                return (
                  <div key={item.id} className={`grid grid-cols-12 gap-2 items-center px-5 py-3 transition-colors ${isFaltante ? "bg-red-50/40" : "hover:bg-slate-50/50"}`}>
                    {/* Artículo */}
                    <div className="col-span-3 flex items-center gap-2 min-w-0">
                      <div className={`w-1 h-9 rounded-full shrink-0 ${barColor}`} />
                      <div className="min-w-0">
                        <p className={`font-medium text-sm leading-tight truncate ${isFaltante ? "text-slate-400 line-through" : "text-slate-800"}`}>
                          {item.articulos?.descripcion}
                        </p>
                        <p className="text-xs text-slate-400 font-mono mt-0.5">
                          {item.articulos?.sku}
                          {item.articulos?.proveedores?.nombre ? ` · ${item.articulos.proveedores.nombre}` : ""}
                        </p>
                        {compartido && !item.es_bonificado && (() => {
                          const partes = Object.entries(partesDe(item, pedido.vendedor_id))
                          if (!partes.length) return null
                          return (
                            <select
                              className="mt-1 max-w-full rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 disabled:opacity-70"
                              title="De quién es el artículo (y la comisión)"
                              aria-label={`Vendedor de ${item.articulos?.descripcion || "el artículo"}`}
                              value={partes.length === 1 ? partes[0][0] : ""}
                              disabled={!editable || asignando === item.id}
                              onChange={(e) => e.target.value && asignarVendedor(item, e.target.value)}
                            >
                              {partes.length > 1 && <option value="">{partes.map(([v, n]) => `${nombreVendedor(v)} ${numero(n, 0, 2)}`).join(" + ")}</option>}
                              {[...new Set([...(pedido.vendedores_ids || []), ...partes.map(([v]) => v)])].map((v: string) => (
                                <option key={v} value={v}>{partes.length > 1 ? "Todo de " : ""}{nombreVendedor(v)}</option>
                              ))}
                            </select>
                          )
                        })()}
                      </div>
                    </div>

                    {/* Precio editable */}
                    <div className="col-span-2">
                      <div className="relative">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs">$</span>
                        <InputMonto
                          key={`p-${item.id}-${displayItem.precio_final ?? 0}`}
                          soloPositivos
                          className="h-8 pl-5 text-right text-sm font-semibold"
                          disabled={!editable}
                          value={displayItem.precio_final ?? 0}
                          onChange={() => {}}
                          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
                          onBlur={(e) => {
                            const val = parseMonto(e.target.value)
                            if (val != null) {
                              const base = getBaseEdit(item)
                              setItemEdits(prev => ({ ...prev, [item.id]: { ...base, precio_final: val } }))
                            }
                          }}
                        />
                      </div>
                      {item.es_bonificado && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-300">BONIF</span>
                      )}
                    </div>

                    {/* Cantidad */}
                    <div className="col-span-2 flex items-center justify-center gap-1">
                      <InputMonto
                        key={`q-${item.id}-${displayItem.cantidad ?? 0}`}
                        decimales={0} soloPositivos
                        className="h-8 w-20 text-center font-semibold text-sm"
                        disabled={!editable}
                        value={displayItem.cantidad ?? 0}
                        onChange={() => {}}
                        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
                        onBlur={(e) => {
                          const n = parseMonto(e.target.value)
                          const val = n == null ? NaN : Math.trunc(n)
                          if (!isNaN(val) && val >= 0) {
                            const base = getBaseEdit(item)
                            setItemEdits(prev => ({ ...prev, [item.id]: { ...base, cantidad: val } }))
                          }
                        }}
                      />
                      <span className="text-xs text-slate-400">u.</span>
                      {item.cantidad_importada != null && Number(item.cantidad_importada) !== Number(item.cantidad) && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-orange-100 text-orange-700" title="Cantidad que venía en el mail / la importación">
                          leído {Number(item.cantidad_importada)}
                        </span>
                      )}
                    </div>

                    {/* Subtotal */}
                    <div className="col-span-2 text-right">
                      <p className={`text-sm font-bold ${isFaltante ? "text-slate-400 line-through" : "text-slate-800"}`}>
                        {moneda(subtotalDisplay)}
                      </p>
                      {displayItem.cantidad_preparada != null && displayItem.cantidad_preparada > 0 && (
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                          displayItem.cantidad_preparada >= displayItem.cantidad ? "bg-green-100 text-green-700" : "bg-orange-100 text-orange-700"
                        }`}>
                          {textoCantidadPreparada(displayItem)} prep.
                        </span>
                      )}
                    </div>

                    {/* Acciones */}
                    <div className="col-span-3 flex items-center justify-end gap-1">
                      {editable && (
                        <Button
                          variant={isFaltante ? "destructive" : "outline"}
                          size="sm"
                          className="h-7 px-2 text-[11px] font-bold"
                          onClick={() => toggleFaltante(item, displayItem)}
                        >
                          {isFaltante ? "✓ Faltante" : "Faltante"}
                        </Button>
                      )}
                      {hasEdit && (
                        <Button
                          variant="ghost" size="icon"
                          className="h-7 w-7 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50"
                          title="Revertir cambios"
                          onClick={() => revertItem(item.id)}
                        >
                          <Undo2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {editable && (
                        <Button
                          variant="ghost" size="icon"
                          className="h-7 w-7 text-slate-300 hover:text-red-500 hover:bg-red-50"
                          onClick={() => eliminarItem(item.id, item.articulos?.descripcion || "artículo")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )
          })()}

          {/* Totales */}
          {items.length > 0 && (
            <div className="border-t border-slate-200 bg-slate-800 text-white px-5 py-4">
              <div className="flex justify-between items-center">
                <div className="text-white/60 text-sm">
                  {items.length} artículo{items.length !== 1 ? "s" : ""}
                  {hasUnsaved && <span className="ml-2 text-amber-400 text-xs font-semibold">· cambios sin guardar</span>}
                </div>
                <div className="text-right">
                  {etiquetaTotal !== "Total del pedido" && (
                    <p className="text-white/50 text-xs">Total del pedido {moneda(liveTotal)}</p>
                  )}
                  <p className="text-white/50 text-xs">{etiquetaTotal}</p>
                  <p className="text-2xl font-bold">
                    {moneda(totalMostrado)}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

      </main>
    </div>
  )
}
