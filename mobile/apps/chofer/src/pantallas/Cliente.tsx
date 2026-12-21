import { useMemo, useState } from "react"
import { efectoAnulacionEnParada, TEXTO_ENTREGA_BLOQUEADA } from "@gm/cobro"
import { useNavigate, useParams, useSearchParams } from "react-router"
import { esQrOUrl, lecturaError, lecturaOk, useLector, useNoEnviados, useOnline, useRuntime } from "@gm/core"
import { DS, esEnCurso, ESTADOS_COBRABLES, idClienteViaje, type OpCobroAnular } from "../datasets"
import { pdfPedido, usePdf } from "../datos/comprobantes-pdf"
import { buscarDevolucion, indiceDevolucion, porCodigo, type Encontrado } from "../datos/buscar-devolucion"
import { useDevolucionCliente } from "../datos/devolucion"
import { valorDeDevolucion } from "../datos/cuenta-cobro"
import { esIdLocal, keyDeIdLocal } from "../datos/overlay"
import { rechazosDe, useArticulos, useClienteViaje, useEncolar, useRefrescarFilas, useViaje } from "../datos/hooks"
import { AvisosAnulacion, AvisosBcra, ESTADO_PARADA, fechaHora, formatCurrency, formatDateAR, HojaConfirmar, Pantalla, Rechazos, SinEnviar, TEXTO_PARADA_REABIERTA, useAbrirPdf, useAvisoEntrante, useCampoSinRafaga, useOverlayDinamico, useToast } from "../ui"
import { HojaDevolucion, TarjetaDevoluciones, useHojaDevolucion } from "./DevolucionHoja"
import { RenglonesPedido } from "./RenglonesPedido"
import { AvisoAnticipado, textoBultos, useResultadoParada } from "./ResultadoParada"

// Ficha del cliente en el viaje (= app/chofer/[viajeId]/cliente/[clienteId]/page.tsx).
// P2-35: acá adentro va todo lo que salió de la lista del viaje — bultos, "cobrar sí o sí", nota de
// oficina, remitos y "Confirmar parada" / "Reabrir" — además de lo de siempre:
// pedido con sus renglones (deslizar para devolver, RenglonesPedido.tsx), "📄 Comprobantes" del pedido, saldo y devoluciones, cobros
// registrados (con anulación mientras no se rindió) y Cobrar (ruta /cobrar).
// 21/12/2026 (Juan): se devuelve desde acá — deslizando un renglón, buscando o escaneando un
// artículo (del pedido o de cualquier otro, que entra como mercadería vieja) se abre el modal
// (?dev=art:…, DevolucionHoja.tsx); lo devuelto queda ARRIBA del pedido, una línea por artículo.
// Anular un cobro: ?ver=anular:<pagoId>. Un cobro que todavía no salió del equipo se
// anula SIN viajar al servidor (se retira de la cola).

export function Cliente() {
  const navigate = useNavigate()
  const { viajeId = "", clienteId = "" } = useParams<{ viajeId: string; clienteId: string }>()
  const rt = useRuntime()
  const online = useOnline()
  const encolar = useEncolar()
  const ops = useNoEnviados()
  const { cliente: data, cargando } = useClienteViaje(viajeId, clienteId)
  const { viaje } = useViaje(viajeId)
  const { toast, mostrar } = useToast()
  const anular = useOverlayDinamico("anular")
  const [ocupado, setOcupado] = useState(false)
  useAvisoEntrante(mostrar)
  const abrirPdf = useAbrirPdf(mostrar)
  const pdf = usePdf(mostrar)
  const resultado = useResultadoParada(viajeId, viaje?.paradas ?? [], mostrar)
  const dev = useDevolucionCliente(viajeId, clienteId)
  const hojaDev = useHojaDevolucion(dev)
  const { filas: articulos } = useArticulos()
  const [sp] = useSearchParams()
  const { valor: q, cambiar: setQ, restaurar } = useCampoSinRafaga("")
  const indice = useMemo(() => indiceDevolucion({ detalle: data?.pedido?.detalle, pedidoId: data?.pedido?.id ?? null, comprados: data?.comprados, articulos }), [data, articulos])
  const encontrados = useMemo(() => (q.trim().length >= 2 ? buscarDevolucion(indice, q) : null), [indice, q])
  // Escanear abre el artículo directo, con el buscador enfocado o no. Con otra hoja abierta, no.
  useLector({
    enabled: dev.enCurso && !sp.get("ver") && !sp.get("dev"),
    ignorarConInputEnfocado: false,
    onCodigo: (codigo) => {
      restaurar()
      if (esQrOUrl(codigo)) { lecturaError(); return mostrar("Ese es un QR: escaneá el código de barras.", "err") }
      const arts = porCodigo(indice, codigo)
      if (!arts.length) { lecturaError(); return mostrar(`No hay ningún artículo con el código ${codigo}. Buscalo por nombre.`, "err") }
      lecturaOk()
      // Varios artículos con el mismo código: si uno es de este pedido es ese; si no, que elija
      const delPedido = arts.filter((a) => a.grupo === "pedido")
      const uno = arts.length === 1 ? arts[0]! : delPedido.length === 1 ? delPedido[0]! : null
      if (uno) hojaDev.abrirArticulo(uno.articulo_id, uno.pedido_id)
      else setQ(codigo)
    },
  })
  // Con señal, re-leer SOLO esta ficha al entrar
  useRefrescarFilas(DS.clientesViaje, [idClienteViaje(viajeId, clienteId)])

  if (!cargando && !data) {
    return (
      <Pantalla titulo="Cliente" dataset={DS.clientesViaje}>
        <div className="flex flex-1 items-center justify-center p-8 text-center"><p className="text-xl text-red-500">No se encontraron datos del cliente.</p></div>
      </Pantalla>
    )
  }
  if (!data) return <Pantalla titulo="Cliente" dataset={DS.clientesViaje}>{null}</Pantalla>

  const { cliente, pedido, resumen, comprobantes_pendientes, devoluciones, pagos_registrados } = data
  const cobrosSinConfirmar = data.cobros_sin_confirmar ?? []
  const otrasDevoluciones = data.otras_devoluciones ?? []
  const clienteNombre = cliente?.razon_social || cliente?.nombre || "Cliente"
  const estadoViaje = viaje?.viaje.estado || data.viaje_estado
  const esReadOnly = estadoViaje === "completado"
  const enCurso = esEnCurso(estadoViaje)
  const puedeCobrar = !esReadOnly && ESTADOS_COBRABLES.includes(estadoViaje)
  const rechazos = rechazosDe(ops, "viaje.", viajeId).filter((it) => {
    const p = it.payload as { cliente_id?: string; cobros_extra?: Array<{ cliente_id?: string }>; clientes_extra?: Array<{ cliente_id?: string }> } | null
    return p?.cliente_id === clienteId || !!p?.cobros_extra?.some((c) => c.cliente_id === clienteId) || !!p?.clientes_extra?.some((c) => c.cliente_id === clienteId)
  })
  const par = viaje?.paradas.find((p) => p.cliente_id === clienteId) ?? null
  const remitos = par ? par.pedidos.flatMap((ped) => ped.remitos) : []
  const pagoAnular = anular.valor ? pagos_registrados.find((p) => p.id === anular.valor) ?? null : null

  const confirmarAnulacion = async () => {
    if (!pagoAnular) return
    setOcupado(true)
    // R4/C7: ¿la parada bloqueada que cerró este cobro vuelve a pendiente? (= servidor)
    const par = viaje?.paradas.find((p) => p.cliente_id === clienteId)
    const reabre = !!par && efectoAnulacionEnParada({ estado: par.estado, bloqueada: !!par.bloquear_entrega, minimoExigido: par.minimo_exigido, cobradoSin: par.cobrado - pagoAnular.monto, descuentos: par.descuentos_cobro ?? 0, viajeEnCurso: ["despachado", "en_curso"].includes(viaje!.viaje.estado) }) === "reabrir"
    try {
      if (esIdLocal(pagoAnular.id)) {
        // Nunca salió del equipo: se resuelve acá, sin viajar al servidor
        const retirado = await rt.outbox.retirar(keyDeIdLocal(pagoAnular.id))
        if (!retirado) return mostrar("Ese cobro se está enviando ahora: esperá unos segundos y volvé a intentar.", "err")
        mostrar(reabre ? `Cobro descartado. ${TEXTO_PARADA_REABIERTA}` : "Cobro descartado: nunca llegó al sistema.", reabre ? "err" : "ok")
      } else {
        const payload: OpCobroAnular = { viaje_id: viajeId, pago_id: pagoAnular.id, cliente_id: clienteId }
        await encolar("viaje.cobro_anular", payload, `Anular cobro ${clienteNombre} ${formatCurrency(pagoAnular.monto)}`)
        mostrar(reabre ? `${online ? "Cobro anulado." : "Anulación guardada en el equipo."} ${TEXTO_PARADA_REABIERTA}` : online ? "Cobro anulado." : "Anulación guardada en el equipo: se envía al volver la señal.", reabre ? "err" : "ok")
      }
      anular.cerrar()
    } finally {
      setOcupado(false)
    }
  }

  return (
    <Pantalla
      titulo={clienteNombre}
      dataset={DS.clientesViaje}
      etiquetaFrescura="Ficha al"
      pie={
        puedeCobrar ? (
          <div className="space-y-2 border-t border-gray-200 bg-white p-4">
            {dev.items.length > 0 && enCurso && (
              <button onClick={() => void dev.registrar().then((r) => r.texto && mostrar(r.texto, r.ok ? "ok" : "err"))} disabled={dev.registrando} className="min-h-14 w-full rounded-2xl bg-amber-500 text-lg font-bold text-white active:scale-95 disabled:opacity-50">
                {dev.registrando ? "Registrando…" : `↩ Registrar devolución · ${formatCurrency(dev.valor.total)}`}
              </button>
            )}
            <button onClick={() => navigate(`/viajes/${viajeId}/clientes/${clienteId}/cobrar`)} className="min-h-14 w-full rounded-2xl bg-blue-600 py-3 text-lg font-bold text-white active:scale-95">💵 Cobrar</button>
          </div>
        ) : undefined
      }
    >
      {toast}
      {cliente?.direccion && <div className="truncate bg-blue-700 px-5 pb-3 text-sm text-blue-200">📍 {cliente.direccion}{cliente.telefono ? ` · 📞 ${cliente.telefono}` : ""}</div>}
      {esReadOnly && <div className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-center text-sm font-medium text-amber-800">Viaje finalizado — solo consulta</div>}
      {data.parcial && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          ⚠ La ficha completa de este cliente todavía no está en el equipo (se ve lo de la hoja de ruta). {online ? "Se está descargando…" : "Con señal se completa sola."}
        </div>
      )}
      <Rechazos items={rechazos} ayuda="Eso NO quedó registrado en el sistema. Revisalo y, si corresponde, cargalo de nuevo." />
      <AvisosBcra />
      <AvisosAnulacion />

      {/* La parada: qué se baja, qué hay que cobrar sí o sí, y confirmar la entrega */}
      {par && (
        <section className={`mx-4 mt-4 space-y-3 rounded-2xl border-2 bg-white p-4 shadow-sm ${par.entrega_bloqueada && par.estado === "pendiente" ? "border-red-500" : "border-gray-200"}`}>
          <div className="flex items-center gap-2">
            <p className="flex-1 text-lg font-semibold text-gray-800">{par.pedidos.length ? `📦 ${textoBultos(par.bultos, par.pallets)}` : "Solo cobranza (sin mercadería)"}</p>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${(ESTADO_PARADA[par.estado] || ESTADO_PARADA.pendiente!).cls}`}>{(ESTADO_PARADA[par.estado] || ESTADO_PARADA.pendiente!).label}</span>
          </div>
          {par.minimo_exigido > 0 && (
            <div className={`rounded-xl border-2 px-3 py-2 ${par.cobro_cumplido ? "border-green-500 text-green-800" : "border-red-500 text-red-700"}`}>
              <p className="text-lg font-extrabold">{par.bloquear_entrega ? "🔒 " : ""}{par.cobro_cumplido ? "✓ " : ""}COBRAR SÍ O SÍ {formatCurrency(par.minimo_exigido)}</p>
              <p className="text-base">
                {par.exigir_cobro_anterior && par.exigir_cobro_actual ? "Lo anterior + este viaje" : par.exigir_cobro_anterior ? "Lo que debía de antes" : "Este viaje"}
                {par.cobro_cumplido ? " · cubierto" : par.cobrado > 0.005 ? ` · cobrado ${formatCurrency(par.cobrado)}` : ""}
              </p>
              {par.bloquear_entrega && !par.cobro_cumplido && <p className="mt-1 text-base font-bold">{TEXTO_ENTREGA_BLOQUEADA}{par.motivo_bloqueo ? ` (${par.motivo_bloqueo})` : ""}</p>}
            </div>
          )}
          {par.nota_oficina && <p className="rounded-xl bg-yellow-50 px-3 py-2 text-base text-yellow-900">📝 {par.nota_oficina}</p>}
          {par.estado !== "pendiente" && (par.motivo_no_entrega || par.motivo_no_cobro || par.bultos_entregados != null) && (
            <p className="text-base text-gray-600">
              {par.bultos_entregados != null && `Bajó ${par.bultos_entregados} de ${par.bultos} bultos. `}
              {par.motivo_no_entrega && `No entregó: ${par.motivo_no_entrega}. `}
              {par.motivo_no_cobro && `No cobró: ${par.motivo_no_cobro}.`}
            </p>
          )}
          {/* 03/11 (Juan): lo que se comparte son los valorizados; el remito queda chico */}
          {par.pedidos.map((ped) => (
            <button key={ped.id} disabled={pdf.ocupado || !online} onClick={() => void pdf.abrir(pdfPedido(ped))} className="min-h-14 w-full rounded-xl border-2 border-sky-300 bg-sky-50 py-2 text-lg font-bold text-sky-800 active:scale-95 disabled:opacity-50">
              {pdf.ocupado ? "Bajando…" : `📄 Comprobantes${par.pedidos.length > 1 ? ` · pedido #${ped.numero}` : ""}`}
            </button>
          ))}
          {remitos.length > 0 && (
            <div className="flex flex-wrap gap-x-4">
              {remitos.map((r) => (
                <button key={r.id} disabled={r.estado_pdf !== "generado" || !online} onClick={() => void abrirPdf(`/api/remitos/${r.id}/pdf`)} className="min-h-10 text-sm text-sky-700 underline disabled:opacity-50">
                  Remito {r.tipo_remito === "REM" ? "R" : "X"} {r.numero_remito}
                </button>
              ))}
            </div>
          )}
          {enCurso && <AvisoAnticipado viajeId={viajeId} parada={par} />}
          {enCurso &&
            (par.estado === "pendiente" ? (
              <button onClick={() => resultado.abrir(par.id)} className={`min-h-14 w-full rounded-xl py-3 text-lg font-bold active:scale-95 ${par.anticipado_bloqueado ? "border-2 border-gray-300 bg-white text-gray-500" : "bg-green-600 text-white"}`}>{par.anticipado_bloqueado ? "✕ No se entregó" : "✔ Confirmar parada"}</button>
            ) : (
              <button onClick={() => resultado.abrirReabrir(par.id)} className="min-h-12 w-full rounded-xl border-2 border-gray-300 py-2 text-base font-bold text-gray-600 active:scale-95">Reabrir parada</button>
            ))}
        </section>
      )}

      <div className="mx-4 mt-4 rounded-2xl bg-blue-700 p-4 text-white">
        <div className="grid grid-cols-3 gap-3 text-center text-sm">
          <div>
            <p className="text-xs text-blue-200">{resumen.saldo_anterior < -0.005 ? "A favor" : "Saldo anterior"}</p>
            <p className={`font-bold ${resumen.saldo_anterior < -0.005 ? "text-green-300" : "text-red-300"}`}>{formatCurrency(Math.abs(resumen.saldo_anterior))}</p>
          </div>
          <div><p className="text-xs text-blue-200">Este pedido</p><p className="font-bold">{formatCurrency(resumen.total_pedido)}</p></div>
          <div><p className="text-xs text-blue-200">A cobrar</p><p className="font-bold text-yellow-200">{formatCurrency(resumen.total_a_cobrar)}</p></div>
        </div>
      </div>

      <div className="space-y-4 p-4 pb-6">
        <TarjetaDevoluciones dev={dev} registradas={devoluciones} hoja={hojaDev} mostrar={mostrar} />

        {/* Buscar o escanear un artículo para devolverlo; queda a la vista al bajar por el pedido */}
        {enCurso && par && (
          <div className="sticky top-0 z-10 -mx-4 bg-gray-50 px-4 py-2">
            <input
              type="search" aria-label="Buscar artículo para devolver" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="🔍 Buscá o escaneá un artículo" className="min-h-14 w-full rounded-xl border-2 border-gray-300 bg-white px-4 text-lg focus:border-blue-500 focus:outline-none"
            />
          </div>
        )}
        {encontrados && enCurso && (
          <Resultados encontrados={encontrados} sinCatalogo={!articulos.length} onElegir={(a) => hojaDev.abrirArticulo(a.articulo_id, a.pedido_id)} />
        )}

        {/* Artículos del pedido — deslizar a la izquierda para devolver */}
        {pedido && !encontrados && (
          <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
            <div className="flex items-center justify-between px-4 pb-2 pt-4">
              <h3 className="font-bold text-gray-700">Pedido #{pedido.numero}</h3>
              {dev.enCurso && <span className="text-sm text-gray-500">← deslizá para devolver</span>}
            </div>
            <RenglonesPedido detalle={pedido.detalle} puedeDevolver={dev.enCurso} onDevolver={(it) => hojaDev.abrirArticulo(it.articulo_id, it.pedido_id || pedido.id)} />
            <div className="mx-4 mt-1 flex justify-between border-t py-3 text-sm font-bold">
              <span className="text-gray-700">Total pedido</span>
              <span>{formatCurrency(pedido.total)}</span>
            </div>
          </section>
        )}

        {/* Saldo pendiente; también lo que explica el saldo y no es de este viaje */}
        {(comprobantes_pendientes.length > 0 || cobrosSinConfirmar.length > 0 || otrasDevoluciones.length > 0) && (
          <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 font-bold text-gray-700">Saldo</h3>
            <div className="space-y-2">
              {cobrosSinConfirmar.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-xl bg-sky-50 px-3 py-2 text-sm">
                  <div>
                    <p className="font-medium text-sky-800">🔒 Cobro sin confirmar {c.origen === "oficina" ? "(oficina / vendedor)" : "(otro viaje)"}</p>
                    <p className="text-xs text-sky-700">{fechaHora(c.created_at)} · ya descuenta de lo que debe</p>
                  </div>
                  <p className="font-bold text-sky-700">+{formatCurrency(c.monto)}</p>
                </div>
              ))}
              {otrasDevoluciones.map((d) => (
                <div key={d.id} className="flex items-center justify-between rounded-xl bg-green-50 px-3 py-2 text-sm">
                  <div>
                    <p className="font-medium text-green-800">↩ Devolución {d.numero_devolucion} (viaje anterior)</p>
                    <p className="text-xs text-green-700">{d.estado === "pendiente" ? "esperando depósito" : "aceptada, sin nota de crédito todavía"} · ya descuenta</p>
                  </div>
                  <p className="font-bold text-green-600">+{formatCurrency(d.valor)}</p>
                </div>
              ))}
              {comprobantes_pendientes.map((c) => (
                <div key={c.id} className="flex items-center justify-between text-sm">
                  <div>
                    <p className="font-medium text-gray-700">{c.tipo_comprobante} {c.numero_comprobante}</p>
                    <p className="text-xs text-gray-400">{formatDateAR(c.fecha)}</p>
                  </div>
                  <p className="font-bold text-red-600">−{formatCurrency(c.saldo_pendiente)}</p>
                </div>
              ))}
              {devoluciones.length > 0 && (
                <div className="flex items-center justify-between text-sm">
                  <p className="font-medium text-green-800">↩ Devoluciones de este viaje</p>
                  <p className="font-bold text-green-600">+{formatCurrency(devoluciones.reduce((s, d) => s + valorDeDevolucion(d), 0))}</p>
                </div>
              )}
              {comprobantes_pendientes.length > 0 && devoluciones.length > 0 && (
                <div className="flex justify-between border-t pt-2 text-sm font-bold">
                  <span className="text-gray-700">Neto a cobrar</span>
                  <span className={resumen.total_a_cobrar > 0 ? "text-red-600" : "text-green-600"}>{formatCurrency(resumen.total_a_cobrar)}</span>
                </div>
              )}
            </div>
          </section>
        )}

        {pagos_registrados.length > 0 && (
          <section className="rounded-2xl border border-green-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 font-bold text-green-700">Cobros Registrados</h3>
            {pagos_registrados.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  {p.local ? (
                    <SinEnviar rechazado={p.local.estado === "rechazado"} texto={p.local.estado === "rechazado" ? "rechazado" : p.local.estado === "enviando" ? "enviando…" : "sin enviar"} />
                  ) : (
                    // #35: "pendiente" = transferencia de la calle; no se rinde, la confirma oficina en Caja
                    p.estado === "pendiente" ? (
                      <span className="rounded-full bg-sky-100 px-2 py-1 text-xs text-sky-800">🏦 Transferencia · a confirmar en oficina</span>
                    ) : (
                      <span className="rounded-full bg-amber-100 px-2 py-1 text-xs text-amber-700">{p.estado === "pendiente_rendicion" ? "Pendiente rendición" : "Confirmado"}</span>
                    )
                  )}
                  <p className="mt-0.5 text-xs text-gray-400">{fechaHora(p.created_at)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <p className="font-bold text-green-700">{formatCurrency(p.monto)}</p>
                  {puedeCobrar && p.estado === "pendiente_rendicion" && (!p.local || p.local.estado !== "rechazado") && (
                    <button onClick={() => anular.abrir(p.id)} className="min-h-12 rounded-xl border-2 border-red-300 px-4 text-base font-bold text-red-600">Anular</button>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}
      </div>

      {resultado.hojas}
      <HojaDevolucion dev={dev} hoja={hojaDev} onListo={(t) => { setQ(""); mostrar(t) }} />

      <HojaConfirmar abierta={!!pagoAnular} onCerrar={anular.cerrar} titulo="¿Anular este cobro?" confirmar="Anular cobro" peligro ocupado={ocupado} onConfirmar={() => void confirmarAnulacion()}>
        {pagoAnular && (
          <>
            {formatCurrency(pagoAnular.monto)} de {clienteNombre}.{" "}
            {esIdLocal(pagoAnular.id)
              ? "Todavía no salió del equipo: se descarta acá mismo y no llega al sistema."
              : "Se revierte completo (imputaciones, cheques, billetera). Solo se puede mientras oficina no confirmó la rendición."}
          </>
        )}
      </HojaConfirmar>
    </Pantalla>
  )
}

const TITULO_GRUPO = { pedido: "📦 De este pedido", comprado: "🕰 Mercadería vieja: se la vendimos antes", catalogo: "🕰 Mercadería vieja: sin venta en el sistema" }

/** Lo encontrado al buscar: primero lo de este pedido, después lo que compró antes, después todo lo demás. */
function Resultados({ encontrados, sinCatalogo, onElegir }: { encontrados: Encontrado[]; sinCatalogo: boolean; onElegir: (a: Encontrado) => void }) {
  if (!encontrados.length)
    return <p className="rounded-2xl bg-white p-6 text-center text-base text-gray-600">{sinCatalogo ? "La lista de artículos todavía no se descargó en este equipo: por ahora solo se busca en lo que compró este cliente." : "No hay ningún artículo que coincida."}</p>
  return (
    <section aria-label="Artículos encontrados" className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      {encontrados.map((a, i) => (
        <div key={`${a.articulo_id}|${a.pedido_id}`}>
          {encontrados[i - 1]?.grupo !== a.grupo && <p className={`px-4 py-2 text-sm font-bold ${a.grupo === "pedido" ? "bg-blue-50 text-blue-800" : "bg-amber-50 text-amber-900"}`}>{TITULO_GRUPO[a.grupo]}</p>}
          <button onClick={() => onElegir(a)} className="flex min-h-14 w-full items-center gap-3 border-b border-gray-100 px-4 py-2 text-left active:bg-blue-50">
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium text-gray-800">{a.descripcion}</span>
              <span className="block text-sm text-gray-500">{a.sku}{a.cantidad > 0 ? ` · lleva ${a.cantidad}` : ""}{a.baja ? " · ya no se vende" : ""}</span>
            </span>
            <span className="shrink-0 text-base font-bold text-amber-600">↩ Devolver</span>
          </button>
        </div>
      ))}
    </section>
  )
}
