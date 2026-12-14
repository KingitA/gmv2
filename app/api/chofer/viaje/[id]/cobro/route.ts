import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { cobrarChofer } from "@/lib/viajes/cobro-chofer"

// POST /api/chofer/viaje/[id]/cobro
// Registra un cobro del chofer con estado='pendiente_rendicion'.
// Crea imputaciones en estado='pendiente' - se confirman al aprobar la rendición.
//
// Con `clientes_extra` es un COBRO CONJUNTO (lib/cobranzas/cobro-conjunto.ts): los mismos medios
// de pago cubren a varios clientes; cada cliente lleva su propia selección (comprobantes, pedidos,
// 10 %, devoluciones) y queda UN pago por cliente bajo una cabecera `cobranzas`.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  const { id: viajeId } = await params
  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 })
  }
  // La lógica vive en lib/viajes/cobro-chofer.ts (compartida con el cobro sin viaje)
  return cobrarChofer(auth.user, viajeId, body)
}
