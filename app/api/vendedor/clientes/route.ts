import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { esUuid } from "@/lib/mobile/uuid"
import { requireVendedor, listaDelViajante } from "@/lib/vendedor/session"
import { getSaldosClientes } from "@/lib/cuenta-corriente/saldo"
import { sanitizarOr } from "@/lib/search/hybrid"
import { normalizarCondicionIva, NIVEL_INICIAL } from "@/lib/clientes/normalizar"
import { errorCuit, normalizarCuit } from "@/lib/formato"
import { createAdminClient } from "@/lib/supabase/admin"
import { clientesConMismoCuit, avisoMismoCuit } from "@/lib/clientes/mismo-cuit"
import { limpiarNombreCliente } from "@/lib/clientes/nombre-cliente"
import { siguienteCodigo, esCodigoDuplicado } from "@/lib/codigos"
import { patchListasMetodos, validarListasMetodos } from "@/lib/vendedor/ficha-listas"

// GET /api/vendedor/clientes?q=&localidad=&filtro=todos|con_deuda|sin_rendir
// Clientes asignados a los vendedores del usuario, con saldo real
// (v_saldo_clientes) y cantidad de pagos pendientes de rendición.
export async function GET(request: Request) {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    const supabase = await createClient()
    const { searchParams } = new URL(request.url)
    const q = searchParams.get("q")?.trim() || ""
    const localidad = searchParams.get("localidad")?.trim() || ""
    const filtro = searchParams.get("filtro") || "todos"

    let query = supabase
      .from("clientes")
      .select("id, nombre, razon_social, cuit, codigo_cliente, direccion, localidad, condicion_pago, metodo_facturacion, vendedor_id")
      .overlaps("vendedores_ids", session.vendedorIds)
      .eq("activo", true)
      .order("nombre")

    // Mismos campos que el buscador del ERP/importador: un cliente se encuentra
    // también por su dirección ("belgrano" → el de calle Belgrano), código o localidad.
    // Varias palabras: cada una tiene que aparecer en algún campo (un .or() por
    // palabra; PostgREST hace AND entre .or() sucesivos).
    for (const tok of sanitizarOr(q).split(" ").filter(Boolean)) {
      query = query.or(`nombre.ilike.%${tok}%,razon_social.ilike.%${tok}%,cuit.ilike.%${tok}%,codigo_cliente.ilike.%${tok}%,direccion.ilike.%${tok}%,localidad.ilike.%${tok}%`)
    }
    if (localidad) query = query.eq("localidad", localidad)

    const { data: clientes, error } = await query
    if (error) throw error

    const ids = (clientes || []).map((c) => c.id)

    // Pagos de este vendedor pendientes de rendición
    const sinRendirPorCliente = new Map<string, number>()
    if (ids.length) {
      const { data: pagos } = await supabase
        .from("pagos_clientes")
        .select("cliente_id")
        .in("cliente_id", ids)
        .eq("estado", "pendiente_rendicion")
        .eq("creado_por", session.user.id)
      for (const p of pagos || [])
        sinRendirPorCliente.set(p.cliente_id, (sinRendirPorCliente.get(p.cliente_id) || 0) + 1)
    }

    // Saldos real y proyectado desde la fórmula ÚNICA (misma que la ficha del
    // cliente, el chofer y la cta cte del ERP) — nunca una fórmula propia acá.
    const saldos = await getSaldosClientes(supabase, ids)

    let resultado = (clientes || []).map((c) => {
      const s = saldos.get(c.id)
      return {
        ...c,
        saldo_actual: s?.saldo_real ?? 0,
        saldo_proyectado: s?.saldo_proyectado ?? 0,
        pagos_sin_rendir: sinRendirPorCliente.get(c.id) ?? 0,
      }
    })

    // "Con deuda" = lo que el vendedor ve: el proyectado (regla del dueño 16/10)
    if (filtro === "con_deuda") resultado = resultado.filter((c) => c.saldo_proyectado > 0.005)
    if (filtro === "sin_rendir") resultado = resultado.filter((c) => c.pagos_sin_rendir > 0)

    // Localidades disponibles para los chips de filtro (sobre el total sin filtrar)
    const { data: locs } = await supabase
      .from("clientes")
      .select("localidad")
      .overlaps("vendedores_ids", session.vendedorIds)
      .eq("activo", true)
      .not("localidad", "is", null)
    const localidades = [...new Set((locs || []).map((l) => l.localidad).filter(Boolean))].sort()

    return NextResponse.json({ clientes: resultado, localidades })
  } catch (error: any) {
    console.error("[vendedor] Error en GET /api/vendedor/clientes:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

// POST /api/vendedor/clientes — alta de cliente desde la calle.
// El cliente nace asignado a uno de los viajantes del usuario (si no se
// indica, al primero) y listo para levantarle un pedido en el momento.
// El trigger clientes_sync_localidad_fk completa localidad/provincia desde
// localidad_id (o resuelve el FK si viene solo el texto).
export async function POST(request: Request) {
  const session = await requireVendedor()
  if (session.error) return session.error

  try {
    const supabase = await createClient()
    const body = await request.json()
    const {
      nombre,
      razon_social,
      cuit,
      condicion_iva,
      metodo_facturacion,
      condicion_pago,
      condicion_entrega,
      direccion,
      localidad_id,
      localidad,
      telefono,
      mail,
      lista_precio_id,
      vendedor_id,
    } = body

    const nombreFinal = limpiarNombreCliente(nombre || razon_social) // P2-10
    if (!nombreFinal) {
      return NextResponse.json({ error: "Ingresá el nombre o razón social." }, { status: 400 })
    }

    const vendedorId =
      vendedor_id && session.vendedorIds.includes(vendedor_id) ? vendedor_id : session.vendedorIds[0]
    if (!vendedorId) {
      return NextResponse.json({ error: "Tu usuario no tiene viajante asignado." }, { status: 400 })
    }

    const errCuit = errorCuit(cuit)
    if (errCuit) {
      return NextResponse.json({ error: errCuit }, { status: 400 })
    }
    // Lista y método por segmento (como la ficha del ERP): mismas reglas que al editar.
    // La lista GENERAL sigue la regla de siempre (la impone el viajante).
    const segmentos = { ...body, lista_precio_id: undefined, metodo_facturacion: undefined }
    const errListas = validarListasMetodos(segmentos, session)
    if (errListas) return NextResponse.json({ error: errListas }, { status: 403 })
    const metodoGeneral = metodo_facturacion ? String(metodo_facturacion) : null
    if (metodoGeneral && !["Factura", "Final", "Presupuesto"].includes(metodoGeneral)) {
      return NextResponse.json({ error: `Método de facturación inválido: ${metodoGeneral}` }, { status: 400 })
    }
    // Se guarda "xx-xxxxxxxx-x" sin importar cómo se tipeó.
    // Mismo CUIT que otro cliente: se PERMITE (sucursales, mismo dueño con dos negocios)
    // y se informa cuál es el otro (regla del dueño, 10/10/2026). Antes se rechazaba (409).
    // Se busca en todos los clientes, también los de otros viajantes (cliente admin).
    const cuitLimpio = normalizarCuit(cuit)
    const mismoCuit = await clientesConMismoCuit(createAdminClient(), cuitLimpio, esUuid(body.id) ? body.id : null)

    // Código: el alta del viajante recibe el PRIMER número libre (1,2,3,5,8 → 4). Si otra
    // alta simultánea lo toma, el índice único lo rechaza y se reintenta con el siguiente.
    // (Con la migración 20261014 aplicada, el trigger de la base hace lo mismo.)
    const admin = createAdminClient()
    let cliente: any = null
    for (let intento = 0; intento < 4 && !cliente; intento++) {
    const codigo_cliente = await siguienteCodigo(admin, "cliente")
    const { data, error } = await supabase
      .from("clientes")
      .insert({
        codigo_cliente,
        // `id` opcional: la app Vendedor genera el UUID en el equipo (alta offline) para que
        // reenviar la operación no duplique y lo capturado después ya lo referencie (MOBILE.md → Vendedor)
        ...(esUuid(body.id) ? { id: body.id } : {}),
        nombre: nombreFinal,
        razon_social: limpiarNombreCliente(razon_social) || null,
        nombre_razon_social: limpiarNombreCliente(razon_social) || nombreFinal,
        cuit: cuitLimpio,
        condicion_iva: normalizarCondicionIva(condicion_iva),
        metodo_facturacion: metodoGeneral,
        ...patchListasMetodos(segmentos, ["lista_limpieza_id", "lista_perf0_id", "lista_perf_plus_id", "metodo_limpieza", "metodo_perf0", "metodo_perf_plus"]),
        condicion_pago: condicion_pago || null,
        // Condición y forma de pago nuevas (fase 4 de las apps): solo si vienen; si llega
        // solo el texto viejo, la base lo traduce (trg_clientes_condicion_pago)
        ...Object.fromEntries(
          (["condicion_pago_tipo", "plazo_dias", "forma_pago", "cheque_dias_desde", "cheque_dias_hasta"] as const)
            .filter((k) => body[k] !== undefined && body[k] !== null && body[k] !== "")
            .map((k) => [k, body[k]]),
        ),
        ...(typeof body.codigo_postal === "string" && body.codigo_postal.trim() ? { codigo_postal: body.codigo_postal.trim() } : {}),
        condicion_entrega: condicion_entrega || null,
        direccion: direccion?.trim() || null,
        localidad_id: localidad_id || null,
        localidad: localidad?.trim() || null,
        telefono: telefono?.trim() || null,
        mail: mail?.trim() || null,
        // La lista la impone el viajante; si no impone, la elige quien tiene permiso
        lista_precio_id:
          listaDelViajante(session, vendedorId) || (session.puedeCambiarLista ? lista_precio_id || null : null),
        vendedor_id: vendedorId,
        activo: true,
        puntaje: 50,
        nivel_puntaje: NIVEL_INICIAL,
        retira_en_deposito: false,
        actualizado_por: session.user.id,
        actualizado_at: new Date().toISOString(),
      })
      .select("id, codigo_cliente, nombre, localidad, metodo_facturacion")
      .single()
    if (error && esCodigoDuplicado(error)) continue
    if (error) throw error
    cliente = data
    }
    if (!cliente) throw new Error("No se pudo asignar un código libre al cliente. Probá de nuevo.")

    return NextResponse.json({ success: true, cliente, mismo_cuit: mismoCuit, aviso: avisoMismoCuit(mismoCuit) }, { status: 201 })
  } catch (error: any) {
    console.error("[vendedor] Error en POST /api/vendedor/clientes:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
