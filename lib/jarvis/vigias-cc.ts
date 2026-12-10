/**
 * Vigía de CUENTAS CORRIENTES (dueño 10/12/2026: reemplaza la pantalla "Control de cuentas
 * corrientes"). Mismas reglas que el resto (lib/jarvis/vigias.ts): solo lee, sin IA; el aviso va a
 * "Lo que Jarvis notó" y se cierra solo cuando ya no hay descuadres.
 *
 * Compara, por cliente, el saldo del libro mayor con el saldo por documentos menos la plata a cuenta
 * (vista v_cc_reconciliacion). En un sistema sano da 0 en todos: cualquier diferencia es un asiento
 * faltante, una imputación rota o un ajuste mal hecho. Se descartan los empleados y los ajustes de
 * apertura (lib/cuenta-corriente/descuadres).
 */
import { pesosCorto } from "@/lib/playroom/bloques"
import { descuadresReales } from "@/lib/cuenta-corriente/descuadres"
import type { Candidato, Vigia } from "./vigias"

const lista = (xs: string[], max = 3) => (xs.length <= max ? xs.join(", ") : `${xs.slice(0, max).join(", ")} y ${xs.length - max} más`)

const cuentasCorrientes: Vigia = async (db) => {
  const { data, error } = await db.from("v_cc_reconciliacion").select("cliente_id, cliente_nombre, saldo_libro, saldo_documentos, pagos_a_cuenta, diferencia")
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return [] // sin la vista
    throw error
  }
  const filas = await descuadresReales(db, (data ?? []) as { cliente_id: string; cliente_nombre: string | null; diferencia: number }[])
  if (!filas.length) return []
  const orden = [...filas].sort((a, b) => Math.abs(Number(b.diferencia)) - Math.abs(Number(a.diferencia)))
  const total = orden.reduce((s, r) => s + Math.abs(Number(r.diferencia) || 0), 0)
  const uno = orden.length === 1 ? orden[0] : null
  const c: Candidato = {
    clave: "cuentas-corrientes-descuadre", vigia: "cuentas_corrientes", tono: "alerta",
    titulo: uno
      ? `La cuenta corriente de ${uno.cliente_nombre ?? "un cliente"} no cuadra (${pesosCorto(Number(uno.diferencia))})`
      : `${orden.length} cuentas corrientes no cuadran (${pesosCorto(total)} en total)`,
    detalle: `El libro mayor no coincide con las facturas pendientes menos lo cobrado a cuenta en: ${lista(orden.map((r) => `${r.cliente_nombre ?? "cliente"} (${pesosCorto(Number(r.diferencia))})`), 5)}. Suele ser un asiento que falta, una imputación rota o un ajuste mal hecho.`,
    acciones: [
      uno
        ? { texto: "Ver cliente", pregunta: `¿Por qué no cuadra la cuenta corriente de ${uno.cliente_nombre}?`, href: `/clientes-pedidos/${uno.cliente_id}` }
        : { texto: "¿Qué pasó?", pregunta: "¿Qué clientes tienen la cuenta corriente descuadrada y por qué?" },
    ],
    severidad: Math.max(total, 1),
    ...(uno ? { entidad: { tipo: "cliente", id: uno.cliente_id } } : {}),
    datos: { clientes: orden.slice(0, 30).map((r) => ({ cliente_id: r.cliente_id, nombre: r.cliente_nombre, diferencia: Number(r.diferencia) })), total },
  }
  return [c]
}

export const VIGIAS_CC: Record<string, Vigia> = { cuentas_corrientes: cuentasCorrientes }
