import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { esTripulante, HEADER_SIN_INICIAR, iniciarViajeSiDespachado } from "@/lib/viajes/chofer"
import { MOTIVO_QUITADA } from "@/lib/viajes/devolucion-editar"
import { armarHojaRuta } from "@/lib/viajes/hoja-ruta"

// GET /api/chofer/viaje/[id]
// Retorna el viaje con sus pedidos, estado de cobro por cliente, y resumen
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  try {
    const supabase = await createClient()
    const { id } = await params

    // Verificar que el viaje pertenece a este chofer
    const { data: viaje, error: viajeError } = await supabase
      .from("viajes")
      .select(`
        id, nombre, fecha, estado, vehiculo, chofer_id,
        dinero_nafta, gastos_peon, gastos_hotel, gastos_adicionales,
        observaciones, zona_id, zonas!zona_id(nombre)
      `)
      .eq("id", id)
      .single()

    if (viajeError || !viaje) {
      return NextResponse.json({ error: "Viaje no encontrado" }, { status: 404 })
    }

    // Solo la tripulación del viaje (titular o acompañante)
    if (!(await esTripulante(supabase, id, auth.user.id, viaje.chofer_id))) {
      return NextResponse.json({ error: "No autorizado" }, { status: 403 })
    }

    // El viaje arranca solo cuando la tripulación lo abre (no hay botón
    // "Iniciar": oficina ya lo despachó). Queda el sello de inicio. La réplica de
    // la app lo lee con HEADER_SIN_INICIAR (descargar ≠ abrir: el inicio lo manda
    // la app como operación `viaje.iniciar`).
    if (viaje.estado === "despachado" && !request.headers.get(HEADER_SIN_INICIAR)) {
      if (await iniciarViajeSiDespachado(supabase, id)) (viaje as any).estado = "en_curso"
    }

    // Pedidos del viaje con datos del cliente
    const { data: pedidos } = await supabase
      .from("pedidos")
      .select(`
        id, numero_pedido, fecha, estado, total, bultos, cliente_id,
        clientes(nombre, razon_social, direccion, telefono,
          localidad_id, localidades(nombre))
      `)
      .eq("viaje_id", id)
      .order("prioridad", { ascending: true })

    // Pagos pendiente_rendicion de este viaje (cobros del chofer)
    const { data: pagosViaje } = await supabase
      .from("pagos_clientes")
      .select("id, cliente_id, monto, estado, forma_pago")
      .eq("viaje_id", id)
      .in("estado", ["pendiente_rendicion", "pendiente", "confirmado"]) // "pendiente" = transferencia de la calle a confirmar en /caja (#35)

    // Devoluciones pendientes de este viaje
    const { data: devolucionesTodas } = await supabase
      .from("devoluciones")
      .select("id, cliente_id, monto_total, estado, numero_devolucion, motivo_rechazo, devoluciones_detalle(cantidad, estado_renglon, articulos(sku, descripcion))")
      .eq("viaje_id", id)
    // Las que el chofer quitó enteras (lib/viajes/devolucion-editar.ts) no se muestran
    const devolucionesViaje = (devolucionesTodas || []).filter((d: any) => d.motivo_rechazo !== MOTIVO_QUITADA)

    // Cómo se rindió (app → Mis viajes → un viaje anterior). Las devueltas al cobrador no cuentan.
    const { data: rendicionesViaje } = await supabase
      .from("rendiciones")
      .select("id, estado, efectivo_declarado, efectivo_registrado, diferencia, created_at, confirmado_at, rendicion_items(pagos_clientes(viaje_id, monto))")
      .eq("viaje_id", id)
      .neq("estado", "cancelada")
      .order("created_at", { ascending: true })

    const pagosPorCliente = new Map<string, number>()
    for (const p of pagosViaje || []) {
      pagosPorCliente.set(p.cliente_id, (pagosPorCliente.get(p.cliente_id) || 0) + Number(p.monto))
    }

    const devolucionesPorCliente = new Map<string, number>()
    for (const d of devolucionesViaje || []) {
      devolucionesPorCliente.set(d.cliente_id, (devolucionesPorCliente.get(d.cliente_id) || 0) + Number(d.monto_total))
    }

    // Remitos activos de los pedidos del viaje (el chofer los lleva impresos y
    // puede reabrirlos desde el celular)
    const pedidoIds = (pedidos || []).map((p: any) => p.id)
    const remitosPorPedido = new Map<string, any[]>()
    if (pedidoIds.length > 0) {
      const { data: remitosViaje } = await supabase
        .from("remitos")
        .select("id, tipo_remito, numero_remito, pedido_id, estado_pdf")
        .in("pedido_id", pedidoIds)
        .eq("estado", "activo")
      for (const r of remitosViaje || []) {
        if (!remitosPorPedido.has(r.pedido_id)) remitosPorPedido.set(r.pedido_id, [])
        remitosPorPedido.get(r.pedido_id)!.push({
          id: r.id, tipo_remito: r.tipo_remito, numero_remito: r.numero_remito, estado_pdf: r.estado_pdf,
        })
      }
    }

    // Saldo previo: UNA fórmula (saldoDeParada en lib/cuenta-corriente/saldo.ts),
    // la misma de la hoja de ruta y la ficha del cliente. Se toma de la parada
    // del cliente en la hoja (por cliente, no por pedido: con dos pedidos del
    // mismo cliente el saldo anterior se cuenta una sola vez).
    const hoja = await armarHojaRuta(supabase, id)
    const paradaDe = new Map((hoja?.paradas || []).map((p) => [p.cliente_id, p]))
    const primerPedidoDe = new Map<string, string>()
    for (const p of pedidos || []) if (!primerPedidoDe.has(p.cliente_id)) primerPedidoDe.set(p.cliente_id, p.id)

    const pedidosConDatos = await Promise.all(
      (pedidos || []).map(async (pedido: any) => {
        const parada = paradaDe.get(pedido.cliente_id)
        const esPrimero = primerPedidoDe.get(pedido.cliente_id) === pedido.id
        const saldo_anterior = esPrimero ? parada?.saldo_anterior ?? 0 : 0

        const cobrado = pagosPorCliente.get(pedido.cliente_id) || 0
        const devuelto = devolucionesPorCliente.get(pedido.cliente_id) || 0

        let estadoEntrega = "pendiente"
        if (cobrado > 0) estadoEntrega = "cobrado"
        else if (devuelto > 0) estadoEntrega = "devolucion_registrada"

        return {
          id: pedido.id,
          numero: pedido.numero_pedido,
          fecha: pedido.fecha,
          estado: pedido.estado,
          estado_entrega: estadoEntrega,
          cliente_id: pedido.cliente_id,
          cliente_nombre: pedido.clientes?.razon_social || pedido.clientes?.nombre || "Sin nombre",
          direccion: pedido.clientes?.direccion || "",
          telefono: pedido.clientes?.telefono || "",
          localidad: pedido.clientes?.localidades?.nombre || "",
          bultos: pedido.bultos || 0,
          total_pedido: Number(pedido.total) || 0,
          saldo_anterior,
          total_a_cobrar: esPrimero ? parada?.total_a_cobrar ?? 0 : 0,
          cobrado,
          devuelto,
          remitos: remitosPorPedido.get(pedido.id) || [],
        }
      })
    )

    // Gastos del chofer en este viaje desde billetera
    const { data: gastos } = await supabase
      .from("billetera_movimientos")
      .select("monto, concepto, fecha")
      .eq("viajante_id", viaje.chofer_id)
      .eq("tipo", "debito")
      .eq("referencia_tipo", "viaje")
      .eq("referencia_id", id)

    const total_gastos = gastos?.reduce((s, g) => s + Math.abs(Number(g.monto)), 0) || 0
    const total_cobrado = Array.from(pagosPorCliente.values()).reduce((s, v) => s + v, 0)

    return NextResponse.json({
      viaje: {
        ...viaje,
        zona_nombre: (viaje as any).zonas?.nombre || "",
        es_titular: viaje.chofer_id === auth.user.id,
      },
      paradas: hoja?.paradas || [],
      dinero: hoja?.dinero || null,
      tripulacion: hoja?.viaje.choferes || [],
      devoluciones: devolucionesViaje || [],
      // sueltos = lo cobrado fuera del viaje que se rindió junto
      rendiciones: (rendicionesViaje || []).map(({ rendicion_items, ...r }: any) => ({
        ...r,
        sueltos: (rendicion_items || []).map((i: any) => i.pagos_clientes).filter((p: any) => p && !p.viaje_id).reduce((s: number, p: any) => s + Number(p.monto), 0),
      })),
      pedidos: pedidosConDatos,
      resumen: {
        total_pedidos: pedidosConDatos.length,
        total_a_cobrar: pedidosConDatos.reduce((s, p) => s + p.total_a_cobrar, 0),
        total_cobrado,
        total_gastos,
        efectivo_neto: total_cobrado - total_gastos,
        pendientes: pedidosConDatos.filter(p => p.estado_entrega === "pendiente").length,
        cobrados: pedidosConDatos.filter(p => p.estado_entrega === "cobrado").length,
      },
    })
  } catch (error: any) {
    console.error("[chofer] Error en GET /api/chofer/viaje/[id]:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
