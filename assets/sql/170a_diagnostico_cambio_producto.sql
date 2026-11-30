-- ============================================================================
-- 170a_diagnostico_cambio_producto.sql — SOLO LECTURA (no modifica nada)
-- Muestra TODO lo que toca el producto de una compra de importación que ya tiene guía de ingreso:
-- guías, lotes, kardex, stock por zona, ventas que ya consumieron el lote y los dos productos.
-- Pégalo en el SQL Editor y pásame el resultado completo.
-- ============================================================================
WITH p AS (SELECT 'TKCI2661893'::text AS compra_numero, '050041'::text AS sku_nuevo),
c  AS (SELECT c.* FROM public.compras c, p WHERE c.numero = p.compra_numero),
g  AS (SELECT g.* FROM public.guias_ingreso_compra g JOIN c ON c.id = g.compra_id),
dg AS (SELECT d.* FROM public.detalle_guias_ingreso_compra d JOIN g ON g.id = d.guia_id),
lt AS (SELECT l.* FROM public.lotes l WHERE l.compra_id IN (SELECT id FROM c) OR l.guia_id IN (SELECT id FROM g) OR l.id IN (SELECT lote_id FROM dg WHERE lote_id IS NOT NULL)),
kx AS (SELECT k.* FROM public.kardex k WHERE k.lote_id IN (SELECT id FROM lt)),
vt AS (SELECT d.* FROM public.detalle_ventas d WHERE d.lote_id IN (SELECT id FROM lt)),
it_old AS (SELECT i.* FROM public.items i WHERE i.id IN (SELECT item_id FROM public.detalle_compras WHERE compra_id IN (SELECT id FROM c))),
it_new AS (SELECT i.* FROM public.items i, p WHERE i.sku = p.sku_nuevo OR i.sku = '0500-' || p.sku_nuevo OR i.sku LIKE '%-' || p.sku_nuevo)
SELECT 1 AS orden, 'COMPRA' AS seccion, format('id=%s numero=%s empresa=%s carpeta=%s oc=%s estado_pago=%s', c.id, c.numero, c.empresa_id, c.carpeta_importacion_id, c.orden_compra_id, c.estado_pago) AS detalle FROM c
UNION ALL SELECT 2, 'GUIA INGRESO', format('id=%s n°=%s fecha=%s', id, numero_guia, fecha_guia) FROM g
UNION ALL SELECT 3, 'DETALLE GUIA', format('id=%s guia=%s item_id=%s cant=%s lote=%s lote_id=%s', id, guia_id, item_id, cantidad, numero_lote, lote_id) FROM dg
UNION ALL SELECT 4, 'LOTE', format('id=%s item_id=%s lote=%s cantidad=%s costo_real=%s guia=%s stock_en_zonas=%s', l.id, l.item_id, l.numero_lote, l.cantidad, l.costo_real, l.guia_id, (SELECT coalesce(sum(cantidad),0) FROM public.stock_ubicaciones s WHERE s.lote_id = l.id)) FROM lt l
UNION ALL SELECT 5, 'KARDEX', format('lote_id=%s item_id=%s tipo=%s movimientos=%s entradas=%s salidas=%s con_venta=%s', lote_id, item_id, tipo_movimiento, count(*), sum(cantidad_entrada), sum(cantidad_salida), count(venta_id)) FROM kx GROUP BY lote_id, item_id, tipo_movimiento
UNION ALL SELECT 6, 'VENTAS CON ESE LOTE', format('detalle_venta=%s venta=%s item_id=%s lote_id=%s cant=%s', id, venta_id, item_id, lote_id, cantidad) FROM vt
UNION ALL SELECT 7, 'PRODUCTO ACTUAL', format('id=%s sku=%s nombre=%s stock_actual=%s costo_prom=%s', id, sku, nombre, stock_actual, costo_promedio) FROM it_old
UNION ALL SELECT 8, 'PRODUCTO NUEVO', format('id=%s sku=%s nombre=%s tipo=%s stock_actual=%s costo_prom=%s unidad=%s', id, sku, nombre, tipo_item, stock_actual, costo_promedio, unidad_medida) FROM it_new
UNION ALL SELECT 9, 'CHOQUE DE LOTE (mismo N° ya existe en el producto nuevo)', format('lote_id=%s item_id=%s numero_lote=%s compra=%s', l2.id, l2.item_id, l2.numero_lote, l2.compra_id) FROM public.lotes l2 WHERE l2.item_id IN (SELECT id FROM it_new) AND l2.numero_lote IN (SELECT numero_lote FROM lt)
ORDER BY 1, 3;
