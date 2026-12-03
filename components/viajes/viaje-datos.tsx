"use client"

import { useEffect, useState } from "react"
import { createClient } from "@/lib/supabase/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { toast } from "sonner"
import { CargaProgreso, MENSAJES } from "@/components/ui/carga-progreso"
import { InputMonto } from "@/components/ui/input-monto"
import { sumarDiasISO } from "@/lib/formato"
import { patchViajeConfirmando, useCalendarioLaboral } from "@/lib/viajes/use-calendario-laboral"

// Datos del viaje: se completan de a poco mientras está 'programado'
// (primero fecha + zonas; más cerca de la fecha, quién lleva y en qué).

type Opcion = { id: string; nombre: string }
const NINGUNO = "__ninguno__"

export function ViajeDatos({ viajeId, editable, onGuardado }: { viajeId: string; editable: boolean; onGuardado: () => void }) {
  const supabase = createClient()
  const [cargando, setCargando] = useState(true)
  const [guardando, setGuardando] = useState(false)

  const [zonas, setZonas] = useState<Opcion[]>([])
  const [choferes, setChoferes] = useState<Opcion[]>([])
  const [vehiculos, setVehiculos] = useState<Opcion[]>([])
  const [transportes, setTransportes] = useState<Opcion[]>([])

  const [nombre, setNombre] = useState("")
  const [fecha, setFecha] = useState("")
  const [dias, setDias] = useState("1")
  const [zonaIds, setZonaIds] = useState<string[]>([])
  const [porTransporte, setPorTransporte] = useState(false)
  const [transporteId, setTransporteId] = useState("")
  const [titularId, setTitularId] = useState("")
  const [acompananteIds, setAcompananteIds] = useState<string[]>([])
  const [vehiculoId, setVehiculoId] = useState("")
  const [observaciones, setObservaciones] = useState("")
  // Vacaciones del personal en las fechas del viaje (Ajustes → Personas)
  const hastaViaje = fecha ? sumarDiasISO(fecha, Math.max(1, Number(dias) || 1) - 1) : null
  const { ausenciaDe } = useCalendarioLaboral(fecha || null, hastaViaje)
  const deVacaciones = (id: string) => (fecha && hastaViaje ? ausenciaDe(id, fecha, hastaViaje) : null)
  const etiquetaChofer = (c: { id: string; nombre: string }) => { const a = deVacaciones(c.id); return a ? `${c.nombre} · de ${a.tipo}` : c.nombre }

  useEffect(() => {
    const cargar = async () => {
      const [v, z, ch, ve, tr] = await Promise.all([
        supabase
          .from("viajes")
          .select("nombre, fecha, dias, tipo_transporte, transporte_id, vehiculo_id, chofer_id, observaciones, viaje_zonas(zona_id), viajes_choferes(usuario_id, rol)")
          .eq("id", viajeId)
          .single(),
        supabase.from("zonas").select("id, nombre").order("nombre"),
        supabase
          .from("usuarios")
          .select("id, nombre, usuarios_roles!inner(roles!inner(nombre))")
          .eq("usuarios_roles.roles.nombre", "chofer")
          .eq("estado", "activo")
          .order("nombre"),
        supabase.from("vehiculos").select("id, nombre, patente").eq("activo", true).order("nombre"),
        supabase.from("transportes").select("id, nombre").eq("activo", true).order("nombre"),
      ])
      const d: any = v.data
      if (d) {
        setNombre(d.nombre || "")
        setFecha(String(d.fecha).slice(0, 10))
        setDias(String(Math.max(1, Number(d.dias) || 1)))
        setZonaIds((d.viaje_zonas || []).map((x: any) => x.zona_id))
        setPorTransporte(d.tipo_transporte === "transporte")
        setTransporteId(d.transporte_id || "")
        setTitularId(d.chofer_id || "")
        setAcompananteIds((d.viajes_choferes || []).filter((c: any) => c.rol !== "titular").map((c: any) => c.usuario_id))
        setVehiculoId(d.vehiculo_id || "")
        setObservaciones(d.observaciones || "")
      }
      setZonas(z.data || [])
      setChoferes((ch.data || []).map((c: any) => ({ id: c.id, nombre: c.nombre })))
      setVehiculos((ve.data || []).map((x: any) => ({ id: x.id, nombre: x.patente ? `${x.nombre} · ${x.patente}` : x.nombre })))
      setTransportes(tr.data || [])
      setCargando(false)
    }
    cargar()
  }, [viajeId])

  const guardar = async () => {
    setGuardando(true)
    try {
      const r = await patchViajeConfirmando(viajeId, (
          editable
            ? {
                nombre,
                fecha,
                dias: Number(dias) || 1,
                zona_ids: zonaIds,
                tipo_transporte: porTransporte ? "transporte" : "chofer_propio",
                transporte_id: transporteId || null,
                chofer_id: titularId || null,
                acompanante_ids: acompananteIds,
                vehiculo_id: vehiculoId || null,
                observaciones,
              }
            : { observaciones, dias: Number(dias) || 1 }
      ))
      if (!r) return // canceló: alguien del equipo está de vacaciones
      if (!r.ok) throw new Error(r.data.error)
      toast.success("Viaje guardado")
      onGuardado()
    } catch (e: any) {
      toast.error(e?.message || "No se pudo guardar")
    } finally {
      setGuardando(false)
    }
  }

  if (cargando) return <CargaProgreso compacto mensajes={MENSAJES.viajes} className="mx-auto max-w-sm py-8" />

  return (
    <div className="space-y-6">
      {!editable && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          El viaje ya fue despachado: solo se pueden editar las observaciones.
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-[1fr_180px_120px]">
        <div>
          <Label>Nombre</Label>
          <Input value={nombre} onChange={(e) => setNombre(e.target.value)} disabled={!editable} />
        </div>
        <div>
          <Label>Sale el</Label>
          <DateInputAR value={fecha} onChange={setFecha} disabled={!editable} />
        </div>
        <div>
          <Label>Duración (días)</Label>
          <InputMonto decimales={0} soloPositivos value={dias} onChange={(n) => setDias(n == null ? "" : String(Math.trunc(n)))} />
        </div>
      </div>

      <div>
        <Label>Zonas</Label>
        <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border p-3 md:grid-cols-4">
          {zonas.map((z) => (
            <label key={z.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                disabled={!editable}
                checked={zonaIds.includes(z.id)}
                onCheckedChange={(c) => setZonaIds((prev) => (c ? [...prev, z.id] : prev.filter((x) => x !== z.id)))}
              />
              {z.nombre}
            </label>
          ))}
        </div>
      </div>

      <div className="space-y-3 rounded-md border p-4">
        <div className="flex gap-2">
          <Button type="button" size="sm" variant={porTransporte ? "outline" : "default"} disabled={!editable} onClick={() => setPorTransporte(false)}>
            Chofer propio
          </Button>
          <Button type="button" size="sm" variant={porTransporte ? "default" : "outline"} disabled={!editable} onClick={() => setPorTransporte(true)}>
            Transporte tercerizado
          </Button>
        </div>

        {porTransporte ? (
          <div className="max-w-sm">
            <Label>Transporte</Label>
            <Select value={transporteId || NINGUNO} onValueChange={(v) => setTransporteId(v === NINGUNO ? "" : v)} disabled={!editable}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NINGUNO}>Sin definir</SelectItem>
                {transportes.map((t) => <SelectItem key={t.id} value={t.id}>{t.nombre}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="mt-2 text-xs text-muted-foreground">
              La hoja de ruta queda como constancia del despacho. No hay app, cobros ni rendición.
            </p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <Label>Chofer titular</Label>
              <Select
                value={titularId || NINGUNO}
                onValueChange={(v) => {
                  const id = v === NINGUNO ? "" : v
                  setTitularId(id)
                  setAcompananteIds((prev) => prev.filter((x) => x !== id))
                }}
                disabled={!editable}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NINGUNO}>Sin definir</SelectItem>
                  {choferes.map((c) => <SelectItem key={c.id} value={c.id}>{etiquetaChofer(c)}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">Responsable de la plata: su billetera es la del viaje.</p>
            </div>
            <div>
              <Label>Acompañantes</Label>
              <div className="mt-1 space-y-1.5 rounded-md border p-2">
                {choferes.filter((c) => c.id !== titularId).map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      disabled={!editable}
                      checked={acompananteIds.includes(c.id)}
                      onCheckedChange={(ch) => setAcompananteIds((prev) => (ch ? [...prev, c.id] : prev.filter((x) => x !== c.id)))}
                    />
                    <span className={deVacaciones(c.id) ? "text-error-700" : undefined}>{etiquetaChofer(c)}</span>
                  </label>
                ))}
                {choferes.length <= 1 && <p className="text-xs text-muted-foreground">No hay otros usuarios con rol chofer</p>}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Abren el viaje en su equipo y cobran contra la billetera del titular.</p>
            </div>
            <div>
              <Label>Vehículo</Label>
              <Select value={vehiculoId || NINGUNO} onValueChange={(v) => setVehiculoId(v === NINGUNO ? "" : v)} disabled={!editable}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NINGUNO}>Sin definir</SelectItem>
                  {vehiculos.map((x) => <SelectItem key={x.id} value={x.id}>{x.nombre}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
      </div>

      <div>
        <Label>Observaciones</Label>
        <Textarea value={observaciones} onChange={(e) => setObservaciones(e.target.value)} rows={2} />
      </div>

      <div className="flex justify-end">
        <Button onClick={guardar} disabled={guardando}>{guardando ? "Guardando…" : "Guardar"}</Button>
      </div>
    </div>
  )
}
