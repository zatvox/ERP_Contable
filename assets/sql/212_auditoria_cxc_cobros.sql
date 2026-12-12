-- ============================================================================
-- 212 · AUDITORÍA de CxC / cobros / cobro masivo — SOLO LECTURA
-- ----------------------------------------------------------------------------
-- No modifica nada. Devuelve una fila por hallazgo:
--   severidad · chequeo · empresa · id · detalle
-- Severidades:  🔴 plata descuadrada   🟡 revisar   ⚪ informativo
--
-- Ojo con las monedas: cobros_lote.monto_aplicado está en la moneda del
-- DEPÓSITO y cobros.monto en la del DOCUMENTO. Comparar sin mirar la moneda
-- da ~44 falsos positivos (la razón sale ~3.37, que es el T.C.). El chequeo D
-- solo compara cuando ambas coinciden.
-- ============================================================================

WITH
-- Aplicado real de cada voucher (cobros + abonos de letra)
lote_real AS (
  SELECT l.id, l.empresa_id, l.moneda, l.monto_aplicado, l.monto_recibido, l.movimiento_banco_id,
         COALESCE((SELECT SUM(c.monto)            FROM cobros c        WHERE c.lote_id = l.id), 0)
       + COALESCE((SELECT SUM(a.monto_amortizado) FROM letras_abonos a WHERE a.lote_id = l.id), 0) AS aplicado_real,
         (SELECT COUNT(*) FROM cobros c        WHERE c.lote_id = l.id)
       + (SELECT COUNT(*) FROM letras_abonos a WHERE a.lote_id = l.id)                             AS n_movs,
         (SELECT COUNT(DISTINCT c.moneda) FROM cobros c WHERE c.lote_id = l.id
           UNION ALL SELECT 0 LIMIT 1)                                                             AS n_monedas
    FROM cobros_lote l
),
-- Cobrado real de cada CxC
cxc_real AS (
  SELECT d.*, COALESCE((SELECT SUM(c.monto) FROM cobros c WHERE c.cxc_id = d.id), 0) AS cobrado_real
    FROM cuentas_cobrar d
)

-- A · Vouchers sin ningún cobro ni abono: el depósito y su movimiento bancario
--     existen, pero no bajaron ninguna factura. 🔴
SELECT '🔴' AS sev, 'A · Voucher sin cobros aplicados' AS chequeo, l.empresa_id, l.id,
       format('L%s · %s %s · mov.banco %s · NINGÚN cobro aplicado',
              l.id, l.moneda, to_char(l.monto_recibido,'FM999G999G990D00'),
              COALESCE(l.movimiento_banco_id::text,'(sin movimiento)')) AS detalle
  FROM lote_real l WHERE l.n_movs = 0

UNION ALL
-- B · Cobro que apunta a un voucher que ya no existe. 🔴
SELECT '🔴', 'B · Cobro con voucher inexistente', c.empresa_id, c.id,
       format('cobro #%s apunta al voucher L%s, que no existe', c.id, c.lote_id)
  FROM cobros c
 WHERE c.lote_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM cobros_lote l WHERE l.id = c.lote_id)

UNION ALL
-- C · Cobro sin CxC (huérfano del documento que liquidaba). 🔴
SELECT '🔴', 'C · Cobro sin cuenta por cobrar', c.empresa_id, c.id,
       format('cobro #%s · %s %s · cxc_id %s', c.id, c.moneda,
              to_char(c.monto,'FM999G999G990D00'), COALESCE(c.cxc_id::text,'NULL'))
  FROM cobros c
 WHERE c.cxc_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM cuentas_cobrar d WHERE d.id = c.cxc_id)

UNION ALL
-- D · Voucher cuyo monto_aplicado no cuadra con lo que realmente aplicó.
--     Solo cuando voucher y cobros están en la MISMA moneda. 🔴
SELECT '🔴', 'D · Voucher descuadrado', l.empresa_id, l.id,
       format('L%s · declara %s %s pero aplicó %s', l.id, l.moneda,
              to_char(l.monto_aplicado,'FM999G999G990D00'),
              to_char(l.aplicado_real,'FM999G999G990D00'))
  FROM lote_real l
 WHERE l.n_movs > 0
   AND NOT EXISTS (SELECT 1 FROM cobros c WHERE c.lote_id = l.id AND c.moneda IS DISTINCT FROM l.moneda)
   AND NOT EXISTS (SELECT 1 FROM letras_abonos a WHERE a.lote_id = l.id AND a.moneda IS DISTINCT FROM l.moneda)
   AND ABS(l.aplicado_real - COALESCE(l.monto_aplicado,0)) > 0.02

UNION ALL
-- E · CxC cuyo monto_cobrado no coincide con la suma de sus cobros.
--     Las migradas de Odoo salen aquí y es ESPERADO (saldo sin detalle). 🔴/⚪
SELECT CASE WHEN d.asiento_odoo IS NOT NULL THEN '⚪' ELSE '🔴' END,
       CASE WHEN d.asiento_odoo IS NOT NULL
            THEN 'E · CxC de Odoo: saldo sin cobros (esperado)'
            ELSE 'E · CxC descuadrada' END,
       d.empresa_id, d.id,
       format('%s %s-%s · declara cobrado %s %s pero los cobros suman %s',
              d.tipo_comprobante, d.serie, d.numero_comprobante, d.moneda,
              to_char(COALESCE(d.monto_cobrado,0),'FM999G999G990D00'),
              to_char(d.cobrado_real,'FM999G999G990D00'))
  FROM cxc_real d
 WHERE ABS(d.cobrado_real - COALESCE(d.monto_cobrado,0)) > 0.02

UNION ALL
-- F · Estado de la CxC incoherente con lo realmente aplicado. 🟡
SELECT '🟡', 'F · Estado de CxC incoherente', d.empresa_id, d.id,
       format('%s %s-%s · estado "%s" pero total %s y aplicado %s',
              d.tipo_comprobante, d.serie, d.numero_comprobante, d.estado,
              to_char(COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0),'FM999G999G990D00'),
              to_char(COALESCE(d.monto_cobrado,0)+COALESCE(d.monto_retenido,0)+COALESCE(d.monto_canjeado,0)+COALESCE(d.monto_anticipo_aplicado,0),'FM999G999G990D00'))
  FROM cuentas_cobrar d
 WHERE d.estado <> 'anulado'
   AND d.estado IS DISTINCT FROM CASE
         WHEN COALESCE(d.monto_cobrado,0)+COALESCE(d.monto_retenido,0)+COALESCE(d.monto_canjeado,0)+COALESCE(d.monto_anticipo_aplicado,0)
              >= COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0) - 0.01 THEN 'cobrado'
         WHEN COALESCE(d.monto_cobrado,0)+COALESCE(d.monto_retenido,0)+COALESCE(d.monto_canjeado,0)+COALESCE(d.monto_anticipo_aplicado,0) > 0.01 THEN 'parcial'
         ELSE 'pendiente' END

UNION ALL
-- G · Cobro en una empresa distinta a la de su factura. 🔴
SELECT '🔴', 'G · Cobro en empresa distinta a su CxC', c.empresa_id, c.id,
       format('cobro #%s (empresa %s) contra la CxC %s (empresa %s)',
              c.id, c.empresa_id, d.id, d.empresa_id)
  FROM cobros c JOIN cuentas_cobrar d ON d.id = c.cxc_id
 WHERE c.empresa_id IS NOT NULL AND d.empresa_id IS NOT NULL
   AND c.empresa_id <> d.empresa_id

UNION ALL
-- H · Voucher sin movimiento bancario: el dinero nunca entró al banco. 🟡
SELECT '🟡', 'H · Voucher sin movimiento bancario', l.empresa_id, l.id,
       format('L%s · %s %s sin movimiento en banco', l.id, l.moneda,
              to_char(l.monto_recibido,'FM999G999G990D00'))
  FROM cobros_lote l WHERE l.movimiento_banco_id IS NULL

UNION ALL
-- I · Saldo a favor que apunta a un voucher borrado. 🟡
SELECT '🟡', 'I · Saldo a favor huérfano', s.empresa_id, s.id,
       format('saldo #%s · %s %s · voucher L%s inexistente', s.id, s.moneda,
              to_char(s.monto,'FM999G999G990D00'), s.lote_id)
  FROM saldos_favor_cliente s
 WHERE s.lote_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM cobros_lote l WHERE l.id = s.lote_id)

UNION ALL
-- J · Mismo N° de operación en la misma cuenta pero en RECIBOS DISTINTOS:
--     posible doble ingreso del mismo depósito. 🔴
--     Ojo: un cobro masivo reparte UN depósito entre varias facturas, así que
--     varios cobros con la misma operación dentro del MISMO recibo son lo
--     normal y NO se reportan (si no, salían ~25 falsos positivos).
SELECT '🔴', 'J · Misma operación en recibos distintos', MIN(c.empresa_id), MIN(c.id),
       format('cuenta %s · op. %s en %s cobros de %s recibo(s) distinto(s) (#%s)',
              c.banco_id, MIN(c.numero_operacion), COUNT(*),
              COUNT(DISTINCT COALESCE(l.grupo_recibo::text, 'L' || c.lote_id::text, 'c' || c.id::text)),
              string_agg(c.id::text, ', #' ORDER BY c.id))
  FROM cobros c
  LEFT JOIN cobros_lote l ON l.id = c.lote_id
 WHERE c.banco_id IS NOT NULL AND NULLIF(TRIM(c.numero_operacion),'') IS NOT NULL
 GROUP BY c.banco_id, LTRIM(TRIM(c.numero_operacion),'0')
HAVING COUNT(DISTINCT COALESCE(l.grupo_recibo::text, 'L' || c.lote_id::text, 'c' || c.id::text)) > 1

UNION ALL
-- K · CxC cobrada de más (más aplicado que el total del documento). 🔴
SELECT '🔴', 'K · CxC cobrada de más', d.empresa_id, d.id,
       format('%s %s-%s · total %s %s, aplicado %s',
              d.tipo_comprobante, d.serie, d.numero_comprobante, d.moneda,
              to_char(COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0),'FM999G999G990D00'),
              to_char(COALESCE(d.monto_cobrado,0)+COALESCE(d.monto_retenido,0)+COALESCE(d.monto_canjeado,0)+COALESCE(d.monto_anticipo_aplicado,0),'FM999G999G990D00'))
  FROM cuentas_cobrar d
 WHERE d.estado <> 'anulado'
   AND COALESCE(d.monto_cobrado,0)+COALESCE(d.monto_retenido,0)+COALESCE(d.monto_canjeado,0)+COALESCE(d.monto_anticipo_aplicado,0)
       > COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0) + 0.02

UNION ALL
-- L · Cuotas cuya suma no cuadra con el total de su CxC. 🟡
SELECT '🟡', 'L · Cuotas descuadradas vs su CxC', d.empresa_id, d.id,
       format('%s %s-%s · total %s (con ND/NC) pero las %s cuotas suman %s',
              d.tipo_comprobante, d.serie, d.numero_comprobante,
              to_char(COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0),'FM999G999G990D00'),
              q.n, to_char(q.suma,'FM999G999G990D00'))
  FROM cuentas_cobrar d
  JOIN (SELECT cxc_id, COUNT(*) n, SUM(monto) suma FROM cuotas_cobrar GROUP BY cxc_id) q ON q.cxc_id = d.id
 WHERE d.estado <> 'anulado'
   AND ABS(q.suma - (COALESCE(d.monto_total,0)+COALESCE(d.monto_notas_debito,0)-COALESCE(d.monto_notas_credito,0))) > 0.02

UNION ALL
-- M · EL QUE DECIDE si hay plata duplicada: dos o más INGRESOS al banco con
--     el mismo N° de operación en la misma cuenta. 🔴
SELECT '🔴', 'M · Ingreso al banco duplicado (mismo N° de operación)', MIN(v.empresa_id), MIN(v.id),
       format('cuenta %s · op. %s · %s ingresos por %s (movs #%s)',
              v.banco_id, MIN(v.numero_operacion), COUNT(*),
              string_agg(to_char(v.monto,'FM999G999G990D00'), ' + ' ORDER BY v.id),
              string_agg(v.id::text, ', #' ORDER BY v.id))
  FROM movimientos_banco v
 WHERE v.tipo = 'ingreso'
   AND v.banco_id IS NOT NULL
   AND NULLIF(TRIM(v.numero_operacion),'') IS NOT NULL
 GROUP BY v.banco_id, LTRIM(TRIM(v.numero_operacion),'0')
HAVING COUNT(*) > 1

ORDER BY 1, 2, 3, 4;
