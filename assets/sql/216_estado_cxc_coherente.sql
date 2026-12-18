-- ============================================================================
-- 216 · El estado de una CxC siempre coherente con su saldo
-- ----------------------------------------------------------------------------
-- PROBLEMA
--   El `estado` de cuentas_cobrar lo mantiene el front, y hoy lo escriben
--   cuatro caminos distintos (cobro simple, cobro masivo, canje a letras,
--   notas NC/ND). Si dos de ellos tocan la misma CxC en cierto orden, el
--   último puede dejar un estado que ya no corresponde al saldo.
--
--   Caso real (2026-12): FFFI-207 y FFFI-208 de BENJI quedaron en 'cobrado'
--   teniendo US$ 228.13 y 228.32 de saldo vivo por sus notas de débito, así
--   que figuraban como CANCELADO en Ventas y no se reclamaban.
--
-- SOLUCIÓN
--   Dejar de confiar en que los cuatro caminos acierten: la BD recalcula el
--   estado en cada INSERT/UPDATE. El front puede seguir mandando el estado
--   que quiera — si no cuadra con los montos, el trigger lo corrige.
--
--   'anulado' NO se toca: es una decisión del usuario, no un cálculo.
--
-- Idempotente. Incluye el backfill de lo que hoy está desfasado.
-- ============================================================================

BEGIN;

-- ── 1 · Las dos fórmulas, una sola vez y en la BD ──────────────────────────
CREATE OR REPLACE FUNCTION public.fn_saldo_cxc(c public.cuentas_cobrar)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT ROUND(
      COALESCE(c.monto_total,0) + COALESCE(c.monto_notas_debito,0) - COALESCE(c.monto_notas_credito,0)
    - COALESCE(c.monto_cobrado,0) - COALESCE(c.monto_retenido,0)
    - COALESCE(c.monto_canjeado,0) - COALESCE(c.monto_anticipo_aplicado,0), 2)
$$;

COMMENT ON FUNCTION public.fn_saldo_cxc(public.cuentas_cobrar) IS
  'Saldo vivo de una CxC. MISMA fórmula que saldoCxC() en shared/notas-letras.js: total + ND - NC - cobrado - retenido - canjeado - anticipo.';

CREATE OR REPLACE FUNCTION public.fn_estado_cxc(c public.cuentas_cobrar)
RETURNS varchar LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE(c.estado,'') = 'anulado' THEN 'anulado'
    WHEN public.fn_saldo_cxc(c) <= 0.01 THEN 'cobrado'
    WHEN COALESCE(c.monto_cobrado,0) + COALESCE(c.monto_retenido,0)
       + COALESCE(c.monto_canjeado,0) + COALESCE(c.monto_anticipo_aplicado,0)
       + COALESCE(c.monto_notas_credito,0) > 0.01 THEN 'parcial'
    ELSE 'pendiente'
  END::varchar
$$;

-- ── 2 · El trigger ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_fn_estado_cxc()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Anulada: la decisión manda, no el cálculo.
  IF COALESCE(NEW.estado,'') = 'anulado' THEN
    RETURN NEW;
  END IF;
  NEW.estado := public.fn_estado_cxc(NEW);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_estado_cxc ON public.cuentas_cobrar;
CREATE TRIGGER trg_estado_cxc
  BEFORE INSERT OR UPDATE ON public.cuentas_cobrar
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_estado_cxc();

COMMENT ON TRIGGER trg_estado_cxc ON public.cuentas_cobrar IS
  'Mantiene cuentas_cobrar.estado coherente con los montos. El front ya no puede dejarlo desfasado; anulado se respeta tal cual.';

-- ── 3 · Backfill de lo que hoy está mal ────────────────────────────────────
-- OJO TENANT: el UPDATE dispara fn_erp_audit(), que inserta en audit_logs, y
-- esa tabla usa mx_tenant_default() → sin app.tenant_id la transacción aborta
-- ("Sin tenant: ejecuta antes select set_config..."). Mismo patrón que los
-- scripts 183/186: se setea el tenant de cada grupo de filas, solo para esta
-- transacción (3er parámetro = true).
DO $$
DECLARE r record; v_n integer := 0; v_tot integer := 0;
BEGIN
  FOR r IN
    SELECT COALESCE(e.tenant_id, 1) AS tenant, array_agg(c.id) AS ids
      FROM public.cuentas_cobrar c
      LEFT JOIN public.empresa_config e ON e.id = c.empresa_id
     WHERE COALESCE(c.estado,'') <> 'anulado'
       AND c.estado IS DISTINCT FROM public.fn_estado_cxc(c)
     GROUP BY 1
  LOOP
    PERFORM set_config('app.tenant_id', r.tenant::text, true);
    UPDATE public.cuentas_cobrar c
       SET estado = public.fn_estado_cxc(c)
     WHERE c.id = ANY(r.ids);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_tot := v_tot + v_n;
    RAISE NOTICE 'tenant %: % CxC corregidas', r.tenant, v_n;
  END LOOP;
  RAISE NOTICE 'Total CxC con estado corregido: %', v_tot;
END $$;

COMMIT;

-- ── Verificación ───────────────────────────────────────────────────────────
-- Debe devolver 0 filas:
--   SELECT id, serie, numero_comprobante, estado, fn_estado_cxc(c.*) AS deberia,
--          fn_saldo_cxc(c.*) AS saldo
--     FROM public.cuentas_cobrar c
--    WHERE COALESCE(estado,'') <> 'anulado'
--      AND estado IS DISTINCT FROM fn_estado_cxc(c.*);
--
-- Para revertir:  DROP TRIGGER trg_estado_cxc ON public.cuentas_cobrar;
