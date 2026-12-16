/** fetch + JSON que tira un error con el mensaje del servidor. */
export async function pedirJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init)
  const cuerpo = await r.json().catch(() => null)
  if (!r.ok || cuerpo === null) throw Object.assign(new Error(cuerpo?.error || "No se pudo conectar con el sistema"), { status: r.status })
  return cuerpo
}
