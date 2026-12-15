// Dos vendedores en un mismo pedido (Juan, 15/12/2026). Cada renglón guarda cuánto cargó cada
// uno en pedidos_detalle.vendedores = {"<vendedor_id>": cantidad}; la suma es siempre la cantidad
// del renglón (la cuida la base: 20261215b_dos_vendedores.sql). NULL = todo del vendedor del pedido.
// Módulo PURO: lo usan el kardex, las pantallas y la app.

export type Partes = Record<string, number>

interface Renglon {
  cantidad?: number | string | null
  vendedores?: Partes | null
}

/** Cuánto cargó cada vendedor en el renglón. */
export function partesDe(d: Renglon, vendedorPedido: string | null): Partes {
  const out: Partes = {}
  for (const [id, n] of Object.entries(d.vendedores ?? {})) if (Number(n) > 0) out[id] = Number(n)
  if (Object.keys(out).length) return out
  const cantidad = Number(d.cantidad) || 0
  return vendedorPedido && cantidad > 0 ? { [vendedorPedido]: cantidad } : {}
}

/** Lo que cargaron estos vendedores (un usuario puede tener varios códigos). */
export function parteDe(d: Renglon, vendedorIds: readonly string[], vendedorPedido: string | null): number {
  const p = partesDe(d, vendedorPedido)
  return redondear(vendedorIds.reduce((s, id) => s + (p[id] ?? 0), 0))
}

const redondear = (n: number) => Math.round(n * 10_000) / 10_000

/**
 * Reparte `total` según los pesos, sin perder ni inventar nada: la suma es exactamente `total`.
 * Con cantidades enteras reparte unidades enteras (lo que sobra, al de mayor resto).
 */
export function repartir(total: number, pesos: Partes): Partes {
  const filas = Object.entries(pesos).filter(([, n]) => n > 0).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
  const suma = filas.reduce((s, [, n]) => s + n, 0)
  if (!(total > 0) || !(suma > 0)) return {}
  const paso = Number.isInteger(total) && filas.every(([, n]) => Number.isInteger(n)) ? 1 : 0.0001
  const partes = filas.map(([id, n]) => {
    const exacta = (total * n) / suma
    const base = redondear(Math.floor(exacta / paso + 1e-9) * paso)
    return { id, base, resto: exacta - base }
  })
  let falta = Math.round((total - partes.reduce((s, p) => s + p.base, 0)) / paso)
  for (const p of [...partes].sort((a, b) => b.resto - a.resto)) {
    if (falta <= 0) break
    p.base = redondear(p.base + paso)
    falta--
  }
  return Object.fromEntries(partes.filter((p) => p.base > 0).map((p) => [p.id, p.base]))
}

interface RenglonKardex extends Renglon {
  es_bonificado?: boolean | null
  subtotal?: number | string | null
  bonif_merc_origen?: string | null
}

/**
 * De quién es cada renglón, para el kardex y la comisión. Lo vendido va a quien lo cargó; lo
 * regalado (comisión negativa) se reparte según lo que cada uno vendió en el cupo que lo generó.
 */
export function duenosDelRenglon<T extends RenglonKardex>(detalle: T[], vendedorPedido: string | null): Map<T, Partes> {
  const ventas = detalle.filter((d) => !d.es_bonificado)
  const out = new Map<T, Partes>(ventas.map((d) => [d, partesDe(d, vendedorPedido)]))
  const montos = (filas: T[]) => {
    const m: Partes = {}
    for (const d of filas) for (const [id, n] of Object.entries(repartir(Number(d.subtotal) || 0, out.get(d) ?? {}))) m[id] = (m[id] ?? 0) + n
    return m
  }
  for (const d of detalle) {
    if (!d.es_bonificado) continue
    const delCupo = montos(ventas.filter((v) => !!d.bonif_merc_origen && v.bonif_merc_origen === d.bonif_merc_origen))
    const m = Object.keys(delCupo).length ? delCupo : montos(ventas)
    out.set(d, Object.keys(m).length ? m : vendedorPedido ? { [vendedorPedido]: 1 } : {})
  }
  return out
}
