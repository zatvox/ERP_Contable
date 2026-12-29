-- ============================================================================
-- 237_correlativos_kardex_odoo.sql — N° de documento para TODO el kardex (2026-12-28)
--                                     [Nº PROVISIONAL: revisar assets/sql antes de correr]
-- ----------------------------------------------------------------------------
-- PROBLEMA
-- `kardex.numero_documento` existe desde el SQL 56, pero solo lo escriben los
-- traslados internos (/INT/) y los ajustes nuevos (/AJU/). Compras y ventas
-- nunca lo tuvieron. Medido el 28/12: 131 de 1,621 movimientos con correlativo
-- (8%), y todos traslados — de los 334 traslados, solo 131 lo tienen porque
-- los anteriores a septiembre nacieron sin él.
--
-- QUÉ HACE
-- Numera TODOS los movimientos al estilo Odoo, cronológicamente desde 1,
-- separando por almacén y tipo de operación:
--     ALM-01/IN/00001    entradas de compra
--     ALM-01/OUT/00001   salidas de venta
--     ALM-01/INT/00001   traslados internos
--     ALM-01/AJU/00001   ajustes de inventario
--
-- Todas las líneas del MISMO documento comparten número, igual que en Odoo
-- (una guía de ingreso con 5 productos = 5 filas de kardex, 1 correlativo).
-- Medido: 1,621 movimientos se agrupan en 815 documentos.
--
-- ⚠️ RENUMERA LOS 131 QUE YA EXISTEN
-- Decisión de Luis (28/12): renumerar todo cronológicamente desde 1 en vez de
-- respetar los correlativos actuales. Los 131 traslados que hoy tienen
-- ALM-01/INT/00001..00093 CAMBIAN de número. Si alguno está impreso o
-- referenciado fuera del sistema, revisarlo ANTES de correr el bloque 1.
-- El bloque 0 lista los que cambian y a qué número pasan.
--
-- CÓMO SE ELIGE EL ALMACÉN
-- El del movimiento, pero siempre el REAL: una venta va de SJL2/Zona A a
-- Partners/Customers, y PARTNERS es un almacén virtual (es_virtual = true).
-- Numerar por el virtual juntaría compras y ventas en la misma secuencia, así
-- que se toma el almacén no virtual de la zona de origen o de destino, y solo
-- si ninguno sirve se cae a kardex.almacen_id.
--
-- CÓMO SE AGRUPAN LAS LÍNEAS DE UN MISMO DOCUMENTO
--   entrada           -> compra_id (339 de 357); si falta, documento_referencia
--   salida            -> venta_id  (907 de 909); si falta, documento_referencia
--   traslado / ajuste -> su numero_documento actual; si no tiene,
--                        documento_referencia + fecha
-- Los 1,621 movimientos tienen documento_referencia, así que el respaldo
-- siempre resuelve: ninguna fila se queda sin agrupar.
--
-- SIN TABLAS TEMPORALES (lección del SQL 230): el conteo sale de
-- UPDATE ... RETURNING dentro de un CTE, así el linter de Supabase no avisa
-- por RLS y el resultado igual se ve.
-- ============================================================================


-- ============================================================================
-- TENANT — correr esto primero (mismo motivo que en el SQL 230: en el editor
-- no hay sesión, mx_tenant_id() devuelve NULL y mx_tenant_default() cae al
-- fallback de app.tenant_id; sin fijarlo corta con «Sin tenant»).
-- ============================================================================
SELECT set_config('app.tenant_id', '1', false) AS tenant_fijado;


-- ============================================================================
-- BLOQUE 0 — DIAGNÓSTICO (no modifica nada)
-- A) cuántos documentos y movimientos saldrían por almacén y tipo
-- B) los correlativos que YA existen y el número nuevo que recibirían
-- ============================================================================
WITH base AS (
  SELECT k.id, k.fecha, k.tipo_movimiento, k.numero_documento,
         COALESCE(ar.id, k.almacen_id)        AS almacen_id,
         COALESCE(ar.codigo, 'ALM')           AS almacen_cod,
         CASE k.tipo_movimiento
           WHEN 'entrada'          THEN 'IN'
           WHEN 'salida'           THEN 'OUT'
           WHEN 'traslado_interno' THEN 'INT'
           ELSE 'AJU'
         END                                   AS tipo_doc,
         CASE k.tipo_movimiento
           WHEN 'entrada' THEN COALESCE('C' || k.compra_id::text, 'R' || COALESCE(k.documento_referencia, 'id' || k.id::text))
           WHEN 'salida'  THEN COALESCE('V' || k.venta_id::text,  'R' || COALESCE(k.documento_referencia, 'id' || k.id::text))
           ELSE COALESCE(k.numero_documento,
                         'R' || COALESCE(k.documento_referencia, '') || '|' || k.fecha::text)
         END                                   AS doc_key
    FROM public.kardex k
    LEFT JOIN LATERAL (
      -- almacén REAL (no virtual) del movimiento
      SELECT a.id, a.codigo
        FROM public.almacenes a
       WHERE a.id = COALESCE(
               (SELECT u.almacen_id FROM public.ubicaciones u
                  JOIN public.almacenes av ON av.id = u.almacen_id
                 WHERE u.id = k.ubicacion_origen_id  AND NOT COALESCE(av.es_virtual, false)),
               (SELECT u.almacen_id FROM public.ubicaciones u
                  JOIN public.almacenes av ON av.id = u.almacen_id
                 WHERE u.id = k.ubicacion_destino_id AND NOT COALESCE(av.es_virtual, false)),
               k.almacen_id)
    ) ar ON true
),
docs AS (
  SELECT almacen_id, almacen_cod, tipo_doc, doc_key,
         MIN(fecha) AS fecha_doc, MIN(id) AS primer_id, COUNT(*) AS lineas
    FROM base GROUP BY 1, 2, 3, 4
),
num AS (
  SELECT d.*,
         ROW_NUMBER() OVER (PARTITION BY almacen_id, tipo_doc ORDER BY fecha_doc, primer_id) AS n
    FROM docs d
)
SELECT * FROM (
  SELECT 1 AS orden, 'A. documentos por almacen y tipo' AS bloque,
         almacen_cod AS almacen, tipo_doc AS tipo,
         COUNT(*)::text AS documentos, SUM(lineas)::text AS movimientos,
         (MIN(fecha_doc)::text || ' a ' || MAX(fecha_doc)::text) AS detalle
    FROM num GROUP BY 3, 4

  UNION ALL
  SELECT 2, 'B. correlativos que CAMBIAN de numero',
         n.almacen_cod, n.tipo_doc,
         b.numero_documento,
         n.almacen_cod || '/' || n.tipo_doc || '/' || LPAD(n.n::text, 5, '0'),
         n.fecha_doc::text
    FROM num n
    JOIN base b ON b.almacen_id IS NOT DISTINCT FROM n.almacen_id
               AND b.tipo_doc = n.tipo_doc AND b.doc_key = n.doc_key
   WHERE b.numero_documento IS NOT NULL
     AND b.numero_documento <> n.almacen_cod || '/' || n.tipo_doc || '/' || LPAD(n.n::text, 5, '0')
   GROUP BY 3, 4, 5, 6, 7
) t
ORDER BY orden, almacen, tipo, documentos;


-- ============================================================================
-- BLOQUE 1 — ASIGNAR LOS CORRELATIVOS
-- Una sola sentencia: el CTE calcula el número y el UPDATE lo escribe.
-- Es idempotente: volver a correrlo da exactamente los mismos números
-- (el orden es fecha + id, que no cambian).
-- ============================================================================
WITH base AS (
  SELECT k.id, k.fecha, k.tipo_movimiento,
         COALESCE(ar.id, k.almacen_id)        AS almacen_id,
         COALESCE(ar.codigo, 'ALM')           AS almacen_cod,
         CASE k.tipo_movimiento
           WHEN 'entrada'          THEN 'IN'
           WHEN 'salida'           THEN 'OUT'
           WHEN 'traslado_interno' THEN 'INT'
           ELSE 'AJU'
         END                                   AS tipo_doc,
         CASE k.tipo_movimiento
           WHEN 'entrada' THEN COALESCE('C' || k.compra_id::text, 'R' || COALESCE(k.documento_referencia, 'id' || k.id::text))
           WHEN 'salida'  THEN COALESCE('V' || k.venta_id::text,  'R' || COALESCE(k.documento_referencia, 'id' || k.id::text))
           ELSE COALESCE(k.numero_documento,
                         'R' || COALESCE(k.documento_referencia, '') || '|' || k.fecha::text)
         END                                   AS doc_key
    FROM public.kardex k
    LEFT JOIN LATERAL (
      SELECT a.id, a.codigo
        FROM public.almacenes a
       WHERE a.id = COALESCE(
               (SELECT u.almacen_id FROM public.ubicaciones u
                  JOIN public.almacenes av ON av.id = u.almacen_id
                 WHERE u.id = k.ubicacion_origen_id  AND NOT COALESCE(av.es_virtual, false)),
               (SELECT u.almacen_id FROM public.ubicaciones u
                  JOIN public.almacenes av ON av.id = u.almacen_id
                 WHERE u.id = k.ubicacion_destino_id AND NOT COALESCE(av.es_virtual, false)),
               k.almacen_id)
    ) ar ON true
),
docs AS (
  SELECT almacen_id, almacen_cod, tipo_doc, doc_key,
         MIN(fecha) AS fecha_doc, MIN(id) AS primer_id
    FROM base GROUP BY 1, 2, 3, 4
),
num AS (
  SELECT d.*,
         ROW_NUMBER() OVER (PARTITION BY almacen_id, tipo_doc ORDER BY fecha_doc, primer_id) AS n
    FROM docs d
),
asignado AS (
  SELECT b.id,
         n.almacen_cod || '/' || n.tipo_doc || '/' || LPAD(n.n::text, 5, '0') AS numero
    FROM base b
    JOIN num n ON n.almacen_id IS NOT DISTINCT FROM b.almacen_id
              AND n.tipo_doc = b.tipo_doc
              AND n.doc_key  = b.doc_key
),
upd AS (
  UPDATE public.kardex k
     SET numero_documento = a.numero
    FROM asignado a
   WHERE k.id = a.id
     AND k.numero_documento IS DISTINCT FROM a.numero
  RETURNING k.id, a.numero
)
SELECT 'Bloque 1 - movimientos numerados'           AS control,
       COUNT(*)                                     AS movimientos,
       COUNT(DISTINCT numero)                       AS documentos,
       MIN(numero)                                  AS primero,
       MAX(numero)                                  AS ultimo
  FROM upd;


-- ============================================================================
-- BLOQUE 2 — DEJAR LOS CONTADORES EN SU SITIO
-- Si no se actualizan, el próximo traslado reutilizaría un número ya usado.
-- Se hace en dos pasos (UPDATE + INSERT de los que falten) en vez de
-- ON CONFLICT, porque `secuencias_documentos` tiene empresa_id ademas de
-- (almacen_id, tipo) y no conviene depender de cual es la constraint unica.
-- ============================================================================
WITH maxn AS (
  SELECT SPLIT_PART(k.numero_documento, '/', 1)                       AS almacen_cod,
         SPLIT_PART(k.numero_documento, '/', 2)                       AS tipo,
         MAX(SPLIT_PART(k.numero_documento, '/', 3)::int)             AS ultimo
    FROM public.kardex k
   WHERE k.numero_documento LIKE '%/%/%'
   GROUP BY 1, 2
)
UPDATE public.secuencias_documentos s
   SET ultimo_numero = m.ultimo, updated_at = now()
  FROM maxn m
  JOIN public.almacenes a ON a.codigo = m.almacen_cod
 WHERE s.almacen_id = a.id AND s.tipo = m.tipo
   AND s.ultimo_numero IS DISTINCT FROM m.ultimo;

WITH maxn AS (
  SELECT SPLIT_PART(k.numero_documento, '/', 1)                       AS almacen_cod,
         SPLIT_PART(k.numero_documento, '/', 2)                       AS tipo,
         MAX(SPLIT_PART(k.numero_documento, '/', 3)::int)             AS ultimo
    FROM public.kardex k
   WHERE k.numero_documento LIKE '%/%/%'
   GROUP BY 1, 2
)
INSERT INTO public.secuencias_documentos (almacen_id, empresa_id, tipo, ultimo_numero)
SELECT a.id, a.empresa_id, m.tipo, m.ultimo
  FROM maxn m
  JOIN public.almacenes a ON a.codigo = m.almacen_cod
 WHERE NOT EXISTS (
   SELECT 1 FROM public.secuencias_documentos s
    WHERE s.almacen_id = a.id AND s.tipo = m.tipo);

SELECT 'Bloque 2 - contadores' AS control, a.codigo AS almacen, s.tipo, s.ultimo_numero
  FROM public.secuencias_documentos s
  JOIN public.almacenes a ON a.id = s.almacen_id
 ORDER BY a.codigo, s.tipo;


-- ============================================================================
-- BLOQUE 3 — VERIFICACIÓN (las dos consultas deben devolver 0 filas)
-- 3.1) ningún movimiento sin número.
-- 3.2) cada compra y cada venta debe caer en UN solo correlativo: si una
--      sale con dos, el documento quedó partido en dos «guias» distintas.
--      Esta es la invariante que importa; lo contrario (dos documentos con el
--      mismo número) no puede pasar porque ROW_NUMBER es único por
--      almacén + tipo.
-- ============================================================================
SELECT 'sin numero' AS problema, k.id::text AS detalle,
       k.tipo_movimiento, k.fecha::text AS fecha
  FROM public.kardex k
 WHERE k.numero_documento IS NULL;

SELECT 'documento partido en varios correlativos' AS problema,
       CASE WHEN compra_id IS NOT NULL THEN 'compra ' || compra_id
            ELSE 'venta ' || venta_id END          AS documento,
       COUNT(DISTINCT numero_documento)            AS correlativos,
       STRING_AGG(DISTINCT numero_documento, ' | ') AS cuales
  FROM public.kardex
 WHERE numero_documento IS NOT NULL
   AND (compra_id IS NOT NULL OR venta_id IS NOT NULL)
 GROUP BY 2
HAVING COUNT(DISTINCT numero_documento) > 1;
