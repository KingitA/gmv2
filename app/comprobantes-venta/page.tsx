"use client"

import { useState, useEffect } from "react"
import { useRouter } from "next/navigation"
import { createClient } from "@/lib/supabase/client"
import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { formatDateAR } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { Card, CardContent } from "@/components/ui/card"
import { Search, FileText, Loader2, CheckCircle2, Plus, AlertTriangle, ExternalLink, Ban, Truck } from "lucide-react"
import { EntitySearchSelect } from "@/components/search/EntitySearchSelect"
import { localMatch } from "@/lib/search/local-match"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { useRealtime } from "@/lib/hooks/use-realtime"
import { CargaProgreso, MENSAJES } from "@/components/ui/carga-progreso"
import { InputMonto } from "@/components/ui/input-monto"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { formatCuit, moneda } from "@/lib/formato"
import { esNotaContado, vistaEstadoPago } from "@/lib/comprobantes/estado-pago-vista"

const TIPO_INVERSO_LABEL: Record<string, string> = {
  FA: 'Nota de Crédito A', FB: 'Nota de Crédito B',
  NCA: 'Nota de Débito A', NCB: 'Nota de Débito B',
  NDA: 'Nota de Crédito A', NDB: 'Nota de Crédito B',
  PRES: 'Reversa', REV: 'Presupuesto',
}

type Comprobante = {
  id: string
  tipo_comprobante: string
  numero_comprobante: string
  fecha: string
  cliente_id: string
  pedido_id: string | null
  total_factura: number
  saldo_pendiente: number
  estado_pago: string
  observaciones?: string | null
  anulado_en: string | null
  pdf_url: string | null
  clientes?: {
    nombre_razon_social: string
    cuit: string
  }
  pedidos?: {
    numero_pedido: string
  }
}

type RemitoRow = {
  id: string
  tipo_remito: string
  numero_remito: string
  comprobante_id: string
  estado: string
  estado_pdf: string
}

type Pedido = {
  id: string
  numero_pedido: string
  fecha: string
  estado: string
  total: number
  clientes?: {
    nombre_razon_social: string
    cuit: string
    condicion_iva: string
  }
}

const TIPOS_COMPROBANTE_LABELS: Record<string, string> = {
  FA: "Factura A",
  FB: "Factura B",
  FC: "Factura C",
  NCA: "Nota de Crédito A",
  NCB: "Nota de Crédito B",
  NCC: "Nota de Crédito C",
  NDA: "Nota de Débito A",
  NDB: "Nota de Débito B",
  NDC: "Nota de Débito C",
  PRES: "Presupuesto",
  REM: "Remito",
  REV: "Reversa",
}

const ESTADOS_PAGO: Record<string, { label: string; color: string }> = {
  pendiente: { label: "Pendiente", color: "bg-yellow-500" },
  parcial: { label: "Parcial", color: "bg-blue-500" },
  pagado: { label: "Pagado", color: "bg-green-500" },
  aplicada: { label: "Aplicada", color: "bg-slate-500" },
}

export default function ComprobantesVentaPage() {
  const [comprobantes, setComprobantes] = useState<Comprobante[]>([])
  // P2-23: imputaciones de las notas del 10 % contado (para no mostrar el 10 % como pago)
  const [contado, setContado] = useState<{ porDebito: Record<string, number>; aplicadaA: Record<string, string[]> }>({ porDebito: {}, aplicadaA: {} })
  const [pedidosSinFacturar, setPedidosSinFacturar] = useState<Pedido[]>([])
  const [busqueda, setBusqueda] = useState("")
  const [filtroTipo, setFiltroTipo] = useState<string>("todos")
  const [filtroEstado, setFiltroEstado] = useState<string>("todos")
  const [cargando, setCargando] = useState(true)
  const [generandoComprobante, setGenerandoComprobante] = useState<string | null>(null)
  const [descargandoPDF, setDescargandoPDF] = useState<string | null>(null)
  const [modalPedidosAbierto, setModalPedidosAbierto] = useState(false)
  const [anulando, setAnulando] = useState<string | null>(null)
  const [remitosPorComprobante, setRemitosPorComprobante] = useState<Record<string, RemitoRow>>({})
  const [confirmAnular, setConfirmAnular] = useState<Comprobante | null>(null)
  const [errorCorrecion, setErrorCorrecion] = useState<{
    mensaje: string
    clienteId: string
    clienteNombre: string
    pedidoId: string
  } | null>(null)

  // ── Nueva Nota de Débito ──
  const [modalNDAbierto, setModalNDAbierto] = useState(false)
  const [emitiendoND, setEmitiendoND] = useState(false)
  const [ndModo, setNdModo] = useState<"factura" | "periodo">("factura")
  const [ndFacturaId, setNdFacturaId] = useState("")
  const [ndClienteId, setNdClienteId] = useState("")
  const [ndConcepto, setNdConcepto] = useState("")
  const [ndMonto, setNdMonto] = useState<number | null>(null)
  const [ndDesde, setNdDesde] = useState("")
  const [ndHasta, setNdHasta] = useState("")
  const [ndClientes, setNdClientes] = useState<{ id: string; nombre: string }[]>([])

  const facturasParaND = comprobantes.filter(
    c => ["FA", "FB"].includes(c.tipo_comprobante) && !c.anulado_en
  )

  const abrirModalND = async () => {
    setModalNDAbierto(true)
    if (ndClientes.length === 0) {
      const { data } = await supabase
        .from("clientes")
        .select("id, nombre_razon_social")
        .not("cuit", "is", null)
        .order("nombre_razon_social")
      setNdClientes((data ?? []).map((c: any) => ({ id: c.id, nombre: c.nombre_razon_social })))
    }
  }

  const emitirND = async () => {
    const monto = ndMonto ?? NaN
    if (!ndConcepto.trim() || isNaN(monto) || monto <= 0) {
      alert("Completá el concepto y un monto neto válido")
      return
    }

    let cliente_id = ndClienteId
    let asociados: { tipo: string; numero: string }[] | undefined
    let periodo: { desde: string; hasta: string } | undefined

    if (ndModo === "factura") {
      const fac = facturasParaND.find(f => f.id === ndFacturaId)
      if (!fac) { alert("Seleccioná la factura que esta ND ajusta"); return }
      cliente_id = fac.cliente_id
      asociados = [{ tipo: fac.tipo_comprobante, numero: fac.numero_comprobante }]
    } else {
      if (!ndClienteId) { alert("Seleccioná el cliente"); return }
      if (!ndDesde || !ndHasta) { alert("Completá el período asociado (desde/hasta)"); return }
      periodo = { desde: ndDesde, hasta: ndHasta }
    }

    setEmitiendoND(true)
    try {
      const res = await fetch("/api/comprobantes-venta/generar-nd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cliente_id,
          tipo_comprobante: "auto",
          concepto: ndConcepto.trim(),
          items: [{ descripcion: ndConcepto.trim(), cantidad: 1, precio_unitario_neto: monto }],
          asociados,
          periodo,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      alert(`${data.comprobante.tipo} ${data.comprobante.numero} emitida por ${moneda(Number(data.comprobante.total))} — CAE ${data.comprobante.cae}`)
      setModalNDAbierto(false)
      setNdConcepto(""); setNdMonto(null); setNdFacturaId(""); setNdDesde(""); setNdHasta("")
      cargarComprobantes()
    } catch (e: any) {
      alert(e.message || "Error emitiendo la Nota de Débito")
    } finally {
      setEmitiendoND(false)
    }
  }

  const router = useRouter()
  const supabase = createClient()

  useEffect(() => {
    cargarComprobantes()
  }, [])

  // En vivo: comprobantes emitidos/anulados o cobrados desde otra PC
  useRealtime(["comprobantes_venta"], () => cargarComprobantes(), { esperaMs: 1500 })

  const anularComprobante = async (comp: Comprobante) => {
    setAnulando(comp.id)
    try {
      const res = await fetch(`/api/comprobantes-venta/${comp.id}/anular`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Error anulando comprobante')
      setConfirmAnular(null)
      alert(
        (data.inverso
          ? `Anulación generada correctamente.\n` +
            `${data.inverso.tipo_comprobante} ${data.inverso.numero}` +
            (data.inverso.cae ? `\nCAE: ${data.inverso.cae}` : '')
          : 'Comprobante anulado (las devoluciones ya lo cancelaban entero: no se emitió nada).') +
        (data.devoluciones?.length ? `\n\n${data.devoluciones.join('\n')}` : '')
      )
      await cargarComprobantes()
    } catch (e: any) {
      alert(e.message || 'Error al anular')
    } finally {
      setAnulando(null)
    }
  }

  const cargarComprobantes = async () => {
    try {
      setCargando(true)
      // Paginado interno: comprobantes_venta crece sin límite → sin esto se cortaría en 1000.
      const data = await fetchAllRows(() => supabase
        .from("comprobantes_venta")
        .select(
          `
          *,
          clientes (nombre_razon_social, cuit),
          pedidos (numero_pedido)
        `,
        )
        .order("fecha", { ascending: false })
        .order("numero_comprobante", { ascending: false }), "id")
      setComprobantes(data || [])
      cargarContado(data || []).catch(() => {})

      // Remitos indexados por comprobante (solo activos: los anulados no se ofrecen)
      const { data: remitosData } = await supabase
        .from("remitos")
        .select("id, tipo_remito, numero_remito, comprobante_id, estado, estado_pdf")
        .eq("estado", "activo")
      const porComprobante: Record<string, RemitoRow> = {}
      for (const r of (remitosData ?? []) as RemitoRow[]) porComprobante[r.comprobante_id] = r
      setRemitosPorComprobante(porComprobante)
    } catch (error) {
      console.error("[v0] Error cargando comprobantes:", error)
      alert("Error al cargar comprobantes")
    } finally {
      setCargando(false)
    }
  }

  const cargarContado = async (comps: Comprobante[]) => {
    const notas = comps.filter((c) => !c.anulado_en && esNotaContado(c)).map((c) => c.id)
    const numeroDe = new Map(comps.map((c) => [c.id, `${c.tipo_comprobante} ${c.numero_comprobante}`]))
    const porDebito: Record<string, number> = {}
    const aplicadaA: Record<string, string[]> = {}
    for (let i = 0; i < notas.length; i += 100) {
      const { data: imps } = await supabase
        .from("imputaciones")
        .select("comprobante_id, credito_comprobante_id, monto_imputado")
        .in("credito_comprobante_id", notas.slice(i, i + 100))
        .neq("estado", "anulado")
      for (const imp of (imps || []) as any[]) {
        porDebito[imp.comprobante_id] = (porDebito[imp.comprobante_id] || 0) + (Number(imp.monto_imputado) || 0)
        const n = numeroDe.get(imp.comprobante_id)
        if (n) (aplicadaA[imp.credito_comprobante_id] ||= []).push(n)
      }
    }
    setContado({ porDebito, aplicadaA })
  }
  const vistaPago = (c: Comprobante) => vistaEstadoPago(c, contado.porDebito[c.id] || 0, contado.aplicadaA[c.id] || [])

  const cargarPedidosSinFacturar = async () => {
    try {
      // Obtener pedidos en estado 'entregado' o 'listo' que no tengan comprobantes generados
      const { data, error } = await supabase
        .from("pedidos")
        .select(
          `
          *,
          clientes (nombre_razon_social, cuit, condicion_iva)
        `,
        )
        .in("estado", ["entregado", "listo", "en_viaje"])
        .order("fecha", { ascending: false })

      if (error) throw error

      // Filtrar solo los que no tienen comprobantes
      const pedidosIds = data?.map((p: any) => p.id) || []
      const { data: comprobantesExistentes } = await supabase
        .from("comprobantes_venta")
        .select("pedido_id")
        .in("pedido_id", pedidosIds)

      const pedidosConComprobante = new Set(comprobantesExistentes?.map((c: any) => c.pedido_id) || [])
      const pedidosSinComprobante = data?.filter((p: any) => !pedidosConComprobante.has(p.id)) || []

      setPedidosSinFacturar(pedidosSinComprobante)
      setModalPedidosAbierto(true)
    } catch (error) {
      console.error("[v0] Error cargando pedidos sin facturar:", error)
      alert("Error al cargar pedidos")
    }
  }

  const generarComprobantesDesdePedido = async (pedidoId: string) => {
    setGenerandoComprobante(pedidoId)
    try {
      const response = await fetch("/api/comprobantes-venta/generar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pedido_id: pedidoId }),
      })

      const result = await response.json()

      if (response.status === 422 && result.error_code) {
        // Error corregible: el operario puede ir a arreglarlo sin perder el trabajo
        setErrorCorrecion({
          mensaje: result.error,
          clienteId: result.cliente_id,
          clienteNombre: result.cliente_nombre,
          pedidoId,
        })
        return
      }

      if (!response.ok) {
        throw new Error(result.error || "Error generando comprobantes")
      }

      alert(
        `Comprobantes generados exitosamente:\n${result.comprobantes.map((c: any) => `- ${c.tipo_comprobante} ${c.numero}`).join("\n")}`,
      )

      await supabase.from("pedidos").update({ estado: "facturado" }).eq("id", pedidoId)
      await cargarComprobantes()
      await cargarPedidosSinFacturar()
    } catch (error: any) {
      console.error("[v0] Error generando comprobantes:", error)
      alert(error.message || "Error al generar comprobantes")
    } finally {
      setGenerandoComprobante(null)
    }
  }

  const abrirComprobante = (comp: Comprobante) => {
    // Si tiene PDF guardado en bucket, usarlo (versión congelada en el momento de emisión)
    // Si no, abrir la vista HTML generada dinámicamente
    const url = `/api/comprobantes-venta/${comp.id}/pdf`
    window.open(url, '_blank')
  }

  const comprobantesFiltrados = comprobantes.filter((comp) => {
    const coincideBusqueda = !busqueda.trim() || localMatch(
      busqueda,
      comp.numero_comprobante,
      comp.clientes?.nombre_razon_social,
      comp.clientes?.cuit,
      comp.pedidos?.numero_pedido,
    )

    const coincideTipo = filtroTipo === "todos" || comp.tipo_comprobante === filtroTipo
    const coincideEstado = filtroEstado === "todos" || vistaPago(comp).estado === filtroEstado

    return coincideBusqueda && coincideTipo && coincideEstado
  })

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Comprobantes de Venta</h1>
          <p className="text-muted-foreground">Administra facturas, presupuestos, remitos y notas de crédito</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={abrirModalND}>
            <Plus className="h-4 w-4 mr-2" />
            Nueva Nota de Débito
          </Button>
          <Button onClick={cargarPedidosSinFacturar}>
            <Plus className="h-4 w-4 mr-2" />
            Generar Comprobantes
          </Button>
        </div>
      </div>

      {/* ── Modal Nueva Nota de Débito ── */}
      <Dialog open={modalNDAbierto} onOpenChange={setModalNDAbierto}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Nueva Nota de Débito</DialogTitle>
            <DialogDescription>
              Cargo al cliente (cheque rechazado, diferencia de precio, mora). La RG 4540 exige
              indicar la factura que ajusta o un período asociado.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-2">
              <Button size="sm" variant={ndModo === "factura" ? "default" : "outline"} onClick={() => setNdModo("factura")}>
                Factura asociada
              </Button>
              <Button size="sm" variant={ndModo === "periodo" ? "default" : "outline"} onClick={() => setNdModo("periodo")}>
                Período asociado
              </Button>
            </div>

            {ndModo === "factura" ? (
              <div>
                <label className="text-sm font-medium mb-1 block">Factura que ajusta</label>
                <Select value={ndFacturaId} onValueChange={setNdFacturaId}>
                  <SelectTrigger><SelectValue placeholder="Seleccionar factura..." /></SelectTrigger>
                  <SelectContent>
                    {facturasParaND.map(f => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.tipo_comprobante} {f.numero_comprobante} — {f.clientes?.nombre_razon_social} — {moneda(Number(f.total_factura))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <>
                <div>
                  <label className="text-sm font-medium mb-1 block">Cliente</label>
                  <EntitySearchSelect
                    entity="clientes"
                    placeholder="Seleccionar cliente..."
                    value={ndClienteId ? ((ndClientes.find((c: any) => c.id === ndClienteId) as any) ?? null) : null}
                    onSelect={(c: any) => setNdClienteId(c ? c.id : "")}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium mb-1 block">Período desde</label>
                    <DateInputAR value={ndDesde} onChange={setNdDesde} />
                  </div>
                  <div>
                    <label className="text-sm font-medium mb-1 block">Período hasta</label>
                    <DateInputAR value={ndHasta} onChange={setNdHasta} />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="text-sm font-medium mb-1 block">Concepto del cargo</label>
              <Input placeholder="Ej: Cheque rechazado N° 1234 / Interés por mora" value={ndConcepto} onChange={e => setNdConcepto(e.target.value)} />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Monto NETO (sin IVA — se agrega 21%)</label>
              <InputMonto pesos soloPositivos placeholder="0,00" value={ndMonto} onChange={setNdMonto} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalNDAbierto(false)} disabled={emitiendoND}>Cancelar</Button>
            <Button onClick={emitirND} disabled={emitiendoND}>
              {emitiendoND ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <FileText className="h-4 w-4 mr-2" />}
              Emitir ND
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="flex gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground h-4 w-4" />
          <Input
            placeholder="Buscar por número, cliente, CUIT o pedido..."
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            className="pl-10"
          />
        </div>
        <Select value={filtroTipo} onValueChange={setFiltroTipo}>
          <SelectTrigger className="w-[200px]">
            <SelectValue placeholder="Tipo" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos los tipos</SelectItem>
            {Object.entries(TIPOS_COMPROBANTE_LABELS).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filtroEstado} onValueChange={setFiltroEstado}>
          <SelectTrigger className="w-[200px]">
            <SelectValue placeholder="Estado de pago" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos los estados</SelectItem>
            <SelectItem value="pendiente">Pendiente</SelectItem>
            <SelectItem value="parcial">Parcial</SelectItem>
            <SelectItem value="pagado">Pagado</SelectItem>
            <SelectItem value="aplicada">Aplicada (10 % contado)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tipo</TableHead>
                <TableHead>Número</TableHead>
                <TableHead>Fecha</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Pedido</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Saldo</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {cargando ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-8">
                    <CargaProgreso compacto mensajes={MENSAJES.comprobantes} className="mx-auto max-w-sm" />
                  </TableCell>
                </TableRow>
              ) : comprobantesFiltrados.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-8">
                    No se encontraron comprobantes
                  </TableCell>
                </TableRow>
              ) : (
                comprobantesFiltrados.map((comp) => (
                  <TableRow
                    key={comp.id}
                    className={comp.anulado_en ? "opacity-50 bg-muted/30" : ""}
                  >
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Badge variant="outline">{TIPOS_COMPROBANTE_LABELS[comp.tipo_comprobante]}</Badge>
                        {comp.anulado_en && (
                          <Badge variant="destructive" className="text-xs w-fit">Anulado</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-medium">{comp.numero_comprobante}</TableCell>
                    <TableCell>{formatDateAR(comp.fecha)}</TableCell>
                    <TableCell>
                      <div>
                        <div className="font-medium">{comp.clientes?.nombre_razon_social}</div>
                        <div className="text-sm text-muted-foreground">{formatCuit(comp.clientes?.cuit)}</div>
                      </div>
                    </TableCell>
                    <TableCell>{comp.pedidos?.numero_pedido || "-"}</TableCell>
                    <TableCell className="text-right font-medium">{moneda(comp.total_factura)}</TableCell>
                    <TableCell className="text-right">{moneda(comp.saldo_pendiente)}</TableCell>
                    <TableCell>
                      {(() => {
                        const v = vistaPago(comp)
                        return (
                          <div className="flex flex-col gap-0.5">
                            <Badge className={`${ESTADOS_PAGO[v.estado]?.color} text-white w-fit`} title={v.nota || undefined}>
                              {ESTADOS_PAGO[v.estado]?.label}
                            </Badge>
                            {v.nota && <span className="text-[11px] text-muted-foreground">{v.nota}</span>}
                          </div>
                        )
                      })()}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex gap-1 justify-end">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => abrirComprobante(comp)}
                          title={comp.pdf_url ? 'Ver PDF (versión original congelada)' : 'Ver comprobante'}
                        >
                          <FileText className="h-4 w-4" />
                        </Button>
                        {remitosPorComprobante[comp.id] && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => window.open(`/api/remitos/${remitosPorComprobante[comp.id].id}/pdf`, '_blank')}
                            disabled={remitosPorComprobante[comp.id].estado_pdf !== 'generado'}
                            title={`Remito ${remitosPorComprobante[comp.id].tipo_remito === 'REM' ? 'R' : 'X'} ${remitosPorComprobante[comp.id].numero_remito}${remitosPorComprobante[comp.id].estado_pdf !== 'generado' ? ' (PDF pendiente)' : ''}`}
                          >
                            <Truck className="h-4 w-4 text-sky-700" />
                          </Button>
                        )}
                        {!comp.anulado_en && TIPO_INVERSO_LABEL[comp.tipo_comprobante] && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirmAnular(comp)}
                            disabled={anulando === comp.id}
                            title={`Anular → ${TIPO_INVERSO_LABEL[comp.tipo_comprobante]}`}
                          >
                            <Ban className="h-4 w-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Modal de Pedidos Sin Facturar */}
      <Dialog open={modalPedidosAbierto} onOpenChange={setModalPedidosAbierto}>
        <DialogContent className="max-w-4xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pedidos Sin Facturar</DialogTitle>
            <DialogDescription>
              Selecciona un pedido para generar automáticamente sus comprobantes correspondientes
            </DialogDescription>
          </DialogHeader>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nº Pedido</TableHead>
                <TableHead>Fecha</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Condición IVA</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Acción</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pedidosSinFacturar.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8">
                    <CheckCircle2 className="h-8 w-8 text-green-500 mx-auto mb-2" />
                    <p className="font-medium">No hay pedidos pendientes de facturación</p>
                  </TableCell>
                </TableRow>
              ) : (
                pedidosSinFacturar.map((pedido) => (
                  <TableRow key={pedido.id}>
                    <TableCell className="font-medium">{pedido.numero_pedido}</TableCell>
                    <TableCell>{formatDateAR(pedido.fecha)}</TableCell>
                    <TableCell>
                      <div>
                        <div className="font-medium">{pedido.clientes?.nombre_razon_social}</div>
                        <div className="text-sm text-muted-foreground">{formatCuit(pedido.clientes?.cuit)}</div>
                      </div>
                    </TableCell>
                    <TableCell>{pedido.clientes?.condicion_iva}</TableCell>
                    <TableCell className="text-right font-medium">{moneda(pedido.total)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        onClick={() => generarComprobantesDesdePedido(pedido.id)}
                        disabled={generandoComprobante === pedido.id}
                      >
                        {generandoComprobante === pedido.id ? (
                          <>
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                            Generando...
                          </>
                        ) : (
                          <>
                            <FileText className="h-4 w-4 mr-2" />
                            Generar
                          </>
                        )}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>

      {/* Dialog de confirmación de anulación */}
      <Dialog open={!!confirmAnular} onOpenChange={() => setConfirmAnular(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-destructive shrink-0" />
              <DialogTitle>Confirmar anulación</DialogTitle>
            </div>
            {confirmAnular && (
              <DialogDescription className="pt-2 text-left space-y-2">
                <p>
                  Se va a generar un <strong>{TIPO_INVERSO_LABEL[confirmAnular.tipo_comprobante]}</strong> que
                  anula el comprobante <strong>{confirmAnular.numero_comprobante}</strong> por{' '}
                  <strong>{moneda(Math.abs(confirmAnular.total_factura))}</strong>.
                </p>
                <p>
                  El comprobante original permanece registrado. El movimiento inverso
                  compensará stock, cuenta corriente y comisiones dejándolos en $0.
                </p>
                <p className="font-medium text-destructive">
                  Esta acción no se puede revertir.
                </p>
              </DialogDescription>
            )}
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={() => setConfirmAnular(null)}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              disabled={!!anulando}
              onClick={() => confirmAnular && anularComprobante(confirmAnular)}
            >
              {anulando ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Anulando...</>
              ) : (
                <><Ban className="h-4 w-4 mr-2" />Confirmar anulación</>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog de error corregible: CUIT o condición IVA faltante */}
      <Dialog open={!!errorCorrecion} onOpenChange={() => setErrorCorrecion(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-yellow-500 shrink-0" />
              <DialogTitle>Datos del cliente incompletos</DialogTitle>
            </div>
            <DialogDescription className="pt-2 text-left">
              {errorCorrecion?.mensaje}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              onClick={() => setErrorCorrecion(null)}
            >
              Cancelar
            </Button>
            <Button
              onClick={() => {
                const pedidoId = errorCorrecion?.pedidoId
                router.push(`/clientes/${errorCorrecion?.clienteId}`)
                setErrorCorrecion(null)
                setModalPedidosAbierto(false)
                // El operario vuelve manualmente a generar el comprobante después de corregir
              }}
            >
              <ExternalLink className="h-4 w-4 mr-2" />
              Ir a corregir cliente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}


