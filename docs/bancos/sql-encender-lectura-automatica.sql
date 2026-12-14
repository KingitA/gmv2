-- Enciende las llamadas automáticas de la base al sistema (lectura de bancos cada 30 minutos).
-- Se corre una sola vez, entero. Se puede repetir sin problema.
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT
  public.bancos_lectura_periodica() AS resultado,
  (SELECT string_agg(jobname || ' (' || schedule || ')', ', ')
     FROM cron.job WHERE active AND jobname LIKE 'gm_bancos%') AS tareas_programadas;
