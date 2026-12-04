import { createHash } from "crypto"
import { NextRequest, NextResponse } from "next/server"
import { requirePermiso } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { errorJson } from "@/lib/inversiones/respuesta"

/** POST /api/finanzas/inversiones/comprobante — guarda un comprobante de una operación manual (bucket privado) → { path }. */
export async function POST(request: NextRequest) {
  const auth = await requirePermiso("inversiones")
  if (auth.error) return auth.error
  try {
    const fd = await request.formData()
    const file = fd.get("file") as File | null
    if (!file) return NextResponse.json({ error: "Falta el archivo" }, { status: 400 })
    if (file.size > 4_000_000) return NextResponse.json({ error: "El archivo pesa más de 4 MB" }, { status: 400 })
    const buffer = Buffer.from(await file.arrayBuffer())
    const sha = createHash("sha256").update(buffer).digest("hex").slice(0, 16)
    const path = `comprobantes/${sha}-${(file.name || "comprobante").replace(/[^\w.\-]+/g, "_")}`
    const { error } = await createAdminClient().storage.from("inversiones").upload(path, buffer, { contentType: file.type || undefined, upsert: true })
    if (error) throw new Error(error.message)
    return NextResponse.json({ path })
  } catch (e) {
    return errorJson(e)
  }
}
