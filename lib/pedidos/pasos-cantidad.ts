// Cantidades al cargar un pedido: mínimo por fracción, bultos y botones + / −. Lo comparten la
// app del vendedor (alias `@gm/vendedor`) y el mostrador del ERP, para que se cargue igual en
// los dos. Módulo PURO (sin imports: entra en el paquete de la app).

/**
 * Cantidad mínima de un artículo = su FRACCIÓN (Juan, 03/11/2026: no es lo mismo, pero se usa
 * así). Fracción 12 ⇒ anotar 6 sube a 12; sin fracción (o 1) cualquier cantidad.
 */
export const minimoDe = (a: { cantidad_fraccion?: number | null } | null | undefined): number =>
  Number(a?.cantidad_fraccion) > 1 ? Math.trunc(Number(a!.cantidad_fraccion)) : 1

/**
 * Botón "+" del catálogo (Juan, 09/12/2026): salta de a una fracción (o de a un bulto si está
 * tildado "bultos"). Vacío o 0 ⇒ la primera fracción/bulto; con unidades ⇒ una más.
 */
export const pasoMas = (a: { cantidad_fraccion?: number | null; unidades_por_bulto?: number | null }, bultos: boolean): number =>
  bultos && Number(a.unidades_por_bulto) > 1 ? Math.trunc(Number(a.unidades_por_bulto)) : minimoDe(a)

export const sumarPaso = (actual: number, paso: number): number => (actual > 0 ? actual : 0) + Math.max(1, paso)

/**
 * Botón "−" (Juan, 09/12/2026): resta de a una fracción (o bulto) sin bajar de la primera
 * fracción/bulto; para sacar el artículo está el 🗑.
 */
export const restarPaso = (actual: number, paso: number): number => Math.max(Math.max(1, paso), actual - Math.max(1, paso))

/** Unidades a sumar para que la línea (lo que ya tenía + lo nuevo) llegue al mínimo. */
export const aSumarConMinimo = (yaTenia: number, nuevas: number, minimo: number): number =>
  Math.max(nuevas, minimo - yaTenia)
