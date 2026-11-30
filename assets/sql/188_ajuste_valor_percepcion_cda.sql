-- ============================================================================
-- 188_ajuste_valor_percepcion_cda.sql — Ajuste de valor: percepción, CDA y orden original
-- Idempotente. Corre en el SQL Editor (no toca datos, solo columnas y un CHECK).
--   · percepcion_pen / liquidacion_percepcion / fecha_liq_percepcion / cda_percepcion: la percepción de IGV
--     que SUNAT liquida aparte (L/C tipo 0038) junto al ajuste de valor.
--   · cda: código de deuda aduanera del ajuste (lo que usa SUNAT para buscar/pagar).
--   · total_orden_usd / percepcion_orden_pen: lo que decía la orden al registrarla; lo pagado puede variar.
--   · importacion_pago_aplicaciones.doc_tipo admite 'ajuste_percepcion'.
-- ============================================================================
BEGIN;

ALTER TABLE public.dam_autoliquidaciones
  ADD COLUMN IF NOT EXISTS cda                    varchar,
  ADD COLUMN IF NOT EXISTS percepcion_pen         numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS liquidacion_percepcion varchar,
  ADD COLUMN IF NOT EXISTS fecha_liq_percepcion   date,
  ADD COLUMN IF NOT EXISTS cda_percepcion         varchar,
  ADD COLUMN IF NOT EXISTS total_orden_usd        numeric,
  ADD COLUMN IF NOT EXISTS percepcion_orden_pen   numeric;

COMMENT ON COLUMN public.dam_autoliquidaciones.cda IS 'CDA (código de deuda aduanera) de los tributos del ajuste, p. ej. 118-26-10-557806-99-6-03.';
COMMENT ON COLUMN public.dam_autoliquidaciones.percepcion_pen IS 'Percepción de IGV (S/) de la L/C complementaria del ajuste; crédito fiscal, no entra al costo.';
COMMENT ON COLUMN public.dam_autoliquidaciones.total_orden_usd IS 'Total en US$ que decía la orden/liquidación al registrar el ajuste. Lo realmente pagado puede ser distinto.';

-- Backfill: lo registrado hasta hoy se toma como lo que decía la orden
UPDATE public.dam_autoliquidaciones
   SET total_orden_usd = COALESCE(ad_valorem_usd,0) + COALESCE(ipm_usd,0) + COALESCE(igv_usd,0) + COALESCE(intereses_usd,0)
 WHERE total_orden_usd IS NULL;

DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.importacion_pago_aplicaciones'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%doc_tipo%' LOOP
    EXECUTE format('ALTER TABLE public.importacion_pago_aplicaciones DROP CONSTRAINT %I', c);
  END LOOP;
  ALTER TABLE public.importacion_pago_aplicaciones
    ADD CONSTRAINT importacion_pago_aplicaciones_doc_tipo_check
    CHECK (doc_tipo IN ('oc_anticipo','ci_saldo','dam_tributos','dam_percepcion','ajuste_valor','ajuste_percepcion','agente','flete','seguro','otro'));
END $$;

COMMIT;

-- VERIFICACIÓN (deben salir 7 columnas)
SELECT COUNT(*) AS columnas_nuevas FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'dam_autoliquidaciones'
   AND column_name IN ('cda','percepcion_pen','liquidacion_percepcion','fecha_liq_percepcion','cda_percepcion','total_orden_usd','percepcion_orden_pen');
