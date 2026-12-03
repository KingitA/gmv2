"use client"

// Barra de registro rápido de la Caja del Día — misma experiencia de
// imputación que choferes/vendedores (ComprobantesSelector: pedidos completos,
// comprobantes dentro del pedido, anticipos con 10% contado, chip "Dto. ctdo").
// Al elegir cliente se muestra directo su resumen de cuenta (switch
// Facturados / Todos) para imputar o dejar el cobro pendiente de imputación,
// más bonificación 10% por pago contado y fotos de comprobantes con carga,
// cámara o PEGAR captura (Ctrl+V).
// Backend: POST /api/pagos-clientes (metodos + imputaciones + pedidos_contado
// + comprobante_urls + confirmar). Regla del dueño (16/10): efectivo y cheque
// físico entran en el acto; transferencias y echeqs quedan pendientes hasta su
// Confirmar en la fila. Lo decide el servidor (lib/cobranzas/reglas-confirmacion.ts).

import { SelectNativo } from "@/components/ui/select-buscable"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { EntitySearchSelect } from "@/components/search/EntitySearchSelect"
import { FechaInput } from "@/components/finanzas/fecha-input"
import {
  ComprobantesSelector,
  TextoSaldoCuenta,
  PEDIDO_PREFIX,
  type Comprobante,
  type ModoPedidos,
  type ResumenCuenta,
} from "@/components/pagos/ComprobantesSelector"
import { BcraDeudorMulti } from "@/components/pagos/BcraDeudorChip"
import { useToast } from "@/hooks/use-toast"
import { todayArgentina } from "@/lib/utils"
import { fecha as fmtFecha, formatCuit, moneda, normalizarCuit, parseFecha, parseMonto, redondear } from "@/lib/formato"
import { InputMonto } from "@/components/ui/input-monto"
import { InputCUIT } from "@/components/ui/input-cuit"
import { MARCA_CONTADO } from "@/lib/constants"
import { DialogoFalta, DialogoSobra } from "@/components/pagos/DialogoDiferencia"
import { Camera, ClipboardPaste, Loader2, Paperclip, Plus, X } from "lucide-react"
import { useVistaContado } from "@/components/pagos/useVistaContado"

export interface CuentaFondos {
  cuenta_tipo: string
  cuenta_id: string
  nombre: string
  grupo: string
}

type Metodo = "efectivo" | "transferencia" | "echeq" | "cheque"

const METODOS: { key: Metodo; label: string }[] = [
  { key: "efectivo", label: "💵 Efectivo" },
  { key: "transferencia", label: "🏦 Transf." },
  { key: "echeq", label: "⚡ Echeq" },
  { key: "cheque", label: "📄 Cheque" },
]

const NUM = { fontVariantNumeric: "tabular-nums" } as const
const round2 = (n: number) => redondear(n)

const inputCls =
  "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-blue-500"

export function RegistrarCobro({
  cuentas,
  onRegistrado,
}: {
  cuentas: CuentaFondos[]
  onRegistrado: () => void
}) {
  const { toast } = useToast()
  const [cliente, setCliente] = useState<any>(null)
  const [metodo, setMetodo] = useState<Metodo>("efectivo")
  const [monto, setMonto] = useState<number | null>(null)
  const [guardando, setGuardando] = useState(false)
  // Campos por método
  const [cajaId, setCajaId] = useState("")
  const [cuentaBancariaId, setCuentaBancariaId] = useState("")
  const [numeroOperacion, setNumeroOperacion] = useState("")
  const [banco, setBanco] = useState("")
  const [numeroCheque, setNumeroCheque] = useState("")
  const [fechaCheque, setFechaCheque] = useState("")
  // CUIT del emisor del cheque → consulta Central de Deudores BCRA (chip).
  // Cuentas conjuntas: el OCR puede detectar 2+ CUITs; se consultan TODOS.
  const [cuitEmisor, setCuitEmisor] = useState("")
  const [cuitsTitulares, setCuitsTitulares] = useState<string[]>([])
  // Cobros mixtos (ej: transferencia + efectivo): métodos ya cargados del cobro
  const [metodosAgregados, setMetodosAgregados] = useState<
    { payload: any; label: string; monto: number }[]
  >([])
  // Monto "confirmado" del método en edición: se fija al salir del campo (blur),
  // no en cada tecla — para que "Resta saldar" no baile mientras tipeás.
  const [montoConfirmado, setMontoConfirmado] = useState(0)
  // Cartel "Falta pagar $X": ajuste por redondeo vs dejar saldo pendiente
  const [dialogoFalta, setDialogoFalta] = useState<number | null>(null)
  // Cartel "Sobran $X": ajustar (débito, no queda a favor) vs dejar a cuenta
  const [dialogoSobra, setDialogoSobra] = useState<number | null>(null)
  // Resumen de cuenta del cliente (selector de pedidos/comprobantes, igual que
  // choferes/vendedores) — siempre visible al elegir cliente. Arranca en
  // "Facturados" (lo cobrable); el switch pasa a "Todos" (facturados, sin
  // facturar → anticipo, y saldados como historial). Imputar es opcional: sin
  // selección el cobro queda pendiente de imputación.
  const [modoPedidos, setModoPedidos] = useState<ModoPedidos>("facturados")
  const [resumen, setResumen] = useState<ResumenCuenta | null>(null)
  const [seleccionados, setSeleccionados] = useState<Record<string, number>>({})
  const [comprobantes, setComprobantes] = useState<Comprobante[]>([])
  const [dtosHechos, setDtosHechos] = useState<Set<string>>(new Set())
  const [contadoPedidos, setContadoPedidos] = useState<Set<string>>(new Set())
  const [aplicarContado, setAplicarContado] = useState(false)
  // Plata a favor del cliente (#37, regla 39: la oficina decide si la usa).
  // NC/REV vivas y entregas a cuenta; credSel: "nc:<id>" | "ac:<pago_id>" →
  // monto a usar. cred10: crédito de MERCADERÍA sin el 10% hecho → con contado
  // se le aplica el 10% en contra (como la app vendedor). Nunca a la plata a cuenta.
  const [aFavor, setAFavor] = useState<{
    creditos: { id: string; tipo_comprobante: string; numero_comprobante: string; fecha: string; saldo_pendiente: number }[]
    a_cuenta: { pago_id: string; fecha: string; estado: string; monto: number; disponible: number }[]
  }>({ creditos: [], a_cuenta: [] })
  const [credSel, setCredSel] = useState<Record<string, number>>({})
  const [cred10, setCred10] = useState<Record<string, boolean>>({})
  // Fotos de comprobantes
  const [archivos, setArchivos] = useState<{ url: string; nombre: string }[]>([])
  const [subiendo, setSubiendo] = useState(false)
  // Datos extra que el OCR detecta y la barra no muestra (van igual al pago)
  const [ocrExtra, setOcrExtra] = useState<{
    cuit_emisor?: string
    fecha_emision?: string
    localidad?: string
    fecha_transferencia?: string
  }>({})
  const fileRef = useRef<HTMLInputElement>(null)
  const camRef = useRef<HTMLInputElement>(null)
  // Clave de idempotencia del cobro: estable ante doble click/reintento, se
  // rota recién cuando el alta salió bien (el backend deduplica por esta clave)
  const idemKeyRef = useRef<string>(crypto.randomUUID())

  const cajas = useMemo(() => cuentas.filter((c) => c.grupo === "EFECTIVO"), [cuentas])
  const bancos = useMemo(() => cuentas.filter((c) => c.grupo === "BANCOS"), [cuentas])
  const cajaChicaDefault = useMemo(
    () => cajas.find((c) => c.nombre.toLowerCase().includes("chica"))?.cuenta_id ?? cajas[0]?.cuenta_id ?? "",
    [cajas]
  )

  // Reset de imputación/fotos al cambiar de cliente
  useEffect(() => {
    setSeleccionados({})
    setAplicarContado(false)
    setModoPedidos("facturados")
    setResumen(null)
    setCredSel({})
    setCred10({})
    setAFavor({ creditos: [], a_cuenta: [] })
    if (!cliente?.id) return
    let vivo = true
    fetch(`/api/pagos-clientes/creditos?cliente_id=${cliente.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (vivo && d) setAFavor({ creditos: d.creditos || [], a_cuenta: d.a_cuenta || [] })
      })
      .catch(() => {})
    return () => {
      vivo = false
    }
  }, [cliente?.id])

  const totalSeleccionado = useMemo(
    () => Object.values(seleccionados).reduce((s, v) => s + (Number(v) || 0), 0),
    [seleccionados]
  )

  // Lo que se puede descontar con plata a favor: solo contra COMPROBANTES
  // tildados (el servidor asigna los créditos FIFO a las imputaciones; a un
  // anticipo de pedido sin facturar no se le aplica crédito).
  const totalComprobantesSel = useMemo(
    () =>
      Object.entries(seleccionados)
        .filter(([k]) => !k.startsWith(PEDIDO_PREFIX))
        .reduce((s, [, v]) => s + (Number(v) || 0), 0),
    [seleccionados]
  )
  const totalCreditos = useMemo(
    () => round2(Math.min(Object.values(credSel).reduce((s, v) => s + (Number(v) || 0), 0), totalComprobantesSel)),
    [credSel, totalComprobantesSel]
  )
  const hayAFavor = aFavor.creditos.length > 0 || aFavor.a_cuenta.length > 0

  // Preview del 10% contado — REGLA 07/10 (dueño): la NC es el 10% del TOTAL
  // de cada comprobante, una sola vez, aunque este cobro pague una parte.
  // R5 (27/10): la base la da el servidor (completo − lo ya devuelto), así la
  // vista previa y la nota dan lo mismo. Mientras carga, el cálculo de siempre.
  const compsElegidos = useMemo(() => Object.keys(seleccionados).filter((k) => !k.startsWith(PEDIDO_PREFIX)), [seleccionados])
  const credsElegidos = useMemo(() => Object.keys(credSel).filter((k) => k.startsWith("nc:")).map((k) => k.slice(3)), [credSel])
  const vistaContado = useVistaContado(cliente?.id, compsElegidos, credsElegidos, aplicarContado)
  const bonificacionEstimada = useMemo(() => {
    if (!aplicarContado) return 0
    let total = 0
    let bonificaEsteCobro = false
    for (const [key, v] of Object.entries(seleccionados)) {
      if (key.startsWith(PEDIDO_PREFIX) || dtosHechos.has(key)) continue
      const comp = comprobantes.find((c) => c.id === key)
      if (!comp) continue
      const base = vistaContado.listo ? vistaContado.bonif[key] ?? 0 : Math.abs(Number(comp.total_factura) || 0) * 0.1
      if (base > 0) bonificaEsteCobro = true
      total += Math.min(Math.max(0, Number(v) || 0), base)
    }
    for (const [key, m] of Object.entries(credSel)) {
      if (!key.startsWith("nc:") || !(m > 0)) continue
      // NC de devolución contra un comprobante que este cobro bonifica: baja la base
      // del 10 % (no va el 10 % en contra, sería restarlo dos veces)
      if (vistaContado.devolucion.has(key.slice(3)) && bonificaEsteCobro) total -= m * 0.1
      // Crédito de mercadería sin el 10% hecho: el 10% de lo usado va en contra
      // (regla 25/08 — el servidor asienta ese débito al ejecutar el crédito)
      else if (cred10[key]) total -= m * 0.1
    }
    return round2(Math.max(0, total))
  }, [aplicarContado, seleccionados, dtosHechos, comprobantes, credSel, cred10, vistaContado])

  // ── Fotos: subir / cámara / pegar captura ──
  const subirArchivos = useCallback(
    async (files: File[]) => {
      if (!files.length) return
      setSubiendo(true)
      try {
        const fd = new FormData()
        for (const f of files) fd.append("files", f)
        const res = await fetch("/api/pagos-clientes/ocr", { method: "POST", body: fd })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || "Error subiendo el archivo")
        const nuevos = (data.archivos || []).filter((a: any) => a?.url)
        setArchivos((prev) => [...prev, ...nuevos])

        // ── Aplicar lo que el OCR detectó a los campos de la barra ──
        const resultados: any[] = data.resultados || []
        if (!resultados.length) {
          toast({
            title: "Foto adjuntada",
            description: "No se detectaron datos en la imagen — completá los campos a mano (la foto queda pegada al cobro).",
          })
          return
        }
        const r = resultados[0]
        if (r.tipo === "cheque") {
          const esEcheq = r.color_cheque === "ECHEQ"
          setMetodo(esEcheq ? "echeq" : "cheque")
          if (r.banco_emisor) setBanco(r.banco_emisor)
          if (r.numero_cheque) setNumeroCheque(String(r.numero_cheque))
          if (r.fecha_cheque) setFechaCheque(parseFecha(r.fecha_cheque) ?? "")
          if (r.monto) { setMonto(parseMonto(r.monto)); setMontoConfirmado(parseMonto(r.monto) ?? 0) }
          if (r.cuit_emisor) setCuitEmisor(formatCuit(r.cuit_emisor))
          const titulares: string[] = Array.isArray(r.cuits_titulares) ? r.cuits_titulares : []
          setCuitsTitulares(titulares)
          setOcrExtra({
            fecha_emision: parseFecha(r.fecha_emision) || undefined,
            localidad: r.localidad || undefined,
          })
          toast({
            title: esEcheq ? "⚡ Echeq detectado" : "📄 Cheque detectado",
            description: `${r.banco_emisor ?? ""} ${r.numero_cheque ?? ""}${r.fecha_cheque ? ` · vence ${fmtFecha(parseFecha(r.fecha_cheque))}` : ""}${r.monto ? ` · ${moneda(parseMonto(r.monto))}` : ""}${titulares.length > 1 ? ` · cuenta conjunta (${titulares.length} titulares, se consultan todos en BCRA)` : ""} — revisá y Registrar.`,
          })
        } else if (r.tipo === "transferencia") {
          setMetodo("transferencia")
          if (r.cuenta_bancaria_id) setCuentaBancariaId(r.cuenta_bancaria_id)
          if (r.numero_comprobante) setNumeroOperacion(String(r.numero_comprobante))
          if (r.monto) { setMonto(parseMonto(r.monto)); setMontoConfirmado(parseMonto(r.monto) ?? 0) }
          setOcrExtra({ fecha_transferencia: parseFecha(r.fecha_transferencia) || undefined })
          toast({
            title: "🏦 Transferencia detectada",
            description: `${r.banco_nombre ? `→ ${r.banco_nombre}` : "Elegí el banco destino"}${r.numero_comprobante ? ` · op. ${r.numero_comprobante}` : ""}${r.monto ? ` · ${moneda(parseMonto(r.monto))}` : ""} — revisá y Registrar.`,
          })
        } else {
          toast({
            title: "Depósito detectado",
            description: "Los depósitos con varios ítems se cargan desde Cobros (Clientes); la foto igual queda adjunta.",
          })
        }
        if (resultados.length > 1) {
          toast({
            title: `${resultados.length} comprobantes en la imagen`,
            description: "La barra carga de a uno: registrá este y volvé a subir la foto para el siguiente.",
          })
        }
      } catch (e: any) {
        toast({ variant: "destructive", title: "Error con la foto", description: e.message })
      } finally {
        setSubiendo(false)
      }
    },
    [toast]
  )

  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files: File[] = []
      for (const item of Array.from(e.clipboardData?.items || [])) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile()
          if (f) files.push(new File([f], `captura-${Date.now()}.png`, { type: f.type }))
        }
      }
      if (files.length) {
        e.preventDefault()
        subirArchivos(files)
      }
    },
    [subirArchivos]
  )

  const limpiarMetodoActual = () => {
    setMonto(null)
    setMontoConfirmado(0)
    setNumeroOperacion("")
    setBanco("")
    setNumeroCheque("")
    setFechaCheque("")
    setCuitEmisor("")
    setCuitsTitulares([])
    setOcrExtra({})
  }

  const limpiar = () => {
    setCliente(null)
    limpiarMetodoActual()
    setMetodosAgregados([])
    setModoPedidos("facturados")
    setResumen(null)
    setSeleccionados({})
    setAplicarContado(false)
    setArchivos([])
    setCredSel({})
    setCred10({})
  }

  // Arma el payload del método que se está editando en la barra (null si incompleto)
  const construirMetodoActual = (): { payload: any; label: string; monto: number } | null => {
    const montoNum = monto ?? 0
    if (!montoNum || montoNum <= 0) return null
    if ((metodo === "cheque" || metodo === "echeq") && !numeroCheque) return null
    const payload: any = { tipo: metodo === "echeq" ? "cheque" : metodo, monto: montoNum }
    let label = ""
    if (metodo === "efectivo") {
      payload.caja_id = cajaId || cajaChicaDefault || undefined
      label = `💵 Efectivo`
    } else if (metodo === "transferencia") {
      // Banco OBLIGATORIO (29/09): sin cuenta destino el asiento salía a
      // "BANCO/null" y NINGÚN banco subía — plata contabilizada en el aire.
      // La calle ya lo exige; la oficina era el único agujero.
      if (!cuentaBancariaId) return null
      payload.cuenta_bancaria_id = cuentaBancariaId
      payload.fecha_transferencia = ocrExtra.fecha_transferencia || todayArgentina()
      if (numeroOperacion) payload.numero_comprobante = numeroOperacion
      const b = bancos.find((x) => x.cuenta_id === cuentaBancariaId)
      label = `🏦 Transf.${b ? ` → ${b.nombre}` : ""}`
    } else {
      payload.banco_emisor = banco || undefined
      payload.numero_cheque = numeroCheque
      payload.fecha_cheque = fechaCheque || todayArgentina()
      if (normalizarCuit(cuitEmisor)) payload.cuit_emisor = normalizarCuit(cuitEmisor)
      if (ocrExtra.fecha_emision) payload.fecha_emision = ocrExtra.fecha_emision
      if (ocrExtra.localidad) payload.localidad = ocrExtra.localidad
      if (metodo === "echeq") payload.color_cheque = "ECHEQ"
      label = `${metodo === "echeq" ? "⚡ Echeq" : "📄 Cheque"} ${numeroCheque}`
    }
    return { payload, label, monto: montoNum }
  }

  const agregarOtroMetodo = () => {
    const actual = construirMetodoActual()
    if (!actual) {
      toast({
        variant: "destructive",
        title: "Completá el método actual",
        description: "Cargá el monto (y el número si es cheque/echeq) antes de agregar otro.",
      })
      return
    }
    setMetodosAgregados((prev) => [...prev, actual])
    limpiarMetodoActual()
    setMetodo("efectivo")
  }

  const totalCobro =
    metodosAgregados.reduce((s, m) => s + m.monto, 0) + (monto ?? 0)

  // ── Resumen del cobro (se actualiza al confirmar el monto, no por tecla) ──
  // Neto a cobrar = lo seleccionado − lo que tiene a favor (tildado) − la NC
  // del 10% (si está tildado). FITTERER (#37): sin restar lo a cuenta, pagaba
  // todo y le quedaban $20.000 a favor.
  const totalCobroConfirmado = metodosAgregados.reduce((s, m) => s + m.monto, 0) + montoConfirmado
  const netoACobrar = round2(totalSeleccionado - totalCreditos - (aplicarContado ? bonificacionEstimada : 0))
  const restaSaldar = round2(netoACobrar - totalCobroConfirmado)
  const mostrarResumen = totalSeleccionado > 0 && (totalCobroConfirmado > 0 || aplicarContado || totalCreditos > 0)

  const registrar = async (modoDiferencia?: "saldo" | "ajuste" | "sobra_ajuste" | "sobra_cuenta") => {
    setDialogoFalta(null)
    setDialogoSobra(null)
    if (!cliente) {
      toast({ variant: "destructive", title: "Falta el cliente", description: "Buscalo por nombre o CUIT" })
      return
    }
    // Métodos del cobro: los ya agregados + el que está en la barra (si tiene monto)
    const actual = construirMetodoActual()
    const metodosCobro = [...metodosAgregados, ...(actual ? [actual] : [])]
    // PRIMERO el método incompleto (banco/número faltante) y recién después el
    // "sin monto": antes una transferencia sin banco caía en "Monto inválido".
    if (!actual && (monto ?? 0) > 0) {
      toast({
        variant: "destructive",
        title: metodo === "transferencia" ? "Falta el banco" : "Falta el número",
        description: metodo === "transferencia" ? "Elegí la cuenta destino de la transferencia" : "Cargá el número del cheque/echeq",
      })
      return
    }
    if (!metodosCobro.length) {
      toast({ variant: "destructive", title: "Monto inválido", description: "Ingresá un monto mayor a 0" })
      return
    }
    // Igual que Cobros: los "pedido:<id>" son anticipos (no se imputan)
    let imputaciones = Object.entries(seleccionados)
      .filter(([k, v]) => !k.startsWith(PEDIDO_PREFIX) && Number(v) > 0)
      .map(([comprobante_id, v]) => ({ comprobante_id, monto_imputado: Number(v) }))
    const anticipos = Object.keys(seleccionados).filter((k) => k.startsWith(PEDIDO_PREFIX))

    // Lo que cubre el cobro = métodos + NC del 10% (si está tildado). Si falta
    // plata para lo seleccionado, la decisión es del operador (cartel):
    //  - "ajuste": se imputa completo y la diferencia se pasa como ajuste por
    //    redondeo (crédito en cuenta corriente) → nadie cobra centavos.
    //  - "saldo": se recorta la última imputación (pago parcial, queda saldo).
    const totalMetodos = metodosCobro.reduce((s, m) => s + m.monto, 0)
    const cubierto = round2(totalMetodos + totalCreditos + (aplicarContado ? bonificacionEstimada : 0))
    const falta = round2(totalSeleccionado - cubierto)
    const totalImputable = imputaciones.reduce((s, i) => s + i.monto_imputado, 0)
    let recorte = 0

    if (falta > 0.01) {
      if (falta > totalImputable + 0.01) {
        // Ni recortando todas las imputaciones alcanza (ej: anticipos a
        // pedidos sin facturar mayores que la plata entregada)
        toast({
          variant: "destructive",
          title: "Falta plata para lo seleccionado",
          description: `Entre métodos${totalCreditos > 0 ? " + lo que tiene a favor" : ""}${aplicarContado ? " + NC 10%" : ""} cubrís ${moneda(cubierto)} y seleccionaste ${moneda(totalSeleccionado)}. Bajá la selección o agregá un método.`,
        })
        return
      }
      if (!modoDiferencia) {
        setDialogoFalta(falta)
        return
      }
      if (modoDiferencia === "saldo") {
        let excedente = falta
        for (let i = imputaciones.length - 1; i >= 0 && excedente > 0.005; i--) {
          const rebaja = Math.min(imputaciones[i].monto_imputado, excedente)
          imputaciones[i].monto_imputado = round2(imputaciones[i].monto_imputado - rebaja)
          excedente = round2(excedente - rebaja)
          recorte = round2(recorte + rebaja)
        }
        imputaciones = imputaciones.filter((i) => i.monto_imputado > 0.009)
      }
      // modoDiferencia === "ajuste": imputaciones completas; el ajuste crédito
      // por `falta` se registra después de crear el pago.
    }
    // SOBRA plata para lo seleccionado (típico: la NC del 10% pasa la deuda
    // por centavos). El operador decide: ajustar (débito, no queda a favor,
    // tope 1%) o dejar a cuenta. Solo pregunta si se está imputando algo.
    const sobra = round2(-falta)
    if (sobra > 0.01 && imputaciones.length && !modoDiferencia) {
      setDialogoSobra(sobra)
      return
    }
    const obsAnticipo = anticipos.length
      ? `Anticipo a pedido(s) sin facturar: ${anticipos.map((k) => k.replace(PEDIDO_PREFIX, "")).join(", ")}`
      : undefined
    // 10% tildado: la intención viaja SIEMPRE con el pago (MARCA_CONTADO) y la
    // NC/REV la emite el servidor en la confirmación — en el acto si es
    // efectivo, o al acreditarse el valor si quedó pendiente. Un solo camino,
    // idempotente: el descuento no se saltea ni se duplica nunca.
    const obsFinal = aplicarContado
      ? [obsAnticipo, MARCA_CONTADO].filter(Boolean).join(" ")
      : obsAnticipo

    setGuardando(true)
    try {
      const res = await fetch("/api/pagos-clientes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cliente_id: cliente.id,
          metodos: metodosCobro.map((m) => m.payload),
          imputaciones,
          observaciones: obsFinal,
          // Anticipos seleccionados con su monto: entran a la BASE del tope de
          // ajuste (regla de la calle: la base es TODO lo seleccionado)
          pedidos_anticipo: Object.entries(seleccionados)
            .filter(([k, v]) => k.startsWith(PEDIDO_PREFIX) && Number(v) > 0)
            .map(([k, v]) => ({ pedido_id: k.replace(PEDIDO_PREFIX, ""), monto: Number(v) })),
          pedidos_contado: [...contadoPedidos],
          // Plata a favor tildada (#37): se aplica a los comprobantes al
          // confirmarse el cobro; el servidor valida el disponible.
          creditos_aplicar: Object.entries(credSel)
            .filter(([, m]) => m > 0)
            .map(([key, m]) => {
              const [tipo, id] = key.split(":")
              return { tipo, id, monto: m, aplicar_10: tipo === "nc" && aplicarContado && !!cred10[key] }
            }),
          comprobante_urls: archivos,
          // El servidor decide (efectivo/cheque físico al acto; transferencia/echeq pendiente)
          confirmar: true,
          idempotency_key: idemKeyRef.current,
          // Ajuste por redondeo: viaja adentro del cobro y se asienta al
          // confirmarse (en el acto si es efectivo). Tope 1% (server valida).
          // positivo = falta (crédito) · negativo = sobrante (débito)
          ajuste_redondeo:
            modoDiferencia === "ajuste" && falta > 0.01
              ? falta
              : modoDiferencia === "sobra_ajuste" && sobra > 0.01
                ? -sobra
                : 0,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Error registrando el cobro")
      idemKeyRef.current = crypto.randomUUID()
      const pagoId = data.pago?.id ?? data.id
      // ¿Entró en el acto? Lo decidió el servidor (regla única de la oficina)
      const esEfectivo = data.estado === "confirmado"

      // Bonificación 10% contado: la resolvió el servidor en la confirmación
      let bonifMsg = ""
      if (aplicarContado && esEfectivo) {
        if (data.bonificacion?.total) bonifMsg = ` NC por bonificación contado: ${moneda(Number(data.bonificacion.total) || 0)}.`
        else if (data.bonificacion_error) bonifMsg = ` ⚠ La bonificación falló: ${data.bonificacion_error}.`
      } else if (aplicarContado && !esEfectivo) {
        bonifMsg = " El 10% quedó agendado: la NC/REV sale sola al confirmar el valor."
      }

      // El ajuste por redondeo viajó adentro del cobro y lo asienta el servidor
      // al confirmar (en el acto si es efectivo; al aceptar el valor si no).
      const ajusteMsg =
        modoDiferencia === "ajuste" && falta > 0.01
          ? ` Diferencia de ${moneda(falta)} como ajuste por redondeo${esEfectivo ? "." : " (se asienta al confirmar el valor)."}`
          : modoDiferencia === "sobra_ajuste" && sobra > 0.01
            ? ` Sobrante de ${moneda(sobra)} ajustado — no queda a favor${esEfectivo ? "." : " (se asienta al confirmar el valor)."}`
            : modoDiferencia === "sobra_cuenta" && sobra > 0.01
              ? ` Sobrante de ${moneda(sobra)} a cuenta del cliente.`
              : ""

      const recorteMsg = recorte > 0.01 ? ` Pago parcial: quedan ${moneda(recorte)} de saldo en el comprobante.` : ""
      toast({
        title: esEfectivo ? "Cobro en caja" : "Cobro registrado",
        description: esEfectivo
          ? `${cliente.razon_social || cliente.nombre}: entró a la caja${imputaciones.length ? " e imputado" : ", pendiente de imputación"}.${recorteMsg}${ajusteMsg}${bonifMsg}`
          : `${cliente.razon_social || cliente.nombre}: ${data.aviso_pendiente || "pendiente de confirmación en la lista."}${recorteMsg}${ajusteMsg}${bonifMsg}`,
      })
      limpiar()
      onRegistrado()
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message })
    } finally {
      setGuardando(false)
    }
  }

  return (
    <div className="mb-4 rounded-xl border-2 border-blue-500 bg-white px-3.5 py-2.5" onPaste={onPaste}>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="min-w-[260px] flex-1">
          <EntitySearchSelect entity="clientes" value={cliente} onSelect={setCliente} compact />
        </div>
        <div className="inline-flex rounded-lg bg-slate-200 p-0.5">
          {METODOS.map((m) => (
            <button
              key={m.key}
              onClick={() => setMetodo(m.key)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                metodo === m.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {metodo === "efectivo" && (
          <SelectNativo
            value={cajaId || cajaChicaDefault}
            onChange={(e) => setCajaId(e.target.value)}
            className={inputCls}
            title="Caja destino"
          >
            {cajas.map((c) => (
              <option key={c.cuenta_id} value={c.cuenta_id}>
                → {c.nombre}
              </option>
            ))}
          </SelectNativo>
        )}
        {metodo === "transferencia" && (
          <>
            <SelectNativo
              value={cuentaBancariaId}
              onChange={(e) => setCuentaBancariaId(e.target.value)}
              className={inputCls}
              title="Banco destino"
            >
              <option value="">Banco destino…</option>
              {bancos.map((b) => (
                <option key={b.cuenta_id} value={b.cuenta_id}>
                  → {b.nombre}
                </option>
              ))}
            </SelectNativo>
            <input
              value={numeroOperacion}
              onChange={(e) => setNumeroOperacion(e.target.value)}
              placeholder="Nº operación"
              className={`${inputCls} w-32`}
            />
          </>
        )}
        {(metodo === "cheque" || metodo === "echeq") && (
          <>
            <input
              value={banco}
              onChange={(e) => setBanco(e.target.value)}
              placeholder="Banco emisor"
              className={`${inputCls} w-36`}
            />
            <input
              value={numeroCheque}
              onChange={(e) => setNumeroCheque(e.target.value)}
              placeholder="Número"
              className={`${inputCls} w-28`}
            />
            <FechaInput value={fechaCheque} onChange={setFechaCheque} placeholder="Vencimiento" containerClassName="w-[120px]" />
            <InputCUIT
              value={cuitEmisor}
              onChange={setCuitEmisor}
              placeholder="CUIT emisor"
              className={`${inputCls} w-32`}
              title="Se consulta en la Central de Deudores del BCRA"
            />
          </>
        )}

        <InputMonto
          value={monto}
          onChange={setMonto}
          soloPositivos
          onBlur={() => setMontoConfirmado(monto ?? 0)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              setMontoConfirmado(monto ?? 0)
              registrar()
            }
          }}
          placeholder="$ monto"
          className={`${inputCls} w-32 text-right font-semibold`}
          style={NUM}
        />
        <button
          onClick={agregarOtroMetodo}
          disabled={guardando}
          title="Cobro con varios métodos (ej: transferencia + efectivo)"
          className="inline-flex items-center gap-1 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-sm font-semibold text-blue-600 hover:bg-blue-50 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" /> Otro método
        </button>
        <button
          onClick={() => registrar()}
          disabled={guardando}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {guardando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          Registrar
        </button>
      </div>

      {/* ── Métodos ya agregados al cobro (cobro mixto) ── */}
      {metodosAgregados.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
          <span className="text-xs font-semibold text-neutro-500">Métodos del cobro:</span>
          {metodosAgregados.map((m, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700"
            >
              {m.label} · <span style={NUM}>{moneda(m.monto)}</span>
              <button
                onClick={() => setMetodosAgregados((prev) => prev.filter((_, j) => j !== i))}
                className="text-slate-400 hover:text-red-600"
                title="Quitar"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* ── Semáforo BCRA (Central de Deudores) — todos los titulares del cheque ── */}
      {(metodo === "cheque" || metodo === "echeq") && (
        <div className="mt-2">
          <BcraDeudorMulti cuits={[cuitEmisor, ...cuitsTitulares]} bancoEmisor={banco} />
        </div>
      )}

      {/* ── Fotos: subir / cámara / pegar (para transferencias, cheques, echeqs) ── */}
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/*,.pdf"
          multiple
          hidden
          onChange={(e) => {
            subirArchivos(Array.from(e.target.files || []))
            e.target.value = ""
          }}
        />
        <input
          ref={camRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            subirArchivos(Array.from(e.target.files || []))
            e.target.value = ""
          }}
        />
        <button
          onClick={() => fileRef.current?.click()}
          disabled={subiendo}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          {subiendo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
          Subir foto
        </button>
        <button
          onClick={() => camRef.current?.click()}
          disabled={subiendo}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          <Camera className="h-3.5 w-3.5" /> Sacar foto
        </button>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
          <ClipboardPaste className="h-3.5 w-3.5" /> o pegá una captura acá (Ctrl+V)
        </span>
        {archivos.map((a, i) => (
          <span
            key={i}
            className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700"
          >
            📎 {a.nombre || `adjunto ${i + 1}`}
            <button
              onClick={() => setArchivos((prev) => prev.filter((_, j) => j !== i))}
              className="text-blue-400 hover:text-blue-700"
              title="Quitar"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>

      {/* ── Resumen de cuenta del cliente: pedidos facturados / todos ── */}
      {cliente && (
        <div className="mt-2 border-t border-slate-100 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-semibold text-neutro-500">Resumen de cuenta</span>
              <div className="inline-flex rounded-lg bg-slate-200 p-0.5" role="tablist" aria-label="Pedidos a mostrar">
                {(
                  [
                    { key: "facturados", label: "Facturados" },
                    { key: "todos", label: "Todos" },
                  ] as { key: ModoPedidos; label: string }[]
                ).map((m) => (
                  <button
                    key={m.key}
                    role="tab"
                    aria-selected={modoPedidos === m.key}
                    onClick={() => setModoPedidos(m.key)}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                      modoPedidos === m.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {resumen && (
                <span className="text-xs text-slate-500">
                  <span style={NUM}><TextoSaldoCuenta r={resumen} fuerte="text-slate-800" /></span>
                  <span className="text-slate-300"> · </span>
                  {resumen.pedidosFacturados} facturado{resumen.pedidosFacturados === 1 ? "" : "s"}
                  {resumen.otrosComprobantes > 0 && ` + ${resumen.otrosComprobantes} sin pedido`}
                  <span className="text-slate-300"> · </span>
                  {resumen.pedidosSinFacturar} sin facturar
                  {resumen.pedidosSaldados > 0 && (
                    <>
                      <span className="text-slate-300"> · </span>
                      {resumen.pedidosSaldados} saldado{resumen.pedidosSaldados === 1 ? "" : "s"}
                    </>
                  )}
                </span>
              )}
              <span className="text-[11px] text-slate-400">
                {totalSeleccionado > 0 ? "Se imputa a lo tildado" : "Sin tildar nada, queda pendiente de imputación"}
              </span>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
              <input
                type="checkbox"
                checked={aplicarContado}
                onChange={(e) => setAplicarContado(e.target.checked)}
                className="h-3.5 w-3.5"
              />
              10% descuento pago contado
            </label>
          </div>
          <div className="mt-2">
            <ComprobantesSelector
              clienteId={cliente.id}
              seleccionados={seleccionados}
              onChange={setSeleccionados}
              onComprobantesLoaded={setComprobantes}
              onDtosHechosLoaded={setDtosHechos}
              onContadoPedidosChange={setContadoPedidos}
              modo={modoPedidos}
              onResumenLoaded={setResumen}
              aFavorAplicado={totalCreditos}
            />
          </div>

          {/* ── Lo que el cliente tiene a favor (#37): la oficina decide si lo usa ── */}
          {hayAFavor && (
            <div className="mt-2 rounded-lg border border-green-200 bg-green-50/50 px-3 py-2">
              <p className="text-xs font-semibold text-green-800">
                Tiene a favor — tildá lo que querés usar en este cobro
                {totalComprobantesSel <= 0.005 && (
                  <span className="font-normal text-slate-500"> (primero tildá los comprobantes a pagar)</span>
                )}
              </p>
              <div className="mt-1.5 flex flex-col gap-1">
                {[
                  ...aFavor.creditos.map((c) => ({
                    key: `nc:${c.id}`,
                    titulo: `${c.tipo_comprobante === "REV" ? "Reversa" : "Nota de crédito"} ${c.numero_comprobante}`,
                    detalle: fmtFecha(c.fecha),
                    disp: round2(Math.abs(Number(c.saldo_pendiente))),
                    esNC: true,
                  })),
                  ...aFavor.a_cuenta.map((p) => ({
                    key: `ac:${p.pago_id}`,
                    titulo: `Entrega a cuenta ${fmtFecha(p.fecha)}`,
                    detalle:
                      p.estado === "pendiente_rendicion"
                        ? "en poder del vendedor/chofer, sin rendir"
                        : p.estado === "pendiente"
                          ? "en oficina, sin confirmar"
                          : "confirmada",
                    disp: round2(p.disponible),
                    esNC: false,
                  })),
                ].map((c) => {
                  const activo = credSel[c.key] !== undefined
                  return (
                    <div key={c.key} className="flex flex-wrap items-center gap-2 text-xs">
                      <label className="inline-flex min-w-[260px] flex-1 cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={activo}
                          disabled={totalComprobantesSel <= 0.005}
                          onChange={() => {
                            setCredSel((prev) => {
                              const next = { ...prev }
                              if (next[c.key] !== undefined) delete next[c.key]
                              else next[c.key] = c.disp
                              return next
                            })
                            if (c.esNC) setCred10((prev) => (prev[c.key] === undefined ? { ...prev, [c.key]: true } : prev))
                          }}
                          className="h-3.5 w-3.5"
                        />
                        <span className="font-semibold text-slate-800">{c.titulo}</span>
                        <span className="text-slate-500">· {c.detalle} · disponible</span>
                        <b className="text-green-700" style={NUM}>{moneda(c.disp)}</b>
                      </label>
                      {activo && c.esNC && aplicarContado && (
                        <label
                          className="inline-flex cursor-pointer items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800"
                          title="Crédito de mercadería SIN el 10% hecho: se le aplica el 10% en contra. Destildá si la NC ya tiene el descuento."
                        >
                          <input
                            type="checkbox"
                            checked={!!cred10[c.key]}
                            onChange={() => setCred10((prev) => ({ ...prev, [c.key]: !prev[c.key] }))}
                            className="h-3 w-3"
                          />
                          10% en contra
                        </label>
                      )}
                      {activo && (
                        <InputMonto
                          value={credSel[c.key]}
                          onChange={(n) => setCredSel((prev) => ({ ...prev, [c.key]: Math.min(Math.max(0, n ?? 0), c.disp) }))}
                          soloPositivos
                          className={`${inputCls} w-28 py-0.5 text-right text-xs`}
                          style={NUM}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Se aplica a los comprobantes tildados al confirmarse el cobro. La plata a cuenta nunca lleva 10% en contra.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── LA CUENTA, en una sola línea: todo lo que hay que mirar está acá ── */}
      {(totalSeleccionado > 0 || totalCobroConfirmado > 0) && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-sm border-t border-slate-100">
          {totalSeleccionado > 0 ? (
            <>
              <span className="text-slate-500">
                Seleccionado <b className="text-slate-800" style={NUM}>{moneda(totalSeleccionado)}</b>
              </span>
              {totalCreditos > 0 && (
                <>
                  <span className="text-slate-400">−</span>
                  <span className="text-green-700">
                    a favor <b style={NUM}>{moneda(totalCreditos)}</b>
                  </span>
                </>
              )}
              {aplicarContado && bonificacionEstimada > 0 && (
                <>
                  <span className="text-slate-400">−</span>
                  <span className="text-amber-700">
                    NC 10% <b style={NUM}>{moneda(bonificacionEstimada)}</b>
                  </span>
                </>
              )}
              {(totalCreditos > 0 || (aplicarContado && bonificacionEstimada > 0)) && (
                <>
                  <span className="text-slate-400">=</span>
                  <span className="text-slate-500">
                    a cobrar <b className="text-slate-800" style={NUM}>{moneda(netoACobrar)}</b>
                  </span>
                </>
              )}
              <span className="text-slate-300">|</span>
            </>
          ) : null}
          <span className="text-slate-500">
            Entregado <b className="text-slate-800" style={NUM}>{moneda(totalCobroConfirmado)}</b>
          </span>
          {mostrarResumen &&
            (Math.abs(restaSaldar) < 0.01 ? (
              <span className="rounded-full bg-green-100 px-3 py-0.5 text-xs font-bold text-green-700">✓ Cuadra</span>
            ) : restaSaldar > 0 ? (
              <span className="rounded-full bg-amber-100 px-3 py-0.5 text-xs font-bold text-amber-800" style={NUM}>
                Resta saldar: {moneda(restaSaldar)}
              </span>
            ) : (
              <span className="rounded-full bg-blue-100 px-3 py-0.5 text-xs font-bold text-blue-700" style={NUM}>
                Sobran {moneda(-restaSaldar)} → al registrar elegís: ajustar o a cuenta
              </span>
            ))}
        </div>
      )}

      {/* ── Carteles de diferencia (compartidos con Cobros): sobra / falta ── */}
      {dialogoSobra != null && (
        <DialogoSobra
          monto={dialogoSobra}
          baseTope={totalSeleccionado}
          conContado={aplicarContado}
          onAjustar={() => registrar("sobra_ajuste")}
          onACuenta={() => registrar("sobra_cuenta")}
          onCancelar={() => setDialogoSobra(null)}
        />
      )}
      {dialogoFalta != null && (
        <DialogoFalta
          monto={dialogoFalta}
          baseTope={totalSeleccionado}
          conContado={aplicarContado}
          onAjustar={() => registrar("ajuste")}
          onSaldo={() => registrar("saldo")}
          onCancelar={() => setDialogoFalta(null)}
        />
      )}
    </div>
  )
}
