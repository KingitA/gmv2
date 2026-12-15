-- ═══════════════════════════════════════════════════════════════════════
-- DOS VENDEDORES EN UN MISMO CLIENTE (Juan, 15/12/2026)
--
-- Fabián y Daniel venden juntos: un solo pedido, un solo comprobante, y cada
-- artículo (y su comisión) a nombre de quien lo cargó.
--
--   clientes.vendedor2_id        segundo vendedor (vacío = como siempre)
--   pedidos.vendedor2_id         el otro vendedor que ve y carga ese pedido
--   pedidos_detalle.vendedores   cuánto cargó cada uno: {"<vendedor>": cantidad}.
--                                Vacío = todo del vendedor del pedido.
--   pedidos_equipos              con qué id lo conoce el teléfono de cada uno
--
-- Solo agrega: los clientes con un vendedor siguen exactamente igual y no se
-- modifica ningún dato. IDEMPOTENTE. Correr ANTES de publicar el sistema nuevo.
-- ═══════════════════════════════════════════════════════════════════════

-- ─── 1. Columnas ───────────────────────────────────────────────────────
-- SIN clave foránea a propósito: con dos caminos a `vendedores`, las pantallas que piden
-- "pedidos con su vendedor" dejarían de funcionar (relación ambigua en PostgREST).
alter table public.clientes add column if not exists vendedor2_id uuid;
alter table public.pedidos  add column if not exists vendedor2_id uuid;

-- Los dos juntos, para filtrar "los míos". Se llena calculada (sin disparar ningún trigger ni
-- resincronizar los teléfonos) y enseguida pasa a ser una columna común: la importación por
-- Excel graba la fila entera y una columna calculada la haría fallar. La mantiene zz_vendedores_ids.
alter table public.clientes add column if not exists vendedores_ids uuid[]
  generated always as (array_remove(array[vendedor_id, vendedor2_id], null)) stored;
alter table public.pedidos add column if not exists vendedores_ids uuid[]
  generated always as (array_remove(array[vendedor_id, vendedor2_id], null)) stored;

alter table public.clientes alter column vendedores_ids drop expression if exists;
alter table public.pedidos  alter column vendedores_ids drop expression if exists;

create or replace function public.trg_vendedores_ids()
returns trigger language plpgsql as $fn$
begin
  new.vendedores_ids := array_remove(array[new.vendedor_id, new.vendedor2_id], null);
  return new;
end;
$fn$;
-- "zz": corre última, después de los que cambian el vendedor
drop trigger if exists zz_vendedores_ids on public.clientes;
create trigger zz_vendedores_ids before insert or update on public.clientes for each row execute function public.trg_vendedores_ids();
drop trigger if exists zz_vendedores_ids on public.pedidos;
create trigger zz_vendedores_ids before insert or update on public.pedidos for each row execute function public.trg_vendedores_ids();

create index if not exists idx_clientes_vendedores_ids on public.clientes using gin (vendedores_ids);
create index if not exists idx_pedidos_vendedores_ids  on public.pedidos  using gin (vendedores_ids);

alter table public.pedidos_detalle add column if not exists vendedores jsonb;
comment on column public.pedidos_detalle.vendedores is
  'Cuánto cargó cada vendedor: {"<vendedor_id>": cantidad}. NULL = todo del vendedor del pedido. La suma es siempre `cantidad` (trg_renglon_vendedores).';

-- ─── 2. El segundo no puede ser el mismo que el primero ────────────────
create or replace function public.trg_cliente_vendedor2()
returns trigger language plpgsql as $fn$
begin
  if new.vendedor2_id is not null and new.vendedor_id is null then
    new.vendedor_id := new.vendedor2_id;
    new.vendedor2_id := null;
  elsif new.vendedor2_id = new.vendedor_id then
    new.vendedor2_id := null;
  end if;
  return new;
end;
$fn$;
drop trigger if exists trg_cliente_vendedor2 on public.clientes;
create trigger trg_cliente_vendedor2 before insert or update of vendedor_id, vendedor2_id on public.clientes
  for each row execute function public.trg_cliente_vendedor2();

-- ─── 3. El pedido toma la pareja del cliente ───────────────────────────
create or replace function public.trg_pedido_vendedor2()
returns trigger language plpgsql security definer set search_path = public as $fn$
declare c record;
begin
  select vendedor_id, vendedor2_id into c from clientes where id = new.cliente_id;
  if c.vendedor2_id is not null then
    new.vendedor2_id := case when new.vendedor_id is not distinct from c.vendedor2_id then c.vendedor_id else c.vendedor2_id end;
  elsif tg_op = 'INSERT' then
    new.vendedor2_id := null;
  end if;
  return new;
end;
$fn$;
drop trigger if exists trg_pedido_vendedor2 on public.pedidos;
create trigger trg_pedido_vendedor2 before insert or update of vendedor_id, cliente_id on public.pedidos
  for each row execute function public.trg_pedido_vendedor2();

-- Al compartir (o dejar de compartir) un cliente: sus pedidos abiertos y los de los últimos 90 días
create or replace function public.trg_cliente_compartido()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  if new.vendedor2_id is not null then
    update pedidos p
       set vendedor2_id = case when p.vendedor_id is not distinct from new.vendedor2_id then new.vendedor_id else new.vendedor2_id end
     where p.cliente_id = new.id and p.eliminado_at is null
       and (p.fecha >= public.hoy_ar() - 90 or p.estado in ('en_revision','en_venta','pendiente','impreso','en_preparacion'));
  else
    -- Donde cargó algo, lo sigue viendo
    update pedidos p set vendedor2_id = null
     where p.cliente_id = new.id and p.vendedor2_id is not null
       and not exists (select 1 from pedidos_detalle d where d.pedido_id = p.id and d.vendedores ? p.vendedor2_id::text);
  end if;
  return null;
end;
$fn$;
drop trigger if exists trg_cliente_compartido on public.clientes;
create trigger trg_cliente_compartido after update on public.clientes
  for each row when (old.vendedor2_id is distinct from new.vendedor2_id) execute function public.trg_cliente_compartido();

-- ─── 4. Renglón: la suma de las partes es siempre la cantidad ──────────
-- Si la oficina cambia la cantidad, cada parte se ajusta en la misma proporción.
create or replace function public.trg_renglon_vendedores()
returns trigger language plpgsql as $fn$
declare
  v_suma numeric; v_resto numeric; v_enteras boolean; v_out jsonb := '{}'::jsonb; r record; v_parte numeric; v_mayor text;
begin
  if new.vendedores is null then return new; end if;
  if coalesce(new.cantidad, 0) <= 0 then new.vendedores := null; return new; end if;
  select coalesce(sum(value::numeric), 0), bool_and(value::numeric = trunc(value::numeric))
    into v_suma, v_enteras from jsonb_each_text(new.vendedores) where value::numeric > 0;
  if v_suma <= 0 then new.vendedores := null; return new; end if;
  if v_suma = new.cantidad then
    select jsonb_object_agg(key, value::numeric) into new.vendedores from jsonb_each_text(new.vendedores) where value::numeric > 0;
    return new;
  end if;
  v_enteras := v_enteras and new.cantidad = trunc(new.cantidad);
  v_resto := new.cantidad;
  for r in select key, value::numeric as n from jsonb_each_text(new.vendedores) where value::numeric > 0 order by value::numeric desc, key loop
    v_mayor := coalesce(v_mayor, r.key);
    v_parte := new.cantidad * r.n / v_suma;
    v_parte := case when v_enteras then floor(v_parte) else trunc(v_parte, 2) end;
    v_resto := v_resto - v_parte;
    v_out := v_out || jsonb_build_object(r.key, v_parte);
  end loop;
  v_out := v_out || jsonb_build_object(v_mayor, (v_out ->> v_mayor)::numeric + v_resto);
  select jsonb_object_agg(key, value::numeric) into new.vendedores from jsonb_each_text(v_out) where value::numeric > 0;
  return new;
end;
$fn$;
drop trigger if exists trg_renglon_vendedores on public.pedidos_detalle;
create trigger trg_renglon_vendedores before insert or update of cantidad, vendedores on public.pedidos_detalle
  for each row execute function public.trg_renglon_vendedores();

-- Fija la parte de UN vendedor en un renglón y devuelve la cantidad total. Con la fila tomada:
-- si los dos graban a la vez el mismo artículo, ninguna de las dos cantidades se pierde.
create or replace function public.pedido_renglon_parte(p_detalle uuid, p_vendedor uuid, p_cantidad numeric)
returns numeric language plpgsql as $fn$
declare d record; v_partes jsonb; v_total numeric;
begin
  select x.cantidad, x.vendedores, x.precio_final, p.vendedor_id into d
    from pedidos_detalle x join pedidos p on p.id = x.pedido_id where x.id = p_detalle for update of x;
  if not found then return null; end if;
  v_partes := coalesce(d.vendedores, case when d.cantidad > 0 and d.vendedor_id is not null
                then jsonb_build_object(d.vendedor_id::text, d.cantidad) else '{}'::jsonb end) - p_vendedor::text;
  if p_cantidad > 0 then v_partes := v_partes || jsonb_build_object(p_vendedor::text, p_cantidad); end if;
  select coalesce(sum(value::numeric), 0) into v_total from jsonb_each_text(v_partes);
  if v_total > 0 then
    update pedidos_detalle set vendedores = v_partes, cantidad = v_total, subtotal = round(coalesce(d.precio_final, 0) * v_total, 2)
     where id = p_detalle;
  end if;
  return v_total; -- 0 = no queda nada: lo saca quien llama (puede estar separado en depósito)
end;
$fn$;
grant execute on function public.pedido_renglon_parte(uuid, uuid, numeric) to authenticated, service_role;

-- ─── 5. Los teléfonos que cargan un mismo pedido ───────────────────────
create table if not exists public.pedidos_equipos (
  movil_local_id uuid primary key,
  pedido_id      uuid not null references public.pedidos(id) on delete cascade,
  vendedor_id    uuid not null,
  confirmado_at  timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists idx_pedidos_equipos_pedido on public.pedidos_equipos (pedido_id);
alter table public.pedidos_equipos enable row level security;
grant select, insert, update, delete on public.pedidos_equipos to service_role;

-- Turno para CREAR el pedido de un cliente compartido: si los dos recuperan señal a la vez,
-- uno lo crea y el otro espera y se suma (nunca dos pedidos). Vence solo a los 90 segundos.
create table if not exists public.pedidos_compartidos_turno (
  cliente_id uuid primary key references public.clientes(id) on delete cascade,
  local_id   uuid not null,
  hasta      timestamptz not null
);
alter table public.pedidos_compartidos_turno enable row level security;
grant select, insert, update, delete on public.pedidos_compartidos_turno to service_role;

create or replace function public.pedido_compartido_turno(p_cliente uuid, p_local uuid)
returns boolean language plpgsql security definer set search_path = public as $fn$
begin
  insert into pedidos_compartidos_turno as t (cliente_id, local_id, hasta) values (p_cliente, p_local, now() + interval '90 seconds')
  on conflict (cliente_id) do update set local_id = excluded.local_id, hasta = excluded.hasta
    where t.hasta < now() or t.local_id = excluded.local_id;
  return found;
end;
$fn$;
create or replace function public.pedido_compartido_turno_soltar(p_cliente uuid, p_local uuid)
returns void language sql security definer set search_path = public as $fn$
  delete from pedidos_compartidos_turno where cliente_id = p_cliente and local_id = p_local;
$fn$;
revoke all on function public.pedido_compartido_turno(uuid, uuid) from public, anon, authenticated;
revoke all on function public.pedido_compartido_turno_soltar(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pedido_compartido_turno(uuid, uuid) to service_role;
grant execute on function public.pedido_compartido_turno_soltar(uuid, uuid) to service_role;

-- ─── 6. Historial de la ficha: "segundo vendedor" con nombre ───────────
create or replace function public.clientes_cambios_valor(p_campo text, p_valor text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare v text;
begin
  if p_valor is null or p_valor = '' then return null; end if;
  if p_valor = 'true' then return 'sí'; end if;
  if p_valor = 'false' then return 'no'; end if;
  begin
    if p_campo like 'lista%id' then
      select nombre into v from listas_precio where id::text = p_valor;
    elsif p_campo in ('vendedor_id', 'vendedor2_id') then
      select nombre into v from vendedores where id::text = p_valor;
    elsif p_campo = 'localidad_id' then
      select nombre into v from localidades where id::text = p_valor;
    elsif p_campo = 'marca_id' then
      select descripcion into v from marcas where id::text = p_valor;
    elsif p_campo = 'proveedor_id' then
      select nombre into v from proveedores where id::text = p_valor;
    elsif p_campo in ('empleado_usuario_id', 'retener_por', 'eliminado_por') then
      select nombre into v from usuarios where id::text = p_valor;
    end if;
  exception when others then v := null;
  end;
  return coalesce(v, p_valor);
end;
$fn$;

create or replace function public.trg_clientes_cambios_ficha()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  -- No se anotan: internas, búsqueda, sellos de quién/cuándo (son el "quién") y
  -- localidad_id (va junto con localidad, que se lee mejor).
  v_fuera text[] := array[
    'id', 'created_at', 'search_text', 'embedding', 'actualizado_por', 'actualizado_at',
    'retener_por', 'retener_desde', 'eliminado_por', 'eliminado_at', 'localidad_id', 'vendedores_ids'
  ];
  v_nombres jsonb := '{
    "nombre": "nombre", "razon_social": "razón social", "nombre_razon_social": "razón social",
    "direccion": "dirección", "cuit": "CUIT", "condicion_iva": "condición de IVA",
    "metodo_facturacion": "método de facturación", "localidad": "localidad", "provincia": "provincia",
    "codigo_postal": "código postal", "telefono": "teléfono", "mail": "mail",
    "condicion_pago": "condición de pago", "condicion_pago_tipo": "condición de pago (tipo)",
    "plazo_dias": "plazo (días)", "forma_pago": "forma de pago",
    "cheque_dias_desde": "cheques desde (días)", "cheque_dias_hasta": "cheques hasta (días)",
    "nro_iibb": "Nº IIBB", "exento_iibb": "exento IIBB", "exento_iva": "exento IVA",
    "percepcion_iibb": "percepción IIBB", "tipo_canal": "canal", "puntaje": "puntaje",
    "nivel_puntaje": "nivel", "porcentaje_ajuste": "% ajuste", "vendedor_id": "vendedor", "vendedor2_id": "segundo vendedor",
    "activo": "activo", "retira_en_deposito": "retira en depósito",
    "condicion_entrega": "condición de entrega", "flete_pago": "flete",
    "codigo_cliente": "código de cliente", "codigo_cliente_eliminado": "código (eliminado)",
    "lista_precio_id": "lista de precios", "lista_limpieza_id": "lista limpieza/bazar",
    "metodo_limpieza": "facturación limpieza/bazar", "lista_perf0_id": "lista perf0",
    "metodo_perf0": "facturación perf0", "lista_perf_plus_id": "lista perf+",
    "metodo_perf_plus": "facturación perf+", "lista_perf_medio_id": "lista perf medio",
    "metodo_perf_medio": "facturación perf medio",
    "retener_entregas": "entregas retenidas", "retener_motivo": "motivo de retención",
    "es_empleado": "es empleado", "empleado_usuario_id": "usuario empleado"
  }'::jsonb;
  v_n   jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_o   jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_uid uuid;
  v_via text := public.clientes_cambios_via();
  k     text;
begin
  begin
    if tg_op = 'INSERT' then
      v_uid := coalesce(auth.uid(), new.actualizado_por);
      insert into clientes_cambios (cliente_id, seccion, campo, dato, antes, despues, usuario_id, via)
      values (new.id, 'ficha', 'alta', 'alta del cliente', null,
              concat_ws(' - ', new.codigo_cliente, coalesce(new.nombre, new.nombre_razon_social)), v_uid, v_via);
      return null;
    end if;

    if tg_op = 'DELETE' then
      insert into clientes_cambios (cliente_id, seccion, campo, dato, antes, despues, usuario_id, via)
      values (old.id, 'ficha', 'borrado', 'cliente borrado de la base',
              concat_ws(' - ', old.codigo_cliente, coalesce(old.nombre, old.nombre_razon_social)), null, auth.uid(), v_via);
      return null;
    end if;

    v_uid := coalesce(
      auth.uid(),
      case when new.actualizado_por is distinct from old.actualizado_por
             or new.actualizado_at is distinct from old.actualizado_at then new.actualizado_por end,
      case when new.retener_por   is distinct from old.retener_por   then new.retener_por   end,
      case when new.eliminado_por is distinct from old.eliminado_por then new.eliminado_por end
    );
    -- Baja / reactivación del cliente (cliente_eliminar)
    if new.eliminado_at is distinct from old.eliminado_at then
      insert into clientes_cambios (cliente_id, seccion, campo, dato, antes, despues, usuario_id, via)
      values (new.id, 'ficha', 'eliminado_at', 'cliente eliminado',
              case when old.eliminado_at is null then 'no' else 'sí' end,
              case when new.eliminado_at is null then 'no' else 'sí' end, v_uid, v_via);
    end if;
    for k in select jsonb_object_keys(v_n) loop
      if k = any(v_fuera) then continue; end if;
      if (v_n -> k) is distinct from (v_o -> k) then
        insert into clientes_cambios (cliente_id, seccion, campo, dato, antes, despues, usuario_id, via)
        values (new.id, 'ficha', k, coalesce(v_nombres ->> k, k),
                public.clientes_cambios_valor(k, v_o ->> k), public.clientes_cambios_valor(k, v_n ->> k), v_uid, v_via);
      end if;
    end loop;
  exception when others then
    -- Nunca frenar el guardado de un cliente por el historial.
    raise warning 'trg_clientes_cambios_ficha: %', sqlerrm;
  end;
  return null;
end;
$fn$;

notify pgrst, 'reload schema';

-- Verificación: tiene que dar 5
select count(*) as columnas_nuevas from information_schema.columns
 where table_schema = 'public' and (table_name, column_name) in
   (('clientes','vendedor2_id'),('clientes','vendedores_ids'),('pedidos','vendedor2_id'),('pedidos','vendedores_ids'),('pedidos_detalle','vendedores'));
