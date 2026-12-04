import { NextResponse } from "next/server"
import { ErrorInversiones, FaltaMigracionInversiones } from "./servidor"

/** Error de una ruta del módulo → JSON para la pantalla (503 si falta la migración, 422 si es un error de datos). */
export function errorJson(e: unknown) {
  if (e instanceof FaltaMigracionInversiones) return NextResponse.json({ error: e.message, falta_migracion: true }, { status: 503 })
  if (e instanceof ErrorInversiones) return NextResponse.json({ error: e.message }, { status: 422 })
  console.error("[inversiones]", e)
  return NextResponse.json({ error: (e as Error)?.message ?? "Error" }, { status: 500 })
}
