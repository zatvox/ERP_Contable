-- ============================================================================
-- 220 · La carpeta de importación recuerda su PI (backfill)
-- ----------------------------------------------------------------------------
-- PROBLEMA (carpeta 6, 2026-12-21)
--   La carpeta nació de un CI que NO tenía proforma, así que
--   `carpetas_importacion.orden_compra_id` quedó en NULL. Después se generó la
--   PI con «Generar Proforma (PI)» desde la compra: ese flujo enlazaba la
--   COMPRA (`compras.orden_compra_id`) pero NO la carpeta.
--
--   La Hoja de costeo busca la PI por `carpeta.orden_compra_id`
--   (ver modeloHojaCosteo en importaciones/hoja-costeo.js), así que seguía
--   mostrando "—" en PROFORMA (PI) aunque la PI existiera y estuviera
--   confirmada.
--
-- SOLUCIÓN
--   El flujo ya quedó corregido en `guardarOC` (ordenes-compra.js) para las PI
--   nuevas. Este script repara las carpetas que YA quedaron desenlazadas.
--
--   Se enlaza por los dos caminos que existen entre compra y carpeta:
--     a) compras.carpeta_importacion_id  → la compra declara su carpeta
--     b) carpetas_importacion.compra_origen_id → la carpeta nació de esa compra
--   Solo se tocan carpetas con orden_compra_id NULL: una carpeta que ya apunta
--   a una PI no se pisa nunca.
--
-- Idempotente y solo-escritura-mínima. Incluye diagnóstico antes y después.
-- ============================================================================

-- ── Diagnóstico ANTES (solo lectura) ───────────────────────────────────────
SELECT 'ANTES' AS momento, c.id AS carpeta, c.numero_carpeta, c.orden_compra_id,
       co.id AS compra, co.orden_compra_id AS pi_de_la_compra
  FROM public.carpetas_importacion c
  LEFT JOIN public.compras co
         ON (co.carpeta_importacion_id = c.id OR co.id = c.compra_origen_id)
        AND co.orden_compra_id IS NOT NULL
 WHERE c.orden_compra_id IS NULL
 ORDER BY c.id;

BEGIN;

-- ── a) por compras.carpeta_importacion_id ──────────────────────────────────
UPDATE public.carpetas_importacion c
   SET orden_compra_id = sub.orden_compra_id
  FROM (
    SELECT DISTINCT ON (carpeta_importacion_id)
           carpeta_importacion_id, orden_compra_id
      FROM public.compras
     WHERE carpeta_importacion_id IS NOT NULL
       AND orden_compra_id IS NOT NULL
     ORDER BY carpeta_importacion_id, id      -- la más antigua manda
  ) sub
 WHERE c.id = sub.carpeta_importacion_id
   AND c.orden_compra_id IS NULL;

-- ── b) por carpetas_importacion.compra_origen_id ───────────────────────────
UPDATE public.carpetas_importacion c
   SET orden_compra_id = co.orden_compra_id
  FROM public.compras co
 WHERE co.id = c.compra_origen_id
   AND co.orden_compra_id IS NOT NULL
   AND c.orden_compra_id IS NULL;

COMMIT;

-- ── Verificación DESPUÉS ───────────────────────────────────────────────────
SELECT 'DESPUES' AS momento, c.id AS carpeta, c.numero_carpeta, c.orden_compra_id,
       oc.numero, oc.numero_proforma_proveedor, oc.status
  FROM public.carpetas_importacion c
  LEFT JOIN public.orden_compra oc ON oc.id = c.orden_compra_id
 ORDER BY c.id;

-- Las que siguen sin PI: es correcto si de verdad nunca tuvieron proforma.
SELECT 'SIN PI (revisar)' AS nota, c.id AS carpeta, c.numero_carpeta, c.origen
  FROM public.carpetas_importacion c
 WHERE c.orden_compra_id IS NULL
 ORDER BY c.id;
