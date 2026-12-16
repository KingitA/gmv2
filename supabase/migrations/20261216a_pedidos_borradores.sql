-- ═════════════════════════════════════════════════════════════════════════════
-- BORRADORES DE PEDIDOS DEL MOSTRADOR — 16/12/2026
--
-- "Los pedidos nunca se pierden, siempre queda un borrador" (Juan). La pantalla de mostrador
-- guarda cada cambio en la PC en el acto; esta tabla es la segunda copia, por si la PC se
-- rompe, se borra el navegador o se sigue desde otra máquina.
--
-- Solo agrega una tabla nueva. No toca pedidos, precios ni stock. Se puede correr dos veces.
-- Sin correrla, la pantalla funciona igual y el borrador queda solo en la PC.
-- ═════════════════════════════════════════════════════════════════════════════

create table if not exists public.pedidos_borradores (
  id             uuid primary key,
  usuario_id     uuid not null,
  cliente_id     uuid,
  datos          jsonb not null,
  -- Hora del último cambio en la PC: una copia vieja que llega tarde no pisa a la nueva
  actualizado_at timestamptz not null default now(),
  -- Se está creando el pedido (evita crearlo dos veces si se corta y se vuelve a tocar)
  creando_at     timestamptz,
  -- El pedido que salió de este borrador
  pedido_id      uuid,
  descartado_at  timestamptz,
  created_at     timestamptz not null default now()
);

comment on table public.pedidos_borradores is
  '16/12/2026: pedidos a medio cargar en el mostrador del ERP (segunda copia; la primera está en la PC). pedido_id = ya se creó el pedido.';

create index if not exists idx_pedidos_borradores_usuario
  on public.pedidos_borradores (usuario_id, actualizado_at desc);

-- Solo se entra por el servidor (/api/mostrador/borradores), que filtra por usuario
alter table public.pedidos_borradores enable row level security;
revoke all on public.pedidos_borradores from anon, authenticated;
grant select, insert, update, delete on public.pedidos_borradores to service_role;

notify pgrst, 'reload schema';
