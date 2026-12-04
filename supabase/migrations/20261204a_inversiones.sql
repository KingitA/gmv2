-- ═════════════════════════════════════════════════════════════════════════════
-- MÓDULO DE INVERSIONES — 04/12/2026 (docs/inversiones/PLAN.md)
--
-- Solo agrega: columnas nuevas en cuentas_inversion y tablas inv_*. No cambia
-- saldos, kardex, bancos ni la conciliación. Idempotente (se puede correr dos veces).
--
--  1. cuentas_inversion ampliada (carteras: titular, custodio, dueño económico…)
--  2. Catálogo de instrumentos + precios + tipos de cambio
--  3. Posiciones, movimientos, snapshots, importaciones, transferencias, flujos
--  4. Alertas (umbrales) y auditoría
--  5. inv_aplicar(jsonb): ÚNICA escritura, atómica, con control de versión
--  6. Bucket privado "inversiones" y datos iniciales (4 carteras, monedas)
-- ═════════════════════════════════════════════════════════════════════════════

-- ─── 1. Cuentas de inversión (carteras) ─────────────────────────────────────
ALTER TABLE public.cuentas_inversion DROP CONSTRAINT IF EXISTS cuentas_inversion_tipo_instrumento_check;
ALTER TABLE public.cuentas_inversion
  ADD CONSTRAINT cuentas_inversion_tipo_instrumento_check
  CHECK (tipo_instrumento IN ('ON', 'ACCIONES', 'CEDEARS', 'FCI', 'CAUCION', 'CARTERA'));

ALTER TABLE public.cuentas_inversion
  ADD COLUMN IF NOT EXISTS es_cartera            boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS titular               text,
  ADD COLUMN IF NOT EXISTS custodio              text,
  ADD COLUMN IF NOT EXISTS propietario_economico text NOT NULL DEFAULT 'Distribuidora',
  ADD COLUMN IF NOT EXISTS es_propia             boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS metodo_actualizacion  text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS responsable_id        uuid,
  ADD COLUMN IF NOT EXISTS cuenta_bancaria_id    uuid REFERENCES public.cuentas_bancarias(id),
  ADD COLUMN IF NOT EXISTS descripcion           text,
  ADD COLUMN IF NOT EXISTS orden                 integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS archivada_at          timestamptz,
  ADD COLUMN IF NOT EXISTS archivada_por         uuid,
  ADD COLUMN IF NOT EXISTS version               integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at            timestamptz NOT NULL DEFAULT now();

DO $$ BEGIN
  ALTER TABLE public.cuentas_inversion ADD CONSTRAINT cuentas_inversion_metodo_check
    CHECK (metodo_actualizacion IN ('captura', 'manual', 'banco', 'mixto'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN public.cuentas_inversion.es_cartera IS 'true = cartera del módulo de inversiones (docs/inversiones). false = las 5 "cajas Bolsa" viejas de B4b.';
COMMENT ON COLUMN public.cuentas_inversion.es_propia IS 'Si los fondos son de la distribuidora (suman al patrimonio consolidado), sin importar el titular de la cuenta.';
COMMENT ON COLUMN public.cuentas_inversion.cuenta_bancaria_id IS 'Cartera que ES una cuenta de Bancos (MercadoPago): su saldo ya está en Bancos y no se suma dos veces.';

-- ─── 2. Catálogo de instrumentos ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_instrumentos (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticker                text NOT NULL,
  nombre                text NOT NULL,
  tipo                  text NOT NULL DEFAULT 'OTRO'
                        CHECK (tipo IN ('ACCION','CEDEAR','BONO','LETRA','ON','FCI','CAUCION','MONEDA','ETF','PLAZO_FIJO','OTRO')),
  ajuste                text CHECK (ajuste IN ('CER','TASA_FIJA','TASA_VARIABLE','DUAL','DOLAR_LINKED','HARD_DOLLAR','TAMAR','UVA','OTRO')),
  emisor                text,
  sector                text,
  pais                  text DEFAULT 'Argentina',
  moneda_denominacion   text NOT NULL DEFAULT 'ARS' CHECK (moneda_denominacion IN ('ARS','USD','OTRA')),
  moneda_cotizacion     text NOT NULL DEFAULT 'ARS' CHECK (moneda_cotizacion IN ('ARS','USD','OTRA')),
  factor_cotizacion     numeric(14,4) NOT NULL DEFAULT 1 CHECK (factor_cotizacion > 0),
  isin                  text,
  otros_ids             jsonb NOT NULL DEFAULT '{}'::jsonb,
  vencimiento           date,
  tasa_cupon            numeric(10,4),
  plazo_liquidez_dias   integer,
  restriccion_liquidez  text,
  caracteristicas       jsonb NOT NULL DEFAULT '{}'::jsonb,
  ultimo_precio         numeric(28,10),
  ultimo_precio_moneda  text,
  ultimo_precio_at      timestamptz,
  ultimo_precio_fuente  text,
  activo                boolean NOT NULL DEFAULT true,
  creado_por            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_instrumentos_ticker_uq ON public.inv_instrumentos (upper(ticker));
COMMENT ON COLUMN public.inv_instrumentos.factor_cotizacion IS 'Nominales por los que se cotiza el precio: 1 (acciones, FCI), 100 (bonos y ON: precio cada 100 VN), 1000…';
COMMENT ON COLUMN public.inv_instrumentos.plazo_liquidez_dias IS 'Días para tener la plata (configurado o respaldado; null = sin dato). No se asume por categoría.';

CREATE TABLE IF NOT EXISTS public.inv_precios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrumento_id  uuid NOT NULL REFERENCES public.inv_instrumentos(id),
  fecha           date NOT NULL,
  al              timestamptz,
  precio          numeric(28,10) NOT NULL,
  moneda          text NOT NULL DEFAULT 'ARS',
  factor          numeric(14,4) NOT NULL DEFAULT 1,
  fuente          text NOT NULL,           -- captura | manual | api:<proveedor>
  cuenta_id       uuid REFERENCES public.cuentas_inversion(id),
  importacion_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_precios_uq
  ON public.inv_precios (instrumento_id, fecha, fuente, COALESCE(cuenta_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS inv_precios_instr_fecha ON public.inv_precios (instrumento_id, fecha DESC);

CREATE TABLE IF NOT EXISTS public.inv_tipos_cambio (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fecha      date NOT NULL,
  tipo       text NOT NULL DEFAULT 'BROKER',   -- BROKER | MEP | CCL | OFICIAL
  valor      numeric(18,6) NOT NULL CHECK (valor > 0),
  fuente     text NOT NULL,
  cuenta_id  uuid REFERENCES public.cuentas_inversion(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_tc_uq
  ON public.inv_tipos_cambio (fecha, tipo, fuente, COALESCE(cuenta_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ─── 3. Importaciones, snapshots, posiciones, movimientos ───────────────────
CREATE TABLE IF NOT EXISTS public.inv_importaciones (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id        uuid NOT NULL REFERENCES public.cuentas_inversion(id),
  estado           text NOT NULL DEFAULT 'leida' CHECK (estado IN ('leida','confirmada','descartada','error')),
  archivos         jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{path, nombre, mime, sha256, bytes}]
  hash_contenido   text,
  fecha_valuacion  timestamptz,
  alcance          text CHECK (alcance IN ('completa','parcial')),
  lectura          jsonb,     -- lo que devolvió la IA (crudo, normalizado)
  revisada         jsonb,     -- lo que confirmó la persona
  advertencias     jsonb NOT NULL DEFAULT '[]'::jsonb,
  es_historica     boolean NOT NULL DEFAULT false,
  snapshot_id      uuid,
  modelo_ia        text,
  error            text,
  creado_por       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  confirmado_por   uuid,
  confirmado_at    timestamptz,
  descartado_por   uuid,
  descartado_at    timestamptz
);
CREATE INDEX IF NOT EXISTS inv_importaciones_cuenta ON public.inv_importaciones (cuenta_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS inv_importaciones_contenido_uq
  ON public.inv_importaciones (cuenta_id, hash_contenido) WHERE estado = 'confirmada' AND hash_contenido IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.inv_snapshots (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id          uuid NOT NULL REFERENCES public.cuentas_inversion(id),
  fecha_valuacion    timestamptz NOT NULL,
  fecha              date NOT NULL,
  fuente             text NOT NULL CHECK (fuente IN ('captura','manual','sistema','banco')),
  alcance            text NOT NULL DEFAULT 'completa' CHECK (alcance IN ('completa','parcial')),
  es_inicial         boolean NOT NULL DEFAULT false,
  es_historica       boolean NOT NULL DEFAULT false,
  importacion_id     uuid REFERENCES public.inv_importaciones(id),
  total_ars          numeric(20,2) NOT NULL DEFAULT 0,
  total_informado    numeric(20,2),
  liquidez_ars       numeric(20,2) NOT NULL DEFAULT 0,
  tipo_cambio        numeric(18,6),
  tipo_cambio_fuente text,
  flujo_externo_ars  numeric(20,2) NOT NULL DEFAULT 0,   -- aportes − retiros desde la valuación anterior (para TWR)
  anulado            boolean NOT NULL DEFAULT false,
  anulado_por        uuid,
  anulado_at         timestamptz,
  anulado_motivo     text,
  creado_por         uuid,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_snapshots_cuenta_fecha ON public.inv_snapshots (cuenta_id, fecha_valuacion DESC) WHERE NOT anulado;
CREATE INDEX IF NOT EXISTS inv_snapshots_fecha ON public.inv_snapshots (fecha) WHERE NOT anulado;

CREATE TABLE IF NOT EXISTS public.inv_snapshot_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id         uuid NOT NULL REFERENCES public.inv_snapshots(id),
  instrumento_id      uuid NOT NULL REFERENCES public.inv_instrumentos(id),
  cantidad            numeric(28,8) NOT NULL,
  precio              numeric(28,10),
  moneda_precio       text,
  factor              numeric(14,4),
  importe_ars         numeric(20,2) NOT NULL,
  porcentaje          numeric(9,4),
  costo_informado     numeric(28,10),
  resultado_informado numeric(20,2),
  var_pct_informada   numeric(12,4),
  categoria_broker    text,
  texto_original      text
);
CREATE INDEX IF NOT EXISTS inv_snapshot_items_snap ON public.inv_snapshot_items (snapshot_id);
CREATE INDEX IF NOT EXISTS inv_snapshot_items_instr ON public.inv_snapshot_items (instrumento_id);

CREATE TABLE IF NOT EXISTS public.inv_posiciones (
  cuenta_id          uuid NOT NULL REFERENCES public.cuentas_inversion(id),
  instrumento_id     uuid NOT NULL REFERENCES public.inv_instrumentos(id),
  cantidad           numeric(28,8) NOT NULL DEFAULT 0,
  costo_ars          numeric(20,2),          -- costo conocido de la tenencia (null = desconocido)
  costo_usd          numeric(20,2),
  costo_origen       text,                   -- operaciones | broker | mixto | null
  precio             numeric(28,10),
  precio_moneda      text,
  factor             numeric(14,4) NOT NULL DEFAULT 1,
  valuacion_ars      numeric(20,2) NOT NULL DEFAULT 0,
  precio_at          timestamptz,
  precio_fuente      text,
  cantidad_at        timestamptz,
  cantidad_fuente    text,
  resultado_realizado_ars numeric(20,2) NOT NULL DEFAULT 0,
  cobrado_ars        numeric(20,2) NOT NULL DEFAULT 0,   -- intereses, dividendos, rendimientos
  cerrada            boolean NOT NULL DEFAULT false,
  cerrada_at         timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cuenta_id, instrumento_id)
);

CREATE TABLE IF NOT EXISTS public.inv_transferencias (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_origen_id      uuid NOT NULL REFERENCES public.cuentas_inversion(id),
  destino_tipo          text NOT NULL CHECK (destino_tipo IN ('BANCO','INVERSION')),
  cuenta_bancaria_id    uuid REFERENCES public.cuentas_bancarias(id),
  cuenta_destino_id     uuid REFERENCES public.cuentas_inversion(id),
  monto                 numeric(20,2) NOT NULL CHECK (monto > 0),
  moneda                text NOT NULL DEFAULT 'ARS',
  fecha                 date NOT NULL,
  estado                text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','acreditada','anulada')),
  kardex_id             uuid,
  banco_movimiento_id   uuid,
  observaciones         text,
  creado_por            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  acreditada_por        uuid,
  acreditada_at         timestamptz,
  anulada_por           uuid,
  anulada_at            timestamptz,
  anulada_motivo        text
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_transferencias_bm_uq ON public.inv_transferencias (banco_movimiento_id) WHERE banco_movimiento_id IS NOT NULL AND estado <> 'anulada';

CREATE TABLE IF NOT EXISTS public.inv_movimientos (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id           uuid NOT NULL REFERENCES public.cuentas_inversion(id),
  instrumento_id      uuid REFERENCES public.inv_instrumentos(id),
  tipo                text NOT NULL CHECK (tipo IN (
                        'POSICION_INICIAL','COMPRA','VENTA','SUSCRIPCION','RESCATE','INGRESO_INFERIDO','EGRESO_INFERIDO',
                        'AJUSTE','INTERES','DIVIDENDO','AMORTIZACION','RENDIMIENTO','GASTO','COMISION','APORTE','RETIRO',
                        'TRANSFERENCIA_ENTRADA','TRANSFERENCIA_SALIDA','VENCIMIENTO')),
  estado              text NOT NULL DEFAULT 'confirmado' CHECK (estado IN ('confirmado','inferido','pendiente','anulado')),
  fecha               date NOT NULL,
  fecha_exacta        boolean NOT NULL DEFAULT true,
  cantidad            numeric(28,8),          -- con signo: + entra, − sale
  precio              numeric(28,10),
  precio_es_referencia boolean NOT NULL DEFAULT false,
  moneda              text NOT NULL DEFAULT 'ARS',
  factor              numeric(14,4) NOT NULL DEFAULT 1,
  importe             numeric(20,2),          -- efecto en plata, en "moneda", con signo
  importe_ars         numeric(20,2),
  tipo_cambio         numeric(18,6),
  gastos              numeric(20,2) NOT NULL DEFAULT 0,
  costo_asignado_ars  numeric(20,2),          -- costo que sale (ventas/egresos), por promedio ponderado
  resultado_realizado_ars numeric(20,2),      -- solo confirmados con precio
  origen_fondos       text,
  es_flujo_externo    boolean NOT NULL DEFAULT false,  -- aporte/retiro de la empresa (no es rentabilidad)
  importacion_id      uuid REFERENCES public.inv_importaciones(id),
  snapshot_id         uuid REFERENCES public.inv_snapshots(id),
  transferencia_id    uuid REFERENCES public.inv_transferencias(id),
  banco_movimiento_id uuid,
  comprobante_path    text,
  observaciones       text,
  idem_key            text,
  creado_por          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  clasificado_por     uuid,
  clasificado_at      timestamptz,
  anulado_por         uuid,
  anulado_at          timestamptz,
  anulado_motivo      text
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_movimientos_idem_uq ON public.inv_movimientos (idem_key) WHERE idem_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS inv_movimientos_bm_uq ON public.inv_movimientos (banco_movimiento_id) WHERE banco_movimiento_id IS NOT NULL AND estado <> 'anulado';
CREATE INDEX IF NOT EXISTS inv_movimientos_cuenta_fecha ON public.inv_movimientos (cuenta_id, fecha DESC);
CREATE INDEX IF NOT EXISTS inv_movimientos_instr_fecha ON public.inv_movimientos (instrumento_id, fecha DESC);
CREATE INDEX IF NOT EXISTS inv_movimientos_pendientes ON public.inv_movimientos (estado) WHERE estado IN ('inferido','pendiente');

CREATE TABLE IF NOT EXISTS public.inv_flujos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrumento_id  uuid NOT NULL REFERENCES public.inv_instrumentos(id),
  fecha           date NOT NULL,
  tipo            text NOT NULL CHECK (tipo IN ('CUPON','AMORTIZACION','VENCIMIENTO','DIVIDENDO')),
  monto_por_vn    numeric(28,10),         -- por cada 1 de valor nominal (o por acción)
  moneda          text NOT NULL DEFAULT 'ARS',
  fuente          text,
  notas           text,
  creado_por      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instrumento_id, fecha, tipo)
);

-- ─── 4. Alertas y auditoría ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_alertas_config (
  clave        text PRIMARY KEY,
  valor        numeric NOT NULL,
  descripcion  text NOT NULL,
  activa       boolean NOT NULL DEFAULT true,
  updated_por  uuid,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.inv_alertas_config (clave, valor, descripcion) VALUES
  ('concentracion_emisor_pct', 25, 'Avisar si un emisor supera este % del patrimonio invertido'),
  ('concentracion_activo_pct', 20, 'Avisar si un activo supera este % del patrimonio invertido'),
  ('dias_sin_actualizar', 7, 'Avisar si una cartera no se actualiza hace más de estos días'),
  ('dias_precio_viejo', 5, 'Avisar si el precio de un activo tiene más de estos días'),
  ('dias_vencimiento', 30, 'Avisar vencimientos y cupones dentro de estos días'),
  ('variacion_pct', 10, 'Avisar si un activo sube o baja más de este % entre dos valuaciones'),
  ('diferencia_importe_pct', 1, 'Avisar si cantidad × precio difiere del importe informado más de este %'),
  ('dias_transferencia_pendiente', 3, 'Avisar transferencias sin acreditar después de estos días')
ON CONFLICT (clave) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.inv_auditoria (
  id          bigserial PRIMARY KEY,
  tabla       text NOT NULL,
  registro_id text,
  accion      text NOT NULL,
  antes       jsonb,
  despues     jsonb,
  usuario_id  uuid,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_auditoria_tabla ON public.inv_auditoria (tabla, registro_id, at DESC);

CREATE OR REPLACE FUNCTION public.inv_auditar() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_usuario uuid := NULLIF(current_setting('inv.usuario', true), '')::uuid;
  v_fila jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
  INSERT INTO inv_auditoria (tabla, registro_id, accion, antes, despues, usuario_id)
  VALUES (TG_TABLE_NAME,
          COALESCE(v_fila->>'id', v_fila->>'clave', (v_fila->>'cuenta_id') || ':' || (v_fila->>'instrumento_id')),
          TG_OP,
          CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) END,
          CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) END,
          COALESCE(v_usuario, auth.uid()));
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inv_instrumentos','inv_posiciones','inv_movimientos','inv_snapshots','inv_importaciones',
                           'inv_transferencias','inv_flujos','inv_alertas_config','cuentas_inversion'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'auditoria_' || t, t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.inv_auditar()', 'auditoria_' || t, t);
  END LOOP;
END $$;

-- Nada se borra: snapshots, items y movimientos se anulan, nunca se eliminan
CREATE OR REPLACE FUNCTION public.inv_no_borrar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inversiones: % no se borra (se anula con motivo)', TG_TABLE_NAME;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inv_snapshots','inv_snapshot_items','inv_movimientos','inv_importaciones','inv_posiciones'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'no_borrar_' || t, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.inv_no_borrar()', 'no_borrar_' || t, t);
  END LOOP;
END $$;

-- RLS: sin políticas para authenticated → solo se lee/escribe por las rutas del módulo (service role + permiso "inversiones")
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inv_instrumentos','inv_precios','inv_tipos_cambio','inv_importaciones','inv_snapshots','inv_snapshot_items',
                           'inv_posiciones','inv_transferencias','inv_movimientos','inv_flujos','inv_alertas_config','inv_auditoria'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE public.inv_auditoria_id_seq TO service_role;

-- ─── 5. inv_aplicar: la ÚNICA escritura del módulo ──────────────────────────
-- Recibe lo que calculó el motor (lib/inversiones) ya validado y lo escribe en UNA
-- transacción. Claves de p (todas opcionales salvo usuario_id):
--   cuenta_id, version_esperada     → control de concurrencia (falla si otra persona actualizó)
--   importacion_id                  → se marca confirmada (falla si ya lo estaba)
--   snapshot {..}, items [..]       → fotografía nueva
--   posiciones [..]                 → upsert de la posición actual
--   movimientos [..]                → altas (idem_key: no se duplican)
--   movimientos_cambios [{id,..}]   → clasificar / anular (solo columnas permitidas)
--   precios [..], tipos_cambio [..], ultimo_precio [{instrumento_id, precio, moneda, at, fuente}]
--   transferencias [..], transferencias_cambios [{id,..}]
--   kardex {..}                     → retiro a banco: kardex_registrar (TRANSFERENCIA_INTERNA)
--   banco_movimiento {id, kardex}   → vincula el crédito del banco con ese kardex, como la conciliación
--   anular_snapshot {id, motivo}, importacion_descartar {id}
CREATE OR REPLACE FUNCTION public.inv_aplicar(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_usuario   uuid := NULLIF(p->>'usuario_id', '')::uuid;
  v_cuenta    uuid := NULLIF(p->>'cuenta_id', '')::uuid;
  v_version   integer;
  v_snap      uuid;
  v_kardex    uuid;
  v_n_mov     integer := 0;
  r           jsonb;
  m           inv_movimientos;
  t           inv_transferencias;
BEGIN
  IF v_usuario IS NULL THEN RAISE EXCEPTION 'inv_aplicar: falta usuario_id'; END IF;
  PERFORM set_config('inv.usuario', v_usuario::text, true);

  IF v_cuenta IS NOT NULL THEN
    SELECT version INTO v_version FROM cuentas_inversion WHERE id = v_cuenta FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inv_aplicar: no existe la cuenta %', v_cuenta; END IF;
    IF p ? 'version_esperada' AND (p->>'version_esperada')::int <> v_version THEN
      RAISE EXCEPTION 'CONFLICTO_VERSION: la cartera cambió mientras revisabas (versión % y esperabas %). Volvé a cargarla.', v_version, p->>'version_esperada';
    END IF;
  END IF;

  IF p ? 'importacion_id' THEN
    PERFORM 1 FROM inv_importaciones WHERE id = (p->>'importacion_id')::uuid AND estado = 'confirmada' FOR UPDATE;
    IF FOUND THEN RAISE EXCEPTION 'YA_CONFIRMADA: esa importación ya se aplicó'; END IF;
  END IF;

  -- Snapshot + renglones
  IF p ? 'snapshot' THEN
    r := p->'snapshot';
    INSERT INTO inv_snapshots (id, cuenta_id, fecha_valuacion, fecha, fuente, alcance, es_inicial, es_historica, importacion_id,
      total_ars, total_informado, liquidez_ars, tipo_cambio, tipo_cambio_fuente, flujo_externo_ars, creado_por)
    VALUES (COALESCE((r->>'id')::uuid, gen_random_uuid()), (r->>'cuenta_id')::uuid, (r->>'fecha_valuacion')::timestamptz, (r->>'fecha')::date,
      r->>'fuente', COALESCE(r->>'alcance', 'completa'), COALESCE((r->>'es_inicial')::boolean, false), COALESCE((r->>'es_historica')::boolean, false),
      NULLIF(r->>'importacion_id', '')::uuid, COALESCE((r->>'total_ars')::numeric, 0), (r->>'total_informado')::numeric,
      COALESCE((r->>'liquidez_ars')::numeric, 0), (r->>'tipo_cambio')::numeric, r->>'tipo_cambio_fuente',
      COALESCE((r->>'flujo_externo_ars')::numeric, 0), v_usuario)
    RETURNING id INTO v_snap;

    INSERT INTO inv_snapshot_items (snapshot_id, instrumento_id, cantidad, precio, moneda_precio, factor, importe_ars, porcentaje,
      costo_informado, resultado_informado, var_pct_informada, categoria_broker, texto_original)
    SELECT v_snap, (i->>'instrumento_id')::uuid, (i->>'cantidad')::numeric, (i->>'precio')::numeric, i->>'moneda_precio', (i->>'factor')::numeric,
      (i->>'importe_ars')::numeric, (i->>'porcentaje')::numeric, (i->>'costo_informado')::numeric, (i->>'resultado_informado')::numeric,
      (i->>'var_pct_informada')::numeric, i->>'categoria_broker', i->>'texto_original'
    FROM jsonb_array_elements(COALESCE(p->'items', '[]'::jsonb)) i;
  END IF;

  -- Posición actual
  INSERT INTO inv_posiciones AS x (cuenta_id, instrumento_id, cantidad, costo_ars, costo_usd, costo_origen, precio, precio_moneda, factor,
    valuacion_ars, precio_at, precio_fuente, cantidad_at, cantidad_fuente, resultado_realizado_ars, cobrado_ars, cerrada, cerrada_at, updated_at)
  SELECT (i->>'cuenta_id')::uuid, (i->>'instrumento_id')::uuid, COALESCE((i->>'cantidad')::numeric, 0), (i->>'costo_ars')::numeric, (i->>'costo_usd')::numeric,
    i->>'costo_origen', (i->>'precio')::numeric, i->>'precio_moneda', COALESCE((i->>'factor')::numeric, 1), COALESCE((i->>'valuacion_ars')::numeric, 0),
    (i->>'precio_at')::timestamptz, i->>'precio_fuente', (i->>'cantidad_at')::timestamptz, i->>'cantidad_fuente',
    COALESCE((i->>'resultado_realizado_ars')::numeric, 0), COALESCE((i->>'cobrado_ars')::numeric, 0),
    COALESCE((i->>'cerrada')::boolean, false), (i->>'cerrada_at')::timestamptz, now()
  FROM jsonb_array_elements(COALESCE(p->'posiciones', '[]'::jsonb)) i
  ON CONFLICT (cuenta_id, instrumento_id) DO UPDATE SET
    cantidad = EXCLUDED.cantidad, costo_ars = EXCLUDED.costo_ars, costo_usd = EXCLUDED.costo_usd, costo_origen = EXCLUDED.costo_origen,
    precio = EXCLUDED.precio, precio_moneda = EXCLUDED.precio_moneda, factor = EXCLUDED.factor, valuacion_ars = EXCLUDED.valuacion_ars,
    precio_at = EXCLUDED.precio_at, precio_fuente = EXCLUDED.precio_fuente, cantidad_at = EXCLUDED.cantidad_at,
    cantidad_fuente = EXCLUDED.cantidad_fuente, resultado_realizado_ars = EXCLUDED.resultado_realizado_ars,
    cobrado_ars = EXCLUDED.cobrado_ars, cerrada = EXCLUDED.cerrada, cerrada_at = EXCLUDED.cerrada_at, updated_at = now();

  -- Transferencias (antes que los movimientos que las referencian)
  INSERT INTO inv_transferencias (id, cuenta_origen_id, destino_tipo, cuenta_bancaria_id, cuenta_destino_id, monto, moneda, fecha, estado,
    observaciones, creado_por)
  SELECT (i->>'id')::uuid, (i->>'cuenta_origen_id')::uuid, i->>'destino_tipo', NULLIF(i->>'cuenta_bancaria_id', '')::uuid,
    NULLIF(i->>'cuenta_destino_id', '')::uuid, (i->>'monto')::numeric, COALESCE(i->>'moneda', 'ARS'), (i->>'fecha')::date,
    COALESCE(i->>'estado', 'pendiente'), i->>'observaciones', v_usuario
  FROM jsonb_array_elements(COALESCE(p->'transferencias', '[]'::jsonb)) i;

  -- Movimientos nuevos (idempotentes por idem_key)
  WITH ins AS (
    INSERT INTO inv_movimientos (id, cuenta_id, instrumento_id, tipo, estado, fecha, fecha_exacta, cantidad, precio, precio_es_referencia, moneda,
      factor, importe, importe_ars, tipo_cambio, gastos, costo_asignado_ars, resultado_realizado_ars, origen_fondos, es_flujo_externo,
      importacion_id, snapshot_id, transferencia_id, banco_movimiento_id, comprobante_path, observaciones, idem_key, creado_por,
      clasificado_por, clasificado_at)
    SELECT COALESCE((i->>'id')::uuid, gen_random_uuid()), (i->>'cuenta_id')::uuid, NULLIF(i->>'instrumento_id', '')::uuid, i->>'tipo',
      COALESCE(i->>'estado', 'confirmado'), (i->>'fecha')::date, COALESCE((i->>'fecha_exacta')::boolean, true), (i->>'cantidad')::numeric,
      (i->>'precio')::numeric, COALESCE((i->>'precio_es_referencia')::boolean, false), COALESCE(i->>'moneda', 'ARS'),
      COALESCE((i->>'factor')::numeric, 1), (i->>'importe')::numeric, (i->>'importe_ars')::numeric, (i->>'tipo_cambio')::numeric,
      COALESCE((i->>'gastos')::numeric, 0), (i->>'costo_asignado_ars')::numeric, (i->>'resultado_realizado_ars')::numeric, i->>'origen_fondos',
      COALESCE((i->>'es_flujo_externo')::boolean, false), NULLIF(i->>'importacion_id', '')::uuid,
      COALESCE(NULLIF(i->>'snapshot_id', '')::uuid, CASE WHEN (i->>'del_snapshot')::boolean THEN v_snap END),
      NULLIF(i->>'transferencia_id', '')::uuid, NULLIF(i->>'banco_movimiento_id', '')::uuid, i->>'comprobante_path', i->>'observaciones',
      i->>'idem_key', v_usuario,
      CASE WHEN COALESCE(i->>'estado', 'confirmado') = 'confirmado' THEN v_usuario END,
      CASE WHEN COALESCE(i->>'estado', 'confirmado') = 'confirmado' THEN now() END
    FROM jsonb_array_elements(COALESCE(p->'movimientos', '[]'::jsonb)) i
    ON CONFLICT DO NOTHING
    RETURNING 1
  ) SELECT count(*) INTO v_n_mov FROM ins;

  -- Cambios a movimientos existentes (clasificar, anular): solo estas columnas
  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'movimientos_cambios', '[]'::jsonb)) LOOP
    SELECT * INTO m FROM inv_movimientos WHERE id = (r->>'id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inv_aplicar: no existe el movimiento %', r->>'id'; END IF;
    IF m.estado = 'anulado' THEN RAISE EXCEPTION 'inv_aplicar: el movimiento % está anulado', r->>'id'; END IF;
    m := jsonb_populate_record(m, r - 'id' - 'cuenta_id' - 'creado_por' - 'created_at' - 'idem_key');
    UPDATE inv_movimientos SET
      tipo = m.tipo, estado = m.estado, fecha = m.fecha, fecha_exacta = m.fecha_exacta, precio = m.precio,
      precio_es_referencia = m.precio_es_referencia, importe = m.importe, importe_ars = m.importe_ars, tipo_cambio = m.tipo_cambio,
      gastos = m.gastos, costo_asignado_ars = m.costo_asignado_ars, resultado_realizado_ars = m.resultado_realizado_ars,
      es_flujo_externo = m.es_flujo_externo, transferencia_id = m.transferencia_id, observaciones = m.observaciones,
      comprobante_path = m.comprobante_path,
      clasificado_por = CASE WHEN m.estado = 'confirmado' THEN v_usuario ELSE clasificado_por END,
      clasificado_at  = CASE WHEN m.estado = 'confirmado' THEN now() ELSE clasificado_at END,
      anulado_por     = CASE WHEN m.estado = 'anulado' THEN v_usuario END,
      anulado_at      = CASE WHEN m.estado = 'anulado' THEN now() END,
      anulado_motivo  = CASE WHEN m.estado = 'anulado' THEN m.anulado_motivo END
    WHERE id = m.id;
  END LOOP;

  -- Precios, tipos de cambio y último precio del catálogo
  INSERT INTO inv_precios (instrumento_id, fecha, al, precio, moneda, factor, fuente, cuenta_id, importacion_id)
  SELECT (i->>'instrumento_id')::uuid, (i->>'fecha')::date, (i->>'al')::timestamptz, (i->>'precio')::numeric, COALESCE(i->>'moneda', 'ARS'),
    COALESCE((i->>'factor')::numeric, 1), i->>'fuente', NULLIF(i->>'cuenta_id', '')::uuid, NULLIF(i->>'importacion_id', '')::uuid
  FROM jsonb_array_elements(COALESCE(p->'precios', '[]'::jsonb)) i
  ON CONFLICT DO NOTHING;

  INSERT INTO inv_tipos_cambio (fecha, tipo, valor, fuente, cuenta_id)
  SELECT (i->>'fecha')::date, COALESCE(i->>'tipo', 'BROKER'), (i->>'valor')::numeric, i->>'fuente', NULLIF(i->>'cuenta_id', '')::uuid
  FROM jsonb_array_elements(COALESCE(p->'tipos_cambio', '[]'::jsonb)) i
  ON CONFLICT DO NOTHING;

  UPDATE inv_instrumentos ins SET ultimo_precio = (i->>'precio')::numeric, ultimo_precio_moneda = i->>'moneda',
    ultimo_precio_at = (i->>'at')::timestamptz, ultimo_precio_fuente = i->>'fuente', updated_at = now()
  FROM jsonb_array_elements(COALESCE(p->'ultimo_precio', '[]'::jsonb)) i
  WHERE ins.id = (i->>'instrumento_id')::uuid
    AND (ins.ultimo_precio_at IS NULL OR ins.ultimo_precio_at <= (i->>'at')::timestamptz);

  -- Retiro a banco: kardex con el mismo camino que una transferencia interna
  IF p ? 'kardex' THEN
    r := p->'kardex';
    v_kardex := kardex_registrar(
      p_tipo_movimiento => 'TRANSFERENCIA_INTERNA',
      p_concepto        => r->>'concepto',
      p_monto           => (r->>'monto')::numeric,
      p_color           => 'BLANCO',
      p_origen_tipo     => 'INVERSION',
      p_origen_id       => (r->>'cuenta_inversion_id')::uuid,
      p_destino_tipo    => 'BANCO',
      p_destino_id      => (r->>'cuenta_bancaria_id')::uuid,
      p_metodo          => 'TRANSFERENCIA',
      p_referencia_tipo => 'inv_transferencia',
      p_referencia_id   => (r->>'transferencia_id')::uuid,
      p_usuario_id      => v_usuario,
      p_verificado      => true
    );
    UPDATE inv_transferencias SET kardex_id = v_kardex WHERE id = (r->>'transferencia_id')::uuid;
  END IF;

  -- Vincular el crédito ya leído del banco con ese kardex (lo mismo que hace la conciliación al emparejar)
  IF p ? 'banco_movimiento' THEN
    UPDATE banco_extractos_movimientos
       SET estado_matching = 'CONCILIADO', kardex_id = COALESCE(v_kardex, (p->'banco_movimiento'->>'kardex_id')::uuid),
           matcheado_por = v_usuario, matcheado_at = now()
     WHERE id = (p->'banco_movimiento'->>'id')::uuid AND estado_matching IN ('PENDIENTE', 'SUGERIDO');
    IF NOT FOUND THEN RAISE EXCEPTION 'inv_aplicar: ese movimiento del banco ya está conciliado o no existe'; END IF;
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'transferencias_cambios', '[]'::jsonb)) LOOP
    SELECT * INTO t FROM inv_transferencias WHERE id = (r->>'id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inv_aplicar: no existe la transferencia %', r->>'id'; END IF;
    IF t.estado <> 'pendiente' THEN RAISE EXCEPTION 'inv_aplicar: la transferencia ya está %', t.estado; END IF;
    UPDATE inv_transferencias SET
      estado = r->>'estado',
      banco_movimiento_id = COALESCE(NULLIF(r->>'banco_movimiento_id', '')::uuid, banco_movimiento_id),
      acreditada_por = CASE WHEN r->>'estado' = 'acreditada' THEN v_usuario END,
      acreditada_at  = CASE WHEN r->>'estado' = 'acreditada' THEN now() END,
      anulada_por    = CASE WHEN r->>'estado' = 'anulada' THEN v_usuario END,
      anulada_at     = CASE WHEN r->>'estado' = 'anulada' THEN now() END,
      anulada_motivo = CASE WHEN r->>'estado' = 'anulada' THEN r->>'motivo' END
    WHERE id = t.id;
  END LOOP;

  IF p ? 'anular_snapshot' THEN
    UPDATE inv_snapshots SET anulado = true, anulado_por = v_usuario, anulado_at = now(), anulado_motivo = p->'anular_snapshot'->>'motivo'
     WHERE id = (p->'anular_snapshot'->>'id')::uuid AND NOT anulado;
    IF NOT FOUND THEN RAISE EXCEPTION 'inv_aplicar: ese snapshot no existe o ya está anulado'; END IF;
  END IF;

  IF p ? 'importacion_id' THEN
    UPDATE inv_importaciones SET estado = 'confirmada', snapshot_id = COALESCE(v_snap, snapshot_id), revisada = p->'revisada',
      hash_contenido = COALESCE(p->>'hash_contenido', hash_contenido), alcance = COALESCE(p->>'alcance', alcance),
      es_historica = COALESCE((p->>'es_historica')::boolean, es_historica),
      fecha_valuacion = COALESCE((p->>'fecha_valuacion')::timestamptz, fecha_valuacion),
      confirmado_por = v_usuario, confirmado_at = now()
     WHERE id = (p->>'importacion_id')::uuid;
  END IF;

  IF v_cuenta IS NOT NULL THEN
    UPDATE cuentas_inversion SET version = version + 1, updated_at = now() WHERE id = v_cuenta RETURNING version INTO v_version;
  END IF;

  RETURN jsonb_build_object('ok', true, 'snapshot_id', v_snap, 'version', v_version, 'movimientos', v_n_mov, 'kardex_id', v_kardex);
END $$;

REVOKE ALL ON FUNCTION public.inv_aplicar(jsonb) FROM PUBLIC, authenticated, anon;
GRANT EXECUTE ON FUNCTION public.inv_aplicar(jsonb) TO service_role;

-- ─── 6. Bucket y datos iniciales ────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('inversiones', 'inversiones', false, 20971520)
ON CONFLICT (id) DO UPDATE SET public = false;

INSERT INTO public.inv_instrumentos (ticker, nombre, tipo, moneda_denominacion, moneda_cotizacion, plazo_liquidez_dias)
VALUES ('ARS', 'Pesos', 'MONEDA', 'ARS', 'ARS', 0), ('USD', 'Dólares', 'MONEDA', 'USD', 'USD', 0)
ON CONFLICT DO NOTHING;

INSERT INTO public.cuentas_inversion (nombre, tipo_instrumento, es_cartera, titular, custodio, propietario_economico, metodo_actualizacion, descripcion, orden)
SELECT v.nombre, 'CARTERA', true, v.titular, v.custodio, 'Distribuidora', v.metodo, v.descr, v.orden FROM (VALUES
  ('Bolsa de Comercio de Bahía Blanca', 'Distribuidora (comitente 30795)', 'Valiant Bursátil', 'captura', 'Cuenta comitente administrada por Valiant Bursátil', 1),
  ('Inversiones Daniel', 'Daniel', 'Daniel', 'manual', 'Fondos de la distribuidora bajo custodia de Daniel', 2),
  ('Inversiones Fabián', 'Fabián', 'Fabián', 'manual', 'Fondos de la distribuidora bajo custodia de Fabián', 3),
  ('Mercado Pago', 'Distribuidora', 'Mercado Pago', 'banco', 'Saldo remunerado de MercadoPago (es la misma cuenta que Bancos → no se suma dos veces)', 4)
) AS v(nombre, titular, custodio, metodo, descr, orden)
WHERE NOT EXISTS (SELECT 1 FROM public.cuentas_inversion c WHERE c.nombre = v.nombre);

UPDATE public.cuentas_inversion ci
   SET cuenta_bancaria_id = (SELECT id FROM public.cuentas_bancarias cb
                              WHERE cb.activo AND (cb.banco ILIKE '%mercado%' OR cb.nombre ILIKE '%mercado%')
                              ORDER BY cb.nombre LIMIT 1)
 WHERE ci.nombre = 'Mercado Pago' AND ci.es_cartera AND ci.cuenta_bancaria_id IS NULL;
