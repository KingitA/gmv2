import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { leerYAgregar, vistaPrevia } from "@/lib/inversiones/importacion"
import { errorJson } from "@/lib/inversiones/respuesta"

export const maxDuration = 120

/**
 * POST /api/finanzas/inversiones/importar — lee UNA captura / PDF / Excel / CSV de una cartera y la
 * suma a la importación en curso (FormData: file, cuenta_id, importacion_id?). No toca la cartera:
 * devuelve la vista previa (renglones, avisos, cambios detectados) para revisar y confirmar.
 * Las imágenes se mandan de a una y achicadas desde la pantalla (Vercel corta a los 4,5 MB).
 *
 * GET ?id= — vuelve a armar la vista previa de una importación abierta.
 */
export async function POST(request: NextRequest) {
  const auth = await requirePermiso("inversiones")
  if (auth.error) return auth.error
  try {
    const fd = await request.formData()
    const file = fd.get("file") as File | null
    const cuentaId = String(fd.get("cuenta_id") ?? "")
    if (!file || !cuentaId) return NextResponse.json({ error: "Falta el archivo o la cartera" }, { status: 400 })
    const vista = await leerYAgregar(createAdminClient(), { cuentaId, importacionId: (fd.get("importacion_id") as string) || null, archivo: file, usuarioId: auth.user.id })
    return NextResponse.json(vista)
  } catch (e) {
    return errorJson(e)
  }
}

export async function GET(request: NextRequest) {
  const auth = await requirePermiso("inversiones")
  if (auth.error) return auth.error
  const id = request.nextUrl.searchParams.get("id")
  if (!id) return NextResponse.json({ error: "Falta id" }, { status: 400 })
  try {
    return NextResponse.json(await vistaPrevia(createAdminClient(), id))
  } catch (e) {
    return errorJson(e)
  }
}

