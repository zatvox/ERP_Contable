-- ============================================================================
-- 199 · Facturas parciales de OC nacional (2026-12-04)
-- · detalle_compras.detalle_oc_id → línea de la OC que factura (igual que
--   detalle_ventas.detalle_packing_id en PK → Factura, SQL 70).
-- · orden_compra.status admite 'parcial' (algo facturado, queda saldo).
--   'confirmado' = facturada por completo (nacional) / proforma confirmada (importación).
-- Solo estructura (DDL): no necesita fijar tenant.
-- ============================================================================
ALTER TABLE public.detalle_compras
  ADD COLUMN IF NOT EXISTS detalle_oc_id bigint REFERENCES public.detalle_orden_compra(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_detalle_compras_detalle_oc ON public.detalle_compras(detalle_oc_id);
COMMENT ON COLUMN public.detalle_compras.detalle_oc_id IS 'Línea de la OC que factura esta línea (facturas parciales de OC, compras/oc-facturacion.js)';

ALTER TABLE public.orden_compra DROP CONSTRAINT IF EXISTS orden_compra_status_check;
ALTER TABLE public.orden_compra ADD CONSTRAINT orden_compra_status_check
  CHECK (status IN ('borrador', 'parcial', 'confirmado', 'reversado', 'anulado', 'cancelado'));

-- Verificación: OC nacionales con más de una compra
SELECT o.id, o.numero, o.status, count(c.id) AS compras
FROM public.orden_compra o LEFT JOIN public.compras c ON c.orden_compra_id = o.id
WHERE NOT COALESCE(o.es_importacion, false)
GROUP BY o.id, o.numero, o.status ORDER BY o.id;
