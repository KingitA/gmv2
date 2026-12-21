"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { CargaProgreso } from "@/components/ui/carga-progreso"
import { useConfirmar } from "@/components/ui/confirmar"
import { borrarDePc, leerDePc, recordarUsuario, unirBorradores, usuarioDePc, type BorradorMostrador, type ClienteMostrador } from "@/lib/pedidos/borrador-mostrador"
import { ElegirCliente } from "@/components/pedidos/toma/ElegirCliente"
import { TomarPedido } from "@/components/pedidos/toma/TomarPedido"
import { pedirJson } from "@/components/pedidos/toma/red"

const nuevo = (cliente: ClienteMostrador): BorradorMostrador => ({
  id: crypto.randomUUID(), cliente, items: [], form: null, alcance: null, contadoTodo: null,
  entrega: cliente.condicion_entrega || "", observaciones: "", actualizadoAt: new Date().toISOString(),
})
// El borrador abierto va en la dirección: recargar la página sigue en el mismo pedido
const enDireccion = (id: string | null) => window.history.replaceState(null, "", id ? `?b=${id}` : window.location.pathname)

// Pedido por mostrador: misma forma de levantar el pedido que la app de los vendedores
// (16/12/2026). Todo lo cargado queda en un borrador: lib/pedidos/borrador-mostrador.ts.
export default function PedidoMostradorPage() {
  const [uid, setUid] = useState<string | null>(null)
  const [borradores, setBorradores] = useState<BorradorMostrador[] | null>(null)
  const [avisoCopia, setAvisoCopia] = useState<string | null>(null)
  const [activo, setActivo] = useState<BorradorMostrador | null>(null)
  const pedido = useRef<string | null>(null)
  const { confirmar, dialogo } = useConfirmar()

  useEffect(() => {
    pedido.current = new URLSearchParams(window.location.search).get("b")
  }, [])

  const cargar = useCallback(async () => {
    // El usuario lo dice el servidor; sin internet, el último que usó esta PC
    let quien = usuarioDePc()
    let lista: BorradorMostrador[]
    try {
      const r = await pedirJson<{ usuario: string; borradores: BorradorMostrador[]; cerrados: string[] }>(
        "/api/mostrador/borradores", { signal: AbortSignal.timeout(10_000) })
      quien = r.usuario
      recordarUsuario(quien)
      for (const id of r.cerrados) borrarDePc(quien, id)
      lista = unirBorradores(leerDePc(quien), r.borradores, r.cerrados)
      setAvisoCopia(null)
    } catch (e: any) {
      lista = unirBorradores(leerDePc(quien), [])
      setAvisoCopia(`Solo se ven los pedidos sin terminar de esta PC (${e?.message || "sin conexión"}).`)
    }
    setUid(quien)
    setBorradores(lista)
    const seguir = pedido.current && lista.find((b) => b.id === pedido.current)
    pedido.current = null
    if (seguir) setActivo(seguir)
  }, [])
  useEffect(() => { if (!activo) void cargar() }, [cargar, activo])

  const abrir = (b: BorradorMostrador) => { enDireccion(b.id); setActivo(b) }
  const elegir = async (c: ClienteMostrador) => {
    const pendiente = borradores?.find((b) => b.cliente.id === c.id)
    if (pendiente && (await confirmar({
      titulo: `${c.nombre} tiene un pedido sin terminar`,
      detalle: `Tiene ${pendiente.items.length} artículos cargados. Si empezás otro, ese queda guardado igual.`,
      confirmar: "Seguir ese", cancelar: "Empezar otro",
    }))) abrir(pendiente)
    else abrir(nuevo(c))
  }
  const descartar = async (b: BorradorMostrador) => {
    if (!(await confirmar({ titulo: "¿Descartar este pedido?", detalle: `Se borra lo cargado para ${b.cliente.nombre} (${b.items.length} artículos).`, confirmar: "Descartar", peligro: true }))) return
    try {
      await pedirJson(`/api/mostrador/borradores?id=${b.id}`, { method: "DELETE" })
      borrarDePc(uid!, b.id)
      setBorradores((l) => (l || []).filter((x) => x.id !== b.id))
    } catch (e: any) {
      setAvisoCopia(`No se pudo descartar: ${e.message}`)
    }
  }

  if (activo && uid) {
    return <TomarPedido key={activo.id} uid={uid} inicial={activo} onVolver={() => { enDireccion(null); setBorradores(null); setActivo(null) }} />
  }
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b bg-white shadow-sm">
        <div className="mx-auto flex max-w-[1600px] items-center gap-4 px-4 py-3 lg:px-6">
          <Link href="/clientes-pedidos" aria-label="Volver a Pedidos" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"><ArrowLeft className="h-5 w-5" /></Link>
          <h1 className="text-lg font-bold text-slate-900">Pedido por mostrador</h1>
        </div>
      </header>
      <main className="px-4 py-6 lg:px-6">
        {borradores === null
          ? <CargaProgreso compacto className="mx-auto max-w-sm py-2" />
          : <ElegirCliente borradores={borradores} avisoCopia={avisoCopia} onElegir={elegir} onSeguir={abrir} onDescartar={descartar} />}
      </main>
      {dialogo}
    </div>
  )
}
