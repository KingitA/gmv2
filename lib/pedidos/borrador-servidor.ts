/** La base todavía no tiene pedidos_borradores (20261216a sin correr). */
export function faltaTablaBorradores(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205")
}
