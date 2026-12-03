'use client'

// Ficha de proveedor (crear + editar) con el sistema visual Megasur.
// SOLO PRESENTACIÓN: va dentro del <DialogContent> de app/proveedores/page.tsx y usa
// el mismo formData/setFormData, las mismas conversiones de cada campo y el mismo
// guardado (onSubmit = handleSubmit de la página). Las condiciones de pago (acuerdo de pago)
// y la parte fiscal (Ganancias, certificados de exclusión) se editan cada una en su modal
// (FichaFiscalDialog con parte="pago" / "fiscal"), con su propio guardado.

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Building2, Landmark, Receipt, ShieldCheck, ShoppingCart, Wallet } from 'lucide-react'
import { acuerdoDeProveedorConLegado, textoCanal } from '@/lib/compras/acuerdo-pago'
import { DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InputMonto } from '@/components/ui/input-monto'
import { InputCUIT } from '@/components/ui/input-cuit'
import { formatCuit } from '@/lib/formato'
import { normalizarCodigo } from '@/lib/codigos'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select-buscable'
import { Campo, Campos, ConUnidad, FichaCabecera, FichaCuerpo, FichaMeta, FichaPie, FichaSeccion } from '@/components/ficha/ficha'
import { PROVINCIAS_ARGENTINA, TIPOS_IVA_DJ, CONDICIONES_PAGO } from '@/lib/constants'

type FormProveedor = Record<string, any>

interface Props {
  formData: FormProveedor
  setFormData: (f: any) => void
  editando: boolean
  onSubmit: (e: FormEvent) => void
  onCancelar: () => void
  /** Abre la Ficha Fiscal de siempre (solo al editar un proveedor existente). */
  onFichaFiscal?: () => void
  /** Abre el modal de condiciones de pago (acuerdo de pago). Solo al editar y con permiso. */
  onCondicionesPago?: () => void
  /** Fila del proveedor tal como está en la base (para mostrar el acuerdo de pago guardado). */
  proveedorGuardado?: Record<string, any> | null
  /** Id del proveedor que se edita (para no contarlo como dueño de su propio código). */
  proveedorId?: string | null
}

type InfoCodigo = { sugerido: string; codigo: string | null; disponible: boolean; ocupado_por: { id: string; nombre: string; activo: boolean } | null }

const iniciales = (n: string) => n.trim().split(/\s+/).slice(0, 2).map(p => p[0]).join('').toUpperCase() || '?'

export function FichaProveedor({ formData, setFormData, editando, onSubmit, onCancelar, onFichaFiscal, onCondicionesPago, proveedorGuardado, proveedorId }: Props) {
  const acuerdo = editando && proveedorGuardado ? acuerdoDeProveedorConLegado(proveedorGuardado) : null
  const set = (campo: string, valor: any) => setFormData({ ...formData, [campo]: valor })

  // Código de proveedor: NUNCA repetido. Se consulta mientras se escribe; si está tomado se
  // muestra de quién es y se sugiere el primer número libre (en el alta se propone solo).
  const [infoCodigo, setInfoCodigo] = useState<InfoCodigo | null>(null)
  const propuesto = useRef(false)
  useEffect(() => {
    let vivo = true
    const t = setTimeout(async () => {
      try {
        const codigo = normalizarCodigo(formData.codigo_proveedor)
        const qs = new URLSearchParams({ entidad: 'proveedor', ...(codigo ? { codigo } : {}), ...(proveedorId ? { excluir: proveedorId } : {}) })
        const r = await fetch(`/api/codigos?${qs}`)
        if (!vivo || !r.ok) return
        const info: InfoCodigo = await r.json()
        setInfoCodigo(info)
        if (!editando && !propuesto.current && !formData.codigo_proveedor) {
          propuesto.current = true
          setFormData((p: any) => (p.codigo_proveedor ? p : { ...p, codigo_proveedor: info.sugerido }))
        }
      } catch { /* sin aviso si falla la consulta */ }
    }, 300)
    return () => { vivo = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.codigo_proveedor, proveedorId, editando])
  const codigoTomado = !!infoCodigo?.ocupado_por && normalizarCodigo(formData.codigo_proveedor) === infoCodigo.codigo
  const faltaProvincia = !formData.provincia

  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
      <DialogTitle className="sr-only">{editando ? 'Editar proveedor' : 'Nuevo proveedor'}</DialogTitle>
      <FichaCabecera
        foto={<div className="grid size-16 place-items-center rounded-xl bg-azul-600 text-xl font-bold text-white sm:size-[72px]">{iniciales(formData.nombre || '')}</div>}
        titulo={formData.nombre?.trim() || (editando ? 'Proveedor sin nombre' : 'Nuevo proveedor')}
        meta={
          <>
            {formData.codigo_proveedor && <FichaMeta label="Código">{formData.codigo_proveedor}</FichaMeta>}
            {formData.cuit && <FichaMeta label="CUIT">{formatCuit(formData.cuit)}</FichaMeta>}
            {!editando && <span>Completá al menos el nombre y el CUIT</span>}
          </>
        }
      />

      <FichaCuerpo secciones={[
        { id: 'datos', titulo: 'Datos y contacto' },
        { id: 'compra', titulo: 'Condiciones de compra' },
        { id: 'pago', titulo: 'Condiciones de pago' },
        { id: 'fiscal', titulo: 'Fiscal', nota: faltaProvincia ? 'falta provincia' : undefined, aviso: faltaProvincia },
        { id: 'banco', titulo: 'Banco' },
      ]}>
        <FichaSeccion id="datos" titulo="Datos y contacto" icono={Building2} ayuda="A quién le compramos y cómo lo ubicamos.">
          <Campos>
            <Campo label="Nombre" nota="obligatorio" ancho={2}>
              <Input id="nombre" value={formData.nombre} onChange={e => set('nombre', e.target.value)} required />
            </Campo>
            <Campo label="Sigla">
              <Input id="sigla" value={formData.sigla} onChange={e => set('sigla', e.target.value)} />
            </Campo>
            <Campo label="Código de proveedor">
              <Input id="codigo_proveedor" className={`tabular-nums ${codigoTomado ? 'border-red-400' : ''}`} value={formData.codigo_proveedor} onChange={e => set('codigo_proveedor', e.target.value)} placeholder={infoCodigo?.sugerido ? `${infoCodigo.sugerido} (primero libre)` : ''} />
              {codigoTomado && infoCodigo?.ocupado_por && (
                <div className="mt-1 text-xs text-red-600">
                  El código {infoCodigo.codigo} ya lo tiene <b>{infoCodigo.ocupado_por.nombre}</b>{infoCodigo.ocupado_por.activo ? '' : ' (dado de baja)'}.{' '}
                  <button type="button" className="font-semibold text-azul-700 underline" onClick={() => set('codigo_proveedor', infoCodigo.sugerido)}>Usar el {infoCodigo.sugerido}</button>
                </div>
              )}
            </Campo>
            <Campo label="CUIT" nota="vacío o 00-00000000-0 = sin CUIT (sin factura)">
              <InputCUIT id="cuit" className="tabular-nums" value={formData.cuit} onChange={v => set('cuit', v)} placeholder="20-12345678-9" />
            </Campo>
            <Campo label="Tipo de proveedor">
              <Select value={formData.tipo_proveedor} onValueChange={v => set('tipo_proveedor', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="mercaderia_general">Mercadería general</SelectItem>
                  <SelectItem value="servicios">Servicios</SelectItem>
                  <SelectItem value="transporte">Transporte</SelectItem>
                </SelectContent>
              </Select>
            </Campo>
            <Campo label="Dirección" ancho={2}>
              <Input id="direccion" value={formData.direccion} onChange={e => set('direccion', e.target.value)} />
            </Campo>
            <Campo label="Localidad">
              <Input id="localidad" value={formData.localidad} onChange={e => set('localidad', e.target.value)} />
            </Campo>
            <Campo label="Código postal">
              <Input id="codigo_postal" className="tabular-nums" value={formData.codigo_postal} onChange={e => set('codigo_postal', e.target.value)} />
            </Campo>
            <Campo label="Teléfono de oficina">
              <Input id="telefono_oficina" value={formData.telefono_oficina} onChange={e => set('telefono_oficina', e.target.value)} />
            </Campo>
            <Campo label="Email de oficina">
              <Input id="mail_oficina" type="email" value={formData.mail_oficina} onChange={e => set('mail_oficina', e.target.value)} />
            </Campo>
            <Campo label="Teléfono del vendedor">
              <Input id="telefono_vendedor" value={formData.telefono_vendedor} onChange={e => set('telefono_vendedor', e.target.value)} />
            </Campo>
            <Campo label="Email del vendedor">
              <Input id="mail_vendedor" type="email" value={formData.mail_vendedor} onChange={e => set('mail_vendedor', e.target.value)} />
            </Campo>
            <Campo label="Mail para órdenes de compra" nota="a esta casilla se le envía la orden; varios separados por coma" ancho={2}>
              <Input id="mail_ordenes_compra" value={formData.mail_ordenes_compra ?? ''} onChange={e => set('mail_ordenes_compra', e.target.value)} placeholder="pedidos@proveedor.com" autoComplete="off" />
            </Campo>
            <Campo label="Mail para órdenes de pago" nota="a esta casilla se le envía la orden de pago cuando queda pagada; varios separados por coma. Vacío: va al de oficina" ancho={2}>
              <Input id="mail_ordenes_pago" value={formData.mail_ordenes_pago ?? ''} onChange={e => set('mail_ordenes_pago', e.target.value)} placeholder="pagos@proveedor.com" autoComplete="off" />
            </Campo>
          </Campos>
        </FichaSeccion>

        <FichaSeccion id="compra" titulo="Condiciones de compra" icono={ShoppingCart} ayuda="Cómo nos factura.">
          <Campos>
            <Campo label="Sus descuentos se aplican" ancho={2}>
              <Select value={formData.tipo_descuento} onValueChange={v => set('tipo_descuento', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cascada">En cascada (uno sobre otro)</SelectItem>
                  <SelectItem value="sobre_lista">Sobre precio lista (todos sobre el precio base)</SelectItem>
                </SelectContent>
              </Select>
            </Campo>
            <Campo label="Artículos mixtos: % con factura" nota="el resto viene sin factura; vacío = 50 %">
              <ConUnidad unidad="%">
                <InputMonto id="mixto_pct_factura" decimales={0} soloPositivos className="tabular-nums" value={formData.mixto_pct_factura ?? null}
                  onChange={v => set('mixto_pct_factura', v == null ? null : Math.min(100, Math.max(0, v)))} placeholder="50" />
              </ConUnidad>
            </Campo>
            <Campo label="Unidad de facturación" nota="si el artículo no tiene una propia" ancho={2}>
              <Select value={formData.default_unidad_factura} onValueChange={v => set('default_unidad_factura', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="UNIDAD">Unidad (cantidad exacta)</SelectItem>
                  <SelectItem value="BULTO">Bulto (multiplica por un/bulto)</SelectItem>
                  <SelectItem value="CAJA">Caja (multiplica por un/bulto)</SelectItem>
                  <SelectItem value="PACK">Pack (multiplica por un/bulto)</SelectItem>
                  <SelectItem value="DOCENA">Docena (multiplica por 12)</SelectItem>
                </SelectContent>
              </Select>
            </Campo>
          </Campos>
        </FichaSeccion>

        <FichaSeccion id="pago" titulo="Condiciones de pago" icono={Wallet} ayuda="Cuándo y cómo le pagamos. Lo toman la orden de compra y los vencimientos.">
          {!acuerdo ? (
            <p className="text-[13px] text-neutro-500">Se carga una vez creado el proveedor.</p>
          ) : (
            <div className="flex flex-wrap items-start gap-3 rounded-xl border bg-neutro-50/60 px-4 py-3">
              <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
                <dt className="font-semibold text-neutro-600">Con factura</dt>
                <dd className="text-neutro-700">
                  {textoCanal(acuerdo.blanco)}
                  {acuerdo.blanco.de_legado && <span className="text-alerta-600"> (dato viejo: falta cargar el acuerdo)</span>}
                </dd>
                <dt className="font-semibold text-neutro-600">Sin factura</dt>
                <dd className="text-neutro-700">{acuerdo.negro ? textoCanal(acuerdo.negro) : 'Igual que con factura'}</dd>
              </dl>
              {onCondicionesPago && <Button type="button" variant="outline" onClick={onCondicionesPago}>Editar</Button>}
            </div>
          )}
        </FichaSeccion>

        <FichaSeccion id="fiscal" titulo="Fiscal" icono={Receipt} aviso={faltaProvincia}
          ayuda="Provincia y tipo de IVA para la declaración jurada, y percepciones (solo en comprobantes con IVA).">
          <Campos>
            <Campo label="Provincia" nota="obligatorio" error={faltaProvincia}>
              <Select value={formData.provincia} onValueChange={value => {
                const prov = PROVINCIAS_ARGENTINA.find(p => p.nombre === value)
                setFormData({ ...formData, provincia: value, codigo_provincia_dj: prov?.codigo || 1 })
              }}>
                <SelectTrigger><SelectValue placeholder="Elegir provincia" /></SelectTrigger>
                <SelectContent>
                  {PROVINCIAS_ARGENTINA.map(p => <SelectItem key={p.codigo} value={p.nombre}>{p.nombre}</SelectItem>)}
                </SelectContent>
              </Select>
            </Campo>
            <Campo label="Código de provincia (DJ)">
              <Input value={formData.codigo_provincia_dj} disabled className="bg-neutro-100 tabular-nums" />
            </Campo>
            <Campo label="Tipo de IVA" nota="DJ Gestión" ancho={2}>
              <Select value={String(formData.tipo_iva)} onValueChange={v => set('tipo_iva', Number.parseInt(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TIPOS_IVA_DJ.map(t => <SelectItem key={t.codigo} value={String(t.codigo)}>{t.codigo} - {t.nombre}</SelectItem>)}
                </SelectContent>
              </Select>
            </Campo>
            <Campo label="Percepción IVA">
              <ConUnidad unidad="%">
                <InputMonto id="percepcion_iva" className="tabular-nums" value={formData.percepcion_iva}
                  onChange={v => set('percepcion_iva', v ?? 0)} placeholder="0,00" />
              </ConUnidad>
            </Campo>
            <Campo label="Percepción IIBB">
              <ConUnidad unidad="%">
                <InputMonto id="percepcion_iibb" className="tabular-nums" value={formData.percepcion_iibb}
                  onChange={v => set('percepcion_iibb', v ?? 0)} placeholder="0,00" />
              </ConUnidad>
            </Campo>
          </Campos>
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border bg-neutro-50/60 px-4 py-3">
            <ShieldCheck className="size-5 shrink-0 text-azul-500" />
            <p className="min-w-0 flex-1 text-[13px] text-neutro-500">
              La retención de Ganancias (RG 830) y los certificados de exclusión se cargan en la <b className="font-semibold text-neutro-600">ficha fiscal</b>.
              {!editando && ' Disponible una vez creado el proveedor.'}
            </p>
            {editando && onFichaFiscal && <Button type="button" variant="outline" onClick={onFichaFiscal}>Abrir ficha fiscal</Button>}
          </div>
        </FichaSeccion>

        <FichaSeccion id="banco" titulo="Banco" icono={Landmark} ayuda="Para las transferencias de las órdenes de pago.">
          <Campos>
            <Campo label="Banco">
              <Input id="banco_nombre" value={formData.banco_nombre} onChange={e => set('banco_nombre', e.target.value)} />
            </Campo>
            <Campo label="Tipo de cuenta">
              <Input id="banco_tipo_cuenta" value={formData.banco_tipo_cuenta} onChange={e => set('banco_tipo_cuenta', e.target.value)} placeholder="Ej: CC, CA" />
            </Campo>
            <Campo label="Número de cuenta">
              <Input id="banco_numero_cuenta" className="tabular-nums" value={formData.banco_numero_cuenta} onChange={e => set('banco_numero_cuenta', e.target.value)} />
            </Campo>
            <Campo label="CBU o alias">
              <Input id="banco_cuenta" value={formData.banco_cuenta} onChange={e => set('banco_cuenta', e.target.value)} />
            </Campo>
          </Campos>
        </FichaSeccion>
      </FichaCuerpo>

      <FichaPie mensaje={faltaProvincia ? <span className="font-semibold text-alerta-600">Falta la provincia para la declaración jurada.</span> : null}>
        <Button type="button" variant="outline" onClick={onCancelar}>Cancelar</Button>
        <Button type="submit">{editando ? 'Guardar cambios' : 'Crear proveedor'}</Button>
      </FichaPie>
    </form>
  )
}
