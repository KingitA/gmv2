/**
 * Quién está del otro lado de cada movimiento de MercadoPago. SOLO SERVIDOR.
 *
 * Lo que da MP en el reporte (con las columnas de prepararReporteMP):
 *  - lo que entra desde otra cuenta MP o por QR: nombre y CUIT de quien paga;
 *  - lo que sale a un banco (payout): solo el CBU de destino → se busca en proveedores, en las
 *    cuentas propias y en los pagadores conocidos; si no está, se muestra el banco y el final;
 *  - lo que sale a otra cuenta MP (payment): el "pagador" somos nosotros; el destino es el usuario
 *    de MP que cobró (se consulta el pago);
 *  - lo que entra desde otro banco: MP NO informa quién transfirió.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import type { FilaLeida, Lectura } from "@/lib/bancos/lectura/tipos"
import { normalizarCuit } from "@/lib/formato"

type Fila = Record<string, any>

/** Entidad por los 3 primeros dígitos del CBU (las más usadas). */
const BANCOS: Record<string, string> = {
  "007": "Galicia", "011": "Nación", "014": "Provincia", "015": "ICBC", "017": "BBVA", "027": "Supervielle",
  "029": "Ciudad", "034": "Patagonia", "044": "Hipotecario", "072": "Santander", "143": "Brubank",
  "191": "Credicoop", "247": "Roela", "285": "Macro", "299": "Comafi", "322": "BIND", "384": "Ualá", "453": "Naranja X",
}
export function cuentaCorta(cbu: string): string {
  const banco = cbu.startsWith("0000003") ? "MercadoPago" : cbu.startsWith("000") ? "billetera" : BANCOS[cbu.slice(0, 3)]
  return `Cuenta ${banco ? `${banco} ` : ""}terminada en ${cbu.slice(-4)}`
}

async function mpJson(url: string, token: string): Promise<Fila | null> {
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(8000) })
    return r.ok ? ((await r.json()) as Fila) : null
  } catch { return null }
}

/** Usuario de MP que cobró un pago nuestro ("TYLFOT"), o lo que se pagó ("Osecac"). */
async function destinoDePago(id: string, token: string, usuarios: Map<string, string | null>): Promise<string | null> {
  if (!/^\d+$/.test(id)) return null
  const p = await mpJson(`https://api.mercadopago.com/v1/payments/${id}`, token)
  if (!p) return null
  const que = String(p.description ?? "").trim()
  if (que && p.operation_type !== "money_transfer") return que.slice(0, 80)
  const cobrador = String(p.collector?.id ?? p.collector_id ?? "")
  if (!/^\d+$/.test(cobrador)) return que || null
  if (!usuarios.has(cobrador)) {
    const u = await mpJson(`https://api.mercadolibre.com/users/${cobrador}`, token)
    usuarios.set(cobrador, u?.nickname ? String(u.nickname) : null)
  }
  const apodo = usuarios.get(cobrador)
  return apodo ? `${apodo} (usuario MP)` : null
}

type Dueno = { nombre: string; cuit: string | null }

/**
 * De quién es cada CBU: cuenta propia, proveedor (ficha), pagador de un cliente, o lo que escribió
 * la oficina la última vez que registró un movimiento a esa misma cuenta.
 */
async function duenosDeCbu(db: SupabaseClient, cbus: string[]): Promise<Map<string, Dueno>> {
  const por = new Map<string, Dueno>()
  if (!cbus.length) return por
  const [antes, pag, prov, propias] = await Promise.all([
    db.from("banco_extractos_movimientos").select("contraparte_cbu, fecha, kardex_contable(concepto)")
      .in("contraparte_cbu", cbus).not("kardex_id", "is", null).not("estado_matching", "in", "(PENDIENTE,SUGERIDO,IGNORADO)").order("fecha").limit(1000),
    db.from("clientes_pagadores").select("cbu, pagador_nombre, pagador_cuit").in("cbu", cbus),
    db.from("proveedores").select("cbu, nombre, cuit").in("cbu", cbus),
    db.from("cuentas_bancarias").select("cbu, nombre").in("cbu", cbus),
  ])
  for (const r of [antes, pag, prov, propias]) if (r.error) console.warn("[bancos] MP: no se pudo buscar el CBU", r.error.message)
  // El último gana: cuenta propia > proveedor > pagador de un cliente > lo registrado antes
  for (const x of (antes.data ?? []) as Fila[]) {
    const k = Array.isArray(x.kardex_contable) ? x.kardex_contable[0] : x.kardex_contable
    const concepto = String(k?.concepto ?? "").trim()
    if (concepto && !/^(cuenta |transferencia|banco|extracto|pago .* — )/i.test(concepto)) por.set(x.contraparte_cbu, { nombre: concepto.slice(0, 80), cuit: null })
  }
  for (const x of (pag.data ?? []) as Fila[]) if (x.pagador_nombre) por.set(x.cbu, { nombre: x.pagador_nombre, cuit: x.pagador_cuit ?? null })
  for (const x of (prov.data ?? []) as Fila[]) por.set(x.cbu, { nombre: x.nombre, cuit: normalizarCuit(x.cuit) })
  for (const x of (propias.data ?? []) as Fila[]) por.set(x.cbu, { nombre: `Cuenta propia ${x.nombre}`, cuit: null })
  return por
}

/**
 * Repasa los movimientos sin resolver que siguen como "Cuenta … terminada en …": si ahora se sabe
 * de quién es el CBU (se cargó en el proveedor o se registró otro a la misma cuenta), pone el nombre.
 */
export async function repasarCuentas(db: SupabaseClient, cuentaId: string): Promise<number> {
  const { data, error } = await db.from("banco_extractos_movimientos").select("id, contraparte_cbu")
    .eq("cuenta_bancaria_id", cuentaId).in("estado_matching", ["PENDIENTE", "SUGERIDO"])
    .not("contraparte_cbu", "is", null).like("contraparte_nombre", "Cuenta %terminada en %").limit(1000)
  if (error) throw new Error(error.message)
  const filas = (data ?? []) as Fila[]
  const duenos = await duenosDeCbu(db, [...new Set(filas.map((f) => String(f.contraparte_cbu)))])
  let n = 0
  for (const [cbu, d] of duenos) {
    const ids = filas.filter((f) => f.contraparte_cbu === cbu).map((f) => f.id)
    const { error: e } = await db.from("banco_extractos_movimientos").update({ contraparte_nombre: d.nombre, ...(d.cuit ? { contraparte_cuit: d.cuit } : {}) }).in("id", ids)
    if (e) console.warn("[bancos] MP: repaso de cuentas", e.message)
    else n += ids.length
  }
  return n
}

/** Completa las contrapartes que el reporte solo trae como CBU, CUIT suelto o número de pago. */
export async function completarNombresMP(db: SupabaseClient, token: string, lectura: Lectura): Promise<void> {
  const filas = lectura.filas
  const cbus = [...new Set(filas.map((f) => f.contraparte_cbu).filter((x): x is string => !!x))]
  const porCbu = await duenosDeCbu(db, cbus)
  for (const f of filas) {
    if (!f.contraparte_cbu) continue
    const q = porCbu.get(f.contraparte_cbu)
    f.contraparte_nombre = q?.nombre ?? cuentaCorta(f.contraparte_cbu)
    if (q?.cuit) f.contraparte_cuit = q.cuit
  }

  const salidas = filas.filter((f): f is FilaLeida & { referencia: string } =>
    Number(f.monto) < 0 && !f.contraparte_nombre && !!f.referencia && f.concepto === "Pago con MercadoPago")
  const usuarios = new Map<string, string | null>()
  for (let i = 0; i < salidas.length; i += 8) {
    await Promise.all(salidas.slice(i, i + 8).map(async (f) => { f.contraparte_nombre = (await destinoDePago(f.referencia, token, usuarios)) ?? "" }))
  }
}
