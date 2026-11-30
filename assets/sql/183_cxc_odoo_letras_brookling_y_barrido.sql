-- ============================================================================
-- 183_cxc_odoo_letras_brookling_y_barrido.sql  (2026-11-27)
-- Restos de la importación masiva de apertura desde Odoo: letras de cambio que
-- entraron como CxC sueltas (serie "LT.xxx", sin venta), cuando la factura real ya
-- vive en el ERP con sus propias cuotas/letras. Mismo caso que SQL 98 (Busatex 270)
-- y SQL 153 (Jorgito 339).
--
--   PASO 1 · BARRIDO (solo lectura): lista TODAS las CxC de Odoo tipo letra que
--            quedan, con sus dependencias y si su factura real ya existe.
--   PASO 2 · BORRA las 3 de Brookling (LT.187, LT.167, LT.165) con respaldo.
--            Aborta sin borrar nada si alguna tiene cobros o letras.
--   PASO 3 · VERIFICACIÓN.
-- Corre los pasos en orden (o el archivo completo).
--
-- v2 (multi-tenant, SQL 165): en el SQL Editor no hay sesión de usuario y el
-- trigger de auditoría (fn_erp_audit → audit_logs.tenant_id = mx_tenant_default())
-- exige saber el tenant. El bloque fija app.tenant_id con el tenant de la EMPRESA
-- dueña de esas CxC (empresa_config.tenant_id), solo para esta transacción.
-- Si la v1 falló, no borró ni respaldó nada (la transacción se revirtió entera).
-- ============================================================================

-- PASO 1 · BARRIDO — "factura_real" = CxC de la misma factura (FFFI/FNDI…) que vino por venta
SELECT c.id, ct.nombre AS cliente, c.serie, c.numero_comprobante, c.asiento_odoo,
       c.fecha_emision, c.fecha_vencimiento, c.moneda, c.monto_total, c.monto_cobrado, c.estado,
       (SELECT count(*) FROM public.cobros        WHERE cxc_id = c.id) AS cobros,
       (SELECT count(*) FROM public.letras_cambio WHERE cxc_id = c.id) AS letras,
       (SELECT count(*) FROM public.cuotas_cobrar WHERE cxc_id = c.id) AS cuotas,
       CASE WHEN c.serie IN ('LT.187', 'LT.167', 'LT.165') AND ct.nombre ILIKE '%brookling%' THEN '← se borra en este script' ELSE '' END AS accion
FROM public.cuentas_cobrar c
JOIN public.contacts ct ON ct.id = c.contact_id
WHERE c.venta_id IS NULL
  AND (c.serie ILIKE 'LT.%' OR c.asiento_odoo ILIKE 'LETRA/%')
ORDER BY ct.nombre, c.serie, c.numero_comprobante;

-- PASO 2 · RESPALDO + BORRADO de las 3 de Brookling: CxC #24 (LT.187), #25 (LT.165), #27 (LT.167)
-- v3: sin tabla temporal ni BEGIN/COMMIT (el editor de Supabase no conserva la temporal);
-- todo va en UN bloque DO, que es atómico: si algo falla, no queda nada a medias.
CREATE TABLE IF NOT EXISTS public.zz_respaldo_183_cxc    AS SELECT * FROM public.cuentas_cobrar WHERE false;
CREATE TABLE IF NOT EXISTS public.zz_respaldo_183_cuotas AS SELECT * FROM public.cuotas_cobrar  WHERE false;

DO $$
DECLARE
  v_ids    bigint[] := ARRAY[24, 25, 27];
  v_tenant text;
BEGIN
  IF (SELECT count(*) FROM public.cuentas_cobrar c JOIN public.contacts ct ON ct.id = c.contact_id
      WHERE c.id = ANY(v_ids) AND c.serie IN ('LT.187', 'LT.167', 'LT.165')
        AND ct.nombre ILIKE '%brookling%' AND c.venta_id IS NULL) <> 3 THEN
    RAISE EXCEPTION 'Las CxC 24/25/27 no son las 3 letras Odoo de Brookling esperadas: no se borra nada';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cobros WHERE cxc_id = ANY(v_ids))
     OR EXISTS (SELECT 1 FROM public.letras_cambio WHERE cxc_id = ANY(v_ids)) THEN
    RAISE EXCEPTION 'Alguna de las 3 tiene cobros o letras: no se borra nada (revísala en el ERP)';
  END IF;
  -- Tenant de la empresa dueña (multi-tenant SQL 165: lo exige la auditoría)
  SELECT min(ec.tenant_id)::text INTO v_tenant
    FROM public.cuentas_cobrar c JOIN public.empresa_config ec ON ec.id = c.empresa_id
   WHERE c.id = ANY(v_ids)
  HAVING count(DISTINCT ec.tenant_id) = 1;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'No se pudo determinar un único tenant para las 3 CxC: no se borra nada'; END IF;
  PERFORM set_config('app.tenant_id', v_tenant, true);   -- solo esta transacción

  INSERT INTO public.zz_respaldo_183_cxc    SELECT * FROM public.cuentas_cobrar WHERE id = ANY(v_ids)     AND id     NOT IN (SELECT id FROM public.zz_respaldo_183_cxc);
  INSERT INTO public.zz_respaldo_183_cuotas SELECT * FROM public.cuotas_cobrar  WHERE cxc_id = ANY(v_ids) AND id     NOT IN (SELECT id FROM public.zz_respaldo_183_cuotas);
  DELETE FROM public.cuotas_cobrar  WHERE cxc_id = ANY(v_ids);
  DELETE FROM public.cuentas_cobrar WHERE id     = ANY(v_ids);
END $$;

-- PASO 3 · VERIFICACIÓN: quedan_brookling = 0 y respaldadas = 3
SELECT
  (SELECT count(*) FROM public.cuentas_cobrar c JOIN public.contacts ct ON ct.id = c.contact_id
    WHERE c.serie IN ('LT.187', 'LT.167', 'LT.165') AND ct.nombre ILIKE '%brookling%') AS quedan_brookling,
  (SELECT count(*) FROM public.zz_respaldo_183_cxc) AS respaldadas;

-- ROLLBACK (solo si hiciera falta):
-- INSERT INTO public.cuentas_cobrar OVERRIDING SYSTEM VALUE SELECT * FROM public.zz_respaldo_183_cxc;
-- INSERT INTO public.cuotas_cobrar  OVERRIDING SYSTEM VALUE SELECT * FROM public.zz_respaldo_183_cuotas;
