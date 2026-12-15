import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router"
import { decidirAtras, indiceHistorial, useItemsOutbox, useOnline, useRuntime, type ItemOutbox } from "@gm/core"
import { autoFormatoFechaAR, avisosBcraPendientes, fechaARAIso, fechaIsoAAR, resultadoSinCuit, type ConsultaBcraResultado } from "@gm/cheques"
import { CampoMonto, Encabezado, Frescura, Hoja } from "@gm/core/ui"
import { CARTEL_PRECIOS_VENCIDOS } from "@gm/vendedor"
import { FranjaEnvio } from "./ui-guardado"
import { errorCuit, fecha, fechaCorta as fechaCortaAR, fechaISO, moneda, numero, parseFecha, parseMonto, redondear } from "@gm/formato"

// UI compartida de la app Vendedor. Mismos textos, colores y jerarquía que el módulo
// web /vendedor (los viajantes ya lo conocen); lo único propio de la app es el
// encabezado del core (atrás · En línea/Sin red · contador ⇪) y la frescura del dato.

// Formatos únicos del sistema (docs/FORMATOS.md): $1.000,32 · dd/mm/aaaa · xx-xxxxxxxx-x
/** "$1.000,32" (= moneda de @gm/formato; el nombre queda por los llamadores). */
export const formatCurrency = (n: number | null | undefined) => moneda(Number(n) || 0)
export const round2 = (n: number) => redondear(n)

/** "09/10" — lista compacta (fecha DATE o timestamp, día argentino). "—" si no hay. */
export function fechaCorta(f: string | null | undefined): string {
  return fechaCortaAR(f) || "—"
}
/** "09/10/2026". "—" si no hay. */
export const fechaAR = (f: string | null | undefined) => fecha(f) || "—"
const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"]
/** "lunes 09/10" — día de la semana + dd/mm (zonas de visita). */
export function fechaConDia(f: string | null | undefined): string {
  const iso = fechaISO(f)
  if (!iso) return "—"
  return `${DIAS_SEMANA[new Date(`${iso}T12:00:00Z`).getUTCDay()]} ${fechaCortaAR(iso)}`
}

/** Marco de toda pantalla: encabezado del core + (opcional) frescura del dataset que se muestra. */
/** Minutos sin actualizar a partir de los cuales se muestra la barra "Datos al …" */
const MINUTOS_DATO_VIEJO = 15

export function Pantalla({ titulo, atras = true, derecha, dataset, etiquetaFrescura, viejoTrasMin = MINUTOS_DATO_VIEJO, pie, children, fondo = "bg-gray-50", preciosVencidos = false }: {
  titulo: string; atras?: boolean; derecha?: ReactNode; dataset?: string; etiquetaFrescura?: string; viejoTrasMin?: number; pie?: ReactNode; children: ReactNode; fondo?: string
  /** Pantallas que muestran PRECIOS: cartel fijo si hace más de 24 hs que no se actualizan */
  preciosVencidos?: boolean
}) {
  return (
    // --gm-teclado (core, ui/teclado.ts): si el WebView no se achicó con el teclado, el pie
    // (Confirmar, Guardar, Cobrar…) termina ARRIBA del teclado (si se achicó vale 0px)
    <div className={`flex h-dvh flex-col ${fondo} text-gray-900`} style={{ paddingBottom: "var(--gm-teclado, 0px)" }}>
      <Encabezado titulo={titulo} atras={atras} derecha={derecha} />
      <FranjaEnvio />
      <CartelPreciosVencidos visible={preciosVencidos} />
      {/* "Datos al …" solo cuando hace más de 15 min que no se actualiza (o falló / nunca bajó): pedido del dueño 14/10/2026 */}
      {dataset && <Frescura dataset={dataset} etiqueta={etiquetaFrescura} viejoTrasMin={viejoTrasMin} soloSiViejo />}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-auto">{children}</div>
      {pie}
    </div>
  )
}

export function Vacio({ icono = "📭", children }: { icono?: string; children: ReactNode }) {
  return (
    <div className="px-5 py-14 text-center">
      <div className="mb-3 text-5xl">{icono}</div>
      <div className="font-medium text-gray-500">{children}</div>
    </div>
  )
}

/** Estado vacío de algo que solo existe con red. NUNCA un spinner infinito (MOBILE.md §9). */
export function NecesitaConexion({ que }: { que: string }) {
  return <Vacio icono="📡">Necesitás conexión para {que}.</Vacio>
}

/** Dato que todavía no se descargó en este equipo (primera vez, sin señal). */
export function SinDescargar({ que }: { que: string }) {
  const online = useOnline()
  return <Vacio icono={online ? "⏳" : "📡"}>{online ? `Descargando ${que}…` : `Todavía no se descargó ${que} en este equipo. Conectate una vez para tenerlo sin señal.`}</Vacio>
}

/** Cartel fijo (texto del dueño) cuando hace más de 24 hs que el equipo no actualiza precios. */
export function CartelPreciosVencidos({ visible }: { visible: boolean }) {
  if (!visible) return null
  return (
    <div role="alert" className="border-b-2 border-red-700 bg-red-600 px-3 py-2 text-center text-[13px] font-extrabold leading-snug text-white">
      ⚠ {CARTEL_PRECIOS_VENCIDOS}
    </div>
  )
}

/** Guardado en el equipo y todavía sin enviar: lavanda (Megasur: "sin sincronizar"). Rechazado: rojo. */
export const SinEnviar = ({ texto = "sin enviar", rechazado = false }: { texto?: string; rechazado?: boolean }) => (
  <span className={`shrink-0 rounded-full border px-2 py-px text-[11px] font-extrabold ${rechazado ? "border-red-200 bg-red-50 text-red-700" : "border-lavanda-200 bg-lavanda-50 text-lavanda-700"}`}>⇪ {texto}</span>
)

/** Operaciones que el servidor rechazó, visibles donde importan, con el motivo y una salida clara. */
export function Rechazos({ items, ayuda, accion }: { items: ItemOutbox[]; ayuda?: string; accion?: (it: ItemOutbox) => ReactNode }) {
  const { outbox } = useRuntime()
  const ops = useItemsOutbox()
  // Un alta con un pedido esperándola no se descarta: el pedido no podría entrar
  const conPedido = (it: ItemOutbox) => it.tipo === "cliente.crear" && ops.some((o) => o.estado !== "enviado" && o.tipo === "pedido.crear" && (o.payload as { cliente_id?: string }).cliente_id === (it.payload as { id?: string }).id)
  // Los pedidos no se tocan desde acá: tienen su tarjeta con Reintentar y Editar (ui-guardado.tsx)
  items = items.filter((it) => !outbox.esProtegida(it))
  if (!items.length) return null
  return (
    <div className="border-b border-red-200 bg-red-50 px-4 py-3">
      <p className="font-extrabold text-red-700">⚠ {items.length === 1 ? "Una operación no se aplicó" : `${items.length} operaciones no se aplicaron`}</p>
      {items.map((it) => (
        <div key={it.key} className="mt-2 rounded-xl border border-red-200 bg-white p-3">
          <p className="text-sm font-bold text-gray-900">{it.etiqueta || it.tipo}</p>
          <p className="mt-0.5 text-sm text-red-700">{it.error}</p>
          <div className="mt-2 flex gap-2">
            {accion?.(it)}
            {it.tipo === "cliente.crear" && <button onClick={() => void outbox.reencolar(it.key)} className="min-h-11 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white">Reintentar</button>}
            {!conPedido(it) && <button onClick={() => void outbox.descartar(it.key)} className="min-h-11 rounded-lg border border-gray-300 bg-gray-50 px-4 text-sm font-bold text-gray-800">Entendido</button>}
          </div>
        </div>
      ))}
      {ayuda && <p className="mt-2 text-[13px] text-gray-500">{ayuda}</p>}
    </div>
  )
}

// ─── Avisos del BCRA (cheques) ───────────────────────────────────────────────
// La consulta a la Central de Deudores va por el outbox (`bcra.consultar`, encolada
// justo después del cobro) y contesta cuando puede: el cobro cerró sin esperarla.
// Acá se muestra el veredicto apenas llega (esta pantalla o cualquiera que monte el
// aviso), hasta que el vendedor lo marca como visto. Lo visto se recuerda en el equipo.

const CLAVE_BCRA_VISTOS = "gm.vendedor.bcra.vistos"
function leerVistos(): string[] {
  try { return JSON.parse(localStorage.getItem(CLAVE_BCRA_VISTOS) || "[]") } catch { return [] }
}
function guardarVistos(v: string[]) {
  try { localStorage.setItem(CLAVE_BCRA_VISTOS, JSON.stringify(v.slice(-200))) } catch { /* noop */ }
}

// Cheques registrados SIN CUIT válido: no hubo consulta (no hay item en el outbox), pero
// tampoco puede pasar en silencio. Aviso local, en el equipo, hasta que se marca visto.
const CLAVE_SIN_CUIT = "gm.vendedor.bcra.sincuit"
type AvisoLocal = { key: string; resultado: ConsultaBcraResultado }
const oyentesSinCuit = new Set<() => void>()
function leerSinCuit(): AvisoLocal[] {
  try { return JSON.parse(localStorage.getItem(CLAVE_SIN_CUIT) || "[]") } catch { return [] }
}
function guardarSinCuit(v: AvisoLocal[]) {
  try { localStorage.setItem(CLAVE_SIN_CUIT, JSON.stringify(v.slice(-50))) } catch { /* noop */ }
  for (const fn of oyentesSinCuit) fn()
}
export function dejarAvisoSinCuit(cheque: ConsultaBcraResultado["cheque"], leido?: string | null) {
  guardarSinCuit([...leerSinCuit(), { key: `sincuit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, resultado: resultadoSinCuit(cheque, leido) }])
}

export function useAvisosBcra() {
  const items = useItemsOutbox()
  const [vistos, setVistos] = useState<string[]>(leerVistos)
  const [locales, setLocales] = useState<AvisoLocal[]>(leerSinCuit)
  useEffect(() => {
    const fn = () => setLocales(leerSinCuit())
    oyentesSinCuit.add(fn)
    return () => void oyentesSinCuit.delete(fn)
  }, [])
  const avisos = useMemo(
    () => [
      ...locales.map((a) => ({ ...a, item: null as ItemOutbox | null })),
      ...avisosBcraPendientes(items, vistos).map((a) => ({ ...a, item: (items.find((i) => i.key === a.key) ?? null) as ItemOutbox | null })),
    ],
    [items, vistos, locales],
  )
  const marcarVisto = useCallback((key: string) => {
    if (key.startsWith("sincuit-")) {
      guardarSinCuit(leerSinCuit().filter((a) => a.key !== key))
      return
    }
    const v = [...leerVistos(), key]
    guardarVistos(v)
    setVistos(v)
  }, [])
  return { avisos, marcarVisto }
}

export function AvisosBcra() {
  const { avisos, marcarVisto } = useAvisosBcra()
  const { outbox } = useRuntime()
  if (!avisos.length) return null
  const cls: Record<string, string> = {
    apto: "border-green-300 bg-green-50 text-green-800",
    riesgo: "border-red-400 bg-red-50 text-red-800",
    sin_respuesta: "border-amber-300 bg-amber-50 text-amber-800",
    sin_cuit: "border-amber-400 bg-amber-50 text-amber-900",
  }
  return (
    <div className="space-y-2 px-4 pt-3">
      {avisos.map(({ key, resultado: r, item }) => (
        <div key={key} className={`rounded-xl border-2 px-3 py-2 text-sm ${cls[r.veredicto] || cls.sin_respuesta}`}>
          <p className="text-xs opacity-70">{[r.cheque.numero_cheque ? `Cheque ${r.cheque.numero_cheque}` : "Cheque", r.cheque.banco, r.cheque.cliente_nombre].filter(Boolean).join(" · ")}</p>
          <p className={r.veredicto === "riesgo" ? "font-extrabold" : "font-bold"}>{r.titulo}</p>
          {r.detalle.slice(0, 3).map((d, i) => (
            <p key={i} className="mt-0.5 text-xs opacity-80">{d}</p>
          ))}
          <div className="mt-2 flex gap-2">
            {r.veredicto === "sin_respuesta" && item && (
              <button
                onClick={() => {
                  void outbox.encolar({ tipo: "bcra.consultar", payload: item.payload, etiqueta: item.etiqueta ?? "BCRA" })
                  marcarVisto(key)
                }}
                className="min-h-11 rounded-lg bg-white/80 px-4 text-sm font-bold"
              >
                Reintentar
              </button>
            )}
            <button onClick={() => marcarVisto(key)} className="min-h-11 rounded-lg border border-current px-4 text-sm font-bold">Visto</button>
          </div>
        </div>
      ))}
    </div>
  )
}
/** Volver a la pantalla anterior (misma decisión que el botón atrás físico y la flecha del encabezado). */
export function useVolver() {
  const navigate = useNavigate()
  const location = useLocation()
  return useCallback(
    (pasos = 1) => {
      const d = decidirAtras(location.pathname, indiceHistorial())
      if (d.accion === "back") navigate(-Math.min(pasos, indiceHistorial()))
      else if (d.accion === "padre") navigate(d.a, { replace: true })
    },
    [navigate, location.pathname],
  )
}

/**
 * Texto de búsqueda: responde en el acto (estado local) y se guarda en la URL con un
 * retardo corto (replace, sin historial). Escribir cada tecla en la URL re-renderiza todo
 * el árbol de rutas: en el NuStar eso se siente. La URL sigue siendo la memoria del
 * buscador (volver de una ficha lo encuentra como estaba).
 */
export function useBusqueda(param = "q", retardoMs = 250): [string, (v: string) => void] {
  const [sp, setSp] = useSearchParams()
  const enUrl = sp.get(param) ?? ""
  const [valor, setValor] = useState(enUrl)
  const ultimoEscrito = useRef(enUrl)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Cambio que vino de AFUERA (otro componente navegó con ?q=…): adoptar
  useEffect(() => {
    if (enUrl !== ultimoEscrito.current) { ultimoEscrito.current = enUrl; setValor(enUrl) }
  }, [enUrl])
  useEffect(() => () => clearTimeout(timer.current), [])
  const cambiar = useCallback(
    (v: string) => {
      setValor(v)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        ultimoEscrito.current = v
        setSp((prev) => { const n = new URLSearchParams(prev); if (v) n.set(param, v); else n.delete(param); return n }, { replace: true, preventScrollReset: true })
      }, retardoMs)
    },
    [param, retardoMs, setSp],
  )
  return [valor, cambiar]
}

// ─── Toast ───────────────────────────────────────────────────────────────────

export function useToast() {
  const [toast, setToast] = useState<{ msg: string; tipo: "ok" | "err" } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mostrar = useCallback((msg: string, tipo: "ok" | "err" = "ok") => {
    clearTimeout(timer.current)
    setToast({ msg, tipo })
    timer.current = setTimeout(() => setToast(null), 3500)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])
  const nodo = toast ? (
    <div className={`fixed left-1/2 top-[72px] z-[300] max-w-[92vw] -translate-x-1/2 rounded-2xl px-5 py-3 text-center text-[15px] font-semibold text-white shadow-lg ${toast.tipo === "ok" ? "bg-green-600" : "bg-red-600"}`}>
      {toast.msg}
    </div>
  ) : null
  return { toast: nodo, mostrar }
}

/** Aviso que sobrevive a un cambio de pantalla ("Cobro registrado" → se ve en la ficha). */
const CLAVE_AVISO = "gm.vendedor.aviso"
export function dejarAviso(msg: string) {
  try { sessionStorage.setItem(CLAVE_AVISO, msg) } catch { /* noop */ }
}
export function useAvisoEntrante(mostrar: (m: string, t?: "ok" | "err") => void) {
  useEffect(() => {
    try {
      const m = sessionStorage.getItem(CLAVE_AVISO)
      if (m) { sessionStorage.removeItem(CLAVE_AVISO); mostrar(m, "ok") }
    } catch { /* noop */ }
  }, [mostrar])
}

// ─── Confirmación (reemplaza a confirm() de la web: es una hoja con historial) ─

export function HojaConfirmar({ abierta, onCerrar, titulo, children, confirmar, onConfirmar, peligro }: {
  abierta: boolean; onCerrar: () => void; titulo: string; children?: ReactNode; confirmar: string; onConfirmar: () => void; peligro?: boolean
}) {
  return (
    <Hoja abierta={abierta} onCerrar={onCerrar} titulo={titulo}>
      {children && <div className="mb-4 text-[15px] text-gray-600">{children}</div>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={onCerrar} className="min-h-12 rounded-xl border border-gray-300 bg-white font-bold text-gray-700">Cancelar</button>
        <button onClick={onConfirmar} className={`min-h-12 rounded-xl font-bold text-white ${peligro ? "bg-red-600" : "bg-emerald-600"}`}>{confirmar}</button>
      </div>
    </Hoja>
  )
}

// ─── Zoom de foto (?foto=<url>: entrada de historial, atrás lo cierra) ───────

export function useFotoZoom() {
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const src = sp.get("foto")
  const abrir = useCallback(
    (url: string | null | undefined) => {
      if (!url) return
      const n = new URLSearchParams(location.search)
      n.set("foto", url)
      navigate({ pathname: location.pathname, search: `?${n}` }, { state: { overlay: true } })
    },
    [location.pathname, location.search, navigate],
  )
  const cerrar = useCallback(() => {
    if ((location.state as { overlay?: boolean } | null)?.overlay) navigate(-1)
    else {
      const n = new URLSearchParams(location.search)
      n.delete("foto")
      navigate({ pathname: location.pathname, search: n.size ? `?${n}` : "" }, { replace: true })
    }
  }, [location.pathname, location.search, location.state, navigate])
  return { src, abrir, cerrar }
}

/** Foto a pantalla completa: pellizco 1–5×, doble toque 1 ↔ 2,5×, arrastre con zoom, toque afuera cierra. */
export function ZoomFoto({ src, alt, onCerrar }: { src: string; alt?: string; onCerrar: () => void }) {
  const [t, setT] = useState({ escala: 1, x: 0, y: 0 })
  const gesto = useRef<{ dist: number; escala: number; x: number; y: number; px: number; py: number; ultimoTap: number }>({ dist: 0, escala: 1, x: 0, y: 0, px: 0, py: 0, ultimoTap: 0 })
  const dist = (e: React.TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY)
  return (
    <div
      className="fixed inset-0 z-[60] flex touch-none items-center justify-center bg-black/90"
      onClick={() => t.escala <= 1.02 && onCerrar()}
      onTouchStart={(e) => {
        const g = gesto.current
        if (e.touches.length === 2) Object.assign(g, { dist: dist(e), escala: t.escala })
        else Object.assign(g, { px: e.touches[0]!.clientX, py: e.touches[0]!.clientY, x: t.x, y: t.y })
      }}
      onTouchMove={(e) => {
        const g = gesto.current
        if (e.touches.length === 2 && g.dist > 0) setT((p) => ({ ...p, escala: Math.min(5, Math.max(1, (g.escala * dist(e)) / g.dist)) }))
        else if (e.touches.length === 1 && t.escala > 1) setT((p) => ({ ...p, x: g.x + e.touches[0]!.clientX - g.px, y: g.y + e.touches[0]!.clientY - g.py }))
      }}
      onTouchEnd={(e) => {
        const g = gesto.current
        if (t.escala <= 1.02) setT({ escala: 1, x: 0, y: 0 })
        if (e.touches.length === 0 && e.changedTouches.length === 1) {
          const ahora = Date.now()
          if (ahora - g.ultimoTap < 300) {
            e.preventDefault()
            setT((p) => (p.escala > 1 ? { escala: 1, x: 0, y: 0 } : { escala: 2.5, x: 0, y: 0 }))
            g.ultimoTap = 0
          } else g.ultimoTap = ahora
        }
      }}
    >
      <img src={src} alt={alt || ""} className="max-h-full max-w-full object-contain" style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.escala})` }} onClick={(e) => t.escala > 1.02 && e.stopPropagation()} />
      <button onClick={onCerrar} aria-label="Cerrar" className="absolute right-3 top-3 h-11 w-11 rounded-full bg-white/15 text-2xl leading-none text-white">×</button>
    </div>
  )
}

// ─── Campos ──────────────────────────────────────────────────────────────────

// ─── Fecha dd/mm/aaaa (= DateInputAR de la web) ───────────────────────────────

/** Fecha de un cheque como la tipea y lee todo el sistema: dd/mm/aaaa. `valor` y `onCambio` en ISO (aaaa-mm-dd o ""). */
export function FechaInput({ valor, onCambio, className = "", placeholder = "DD/MM/AAAA" }: { valor: string; onCambio: (iso: string) => void; className?: string; placeholder?: string }) {
  const [texto, setTexto] = useState(() => fechaIsoAAR(valor))
  const emitido = useRef(valor)
  // Cambio que vino de AFUERA (el OCR completó la fecha): adoptar. Lo propio no se pisa a medio tipear.
  useEffect(() => {
    if (valor !== emitido.current) { emitido.current = valor; setTexto(fechaIsoAAR(valor)) }
  }, [valor])
  const emitir = (iso: string) => { emitido.current = iso; onCambio(iso) }
  return (
    <input
      type="text" inputMode="numeric" placeholder={placeholder} maxLength={10} value={texto}
      onChange={(e) => { const f = autoFormatoFechaAR(e.target.value); setTexto(f); emitir(fechaARAIso(f)) }}
      // Al salir: entiende también 9/10/26 o 091026 (parseFecha, siempre día/mes) y lo deja dd/mm/aaaa
      onBlur={() => { const iso = parseFecha(texto); if (iso) { setTexto(fecha(iso)); if (iso !== emitido.current) emitir(iso) } }}
      className={className}
    />
  )
}


/**
 * Monto en pesos (o cantidad decimal): muestra los puntos de miles y la coma MIENTRAS se
 * escribe (P2-30, `CampoMonto` de @gm/core/ui); confirma al salir o con Enter. Sin foco se
 * ve "1.500,00".
 */
export function MontoInput({ valor, onCambio, className = "", placeholder = "0", decimales = 2 }: { valor: number; onCambio: (n: number) => void; className?: string; placeholder?: string; decimales?: number }) {
  return <CampoMonto valor={valor} onCambio={onCambio} className={className} placeholder={placeholder} decimales={decimales} />
}

/** "20123456789" / "20-12345678-9" → "20-12345678-9" mientras se tipea (solo dígitos, máximo 11). */
export function mascaraCuit(v: string | null | undefined): string {
  const d = String(v ?? "").replace(/\D/g, "").slice(0, 11)
  if (d.length <= 2) return d
  if (d.length <= 10) return `${d.slice(0, 2)}-${d.slice(2)}`
  return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`
}

/**
 * CUIT / CUIL "xx-xxxxxxxx-x" (= InputCUIT de la web). `value` / `onChange` en texto con
 * guiones; al guardar pasar por normalizarCuit y bloquear si errorCuit(). El error se
 * muestra abajo al completar los 11 dígitos o al salir del campo (sinError: lo muestra
 * quien lo usa, ej. los avisos del BCRA de un cheque).
 */
export function CuitInput({ value, onChange, className = "", placeholder = "XX-XXXXXXXX-X", sinError = false, autoFocus }: {
  value: string; onChange: (v: string) => void; className?: string; placeholder?: string; sinError?: boolean; autoFocus?: boolean
}) {
  const [salio, setSalio] = useState(false)
  const texto = mascaraCuit(value)
  const digitos = texto.replace(/\D/g, "").length
  const error = !sinError && (salio || digitos === 11) ? errorCuit(texto) : null
  const input = (
    <input
      type="text" inputMode="numeric" autoComplete="off" placeholder={placeholder} maxLength={13} value={texto} autoFocus={autoFocus}
      onChange={(e) => onChange(mascaraCuit(e.target.value))}
      onBlur={() => setSalio(true)}
      className={className}
    />
  )
  if (sinError) return input
  return (
    <>
      {input}
      {error && <p className="mt-1 text-xs font-medium text-red-600">{error}</p>}
    </>
  )
}

/** Enter en un input cierra el teclado (= <EnterBlur/> del layout web). Se instala una vez en el inicio de la app. */
export function useEnterCierraTeclado() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.target.blur()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}

// ─── Estados de pedido (una sola tabla: en la web había tres copias distintas) ─

export const ESTADO_BADGE: Record<string, string> = {
  // Chips Megasur: fondo tono 50 + texto tono 700/800 + punto de color
  en_revision: "bg-lavanda-100 text-lavanda-800",
  en_venta: "bg-neutro-100 text-neutro-700",
  pendiente: "bg-alerta-50 text-alerta-700",
  impreso: "bg-azul-50 text-azul-700",
  en_preparacion: "bg-azul-50 text-azul-700",
  en_viaje: "bg-azul-100 text-azul-800",
  confirmado: "bg-azul-50 text-azul-700",
  facturado: "bg-cian-50 text-cian-800",
  entregado: "bg-exito-50 text-exito-700",
  cancelado: "bg-error-50 text-error-700",
  // Pedido cargado antes del pase: se entregó y cobró en el sistema viejo (0.6 del roadmap de salida)
  sistema_viejo: "bg-neutro-100 text-neutro-700",
}
const ESTADO_TEXTO: Record<string, string> = { en_revision: "EN REVISIÓN", en_venta: "EN VENTA", pendiente: "PENDIENTE", impreso: "IMPRESO", en_preparacion: "EN PREPARACIÓN", en_viaje: "EN VIAJE", sistema_viejo: "SISTEMA VIEJO" }
export const estadoTexto = (e: string) => ESTADO_TEXTO[e] || e.replace(/_/g, " ").toUpperCase()
export function BadgeEstado({ estado }: { estado: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${ESTADO_BADGE[estado] || "bg-gray-100 text-gray-700"}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      {estadoTexto(estado)}
    </span>
  )
}
