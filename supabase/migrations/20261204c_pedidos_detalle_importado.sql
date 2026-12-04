-- Pedidos importados (mail / web / archivo): guardar en cada renglón lo que se leyó (04/12/2026).
-- Sirve para ver si la cantidad del pedido cambió respecto de lo que pidió el cliente
-- (fracción mínima o corrección a mano) y para revisar errores de lectura.

ALTER TABLE public.pedidos_detalle
  ADD COLUMN IF NOT EXISTS cantidad_importada numeric,
  ADD COLUMN IF NOT EXISTS texto_importado text;

COMMENT ON COLUMN public.pedidos_detalle.cantidad_importada IS 'Cantidad tal cual vino en el mail / la importación, antes de ajustar por fracción mínima o editar a mano.';
COMMENT ON COLUMN public.pedidos_detalle.texto_importado IS 'Texto original del renglón importado.';

NOTIFY pgrst, 'reload schema';
