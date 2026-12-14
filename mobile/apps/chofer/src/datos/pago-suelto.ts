import { SIN_VIAJE } from "../datasets"

/**
 * ¿A qué viaje va un pago ingresado desde "Pagos"? ÚNICO lugar donde se decide.
 * Sin viaje en curso: a ninguno (la plata física queda en la billetera y se rinde aparte).
 * CON viaje en curso: PENDIENTE de que lo defina Juan (preguntado el 14/12/2026). Mientras tanto queda
 * aparte, que es lo que dice la pantalla ("fuera de viaje").
 */
export const viajeDelPago = (_viajeActivoId: string | null | undefined): string => SIN_VIAJE
