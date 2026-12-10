// Tipos compartidos de la Caja del día (lo que devuelve GET /api/caja)

export type EstadoCaja = "ok" | "pend" | "firma" | "sin" | "imputar" | "plata"

export interface BancoMov {
  movimiento_id: string
  cuenta_bancaria_id: string
  cuenta: string
  monto: number
  nombre: string | null
  cuit: string | null
  concepto: string | null
  tipo: "credito_cliente" | "otro"
  propuesta: { pago_id: string; detalle_id: string; cliente_id: string; cliente: string; por: string } | null
  sugerencias: { cliente_id: string; nombre: string; localidad: string | null; por: string }[]
  informadas: { pago_id: string; detalle_id: string; cliente: string; fecha: string; banco: string }[]
}

export interface FilaCaja {
  id: string
  fuente: "kardex" | "pago" | "rendicion" | "banco" | "cargo" | "devolucion" | "vep"
  categoria: "cobro" | "transferencia" | "echeq" | "proveedor" | "rendicion" | "interno" | "gasto" | "devolucion"
  hora: string | null
  fecha: string
  quien: string
  sub: string
  medio: string
  entrada: number | null
  salida: number | null
  neutro: number | null
  estado: { tipo: "ok" | "info" | "accion" | "esperando" | "error"; texto: string }
  est: EstadoCaja
  via: "arqueo" | "rendicion" | "banco" | "manual" | "devolucion" | null
  como: string | null
  cuenta_txt: string
  forma: string
  cargo: string | null
  desde_donde: string | null
  num: string | null
  cuentas: string[]
  kardex_id?: string | null
  cliente_id?: string | null
  pago_id?: string | null
  rendicion_id?: string | null
  orden_pago_id?: string | null
  confirmable?: boolean
  detalles_resumen?: { tipo: string; monto: number; color?: string | null; descripcion: string }[]
  requiere_color?: boolean
  observaciones?: string | null
  sin_imputaciones?: boolean
  imputable?: boolean
  imputacion_disponible?: number
  banco?: "confirmada" | "no_aparecio"
  banco_mov?: BancoMov
  cargo_mov_id?: string
  /** Devoluciones (de /api/pendientes) */
  devolucion_id?: string
}

export interface FeedCaja {
  fecha: string
  corte: string
  filas: FilaCaja[]
  pendientes: FilaCaja[]
  rendiciones_abiertas: FilaCaja[]
  totales: { entrada: number; salida: number }
  arqueo: { caja_chica_id: string | null; caja_chica_nombre: string | null; efectivo_esperado: number }
}

export const ETIQUETA_ESTADO: Record<EstadoCaja, { texto: string; cls: string }> = {
  ok: { texto: "Confirmado", cls: "bg-green-100 text-green-700" },
  pend: { texto: "Pendiente", cls: "bg-amber-100 text-amber-800" },
  firma: { texto: "Pendiente de firma", cls: "bg-blue-100 text-blue-700" },
  sin: { texto: "Nadie lo cargó", cls: "bg-red-100 text-red-700" },
  imputar: { texto: "Falta imputar", cls: "bg-purple-100 text-purple-700" },
  plata: { texto: "Esperando la plata", cls: "bg-amber-100 text-amber-800" },
}

/** Monto con signo para la lista: entra (+), sale (−) o neutro (movimiento entre cuentas). */
export function montoDe(f: FilaCaja): { valor: number; signo: "+" | "−" | "" } {
  if (f.entrada != null) return { valor: f.entrada, signo: "+" }
  if (f.salida != null) return { valor: f.salida, signo: "−" }
  return { valor: f.neutro ?? 0, signo: "" }
}
