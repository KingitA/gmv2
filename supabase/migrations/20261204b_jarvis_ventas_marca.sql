-- Jarvis: ventas por MARCA (04/12/2026, Juan: "las 10 marcas que más me compró un cliente").
-- Igual que jarvis_ventas de 20261014h, más: agrupar por 'marca' y filtro p_marca_id.
-- La marca sale de la venta (kardex.articulo_marca_id, foto al momento de vender) o, si falta,
-- de la marca actual del artículo.

DROP FUNCTION IF EXISTS public.jarvis_ventas(date, date, text, uuid, uuid, uuid, uuid, text);

CREATE OR REPLACE FUNCTION public.jarvis_ventas(
  p_desde date, p_hasta date, p_agrupar text DEFAULT 'total',
  p_zona_id uuid DEFAULT NULL, p_vendedor_id uuid DEFAULT NULL,
  p_cliente_id uuid DEFAULT NULL, p_proveedor_id uuid DEFAULT NULL,
  p_categoria text DEFAULT NULL, p_marca_id uuid DEFAULT NULL)
RETURNS TABLE(clave text, clave_id text, total numeric, neto numeric, costo numeric,
              unidades numeric, clientes bigint, pedidos bigint)
LANGUAGE sql STABLE AS $$
  WITH movs AS (
    SELECT k.*,
      (k.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS f,
      CASE WHEN k.tipo_movimiento = 'nota_credito_venta' THEN -1 ELSE 1 END AS sg,
      CASE WHEN COALESCE(k.precio_costo, 0) > 0 THEN k.precio_costo
           WHEN COALESCE(a.ultimo_costo, 0) > 0 THEN a.ultimo_costo
           ELSE COALESCE(a.precio_compra, 0) END AS costo_unit,
      l.zona_id,
      COALESCE(k.articulo_marca_id, a.marca_id) AS marca_venta_id
    FROM kardex k
    LEFT JOIN articulos a ON a.id = k.articulo_id
    LEFT JOIN clientes c ON c.id = k.cliente_id
    LEFT JOIN localidades l ON l.id = c.localidad_id
    WHERE k.tipo_movimiento IN ('venta', 'nota_credito_venta', 'nota_debito_venta')
      AND COALESCE(k.pedido_eliminado, false) = false
      AND k.fecha >= (p_desde::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
      AND k.fecha <  ((p_hasta + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
      AND (p_zona_id IS NULL OR l.zona_id = p_zona_id)
      AND (p_vendedor_id IS NULL OR k.vendedor_id = p_vendedor_id)
      AND (p_cliente_id IS NULL OR k.cliente_id = p_cliente_id)
      AND (p_proveedor_id IS NULL OR k.articulo_proveedor_id = p_proveedor_id)
      AND (p_categoria IS NULL OR k.articulo_categoria ILIKE p_categoria)
      AND (p_marca_id IS NULL OR COALESCE(k.articulo_marca_id, a.marca_id) = p_marca_id)
  ), agrup AS (
    SELECT m.*,
      CASE p_agrupar
        WHEN 'cliente'   THEN m.cliente_id::text
        WHEN 'articulo'  THEN m.articulo_id::text
        WHEN 'vendedor'  THEN m.vendedor_id::text
        WHEN 'zona'      THEN m.zona_id::text
        WHEN 'proveedor' THEN m.articulo_proveedor_id::text
        WHEN 'marca'     THEN m.marca_venta_id::text
        WHEN 'categoria' THEN COALESCE(m.articulo_categoria, 'Sin categoría')
        WHEN 'dia'       THEN to_char(m.f, 'YYYY-MM-DD')
        WHEN 'semana'    THEN to_char(date_trunc('week', m.f), 'YYYY-MM-DD')
        WHEN 'mes'       THEN to_char(m.f, 'YYYY-MM')
        ELSE 'total'
      END AS k_id
    FROM movs m
  )
  SELECT
    COALESCE(
      CASE p_agrupar
        WHEN 'cliente'   THEN (SELECT COALESCE(c.nombre, c.nombre_razon_social) FROM clientes c WHERE c.id::text = g.k_id)
        WHEN 'articulo'  THEN MAX(g.articulo_descripcion)
        WHEN 'vendedor'  THEN (SELECT v.nombre FROM vendedores v WHERE v.id::text = g.k_id)
        WHEN 'zona'      THEN (SELECT z.nombre FROM zonas z WHERE z.id::text = g.k_id)
        WHEN 'proveedor' THEN (SELECT p.nombre FROM proveedores p WHERE p.id::text = g.k_id)
        WHEN 'marca'     THEN COALESCE((SELECT mc.descripcion FROM marcas mc WHERE mc.id::text = g.k_id), 'Sin marca')
        ELSE g.k_id
      END, 'Sin dato')::text AS clave,
    g.k_id AS clave_id,
    ROUND(SUM(g.sg * COALESCE(g.subtotal_total, 0)), 2) AS total,
    ROUND(SUM(g.sg * COALESCE(g.subtotal_neto, g.subtotal_total, 0)), 2) AS neto,
    ROUND(SUM(g.sg * g.costo_unit * ABS(COALESCE(g.cantidad, 0))), 2) AS costo,
    SUM(g.sg * COALESCE(g.cantidad, 0)) AS unidades,
    COUNT(DISTINCT g.cliente_id) AS clientes,
    COUNT(DISTINCT g.pedido_id) AS pedidos
  FROM agrup g
  GROUP BY g.k_id
  ORDER BY 3 DESC NULLS LAST
$$;

REVOKE EXECUTE ON FUNCTION public.jarvis_ventas(date, date, text, uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.jarvis_ventas(date, date, text, uuid, uuid, uuid, uuid, text, uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
