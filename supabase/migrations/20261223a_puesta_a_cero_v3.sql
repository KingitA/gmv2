-- PUESTA A CERO SIN BANCOS, v3 (23/12/2026). Reemplaza la función del 15/12 (20261215a).
-- Cambia: conserva la cartera de cheques de terceros (217 cheques importados el 18/12/2026).
-- Solo borra los cheques de terceros que entraron por un cobro de gmv2.
-- Correr este archivo NO borra nada: solo deja la función lista.
-- Para ejecutarla, aparte: SELECT cc_puesta_a_cero_sin_bancos('PONER A CERO');

CREATE OR REPLACE FUNCTION public.cc_puesta_a_cero_sin_bancos(p_confirmacion text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s text := to_char(now() AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYYMMDD_HH24MI');
  r jsonb := '{}'::jsonb;
  n bigint;
  v_cheques uuid[];
BEGIN
  IF p_confirmacion IS DISTINCT FROM 'PONER A CERO' THEN
    RAISE EXCEPTION 'Para ejecutar la puesta a cero escribí exactamente: SELECT cc_puesta_a_cero_sin_bancos(''PONER A CERO'');';
  END IF;

  -- 1) COPIA de todo lo que se va a borrar (archivo_pruebas.<tabla>_<fecha>)
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM comprobantes_venta WHERE cae IS NULL', 'comprobantes_venta_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT d.* FROM comprobantes_venta_detalle d JOIN comprobantes_venta c ON c.id = d.comprobante_id WHERE c.cae IS NULL', 'comprobantes_venta_detalle_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM cuenta_corriente_clientes', 'cuenta_corriente_clientes_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM imputaciones', 'imputaciones_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM pagos_clientes', 'pagos_clientes_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM pagos_detalle', 'pagos_detalle_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM recibos', 'recibos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM retenciones', 'retenciones_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM cobranzas', 'cobranzas_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM rendiciones', 'rendiciones_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM rendicion_items', 'rendicion_items_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM devoluciones', 'devoluciones_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM devoluciones_detalle', 'devoluciones_detalle_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM devoluciones_descuentos', 'devoluciones_descuentos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM billetera_movimientos', 'billetera_movimientos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM comisiones WHERE tipo = ''cobrada''', 'comisiones_cobradas_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM cheques WHERE tipo = ''TERCERO'' AND orden_pago_id IS NULL', 'cheques_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM viajes_fondos', 'viajes_fondos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM viajes_gastos', 'viajes_gastos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM cuenta_corriente_ajustes', 'cuenta_corriente_ajustes_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT id, comprobante_venta_id, comprobante_cobrado, fecha_comprobante_cobrado, cobrador_id, descuento_financiero_pct FROM kardex WHERE comprobante_venta_id IS NOT NULL OR comprobante_cobrado OR descuento_financiero_pct IS NOT NULL', 'kardex_vinculos_' || s);

  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT * FROM banco_transferencias_vinculos', 'banco_transf_vinculos_' || s);
  EXECUTE format('CREATE TABLE archivo_pruebas.%I AS SELECT id, pago_id FROM banco_extractos_movimientos WHERE pago_id IS NOT NULL', 'extractos_pago_' || s);

  -- Cheques de terceros que entraron por un cobro de gmv2 (se van con el cobro).
  -- La cartera importada o cargada a mano NO se toca: son cheques reales.
  SELECT array_agg(c.id) INTO v_cheques FROM cheques c
  WHERE c.tipo = 'TERCERO' AND c.orden_pago_id IS NULL
    AND (c.creado_desde_pago_pendiente_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM pagos_detalle d WHERE d.cheque_id = c.id));

  -- 2) BORRADO, en orden de dependencias
  DELETE FROM devoluciones; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('devoluciones', n);  -- detalle y descuentos en cascada
  DELETE FROM rendicion_items;
  DELETE FROM rendiciones; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('rendiciones', n);

  -- El vínculo frena el borrado del cobro. El renglón del banco NO cambia de estado (sigue conciliado).
  DELETE FROM banco_transferencias_vinculos; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('vinculos_transferencias', n);
  UPDATE banco_extractos_movimientos SET pago_id = NULL WHERE pago_id IS NOT NULL;
  UPDATE pedidos SET pago_contado_10 = false WHERE pago_contado_10;

  DELETE FROM imputaciones
  WHERE NOT (pago_id IS NULL AND cc_cero_conservar_comprobante(comprobante_id)
             AND (credito_comprobante_id IS NULL OR cc_cero_conservar_comprobante(credito_comprobante_id)));
  GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('imputaciones', n);

  DELETE FROM recibos;
  DELETE FROM retenciones;
  DELETE FROM pagos_clientes; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('pagos_clientes', n);  -- detalle en cascada; anticipos → NULL
  DELETE FROM cobranzas;

  DELETE FROM comisiones WHERE tipo = 'cobrada'; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('comisiones_cobradas', n);
  UPDATE comisiones SET comprobante_venta_id = NULL
  WHERE comprobante_venta_id IS NOT NULL AND NOT cc_cero_conservar_comprobante(comprobante_venta_id);
  UPDATE comisiones SET comprobante_cobrado = false, fecha_comprobante_cobrado = NULL WHERE comprobante_cobrado AND pagado = false;

  UPDATE kardex SET comprobante_venta_id = NULL
  WHERE comprobante_venta_id IS NOT NULL AND NOT cc_cero_conservar_comprobante(comprobante_venta_id);
  UPDATE kardex SET comprobante_cobrado = false, fecha_comprobante_cobrado = NULL, cobrador_id = NULL, descuento_financiero_pct = NULL
  WHERE comprobante_cobrado OR descuento_financiero_pct IS NOT NULL;

  DELETE FROM arca_solicitudes_cae a WHERE NOT cc_cero_conservar_comprobante(a.comprobante_id);
  DELETE FROM comprobantes_venta WHERE cae IS NULL; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('comprobantes_venta', n);

  DELETE FROM cuenta_corriente_clientes
  WHERE NOT (referencia_tipo = 'comprobante_venta' AND cc_cero_conservar_comprobante(referencia_id));
  GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('cuenta_corriente_clientes', n);
  DELETE FROM cuenta_corriente_ajustes;

  DELETE FROM billetera_movimientos; GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('billetera_movimientos', n);
  DELETE FROM viajes_gastos;
  DELETE FROM viajes_fondos;

  -- Quedan TODOS los propios, los de terceros usados en una orden de pago y la cartera importada
  DELETE FROM cheques WHERE id = ANY(COALESCE(v_cheques, '{}'::uuid[]));
  GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('cheques', n);


  DELETE FROM tareas_fallidas;

  SELECT count(*) INTO n FROM cheques WHERE tipo = 'TERCERO'; r := r || jsonb_build_object('cheques_terceros_que_quedan', n);

  RETURN r || jsonb_build_object('archivo', 'archivo_pruebas.*_' || s, 'ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.cc_puesta_a_cero_sin_bancos(text) FROM PUBLIC, anon, authenticated;

-- Control: tiene que decir "LISTA: conserva la cartera de cheques"
SELECT CASE WHEN pg_get_functiondef('public.cc_puesta_a_cero_sin_bancos(text)'::regprocedure) LIKE '%v_cheques%'
            THEN 'LISTA: conserva la cartera de cheques' ELSE 'MAL: no seguir' END AS puesta_a_cero;
