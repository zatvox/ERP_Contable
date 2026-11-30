-- ============================================================================
-- 186 · Despacho vs Notas de Crédito (2026-11-28)
-- ----------------------------------------------------------------------------
-- Factura con NC TOTAL (01/02/06) y SIN guía vigente: qué se decidió.
--   'no_despachado'  → no salió mercadería: no requiere guía (también si es NULL)
--   'guia_revertida' → salió con guía real y volvió: guía registrada como 'revertida'
--   'pendiente'      → se ignora la NC para el despacho: sigue pendiente de guía
-- ventas.estado_despacho admite además 'anulada_nc' (lo calcula la app).
-- ============================================================================
ALTER TABLE public.ventas ADD COLUMN IF NOT EXISTS nc_despacho_decision text;

-- Nuevo estado de despacho 'anulada_nc' (la NC dejó sin nada por despachar). El CHECK del SQL 32 solo admitía 3.
ALTER TABLE public.ventas DROP CONSTRAINT IF EXISTS ventas_estado_despacho_check;
ALTER TABLE public.ventas ADD CONSTRAINT ventas_estado_despacho_check
  CHECK (estado_despacho IN ('pendiente', 'parcial', 'despachado', 'anulada_nc'));

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ventas_nc_despacho_decision_chk') THEN
    ALTER TABLE public.ventas ADD CONSTRAINT ventas_nc_despacho_decision_chk
      CHECK (nc_despacho_decision IS NULL OR nc_despacho_decision IN ('no_despachado', 'guia_revertida', 'pendiente'));
  END IF;
END $$;

-- Guías: estado 'revertida' (NC con devolución). El CHECK del SQL 34 solo admitía emitida/anulada,
-- por eso notas.js nunca pudo marcarlas y quedaban 'emitida' aunque el stock ya hubiera vuelto.
ALTER TABLE public.guias_despacho_venta DROP CONSTRAINT IF EXISTS guias_despacho_venta_estado_check;
ALTER TABLE public.guias_despacho_venta ADD CONSTRAINT guias_despacho_venta_estado_check
  CHECK (estado IN ('emitida', 'anulada', 'revertida'));

-- Regularización (2026-11-28): NC totales emitidas 7-20 días después de la factura, con guía real
-- y stock ya reingresado por la NC → la guía queda 'revertida' (solo estado, no mueve stock).
-- v2 multi-tenant (SQL 165): en el SQL Editor no hay sesión y la auditoría (fn_erp_audit →
-- mx_tenant_default) exige el tenant. Se fija app.tenant_id con el tenant de la EMPRESA dueña
-- de esas facturas (empresa_config.tenant_id), solo para esta transacción.
DO $$
DECLARE
  v_ventas text[] := ARRAY['FFFI-00000487', 'FFFI-00000502', 'FFFI-00000556', 'FFFI-00000574', 'FFFI-00000300'];
  v_tenant text;
  n_g int; n_v int;
BEGIN
  SELECT min(ec.tenant_id)::text INTO v_tenant
    FROM public.ventas v JOIN public.empresa_config ec ON ec.id = v.empresa_id
   WHERE v.numero = ANY(v_ventas)
  HAVING count(DISTINCT ec.tenant_id) = 1;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'No se pudo determinar un único tenant para las facturas: no se cambia nada'; END IF;
  PERFORM set_config('app.tenant_id', v_tenant, true);   -- solo esta transacción

  UPDATE public.guias_despacho_venta g SET estado = 'revertida', fecha_anulacion = x.f,
         motivo_anulacion = 'Revertida por NC ' || x.nc || ' (NC total con reingreso de stock; regularización 2026-11-28)'
  FROM (VALUES (279, 'FNC1-00000026', DATE '2026-09-30'), (287, 'FNC1-00000027', DATE '2026-10-20'), (288, 'FNC1-00000027', DATE '2026-10-20'),
               (418, 'FNC1-00000028', DATE '2026-11-10'), (419, 'FNC1-00000028', DATE '2026-11-10'), (514, 'FNC1-00000029', DATE '2026-11-26')) AS x(id, nc, f)
  WHERE g.id = x.id AND g.estado = 'emitida';
  GET DIAGNOSTICS n_g = ROW_COUNT;

  -- Sus facturas ya no tienen nada afuera → 'anulada_nc'
  -- (FFFI-00000300: NC FNC1-00000020 sin guía; luego registrar T001-511 desde ⋮ «Despacho con NC total…»)
  UPDATE public.ventas SET estado_despacho = 'anulada_nc'
   WHERE numero = ANY(v_ventas) AND estado_despacho IS DISTINCT FROM 'anulada_nc';
  GET DIAGNOSTICS n_v = ROW_COUNT;

  RAISE NOTICE 'Tenant %: % guía(s) → revertida, % factura(s) → anulada_nc', v_tenant, n_g, n_v;
END $$;

COMMENT ON COLUMN public.ventas.nc_despacho_decision IS
  'NC total sin guía: no_despachado | guia_revertida | pendiente (NULL = no_despachado). App: ventas/despacho-nc.js';

-- Verificación: facturas con NC total y cómo quedan
SELECT f.numero, f.estado_despacho, f.nc_despacho_decision, n.numero AS nc, n.motivo_nota_codigo
FROM public.ventas f
JOIN public.ventas n ON n.venta_referencia_id = f.id AND n.tipo_comprobante = '07'
WHERE n.motivo_nota_codigo IN ('01', '02', '06')
ORDER BY f.numero;
