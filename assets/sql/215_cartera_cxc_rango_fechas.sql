-- ============================================================================
-- 215 · Cartera CxC con rango de fechas
-- ----------------------------------------------------------------------------
-- El reporte "Cuentas x Cobrar Saldos" agrega por cliente dentro de la vista,
-- así que el filtro de fechas NO se puede hacer en el front: tiene que entrar
-- antes de la suma. Por eso la vista 213 pasa a ser una FUNCIÓN con los mismos
-- campos de salida, y el front la llama por RPC.
--
--   fn_cartera_cxc(p_desde, p_hasta, p_campo)
--     p_desde / p_hasta  NULL = sin límite → por defecto sale TODO el historial,
--                        igual que hoy.
--     p_campo            'emision' (default) o 'vencimiento'. La cartera suele
--                        mirarse por lo emitido en el período; "vencimiento"
--                        sirve para ver qué cae en una ventana.
--
-- La vista v_cartera_cxc del SQL 213 se mantiene tal cual, para no romper
-- nada que ya la use.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_cartera_cxc(
  p_desde date    DEFAULT NULL,
  p_hasta date    DEFAULT NULL,
  p_campo varchar DEFAULT 'emision'
)
RETURNS TABLE (
  empresa_id integer, contact_id bigint, cliente varchar, nro_documento varchar,
  seccion text,
  saldo_pen numeric, saldo_usd numeric,
  cxc_pen numeric, cxc_usd numeric, letras_pen numeric, letras_usd numeric,
  vencido_pen numeric, vencido_usd numeric,
  incobrable boolean, observacion text, color varchar,
  pks text, n_pks bigint
)
LANGUAGE sql STABLE AS $$
WITH doc AS (
  SELECT d.id, d.empresa_id, d.contact_id, d.venta_id,
         UPPER(COALESCE(d.moneda,'PEN'))                                           AS moneda,
         CASE WHEN UPPER(COALESCE(d.serie,'')) LIKE 'NV%' THEN 'NV' ELSE 'FAC' END AS seccion,
         d.fecha_vencimiento,
         GREATEST(0,
             COALESCE(d.monto_total,0) + COALESCE(d.monto_notas_debito,0) - COALESCE(d.monto_notas_credito,0)
           - COALESCE(d.monto_cobrado,0) - COALESCE(d.monto_retenido,0)
           - COALESCE(d.monto_canjeado,0) - COALESCE(d.monto_anticipo_aplicado,0)) AS saldo
    FROM public.cuentas_cobrar d
   WHERE COALESCE(d.estado,'') <> 'anulado'
     -- El rango se aplica aquí, ANTES de agrupar.
     AND (p_desde IS NULL OR
          CASE WHEN p_campo = 'vencimiento' THEN d.fecha_vencimiento ELSE d.fecha_emision END >= p_desde)
     AND (p_hasta IS NULL OR
          CASE WHEN p_campo = 'vencimiento' THEN d.fecha_vencimiento ELSE d.fecha_emision END <= p_hasta)
),
let AS (
  SELECT l.id,
         COALESCE(x.empresa_id, l.empresa_id)      AS empresa_id,
         l.contact_id,
         UPPER(COALESCE(l.moneda,'PEN'))           AS moneda,
         COALESCE(x.seccion, 'FAC')                AS seccion,
         l.fecha_vencimiento,
         GREATEST(0, COALESCE(l.monto,0) - COALESCE(l.monto_pagado,0)) AS saldo
    FROM public.letras_cambio l
    LEFT JOIN doc x ON x.id = l.cxc_id
   WHERE l.tipo = 'emitida'
     AND COALESCE(l.estado,'') NOT IN ('cobrada','anulada','refinanciada','refacturada')
     AND (p_desde IS NULL OR
          CASE WHEN p_campo = 'vencimiento' THEN l.fecha_vencimiento ELSE l.fecha_emision END >= p_desde)
     AND (p_hasta IS NULL OR
          CASE WHEN p_campo = 'vencimiento' THEN l.fecha_vencimiento ELSE l.fecha_emision END <= p_hasta)
),
mov AS (
  SELECT empresa_id, contact_id, seccion, moneda, saldo, fecha_vencimiento, 'cxc'   AS origen FROM doc WHERE saldo > 0.009
  UNION ALL
  SELECT empresa_id, contact_id, seccion, moneda, saldo, fecha_vencimiento, 'letra' AS origen FROM let WHERE saldo > 0.009
),
pk AS (
  SELECT d.empresa_id, d.contact_id, d.seccion,
         string_agg(DISTINCT p.numero, ' · ' ORDER BY p.numero) AS pks,
         COUNT(DISTINCT p.numero)                               AS n_pks
    FROM doc d
    JOIN public.ventas  v ON v.id = d.venta_id
    JOIN public.packing p ON p.id = v.packing_id
   WHERE d.saldo > 0.009
   GROUP BY 1,2,3
)
SELECT
  m.empresa_id, m.contact_id, c.nombre, c.nro_documento, m.seccion,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN')                                        AS saldo_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD')                                        AS saldo_usd,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.origen = 'cxc')                   AS cxc_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.origen = 'cxc')                   AS cxc_usd,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.origen = 'letra')                 AS letras_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.origen = 'letra')                 AS letras_usd,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.fecha_vencimiento < CURRENT_DATE) AS vencido_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.fecha_vencimiento < CURRENT_DATE) AS vencido_usd,
  COALESCE(c.cxc_incobrable, false), c.cxc_observacion, c.cxc_color,
  pk.pks, COALESCE(pk.n_pks, 0)
FROM mov m
JOIN public.contacts c ON c.id = m.contact_id
LEFT JOIN pk ON pk.empresa_id IS NOT DISTINCT FROM m.empresa_id
            AND pk.contact_id = m.contact_id
            AND pk.seccion    = m.seccion
GROUP BY m.empresa_id, m.contact_id, c.nombre, c.nro_documento, m.seccion,
         c.cxc_incobrable, c.cxc_observacion, c.cxc_color, pk.pks, pk.n_pks
HAVING COALESCE(SUM(m.saldo), 0) > 0.009
ORDER BY m.seccion, c.nombre;
$$;

COMMENT ON FUNCTION public.fn_cartera_cxc(date, date, varchar) IS
  'Cartera de CxC formato Odoo con rango de fechas opcional. Sin parámetros devuelve lo mismo que v_cartera_cxc (todo el historial). p_campo: emision | vencimiento.';

-- v_cartera_cxc (SQL 213) se deja INTACTA a propósito: reemplazarla por un
-- SELECT de la función podría fallar si algún tipo de columna no calza exacto,
-- y no vale el riesgo. El reporte pasa a usar la función; la vista queda para
-- lo que ya la consultaba.

COMMIT;

-- ── Verificación ───────────────────────────────────────────────────────────
--   SELECT COUNT(*) FROM fn_cartera_cxc();                                  -- todo
--   SELECT COUNT(*) FROM fn_cartera_cxc('2026-01-01','2026-12-31');          -- emitido 2026
--   SELECT COUNT(*) FROM fn_cartera_cxc('2026-12-01','2026-12-31','vencimiento');
