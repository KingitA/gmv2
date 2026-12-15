#!/usr/bin/env node
// Servidor FALSO del ERP para probar la app Vendedor sin backend ni usuario real:
//
//   cd mobile && node scripts/fixture-vendedor.mjs      (una vez: catálogo REAL, solo lectura)
//   cd mobile && node scripts/mock-vendedor.mjs         (puerto 3998)
//   apps/vendedor/.env.development.local → VITE_API_BASE=http://localhost:3998
//   npm run dev:vendedor → http://localhost:5174  (cualquier email; contraseña "x")
//
// Implementa el protocolo de MOBILE.md §4 (auth, sync snapshot con hash, refresco
// parcial ?ids=, outbox con idempotencia real) y, en memoria, las reglas de las 12
// operaciones del vendedor (lib/mobile/outbox/vendedor.ts): pedido único por local_id,
// renglones a estado final, CAS por campo en la ficha, cobro que reserva comprobantes…
// Los PRECIOS no se recalculan acá (eso lo prueban los tests del motor isomórfico):
// el mock guarda el precio que mandó el equipo y registra `precios_al`.
//
//   GET  /__mock/estado                volcado + contador de aplicaciones por clave
//   POST /__mock/red?on=0|1            simula quedarse sin señal (corta la conexión)
//   POST /__mock/precio?sku=X&base=N   cambia precio_base de un artículo (como el ERP)
//   POST /__mock/estado-pedido?numero=000123&estado=facturado
//   POST /__mock/otro?accion=carga&sku=X&n=6   Daniel (comparte el PRIMER cliente) carga; accion=confirma|descarta
//   POST /__mock/reset

import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { atenderActualizacion } from "./mock-actualizacion.mjs"
import { atenderSonar } from "./mock-sonar.mjs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PUERTO = Number(process.env.PORT || 3998)
const AQUI = dirname(fileURLToPath(import.meta.url))
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const r2 = (n) => Math.round(n * 100) / 100
const hoy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" })
const masDias = (iso, n) => { const [a, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10) } // formato-ok: mock
class Rechazo extends Error { constructor(m, codigo) { super(m); this.codigo = codigo } }

function fixtureSintetico() {
  const lista = { id: uid(101), codigo: "neco", nombre: "Neco", activo: true, recargo_limpieza_bazar: 20, recargo_perfumeria_negro: 10, recargo_perfumeria_blanco: 15 }
  const provs = ["Kenvue", "Algabo", "Unilever", "Clorox"].map((nombre, k) => ({ id: uid(900 + k), nombre, sigla: nombre.slice(0, 3).toUpperCase() }))
  const rubro = { id: uid(200), nombre: "Perfumería", slug: "perfumeria" }
  const cats = ["Shampoo", "Jabones", "Desodorantes"].map((nombre, k) => ({ id: uid(210 + k), nombre }))
  const articulos = [], precios = []
  for (let i = 1; i <= 600; i++) {
    const prov = provs[i % 4], cat = cats[i % 3]
    const tipo = ["Shampoo", "Jabón", "Desodorante"][i % 3]
    articulos.push({ id: uid(i), sku: String(100000 + i), ean13: [String(7790000000000 + i)], descripcion: `${tipo} ${prov.nombre} ${200 + (i % 5) * 50}ml #${i}`, unidades_por_bulto: [6, 12, 24][i % 3], tipo_fraccion: null, cantidad_fraccion: null, stock_disponible: i % 40, descuento_propio: i % 11 === 0 ? 10 : 0, iva_ventas: "factura", marca: prov.nombre, proveedor: prov.nombre, imagen_url: null, rubro_id: rubro.id, categoria_id: cat.id, subcategoria_id: null, rubro_nombre: rubro.nombre, categoria_nombre: cat.nombre, subcategoria_nombre: null, proveedor_id: prov.id, marca_id: null, codigo_bulto: null, sigla: null, created_at: new Date(Date.now() - i * 3600e3).toISOString() })
    precios.push({ id: uid(i), proveedor_id: prov.id, marca_id: null, precio_compra: 500 + i, precio_base: 1000 + i * 3, precio_base_contado: null, precio_lista_especial: null, oferta_lista_especial: null, porcentaje_ganancia: 30, bonif_recargo: 0, categoria: "PERFUMERIA", iva_compras: "factura", iva_ventas: "factura", descuento_propio: i % 11 === 0 ? 10 : 0, segmento_precio: "perf_plus", rubros: { slug: "perfumeria" }, proveedor: { tipo_descuento: null }, sku: String(100000 + i), descripcion: "", activo: true, unidades_por_bulto: 12, descuentos: [] })
  }
  const clientes = ["Almacén Don José", "Supermercado El Sol", "Kiosco La Esquina", "Perfumería Belgrano"].map((nombre, k) => ({ id: uid(7000 + k), nombre, razon_social: nombre, cuit: `30-7000000${k}-1`, codigo_cliente: `C${k}`, direccion: "Belgrano 123", localidad: "Necochea", localidad_id: null, provincia: "Buenos Aires", telefono: null, mail: null, condicion_iva: "Responsable Inscripto", condicion_pago: "Cuenta corriente", condicion_entrega: null, metodo_facturacion: "Factura", vendedor_id: uid(50), lista_precio_id: lista.id, lista: { nombre: "Neco" }, saldo_actual: k * 15000 }))
  return {
    vendedor: { id: uid(50), nombre: "Vendedor Demo", lista_precio_id: null, lista_nombre: null, puede_cambiar_lista: true },
    articulos, precios_articulos: precios, precios_listas: [lista], precios_reglas: [], precios_programados: [],
    catalogo: [{ ...rubro, cantidad: 600, categorias: cats.map((c) => ({ ...c, cantidad: 200, subcategorias: [] })) }],
    proveedores: provs.map((p) => ({ ...p, cantidad: 150 })), ventas: {},
    ficha: { condiciones_pago: [{ id: uid(1), nombre: "Cuenta corriente" }], condiciones_entrega: [], zonas: [{ id: uid(300), nombre: "NECOCHEA" }], localidades: [], listas_precio: [{ id: lista.id, nombre: "Neco", codigo: "neco" }] },
    zonas: [{ id: uid(300), nombre: "NECOCHEA", descripcion: null, cantidad_clientes: 4, mis_clientes: 4 }],
    clientes, precios_clientes: clientes.map((c) => ({ id: c.id, cliente: { id: c.id, vendedor_id: c.vendedor_id, metodo_facturacion: "Factura", lista_precio_id: lista.id }, condicionesProveedor: [], condicionesMarca: [], bonificaciones: [] })),
    bonificaciones: {},
  }
}

const RUTA_FIXTURE = resolve(AQUI, ".fixture-vendedor.json")
const FIX = existsSync(RUTA_FIXTURE) ? JSON.parse(readFileSync(RUTA_FIXTURE, "utf8")) : fixtureSintetico()

let S
function reset() {
  const f = structuredClone(FIX)
  // Fixtures viejos sin CP en las localidades (condiciones de pago, fase 4): uno de prueba
  if (f.ficha?.localidades) f.ficha.localidades = f.ficha.localidades.map((l, k) => ({ codigo_postal: String(8100 + k), ...l }))
  const bonifDe = (id) => {
    const b = { viajante: { limpieza_bazar: 0, perf0: 0, perf_plus: 0 }, mercaderia: { limpieza_bazar: 0, perf0: 0, perf_plus: 0 } }
    for (const x of f.bonificaciones[id] || []) if (b[x.tipo]) for (const s of x.segmento ? [x.segmento] : Object.keys(b[x.tipo])) b[x.tipo][s] = Number(x.porcentaje)
    return b
  }
  // Sin deuda real en el fixture no se puede probar Cobrar: se les inventa a algunos
  if (!f.clientes.some((c) => c.saldo_actual > 0)) f.clientes.forEach((c, k) => { if (k % 9 === 0) c.saldo_actual = r2(48000 + k * 1234.56) })
  // Deuda vencida / a vencer (= v_deuda_vencimiento): uno sí y uno no tiene algo vencido
  const deudaDe = (c, k) => !(c.saldo_actual > 0) ? { deuda_vencida: 0, deuda_a_vencer: 0, proximo_vencimiento: null }
    : k % 2 === 0 ? { deuda_vencida: r2(c.saldo_actual * 0.6), deuda_a_vencer: r2(c.saldo_actual * 0.4), proximo_vencimiento: masDias(hoy(), 5) }
    : { deuda_vencida: 0, deuda_a_vencer: c.saldo_actual, proximo_vencimiento: masDias(hoy(), 12) }
  const clientes = f.clientes.map((c, k) => ({ razon_social: null, cuit: null, codigo_cliente: null, ...c, ...deudaDe(c, k), saldo_proyectado: c.saldo_actual, pagos_sin_rendir: 0, bonificaciones: bonifDe(c.id), compartido_con: k === 0 ? "Daniel" : null }))
  // Cuenta corriente sintética: a los clientes con saldo se les arma una factura por ese saldo
  const cc = new Map(clientes.map((c, k) => [c.id, {
    comprobantes: c.saldo_actual > 0 ? [{ id: uid(40000 + k), tipo_comprobante: "FA", numero_comprobante: `0001-${String(1000 + k).padStart(8, "0")}`, fecha: "2026-09-01", total_factura: r2(c.saldo_actual), saldo_pendiente: r2(c.saldo_actual), estado_pago: "pendiente", pedido_id: null, en_cobro: 0, en_cobro_contado: 0, nc_contado: r2(c.saldo_actual * 0.1) }] : [],
    pagos: [], devoluciones: [],
    comprados: f.articulos.slice(k * 3, k * 3 + 8).map((a) => ({ articulo_id: a.id, sku: a.sku, ean13: a.ean13, descripcion: a.descripcion, imagen_url: a.imagen_url, unidades_por_bulto: a.unidades_por_bulto, ultimo_precio: 1500, ultima_fecha: "2026-08-20", comprobante_venta_id: uid(40000 + k), numero_comprobante: `0001-${String(1000 + k).padStart(8, "0")}`, tipo_comprobante: "FA", cantidad_total: 12 })),
    habituales: f.articulos.slice(k * 5, k * 5 + 12).map((a, j) => ({ articulo_id: a.id, veces_pedido: 12 - j, cantidad_habitual: 6 })),
  }]))
  const zona = { id: uid(300), nombre: "NECOCHEA" }
  const cids = clientes.slice(0, 12).map((c) => c.id)
  const h = hoy()
  const viajes = [
    { id: uid(901), nombre: "NECOCHEA (anterior)", estado: "completado", fecha: masDias(h, -14), dias: 1, zonas: [zona], choferes: ["Juan Cruz"], cliente_ids: cids, paradas: {} },
    { id: uid(902), nombre: "NECOCHEA", estado: "programado", fecha: masDias(h, 2), dias: 1, zonas: [zona], choferes: [], cliente_ids: cids },
    { id: uid(903), nombre: "NECOCHEA + QUEQUÉN", estado: "programado", fecha: masDias(h, 9), dias: 2, zonas: [zona, { id: uid(301), nombre: "QUEQUÉN" }], choferes: ["Pedro Gómez"], cliente_ids: cids },
    { id: uid(904), nombre: "NECOCHEA", estado: "programado", fecha: masDias(h, 33), dias: 1, zonas: [zona], choferes: [], cliente_ids: cids },
  ]
  S = { seq: 1, f, clientes, cc, pedidos: [], numero: 1600, viajes, claves: new Map(), red: true, log: [], alertas: [], retiros: [] }
  // El viaje terminado: un pedido entregado y cobrado, uno no entregado
  const [c1, c2] = clientes
  S.pedidos.push({ id: uid(911), local_id: "x1", numero_pedido: "001590", cliente_id: c1.id, fecha: viajes[0].fecha, estado: "entregado", total: 152000, viaje_id: viajes[0].id, detalle: [], creaciones: 1, created_at: viajes[0].fecha })
  S.pedidos.push({ id: uid(912), local_id: "x2", numero_pedido: "001591", cliente_id: c2.id, fecha: viajes[0].fecha, estado: "listo_para_enviar", total: 48500, viaje_id: viajes[0].id, detalle: [], creaciones: 1, created_at: viajes[0].fecha })
  viajes[0].paradas[c1.id] = { estado: "entregado", motivo_no_entrega: null, motivo_no_cobro: null, cobrado: 152000, comprobantes: [{ id: uid(921), tipo: "PRES", numero: "0001-00000040", total: 152000, saldo: 0 }] }
  viajes[0].paradas[c2.id] = { estado: "no_entregado", motivo_no_entrega: "Cerrado", motivo_no_cobro: "No estaba", cobrado: 0, comprobantes: [] }
}
reset()

// ─── Datasets ────────────────────────────────────────────────────────────────
const clienteDe = (id) => S.clientes.find((c) => c.id === id)
function filaCC(id) {
  const c = clienteDe(id), k = S.cc.get(id)
  if (!c || !k) return null
  const pedidosCobro = S.pedidos.filter((p) => p.cliente_id === id && p.estado !== "en_venta").map((p) => ({ id: p.id, numero_pedido: p.numero_pedido, fecha: p.fecha, estado: p.estado, total: p.total, pago_contado_10: !!p.pago_contado_10, anticipo_pago_id: p.anticipo_pago_id || null, facturado: !!p.facturado, cobrable: !p.facturado && !p.anticipo_pago_id && p.total > 0 }))
  return {
    id, cliente: { ...c, pendiente_verificacion: 0, devoluciones_en_proceso: 0, actualizado_at: c.actualizado_at || null, actualizado_por_nombre: c.actualizado_por_nombre || null },
    comprobantes: k.comprobantes.filter((x) => x.saldo_pendiente > 0), creditos: [], a_cuenta: [], total_a_favor: 0,
    ajustes_apertura: id === "0eb72473-7d21-40db-bbe6-70059dd3d813" ? [{ id: "aj-1", fecha: "2026-10-01", concepto: "CHEQUE RECH (YASH)", numero: "0002-00000001", monto: 58000 }] : [], pedidos_cobrables: [], pedidos_cobro: pedidosCobro,
    // P2-29: cada devolución va contra el primer comprobante que se debe (= ficha del servidor: origenes)
    devoluciones_pendientes: k.devoluciones.map((d) => {
      const cp = k.comprobantes.find((x) => x.saldo_pendiente > 0)
      return { ...d, descontado: r2(d.monto_total - d.restante), origenes: cp ? [{ comprobante_venta_id: cp.id, comprobante: `${cp.tipo_comprobante} ${cp.numero_comprobante}`, ata: true }] : [] }
    }),
    pagos_recientes: k.pagos.slice(0, 10), comprados: k.comprados, habituales: k.habituales,
    movimientos: [
      ...k.comprobantes.map((x) => ({ id: `m-${x.id}`, fecha: x.fecha, tipo_movimiento: x.tipo_comprobante === "PRES" ? "presupuesto" : "factura", debe: x.total_factura, haber: 0, numero_comprobante: x.numero_comprobante, observaciones: null, referencia_tipo: "comprobante_venta", referencia_id: x.id, comprobante_tipo: x.tipo_comprobante })),
      ...k.pagos.filter((x) => x.estado === "confirmado").map((x) => ({ id: `m-${x.id}`, fecha: x.fecha_pago, tipo_movimiento: "pago", debe: 0, haber: x.monto, numero_comprobante: null, observaciones: x.forma_pago || null, referencia_tipo: "pago", referencia_id: x.id, comprobante_tipo: null })),
    ],
  }
}
/** Pedido compartido (= vistaCompartida de lib/pedidos/carrito-vivo.ts): `detalle` es lo mío, `otros` lo de Daniel. */
const compartidoDe = (p, artDe) => clienteDe(p.cliente_id)?.compartido_con ? {
  con: "Daniel", confirmo: p.daniel_confirmo ? "Daniel" : null, yo_confirme: !!p.yo_confirme, se_suma: EDITABLES.concat("en_venta").includes(p.estado) && !p.yo_confirme,
  otros: (p.otros || []).map((o) => ({ detalle_id: "o" + o.articulo_id, ...o, vendedor: "Daniel", precio_final: 100, descripcion: artDe(o.articulo_id)?.descripcion, sku: artDe(o.articulo_id)?.sku, imagen_url: null })),
} : null
const totalizar = (p) => { p.total = r2(p.detalle.reduce((s, d) => s + d.subtotal, 0) + (p.otros || []).reduce((s, o) => s + o.cantidad * 100, 0)) }
/** El pedido abierto del cliente compartido al que se suma lo que carga este vendedor. */
const abiertoCompartido = (cliente_id) => clienteDe(cliente_id)?.compartido_con ? S.pedidos.filter((x) => x.cliente_id === cliente_id && !x.yo_confirme && (x.estado === "en_venta" || x.otros?.length) && EDITABLES.concat("en_venta").includes(x.estado)).at(-1) : undefined

function filaPedido(p) {
  const c = clienteDe(p.cliente_id)
  const artDe = (id) => { const a = S.f.articulos.find((x) => x.id === id); return a ? { id: a.id, sku: a.sku, descripcion: a.descripcion, unidades_por_bulto: a.unidades_por_bulto, imagen_url: a.imagen_url, marca_id: a.marca_id, proveedor_id: a.proveedor_id, marca: a.marca ? { descripcion: a.marca } : null } : null }
  const seg = (s) => ({ segmento: s, general: { pct: 0, origen: "ninguno" }, viajante: { pct: p.bonif_pedido?.viajante?.[s] ?? c?.bonificaciones.viajante[s] ?? 0, origen: p.bonif_pedido?.viajante?.[s] != null ? "pedido" : "ficha" }, mercaderia: { pct: p.bonif_pedido?.mercaderia?.[s] ?? c?.bonificaciones.mercaderia[s] ?? 0, origen: p.bonif_pedido?.mercaderia?.[s] != null ? "pedido" : "ficha" } })
  return {
    id: p.id,
    pedido: { id: p.id, numero_pedido: p.numero_pedido, movil_local_id: p.local_id, fecha: p.fecha, estado: p.estado, total: p.total, observaciones: p.observaciones, metodo_facturacion_pedido: p.metodo_facturacion_pedido, lista_precio_pedido_id: p.lista_precio_pedido_id, bonif_pedido: p.bonif_pedido, bonif_mercaderia_pct: null, vendedor_id: S.f.vendedor.id, cliente_id: p.cliente_id, created_at: p.created_at, compartido: compartidoDe(p, artDe),
      clientes: c ? { id: c.id, nombre: c.nombre, localidad: c.localidad, metodo_facturacion: c.metodo_facturacion, lista_precio_id: c.lista_precio_id, lista: c.lista || null } : null,
      pedidos_detalle: p.detalle.map((d) => ({ ...d, articulos: artDe(d.articulo_id) })) },
    comprobantes: [], remitos: [],
    cuenta_pedido: (() => {
      const comp = S.cc.get(p.cliente_id)?.comprobantes.find((x) => x.pedido_id === p.id)
      if (!comp) return null
      const resto = r2(comp.total_factura - comp.saldo_pendiente)
      const rev = r2(resto * 0.3), pagado = r2(resto - rev)
      return { total: comp.total_factura, reversas: rev > 0 ? [{ id: "rev-1", tipo_comprobante: "REV", numero_comprobante: "0001-00000021", motivo: "Devolución DEV-00003", monto: rev, estado_pdf: "generado" }] : [], total_reversas: rev, pagado, ajuste: 0, debe: comp.saldo_pendiente }
    })(),
    descuentos: { segmentos: ["limpieza_bazar", "perf0", "perf_plus"].map(seg), condiciones: [], solo_este_pedido: !!p.bonif_pedido },
  }
}
// Calendario de reparto de la oficina (03/11/2026) = lib/vendedor/viajes-reparto.ts
const filaViaje = (v) => {
  const fecha_fin = masDias(v.fecha, v.dias - 1)
  const peds = S.pedidos.filter((p) => p.viaje_id === v.id && p.estado !== "eliminado")
  const resumen = { id: v.id, nombre: v.nombre, estado: v.estado, fecha: v.fecha, dias: v.dias, fecha_fin, zonas: v.zonas, choferes: v.choferes, mis_pedidos: peds.length, mis_total: r2(peds.reduce((s, p) => s + p.total, 0)) }
  const clientes = S.clientes.filter((c) => v.cliente_ids.includes(c.id) || peds.some((p) => p.cliente_id === c.id)).map((c) => {
    const suyos = peds.filter((p) => p.cliente_id === c.id)
    const pa = v.paradas?.[c.id]
    return {
      id: c.id, nombre: c.nombre, localidad: c.localidad, direccion: c.direccion || null, telefono: c.telefono, saldo_actual: c.saldo_actual, saldo_proyectado: c.saldo_proyectado,
      pedidos: suyos.map((p) => ({ id: p.id, numero_pedido: p.numero_pedido, estado: p.estado, total: p.total, cliente_id: c.id })),
      parada: pa ? { ...pa, total_viaje: r2(suyos.reduce((s, p) => s + p.total, 0)) } : null,
    }
  })
  const conPa = clientes.filter((c) => c.parada)
  const totales = { pedidos: peds.length, total: resumen.mis_total, entregados: conPa.filter((c) => c.parada.estado.startsWith("entregado")).length, no_entregados: conPa.filter((c) => c.parada.estado === "no_entregado").length, cobrado: r2(conPa.reduce((s, c) => s + c.parada.cobrado, 0)) }
  return { id: v.id, resumen, viaje: resumen, admite_pedidos: v.estado === "programado", clientes, totales }
}
const billetera = () => {
  const pagos = [...S.cc.values()].flatMap((k) => k.pagos).filter((p) => p.estado === "pendiente_rendicion")
  const retirado = r2(S.retiros.reduce((s, x) => s + x.monto, 0))
  const efectivo = r2(pagos.reduce((s, p) => s + (p.efectivo || 0), 0))
  const cuenta = { cliente_id: "cuenta-personal", saldo_real: r2(-30000 + retirado), saldo_proyectado: r2(-30000 + retirado), a_favor: r2(30000 - retirado), comisiones_ganadas: 30000, retiros: retirado }
  // = /api/vendedor/billetera desde el 26/10 (#35): la parte digital del cobro es otro pago
  // 'pendiente' que confirma la oficina; no suma a la mano ni a la rendición
  const transferencias = [...S.cc.values()].flatMap((k) => k.pagos).filter((p) => (p.transf || 0) > 0)
    .map((p) => ({ pago_id: `${p.id}-dig`, fecha: p.fecha_pago, cliente: p.cliente_nombre, monto: p.transf, medio: "transferencia", estado: p.transf_estado || "pendiente" }))
  return [
    { id: "billetera", balance: r2(efectivo - retirado), saldo: r2(efectivo - retirado + cuenta.saldo_real), retiros_sin_rendir: retirado, cuenta_personal: cuenta, transferencias, desglose: { efectivo, cheques: 0, transferencias: 0 }, cheques_cantidad: 0, pagos_sin_rendir: pagos.length, en_viaje: { total: 0, cantidad: 0 }, deuda_rendiciones: 0, comisiones_pendientes: [], total_pendiente_comisiones: 0, historial: pagos.map((p) => ({ id: p.id, tipo: "cobro_cliente", medio: p.forma_pago, monto: p.monto, concepto: `Cobro ${p.cliente_nombre}`, fecha: p.fecha_pago, referencia_id: p.id, referencia_tipo: "pago_cliente" })), total: pagos.length, page: 1, per_page: 50 },
    { id: "comisiones:cobrada", tipo: "cobrada", totales: { disponible: 0, sin_cobrar: 0, retirado: 0 }, pedidos: [] },
    { id: "comisiones:vendida", tipo: "vendida", totales: { disponible: 0, sin_cobrar: r2(S.pedidos.reduce((s, p) => s + p.total * 0.05, 0)), retirado: 0 }, pedidos: S.pedidos.filter((p) => p.estado !== "eliminado").map((p) => ({ pedido_id: p.id, numero_pedido: p.numero_pedido, cliente_id: p.cliente_id, cliente_nombre: clienteDe(p.cliente_id)?.nombre || "—", fecha: p.fecha, fecha_cobro: "", total_monto: p.total, total_comision: r2(p.total * 0.05), total_debito_contado: 0, cantidad_skus: p.detalle.length })) },
    ...S.pedidos.map((p) => ({ id: `detalle:vendida:${p.id}`, tipo: "vendida", articulos: p.detalle.map((d) => ({ kardex_id: d.id, articulo_id: d.articulo_id, sku: "—", descripcion: S.f.articulos.find((a) => a.id === d.articulo_id)?.descripcion || "—", categoria: "—", cantidad: d.cantidad, precio_unitario: d.precio_base, subtotal: r2(d.precio_base * d.cantidad), comision_pct: 5, comision_monto: r2(d.precio_base * d.cantidad * 0.05), comision_pactada: r2(d.precio_base * d.cantidad * 0.05), descuento_financiero_pct: 0 })) })),
    { id: "pagos_pendientes", pagos: pagos.map((p) => ({ id: p.id, monto: p.monto, monto_efectivo: p.efectivo || 0, fecha_pago: p.fecha_pago, cliente_nombre: p.cliente_nombre, metodo_resumen: p.forma_pago })), total: r2(pagos.reduce((s, p) => s + p.monto, 0)), total_efectivo: efectivo, total_otros: r2(pagos.reduce((s, p) => s + p.monto - (p.efectivo || 0), 0)) },
    { id: "rendiciones", rendiciones: [] },
    { id: "estadisticas", ventas_por_mes: [{ mes: hoy().slice(0, 7), total: r2(S.pedidos.reduce((s, p) => s + p.total, 0)), pedidos: S.pedidos.length }], top_clientes: [], comisiones: { pendientes: 0, generadas_mes: 0 }, cartera: { deuda_total: r2(S.clientes.reduce((s, c) => s + Math.max(0, c.saldo_actual), 0)), clientes_con_deuda: S.clientes.filter((c) => c.saldo_actual > 0).length } },
  ]
}
const DATASETS = {
  precios_listas: () => S.f.precios_listas, precios_reglas: () => S.f.precios_reglas, precios_programados: () => S.f.precios_programados,
  precios_articulos: () => S.f.precios_articulos, precios_clientes: () => S.f.precios_clientes,
  vendedor_me: (u) => [{ id: "me", usuario: { id: u.id, nombre: u.nombre, email: u.email }, vendedores: [S.f.vendedor], total_clientes: S.clientes.length, ultimos_pedidos: [], billetera: { saldo: billetera()[0].saldo, cheques_cantidad: 0, comisiones_pendientes: 0 }, proximas_zonas: [] }],
  vendedor_articulos: () => S.f.articulos,
  vendedor_catalogos: () => [
    { id: "catalogo", rubros: S.f.catalogo }, { id: "proveedores", proveedores: S.f.proveedores }, { id: "ventas", ventas: S.f.ventas, disponible: true },
    { id: "precios_listas", listas: S.f.ficha.listas_precio, metodos: [{ key: "Factura", label: "c/IVA" }, { key: "Final", label: "Final" }, { key: "Presupuesto", label: "Presup." }] },
    { id: "ficha", ...S.f.ficha, vendedores: [{ id: S.f.vendedor.id, nombre: S.f.vendedor.nombre, lista_precio_id: S.f.vendedor.lista_precio_id, lista_nombre: S.f.vendedor.lista_nombre }], segmentos: [{ key: "limpieza_bazar", label: "Limpieza y bazar" }, { key: "perf0", label: "Perfumería 0" }, { key: "perf_plus", label: "Perfumería plus" }], condiciones_iva: ["Responsable Inscripto", "Monotributista", "Exento", "Consumidor Final"], metodos_facturacion: ["Factura", "Final", "Presupuesto"], puede_cambiar_lista: S.f.vendedor.puede_cambiar_lista },
    { id: "cuentas", cuentas: [{ id: uid(601), banco: "Banco Nación", nombre: "Cta. Cte. GM", alias: "gm.nacion" }] },
    { id: "zonas", zonas: S.f.zonas },
  ],
  vendedor_clientes: () => S.clientes,
  vendedor_cc: () => S.clientes.map((c) => filaCC(c.id)),
  vendedor_pedidos: () => S.pedidos.filter((p) => p.estado !== "eliminado").map(filaPedido),
  vendedor_billetera: billetera,
  vendedor_viajes: () => S.viajes.map(filaViaje),
}
const PARCIALES = new Set(["vendedor_clientes", "vendedor_cc", "vendedor_viajes"])

// ─── Operaciones ─────────────────────────────────────────────────────────────
const EDITABLES = ["en_revision", "en_venta", "pendiente", "impreso", "en_preparacion"]
// Rechazo de negocio a pedido, para probar el caso "la RPC rechazó el cobro" (POST /__mock/rechazar-cobros?on=1)
let MODO_BCRA = "apto" // apto | riesgo | caido
let MODO_OCR = "ok" // ok | caido | sin_datos | lento | sin_cuit
let RECHAZAR_COBROS = false
let RECHAZAR_PEDIDOS = false // POST /__mock/rechazar-pedidos?on=1
let DEMORA_OUTBOX = 0 // POST /__mock/demora?ms=1500: para ver "Enviando… 3 de 12"
const parchePedido = (id) => { const p = S.pedidos.find((x) => x.id === id && x.estado !== "eliminado"); return { dataset: "vendedor_pedidos", upserts: p ? [filaPedido(p)] : [], deletes: p ? [] : [id] } }
const parcheCliente = (id) => { const c = clienteDe(id); return [{ dataset: "vendedor_clientes", upserts: c ? [c] : [], deletes: c ? [] : [id] }, { dataset: "vendedor_cc", upserts: c ? [filaCC(id)] : [], deletes: c ? [] : [id] }] }
const parcheViaje = (id) => { const v = S.viajes.find((x) => x.id === id); return { dataset: "vendedor_viajes", upserts: v ? [filaViaje(v)] : [], deletes: v ? [] : [id] } }

function aplicarPedido(p, capturadoAt) {
  const c = clienteDe(p.cliente_id)
  if (!c) throw new Rechazo("El cliente ya no existe.")
  if (RECHAZAR_PEDIDOS) throw new Rechazo(`${c.nombre} fue dado de baja: el pedido no se puede tomar.`)
  let ped = p.pedido_id ? S.pedidos.find((x) => x.id === p.pedido_id) : S.pedidos.find((x) => x.local_id === p.local_id) ?? abiertoCompartido(p.cliente_id)
  if (p.en_vivo && ped?.estado === "eliminado") throw new Rechazo("La oficina eliminó este pedido: lo que cargaste sigue guardado en el equipo.", "PEDIDO_ELIMINADO")
  if (p.pedido_id && (!ped || ped.estado === "eliminado")) throw new Rechazo("El pedido fue eliminado: los cambios no se aplicaron.")
  if (ped && !EDITABLES.includes(ped.estado)) throw new Rechazo(`El pedido ya está ${ped.estado} y no se puede modificar.`)
  const creado = !ped
  if (!ped) {
    // = lib/mobile/outbox/vendedor.ts: el PRIMER pedido de un cliente queda en revisión de oficina
    const primero = !S.pedidos.some((x) => x.cliente_id === p.cliente_id && x.estado !== "eliminado")
    ped = { id: randomUUID(), local_id: p.local_id, numero_pedido: String(++S.numero).padStart(6, "0"), cliente_id: p.cliente_id, fecha: capturadoAt.slice(0, 10), estado: primero ? "en_revision" : "pendiente", created_at: new Date().toISOString(), detalle: [], creaciones: 0 }
    S.pedidos.push(ped)
  }
  if (creado) ped.creaciones++
  // Renglones al ESTADO FINAL (idempotente)
  const previos = ped.detalle
  // Manda la app: lo que el carrito no tiene se va; si el vendedor no lo sacó, se le informa
  const sacados = p.en_vivo ? previos.filter((d) => !p.items.some((i) => i.articulo_id === d.articulo_id) && !(p.quitados || []).includes(d.articulo_id)).map((d) => ({ articulo_id: d.articulo_id, cantidad: d.cantidad, descripcion: S.f.articulos.find((x) => x.id === d.articulo_id)?.descripcion ?? null })) : []
  ped.detalle = (p.items.map((i) => {
    const previo = previos.find((d) => d.id === i.detalle_id) || previos.find((d) => d.articulo_id === i.articulo_id)
    return { id: previo?.id || randomUUID(), articulo_id: i.articulo_id, cantidad: Number(i.cantidad), precio_base: i.precio_neto ?? i.precio, precio_final: Number(i.precio), subtotal: r2(i.precio * i.cantidad), es_bonificado: false, estado_item: "PENDIENTE", descuento_propio_pct: 0, bonif_viajante_pct: 0 }
  }))
  ped.metodo_facturacion_pedido = p.cond?.metodo_facturacion_pedido || null
  ped.lista_precio_pedido_id = p.cond?.lista_precio_pedido_id || null
  ped.bonif_pedido = p.cond?.bonif_pedido || null
  if (p.confirmar !== false) { ped.observaciones = p.observaciones || null; if (ped.estado === "en_venta") ped.estado = "pendiente"; ped.yo_confirme = true }
  totalizar(ped)
  ped.precios_al = p.precios_al
  // = lib/vendedor/vigencia-precios.ts: precios de más de 24 hs al capturar ⇒ no garantizados
  ped.precios_garantizados = !(p.precios_al && Date.parse(capturadoAt) - Date.parse(p.precios_al) > 24 * 3600e3)
  ped.capturado_at = capturadoAt
  let viaje
  if (p.viaje_id) {
    const v = S.viajes.find((x) => x.id === p.viaje_id)
    if (v && v.estado === "programado" && (!ped.viaje_id || ped.viaje_id === v.id)) { ped.viaje_id = v.id; viaje = { asignado: true } }
    else viaje = { asignado: false, motivo: !v ? "el viaje ya no está en tu calendario" : "el viaje ya salió: el pedido quedó sin viaje y lo asigna la oficina" }
  }
  return { pedido_id: ped.id, ...(viaje ? { viaje } : {}), numero_pedido: ped.numero_pedido, total: ped.total, creado, confirmado: p.confirmar !== false, sacados, afuera: [], renglones: ped.detalle.map((d) => ({ detalle_id: d.id, articulo_id: d.articulo_id, cantidad: d.cantidad })), ...(creado ? { estado: ped.estado } : {}), precios_verificados: true, replica: [parchePedido(ped.id), ...parcheCliente(p.cliente_id), ...(viaje?.asignado ? [parcheViaje(p.viaje_id)] : [])] }
}

// = pedido.en_vivo / pedido.descartar_vivo de lib/mobile/outbox/vendedor.ts (15/12/2026)
function guardarEnVivo(p, capturadoAt) {
  let ped = S.pedidos.find((x) => x.local_id === p.local_id || x.id === p.pedido_id) ?? abiertoCompartido(p.cliente_id)
  if (ped && !ped.local_id) ped.local_id = p.local_id
  if (ped?.estado === "eliminado") throw new Rechazo("La oficina eliminó este pedido: lo que cargaste sigue guardado en el equipo.", "PEDIDO_ELIMINADO")
  if (ped && ped.estado !== "en_venta" && ped.daniel_confirmo) { const e = new Rechazo(`Daniel ya confirmó el pedido Nº ${ped.numero_pedido}. Lo que te falte subir se suma al tocar Confirmar.`, "PEDIDO_TOMADO"); e.datos = { compartido: true, pedido_id: ped.id, numero_pedido: ped.numero_pedido, renglones: ped.detalle }; throw e }
  if (ped && ped.estado !== "en_venta") throw new Rechazo(`La oficina ya pasó este pedido a "${ped.estado}": lo que cambies llega al confirmar.`, "PEDIDO_TOMADO")
  const altas = p.cambios.filter((c) => c.cantidad > 0)
  if (!ped) {
    if (!altas.length) return { pedido_id: null, numero_pedido: null, renglones: [], sin_cotizar: [] }
    ped = { id: randomUUID(), local_id: p.local_id, numero_pedido: String(++S.numero).padStart(6, "0"), cliente_id: p.cliente_id, fecha: capturadoAt.slice(0, 10), estado: "en_venta", created_at: new Date().toISOString(), detalle: [], creaciones: 1 }
    S.pedidos.push(ped)
  }
  for (const c of p.cambios) {
    const d = ped.detalle.find((x) => x.articulo_id === c.articulo_id)
    if (!(c.cantidad > 0)) ped.detalle = ped.detalle.filter((x) => x !== d)
    else if (d) { d.cantidad = c.cantidad; d.subtotal = r2(d.precio_final * c.cantidad) }
    else ped.detalle.push(renglonMock(c.articulo_id, c.cantidad))
  }
  if (p.cond_cambio) for (const k of ["metodo_facturacion_pedido", "lista_precio_pedido_id", "bonif_pedido"]) ped[k] = p.cond?.[k] || null
  if (p.observaciones !== undefined) ped.observaciones = p.observaciones || null
  totalizar(ped)
  return { pedido_id: ped.id, ...(clienteDe(ped.cliente_id)?.compartido_con ? { compartido: true, replica: [parchePedido(ped.id)] } : {}), numero_pedido: ped.numero_pedido, sin_cotizar: [], renglones: ped.detalle.map((d) => { const a = S.f.articulos.find((x) => x.id === d.articulo_id); return { detalle_id: d.id, articulo_id: d.articulo_id, cantidad: d.cantidad, descripcion: a?.descripcion ?? null, sku: a?.sku ?? null, unidades_por_bulto: a?.unidades_por_bulto ?? null, imagen_url: a?.imagen_url ?? null } }) }
}
const renglonMock = (articulo_id, cantidad) => ({ id: randomUUID(), articulo_id, cantidad, precio_base: 100, precio_final: 100, subtotal: 100 * cantidad, es_bonificado: false, estado_item: "PENDIENTE", descuento_propio_pct: 0, bonif_viajante_pct: 0 })

const COLS_LISTAS = ["lista_precio_id", "metodo_facturacion", "lista_limpieza_id", "metodo_limpieza", "lista_perf0_id", "metodo_perf0", "lista_perf_plus_id", "metodo_perf_plus"]

const HANDLERS_RETIRO = {
  "retiro.registrar": (u, p) => {
    const b = billetera()[0]
    if (!(Number(p.monto) > 0)) throw new Rechazo("El monto del retiro tiene que ser mayor a 0")
    if (Number(p.monto) > b.balance + 0.005) throw new Rechazo(`Tenés $${b.balance} de efectivo en la mano: no podés retirar $${p.monto}.`)
    S.retiros.push({ monto: Number(p.monto), observaciones: p.observaciones || null })
    S.seq++
    return { retiro_id: randomUUID(), monto: Number(p.monto) }
  },
}

const HANDLERS = {
  ...HANDLERS_RETIRO,
  "pedido.crear": (u, p, m) => aplicarPedido({ ...p, pedido_id: null }, m.capturado_at),
  "pedido.editar": (u, p, m) => aplicarPedido(p, m.capturado_at),
  "pedido.en_vivo": (u, p, m) => guardarEnVivo(p, m.capturado_at),
  "pedido.descartar_vivo": (u, p) => {
    if (p.explicito !== true) throw new Rechazo("El pedido no se borró: falta la confirmación del vendedor")
    const ped = S.pedidos.find((x) => x.local_id === p.local_id || x.id === p.pedido_id)
    if (ped?.otros?.length) { ped.detalle = []; ped.local_id = null; totalizar(ped); return { replica: [parchePedido(ped.id)] } }
    if (ped && ped.estado !== "eliminado") { if (ped.estado !== "en_venta") throw new Rechazo(`La oficina ya pasó el pedido a "${ped.estado}": no se eliminó.`, "PEDIDO_TOMADO"); ped.estado = "eliminado" }
    return { replica: [{ dataset: "vendedor_pedidos", upserts: [], deletes: ped ? [ped.id] : [] }] }
  },
  "pedido.eliminar": (u, p) => {
    const ped = S.pedidos.find((x) => x.id === p.pedido_id)
    if (ped?.otros?.length) { ped.detalle = []; totalizar(ped) } else
    if (ped && ped.estado !== "eliminado") { if (!EDITABLES.includes(ped.estado)) throw new Rechazo(`El pedido ya está ${ped.estado} y no se puede eliminar.`); ped.estado = "eliminado" }
    return { replica: [parchePedido(p.pedido_id), ...(ped ? parcheCliente(ped.cliente_id) : [])] }
  },
  "cliente.crear": (u, p) => {
    if (!clienteDe(p.id)) {
      // = POST /api/vendedor/clientes (MOBILE.md §20 regla 4): CUIT repetido es válido, se crea igual
      const nombre = String(p.nombre || p.razon_social).trim()
      const lista = S.f.ficha.listas_precio.find((l) => l.id === p.lista_precio_id)
      S.clientes.push({ id: p.id, nombre, razon_social: p.razon_social || null, cuit: p.cuit || null, codigo_cliente: null, direccion: p.direccion || null, localidad: p.localidad || null, localidad_id: p.localidad_id || null, provincia: null, telefono: p.telefono || null, mail: p.mail || null, condicion_iva: p.condicion_iva || null, condicion_pago: p.condicion_pago || null, condicion_entrega: p.condicion_entrega || null, metodo_facturacion: p.metodo_facturacion || null, vendedor_id: S.f.vendedor.id, lista_precio_id: p.lista_precio_id || null, lista: lista ? { nombre: lista.nombre } : null, saldo_actual: 0, saldo_proyectado: 0, pagos_sin_rendir: 0, bonificaciones: { viajante: {}, mercaderia: {} },
        // Condición y forma de pago + CP (condiciones de pago, fase 4)
        ...Object.fromEntries(["condicion_pago_tipo", "plazo_dias", "forma_pago", "cheque_dias_desde", "cheque_dias_hasta", "codigo_postal"].map((k) => [k, p[k] ?? null])) })
      S.cc.set(p.id, { comprobantes: [], pagos: [], devoluciones: [], comprados: [], habituales: [] })
      S.f.precios_clientes.push({ id: p.id, cliente: { id: p.id, vendedor_id: S.f.vendedor.id, ...Object.fromEntries(COLS_LISTAS.map((k) => [k, p[k] || null])) }, condicionesProveedor: [], condicionesMarca: [], bonificaciones: [] })
    }
    return { cliente_id: p.id, replica: parcheCliente(p.id) }
  },
  "cliente.editar": (u, p) => {
    const c = clienteDe(p.cliente_id)
    if (!c) throw new Rechazo("El cliente ya no existe o no está asignado a vos.")
    const igual = (a, b) => String(a ?? "").trim() === String(b ?? "").trim()
    const pisados = []
    const pc = S.f.precios_clientes.find((x) => x.id === c.id)
    for (const [campo, v] of Object.entries(p.cambios)) {
      // Lista/método por segmento viven en la ficha de PRECIOS (la cartera no los trae)
      const fila = COLS_LISTAS.includes(campo) && pc ? pc.cliente : c
      if (igual(fila[campo], v.despues)) continue
      if (igual(fila[campo], v.antes)) { fila[campo] = v.despues || null; if (fila !== c && campo in c) c[campo] = v.despues || null }
      else pisados.push(campo)
    }
    if (pc) Object.assign(pc.cliente, { metodo_facturacion: pc.cliente.metodo_facturacion ?? c.metodo_facturacion, lista_precio_id: pc.cliente.lista_precio_id ?? c.lista_precio_id })
    c.lista = S.f.ficha.listas_precio.find((l) => l.id === c.lista_precio_id) ? { nombre: S.f.ficha.listas_precio.find((l) => l.id === c.lista_precio_id).nombre } : null
    if (pisados.length) throw new Rechazo(`Otra persona cambió ${pisados.join(", ")} mientras estabas sin señal: esos campos no se modificaron. Revisá la ficha.`)
    return { replica: parcheCliente(c.id) }
  },
  "cliente.bonificaciones": (u, p) => {
    const c = clienteDe(p.cliente_id)
    if (!c) throw new Rechazo("El cliente ya no existe.")
    c.bonificaciones = { viajante: { ...c.bonificaciones.viajante, ...p.viajante }, mercaderia: { ...c.bonificaciones.mercaderia, ...p.mercaderia } }
    const pc = S.f.precios_clientes.find((x) => x.id === c.id)
    if (pc) pc.bonificaciones = [...pc.bonificaciones.filter((b) => b.tipo !== "viajante"), ...Object.entries(c.bonificaciones.viajante).filter(([, v]) => v > 0).map(([segmento, porcentaje]) => ({ tipo: "viajante", segmento, porcentaje }))]
    return { replica: parcheCliente(c.id) }
  },
  "cobro.registrar": (u, p, m) => {
    if (RECHAZAR_COBROS) throw new Rechazo("el comprobante 0001-00001072 está anulado — no se puede cobrar")
    const totalMetodos = r2(p.metodos.reduce((s, x) => s + Number(x.monto || 0), 0))
    if (totalMetodos <= 0) throw new Rechazo("El cobro no tiene importe.")
    const suma = (l) => (l || []).reduce((s, x) => s + Number(x.monto || 0), 0)
    const esperado = r2(p.clientes.reduce((s, c) => s + suma(c.imputaciones) + suma(c.pedidos) + Number(c.pago_a_cuenta || 0) - Number(c.bonificacion_proyectada || 0) - Number(c.ajuste_redondeo || 0) - suma(c.creditos) - suma(c.devoluciones), 0))
    if (Math.abs(totalMetodos - esperado) > 0.01) throw new Rechazo(`Los métodos de pago ($${totalMetodos}) no coinciden con lo imputado ($${esperado})`)
    const pagos = []
    for (const c of p.clientes) {
      const cli = clienteDe(c.cliente_id), k = S.cc.get(c.cliente_id)
      if (!cli || !k) throw new Rechazo("Cliente inexistente")
      for (const i of c.imputaciones || []) { const comp = k.comprobantes.find((x) => x.id === i.comprobante_id); if (!comp) throw new Rechazo("Comprobante inexistente"); comp.en_cobro = r2(comp.en_cobro + Number(i.monto)) }
      for (const x of c.pedidos || []) { const ped = S.pedidos.find((q) => q.id === x.pedido_id); if (ped) { ped.anticipo_pago_id = m.idempotency_key; ped.pago_contado_10 = !!x.contado } }
      for (const d of c.devoluciones || []) { const dev = k.devoluciones.find((x) => x.id === d.devolucion_id); if (dev) dev.restante = Math.max(0, r2(dev.restante - Number(d.monto))) }
      const efectivo = r2(p.metodos.filter((x) => x.tipo === "efectivo").reduce((s, x) => s + Number(x.monto), 0))
      const transf = r2(p.metodos.filter((x) => x.tipo === "transferencia" || x.tipo === "deposito" || (x.tipo === "cheque" && x.es_echeq)).reduce((s, x) => s + Number(x.monto), 0))
      const pago = { id: randomUUID(), fecha_pago: hoy(), monto: totalMetodos, efectivo, transf, estado: "pendiente_rendicion", forma_pago: [...new Set(p.metodos.map((x) => x.tipo))].join(" + "), verificado: false, eliminable: true, cliente_nombre: cli.nombre, imputaciones: c.imputaciones || [] }
      k.pagos.unshift(pago)
      cli.pagos_sin_rendir++
      cli.saldo_proyectado = r2(cli.saldo_proyectado - (suma(c.imputaciones) + suma(c.pedidos) + Number(c.pago_a_cuenta || 0) - suma(c.creditos) - suma(c.devoluciones)))
      pagos.push({ pago_id: pago.id, cliente_id: cli.id, monto: totalMetodos, estado: "pendiente_rendicion" })
    }
    return { success: true, pagos, replica: p.clientes.flatMap((c) => parcheCliente(c.cliente_id)) }
  },
  // Consulta BCRA en segundo plano (lib/mobile/outbox/bcra.ts). /__mock/bcra?modo=apto|riesgo|caido
  "bcra.consultar": (u, p) => {
    const cheque = { banco: p.banco ?? null, numero_cheque: p.numero_cheque ?? null, monto: p.monto ?? null, cliente_nombre: p.cliente_nombre ?? null }
    const consultado_at = new Date().toISOString()
    if (MODO_BCRA === "caido") return { veredicto: "sin_respuesta", titulo: "⚠️ No se pudo consultar el BCRA — verificá el cheque a mano", detalle: ["El BCRA no respondió a tiempo"], mismoBanco: false, cheque, consultado_at }
    if (MODO_BCRA === "riesgo") return { veredicto: "riesgo", titulo: "⛔ BCRA: Situación 3 — riesgo medio — evaluá si aceptás el cheque", detalle: [`DEMO SA (${(p.cuits[0] || "").replace(/D/g, "")}): Situación 3 — riesgo medio`, `🚨 La deuda (situación 3) es en BANCO MACRO S.A., el MISMO banco que emitió el cheque.`], mismoBanco: true, cheque, consultado_at }
    return { veredicto: "apto", titulo: "✅ BCRA: se puede aceptar — sin antecedentes", detalle: [], mismoBanco: false, cheque, consultado_at }
  },
  "cobro.anular": (u, p) => {
    const k = S.cc.get(p.cliente_id), cli = clienteDe(p.cliente_id)
    const pago = k?.pagos.find((x) => x.id === p.pago_id)
    if (pago && pago.estado !== "anulado") {
      if (pago.estado !== "pendiente_rendicion") throw new Rechazo("El cobro ya fue rendido: no se puede eliminar.")
      pago.estado = "anulado"; pago.eliminable = false
      for (const i of pago.imputaciones) { const comp = k.comprobantes.find((x) => x.id === i.comprobante_id); if (comp) comp.en_cobro = Math.max(0, r2(comp.en_cobro - Number(i.monto))) }
      cli.pagos_sin_rendir = Math.max(0, cli.pagos_sin_rendir - 1)
      cli.saldo_proyectado = r2(cli.saldo_proyectado + pago.imputaciones.reduce((s, i) => s + Number(i.monto), 0))
    }
    return { replica: parcheCliente(p.cliente_id) }
  },
  "devolucion.registrar": (u, p) => {
    const k = S.cc.get(p.cliente_id)
    if (!k) throw new Rechazo("Cliente inexistente")
    let d = k.devoluciones.find((x) => x.id === p.id)
    if (!d) {
      const total = r2(p.items.reduce((s, i) => s + Number(i.cantidad) * Number(i.precio_venta_original), 0))
      d = { id: p.id, numero_devolucion: `DEV-${String(k.devoluciones.length + 43).padStart(5, "0")}`, pedido_id: p.pedido_id || null, monto_total: total, restante: total, created_at: new Date().toISOString(), altas: 0 }
      k.devoluciones.unshift(d)
    }
    d.altas = (d.altas || 0) + 1
    return { devolucion_id: d.id, numero_devolucion: d.numero_devolucion, replica: parcheCliente(p.cliente_id) }
  },
  "viaje.crear": (u, p) => {
    if (!S.viajes.find((v) => v.id === p.id)) throw new Rechazo("Los viajes los programa la oficina: actualizá la app y cargá los pedidos desde el viaje del calendario.")
    if (!S.viajes.find((v) => v.id === p.id)) {
      const zonas = S.f.zonas.filter((z) => p.zona_ids.includes(z.id)).map(({ id, nombre }) => ({ id, nombre }))
      if (zonas.length !== p.zona_ids.length) throw new Rechazo("Alguna de las zonas no existe.")
      S.viajes.unshift({ id: p.id, nombre: p.nombre || `Levantamiento ${zonas.map((z) => z.nombre).join(" + ")} · ${p.fecha_inicio}`, estado: "en_curso", fecha_inicio: p.fecha_inicio, fecha_fin_estimada: p.fecha_fin_estimada || null, zonas, cliente_ids: S.clientes.slice(0, 12).map((c) => c.id), no_va: new Set() })
    }
    return { viaje_id: p.id, replica: [parcheViaje(p.id)] }
  },
  "viaje.cliente_no_va": (u, p) => { const v = S.viajes.find((x) => x.id === p.viaje_id); if (!v) throw new Rechazo("Viaje inexistente o no asignado a vos."); if (p.no_va) v.no_va.add(p.cliente_id); else v.no_va.delete(p.cliente_id); return { replica: [parcheViaje(v.id)] } },
  "viaje.estado": (u, p) => { const v = S.viajes.find((x) => x.id === p.viaje_id); if (!v) throw new Rechazo("Viaje inexistente o no asignado a vos."); v.estado = p.estado; return { replica: [parcheViaje(v.id)] } },
}

// ─── HTTP ───────────────────────────────────────────────────────────────────
const usuarioDe = (token) => {
  const m = /^mock\.(.+)$/.exec(token || "")
  if (!m) return null
  const email = Buffer.from(m[1], "base64url").toString()
  return { id: uid(parseInt(createHash("sha1").update(email).digest("hex").slice(0, 8), 16) % 1e9), email, nombre: email.split("@")[0].replace(/^./, (c) => c.toUpperCase()) }
}
const sesion = (email) => {
  const t = `mock.${Buffer.from(email).toString("base64url")}`
  const u = usuarioDe(t)
  return { access_token: t, refresh_token: t, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: u.id, email, nombre: u.nombre }, roles: ["vendedor"] }
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x")
  const cors = { "Access-Control-Allow-Origin": req.headers.origin || "*", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Device-Id, X-App-Version, X-App-Version-Code", "Access-Control-Max-Age": "86400" }
  const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors }); res.end(JSON.stringify(body)) }
  let raw = ""
  for await (const ch of req) raw += ch
  const body = raw && (req.headers["content-type"] || "").includes("json") ? JSON.parse(raw) : null

  // Actualización con un botón (/__mock/actualizacion, /__mock/apk, /api/mobile/actualizacion)
  if ((url.pathname.startsWith("/__mock/") || S.red) && (await atenderActualizacion(url, req, res, json, cors))) return
  // Hacer sonar un equipo (/api/mobile/dispositivos…, /__mock/sonar)
  if ((url.pathname.startsWith("/__mock/") || S.red) && atenderSonar(url, req, json, body)) return
  if (url.pathname.startsWith("/__mock/")) {
    if (url.pathname === "/__mock/red") S.red = url.searchParams.get("on") !== "0"
    if (url.pathname === "/__mock/reset") reset()
    // Descuentos del cliente y lista del viajante (03/11/2026): ?bonif=<n° de cliente>&sinlista=<n° de cliente>
    // El viajante impone Neco; "sinlista" queda sin lista y en Presupuesto (caso GRECO);
    // "bonif" lleva 10 % viajante y 10 % mercadería en perfumería plus.
    if (url.pathname === "/__mock/escenario-descuentos") {
      const neco = S.f.precios_listas.find((l) => l.codigo === "neco")
      Object.assign(S.f.vendedor, { lista_precio_id: neco?.id ?? null, lista_nombre: neco ? "Neco" : null })
      const pcSin = S.f.precios_clientes[Number(url.searchParams.get("sinlista") ?? 1)]
      if (pcSin) {
        for (const k of COLS_LISTAS) pcSin.cliente[k] = null
        pcSin.cliente.metodo_facturacion = "Presupuesto"
        const c = S.clientes.find((x) => x.id === pcSin.id)
        if (c) Object.assign(c, { lista_precio_id: null, lista: null, metodo_facturacion: "Presupuesto" })
      }
      const pcB = S.f.precios_clientes[Number(url.searchParams.get("bonif") ?? 0)]
      if (pcB) pcB.bonificaciones = [{ tipo: "viajante", segmento: "perf_plus", porcentaje: 10 }, { tipo: "mercaderia", segmento: "perf_plus", porcentaje: 10 }]
      S.seq++
      return json(200, { vendedor: S.f.vendedor.nombre, sin_lista: pcSin?.id, bonif: pcB?.id })
    }
    if (url.pathname === "/__mock/otro") {
      const c = S.clientes[0], accion = url.searchParams.get("accion")
      let ped = abiertoCompartido(c.id)
      if (accion === "carga") {
        if (!ped) { ped = { id: randomUUID(), local_id: null, numero_pedido: String(++S.numero).padStart(6, "0"), cliente_id: c.id, fecha: hoy(), estado: "en_venta", created_at: new Date().toISOString(), detalle: [], creaciones: 1 }; S.pedidos.push(ped) }
        const a = S.f.articulos.find((x) => x.sku === url.searchParams.get("sku")) ?? S.f.articulos[0]
        ped.otros = [...(ped.otros || []).filter((o) => o.articulo_id !== a.id), { articulo_id: a.id, cantidad: Number(url.searchParams.get("n")) || 6 }]
      }
      if (accion === "confirma") { ped.daniel_confirmo = true; if (ped.estado === "en_venta") ped.estado = "pendiente" }
      if (accion === "descarta") { ped.otros = []; if (!ped.detalle.length) ped.estado = "eliminado" }
      totalizar(ped)
      S.seq++
    }
    // La oficina toca el último pedido: /__mock/oficina?accion=agregar|eliminar|tomar
    if (url.pathname === "/__mock/oficina") {
      const ped = S.pedidos.at(-1), accion = url.searchParams.get("accion")
      if (accion === "agregar") ped.detalle.push(renglonMock(S.f.articulos.find((a) => !ped.detalle.some((d) => d.articulo_id === a.id)).id, 7))
      if (accion === "eliminar") ped.estado = "eliminado"
      if (accion === "tomar") ped.estado = "pendiente"
    }
    if (url.pathname === "/__mock/rechazar-cobros") RECHAZAR_COBROS = url.searchParams.get("on") !== "0"
    if (url.pathname === "/__mock/rechazar-pedidos") RECHAZAR_PEDIDOS = url.searchParams.get("on") !== "0"
    if (url.pathname === "/__mock/demora") DEMORA_OUTBOX = Number(url.searchParams.get("ms")) || 0
    if (url.pathname === "/__mock/bcra") MODO_BCRA = url.searchParams.get("modo") || "apto"
    if (url.pathname === "/__mock/ocr") MODO_OCR = url.searchParams.get("modo") || "ok"
    if (url.pathname === "/__mock/precio") {
      const a = S.f.precios_articulos.find((x) => x.sku === url.searchParams.get("sku"))
      if (a) { a.precio_base = Number(url.searchParams.get("base")); S.seq++ }
    }
    if (url.pathname === "/__mock/estado-pedido") { const p = S.pedidos.find((x) => x.numero_pedido === url.searchParams.get("numero")); if (p) {
      p.estado = url.searchParams.get("estado")
      // facturado (= ERP): el pedido tiene su factura; ?debe= deja un saldo parcial (caso V2 del 21/10)
      if (p.estado === "facturado") {
        p.facturado = true
        const k = S.cc.get(p.cliente_id)
        const debe = url.searchParams.has("debe") ? Number(url.searchParams.get("debe")) : p.total
        if (k && !k.comprobantes.some((x) => x.pedido_id === p.id)) k.comprobantes.push({ id: randomUUID(), tipo_comprobante: "FA", numero_comprobante: `0001-9${p.numero_pedido}`, fecha: p.fecha, total_factura: p.total, saldo_pendiente: r2(debe), estado_pago: "parcial", pedido_id: p.id, en_cobro: 0, en_cobro_contado: 0, nc_contado: r2(p.total * 0.1) })
      }
      S.seq++
    } }
    return json(200, {
      red: S.red, seq: S.seq,
      pedidos: S.pedidos.map((p) => ({ numero: p.numero_pedido, local_id: p.local_id, estado: p.estado, cliente: clienteDe(p.cliente_id)?.nombre, total: p.total, creaciones: p.creaciones, precios_garantizados: p.precios_garantizados, precios_al: p.precios_al, capturado_at: p.capturado_at, renglones: p.detalle.map((d) => `${d.cantidad} x ${d.precio_final}`) })),
      cobros: [...S.cc.entries()].flatMap(([cid, k]) => k.pagos.map((p) => ({ cliente: clienteDe(cid)?.nombre, monto: p.monto, estado: p.estado, forma: p.forma_pago }))),
      devoluciones: [...S.cc.values()].flatMap((k) => k.devoluciones.map((d) => ({ numero: d.numero_devolucion, total: d.monto_total, restante: d.restante, altas: d.altas }))),
      viajes: S.viajes.map((v) => ({ nombre: v.nombre, estado: v.estado, fecha: v.fecha, pedidos: S.pedidos.filter((p) => p.viaje_id === v.id).map((p) => p.numero_pedido) })),
      clientes_nuevos: S.clientes.length - FIX.clientes.length,
      claves: [...S.claves.values()].map((c) => ({ tipo: c.tipo, estado: c.body.estado, aplicaciones: c.aplicaciones, recibidas: c.recibidas })),
      ultimasOperaciones: S.log.slice(-20),
    })
  }
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end() }
  if (!S.red) return req.socket.destroy() // sin señal: la app ve un error de red

  // = /api/comprobantes-venta/:id/pdf y /api/remitos/:id/pdf (en el ERP redirigen a la URL firmada del bucket)
  const mPdf = /^\/api\/(comprobantes-venta|remitos)\/([^/]+)\/pdf$/.exec(url.pathname)
  if (mPdf) {
    const texto = `GM - ${mPdf[1] === "remitos" ? "Remito" : "Comprobante"} ${mPdf[2].slice(0, 8)} (mock)`
    const cuerpo = `BT /F1 18 Tf 50 750 Td (${texto}) Tj ET`
    const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${cuerpo.length} >>\nstream\n${cuerpo}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    let pdf = "%PDF-1.4\n"; const offs = []
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
    const xref = pdf.length
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
    res.writeHead(200, { ...cors, "Content-Type": "application/pdf" })
    return res.end(pdf)
  }
  if (url.pathname === "/api/mobile/auth/login") return body?.email && body?.password ? json(200, sesion(String(body.email).toLowerCase())) : json(400, { error: "Faltan datos de ingreso." })
  if (url.pathname === "/api/mobile/auth/refresh") { const u = usuarioDe(body?.refresh_token); return u ? json(200, sesion(u.email)) : json(401, { error: "La sesión expiró." }) }
  if (url.pathname === "/api/mobile/auth/logout") return json(200, { ok: true })

  const u = usuarioDe((req.headers.authorization || "").replace(/^Bearer /, ""))
  if (!u) return json(401, { error: "No autorizado." })

  if (url.pathname === "/api/mobile/sync/estado") return json(200, { server_time: new Date().toISOString(), cambios_seq: String(S.seq), protocolo: 1 })
  const ds = /^\/api\/mobile\/sync\/(.+)$/.exec(url.pathname)?.[1]
  if (ds) {
    if (!DATASETS[ds]) return json(404, { error: `Dataset desconocido: ${ds}` })
    const filas = DATASETS[ds](u).filter(Boolean)
    const ids = (url.searchParams.get("ids") || "").split(",").filter(Boolean)
    if (ids.length) {
      if (!PARCIALES.has(ds)) return json(400, { error: "Este dataset no admite refresco parcial." })
      const upserts = filas.filter((f) => ids.includes(f.id))
      return json(200, { dataset: ds, generado_at: new Date().toISOString(), upserts, deletes: ids.filter((id) => !upserts.some((f) => f.id === id)) })
    }
    const hash = createHash("sha1").update(JSON.stringify(filas)).digest("base64url").slice(0, 27)
    const mismo = (url.searchParams.get("cursor") || "").endsWith(hash)
    return json(200, { dataset: ds, modo: "snapshot", cursor: `s:${hash}`, generado_at: new Date().toISOString(), sin_cambios: mismo, upserts: mismo ? [] : filas, deletes: [] })
  }
  if (url.pathname === "/api/mobile/outbox") {
    if (DEMORA_OUTBOX) await new Promise((r) => setTimeout(r, DEMORA_OUTBOX))
    const m = body
    const hash = JSON.stringify([m.tipo, m.payload])
    const previa = S.claves.get(m.idempotency_key)
    if (previa) {
      previa.recibidas++
      if (previa.hash !== hash) return json(409, { error: "Misma clave, otro contenido", reintentable: false })
      return json(previa.status, previa.body.estado === "aplicado" ? { ...previa.body, estado: "duplicado" } : previa.body)
    }
    const h = HANDLERS[m.tipo]
    if (!h) return json(422, { estado: "rechazado", error: `Operación desconocida: ${m.tipo}` })
    let status = 200, out
    try { out = { estado: "aplicado", resultado: h(u, m.payload, m) }; S.seq++ } catch (e) {
      if (!(e instanceof Rechazo)) { console.error(e); return json(503, { error: "Error transitorio" }) }
      status = 422; out = { estado: "rechazado", error: e.message, ...(e.codigo ? { codigo: e.codigo } : {}), ...(e.datos ? { datos: e.datos } : {}) }
    }
    S.claves.set(m.idempotency_key, { hash, status, body: out, aplicaciones: 1, recibidas: 1, tipo: m.tipo })
    S.log.push(`${u.nombre} ${m.tipo} → ${out.estado}${out.error ? `: ${out.error}` : ""}`)
    return json(status, out)
  }
  // Foto de cheque: la app crea la fila al instante y llama acá en segundo plano. /__mock/ocr?modo=ok|lento|caido|sin_datos
  if (url.pathname === "/api/pagos-clientes/ocr") {
    if (MODO_OCR === "caido") return json(500, { error: "GEMINI_API_KEY no configurado" })
    await new Promise((r) => setTimeout(r, MODO_OCR === "lento" ? 8000 : 1500))
    const foto = { url: "https://placehold.co/640x300/e2e8f0/475569.png?text=Cheque+(mock)", nombre: "cheque.jpg" }
    if (MODO_OCR === "sin_datos") return json(200, { success: true, resultados: [], total_encontrados: 0, archivos: [foto], archivos_por_indice: [foto], saneados: [], errores: ["cheque.jpg: no se detectaron datos"] })
    const venc = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
    const cheque = MODO_OCR === "sin_cuit"
      ? { tipo: "cheque", monto: 421100, banco: "Santander", numero_cheque: "11400261", cuits_titulares: [], descartados: { fecha_cheque: "27 de xyz de 2026" }, no_encontrados: ["cuit_emisor"] }
      : { tipo: "cheque", monto: 150000, banco: "Banco Macro", numero_cheque: "00098765", fecha_cheque: venc, cuit_emisor: "20-12345678-6", cuits_titulares: ["20-12345678-6"] }
    return json(200, { success: true, resultados: [{ ...cheque, banco_emisor: cheque.banco, archivo_index: 0 }], total_encontrados: 1, archivos: [foto], archivos_por_indice: [foto], saneados: [{ ...cheque, archivo_index: 0 }] })
  }
  // Online-only
  if (url.pathname === "/api/viajante/rendir") return json(201, { success: true, rendicion_id: randomUUID(), estado: "abierta", efectivo_declarado: body?.efectivo_declarado ?? 0, efectivo_registrado: 0, diferencia: 0, cantidad_pagos: (body?.pago_ids || []).length })
  if (url.pathname.startsWith("/api/bcra/deudor/")) return json(200, { cuit: url.pathname.split("/").pop(), denominacion: "DEMO SA", situacion_max: 1, sin_antecedentes: true, apto: true, entidades: [] })
  json(404, { error: "No existe en el mock" })
}).listen(PUERTO, () => console.log(`Mock del ERP para la app Vendedor en http://localhost:${PUERTO} · ${FIX.articulos.length} artículos · ${FIX.clientes.length} clientes ${existsSync(RUTA_FIXTURE) ? "(fixture real)" : "(sintético: corré fixture-vendedor.mjs para el catálogo real)"}`))
