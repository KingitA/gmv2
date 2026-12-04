"use client"

// Operaciones a mano (carteras de Daniel, Fabián o cualquiera): compra, venta, suscripción, rescate,
// cobros, gastos, aportes y retiros; retiro hacia un banco; clasificar lo que detectó una captura;
// actualizar una cotización. Todo queda como movimiento con quién y cuándo (no se pisa una cantidad).

import { useEffect, useMemo, useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { InputMonto } from "@/components/ui/input-monto"
import { DateInputAR } from "@/components/ui/date-input-ar"
import { cn } from "@/lib/utils"
import { hoyISO, moneda, numero } from "@/lib/formato"

export type ModoOperacion =
  | { modo: "operacion"; cuentaId?: string; instrumentoId?: string; tipo?: string }
  | { modo: "retiro"; cuentaId?: string }
  | { modo: "clasificar"; movimiento: any }
  | { modo: "precio"; cuentaId: string; posicion: any }

const TIPOS_OP: { v: string; l: string; activo: boolean; ayuda?: string }[] = [
  { v: "COMPRA", l: "Compra", activo: true }, { v: "VENTA", l: "Venta", activo: true },
  { v: "SUSCRIPCION", l: "Suscripción (FCI)", activo: true }, { v: "RESCATE", l: "Rescate (FCI)", activo: true },
  { v: "POSICION_INICIAL", l: "Posición inicial", activo: true, ayuda: "Lo que ya tenían antes de usar el sistema. No es una compra." },
  { v: "INTERES", l: "Cobro de intereses / renta", activo: true }, { v: "DIVIDENDO", l: "Cobro de dividendos", activo: true },
  { v: "AMORTIZACION", l: "Amortización (devolución de capital)", activo: true, ayuda: "No es ganancia: baja el costo." },
  { v: "TRANSFERENCIA_ENTRADA", l: "Transferencia recibida (títulos)", activo: true }, { v: "TRANSFERENCIA_SALIDA", l: "Transferencia enviada (títulos)", activo: true },
  { v: "RENDIMIENTO", l: "Rendimiento (sin activo)", activo: false }, { v: "GASTO", l: "Gasto", activo: false }, { v: "COMISION", l: "Comisión", activo: false },
  { v: "APORTE", l: "Aporte de la empresa", activo: false, ayuda: "Plata que la empresa pone en la cartera: no es rentabilidad." },
  { v: "RETIRO", l: "Retiro (sin banco)", activo: false, ayuda: "Para llevar la plata a un banco de la empresa usá \"Retirar a banco\"." },
]
const CON_CANTIDAD = ["COMPRA", "VENTA", "SUSCRIPCION", "RESCATE", "POSICION_INICIAL", "TRANSFERENCIA_ENTRADA", "TRANSFERENCIA_SALIDA"]
const TIPOS_INSTR = ["ACCION", "CEDEAR", "BONO", "LETRA", "ON", "FCI", "CAUCION", "ETF", "PLAZO_FIJO", "OTRO"]

function Campo({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={cn("block space-y-1", className)}><span className="block text-xs font-semibold text-neutro-500">{label}</span>{children}</label>
}

async function post(body: any) {
  const r = await fetch("/api/finanzas/inversiones/acciones", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.error ?? "No se pudo guardar")
  return d
}

export function OperacionDialog({ abierto, onClose, cuentas, instrumentos, bancos, onGuardado }: {
  abierto: ModoOperacion | null; onClose: () => void; cuentas: any[]; instrumentos: any[]; bancos: { id: string; nombre: string }[]; onGuardado: () => void
}) {
  const [f, setF] = useState<any>({})
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (c: any) => setF((x: any) => ({ ...x, ...c }))

  useEffect(() => {
    setError(null)
    if (!abierto) return
    const base = { fecha: hoyISO(), moneda: "ARS", factor: 1, gastos: 0, fondos: "cuenta", idem_key: crypto.randomUUID() }
    if (abierto.modo === "operacion") setF({ ...base, cuenta_id: abierto.cuentaId ?? cuentas.find((c) => c.metodo_actualizacion !== "banco")?.id, instrumento_id: abierto.instrumentoId ?? "", tipo: abierto.tipo ?? "COMPRA" })
    if (abierto.modo === "retiro") setF({ ...base, cuenta_id: abierto.cuentaId ?? cuentas.find((c) => c.metodo_actualizacion !== "banco")?.id, cuenta_bancaria_id: bancos[0]?.id, descontar_liquidez: false })
    if (abierto.modo === "clasificar") {
      const m = abierto.movimiento
      setF({ tipo: Number(m.cantidad) > 0 ? "COMPRA" : "VENTA", precio: m.precio != null ? Number(m.precio) : null, fecha: m.fecha, gastos: 0 })
    }
    if (abierto.modo === "precio") { const p = abierto.posicion; setF({ precio: p.precio, factor: p.factor ?? 1, moneda: p.precio_moneda === "USD" ? "USD" : "ARS" }) }
  }, [abierto]) // eslint-disable-line react-hooks/exhaustive-deps

  const tipoInfo = TIPOS_OP.find((t) => t.v === f.tipo)
  const instr = instrumentos.find((i) => i.id === f.instrumento_id)
  useEffect(() => { if (instr && abierto?.modo === "operacion") set({ factor: Number(instr.factor_cotizacion) || 1, moneda: instr.moneda_cotizacion === "USD" ? "USD" : f.moneda }) }, [f.instrumento_id]) // eslint-disable-line react-hooks/exhaustive-deps

  const total = useMemo(() => {
    if (!CON_CANTIDAD.includes(f.tipo) || f.cantidad == null || f.precio == null) return null
    const bruto = (Math.abs(f.cantidad) * f.precio) / (f.factor || 1)
    return ["VENTA", "RESCATE"].includes(f.tipo) ? bruto - (f.gastos || 0) : bruto + (f.gastos || 0)
  }, [f])

  const guardar = async () => {
    setGuardando(true); setError(null)
    try {
      if (!abierto) return
      if (abierto.modo === "operacion") {
        let instrumento_id = f.instrumento_id
        if (tipoInfo?.activo && instrumento_id === "__nuevo") {
          if (!f.nuevo_ticker || !f.nuevo_nombre) throw new Error("Completá ticker y nombre del activo nuevo")
          const r = await post({ accion: "guardar_instrumento", instrumento: { ticker: f.nuevo_ticker, nombre: f.nuevo_nombre, tipo: f.nuevo_tipo ?? "OTRO", factor_cotizacion: f.factor || 1, moneda_denominacion: f.moneda, moneda_cotizacion: f.moneda } })
          instrumento_id = r.id
        }
        if (tipoInfo?.activo && !instrumento_id) throw new Error("Elegí el activo")
        if (CON_CANTIDAD.includes(f.tipo) && !(f.cantidad > 0)) throw new Error("Falta la cantidad")
        if (f.moneda === "USD" && !f.tipo_cambio) throw new Error("En dólares hace falta el tipo de cambio del día")
        let comprobante_path = null
        if (f.archivo) {
          const fd = new FormData(); fd.append("file", f.archivo)
          const r = await fetch("/api/finanzas/inversiones/comprobante", { method: "POST", body: fd }); const d = await r.json()
          if (!r.ok) throw new Error(d.error ?? "No se pudo subir el comprobante")
          comprobante_path = d.path
        }
        const cuenta = cuentas.find((c) => c.id === f.cuenta_id)
        await post({ accion: "operacion", ...f, archivo: undefined, instrumento_id: tipoInfo?.activo ? instrumento_id : null, comprobante_path, version: cuenta?.version })
      }
      if (abierto.modo === "retiro") {
        if (!(f.monto > 0)) throw new Error("Falta el monto")
        await post({ accion: "retirar", ...f })
      }
      if (abierto.modo === "clasificar") await post({ accion: "clasificar", id: abierto.movimiento.id, ...f })
      if (abierto.modo === "precio") {
        if (!(f.precio > 0)) throw new Error("Falta el precio")
        await post({ accion: "precio", cuenta_id: abierto.cuentaId, instrumento_id: abierto.posicion.instrumento_id, ...f, at: new Date().toISOString() })
      }
      onGuardado(); onClose()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setGuardando(false)
    }
  }

  const sel = "h-9 w-full rounded-md border border-neutro-300 bg-white px-2 text-sm"
  const manuales = cuentas.filter((c) => !c.archivada && c.metodo_actualizacion !== "banco")

  const titulo = abierto?.modo === "retiro" ? "Retirar a un banco" : abierto?.modo === "clasificar" ? "Clasificar movimiento" : abierto?.modo === "precio" ? "Actualizar cotización" : "Registrar operación"
  return (
    <Dialog open={!!abierto} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>
            {abierto?.modo === "retiro" && "Queda pendiente hasta que la plata llegue al banco. Al acreditarse se registra como transferencia entre cuentas (no es un ingreso) y la conciliación la empareja con el crédito del banco."}
            {abierto?.modo === "clasificar" && `${abierto.movimiento.ticker ?? ""}: ${Number(abierto.movimiento.cantidad) > 0 ? "entraron" : "salieron"} ${numero(Math.abs(Number(abierto.movimiento.cantidad)), 0, 4)} (detectado en una captura del ${abierto.movimiento.fecha}). La cantidad ya está en la cartera: acá decís qué fue y, si lo sabés, a qué precio.`}
            {abierto?.modo === "precio" && `${abierto.posicion.ticker} en ${abierto.posicion.cuenta}. Cambia la valuación, no la cantidad.`}
            {abierto?.modo === "operacion" && "Queda registrada con quién y cuándo. El costo se calcula por precio promedio ponderado."}
          </DialogDescription>
        </DialogHeader>

        {abierto?.modo === "operacion" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo label="Cartera"><select className={sel} value={f.cuenta_id ?? ""} onChange={(e) => set({ cuenta_id: e.target.value })}>{manuales.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select></Campo>
            <Campo label="Operación"><select className={sel} value={f.tipo} onChange={(e) => set({ tipo: e.target.value })}>{TIPOS_OP.map((t) => <option key={t.v} value={t.v}>{t.l}</option>)}</select></Campo>
            {tipoInfo?.ayuda && <div className="text-xs text-neutro-500 sm:col-span-2">{tipoInfo.ayuda}</div>}
            {tipoInfo?.activo && <Campo label="Activo" className="sm:col-span-2">
              <select className={sel} value={f.instrumento_id ?? ""} onChange={(e) => set({ instrumento_id: e.target.value })}>
                <option value="">Elegí…</option><option value="__nuevo">+ Activo nuevo</option>
                {instrumentos.filter((i) => i.tipo !== "MONEDA").map((i) => <option key={i.id} value={i.id}>{i.ticker} · {i.nombre}</option>)}
              </select></Campo>}
            {f.instrumento_id === "__nuevo" && <>
              <Campo label="Ticker"><input className={sel} value={f.nuevo_ticker ?? ""} onChange={(e) => set({ nuevo_ticker: e.target.value.toUpperCase() })} /></Campo>
              <Campo label="Tipo"><select className={sel} value={f.nuevo_tipo ?? "OTRO"} onChange={(e) => set({ nuevo_tipo: e.target.value })}>{TIPOS_INSTR.map((t) => <option key={t}>{t}</option>)}</select></Campo>
              <Campo label="Nombre" className="sm:col-span-2"><input className={sel} value={f.nuevo_nombre ?? ""} onChange={(e) => set({ nuevo_nombre: e.target.value })} /></Campo>
            </>}
            <Campo label="Fecha"><DateInputAR value={f.fecha} onChange={(v) => set({ fecha: v })} /></Campo>
            <Campo label="Moneda"><select className={sel} value={f.moneda} onChange={(e) => set({ moneda: e.target.value })}><option value="ARS">Pesos</option><option value="USD">Dólares</option></select></Campo>
            {CON_CANTIDAD.includes(f.tipo) ? <>
              <Campo label="Cantidad (unidades o valor nominal)"><InputMonto value={f.cantidad} onChange={(v) => set({ cantidad: v })} decimales={2} soloPositivos /></Campo>
              <Campo label={f.tipo === "POSICION_INICIAL" ? "Precio de costo (si se sabe)" : "Precio"}><InputMonto value={f.precio} onChange={(v) => set({ precio: v })} decimales={2} soloPositivos /></Campo>
              <Campo label="El precio es cada"><select className={sel} value={f.factor} onChange={(e) => set({ factor: Number(e.target.value) })}>{[1, 10, 100, 1000].map((x) => <option key={x} value={x}>{numero(x, 0)} nominales</option>)}</select></Campo>
              <Campo label="Gastos y comisiones"><InputMonto value={f.gastos} onChange={(v) => set({ gastos: v ?? 0 })} decimales={2} soloPositivos /></Campo>
            </> : <>
              <Campo label="Importe"><InputMonto value={f.importe} onChange={(v) => set({ importe: v })} decimales={2} soloPositivos={f.tipo !== "AJUSTE"} /></Campo>
              {tipoInfo?.activo && <Campo label="Gastos"><InputMonto value={f.gastos} onChange={(v) => set({ gastos: v ?? 0 })} decimales={2} soloPositivos /></Campo>}
            </>}
            {f.moneda === "USD" && <Campo label="Tipo de cambio del día"><InputMonto value={f.tipo_cambio} onChange={(v) => set({ tipo_cambio: v })} decimales={2} soloPositivos /></Campo>}
            {tipoInfo?.activo && !["POSICION_INICIAL", "TRANSFERENCIA_ENTRADA", "TRANSFERENCIA_SALIDA"].includes(f.tipo) && (
              <Campo label="La plata" className="sm:col-span-2">
                <select className={sel} value={f.fondos} onChange={(e) => set({ fondos: e.target.value })}>
                  <option value="cuenta">Sale de / queda en la liquidez de esta cartera</option>
                  <option value="externo">{["VENTA", "RESCATE", "INTERES", "DIVIDENDO", "AMORTIZACION"].includes(f.tipo) ? "Sale de la cartera (va a la empresa)" : "La puso la empresa (aporte)"}</option>
                  <option value="desconocido">No se sabe</option>
                </select>
              </Campo>
            )}
            {["COMPRA", "SUSCRIPCION", "APORTE"].includes(f.tipo) && <Campo label="Origen de los fondos (opcional)" className="sm:col-span-2"><input className={sel} value={f.origen_fondos ?? ""} onChange={(e) => set({ origen_fondos: e.target.value })} placeholder="Ej. rescate de VAHA, transferencia de Credicoop" /></Campo>}
            <Campo label="Observaciones" className="sm:col-span-2"><input className={sel} value={f.observaciones ?? ""} onChange={(e) => set({ observaciones: e.target.value })} /></Campo>
            <Campo label="Comprobante (opcional)" className="sm:col-span-2"><input type="file" accept="image/*,application/pdf" onChange={(e) => set({ archivo: e.target.files?.[0] ?? null })} className="text-sm" /></Campo>
            {total != null && <div className="rounded-md bg-neutro-50 p-2 text-sm sm:col-span-2">{["VENTA", "RESCATE"].includes(f.tipo) ? "Neto a cobrar" : "Costo total"}: <b className="tabular-nums">{moneda(total)}</b> {f.moneda === "USD" && "US$"}{f.cantidad ? <> · precio promedio de esta operación: {numero((total * (f.factor || 1)) / f.cantidad, 2, 6)}</> : null}</div>}
          </div>
        )}

        {abierto?.modo === "retiro" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo label="Desde la cartera"><select className={sel} value={f.cuenta_id ?? ""} onChange={(e) => set({ cuenta_id: e.target.value })}>{manuales.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}</select></Campo>
            <Campo label="Al banco"><select className={sel} value={f.cuenta_bancaria_id ?? ""} onChange={(e) => set({ cuenta_bancaria_id: e.target.value })}>{bancos.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}</select></Campo>
            <Campo label="Monto en pesos"><InputMonto value={f.monto} onChange={(v) => set({ monto: v })} decimales={2} soloPositivos /></Campo>
            <Campo label="Fecha"><DateInputAR value={f.fecha} onChange={(v) => set({ fecha: v })} /></Campo>
            <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!f.descontar_liquidez} onChange={(e) => set({ descontar_liquidez: e.target.checked })} className="mt-1" />
              <span>Descontar de los pesos líquidos de la cartera (marcalo si ya registraste la venta o el rescate en esta cartera; si la cartera se actualiza por captura, dejalo sin marcar: la próxima captura lo refleja).</span></label>
            <Campo label="Observaciones" className="sm:col-span-2"><input className={sel} value={f.observaciones ?? ""} onChange={(e) => set({ observaciones: e.target.value })} /></Campo>
          </div>
        )}

        {abierto?.modo === "clasificar" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo label="¿Qué fue?"><select className={sel} value={f.tipo} onChange={(e) => set({ tipo: e.target.value })}>
              {(Number(abierto.movimiento.cantidad) > 0
                ? [["COMPRA", "Compra"], ["SUSCRIPCION", "Suscripción"], ["TRANSFERENCIA_ENTRADA", "Transferencia recibida (aporte)"], ["AJUSTE", "Ajuste / capitalización"], ["DIVIDENDO", "Dividendo en acciones"]]
                : [["VENTA", "Venta"], ["RESCATE", "Rescate"], ["AMORTIZACION", "Amortización"], ["VENCIMIENTO", "Vencimiento"], ["TRANSFERENCIA_SALIDA", "Transferencia enviada (retiro)"], ["AJUSTE", "Ajuste"]]
              ).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></Campo>
            <Campo label="Fecha real (si se sabe)"><DateInputAR value={f.fecha} onChange={(v) => set({ fecha: v })} /></Campo>
            <Campo label="Precio real (si se sabe)"><InputMonto value={f.precio} onChange={(v) => set({ precio: v })} decimales={2} soloPositivos /></Campo>
            <Campo label="o importe total cobrado/pagado"><InputMonto value={f.importe} onChange={(v) => set({ importe: v })} decimales={2} soloPositivos /></Campo>
            <Campo label="Gastos"><InputMonto value={f.gastos} onChange={(v) => set({ gastos: v ?? 0 })} decimales={2} soloPositivos /></Campo>
            {abierto.movimiento.moneda === "USD" && <Campo label="Tipo de cambio"><InputMonto value={f.tipo_cambio} onChange={(v) => set({ tipo_cambio: v })} decimales={2} soloPositivos /></Campo>}
            <Campo label="Observaciones" className="sm:col-span-2"><input className={sel} value={f.observaciones ?? ""} onChange={(e) => set({ observaciones: e.target.value })} /></Campo>
            <div className="text-xs text-neutro-500 sm:col-span-2">Sin precio real queda el de la captura como referencia y, en una venta, el resultado queda "no calculable" (no se inventa).</div>
          </div>
        )}

        {abierto?.modo === "precio" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Campo label="Precio"><InputMonto value={f.precio} onChange={(v) => set({ precio: v })} decimales={2} soloPositivos /></Campo>
            <Campo label="Cada"><select className={sel} value={f.factor} onChange={(e) => set({ factor: Number(e.target.value) })}>{[1, 10, 100, 1000].map((x) => <option key={x} value={x}>{numero(x, 0)}</option>)}</select></Campo>
            <Campo label="Moneda"><select className={sel} value={f.moneda} onChange={(e) => set({ moneda: e.target.value })}><option value="ARS">Pesos</option><option value="USD">Dólares</option></select></Campo>
            {f.moneda === "USD" && <Campo label="Tipo de cambio"><InputMonto value={f.tipo_cambio} onChange={(v) => set({ tipo_cambio: v })} decimales={2} soloPositivos /></Campo>}
          </div>
        )}

        {error && <div className="rounded-md bg-error-50 p-2 text-sm text-error-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={guardando}>Cancelar</Button>
          <Button onClick={guardar} disabled={guardando}>{guardando && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Guardar</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
