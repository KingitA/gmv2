import { SIN_VIAJE } from "../datasets"

/**
 * ¿A qué viaje va un pago ingresado desde "Pagos"? ÚNICO lugar donde se decide.
 * A ninguno, haya o no un viaje en curso: el pago no es de ese reparto. La plata física va a la única
 * billetera del chofer y se rinde TODA JUNTA (Juan, 14/12/2026): al cerrar el viaje en curso o, si no
 * hay, desde la billetera. Transferencias y echeq van a /caja.
 */
export const viajeDelPago = (_viajeActivoId: string | null | undefined): string => SIN_VIAJE
