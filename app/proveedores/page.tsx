"use client"

import type React from "react"
import { useState, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Plus, Pencil, Trash2, ArrowLeft, Upload, Download, ShoppingCart, FileText, Search, History, ShieldCheck } from "lucide-react"
import { FichaFiscalDialog } from "@/components/proveedores/ficha-fiscal-dialog"
import { FichaProveedor } from "@/components/proveedores/ficha-proveedor"
import { ImportProveedoresDialog, proveedoresFieldLabel } from "@/components/proveedores/ImportProveedoresDialog"
import { HistorialImportacionesDialog } from "@/components/import/HistorialImportacionesDialog"
import Link from "next/link"
import { createClient } from "@/lib/supabase/client"
import type { Proveedor } from "@/lib/types"
import * as XLSX from "xlsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { PROVINCIAS_ARGENTINA, TIPOS_IVA_DJ, CONDICIONES_PAGO } from "@/lib/constants"
import { useRealtime } from "@/lib/hooks/use-realtime"
import { useMisRoles } from "@/lib/hooks/useMisRoles"
import { errorCuit, formatCuit, normalizarCuit } from "@/lib/formato"
import { normalizarCodigo, esCodigoDuplicado } from "@/lib/codigos"
import { toast } from "sonner"
import { faltaLaColumna } from "@/lib/utils/migracion-pendiente"
import { mailsInvalidos, separarMails } from "@/lib/compras/orden-compra"
import { ImportarDatosProveedoresDialog } from "@/components/proveedores/ImportarDatosProveedoresDialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"

export default function ProveedoresPage() {
  const [proveedores, setProveedores] = useState<Proveedor[]>([])
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingProveedor, setEditingProveedor] = useState<Proveedor | null>(null)
  const [importing, setImporting] = useState(false)
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false)
  const [isHistorialOpen, setIsHistorialOpen] = useState(false)
  const [fichaFiscal, setFichaFiscal] = useState<{ id: string; nombre: string; parte?: "fiscal" | "pago" } | null>(null)
  // Revisión 19/11: la ficha fiscal y la cuenta corriente del proveedor son del permiso de órdenes
  // de pago (solo admin; el servidor lo controla). A otro rol no se le ofrecen los botones.
  const { esAdmin, roles: misRoles } = useMisRoles()
  // La cuenta corriente la ve administración (admin + administrativo, permiso "compras")
  const veCuentaCorriente = esAdmin || misRoles.includes("administrativo")
  const [paraBaja, setParaBaja] = useState<Proveedor | null>(null)
  const [formData, setFormData] = useState({
    nombre: "",
    sigla: "",
    codigo_proveedor: "",
    email: "",
    telefono: "",
    direccion: "",
    codigo_postal: "",
    localidad: "",
    provincia: "",
    codigo_provincia_dj: 1,
    telefono_oficina: "",
    telefono_vendedor: "",
    mail_vendedor: "",
    mail_oficina: "",
    mail_ordenes_compra: "",
    mail_ordenes_pago: "",
    mixto_pct_factura: null as number | null,
    cuit: "",
    tipo_iva: 2,
    condicion_pago_tipo: "cuenta_corriente" as "cuenta_corriente" | "contado" | "anticipado",
    plazo_dias: 30,
    plazo_desde: "fecha_factura" as "fecha_factura" | "fecha_recepcion",
    tipo_proveedor: "mercaderia_general" as "mercaderia_general" | "servicios" | "transporte",
    banco_nombre: "",
    banco_cuenta: "",
    banco_numero_cuenta: "",
    banco_tipo_cuenta: "",
    tipo_pago: [] as string[],
    retencion_iibb: 0,
    retencion_ganancias: 0,
    percepcion_iva: 0,
    percepcion_iibb: 0,
    tipo_descuento: "cascada" as "cascada" | "sobre_lista",
    default_unidad_factura: "UNIDAD" as "UNIDAD" | "BULTO" | "CAJA" | "PACK" | "DOCENA",
  })
  const [searchTerm, setSearchTerm] = useState("")
  // Motor unificado: el endpoint decide qué matchea y en qué orden (id → posición
  // y si vino solo por parecido); se muestra el array cargado en ese orden.
  const [searchIds, setSearchIds] = useState<Map<string, { pos: number; parecido: boolean }> | null>(null)

  useEffect(() => {
    loadProveedores()
  }, [])
  // En vivo: altas/cambios de proveedores hechos desde otra PC
  useRealtime(["proveedores"], () => loadProveedores(), { esperaMs: 1500 })

  useEffect(() => {
    const q = searchTerm.trim()
    if (q.length < 2) { setSearchIds(null); return }
    const ctrl = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/proveedores/buscar?q=${encodeURIComponent(q)}&limit=300&inactivos=1`, { signal: ctrl.signal })
        const data = res.ok ? await res.json() : []
        setSearchIds(new Map((Array.isArray(data) ? data : []).map((p: any, i: number) => [p.id, { pos: i, parecido: !!p._parecido }])))
      } catch (e: any) {
        if (e?.name !== "AbortError") setSearchIds(new Map())
      }
    }, 250)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [searchTerm])

  async function loadProveedores() {
    const supabase = createClient()
    const { data, error } = await supabase.from("proveedores").select("*").order("activo", { ascending: false }).order("nombre")

    if (error) {
      console.error("[v0] Error loading proveedores:", error)
      return
    }

    setProveedores(data || [])
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const errCuit = errorCuit(formData.cuit)
    if (errCuit) { toast.error(errCuit); return }
    const mailsMalos = mailsInvalidos(formData.mail_ordenes_compra)
    if (mailsMalos.length > 0) { toast.error(`El mail para órdenes de compra está mal escrito: ${mailsMalos.join(", ")}`); return }
    const mailsPagoMalos = mailsInvalidos(formData.mail_ordenes_pago)
    if (mailsPagoMalos.length > 0) { toast.error(`El mail para órdenes de pago está mal escrito: ${mailsPagoMalos.join(", ")}`); return }
    // Código de proveedor: NUNCA repetido (se vuelve a consultar al guardar)
    const codigo = normalizarCodigo(formData.codigo_proveedor)
    if (codigo) {
      const qs = new URLSearchParams({ entidad: "proveedor", codigo, ...(editingProveedor ? { excluir: editingProveedor.id } : {}) })
      const chk = await fetch(`/api/codigos?${qs}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      if (chk?.ocupado_por) {
        toast.error(`El código ${codigo} ya lo tiene "${chk.ocupado_por.nombre}"${chk.ocupado_por.activo ? "" : " (dado de baja)"}. Elegí otro: el primero libre es el ${chk.sugerido}.`, { duration: 10000 })
        return
      }
    }
    // Código vacío = la base asigna el primer número libre (trigger de 20261014_codigos_unicos)
    // El mail para órdenes de compra es una columna nueva (migración 20261117m). Va aparte: si la
    // migración todavía no está, el resto de la ficha se guarda igual y se avisa.
    const { mail_ordenes_compra: mailOC, mail_ordenes_pago: mailOP, mixto_pct_factura: mixtoPct, ...resto } = formData
    // El mail para órdenes de pago es otra columna nueva (migración 20261119f): también va aparte
    const mailOPLimpio = separarMails(mailOP).join(", ") || null
    const guardarMailOP = async (id: string) => {
      const antes: any = editingProveedor || {}
      if ((mailOPLimpio ?? null) === (antes.mail_ordenes_pago ?? null)) return
      const { error } = await createClient().from("proveedores").update({ mail_ordenes_pago: mailOPLimpio }).eq("id", id)
      if (error) toast.warning(faltaLaColumna(error)
        ? "La ficha se guardó, pero el mail para órdenes de pago todavía no se puede guardar: falta aplicar la migración 20261119f_proveedores_mail_ordenes_pago.sql."
        : `La ficha se guardó, pero no el mail para órdenes de pago: ${error.message}`, { duration: 12000 })
    }
    const mailOCLimpio = separarMails(mailOC).join(", ") || null
    // "CBU o alias" → cbu (22 dígitos) o cbu_alias: son las columnas que lee el pago por banco.
    const cuentaTxt = String(formData.banco_cuenta ?? "").trim()
    const cuentaDig = cuentaTxt.replace(/[\s.-]/g, "")
    let cbu: string | null = null
    let cbuAlias: string | null = null
    if (cuentaTxt) {
      if (/^\d+$/.test(cuentaDig)) {
        if (cuentaDig.length !== 22) { toast.error(`El CBU tiene que tener 22 números (tiene ${cuentaDig.length}).`); return }
        cbu = cuentaDig
      } else if (/^[a-zA-Z0-9.-]{6,20}$/.test(cuentaTxt)) {
        cbuAlias = cuentaTxt.toLowerCase()
      } else {
        toast.error("El alias tiene que tener entre 6 y 20 letras, números, puntos o guiones."); return
      }
    }
    // Se toca solo la columna escrita (si el Excel cargó CBU y alias, editar uno no borra el otro); vacío = se borran los dos.
    const cuentaCampos = cbu ? { cbu } : cbuAlias ? { cbu_alias: cbuAlias } : { cbu: null, cbu_alias: null }
    const datos = { ...resto, ...cuentaCampos, banco_cuenta: cbu ?? cbuAlias ?? "", codigo_proveedor: codigo, cuit: normalizarCuit(formData.cuit) }
    const guardarMailOC = async (id: string) => {
      const antes: any = editingProveedor || {}
      const sinCambios = (mailOCLimpio ?? null) === (antes.mail_ordenes_compra ?? null)
        && (mixtoPct ?? null) === (antes.mixto_pct_factura != null ? Number(antes.mixto_pct_factura) : null)
      if (sinCambios) return
      const { error } = await createClient().from("proveedores").update({ mail_ordenes_compra: mailOCLimpio, mixto_pct_factura: mixtoPct ?? null }).eq("id", id)
      if (error) toast.warning(faltaLaColumna(error)
        ? "La ficha se guardó, pero el mail para órdenes de compra y el % con factura de los mixtos todavía no se pueden guardar: falta aplicar la migración 20261117m_proveedores_datos_compra.sql."
        : `La ficha se guardó, pero no el mail para órdenes de compra ni el % de mixtos: ${error.message}`, { duration: 12000 })
    }
    const supabase = createClient()
    const avisarError = (error: any) => toast.error(esCodigoDuplicado(error) ? `El código ${codigo} ya lo tiene otro proveedor. Elegí otro.` : `No se guardó: ${error.message}`, { duration: 10000 })

    if (editingProveedor) {
      const { error } = await supabase.from("proveedores").update(datos).eq("id", editingProveedor.id)

      if (error) {
        console.error("[v0] Error updating proveedor:", error)
        avisarError(error)
        return
      }
      await guardarMailOC(editingProveedor.id)
      await guardarMailOP(editingProveedor.id)
      fetch("/api/embed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: "proveedores", id: editingProveedor.id }) }).catch(() => {})
    } else {
      const { data: newProv, error } = await supabase.from("proveedores").insert(datos).select("id").single()

      if (error) {
        console.error("[v0] Error creating proveedor:", error)
        avisarError(error)
        return
      }
      if (newProv?.id) await guardarMailOC(newProv.id)
      if (newProv?.id) await guardarMailOP(newProv.id)
      if (newProv?.id) fetch("/api/embed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: "proveedores", id: newProv.id }) }).catch(() => {})
    }

    setIsDialogOpen(false)
    resetForm()
    loadProveedores()
  }

  async function handleDelete(id: string) {
    const supabase = createClient()
    const { error } = await supabase.from("proveedores").update({ activo: false }).eq("id", id)

    if (error) {
      console.error("[v0] Error deleting proveedor:", error)
      toast.error(`No se pudo dar de baja: ${error.message}`)
      return
    }

    loadProveedores()
  }

  function resetForm() {
    setFormData({
      nombre: "",
      sigla: "",
      codigo_proveedor: "",
      email: "",
      telefono: "",
      direccion: "",
      codigo_postal: "",
      localidad: "",
      provincia: "",
      codigo_provincia_dj: 1,
      telefono_oficina: "",
      telefono_vendedor: "",
      mail_vendedor: "",
      mail_oficina: "",
      mail_ordenes_compra: "",
      mail_ordenes_pago: "",
      mixto_pct_factura: null,
      cuit: "",
      tipo_iva: 2,
      condicion_pago_tipo: "cuenta_corriente",
      plazo_dias: 30,
      plazo_desde: "fecha_factura",
      tipo_proveedor: "mercaderia_general",
      banco_nombre: "",
      banco_cuenta: "",
      banco_numero_cuenta: "",
      banco_tipo_cuenta: "",
      tipo_pago: [],
      retencion_iibb: 0,
      retencion_ganancias: 0,
      percepcion_iva: 0,
      percepcion_iibb: 0,
      tipo_descuento: "cascada",
      default_unidad_factura: "UNIDAD",
    })
    setEditingProveedor(null)
  }

  function openEditDialog(proveedor: Proveedor) {
    setEditingProveedor(proveedor)
    setFormData({
      nombre: proveedor.nombre,
      sigla: proveedor.sigla || "",
      codigo_proveedor: proveedor.codigo_proveedor || "",
      email: proveedor.email || "",
      telefono: proveedor.telefono || "",
      direccion: proveedor.direccion || "",
      codigo_postal: proveedor.codigo_postal || "",
      localidad: proveedor.localidad || "",
      provincia: proveedor.provincia || "",
      codigo_provincia_dj: proveedor.codigo_provincia_dj || 1,
      telefono_oficina: proveedor.telefono_oficina || "",
      telefono_vendedor: proveedor.telefono_vendedor || "",
      mail_vendedor: proveedor.mail_vendedor || "",
      mail_oficina: proveedor.mail_oficina || "",
      mail_ordenes_compra: (proveedor as any).mail_ordenes_compra || "",
      mail_ordenes_pago: (proveedor as any).mail_ordenes_pago || "",
      mixto_pct_factura: (proveedor as any).mixto_pct_factura != null ? Number((proveedor as any).mixto_pct_factura) : null,
      cuit: proveedor.cuit || "",
      tipo_iva: proveedor.tipo_iva || 2,
      condicion_pago_tipo: proveedor.condicion_pago_tipo || "cuenta_corriente",
      plazo_dias: proveedor.plazo_dias || 30,
      plazo_desde: proveedor.plazo_desde || "fecha_factura",
      tipo_proveedor: proveedor.tipo_proveedor || "mercaderia_general",
      banco_nombre: proveedor.banco_nombre || "",
      // "CBU o alias": lo que usa el banco son las columnas cbu / cbu_alias (las carga también el Excel)
      banco_cuenta: (proveedor as any).cbu || (proveedor as any).cbu_alias || proveedor.banco_cuenta || "",
      banco_numero_cuenta: proveedor.banco_numero_cuenta || "",
      banco_tipo_cuenta: proveedor.banco_tipo_cuenta || "",
      tipo_pago: proveedor.tipo_pago || [],
      retencion_iibb: proveedor.retencion_iibb || 0,
      retencion_ganancias: proveedor.retencion_ganancias || 0,
      percepcion_iva: proveedor.percepcion_iva || 0,
      percepcion_iibb: proveedor.percepcion_iibb || 0,
      tipo_descuento: (proveedor as any).tipo_descuento || "cascada",
      default_unidad_factura: (proveedor as any).default_unidad_factura || "UNIDAD",
    })
    setIsDialogOpen(true)
  }

  function downloadTemplate() {
    const template = [
      {
        nombre: "Ejemplo Proveedor SA",
        sigla: "EJPROV",
        codigo_proveedor: "PROV001",
        cuit: "20-12345678-9",
        email: "contacto@ejemplo.com",
        telefono: "011-4444-5555",
        direccion: "Av. Ejemplo 1234",
        codigo_postal: "1234",
        localidad: "CABA",
        provincia: "Buenos Aires",
        codigo_provincia_dj: 1,
        telefono_oficina: "011-4444-5555",
        telefono_vendedor: "011-5555-6666",
        mail_vendedor: "vendedor@ejemplo.com",
        mail_oficina: "oficina@ejemplo.com",
        tipo_iva: 2,
        condicion_pago_tipo: "cuenta_corriente",
        plazo_dias: 30,
        plazo_desde: "fecha_factura",
        tipo_proveedor: "mercaderia_general",
        banco_nombre: "Banco Ejemplo",
        banco_cuenta: "Cuenta Corriente",
        banco_numero_cuenta: "123456789",
        banco_tipo_cuenta: "CC",
        tipo_pago: "transferencia,cheque",
        retencion_iibb: 3.5,
        retencion_ganancias: 2.0,
        percepcion_iva: 0,
        percepcion_iibb: 0,
        tipo_descuento: "cascada",
      },
    ]

    const ws = XLSX.utils.json_to_sheet(template)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, "Proveedores")

    const wbout = XLSX.write(wb, { bookType: "xlsx", type: "array" })
    const blob = new Blob([wbout], { type: "application/octet-stream" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "plantilla_proveedores.xlsx"
    link.click()
    URL.revokeObjectURL(url)
  }


  const filteredProveedores = searchIds === null
    ? proveedores
    : proveedores
        .filter((proveedor) => searchIds.has(proveedor.id))
        .sort((a, b) => searchIds.get(a.id)!.pos - searchIds.get(b.id)!.pos)

  return (
    <div className="min-h-screen">
      <main className="container mx-auto space-y-6 px-4 py-6 sm:px-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-azul-900 sm:text-3xl">Fichas de proveedores</h1>
          <p className="text-sm text-neutro-500">Datos, condiciones de compra y de pago, fiscal y cuenta corriente</p>
        </div>
        <Card className="shadow-sm">
          <CardHeader className="border-b bg-muted/30">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <CardTitle className="text-xl">Lista de Proveedores</CardTitle>
                <p className="text-sm text-muted-foreground mt-1">
                  {filteredProveedores.length} proveedor{filteredProveedores.length !== 1 ? "es" : ""} registrado
                  {filteredProveedores.length !== 1 ? "s" : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={downloadTemplate} className="gap-2 bg-transparent">
                  <Download className="h-4 w-4" />
                  Plantilla
                </Button>
                <Button variant="outline" className="gap-2" onClick={() => setIsImportDialogOpen(true)}>
                  <Upload className="h-4 w-4" />
                  Importar
                </Button>
                <Button variant="outline" className="gap-2" onClick={() => setIsHistorialOpen(true)}>
                  <History className="h-4 w-4" />
                  Historial
                </Button>
                <ImportarDatosProveedoresDialog onImportado={loadProveedores} />
                <AlertDialog open={!!paraBaja} onOpenChange={(a) => { if (!a) setParaBaja(null) }}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿Dar de baja a {paraBaja?.nombre}?</AlertDialogTitle>
                      <AlertDialogDescription>
                        El proveedor deja de aparecer para comprar. No se borra: su historial, su cuenta corriente y sus órdenes quedan como están.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                      <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={() => { const id = paraBaja?.id; setParaBaja(null); if (id) handleDelete(id) }}>
                        Dar de baja
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
                <ImportProveedoresDialog
                  open={isImportDialogOpen}
                  onOpenChange={setIsImportDialogOpen}
                  onImportComplete={loadProveedores}
                />
                <HistorialImportacionesDialog
                  open={isHistorialOpen}
                  onOpenChange={setIsHistorialOpen}
                  modulo="proveedores"
                  claveLabel="Código"
                  nombreLabel="Nombre"
                  statuses={["actualizado", "sin_cambios", "no_encontrado", "error"]}
                  fieldLabel={proveedoresFieldLabel}
                />
                <Dialog
                  open={isDialogOpen}
                  onOpenChange={(open) => {
                    setIsDialogOpen(open)
                    if (!open) resetForm()
                  }}
                >
                  <DialogTrigger asChild>
                    <Button className="gap-2 bg-primary hover:bg-primary/90">
                      <Plus className="h-4 w-4" />
                      Nuevo Proveedor
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="flex h-[min(92dvh,900px)] max-w-5xl flex-col gap-0 overflow-hidden p-0">
                    {/* Ficha de proveedor: solo presentación, mismo formData y mismo handleSubmit */}
                    <FichaProveedor
                      formData={formData}
                      setFormData={setFormData}
                      editando={!!editingProveedor}
                      proveedorId={editingProveedor?.id ?? null}
                      onSubmit={handleSubmit}
                      onCancelar={() => setIsDialogOpen(false)}
                      onFichaFiscal={editingProveedor && esAdmin ? () => setFichaFiscal({ id: editingProveedor.id, nombre: editingProveedor.nombre }) : undefined}
                      onCondicionesPago={editingProveedor && esAdmin ? () => setFichaFiscal({ id: editingProveedor.id, nombre: editingProveedor.nombre, parte: "pago" }) : undefined}
                      proveedorGuardado={editingProveedor ? (proveedores.find((p) => p.id === editingProveedor.id) ?? editingProveedor) : null}
                    />
                  </DialogContent>
                </Dialog>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-6">
            <div className="mb-6">
              <div className="relative max-w-md">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nombre, CUIT o email..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
            </div>

            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/50">
                    <TableHead className="font-semibold">Nombre</TableHead>
                    <TableHead className="font-semibold">CUIT</TableHead>
                    <TableHead className="font-semibold">Email</TableHead>
                    <TableHead className="font-semibold">Teléfono</TableHead>
                    <TableHead className="text-right font-semibold">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredProveedores.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                        {searchTerm ? "No se encontraron proveedores" : "No hay proveedores registrados"}
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredProveedores.map((proveedor) => (
                      <TableRow key={proveedor.id} className="hover:bg-muted/50 transition-colors">
                        <TableCell className="font-medium">
                          {proveedor.nombre}
                          {searchIds?.get(proveedor.id)?.parecido && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">parecido</span>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{formatCuit(proveedor.cuit) || "-"}</TableCell>
                        <TableCell className="text-muted-foreground">
                          {proveedor.mail_oficina || proveedor.email || "-"}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {proveedor.telefono_oficina || proveedor.telefono || "-"}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex gap-2 justify-end">
                            {veCuentaCorriente && (
                              <Link href={`/proveedores/${proveedor.id}/cuenta-corriente`}>
                                <Button variant="outline" size="sm" className="gap-2 bg-transparent">
                                  <FileText className="h-4 w-4" />
                                  Cta Cte
                                </Button>
                              </Link>
                            )}
                            {esAdmin && (
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setFichaFiscal({ id: proveedor.id, nombre: proveedor.nombre })}
                                className="hover:bg-indigo-50 hover:text-indigo-600"
                                title="Ficha fiscal (RG 830, exclusiones, legajo)"
                              >
                                <ShieldCheck className="h-4 w-4" />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => openEditDialog(proveedor)}
                              className="hover:bg-blue-50 hover:text-blue-600"
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => setParaBaja(proveedor)}
                              className="hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </main>

      <FichaFiscalDialog
        proveedorId={fichaFiscal?.id ?? null}
        proveedorNombre={fichaFiscal?.nombre ?? ""}
        open={!!fichaFiscal}
        parte={fichaFiscal?.parte ?? "fiscal"}
        onGuardado={loadProveedores}
        onOpenChange={(o) => { if (!o) setFichaFiscal(null) }}
      />
    </div>
  )
}


