import { createClient } from "@/lib/supabase/server"
import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"

// GET /api/chofer/billetera — la billetera del chofer, con el mismo criterio
// que la del vendedor: la plata EN MANO sale de los cobros sin rendir
// (pagos_clientes + pagos_detalle) más la plata a cuenta de viaje menos los
// gastos. El saldo es SOLO efectivo; los cheques van aparte como papeles en
// mano (echeq y transferencias las ve la oficina).
export async function GET() {
  const auth = await requireAuth()
  if (auth.error) return auth.error

  try {
    const supabase = await createClient()
    const userId = auth.user.id

    // Viajes donde es titular: sus cobros (propios o del acompañante) son de esta billetera
    const { data: viajesTitular } = await supabase.from("viajes").select("id, nombre").eq("chofer_id", userId)
    const viajeIds = (viajesTitular || []).map((v: any) => v.id as string)
    const nombreViaje = new Map((viajesTitular || []).map((v: any) => [v.id, v.nombre as string]))

    const PAGO_COLS = "id, viaje_id, cliente_id, monto, estado, created_at, idempotency_key, clientes(nombre, razon_social, nombre_razon_social), pagos_detalle(tipo_pago, monto, banco, numero_cheque, fecha_cheque, color_cheque, cheque_id)"
    const [{ data: pagosViaje }, { data: pagosSueltos }, { data: movimientos }, { data: fondos }, { data: gastos }] = await Promise.all([
      viajeIds.length
        ? supabase
            .from("pagos_clientes")
            .select(PAGO_COLS)
            .in("viaje_id", viajeIds)
            .in("estado", ["pendiente_rendicion", "confirmado"])
            .order("created_at", { ascending: false })
            .limit(300)
        : Promise.resolve({ data: [] as any[] }),
      // Cobrado SIN viaje (14/12/2026): es plata de quien la cobró y se rinde aparte (POST /api/chofer/rendir)
      supabase
        .from("pagos_clientes")
        .select(PAGO_COLS)
        .is("viaje_id", null)
        .eq("cobrador_tipo", "chofer")
        .eq("creado_por", userId)
        .in("estado", ["pendiente_rendicion", "confirmado"])
        .order("created_at", { ascending: false })
        .limit(300),
      supabase
        .from("billetera_movimientos")
        .select("id, tipo, medio, monto, concepto, referencia_id, referencia_tipo, fecha, created_at")
        .eq("viajante_id", userId)
        .order("fecha", { ascending: false })
        .limit(150),
      viajeIds.length
        ? supabase.from("viajes_fondos").select("id, viaje_id, monto, created_at").in("viaje_id", viajeIds).order("created_at", { ascending: false }).limit(50)
        : Promise.resolve({ data: [] as any[] }),
      viajeIds.length
        ? supabase.from("viajes_gastos").select("id, viaje_id, categoria, monto, estado, observaciones, created_at").in("viaje_id", viajeIds).neq("estado", "rechazado").order("created_at", { ascending: false }).limit(100)
        : Promise.resolve({ data: [] as any[] }),
    ])

    const pagos = [...((pagosViaje || []) as any[]), ...((pagosSueltos || []) as any[])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))

    // Rendiciones abiertas: esos cobros ya fueron declarados (van camino a oficina)
    const { data: abiertas } = await supabase.from("rendiciones").select("id").eq("cobrador_id", userId).eq("estado", "abierta")
    const declarados = new Set<string>()
    if (abiertas?.length) {
      const { data: items } = await supabase.from("rendicion_items").select("pago_id").in("rendicion_id", abiertas.map((r: any) => r.id))
      for (const it of items || []) declarados.add(it.pago_id)
    }

    let efectivo = 0
    let chequesCantidad = 0
    // Un cheque = un papel: un cheque compartido entre varios clientes se cuenta UNA vez
    const papeles = new Set<string>()
    let chequesMonto = 0
    let transferencias = 0
    let enViaje = 0
    // La parte de lo que tiene en mano que NO es de un viaje
    const sinViaje = { pagos: 0, efectivo: 0, cheques_cantidad: 0, cheques_monto: 0 }
    const cobros: any[] = []
    for (const p of pagos) {
      const cli = p.clientes?.nombre_razon_social || p.clientes?.razon_social || p.clientes?.nombre || "Cliente"
      const detalles: any[] = p.pagos_detalle || []
      const metodos = detalles.map((d) => {
        const t = (d.tipo_pago || "").toLowerCase()
        if (t === "cheque" && d.color_cheque === "ECHEQ") return "Echeq"
        if (t === "cheque") return `Cheque ${d.banco || ""} ${d.numero_cheque || ""}`.trim()
        if (t === "transferencia") return "Transferencia"
        if (t === "deposito") return "Depósito"
        return "Efectivo"
      })
      const sinRendir = p.estado === "pendiente_rendicion"
      const declarado = declarados.has(p.id)
      if (sinRendir && !declarado) {
        const suelto = !p.viaje_id
        if (suelto) sinViaje.pagos += 1
        for (const d of detalles) {
          const t = (d.tipo_pago || "").toLowerCase()
          // Echeq = canal digital (como la transferencia): no es papel en mano
          if (t === "efectivo") {
            efectivo += Number(d.monto)
            if (suelto) sinViaje.efectivo += Number(d.monto)
          } else if (t === "cheque" && d.color_cheque !== "ECHEQ") {
            if (!d.cheque_id || !papeles.has(d.cheque_id)) {
              chequesCantidad += 1
              if (suelto) sinViaje.cheques_cantidad += 1
            }
            if (suelto) sinViaje.cheques_monto += Number(d.monto)
            if (d.cheque_id) papeles.add(d.cheque_id)
            chequesMonto += Number(d.monto)
          }
          else transferencias += Number(d.monto)
        }
      } else if (sinRendir && declarado) enViaje += Number(p.monto)
      cobros.push({
        id: p.id,
        fecha: p.created_at,
        cliente: cli,
        viaje: nombreViaje.get(p.viaje_id) || "",
        sin_viaje: !p.viaje_id,
        monto: Number(p.monto),
        metodos: [...new Set(metodos)],
        estado: p.estado === "confirmado" ? "rendido" : declarado ? "en_rendicion" : "en_mano",
        // La app reconoce su propio cobro sin enviar por la clave (no lo lista dos veces)
        idempotency_key: p.idempotency_key || null,
      })
    }

    // Fondo de viaje y gastos: solo de viajes todavía no rendidos (el resto ya pasó por caja)
    const { data: viajesVivos } = viajeIds.length
      ? await supabase.from("viajes").select("id").in("id", viajeIds).in("estado", ["programado", "despachado", "en_curso"])
      : { data: [] as any[] }
    const vivos = new Set((viajesVivos || []).map((v: any) => v.id))
    const fondoEnMano = (fondos || []).filter((f: any) => vivos.has(f.viaje_id)).reduce((s: number, f: any) => s + Number(f.monto), 0)
    const gastosEnMano = (gastos || []).filter((g: any) => vivos.has(g.viaje_id)).reduce((s: number, g: any) => s + Number(g.monto), 0)

    const r2 = (n: number) => Math.round(n * 100) / 100
    const efectivoEnMano = r2(efectivo + fondoEnMano - gastosEnMano)

    // Saldo de la cuenta corriente del chofer (diferencias de rendición).
    // Convención de los MOVIMIENTOS: positivo = plata que retuvo (DEBE),
    // negativo = entregó de más (a favor). Para la UI se invierte el signo:
    // saldo_cuenta_corriente > 0 = a favor del chofer, < 0 = debe.
    // La lista de tipos vive en lib/cobranzas/billetera-cc (única con el
    // vendedor): rendiciones, sus compensaciones ('rendicion_devuelta' — sin
    // ella una rendición devuelta quedaba como fantasma, 28/09: $3.583.530 de
    // una prueba) y los ajustes 'manual' del admin. El chofer suma además sus
    // gastos de viaje rechazados.
    const { deudaCuentaCorriente } = await import("@/lib/cobranzas/billetera-cc")
    // Regla del dueño (19/10): con la cuenta personal vinculada (su cuenta de
    // cliente), el saldo sale de ahí — las diferencias de rendición y los gastos
    // rechazados se copian solos (trigger de 20261019_cc_personal.sql) y además
    // tiene la mercadería que retiró y los pagos que hizo.
    const { cuentaPersonalDe, resumenCuentaPersonal } = await import("@/lib/cuenta-corriente/cuenta-personal")
    const cuentaId = await cuentaPersonalDe(supabase, { usuarioId: userId })
    const cuentaPersonal = cuentaId ? await resumenCuentaPersonal(supabase, cuentaId) : null
    const saldoCC = cuentaPersonal ? cuentaPersonal.a_favor : -deudaCuentaCorriente(movimientos || [], ["viaje_gasto_rechazado"])

    return NextResponse.json({
      efectivo: efectivoEnMano,
      desglose: {
        cobros_efectivo: r2(efectivo),
        fondo_viaje: r2(fondoEnMano),
        gastos: r2(gastosEnMano),
        cheques_monto: r2(chequesMonto),
        transferencias: r2(transferencias),
        en_rendicion: r2(enViaje),
      },
      cheques_cantidad: chequesCantidad,
      sin_viaje: { pagos: sinViaje.pagos, efectivo: r2(sinViaje.efectivo), cheques_cantidad: sinViaje.cheques_cantidad, cheques_monto: r2(sinViaje.cheques_monto) },
      saldo_cuenta_corriente: saldoCC,
      cuenta_personal: cuentaPersonal,
      cobros,
      gastos: (gastos || []).map((g: any) => ({ ...g, viaje: nombreViaje.get(g.viaje_id) || "" })),
      fondos: (fondos || []).map((f: any) => ({ ...f, viaje: nombreViaje.get(f.viaje_id) || "" })),
      movimientos: movimientos || [],
    })
  } catch (error: any) {
    console.error("[chofer] Error en GET billetera:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
