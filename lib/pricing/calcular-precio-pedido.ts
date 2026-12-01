/**
 * Calcula el precio al cliente para un artículo dado un pedido (lista + método de facturación).
 * Usado tanto al crear el pedido como al agregar ítems manualmente.
 *
 * Retorna:
 *   precioAlCliente  — precio con IVA incluido (lo que el cliente paga, lo que va al total del pedido)
 *   precioNeto       — precio sin IVA (para factura A: este va en la línea del comprobante)
 *   ivaUnitario      — monto de IVA por unidad (0 si IVA incluido)
 *   ivaIncluido      — true si el IVA está dentro de precioAlCliente
 *   vaEnComprobante  — "factura" | "presupuesto"
 */

import {
  calcularPrecioFinal,
  articuloToDatosArticulo,
  type DatosLista,
  type MetodoFacturacion,
  type DescuentoTipado,
} from "./calculator"

export interface ArticuloPrecioInput {
  id: string
  precio_compra: number
  precio_base?: number | null
  precio_base_contado?: number | null
  porcentaje_ganancia?: number
  bonif_recargo?: number
  categoria?: string
  iva_compras?: string
  iva_ventas?: string
  segmento_precio?: "limpieza_bazar" | "perfumeria" | null
  rubros?: { slug: string } | null
  descuentos: DescuentoTipado[]
  proveedor?: { tipo_descuento?: string } | null
  precio_lista_especial?: number | null
  oferta_lista_especial?: number | null
}

export interface PrecioCalculado {
  precioAlCliente: number   // precio final que paga el cliente (IVA incluido para presup, neto para factura)
  precioNeto: number        // precio antes de IVA (para presupuesto: incluye IVA dentro)
  ivaUnitario: number       // IVA por unidad (0 si incluido)
  ivaIncluido: boolean
  vaEnComprobante: "factura" | "presupuesto"
  // Breakdown para kardex / display
  precioLista: number       // precio post-recargo, post-oferta, ANTES de bonificaciones (pre-IVA adj)
  bonifGeneralPct: number   // bonificación general del cliente aplicada al neto
  bonifViajantePct: number  // bonificación viajante del cliente aplicada al neto
  precioConDescuento: number // precioLista * (1-general/100)*(1-viajante/100), pre-IVA adj
  // Lista Especial: neto fijo + IVA, SIN precio contado (-10%).
  esListaEspecial: boolean
  /** El renglón va con lista Especial (con o sin precio especial cargado): sin ningún descuento ni contado (Juan 01/12/2026) */
  listaEspecial: boolean
  ofertaEspecialPct: number         // % de oferta especial (0 si no tiene)
  precioBrutoEspecial: number       // neto ANTES de la oferta especial (para mostrar tachado)
}

function round2(n: number) { return Math.round(n * 100) / 100 }

/** Artículo sin precio base: no tiene precio de venta (todo en 0). */
function sinPrecio(): PrecioCalculado {
  return {
    precioAlCliente: 0, precioNeto: 0, ivaUnitario: 0, ivaIncluido: false, vaEnComprobante: "presupuesto",
    precioLista: 0, bonifGeneralPct: 0, bonifViajantePct: 0, precioConDescuento: 0,
    esListaEspecial: false, listaEspecial: false, ofertaEspecialPct: 0, precioBrutoEspecial: 0,
  }
}

export function calcularPrecioPedido(
  articulo: ArticuloPrecioInput,
  listaDatos: DatosLista,
  metodoFacturacion: MetodoFacturacion,
  bonif: { generalPct?: number; viajantePct?: number } = {},
): PrecioCalculado {
  // Regla del dueño (06/10/2026, aplicada 20/10): "sin precio base, sin precio". Un artículo
  // sin precio_base cargado NO se vende con un precio calculado desde el costo: vale 0 y las
  // pantallas lo tratan como "sin precio" (createPedido lo rechaza). La Lista Especial tiene
  // su precio fijo propio. (calcularPrecioBase sigue calculando desde el costo para mostrar el
  // precio sugerido en la pantalla de Artículos: esto es solo el precio de venta.)
  const esEspecialFijo = (listaDatos.lista_codigo || "").toLowerCase() === "especial" && (articulo.precio_lista_especial || 0) > 0
  if (!esEspecialFijo && !(Number(articulo.precio_base) > 0)) return sinPrecio()
  const datosArticulo = articuloToDatosArticulo(articulo as any, articulo.descuentos)
  // Lista Especial (Juan 01/12/2026): ni general ni viajante, venga de donde venga
  const listaEspecial = (listaDatos.lista_codigo || "").toLowerCase() === "especial"
  const resultado = calcularPrecioFinal(datosArticulo, listaDatos, metodoFacturacion, listaEspecial ? {} : bonif)

  // ¿Se aplicó el precio fijo de la Lista Especial? (misma condición que el calculador)
  const esListaEspecial = (listaDatos.lista_codigo || "").toLowerCase() === "especial"
    && (articulo.precio_lista_especial || 0) > 0
  const ofertaEspecialPct = esListaEspecial ? (articulo.oferta_lista_especial || 0) : 0
  const netoEspecial = esListaEspecial ? round2(articulo.precio_lista_especial || 0) : 0
  const precioBrutoEspecial = esListaEspecial && ofertaEspecialPct > 0 && ofertaEspecialPct < 100
    ? round2(netoEspecial / (1 - ofertaEspecialPct / 100))
    : netoEspecial

  // precioAlCliente = lo que el cliente realmente paga
  // Para presupuesto: precioUnitarioFinal ya tiene IVA incluido
  // Para factura: precioUnitarioFinal es el neto, el cliente paga neto + IVA
  const precioAlCliente = resultado.vaEnComprobante === "factura"
    ? round2(resultado.precioUnitarioFinal + resultado.montoIvaDiscriminado)
    : resultado.precioUnitarioFinal

  return {
    precioAlCliente,
    precioNeto: resultado.precioUnitarioFinal,
    ivaUnitario: resultado.montoIvaDiscriminado,
    ivaIncluido: resultado.ivaIncluido,
    vaEnComprobante: resultado.vaEnComprobante,
    precioLista: resultado.precioLista,
    bonifGeneralPct: resultado.bonifGeneralPct,
    bonifViajantePct: resultado.bonifViajantePct,
    precioConDescuento: resultado.precioConDescuento,
    esListaEspecial,
    listaEspecial,
    ofertaEspecialPct,
    precioBrutoEspecial,
  }
}
