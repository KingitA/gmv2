import { createAdminClient } from "@/lib/supabase/admin"
import { NextResponse } from "next/server"
import { nowArgentina, todayArgentina } from "@/lib/utils"
import { requirePermiso } from "@/lib/auth"
import { aplicarAnticipoAFactura } from "@/lib/cobranzas/aplicar-anticipo"
import {
  calcularPrecioFinal,
  articuloToDatosArticulo,
  type DatosLista,
  type MetodoFacturacion,
  type DescuentoTipado,
} from "@/lib/pricing/calculator"
import { generarBonificacionContado } from "@/lib/comprobantes/generar-bonificacion"
import { vincularKardexAComprobante, distribuirPercepcionesKardex } from "@/lib/kardex/insertar-kardex"
import { sincronizarKardexPedido } from "@/lib/kardex/sincronizar-pedido"
import { cantidadAFacturar } from "@/lib/pedidos/cantidad-a-facturar"
import { determinarTipoFactura, mensajeErrorCondicionIva } from "@/lib/comprobantes/tipo-comprobante"
import { generarYSubirPDF, buildPDFData, generarQRBase64, buildQRUrl, buildSnapshot } from "@/lib/pdf/generar"
import { REQUIERE_CAE, TIPO_CBTE_ARCA, DOC_TIPO, CONCEPTO, IVA_ID, TRIBUTO_ID, condicionIvaReceptorId, type AmbienteARCA } from "@/lib/arca/tipos"
import { calcularPercepciones } from "@/lib/comprobantes/calcular-percepciones"
import { resolverAlicuotaIIBB } from "@/lib/comprobantes/percepcion-iibb"
import { registrarCAEObtenido, marcarComprobanteCreado, marcarHuerfano, mensajeHuerfano } from "@/lib/arca/registro-cae"
import { obtenerTAConCache } from "@/lib/arca/cache"
import { ultimoAutorizado, solicitarCAE } from "@/lib/arca/wsfev1"
import { generarRemitosParaPedido, type ResultadoRemitos } from "@/lib/remitos/generar-remito"
import { postearLibroConAviso } from "@/lib/cuenta-corriente/postear-libro"
import { recalcularBonificadosPedido, cuposMercaderiaPedido, etiquetasCupos } from "@/lib/pedidos/mercaderia-bonificada"
import { leerCondicionesCliente } from "@/lib/pedidos/condiciones-pedido"
import { limpiarCentinela, resolverListaSegmentoDefinido, type ClienteListas, type OverridesListaPedido } from "@/lib/pricing/resolver"
import { detectarSegmento as segmentoDePrecio } from "@/lib/pricing/segmento"
import { estadoAlFacturar } from "@/lib/pedidos/estados"
import { esCargadoEnDeposito } from "@/lib/pedidos/origen-deposito"
import { pagoDelComprobante } from "@/lib/comprobantes/condicion-pago-comprobante"
import { aplicarPagosDelPedidoRefacturado } from "@/lib/pedidos/refacturar"
import { aplicarDevueltoAlDetalle } from "@/lib/pedidos/ajuste-devoluciones-refacturado"
import { cuitDigitos, cuitValido, normalizarCuit } from "@/lib/formato"
import { reservarNumero, tomarTurnoFiscal, formatoNumeroComprobante, type TurnoFiscal } from "@/lib/comprobantes/numeracion"

type CondicionSegmento = {
  lista_precio_id: string | null
  metodo_facturacion: string | null
  dto_general_pct: number | null
  dto_viajante_pct: number | null
  dto_mercaderia_pct: number | null
}
type CondicionProveedor = CondicionSegmento & { proveedor_id: string }
type CondicionMarca = CondicionSegmento & { marca_id: string }
const CONDICION_PROVEEDOR_COLS =
  "proveedor_id, lista_precio_id, metodo_facturacion, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct"
const CONDICION_MARCA_COLS =
  "marca_id, lista_precio_id, metodo_facturacion, dto_general_pct, dto_viajante_pct, dto_mercaderia_pct"

// Puede esperar turno fiscal detrás de otras máquinas (P2-22)
export const maxDuration = 120

// P2-22: candado por pedido. Dos "Generar" del mismo pedido a la vez (dos
// máquinas, doble clic) pasaban los dos el control de "ya facturado" y emitían
// dos veces: el segundo ahora se frena. Vence solo si una emisión se cuelga.
const CANDADO_FACTURAR_VENCE_MS = 5 * 60 * 1000

async function tomarCandadoFacturacion(supabase: any, pedidoId: string): Promise<boolean | null> {
  const vencido = new Date(Date.now() - CANDADO_FACTURAR_VENCE_MS).toISOString()
  const { data, error } = await supabase
    .from("pedidos")
    .update({ facturando_at: new Date().toISOString() })
    .eq("id", pedidoId)
    .or(`facturando_at.is.null,facturando_at.lt.${vencido}`)
    .select("id")
  if (error) {
    // Sin la migración 20261029 todavía: sigue sin candado (como antes)
    if (/facturando_at/.test(error.message)) return null
    throw new Error(`candado de facturación: ${error.message}`)
  }
  return !!data?.length
}

export async function POST(request: Request) {
  const auth = await requirePermiso("emitir_comprobantes")
  if (auth.error) return auth.error

  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Pedido inválido" }, { status: 400 })
  }
  if (!body?.pedido_id || typeof body.pedido_id !== "string") {
    return NextResponse.json({ error: "Falta el pedido a facturar" }, { status: 400 })
  }

  const supabase = createAdminClient()
  let candado: boolean | null
  try {
    candado = await tomarCandadoFacturacion(supabase, body.pedido_id)
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
  if (candado === false) {
    return NextResponse.json({
      error: "Este pedido ya se está facturando (otra máquina, otra pestaña o doble clic). Esperá que termine y actualizá la pantalla.",
      error_code: "FACTURACION_EN_CURSO",
    }, { status: 409 })
  }
  try {
    return await generarPedido(body, auth)
  } finally {
    if (candado) {
      const { error } = await supabase.from("pedidos").update({ facturando_at: null }).eq("id", body.pedido_id)
      if (error) console.error("[generar] no se pudo soltar el candado de facturación:", error.message)
    }
  }
}

async function generarPedido(body: any, auth: { user: { id: string } }) {
  try {
    const supabase = createAdminClient()
    const { pedido_id, pago_contado } = body

    // ─── 1. Obtener pedido con cliente y detalles ───
    // Prices are already stored in pedidos_detalle (calculated when the order was created).
    // precio_final = precio al cliente con IVA incluido (siempre)
    // precio_base  = precio neto antes de IVA
    const cargarPedido = () => supabase
      .from("pedidos")
      .select(`
        *,
        cliente:clientes!pedidos_cliente_id_fkey(
          id, nombre_razon_social, condicion_iva, metodo_facturacion, metodo_limpieza, metodo_perf0, metodo_perf_plus,
          cuit, direccion, exento_iva, exento_iibb, provincia, percepcion_iibb, vendedor_id
        ),
        detalle:pedidos_detalle(
          id, articulo_id, cantidad, cantidad_preparada, precio_final, precio_base, es_bonificado, estado_item, metodo_facturacion_item,
          precio_lista, descuento_propio_pct, bonif_general_pct, bonif_viajante_pct, contado, bonif_merc_origen,
          articulo:articulos!pedidos_detalle_articulo_id_fkey(
            id, descripcion, sku, iva_ventas, categoria, iva_compras, marca_id, proveedor_id, segmento_precio
          )
        )
      `)
      .eq("id", pedido_id)
      .single()
    let { data: pedido, error: pedidoError } = await cargarPedido()

    if (pedidoError || !pedido) {
      return NextResponse.json({ error: "Pedido no encontrado" }, { status: 404 })
    }

    // ─── Guard: el vendedor todavía lo está cargando (Juan 15/12/2026) ───
    if (pedido.estado === "en_venta") {
      return NextResponse.json({
        error: "El vendedor todavía está cargando este pedido: se puede facturar cuando lo confirme.",
        error_code: "PEDIDO_EN_VENTA",
      }, { status: 409 })
    }

    // ─── Guard: el pedido ya tiene comprobantes vigentes → no regenerar ───
    // Evita la doble emisión por doble click / UI desactualizada. Para volver
    // a generar hay que anular los comprobantes existentes primero.
    // Solo cuentan los DÉBITOS vivos: la NC/REV espejo de una anulación lleva el
    // pedido_id y queda viva (es el crédito del cliente); con ella el pedido
    // anulado para refacturar (#19/#20) no se podía volver a generar nunca.
    // Tampoco frenan las NC/REV de devoluciones.
    const { data: yaEmitidos } = await supabase
      .from("comprobantes_venta")
      .select("id, tipo_comprobante, numero_comprobante")
      .eq("pedido_id", pedido_id)
      .in("tipo_comprobante", ["FA", "FB", "FC", "PRES", "ND", "NDA", "NDB", "NDC"])
      .is("anulado_en", null)
    if (yaEmitidos?.length) {
      return NextResponse.json(
        {
          error: `El pedido ya tiene comprobantes emitidos: ${yaEmitidos
            .map((c: any) => `${c.tipo_comprobante} ${c.numero_comprobante}`)
            .join(", ")}. Para regenerar, primero anulá los existentes.`,
          error_code: "PEDIDO_YA_FACTURADO",
          comprobantes: yaEmitidos,
        },
        { status: 409 },
      )
    }

    // ─── Validaciones del cliente antes de continuar ───
    // El CUIT se exige más abajo, SOLO si algún comprobante del pedido es fiscal (pide
    // CAE). Un cliente sin CUIT (vacío / 00-00000000-0) opera con presupuesto y reversa.

    // ─── Mercadería bonificada: unidades definitivas y cupos sin definir ───
    // Regla del dueño (06/10/2026): antes de facturar SÍ O SÍ tiene que estar
    // definido qué mercadería se bonifica. Un cupo con % y sin artículos elegidos
    // bloquea la facturación (salvo que se cambie la condición del pedido).
    await recalcularBonificadosPedido(supabase, pedido_id)
    {
      const { pendientes } = await cuposMercaderiaPedido(supabase, pedido_id)
      if (pendientes.length) {
        const etiquetas = await etiquetasCupos(supabase, pendientes)
        return NextResponse.json({
          error: `Falta definir la mercadería bonificada de: ${pendientes.map((o) => etiquetas[o]).join(", ")}. Elegí los artículos a regalar en el pedido (o sacá la bonificación de mercadería del pedido) antes de facturar.`,
          error_code: "MERCADERIA_BONIFICADA_PENDIENTE",
          cupos_pendientes: pendientes.map((o) => ({ origen: o, nombre: etiquetas[o] })),
        }, { status: 422 })
      }
    }
    ;({ data: pedido, error: pedidoError } = await cargarPedido())
    if (pedidoError || !pedido) {
      return NextResponse.json({ error: "Pedido no encontrado" }, { status: 404 })
    }

    // Condiciones CONGELADAS del pedido (ficha al tomarlo): pedidos nuevos ya no
    // dependen de la ficha actual del cliente. Pedidos viejos: ficha actual.
    const fichaPedido = leerCondicionesCliente((pedido as any).condiciones_cliente)

    // ─── 2. Determinar método de facturación ───
    const metodoRaw = pedido.metodo_facturacion_pedido || (fichaPedido ? fichaPedido.cliente.metodo_facturacion : pedido.cliente.metodo_facturacion) || "Final"
    const metodoFacturacion: MetodoFacturacion =
      metodoRaw === "Factura (21% IVA)" || metodoRaw === "Factura" ? "Factura" :
      metodoRaw === "Presupuesto" ? "Presupuesto" : "Final"

    // ─── Condiciones por proveedor (Feature 1): override del pedido > ficha del cliente ───
    // El proveedor sólo identifica QUÉ mercadería recibe estas condiciones. Su mercadería
    // se factura SIEMPRE en comprobante aparte y con la lista/método/descuentos del proveedor.
    const condProvMap = new Map<string, CondicionProveedor>()
    {
      const { data: cliCond } = fichaPedido ? { data: [] } : await supabase
        .from("cliente_proveedor_condicion")
        .select(CONDICION_PROVEEDOR_COLS)
        .eq("cliente_id", pedido.cliente.id)
      for (const r of cliCond || []) condProvMap.set(r.proveedor_id, r as CondicionProveedor)
      const { data: pedCond } = await supabase
        .from("pedido_proveedor_condicion")
        .select(CONDICION_PROVEEDOR_COLS)
        .eq("pedido_id", pedido_id)
      for (const r of pedCond || []) condProvMap.set(r.proveedor_id, r as CondicionProveedor)
    }
    // Condiciones por MARCA (ganan sobre proveedor): override del pedido > ficha del cliente
    const condMarcaMap = new Map<string, CondicionMarca>()
    {
      const { data: cliCond } = fichaPedido ? { data: [] } : await supabase
        .from("cliente_marca_condicion")
        .select(CONDICION_MARCA_COLS)
        .eq("cliente_id", pedido.cliente.id)
      for (const r of cliCond || []) condMarcaMap.set(r.marca_id, r as CondicionMarca)
      const { data: pedCond } = await supabase
        .from("pedido_marca_condicion")
        .select(CONDICION_MARCA_COLS)
        .eq("pedido_id", pedido_id)
      for (const r of pedCond || []) condMarcaMap.set(r.marca_id, r as CondicionMarca)
    }
    // Resuelve la condición de segmento de un ítem/artículo: MARCA gana sobre PROVEEDOR.
    const segCondDe = (marcaId: string | null, proveedorId: string | null): { cond: CondicionSegmento | null; segKey: string } => {
      const m = marcaId ? condMarcaMap.get(marcaId) : null
      if (m) return { cond: m, segKey: `marca:${marcaId}` }
      const p = proveedorId ? condProvMap.get(proveedorId) : null
      if (p) return { cond: p, segKey: `prov:${proveedorId}` }
      return { cond: null, segKey: "" }
    }
    const metodoDesdeRaw = (raw: string | null | undefined): MetodoFacturacion =>
      raw === "Factura (21% IVA)" || raw === "Factura" ? "Factura" :
      raw === "Presupuesto" ? "Presupuesto" : "Final"

    // ─── 3. Build items using stored prices ───
    // precio_final = lo que el cliente paga (IVA incluido en presupuesto, neto en factura)
    // Para factura A: discriminamos IVA retrocalculando desde el precio almacenado.
    type ItemCalculado = {
      detalle_id: string
      articulo_id: string
      descripcion: string
      sku: string
      cantidad: number
      precioUnitario: number    // precio en la línea del comprobante
      precioAntesIva: number    // neto (= precioUnitario para factura)
      precioBase: number        // precio neto real antes de IVA (det.precio_base)
      precioFinal: number       // precio con IVA al cliente (det.precio_final)
      ivaUnitario: number       // IVA por unidad
      ivaIncluido: boolean
      subtotalNeto: number
      subtotalIva: number
      subtotalFinal: number
      descNegroAplicado: boolean
      vaEnComprobante: "factura" | "presupuesto"
      segmento: string
      esBonificado: boolean
      // Desglose por línea (para el detalle del comprobante + PDF)
      precioListaDisplay: number    // P.Lista bruto pre-cascada
      descuentoPropioPct: number
      bonifGeneralPct: number
      bonifViajantePct: number
      marcaId: string | null
      proveedorId: string | null
      ivaCompras: string | null
      ivaVentas: string | null
      /** el renglón sale con 10% por pago contado (NC/REV aparte al facturar) */
      contado: boolean
      /** cupo de mercadería bonificada del renglón regalado */
      origenMerc: string | null
    }

    const IVA_RATE = 0.21

    // P2-43 (Juan 31/10): pedido refacturado → lo devuelto contra sus comprobantes
    // anulados (aplicado al anular: su REV quedó sin efecto) NO se vuelve a facturar
    await aplicarDevueltoAlDetalle(supabase as any, pedido_id, pedido.detalle, cantidadAFacturar)

    // ─── Sin método de facturación no se factura (Juan 13/11/2026: "No hay valor = vacío") ───
    // Antes un pedido sin método (ni en el pedido ni en la ficha con la que se tomó) se
    // facturaba como "Final" sin avisar. El método guardado en el renglón no cuenta acá:
    // los pedidos viejos lo tienen en "Final" justamente por ese supuesto.
    {
      const fichaMetodos = (fichaPedido ? fichaPedido.cliente : pedido.cliente) as ClienteListas
      const sinMetodo: string[] = []
      for (const det of pedido.detalle as any[]) {
        const art = det.articulo
        if (!art || cantidadAFacturar(det) <= 0) continue
        const condItem = segCondDe(art.marca_id ?? null, art.proveedor_id ?? null).cond
        const definido = limpiarCentinela(condItem?.metodo_facturacion) ||
          resolverListaSegmentoDefinido(segmentoDePrecio(art), pedido as OverridesListaPedido, fichaMetodos || {}).metodoRaw
        if (!definido) sinMetodo.push(art.descripcion || art.sku || "artículo")
      }
      if (sinMetodo.length) {
        return NextResponse.json({
          error: `El pedido no tiene método de facturación${sinMetodo.length < pedido.detalle.length ? ` para: ${sinMetodo.slice(0, 5).join(", ")}${sinMetodo.length > 5 ? "…" : ""}` : ""}. Elegilo en el pedido (Editar → Facturación) o completá la ficha del cliente y repreciá antes de facturar.`,
          error_code: "PEDIDO_SIN_METODO",
        }, { status: 422 })
      }
    }

    const itemsCalculados: ItemCalculado[] = []
    for (const det of pedido.detalle) {
      const art = det.articulo
      if (!art) continue
      // Se factura lo que sale del depósito: faltante no va, parcial va por lo preparado
      const cantidad = cantidadAFacturar(det)
      if (cantidad <= 0) continue

      // El método del ítem se decidió al CREAR el pedido (resolverListaSegmento: incluye
      // la condición por segmento y por proveedor) y quedó en metodo_facturacion_item.
      // Se usa ese; si falta (ítems viejos/agregados aparte), se cae al del pedido.
      const condItem = segCondDe((art as any).marca_id ?? null, (art as any).proveedor_id ?? null).cond
      const metodoRawItem = det.metodo_facturacion_item || condItem?.metodo_facturacion || metodoRaw
      const metodoItem: MetodoFacturacion = metodoDesdeRaw(metodoRawItem)
      const esPresupuesto = art.iva_ventas === "presupuesto" || metodoItem === "Presupuesto"
      const vaEnComprobante: "factura" | "presupuesto" =
        metodoItem === "Presupuesto" ? "presupuesto" :
        metodoItem === "Factura"     ? "factura"     :
        esPresupuesto ? "presupuesto" : "factura"

      // precio_final = precio final al cliente (IVA siempre incluido)
      // precio_base  = precio neto antes de IVA (YA con oferta+general+viajante aplicados)
      const esBonificado = det.es_bonificado === true
      const precioAlCliente = det.precio_final || 0
      const precioNeto = det.precio_base > 0
        ? det.precio_base
        : round2(precioAlCliente / (1 + IVA_RATE))

      let precioUnitario: number
      let ivaUnitario: number
      let ivaIncluido: boolean

      if (esBonificado) {
        // Mercadería bonificada: línea a $0 (P.Lista real, 100% Of.). No suma a la boleta.
        precioUnitario = 0
        ivaUnitario    = 0
        ivaIncluido    = vaEnComprobante !== "factura"
      } else if (vaEnComprobante === "factura") {
        // Factura: la línea muestra el neto, el IVA se discrimina al pie
        // precio_final = $100 (con IVA) → línea = $82.64, IVA = $17.36
        precioUnitario = precioNeto
        ivaUnitario    = round2(precioAlCliente - precioNeto)
        ivaIncluido    = false
      } else {
        // Presupuesto/Reversa: precio final con IVA incluido, sin discriminar.
        // Para perfumería se usa precio_base porque precio_final puede estar mal guardado
        // en pedidos anteriores al fix del coeficiente IVA (iva_compras no afecta perfumería).
        const esPerf = art.segmento_precio === "perfumeria"
        precioUnitario = esPerf ? precioNeto : precioAlCliente
        ivaUnitario    = 0
        ivaIncluido    = true
      }

      const subtotalNeto  = round2(precioUnitario * cantidad)
      const subtotalIva   = round2(ivaUnitario * cantidad)
      const subtotalFinal = round2(subtotalNeto + subtotalIva)

      const segmento = detectarSegmento(art)
      const precioBase = det.precio_base > 0 ? det.precio_base : round2(precioAlCliente / (1 + IVA_RATE))
      // P.Lista bruto a mostrar: el guardado en pedidos_detalle, o el neto si no hay.
      const precioListaDisplay = (det.precio_lista && det.precio_lista > 0)
        ? det.precio_lista
        : (vaEnComprobante === "factura" ? precioBase : precioAlCliente)
      itemsCalculados.push({
        detalle_id: det.id,
        articulo_id: det.articulo_id,
        descripcion: art.descripcion || "",
        sku: art.sku || "",
        cantidad,
        precioUnitario,
        precioAntesIva: precioUnitario,
        precioBase,
        precioFinal: precioAlCliente,
        ivaUnitario,
        ivaIncluido,
        subtotalNeto,
        subtotalIva,
        subtotalFinal,
        descNegroAplicado: false,
        vaEnComprobante,
        segmento,
        esBonificado,
        precioListaDisplay,
        descuentoPropioPct: Number(det.descuento_propio_pct ?? 0),
        bonifGeneralPct: Number(det.bonif_general_pct ?? 0),
        bonifViajantePct: Number(det.bonif_viajante_pct ?? 0),
        marcaId: (art as any).marca_id ?? null,
        proveedorId: (art as any).proveedor_id ?? null,
        ivaCompras: art.iva_compras ?? null,
        ivaVentas: art.iva_ventas ?? null,
        contado: !esBonificado && (det as any).contado === true,
        origenMerc: (det as any).bonif_merc_origen ?? null,
      })
    }

    // ─── Agrupar items por (vaEnComprobante, perfil de descuento, contado, segmento) ───
    // El perfil de descuento sale de los % GUARDADOS en cada renglón (los que se
    // aplicaron al tomar el pedido), nunca de la ficha actual del cliente.
    // Cada segmento (marca o proveedor con condición) → su propio comprobante aparte.
    // Contado aparte: la NC/REV del 10% se emite por comprobante entero.
    // La mercadería bonificada NO se agrupa: va al comprobante de SU cupo (ver abajo).
    const keyDeItem = (item: typeof itemsCalculados[number]) => {
      const { cond, segKey } = segCondDe(item.marcaId, item.proveedorId)
      const bonifProfile = `g:${item.bonifGeneralPct}|v:${item.bonifViajantePct}`
      return { key: `${item.vaEnComprobante}__${bonifProfile}__${item.contado ? "contado" : "cc"}__${segKey}`, esSegmento: !!cond, segKey }
    }

    const grupos = new Map<string, typeof itemsCalculados>()
    const itemsBonificados: typeof itemsCalculados = []
    for (const item of itemsCalculados) {
      const { key, esSegmento } = keyDeItem(item)
      if (item.esBonificado) {
        // Pedido viejo (sin cupo): la de un SEGMENTO va a su comprobante; la de nivel pedido se reparte.
        if (!item.origenMerc && esSegmento) {
          if (!grupos.has(key)) grupos.set(key, [])
          grupos.get(key)!.push(item)
        } else {
          itemsBonificados.push(item)
        }
        continue
      }
      if (!grupos.has(key)) grupos.set(key, [])
      grupos.get(key)!.push(item)
    }

    // Mercadería bonificada → comprobante de su cupo:
    //  - "prov:<id>" / "marca:<id>": el comprobante aparte de ese proveedor/marca.
    //  - "seg:<segmento>": repartida entre los comprobantes normales de ese segmento.
    //  - "todo" (o pedido viejo): repartida entre los comprobantes normales.
    // El reparto es proporcional al neto de cada comprobante; va como ÚLTIMO ítem.
    if (itemsBonificados.length > 0) {
      const grupoEsProv = (items: typeof itemsCalculados) =>
        !!(items[0] && segCondDe(items[0].marcaId, items[0].proveedorId).cond)
      const netoGrupo = (items: typeof itemsCalculados) => round2(items.reduce((s, i) => s + i.subtotalNeto, 0))
      const todos = [...grupos.values()]
      const normales = todos.filter(g => !grupoEsProv(g))
      const repartir = (bonif: typeof itemsCalculados[number], destino: Array<typeof itemsCalculados>) => {
        const netos = destino.map(netoGrupo)
        const netoTotal = round2(netos.reduce((s, n) => s + n, 0))
        if (destino.length === 0) return false
        if (netoTotal <= 0) { destino[0].push(bonif); return true }
        const Q = Math.abs(bonif.cantidad)
        let asignado = 0
        for (let i = 0; i < destino.length; i++) {
          const esUltimo = i === destino.length - 1
          const qtyG = esUltimo ? (Q - asignado) : Math.round(Q * netos[i] / netoTotal)
          asignado += qtyG
          if (qtyG > 0) destino[i].push({ ...bonif, cantidad: qtyG })
        }
        return true
      }
      for (const bonif of itemsBonificados) {
        const o = bonif.origenMerc || ""
        let destino: Array<typeof itemsCalculados> = normales
        if (o.startsWith("prov:") || o.startsWith("marca:")) {
          const delCupo = todos.filter(g => g[0] && keyDeItem(g[0]).segKey === o)
          if (delCupo.length) destino = delCupo
        } else if (o.startsWith("seg:")) {
          const delSeg = normales.filter(g => g.some(i => !i.esBonificado && i.segmento === o.slice(4)))
          if (delSeg.length) destino = delSeg
        }
        if (!repartir(bonif, destino) && todos.length > 0) {
          // Sin comprobantes del cupo (todo especial, etc.): va al primero como último ítem.
          todos[0].push(bonif)
        }
      }
    }

    const tipoFactura = determinarTipoFactura(pedido.cliente.condicion_iva)
    if (!tipoFactura) {
      return NextResponse.json({
        error: mensajeErrorCondicionIva(pedido.cliente.nombre_razon_social),
        error_code: "CLIENTE_SIN_CONDICION_IVA",
        cliente_id: pedido.cliente.id,
        cliente_nombre: pedido.cliente.nombre_razon_social,
      }, { status: 422 })
    }

    // ─── Configuración ARCA ───
    // Se lee una vez y se reutiliza para todos los comprobantes del pedido.
    const { data: empresaConfig } = await supabase
      .from('configuracion_empresa')
      .select('cuit, arca_ambiente, arca_punto_venta')
      .single()

    let arcaParams: ArcaParams | null = null
    const certDisponible = !!(process.env.ARCA_CERTIFICADO && process.env.ARCA_CLAVE_PRIVADA)

    // Determinar qué tipos de comprobante se van a generar realmente.
    // PRES y REV son documentos internos — NUNCA deben contactar ARCA.
    // Solo buscamos el TA si al menos un grupo genera FA o FB.
    const tiposReales = [...grupos.keys()].map(key => {
      const vaEnComp = key.split("__")[0]
      return vaEnComp === "factura" ? tipoFactura : "PRES"
    })
    const algunGrupoNecesitaCAE = tiposReales.some(t => t !== null && REQUIERE_CAE.has(t))

    // Bloqueo duro: si hay que pedir CAE y falta el certificado o la config,
    // se aborta TODO. Jamás degradar a comprobante sin CAE / PV interno.
    if (algunGrupoNecesitaCAE && (!certDisponible || !empresaConfig)) {
      return NextResponse.json(
        {
          error: !certDisponible
            ? 'Certificado ARCA no configurado (ARCA_CERTIFICADO / ARCA_CLAVE_PRIVADA). No se puede emitir comprobantes fiscales — avisá al administrador.'
            : 'configuracion_empresa no encontrada. No se puede emitir comprobantes fiscales.',
          error_code: 'ARCA_NO_CONFIGURADO',
        },
        { status: 500 },
      )
    }

    // CUIT del cliente: obligatorio solo para comprobantes fiscales (los que piden CAE).
    // Se valida (dígito verificador) ANTES de hablar con ARCA.
    if (algunGrupoNecesitaCAE && !normalizarCuit(pedido.cliente.cuit)) {
      return NextResponse.json({
        error: `El cliente "${pedido.cliente.nombre_razon_social}" no tiene CUIT: solo se le pueden emitir presupuestos y reversas. Para facturarle, cargá el CUIT en la ficha.`,
        error_code: "CLIENTE_SIN_CUIT",
        cliente_id: pedido.cliente.id,
        cliente_nombre: pedido.cliente.nombre_razon_social,
      }, { status: 422 })
    }
    if (algunGrupoNecesitaCAE && !cuitValido(pedido.cliente.cuit)) {
      return NextResponse.json({
        error: `El CUIT del cliente "${pedido.cliente.nombre_razon_social}" no es válido (${pedido.cliente.cuit}): corregilo en la ficha del cliente.`,
        error_code: "CLIENTE_CUIT_INVALIDO",
        cliente_id: pedido.cliente.id,
        cliente_nombre: pedido.cliente.nombre_razon_social,
      }, { status: 422 })
    }

    if (certDisponible && empresaConfig && algunGrupoNecesitaCAE) {
      // Única fuente del PV fiscal: configuracion_empresa. Sin default — si falta, error explícito.
      if (!empresaConfig.arca_punto_venta) {
        return NextResponse.json(
          { error: 'configuracion_empresa.arca_punto_venta no está configurado. No se puede emitir comprobantes fiscales.' },
          { status: 500 },
        )
      }
      const ambiente = (empresaConfig.arca_ambiente ?? 'produccion') as AmbienteARCA
      const ta = await obtenerTAConCache(supabase, ambiente)
      arcaParams = {
        ambiente,
        puntoVenta: String(empresaConfig.arca_punto_venta).padStart(4, '0'),
        token:       ta.token,
        sign:        ta.sign,
        cuitEmpresa: cuitDigitos(empresaConfig.cuit),
      }
    }

    const comprobantesGenerados: Array<any & { _segmento?: string }> = []

    // ─── 5. Generar un comprobante por grupo ───
    // Los descuentos general/viajante YA vienen aplicados en el neto por línea
    // (pedidos_detalle), y la mercadería bonificada se emite como línea a $0.
    // No hay más líneas negativas de descuento al pie del comprobante.
    for (const [key, grupoItems] of grupos) {
      const vaEnComp = key.split("__")[0] as "factura" | "presupuesto"
      const tipo = vaEnComp === "factura" ? tipoFactura : "PRES"
      const segmentoGrupo = grupoItems[0].segmento

      const resultado = await generarComprobante(
        supabase, pedido, grupoItems, tipo, auth.user.id, arcaParams,
      )
      comprobantesGenerados.push({ ...resultado, _segmento: segmentoGrupo, _items: grupoItems })
    }

    // ── Kardex: alinear con los renglones y recién ahí vincular ─────────────
    // Antes había dos caminos: si ya había líneas (createPedido) solo se
    // vinculaban —con los precios de cuando se cargó el pedido: sin el dto
    // viajante aplicado después, con artículos ya quitados—; si no había, se
    // creaban sin desglose de descuentos. Ahora hay UN camino: el sincronizador
    // deja el kardex igual a los renglones que se acaban de facturar (crea lo
    // que falta, corrige lo que cambió, quita lo que ya no está) y después cada
    // comprobante se vincula SOLO con las líneas de sus artículos.
    try {
      await sincronizarKardexPedido(supabase, pedido_id, { operadorId: auth.user.id })
    } catch (e: any) {
      console.error("[generar] kardex desalineado antes de vincular:", e?.message || e)
    }
    for (const comp of comprobantesGenerados) {
      if (!comp.id) continue
      const esP = comp.tipo_comprobante === 'PRES'
      await vincularKardexAComprobante(
        supabase, pedido_id, comp.id, comp.tipo_comprobante,
        comp.numero, esP ? 'Presupuesto' : 'Factura', esP ? 'NEGRO' : 'BLANCO',
        auth.user.id,
        (comp._items as ItemCalculado[]).map((i) => i.articulo_id).filter(Boolean),
      )
    }

    // ── Distribuir percepciones IVA/IIBB del comprobante entre ítems del kardex
    const percIva = comprobantesGenerados.reduce((s: number, c: any) => s + (c.percepcion_iva ?? 0), 0)
    const percIibb = comprobantesGenerados.reduce((s: number, c: any) => s + (c.percepcion_iibb ?? 0), 0)
    if (percIva > 0 || percIibb > 0) {
      await distribuirPercepcionesKardex(supabase, pedido_id, percIva, percIibb)
    }

    // ── Vincular comisiones a SU comprobante (por artículo) ──────────────────
    // Antes: todas al primero — mismo bug que el vínculo de kardex.
    for (const comp of comprobantesGenerados) {
      if (!comp.id) continue
      const artIds = (comp._items as ItemCalculado[]).map((i) => i.articulo_id).filter(Boolean)
      if (!artIds.length) continue
      await supabase
        .from("comisiones")
        .update({ comprobante_venta_id: comp.id })
        .eq("pedido_id", pedido_id)
        .is("comprobante_venta_id", null)
        .in("articulo_id", artIds)
    }

    // ─── 6. Total del pedido (informativo) ───
    // La comisión del viajante ya se calculó con la fórmula única al crear el pedido
    // (base = neto final, tasa = comisión% − viajante%, una sola vez). No se reduce de nuevo.
    const totalPedido = itemsCalculados.reduce((sum, i) => sum + i.subtotalFinal, 0)

    // ─── 7. Generar bonificación pago contado si corresponde ───
    // Aplica si se pidió en la facturación (pago_contado) O si el pedido fue
    // anticipado con 10% contado (pago_contado_10): en ese caso la NC se imputa
    // al pago anticipo (anticipo_pago_id) para netear el saldo a favor.
    // Pedido marcado DE CONTADO (ficha, segmento, proveedor/marca o "solo este
    // pedido"): la NC/REV del 10% sale ahora, junto con la factura, por los
    // comprobantes de esa mercadería (completa, nunca parcial). La factura no
    // muestra el descuento: si el cliente no paga de contado, se anula la NC/REV.
    // Un comprobante tiene UNA sola NC de contado viva (filtrarYaBonificados).
    let bonificacion = null
    let bonificacionError: string | null = null
    const contadoPorAnticipo = !!(pedido as any).pago_contado_10
    const idsContado = comprobantesGenerados
      .filter((c: any) => c.id && (c._items as ItemCalculado[]).some((i) => i.contado))
      .map((c: any) => c.id)
    const idsBonificar = (pago_contado || contadoPorAnticipo)
      ? comprobantesGenerados.map((c: any) => c.id).filter(Boolean)
      : idsContado
    if (idsBonificar.length > 0) {
      try {
        bonificacion = await generarBonificacionContado(supabase, {
          cliente_id: pedido.cliente.id,
          comprobante_ids: idsBonificar,
          pago_id: contadoPorAnticipo ? (pedido as any).anticipo_pago_id : undefined,
        })
      } catch (bonifErr: any) {
        // Los comprobantes ya tienen CAE: la facturación no se revierte. La NC/REV
        // del contado se puede emitir después desde el cobro (10% contado).
        console.error("[generar] NC/REV del 10% contado:", bonifErr?.message)
        bonificacionError = bonifErr?.message || "No se pudo emitir la NC/REV del 10% contado"
      }
      // Limpiar el flag para no regenerar la NC si se reintenta la facturación
      if (contadoPorAnticipo) {
        await supabase.from("pedidos").update({ pago_contado_10: false }).eq("id", pedido_id)
      }
    }

    // ─── 7b. Anticipo del pedido → a SUS comprobantes (regla del dueño 16/10) ───
    // Nunca a facturas viejas. Si el cobro todavía no se confirmó, la imputación
    // queda pendiente y se aplica al confirmarlo. No voltea la facturación.
    let anticipoAplicado = 0
    let anticipoError: string | null = null
    if ((pedido as any).anticipo_pago_id) {
      try {
        const r = await aplicarAnticipoAFactura(supabase, supabase, {
          pagoId: (pedido as any).anticipo_pago_id,
          comprobanteIds: comprobantesGenerados.map((c: any) => c.id).filter(Boolean),
          usuarioId: auth.user.id,
        })
        anticipoAplicado = r.aplicado
      } catch (antErr: any) {
        console.error("[generar] aplicar anticipo:", antErr?.message)
        anticipoError = antErr?.message || "No se pudo aplicar el anticipo a la factura"
      }
    }

    // ─── 8. Marcar el pedido como FACTURADO acá, en el servidor ───
    // Antes lo hacía la pantalla desde el navegador en un segundo paso; si ese paso
    // no llegaba (permisos, pestaña cerrada, red), el comprobante quedaba emitido
    // pero el pedido seguía "impreso" y editable. Con comprobante emitido, el pedido
    // queda bloqueado sí o sí (lib/pedidos/estados.ts).
    // Refacturado (#19/#20, regla del dueño 27/10): si el pedido ya estaba más
    // adelante (listo, en viaje, entregado) se queda donde estaba (estadoAlFacturar).
    // Cargado en depósito (05/11): la mercadería ya salió → directo a "entregado".
    let pagosRefacturado: Awaited<ReturnType<typeof aplicarPagosDelPedidoRefacturado>> | null = null
    if (comprobantesGenerados.length > 0) {
      const { error: estadoErr } = await supabase
        .from("pedidos").update({ estado: estadoAlFacturar((pedido as any).estado, { cargadoEnDeposito: esCargadoEnDeposito(pedido as any) }) }).eq("id", pedido_id)
      if (estadoErr) console.error("[generar] No se pudo marcar el pedido como facturado:", estadoErr)

      // Lo que el cliente había pagado contra los comprobantes anulados de ESTE
      // pedido pasa a los nuevos (respeta lo que eligió quien cobró). Lo que estaba
      // a cuenta sigue a cuenta. Best-effort: si falla, queda el aviso.
      const nuevosIds = comprobantesGenerados.map((c: any) => c.id).filter(Boolean)
      try {
        pagosRefacturado = await aplicarPagosDelPedidoRefacturado(
          supabase, pedido_id, nuevosIds, auth.user.id,
        )
      } catch (e: any) {
        pagosRefacturado = { aplicados: [], advertencias: [`No se pudo aplicar lo pagado del pedido anterior: ${e?.message || e}. Imputalo a mano desde la cuenta corriente.`] }
      }
    }

    // ─── 9. Generar PDFs y subirlos al bucket ───
    // Se hace en background — si falla no bloquea el comprobante ya emitido con CAE.
    const { data: empresaData } = await supabase.from('configuracion_empresa').select('*').single()
    const { data: marcasTbl } = await supabase.from('marcas').select('id, descripcion').eq('activo', true)
    const marcaDesc = new Map((marcasTbl ?? []).map((m: any) => [m.id, m.descripcion ?? '']))

    for (const comp of comprobantesGenerados) {
      if (!comp.id) continue
      try {
        const { data: compFull } = await supabase
          .from('comprobantes_venta')
          .select('*, clientes(*), pedidos(numero_pedido, condicion_entrega, observaciones, vendedores(nombre)), comprobantes_venta_detalle(*, articulos(descripcion, sku, descuento_propio, marca_id, rubro_id, categoria_id, subcategoria_id))')
          .eq('id', comp.id)
          .single()

        if (!compFull) continue

        // Generar QR ARCA (RG 4892/2020) — solo para comprobantes con CAE
        let qrDataUrl: string | undefined
        let qrUrl: string | undefined
        if (compFull.cae && compFull.clientes?.cuit && compFull.punto_venta) {
          try {
            const qrParams = {
              cuit:       empresaData?.cuit ?? '',
              ptoVta:     compFull.punto_venta,
              tipoCmp:    compFull.tipo_comprobante,
              nroCmp:     compFull.numero_comprobante,
              importe:    Math.abs(Number(compFull.total_factura ?? 0)),
              fecha:      compFull.fecha,
              tipoDocRec: 80,
              nroDocRec:  compFull.clientes.cuit,
              cae:        compFull.cae,
            }
            qrUrl     = buildQRUrl(qrParams)
            qrDataUrl = await generarQRBase64(qrParams)
          } catch (qrErr: any) {
            console.error('[QR] Error generando QR:', qrErr.message)
          }
        }

        const pdfData = buildPDFData({
          comprobante:    compFull,
          cliente:        compFull.clientes,
          empresa:        empresaData,
          detalle:        compFull.comprobantes_venta_detalle ?? [],
          pedido:         compFull.pedidos,
          // Los % salen de cada renglón (los aplicados al tomar el pedido), nunca
          // de la ficha actual del cliente.
          bonificaciones: [],
          marcaDesc,
          qrDataUrl,
        })

        const { pdfUrl, pdfPath, pdfHash } = await generarYSubirPDF(supabase, pdfData)
        const snapshot = buildSnapshot(pdfData)

        await supabase
          .from('comprobantes_venta')
          .update({
            pdf_url:              pdfUrl,
            pdf_path:             pdfPath,
            pdf_hash:             pdfHash,
            fecha_generacion_pdf: new Date().toISOString(),
            estado_pdf:           'generado',
            pdf_snapshot:         snapshot,
            qr_url:               qrUrl ?? null,
          })
          .eq('id', comp.id)
      } catch (pdfErr: any) {
        console.error('[Generar PDF] Error en comprobante', comp.id, pdfErr.message)
        // Marcar error — el comprobante ya tiene CAE, el PDF requiere intervención manual
        // (el builder de supabase no tiene .catch: un error acá no debe voltear la respuesta)
        const { error: marcaErr } = await supabase
          .from('comprobantes_venta')
          .update({ estado_pdf: 'error' })
          .eq('id', comp.id)
        if (marcaErr) console.error('[Generar PDF] No se pudo marcar estado_pdf=error:', marcaErr.message)
      }
    }

    // ─── 10. Remitos según condición de entrega ───
    // entregamos_nosotros → orig+dup · transporte → orig+dup+trip · mostrador → sin remito.
    // Nunca bloquea la facturación: los comprobantes ya tienen CAE. Si falla,
    // queda registrado en remitos.errores y se reintenta con POST /api/remitos/generar.
    let remitos: ResultadoRemitos = { generados: [], omitidos: [], errores: [] }
    try {
      remitos = await generarRemitosParaPedido(supabase, pedido_id, auth.user.id)
    } catch (remErr: any) {
      console.error('[Remitos] Error generando remitos del pedido', pedido_id, remErr.message)
      remitos.errores.push(remErr.message)
    }

    // Asientos de libro mayor que no entraron: advertencia visible, nunca silenciosa
    const advertenciasLibro = comprobantesGenerados
      .map((c: any) => c.cc_aviso)
      .filter(Boolean)

    return NextResponse.json({
      success: true,
      comprobantes: comprobantesGenerados,
      metodo_facturacion: metodoFacturacion,
      total_pedido: round2(totalPedido),
      bonificacion_contado: bonificacion,
      ...(bonificacionError ? { bonificacion_contado_error: bonificacionError } : {}),
      ...(anticipoAplicado ? { anticipo_aplicado: anticipoAplicado } : {}),
      ...(anticipoError ? { anticipo_error: anticipoError } : {}),
      remitos,
      ...(advertenciasLibro.length ? { advertencias_libro_mayor: advertenciasLibro } : {}),
      ...(pagosRefacturado?.aplicados.length ? { pagos_refacturado: pagosRefacturado.aplicados } : {}),
      ...(pagosRefacturado?.advertencias.length ? { pagos_refacturado_error: pagosRefacturado.advertencias.join(" ") } : {}),
    })
  } catch (error: any) {
    console.error("[Generar Comprobantes] Error:", error)
    return NextResponse.json({ error: error.message || "Error generando comprobantes" }, { status: 500 })
  }
}

// ─── Helpers ───────────────────────────────────────────

function detectarSegmento(art: { segmento_precio?: string | null; iva_ventas?: string | null }): string {
  if (art.segmento_precio === "perfumeria")
    return art.iva_ventas === "presupuesto" ? "perf0" : "perf_plus"
  return "limpieza_bazar"
}


function round2(n: number): number {
  return Math.round(n * 100) / 100
}

interface ArcaParams {
  ambiente:    AmbienteARCA
  puntoVenta:  string
  token:       string
  sign:        string
  cuitEmpresa: string
}

async function generarComprobante(
  supabase: any,
  pedido: any,
  items: Array<{
    articulo_id: string; descripcion: string; sku: string
    cantidad: number; precioUnitario: number; precioAntesIva: number
    ivaUnitario: number; ivaIncluido: boolean
    subtotalNeto: number; subtotalIva: number; subtotalFinal: number
    descNegroAplicado: boolean
    esBonificado?: boolean
    precioListaDisplay?: number
    descuentoPropioPct?: number
    bonifGeneralPct?: number
    bonifViajantePct?: number
  }>,
  tipoComprobante: string,
  creadoPor?: string,
  arca?: ArcaParams | null,
) {
  // Determinar punto de venta: fiscal (ARCA) o interno (PRES/REM/REV)
  const esFiscal   = REQUIERE_CAE.has(tipoComprobante)
  const puntoVenta = esFiscal && arca ? arca.puntoVenta : '0001'

  // ─── Numeración (P2-22: nunca dos comprobantes con el mismo número) ───
  // Fiscal: turno por tipo + PV mientras se pide el CAE; el número es el último
  // autorizado en ARCA + 1 (FECompUltimoAutorizado, ya con el turno tomado).
  // Interno (PRES/REV): número reservado en la base de una sola vez.
  let turno: TurnoFiscal | null = null
  let nuevoNumero: number
  if (esFiscal && arca) {
    const cbteTipo = TIPO_CBTE_ARCA[tipoComprobante]
    if (!cbteTipo) throw new Error(`Tipo de comprobante ${tipoComprobante} no tiene código ARCA definido.`)
    turno = await tomarTurnoFiscal(supabase, tipoComprobante, puntoVenta, () => ultimoAutorizado(
      arca.ambiente, arca.token, arca.sign, arca.cuitEmpresa,
      parseInt(puntoVenta, 10), cbteTipo,
    ))
    nuevoNumero = turno.numero
  } else {
    nuevoNumero = await reservarNumero(supabase, tipoComprobante, puntoVenta)
  }

  try {
    const numeroComprobante = formatoNumeroComprobante(puntoVenta, nuevoNumero)

    // ─── Calcular totales ───
    const esPresupuesto = tipoComprobante === 'PRES'
    let totalNeto = 0
    let totalIva  = 0

    for (const item of items) {
      if (esPresupuesto) {
        totalNeto += item.subtotalNeto
      } else {
        totalNeto += round2(item.precioAntesIva * item.cantidad)
        totalIva  += item.subtotalIva
      }
    }
    totalNeto = round2(totalNeto)
    totalIva  = round2(totalIva)
    // Los descuentos general/viajante ya vienen en el neto por línea; la mercadería
    // bonificada es una línea a $0. El neto declarado = Σ(líneas). No hay líneas negativas.

    // ─── Percepciones (IVA 3% RG 5329/2023 + IIBB según padrón provincial) ───
    // Se calculan sobre el neto YA descontado (incluido el mínimo de $3.000)
    // La alícuota IIBB se resuelve: override manual → padrón vigente → alícuota general
    const tasaIIBBResuelta = esFiscal ? await resolverAlicuotaIIBB(supabase, pedido.cliente) : 0
    const percResult = calcularPercepciones(totalNeto, { ...pedido.cliente, percepcion_iibb: tasaIIBBResuelta }, esFiscal)
    const percIVA    = percResult.percepcion_iva
    const percIIBB   = percResult.percepcion_iibb
    const totalTrib  = round2(percIVA + percIIBB)
    const totalFactura = (
      Math.round(totalNeto * 100) +
      Math.round(totalIva  * 100) +
      Math.round(totalTrib * 100)
    ) / 100

    // ─── Solicitar CAE a ARCA (solo comprobantes fiscales) ───
    let cae: string | null = null
    let vencimientoCae: string | null = null

    if (esFiscal && arca) {
      const clienteCuit = cuitDigitos(pedido.cliente.cuit)
      const fecha = todayArgentina().replace(/-/g, '') // YYYYMMDD

      // RG 5616/2024: condición IVA del receptor es obligatoria — sin mapeo no se emite
      const condIvaReceptor = condicionIvaReceptorId(pedido.cliente.condicion_iva)
      if (condIvaReceptor === null) {
        throw new Error(
          `El cliente "${pedido.cliente.nombre_razon_social ?? pedido.cliente.nombre ?? ''}" tiene condición de IVA ` +
          `"${pedido.cliente.condicion_iva ?? 'sin cargar'}" que no mapea a ningún código de receptor de ARCA (RG 5616). ` +
          `Corregí la condición de IVA del cliente antes de emitir.`
        )
      }

      // Armar array de tributos (percepciones) para ARCA
      const tributos = []
      if (percIVA > 0) {
        tributos.push({ id: TRIBUTO_ID.PERCEPCION_IVA, desc: 'Percepcion IVA RG 5329', baseImp: totalNeto, alic: percResult.tasa_iva_aplicada, importe: percIVA })
      }
      if (percIIBB > 0) {
        tributos.push({ id: TRIBUTO_ID.PERCEPCION_IIBB, desc: 'Percepcion IIBB', baseImp: totalNeto, alic: percResult.tasa_iibb_aplicada, importe: percIIBB })
      }

      const respCAE = await solicitarCAE({
        ambiente:    arca.ambiente,
        token:       arca.token,
        sign:        arca.sign,
        cuit:        arca.cuitEmpresa,
        ptoVta:      parseInt(puntoVenta, 10),
        cbteTipo:    TIPO_CBTE_ARCA[tipoComprobante],
        cbteDesde:   nuevoNumero,
        cbteHasta:   nuevoNumero,
        concepto:    CONCEPTO.PRODUCTOS,
        docTipo:     DOC_TIPO.CUIT,
        docNro:      clienteCuit,
        fecha,
        impTotal:    totalFactura,
        impTotConc:  0,
        impNeto:     totalNeto,
        impOpEx:     0,
        impIva:      totalIva,
        impTrib:     totalTrib,
        iva: totalIva > 0
          ? [{ id: IVA_ID.IVA_21, baseImp: totalNeto, importe: totalIva }]
          : [{ id: IVA_ID.EXENTO,  baseImp: totalNeto, importe: 0 }],
        tributos: tributos.length > 0 ? tributos : undefined,
        condicionIVAReceptorId: condIvaReceptor,
      })

      cae            = respCAE.cae
      vencimientoCae = respCAE.vencimientoCae
      turno?.marcarUsado()

      if (respCAE.observaciones.length) {
        console.warn(`[ARCA] Obs ${tipoComprobante} ${numeroComprobante}:`, respCAE.observaciones.join(' | '))
      }
    }

    // ─── Crear comprobante en DB (con CAE si corresponde) ───
    const comprobanteInsert = {
      tipo_comprobante:  tipoComprobante,
      numero_comprobante: numeroComprobante,
      punto_venta:       puntoVenta,
      fecha:             todayArgentina(),
      cliente_id:        pedido.cliente_id,
      pedido_id:         pedido.id,
      total_neto:        totalNeto,
      total_iva:         totalIva,
      percepcion_iva:    percIVA,
      percepcion_iibb:   percIIBB,
      total_factura:     totalFactura,
      saldo_pendiente:   totalFactura,
      estado_pago:       'pendiente',
      ...(cae            ? { cae }                                  : {}),
      ...(vencimientoCae ? { vencimiento_cae: vencimientoCae }      : {}),
      ...(creadoPor      ? { creado_por: creadoPor }                : {}),
      // Condición de pago y vencimiento (fase 2, 19/11/2026): la del pedido o la de la ficha
      ...(await pagoDelComprobante(supabase, { pedidoId: pedido.id, clienteId: pedido.cliente_id, fecha: todayArgentina() })),
    }

    // Detalle: una línea por ítem. Los descuentos general/viajante ya están en el
    // neto; la mercadería bonificada es una línea a $0 (P.Lista real, 100% Of.).
    // Se persiste el desglose por línea (precio_lista + % de cada descuento) para el
    // PDF y para reconstrucción/auditoría AFIP.
    const detallePayload = items.map(item => ({
      articulo_id:          item.articulo_id,
      descripcion:          item.descripcion,
      cantidad:             item.cantidad,
      precio_unitario:      item.precioUnitario,
      precio_total:         item.subtotalNeto,
      precio_lista:         item.precioListaDisplay ?? null,
      descuento_propio_pct: item.descuentoPropioPct ?? 0,
      bonif_general_pct:    item.bonifGeneralPct ?? 0,
      bonif_viajante_pct:   item.bonifViajantePct ?? 0,
      es_bonificado:        item.esBonificado === true,
    }))

    // Registro durable del CAE antes del insert (solo fiscales con CAE)
    const logId = cae ? await registrarCAEObtenido(supabase, {
      tipo: tipoComprobante, puntoVenta, numero: numeroComprobante,
      cae, vencimientoCae, importe: totalFactura,
      clienteCuit: pedido.cliente.cuit ?? null,
      payload: { comprobante: comprobanteInsert, detalle: detallePayload },
    }) : null

    const { data: comprobante, error: compError } = await supabase
      .from('comprobantes_venta')
      .insert(comprobanteInsert)
      .select('id, percepcion_iva, percepcion_iibb')
      .single()

    if (compError) {
      if (cae) {
        await marcarHuerfano(supabase, logId, compError.message)
        throw new Error(mensajeHuerfano(tipoComprobante, numeroComprobante, cae))
      }
      throw new Error('Error creando comprobante: ' + compError.message)
    }

    await marcarComprobanteCreado(supabase, logId, comprobante.id)
    // Comprobante grabado: el que espera turno ya puede pedir su CAE
    await turno?.soltar()

    const detalleInserts = detallePayload.map(d => ({ ...d, comprobante_id: comprobante.id }))

    const { error: detError } = await supabase.from('comprobantes_venta_detalle').insert(detalleInserts)
    if (detError) throw new Error('Error creando detalle: ' + detError.message)

    // ─── Libro mayor (cuenta corriente del cliente) ───
    // El comprobante incrementa la deuda del cliente: debe = total_factura.
    // Fuente única del saldo (v_saldo_clientes). Si falla, no se aborta el
    // comprobante (ya tiene CAE) pero la advertencia viaja en la respuesta.
    const ccAviso = await postearLibroConAviso(supabase, {
      p_cliente_id:         pedido.cliente_id,
      p_tipo_movimiento:    tipoComprobante === 'PRES' ? 'presupuesto' : 'factura',
      p_debe:               totalFactura,
      p_haber:              0,
      p_referencia_tipo:    'comprobante_venta',
      p_referencia_id:      comprobante.id,
      p_numero_comprobante: numeroComprobante,
      p_observaciones:      `${tipoComprobante} ${numeroComprobante}`,
      p_usuario_id:         creadoPor ?? null,
    }, `${tipoComprobante} ${numeroComprobante}`)

    // ─── Stock ───
    for (const item of items) {
      await supabase.rpc('increment_stock_actual', {
        p_articulo_id: item.articulo_id,
        p_cantidad:    -item.cantidad,
      }).then(() => {})

      await supabase.from('movimientos_stock').insert({
        articulo_id:     item.articulo_id,
        tipo_movimiento: 'salida',
        cantidad:        item.cantidad,
        precio_unitario: item.precioUnitario,
        fecha_movimiento: nowArgentina(),
        observaciones:   `Venta - ${tipoComprobante} ${numeroComprobante}`,
      })
    }

    return {
      tipo:              'comprobante',
      id:                comprobante.id,
      tipo_comprobante:  tipoComprobante,
      numero:            numeroComprobante,
      total_neto:        totalNeto,
      total_iva:         totalIva,
      total:             totalFactura,
      percepcion_iva:    comprobante.percepcion_iva  ?? 0,
      percepcion_iibb:   comprobante.percepcion_iibb ?? 0,
      cae:               cae ?? null,
      vencimiento_cae:   vencimientoCae ?? null,
      cc_aviso:          ccAviso,
    }
  } finally {
    // Si algo cortó antes de grabar (p. ej. ARCA rechazó), el turno se suelta igual
    await turno?.soltar()
  }
}
