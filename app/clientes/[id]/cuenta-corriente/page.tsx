"use client"
import { formatDateAR } from "@/lib/utils";

import { useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { FechaInput } from "@/components/finanzas/fecha-input";
import { disponibleDePago } from "@/lib/cuenta-corriente/pago-disponible";
import { PREFIJO_AJUSTE_APERTURA } from "@/lib/apertura/parsear-chr";
import { armarExtracto, etiquetaMovimiento, type MovimientoCC } from "@/lib/cuenta-corriente/extracto";
import { useUrlState } from "@/lib/hooks/use-url-state";
import { CargaProgreso, MENSAJES } from "@/components/ui/carga-progreso"
import { moneda, fecha as fechaAR, formatCuit } from "@/lib/formato"
import { exportarResumenExcel, exportarResumenPdf, type DatosResumen } from "@/lib/cuenta-corriente/exportar-resumen"
import { InputMonto } from "@/components/ui/input-monto"

const ArrowLeftIcon = () => (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
    </svg>
);

const FileTextIcon = () => (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
);

interface Comprobante {
    id: string;
    tipo_comprobante: string;
    numero_comprobante: string;
    fecha: string;
    pedido_id: string;
    numero_pedido: string;
    total_neto: number;
    total_iva: number;
    total_factura: number;
    saldo_pendiente: number;
    estado: string;
    anulado?: boolean;
}


interface PagoDetalle {
    tipo_pago: string;
    monto: number;
    numero_cheque?: string;
    banco?: string;
    referencia?: string;
}

interface Imputacion {
    id: string;
    comprobante_id: string;
    monto_imputado: number;
    tipo_comprobante: string;
    estado?: string | null;
}

interface Pago {
    id: string;
    fecha_pago: string;
    monto: number;
    forma_pago: string;
    estado: string;
    observaciones?: string;
    imputaciones: Imputacion[];
    detalles: PagoDetalle[];
}

interface Devolucion {
    id: string;
    numero_devolucion: string;
    created_at: string;
    monto_total: number;
    estado: string;
    observaciones?: string;
}

interface CuentaCorrienteData {
    cliente: {
        id: string;
        razon_social: string;
        nombre: string;
        cuit: string;
        direccion: string;
        telefono: string;
        saldo_total: number;
        saldo_proyectado?: number;
        pendiente_verificacion?: number;
        devoluciones_en_proceso?: number;
        deuda_vencida?: number | null;
        deuda_a_vencer?: number | null;
        proximo_vencimiento?: string | null;
        condicion_iva?: string | null;
    };
    comprobantes: Comprobante[];
    pagos: Pago[];
    devoluciones: Devolucion[];
    movimientos?: MovimientoCC[];
}


interface DocumentoUnificado {
    id: string;
    tipo: string; // "Factura A", "Devolución Pendiente", "Nota de Crédito", etc.
    numero: string;
    fecha: string;
    pedido: string;
    total: number;
    saldo: number;
    estado: string;
    es_devolucion: boolean;
    es_credito: boolean;
}

function CuentaCorrientePage({ params }: { params: Promise<{ id: string }> }) {
    const router = useRouter();
    const { toast } = useToast();
    const { id: clienteId } = use(params);
    const [data, setData] = useState<CuentaCorrienteData | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    // Vista: "saldos" (default — solo lo que tiene saldo) | "detallada" (desglose + filtro fechas)
    // Queda en la URL (?vista=detallada) para que "atrás" desde un PDF/pedido vuelva igual
    const [vistaUrl, setVistaUrl] = useUrlState("vista", "saldos");
    const vista: "saldos" | "detallada" = vistaUrl === "detallada" ? "detallada" : "saldos";
    const setVista = (v: "saldos" | "detallada") => setVistaUrl(v);
    // Pagos rechazados/anulados: ocultos por defecto (ruido); el toggle los
    // muestra, pero solo los del último año — después desaparecen de la ficha.
    const [verRechazados, setVerRechazados] = useState(false);
    const [fechaDesde, setFechaDesde] = useState("");
    const [fechaHasta, setFechaHasta] = useState("");

    // Modal states
    const [showAdjustmentModal, setShowAdjustmentModal] = useState(false);
    const [selectedDocumentos, setSelectedDocumentos] = useState<string[]>([]);
    const [exportandoPdf, setExportandoPdf] = useState(false);
    const [exportSoloSel, setExportSoloSel] = useState(false);


    // Adjustment form
    const [selectedComprobanteForAdjustment, setSelectedComprobanteForAdjustment] = useState<string>("");
    const [adjustmentMonto, setAdjustmentMonto] = useState<number | null>(null);
    const [adjustmentMotivo, setAdjustmentMotivo] = useState("");

    useEffect(() => {
        fetchData();
    }, [clienteId]);

    const fetchData = async () => {
        try {
            const response = await fetch(`/api/clientes/${clienteId}/cuenta-corriente`);
            if (!response.ok) throw new Error("Error al cargar cuenta corriente");
            const result = await response.json();
            setData(result);
        } catch (error) {
            console.error(error);
            toast({ variant: "destructive", title: "Error", description: "No se pudo cargar la cuenta corriente" });
        } finally {
            setIsLoading(false);
        }
    };

    const getDocumentosUnificados = (): DocumentoUnificado[] => {
        if (!data) return [];

        const documentos: DocumentoUnificado[] = [];

        // Add comprobantes (facturas, notas de crédito, etc.)
        const TIPOS_CREDITO = ["NC", "NCA", "NCB", "NCC", "REV"];
        data.comprobantes.forEach((comp) => {
            documentos.push({
                id: comp.id,
                tipo: comp.tipo_comprobante, // "FA", "NCA", "PRES", etc.
                numero: comp.numero_comprobante,
                fecha: comp.fecha,
                pedido: comp.numero_pedido || "-",
                total: comp.total_factura,
                saldo: comp.saldo_pendiente,
                estado: comp.anulado ? "anulado" : comp.estado,
                es_devolucion: false,
                es_credito: TIPOS_CREDITO.includes(comp.tipo_comprobante) ||
                    comp.tipo_comprobante.toLowerCase().includes("nota de crédito") ||
                    comp.tipo_comprobante.toLowerCase().includes("reversa"),
            });
        });

        // Ajustes de APERTURA (texto libre del sistema viejo: "CHEQUE RECH",
        // "10%", "SEGURO AUDI"…, #6/#7): están en el libro sin comprobante. Se
        // listan para que "Solo saldos" sume el Saldo Real (prueba de salida 26/10).
        (data.movimientos ?? [])
            .filter((m) => m.referencia_tipo === "ajuste_manual" && String(m.observaciones || "").startsWith(PREFIJO_AJUSTE_APERTURA))
            .forEach((m, i) => {
                const neto = Math.round((Number(m.debe || 0) - Number(m.haber || 0)) * 100) / 100;
                const texto = String(m.observaciones || "").replace(`${PREFIJO_AJUSTE_APERTURA} — `, "").replace(/\s*\(importe.*$/, "");
                documentos.push({
                    id: `ajuste-${m.id ?? i}`,
                    tipo: "AJUSTE",
                    numero: texto || m.numero_comprobante || "Ajuste",
                    fecha: m.fecha,
                    pedido: "-",
                    total: neto,
                    saldo: neto,
                    estado: neto > 0 ? "pendiente" : "a_favor",
                    es_devolucion: false,
                    es_credito: neto < 0,
                });
            });

        // Devoluciones EN PROCESO: estimativo informativo para facilitar la
        // cobranza — NO son crédito real (el crédito nace con la NC/REV, que ya
        // aparece como comprobante). saldo=0 para que ninguna suma las cuente.
        data.devoluciones.forEach((dev) => {
            documentos.push({
                id: dev.id,
                tipo: "Devolución en proceso",
                numero: dev.numero_devolucion,
                fecha: dev.created_at,
                pedido: "-",
                total: -Math.abs(dev.monto_total), // estimado a descontar
                saldo: 0,
                estado: dev.estado,
                es_devolucion: true,
                es_credito: true,
            });
        });

        // Add pagos as rows. Rechazados/anulados: no afectan saldos — ocultos
        // salvo toggle, y nunca los de más de un año.
        const haceUnAnio = Date.now() - 365 * 24 * 60 * 60 * 1000;
        data.pagos.filter((pago) => {
            const muerto = pago.estado === "rechazado" || pago.estado === "anulado";
            if (!muerto) return true;
            if (new Date(pago.fecha_pago).getTime() < haceUnAnio) return false;
            return verRechazados;
        }).forEach((pago) => {
            const metodoPago = pago.detalles.map(d => d.tipo_pago).join(" + ");

            // Plata a cuenta: lo del pago que no se aplicó a ningún comprobante
            // (entrega a cuenta o sobrante). Fórmula única compartida con la
            // Caja del Día: lib/cuenta-corriente/pago-disponible.ts.
            let disponible = 0;
            if (pago.estado === "confirmado") {
                const tipoDe = new Map(data.comprobantes.map((c) => [c.id, c.tipo_comprobante]));
                disponible = disponibleDePago(
                    pago.monto,
                    (pago.imputaciones || []).map((i) => ({
                        monto_imputado: i.monto_imputado,
                        estado: i.estado,
                        tipo_comprobante_destino: tipoDe.get(i.comprobante_id) ?? null,
                    })),
                );
            }

            documentos.push({
                id: pago.id,
                tipo: "PAGO",
                numero: metodoPago || "Pago",
                fecha: pago.fecha_pago,
                pedido: "-",
                total: -pago.monto, // Negativo porque es un pago (reduce deuda)
                // Saldo del pago = lo que todavía no se aplicó a ninguna factura
                // (queda a cuenta). Antes mostraba "−$0,00" aunque hubiera
                // $4.000.000 a cuenta (auditoría 21/10, WENG BIAO).
                saldo: disponible > 0.009 ? -disponible : 0,
                estado: pago.estado,
                es_devolucion: false,
                es_credito: true, // Los pagos son créditos (reducen deuda)
            });

            if (pago.estado === "confirmado") {
                if (disponible > 0.009) {
                    documentos.push({
                        id: `acuenta-${pago.id}`,
                        tipo: "A CUENTA",
                        numero: metodoPago || "Pago",
                        fecha: pago.fecha_pago,
                        pedido: "-",
                        total: -disponible,
                        saldo: -disponible,
                        estado: "a_cuenta",
                        es_devolucion: false,
                        es_credito: true,
                    });
                }
            }
        });

        // Sort by date descending
        documentos.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

        return documentos;
    };

    const handleToggleDocumento = (id: string) => {
        setSelectedDocumentos(prev =>
            prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
        );
    };


    const handleSubmitAdjustment = async () => {
        if (!selectedComprobanteForAdjustment || adjustmentMonto == null || !adjustmentMotivo) {
            toast({ variant: "destructive", title: "Error", description: "Completa todos los campos" });
            return;
        }

        try {
            const response = await fetch(`/api/clientes/${clienteId}/ajustes`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    comprobante_id: selectedComprobanteForAdjustment,
                    monto: adjustmentMonto,
                    motivo: adjustmentMotivo
                }),
            });

            if (!response.ok) throw new Error('Error al ajustar saldo');

            const result = await response.json();
            toast({ title: "Éxito", description: result.mensaje });
            setShowAdjustmentModal(false);
            setSelectedComprobanteForAdjustment("");
            setAdjustmentMonto(null);
            setAdjustmentMotivo("");
            fetchData();
        } catch (error) {
            toast({ variant: "destructive", title: "Error", description: "No se pudo ajustar el saldo" });
        }
    };

    const eliminarAjuste = async (movimientoId: string) => {
        if (!window.confirm("¿Eliminar este ajuste manual? El saldo del cliente se recalcula al instante.")) return;
        try {
            const res = await fetch(`/api/clientes/${clienteId}/ajustes`, {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ movimiento_id: movimientoId }),
            });
            const d = await res.json();
            if (!res.ok) throw new Error(d.error || "Error eliminando el ajuste");
            toast({ title: "Ajuste eliminado", description: "El saldo se recalculó." });
            fetchData();
        } catch (e: any) {
            toast({ variant: "destructive", title: "Error", description: e.message });
        }
    };

    const getEstadoBadge = (saldo: number, esDevolucion: boolean) => {
        if (esDevolucion) {
            return <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200">Pendiente ERP</Badge>;
        }
        if (saldo === 0) return <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">Pagado</Badge>;
        if (saldo > 0) return <Badge variant="outline" className="bg-yellow-50 text-yellow-700 border-yellow-200">Pendiente</Badge>;
        return <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">A favor</Badge>;
    };

    const getPagoBadge = (estado: string) => {
        if (estado === "pendiente" || estado === "pendiente_rendicion")
            return <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">Pendiente de verificación</Badge>;
        if (estado === "rechazado")
            return <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">Rechazado</Badge>;
        if (estado === "anulado")
            return <Badge variant="outline" className="bg-gray-100 text-gray-600 border-gray-200">Anulado</Badge>;
        return <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200">Confirmado</Badge>;
    };

    if (isLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <CargaProgreso mensajes={MENSAJES.cuentaCorriente} titulo="Cargando cuenta corriente" />
            </div>
        );
    }

    if (!data) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <p className="text-gray-500">No se pudo cargar la información</p>
            </div>
        );
    }

    const documentosUnificados = getDocumentosUnificados();
    // Total de la selección CON SIGNO: un crédito (NC/REV/a cuenta) RESTA.
    // El bug (15/10, caso SHI HONG): el saldo del crédito ya viene negativo y
    // el "-doc.saldo" lo daba vuelta → PRES 743.172,79 + REV −78.545,92
    // mostraba 821.718,71 en vez de 664.626,87. Math.abs + signo por es_credito
    // deja el cálculo correcto sin depender de cómo venga guardado el saldo.
    const totalSeleccionado = selectedDocumentos.reduce((sum, id) => {
        const doc = documentosUnificados.find(d => d.id === id);
        if (!doc) return sum;
        return sum + (doc.es_credito ? -Math.abs(doc.saldo) : Math.abs(doc.saldo));
    }, 0);

    // ── Extracto (libro mayor): cada fila que mueve el saldo, con acumulado ──
    // Es la fuente de verdad del Saldo Real: la última fila cierra exacto ahí.
    // Etiquetas: lib/cuenta-corriente/extracto.ts (las mismas que la app del vendedor)
    const etiquetaMov = (m: MovimientoCC) => etiquetaMovimiento(m);
    // Filtro por fecha (vista detallada). El saldo acumulado se calcula sobre
    // TODOS los movimientos (si no, arrancaría de cero en la fecha filtrada).
    const enRango = (fecha: string) => {
        const f = fecha?.slice(0, 10);
        if (fechaDesde && f < fechaDesde) return false;
        if (fechaHasta && f > fechaHasta) return false;
        return true;
    };
    // Saldo acumulado: lib/cuenta-corriente/extracto.ts (mismo cálculo que la app del vendedor)
    const extracto = armarExtracto(data.movimientos ?? [])
        .map((m, i) => ({ ...m, key: i }))
        .filter((m) => enRango(m.fecha));
    // Vista tipo resumen bancario (dueño 15/10): del más nuevo al más viejo.
    // El acumulado de cada fila es el saldo DESPUÉS de ese movimiento, así que
    // leído de arriba hacia abajo la primera fila es el presente.
    const extractoDesc = [...extracto].reverse();

    // Cobros en la calle (pendientes de verificación): son PROMESAS, no tocan
    // el libro hasta que la oficina confirma. Se muestran en gris en el
    // extracto (sin sumar) y como chip en cada comprobante que imputan.
    const cobrosEnCalle = (data.pagos ?? []).filter((p) => p.estado === "pendiente" || p.estado === "pendiente_rendicion");
    const enCallePorComprobante = new Map<string, number>();
    for (const p of cobrosEnCalle) {
        for (const i of p.imputaciones || []) {
            if (i.estado === "anulado") continue;
            enCallePorComprobante.set(i.comprobante_id, (enCallePorComprobante.get(i.comprobante_id) ?? 0) + Number(i.monto_imputado || 0));
        }
    }

    // Filas de la tabla según la vista: "saldos" = solo lo que tiene saldo
    // (deuda o a favor); "detallada" = todo, con filtro de fechas.
    const documentosVisibles = documentosUnificados.filter((doc) => {
        if (vista === "saldos") {
            // Comprobantes con saldo + plata a cuenta (con su fecha) + devoluciones
            // en proceso (estimativo visible aunque su saldo real sea 0)
            if (doc.es_devolucion) return doc.estado !== "anulado";
            return doc.tipo !== "PAGO" && doc.estado !== "anulado" && Math.abs(doc.saldo) > 0.009;
        }
        // En detallada los pagos completos ya se ven — las filas "A CUENTA" duplicarían
        return doc.tipo !== "A CUENTA" && doc.tipo !== "AJUSTE" && enRango(doc.fecha);
    });

    // Seleccionar todo: los mismos documentos que tienen checkbox en la fila
    const idsSeleccionables = documentosVisibles.filter((d) => d.tipo !== "A CUENTA" && d.tipo !== "AJUSTE").map((d) => d.id);
    const todosSeleccionados = idsSeleccionables.length > 0 && idsSeleccionables.every((id) => selectedDocumentos.includes(id));
    const toggleTodos = () => {
        setSelectedDocumentos((prev) =>
            todosSeleccionados
                ? prev.filter((id) => !idsSeleccionables.includes(id))
                : [...new Set([...prev, ...idsSeleccionables])]
        );
    };

    // Datos para exportar (Excel/PDF): exactamente lo que la vista activa muestra
    const datosExport = (soloSeleccion = false): DatosResumen => ({
        cliente: { nombre: data.cliente.razon_social || data.cliente.nombre, cuit: data.cliente.cuit },
        vista,
        soloSeleccion,
        totalSeleccion: totalSeleccionado,
        saldos: (soloSeleccion ? documentosVisibles.filter((d) => selectedDocumentos.includes(d.id)) : documentosVisibles).map((f) => ({
            tipo: f.tipo, numero: f.numero, fecha: f.fecha, pedido: f.pedido,
            total: Number(f.total) || 0, saldo: Number(f.saldo) || 0,
            estado: f.estado, es_credito: f.es_credito,
        })),
        extracto: extractoDesc.map((m) => ({
            fecha: m.fecha,
            movimiento: `${etiquetaMov(m)}${m.numero_comprobante ? ` ${m.numero_comprobante}` : ""}`,
            detalle: m.observaciones || "",
            debe: Number(m.debe) || 0,
            haber: Number(m.haber) || 0,
            saldo_acumulado: m.saldo_acumulado,
        })),
        saldoFinal: data.cliente.saldo_total,
        rango: vista === "detallada" ? { desde: fechaDesde || undefined, hasta: fechaHasta || undefined } : undefined,
    });

    return (
        <div className="min-h-screen bg-gray-50">
            <header className="bg-white border-b sticky top-0 z-10 px-6 py-4">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                        <Button variant="ghost" size="icon" onClick={() => router.back()}>
                            <ArrowLeftIcon />
                        </Button>
                        <div>
                            <h1 className="text-2xl font-bold">{data.cliente.razon_social || data.cliente.nombre}</h1>
                            <p className="text-sm text-gray-500">CUIT: {formatCuit(data.cliente.cuit)}</p>
                        </div>
                    </div>
                    <div className="text-right">
                        <p className="text-sm text-gray-500">Saldo Real</p>
                        <p className={`text-3xl font-bold ${data.cliente.saldo_total > 0 ? 'text-red-600' : 'text-green-600'}`}>
                            {moneda(data.cliente.saldo_total)}
                        </p>
                        {data.cliente.saldo_total > 0.009 && data.cliente.deuda_vencida != null && (
                            <p className="text-xs text-gray-600 mt-1">
                                Vencida <b className={(data.cliente.deuda_vencida ?? 0) > 0.009 ? "text-red-600" : ""}>{moneda(data.cliente.deuda_vencida ?? 0)}</b>
                                {' · '}A vencer <b>{moneda(data.cliente.deuda_a_vencer ?? 0)}</b>
                                {data.cliente.proximo_vencimiento && <> · próximo {fechaAR(data.cliente.proximo_vencimiento)}</>}
                            </p>
                        )}
                        {data.cliente.saldo_proyectado != null && Math.abs(data.cliente.saldo_proyectado - data.cliente.saldo_total) > 0.009 && (
                            <p className="text-xs text-amber-600 mt-1">
                                {(data.cliente.pendiente_verificacion ?? 0) > 0 && <>Cobros sin verificar: {moneda(data.cliente.pendiente_verificacion ?? 0)}{' · '}</>}
                                {/* El resto de la diferencia es el 10 % contado (y ajustes) que se aplica al confirmar los cobros */}
                                {(() => {
                                    const otros = Math.round((data.cliente.saldo_total - (data.cliente.saldo_proyectado ?? 0) - (data.cliente.pendiente_verificacion ?? 0) - (data.cliente.devoluciones_en_proceso ?? 0)) * 100) / 100;
                                    return Math.abs(otros) > 0.01 ? <>10 % contado al confirmar: {moneda(otros)}{' · '}</> : null;
                                })()}
                                {(data.cliente.devoluciones_en_proceso ?? 0) > 0 && <>Devoluciones en proceso: {moneda(data.cliente.devoluciones_en_proceso ?? 0)}{' · '}</>}
                                Proyectado: {moneda(data.cliente.saldo_proyectado)}
                            </p>
                        )}
                    </div>
                </div>
            </header>

            <main className="container mx-auto px-6 py-8 space-y-6">
                {/* Quick Actions + selector de vista */}
                <div className="flex flex-wrap items-center gap-3">
                    <Link href={`/pagos-clientes?cliente_id=${clienteId}`}>
                        <Button>
                            Registrar Pago
                        </Button>
                    </Link>
                    <Button variant="outline" onClick={() => setShowAdjustmentModal(true)}>
                        Ajustar Saldo
                    </Button>
                    <div className="ml-auto inline-flex rounded-lg bg-gray-200 p-0.5">
                        {([["saldos", "Solo saldos"], ["detallada", "Cuenta detallada"]] as const).map(([key, label]) => (
                            <button
                                key={key}
                                onClick={() => setVista(key)}
                                className={`rounded-md px-4 py-1.5 text-sm font-semibold transition ${
                                    vista === key ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 hover:text-gray-900"
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    {vista === "detallada" && (
                        <div className="flex items-center gap-2 text-sm text-gray-500">
                            Desde
                            <FechaInput value={fechaDesde} onChange={setFechaDesde} containerClassName="w-[125px]" />
                            hasta
                            <FechaInput value={fechaHasta} onChange={setFechaHasta} containerClassName="w-[125px]" />
                            {(fechaDesde || fechaHasta) && (
                                <button
                                    onClick={() => { setFechaDesde(""); setFechaHasta(""); }}
                                    className="text-xs font-semibold text-blue-600 hover:underline"
                                >
                                    Limpiar
                                </button>
                            )}
                        </div>
                    )}
                    {vista === "detallada" && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-500">
                            <input
                                type="checkbox"
                                checked={verRechazados}
                                onChange={(e) => setVerRechazados(e.target.checked)}
                                className="h-3.5 w-3.5"
                            />
                            Ver rechazados/anulados
                            <span className="text-xs text-gray-400">(último año)</span>
                        </label>
                    )}
                </div>

                {/* ── Extracto: el libro mayor que justifica el Saldo Real ── */}
                {vista === "detallada" && (
                <Card>
                    <CardHeader>
                        <CardTitle>Extracto de cuenta</CardTitle>
                        <CardDescription>
                            Todos los movimientos que componen el saldo — facturas, pagos, notas de crédito y ajustes — con el saldo acumulado, del más nuevo al más viejo. La primera fila cierra en el Saldo Real.
                        </CardDescription>
                    </CardHeader>
                    <CardContent>
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Fecha</TableHead>
                                        <TableHead>Movimiento</TableHead>
                                        <TableHead>Detalle</TableHead>
                                        <TableHead className="text-right">Debe (+)</TableHead>
                                        <TableHead className="text-right">Haber (−)</TableHead>
                                        <TableHead className="text-right">Saldo</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {extracto.length > 0 && (
                                        <TableRow className="bg-gray-50 border-t-2">
                                            <TableCell colSpan={5} className="font-bold">Saldo actual</TableCell>
                                            <TableCell className={`text-right font-bold text-base tabular-nums ${data.cliente.saldo_total > 0 ? "text-red-600" : "text-green-600"}`}>
                                                {moneda(data.cliente.saldo_total)}
                                            </TableCell>
                                        </TableRow>
                                    )}
                                    {/* Cobros en la calle: promesas sin verificar — en gris, no suman */}
                                    {cobrosEnCalle.map((p) => (
                                        <TableRow key={`calle-${p.id}`} className="bg-slate-50/70 text-gray-400 italic">
                                            <TableCell className="whitespace-nowrap">{formatDateAR(p.fecha_pago)}</TableCell>
                                            <TableCell className="whitespace-nowrap">Cobro en calle — sin verificar</TableCell>
                                            <TableCell className="max-w-[340px] truncate" title={p.observaciones || ""}>
                                                {p.estado === "pendiente_rendicion" ? "pendiente de rendición" : "pendiente de confirmación"}
                                                {(p.observaciones || "").includes("[10% CONTADO]") ? " · con 10% contado" : ""}
                                            </TableCell>
                                            <TableCell />
                                            <TableCell className="text-right tabular-nums">(−{moneda(Number(p.monto))})</TableCell>
                                            <TableCell />
                                        </TableRow>
                                    ))}
                                    {/* El 10 % contado (y ajustes) que nacen al confirmar: es lo que falta
                                        para que las filas sumen el proyectado (antes no figuraba: URQUIZA
                                        −$172.458,74 invisible, auditoría 21/10). */}
                                    {(() => {
                                        if (data.cliente.saldo_proyectado == null) return null;
                                        const otros = Math.round((data.cliente.saldo_total - data.cliente.saldo_proyectado
                                            - cobrosEnCalle.reduce((s, p) => s + Number(p.monto || 0), 0)
                                            - (data.cliente.devoluciones_en_proceso ?? 0)) * 100) / 100;
                                        if (Math.abs(otros) < 0.01) return null;
                                        return (
                                            <TableRow className="bg-slate-50/70 text-gray-400 italic">
                                                <TableCell />
                                                <TableCell className="whitespace-nowrap">10 % contado al confirmar</TableCell>
                                                <TableCell>nota de crédito que nace cuando la oficina confirma el cobro (y ajustes de centavos)</TableCell>
                                                <TableCell />
                                                <TableCell className="text-right tabular-nums">({otros > 0 ? "−" : "+"}{moneda(Math.abs(otros))})</TableCell>
                                                <TableCell />
                                            </TableRow>
                                        );
                                    })()}
                                    {(data.cliente.devoluciones_en_proceso ?? 0) > 0 && (
                                        <TableRow className="bg-slate-50/70 text-gray-400 italic">
                                            <TableCell />
                                            <TableCell className="whitespace-nowrap">Devoluciones en proceso</TableCell>
                                            <TableCell>cargadas, sin nota de crédito todavía</TableCell>
                                            <TableCell />
                                            <TableCell className="text-right tabular-nums">(−{moneda(data.cliente.devoluciones_en_proceso ?? 0)})</TableCell>
                                            <TableCell />
                                        </TableRow>
                                    )}
                                    {(cobrosEnCalle.length > 0 || (data.cliente.devoluciones_en_proceso ?? 0) > 0) && data.cliente.saldo_proyectado != null && (
                                        <TableRow className="bg-slate-100">
                                            <TableCell colSpan={5} className="font-semibold text-gray-600">
                                                Saldo proyectado (si se confirma todo lo pendiente: cobros en calle con su 10%, créditos y ajustes, y devoluciones en proceso)
                                            </TableCell>
                                            <TableCell className={`text-right font-bold tabular-nums ${data.cliente.saldo_proyectado > 0 ? "text-red-500" : "text-green-600"}`}>
                                                {moneda(data.cliente.saldo_proyectado)}
                                            </TableCell>
                                        </TableRow>
                                    )}
                                    {extracto.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={6} className="text-center text-gray-500 py-8">
                                                Sin movimientos registrados
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        extractoDesc.map((m) => (
                                            <TableRow key={m.key} className={m.tipo_movimiento?.includes("ajuste") || m.tipo_movimiento === "debito" || m.tipo_movimiento === "credito" ? "bg-amber-50/50" : ""}>
                                                <TableCell className="whitespace-nowrap">{formatDateAR(m.fecha)}</TableCell>
                                                <TableCell className="font-medium whitespace-nowrap">
                                                    {etiquetaMov(m)}
                                                    {m.numero_comprobante ? (
                                                        m.referencia_tipo === "comprobante_venta" && m.referencia_id ? (
                                                            <button
                                                                onClick={() => window.open(`/api/comprobantes-venta/${m.referencia_id}/pdf`, '_blank')}
                                                                className="ml-1 text-blue-600 hover:underline"
                                                                title="Abrir PDF del comprobante"
                                                            >
                                                                {m.numero_comprobante}
                                                            </button>
                                                        ) : (
                                                            ` ${m.numero_comprobante}`
                                                        )
                                                    ) : ""}
                                                </TableCell>
                                                <TableCell className="max-w-[340px] truncate text-gray-500" title={m.observaciones || ""}>
                                                    {m.observaciones || "—"}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums">
                                                    {Number(m.debe) > 0 ? moneda(Number(m.debe)) : ""}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-green-700">
                                                    {Number(m.haber) > 0 ? `−${moneda(Number(m.haber))}` : ""}
                                                </TableCell>
                                                <TableCell className={`text-right font-bold tabular-nums ${m.saldo_acumulado > 0 ? "text-red-600" : "text-green-600"}`}>
                                                    {moneda(m.saldo_acumulado)}
                                                    {m.tipo_movimiento === "ajuste" && m.referencia_tipo === "ajuste_manual" && m.id && (
                                                        <button
                                                            onClick={() => eliminarAjuste(m.id!)}
                                                            title="Eliminar este ajuste manual"
                                                            className="ml-2 align-middle text-gray-300 hover:text-red-600"
                                                        >
                                                            🗑
                                                        </button>
                                                    )}
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                    </TableBody>
                            </Table>
                        </div>
                    </CardContent>
                </Card>
                )}

                {/* Unified Documents Table */}
                <Card>
                    <CardHeader>
                        <div className="flex items-start justify-between gap-4">
                            <div>
                                <CardTitle>{vista === "saldos" ? "Saldos pendientes" : "Comprobantes"}</CardTitle>
                                <CardDescription>
                                    {vista === "saldos"
                                        ? "Solo lo que tiene saldo: deuda del cliente o crédito a favor. Para el desglose completo, pasá a Cuenta detallada."
                                        : "Estado de cada comprobante (saldos de imputación) — para seleccionar y pagar"}
                                </CardDescription>
                            </div>
                            {/* Export del resumen: todo lo visible, o solo lo tildado */}
                            <div className="flex shrink-0 items-center gap-2">
                                {selectedDocumentos.length > 0 && (
                                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                                        <Checkbox checked={exportSoloSel} onCheckedChange={(v) => setExportSoloSel(!!v)} />
                                        Solo seleccionados ({selectedDocumentos.length})
                                    </label>
                                )}
                                <Button variant="outline" size="sm" onClick={() => exportarResumenExcel(datosExport(exportSoloSel && selectedDocumentos.length > 0))}>
                                    ⬇ Excel
                                </Button>
                                <Button variant="outline" size="sm" disabled={exportandoPdf} onClick={async () => {
                                    setExportandoPdf(true)
                                    try { await exportarResumenPdf(datosExport(exportSoloSel && selectedDocumentos.length > 0)) }
                                    catch (e: any) { toast({ variant: "destructive", title: "Error exportando PDF", description: e.message }) }
                                    finally { setExportandoPdf(false) }
                                }}>
                                    {exportandoPdf ? "Generando…" : "⬇ PDF"}
                                </Button>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent>
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-12">
                                            <Checkbox
                                                checked={todosSeleccionados ? true : selectedDocumentos.length > 0 && idsSeleccionables.some((id) => selectedDocumentos.includes(id)) ? "indeterminate" : false}
                                                onCheckedChange={toggleTodos}
                                                title="Seleccionar todo"
                                            />
                                        </TableHead>
                                        <TableHead>Tipo</TableHead>
                                        <TableHead>Número</TableHead>
                                        <TableHead>Fecha</TableHead>
                                        <TableHead>Pedido</TableHead>
                                        <TableHead className="text-right">Total</TableHead>
                                        <TableHead className="text-right">Saldo</TableHead>
                                        <TableHead>Estado</TableHead>
                                        <TableHead></TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {documentosVisibles.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={9} className="text-center text-gray-500 py-8">
                                                {vista === "saldos" ? "Sin saldos pendientes — la cuenta está al día 🎉" : "No hay comprobantes registrados"}
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        documentosVisibles.map((doc) => (
                                            <TableRow key={doc.id} className={`hover:bg-gray-50 ${doc.estado === "anulado" && doc.tipo !== "PAGO" ? "opacity-50 line-through" : ""}`}>
                                                <TableCell>
                                                    {doc.tipo !== "A CUENTA" && doc.tipo !== "AJUSTE" && (
                                                        <Checkbox
                                                            checked={selectedDocumentos.includes(doc.id)}
                                                            onCheckedChange={() => handleToggleDocumento(doc.id)}
                                                        />
                                                    )}
                                                </TableCell>
                                                <TableCell className="font-medium">{doc.tipo}</TableCell>
                                                <TableCell>
                                                    {!doc.es_devolucion && doc.tipo !== "PAGO" && doc.tipo !== "A CUENTA" && doc.tipo !== "AJUSTE" ? (
                                                        <button
                                                            onClick={() => window.open(`/api/comprobantes-venta/${doc.id}/pdf`, '_blank')}
                                                            className="text-blue-600 hover:underline"
                                                            title="Abrir PDF del comprobante"
                                                        >
                                                            {doc.numero}
                                                        </button>
                                                    ) : (
                                                        doc.numero
                                                    )}
                                                </TableCell>
                                                <TableCell>{formatDateAR(doc.fecha)}</TableCell>
                                                <TableCell>
                                                    {doc.pedido !== "-" ? (
                                                        <Link href={`/clientes-pedidos?pedido=${encodeURIComponent(doc.pedido)}`} className="text-blue-600 hover:underline">
                                                            {doc.pedido}
                                                        </Link>
                                                    ) : (
                                                        <span className="text-gray-400">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right font-medium">
                                                    {moneda(doc.total)}
                                                </TableCell>
                                                <TableCell className={`text-right font-bold ${doc.es_credito ? 'text-green-600' : ''}`}>
                                                    {doc.tipo === "PAGO" && Math.abs(doc.saldo) < 0.01 ? (
                                                        <span className="font-normal text-gray-400" title="Todo el pago está aplicado a facturas">aplicado</span>
                                                    ) : (
                                                        <>{doc.es_credito ? '-' : ''}{moneda(Math.abs(doc.saldo))}</>
                                                    )}
                                                    {doc.tipo === "PAGO" && Math.abs(doc.saldo) >= 0.01 && (
                                                        <span className="ml-1 text-[10px] font-semibold text-blue-700">a cuenta</span>
                                                    )}
                                                    {(enCallePorComprobante.get(doc.id) ?? 0) > 0.005 && (
                                                        <span className="ml-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 align-middle" title="Cobrado por el vendedor/chofer, pendiente de verificación en oficina">
                                                            en calle {moneda(enCallePorComprobante.get(doc.id)!)}
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    {doc.tipo === "PAGO"
                                                        ? getPagoBadge((doc as any).estado)
                                                        : doc.tipo === "A CUENTA"
                                                            ? <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">A cuenta</Badge>
                                                            : doc.estado === "anulado"
                                                                ? <Badge variant="outline" className="bg-gray-100 text-gray-500 border-gray-200">Anulado</Badge>
                                                                : getEstadoBadge(doc.saldo, doc.es_devolucion)}
                                                </TableCell>
                                                <TableCell>
                                                    {!doc.es_devolucion && doc.tipo !== "PAGO" && doc.tipo !== "A CUENTA" && doc.tipo !== "AJUSTE" && (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={() => window.open(`/api/comprobantes-venta/${doc.id}/pdf`, '_blank')}
                                                        >
                                                            <FileTextIcon />
                                                        </Button>
                                                    )}
                                                    {doc.tipo === "PAGO" && (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            title="Ver recibo"
                                                            onClick={() => window.open(`/api/pagos-clientes/${doc.id}/recibo`, '_blank')}
                                                        >
                                                            <ExternalLink className="h-4 w-4" />
                                                        </Button>
                                                    )}
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                        {selectedDocumentos.length > 0 && (
                            <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
                                <p className="font-medium">
                                    {selectedDocumentos.length} documento(s) seleccionado(s) - Total: {moneda(totalSeleccionado)}
                                </p>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </main>


            {/* Adjustment Modal */}
            <Dialog open={showAdjustmentModal} onOpenChange={setShowAdjustmentModal}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Ajustar Saldo</DialogTitle>
                        <DialogDescription>
                            Realizar un ajuste manual en el saldo de un comprobante
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        <div>
                            <Label>Comprobante</Label>
                            <Select value={selectedComprobanteForAdjustment} onValueChange={setSelectedComprobanteForAdjustment}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Selecciona un comprobante" />
                                </SelectTrigger>
                                <SelectContent>
                                    {data.comprobantes.map((comp) => (
                                        <SelectItem key={comp.id} value={comp.id}>
                                            {comp.tipo_comprobante} {comp.numero_comprobante} - Saldo: {moneda(comp.saldo_pendiente)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div>
                            <Label>Monto de Ajuste</Label>
                            <InputMonto
                                placeholder="Positivo suma, negativo resta"
                                value={adjustmentMonto}
                                onChange={setAdjustmentMonto}
                            />
                        </div>
                        <div>
                            <Label>Motivo</Label>
                            <Textarea
                                placeholder="Explica el motivo del ajuste"
                                value={adjustmentMotivo}
                                onChange={(e) => setAdjustmentMotivo(e.target.value)}
                            />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setShowAdjustmentModal(false)}>Cancelar</Button>
                        <Button onClick={handleSubmitAdjustment}>Aplicar Ajuste</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

export default CuentaCorrientePage;
