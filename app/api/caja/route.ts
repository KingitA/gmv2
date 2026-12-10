import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { fetchAllRows, fetchByIds } from "@/lib/supabase/fetch-all"
import { todayArgentina, startOfDayArgentina, endOfDayArgentina } from "@/lib/utils"
import { fecha as fechaAR, fechaISO, moneda } from "@/lib/formato"
import { disponibleDePago } from "@/lib/cuenta-corriente/pago-disponible"
import { createAdminClient } from "@/lib/supabase/admin"
import { marcasBancoParaCaja } from "@/lib/bancos/transferencias/servidor"
import { CORTE_CAJA, COMO_SE_CONFIRMA, estadoKardex, type EstadoCaja, type ViaConfirmacion } from "@/lib/caja/confirmacion"

// ─── La Caja del Día (rediseño 10/12/2026) ──────────────────────────────────
// Una sola lista con TODOS los movimientos de plata, cada uno con su estado de confirmación
// (lib/caja/confirmacion): cobros, pagos a proveedores, gastos, movimientos entre cuentas,
// rendiciones, lo que trajo el banco y nadie cargó, e impuestos / gastos bancarios.
//   filas:      los movimientos del día pedido
//   pendientes: TODO lo que falta confirmar (o registrar / imputar), de cualquier fecha desde el corte
// Fuentes: kardex_contable (lo asentado), pagos_clientes pendientes, rendiciones abiertas,
// banco_extractos_movimientos (lo que vio el banco), cargos propuestos (tanda 5 de bancos).

type Estado = { tipo: "ok" | "info" | "accion" | "esperando" | "error"; texto: string }

interface BancoMov {
  movimiento_id: string
  cuenta_bancaria_id: string
  cuenta: string
  monto: number
  nombre: string | null
  cuit: string | null
  concepto: string | null
  /** credito_cliente: transferencia de un cliente (se vincula a un cobro) · otro: débito u otro crédito */
  tipo: "credito_cliente" | "otro"
  propuesta: { pago_id: string; detalle_id: string; cliente_id: string; cliente: string; por: string } | null
  sugerencias: { cliente_id: string; nombre: string; localidad: string | null; por: string }[]
  informadas: { pago_id: string; detalle_id: string; cliente: string; fecha: string; banco: string }[]
}

interface FilaCaja {
  id: string
  fuente: "kardex" | "pago" | "rendicion" | "banco" | "cargo" | "vep"
  categoria: "cobro" | "transferencia" | "echeq" | "proveedor" | "rendicion" | "interno" | "gasto"
  hora: string | null // ISO — la pantalla la muestra en hora argentina
  fecha: string // día (AAAA-MM-DD, hora argentina)
  quien: string
  sub: string
  medio: string
  entrada: number | null
  salida: number | null
  neutro: number | null
  estado: Estado
  // ── Confirmación (lib/caja/confirmacion) ──
  est: EstadoCaja
  via: ViaConfirmacion | null
  /** Confirmado: cómo / por quién. Pendiente: cómo se va a confirmar. */
  como: string | null
  // ── Detalle ──
  cuenta_txt: string
  forma: string
  cargo: string | null
  desde_donde: string | null
  num: string | null
  cuentas: string[]
  kardex_id?: string | null
  cliente_id?: string | null
  pago_id?: string | null
  rendicion_id?: string | null
  orden_pago_id?: string | null
  confirmable?: boolean
  detalles_resumen?: { tipo: string; monto: number; color?: string | null; descripcion: string }[]
  requiere_color?: boolean
  observaciones?: string | null
  sin_imputaciones?: boolean
  imputable?: boolean
  imputacion_disponible?: number
  banco?: "confirmada" | "no_aparecio"
  banco_mov?: BancoMov
  cargo_mov_id?: string
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
const num = (v: unknown) => Number(v ?? 0)
const FIRMA_PENDIENTE = new Set(["preparada", "enviada_a_firma", "en_proceso", "error"])
const DESDE_COBRADOR: Record<string, string> = { viajante: "App vendedor", vendedor: "App vendedor", chofer: "App chofer", oficina: "Mostrador / oficina" }

export async function GET(request: NextRequest) {
  const auth = await requirePermiso("caja")
  if (auth.error) return auth.error
  try {
    const supabase = await createClient()
    const admin = createAdminClient()
    const { searchParams } = new URL(request.url)
    const fecha = searchParams.get("fecha") || todayArgentina()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return NextResponse.json({ error: "fecha inválida (YYYY-MM-DD)" }, { status: 400 })
    }
    const desde = startOfDayArgentina(fecha)
    const hasta = endOfDayArgentina(fecha)
    const KCOLS =
      "id, fecha, created_at, tipo_movimiento, concepto, monto, gastos, color, metodo, origen_tipo, origen_id, destino_tipo, destino_id, referencia_tipo, referencia_id, pago_id, cheque_id, cliente_id, cobrador_id, verificado, verificado_por, verificado_at"

    const [kardexDia, kardexPend, pendientesRes, rendicionesRes, cajasRes, bancosRes, invRes, saldosRes] = await Promise.all([
      fetchAllRows<any>(
        () => supabase.from("kardex_contable").select(KCOLS).gte("fecha", desde).lte("fecha", hasta).neq("tipo_movimiento", "APERTURA_SALDO"),
        "created_at"
      ),
      // Sin confirmar de OTROS días (desde el corte): pagos a proveedores, egresos, movimientos entre cuentas
      fetchAllRows<any>(
        () =>
          supabase.from("kardex_contable").select(KCOLS)
            .eq("verificado", false)
            .in("tipo_movimiento", ["PAGO_PROVEEDOR", "TRANSFERENCIA_INTERNA", "EGRESO_GENERAL"])
            .gte("fecha", `${CORTE_CAJA}T03:00:00Z`)
            .or(`fecha.lt.${desde},fecha.gt.${hasta}`),
        "created_at"
      ),
      supabase
        .from("pagos_clientes")
        .select(
          "id, cliente_id, monto, fecha_pago, estado, cobrador_tipo, creado_por, created_at, observaciones, clientes(nombre), pagos_detalle(tipo_pago, monto, banco, numero_cheque, fecha_cheque, color_cheque, referencia, numero_comprobante_pago, fecha_transferencia, cuenta_bancaria_id, caja_id), imputaciones(estado)"
        )
        .in("estado", ["pendiente", "pendiente_rendicion"])
        .order("created_at", { ascending: true }),
      supabase
        .from("rendiciones")
        .select("id, cobrador_id, cobrador_tipo, fecha, efectivo_declarado, efectivo_registrado, diferencia, observaciones, created_at, rendicion_items(pago_id)")
        .eq("estado", "abierta")
        .order("created_at", { ascending: true }),
      supabase.from("cajas_financieras").select("id, nombre").eq("activo", true),
      supabase.from("cuentas_bancarias").select("id, nombre, banco").eq("activo", true),
      supabase.from("cuentas_inversion").select("*").eq("activo", true),
      supabase.from("saldos_financieros").select("cuenta_tipo, cuenta_id, color, saldo"),
    ])
    if (pendientesRes.error) throw pendientesRes.error
    if (rendicionesRes.error) throw rendicionesRes.error

    const idsDia = new Set(kardexDia.map((k) => k.id))
    const kardex = [...kardexDia, ...kardexPend.filter((k) => !idsDia.has(k.id))]
    const pendientes = pendientesRes.data || []
    const rendiciones = rendicionesRes.data || []
    const cajas = cajasRes.data || []
    const bancos = bancosRes.data || []
    const saldos = saldosRes.data || []

    // ── Nombres de cuentas (CAJA / BANCO / INVERSION / BILLETERA) ──
    const nombreCuenta = new Map<string, string>()
    for (const c of cajas) nombreCuenta.set(`CAJA:${c.id}`, c.nombre)
    for (const b of bancos) nombreCuenta.set(`BANCO:${b.id}`, b.nombre)
    for (const i of ((invRes.error ? [] : invRes.data) as any[]) || []) nombreCuenta.set(`INVERSION:${i.id}`, i.nombre)

    const billeteraIds = [
      ...new Set(
        kardex
          .flatMap((k) => [k.origen_tipo === "BILLETERA" ? k.origen_id : null, k.destino_tipo === "BILLETERA" ? k.destino_id : null])
          .filter(Boolean) as string[]
      ),
    ]
    if (billeteraIds.length) {
      const vend = await fetchByIds<any>((chunk) => supabase.from("vendedores").select("id, nombre").in("id", chunk), billeteraIds)
      for (const v of vend) nombreCuenta.set(`BILLETERA:${v.id}`, `Billetera ${v.nombre}`)
      const sinNombre = billeteraIds.filter((id) => !nombreCuenta.has(`BILLETERA:${id}`))
      if (sinNombre.length) {
        const usr = await fetchByIds<any>((chunk) => supabase.from("usuarios").select("id, nombre").in("id", chunk), sinNombre)
        for (const u of usr) nombreCuenta.set(`BILLETERA:${u.id}`, `Billetera ${u.nombre}`)
      }
    }
    const cuenta = (tipo?: string | null, id?: string | null) => {
      if (!tipo) return ""
      if (tipo === "EN_CARTERA") return "Cartera de cheques"
      if (tipo === "EXTERNO") return "Externo"
      if (tipo === "GASTO") return "Gasto"
      if (!id) return cap(tipo.toLowerCase())
      return nombreCuenta.get(`${tipo}:${id}`) ?? cap(tipo.toLowerCase())
    }
    const esFondo = (t?: string | null) => t === "CAJA" || t === "BANCO" || t === "INVERSION" || t === "BILLETERA"
    const cuentasDe = (k: any) =>
      [esFondo(k.origen_tipo) ? cuenta(k.origen_tipo, k.origen_id) : null, esFondo(k.destino_tipo) ? cuenta(k.destino_tipo, k.destino_id) : null].filter(Boolean) as string[]

    // ── Enriquecimiento por lotes ──
    const clienteIds = [...new Set(kardex.map((k) => k.cliente_id).filter(Boolean) as string[])]
    const proveedorIds = [
      ...new Set(
        kardex.flatMap((k) => [k.origen_tipo === "PROVEEDOR" ? k.origen_id : null, k.destino_tipo === "PROVEEDOR" ? k.destino_id : null]).filter(Boolean) as string[]
      ),
    ]
    const chequeIds = [...new Set(kardex.map((k) => k.cheque_id).filter(Boolean) as string[])]
    const opIds = [...new Set(kardex.filter((k) => k.referencia_tipo === "orden_pago" && k.referencia_id).map((k) => k.referencia_id as string))]
    const personaIds = [
      ...new Set([
        ...(rendiciones.map((r: any) => r.cobrador_id).filter(Boolean) as string[]),
        ...(kardex.map((k: any) => k.cobrador_id).filter(Boolean) as string[]),
        ...(kardex.map((k: any) => k.verificado_por).filter(Boolean) as string[]),
        ...((pendientes as any[]).map((p) => p.creado_por).filter(Boolean) as string[]),
      ]),
    ]

    const [clientesArr, proveedoresArr, chequesArr, opsArr, vendedoresArr, profilesArr, usuariosArr, opsBancoArr] = await Promise.all([
      clienteIds.length ? fetchByIds<any>((c) => supabase.from("clientes").select("id, nombre").in("id", c), clienteIds) : [],
      proveedorIds.length ? fetchByIds<any>((c) => supabase.from("proveedores").select("id, nombre").in("id", c), proveedorIds) : [],
      chequeIds.length ? fetchByIds<any>((c) => supabase.from("cheques").select("id, banco, numero, monto, fecha_vencimiento, es_echeq").in("id", c), chequeIds) : [],
      opIds.length ? fetchByIds<any>((c) => supabase.from("ordenes_pago").select("id, numero_op, proveedor_id").in("id", c), opIds) : [],
      personaIds.length ? fetchByIds<any>((c) => supabase.from("vendedores").select("id, nombre").in("id", c), personaIds) : [],
      personaIds.length ? fetchByIds<any>((c) => supabase.from("profiles").select("id, nombre").in("id", c), personaIds) : [],
      personaIds.length ? fetchByIds<any>((c) => supabase.from("usuarios").select("id, nombre").in("id", c), personaIds) : [],
      // Órdenes de pago mandadas al banco (Credicoop): ¿esperan la firma?
      opIds.length
        ? fetchByIds<any>((c) => admin.from("bancos_operaciones").select("orden_pago_id, estado, tipo, created_at").in("orden_pago_id", c), opIds).catch(() => [])
        : [],
    ])

    // Imputación disponible por pago confirmado (chip "Falta imputar")
    const pagoIdsKardex = [...new Set(kardex.filter((k) => k.tipo_movimiento === "COBRO_CLIENTE" && k.pago_id).map((k) => k.pago_id as string))]
    const [pagosKardexArr, imputacionesArr, anticiposArr] = await Promise.all([
      pagoIdsKardex.length
        ? fetchByIds<any>((c) => supabase.from("pagos_clientes").select("id, monto, cliente_id, cobrador_tipo, estado, creado_por").in("id", c), pagoIdsKardex)
        : [],
      pagoIdsKardex.length
        ? fetchByIds<any>(
            (c) => supabase.from("imputaciones").select("pago_id, monto_imputado, estado").in("pago_id", c).in("estado", ["pendiente", "confirmado"]),
            pagoIdsKardex
          )
        : [],
      // Anticipos de pedidos todavía sin facturar: la plata espera la factura, no "falta imputar"
      pagoIdsKardex.length
        ? fetchByIds<any>((c) => supabase.from("pedidos").select("numero_pedido, anticipo_pago_id").in("anticipo_pago_id", c), pagoIdsKardex).catch(() => [])
        : [],
    ])
    const pagoKardexDe = new Map(pagosKardexArr.map((p) => [p.id, p]))
    const impsPorPago = new Map<string, any[]>()
    for (const i of imputacionesArr) {
      if (!impsPorPago.has(i.pago_id)) impsPorPago.set(i.pago_id, [])
      impsPorPago.get(i.pago_id)!.push(i)
    }
    const anticipoDe = new Map<string, string>()
    for (const p of anticiposArr) anticipoDe.set(p.anticipo_pago_id, String(p.numero_pedido))

    const clienteNombre = new Map(clientesArr.map((c) => [c.id, c.nombre]))
    const proveedorNombre = new Map(proveedoresArr.map((p) => [p.id, p.nombre]))
    const chequeDe = new Map(chequesArr.map((c) => [c.id, c]))
    const opDe = new Map(opsArr.map((o) => [o.id, o]))
    const persona = new Map<string, string>()
    for (const u of usuariosArr) persona.set(u.id, u.nombre)
    for (const v of vendedoresArr) persona.set(v.id, v.nombre)
    for (const p of profilesArr) if (p.nombre) persona.set(p.id, p.nombre)
    const firmaPendienteDe = new Set<string>()
    for (const o of opsBancoArr as any[]) if (o.orden_pago_id && FIRMA_PENDIENTE.has(o.estado)) firmaPendienteDe.add(o.orden_pago_id)

    // Caja chica: referencia del arqueo diario
    const cajaChica = cajas.find((c) => c.nombre?.toLowerCase().includes("chica")) || null
    const saldoCajaChica = cajaChica
      ? saldos.filter((s) => s.cuenta_tipo === "CAJA" && s.cuenta_id === cajaChica.id && s.color === "BLANCO").reduce((acc, s) => acc + num(s.saldo), 0)
      : 0

    const confirmadoPor = (k: any) =>
      k.verificado ? `${k.verificado_por ? persona.get(k.verificado_por) ?? "" : ""}${k.verificado_at ? ` · ${fechaAR(k.verificado_at)}` : ""}`.trim() || "confirmado" : null

    // ── 1) Filas desde el libro (kardex) ──
    const filas: FilaCaja[] = []
    const filasOtroDia: FilaCaja[] = []
    for (const k of kardex) {
      const monto = Math.abs(num(k.monto))
      const cheque = k.cheque_id ? chequeDe.get(k.cheque_id) : null
      const chequeTxt = cheque
        ? `${cheque.es_echeq ? "Echeq" : "Cheque"} ${cheque.banco} ${cheque.numero} · vence ${fechaAR(cheque.fecha_vencimiento) || "—"}`
        : null
      const esDeCajaChica = cajaChica && k.origen_tipo === "CAJA" && k.origen_id === cajaChica.id
      const haciaCajaChica = cajaChica && k.destino_tipo === "CAJA" && k.destino_id === cajaChica.id
      // El libro guarda quién lo cargó en cobrador_id (kardex_registrar: COALESCE(cobrador, usuario))
      const cargoPor = k.cobrador_id ? persona.get(k.cobrador_id) ?? null : null

      const base: FilaCaja = {
        id: `k-${k.id}`,
        fuente: "kardex",
        categoria: "interno",
        hora: k.created_at ?? k.fecha,
        fecha: fechaISO(k.fecha) || fecha,
        quien: k.concepto || cap((k.tipo_movimiento || "").replaceAll("_", " ").toLowerCase()),
        sub: "",
        medio: "",
        entrada: null,
        salida: null,
        neutro: null,
        estado: { tipo: "ok", texto: "✓ Registrado" },
        est: "ok",
        via: null,
        como: confirmadoPor(k),
        cuenta_txt: "",
        forma: cap((k.metodo || "").replaceAll("_", " ").toLowerCase()),
        cargo: cargoPor,
        desde_donde: null,
        num: null,
        cuentas: cuentasDe(k),
        kardex_id: k.id,
        cliente_id: k.cliente_id,
        pago_id: k.pago_id,
      }
      const de = cuenta(k.origen_tipo, k.origen_id)
      const a = cuenta(k.destino_tipo, k.destino_id)

      switch (k.tipo_movimiento) {
        case "COBRO_CLIENTE": {
          const esTransf = k.metodo === "TRANSFERENCIA"
          const esEcheq = !!cheque?.es_echeq
          const esCheque = k.metodo === "CHEQUE_TERCERO" || k.metodo === "CHEQUE_PROPIO"
          base.categoria = esEcheq ? "echeq" : esTransf ? "transferencia" : "cobro"
          base.quien = (k.cliente_id && clienteNombre.get(k.cliente_id)) || k.concepto || "Cobro"
          base.sub = "Cobro"
          base.forma = esEcheq ? "Echeq" : esTransf ? "Transferencia" : esCheque ? "Cheque físico" : "Efectivo"
          base.num = cheque ? String(cheque.numero ?? "") || null : null
          const pagoK = k.pago_id ? pagoKardexDe.get(k.pago_id) : null
          if (pagoK?.creado_por) base.cargo = persona.get(pagoK.creado_por) ?? base.cargo
          base.desde_donde = DESDE_COBRADOR[pagoK?.cobrador_tipo ?? ""] ?? null
          const esEfectivo = !esTransf && !esCheque && !esEcheq
          const enCalle = k.destino_tipo === "BILLETERA" || (esEfectivo && pagoK?.cobrador_tipo && pagoK.cobrador_tipo !== "oficina")
          if (enCalle) {
            // Efectivo cobrado en la calle: está en la billetera, entra con la rendición (informativo)
            base.sub = "Cobro en calle"
            base.medio = `Efectivo en billetera de ${persona.get(k.cobrador_id) ?? pagoK?.cobrador_tipo ?? "cobrador"} → entra a caja con la rendición`
            base.cuenta_txt = `a ${a || "billetera"}`
            base.neutro = monto
            base.estado = { tipo: "ok", texto: "✓ En billetera" }
            base.como = "en la billetera del cobrador; entra con la rendición"
            break
          }
          base.cuenta_txt = `a ${a}`
          base.medio = esTransf ? `Transferencia → ${a}` : esCheque ? (chequeTxt ?? "Cheque") : `Efectivo → ${a}`
          base.entrada = monto
          if (pagoK?.estado === "anulado") {
            base.estado = { tipo: "error", texto: "✗ Anulado" }
            base.como = "anulado"
            break
          }
          base.como = "confirmado"
          const disponible = pagoK ? disponibleDePago(pagoK.monto, impsPorPago.get(k.pago_id)) : 0
          const anticipo = k.pago_id ? anticipoDe.get(k.pago_id) : null
          if (pagoK && disponible > 0.01 && (k.cliente_id || pagoK.cliente_id)) {
            base.imputable = true
            base.imputacion_disponible = disponible
            base.cliente_id = k.cliente_id || pagoK.cliente_id
            if (anticipo) {
              base.estado = { tipo: "ok", texto: `Anticipo del pedido ${anticipo}` }
              base.como = `anticipo del pedido ${anticipo}: se imputa solo cuando se facture`
            } else {
              base.estado = { tipo: "accion", texto: "Imputar" }
              base.est = "imputar"
            }
          } else {
            base.estado = { tipo: "ok", texto: "✓ Imputado" }
          }
          break
        }
        case "RENDICION_VIAJE": {
          base.categoria = "rendicion"
          const nombreCobrador = k.cobrador_id ? persona.get(k.cobrador_id) : null
          base.quien = nombreCobrador ? `Rendición ${nombreCobrador}` : "Rendición"
          base.sub = "Rendición confirmada"
          base.forma = "Efectivo"
          base.cuenta_txt = `a ${a}`
          base.medio = `Efectivo → ${a}`
          base.entrada = monto
          base.estado = { tipo: "ok", texto: "✓ Rendición confirmada" }
          base.como = base.como ?? "rendición cerrada"
          break
        }
        case "PAGO_PROVEEDOR": {
          const op = k.referencia_tipo === "orden_pago" ? opDe.get(k.referencia_id) : null
          const esAnulacion = k.referencia_tipo === "orden_pago_anulacion" || k.origen_tipo === "PROVEEDOR"
          const provId = esAnulacion
            ? (k.origen_tipo === "PROVEEDOR" ? k.origen_id : op?.proveedor_id)
            : (k.destino_tipo === "PROVEEDOR" ? k.destino_id : op?.proveedor_id)
          base.categoria = "proveedor"
          base.quien = (provId && proveedorNombre.get(provId)) || k.concepto || "Pago a proveedor"
          base.desde_donde = op ? "Orden de pago" : null
          base.num = op ? String(op.numero_op) : null
          if (chequeTxt) base.forma = cheque?.es_echeq ? "Echeq" : "Cheque"
          if (esAnulacion) {
            base.sub = "Anulación de orden de pago"
            base.cuenta_txt = `vuelve a ${a}`
            base.medio = `Vuelve a ${a}`
            base.entrada = monto
            base.estado = { tipo: "ok", texto: "OP anulada" }
            base.como = "orden de pago anulada"
          } else {
            base.sub = op ? `Orden de pago ${op.numero_op}` : "Pago a proveedor"
            base.cuenta_txt = `de ${de}`
            base.medio = k.metodo === "TRANSFERENCIA" ? `Transferencia desde ${de}` : k.metodo === "EFECTIVO" ? `Efectivo de ${de}` : (chequeTxt ?? base.forma)
            base.salida = monto
            base.estado = { tipo: "ok", texto: "OP confirmada" }
          }
          base.orden_pago_id = op?.id ?? null
          const e = estadoKardex(k, cajaChica?.id ?? null, !!op && firmaPendienteDe.has(op.id))
          base.est = e.estado
          base.via = e.via
          break
        }
        case "TRANSFERENCIA_INTERNA": {
          base.categoria = "interno"
          base.quien = k.concepto && !/^transferencia/i.test(k.concepto) ? k.concepto : `De ${de} a ${a}`
          base.sub = "Movimiento entre cuentas"
          base.cuenta_txt = `de ${de} a ${a}`
          base.medio = `${de} → ${a}`
          if (esDeCajaChica) base.salida = monto
          else if (haciaCajaChica) base.entrada = monto
          else base.neutro = monto
          base.estado = { tipo: "info", texto: "✓ Movido" }
          base.desde_donde = "Caja del día"
          const e = estadoKardex(k, cajaChica?.id ?? null)
          base.est = e.estado
          base.via = e.via
          break
        }
        case "EGRESO_GENERAL":
        case "GASTO_BANCARIO": {
          const esBanco = k.tipo_movimiento === "GASTO_BANCARIO"
          base.categoria = esBanco ? "gasto" : "interno"
          base.quien = k.concepto || "Egreso"
          base.sub = esBanco ? "Gasto bancario" : "Egreso"
          base.cuenta_txt = `de ${de}`
          base.medio = de
          base.forma = esBanco ? "Débito del banco" : base.forma || "Efectivo"
          if (k.origen_tipo === "BILLETERA") {
            base.sub = "Gasto de viaje"
            base.neutro = monto
          } else base.salida = monto
          base.estado = { tipo: "info", texto: "✓ Registrado" }
          if (esBanco) {
            base.como = "lo trajo el banco"
            base.cargo = "el banco"
          } else {
            const e = estadoKardex(k, cajaChica?.id ?? null)
            base.est = e.estado
            base.via = e.via
          }
          break
        }
        case "RETIRO_BILLETERA": {
          base.quien = k.concepto || "Retiro de billetera"
          base.sub = "Retiro"
          base.cuenta_txt = `de ${de}`
          base.medio = de
          base.salida = monto
          base.estado = { tipo: "info", texto: "✓ Registrado" }
          break
        }
        case "DEPOSITO_CHEQUE":
        case "ACREDITACION_CHEQUE": {
          base.quien = k.concepto || (k.tipo_movimiento === "DEPOSITO_CHEQUE" ? "Depósito de cheque" : "Acreditación de cheque")
          base.sub = k.tipo_movimiento === "DEPOSITO_CHEQUE" ? "Cheque al banco" : "Cheque acreditado"
          base.cuenta_txt = `de ${de} a ${a}`
          base.forma = "Cheque"
          base.num = cheque ? String(cheque.numero ?? "") || null : null
          base.medio = chequeTxt ?? `${de} → ${a}`
          base.neutro = monto
          base.estado = { tipo: "info", texto: k.tipo_movimiento === "DEPOSITO_CHEQUE" ? "✓ Depositado" : "✓ Acreditado" }
          break
        }
        case "ANULACION_COBRO": {
          base.categoria = "cobro"
          base.quien = (k.cliente_id && clienteNombre.get(k.cliente_id)) || k.concepto || "Anulación"
          base.sub = "Cobro anulado"
          base.medio = k.concepto || ""
          base.cuenta_txt = `de ${de}`
          base.salida = monto
          base.estado = { tipo: "error", texto: "✗ Anulado" }
          base.como = "anulado"
          break
        }
        case "DEBITO_CHEQUE_RECHAZADO": {
          base.categoria = "cobro"
          base.quien = (k.cliente_id && clienteNombre.get(k.cliente_id)) || k.concepto || "Cheque rechazado"
          base.sub = "Cheque rechazado · vuelve a la deuda del cliente"
          base.medio = chequeTxt ?? ""
          base.cuenta_txt = `de ${de}`
          base.salida = monto
          base.estado = { tipo: "error", texto: "✗ Rechazado" }
          base.como = "rechazado por el banco"
          break
        }
        case "AJUSTE_CAJA": {
          base.quien = k.concepto || "Ajuste de caja"
          base.sub = "Ajuste auditado"
          base.cuenta_txt = cuenta(k.destino_tipo ?? k.origen_tipo, k.destino_id ?? k.origen_id)
          base.medio = base.cuenta_txt
          if (num(k.monto) >= 0) base.entrada = monto
          else base.salida = monto
          base.estado = { tipo: "info", texto: "Ajuste" }
          base.como = "ajuste auditado"
          break
        }
        default: {
          base.neutro = monto
          base.cuenta_txt = `de ${de} a ${a}`
          base.medio = `${de} → ${a}`
        }
      }
      if (base.est !== "ok" && base.via) base.como = COMO_SE_CONFIRMA[base.via]
      if (idsDia.has(k.id)) filas.push(base)
      else if (base.est !== "ok") filasOtroDia.push(base)
    }

    // ── 2) Cobros cargados y todavía sin confirmar ──
    const pagosEnRendicion = new Set(rendiciones.flatMap((r: any) => (r.rendicion_items || []).map((i: any) => i.pago_id)))
    const filasPend: FilaCaja[] = []
    const filasPendAnteriores: FilaCaja[] = []
    for (const p of pendientes as any[]) {
      const enRendicion = pagosEnRendicion.has(p.id)
      const detalles: any[] = p.pagos_detalle || []
      const esEcheq = (d: any) => d.tipo_pago === "cheque" && d.color_cheque === "ECHEQ"
      const relevantes =
        p.estado === "pendiente_rendicion" || enRendicion
          ? detalles.filter((d) => d.tipo_pago === "transferencia" || d.tipo_pago === "deposito" || esEcheq(d))
          : detalles
      if (!relevantes.length) continue

      const montoRelevante = relevantes.reduce((s, d) => s + num(d.monto), 0)
      const tieneEcheq = relevantes.some(esEcheq)
      const tieneTransf = relevantes.some((d) => d.tipo_pago === "transferencia" || d.tipo_pago === "deposito")
      const tieneCheque = relevantes.some((d) => d.tipo_pago === "cheque" && !esEcheq(d))
      const conMonto = (txt: string, d: any) => `${txt} · ${moneda(num(d.monto))}`
      const partes = relevantes.map((d) => {
        if (d.tipo_pago === "transferencia")
          return conMonto(`Transferencia${d.banco ? ` → ${d.banco}` : ""}${d.numero_comprobante_pago || d.referencia ? ` · op. ${d.numero_comprobante_pago || d.referencia}` : ""}`, d)
        if (d.tipo_pago === "deposito") return conMonto(`Depósito${d.banco ? ` → ${d.banco}` : ""}`, d)
        if (esEcheq(d)) return conMonto(`Echeq${d.banco ? ` · ${d.banco}` : ""}${d.numero_cheque ? ` ${d.numero_cheque}` : ""}${d.fecha_cheque ? ` · vence ${fechaAR(d.fecha_cheque)}` : ""}`, d)
        if (d.tipo_pago === "cheque")
          return conMonto(`Cheque${d.banco ? ` ${d.banco}` : ""}${d.numero_cheque ? ` ${d.numero_cheque}` : ""}${d.color_cheque && d.color_cheque !== "PENDIENTE" ? ` · ${d.color_cheque}` : ""}`, d)
        return conMonto(`Efectivo`, d)
      })
      // ¿A qué cuenta va? (la del banco informado, o la caja)
      const cuentasPago = [
        ...new Set(
          relevantes
            .map((d) => (d.cuenta_bancaria_id ? nombreCuenta.get(`BANCO:${d.cuenta_bancaria_id}`) : d.caja_id ? nombreCuenta.get(`CAJA:${d.caja_id}`) : null))
            .filter(Boolean) as string[]
        ),
      ]
      const registrador = p.creado_por ? persona.get(p.creado_por) : null
      const deCalle = p.cobrador_tipo && p.cobrador_tipo !== "oficina"
      const esDigital = (d: any) => d.tipo_pago === "transferencia" || d.tipo_pago === "deposito" || esEcheq(d)
      const confirmable = !enRendicion && (p.estado === "pendiente" || detalles.every(esDigital))
      const requiereColor = detalles.some((d) => d.tipo_pago === "cheque" && !esEcheq(d) && (!d.color_cheque || d.color_cheque === "PENDIENTE"))
      const detallesResumen = relevantes.map((d) => ({
        tipo: esEcheq(d) ? "echeq" : d.tipo_pago,
        monto: num(d.monto),
        color: d.color_cheque || null,
        descripcion:
          d.tipo_pago === "cheque"
            ? `${d.banco ?? ""} ${d.numero_cheque ?? ""}`.trim()
            : d.tipo_pago === "transferencia"
              ? `${d.banco ?? ""}${d.numero_comprobante_pago || d.referencia ? ` · op. ${d.numero_comprobante_pago || d.referencia}` : ""}`.trim()
              : "",
      }))
      const sinImputar = !(p.imputaciones || []).some((i: any) => i.estado !== "anulado")
      const via: ViaConfirmacion = !confirmable ? "rendicion" : tieneEcheq || tieneTransf ? "banco" : "arqueo"
      const fila: FilaCaja = {
        id: `p-${p.id}`,
        fuente: "pago",
        categoria: tieneEcheq ? "echeq" : tieneTransf ? "transferencia" : "cobro",
        hora: p.created_at,
        fecha: String(p.fecha_pago ?? "").slice(0, 10) || fecha,
        quien: p.clientes?.nombre ?? "Cliente",
        sub: (deCalle ? `cargó ${p.cobrador_tipo}` : "Cobro en oficina") + (registrador ? ` · registró ${registrador}` : "") + (enRendicion ? " · declarado en rendición" : ""),
        medio: partes.join("  +  "),
        entrada: montoRelevante,
        salida: null,
        neutro: null,
        estado: !confirmable
          ? { tipo: "info", texto: enRendicion ? "Se confirma con su rendición" : "Llega con la rendición" }
          : { tipo: "accion", texto: tieneEcheq ? "Aceptar echeq" : tieneTransf ? "Confirmar" : tieneCheque ? "Confirmar cheque" : "Confirmar efectivo" },
        est: "pend",
        via,
        como: COMO_SE_CONFIRMA[via],
        cuenta_txt: cuentasPago.length ? `a ${cuentasPago.join(" y ")}` : "",
        forma: [...new Set(relevantes.map((d) => (esEcheq(d) ? "Echeq" : d.tipo_pago === "cheque" ? "Cheque físico" : cap(d.tipo_pago))))].join(" + "),
        cargo: registrador ?? null,
        desde_donde: DESDE_COBRADOR[p.cobrador_tipo ?? "oficina"] ?? null,
        num: relevantes.map((d) => d.numero_comprobante_pago || d.referencia || d.numero_cheque).filter(Boolean).join(" · ") || null,
        cuentas: cuentasPago,
        cliente_id: p.cliente_id,
        pago_id: p.id,
        confirmable,
        detalles_resumen: detallesResumen,
        requiere_color: requiereColor,
        observaciones: p.observaciones || null,
        sin_imputaciones: sinImputar,
      }
      if (p.fecha_pago === fecha) filasPend.push(fila)
      else filasPendAnteriores.push(fila)
    }

    // ── 3) Rendiciones abiertas: "Esperando la plata" ──
    const pagosRendIds = [...pagosEnRendicion] as string[]
    const detallesRend = pagosRendIds.length
      ? await fetchByIds<any>((chunk) => supabase.from("pagos_detalle").select("pago_id, tipo_pago, monto, color_cheque").in("pago_id", chunk), pagosRendIds)
      : []
    const fisicoPorPago = new Map<string, { cheques: number; cantCheques: number }>()
    for (const d of detallesRend) {
      if (d.tipo_pago === "cheque" && d.color_cheque !== "ECHEQ") {
        const f = fisicoPorPago.get(d.pago_id) ?? { cheques: 0, cantCheques: 0 }
        f.cheques += num(d.monto)
        f.cantCheques++
        fisicoPorPago.set(d.pago_id, f)
      }
    }
    const filasRend: FilaCaja[] = rendiciones.map((r: any) => {
      const items: any[] = r.rendicion_items || []
      let cheques = 0
      let cantCheques = 0
      for (const i of items) {
        const f = fisicoPorPago.get(i.pago_id)
        if (f) {
          cheques += f.cheques
          cantCheques += f.cantCheques
        }
      }
      const efectivo = num(r.efectivo_declarado)
      const partes: string[] = []
      if (efectivo) partes.push(`${moneda(efectivo)} efectivo`)
      if (cantCheques) partes.push(`${cantCheques} cheque${cantCheques > 1 ? "s" : ""} físico${cantCheques > 1 ? "s" : ""} (${moneda(cheques)})`)
      const quien = persona.get(r.cobrador_id) ?? "cobrador"
      return {
        id: `r-${r.id}`,
        fuente: "rendicion" as const,
        categoria: "rendicion" as const,
        hora: r.created_at ?? r.fecha,
        fecha: fechaISO(r.created_at ?? r.fecha) || fecha,
        quien: `Rendición ${quien}`,
        sub: `${r.cobrador_tipo} · ${items.length} pago${items.length !== 1 ? "s" : ""} declarados`,
        medio: partes.join("  +  ") || "Sin plata física declarada",
        entrada: null,
        salida: null,
        neutro: efectivo + cheques,
        estado: { tipo: "esperando" as const, texto: "Esperando la plata" },
        est: "plata" as const,
        via: "rendicion" as const,
        como: COMO_SE_CONFIRMA.rendicion,
        cuenta_txt: "a Caja grande",
        forma: cantCheques ? (efectivo ? "Efectivo + cheques" : "Cheques") : "Efectivo",
        cargo: quien,
        desde_donde: DESDE_COBRADOR[r.cobrador_tipo] ?? null,
        num: null,
        cuentas: [...cajas.filter((c) => !c.nombre?.toLowerCase().includes("chica")).map((c) => c.nombre)].slice(0, 1),
        rendicion_id: r.id,
      }
    })

    // ── 4) Lo que vio el banco y nadie cargó + impuestos / gastos del banco sin registrar ──
    const filasBanco: FilaCaja[] = []
    try {
      const [transf, ctl] = await Promise.all([
        import("@/lib/bancos/transferencias/servidor").then((m) => m.panelTransferencias(admin)).catch(() => null),
        import("@/lib/bancos/control/servidor").then((m) => m.cargosParaCaja(admin)).catch(() => null),
      ])
      const nombreBanco = (id: string) => nombreCuenta.get(`BANCO:${id}`) ?? "Banco"
      const ya = new Set<string>()
      for (const s of transf?.sin_identificar ?? []) {
        if (s.fecha < CORTE_CAJA) continue
        ya.add(s.movimiento_id)
        filasBanco.push({
          id: `b-${s.movimiento_id}`, fuente: "banco", categoria: "transferencia",
          hora: s.hora ? `${s.fecha}T${s.hora}-03:00` : `${s.fecha}T12:00:00-03:00`, fecha: s.fecha,
          quien: s.nombre || s.concepto || "Transferencia sin nombre", sub: "Lo vio el banco", medio: s.concepto ?? "",
          entrada: s.monto, salida: null, neutro: null, estado: { tipo: "accion", texto: "Registrar" },
          est: "sin", via: "banco", como: "el banco ya lo vio: falta registrar de quién es",
          cuenta_txt: `a ${nombreBanco(s.cuenta_bancaria_id)}`, forma: "Transferencia", cargo: "el banco", desde_donde: `Banco · ${s.banco}`,
          num: null, cuentas: [nombreBanco(s.cuenta_bancaria_id)],
          banco_mov: {
            movimiento_id: s.movimiento_id, cuenta_bancaria_id: s.cuenta_bancaria_id, cuenta: nombreBanco(s.cuenta_bancaria_id), monto: s.monto,
            nombre: s.nombre, cuit: s.cuit, concepto: s.concepto, tipo: "credito_cliente",
            propuesta: s.propuesta, sugerencias: s.sugerencias, informadas: s.informadas,
          },
        })
      }
      const cargos = (ctl?.cargos ?? []).filter((c) => c.fecha >= CORTE_CAJA)
      for (const c of cargos) {
        ya.add(c.movimiento_id)
        filasBanco.push({
          id: `c-${c.movimiento_id}`, fuente: "cargo", categoria: "gasto",
          hora: `${c.fecha}T12:00:00-03:00`, fecha: c.fecha,
          quien: c.concepto, sub: c.texto, medio: c.texto,
          entrada: c.monto > 0 ? c.monto : null, salida: c.monto < 0 ? Math.abs(c.monto) : null, neutro: null,
          estado: { tipo: "accion", texto: "Registrar" },
          est: "pend", via: "banco", como: "lo trajo el banco: falta asentarlo en el libro",
          cuenta_txt: `${c.monto < 0 ? "de" : "a"} ${nombreBanco(c.cuenta_bancaria_id)}`, forma: "Débito del banco", cargo: "el banco",
          desde_donde: "Banco", num: null, cuentas: [nombreBanco(c.cuenta_bancaria_id)], cargo_mov_id: c.movimiento_id,
        })
      }
      for (const id of ctl?.reservados ?? []) ya.add(id)

      // Cualquier otro movimiento del banco sin dueño (débitos, créditos que no son de clientes)
      const { data: sueltos } = await admin
        .from("banco_extractos_movimientos")
        .select("id, cuenta_bancaria_id, fecha, hora, monto, descripcion, concepto_banco, contraparte_nombre, contraparte_cuit, estado_matching, kardex_id, pago_id")
        .in("estado_matching", ["PENDIENTE", "SUGERIDO"])
        .gte("fecha", CORTE_CAJA)
        .limit(500)
      const candidatos = ((sueltos ?? []) as any[]).filter((m) => !ya.has(m.id))
      const tomados = new Set<string>()
      if (candidatos.length) {
        for (const tabla of ["banco_transferencias_vinculos", "cheques_banco_vinculos", "bancos_cargos_registrados"]) {
          const xs = await fetchByIds<any>((c) => admin.from(tabla).select("movimiento_id").in("movimiento_id", c), candidatos.map((m) => m.id)).catch(() => [])
          for (const x of xs) tomados.add(String(x.movimiento_id))
        }
      }
      for (const m of candidatos) {
        if (tomados.has(m.id)) continue
        const monto = num(m.monto)
        const nb = nombreBanco(m.cuenta_bancaria_id)
        filasBanco.push({
          id: `b-${m.id}`, fuente: "banco", categoria: monto < 0 ? "proveedor" : "transferencia",
          hora: m.hora ? `${m.fecha}T${m.hora}-03:00` : `${m.fecha}T12:00:00-03:00`, fecha: String(m.fecha).slice(0, 10),
          quien: m.contraparte_nombre || m.concepto_banco || m.descripcion || "Movimiento del banco",
          sub: "Lo vio el banco", medio: [m.concepto_banco, m.descripcion].filter(Boolean).join(" · "),
          entrada: monto > 0 ? monto : null, salida: monto < 0 ? Math.abs(monto) : null, neutro: null,
          estado: { tipo: "accion", texto: "Registrar" },
          est: "sin", via: "banco", como: "el banco ya lo vio: falta registrar qué es",
          cuenta_txt: `${monto < 0 ? "de" : "a"} ${nb}`, forma: monto < 0 ? "Débito" : "Crédito", cargo: "el banco", desde_donde: `Banco · ${nb}`,
          num: null, cuentas: [nb],
          banco_mov: {
            movimiento_id: m.id, cuenta_bancaria_id: m.cuenta_bancaria_id, cuenta: nb, monto,
            nombre: m.contraparte_nombre ?? null, cuit: m.contraparte_cuit ?? null, concepto: m.concepto_banco || m.descripcion || null,
            tipo: "otro", propuesta: null, sugerencias: [], informadas: [],
          },
        })
      }
      // VEP de ARCA mandados a pagar desde el Panel: "Pendiente de firma" hasta que se firman; firmados,
      // esperan el débito del banco (que salda el vencimiento solo: lib/caja/saldar-auto)
      const { data: veps } = await admin.from("bancos_operaciones")
        .select("id, numero_vep, monto, estado, cuenta_bancaria_id, created_at, creado_por")
        .eq("tipo", "vep").in("estado", ["preparada", "enviada_a_firma", "en_proceso", "error", "firmada"])
        .gte("created_at", `${CORTE_CAJA}T03:00:00Z`).limit(200)
      for (const o of (veps ?? []) as any[]) {
        const nb = nombreBanco(o.cuenta_bancaria_id)
        const f = String(o.created_at).slice(0, 10)
        const firma = FIRMA_PENDIENTE.has(o.estado)
        filasBanco.push({
          id: `v-${o.id}`, fuente: "vep", categoria: "proveedor", hora: o.created_at, fecha: f,
          quien: `VEP ${o.numero_vep ?? ""} (ARCA)`.replace("  ", " "), sub: "Pago de VEP", medio: "",
          entrada: null, salida: num(o.monto), neutro: null, estado: { tipo: "info", texto: firma ? "Pendiente de firma" : "Firmado" },
          est: firma ? "firma" : "pend", via: "banco",
          como: firma ? "falta firmarlo con el token en Credicoop; después, cuando lo debita el banco" : "cuando el banco lo debita (se salda solo el vencimiento)",
          cuenta_txt: `de ${nb}`, forma: "VEP", cargo: (o.creado_por && persona.get(o.creado_por)) || null, desde_donde: "Panel de Finanzas",
          num: o.numero_vep ?? null, cuentas: [nb],
        })
      }
    } catch (e) {
      console.warn("[caja] movimientos del banco:", e)
    }

    // ── Marcas del banco sobre los cobros (tanda 3) ──
    const marcas = await marcasBancoParaCaja(admin, [...new Set(filas.map((f) => f.pago_id).filter((x): x is string => !!x))])
    for (const f of filas) if (f.pago_id && marcas.porBanco.has(f.pago_id)) { f.banco = "confirmada"; if (f.est === "ok") f.como = "lo confirmó el banco" }
    for (const f of [...filasPend, ...filasPendAnteriores]) if (f.pago_id && marcas.noAparecio.has(f.pago_id)) f.banco = "no_aparecio"

    // ── Armado final ──
    const porHora = (a: FilaCaja, b: FilaCaja) => (a.hora ?? "").localeCompare(b.hora ?? "")
    const bancoDia = filasBanco.filter((f) => f.fecha === fecha)
    const delDia = [...filas, ...filasPend, ...bancoDia].sort(porHora)
    const pendientesTodos = [
      ...delDia.filter((f) => f.est !== "ok"),
      ...filasOtroDia,
      ...filasPendAnteriores,
      ...filasBanco.filter((f) => f.fecha !== fecha),
    ].sort((a, b) => `${a.fecha}${a.hora}`.localeCompare(`${b.fecha}${b.hora}`))
    const sumables = delDia.filter((f) => f.est === "ok" || f.fuente === "kardex")
    const totales = {
      entrada: sumables.reduce((s, f) => s + num(f.entrada), 0),
      salida: sumables.reduce((s, f) => s + num(f.salida), 0),
    }

    return NextResponse.json({
      fecha,
      corte: CORTE_CAJA,
      filas: delDia,
      pendientes: pendientesTodos,
      rendiciones_abiertas: filasRend,
      totales,
      arqueo: {
        caja_chica_id: cajaChica?.id ?? null,
        caja_chica_nombre: cajaChica?.nombre ?? null,
        efectivo_esperado: saldoCajaChica,
      },
    })
  } catch (error: any) {
    console.error("[caja] error:", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
