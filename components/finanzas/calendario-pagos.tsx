"use client"

import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { FechaInput } from "@/components/finanzas/fecha-input"
import { formatCurrency, todayArgentina } from "@/lib/utils"
import { Plus, CheckCircle2, AlertTriangle, Landmark, HandCoins, Loader2, Pencil, ChevronDown, ChevronRight, ChevronLeft, SlidersHorizontal } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { toast } from "sonner"
import { ChequesEmitidosDialog, type PrefillEmitidos } from "@/components/finanzas/cheques-emitidos-dialog"
import { FormVencimientoDialog } from "@/components/finanzas/form-vencimiento"
import { useMisRoles } from "@/lib/hooks/useMisRoles"
import { useRealtime } from "@/lib/hooks/use-realtime"
import { useUrlParams } from "@/lib/hooks/use-url-state"
import { celdasSemana } from "@/components/viajes/calendario-viajes"
import { sumarDias } from "@/lib/viajes/use-viajes-rango"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { CargaProgreso, MENSAJES } from "@/components/ui/carga-progreso"
import { fechaCorta } from "@/lib/formato"

// ─── Tipos ───────────────────────────────────────────────────────────────────

interface Vencimiento {
    id: string
    proveedor_id: string | null
    tipo: string
    concepto: string
    monto: number
    fecha_vencimiento: string
    fecha_validez: string | null
    forma_pago: string | null
    modalidad: string | null
    descuentos_aplicados: boolean
    estado: string
    observaciones: string | null
    orden_pago_id?: string | null
    // Vencimiento ESTIMADO de una orden de compra (todavía sin factura): es_estimado + referencia a la OC
    es_estimado?: boolean | null
    referencia_tipo?: string | null
    // Pago parcial por orden de pago: "monto" es lo que falta; el total y lo pagado van acá
    monto_original?: number | null
    monto_pagado?: number | null
    proveedores?: { id: string; nombre: string; sigla: string | null } | null
}

/** Estimado de una orden de compra: se ve distinto (rayado, atenuado) y dice "Estimado OC-…". */
const esEstimadoOC = (v: { es_estimado?: boolean | null; referencia_tipo?: string | null }) => v.es_estimado === true && v.referencia_tipo === "orden_compra"
/** Lo que hay que pagar de un vencimiento. Un estimado de orden de compra todavía NO es deuda:
 *  no suma a "sale", a la selección, a los atrasados ni al mes. Se informa aparte. */
const aPagar = (v: { monto: number; es_estimado?: boolean | null; referencia_tipo?: string | null }) => (esEstimadoOC(v) ? 0 : Number(v.monto))
const sumaEstimados = (lista: Vencimiento[]) => lista.filter(esEstimadoOC).reduce((a, v) => a + Number(v.monto), 0)

interface ChequeCartera {
    id: string
    numero: string
    monto: number
    fecha_vencimiento: string
    color: string
    es_echeq: boolean
}

// ─── Constantes ──────────────────────────────────────────────────────────────

const FORMAS: Record<string, { label: string; color: string }> = {
    transferencia: { label: "Transferencia", color: "#2f6fb0" },
    cheque: { label: "Cheque", color: "#c08a2d" },
    efectivo: { label: "Efectivo", color: "#1f8a5b" },
    sin_forma: { label: "Sin forma", color: "#64748b" },
}

const MES_NOMBRES = [
    "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
]
const DOW = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]

const formaDe = (v: Vencimiento) => v.forma_pago || "sin_forma"

// Grupos para filtrar por tipo en FINANZAS (ahí se ven todos los pagos: proveedores,
// sueldos, impuestos, servicios…). Un pago con proveedor cuenta como "Proveedores".
const GRUPOS_TIPO: { key: string; label: string; soloAdmin?: boolean }[] = [
    { key: "proveedores", label: "Proveedores" },
    { key: "sueldos", label: "Sueldos", soloAdmin: true },
    { key: "cargas_sociales", label: "Cargas sociales" },
    { key: "impuestos", label: "Impuestos" },
    { key: "servicios", label: "Servicios" },
    { key: "socios", label: "Socios", soloAdmin: true },
    { key: "honorarios", label: "Honorarios" },
    { key: "seguros", label: "Seguros" },
    { key: "otro", label: "Otros" },
]
const grupoDe = (v: Vencimiento) =>
    v.proveedor_id ? "proveedores" : GRUPOS_TIPO.some((g) => g.key === v.tipo) ? v.tipo : "otro"
const hoyISO = () => todayArgentina()
const fmtCorta = (iso: string) => fechaCorta(iso)

// ─── Componente ──────────────────────────────────────────────────────────────

export function CalendarioPagos({
    showCheques = false,
    onDataChanged,
    conSemana = false,
    ambito = "todos",
    conTipos = false,
    lateral = "cinta",
}: {
    /** Mostrar los cheques en cartera como entradas verdes (solo /finanzas) */
    showCheques?: boolean
    onDataChanged?: () => void
    /** Ofrecer la vista semana (por defecto) además del mes (PROVEEDORES) */
    conSemana?: boolean
    /** "proveedores": solo pagos a proveedores (PROVEEDORES). "todos": todo (FINANZAS) */
    ambito?: "proveedores" | "todos"
    /** Filtro por tipo de pago (proveedores, sueldos, impuestos…) — FINANZAS */
    conTipos?: boolean
    /** Columna de la derecha: la cinta de pagos, o los atrasados (la cinta aparece igual al seleccionar) */
    lateral?: "cinta" | "atrasados"
}) {
    const [vencimientos, setVencimientos] = useState<Vencimiento[]>([])
    const [cheques, setCheques] = useState<ChequeCartera[]>([])
    const [emitidos, setEmitidos] = useState<ChequeCartera[]>([])
    // Sueldos / Socios: solo admin (el servidor también los filtra)
    const { esAdmin: soyAdmin } = useMisRoles()
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [prefillEmitidos, setPrefillEmitidos] = useState<PrefillEmitidos | null>(null)
    const [chequeChoice, setChequeChoice] = useState<Vencimiento | null>(null)
    const [mesesSaldadosAbiertos, setMesesSaldadosAbiertos] = useState<Set<string>>(new Set())
    const [mesesPlegados, setMesesPlegados] = useState<Set<string>>(new Set())
    const plegadosInicializados = useRef(false)

    // Filtros
    const [formasActivas, setFormasActivas] = useState<Set<string>>(new Set(Object.keys(FORMAS)))
    const [filtroModalidad, setFiltroModalidad] = useState<string>("todas")
    // Cartera y saldados arrancan apagados para no ensuciar la vista
    const [verCheques, setVerCheques] = useState(false)
    const [verEmitidos, setVerEmitidos] = useState(true)
    const [verSaldados, setVerSaldados] = useState(false)
    // Tipos activos (vacío = todos)
    const [tiposActivos, setTiposActivos] = useState<Set<string>>(new Set())
    const toggleTipo = (k: string) => setTiposActivos((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n })

    // Vista semana / mes (solo donde se pide: PROVEEDORES). En la URL (?cal=mes&dia=…)
    const url = useUrlParams()
    const vista: "semana" | "mes" = conSemana && url.get("cal") !== "mes" ? "semana" : "mes"
    const semanaDe = /^\d{4}-\d{2}-\d{2}$/.test(url.get("dia")) ? url.get("dia") : todayArgentina()
    const diasSemana = celdasSemana(semanaDe)
    // Arrastrar un pago a otro día = cambiar la fecha
    const [arrastrandoVenc, setArrastrandoVenc] = useState<string | null>(null)
    const [sobreDia, setSobreDia] = useState<string | null>(null)

    // Selección (cinta)
    const [seleccion, setSeleccion] = useState<Set<string>>(new Set())
    const [diasExpandidos, setDiasExpandidos] = useState<Set<string>>(new Set())

    // Alta / edición
    const [dialogOpen, setDialogOpen] = useState(false)
    const [editando, setEditando] = useState<Vencimiento | null>(null)
    const [form, setForm] = useState({
        proveedor: null as any,
        tipo: "factura",
        concepto: "",
        monto: "",
        forma_pago: "transferencia",
        fecha_vencimiento: hoyISO(),
        fecha_validez: "",
        modalidad: "deposito",
        descuentos_aplicados: false,
        observaciones: "",
    })

    const cargadoRef = useRef(false)
    const load = useCallback(async () => {
        // Solo la primera carga muestra "cargando"; las recargas en vivo no tapan el calendario
        if (!cargadoRef.current) setLoading(true)
        try {
            const reqs: Promise<any>[] = [fetch("/api/vencimientos?estado=todos").then((r) => r.json())]
            if (showCheques) {
                reqs.push(fetch("/api/cheques?estado=EN_CARTERA&tipo=TERCERO").then((r) => r.json()))
                reqs.push(fetch("/api/cheques?estado=ENTREGADO_A_PROVEEDOR&tipo=PROPIO").then((r) => r.json()))
            }
            const [vencs, chq, emit] = await Promise.all(reqs)
            setVencimientos(Array.isArray(vencs)
                ? vencs.filter((v: Vencimiento) => v.estado !== "cancelado" && (ambito !== "proveedores" || !!v.proveedor_id))
                : [])
            if (showCheques) {
                setCheques(chq?.cheques || [])
                setEmitidos(emit?.cheques || [])
            }
        } catch (e) {
            console.error(e)
            toast.error("Error cargando el calendario")
        } finally {
            cargadoRef.current = true
            setLoading(false)
        }
    }, [showCheques, ambito])

    useEffect(() => { load() }, [load])

    // En vivo: vencimientos cargados/pagados/movidos por otro usuario, cheques que entran o salen
    useRealtime(showCheques ? ["vencimientos", "cheques"] : ["vencimientos"], load)

    // Cuántos filtros cambiaron respecto de lo normal (para el numerito del botón)
    const filtrosActivos =
        tiposActivos.size +
        (formasActivas.size < Object.keys(FORMAS).length ? 1 : 0) +
        (filtroModalidad !== "todas" ? 1 : 0) +
        (verSaldados ? 1 : 0) +
        (showCheques && verCheques ? 1 : 0) +
        (showCheques && !verEmitidos ? 1 : 0)

    // ── Derivados ──────────────────────────────────────────────────────────
    const pasaFiltros = useCallback(
        (v: Vencimiento) =>
            formasActivas.has(formaDe(v)) &&
            (filtroModalidad === "todas" || v.modalidad === filtroModalidad) &&
            (tiposActivos.size === 0 || tiposActivos.has(grupoDe(v))),
        [formasActivas, filtroModalidad, tiposActivos]
    )

    // Pendientes (operables: se seleccionan, se marcan pagados)
    const visibles = useMemo(
        () => vencimientos.filter((v) => v.estado !== "pagado" && pasaFiltros(v)),
        [vencimientos, pasaFiltros]
    )

    // Saldados (solo visualización, con el filtro activado). Los del mes
    // vigente (y futuros) van al calendario; los de meses anteriores a una
    // lista desplegable por mes para no inflar el calendario con historia.
    const mesActual = hoyISO().slice(0, 7)
    const saldados = useMemo(
        () => (verSaldados ? vencimientos.filter((v) => v.estado === "pagado" && pasaFiltros(v)) : []),
        [vencimientos, pasaFiltros, verSaldados]
    )
    const saldadosCalendario = useMemo(
        () => saldados.filter((v) => v.fecha_vencimiento.slice(0, 7) >= mesActual),
        [saldados, mesActual]
    )
    const saldadosAnteriores = useMemo(() => {
        const porMes: Record<string, Vencimiento[]> = {}
        saldados
            .filter((v) => v.fecha_vencimiento.slice(0, 7) < mesActual)
            .forEach((v) => { (porMes[v.fecha_vencimiento.slice(0, 7)] ||= []).push(v) })
        return Object.entries(porMes)
            .sort((a, b) => b[0].localeCompare(a[0]))
            .map(([mes, items]) => ({
                mes,
                items: items.sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento)),
                total: items.reduce((s, v) => s + Number(v.monto), 0),
            }))
    }, [saldados, mesActual])

    const porFecha = useMemo(() => {
        const m: Record<string, Vencimiento[]> = {}
        visibles.forEach((v) => { (m[v.fecha_vencimiento] ||= []).push(v) })
        return m
    }, [visibles])

    const saldadosPorFecha = useMemo(() => {
        const m: Record<string, Vencimiento[]> = {}
        saldadosCalendario.forEach((v) => { (m[v.fecha_vencimiento] ||= []).push(v) })
        return m
    }, [saldadosCalendario])

    const chequesPorFecha = useMemo(() => {
        const m: Record<string, ChequeCartera[]> = {}
        if (showCheques && verCheques) cheques.forEach((c) => { (m[c.fecha_vencimiento] ||= []).push(c) })
        return m
    }, [cheques, showCheques, verCheques])

    const emitidosPorFecha = useMemo(() => {
        const m: Record<string, ChequeCartera[]> = {}
        if (showCheques && verEmitidos) emitidos.forEach((c) => { (m[c.fecha_vencimiento] ||= []).push(c) })
        return m
    }, [emitidos, showCheques, verEmitidos])

    const meses = useMemo(() => {
        const set = new Set<string>()
        visibles.forEach((v) => set.add(v.fecha_vencimiento.slice(0, 7)))
        saldadosCalendario.forEach((v) => set.add(v.fecha_vencimiento.slice(0, 7)))
        if (showCheques && verCheques) cheques.forEach((c) => set.add(c.fecha_vencimiento.slice(0, 7)))
        if (showCheques && verEmitidos) emitidos.forEach((c) => set.add(c.fecha_vencimiento.slice(0, 7)))
        return [...set].sort().map((s) => ({ y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) - 1 }))
    }, [visibles, saldadosCalendario, cheques, emitidos, showCheques, verCheques, verEmitidos])

    // Al cargar por primera vez, los meses anteriores al vigente arrancan plegados
    useEffect(() => {
        if (plegadosInicializados.current || meses.length === 0) return
        plegadosInicializados.current = true
        setMesesPlegados(new Set(
            meses
                .map(({ y, m }) => `${y}-${String(m + 1).padStart(2, "0")}`)
                .filter((k) => k < mesActual)
        ))
    }, [meses, mesActual])

    const seleccionados = useMemo(
        () => vencimientos.filter((v) => seleccion.has(v.id)),
        [vencimientos, seleccion]
    )
    const totalSeleccion = seleccionados.reduce((a, v) => a + aPagar(v), 0)
    const totalVisible = visibles.reduce((a, v) => a + aPagar(v), 0)

    const breakdownSeleccion = useMemo(() => {
        const m: Record<string, number> = {}
        seleccionados.forEach((v) => { m[formaDe(v)] = (m[formaDe(v)] || 0) + Number(v.monto) })
        return m
    }, [seleccionados])

    // ── Acciones ───────────────────────────────────────────────────────────
    const toggleSel = (id: string) =>
        setSeleccion((prev) => {
            const n = new Set(prev)
            n.has(id) ? n.delete(id) : n.add(id)
            return n
        })

    const toggleForma = (k: string) =>
        setFormasActivas((prev) => {
            const n = new Set(prev)
            n.has(k) ? n.delete(k) : n.add(k)
            if (n.size === 0) n.add(k)
            return n
        })

    async function marcarPagados(ids: string[], vencCheque?: Vencimiento) {
        // Un estimado de orden de compra no se paga ni se marca pagado: todavía no hay factura
        if (vencimientos.some((v) => ids.includes(v.id) && esEstimadoOC(v))) {
            toast.error("Lo elegido incluye un ESTIMADO de una orden de compra: todavía no hay factura, no se marca como pagado. Sacalo de la selección.")
            return
        }
        if (!ids.length) return
        // Circuito único (S5): los pagos a PROVEEDORES van por Orden de Pago
        // (CC + kardex + retención + certificado). El atajo queda solo para
        // gastos sin proveedor (VEP, servicios, etc.).
        // Decisión del dueño (07/10/2026): a proveedores también se puede marcar
        // pagado SIN orden de pago, avisando qué no hace. Queda como "pagado sin OP".
        const deProveedor = vencimientos.filter((v) => ids.includes(v.id) && v.proveedor_id)
        if (deProveedor.length > 0) {
            setAvisoSinOP({ ids, vencCheque, cantidad: deProveedor.length })
            return
        }
        if (!confirm(`¿Marcar ${ids.length === 1 ? "este pago" : `estos ${ids.length} pagos`} como pagado${ids.length > 1 ? "s" : ""}?`)) return
        await confirmarPagados(ids, vencCheque)
    }

    // "Pagado sin OP": aviso antes de marcar pagos a proveedores
    const [avisoSinOP, setAvisoSinOP] = useState<{ ids: string[]; vencCheque?: Vencimiento; cantidad: number } | null>(null)

    // E-63: dirección de la orden de pago con estos vencimientos ya tildados. null si no se
    // pueden pagar juntos (sin proveedor, de proveedores distintos, o estimados de una OC).
    const urlPagar = (lista: Vencimiento[]): string | null => {
        if (lista.length === 0) return null
        const prov = lista[0].proveedor_id
        if (!prov || lista.some((v) => v.proveedor_id !== prov || esEstimadoOC(v))) return null
        return `/ordenes-pago/nueva?proveedor_id=${prov}&vencimiento_ids=${lista.map((v) => v.id).join(",")}`
    }

    /** Lo elegido agrupado por proveedor (solo grupos que se pueden pagar juntos con una orden de pago). */
    const porProveedor = (lista: Vencimiento[]): [string, Vencimiento[]][] => {
        const m = new Map<string, Vencimiento[]>()
        for (const v of lista) if (v.proveedor_id) m.set(v.proveedor_id, [...(m.get(v.proveedor_id) ?? []), v])
        return [...m.entries()].filter(([, xs]) => urlPagar(xs) !== null)
    }

    async function pagarVep(v: Vencimiento) {
        if (!confirm(`¿Mandar a Credicoop el pago de ${v.concepto} por ${formatCurrency(Number(v.monto))}?\n\nQueda esperando la firma con el token. Cuando el banco lo debita, el vencimiento se marca pagado solo.`)) return
        setSaving(true)
        try {
            const r = await fetch("/api/bancos/credicoop/veps/vencimientos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "pagar", vencimiento_id: v.id }) })
            const d = await r.json().catch(() => ({}))
            if (!r.ok) throw new Error(d.error || "No se pudo mandar el VEP")
            toast.success("El pago del VEP quedó en Credicoop esperando la firma con el token.", { duration: 10000 })
            setSeleccion(new Set())
        } catch (e: any) {
            toast.error(e?.message || "No se pudo mandar el VEP", { duration: 15000 })
        } finally {
            setSaving(false)
        }
    }

    async function confirmarPagados(ids: string[], vencCheque?: Vencimiento) {
        setSaving(true)
        try {
            const results = await Promise.all(
                ids.map((id) =>
                    fetch("/api/vencimientos", {
                        method: "PUT",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ id, estado: "pagado" }),
                    })
                )
            )
            const fallidos = results.filter((r) => !r.ok).length
            if (fallidos) toast.error(`${fallidos} pago(s) no se pudieron marcar`)
            else toast.success(ids.length === 1 ? "Pago marcado como pagado" : `${ids.length} pagos marcados como pagados`)
            setSeleccion((prev) => {
                const n = new Set(prev)
                ids.forEach((id) => n.delete(id))
                return n
            })
            await load()
            onDataChanged?.()
            // Pago con cheque: preguntar si fue con cheques de terceros o propios
            if (vencCheque && vencCheque.forma_pago === "cheque" && !fallidos) {
                setChequeChoice(vencCheque)
            }
        } finally {
            setSaving(false)
        }
    }

    async function moverVencimiento(id: string, nuevaFecha: string) {
        setArrastrandoVenc(null)
        setSobreDia(null)
        const v = vencimientos.find((x) => x.id === id)
        if (!v || v.fecha_vencimiento === nuevaFecha) return
        // Optimista: se ve movido al instante
        setVencimientos((prev) => prev.map((x) => (x.id === id ? { ...x, fecha_vencimiento: nuevaFecha } : x)))
        const res = await fetch("/api/vencimientos", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id, fecha_vencimiento: nuevaFecha }),
        })
        if (!res.ok) toast.error("No se pudo cambiar la fecha")
        else toast.success(`${v.proveedores?.nombre || v.concepto} pasa al ${fmtCorta(nuevaFecha)}`)
        await load()
        onDataChanged?.()
    }

    async function volverAPendiente(id: string) {
        if (!confirm("¿Volver este pago a pendiente?")) return
        setSaving(true)
        try {
            const res = await fetch("/api/vencimientos", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id, estado: "pendiente" }),
            })
            if (!res.ok) toast.error("No se pudo revertir")
            else toast.success("Pago vuelto a pendiente")
            await load()
            onDataChanged?.()
        } finally {
            setSaving(false)
        }
    }

    function resetForm() {
        setEditando(null)
        setForm({
            proveedor: null, tipo: "factura", concepto: "", monto: "", forma_pago: "transferencia",
            fecha_vencimiento: hoyISO(), fecha_validez: "", modalidad: "deposito",
            descuentos_aplicados: false, observaciones: "",
        })
    }

    function abrirEdicion(v: Vencimiento) {
        setEditando(v)
        setForm({
            proveedor: v.proveedores ? { id: v.proveedores.id, nombre: v.proveedores.nombre } : null,
            tipo: v.tipo || "factura",
            concepto: v.concepto || "",
            monto: String(Number(v.monto)),
            forma_pago: v.forma_pago || "transferencia",
            fecha_vencimiento: v.fecha_vencimiento,
            fecha_validez: v.fecha_validez || "",
            modalidad: v.modalidad || "deposito",
            descuentos_aplicados: !!v.descuentos_aplicados,
            observaciones: v.observaciones || "",
        })
        setDialogOpen(true)
    }

    async function guardarVencimiento(e: React.FormEvent) {
        e.preventDefault()
        const monto = Number(form.monto) // formato-ok: form.monto se arma con String(Number(v.monto)) (formato de máquina)
        if (!monto || monto <= 0) { toast.error("Monto inválido"); return }
        const concepto = form.concepto.trim() || form.proveedor?.nombre || ""
        if (!concepto) { toast.error("Ingresá un concepto o elegí un proveedor"); return }
        if (!form.fecha_vencimiento) { toast.error("Fecha de pago inválida (dd/mm/aaaa)"); return }
        setSaving(true)
        try {
            const payload = {
                proveedor_id: form.proveedor?.id || null,
                tipo: form.tipo,
                concepto,
                monto,
                fecha_vencimiento: form.fecha_vencimiento,
                fecha_validez: form.fecha_validez || null,
                forma_pago: form.forma_pago,
                modalidad: form.modalidad,
                descuentos_aplicados: form.descuentos_aplicados,
                observaciones: form.observaciones || null,
            }
            const res = await fetch("/api/vencimientos", {
                method: editando ? "PUT" : "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(editando ? { id: editando.id, ...payload } : payload),
            })
            if (!res.ok) {
                const err = await res.json()
                toast.error(err.error || `Error al ${editando ? "modificar" : "crear"} el vencimiento`)
                return
            }
            toast.success(editando ? "Vencimiento modificado" : "Vencimiento creado")
            setDialogOpen(false)
            resetForm()
            await load()
            onDataChanged?.()
        } finally {
            setSaving(false)
        }
    }

    // ── Render ─────────────────────────────────────────────────────────────
    const hoy = hoyISO()

    // ── Un día del calendario (lo usan la vista mes y la vista semana) ─────
    const celdaDia = (key: string) => {
        const d = Number(key.slice(8))
                                            const pagos = porFecha[key] || []
                                            const pagados = saldadosPorFecha[key] || []
                                            const chqs = chequesPorFecha[key] || []
                                            const emits = emitidosPorFecha[key] || []
                                            const dsum = pagos.reduce((a, p) => a + aPagar(p), 0)
                                            const chqSum = chqs.reduce((a, c) => a + Number(c.monto), 0)
                                            const emitSum = emits.reduce((a, c) => a + Number(c.monto), 0)
                                            const expandido = diasExpandidos.has(key)
                                            return (
                                                <div
                                                    key={key}
                                                    onDragOver={(e) => { if (arrastrandoVenc) { e.preventDefault(); if (sobreDia !== key) setSobreDia(key) } }}
                                                    onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node) && sobreDia === key) setSobreDia(null) }}
                                                    onDrop={(e) => { e.preventDefault(); if (arrastrandoVenc) moverVencimiento(arrastrandoVenc, key) }}
                                                    className={`flex flex-col gap-1 rounded-md border p-1 ${vista === "semana" ? "min-h-[64px] md:min-h-[140px]" : "min-h-[84px]"} ${pagos.length || pagados.length || chqs.length || emits.length ? "border-slate-300 bg-white" : "border-slate-100 bg-slate-50/50"} ${key === hoy ? "ring-2 ring-amber-400" : ""} ${sobreDia === key && arrastrandoVenc ? "bg-amber-50 ring-2 ring-amber-400" : ""}`}
                                                >
                                                    <div className="flex items-center justify-between px-0.5">
                                                        <span className={`font-mono text-[11px] font-semibold ${pagos.length ? "text-slate-700" : "text-slate-400"}`}>{vista === "semana" && <span className="mr-1 font-sans md:hidden">{DOW[(new Date(key + "T00:00:00Z").getUTCDay() + 6) % 7]}</span>}{d}</span>
                                                        {dsum > 0 && (
                                                            <span className="font-mono text-[9px] text-slate-400">{formatCurrency(dsum)}</span>
                                                        )}
                                                    </div>
                                                    {pagos.map((p) => {
                                                        const f = FORMAS[formaDe(p)]
                                                        const sel = seleccion.has(p.id)
                                                        const estOC = esEstimadoOC(p)
                                                        const nombre = estOC
                                                            ? `Estimado ${String(p.concepto || "").replace(/^ESTIMADO +/i, "")}${p.proveedores?.nombre ? ` · ${p.proveedores.nombre}` : ""}`
                                                            : (p.proveedores?.nombre || p.concepto)
                                                        return (
                                                            <div key={p.id} className={`group/chip relative ${estOC && !sel ? "opacity-60" : ""}`}>
                                                                <button
                                                                    draggable
                                                                    onDragStart={(e) => { setArrastrandoVenc(p.id); e.dataTransfer.effectAllowed = "move" }}
                                                                    onDragEnd={() => { setArrastrandoVenc(null); setSobreDia(null) }}
                                                                    onClick={() => toggleSel(p.id)}
                                                                    title={`${estOC ? "ESTIMADO, todavía sin factura · " : ""}${p.concepto} · ${f.label} · ${formatCurrency(Number(p.monto))}${p.fecha_validez ? ` · validez ${fmtCorta(p.fecha_validez)}` : ""}${p.modalidad ? ` · ${p.modalidad}` : ""}${!p.descuentos_aplicados ? " · ⚠ chequear NC/retenciones" : ""}`}
                                                                    className="w-full rounded-md border px-1.5 py-1 text-left transition-all hover:-translate-y-px hover:shadow"
                                                                    style={{
                                                                        borderColor: f.color,
                                                                        borderLeftWidth: 3,
                                                                        borderStyle: estOC ? "dashed" : undefined,
                                                                        background: sel ? f.color : estOC
                                                                            ? `repeating-linear-gradient(135deg, ${f.color}22 0 5px, transparent 5px 10px)`
                                                                            : `${f.color}18`,
                                                                    }}
                                                                >
                                                                    <span className={`flex items-center gap-1 text-[10px] font-semibold leading-tight ${sel ? "text-white" : "text-slate-700"}`}>
                                                                        {p.modalidad === "entrega"
                                                                            ? <HandCoins className={`h-3 w-3 shrink-0 ${sel ? "text-white" : ""}`} style={sel ? {} : { color: f.color }} />
                                                                            : p.modalidad === "deposito"
                                                                                ? <Landmark className={`h-3 w-3 shrink-0 ${sel ? "text-white" : ""}`} style={sel ? {} : { color: f.color }} />
                                                                                : null}
                                                                        <span className="truncate">{nombre}</span>
                                                                        {!p.descuentos_aplicados && (
                                                                            <AlertTriangle className={`h-3 w-3 shrink-0 ${sel ? "text-amber-200" : "text-amber-500"}`} />
                                                                        )}
                                                                    </span>
                                                                    <span className={`block font-mono text-[9.5px] ${sel ? "text-white/80" : "text-slate-500"}`}>
                                                                        {formatCurrency(Number(p.monto))}
                                                                        {p.monto_original != null && Number(p.monto_pagado) > 0 && (
                                                                            <span className="ml-1 font-sans font-semibold" title={`Pagado en parte: ya se pagaron ${formatCurrency(Number(p.monto_pagado))} de ${formatCurrency(Number(p.monto_original))}`}>
                                                                                · falta de {formatCurrency(Number(p.monto_original))}
                                                                            </span>
                                                                        )}
                                                                        {p.fecha_validez && p.fecha_validez !== p.fecha_vencimiento && (
                                                                            <span className="ml-1">→ {fmtCorta(p.fecha_validez)}</span>
                                                                        )}
                                                                    </span>
                                                                </button>
                                                                <div className="absolute right-0.5 top-0.5 hidden flex-col gap-0.5 group-hover/chip:flex">
                                                                    <button
                                                                        onClick={(ev) => { ev.stopPropagation(); marcarPagados([p.id], p) }}
                                                                        title="Marcar como pagado"
                                                                        className="rounded bg-white/80 p-0.5 text-emerald-600 hover:bg-emerald-600 hover:text-white"
                                                                    >
                                                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                                                    </button>
                                                                    <button
                                                                        onClick={(ev) => { ev.stopPropagation(); abrirEdicion(p) }}
                                                                        title="Editar"
                                                                        className="rounded bg-white/80 p-0.5 text-slate-500 hover:bg-slate-600 hover:text-white"
                                                                    >
                                                                        <Pencil className="h-3.5 w-3.5" />
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                    {pagados.map((p) => {
                                                        const f = FORMAS[formaDe(p)]
                                                        const nombre = p.proveedores?.nombre || p.concepto
                                                        return (
                                                            <div key={p.id} className="group/chip relative">
                                                                <div
                                                                    title={`PAGADO · ${p.concepto} · ${f.label} · ${formatCurrency(Number(p.monto))}`}
                                                                    className="w-full rounded-md border border-slate-300 bg-slate-100 px-1.5 py-1 opacity-70"
                                                                    style={{ borderLeftWidth: 3, borderLeftColor: f.color }}
                                                                >
                                                                    <span className="flex items-center gap-1 text-[10px] font-semibold leading-tight text-slate-500">
                                                                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
                                                                        <span className="truncate line-through">{nombre}</span>
                                                                        {p.proveedor_id && !p.orden_pago_id && <span className="shrink-0 rounded bg-amber-100 px-1 text-[8.5px] font-bold text-amber-800 no-underline">sin OP</span>}
                                                                    </span>
                                                                    <span className="block font-mono text-[9.5px] text-slate-400 line-through">
                                                                        {formatCurrency(Number(p.monto))}
                                                                    </span>
                                                                </div>
                                                                <button
                                                                    onClick={() => volverAPendiente(p.id)}
                                                                    title="Volver a pendiente"
                                                                    className="absolute right-0.5 top-0.5 hidden rounded p-0.5 text-slate-500 hover:bg-slate-600 hover:text-white group-hover/chip:block"
                                                                >
                                                                    ↩
                                                                </button>
                                                            </div>
                                                        )
                                                    })}
                                                    {chqs.length > 0 && (
                                                        <button
                                                            onClick={() =>
                                                                setDiasExpandidos((prev) => {
                                                                    const n = new Set(prev)
                                                                    n.has(key) ? n.delete(key) : n.add(key)
                                                                    return n
                                                                })
                                                            }
                                                            className="rounded-md border border-dashed border-emerald-600 bg-emerald-50 px-1.5 py-0.5 text-left hover:bg-emerald-100"
                                                        >
                                                            <span className="flex justify-between text-[9px] font-bold text-emerald-700">
                                                                <span>▲ {chqs.length} chq</span>
                                                                <span className="font-mono">{formatCurrency(chqSum)}</span>
                                                            </span>
                                                            {expandido && (
                                                                <span className="mt-0.5 block space-y-0.5">
                                                                    {chqs.map((c) => (
                                                                        <span key={c.id} className="flex justify-between font-mono text-[8.5px] text-emerald-800">
                                                                            <span>#{c.numero}{c.es_echeq ? " (e)" : c.color === "NEGRO" ? " (N)" : ""}</span>
                                                                            <span>{formatCurrency(Number(c.monto))}</span>
                                                                        </span>
                                                                    ))}
                                                                </span>
                                                            )}
                                                        </button>
                                                    )}
                                                    {emits.length > 0 && (
                                                        <button
                                                            onClick={() =>
                                                                setDiasExpandidos((prev) => {
                                                                    const n = new Set(prev)
                                                                    const k2 = `emit:${key}`
                                                                    n.has(k2) ? n.delete(k2) : n.add(k2)
                                                                    return n
                                                                })
                                                            }
                                                            title={`Cheques emitidos: cobrables desde ${fmtCorta(key)} y por 30 días`}
                                                            className="rounded-md border border-dashed border-red-500 bg-red-50 px-1.5 py-0.5 text-left hover:bg-red-100"
                                                        >
                                                            <span className="flex justify-between text-[9px] font-bold text-red-700">
                                                                <span>▼ {emits.length} emit.</span>
                                                                <span className="font-mono">{formatCurrency(emitSum)}</span>
                                                            </span>
                                                            {diasExpandidos.has(`emit:${key}`) && (
                                                                <span className="mt-0.5 block space-y-0.5">
                                                                    {emits.map((c) => (
                                                                        <span key={c.id} className="flex justify-between font-mono text-[8.5px] text-red-800">
                                                                            <span>#{c.numero}{c.es_echeq ? " (e)" : c.color === "NEGRO" ? " (N)" : ""}</span>
                                                                            <span>{formatCurrency(Number(c.monto))}</span>
                                                                        </span>
                                                                    ))}
                                                                </span>
                                                            )}
                                                        </button>
                                                    )}
                                                </div>
                                            )
    }

    return (
        <div className="space-y-4">
            {/* Barra única: vista, filtros (en un desplegable para no ocupar lugar) y alta */}
            <div className="flex flex-wrap items-center gap-2">
                {conSemana && (
                    <div className="inline-flex rounded-lg bg-neutro-100 p-0.5" role="group" aria-label="Vista del calendario">
                        {(["semana", "mes"] as const).map((m) => (
                            <button key={m} type="button" aria-pressed={vista === m}
                                onClick={() => url.set({ cal: m }, "replace", { cal: "semana" })}
                                className={`rounded-md px-3 py-1 text-[13px] font-semibold ${vista === m ? "bg-white text-azul-700 shadow-sm" : "text-neutro-500 hover:text-neutro-800"}`}>
                                {m === "semana" ? "Semana" : "Meses"}
                            </button>
                        ))}
                    </div>
                )}
                <Popover>
                    <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="h-8 gap-1.5">
                            <SlidersHorizontal className="h-4 w-4" />Filtros
                            {filtrosActivos > 0 && <span className="rounded-full bg-azul-600 px-1.5 text-[11px] font-bold text-white">{filtrosActivos}</span>}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-[340px] space-y-3 p-4">
                        {conTipos && (
                            <div>
                                <p className="mb-1.5 text-xs font-semibold text-neutro-500">Tipo</p>
                                <div className="flex flex-wrap gap-1.5">
                                    {GRUPOS_TIPO.filter((g) => !g.soloAdmin || soyAdmin).map((g) => (
                                        <button key={g.key} type="button" onClick={() => toggleTipo(g.key)}
                                            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tiposActivos.has(g.key) ? "border-azul-300 bg-azul-50 text-azul-700" : "border-neutro-200 text-neutro-600 hover:bg-neutro-50"}`}>
                                            {g.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        <div>
                            <p className="mb-1.5 text-xs font-semibold text-neutro-500">Forma de pago</p>
                            <div className="flex flex-wrap gap-1.5">
                                {Object.entries(FORMAS).map(([k, fo]) => (
                                    <button key={k} type="button" onClick={() => toggleForma(k)}
                                        className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${formasActivas.has(k) ? "border-neutro-300 bg-white text-neutro-800" : "border-neutro-200 text-neutro-400 line-through"}`}>
                                        <span className="h-2 w-2 rounded-full" style={{ background: fo.color }} />{fo.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div>
                            <p className="mb-1.5 text-xs font-semibold text-neutro-500">Cómo se paga</p>
                            <Select value={filtroModalidad} onValueChange={setFiltroModalidad}>
                                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="todas">Depósito y entrega</SelectItem>
                                    <SelectItem value="deposito">Solo depósito</SelectItem>
                                    <SelectItem value="entrega">Solo entrega en caja</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-1.5 border-t border-neutro-100 pt-3 text-[13px]">
                            <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" className="size-4 accent-azul-600" checked={verSaldados} onChange={() => setVerSaldados((v) => !v)} />Ver los ya pagados</label>
                            {showCheques && (
                                <>
                                    <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" className="size-4 accent-azul-600" checked={verCheques} onChange={() => setVerCheques((v) => !v)} />Cheques en cartera que vencen</label>
                                    <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" className="size-4 accent-azul-600" checked={verEmitidos} onChange={() => setVerEmitidos((v) => !v)} />Cheques propios que pueden debitar</label>
                                </>
                            )}
                        </div>
                        {filtrosActivos > 0 && (
                            <button type="button" className="text-xs font-semibold text-azul-600 hover:underline"
                                onClick={() => { setTiposActivos(new Set()); setFormasActivas(new Set(Object.keys(FORMAS))); setFiltroModalidad("todas"); setVerSaldados(false); setVerCheques(false); setVerEmitidos(true) }}>
                                Quitar filtros
                            </button>
                        )}
                    </PopoverContent>
                </Popover>
                <div className="ml-auto">
                    <Button size="sm" className="h-8 gap-1" onClick={() => { resetForm(); setDialogOpen(true) }}><Plus className="h-4 w-4" /> Nuevo pago</Button>
                    {/* Formulario único de vencimientos (alta y edición) */}
                    <FormVencimientoDialog
                        open={dialogOpen}
                        onOpenChange={(o) => { setDialogOpen(o); if (!o) resetForm() }}
                        venc={editando}
                        onSaved={async () => { await load(); onDataChanged?.() }}
                        onPagadoConCheque={(v) => setChequeChoice(v as Vencimiento)}
                    />
                </div>
            </div>

            {/* Calendario + cinta */}
            <div className="grid gap-5 lg:grid-cols-[1fr_300px] items-start">
                <div className="space-y-6">
                    {loading ? (
                        <div className="rounded-xl border bg-white">
                            <CargaProgreso mensajes={MENSAJES.vencimientos} />
                        </div>
                    ) : vista === "semana" ? (
                        <section className="rounded-xl border bg-white p-3 shadow-sm sm:p-4">
                            <h2 className="mb-3 flex flex-wrap items-center gap-2 px-1 text-base font-bold">
                                <span className="mr-auto">
                                    Semana del {Number(diasSemana[0].slice(8))}/{Number(diasSemana[0].slice(5, 7))} al {Number(diasSemana[6].slice(8))}/{Number(diasSemana[6].slice(5, 7))}
                                </span>
                                <span className="font-mono text-xs font-medium text-muted-foreground">
                                    ▼ sale {formatCurrency(visibles.filter((v) => v.fecha_vencimiento >= diasSemana[0] && v.fecha_vencimiento <= diasSemana[6]).reduce((a, v) => a + aPagar(v), 0))}
                                    {(() => {
                                        const est = sumaEstimados(visibles.filter((v) => v.fecha_vencimiento >= diasSemana[0] && v.fecha_vencimiento <= diasSemana[6]))
                                        return est > 0 ? <span className="ml-2 font-sans font-normal" title="Mercadería pedida, todavía sin factura: no es deuda"> · Estimado de órdenes de compra: {formatCurrency(est)}</span> : null
                                    })()}
                                </span>
                                <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Semana anterior" onClick={() => url.set({ dia: sumarDias(semanaDe, -7) }, "replace")}><ChevronLeft className="h-4 w-4" /></Button>
                                <Button variant="outline" size="sm" className="h-8" onClick={() => url.set({ dia: null }, "replace")}>Hoy</Button>
                                <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Semana siguiente" onClick={() => url.set({ dia: sumarDias(semanaDe, 7) }, "replace")}><ChevronRight className="h-4 w-4" /></Button>
                            </h2>
                            <div className="mb-1 hidden grid-cols-7 gap-1 md:grid">
                                {DOW.map((d) => (
                                    <span key={d} className="pl-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{d}</span>
                                ))}
                            </div>
                            <div className="grid grid-cols-1 gap-1 md:grid-cols-7">
                                {diasSemana.map((k) => celdaDia(k))}
                            </div>
                            {lateral !== "atrasados" && visibles.some((v) => v.fecha_vencimiento < diasSemana[0]) && (
                                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                    Hay pagos pendientes de semanas anteriores: pasá a <button type="button" className="font-semibold underline" onClick={() => url.set({ cal: "mes" }, "replace", { cal: "semana" })}>Meses</button> para verlos.
                                </p>
                            )}
                        </section>
                    ) : meses.length === 0 ? (
                        <div className="rounded-xl border bg-white p-10 text-center text-sm text-muted-foreground">
                            No hay pagos pendientes con estos filtros.
                        </div>
                    ) : (
                        meses.map(({ y, m }) => {
                            const mtot = visibles
                                .filter((v) => v.fecha_vencimiento.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`))
                                .reduce((a, v) => a + aPagar(v), 0)
                            const mest = sumaEstimados(visibles.filter((v) => v.fecha_vencimiento.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`)))
                            const min = showCheques && verCheques
                                ? cheques
                                    .filter((c) => c.fecha_vencimiento.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`))
                                    .reduce((a, c) => a + Number(c.monto), 0)
                                : 0
                            const first = new Date(Date.UTC(y, m, 1))
                            const startIdx = (first.getUTCDay() + 6) % 7
                            const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()

                            const mesKey = `${y}-${String(m + 1).padStart(2, "0")}`
                            const plegado = mesesPlegados.has(mesKey)
                            return (
                                <section key={mesKey} className="rounded-xl border bg-white p-4 shadow-sm">
                                    <h2 className={`flex flex-wrap items-center gap-3 px-1 text-base font-bold ${plegado ? "mb-0" : "mb-3"}`}>
                                        <button
                                            onClick={() =>
                                                setMesesPlegados((prev) => {
                                                    const n = new Set(prev)
                                                    n.has(mesKey) ? n.delete(mesKey) : n.add(mesKey)
                                                    return n
                                                })
                                            }
                                            title={plegado ? "Desplegar mes" : "Plegar mes"}
                                            className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-slate-100"
                                        >
                                            {plegado
                                                ? <ChevronRight className="h-4 w-4 text-slate-400" />
                                                : <ChevronDown className="h-4 w-4 text-slate-400" />}
                                            {MES_NOMBRES[m]} {y}
                                        </button>
                                        {min > 0 && (
                                            <span className="text-xs font-semibold text-emerald-600">▲ entra {formatCurrency(min)}</span>
                                        )}
                                        <span className="ml-auto font-mono text-xs font-medium text-muted-foreground">
                                            ▼ sale {formatCurrency(mtot)}{mest > 0 ? ` · Estimado de órdenes de compra: ${formatCurrency(mest)}` : ""}
                                        </span>
                                    </h2>
                                    {!plegado && (<>
                                    <div className="mb-1 grid grid-cols-7 gap-1">
                                        {DOW.map((d) => (
                                            <span key={d} className="pl-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{d}</span>
                                        ))}
                                    </div>
                                    <div className="grid grid-cols-7 gap-1">
                                        {Array.from({ length: startIdx }).map((_, i) => (
                                            <div key={`e${i}`} className="min-h-[84px] rounded-md border border-dashed border-slate-100" />
                                        ))}
                                        {Array.from({ length: daysInMonth }).map((_, i) =>
                                            celdaDia(`${y}-${String(m + 1).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`)
                                        )}
                                    </div>
                                    </>)}
                                </section>
                            )
                        })
                    )}

                    {/* Saldados de meses anteriores (desplegables) */}
                    {verSaldados && saldadosAnteriores.length > 0 && (
                        <section className="rounded-xl border bg-white p-4 shadow-sm">
                            <h2 className="mb-2 px-1 text-base font-bold text-slate-600">Saldados de meses anteriores</h2>
                            <div className="space-y-1.5">
                                {saldadosAnteriores.map(({ mes, items, total }) => {
                                    const abierto = mesesSaldadosAbiertos.has(mes)
                                    const [y, m] = mes.split("-").map(Number)
                                    return (
                                        <div key={mes} className="rounded-lg border border-slate-200">
                                            <button
                                                onClick={() =>
                                                    setMesesSaldadosAbiertos((prev) => {
                                                        const n = new Set(prev)
                                                        n.has(mes) ? n.delete(mes) : n.add(mes)
                                                        return n
                                                    })
                                                }
                                                className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-slate-50"
                                            >
                                                <span className="flex items-center gap-2 font-semibold text-slate-700">
                                                    <span className={`transition-transform ${abierto ? "rotate-90" : ""}`}>▸</span>
                                                    {MES_NOMBRES[m - 1]} {y}
                                                    <span className="font-normal text-muted-foreground">({items.length} pagos)</span>
                                                </span>
                                                <span className="font-mono text-sm font-bold text-slate-600">{formatCurrency(total)}</span>
                                            </button>
                                            {abierto && (
                                                <div className="space-y-0.5 border-t border-slate-100 px-3 py-2">
                                                    {items.map((v) => (
                                                        <div key={v.id} className="group/sal flex items-baseline gap-2 rounded px-1 py-0.5 text-xs hover:bg-slate-50">
                                                            <span className="h-2 w-2 shrink-0 self-center rounded-full" style={{ background: FORMAS[formaDe(v)].color }} />
                                                            <span className="w-12 shrink-0 font-mono text-[11px] text-muted-foreground">{fmtCorta(v.fecha_vencimiento)}</span>
                                                            <span className="min-w-0 flex-1 truncate text-slate-600">{v.proveedores?.nombre || v.concepto}</span>
                                                            <span className="font-mono font-medium text-slate-600">{formatCurrency(Number(v.monto))}</span>
                                                            <button
                                                                onClick={() => volverAPendiente(v.id)}
                                                                title="Volver a pendiente"
                                                                className="hidden rounded px-1 text-slate-400 hover:bg-slate-600 hover:text-white group-hover/sal:block"
                                                            >
                                                                ↩
                                                            </button>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        </section>
                    )}
                </div>

                {/* Cinta de pagos (o atrasados, en FINANZAS) */}
                <div className="flex flex-col gap-3 lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto">
                    {lateral === "atrasados" && (() => {
                        const hoy = hoyISO()
                        const atrasados = visibles.filter((v) => v.fecha_vencimiento < hoy && !esEstimadoOC(v)).sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento))
                        const total = atrasados.reduce((a, v) => a + Number(v.monto), 0)
                        return (
                            <div className="order-2 rounded-2xl border border-neutro-200 bg-white shadow-sm">
                                <div className="flex items-baseline justify-between gap-2 border-b border-neutro-100 px-4 py-3">
                                    <h3 className="text-[15px] font-bold text-azul-900">Atrasados</h3>
                                    {atrasados.length > 0 && <span className="text-xs font-semibold text-error-600">{atrasados.length} · {formatCurrency(total)}</span>}
                                </div>
                                {atrasados.length === 0 ? (
                                    <p className="px-4 py-6 text-center text-sm text-neutro-500">No hay pagos atrasados.</p>
                                ) : (
                                    <ul className={`${seleccionados.length > 0 ? "max-h-[22vh]" : "max-h-[52vh]"} divide-y divide-neutro-100 overflow-auto`}>
                                        {atrasados.map((v) => (
                                            <li key={v.id}>
                                                <button type="button" onClick={() => abrirEdicion(v)} title="Editar, generar orden de pago o marcar pagado"
                                                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-neutro-50">
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-[13px] font-semibold text-neutro-800">{v.proveedores?.nombre || v.concepto}</span>
                                                        <span className="block text-xs text-error-600">venció {fmtCorta(v.fecha_vencimiento)}</span>
                                                    </span>
                                                    <span className="shrink-0 text-[13px] font-bold tabular-nums text-neutro-900">{formatCurrency(Number(v.monto))}</span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        )
                    })()}
                    {(lateral === "cinta" || seleccionados.length > 0) && (
                    <div className="order-1 rounded-xl border bg-amber-50/60 p-4 shadow-sm">
                        <h3 className="text-center text-[11px] font-bold uppercase tracking-[0.14em] text-amber-800/70">
                            Cinta de pagos
                        </h3>
                        <p className="mt-1 text-center font-mono text-[11px] text-muted-foreground">
                            {seleccionados.length} {seleccionados.length === 1 ? "pago seleccionado" : "pagos seleccionados"}
                        </p>
                        <hr className="my-2 border-dashed border-amber-200" />
                        {seleccionados.length === 0 ? (
                            <p className="py-4 text-center text-xs text-muted-foreground">
                                Tocá los pagos del calendario para sumarlos acá.
                            </p>
                        ) : (
                            <ul className="max-h-[32vh] space-y-1 overflow-auto">
                                {seleccionados
                                    .slice()
                                    .sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento))
                                    .map((v) => (
                                        <li
                                            key={v.id}
                                            onClick={() => toggleSel(v.id)}
                                            className="flex cursor-pointer items-baseline gap-2 rounded px-1 py-0.5 font-mono text-[11px] hover:bg-amber-100/70"
                                        >
                                            <span className="h-2 w-2 shrink-0 self-center rounded-full" style={{ background: FORMAS[formaDe(v)].color }} />
                                            <span className="min-w-0 flex-1 truncate">
                                                {v.proveedores?.nombre || v.concepto}
                                                <span className="block text-[9px] text-muted-foreground">{fmtCorta(v.fecha_vencimiento)}</span>
                                            </span>
                                            <span className="font-medium">{formatCurrency(Number(v.monto))}</span>
                                        </li>
                                    ))}
                            </ul>
                        )}
                        {Object.keys(breakdownSeleccion).length > 1 && (
                            <div className="mt-2 space-y-0.5">
                                {Object.entries(breakdownSeleccion).map(([k, tot]) => (
                                    <div key={k} className="flex justify-between font-mono text-[10.5px] text-slate-600">
                                        <span className="flex items-center gap-1.5">
                                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: FORMAS[k].color }} />
                                            {FORMAS[k].label}
                                        </span>
                                        <span>{formatCurrency(tot)}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                        <div className="mt-2 flex items-baseline justify-between border-y-2 border-slate-800 py-2">
                            <span className="text-[11px] font-bold uppercase tracking-wider">Total</span>
                            <span className="font-mono text-lg font-bold">{formatCurrency(totalSeleccion)}</span>
                        </div>
                        <div className="mt-3 flex gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                className="flex-1 text-xs"
                                onClick={() => setSeleccion(new Set(visibles.map((v) => v.id)))}
                            >
                                Sumar visibles
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                className="flex-1 text-xs"
                                onClick={() => setSeleccion(new Set())}
                            >
                                Limpiar
                            </Button>
                        </div>
                        {/* E-63: pagar de verdad (orden de pago con todo preseleccionado). Solo admin y si lo
                            elegido es de UN mismo proveedor y no es un estimado de orden de compra. */}
                        {/* VEP de ARCA: se manda a firmar en Credicoop; lo salda el débito del banco */}
                        {soyAdmin && seleccionados.length === 1 && seleccionados[0].referencia_tipo === "vep" && seleccionados[0].estado === "pendiente" && (
                            <Button size="sm" className="mt-2 w-full gap-1 text-xs" disabled={saving}
                                title="Manda el pago del VEP a Credicoop para firmar con el token. En la Caja del día queda Pendiente de firma."
                                onClick={() => pagarVep(seleccionados[0])}>
                                Pagar con Credicoop
                            </Button>
                        )}
                        {/* Varios proveedores elegidos: una orden de pago por proveedor */}
                        {soyAdmin && !urlPagar(seleccionados) && porProveedor(seleccionados).map(([prov, lista]) => (
                            <Button key={prov} size="sm" variant="outline" className="mt-1 w-full gap-1 truncate text-xs" disabled={saving}
                                onClick={() => { window.location.href = urlPagar(lista)! }}>
                                Pagar a {lista[0].proveedores?.nombre ?? "proveedor"} ({lista.length})
                            </Button>
                        ))}
                        {soyAdmin && urlPagar(seleccionados) && (
                            <Button size="sm" className="mt-2 w-full gap-1 text-xs" disabled={saving}
                                title="Abre la orden de pago con esto ya tildado: registra caja o banco, cuenta corriente y retención"
                                onClick={() => { window.location.href = urlPagar(seleccionados)! }}>
                                Pagar ({seleccionados.length})
                            </Button>
                        )}
                        {seleccionados.length > 0 && (
                            <Button
                                size="sm"
                                variant={soyAdmin && urlPagar(seleccionados) ? "outline" : "default"}
                                className={soyAdmin && urlPagar(seleccionados) ? "mt-1 w-full gap-1 text-xs" : "mt-2 w-full gap-1 bg-emerald-600 text-xs hover:bg-emerald-700"}
                                disabled={saving}
                                title="Solo lo marca pagado en el calendario: no registra caja, cuenta corriente ni retención"
                                onClick={() => marcarPagados(seleccionados.map((v) => v.id))}
                            >
                                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                                Marcar como pagados ({seleccionados.length})
                            </Button>
                        )}
                    </div>
                    )}
                </div>
            </div>

            {/* Pago con cheque: ¿terceros o propios? */}
            <Dialog open={!!chequeChoice} onOpenChange={(o) => { if (!o) setChequeChoice(null) }}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>¿Con qué cheques pagaste?</DialogTitle>
                    </DialogHeader>
                    {chequeChoice && (
                        <p className="text-sm text-muted-foreground">
                            {chequeChoice.proveedores?.nombre || chequeChoice.concepto} · <b className="font-mono">{formatCurrency(Number(chequeChoice.monto))}</b>
                        </p>
                    )}
                    <div className="grid grid-cols-1 gap-2">
                        <Button
                            variant="outline"
                            className="h-auto justify-start py-3 text-left"
                            onClick={() => setChequeChoice(null)}
                        >
                            <span>
                                <span className="block font-semibold">Cheques de terceros</span>
                                <span className="block text-xs font-normal text-muted-foreground">
                                    De la cartera — no hace falta cargar nada más.
                                </span>
                            </span>
                        </Button>
                        <Button
                            variant="outline"
                            className="h-auto justify-start py-3 text-left"
                            onClick={() => {
                                const v = chequeChoice!
                                setChequeChoice(null)
                                setPrefillEmitidos({
                                    proveedor: v.proveedores
                                        ? { id: v.proveedores.id, nombre: v.proveedores.nombre }
                                        : null,
                                    vencimiento_id: v.id,
                                    monto: Number(v.monto),
                                    fecha: v.fecha_validez || v.fecha_vencimiento,
                                })
                            }}
                        >
                            <span>
                                <span className="block font-semibold">Cheques propios</span>
                                <span className="block text-xs font-normal text-muted-foreground">
                                    Emitidos por vos — cargás número, banco y fecha de pago.
                                </span>
                            </span>
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>

            <ChequesEmitidosDialog
                open={!!prefillEmitidos}
                onOpenChange={(o) => { if (!o) setPrefillEmitidos(null) }}
                prefill={prefillEmitidos}
                onSaved={() => { load(); onDataChanged?.() }}
            />
            <AlertDialog open={!!avisoSinOP} onOpenChange={(o) => { if (!o) setAvisoSinOP(null) }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>¿Marcar como pagado sin orden de pago?</AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            <div className="space-y-2 text-sm">
                                <p>{avisoSinOP?.cantidad === 1 ? "Es un pago a proveedor." : `${avisoSinOP?.cantidad} son pagos a proveedores.`} Marcado así:</p>
                                <ul className="list-disc space-y-0.5 pl-5">
                                    <li>no descuenta de la caja ni del banco,</li>
                                    <li>no registra el pago en la cuenta corriente del proveedor,</li>
                                    <li>no calcula la retención de Ganancias.</li>
                                </ul>
                                <p>Queda marcado como <b>pagado sin OP</b>. Para hacerlo completo (caja o banco, cuenta corriente y retención), usá <b>Pagar con orden de pago</b>.</p>
                            </div>
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancelar</AlertDialogCancel>
                        {soyAdmin && avisoSinOP && (() => {
                            const url = urlPagar(vencimientos.filter((x) => avisoSinOP.ids.includes(x.id)))
                            return url ? <Button onClick={() => { window.location.href = url }}>Pagar con orden de pago</Button> : null
                        })()}
                        <AlertDialogAction onClick={() => { const a = avisoSinOP; setAvisoSinOP(null); if (a) confirmarPagados(a.ids, a.vencCheque) }}>Marcar pagado sin OP</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}
