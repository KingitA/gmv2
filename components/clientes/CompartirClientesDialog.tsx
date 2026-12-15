"use client"

import { useMemo, useState } from "react"
import { Users, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select-buscable"
import { createClient } from "@/lib/supabase/client"
import { entero } from "@/lib/formato"

interface ClienteCompartible {
  id: string
  vendedor_id: string | null
  vendedor2_id?: string | null
}

/**
 * Dos vendedores comparten los clientes de la lista (filtrada por zona, por ejemplo): a los de
 * uno se les pone el otro como segundo vendedor. Los clientes de otros vendedores no se tocan.
 */
export function CompartirClientesDialog({ clientes, vendedores, filtrado, onListo }: {
  clientes: ClienteCompartible[]
  vendedores: Array<{ id: string; nombre: string }>
  /** Sin filtros sería la cartera entera: se pide filtrar antes */
  filtrado: boolean
  onListo: () => void
}) {
  const [abierto, setAbierto] = useState(false)
  const [a, setA] = useState("")
  const [b, setB] = useState("")
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const plan = useMemo(() => {
    if (!a || !b || a === b) return null
    const deA = clientes.filter((c) => c.vendedor_id === a)
    const deB = clientes.filter((c) => c.vendedor_id === b)
    const cambian = [
      { principal: a, segundo: b, ids: deA.filter((c) => c.vendedor2_id !== b).map((c) => c.id) },
      { principal: b, segundo: a, ids: deB.filter((c) => c.vendedor2_id !== a).map((c) => c.id) },
    ]
    return {
      cambian,
      total: cambian[0].ids.length + cambian[1].ids.length,
      pisados: [...deA, ...deB].filter((c) => c.vendedor2_id && c.vendedor2_id !== a && c.vendedor2_id !== b).length,
      ajenos: clientes.length - deA.length - deB.length,
    }
  }, [a, b, clientes])

  async function guardar() {
    if (!plan) return
    setGuardando(true)
    setError(null)
    const supabase = createClient()
    try {
      for (const { principal, segundo, ids } of plan.cambian) {
        for (let i = 0; i < ids.length; i += 50) {
          const { error } = await supabase.from("clientes").update({ vendedor2_id: segundo }).eq("vendedor_id", principal).in("id", ids.slice(i, i + 50))
          if (error) throw error
        }
      }
      setAbierto(false)
    } catch (e: any) {
      setError(`No se terminó de guardar: ${e?.message || e}. Volvé a intentar: sigue con los que faltan.`)
    } finally {
      setGuardando(false)
      onListo()
    }
  }

  const selector = (label: string, valor: string, cambiar: (v: string) => void, otro: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Select value={valor} onValueChange={cambiar}>
        <SelectTrigger><SelectValue placeholder="Elegí un vendedor" /></SelectTrigger>
        <SelectContent>
          {vendedores.filter((v) => v.id !== otro).map((v) => <SelectItem key={v.id} value={v.id}>{v.nombre}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )

  return (
    <Dialog open={abierto} onOpenChange={(v) => { if (!guardando) { setAbierto(v); setError(null) } }}>
      <DialogTrigger asChild>
        <Button variant="outline" className="gap-2" disabled={!filtrado || clientes.length === 0}
          title={filtrado ? undefined : "Filtrá primero, por ejemplo por zona"}>
          <Users className="h-4 w-4" />
          Compartir
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Compartir clientes entre dos vendedores</DialogTitle>
          <DialogDescription>
            Sobre los {entero(clientes.length)} clientes que se ven en la lista. Los dos van a poder cargar en un mismo pedido, y cada uno cobra comisión por lo que carga.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          {selector("Un vendedor", a, setA, b)}
          {selector("El otro", b, setB, a)}
        </div>
        {plan && (
          <div className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              {plan.total === 0 ? "No hay clientes para cambiar." : `Se comparten ${entero(plan.total)} cliente${plan.total !== 1 ? "s" : ""}.`}
            </p>
            {plan.ajenos > 0 && <p className="text-muted-foreground">{entero(plan.ajenos)} son de otro vendedor o no tienen: no se tocan.</p>}
            {plan.pisados > 0 && <p className="text-amber-700">{entero(plan.pisados)} ya tenían otro segundo vendedor: se reemplaza.</p>}
          </div>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setAbierto(false)} disabled={guardando}>Cancelar</Button>
          <Button onClick={guardar} disabled={guardando || !plan || plan.total === 0} className="gap-2">
            {guardando && <Loader2 className="h-4 w-4 animate-spin" />}
            Compartir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
