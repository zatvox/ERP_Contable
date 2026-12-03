-- ============================================================================
-- 192_notas_letras_vinculo.sql  (2026-12-03)
-- NOTAS DE DÉBITO / CRÉDITO ↔ LETRAS: que la misma deuda NUNCA se cobre dos veces.
--
-- PROBLEMA (caso Cotton Lu, FFFI-376):
--   • 16/10 se emitió la ND FNDI-17 (interés USD 472) → sumó 472 a la CxC #249.
--   • 05/11 se refinanciaron sus letras sumando 472 de interés a las letras nuevas.
--   → el cliente debía los 472 en la CxC Y en las letras (duplicado). Nadie avisó.
--
-- REGLA NUEVA (concepto):
--   La ND es el SUSTENTO TRIBUTARIO del interés (registro de ventas + IGV).
--   La DEUDA de ese interés vive en las LETRAS. Al vincularlas, el importe de la ND
--   se marca como CANJEADO en letras en la CxC de su factura (monto_canjeado += ND)
--   → la CxC no vuelve a pedir ese dinero. Igual que una factura canjeada.
--   La NC al revés: si la factura ya está en letras, la NC se APLICA a las letras
--   (abono 'nota_credito' que baja su saldo) y la CxC devuelve ese tramo del canje
--   (monto_canjeado −= aplicado). Así no queda "saldo a favor" + letras completas.
--
-- QUÉ AGREGA (no borra nada):
--   1) letras_refinanciacion: interes_base, interes_igv, nd_requerida,
--      nd_venta_id (FK ventas), nd_monto_canjeado (lo sumado a monto_canjeado, para
--      deshacer exacto), nd_vinculada_at.
--   2) letras_abonos: tipo_abono 'nota_credito' + nota_venta_id (FK ventas).
--   3) RPC avisos_notas_letras(p_empresas) para la campanita 🔔:
--        refin_sin_nd    → interés de refinanciación con IGV todavía sin ND
--        nd_fuera_letras → ND sobre factura canjeada, sin vincular y con saldo aparte
--        nc_saldo_favor  → NC que dejó la CxC en negativo mientras hay letras
--   4) Marca nd_requerida = true en refinanciaciones EMITIDAS con interés > 0 ya
--      existentes (así aparecen en la campanita si no tienen ND). Si alguna no la
--      necesita: en el detalle de la letra → «No requiere ND».
--
-- CONTABILIDAD (la genera la sesión contable; hoy ASIENTOS_COBRANZAS = false):
--   ND (al registrarla en ventas):  D 1212 / H 40111 IGV / H 772110 interés
--   Refinanciación con ND:          D 12131 letras nuevas / H 12131 letras origen
--                                   / H 1212 (el tramo de la ND pasa a letra)
--   NC aplicada a letras:           D 1212 / H 12131 (el crédito baja la letra)
-- Corre todo el archivo. Verificación al final.
-- ============================================================================

-- 1) Refinanciación ↔ ND ------------------------------------------------------
ALTER TABLE public.letras_refinanciacion
  ADD COLUMN IF NOT EXISTS interes_base      numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS interes_igv       numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nd_requerida      boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS nd_venta_id       bigint REFERENCES public.ventas(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS nd_monto_canjeado numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nd_vinculada_at   timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS uq_letras_refin_nd ON public.letras_refinanciacion(nd_venta_id) WHERE nd_venta_id IS NOT NULL;
COMMENT ON COLUMN public.letras_refinanciacion.nd_requerida IS 'Interés con IGV: debe sustentarse con una Nota de Débito (SQL 192).';
COMMENT ON COLUMN public.letras_refinanciacion.nd_venta_id IS 'ND (ventas tipo 08) que sustenta el interés. Su importe queda canjeado en la CxC de su factura.';
COMMENT ON COLUMN public.letras_refinanciacion.nd_monto_canjeado IS 'Lo sumado a cuentas_cobrar.monto_canjeado al vincular la ND (se resta al desvincular).';

-- 2) NC aplicada a letras -------------------------------------------------------
ALTER TABLE public.letras_abonos DROP CONSTRAINT IF EXISTS letras_abonos_tipo_abono_check;
ALTER TABLE public.letras_abonos ADD CONSTRAINT letras_abonos_tipo_abono_check
  CHECK (tipo_abono IN ('total','parcial','renovacion','unificacion','nota_credito'));
ALTER TABLE public.letras_abonos
  ADD COLUMN IF NOT EXISTS nota_venta_id bigint REFERENCES public.ventas(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_letras_abonos_nota ON public.letras_abonos(nota_venta_id) WHERE nota_venta_id IS NOT NULL;
COMMENT ON COLUMN public.letras_abonos.nota_venta_id IS 'NC (ventas tipo 07) aplicada a esta letra (tipo_abono nota_credito). SQL 192.';

-- 3) Avisos para la campanita ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.avisos_notas_letras(p_empresas integer[])
RETURNS TABLE (tipo text, ref_id bigint, empresa_id integer, cliente text, documento text,
               moneda text, monto numeric, fecha date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_es_staff_crm() THEN RETURN; END IF;
  RETURN QUERY
  -- a) Interés de refinanciación con IGV sin Nota de Débito
  SELECT 'refin_sin_nd'::text, r.id, r.empresa_id::integer, ct.nombre::text,
         ('Refinanciación #' || r.id)::text, r.moneda::text, r.interes_refin, r.fecha
    FROM public.letras_refinanciacion r
    LEFT JOIN public.contacts ct ON ct.id = r.contact_id
   WHERE r.tipo = 'emitida' AND r.nd_requerida AND r.nd_venta_id IS NULL
     AND r.interes_refin > 0 AND r.empresa_id = ANY (p_empresas)
  UNION ALL
  -- b) ND sobre factura canjeada en letras, sin vincular y con saldo aparte en la CxC
  SELECT 'nd_fuera_letras', nd.id, nd.empresa_id::integer, ct.nombre::text,
         (nd.numero || ' → ' || coalesce(o.numero, ''))::text, nd.moneda::text, nd.total, nd.fecha_emision
    FROM public.ventas nd
    JOIN public.ventas o ON o.id = nd.venta_referencia_id
    JOIN public.cuentas_cobrar c ON c.venta_id = o.id AND coalesce(c.estado, '') <> 'anulado'
    LEFT JOIN public.contacts ct ON ct.id = nd.contact_id
   WHERE nd.tipo_comprobante = '08' AND nd.empresa_id = ANY (p_empresas)
     AND coalesce(nd.estado, '') <> 'anulada' AND coalesce(nd.comprobante_anulado, false) = false
     AND coalesce(nd.estado_comprobante::text, '') <> '0'
     AND coalesce(c.monto_canjeado, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM public.letras_refinanciacion r WHERE r.nd_venta_id = nd.id)
     AND (coalesce(c.monto_total,0) + coalesce(c.monto_notas_debito,0) - coalesce(c.monto_notas_credito,0)
          - coalesce(c.monto_cobrado,0) - coalesce(c.monto_retenido,0) - coalesce(c.monto_canjeado,0)
          - coalesce(c.monto_anticipo_aplicado,0)) > 0.01
  UNION ALL
  -- c) NC que dejó la CxC en negativo (saldo a favor) mientras la factura está en letras
  SELECT 'nc_saldo_favor', c.id, c.empresa_id::integer, ct.nombre::text,
         (c.serie || '-' || c.numero_comprobante)::text, c.moneda::text,
         -(coalesce(c.monto_total,0) + coalesce(c.monto_notas_debito,0) - coalesce(c.monto_notas_credito,0)
          - coalesce(c.monto_cobrado,0) - coalesce(c.monto_retenido,0) - coalesce(c.monto_canjeado,0)
          - coalesce(c.monto_anticipo_aplicado,0)), c.fecha_emision
    FROM public.cuentas_cobrar c
    LEFT JOIN public.contacts ct ON ct.id = c.contact_id
   WHERE c.empresa_id = ANY (p_empresas) AND coalesce(c.estado, '') <> 'anulado'
     AND coalesce(c.monto_canjeado, 0) > 0 AND coalesce(c.monto_notas_credito, 0) > 0
     AND (coalesce(c.monto_total,0) + coalesce(c.monto_notas_debito,0) - coalesce(c.monto_notas_credito,0)
          - coalesce(c.monto_cobrado,0) - coalesce(c.monto_retenido,0) - coalesce(c.monto_canjeado,0)
          - coalesce(c.monto_anticipo_aplicado,0)) < -0.01
  ORDER BY 8 DESC
  LIMIT 100;
END $$;
REVOKE EXECUTE ON FUNCTION public.avisos_notas_letras(integer[]) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.avisos_notas_letras(integer[]) TO authenticated, service_role;

-- 4) Refinanciaciones emitidas con interés ya existentes → requieren ND ---------
--    (multi-tenant SQL 165: la auditoría exige el tenant de cada empresa)
DO $$
DECLARE e record;
BEGIN
  FOR e IN SELECT DISTINCT r.empresa_id, ec.tenant_id
             FROM public.letras_refinanciacion r JOIN public.empresa_config ec ON ec.id = r.empresa_id
            WHERE r.tipo = 'emitida' AND r.interes_refin > 0 AND NOT r.nd_requerida
  LOOP
    PERFORM set_config('app.tenant_id', e.tenant_id::text, true);
    UPDATE public.letras_refinanciacion
       SET nd_requerida = true,
           interes_base = round(interes_refin / 1.18, 2),
           interes_igv  = interes_refin - round(interes_refin / 1.18, 2)
     WHERE empresa_id = e.empresa_id AND tipo = 'emitida' AND interes_refin > 0 AND NOT nd_requerida;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- VERIFICACIÓN: columnas_refin = 6 · columna_abono = 1 · rpc = 1 · refin_requieren_nd = N° de refinanciaciones con interés
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='letras_refinanciacion'
     AND column_name IN ('interes_base','interes_igv','nd_requerida','nd_venta_id','nd_monto_canjeado','nd_vinculada_at')) AS columnas_refin,
  (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='letras_abonos' AND column_name='nota_venta_id') AS columna_abono,
  (SELECT count(*) FROM pg_proc WHERE proname = 'avisos_notas_letras') AS rpc,
  (SELECT count(*) FROM public.letras_refinanciacion WHERE nd_requerida) AS refin_requieren_nd,
  (SELECT string_agg('#' || id || ' ' || moneda || ' ' || interes_refin || coalesce(' ND ' || nd_venta_id, ' sin ND'), ' · ')
     FROM public.letras_refinanciacion WHERE nd_requerida) AS detalle;
