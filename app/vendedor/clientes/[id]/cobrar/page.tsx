"use client"

import { SelectNativo } from "@/components/ui/select-buscable"
import { useEffect, useMemo, useRef, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { formatCurrency } from "@/lib/utils"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { dejarAvisoPagina, useAvisoInline } from "@/components/pagos/aviso-inline"
import { ChipBcra, ConsultandoBcra, VeredictoBcraCard, useConsultaBcraFila, useConsultasBcra } from "@/components/pagos/BcraDeudorChip"
import { EstadoFoto, clsOcr, useLectorFotos } from "@/components/pagos/foto-cheque"
import { cuitValido, editarCampo, faltantes, filaVacia, urlsDeFotos, type FilaCheque } from "@/lib/cheques/isomorfico"
import { MARCA_CONTADO } from "@/lib/constants"
import { topeAjuste } from "@/lib/cobranzas/ajuste"
import { useBackTrap } from "@/lib/vendedor/use-back-trap"
import { numero, parseMonto, redondear, fecha } from "@/lib/formato"
import { devolucionDescuentaEnCobro, vaContra, type OrigenDevolucionCobro } from "@/lib/vendedor/devolucion-cobro"

// Cobro del viajante — espejo del patrón de /caja (Caja del Día):
//  · "¿Qué paga?": pedidos con estado; tilde directa (sin casilla emergente),
//    monto editable inline que se confirma con Enter/blur. Pedido facturado
//    tildable: selecciona todos sus comprobantes (expandible para afinar).
//    Devoluciones pendientes descontables (parcial permitido).
//  · "¿Cómo paga?": filas compactas método|nº|monto|banco con semáforo BCRA
//    en cheques; detalle colapsado, total al pie.
//  · 10% contado: por pedido sin facturar (cobra el 90%) y general sobre
//    comprobantes (marca [10% CONTADO] → NC real al confirmar desde ERP;
//    acá solo se proyecta para que el 10% no quede "bailando").
//  · Diferencia al registrar: modal "ajuste por redondeo" / "dejar saldo",
//    igual que /caja. El sobrante va a cuenta solo.
//  · Header: saldo PROYECTADO primero (lo que va a deber cuando el ERP
//    confirme lo cobrado) y el real chiquito.

interface Comprobante {
  id: string
  tipo_comprobante: string
  numero_comprobante: string
  fecha: string
  total_factura: number
  saldo_pendiente: number
  /** Reservado por cobros ya registrados sin confirmar (imputaciones pendientes) */
  en_cobro?: number
  /** Parte del en_cobro cuyas entregas viajaron marcadas [10% CONTADO] */
  en_cobro_contado?: number
  pedido_id: string | null
}

// Saldo realmente cobrable HOY: el del libro menos lo que ya está en un cobro
// registrado sin confirmar — evita cobrar dos veces el mismo comprobante.
const saldoCobrable = (cp: Comprobante) =>
  Math.max(0, Math.round((cp.saldo_pendiente - (cp.en_cobro || 0)) * 100) / 100)

interface PedidoCobro {
  id: string
  numero_pedido: string | null
  fecha: string
  estado: string
  total: number
  pago_contado_10: boolean
  anticipo_pago_id: string | null
  facturado: boolean
  cobrable: boolean
}

interface DevolucionPendiente {
  id: string
  numero_devolucion: string | null
  pedido_id: string | null
  monto_total: number
  /** VALOR en cobro (regla única): precio de factura neto del 10% si fue contado, menos lo ya descontado */
  restante: number
  aplica_10?: boolean
  valor_total?: number
  /** P2-29: comprobantes de origen (ata = se debe: solo descuenta si se cobra) */
  origenes?: OrigenDevolucionCobro[]
}

interface Cliente {
  id: string
  nombre: string
  saldo_actual: number
  saldo_proyectado?: number
}

// Fila de cheque/transferencia (lib/cheques/fila): nace de la foto al instante, el OCR la
// completa en segundo plano y marca qué campos vinieron de la foto.
type Metodo = FilaCheque

interface CuentaBancaria {
  id: string
  banco: string
  nombre: string | null
  alias: string | null
}

const ESTADO_PEDIDO: Record<string, { label: string; cls: string }> = {
  pendiente: { label: "PENDIENTE", cls: "bg-yellow-100 text-yellow-700" },
  impreso: { label: "IMPRESO", cls: "bg-blue-100 text-blue-700" },
  en_preparacion: { label: "EN PREPARACIÓN", cls: "bg-blue-100 text-blue-700" },
  en_viaje: { label: "EN VIAJE", cls: "bg-indigo-100 text-indigo-700" },
  entregado: { label: "ENTREGADO", cls: "bg-green-100 text-green-700" },
  confirmado: { label: "CONFIRMADO", cls: "bg-blue-100 text-blue-700" },
}

let seqMetodo = 0
const nuevoMetodo = (tipo: Metodo["tipo"]): Metodo => filaVacia(`m-${Date.now().toString(36)}-${(seqMetodo++).toString(36)}`, tipo)

const round2 = (n: number) => redondear(n)

// Input de monto que NO hace bailar el resumen: confirma con Enter o al salir
function MontoInput({
  valor,
  onCommit,
  className,
  placeholder,
}: {
  valor: number
  onCommit: (v: number) => void
  className?: string
  placeholder?: string
}) {
  // Fuera de edición se ve "1.500,00"; lo tipeado se entiende en formato argentino (parseMonto)
  const mostrar = (v: number) => (v ? numero(v) : "")
  const [texto, setTexto] = useState(mostrar(valor))
  useEffect(() => {
    setTexto(mostrar(valor))
  }, [valor])
  const commit = () => {
    const v = Math.max(0, parseMonto(texto) ?? 0)
    onCommit(v)
    setTexto(mostrar(v))
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      value={texto}
      placeholder={placeholder || "0"}
      onChange={(e) => setTexto(e.target.value.replace(/[^\d.,]/g, ""))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit()
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      className={className || "w-28 rounded-lg border border-gray-300 px-2 py-2 text-right font-bold bg-white"}
    />
  )
}

// Semáforo BCRA de la fila: la consulta corre en segundo plano (components/pagos/BcraDeudorChip)
// apenas el CUIT queda completo y válido; el cobro se registra sin esperarla. Si el
// resultado llega después de registrar, lo avisa el layout (AvisosBcraGlobal).
function BcraFila({ fila, clienteNombre, detalle }: { fila: Metodo; clienteNombre: string | null; detalle: boolean }) {
  const consulta = useConsultaBcraFila(
    fila.id,
    fila.tipo === "cheque" && fila.cuit_emisor ? { cuits: [fila.cuit_emisor], banco: fila.banco, numero_cheque: fila.numero_cheque, monto: fila.monto, cliente_nombre: clienteNombre } : null,
  )
  if (!consulta) return null
  if (detalle) {
    if (consulta.consultando) return <ConsultandoBcra />
    return consulta.veredicto && consulta.veredicto.veredicto !== "apto" ? <VeredictoBcraCard v={consulta.veredicto} /> : null
  }
  return <ChipBcra consulta={consulta} />
}

export default function VendedorCobrarPage() {
  const router = useRouter()
  const { id } = useParams<{ id: string }>()
  // Errores y rechazos dentro de la pantalla (nada de alert() nativo)
  const { mostrar: avisar, Aviso } = useAvisoInline()

  const [cliente, setCliente] = useState<Cliente | null>(null)
  const [comprobantes, setComprobantes] = useState<Comprobante[]>([])
  const [pedidos, setPedidos] = useState<PedidoCobro[]>([])
  const [devoluciones, setDevoluciones] = useState<DevolucionPendiente[]>([])
  // Plata A FAVOR del cliente (créditos NC/REV + entregas a cuenta): líneas
  // TILDABLES igual que el sistema viejo de Recibos — el crédito elegido
  // descuenta del total a saldar y se aplica al confirmarse el cobro.
  const [creditos, setCreditos] = useState<{ id: string; tipo_comprobante: string; numero_comprobante: string; saldo_pendiente: number }[]>([])
  const [aCuenta, setACuenta] = useState<{ pago_id: string; fecha: string; disponible: number; estado?: string; monto?: number; mia?: boolean }[]>([])
  // ¿Qué lista se ve? Facturados (lo que existe de verdad) o pedidos en curso
  const [tab, setTab] = useState<"fact" | "pend">("fact")
  const [totalAFavor, setTotalAFavor] = useState(0)
  // credSel: clave "nc:<id>" | "ac:<id>" → monto a usar de ese crédito
  const [credSel, setCredSel] = useState<Record<string, number>>({})
  // cred10: crédito de MERCADERÍA sin el 10% hecho → se le aplica el 10% en
  // contra al usarlo en cobro contado. El operador lo destilda si la NC ya
  // tiene el descuento hecho. Nunca aplica a la plata a cuenta.
  const [cred10, setCred10] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // ── Qué paga ──
  const [abierto, setAbierto] = useState<string | null>(null)
  const [imputaciones, setImputaciones] = useState<Record<string, number>>({})
  const [pedidosSel, setPedidosSel] = useState<Record<string, number>>({})
  const [contadoSel, setContadoSel] = useState<Record<string, boolean>>({})
  const [contadoGeneral, setContadoGeneral] = useState(false)
  const [devSel, setDevSel] = useState<Record<string, number>>({})

  // ── Cómo paga ──
  const [efectivo, setEfectivo] = useState(0)
  const [metodos, setMetodos] = useState<Metodo[]>([])
  const [metodoAbierto, setMetodoAbierto] = useState<number | null>(null)
  const [cuentas, setCuentas] = useState<CuentaBancaria[]>([])
  // Fotos → filas al instante, OCR en segundo plano (nada bloquea)
  const { leer: leerFotos, reintentarSubida } = useLectorFotos(setMetodos)
  const bcra = useConsultasBcra()
  const [obs, setObs] = useState("")
  const [enviando, setEnviando] = useState(false)
  const [dialogoFalta, setDialogoFalta] = useState<number | null>(null)

  // "Atrás" físico: cierra el diálogo/desglose abierto antes de irse de la pantalla
  useBackTrap(() => {
    if (dialogoFalta !== null) { setDialogoFalta(null); return true }
    if (abierto) { setAbierto(null); return true }
    return false
  })
  const idemKey = useRef<string>(crypto.randomUUID())

  useEffect(() => {
    fetch(`/api/vendedor/cliente/${id}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error) setError(d.error)
        else {
          setCliente(d.cliente)
          setComprobantes(d.comprobantes || [])
          setPedidos(d.pedidos_cobro || [])
          setDevoluciones((d.devoluciones_pendientes || []).filter((x: any) => x.restante > 0))
          setCreditos(d.creditos || [])
          setACuenta(d.a_cuenta || [])
          setTotalAFavor(Number(d.total_a_favor || 0))
        }
      })
      .catch(() => setError("Error al cargar el cliente"))
      .finally(() => setLoading(false))
    fetch("/api/vendedor/cuentas-bancarias")
      .then((r) => r.json())
      .then((d) => setCuentas(d.cuentas || []))
      .catch(() => {})
  }, [id])

  const compsPorPedido = useMemo(() => {
    const m = new Map<string, Comprobante[]>()
    for (const cp of comprobantes) {
      if (!cp.pedido_id) continue
      if (!m.has(cp.pedido_id)) m.set(cp.pedido_id, [])
      m.get(cp.pedido_id)!.push(cp)
    }
    return m
  }, [comprobantes])

  const compsSueltos = useMemo(
    () => comprobantes.filter((cp) => !cp.pedido_id || !pedidos.some((p) => p.id === cp.pedido_id)),
    [comprobantes, pedidos]
  )

  const pedidosVisibles = useMemo(
    () => pedidos.filter((p) => compsPorPedido.has(p.id) || p.cobrable || p.anticipo_pago_id),
    [pedidos, compsPorPedido]
  )

  // Pestañas: FACTURADOS = lo que existe de verdad (pedidos con comprobantes
  // emitidos); PENDIENTES = pedidos levantados aún sin facturar (anticipo)
  const pedidosFacturados = useMemo(
    () => pedidosVisibles.filter((p) => compsPorPedido.has(p.id)),
    [pedidosVisibles, compsPorPedido]
  )
  const pedidosSinFacturar = useMemo(
    () => pedidosVisibles.filter((p) => !compsPorPedido.has(p.id)),
    [pedidosVisibles, compsPorPedido]
  )

  // ── Totales (patrón /caja: métodos + NC 10% proyectada = cubierto) ──
  const totalImputado = Object.values(imputaciones).reduce((s, m) => s + (m || 0), 0)
  const totalPedidos = Object.values(pedidosSel).reduce((s, m) => s + (m || 0), 0)
  // P2-29: una devolución descuenta solo si se cobra su comprobante (= servidor, 422 si no)
  const devVigente: Record<string, number> = {}
  for (const [id, monto] of Object.entries(devSel)) {
    const d = devoluciones.find((x) => x.id === id)
    if (!d || devolucionDescuentaEnCobro(d.origenes, imputaciones).descuenta) devVigente[id] = monto
  }
  const totalDevoluciones = Object.values(devVigente).reduce((s, m) => s + (m || 0), 0)
  const totalAsignado = round2(totalImputado + totalPedidos)
  const totalMetodos = round2(efectivo + metodos.reduce((s, m) => s + (m.monto || 0), 0))

  // Créditos tildados (NC/REV + a cuenta): descuentan del total a saldar
  const totalCreditos = round2(Object.values(credSel).reduce((s, v) => s + (v || 0), 0))

  // NC 10% proyectada — REGLA 07/10 (dueño): el 10% es por el TOTAL de cada
  // comprobante y una sola vez, aunque este cobro pague una parte (la NC
  // cubre hasta lo seleccionado; el resto de la NC queda imputado igual). Cada crédito NC con
  // su check de 10% activo resta el 10% de lo usado (regla 25/08 intacta).
  const bonificacionEstimada = useMemo(() => {
    if (!contadoGeneral) return 0
    let bonif = 0
    for (const cp of comprobantes) {
      const imp = imputaciones[cp.id]
      if (imp === undefined || !(imp > 0)) continue
      if (!["FA", "FB", "FC", "PRES"].includes(String(cp.tipo_comprobante || "").toUpperCase())) continue
      bonif += Math.min(imp, Math.abs(Number(cp.total_factura) || 0) * 0.1)
    }
    for (const [key, monto] of Object.entries(credSel)) {
      if (key.startsWith("nc:") && cred10[key] && monto > 0) bonif -= monto * 0.1
    }
    return round2(bonif)
  }, [contadoGeneral, imputaciones, comprobantes, credSel, cred10])

  const cubierto = round2(totalMetodos + totalDevoluciones + bonificacionEstimada + totalCreditos)
  const falta = round2(totalAsignado - cubierto)
  const sobrante = round2(cubierto - totalAsignado)

  // ── Selección ──
  const toggleComprobante = (cp: Comprobante) => {
    setImputaciones((prev) => {
      const next = { ...prev }
      if (next[cp.id] !== undefined) delete next[cp.id]
      else next[cp.id] = saldoCobrable(cp)
      return next
    })
  }

  const montoAnticipo = (p: PedidoCobro, contado: boolean) => round2(contado ? p.total * 0.9 : p.total)

  const togglePedido = (p: PedidoCobro) => {
    const comps = compsPorPedido.get(p.id) || []
    if (comps.length) {
      // Facturado: tildar el pedido selecciona TODOS sus comprobantes
      const activo = comps.every((cp) => imputaciones[cp.id] !== undefined)
      setImputaciones((prev) => {
        const next = { ...prev }
        for (const cp of comps) {
          if (activo) delete next[cp.id]
          else if (saldoCobrable(cp) > 0.005) next[cp.id] = saldoCobrable(cp)
        }
        return next
      })
    } else if (p.cobrable) {
      setPedidosSel((prev) => {
        const next = { ...prev }
        if (next[p.id] !== undefined) delete next[p.id]
        else next[p.id] = montoAnticipo(p, !!contadoSel[p.id])
        return next
      })
    }
  }

  const toggleContadoPedido = (p: PedidoCobro) => {
    setContadoSel((prev) => {
      const contado = !prev[p.id]
      setPedidosSel((sel) => (sel[p.id] !== undefined ? { ...sel, [p.id]: montoAnticipo(p, contado) } : sel))
      return { ...prev, [p.id]: contado }
    })
  }

  const toggleDevolucion = (d: DevolucionPendiente) => {
    setDevSel((prev) => {
      const next = { ...prev }
      if (next[d.id] !== undefined) delete next[d.id]
      else next[d.id] = d.restante
      return next
    })
  }

  const updateMetodo = (idx: number, patch: Partial<Metodo>) =>
    setMetodos((prev) => prev.map((m, i) => (i === idx ? (Object.entries(patch) as Array<[keyof Metodo, any]>).reduce((f, [k, v]) => editarCampo(f, k, v), m) : m)))

  // ── Registrar (patrón /caja para la diferencia) ──
  const registrar = async (modoDiferencia?: "ajuste" | "saldo") => {
    if (!cliente || enviando) return
    if (totalMetodos + totalDevoluciones <= 0) {
      avisar("Ingresá efectivo, cheques/transferencias o descontá una devolución.")
      return
    }
    for (const m of metodos) {
      const f = faltantes(m)
      if (f.length) return avisar(`Al ${m.tipo === "cheque" ? "cheque" : "comprobante"}${m.numero_cheque ? " " + m.numero_cheque : ""} le falta: ${f.join(", ")}.`)
    }

    let impFinal: Record<string, number> = { ...imputaciones }
    let ajustePorRedondeo = 0

    if (falta > 0.01) {
      if (falta > totalImputado + 0.01) {
        avisar(`Faltan ${formatCurrency(falta)} y superan lo imputado a comprobantes — sumá plata o sacá selección.`)
        return
      }
      if (!modoDiferencia) {
        setDialogoFalta(falta)
        return
      }
      if (modoDiferencia === "ajuste") {
        ajustePorRedondeo = falta // imputaciones completas; el crédito lo asienta /ajustes
      } else {
        // Dejar saldo pendiente: recortar desde la última imputación
        let resta = falta
        const ids = Object.keys(impFinal)
        for (let i = ids.length - 1; i >= 0 && resta > 0.001; i--) {
          const quitar = Math.min(impFinal[ids[i]], resta)
          impFinal[ids[i]] = round2(impFinal[ids[i]] - quitar)
          resta = round2(resta - quitar)
          if (impFinal[ids[i]] <= 0.001) delete impFinal[ids[i]]
        }
      }
    }
    setDialogoFalta(null)

    setEnviando(true)
    try {
      const marcaContado = contadoGeneral && bonificacionEstimada > 0 ? ` ${MARCA_CONTADO}` : ""
      const metodosPayload = [
        ...(efectivo > 0 ? [{ tipo: "efectivo", monto: efectivo }] : []),
        ...metodos.map((m) => ({
          tipo: m.tipo,
          monto: m.monto,
          banco: m.tipo === "cheque" ? m.banco : null,
          numero_cheque: m.tipo === "cheque" ? m.numero_cheque : null,
          fecha_cheque: m.tipo === "cheque" ? m.fecha_cheque : null,
          cuit_emisor: m.tipo === "cheque" ? m.cuit_emisor || null : null,
          es_echeq: m.tipo === "cheque" ? m.es_echeq : false,
          referencia_transferencia: m.tipo === "transferencia" ? m.referencia_transferencia || null : null,
          cuenta_bancaria_id: m.tipo === "transferencia" ? m.cuenta_bancaria_id : null,
        })),
      ]

      const impPayload = Object.entries(impFinal)
        .filter(([, monto]) => monto > 0)
        .map(([comprobante_id, monto]) => ({ comprobante_id, monto }))

      // pago_a_cuenta = sobrante de lo cubierto (métodos + devoluciones + NC
      // proyectada + ajuste) sobre lo asignado final
      const asignadoFinal = round2(impPayload.reduce((s, i) => s + i.monto, 0) + totalPedidos)

      const body = {
        idempotency_key: idemKey.current,
        clientes: [
          {
            cliente_id: cliente.id,
            imputaciones: impPayload,
            pedidos: Object.entries(pedidosSel)
              .filter(([, monto]) => monto > 0)
              .map(([pedido_id, monto]) => ({ pedido_id, monto, contado: !!contadoSel[pedido_id] })),
            pago_a_cuenta: Math.max(0, round2(totalMetodos + totalDevoluciones + bonificacionEstimada + totalCreditos + ajustePorRedondeo - asignadoFinal)),
            bonificacion_proyectada: contadoGeneral ? bonificacionEstimada : 0,
            // Créditos tildados: [{tipo:'nc'|'ac', id, monto}] — el backend los
            // asigna FIFO a los débitos y los aplica al confirmar
            creditos: Object.entries(credSel)
              .filter(([, monto]) => monto > 0)
              .map(([key, monto]) => {
                const [tipo, ...rest] = key.split(":")
                return {
                  tipo,
                  id: rest.join(":"),
                  monto,
                  // 10% en contra: solo NC de mercadería sin dto, en cobro contado
                  aplicar_10: tipo === "nc" && contadoGeneral && !!cred10[key],
                }
              }),
            ajuste_redondeo: ajustePorRedondeo,
            devoluciones: Object.entries(devVigente)
              .filter(([, monto]) => monto > 0)
              .map(([devolucion_id, monto]) => ({ devolucion_id, monto })),
          },
        ],
        metodos: metodosPayload,
        comprobante_urls: urlsDeFotos(metodos),
        observaciones: `${obs || ""}${marcaContado}`.trim() || null,
      }

      const res = await fetch("/api/viajante/cobro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const d = await res.json()
      if (!res.ok || d.error) {
        avisar(d.mensaje || d.error || "Error al registrar el cobro.")
        return
      }

      // El ajuste por redondeo viajó ADENTRO del cobro (ajuste_redondeo): se
      // asienta cuando la oficina lo confirma, no acá.
      idemKey.current = crypto.randomUUID()
      // Cheques sin CUIT válido: no hubo consulta al BCRA — aviso explícito, no silencio
      for (const m of metodos) if (m.tipo === "cheque" && !cuitValido(m.cuit_emisor)) bcra.sinCuit(m.id, { cuits: [], banco: m.banco, numero_cheque: m.numero_cheque, monto: m.monto, cliente_nombre: cliente.nombre }, m.cuit_emisor || null)
      bcra.cerrarFormulario()
      dejarAvisoPagina(`✅ Cobro registrado por ${formatCurrency(totalMetodos)}. Queda pendiente de rendición.`)
      router.push(`/vendedor/clientes/${cliente.id}`)
    } catch {
      avisar("Error de conexión al registrar el cobro.")
    } finally {
      setEnviando(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="w-12 h-12 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (error || !cliente) {
    return (
      <div className="flex items-center justify-center min-h-screen p-8 text-center">
        <p className="text-red-500 text-xl">{error || "Cliente no encontrado"}</p>
      </div>
    )
  }

  const proyectado = cliente.saldo_proyectado ?? cliente.saldo_actual
  const proyectadoCero = Math.abs(proyectado) < 0.01

  // Función de render (no componente): definida adentro del componente de
  // página, un sub-componente se remontaría en cada tecla y el MontoInput
  // perdería el foco.
  const filaComprobante = (cp: Comprobante) => {
    const activo = imputaciones[cp.id] !== undefined
    return (
      <div
        key={cp.id}
        className={`rounded-xl border-2 px-3 py-2 flex items-center gap-2 ${
          activo ? "border-emerald-500 bg-emerald-50/40" : "border-gray-200 bg-white"
        }`}
      >
        <button onClick={() => toggleComprobante(cp)} className="flex items-center gap-2 min-w-0 flex-1 text-left">
          <span className="text-lg shrink-0">{activo ? "☑" : "☐"}</span>
          <div className="min-w-0">
            <p className="font-bold text-gray-900 text-sm">
              {cp.tipo_comprobante} {cp.numero_comprobante}
            </p>
            <p className="text-gray-400 text-xs">
              {cp.fecha ? `${fecha(cp.fecha)} · ` : ""}saldo {formatCurrency(cp.saldo_pendiente)}
            </p>
            {(cp.en_cobro || 0) > 0.005 && (
              <p className="text-sky-600 text-xs font-bold">
                🔒 {formatCurrency(cp.en_cobro!)} en cobro sin confirmar → cobrable {formatCurrency(saldoCobrable(cp))}
              </p>
            )}
          </div>
        </button>
        {activo && (
          <MontoInput
            valor={imputaciones[cp.id]}
            onCommit={(v) =>
              setImputaciones((prev) => ({ ...prev, [cp.id]: Math.min(Math.max(0, v), saldoCobrable(cp)) }))
            }
          />
        )}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-44">
      {Aviso}
      <header className="bg-emerald-700 text-white px-5 py-4 sticky top-0 z-10 shadow-md flex items-center gap-3">
        <button onClick={() => router.back()} className="text-2xl leading-none px-1">←</button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold">💵 Cobrar</h1>
          <p className="text-emerald-200 text-sm truncate">{cliente.nombre}</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-emerald-200 text-[10px]">Saldo proyectado</p>
          <p className={`font-bold ${proyectadoCero ? "text-green-300" : ""}`}>
            {proyectadoCero ? "$ 0,00" : formatCurrency(proyectado)}
          </p>
          {Math.abs(cliente.saldo_actual - proyectado) > 0.01 && (
            <p className="text-emerald-300/80 text-[10px]">real {formatCurrency(cliente.saldo_actual)}</p>
          )}
        </div>
      </header>

      <div className="p-4 space-y-6 max-w-2xl mx-auto">
        {/* ══ 1. Qué paga ══ */}
        <section>
          <h2 className="text-lg font-bold text-gray-700 mb-2">¿Qué está pagando?</h2>

          {/* Facturados (lo que existe) / Pedidos pendientes (en desarrollo) */}
          <div className="grid grid-cols-2 gap-1 bg-gray-200/70 rounded-xl p-1 mb-2">
            <button
              onClick={() => setTab("fact")}
              className={`rounded-lg py-2 text-sm font-bold ${tab === "fact" ? "bg-white text-emerald-700 shadow-sm" : "text-gray-500"}`}
            >
              Facturados{pedidosFacturados.length + compsSueltos.length > 0 ? ` · ${pedidosFacturados.length + compsSueltos.length}` : ""}
            </button>
            <button
              onClick={() => setTab("pend")}
              className={`rounded-lg py-2 text-sm font-bold ${tab === "pend" ? "bg-white text-emerald-700 shadow-sm" : "text-gray-500"}`}
            >
              Pedidos pendientes{pedidosSinFacturar.length > 0 ? ` · ${pedidosSinFacturar.length}` : ""}
            </button>
          </div>
          {tab === "pend" && (
            <p className="text-amber-700 text-xs bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mb-2">
              Pedidos levantados que la oficina todavía no facturó. Cobrarlos registra un <b>anticipo</b> (queda a cuenta
              y se imputa cuando salga la factura).
            </p>
          )}

          {(tab === "fact"
            ? pedidosFacturados.length === 0 && compsSueltos.length === 0 && devoluciones.length === 0 && creditos.length === 0 && aCuenta.length === 0
            : pedidosSinFacturar.length === 0) ? (
            <div className="bg-white rounded-xl border border-gray-200 p-4 text-center text-gray-500">
              {tab === "fact"
                ? "Sin comprobantes facturados pendientes. Lo que cobres queda como pago a cuenta."
                : "No hay pedidos sin facturar."}
            </div>
          ) : (
            <div className="space-y-2">
              {(tab === "fact" ? pedidosFacturados : pedidosSinFacturar).map((p) => {
                const comps = compsPorPedido.get(p.id) || []
                const estado = p.facturado
                  ? { label: "FACTURADO", cls: "bg-green-100 text-green-700" }
                  : ESTADO_PEDIDO[p.estado] || { label: p.estado.toUpperCase(), cls: "bg-gray-100 text-gray-600" }
                const selPedido = pedidosSel[p.id] !== undefined
                const selComps = comps.length > 0 && comps.every((cp) => imputaciones[cp.id] !== undefined)
                const parcialComps = comps.some((cp) => imputaciones[cp.id] !== undefined)
                const expandido = abierto === p.id
                const seleccionado = selPedido || selComps

                return (
                  <div
                    key={p.id}
                    className={`bg-white rounded-2xl border-2 overflow-hidden ${
                      seleccionado || parcialComps ? "border-emerald-500" : "border-gray-200"
                    }`}
                  >
                    <div className="w-full p-3 flex items-center gap-2">
                      <button
                        onClick={() => togglePedido(p)}
                        disabled={!p.cobrable && !comps.length}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        <span className="text-lg shrink-0">
                          {seleccionado ? "☑" : parcialComps ? "◪" : p.cobrable || comps.length ? "☐" : "•"}
                        </span>
                        <div className="min-w-0">
                          <p className="font-bold text-gray-900 truncate">
                            Pedido {p.numero_pedido ? `#${p.numero_pedido}` : ""}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${estado.cls}`}>
                              {estado.label}
                            </span>
                            {p.pago_contado_10 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700">
                                ✓ 10% CONTADO
                              </span>
                            )}
                            {p.anticipo_pago_id && !p.facturado && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-gray-100 text-gray-600">
                                ANTICIPADO
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                      <div className="text-right shrink-0 flex items-center gap-2">
                        {selPedido ? (
                          <MontoInput
                            valor={pedidosSel[p.id]}
                            onCommit={(v) =>
                              setPedidosSel((prev) => ({ ...prev, [p.id]: Math.min(Math.max(0, v), p.total) }))
                            }
                          />
                        ) : (
                          <p className="font-bold text-gray-900">{formatCurrency(p.total)}</p>
                        )}
                        {comps.length > 0 && (
                          <button
                            onClick={() => setAbierto(expandido ? null : p.id)}
                            className="text-gray-400 text-lg px-1"
                            title="Ver comprobantes"
                          >
                            {expandido ? "▾" : "▸"}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 10% contado del pedido sin facturar */}
                    {selPedido && p.cobrable && (
                      <div className="px-3 pb-2.5 -mt-1">
                        <label className="flex items-center gap-2 text-sm text-gray-600">
                          <input type="checkbox" checked={!!contadoSel[p.id]} onChange={() => toggleContadoPedido(p)} className="w-5 h-5" />
                          10% contado (cobra el 90%, la NC sale al facturar)
                        </label>
                      </div>
                    )}

                    {/* Comprobantes del pedido (afinar) */}
                    {comps.length > 0 && expandido && (
                      <div className="px-3 pb-3 space-y-1.5 border-t border-gray-100 pt-2 bg-gray-50/60">
                        {comps.map((cp) => (
                          filaComprobante(cp)
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}

              {tab === "fact" && compsSueltos.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-gray-400 px-1">Otros comprobantes</p>
                  {compsSueltos.map((cp) => (
                    filaComprobante(cp)
                  ))}
                </div>
              )}

              {/* Créditos del cliente (NC/REV + plata a cuenta): TILDABLES como
                  en el sistema viejo de Recibos — descuentan del total a saldar
                  y se aplican a los comprobantes al confirmarse el cobro. */}
              {tab === "fact" && (totalAFavor > 0.005 || aCuenta.length > 0 || creditos.length > 0) && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-emerald-600 px-1">
                    Créditos y entregas a cuenta — tildá lo que descuenta de este cobro
                  </p>
                  {creditos.map((c) => {
                    const key = `nc:${c.id}`
                    const disp = round2(Math.abs(c.saldo_pendiente))
                    const activo = credSel[key] !== undefined
                    return (
                      <div key={c.id} className={`rounded-xl border-2 px-3 py-2 flex items-center gap-2 ${activo ? "border-emerald-400 bg-emerald-50" : "border-gray-200 bg-white"}`}>
                        <button
                          onClick={() => {
                            setCredSel((prev) => {
                              const next = { ...prev }
                              if (next[key] !== undefined) delete next[key]
                              else next[key] = disp
                              return next
                            })
                            // Default: crédito de mercadería sin dto → 10% activo
                            // cuando el cobro es contado; destildable.
                            setCred10((prev) => (prev[key] === undefined ? { ...prev, [key]: true } : prev))
                          }}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left"
                        >
                          <span className="text-lg shrink-0">{activo ? "☑" : "☐"}</span>
                          <div className="min-w-0">
                            <p className="font-bold text-gray-900 text-sm">
                              {c.tipo_comprobante === "REV" ? "Reversa" : "Nota de crédito"} {c.numero_comprobante}
                            </p>
                            <p className="text-emerald-600 text-xs">crédito disponible {formatCurrency(disp)}</p>
                          </div>
                        </button>
                        {activo && contadoGeneral && (
                          <button
                            onClick={() => setCred10((prev) => ({ ...prev, [key]: !prev[key] }))}
                            className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-bold border-2 ${
                              cred10[key] ? "border-amber-400 bg-amber-50 text-amber-800" : "border-gray-200 bg-white text-gray-400"
                            }`}
                            title="Crédito de mercadería SIN el 10% hecho: se le aplica el 10% en contra. Destildá si la NC ya tiene el descuento."
                          >
                            {cred10[key] ? "☑" : "☐"} 10%
                          </button>
                        )}
                        {activo && (
                          <MontoInput
                            valor={credSel[key]}
                            onCommit={(v) => setCredSel((prev) => ({ ...prev, [key]: Math.min(Math.max(0, v), disp) }))}
                          />
                        )}
                      </div>
                    )
                  })}
                  {aCuenta.map((p) => {
                    const key = `ac:${p.pago_id}`
                    const disp = round2(p.disponible)
                    const activo = credSel[key] !== undefined
                    const rechazada = p.estado === "rechazado"
                    // Dónde está la plata: el vendedor lo ve de un vistazo
                    const seguimiento = rechazada
                      ? { label: "⛔ Rechazada por oficina — NO descuenta", cls: "text-red-600" }
                      : p.estado === "pendiente_rendicion"
                        ? { label: p.mia ? "🧍 En tu poder · sin rendir" : "🧍 En poder del vendedor · sin rendir", cls: "text-amber-700" }
                        : p.estado === "pendiente"
                          ? { label: "🏢 En oficina · sin confirmar", cls: "text-sky-700" }
                          : { label: "✅ Confirmada por oficina", cls: "text-emerald-700" }
                    return (
                      <div
                        key={p.pago_id}
                        className={`rounded-xl border-2 px-3 py-2 flex items-center gap-2 ${
                          rechazada ? "border-red-200 bg-red-50/50 opacity-80" : activo ? "border-emerald-400 bg-emerald-50" : "border-gray-200 bg-white"
                        }`}
                      >
                        <button
                          disabled={rechazada}
                          onClick={() => setCredSel((prev) => {
                            const next = { ...prev }
                            if (next[key] !== undefined) delete next[key]
                            else next[key] = disp
                            return next
                          })}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left"
                        >
                          <span className="text-lg shrink-0">{rechazada ? "•" : activo ? "☑" : "☐"}</span>
                          <div className="min-w-0">
                            <p className="font-bold text-gray-900 text-sm">
                              Entrega a cuenta {fecha(p.fecha)}
                              {p.monto ? ` · ${formatCurrency(p.monto)}` : ""}
                            </p>
                            <p className={`text-xs font-bold ${seguimiento.cls}`}>{seguimiento.label}</p>
                            {!rechazada && (
                              <p className="text-emerald-600 text-xs">
                                disponible {formatCurrency(disp)}
                                {p.monto && disp < p.monto - 0.005 ? ` de ${formatCurrency(p.monto)} (el resto ya está aplicado)` : ""}
                              </p>
                            )}
                          </div>
                        </button>
                        {activo && !rechazada && (
                          <MontoInput
                            valor={credSel[key]}
                            onCommit={(v) => setCredSel((prev) => ({ ...prev, [key]: Math.min(Math.max(0, v), disp) }))}
                          />
                        )}
                      </div>
                    )
                  })}
                  <p className="text-gray-400 text-xs px-1">
                    El crédito tildado se aplica a los comprobantes seleccionados al confirmarse el cobro.
                    Con cobro contado: el check "10%" marca los créditos de mercadería SIN el descuento hecho
                    (se les aplica el 10% en contra); destildalo si la NC ya lo tiene. La plata a cuenta nunca lleva 10%.
                  </p>
                </div>
              )}

              {/* Devoluciones descontables */}
              {tab === "fact" && devoluciones.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-600 px-1">
                    🔄 Devoluciones a descontar
                  </p>
                  {devoluciones.map((d) => {
                    const regla = devolucionDescuentaEnCobro(d.origenes, imputaciones)
                    const activo = devSel[d.id] !== undefined && regla.descuenta
                    const contra = vaContra(d.origenes)
                    return (
                      <div
                        key={d.id}
                        className={`rounded-xl border-2 px-3 py-2 flex items-center gap-2 ${
                          activo ? "border-amber-400 bg-amber-50" : "border-gray-200 bg-white"
                        }`}
                      >
                        <button onClick={() => toggleDevolucion(d)} disabled={!regla.descuenta} className="flex items-center gap-2 min-w-0 flex-1 text-left disabled:opacity-70">
                          <span className="text-lg shrink-0">{activo ? "☑" : "☐"}</span>
                          <div className="min-w-0">
                            <p className="font-bold text-gray-900 text-sm">Devolución {d.numero_devolucion || ""}</p>
                            <p className="text-gray-400 text-xs">
                              disponible {formatCurrency(d.restante)}
                              {d.aplica_10 ? " (neto del 10% contado — coincide con la NC)" : ""}
                              {!d.aplica_10 && d.restante < d.monto_total ? ` de ${formatCurrency(d.monto_total)}` : ""}
                            </p>
                            {contra && <p className="text-gray-500 text-xs">{contra}</p>}
                            {!regla.descuenta && <p className="text-amber-700 text-xs font-bold">Seleccioná {regla.faltan.join(", ")} para descontarla</p>}
                          </div>
                        </button>
                        {activo && (
                          <MontoInput
                            valor={devSel[d.id]}
                            onCommit={(v) => setDevSel((prev) => ({ ...prev, [d.id]: Math.min(Math.max(0, v), d.restante) }))}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {/* 10% contado general (comprobantes) */}
              {totalImputado > 0 && (
                <label className="flex items-center gap-2 bg-white rounded-xl border border-gray-200 p-3 text-sm text-gray-700">
                  <input type="checkbox" checked={contadoGeneral} onChange={(e) => setContadoGeneral(e.target.checked)} className="w-5 h-5" />
                  <span>
                    <span className="font-bold">10% descuento pago contado</span>
                    {bonificacionEstimada > 0 && (
                      <span className="text-emerald-700"> — NC proyectada {formatCurrency(bonificacionEstimada)}</span>
                    )}
                    <span className="block text-xs text-gray-400">
                      La NC/REV real la emite la oficina al confirmar el pago. Aplica a comprobantes que quedan completos:
                      con lo de hoy, o sumando entregas en cobro que también fueron contado.
                    </span>
                  </span>
                </label>
              )}
            </div>
          )}
        </section>

        {/* ══ 2. Cómo paga (compacto) ══ */}
        <section>
          <h2 className="text-lg font-bold text-gray-700 mb-2">¿Cómo paga?</h2>
          <div className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100">
            {/* Efectivo */}
            <div className="flex items-center gap-2 px-3 py-2.5">
              <span className="w-24 shrink-0 font-bold text-gray-700 text-sm">💵 Efectivo</span>
              <span className="flex-1" />
              <MontoInput valor={efectivo} onCommit={setEfectivo} />
            </div>

            {/* Cheques / transferencias */}
            {metodos.map((m, idx) => (
              <div key={idx}>
                <div className="flex items-center gap-2 px-3 py-2.5">
                  <button onClick={() => setMetodoAbierto(metodoAbierto === idx ? null : idx)} className="w-24 shrink-0 text-left font-bold text-gray-700 text-sm">
                    {m.tipo === "cheque" ? (m.es_echeq ? "⚡ E-cheq" : "📄 Cheque") : "🏦 Transf."}
                  </button>
                  <span className="flex-1 min-w-0 text-xs text-gray-500 truncate">
                    {m.tipo === "cheque" ? m.numero_cheque || "s/nº" : m.referencia_transferencia || "s/nº"}
                    {m.tipo === "cheque" && m.banco ? ` · ${m.banco}` : ""}
                    {m.tipo === "transferencia" ? ` · ${cuentas.find((c) => c.id === m.cuenta_bancaria_id)?.banco || "sin cuenta"}` : ""}
                  </span>
                  <BcraFila fila={m} clienteNombre={cliente.nombre} detalle={false} />
                  <span className={m.ocr.deOcr.includes("monto") ? "rounded-lg ring-2 ring-amber-400" : ""}><MontoInput valor={m.monto} onCommit={(v) => updateMetodo(idx, { monto: v })} /></span>
                  <button onClick={() => setMetodos((prev) => prev.filter((_, i) => i !== idx))} className="text-red-400 text-lg px-0.5">
                    ✕
                  </button>
                </div>
                {m.ocr.estado !== "sin_foto" && (
                  <div className="px-3 pb-2">
                    <EstadoFoto fila={m} onReintentar={() => reintentarSubida(m.id)} />
                  </div>
                )}
                {m.tipo === "cheque" && m.cuit_emisor && (
                  <div className="px-3 pb-2">
                    <BcraFila fila={m} clienteNombre={cliente.nombre} detalle />
                  </div>
                )}
                {metodoAbierto === idx && (
                  <div className="px-3 pb-3 grid grid-cols-2 gap-2 bg-gray-50/60 pt-2">
                    {m.tipo === "cheque" ? (
                      <>
                        <input value={m.banco} onChange={(e) => updateMetodo(idx, { banco: e.target.value })} placeholder="Banco *" className={clsOcr(m, "banco", "rounded-lg border border-gray-300 px-3 py-2 text-sm")} />
                        <input value={m.numero_cheque} onChange={(e) => updateMetodo(idx, { numero_cheque: e.target.value })} placeholder="N° cheque *" inputMode="numeric" className={clsOcr(m, "numero_cheque", "rounded-lg border border-gray-300 px-3 py-2 text-sm")} />
                        <DateInputAR value={m.fecha_cheque} onChange={(v) => updateMetodo(idx, { fecha_cheque: v })} className={clsOcr(m, "fecha_cheque", "h-10 rounded-lg border border-gray-300 px-3 py-2 text-sm")} />
                        <input value={m.cuit_emisor} onChange={(e) => updateMetodo(idx, { cuit_emisor: e.target.value })} placeholder="CUIT emisor" inputMode="numeric" className={clsOcr(m, "cuit_emisor", `rounded-lg border px-3 py-2 text-sm ${m.cuit_emisor && !cuitValido(m.cuit_emisor) ? "border-red-400" : "border-gray-300"}`)} />
                        {!cuitValido(m.cuit_emisor) && (
                          <p className="col-span-2 text-xs font-medium text-amber-700">
                            {m.cuit_emisor ? "⚠️ El CUIT no cierra (dígito verificador): revisalo en el cheque." : "⚠️ Sin CUIT: este cheque no se consulta en el BCRA (queda sin control de riesgo)."}
                          </p>
                        )}
                        <label className="flex items-center gap-2 text-sm text-gray-600 col-span-2">
                          <input type="checkbox" checked={m.es_echeq} onChange={(e) => updateMetodo(idx, { es_echeq: e.target.checked })} className="w-5 h-5" />
                          Es e-cheq
                        </label>
                      </>
                    ) : (
                      <>
                        <SelectNativo value={m.cuenta_bancaria_id} onChange={(e) => updateMetodo(idx, { cuenta_bancaria_id: e.target.value })} className="rounded-lg border border-gray-300 px-3 py-2 bg-white text-sm col-span-2">
                          <option value="">Cuenta destino *</option>
                          {cuentas.map((cb) => (
                            <option key={cb.id} value={cb.id}>
                              {cb.banco}
                              {cb.alias ? ` (${cb.alias})` : ""}
                            </option>
                          ))}
                        </SelectNativo>
                        <input value={m.referencia_transferencia} onChange={(e) => updateMetodo(idx, { referencia_transferencia: e.target.value })} placeholder="N° operación" className="rounded-lg border border-gray-300 px-3 py-2 text-sm col-span-2" />
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}

            {/* Total métodos */}
            <div className="flex items-center justify-between px-3 py-2.5 bg-gray-50 rounded-b-2xl">
              <span className="text-gray-500 text-sm font-medium">Total entregado</span>
              <span className="font-bold text-gray-900">{formatCurrency(totalMetodos)}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 mt-2">
            <label className="bg-emerald-600 text-white rounded-xl py-3 font-bold text-center text-sm active:scale-[0.97] transition-transform cursor-pointer">
              📷 Foto cheque/transf.
              <input type="file" accept="image/*" multiple capture="environment" className="hidden"
                onChange={(e) => { leerFotos(e.target.files); e.target.value = "" }} />
            </label>
            <label className="bg-white border-2 border-emerald-600 text-emerald-700 rounded-xl py-3 font-bold text-center text-sm active:scale-[0.97] transition-transform cursor-pointer">
              🖼 Galería
              <input type="file" accept="image/*" multiple className="hidden"
                onChange={(e) => { leerFotos(e.target.files); e.target.value = "" }} />
            </label>
          </div>
          <div className="flex gap-4 px-1 mt-2">
            <button onClick={() => { setMetodos((p) => [...p, nuevoMetodo("cheque")]); setMetodoAbierto(metodos.length) }} className="text-emerald-700 text-sm font-bold">
              + Cheque a mano
            </button>
            <button onClick={() => { setMetodos((p) => [...p, nuevoMetodo("transferencia")]); setMetodoAbierto(metodos.length) }} className="text-emerald-700 text-sm font-bold">
              + Transferencia a mano
            </button>
          </div>
          <p className="text-gray-500 text-xs px-1 mt-2">La foto abre el cheque al instante; los datos se completan solos en unos segundos y siempre se pueden corregir. Los campos en ámbar vinieron de la foto.</p>
        </section>

        {/* Observaciones */}
        <section className="bg-white rounded-xl border border-gray-200 p-4">
          <label className="text-gray-500 text-sm block mb-1">Observaciones</label>
          <textarea value={obs} onChange={(e) => setObs(e.target.value)} rows={2} className="w-full rounded-lg border border-gray-300 px-3 py-2" placeholder="Opcional..." />
        </section>
      </div>

      {/* ══ Resumen fijo ══ */}
      <div className="fixed bottom-0 inset-x-0 bg-white border-t border-gray-200 p-4">
        <div className="max-w-2xl mx-auto space-y-2">
          <div className="flex justify-between text-sm text-gray-500">
            <span>
              Seleccionado {formatCurrency(totalAsignado)}
              {bonificacionEstimada > 0 ? ` − NC ${formatCurrency(bonificacionEstimada)}` : ""}
              {totalDevoluciones > 0 ? ` − dev. ${formatCurrency(totalDevoluciones)}` : ""}
              {totalCreditos > 0.005 ? ` − créditos ${formatCurrency(totalCreditos)}` : ""}
              {/* El resumen refleja SOLO lo tildado; los créditos disponibles ya se ven arriba (01/10) */}
            </span>
            <span>Entregado {formatCurrency(totalMetodos)}</span>
          </div>
          {Math.abs(falta) < 0.01 && totalAsignado > 0 && (
            <p className="text-green-700 text-sm font-bold text-center bg-green-50 rounded-lg py-1.5">✓ Cuadra</p>
          )}
          {sobrante > 0.01 && (
            <p className="text-emerald-700 text-sm font-bold text-center bg-emerald-50 rounded-lg py-1.5">
              Sobran {formatCurrency(sobrante)} → quedan a cuenta
            </p>
          )}
          {falta > 0.01 && (
            <p className="text-amber-700 text-sm font-bold text-center bg-amber-50 rounded-lg py-1.5">
              Resta saldar {formatCurrency(falta)} — al registrar elegís ajuste o saldo pendiente
            </p>
          )}
          <button
            onClick={() => registrar()}
            disabled={enviando || totalMetodos + totalDevoluciones <= 0}
            className="w-full bg-emerald-600 disabled:bg-gray-300 text-white rounded-xl py-4 text-lg font-bold"
          >
            {enviando ? "Registrando..." : `Registrar cobro ${formatCurrency(totalMetodos)}`}
          </button>
        </div>
      </div>

      {/* ══ Modal diferencia (patrón /caja) ══ */}
      {dialogoFalta !== null && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full space-y-3 shadow-xl">
            <h3 className="text-lg font-bold text-center text-gray-900">Falta pagar {formatCurrency(dialogoFalta)}</h3>
            <p className="text-gray-500 text-sm text-center">
              Lo entregado no llega a cubrir lo seleccionado. ¿Qué hacemos con la diferencia?
            </p>
            {dialogoFalta <= topeAjuste(totalImputado) + 0.005 ? (
              <button onClick={() => registrar("ajuste")} className="w-full bg-emerald-600 text-white rounded-xl py-3 font-bold">
                Pasar como ajuste por redondeo
                <span className="block text-[11px] font-medium text-emerald-100">
                  El comprobante queda saldado; {formatCurrency(dialogoFalta)} se acreditan al confirmar el cobro
                </span>
              </button>
            ) : (
              <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 text-center">
                Supera el tope de ajuste (1% de lo seleccionado = {formatCurrency(topeAjuste(totalImputado))}). Perdonar
                más que eso lo decide la oficina: dejá el saldo pendiente.
              </p>
            )}
            <button onClick={() => registrar("saldo")} className="w-full bg-white border-2 border-gray-300 text-gray-700 rounded-xl py-3 font-bold">
              Dejar saldo pendiente
              <span className="block text-[11px] font-medium text-gray-400">
                El comprobante queda parcial, con {formatCurrency(dialogoFalta)} por cobrar
              </span>
            </button>
            <button onClick={() => setDialogoFalta(null)} className="w-full text-gray-500 py-2 text-sm">
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
