-- ============================================================================
-- 213 · Cartera CxC (formato Odoo) — marcas del cliente + vista del reporte
-- ----------------------------------------------------------------------------
-- Para el nuevo reporte "Antigüedad CxC" con el formato del Excel de cartera:
--   Cliente | Saldo S/ | Saldo US$ | Incobrable S/ | Incobrable US$
--           | Total CxC S/ | Total CxC US$ | PKs | Observaciones
--
-- DOS SECCIONES, como pidió Luis:
--   · 'FAC' → facturas y boletas (FFFI, BBOL, …)
--   · 'NV'  → notas de venta (series NV…)
--   Las LETRAS se cuelgan de letras_cambio.cxc_id, así que heredan la sección
--   de la factura/NV que canjearon y suman en la suya. Un mismo cliente puede
--   salir dos veces (una fila por sección), y eso es correcto.
--
-- "Incobrable por ahora" es una marca POR CLIENTE (global, no por empresa):
-- son casos puntuales que se eligen a dedo desde la ficha del cliente.
--
-- Idempotente. No toca datos existentes.
-- ============================================================================

BEGIN;

-- ── 1 · Marcas de cartera en la ficha del cliente ──────────────────────────
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS cxc_incobrable  boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS cxc_observacion text,
  ADD COLUMN IF NOT EXISTS cxc_color       varchar;

COMMENT ON COLUMN public.contacts.cxc_incobrable  IS
  'Cartera CxC: su deuda se muestra en la columna "Incobrable por ahora" y NO suma al Total CxC. Se marca cliente por cliente.';
COMMENT ON COLUMN public.contacts.cxc_observacion IS
  'Cartera CxC: nota libre de la fila (ej. "PTE DEPOSITAR P/SALDAR", "PTE.FFFI-609").';
COMMENT ON COLUMN public.contacts.cxc_color       IS
  'Cartera CxC: color de fondo de la fila en el reporte (hex, ej. #fde3cf). NULL = sin sombrear.';

CREATE INDEX IF NOT EXISTS idx_contacts_cxc_incobrable
  ON public.contacts(cxc_incobrable) WHERE cxc_incobrable;

-- ── 2 · Vista del reporte ──────────────────────────────────────────────────
-- Una fila por empresa + cliente + sección, con las dos monedas en columnas
-- (el Excel las pone lado a lado, no una fila por moneda).
CREATE OR REPLACE VIEW public.v_cartera_cxc AS
WITH doc AS (
  SELECT d.id, d.empresa_id, d.contact_id, d.venta_id,
         UPPER(COALESCE(d.moneda,'PEN'))                                        AS moneda,
         CASE WHEN UPPER(COALESCE(d.serie,'')) LIKE 'NV%' THEN 'NV' ELSE 'FAC' END AS seccion,
         d.fecha_vencimiento,
         GREATEST(0,
             COALESCE(d.monto_total,0) + COALESCE(d.monto_notas_debito,0) - COALESCE(d.monto_notas_credito,0)
           - COALESCE(d.monto_cobrado,0) - COALESCE(d.monto_retenido,0)
           - COALESCE(d.monto_canjeado,0) - COALESCE(d.monto_anticipo_aplicado,0)) AS saldo
    FROM public.cuentas_cobrar d
   WHERE COALESCE(d.estado,'') <> 'anulado'
),
-- Letras vivas: heredan empresa y sección de su CxC. Sin CxC → 'FAC'.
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
     AND COALESCE(l.estado,'') NOT IN ('cobrada','anulada','refinanciada')
),
-- Todo junto: cada origen marcado, para poder separarlos en columnas.
mov AS (
  SELECT empresa_id, contact_id, seccion, moneda, saldo, fecha_vencimiento, 'cxc'   AS origen FROM doc WHERE saldo > 0.009
  UNION ALL
  SELECT empresa_id, contact_id, seccion, moneda, saldo, fecha_vencimiento, 'letra' AS origen FROM let WHERE saldo > 0.009
),
-- PKs de las ventas que aún tienen saldo, por cliente y sección.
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
  m.empresa_id,
  m.contact_id,
  c.nombre                                   AS cliente,
  c.nro_documento,
  m.seccion,
  -- Saldo total por moneda
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN')                                        AS saldo_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD')                                        AS saldo_usd,
  -- Desglose CxC vs letras (el front lo usa para la columna opcional)
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.origen = 'cxc')                   AS cxc_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.origen = 'cxc')                   AS cxc_usd,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.origen = 'letra')                 AS letras_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.origen = 'letra')                 AS letras_usd,
  -- Vencido (para el toggle "separar vencido", apagado por defecto)
  SUM(m.saldo) FILTER (WHERE m.moneda = 'PEN' AND m.fecha_vencimiento < CURRENT_DATE) AS vencido_pen,
  SUM(m.saldo) FILTER (WHERE m.moneda = 'USD' AND m.fecha_vencimiento < CURRENT_DATE) AS vencido_usd,
  -- Marcas del cliente (globales)
  COALESCE(c.cxc_incobrable, false)          AS incobrable,
  c.cxc_observacion                          AS observacion,
  c.cxc_color                                AS color,
  pk.pks,
  COALESCE(pk.n_pks, 0)                      AS n_pks
FROM mov m
JOIN public.contacts c ON c.id = m.contact_id
LEFT JOIN pk ON pk.empresa_id IS NOT DISTINCT FROM m.empresa_id
            AND pk.contact_id = m.contact_id
            AND pk.seccion    = m.seccion
GROUP BY m.empresa_id, m.contact_id, c.nombre, c.nro_documento, m.seccion,
         c.cxc_incobrable, c.cxc_observacion, c.cxc_color, pk.pks, pk.n_pks
HAVING COALESCE(SUM(m.saldo), 0) > 0.009
ORDER BY m.seccion, c.nombre;

COMMENT ON VIEW public.v_cartera_cxc IS
  'Cartera de CxC para el reporte formato Odoo: una fila por empresa+cliente+sección (FAC = facturas/boletas, NV = notas de venta), con saldo y vencido por moneda, desglose CxC/letras, PKs con saldo y las marcas del cliente (incobrable, observación, color).';

COMMIT;

-- ── Verificación ───────────────────────────────────────────────────────────
--   SELECT * FROM v_cartera_cxc ORDER BY seccion, cliente;
--   -- Totales que deben cuadrar con el Excel:
--   SELECT seccion,
--          SUM(saldo_pen) FILTER (WHERE NOT incobrable) AS total_cxc_pen,
--          SUM(saldo_usd) FILTER (WHERE NOT incobrable) AS total_cxc_usd,
--          SUM(saldo_pen) FILTER (WHERE incobrable)     AS incobrable_pen,
--          SUM(saldo_usd) FILTER (WHERE incobrable)     AS incobrable_usd
--     FROM v_cartera_cxc WHERE empresa_id = 1 GROUP BY seccion;
