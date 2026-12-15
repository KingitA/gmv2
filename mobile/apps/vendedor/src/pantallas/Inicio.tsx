import { useNavigate } from "react-router"
import { useContadoresOutbox, useNoEnviados, useOverlay, useRuntime } from "@gm/core"
import { AvisoPermisoAvisos, FranjaActualizacion } from "@gm/core/ui"
import { DS } from "../datasets"
import { useBorradores } from "../datos/borradores"
import { GuardadosParaVer, PedidosNoEnviados } from "../ui-guardado"
import { TextoSubida } from "./pedido-nuevo/EstadoSubida"
import { rechazosDe, useClientes, useMe, usePedidos, useRefrescarAlEntrar, useViajes, useYo } from "../datos/hooks"
import { hoyISO } from "@gm/formato"
import { useBilletera } from "../datos/billetera"
import { usePreciosVencidos } from "../datos/precios"
import { TIPO_DESCARTAR, servidorSinActualizar } from "../datos/en-vivo"
import { AvisosBcra, BadgeEstado, fechaConDia, fechaCorta, formatCurrency, HojaConfirmar, Pantalla, Rechazos, SinEnviar, useEnterCierraTeclado, useToast } from "../ui"

// Inicio del vendedor (port de app/vendedor/page.tsx). Atrás acá MINIMIZA la app (lo
// resuelve el core): no existe ninguna ruta del ERP a la que se pueda llegar.

interface Me {
  usuario: { id: string; nombre: string | null; email: string | null }
  total_clientes: number
  billetera: { saldo: number; balance?: number; cheques_cantidad: number; comisiones_pendientes: number }
  proximas_zonas: Array<{ id: string; nombre: string; fecha: string; estado: string; zonas?: { nombre: string; descripcion: string | null } | null; mis_clientes_en_zona: number }>
}

export function Inicio() {
  const navigate = useNavigate()
  const { viajes } = useViajes()
  const hoy = hoyISO()
  const proximos = viajes.filter((v) => v.resumen.fecha_fin >= hoy && v.resumen.estado !== "completado").sort((a, b) => a.resumen.fecha.localeCompare(b.resumen.fecha)).slice(0, 3)
  const rt = useRuntime()
  const yo = useYo()
  const { fila: me } = useMe<Me>()
  // Saldo: la MISMA fila que muestra la pantalla Billetera (un solo número en toda la app).
  // Si la billetera todavía no se descargó en este equipo, el resumen de "me" (mismo cálculo
  // en el servidor: lib/vendedor/billetera-saldo.ts).
  // Dos números, nunca sumados (regla del dueño 19/10): la plata de la EMPRESA en la mano y SU
  // cuenta personal. Misma fila que la pantalla Billetera (datos/billetera.ts), con los retiros
  // sin enviar descontados. Sin la billetera descargada, el resumen de "me".
  const { data: billetera, retirosSinEnviar } = useBilletera()
  // Sin la billetera descargada, "me" no conoce los retiros que todavía no salieron: se descuentan acá
  const plataEmpresa = billetera?.balance ?? (me?.billetera?.balance ?? me?.billetera?.saldo ?? 0) - retirosSinEnviar
  const cheques = billetera?.cheques_cantidad ?? me?.billetera?.cheques_cantidad ?? 0
  const cuenta = billetera?.cuenta_personal ?? null
  const { clientes } = useClientes()
  const { pedidos } = usePedidos()
  const borradores = useBorradores().filter((b) => b.items.length > 0)
  const contadores = useContadoresOutbox()
  const salir = useOverlay("salir")
  const vencidos = usePreciosVencidos()
  const ops = useNoEnviados()
  const { toast, mostrar } = useToast()
  useEnterCierraTeclado()
  useRefrescarAlEntrar(DS.me)

  const cerrarSesion = async () => {
    try {
      await rt.salir()
    } catch (e) {
      salir.cerrar()
      mostrar((e as Error).message, "err")
    }
  }

  const acceso = "rounded-2xl border border-gray-200 bg-white p-5 text-left shadow-sm"
  return (
    <Pantalla
      titulo={me?.usuario.nombre || yo.nombre}
      atras={false}
      preciosVencidos={vencidos}
      dataset={DS.me}
      derecha={
        <>
          <button onClick={() => navigate("/billetera")} className="mr-1 min-h-10 rounded-xl border border-white/30 bg-white/10 px-3 text-sm font-medium">💰</button>
          <button onClick={salir.abrir} className="mr-1 min-h-10 rounded-xl border border-white/30 bg-white/10 px-3 text-sm font-medium" aria-label="Cerrar sesión">🚪</button>
        </>
      }
    >
      {toast}
      {/* Lo que la oficina rechazó (un cobro, un pedido…) se ve apenas se abre la app: no queda escondido en un contador */}
      <PedidosNoEnviados />
      {/* El retiro rechazado se ve en la billetera (27/11), no acá */}
      <Rechazos items={rechazosDe(ops, TIPO_DESCARTAR).filter((o) => !servidorSinActualizar(o))} ayuda="El pedido sigue en la oficina. Lo que habías cargado está en Mis pedidos → Descartados." />
      <Rechazos items={rechazosDe(ops, "").filter((o) => !o.tipo.startsWith("retiro.") && o.tipo !== TIPO_DESCARTAR)} ayuda="Eso NO quedó registrado en el sistema. Revisalo y, si corresponde, cargalo de nuevo." />
      {/* Veredicto del BCRA de los cheques cobrados (llega después del cobro, también si se cargó sin señal) */}
      <AvisosBcra />
      <div className="mx-auto w-full max-w-2xl space-y-6 p-4">
        {/* Actualización con un botón: solo acá, nunca en medio de un pedido o un cobro */}
        <FranjaActualizacion />
        <AvisoPermisoAvisos titulo="Para avisarte si quedó un pedido sin enviar" tambien="Cuando vuelva internet, el teléfono te avisa aunque la app esté cerrada." />
        <GuardadosParaVer />
        {borradores.map((b) => (
          <button key={b.clienteId} onClick={() => navigate(`/pedido/nuevo/${b.clienteId}`)} className="flex w-full items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-left">
            <span className="text-2xl">🛒</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold text-gray-900">Pedido a medio cargar · {b.clienteNombre}</span>
              <span className="block text-sm text-gray-600">{b.items.length} artículo(s) · <TextoSubida b={b} /></span>
            </span>
          </button>
        ))}

        <button onClick={() => navigate("/billetera")} className="w-full rounded-2xl bg-emerald-700 p-5 text-left text-white shadow-md">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-emerald-200">💵 Plata de la empresa en tu mano</p>
              <p className="mt-1 text-3xl font-bold">{formatCurrency(plataEmpresa)}</p>
              {cheques > 0 && (
                <p className="mt-0.5 text-xs text-emerald-200">🧾 {cheques} {cheques === 1 ? "cheque" : "cheques"} en mano</p>
              )}
            </div>
            <div className="text-right">
              <p className="text-sm text-emerald-200">👤 Tu cuenta</p>
              {cuenta ? (
                <>
                  <p className={`text-lg font-bold ${cuenta.a_favor >= 0 ? "" : "text-red-200"}`}>{formatCurrency(Math.abs(cuenta.a_favor))}</p>
                  <p className="text-[11px] text-emerald-200">{cuenta.a_favor >= 0 ? "a tu favor" : "debés"}</p>
                </>
              ) : (
                <p className="text-lg font-bold">{formatCurrency(me?.billetera?.comisiones_pendientes ?? 0)}<span className="block text-[11px] font-normal text-emerald-200">comisiones pend.</span></p>
              )}
            </div>
          </div>
        </button>

        <section className="grid grid-cols-2 gap-4">
          <button onClick={() => navigate("/clientes")} className={acceso}><p className="mb-2 text-3xl">👥</p><p className="text-lg font-bold text-gray-900">Mis Clientes</p><p className="mt-1 text-sm text-gray-500">{clientes.length || me?.total_clientes || 0} asignados</p></button>
          <button onClick={() => navigate("/pedido/nuevo")} className="rounded-2xl bg-emerald-600 p-5 text-left text-white shadow-sm"><p className="mb-2 text-3xl">🛒</p><p className="text-lg font-bold">Nuevo Pedido</p><p className="mt-1 text-sm text-emerald-100">Levantar pedido</p></button>
          <button onClick={() => navigate("/pago")} className="rounded-2xl bg-emerald-800 p-5 text-left text-white shadow-sm"><p className="mb-2 text-3xl">💵</p><p className="text-lg font-bold">Pago</p><p className="mt-1 text-sm text-emerald-200">Cobrar a un cliente</p></button>
          <button onClick={() => navigate("/pedidos")} className={acceso}><p className="mb-2 text-3xl">📋</p><p className="text-lg font-bold text-gray-900">Mis Pedidos</p><p className="mt-1 text-sm text-gray-500">Historial y estados</p></button>
          <button onClick={() => navigate("/precios")} className={acceso}><p className="mb-2 text-3xl">💲</p><p className="text-lg font-bold text-gray-900">Precios</p><p className="mt-1 text-sm text-gray-500">Consultá y compará listas</p></button>
          <button onClick={() => navigate("/viajes")} className={acceso}><p className="mb-2 text-3xl">🧭</p><p className="text-lg font-bold text-gray-900">Mis Viajes</p><p className="mt-1 text-sm text-gray-500">Levantar pedidos por zona</p></button>
          <button onClick={() => navigate("/estadisticas")} className={acceso}><p className="mb-2 text-3xl">📊</p><p className="text-lg font-bold text-gray-900">Estadísticas</p><p className="mt-1 text-sm text-gray-500">Ventas y comisiones</p></button>
          {/* Venta a cliente nuevo: primero se vende, los datos se piden al cerrar */}
          <button onClick={() => navigate("/venta-nueva")} className={acceso}><p className="mb-2 text-3xl">🆕</p><p className="text-lg font-bold text-gray-900">Cliente nuevo</p><p className="mt-1 text-sm text-gray-500">Vender primero, datos al final</p></button>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-bold text-gray-700">Últimos pedidos</h2>
            <button onClick={() => navigate("/pedidos")} className="min-h-11 text-sm font-medium text-emerald-700">Ver todos →</button>
          </div>
          {pedidos.length ? (
            <div className="space-y-3">
              {pedidos.slice(0, 5).map((p) => (
                <button key={p.id} onClick={() => navigate(`/pedidos/${p.id}`)} className="flex w-full items-center justify-between rounded-2xl border border-gray-200 bg-white p-4 text-left shadow-sm">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-gray-900">{p.cliente?.nombre || "Sin cliente"}</p>
                    <p className="text-sm text-gray-500">{p.numero_pedido ? `#${p.numero_pedido} · ` : ""}{fechaCorta(p.fecha)}</p>
                  </div>
                  <div className="ml-3 shrink-0 text-right">
                    <p className="font-bold text-gray-900">{formatCurrency(p.total)}</p>
                    {p.local ? <SinEnviar rechazado={p.local.estado === "rechazado"} texto={p.local.estado === "rechazado" ? "no se pudo enviar" : "pendiente de enviar"} /> : <BadgeEstado estado={p.estado} />}
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-gray-200 bg-white p-6 text-center shadow-sm"><p className="mb-3 text-4xl">📋</p><p className="text-lg text-gray-500">Todavía no tenés pedidos.</p></div>
          )}
        </section>

        {/* Próximos viajes del calendario de la oficina (03/11/2026, misma fila que Mis Viajes) */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-bold text-gray-700">Próximos viajes</h2>
            <button onClick={() => navigate("/viajes")} className="min-h-11 text-sm font-bold text-emerald-700">Calendario →</button>
          </div>
          {proximos.length ? (
            <div className="space-y-3">
              {proximos.map((v) => (
                <button key={v.id} onClick={() => navigate(`/viajes/${v.id}`)} className="w-full rounded-2xl border border-gray-200 bg-white p-4 text-left shadow-sm active:bg-gray-50">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-gray-900">📍 {v.resumen.zonas.map((z) => z.nombre).join(" + ") || v.resumen.nombre}</p>
                      <p className="text-sm text-gray-500">{fechaConDia(v.resumen.fecha)}{v.resumen.choferes.length ? ` · ${v.resumen.choferes.join(", ")}` : ""}</p>
                    </div>
                    {v.resumen.mis_pedidos > 0 && <p className="shrink-0 text-sm font-bold text-emerald-700">{v.resumen.mis_pedidos} {v.resumen.mis_pedidos === 1 ? "pedido" : "pedidos"}</p>}
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-gray-200 bg-white p-5 text-center text-gray-500 shadow-sm">No hay viajes programados a tus zonas.</div>
          )}
        </section>

        <p className="pb-4 text-center text-xs text-gray-400">GM Vendedor v{__APP_VERSION__} · {yo.email}</p>
      </div>

      <HojaConfirmar abierta={salir.abierto} onCerrar={salir.cerrar} titulo="¿Cerrar la sesión?" confirmar="Cerrar sesión" peligro onConfirmar={() => void cerrarSesion()}>
        {contadores.rechazados + borradores.length > 0 && contadores.pendientes === 0
          ? `Tenés ${[borradores.length ? `${borradores.length} ${borradores.length === 1 ? "pedido" : "pedidos"} a medio cargar` : "", contadores.rechazados ? `${contadores.rechazados} ${contadores.rechazados === 1 ? "operación que no entró" : "operaciones que no entraron"}` : ""].filter(Boolean).join(" y ")}. No se borra nada: queda en este teléfono y lo ves al volver a ingresar con tu usuario (necesitás conexión para eso).`
          : contadores.pendientes > 0
          ? `Tenés ${contadores.pendientes} operación(es) sin enviar: conectate y esperá a que salgan antes de cerrar la sesión.`
          : "Vas a tener que ingresar de nuevo con tu usuario y contraseña (necesitás conexión para eso)."}
      </HojaConfirmar>
    </Pantalla>
  )
}
