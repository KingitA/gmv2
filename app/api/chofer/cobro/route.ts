import { NextRequest, NextResponse } from "next/server"
import { checkUserRole, requireAuth } from "@/lib/auth"
import { cobrarChofer } from "@/lib/viajes/cobro-chofer"

// POST /api/chofer/cobro — cobro del chofer SIN viaje (app → Pagos → Ingresar pago, 14/12/2026).
// Mismo cuerpo y mismas reglas que /api/chofer/viaje/[id]/cobro (lib/viajes/cobro-chofer.ts).
// Sin viaje no hay tripulación que validar: se exige el rol.
export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth.error) return auth.error
  if (!(await checkUserRole(auth.user.id, ["chofer", "admin"]))) return NextResponse.json({ error: "No autorizado" }, { status: 403 })
  let body: any
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 })
  }
  return cobrarChofer(auth.user, null, body)
}
