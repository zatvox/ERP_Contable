-- ============================================================================
-- 230_unidades_lote_vs_item.sql — Unidades inconsistentes entre LOTES e ITEMS (2026-12-27 · v3)   [Nº PROVISIONAL: revisar assets/sql antes de correr]
-- ----------------------------------------------------------------------------
-- HISTORIAL DE ESTE SCRIPT
--   v1 (24/12) fallaba: hacía set_config('app.tenant_id', COALESCE(current_
--       setting('app.tenant_id', true), ''), true) — leía un valor que aún no
--       estaba puesto y terminaba fijando ''. Con 2 tenants activos,
--       mx_tenant_default() corta con «Sin tenant: ejecuta antes select
--       set_config('app.tenant_id','<id>',false);».
--   v2 (25/12) usaba una TEMP TABLE para la foto previa. El linter de Supabase
--       avisa «creates a table without enabling RLS». Una TEMP vive en el
--       esquema temporal de la sesión y ningún cliente anon la ve, pero el
--       aviso es ruido evitable: v3 no crea ninguna tabla — usa UPDATE ...
--       RETURNING dentro de un CTE, que devuelve el conteo en la misma query.
--
-- SOBRE EL AVISO DE «destructive operations»: es correcto, este script hace
-- UPDATE sobre items y lotes. Lo que cambia está acotado abajo.
-- ============================================================================
-- QUÉ CORRIGE
-- Lotes cuya `unidad_medida` no coincide con la de su producto. Lo destapó el
-- subtotal por categoría del buscador de Inventario: ALGODON se partía en
-- "5,638.37 KG + 2,408.20 UND", y esas dos cifras juntas son exactamente los
-- 8,046.57 KG que el ERP reporta como stock de ese producto.
--
-- POR QUÉ MANDA LA UNIDAD DEL ÍTEM
--   · El stock por producto ya suma `lotes.cantidad` IGNORANDO la unidad del
--     lote: el sistema entero los trata como una sola unidad.
--   · `items.unidad_medida` es NOT NULL con default 'KG' (01_schema.sql).
--   · Revisados los 50 lotes con stock del bloque 0 (25/12): hilado en kg
--     (JWHY2510-T20 son 8,300 kg, no 8,300 unidades) y tela en metros
--     (TAFETA LT-616-01..06 son rollos de 170 a 209 m). El ítem acierta en
--     todos.
--
-- MEDIDO EN EL BLOQUE 0 (25/12, tenant 1): 298 lotes, 50 con stock vivo.
--   UND vs KG 144 (36 con stock) · UND vs MTRS 93 (13) · KG vs MTRS 45 (1)
--   vacío vs KG 10 · KG vs UND 4 · vacío vs UND 1 · KG vs MTS 1
--   Por empresa: JHIRO 171 (37 con stock) · BENJI 127 (13) · RAMA sin lotes.
--   Ítems: 4 en MTS contra 8 en MTRS (la misma unidad escrita de dos formas).
--
-- ⚠️ EFECTO COLATERAL QUE HAY QUE CONOCER ANTES DE CORRER EL BLOQUE 2
-- `lotes` tiene el trigger BEFORE UPDATE `lotes_cantidad_desde_kardex`
-- (SQL 57), que en CUALQUIER update reescribe `cantidad` y
-- `cantidad_unidades` desde el kardex — no importa qué columna hayas tocado.
-- O sea: cambiar la etiqueta de unidad también re-sincroniza el stock de ese
-- lote contra el kardex. En los lotes que ya están cuadrados no pasa nada;
-- en los descuadrados el stock SE MUEVE SOLO.
-- El bloque 0-D mide exactamente cuántos se moverían y cuánto, ANTES de tocar
-- nada. Si ahí sale algo, decidir primero qué hacer con el descuadre.
-- ============================================================================


-- ============================================================================
-- BLOQUE 0 — DIAGNÓSTICO (no modifica nada)
-- Una sola consulta: el editor de Supabase solo muestra el ÚLTIMO SELECT.
-- ============================================================================
SELECT * FROM (
  SELECT 1 AS orden,
         'A. por tenant y par de unidades'                     AS bloque,
         COALESCE(e.tenant_id, 1)::text                        AS tenant,
         COALESCE(l.unidad_medida, '(vacio)')                  AS unidad_lote,
         i.unidad_medida                                       AS unidad_item,
         COUNT(*)::text                                        AS lotes,
         SUM(CASE WHEN COALESCE(l.cantidad,0) > 0.0001 THEN 1 ELSE 0 END)::text AS con_stock,
         NULL                                                  AS detalle
    FROM public.lotes l
    JOIN public.items i               ON i.id = l.item_id
    LEFT JOIN public.empresa_config e ON e.id = l.empresa_id
   WHERE COALESCE(l.unidad_medida,'') <> COALESCE(i.unidad_medida,'')
   GROUP BY 3, 4, 5

  UNION ALL
  SELECT 2, 'B. lotes CON stock a corregir',
         COALESCE(e.tenant_id, 1)::text,
         COALESCE(l.unidad_medida,'(vacio)'), i.unidad_medida,
         l.numero_lote, ROUND(l.cantidad, 2)::text, LEFT(i.nombre, 40)
    FROM public.lotes l
    JOIN public.items i               ON i.id = l.item_id
    LEFT JOIN public.empresa_config e ON e.id = l.empresa_id
   WHERE COALESCE(l.unidad_medida,'') <> COALESCE(i.unidad_medida,'')
     AND COALESCE(l.cantidad,0) > 0.0001

  UNION ALL
  SELECT 3, 'C. items en MTS (se unifican a MTRS)',
         '(catalogo compartido)', i.unidad_medida, 'MTRS',
         i.id::text, NULL, LEFT(i.nombre, 40)
    FROM public.items i
   WHERE i.unidad_medida = 'MTS'

) t
ORDER BY orden, tenant, unidad_lote, lotes;


-- ----------------------------------------------------------------------------
-- BLOQUE 0-D — ⚠️ EL IMPORTANTE, se corre SOLO (no modifica nada)
-- De los lotes que el bloque 2 va a tocar, ¿cuáles tienen la cantidad
-- descuadrada contra el kardex? `lotes` tiene el trigger BEFORE UPDATE
-- `lotes_cantidad_desde_kardex` (SQL 57) que en CUALQUIER update reescribe
-- `cantidad` desde el kardex, así que esos son los que se moverían solos
-- al cambiar la unidad.
--   0 filas  = no hay descuadre, el bloque 2 es seguro.
--   >0 filas = PARAR y decidir primero qué hacer con el descuadre.
-- Corrido el 28/12 dentro del bloque 0: devolvió 0 filas.
-- ----------------------------------------------------------------------------
SELECT COALESCE(e.tenant_id, 1)       AS tenant,
       l.empresa_id,
       l.numero_lote,
       COALESCE(l.unidad_medida,'(vacio)') AS unidad_lote,
       i.unidad_medida                 AS unidad_item,
       ROUND(l.cantidad, 2)            AS cantidad_en_lote,
       ROUND(s.kg, 2)                  AS cantidad_en_kardex,
       ROUND(l.cantidad - s.kg, 2)     AS diferencia,
       LEFT(i.nombre, 40)              AS producto
  FROM public.lotes l
  JOIN public.items i               ON i.id = l.item_id
  LEFT JOIN public.empresa_config e ON e.id = l.empresa_id
  CROSS JOIN LATERAL public.fn_lote_stock_kardex(l.id) s
 WHERE COALESCE(l.unidad_medida,'') <> COALESCE(i.unidad_medida,'')
   AND ABS(COALESCE(l.cantidad,0) - COALESCE(s.kg,0)) > 0.0001
 ORDER BY ABS(l.cantidad - s.kg) DESC;


-- ============================================================================
-- TENANT — correr ESTO antes de los bloques 1 y 2
-- En el editor de Supabase no hay sesión de usuario, así que mx_tenant_id()
-- (que sale de users.auth_id) devuelve NULL y mx_tenant_default() cae al
-- fallback `app.tenant_id`. Con 2 tenants activos y la variable sin fijar,
-- corta con «Sin tenant». Mismo patrón que los SQL 208 y 209.
-- Si alguna vez hay que corregir otro tenant, cambiar el '1' y repetir 1 y 2.
-- ============================================================================
SELECT set_config('app.tenant_id', '1', false) AS tenant_fijado;


-- ============================================================================
-- BLOQUE 1 — Unificar MTS → MTRS en los ítems
-- `items` es catálogo COMPARTIDO entre empresas: va una sola vez.
-- Se hace ANTES del bloque 2 para que los lotes de esos ítems queden
-- directamente en MTRS y no haya que tocarlos dos veces.
-- El UPDATE y su conteo van en UNA sola sentencia (CTE con RETURNING): así no
-- hace falta tabla temporal ni RAISE NOTICE para ver el resultado.
-- ============================================================================
WITH upd AS (
  UPDATE public.items
     SET unidad_medida = 'MTRS'
   WHERE unidad_medida = 'MTS'
  RETURNING id, nombre
)
SELECT 'Bloque 1 · items pasados de MTS a MTRS' AS control,
       COUNT(*)                                 AS cantidad,
       STRING_AGG(LEFT(nombre, 30), ' · ')      AS cuales
  FROM upd;


-- ============================================================================
-- BLOQUE 2 — Alinear la unidad de cada LOTE a la de su producto
-- Solo cambia `unidad_medida`. OJO con el efecto colateral del trigger que
-- está explicado arriba: revisar antes el bloque 0-D.
-- ============================================================================
WITH upd AS (
  UPDATE public.lotes l
     SET unidad_medida = i.unidad_medida
    FROM public.items i
   WHERE i.id = l.item_id
     AND COALESCE(l.unidad_medida,'') <> COALESCE(i.unidad_medida,'')
  RETURNING l.id, l.empresa_id, l.cantidad, i.unidad_medida AS unidad_nueva
)
SELECT 'Bloque 2 · lotes corregidos'                                   AS control,
       empresa_id,
       COUNT(*)                                                        AS total,
       SUM(CASE WHEN COALESCE(cantidad,0) > 0.0001 THEN 1 ELSE 0 END)  AS con_stock_vivo,
       STRING_AGG(DISTINCT unidad_nueva, ' · ')                        AS unidades_resultantes
  FROM upd
 GROUP BY empresa_id
 ORDER BY empresa_id;


-- ============================================================================
-- BLOQUE 3 — VERIFICACIÓN (debe devolver 0 filas)
-- Si devuelve algo, quedó algún lote sin alinear. Causa más probable: es de
-- otro tenant — volver al bloque «TENANT», cambiar el id y repetir 1 y 2.
-- ============================================================================
SELECT COALESCE(e.tenant_id, 1) AS tenant, l.empresa_id, l.id, l.numero_lote,
       l.unidad_medida AS unidad_lote, i.unidad_medida AS unidad_item,
       l.cantidad, LEFT(i.nombre, 40) AS producto
  FROM public.lotes l
  JOIN public.items i               ON i.id = l.item_id
  LEFT JOIN public.empresa_config e ON e.id = l.empresa_id
 WHERE COALESCE(l.unidad_medida,'') <> COALESCE(i.unidad_medida,'')
 ORDER BY 1, 2, l.cantidad DESC NULLS LAST;
