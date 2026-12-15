// Quién está cargando un pedido de un cliente con DOS vendedores (Juan, 15/12/2026).
import { capturaActual } from "@/lib/mobile/contexto-captura"
import { ErrorReglaPedido } from "@/lib/pedidos/errores"

/** Vendedor que está cargando desde la app, solo en clientes compartidos. null = como siempre. */
export const vendedorQueCarga = (): string | null => capturaActual()?.vendedorId ?? null

/**
 * La web del vendedor muestra y graba la cantidad ENTERA del renglón: en un pedido de dos
 * vendedores pisaría lo del otro. Ahí se carga solo desde la app; la oficina puede siempre.
 */
export async function exigirCargaDesdeLaApp(supabase: any, pedidoId: string): Promise<void> {
  if (capturaActual()?.localId) return
  const { data: pedido } = await supabase.from("pedidos").select("vendedor2_id").eq("id", pedidoId).maybeSingle()
  if (pedido?.vendedor2_id) await exigirOficina(supabase)
}

/** Igual que la anterior, al CREAR: desde la web saldría un segundo pedido para el mismo cliente. */
export async function exigirAltaDesdeLaApp(supabase: any, cliente: { vendedor2_id?: string | null }): Promise<void> {
  if (cliente.vendedor2_id && !capturaActual()?.localId) await exigirOficina(supabase)
}

async function exigirOficina(supabase: any): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return
  const { data } = await supabase.from("usuarios_roles").select("roles(nombre)").eq("usuario_id", user.id)
  const roles = (data || []).map((r: any) => r.roles?.nombre).filter(Boolean)
  if (roles.length && roles.every((r: string) => r === "vendedor" || r === "viajante")) {
    throw new ErrorReglaPedido("Este cliente lo comparten dos vendedores: cargá y modificá el pedido desde la app.")
  }
}
