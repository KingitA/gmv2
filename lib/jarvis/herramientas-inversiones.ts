/**
 * Herramientas de Jarvis para INVERSIONES (docs/inversiones/PLAN.md). SOLO LECTURA y solo admin.
 *
 * Los números los calcula lib/inversiones (el mismo motor que la pantalla): Jarvis los explica,
 * no los recalcula. No puede comprar, vender, transferir ni tocar posiciones: no hay ninguna
 * herramienta que escriba. Cada respuesta trae la fecha de la valuación y la fuente.
 */
import type { Bloque, Formato } from "@/lib/playroom/bloques"
import { fecha, fechaHora, redondear } from "@/lib/formato"
import { armarResumen, carteraAFecha, fichaActivo, FaltaMigracionInversiones, PERIODOS_INV } from "@/lib/inversiones/servidor"
import type { Contexto, Herramienta } from "./herramientas"

type Params = Record<string, unknown>
type TablaBloque = Extract<Bloque, { tipo: "tabla" }>

export interface AyudasInversiones {
  esAdmin: (ctx: Contexto) => Promise<boolean>
  tabla: (titulo: string, columnas: { clave: string; titulo: string; formato?: Formato }[], filas: Record<string, string | number | null>[],
          extra?: { total?: Record<string, number>; nota?: string }) => TablaBloque
  error: (mensaje: string) => Error
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)
const FUENTE = "Módulo de inversiones (capturas de las carteras confirmadas, operaciones cargadas y saldo de Mercado Pago de Bancos). Cada valor vale a la fecha de su última actualización."
const P_PERIODO = { periodo: { type: "string", enum: [...PERIODOS_INV], description: "Período. Por defecto últimos 12 meses." } }

export function crearHerramientasInversiones(a: AyudasInversiones): Herramienta[] {
  const seguro = (fn: Herramienta["ejecutar"]): Herramienta["ejecutar"] => async (ctx, p) => {
    if (!(await a.esAdmin(ctx))) throw a.error("Las inversiones solo las puede consultar un administrador.")
    try { return await fn(ctx, p) } catch (e) { if (e instanceof FaltaMigracionInversiones) throw a.error(e.message); throw e }
  }

  const resumen: Herramienta = {
    nombre: "inversiones_resumen",
    descripcion:
      "Resumen de las inversiones: patrimonio invertido (ARS y US$), liquidez, resultado no realizado y realizado, rentabilidad del período (TWR, en pesos y dólares), " +
      "carteras (Valiant/Bolsa, Daniel, Fabián, Mercado Pago) con su última actualización, distribución por tipo/emisor/moneda/activo, liquidez por plazo, vencimientos, " +
      "rendimientos de Mercado Pago, movimientos pendientes de clasificar y alertas. Solo admin.",
    esquema: { type: "object", properties: { ...P_PERIODO } },
    ejecutar: seguro(async (ctx, p) => {
      const r = await armarResumen(ctx.db, { periodo: str(p.periodo) ?? "ultimos_12_meses" })
      const t = r.totales, rt = r.rentabilidad
      const cuentas = r.cuentas.filter((c) => !c.archivada).map((c) => ({
        cuenta: c.nombre, titular: c.titular, custodio: c.custodio, total: c.total_ars, liquido: c.liquidez_ars,
        resultado_no_realizado: c.resultado_no_realizado_ars, actualizada: c.ultima_valuacion ? fechaHora(c.ultima_valuacion) : "nunca",
        desactualizada: c.desactualizada ? "sí" : "no", nota: c.contado_en_bancos ? "saldo de Bancos (no se suma dos veces)" : c.es_propia ? "" : "no es de la distribuidora",
      }))
      const datos = {
        periodo: r.periodo.etiqueta,
        totales: {
          patrimonio_ars: t.patrimonio_ars, incluye_mercadopago_ya_contado_en_bancos: t.mp_contado_en_bancos_ars, patrimonio_usd: t.patrimonio_usd,
          tipo_cambio: t.tipo_cambio ? `${t.tipo_cambio.valor} del ${fecha(t.tipo_cambio.fecha)}` : "sin tipo de cambio",
          liquido: t.liquidez_ars, colocado: t.colocado_ars, costo_conocido: t.costo_conocido_ars, costo_cubre_pct_de_lo_colocado: t.costo_cubre_pct,
          resultado_no_realizado: t.resultado_no_realizado_ars, resultado_realizado: t.resultado_realizado_ars, cobrado_intereses_dividendos_rendimientos: t.cobrado_ars,
          ultima_actualizacion: t.ultima_actualizacion ? fechaHora(t.ultima_actualizacion) : null, hay_carteras_desactualizadas: t.desactualizado,
        },
        rentabilidad: {
          desde: rt.desde, hasta: rt.hasta, resultado_sin_aportes_ni_retiros: rt.resultado_ars, aportes_menos_retiros: rt.flujos_netos,
          twr_pct: rt.twr_pct ?? `no disponible: ${rt.twr_motivo}`, twr_usd_pct: rt.twr_usd_pct ?? `no disponible: ${rt.twr_usd_motivo}`,
          xirr_pct: rt.xirr_pct ?? `no disponible: ${rt.xirr_motivo}`, ajustada_por_inflacion: rt.inflacion.motivo, es_estimacion: rt.estimada, avisos: rt.avisos, metodo: rt.metodo,
        },
        cuentas,
        distribucion_por_tipo: r.distribucion.tipo, distribucion_por_emisor: r.distribucion.emisor.slice(0, 10), distribucion_por_moneda: r.distribucion.moneda,
        activos_principales: r.distribucion.activo.slice(0, 10),
        liquidez: r.liquidez,
        vencimientos_proximos: r.vencimientos.slice(0, 15).map((v) => ({ ...v, fecha: fecha(v.fecha) })),
        mercadopago: r.mercadopago ? {
          saldo: r.mercadopago.saldo, al: r.mercadopago.al ? fechaHora(r.mercadopago.al) : null, rendimientos_periodo: r.mercadopago.rendimientos_periodo,
          rendimientos_30_dias: r.mercadopago.rendimientos_30d, rendimientos_anio: r.mercadopago.rendimientos_anio, rendimientos_12_meses: r.mercadopago.rendimientos_12m,
          tasa_efectiva_anual_pct: r.mercadopago.tasa_efectiva_anual_pct ?? r.mercadopago.tasa_motivo, aviso: r.mercadopago.sin_clasificacion,
          nota: "Solo cuentan los movimientos del banco clasificados como Rendimientos (no transferencias de clientes).",
        } : null,
        pendientes_de_clasificar: r.pendientes.length,
        transferencias_sin_acreditar: r.transferencias.filter((x) => x.estado === "pendiente").map((x) => ({ fecha: fecha(x.fecha), desde: x.cuenta, monto: Number(x.monto) })),
        alertas: r.alertas.map((x) => `${x.titulo}: ${x.detalle}`),
        mensual: r.mensual,
        fuente: FUENTE,
      }
      return {
        consultado: `Inversiones: resumen (${r.periodo.etiqueta})`,
        datos,
        bloques: [{
          ...a.tabla("Carteras de inversión", [
            { clave: "cuenta", titulo: "Cuenta" }, { clave: "total", titulo: "Valuación", formato: "moneda" }, { clave: "liquido", titulo: "Líquido", formato: "moneda" },
            { clave: "resultado_no_realizado", titulo: "Resultado no realizado", formato: "moneda" }, { clave: "actualizada", titulo: "Actualizada" }, { clave: "nota", titulo: "" },
          ], cuentas, { total: { total: t.patrimonio_ars }, nota: "Mercado Pago es el saldo de Bancos: se muestra para ver sus rendimientos, no se cuenta dos veces." }),
          recalcular: { herramienta: "inversiones_resumen", parametros: { ...p } },
        }],
      }
    }),
  }

  const activos: Herramienta = {
    nombre: "inversiones_activos",
    descripcion:
      "Activos de las carteras de inversión: cantidad, precio, valuación, costo conocido, resultado, % de la cartera, cuenta, emisor, plazo de liquidez y última actualización. " +
      "Con 'ticker' devuelve la ficha del activo (tenencia por cuenta, historial de precios y movimientos). Filtros: cuenta, tipo, texto. Solo admin.",
    esquema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Ticker exacto para la ficha (ej. VAHA, AL30, TX26)" },
        texto: { type: "string", description: "Busca en ticker, nombre, emisor o cuenta" },
        cuenta: { type: "string", description: "Nombre de la cuenta (Valiant, Daniel, Fabián…)" },
        tipo: { type: "string", enum: ["ACCION", "CEDEAR", "BONO", "LETRA", "ON", "FCI", "CAUCION", "MONEDA", "ETF", "PLAZO_FIJO", "OTRO"] },
        incluir_cerradas: { type: "boolean" },
      },
    },
    ejecutar: seguro(async (ctx, p) => {
      const r = await armarResumen(ctx.db, {})
      const tk = str(p.ticker)?.toUpperCase()
      if (tk) {
        const i = r.instrumentos.find((x) => String(x.ticker).toUpperCase() === tk)
        if (!i) throw a.error(`No hay un activo ${tk} en el catálogo de inversiones.`)
        const f = await fichaActivo(ctx.db, i.id)
        const posiciones = f.posiciones.map((x: any) => ({ cuenta: x.cuenta, cantidad: Number(x.cantidad), precio: x.precio, valuacion: Number(x.valuacion_ars), costo: x.costo_ars, actualizado: x.precio_at ? fechaHora(x.precio_at) : null, cerrada: x.cerrada }))
        const movimientos = f.movimientos.slice(-30).map((m: any) => ({ fecha: fecha(m.fecha), cuenta: m.cuenta, tipo: m.tipo, estado: m.estado, cantidad: m.cantidad, precio: m.precio, precio_es_referencia: m.precio_es_referencia, importe: m.importe_ars, notas: m.observaciones }))
        return {
          consultado: `Inversiones: ficha de ${tk}`,
          datos: { instrumento: { ticker: i.ticker, nombre: i.nombre, tipo: i.tipo, ajuste: i.ajuste, emisor: i.emisor, vencimiento: i.vencimiento, cotiza_cada: i.factor_cotizacion, plazo_liquidez_dias: i.plazo_liquidez_dias },
            posiciones, ultimos_precios: f.precios.slice(-20), movimientos, flujos: f.flujos, fuente: FUENTE },
          bloques: [a.tabla(`Tenencia de ${tk}`, [
            { clave: "cuenta", titulo: "Cuenta" }, { clave: "cantidad", titulo: "Cantidad", formato: "numero" }, { clave: "precio", titulo: "Precio", formato: "numero" },
            { clave: "valuacion", titulo: "Valuación", formato: "moneda" }, { clave: "costo", titulo: "Costo", formato: "moneda" }, { clave: "actualizado", titulo: "Actualizado" },
          ], posiciones.filter((x: any) => !x.cerrada))],
        }
      }
      let xs = p.incluir_cerradas ? [...r.posiciones, ...r.cerradas] : r.posiciones
      const cuenta = str(p.cuenta)?.toLowerCase(), texto = str(p.texto)?.toLowerCase(), tipo = str(p.tipo)
      if (cuenta) xs = xs.filter((x) => String(x.cuenta).toLowerCase().includes(cuenta))
      if (tipo) xs = xs.filter((x) => x.tipo === tipo)
      if (texto) xs = xs.filter((x) => `${x.ticker} ${x.nombre} ${x.emisor ?? ""} ${x.cuenta}`.toLowerCase().includes(texto))
      const filas = xs.slice(0, 50).map((x) => ({
        ticker: x.ticker, nombre: x.nombre, cuenta: x.cuenta, tipo: x.tipo, emisor: x.emisor ?? null, cantidad: x.cantidad, precio: x.precio, valuacion: x.valuacion_ars,
        costo: x.costo_ars, resultado: x.resultado_ars, resultado_pct: x.resultado_pct, participacion_pct: x.participacion_pct,
        actualizado: x.precio_at ? fechaHora(x.precio_at) : null, liquidez: x.tramo_liquidez, vencimiento: x.vencimiento ? fecha(x.vencimiento) : null, cerrada: x.cerrada ? "sí" : "no",
      }))
      return {
        consultado: "Inversiones: activos",
        datos: { filas, total_valuacion: redondear(xs.reduce((t, x) => t + x.valuacion_ars, 0)), cantidad: xs.length, nota: "costo/resultado null = costo desconocido (no se estima)", fuente: FUENTE },
        bloques: [{
          ...a.tabla("Activos invertidos", [
            { clave: "ticker", titulo: "Ticker" }, { clave: "cuenta", titulo: "Cuenta" }, { clave: "cantidad", titulo: "Cantidad", formato: "numero" },
            { clave: "valuacion", titulo: "Valuación", formato: "moneda" }, { clave: "resultado", titulo: "Resultado", formato: "moneda" },
            { clave: "participacion_pct", titulo: "% cartera", formato: "porcentaje" }, { clave: "actualizado", titulo: "Actualizado" },
          ], filas, { nota: "Resultado vacío = no se conoce el costo de compra." }),
          recalcular: { herramienta: "inversiones_activos", parametros: { ...p } },
        }],
      }
    }),
  }

  const aFecha: Herramienta = {
    nombre: "inversiones_cartera_a_fecha",
    descripcion: "Cómo estaban las carteras de inversión a una fecha pasada (última valuación conocida de cada cuenta hasta ese día), y opcionalmente la comparación con otra fecha. Solo admin.",
    esquema: {
      type: "object",
      properties: { fecha: { type: "string", description: "AAAA-MM-DD" }, comparar_con: { type: "string", description: "Otra fecha AAAA-MM-DD (opcional)" } },
      required: ["fecha"],
    },
    ejecutar: seguro(async (ctx, p) => {
      const f = str(p.fecha)
      if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(f)) throw a.error("Necesito la fecha en formato AAAA-MM-DD.")
      const x = await carteraAFecha(ctx.db, f)
      const c = str(p.comparar_con)
      const y = c ? await carteraAFecha(ctx.db, c) : null
      const resumir = (r: any) => ({
        fecha: fecha(r.fecha), total: r.total_ars, nota: r.nota,
        cuentas: r.cuentas.map((k: any) => ({ cuenta: k.cuenta, valuacion_del: k.snapshot ? fechaHora(k.snapshot.fecha_valuacion) : "sin datos", total: k.snapshot ? Number(k.snapshot.total_ars) : null,
          activos: k.items.map((i: any) => ({ ticker: i.ticker, cantidad: Number(i.cantidad), valuacion: Number(i.importe_ars) })) })),
        mercadopago: r.mercadopago,
      })
      const filas = x.cuentas.map((k: any, i: number) => ({ cuenta: k.cuenta, total_a: k.snapshot ? Number(k.snapshot.total_ars) : null, total_b: y?.cuentas[i]?.snapshot ? Number(y.cuentas[i].snapshot.total_ars) : null }))
      return {
        consultado: `Inversiones: cartera al ${fecha(f)}${c ? ` comparada con el ${fecha(c)}` : ""}`,
        datos: { a: resumir(x), b: y ? resumir(y) : null, aviso: "La diferencia entre fechas incluye aportes y retiros: no es rentabilidad.", fuente: FUENTE },
        bloques: [a.tabla(`Carteras al ${fecha(f)}${c ? ` y al ${fecha(c)}` : ""}`, [
          { clave: "cuenta", titulo: "Cuenta" }, { clave: "total_a", titulo: fecha(f), formato: "moneda" }, ...(c ? [{ clave: "total_b", titulo: fecha(c), formato: "moneda" as Formato }] : []),
        ], filas)],
      }
    }),
  }

  return [resumen, activos, aFecha]
}
