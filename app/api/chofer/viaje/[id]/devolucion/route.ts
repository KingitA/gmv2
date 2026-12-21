import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { esTripulante } from "@/lib/viajes/chofer"
import { esUuid } from "@/lib/mobile/uuid"
import { prepararRenglonesDevolucion } from "@/lib/cobranzas/origen-devolucion"
import { CODIGO_TOPE_DEVOLUCION, excedeTopeDevolucion, esErrorTopeDevolucion, mensajeErrorTopeDevolucion } from "@/lib/cobranzas/tope-devolucion"

// POST /api/chofer/viaje/[id]/devolucion
// El chofer registra una devolución durante el reparto.
// Reutiliza la estructura de /api/devoluciones pero fija retira_viajante=true.
// Acepta un `id` (UUID) opcional generado en el equipo (app Chofer): si ya existe,
// devuelve la devolución existente en vez de duplicarla (reintento tras un corte).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  try {
    const supabase = await createClient()
    const { id: viajeId } = await params
    const body = await request.json()

    const {
      id: idEquipo,
      cliente_id,
      pedido_id,
      observaciones,
    } = body
    let items = body.items // [{ articulo_id, cantidad, precio_venta_original, motivo, es_vendible, condicion, origen }]

    if (!cliente_id || !items?.length) {
      return NextResponse.json({ error: "cliente_id e items son requeridos" }, { status: 400 })
    }
    if (idEquipo !== undefined && idEquipo !== null && !esUuid(idEquipo)) {
      return NextResponse.json({ error: "id inválido" }, { status: 400 })
    }

    // Verificar que el viaje es del chofer y está activo
    const { data: viaje } = await supabase
      .from("viajes")
      .select("id, chofer_id, estado")
      .eq("id", viajeId)
      .single()

    if (!viaje || !(await esTripulante(supabase, viajeId, auth.user.id, viaje.chofer_id))) {
      return NextResponse.json({ error: "No autorizado" }, { status: 403 })
    }

    // Reintento con el mismo id: ya está registrada
    if (idEquipo) {
      const { data: previa } = await supabase
        .from("devoluciones")
        .select("id, numero_devolucion, monto_total")
        .eq("id", idEquipo)
        .maybeSingle()
      if (previa) {
        return NextResponse.json({
          success: true,
          devolucion_id: previa.id,
          numero_devolucion: previa.numero_devolucion,
          monto_total: Number(previa.monto_total),
          dedup: true,
          mensaje: "Devolución ya registrada (reintento detectado).",
        })
      }
    }

    if (!["despachado", "en_curso"].includes(viaje.estado)) {
      return NextResponse.json({ error: "El viaje no está activo" }, { status: 400 })
    }

    // Cada renglón contra su comprobante de origen (lo del pedido entregado, contra
    // el comprobante de ESE pedido) y al precio facturado (regla del dueño 21/10/2026)
    items = await prepararRenglonesDevolucion(supabase, cliente_id, items, { pedidoId: pedido_id })


    // Tope en el servidor: no devolver más de lo vendido en el comprobante de origen (#25)

    const tope = await excedeTopeDevolucion(supabase, items)

    if (tope) return NextResponse.json({ error: tope, codigo: CODIGO_TOPE_DEVOLUCION }, { status: 409 })

    const montoTotal = items.reduce(
      (s: number, i: any) => s + Number(i.cantidad) * Number(i.precio_venta_original),
      0
    )

    // Número correlativo: el último + 1, con reintentos si otra alta tomó el mismo (= alta del
    // vendedor). Contar filas chocaba contra el UNIQUE cuando la oficina había borrado alguna.
    const { data: ultimo } = await supabase
      .from("devoluciones")
      .select("numero_devolucion")
      .like("numero_devolucion", "DEV-%")
      .order("numero_devolucion", { ascending: false })
      .limit(1)
      .maybeSingle()
    let proximo = (parseInt(String(ultimo?.numero_devolucion || "DEV-0").replace(/\D/g, ""), 10) || 0) + 1
    let numeroDevolucion = ""
    let devolucion: { id: string } | null = null
    let devError: any = null
    for (let intento = 0; intento < 5 && !devolucion; intento++, proximo++) {
      numeroDevolucion = `DEV-${String(proximo).padStart(5, "0")}`
      const r = await supabase
        .from("devoluciones")
        .insert({
          ...(idEquipo ? { id: idEquipo } : {}),
          numero_devolucion: numeroDevolucion,
          cliente_id,
          vendedor_id: null,
          creado_por: auth.user.id,
          pedido_id: pedido_id || null,
          viaje_id: viajeId,
          retira_viajante: true,
          observaciones,
          estado: "pendiente",
          monto_total: montoTotal,
        })
        .select("id")
        .single()
      devolucion = r.data
      devError = r.error
      if (devError && devError.code !== "23505") throw devError
    }
    if (!devolucion) throw devError
    const devolucionId = devolucion.id

    const itemsInsert = items.map((item: any) => ({
      devolucion_id: devolucionId,
      articulo_id: item.articulo_id,
      cantidad: Number(item.cantidad),
      precio_venta_original: Number(item.precio_venta_original),
      motivo: item.motivo || "",
      es_vendible: item.condicion === "vendible",
      condicion: item.condicion || "vendible",
      comprobante_venta_id: item.comprobante_venta_id || null,
      fecha_venta_original: item.fecha_venta_original || null,
    }))

    const { error: itemsError } = await supabase
      .from("devoluciones_detalle")
      .insert(itemsInsert)

    if (itemsError) {
      // R8: el disparador de la base frenó (otra devolución del mismo artículo se grabó a la vez)
      if (esErrorTopeDevolucion(itemsError)) {
        await supabase.from("devoluciones").delete().eq("id", devolucion.id)
        return NextResponse.json({ error: mensajeErrorTopeDevolucion(itemsError), codigo: CODIGO_TOPE_DEVOLUCION }, { status: 409 })
      }
      throw itemsError
    }

    return NextResponse.json({
      success: true,
      devolucion_id: devolucion.id,
      numero_devolucion: numeroDevolucion,
      monto_total: montoTotal,
      mensaje: "Devolución registrada. Se procesará al confirmar la rendición.",
    })
  } catch (error: any) {
    console.error("[chofer] Error en POST devolucion:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
