-- ============================================================================
-- 238_validar_movimientos_kardex.sql — Reglas de sentido común en la BD (2026-12-29)
--                                       [Nº PROVISIONAL: revisar assets/sql antes de correr]
-- ----------------------------------------------------------------------------
-- POR QUÉ
-- El 29/12 Luis encontró en el Kardex la guía GN01-00000089 mandando 36 kg de
-- SJL2/Zona B a SJL2/Zona B: la mercadería salía y entraba en el mismo sitio.
-- Un solo caso en 1,621 movimientos, pero nada lo impedía.
--
-- Las mismas reglas están en assets/js/shared/validar-movimiento.js, que es
-- quien da el mensaje claro en pantalla. Este trigger es la última línea: vale
-- para cualquier camino — un import, un script, la app móvil o una pantalla
-- que alguien escriba el año que viene.
-- Si cambias una regla aquí, cámbiala también en ese archivo.
--
-- ⚠️ NO TOCA LO YA GRABADO
-- El trigger es BEFORE INSERT OR UPDATE: solo revisa lo que entra de ahora en
-- adelante. El movimiento 2152 (el caso de Zona B a Zona B) se queda como
-- está — decisión de Luis: pendiente de revisar más adelante, porque
-- corregirlo implica tocar una guía ya emitida y su neto es cero.
--
-- El bloque 0 mide, ANTES de crear nada, cuántas filas existentes violarían
-- cada regla. Si alguna da un número alto, conviene revisarla antes de
-- activar el trigger: podría ser que la regla esté mal planteada y no los
-- datos.
-- ============================================================================

SELECT set_config('app.tenant_id', '1', false) AS tenant_fijado;


-- ============================================================================
-- BLOQUE 0 — ¿Cuántas filas ACTUALES romperían cada regla? (no modifica nada)
-- Medido el 29/12 desde el navegador: 1 origen=destino, 3 salidas anteriores
-- a la entrada de su lote, y 0 en todo lo demás.
-- ============================================================================
WITH zonas AS (
  SELECT u.id, a.es_virtual
    FROM public.ubicaciones u
    JOIN public.almacenes a ON a.id = u.almacen_id
),
primera_ent AS (
  SELECT lote_id, MIN(fecha) AS fecha
    FROM public.kardex
   WHERE cantidad_entrada > 0 AND lote_id IS NOT NULL
   GROUP BY lote_id
)
SELECT 'origen = destino'                       AS regla, COUNT(*) AS filas FROM public.kardex
 WHERE ubicacion_origen_id IS NOT NULL AND ubicacion_destino_id IS NOT NULL
   AND ubicacion_origen_id = ubicacion_destino_id
UNION ALL
SELECT 'sin cantidad', COUNT(*) FROM public.kardex
 WHERE COALESCE(cantidad_entrada,0) <= 0 AND COALESCE(cantidad_salida,0) <= 0
UNION ALL
SELECT 'cantidad negativa', COUNT(*) FROM public.kardex
 WHERE COALESCE(cantidad_entrada,0) < 0 OR COALESCE(cantidad_salida,0) < 0
UNION ALL
SELECT 'salida desde zona virtual', COUNT(*) FROM public.kardex k
  JOIN zonas z ON z.id = k.ubicacion_origen_id
 WHERE k.tipo_movimiento = 'salida' AND z.es_virtual
UNION ALL
SELECT 'entrada hacia zona virtual', COUNT(*) FROM public.kardex k
  JOIN zonas z ON z.id = k.ubicacion_destino_id
 WHERE k.tipo_movimiento = 'entrada' AND z.es_virtual
UNION ALL
SELECT 'salida anterior a la entrada del lote', COUNT(*)
  FROM public.kardex k JOIN primera_ent p ON p.lote_id = k.lote_id
 WHERE k.cantidad_salida > 0 AND k.fecha < p.fecha;


-- ============================================================================
-- BLOQUE 1 — EL TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_validar_movimiento_kardex()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  v_virtual_origen  boolean;
  v_virtual_destino boolean;
  v_primera_ent     date;
  v_zona            text;
BEGIN
  -- ── UPDATE: solo se valida lo que CAMBIA ────────────────────────────────
  -- Hay 4 filas historicas que violan alguna regla (el kardex 2152 de Zona B
  -- a Zona B, y 3 salidas anteriores a la entrada de su lote). Luis decidio
  -- dejarlas como estan. Sin esta salida anticipada, cualquier UPDATE sobre
  -- ellas fallaria para siempre: el recosteo de un lote, por ejemplo, toca
  -- costo_unitario y volveria a disparar las reglas sobre datos que ya
  -- estaban mal antes de que el trigger existiera.
  -- Asi, un UPDATE que no toca zonas, cantidades ni fecha pasa sin revisar;
  -- uno que SI las toca se valida entero, porque ahi si se esta reescribiendo
  -- el movimiento.
  IF TG_OP = 'UPDATE'
     AND NEW.ubicacion_origen_id  IS NOT DISTINCT FROM OLD.ubicacion_origen_id
     AND NEW.ubicacion_destino_id IS NOT DISTINCT FROM OLD.ubicacion_destino_id
     AND NEW.cantidad_entrada     IS NOT DISTINCT FROM OLD.cantidad_entrada
     AND NEW.cantidad_salida      IS NOT DISTINCT FROM OLD.cantidad_salida
     AND NEW.fecha                IS NOT DISTINCT FROM OLD.fecha
     AND NEW.tipo_movimiento      IS NOT DISTINCT FROM OLD.tipo_movimiento
     AND NEW.lote_id              IS NOT DISTINCT FROM OLD.lote_id THEN
    RETURN NEW;
  END IF;

  -- 1) Origen y destino iguales: o no se movió, o el destino está mal.
  IF NEW.ubicacion_origen_id IS NOT NULL
     AND NEW.ubicacion_destino_id IS NOT NULL
     AND NEW.ubicacion_origen_id = NEW.ubicacion_destino_id THEN
    SELECT a.nombre || '/' || u.nombre INTO v_zona
      FROM public.ubicaciones u JOIN public.almacenes a ON a.id = u.almacen_id
     WHERE u.id = NEW.ubicacion_origen_id;
    RAISE EXCEPTION 'MOVIMIENTO INVALIDO: el origen y el destino son la misma zona (%). Elige una zona de destino distinta.',
      COALESCE(v_zona, NEW.ubicacion_origen_id::text);
  END IF;

  -- 2) Sin cantidad.
  IF COALESCE(NEW.cantidad_entrada, 0) <= 0 AND COALESCE(NEW.cantidad_salida, 0) <= 0 THEN
    RAISE EXCEPTION 'MOVIMIENTO INVALIDO: no tiene cantidad de entrada ni de salida.';
  END IF;

  -- 3) Cantidades negativas. Una devolución es una ENTRADA, no una salida
  --    con signo menos: permitirlo rompería todos los saldos del kardex.
  IF COALESCE(NEW.cantidad_entrada, 0) < 0 OR COALESCE(NEW.cantidad_salida, 0) < 0 THEN
    RAISE EXCEPTION 'MOVIMIENTO INVALIDO: hay una cantidad en negativo (entrada %, salida %). Para devolver mercaderia registra una ENTRADA.',
      NEW.cantidad_entrada, NEW.cantidad_salida;
  END IF;

  -- 4) Zonas virtuales al revés. Partners/Vendors y Partners/Customers son el
  --    "afuera": una compra entra DESDE Vendors, una venta sale HACIA
  --    Customers. Al contrario no tiene sentido físico.
  IF NEW.tipo_movimiento = 'salida' AND NEW.ubicacion_origen_id IS NOT NULL THEN
    SELECT a.es_virtual INTO v_virtual_origen
      FROM public.ubicaciones u JOIN public.almacenes a ON a.id = u.almacen_id
     WHERE u.id = NEW.ubicacion_origen_id;
    IF COALESCE(v_virtual_origen, false) THEN
      RAISE EXCEPTION 'MOVIMIENTO INVALIDO: una salida no puede salir de una zona externa. La mercaderia debe salir de la zona fisica donde esta guardada.';
    END IF;
  END IF;

  IF NEW.tipo_movimiento = 'entrada' AND NEW.ubicacion_destino_id IS NOT NULL THEN
    SELECT a.es_virtual INTO v_virtual_destino
      FROM public.ubicaciones u JOIN public.almacenes a ON a.id = u.almacen_id
     WHERE u.id = NEW.ubicacion_destino_id;
    IF COALESCE(v_virtual_destino, false) THEN
      RAISE EXCEPTION 'MOVIMIENTO INVALIDO: una entrada no puede llegar a una zona externa. Elige la zona fisica donde vas a guardar la mercaderia.';
    END IF;
  END IF;

  -- 5) Salida fechada antes de que el lote existiera.
  --    Decisión de Luis (29/12): bloqueo. Si la mercadería sí llegó antes, lo
  --    que está mal es la fecha de la ENTRADA, y ahí hay que corregir.
  --    La propia fila que se está insertando se excluye del cálculo (NEW.id)
  --    para que al reinsertar una entrada no se compare contra sí misma.
  IF COALESCE(NEW.cantidad_salida, 0) > 0 AND NEW.lote_id IS NOT NULL THEN
    SELECT MIN(fecha) INTO v_primera_ent
      FROM public.kardex
     WHERE lote_id = NEW.lote_id AND cantidad_entrada > 0
       AND (TG_OP = 'INSERT' OR id IS DISTINCT FROM NEW.id);
    IF v_primera_ent IS NOT NULL AND NEW.fecha < v_primera_ent THEN
      RAISE EXCEPTION 'MOVIMIENTO INVALIDO: estas despachando con fecha % un lote que recien entro al almacen el %. Corrige la fecha de entrada del lote, o la de esta guia.',
        TO_CHAR(NEW.fecha, 'DD/MM/YYYY'), TO_CHAR(v_primera_ent, 'DD/MM/YYYY');
    END IF;
  END IF;

  RETURN NEW;
END $fn$;

-- El orden importa: este trigger debe correr DESPUES de
-- `lotes_cantidad_desde_kardex` y de `trg_mx_lote_coherente`? No — esos son
-- sobre `lotes`, no sobre `kardex`, asi que no hay conflicto. Sobre `kardex`
-- el unico BEFORE es este.
DROP TRIGGER IF EXISTS trg_validar_movimiento_kardex ON public.kardex;
CREATE TRIGGER trg_validar_movimiento_kardex
  BEFORE INSERT OR UPDATE ON public.kardex
  FOR EACH ROW EXECUTE FUNCTION public.fn_validar_movimiento_kardex();

COMMENT ON FUNCTION public.fn_validar_movimiento_kardex() IS
  'Reglas de sentido comun para todo movimiento de stock (SQL 238, 2026-12-29). Espejo de assets/js/shared/validar-movimiento.js.';


-- ============================================================================
-- BLOQUE 2 — VERIFICACIÓN: el trigger debe RECHAZAR esto.
-- Corre este bloque entero; tiene que cortar con «MOVIMIENTO INVALIDO». Como
-- va dentro de una transacción que se revierte sola, no deja ningún registro
-- de prueba en la base.
-- ============================================================================
-- BEGIN;
--   INSERT INTO public.kardex (item_id, lote_id, fecha, tipo_movimiento, concepto,
--                              ubicacion_origen_id, ubicacion_destino_id,
--                              cantidad_entrada, cantidad_salida, costo_unitario)
--   SELECT k.item_id, k.lote_id, CURRENT_DATE, 'traslado_interno', 'PRUEBA trigger 238',
--          k.ubicacion_destino_id, k.ubicacion_destino_id, 1, 1, 1
--     FROM public.kardex k WHERE k.ubicacion_destino_id IS NOT NULL LIMIT 1;
-- ROLLBACK;
