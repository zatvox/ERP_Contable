-- ============================================================================
-- 217 · Permitir adjuntos en ventas
-- ----------------------------------------------------------------------------
-- "Dar de baja correlativo" (Ventas) deja opcionalmente la foto del formato
-- dañado como evidencia, igual que ya lo hace Packing. La tabla adjuntos tenía
-- un CHECK cerrado que no incluía 'venta'.
-- Solo amplía la lista; no toca datos.
-- ============================================================================

BEGIN;

-- La lista NO se escribe a mano: se arma con las entidades que la tabla ya
-- usa + las conocidas + 'venta'. Escribirla a mano hacía fallar el ALTER por
-- una entidad agregada después del SQL 94 y no contemplada aquí.
DO $$
DECLARE v_lista text;
BEGIN
  SELECT string_agg(quote_literal(e), ', ' ORDER BY e) INTO v_lista
    FROM (
      SELECT unnest(ARRAY['cobro','pago','letra','compra','packing','venta',
                          'carpeta_importacion','documento_importacion','costo_importacion',
                          'comercial_invoice','bill_of_lading','contenedor','dam',
                          'autoliquidacion','guia_remision','importacion_pago']) AS e
      UNION
      SELECT DISTINCT entidad FROM public.adjuntos WHERE entidad IS NOT NULL
    ) t;

  ALTER TABLE public.adjuntos DROP CONSTRAINT IF EXISTS adjuntos_entidad_check;
  EXECUTE format(
    'ALTER TABLE public.adjuntos ADD CONSTRAINT adjuntos_entidad_check CHECK (entidad IN (%s))',
    v_lista);
  RAISE NOTICE 'adjuntos.entidad admite: %', v_lista;
END $$;

COMMIT;

-- Verificación:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'adjuntos_entidad_check';
