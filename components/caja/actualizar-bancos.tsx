"use client"

// "Actualizar bancos" (Caja del día): cada banco con la última vez que se leyó. Tocando uno:
//  · Credicoop (API): trae los movimientos ahora.
//  · El resto: se pega una captura (Ctrl+V) o se adjunta el PDF / Excel del homebanking
//    (ActualizarBancoDialog, el mismo lector de siempre; MercadoPago además lee por API).
// Al guardar, lo que ya estaba cargado se confirma solo y lo que nadie cargó queda pendiente en la
// lista ("Nadie lo cargó") hasta que alguien lo registre.

import { useCallback, useEffect, useState } from "react"
import { Loader2, X } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { fechaHora } from "@/lib/formato"
import { ActualizarBancoDialog } from "@/components/finanzas/actualizar-banco-dialog"

interface CuentaBanco {
  cuenta_tipo: string
  cuenta_id: string
  nombre: string
  api_banco?: string | null
  ultima_lectura?: string | null
  banco_saldo?: { saldo: number; al: string } | null
  lectura?: { banco: string; auto: string | null; conectado: boolean; aviso: string | null }
}

export function ActualizarBancos({ onCerrar, onActualizado }: { onCerrar: () => void; onActualizado: () => void }) {
  const { toast } = useToast()
  const [cuentas, setCuentas] = useState<CuentaBanco[] | null>(null)
  const [abierta, setAbierta] = useState<CuentaBanco | null>(null)
  const [trayendo, setTrayendo] = useState<string | null>(null)

  const cargar = useCallback(() => {
    fetch("/api/finanzas/cajas").then((r) => r.json()).then((d) => setCuentas((d.cuentas || []).filter((c: CuentaBanco) => c.cuenta_tipo === "BANCO"))).catch(() => setCuentas([]))
  }, [])
  useEffect(() => { cargar() }, [cargar])

  const traerCredicoop = async (c: CuentaBanco) => {
    setTrayendo(c.cuenta_id)
    try {
      const r = await fetch("/api/bancos/credicoop/movimientos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cuenta_bancaria_id: c.cuenta_id }) })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || "No se pudo leer Credicoop")
      const caja = d.caja?.confirmados ?? 0
      toast({ title: `${c.nombre}: ${d.importados ?? 0} movimientos nuevos`, description: [caja ? `${caja} confirmados con lo cargado` : null, d.transferencias?.confirmadas ? `${d.transferencias.confirmadas} cobros confirmados` : null].filter(Boolean).join(" · ") || undefined })
      cargar()
      onActualizado()
    } catch (e: any) {
      toast({ variant: "destructive", title: "Credicoop", description: e.message })
    } finally {
      setTrayendo(null)
    }
  }

  const elegir = (c: CuentaBanco) => {
    // Credicoop por API solo con la conexión de producción; mientras tanto, por captura / extracto
    if ((c.lectura?.auto === "credicoop" || c.api_banco === "credicoop") && c.lectura?.conectado) return traerCredicoop(c)
    setAbierta(c)
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-14" onClick={onCerrar}>
        <div className="w-full max-w-lg rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center border-b border-slate-200 px-5 py-4">
            <h3 className="text-lg font-bold text-azul-900">Actualizar bancos</h3>
            <button onClick={onCerrar} className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
          </div>
          <div className="flex flex-col gap-2 px-5 py-4">
            {!cuentas ? (
              <div className="py-6 text-center text-sm text-slate-400"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
            ) : cuentas.map((c) => {
              const api = (c.lectura?.auto === "credicoop" || c.api_banco === "credicoop") && c.lectura?.conectado ? "API" : c.lectura?.auto === "mp" && c.lectura?.conectado ? "API o captura" : "Captura / PDF / Excel"
              return (
                <button
                  key={c.cuenta_id}
                  onClick={() => elegir(c)}
                  disabled={!!trayendo}
                  className="flex items-center gap-3 rounded-lg border border-slate-200 px-3.5 py-3 text-left hover:border-azul-600 hover:bg-azul-50 disabled:opacity-60"
                >
                  <span className="w-36 truncate font-bold text-slate-900">{c.nombre}</span>
                  <span className="flex-1 text-[13px] text-slate-500">
                    Última actualización: <b className="text-slate-700">{c.ultima_lectura ? fechaHora(c.ultima_lectura) : "nunca"}</b>
                  </span>
                  {trayendo === c.cuenta_id ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">{api}</span>}
                </button>
              )
            })}
            <p className="mt-1 text-xs text-slate-500">
              Al actualizar, lo que ya estaba cargado se confirma solo y lo que nadie cargó aparece en la lista para registrarlo. Los impuestos y gastos del banco van a “Gastos bancarios”.
            </p>
          </div>
        </div>
      </div>
      {abierta && (
        <ActualizarBancoDialog
          open
          onOpenChange={(v) => { if (!v) setAbierta(null) }}
          cuentaId={abierta.cuenta_id}
          cuentaNombre={abierta.nombre}
          mp={abierta.lectura?.banco === "mp" ? { conectado: !!abierta.lectura?.conectado } : null}
          onSaved={() => { setAbierta(null); cargar(); onActualizado() }}
        />
      )}
    </>
  )
}
