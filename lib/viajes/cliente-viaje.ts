import type { SupabaseClient } from "@supabase/supabase-js"
import { creditosAplicadosA, ESTADOS_DEVOLUCION_EN_PROCESO, getSaldosCliente, saldoDeParada } from "@/lib/cuenta-corriente/saldo"
import { valorarDevoluciones } from "@/lib/cobranzas/valorar-devoluciones"
import { MOTIVO_QUITADA } from "./devolucion-editar"
import { valorPorRenglon } from "./valor-renglon"
import { enCobroPorComprobante } from "@/lib/cobranzas/en-cobro"
import { bonificacionPendientePorComprobante } from "@/lib/cobranzas/bonif-pendiente"
import { sinPedidosVacios } from "@/lib/pedidos/sin-mercaderia"
import { comprobantesAplicados } from "@/lib/pedidos/ajuste-devoluciones"

// Ficha de UN cliente dentro de un viaje de reparto: lo que ve el chofer al bajar
// del camión (pedido con renglones, comprobantes pendientes, devoluciones y cobros
// de este viaje, saldos). Extraído de GET /api/chofer/viaje/[id]/cliente/[clienteId]
// para compartirlo con la réplica de la app Chofer (lib/mobile/sync/chofer.ts): la
// route llama a esta misma función.

export interface ClienteViaje {
  cliente: any
  pedido: {
    id: string
    numero: string
    fecha: string
    estado: string
    total: number
    bultos: number
    observaciones: string | null
    detalle: any[]
  } | null
  comprobantes_pendientes: any[]
  devoluciones: any[]
  pagos_registrados: any[]
  /** Cobros del cliente SIN confirmar que no son de este viaje (oficina, vendedor u otro viaje): explican el saldo proyectado */
  cobros_sin_confirmar: Array<{ id: string; monto: number; created_at: string; origen: "viaje" | "oficina" }>
  /** Devoluciones en proceso de OTROS viajes (ya descuentan del proyectado): explican el saldo anterior */
  otras_devoluciones: Array<{ id: string; numero_devolucion: string; estado: string; valor: number; created_at: string }>
  resumen: {
    saldo_anterior: number
    saldo_real: number
    saldo_proyectado: number
    pendiente_verificacion: number
    total_pedido: number
    total_devuelto: number
    total_cobrado: number
    total_a_cobrar: number
    ya_cobrado: boolean
  }
  viaje_estado: string
}

/** `timestamp` sin zona (la base lo guarda en UTC) → ISO con Z: si no, el equipo lo lee como hora local. */
export const comoUtc = (s: string | null | undefined) => (s && !/(Z|[+-]\d\d:?\d\d)$/.test(s) ? `${s}Z` : s)

export async function cargarClienteViaje(supabase: SupabaseClient, viajeId: string, clienteId: string, viajeEstado: string): Promise<ClienteViaje> {
  // Pedidos del viaje para este cliente. Pueden ser VARIOS (dos pedidos del mismo cliente en la
  // parada) o ninguno (cliente agregado a un cobro conjunto, o parada "solo cobrar"): antes se leía
  // con maybeSingle() y con dos pedidos la ficha quedaba sin pedido NI nombre del cliente.
  const [{ data: pedidosCli }, { data: cli }] = await Promise.all([
    supabase
      .from("pedidos")
      .select("id, numero_pedido, fecha, estado, total, bultos, observaciones")
      .eq("viaje_id", viajeId)
      .eq("cliente_id", clienteId)
      .neq("estado", "eliminado")
      .order("numero_pedido", { ascending: true }),
    supabase.from("clientes").select("nombre, razon_social, nombre_razon_social, direccion, telefono, cuit, condicion_pago").eq("id", clienteId).maybeSingle(),
  ])
  const pedidos = pedidosCli || []
  const cliente = cli
    ? {
        nombre: cli.nombre || cli.nombre_razon_social || cli.razon_social || null,
        razon_social: cli.razon_social || cli.nombre_razon_social || null,
        direccion: cli.direccion,
        telefono: cli.telefono,
        cuit: cli.cuit,
        condicion_pago: cli.condicion_pago,
      }
    : null

  // Detalle de los pedidos (artículos), con el pedido de cada renglón
  let pedido_detalle: any[] = []
  if (pedidos.length) {
    const { data: detalle } = await supabase
      .from("pedidos_detalle")
      .select(`
        id, pedido_id, cantidad, precio_final, subtotal, es_bonificado,
        articulo_id, articulos(sku, descripcion, unidades_por_bulto)
      `)
      .in("pedido_id", pedidos.map((p) => p.id))
    pedido_detalle = detalle || []
  }
  // La ficha muestra UN "pedido": con varios, se presentan juntos (números unidos, totales sumados)
  const pedido = pedidos.length
    ? {
        id: pedidos[0].id,
        numero_pedido: pedidos.map((p) => p.numero_pedido).join(" + "),
        fecha: pedidos[0].fecha,
        estado: pedidos[0].estado,
        total: pedidos.reduce((s, p) => s + (Number(p.total) || 0), 0),
        bultos: pedidos.reduce((s, p) => s + (Number(p.bultos) || 0), 0),
        observaciones: pedidos.map((p) => p.observaciones).filter(Boolean).join(" · ") || null,
      }
    : null

  // Comprobantes pendientes del cliente (saldo anterior)
  const { data: comprobantes } = await supabase
    .from("comprobantes_venta")
    .select("id, tipo_comprobante, numero_comprobante, fecha, total_factura, saldo_pendiente")
    .eq("cliente_id", clienteId)
    .gt("saldo_pendiente", 0)
    // Un comprobante anulado no se cobra (mismo filtro que vendedor y ERP)
    .is("anulado_en", null)
    .neq("estado_pago", "anulado")
    .order("fecha", { ascending: true })

  // Cobros ya registrados del chofer para este cliente en este viaje
  const { data: pagos_registrados } = await supabase
    .from("pagos_clientes")
    // idempotency_key: la app reconoce su propio cobro cuando la hoja llega antes de que
    // la operación salga de la cola (si no, lo mostraba dos veces unos segundos)
    .select("id, monto, estado, created_at, idempotency_key")
    .eq("viaje_id", viajeId)
    .eq("cliente_id", clienteId)
    .in("estado", ["pendiente_rendicion", "pendiente", "confirmado"]) // "pendiente" = transferencia de la calle a confirmar en /caja (#35)

  // Devoluciones registradas en este viaje para este cliente
  const { data: devolucionesTodas } = await supabase
    .from("devoluciones")
    .select(`
      id, numero_devolucion, monto_total, estado, pedido_id, motivo_rechazo,
      devoluciones_detalle(
        id, articulo_id, cantidad, precio_venta_original, motivo, es_vendible, condicion, comprobante_venta_id, estado_renglon,
        articulos(sku, descripcion)
      )
    `)
    .eq("viaje_id", viajeId)
    .eq("cliente_id", clienteId)
  // Las que el chofer quitó enteras (devolucion-editar.ts) no se muestran
  const devoluciones = (devolucionesTodas || []).filter((d: any) => d.motivo_rechazo !== MOTIVO_QUITADA)

  // Lo que explica el saldo y no es de este viaje (pedido del dueño, 21/10/2026: el chofer no podía
  // reconciliar "saldo anterior" con lo que veía): cobros sin confirmar de oficina/vendedor/otro
  // viaje y devoluciones en proceso de otros viajes, valuadas con la regla única.
  const [{ data: cobrosAjenos }, { data: devsAjenas }] = await Promise.all([
    supabase
      .from("pagos_clientes")
      .select("id, monto, created_at, viaje_id")
      .eq("cliente_id", clienteId)
      .in("estado", ["pendiente", "pendiente_rendicion"])
      .or(`viaje_id.is.null,viaje_id.neq.${viajeId}`)
      .order("created_at", { ascending: false }),
    supabase
      .from("devoluciones")
      .select("id, numero_devolucion, estado, monto_total, created_at, viaje_id, observaciones")
      .eq("cliente_id", clienteId)
      .in("estado", ESTADOS_DEVOLUCION_EN_PROCESO as unknown as string[])
      .or(`viaje_id.is.null,viaje_id.neq.${viajeId}`)
      .order("created_at", { ascending: false }),
  ])
  const valoresAjenas = (devsAjenas || []).length ? await valorarDevoluciones(supabase, { clienteId, devolucionIds: (devsAjenas || []).map((d: any) => d.id) }).catch(() => new Map()) : new Map()
  const cobros_sin_confirmar = (cobrosAjenos || []).map((p: any) => ({ id: p.id, monto: Number(p.monto) || 0, created_at: comoUtc(p.created_at) || String(p.created_at), origen: p.viaje_id ? ("viaje" as const) : ("oficina" as const) }))
  // P2-43: las ya aplicadas en la refacturación de su pedido no son crédito (valen 0)
  const otras_devoluciones = (devsAjenas || []).filter((d: any) => !comprobantesAplicados(d.observaciones).size || ((valoresAjenas.get(d.id) as any)?.total ?? 0) > 0.005).map((d: any) => ({ id: d.id, numero_devolucion: d.numero_devolucion, estado: d.estado, valor: Math.round(((valoresAjenas.get(d.id) as any)?.total ?? Number(d.monto_total) ?? 0) * 100) / 100, created_at: comoUtc(d.created_at) || String(d.created_at) }))

  // Saldos desde la FUENTE ÚNICA (lib/cuenta-corriente/saldo.ts): real y
  // proyectado del cliente, y el proyectado SIN lo de este viaje para el saldo
  // anterior (misma fórmula que la hoja de ruta: saldoDeParada).
  const pedidoIdsViaje = pedidos.map((p) => p.id)
  const [saldos, saldosSinViaje, { data: compsViaje }] = await Promise.all([
    getSaldosCliente(supabase, clienteId),
    getSaldosCliente(supabase, clienteId, { excluirViajeId: viajeId }),
    pedidoIdsViaje.length
      ? supabase
          .from("comprobantes_venta")
          .select("id, pedido_id, total_factura, saldo_pendiente")
          .in("pedido_id", pedidoIdsViaje)
          .in("tipo_comprobante", ["FA", "FB", "FC", "PRES", "ND", "NDA", "NDB", "NDC"])
          .is("anulado_en", null)
          .neq("estado_pago", "anulado")
      : Promise.resolve({ data: [] as any[] }),
  ])

  // Valor de cada devolución EN UN COBRO (regla única valor-devolucion:
  // precio de factura, neto del 10% si la factura fue contado) + lo ya
  // descontado en cobros anteriores (anti doble uso).
  const devIds = (devoluciones || []).map((d: any) => d.id)
  const [valores, { data: descuentosPrevios }] = await Promise.all([
    valorarDevoluciones(supabase, { clienteId, devolucionIds: devIds }),
    devIds.length
      ? supabase.from("devoluciones_descuentos").select("devolucion_id, monto").in("devolucion_id", devIds)
      : Promise.resolve({ data: [] as any[] }),
  ])
  const descontadoDe = new Map<string, number>()
  for (const u of descuentosPrevios || [])
    descontadoDe.set(u.devolucion_id, (descontadoDe.get(u.devolucion_id) || 0) + Number(u.monto))
  const devolucionesValoradas = (devoluciones || []).map((d: any) => {
    const v = valores.get(d.id)
    const valorTotal = v?.total ?? (Number(d.monto_total) || 0)
    const descontado = Math.round((descontadoDe.get(d.id) || 0) * 100) / 100
    return {
      ...d,
      // Lo que descuenta cada renglón (app Chofer: una línea por artículo). Rechazados: sin valor
      devoluciones_detalle: (d.devoluciones_detalle || []).map((x: any) => {
        const i = v ? v.renglones.findIndex((r) => r.id === x.id) : -1
        return i < 0 ? x : { ...x, valor: valorPorRenglon(v!.valor, v!.renglones.map((r) => !!r.origen.fiscal))[i] }
      }),
      aplica_10: v?.aplica_10 ?? false,
      valor_total: valorTotal,
      valor_descontado: descontado,
      // Lo que se puede descontar en ESTE cobro (coincide con la NC futura)
      valor_cobro: Math.max(0, Math.round((valorTotal - descontado) * 100) / 100),
    }
  })
  // Devuelto en este viaje = valor de las devoluciones en proceso (las mismas
  // que el proyectado deja afuera con excluirViajeId)
  const enProceso = new Set<string>(ESTADOS_DEVOLUCION_EN_PROCESO)
  const total_devuelto = Math.round(
    devolucionesValoradas.filter((d: any) => enProceso.has(d.estado)).reduce((s, d: any) => s + d.valor_total, 0) * 100,
  ) / 100
  // Lo de este viaje: comprobantes si el pedido está facturado, si no el total del pedido
  const compsPorPedido = new Map<string, any[]>()
  for (const c of compsViaje || []) {
    if (!compsPorPedido.has(c.pedido_id)) compsPorPedido.set(c.pedido_id, [])
    compsPorPedido.get(c.pedido_id)!.push(c)
  }
  // P2-28: total − créditos ya aplicados (10 % contado, NC de devolución), igual que la hoja
  const creditosDe = await creditosAplicadosA(supabase, (compsViaje || []).map((k: any) => k.id))
  const totalViaje = pedidos.reduce((s, p) => {
    const cs = compsPorPedido.get(p.id)
    return s + (cs?.length ? cs.reduce((x, k) => x + (Number(k.total_factura) || 0) - (creditosDe.get(k.id) ?? 0), 0) : Number(p.total) || 0)
  }, 0)
  const propioEnLibro = (compsViaje || []).reduce((s, k: any) => s + (Number(k.saldo_pendiente) || 0), 0)
  const { saldo_anterior, total_a_cobrar } = saldoDeParada({
    saldos: saldosSinViaje,
    propioEnLibro,
    totalViaje,
    devueltoViaje: total_devuelto,
  })
  const total_cobrado = (pagos_registrados || []).reduce((s, p) => s + Number(p.monto), 0)

  return {
    cliente,
    pedido: pedido
      ? {
          id: pedido.id,
          numero: pedido.numero_pedido,
          fecha: pedido.fecha,
          estado: pedido.estado,
          total: Number(pedido.total),
          bultos: pedido.bultos,
          observaciones: pedido.observaciones,
          detalle: pedido_detalle,
        }
      : null,
    comprobantes_pendientes: comprobantes || [],
    devoluciones: devolucionesValoradas,
    pagos_registrados: (pagos_registrados || []).map((p) => ({ ...p, created_at: comoUtc(p.created_at) })),
    cobros_sin_confirmar,
    otras_devoluciones,
    resumen: {
      saldo_anterior,
      saldo_real: saldos.saldo_real,
      saldo_proyectado: saldos.saldo_proyectado,
      pendiente_verificacion: saldos.pendiente_verificacion,
      total_pedido: Number(pedido?.total) || 0,
      total_devuelto,
      total_cobrado,
      total_a_cobrar,
      ya_cobrado: total_cobrado > 0,
    },
    viaje_estado: viajeEstado,
  }
}

// ─── Lo que el selector de cobro lee HOY con supabase-js desde el navegador ───
// (components/pagos/ComprobantesSelector.tsx). Misma lógica, misma forma, para que
// la app lo tenga replicado y pueda armar el cobro sin señal.

export interface CuentaCobro {
  /** Débitos cobrables (FA/FB/FC/PRES/ND*), pendientes o parciales, no anulados */
  comprobantes: Array<{ id: string; tipo_comprobante: string; numero_comprobante: string; fecha: string; total_neto: number; total_factura: number; saldo_pendiente: number; estado_pago: string; pedido_id: string | null; /** Ya tomado por cobros sin confirmar (vendedor u otro viaje): no se puede cobrar de nuevo */ en_cobro: number; /** NC del 10 % contado que le corresponde si se cobra contado (regla 07/10: 10 % del TOTAL, una vez; 0 si ya la tiene o no bonifica) */ nc_contado: number }>
  /** Pedidos vivos del cliente (para agrupar comprobantes y anticipar los sin facturar) */
  pedidos: Array<{ id: string; numero_pedido: string; fecha: string; total: number; estado: string; pago_contado_10?: boolean | null; anticipo_pago_id?: string | null }>
  /** Pedidos que ya tienen algún comprobante (facturados), tengan o no saldo */
  pedidos_facturados: string[]
  /** Comprobantes que ya tienen la bonificación contado hecha (NC/REV viva) */
  dtos_hechos: string[]
}

export async function cargarCuentaCobro(supabase: SupabaseClient, clienteId: string): Promise<CuentaCobro> {
  const [{ data: comps }, { data: ncs }, { data: peds }, { data: facturados }] = await Promise.all([
    supabase
      .from("comprobantes_venta")
      .select("id, tipo_comprobante, numero_comprobante, fecha, total_neto, total_factura, saldo_pendiente, estado_pago, pedido_id")
      .eq("cliente_id", clienteId)
      .in("estado_pago", ["pendiente", "parcial"])
      .in("tipo_comprobante", ["FA", "FB", "FC", "PRES", "ND", "NDA", "NDB", "NDC"])
      .is("anulado_en", null)
      .order("fecha", { ascending: true }),
    supabase
      .from("comprobantes_venta")
      .select("observaciones")
      .eq("cliente_id", clienteId)
      .in("tipo_comprobante", ["REV", "NCA", "NCB", "NCC"])
      .is("anulado_en", null)
      .neq("estado_pago", "anulado")
      .ilike("observaciones", "%Bonificación contado%"),
    supabase
      .from("pedidos")
      .select("id, numero_pedido, fecha, total, estado, pago_contado_10, anticipo_pago_id")
      .eq("cliente_id", clienteId)
      .not("estado", "in", "(eliminado,sistema_viejo)")
      .order("fecha", { ascending: true }),
    supabase.from("comprobantes_venta").select("pedido_id").eq("cliente_id", clienteId).not("pedido_id", "is", null),
  ])
  // EN COBRO desde el servidor (misma fórmula que la ficha del vendedor): sin esto el
  // chofer podía cobrar un comprobante que el vendedor ya cobró y la oficina no confirmó.
  const ids = (comps || []).map((c: any) => c.id as string)
  // nc_contado: la misma regla del 07/10 que usa el servidor al cobrar (bonif-pendiente):
  // 10 % del total del comprobante, una sola vez, aunque el pago sea parcial. La app lo
  // muestra en vez de estimarlo con la regla vieja (solo si se saldaba completo).
  const [{ enCobro }, ncPendiente] = await Promise.all([
    enCobroPorComprobante(supabase, ids),
    ids.length ? bonificacionPendientePorComprobante(supabase, clienteId, ids.map((id) => ({ comprobante_id: id, monto_imputado: 0 }))) : Promise.resolve({} as Record<string, number>),
  ])
  const lista = (comps || []).map((c: any) => ({ ...c, total_neto: Number(c.total_neto) || 0, total_factura: Number(c.total_factura) || 0, saldo_pendiente: Number(c.saldo_pendiente) || 0, en_cobro: enCobro.get(c.id) || 0, nc_contado: ncPendiente[c.id] ?? 0 }))
  const ncsObs = (ncs || []).map((n: any) => String(n.observaciones || ""))
  const dtos = lista.filter((c) => ncsObs.some((o) => o.includes(c.numero_comprobante))).map((c) => c.id)
  // #17/#39: un pedido con todo faltante no se cobra (ni como anticipo)
  const pedsVivos = await sinPedidosVacios(supabase, (peds || []) as any[])
  return {
    comprobantes: lista,
    pedidos: pedsVivos.map((p: any) => ({ ...p, total: Number(p.total) || 0 })),
    pedidos_facturados: [...new Set((facturados || []).map((f: any) => f.pedido_id as string).filter(Boolean))],
    dtos_hechos: dtos,
  }
}
