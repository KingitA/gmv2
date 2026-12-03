'use client'

// Lista desplegable CON BUSCADOR, mismo uso que components/ui/select.tsx:
// se cambia solo el import ('@/components/ui/select' → '@/components/ui/select-buscable')
// y el <Select>/<SelectTrigger>/<SelectValue>/<SelectContent>/<SelectItem> queda igual.
//
// - Se escribe en la misma casilla y la lista se filtra (sin acentos, por palabras).
// - Solo acepta un valor de la lista: si se escribe "neuq" y se sale con Tab o clic,
//   NO elige nada y marca la casilla en rojo pidiendo una opción válida.
//   Las pantallas que guardan pueden frenar el guardado con hayListaInvalida().

import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

type Opcion = { value: string; label: string; disabled?: boolean; nodo?: React.ReactNode; grupo?: string }

// ---------- piezas "marcadoras": no dibujan nada, Select las lee ----------
type TriggerProps = { className?: string; id?: string; size?: 'sm' | 'default'; children?: React.ReactNode; 'aria-invalid'?: boolean; 'aria-label'?: string; style?: React.CSSProperties; title?: string }
function SelectTrigger(_: TriggerProps) { return null }
function SelectValue(_: { placeholder?: string; children?: React.ReactNode }) { return null }
function SelectContent(_: { className?: string; children?: React.ReactNode; position?: string; align?: string }) { return null }
function SelectItem(_: { value: string; disabled?: boolean; className?: string; children?: React.ReactNode }) { return null }
function SelectGroup(_: { children?: React.ReactNode }) { return null }
function SelectLabel(_: { children?: React.ReactNode; className?: string }) { return null }
function SelectSeparator(_: { className?: string }) { return null }

function texto(n: React.ReactNode): string {
  if (n == null || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(texto).join('')
  if (React.isValidElement(n)) return texto((n.props as { children?: React.ReactNode }).children)
  return ''
}

function leer(children: React.ReactNode) {
  const opciones: Opcion[] = []
  let trigger: TriggerProps = {}
  let placeholder = ''
  let grupo: string | undefined
  const visitar = (n: React.ReactNode) => {
    React.Children.forEach(n, (c) => {
      if (!React.isValidElement(c)) return
      const props = c.props as Record<string, any>
      if (c.type === SelectItem) {
        opciones.push({ value: String(props.value), label: texto(props.children).trim(), disabled: !!props.disabled, nodo: props.children, grupo })
      } else if (c.type === SelectTrigger) {
        trigger = props as TriggerProps
        visitar(props.children)
      } else if (c.type === SelectValue) {
        placeholder = props.placeholder ?? ''
      } else if (c.type === SelectLabel) {
        grupo = texto(props.children).trim() || undefined
      } else if (c.type === SelectSeparator) {
        // nada
      } else {
        visitar(props.children) // SelectContent, SelectGroup, fragments
      }
    })
  }
  visitar(children)
  return { opciones, trigger, placeholder }
}

// Las clases de ancho/ubicación del SelectTrigger van a la caja; el resto, a la casilla.
const DE_CAJA = /^(?:[a-z0-9]+:)*(?:w-|min-w-|max-w-|flex-|shrink|grow|basis-|col-span|row-span|self-|justify-self-|order-|m[trblxy]?-|-m[trblxy]?-)/
function partirClases(c?: string) {
  const caja: string[] = [], casilla: string[] = []
  for (const k of (c || '').split(/\s+/).filter(Boolean)) (DE_CAJA.test(k) ? caja : casilla).push(k)
  return { caja: caja.join(' '), casilla: casilla.join(' ') }
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

function coincide(label: string, q: string) {
  const l = norm(label)
  return norm(q).split(' ').every((p) => l.includes(p))
}

/** ¿Hay alguna lista con un texto que no es una opción válida? Devuelve la casilla (para enfocarla). */
export function hayListaInvalida(dentroDe?: ParentNode | null): HTMLInputElement | null {
  const raiz = dentroDe ?? (typeof document !== 'undefined' ? document : null)
  return (raiz?.querySelector('input[data-lista-invalida="true"]') as HTMLInputElement | null) ?? null
}

type SelectProps = {
  value?: string
  defaultValue?: string
  onValueChange?: (v: string) => void
  disabled?: boolean
  required?: boolean
  name?: string
  children?: React.ReactNode
}

function Select({ value, defaultValue, onValueChange, disabled, name, children }: SelectProps) {
  const { opciones, trigger, placeholder } = leer(children)
  const [interno, setInterno] = React.useState(defaultValue ?? '')
  const actual = value !== undefined ? value : interno
  const elegida = opciones.find((o) => o.value === actual)
  const labelActual = elegida?.label ?? ''

  const [abierto, setAbierto] = React.useState(false)
  const [escrito, setEscrito] = React.useState<string | null>(null) // null = no está escribiendo
  const [invalido, setInvalido] = React.useState(false)
  const [marcado, setMarcado] = React.useState(0)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const listaRef = React.useRef<HTMLDivElement>(null)

  const filtrando = escrito !== null && escrito !== labelActual
  const visibles = filtrando ? opciones.filter((o) => coincide(o.label, escrito!)) : opciones

  const elegir = (o: Opcion) => {
    if (o.disabled) return
    if (value === undefined) setInterno(o.value)
    if (o.value !== actual) onValueChange?.(o.value)
    setEscrito(null)
    setInvalido(false)
    setAbierto(false)
  }

  const abrir = () => {
    if (disabled) return
    const i = opciones.findIndex((o) => o.value === actual)
    setMarcado(i >= 0 ? i : 0)
    setAbierto(true)
  }

  // Al salir de la casilla: solo vale un texto que sea exactamente una opción.
  const salir = () => {
    setAbierto(false)
    if (escrito === null) return
    const t = norm(escrito)
    if (t === '' || t === norm(labelActual)) { setEscrito(null); setInvalido(false); return }
    const exacta = opciones.filter((o) => !o.disabled && norm(o.label) === t)
    if (exacta.length === 1) { elegir(exacta[0]); return }
    setInvalido(true) // queda el texto en rojo; el valor guardado no cambia
  }

  React.useEffect(() => {
    if (!abierto) return
    const el = listaRef.current?.querySelector(`[data-indice="${marcado}"]`) as HTMLElement | null
    el?.scrollIntoView({ block: 'nearest' })
  }, [marcado, abierto])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!abierto) { abrir(); return }
      const n = visibles.length
      if (!n) return
      setMarcado((m) => (e.key === 'ArrowDown' ? (m + 1) % n : (m - 1 + n) % n))
    } else if (e.key === 'Enter') {
      if (abierto && visibles[marcado]) { e.preventDefault(); elegir(visibles[marcado]) }
    } else if (e.key === 'Escape') {
      if (abierto || escrito !== null) {
        e.preventDefault()
        e.stopPropagation() // que no cierre el modal
        setEscrito(null); setInvalido(false); setAbierto(false)
      }
    }
  }

  const mostrado = escrito ?? labelActual
  const clases = partirClases(trigger.className)

  return (
    <PopoverPrimitive.Root open={abierto && !disabled} onOpenChange={(o) => { if (!o) setAbierto(false) }}>
      <PopoverPrimitive.Anchor asChild>
        <div className={cn('w-full', clases.caja)} data-slot="select-buscable">
          <div className="relative">
          <input
            ref={inputRef}
            id={trigger.id}
            data-nombre={name}
            type="text"
            role="combobox"
            aria-expanded={abierto}
            aria-autocomplete="list"
            aria-invalid={invalido || trigger['aria-invalid'] || undefined}
            aria-label={trigger['aria-label']}
            style={trigger.style}
            data-lista-invalida={invalido ? 'true' : undefined}
            autoComplete="gm-sin-autocompletar"
            spellCheck={false}
            disabled={disabled}
            placeholder={placeholder || 'Buscar…'}
            value={mostrado}
            title={invalido ? 'Elegí una opción de la lista' : trigger.title}
            onFocus={(e) => { e.currentTarget.select(); abrir() }}
            onClick={() => { if (!abierto) abrir() }}
            onChange={(e) => { setEscrito(e.target.value); setInvalido(false); setMarcado(0); setAbierto(true) }}
            onKeyDown={onKeyDown}
            onBlur={salir}
            className={cn(
              'border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex w-full rounded-lg border bg-white py-2 pr-8 pl-3 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30',
              trigger.size === 'sm' ? 'h-8' : 'h-10',
              clases.casilla,
              invalido && 'border-destructive ring-destructive/20 ring-[3px] text-destructive',
            )}
          />
          <ChevronDownIcon
            className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 opacity-50"
            aria-hidden
          />
          </div>
          {name && <input type="hidden" name={name} value={actual} />}
          {invalido && (
            <div className="mt-1 text-xs font-medium text-destructive">No está en la lista: elegí una opción válida.</div>
          )}
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => { if (inputRef.current?.contains(e.target as Node)) e.preventDefault() }}
          onMouseDown={(e) => e.preventDefault()} // el foco se queda en la casilla
          style={{ pointerEvents: 'auto' }} // dentro de un modal el body queda sin clics
          className="z-[150] max-h-72 w-(--radix-popover-trigger-width) min-w-[12rem] overflow-y-auto rounded-md border bg-white p-1 text-popover-foreground shadow-2xl dark:bg-slate-950"
        >
          <div ref={listaRef} role="listbox">
            {visibles.length === 0 && (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">Sin resultados para «{escrito}»</div>
            )}
            {visibles.map((o, i) => (
              <React.Fragment key={o.value}>
              {!filtrando && o.grupo && o.grupo !== visibles[i - 1]?.grupo && (
                <div className="px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground">{o.grupo}</div>
              )}
              <div
                role="option"
                data-indice={i}
                aria-selected={o.value === actual}
                aria-disabled={o.disabled || undefined}
                onMouseEnter={() => setMarcado(i)}
                onClick={() => elegir(o)}
                className={cn(
                  'relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm select-none',
                  i === marcado && 'bg-accent text-accent-foreground',
                  o.disabled && 'pointer-events-none opacity-50',
                )}
              >
                {o.nodo ?? o.label}
                {o.value === actual && (
                  <span className="absolute right-2 flex size-3.5 items-center justify-center"><CheckIcon className="size-4" /></span>
                )}
              </div>
              </React.Fragment>
            ))}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

// ---------- reemplazo de <select> nativo: mismas props (value, onChange(e), <option>, <optgroup>) ----------
type NativoProps = {
  value?: string | number | readonly string[]
  defaultValue?: string | number | readonly string[]
  onChange?: (e: React.ChangeEvent<HTMLSelectElement>) => void
  children?: React.ReactNode
  className?: string
  style?: React.CSSProperties
  disabled?: boolean
  id?: string
  title?: string
  name?: string
  'aria-label'?: string
  /** Texto gris cuando no hay nada elegido (los <select> no lo tenían). */
  placeholder?: string
}

function opcionesNativas(n: React.ReactNode): React.ReactNode {
  return React.Children.map(n, (c) => {
    if (!React.isValidElement(c)) return null
    const p = c.props as Record<string, any>
    if (c.type === 'option') {
      const v = p.value !== undefined ? String(p.value) : texto(p.children)
      return <SelectItem value={v} disabled={!!p.disabled}>{p.children}</SelectItem>
    }
    if (c.type === 'optgroup') return <>{<SelectLabel>{p.label}</SelectLabel>}{opcionesNativas(p.children)}</>
    return opcionesNativas(p.children) // fragments
  })
}

function SelectNativo({ value, defaultValue, onChange, children, className, style, disabled, id, title, name, placeholder, ...resto }: NativoProps) {
  const aStr = (v: NativoProps['value']) => (v === undefined || v === null ? undefined : String(v))
  return (
    <Select
      value={aStr(value)}
      defaultValue={aStr(defaultValue)}
      disabled={disabled}
      name={name}
      onValueChange={(v) => {
        const t = { value: v, name: name ?? '', id: id ?? '' }
        onChange?.({ target: t, currentTarget: t, preventDefault() {}, stopPropagation() {} } as unknown as React.ChangeEvent<HTMLSelectElement>)
      }}
    >
      <SelectTrigger className={className} style={style} id={id} title={title} aria-label={resto['aria-label']}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>{opcionesNativas(children)}</SelectContent>
    </Select>
  )
}

export { SelectNativo }
export { Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel, SelectSeparator }
