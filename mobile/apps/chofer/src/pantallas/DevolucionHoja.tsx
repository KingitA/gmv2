import { useEffect, useState } from "react"
import { lecturaError, useLector } from "@gm/core"
import { Hoja } from "@gm/core/ui"
import { parseMonto } from "@gm/formato"
import type { OrigenDevolucion } from "@gm/vendedor"
import { MOTIVOS_DEVOLUCION, type DevolucionRow, type ItemDevolucion } from "../datasets"
import { claveItem } from "../datos/borrador-devolucion"
import { renglonesDelPedido, type Encontrado } from "../datos/buscar-devolucion"
import { valorDeDevolucion, valuarDevolucion } from "../datos/cuenta-cobro"
import { lineasDeDevolucion, renglonRegistrado, trabaParaCorregir, useDevolucionCliente } from "../datos/devolucion"
import { excedenteSistemaViejo, frena, textoExcedente, textoReparto, textoTope } from "../datos/devolucion-tope"
import { useArticulos } from "../datos/hooks"
import { formatCurrency, formatDateAR, HojaConfirmar, MontoInput, SinEnviar, useCampoSinRafaga, useOverlayDinamico } from "../ui"

// Devolver un artículo (pedido de Juan, 21/12/2026): un modal con cantidad, precio, condición y
// motivo, que se abre deslizando un renglón del pedido, buscándolo o escaneándolo. Reemplaza a la
// pantalla "Registrar Devolución". Hoja con historial: ?dev=art:<articulo>|<pedido> (parámetro propio
// para que también se abra ENCIMA del detalle de un pedido, que ya usa ?ver=).

export type Dev = ReturnType<typeof useDevolucionCliente>

const TEXTO_MOTIVO: Record<string, string> = { diferencia_precios: "Diferencia de precio", rotura: "Roto", vencido: "Vencido", no_pedido: "No lo pidió", otro: "Otro" }
const mayuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const cant = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",")

/**
 * Abre el modal de un artículo. `pedidoId` = pedido del que vuelve (null = mercadería vieja). Si ese
 * artículo ya está en una devolución registrada que se puede corregir, abre la corrección: para el
 * chofer es "cuánto devuelve de esto", no una devolución más.
 */
export function useHojaDevolucion(dev: Dev) {
  const hoja = useOverlayDinamico("art", "dev")
  const editarRegistrada = (d: DevolucionRow, articuloId: string) => hoja.abrir(`${articuloId}|${esDelPedido(dev, d, articuloId) ?? ""}|${d.id}`)
  return {
    ...hoja,
    editarRegistrada,
    abrirArticulo: (articuloId: string, pedidoId: string | null) => {
      const cargado = dev.items.some((i) => claveItem(i) === claveItem({ articulo_id: articuloId, pedido_id: pedidoId }))
      const ya = cargado ? undefined : dev.data?.devoluciones.find((d) => !trabaParaCorregir(d, dev.enCurso) && renglonRegistrado(d, articuloId) && esDelPedido(dev, d, articuloId) === pedidoId)
      if (ya) editarRegistrada(ya, articuloId)
      else hoja.abrir(`${articuloId}|${pedidoId ?? ""}`)
    },
  }
}

const detalleDe = (data: Dev["data"], pedidoId: string | null) =>
  !data || !pedidoId ? null : (data.detalle_pedidos?.[pedidoId] ?? data.pedido?.detalle.filter((d) => (d.pedido_id ?? data.pedido!.id) === pedidoId) ?? null)

/** El pedido del que volvió un artículo ya registrado; null = era mercadería vieja (viaja con el pedido de la parada, pero no está en él). */
function esDelPedido(dev: Dev, d: DevolucionRow, articuloId: string): string | null {
  const ped = d.pedido_id ?? dev.data?.pedido?.id ?? null
  return renglonesDelPedido(detalleDe(dev.data, ped), ped).some((r) => r.articulo_id === articuloId) ? ped : null
}

export function HojaDevolucion({ dev, hoja, onListo }: { dev: Dev; hoja: ReturnType<typeof useHojaDevolucion>; onListo: (texto: string) => void }) {
  const { filas: articulos } = useArticulos()
  const [articuloId = "", ped = "", devId = ""] = (hoja.valor ?? "").split("|")
  const pedidoId = ped || null
  const { data } = dev
  if (!hoja.valor || !data) return null

  const renglon = renglonesDelPedido(detalleDe(data, pedidoId), pedidoId).find((r) => r.articulo_id === articuloId)
  const enCatalogo = articulos.find((a) => a.id === articuloId)
  const comprado = data.comprados?.find((c) => c.articulo_id === articuloId)
  const corrige = devId ? data.devoluciones.find((d) => d.id === devId) ?? null : null
  if (devId && !corrige) return null // se quitó
  const cargado = corrige ? renglonRegistrado(corrige, articuloId) ?? undefined : dev.items.find((i) => claveItem(i) === hoja.valor)
  const numero = pedidoId ? (data.cobro?.pedidos.find((p) => p.id === pedidoId)?.numero_pedido ?? data.pedido?.numero ?? "") : ""

  return (
    <Hoja abierta onCerrar={hoja.cerrar} titulo={cargado ? "Corregir devolución" : "Devolver artículo"}>
      <Formulario
        key={hoja.valor}
        dev={dev}
        articulo={{
          articulo_id: articuloId,
          pedido_id: pedidoId,
          sku: renglon?.sku ?? comprado?.sku ?? enCatalogo?.sku ?? cargado?.sku ?? null,
          descripcion: renglon?.descripcion ?? comprado?.descripcion ?? enCatalogo?.descripcion ?? cargado?.descripcion ?? "Artículo",
          imagen_url: comprado?.imagen_url ?? enCatalogo?.imagen_url ?? null,
          cantidad: renglon?.cantidad ?? 0,
          grupo: pedidoId ? "pedido" : comprado ? "comprado" : "catalogo",
        }}
        precioPedido={renglon?.precio_final ?? 0}
        numeroPedido={numero}
        ultimaVenta={comprado?.ultima_fecha ?? null}
        cargado={cargado}
        corrige={corrige}
        onCerrar={hoja.cerrar}
        onListo={onListo}
      />
    </Hoja>
  )
}

function Formulario({ dev, articulo, precioPedido, numeroPedido, ultimaVenta, cargado, corrige, onCerrar, onListo }: {
  dev: Dev; articulo: Encontrado; precioPedido: number; numeroPedido: string; ultimaVenta: string | null; cargado?: ItemDevolucion; /** Devolución YA registrada que se corrige */ corrige: DevolucionRow | null; onCerrar: () => void; onListo: (texto: string) => void
}) {
  const cantidad = useCampoSinRafaga(cargado ? cant(cargado.cantidad) : "")
  const [precio, setPrecio] = useState(cargado?.precio_venta_original ?? 0)
  const [origen, setOrigen] = useState<OrigenDevolucion | null>(cargado?.origen_comp ?? null)
  const [condicion, setCondicion] = useState<ItemDevolucion["condicion"] | null>(cargado?.condicion ?? null)
  const [motivo, setMotivo] = useState(cargado?.motivo ?? "")
  const [aviso, setAviso] = useState("")
  const [guardando, setGuardando] = useState(false)
  const { resolver } = dev

  useEffect(() => {
    if (origen) return
    let vivo = true
    void resolver(articulo.articulo_id, articulo.pedido_id, precioPedido).then((r) => {
      if (!vivo) return
      setOrigen(r.origen)
      // Al corregir una registrada, el precio que ya tenía manda si no sale de un comprobante
      setPrecio(r.origen.exacto ? r.precio : cargado?.precio_venta_original || r.precio)
    })
    return () => { vivo = false }
    // Una sola vez por apertura
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Con el modal abierto el lector no tipea el código adentro de la cantidad
  useLector({ ignorarConInputEnfocado: false, onCodigo: () => { cantidad.restaurar(); lecturaError(); setAviso("Terminá con este artículo antes de escanear otro.") } })

  const n = Math.max(0, Math.trunc(parseMonto(cantidad.valor) ?? 0))
  const renglon = { articulo_id: articulo.articulo_id, cantidad: n, precio_venta_original: precio, comprobante_venta_id: origen?.comprobante_venta_id ?? null, origen_comp: origen }
  const t = origen ? dev.tope(renglon, corrige) : null
  const exc = excedenteSistemaViejo(t, n)
  const seVa = !!t && frena(t) && n > t.maximo
  const valuar = (unidades: number) => valuarDevolucion([{ ...renglon, cantidad: unidades }], dev.data?.comprados ?? [], dev.data?.contexto_devolucion?.alicuota_iibb ?? 0).total
  const todas = articulo.pedido_id ? (t ? Math.min(articulo.cantidad, t.maximo) : articulo.cantidad) : 0
  const nadaQueDevolver = !!t && frena(t) && t.maximo <= 0

  const elegirMotivo = (m: string) => {
    setMotivo(m)
    setAviso("")
    // Roto o vencido no se vuelve a vender (se puede cambiar)
    if (!condicion && (m === "rotura" || m === "vencido")) setCondicion("no_vendible")
  }

  const agregar = async () => {
    if (!origen) return
    if (n <= 0) return setAviso("Poné cuántas unidades devuelve.")
    if (seVa) return setAviso(mayuscula(textoTope(t!)))
    if (!condicion) return setAviso("Marcá si se puede volver a vender o no.")
    if (!motivo) return setAviso("Elegí el motivo.")
    const item: ItemDevolucion = {
      articulo_id: articulo.articulo_id, sku: articulo.sku, descripcion: articulo.descripcion, cantidad: n, precio_venta_original: precio, motivo, condicion,
      origen: articulo.pedido_id ? "pedido" : "vieja", comprobante_venta_id: origen.comprobante_venta_id, origen_comp: origen,
    }
    if (corrige) {
      setGuardando(true)
      const r = await dev.corregir(corrige, articulo.articulo_id, item)
      setGuardando(false)
      if (!r.ok) return setAviso(r.texto)
      onListo(r.texto)
      return onCerrar()
    }
    dev.guardar({ ...item, pedido_id: articulo.pedido_id })
    onListo(`↩ ${n} × ${articulo.descripcion}: agregado a la devolución.`)
    onCerrar()
  }

  return (
    <div className="space-y-4">
      <div className="flex gap-3">
        {articulo.imagen_url && <img src={articulo.imagen_url} alt="" className="h-14 w-14 shrink-0 rounded-lg bg-gray-100 object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="text-lg font-bold leading-tight text-gray-900">{articulo.descripcion}</p>
          <p className="text-sm text-gray-500">{articulo.sku}</p>
        </div>
      </div>
      {articulo.pedido_id ? (
        <p className="rounded-xl bg-blue-50 px-3 py-2 text-base font-bold text-blue-800">📦 Es de este pedido{numeroPedido ? ` (#${numeroPedido})` : ""}: lleva {cant(articulo.cantidad)}. Se descuenta de este pedido.</p>
      ) : (
        <p className="rounded-xl border-2 border-amber-400 bg-amber-50 px-3 py-2 text-base font-bold text-amber-900">
          🕰 Mercadería vieja: no es de este pedido.
          {ultimaVenta && <span className="block text-sm font-medium">Última venta: {formatDateAR(ultimaVenta)}</span>}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="dev-cantidad" className="mb-1 block text-sm font-medium text-gray-600">Cantidad (unidades)</label>
          <input
            id="dev-cantidad" type="text" inputMode="numeric" value={cantidad.valor} placeholder="0"
            onChange={(e) => { cantidad.cambiar(e.target.value.replace(/\D/g, "")); setAviso("") }}
            className={`min-h-14 w-full rounded-xl border-2 px-3 text-center text-2xl font-bold ${seVa ? "border-red-500 text-red-700" : "border-gray-300"}`}
          />
          {todas > 0 && <button onClick={() => { cantidad.cambiar(cant(todas)); setAviso("") }} className="mt-1 min-h-11 w-full rounded-xl border-2 border-gray-200 text-base font-bold text-gray-600 active:scale-95">Todas ({cant(todas)})</button>}
        </div>
        <div>
          <p className="mb-1 text-sm font-medium text-gray-600">Precio por unidad</p>
          {!origen ? (
            <p className="flex min-h-14 items-center justify-center rounded-xl bg-gray-50 text-base text-gray-500">Buscando…</p>
          ) : origen.exacto ? (
            // Facturado en el sistema: el precio es el de ese comprobante y no se toca
            <p className="flex min-h-14 items-center justify-center rounded-xl bg-gray-50 px-1 text-xl font-bold text-gray-800">{formatCurrency(valuar(1))}</p>
          ) : (
            <MontoInput valor={precio} onCambio={setPrecio} className="min-h-14 w-full rounded-xl border-2 border-gray-300 px-2 text-center text-xl font-bold" />
          )}
          {origen && (
            <p className="mt-1 text-xs text-gray-500">
              {origen.exacto
                ? `${articulo.pedido_id ? "Precio de" : "Último precio de venta:"} ${origen.tipo_comprobante ?? ""} ${origen.numero_comprobante ?? ""}${origen.bonificado_contado ? " (con el 10 % de contado)" : ""}${origen.fiscal ? ` · ${formatCurrency(precio)} + impuestos` : ""}`
                : articulo.pedido_id
                  ? "Precio del pedido: el sistema lo confirma al enviar."
                : precio > 0
                  ? "No tiene venta anterior: es el precio al que le iría hoy."
                  : "Sin precio en el equipo: cargalo, o dejalo vacío y lo pone el sistema al enviar."}
            </p>
          )}
        </div>
      </div>
      {t && <p className={`text-sm ${seVa || nadaQueDevolver ? "font-bold text-red-700" : "text-gray-500"}`}>{t.presupuesto ? `Se vendieron ${cant(t.vendido)}${t.devuelto > 0 ? `, ya se devolvieron ${cant(t.devuelto)}` : ""}.` : mayuscula(textoTope(t))}</p>}
      {exc > 0 && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">🕰 {textoExcedente(exc)}</p>}

      <div>
        <p className="mb-1 text-sm font-medium text-gray-600">Condición</p>
        <div className="grid grid-cols-2 gap-2">
          {(["vendible", "no_vendible"] as const).map((c) => (
            <button key={c} aria-pressed={condicion === c} onClick={() => { setCondicion(c); setAviso("") }} className={`min-h-12 rounded-xl border-2 text-base font-bold ${condicion === c ? (c === "vendible" ? "border-green-500 bg-green-100 text-green-800" : "border-red-500 bg-red-100 text-red-800") : "border-gray-200 text-gray-600"}`}>
              {c === "vendible" ? "✓ Vendible" : "✗ No vendible"}
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-gray-600">Motivo</p>
        <div className="flex flex-wrap gap-2">
          {MOTIVOS_DEVOLUCION.map((m) => (
            <button key={m} aria-pressed={motivo === m} onClick={() => elegirMotivo(m)} className={`min-h-12 rounded-xl border-2 px-3 text-base font-medium ${motivo === m ? "border-blue-500 bg-blue-100 text-blue-800" : "border-gray-200 text-gray-600"}`}>{TEXTO_MOTIVO[m] ?? m}</button>
          ))}
        </div>
      </div>

      {/* Total y botones siempre a la vista, aunque el modal no entre entero */}
      <div className="sticky -bottom-8 -mx-4 -mb-8 space-y-2 border-t border-gray-200 bg-white px-4 pb-4 pt-2">
      <div className="flex items-center justify-between rounded-xl bg-green-50 px-4 py-2">
        <span className="text-base font-medium text-green-800">Total a descontar</span>
        <span className="text-xl font-bold text-green-800">{n > 0 && origen ? formatCurrency(valuar(n)) : "—"}</span>
      </div>
      {aviso && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-base font-medium text-red-700">{aviso}</p>}
      <div className="grid grid-cols-[auto_1fr] gap-3">
        <button onClick={onCerrar} className="min-h-14 rounded-2xl border-2 border-gray-300 px-4 text-base font-bold text-gray-600 active:scale-95">Cancelar</button>
        <button onClick={() => void agregar()} disabled={!origen || nadaQueDevolver || guardando} className="min-h-14 rounded-2xl bg-amber-500 text-lg font-bold text-white active:scale-95 disabled:opacity-50">{cargado ? "Guardar cambios" : "↩ Agregar devolución"}</button>
      </div>
      </div>
    </div>
  )
}

/**
 * Las devoluciones de esta parada, ARRIBA del pedido: una línea por artículo (descripción, cantidad,
 * total a descontar). Se tocan para corregirlas y la × las quita, también las registradas mientras el
 * viaje esté abierto (Juan, 21/12/2026); si no se puede, dice por qué.
 */
export function TarjetaDevoluciones({ dev, registradas, hoja, mostrar }: { dev: Dev; registradas: DevolucionRow[]; hoja: ReturnType<typeof useHojaDevolucion>; mostrar: (m: string, t?: "ok" | "err") => void }) {
  const quitar = useOverlayDinamico("quitar", "dev")
  const [ocupado, setOcupado] = useState(false)
  if (!dev.items.length && !registradas.length) return null
  const [devId = "", artId = ""] = (quitar.valor ?? "").split("|")
  const aQuitar = registradas.find((d) => d.id === devId)
  const renglonAQuitar = aQuitar ? renglonRegistrado(aQuitar, artId) : null
  const confirmarQuitar = async () => {
    if (!aQuitar) return
    setOcupado(true)
    const r = await dev.corregir(aQuitar, artId, null)
    setOcupado(false)
    if (r.texto) mostrar(r.texto, r.ok ? "ok" : "err")
    quitar.cerrar()
  }
  // Lo ya descontado en un cobro sale de valor_cobro, pero la devolución vale lo mismo
  const vale = (d: DevolucionRow) => valorDeDevolucion(d) + (d.valor_descontado ?? 0)
  const totalRegistrado = registradas.reduce((s, d) => s + vale(d), 0)
  const hayParaCorregir = registradas.some((d) => !trabaParaCorregir(d, dev.enCurso))
  return (
    <section aria-label="Devoluciones" className="overflow-hidden rounded-2xl border-2 border-amber-300 bg-white shadow-sm">
      <div className="flex items-center justify-between bg-amber-50 px-4 py-3">
        <h3 className="font-bold text-amber-900">↩ Devoluciones</h3>
        <span className="text-lg font-bold text-green-700">−{formatCurrency(dev.valor.total + totalRegistrado)}</span>
      </div>
      {dev.items.length > 0 && (
        <div className="divide-y divide-gray-100">
          <p className="px-4 py-2 text-sm font-bold text-amber-700">Sin registrar todavía · tocá una para corregirla</p>
          {dev.items.map((i) => {
            const k = claveItem(i)
            return (
              <div key={k} className="flex items-center">
                <button onClick={() => hoja.abrir(k)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left active:bg-amber-50">
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-base font-medium leading-tight text-gray-800">{i.descripcion}</span>
                    <span className="block text-sm text-gray-500">{cant(i.cantidad)} {i.cantidad === 1 ? "unidad" : "unidades"}{i.pedido_id ? "" : " · 🕰 vieja"}</span>
                  </span>
                  <span className="shrink-0 text-base font-bold text-green-700">{i.precio_venta_original > 0 ? `−${formatCurrency(dev.valor.porClave.get(k) ?? 0)}` : "a definir"}</span>
                </button>
                <button onClick={() => dev.quitar(k)} aria-label={`Quitar ${i.descripcion}`} className="min-h-14 w-12 shrink-0 text-2xl leading-none text-red-500">×</button>
              </div>
            )
          })}
        </div>
      )}
      {registradas.map((d) => {
        const traba = trabaParaCorregir(d, dev.enCurso)
        return (
        <div key={d.id} className="border-t border-gray-200">
          <div className="flex items-center gap-2 px-4 pt-2 text-sm">
            <span className="shrink-0 font-bold text-green-800">✓ {d.local ? "Registrada" : d.numero_devolucion}</span>
            {d.local || d.editada ? <SinEnviar /> : <span className="min-w-0 leading-tight text-gray-500">{d.estado === "pendiente" && (d.valor_descontado ?? 0) > 0.005 ? "descontada en un cobro" : d.estado === "pendiente" ? "en revisión" : d.estado === "descontada_sin_enviar" ? "descontada en un cobro sin enviar" : "confirmada"}</span>}
            <span className="ml-auto shrink-0 font-bold text-green-700">−{formatCurrency(vale(d))}</span>
          </div>
          <ul className="px-4 pb-2">
            {lineasDeDevolucion(d).map((l) => (
              <li key={l.clave} className="flex items-center">
                <button disabled={l.rechazado} onClick={() => (traba ? mostrar(traba, "err") : hoja.editarRegistrada(d, l.articulo_id))} className={`flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1 text-left text-base active:bg-amber-50 ${l.rechazado ? "text-gray-400 line-through" : "text-gray-700"}`}>
                  <span className="line-clamp-2 min-w-0 flex-1 leading-tight">{l.descripcion}</span>
                  <span className="shrink-0 text-gray-500">{cant(l.cantidad)} u</span>
                  {(l.valor !== null || ((d.local || d.editada) && !l.rechazado)) && <span className="shrink-0 font-medium text-green-700">{l.valor !== null ? `−${formatCurrency(l.valor)}` : "a definir"}</span>}
                </button>
                {!traba && !l.rechazado && <button onClick={() => quitar.abrir(`${d.id}|${l.articulo_id}`)} aria-label={`Quitar ${l.descripcion}`} className="-mr-4 min-h-12 w-12 shrink-0 text-2xl leading-none text-red-500">×</button>}
              </li>
            ))}
            {/* P2-31: lo devuelto de más en un presupuesto fue al respaldo "sistema viejo" */}
            {textoReparto(d.devoluciones_detalle, dev.data?.comprobantes_ref).map((x) => (
              <li key={x} className="mt-1 rounded-lg bg-amber-100 px-2 py-1 text-sm font-medium text-amber-900">🕰 {x}</li>
            ))}
          </ul>
        </div>
        )
      })}
      {hayParaCorregir && <p className="border-t border-gray-100 px-4 py-2 text-sm text-gray-500">Tocá un artículo para cambiarlo, × para quitarlo.</p>}
      <HojaConfirmar abierta={!!renglonAQuitar} onCerrar={quitar.cerrar} titulo="¿Quitar de la devolución?" confirmar="Quitar" peligro ocupado={ocupado} onConfirmar={() => void confirmarQuitar()}>
        {renglonAQuitar && <>{cant(renglonAQuitar.cantidad)} × {renglonAQuitar.descripcion}. Ya no se le descuenta al cliente.</>}
      </HojaConfirmar>
    </section>
  )
}

/** En el cobro y al confirmar la parada: lo cargado y no registrado NO descuenta. Se registra desde acá con un toque. */
export function AvisoSinRegistrar({ viajeId, clienteId, mostrar }: { viajeId: string; clienteId: string; mostrar: (m: string, t?: "ok" | "err") => void }) {
  const dev = useDevolucionCliente(viajeId, clienteId)
  if (!dev.items.length || !dev.enCurso) return null
  const n = dev.items.length
  return (
    <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-3">
      <p className="text-base font-bold text-amber-900">↩ {dev.clienteNombre}: {n === 1 ? "hay 1 artículo devuelto" : `hay ${n} artículos devueltos`} sin registrar ({formatCurrency(dev.valor.total)}).</p>
      <p className="text-sm text-amber-900">Mientras no se registre no se descuenta.</p>
      <button onClick={() => void dev.registrar().then((r) => r.texto && mostrar(r.texto, r.ok ? "ok" : "err"))} disabled={dev.registrando} className="mt-2 min-h-12 w-full rounded-xl bg-amber-500 text-base font-bold text-white active:scale-95 disabled:opacity-50">
        {dev.registrando ? "Registrando…" : "↩ Registrar devolución"}
      </button>
    </div>
  )
}
