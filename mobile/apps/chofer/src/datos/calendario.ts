// Calendario de "Mis viajes": las cuentas del mes son las mismas de la app Vendedor (puras, sin UI).
export { DIAS_CORTOS, mesDe, nombreMes, semanasDelMes, sumarMeses, viajeEnDia, viajeEnMes } from "../../../vendedor/src/datos/calendario"
import { mesDe, sumarMeses } from "../../../vendedor/src/datos/calendario"

/** Del viaje más viejo al más lejano programado; siempre, al menos, el mes pasado y el que viene. */
export function limitesCalendario(viajes: Array<{ fecha: string; fecha_fin: string }>, hoy: string): { desde: string; hasta: string } {
  const actual = mesDe(hoy)
  const desdes = [sumarMeses(actual, -1), ...viajes.map((v) => mesDe(v.fecha))].sort()
  const hastas = [sumarMeses(actual, 1), ...viajes.map((v) => mesDe(v.fecha_fin))].sort()
  return { desde: desdes[0]!, hasta: hastas[hastas.length - 1]! }
}
