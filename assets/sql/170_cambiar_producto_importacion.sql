-- ============================================================================
-- 170_cambiar_producto_importacion.sql — Cambia el PRODUCTO de una importación ya registrada
-- (PI + CI + línea de la compra). Pagos, anticipo, CxP y BL NO se tocan (no dependen del producto:
-- las líneas del BL apuntan a la línea del CI, no al producto).
--
-- CÓMO USARLO
--   1) Edita las 3 variables de abajo.
--   2) Córrelo con v_aplicar = false  → hace todo, muestra el resumen y se revierte solo (error «SIMULACIÓN»).
--   3) Si el resumen es lo esperado, cambia v_aplicar a true y córrelo de nuevo.
--
-- GUARDA: si la compra ya tiene guía de ingreso (stock/kardex movido) se detiene: ahí el cambio exige
-- corregir kardex/lotes/stock y no debe hacerse con un UPDATE suelto.
-- La partida arancelaria NO se modifica.
-- ============================================================================
DO $$
DECLARE
  v_compra_numero text    := 'TKCI2661893';   -- N° de la compra / CI (como se ve en Compras)
  v_sku_nuevo     text    := '050041';        -- SKU nuevo (acepta '050041' o '0500-050041')
  v_aplicar       boolean := false;           -- false = simulación (revierte) · true = guarda

  v_compra   record;
  v_ci_ids   bigint[];
  v_old      record;
  v_new      record;
  n_items    int;
  n_dc int; n_ci int; n_oc int; n_lotes int; n_guias int;
BEGIN
  -- 1) Compra (debe ser exactamente una)
  SELECT count(*) INTO n_items FROM public.compras WHERE numero = v_compra_numero;
  IF n_items <> 1 THEN RAISE EXCEPTION 'Se esperaba 1 compra con numero=% y hay %', v_compra_numero, n_items; END IF;
  SELECT * INTO v_compra FROM public.compras WHERE numero = v_compra_numero;

  -- 1b) Multi-tenant (SQL 163-165): en el SQL Editor no hay sesión de usuario y los triggers de auditoría
  --     insertan en audit_logs, cuyo tenant_id sale de mx_tenant_default(). Se fija el tenant de la empresa
  --     de la compra, solo para esta transacción.
  PERFORM set_config('app.tenant_id', (SELECT tenant_id::text FROM public.empresa_config WHERE id = v_compra.empresa_id), true);

  -- 2) Guarda: sin guía de ingreso
  SELECT count(*) INTO n_guias FROM public.guias_ingreso_compra WHERE compra_id = v_compra.id;
  IF n_guias > 0 THEN RAISE EXCEPTION 'La compra % ya tiene % guía(s) de ingreso: el stock/kardex ya se movió. No cambiar por SQL suelto.', v_compra_numero, n_guias; END IF;

  -- 3) Producto actual (de la línea de la compra; debe ser uno solo) y producto nuevo (SKU único)
  SELECT count(DISTINCT item_id) INTO n_items FROM public.detalle_compras WHERE compra_id = v_compra.id;
  IF n_items <> 1 THEN RAISE EXCEPTION 'La compra tiene % productos distintos; este script cambia uno solo. Revisar a mano.', n_items; END IF;
  SELECT i.* INTO v_old FROM public.items i WHERE i.id = (SELECT item_id FROM public.detalle_compras WHERE compra_id = v_compra.id LIMIT 1);

  SELECT count(*) INTO n_items FROM public.items WHERE sku = v_sku_nuevo OR sku = '0500-' || v_sku_nuevo OR sku LIKE '%-' || v_sku_nuevo;
  IF n_items <> 1 THEN RAISE EXCEPTION 'El SKU % debe coincidir con exactamente 1 producto y coincide con %', v_sku_nuevo, n_items; END IF;
  SELECT * INTO v_new FROM public.items WHERE sku = v_sku_nuevo OR sku = '0500-' || v_sku_nuevo OR sku LIKE '%-' || v_sku_nuevo;
  IF v_new.id = v_old.id THEN RAISE EXCEPTION 'El producto nuevo es el mismo que el actual (%).', v_old.sku; END IF;
  IF v_new.tipo_item <> 'mercaderia' THEN RAISE EXCEPTION 'El producto nuevo (%) no es de tipo mercadería.', v_new.sku; END IF;

  -- 4) CI(s) de esta compra (mismo N° y/o misma carpeta+PI)
  SELECT coalesce(array_agg(id), '{}') INTO v_ci_ids
    FROM public.comercial_invoices
   WHERE invoice_number ILIKE '%' || v_compra_numero || '%';
  IF cardinality(v_ci_ids) = 0 THEN RAISE EXCEPTION 'No encontré el CI con N° %', v_compra_numero; END IF;

  -- 5) Cambios
  -- 5.1 Compra: línea(s) → item + descripción (conserva el formato de texto que tuviera)
  UPDATE public.detalle_compras d SET
         item_id = v_new.id,
         descripcion = CASE WHEN position(v_old.nombre in d.descripcion) > 0 OR (v_old.sku IS NOT NULL AND position(v_old.sku in d.descripcion) > 0)
                            THEN replace(replace(d.descripcion, coalesce(v_old.sku, '§'), coalesce(v_new.sku, '')), v_old.nombre, v_new.nombre)
                            ELSE v_new.nombre END,
         updated_at = now()
   WHERE d.compra_id = v_compra.id AND d.item_id = v_old.id;
  GET DIAGNOSTICS n_dc = ROW_COUNT;

  -- 5.2 CI: líneas del producto viejo → producto nuevo
  UPDATE public.detalle_comercial_invoice SET product_id = v_new.id, updated_at = now()
   WHERE comercial_invoice_id = ANY (v_ci_ids) AND product_id = v_old.id;
  GET DIAGNOSTICS n_ci = ROW_COUNT;

  -- 5.3 PI (orden de compra enlazada): solo las líneas del producto viejo (otros CI de la misma PI pueden ser de otros productos)
  n_oc := 0;
  IF v_compra.orden_compra_id IS NOT NULL THEN
    UPDATE public.detalle_orden_compra d SET
           item_id = v_new.id,
           descripcion = CASE WHEN d.descripcion IS NULL THEN v_new.nombre
                              WHEN position(v_old.nombre in d.descripcion) > 0 OR (v_old.sku IS NOT NULL AND position(v_old.sku in d.descripcion) > 0)
                              THEN replace(replace(d.descripcion, coalesce(v_old.sku, '§'), coalesce(v_new.sku, '')), v_old.nombre, v_new.nombre)
                              ELSE v_new.nombre END,
           updated_at = now()
     WHERE d.orden_compra_id = v_compra.orden_compra_id AND d.item_id = v_old.id;
    GET DIAGNOSTICS n_oc = ROW_COUNT;
  END IF;

  -- 5.4 Lotes ya vinculados a las líneas del CI (por número de lote) y aún del producto viejo (sin guía → sin kardex)
  UPDATE public.lotes l SET item_id = v_new.id
   WHERE l.item_id = v_old.id
     AND l.numero_lote IN (SELECT lote FROM public.detalle_comercial_invoice WHERE comercial_invoice_id = ANY (v_ci_ids) AND lote IS NOT NULL AND lote <> '');
  GET DIAGNOSTICS n_lotes = ROW_COUNT;

  -- 6) Resumen
  RAISE NOTICE 'Compra % (id %) · % → %  |  líneas compra: %, líneas CI: %, líneas PI: %, lotes: %',
    v_compra_numero, v_compra.id, coalesce(v_old.sku, v_old.nombre), coalesce(v_new.sku, v_new.nombre), n_dc, n_ci, n_oc, n_lotes;

  IF NOT v_aplicar THEN
    RAISE EXCEPTION 'SIMULACIÓN OK (nada se guardó): % → % | compra:% CI:% PI:% lotes:%. Cambia v_aplicar a true para guardar.',
      coalesce(v_old.sku, v_old.nombre), coalesce(v_new.sku, v_new.nombre), n_dc, n_ci, n_oc, n_lotes;
  END IF;
END $$;
