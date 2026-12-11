-- ============================================================================
-- 211 · FIX: el candado multiempresa confundía cobros.lote_id con lotes.id
-- ----------------------------------------------------------------------------
-- SÍNTOMA
--   En BENJI, TODO cobro masivo fallaba con "no se pudo crear el cobro".
--   El voucher (cobros_lote) y su movimiento bancario sí se creaban, pero
--   ningún cobro se aplicaba: quedaba plata en el banco y las facturas
--   pendientes. En JHIRO funcionaba. 110 cobros masivos OK (todos JHIRO) vs
--   10 rotos (todos BENJI): S/ 79,877.74 + US$ 10,000.00.
--
-- CAUSA
--   fn_mx_linea_coherente() (SQL 87, parte 7.2) valida que, si la fila trae
--   lote_id, ese lote sea de la misma empresa que el documento padre:
--
--       SELECT empresa_id INTO v_emp_lote FROM public.lotes WHERE id = v_lote_id;
--
--   Pero en `cobros`, lote_id NO es un lote de mercadería: es el id del
--   VOUCHER en cobros_lote (SQL 83, cobro masivo). Dos columnas con el mismo
--   nombre y significados distintos. El trigger iba a buscar el lote de hilado
--   con ese número:
--     · JHIRO  → lotes.id=121 resultó ser de JHIRO  → coincidía por casualidad.
--     · BENJI  → lotes.id=122 es de JHIRO (o no existe) → EXCEPCIÓN.
--
--   Es como validar el DNI de alguien contra la guía telefónica porque ambos
--   números tienen la misma cantidad de dígitos.
--
--   Ojo: también era una bomba de tiempo para JHIRO — en cuanto un
--   cobros_lote.id coincidiera con un lote de mercadería de BENJI, fallaría.
--
-- FIX
--   La validación de lote_id solo se aplica si la columna REALMENTE tiene una
--   FK hacia `lotes`. Se resuelve una sola vez, al crear el trigger (no en
--   cada fila), y se pasa como 3er argumento. Así queda correcto también para
--   cualquier tabla que se agregue después.
--
--   No cambia ninguna otra validación: empresa de la hija vs. el padre y la
--   coherencia de ubicacion_id siguen igual de estrictas.
--
-- Idempotente. No modifica datos: solo la función y sus triggers.
-- ============================================================================

BEGIN;

-- ── 1 · Función: la validación de lote_id pasa a ser opcional ───────────────
CREATE OR REPLACE FUNCTION public.fn_mx_linea_coherente()
RETURNS trigger AS $fn$
DECLARE
  j            jsonb   := to_jsonb(NEW);
  v_padre_tab  text    := TG_ARGV[0];
  v_padre_fk   text    := TG_ARGV[1];
  -- TG_ARGV[2]: 'lotes' → lote_id es mercadería y se valida.
  --             cualquier otra cosa (o ausente) → NO se valida.
  v_valida_lote boolean := (COALESCE(TG_ARGV[2], 'lotes') = 'lotes');
  v_padre_id   bigint;
  v_emp_padre  integer;
  v_lote_id    bigint;
  v_emp_lote   integer;
  v_ubic_id    bigint;
  v_emp_ubic   integer;
BEGIN
  v_padre_id := NULLIF(j ->> v_padre_fk, '')::bigint;
  IF v_padre_id IS NULL THEN RETURN NEW; END IF;

  EXECUTE format('SELECT empresa_id FROM public.%I WHERE id = $1', v_padre_tab)
     INTO v_emp_padre USING v_padre_id;
  IF v_emp_padre IS NULL THEN RETURN NEW; END IF;

  -- La hija que TIENE su propio empresa_id (cobros, pagos_proveedores,
  -- cuotas_*) debe coincidir con el del padre. Sin esto un cobro podría
  -- quedar registrado en Benji contra una factura de Jhiro.
  IF (j ? 'empresa_id') AND NULLIF(j ->> 'empresa_id','')::integer IS DISTINCT FROM v_emp_padre THEN
    RAISE EXCEPTION
      'MULTIEMPRESA: el registro de % es de la empresa % pero el documento %.% al que se aplica es de la empresa %.',
      TG_TABLE_NAME, (j ->> 'empresa_id'), v_padre_tab, v_padre_id, v_emp_padre
      USING HINT = 'Un cobro/pago/cuota pertenece a la misma empresa que el documento que liquida.';
  END IF;

  -- Solo si lote_id apunta de verdad a `lotes` (ver 3er argumento).
  IF v_valida_lote THEN
    v_lote_id := NULLIF(j ->> 'lote_id', '')::bigint;
    IF v_lote_id IS NOT NULL THEN
      SELECT empresa_id INTO v_emp_lote FROM public.lotes WHERE id = v_lote_id;
      IF v_emp_lote IS DISTINCT FROM v_emp_padre THEN
        RAISE EXCEPTION
          'MULTIEMPRESA: una línea de % apunta al lote % (empresa %) pero el documento es de la empresa %.',
          TG_TABLE_NAME, v_lote_id, v_emp_lote, v_emp_padre
          USING HINT = 'El selector de lotes debe mostrar sólo el stock de la empresa de trabajo.';
      END IF;
    END IF;
  END IF;

  v_ubic_id := NULLIF(j ->> 'ubicacion_id', '')::bigint;
  IF v_ubic_id IS NOT NULL THEN
    SELECT a.empresa_id INTO v_emp_ubic
      FROM public.ubicaciones u JOIN public.almacenes a ON a.id = u.almacen_id
     WHERE u.id = v_ubic_id;
    IF v_emp_ubic IS DISTINCT FROM v_emp_padre THEN
      RAISE EXCEPTION
        'MULTIEMPRESA: una línea de % apunta a la zona % (empresa %) pero el documento es de la empresa %.',
        TG_TABLE_NAME, v_ubic_id, v_emp_ubic, v_emp_padre;
    END IF;
  END IF;

  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

-- ── 2 · Recrear los triggers pasando el 3er argumento correcto ──────────────
DO $$
DECLARE
  pares text[][] := ARRAY[
    ARRAY['detalle_ventas',                  'ventas',                   'venta_id'],
    ARRAY['detalle_compras',                 'compras',                  'compra_id'],
    ARRAY['detalle_packing',                 'packing',                  'packing_id'],
    ARRAY['detalle_guias_ingreso_compra',    'guias_ingreso_compra',     'guia_id'],
    ARRAY['detalle_guias_despacho_venta',    'guias_despacho_venta',     'guia_id'],
    ARRAY['detalle_guias_devolucion_compra', 'guias_devolucion_compra',  'guia_id'],
    ARRAY['cuotas_cobrar',                   'cuentas_cobrar',           'cxc_id'],
    ARRAY['cuotas_pagar',                    'cuentas_pagar',            'cxp_id'],
    ARRAY['cobros',                          'cuentas_cobrar',           'cxc_id'],
    ARRAY['pagos_proveedores',               'cuentas_pagar',            'cxp_id']
  ];
  i         int;
  v_modo    text;
  v_tiene   boolean;
BEGIN
  FOR i IN 1 .. array_length(pares, 1) LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.tables
                    WHERE table_schema='public' AND table_name = pares[i][1]) THEN
      RAISE NOTICE '  — %: no existe, se salta', pares[i][1];
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema='public' AND table_name = pares[i][1]
                      AND column_name = pares[i][3]) THEN
      RAISE NOTICE '  — %: no tiene la columna %, se salta', pares[i][1], pares[i][3];
      CONTINUE;
    END IF;

    -- ¿La columna lote_id de esta tabla apunta DE VERDAD a `lotes`?
    SELECT EXISTS (
      SELECT 1
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_name = tc.constraint_name
         AND kcu.table_schema    = tc.table_schema
        JOIN information_schema.constraint_column_usage ccu
          ON ccu.constraint_name = tc.constraint_name
         AND ccu.table_schema    = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema    = 'public'
         AND tc.table_name      = pares[i][1]
         AND kcu.column_name    = 'lote_id'
         AND ccu.table_name     = 'lotes'
    ) INTO v_tiene;

    v_modo := CASE WHEN v_tiene THEN 'lotes' ELSE 'sin_lote' END;

    EXECUTE format('DROP TRIGGER IF EXISTS trg_mx_linea_coherente ON public.%I', pares[i][1]);
    EXECUTE format(
      'CREATE TRIGGER trg_mx_linea_coherente BEFORE INSERT OR UPDATE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.fn_mx_linea_coherente(%L, %L, %L)',
      pares[i][1], pares[i][2], pares[i][3], v_modo);
    RAISE NOTICE '  ✓ candado en % (padre: %.%) · lote_id: %',
      pares[i][1], pares[i][2], pares[i][3],
      CASE WHEN v_tiene THEN 'se valida contra lotes' ELSE 'NO es mercadería, no se valida' END;
  END LOOP;
END $$;

COMMIT;

-- ── Verificación (opcional) ────────────────────────────────────────────────
-- Debe listar `cobros` con 'sin_lote' y las tablas de detalle con 'lotes':
--
--   SELECT c.relname AS tabla, t.tgargs
--     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
--    WHERE t.tgname = 'trg_mx_linea_coherente'
--    ORDER BY 1;
