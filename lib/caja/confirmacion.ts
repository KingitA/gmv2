// ─── Caja del día: cómo se confirma cada movimiento (dueño 10/12/2026) ─────────────────────────
// Todo movimiento se CARGA (vendedor, mostrador, caja, orden de pago, banco) y después se CONFIRMA
// una sola vez, por una de estas vías:
//   · arqueo    efectivo y cheques físicos de la caja chica (cierre diario)
//   · rendicion efectivo y cheques físicos que traen viajantes / choferes (caja grande)
//   · banco     transferencias, echeqs, débitos y movimientos con bancos o la Bolsa: lo confirma la
//               API del banco o la captura / extracto cuando aparece el movimiento
//   · a mano    siempre posible; queda a nombre de quien lo confirmó
// Lo confirmado no se vuelve a confirmar (kardex.verificado / pago confirmado / vínculo con el banco).
//
// Para el libro (kardex) "confirmado" = kardex_contable.verificado. Los cobros siguen su propio
// circuito (pagos_clientes pendiente → confirmado). Antes del corte todo cuenta como confirmado:
// el control nuevo arranca el día que se puso en marcha, sin arrastrar el historial.

export const CORTE_CAJA = "2026-12-09"

export type EstadoCaja = "ok" | "pend" | "firma" | "sin" | "imputar" | "plata"
export type ViaConfirmacion = "arqueo" | "rendicion" | "banco" | "manual" | "devolucion"

export const COMO_SE_CONFIRMA: Record<ViaConfirmacion, string> = {
  arqueo: "con el arqueo de caja chica",
  rendicion: "al cerrar la rendición",
  banco: "cuando lo ve el banco (API o captura)",
  manual: "a mano",
  devolucion: "cuando el depósito la recibe y se hace la nota de crédito",
}

/** Cuentas que se controlan contra un banco (API / captura / extracto). La Bolsa también. */
export const esCuentaBanco = (tipo?: string | null) => tipo === "BANCO" || tipo === "INVERSION"

interface KardexMin {
  tipo_movimiento: string
  origen_tipo: string | null
  origen_id: string | null
  destino_tipo: string | null
  destino_id: string | null
  verificado: boolean | null
  fecha: string
  metodo?: string | null
}

/**
 * Estado de una línea del libro que NO es un cobro (pagos a proveedores, egresos, movimientos entre
 * cuentas). `firma`: la orden de pago espera la firma en el banco.
 */
export function estadoKardex(k: KardexMin, cajaChicaId: string | null, firmaPendiente = false): { estado: EstadoCaja; via: ViaConfirmacion | null } {
  if (k.verificado) return { estado: "ok", via: null }
  if (k.fecha.slice(0, 10) < CORTE_CAJA) return { estado: "ok", via: null }
  if (!["PAGO_PROVEEDOR", "TRANSFERENCIA_INTERNA", "EGRESO_GENERAL"].includes(k.tipo_movimiento)) return { estado: "ok", via: null }
  // Reversas de una orden de pago anulada: informativas
  if (k.tipo_movimiento === "PAGO_PROVEEDOR" && k.origen_tipo === "PROVEEDOR") return { estado: "ok", via: null }
  const tocaChica = !!cajaChicaId && ((k.origen_tipo === "CAJA" && k.origen_id === cajaChicaId) || (k.destino_tipo === "CAJA" && k.destino_id === cajaChicaId))
  const tocaBanco = esCuentaBanco(k.origen_tipo) || esCuentaBanco(k.destino_tipo)
  if (firmaPendiente) return { estado: "firma", via: "banco" }
  if (tocaBanco) return { estado: "pend", via: "banco" }
  if (tocaChica) return { estado: "pend", via: "arqueo" }
  // Caja grande, billeteras, cartera de cheques: no se controlan (dueño 10/12)
  return { estado: "ok", via: null }
}
