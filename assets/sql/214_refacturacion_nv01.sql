-- ============================================================================
-- 214 · REFACTURACIÓN de NV01 y de letras nacidas de una NV01
-- ----------------------------------------------------------------------------
-- QUÉ ES
--   Cancelar 1..n notas de venta (serie NV01) y/o letras que nacieron de ellas
--   emitiendo UNA factura/boleta nueva que absorbe esa deuda. No es una venta
--   nueva: es un CANJE documento → documento, igual que el canje a letras.
--
--   · NO mueve stock. La mercadería ya salió con la guía GN01 de la NV01; el
--     stock lo maneja el flujo de guías, aparte. La factura nueva emitirá su
--     propia guía T001 después, por el flujo normal.
--   · El origen NO se borra: se salda vía monto_canjeado (igual que el canje a
--     letras), así queda el rastro de dónde nació la deuda y cómo se fue
--     canjeando.
--   · Parcial: se puede refacturar solo una parte; el resto queda pendiente en
--     el documento original y se puede refacturar después.
--   · Solo se refactura el SALDO: lo ya cobrado se queda en la NV01.
--
-- Idempotente. No toca datos existentes.
-- ============================================================================

BEGIN;

-- ── 1 · Cabecera ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.refacturaciones (
  id                 bigserial   PRIMARY KEY,
  empresa_id         integer     REFERENCES public.empresa_config(id),
  contact_id         bigint      NOT NULL REFERENCES public.contacts(id),
  fecha              date        NOT NULL,
  moneda             varchar     NOT NULL DEFAULT 'PEN',
  tipo_cambio        numeric,
  total_origen       numeric     NOT NULL DEFAULT 0,   -- suma de saldos tomados
  total_refacturado  numeric     NOT NULL DEFAULT 0,   -- total de la factura nueva
  venta_id           bigint      REFERENCES public.ventas(id),   -- la FFFI/BBOL emitida
  observaciones      text,
  created_by         bigint      REFERENCES public.users(id),
  created_at         timestamptz DEFAULT now()
);

-- ── 2 · Documentos de origen (1..n) ────────────────────────────────────────
-- tipo 'nv'    → cxc_id   (la CxC de la nota de venta)
-- tipo 'letra' → letra_id (letra cuya CxC es una NV01)
CREATE TABLE IF NOT EXISTS public.refacturacion_origen (
  id                  bigserial  PRIMARY KEY,
  refacturacion_id    bigint     NOT NULL REFERENCES public.refacturaciones(id) ON DELETE CASCADE,
  tipo                varchar    NOT NULL CHECK (tipo IN ('nv','letra')),
  cxc_id              bigint     REFERENCES public.cuentas_cobrar(id),
  letra_id            bigint     REFERENCES public.letras_cambio(id),
  monto_refacturado   numeric    NOT NULL,              -- cuánto se le tomó a ESTE documento
  saldo_previo        numeric    NOT NULL DEFAULT 0,    -- para deshacer
  canjeado_previo     numeric    NOT NULL DEFAULT 0,    -- "
  estado_previo       varchar,                          -- "
  CONSTRAINT refacturacion_origen_ref_chk
    CHECK ((tipo = 'nv' AND cxc_id IS NOT NULL) OR (tipo = 'letra' AND letra_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_refact_origen_refact ON public.refacturacion_origen(refacturacion_id);
CREATE INDEX IF NOT EXISTS idx_refact_origen_cxc    ON public.refacturacion_origen(cxc_id);
CREATE INDEX IF NOT EXISTS idx_refact_origen_letra  ON public.refacturacion_origen(letra_id);
CREATE INDEX IF NOT EXISTS idx_refacturaciones_contacto ON public.refacturaciones(contact_id);
CREATE INDEX IF NOT EXISTS idx_refacturaciones_venta    ON public.refacturaciones(venta_id);

-- ── 3 · La factura nueva sabe de dónde nació ───────────────────────────────
ALTER TABLE public.ventas
  ADD COLUMN IF NOT EXISTS refacturacion_id bigint REFERENCES public.refacturaciones(id);

CREATE INDEX IF NOT EXISTS idx_ventas_refacturacion ON public.ventas(refacturacion_id);

COMMENT ON TABLE  public.refacturaciones        IS 'Canje de NV01/letras por una factura nueva. No mueve stock: el origen se salda con monto_canjeado y la factura emite su propia guía después.';
COMMENT ON COLUMN public.ventas.refacturacion_id IS 'Si la venta nació de una refacturación de NV01/letras, apunta a ella.';

-- ── 3b · Nuevo estado de letra: 'refacturada' ──────────────────────────────
-- Una letra refacturada no está cobrada (no entró plata) ni refinanciada (no
-- nació otra letra): se canceló contra una factura. Necesita nombre propio
-- para que los reportes no la cuenten como cobranza.
--
-- La lista del CHECK NO se escribe a mano: se arma con los estados que la
-- tabla ya usa + los conocidos + 'refacturada'. Escribirla a mano hacía
-- fallar el ALTER por un estado olvidado ('parcial', que sí está en uso).
DO $$
DECLARE v_con text; v_lista text;
BEGIN
  SELECT conname INTO v_con
    FROM pg_constraint
   WHERE conrelid = 'public.letras_cambio'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%estado%refinanciada%';

  SELECT string_agg(quote_literal(e), ', ' ORDER BY e) INTO v_lista
    FROM (
      SELECT unnest(ARRAY['cartera','banco','cobranza','parcial','cobrada',
                          'protestada','refinanciada','refacturada','anulada']) AS e
      UNION
      SELECT DISTINCT estado FROM public.letras_cambio WHERE estado IS NOT NULL
    ) t;

  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.letras_cambio DROP CONSTRAINT %I', v_con);
  END IF;
  EXECUTE format(
    'ALTER TABLE public.letras_cambio ADD CONSTRAINT letras_cambio_estado_check CHECK (estado IN (%s))',
    v_lista);
  RAISE NOTICE 'letras_cambio.estado admite: %', v_lista;
END $$;

-- ── 4 · Vista de documentos refacturables ──────────────────────────────────
-- Lo que puede entrar a una refacturación: notas de venta con saldo y letras
-- vivas cuya CxC es una NV01. El saldo ya descuenta cobros, retenciones,
-- canjes y anticipos.
CREATE OR REPLACE VIEW public.v_refacturables AS
WITH nv AS (
  SELECT d.id AS cxc_id, d.empresa_id, d.contact_id, d.venta_id, d.moneda,
         d.serie, d.numero_comprobante, d.fecha_emision, d.fecha_vencimiento,
         GREATEST(0,
             COALESCE(d.monto_total,0) + COALESCE(d.monto_notas_debito,0) - COALESCE(d.monto_notas_credito,0)
           - COALESCE(d.monto_cobrado,0) - COALESCE(d.monto_retenido,0)
           - COALESCE(d.monto_canjeado,0) - COALESCE(d.monto_anticipo_aplicado,0)) AS saldo
    FROM public.cuentas_cobrar d
   WHERE COALESCE(d.estado,'') <> 'anulado'
     AND UPPER(COALESCE(d.serie,'')) LIKE 'NV%'
)
SELECT 'nv'::varchar AS tipo, nv.cxc_id, NULL::bigint AS letra_id,
       nv.empresa_id, nv.contact_id, c.nombre AS cliente, nv.moneda,
       (nv.serie || '-' || nv.numero_comprobante) AS documento,
       nv.fecha_emision, nv.fecha_vencimiento, nv.saldo, nv.venta_id
  FROM nv JOIN public.contacts c ON c.id = nv.contact_id
 WHERE nv.saldo > 0.009

UNION ALL

SELECT 'letra'::varchar, l.cxc_id, l.id,
       COALESCE(nv.empresa_id, l.empresa_id), l.contact_id, c.nombre, COALESCE(l.moneda,'PEN'),
       l.numero_letra, l.fecha_emision, l.fecha_vencimiento,
       GREATEST(0, COALESCE(l.monto,0) - COALESCE(l.monto_pagado,0)), nv.venta_id
  FROM public.letras_cambio l
  JOIN nv ON nv.cxc_id = l.cxc_id          -- solo letras nacidas de una NV01
  JOIN public.contacts c ON c.id = l.contact_id
 WHERE l.tipo = 'emitida'
   AND COALESCE(l.estado,'') NOT IN ('cobrada','anulada','refinanciada','refacturada')
   AND GREATEST(0, COALESCE(l.monto,0) - COALESCE(l.monto_pagado,0)) > 0.009;

COMMENT ON VIEW public.v_refacturables IS 'Notas de venta (NV01) con saldo y letras vivas nacidas de ellas: lo que puede entrar a una refacturación.';


-- ── Verificación ───────────────────────────────────────────────────────────
--   SELECT tipo, COUNT(*), SUM(saldo) FROM v_refacturables GROUP BY tipo;
--   SELECT * FROM v_refacturables WHERE cliente ILIKE '%D&D%' ORDER BY fecha_vencimiento;

-- ── 5 · Trazabilidad legible (para pantallas y reportes) ───────────────────
-- Una fila por refacturación con el documento nuevo y la lista de orígenes ya
-- armada, para no tener que hacer 3 consultas desde el front.
CREATE OR REPLACE VIEW public.v_refacturaciones_detalle AS
SELECT r.id, r.empresa_id, r.contact_id, c.nombre AS cliente,
       r.fecha, r.moneda, r.total_origen, r.total_refacturado,
       r.venta_id,
       v.numero                                   AS documento_nuevo,   -- ventas usa numero/correlativo, no numero_comprobante
       (SELECT string_agg(
                 CASE WHEN o.tipo = 'nv'
                      THEN (SELECT d.serie || '-' || d.numero_comprobante FROM public.cuentas_cobrar d WHERE d.id = o.cxc_id)
                      ELSE (SELECT l.numero_letra FROM public.letras_cambio l WHERE l.id = o.letra_id)
                 END || ' (' || to_char(o.monto_refacturado, 'FM999G999G990D00') || ')',
                 ' · ' ORDER BY o.id)
          FROM public.refacturacion_origen o WHERE o.refacturacion_id = r.id) AS origenes,
       (SELECT COUNT(*) FROM public.refacturacion_origen o WHERE o.refacturacion_id = r.id) AS n_origenes,
       r.created_at
  FROM public.refacturaciones r
  LEFT JOIN public.contacts c ON c.id = r.contact_id
  LEFT JOIN public.ventas   v ON v.id = r.venta_id;

COMMENT ON VIEW public.v_refacturaciones_detalle IS 'Refacturaciones con el documento nuevo y sus orígenes ya concatenados, para mostrar el rastro de la deuda.';

-- ── 6 · RLS: igual de permisivo que el resto del ERP por ahora ─────────────
-- (pendiente global: endurecer policies antes de producción, ver 212/213)
ALTER TABLE public.refacturaciones      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refacturacion_origen ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY refacturaciones_all ON public.refacturaciones FOR ALL USING (true) WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY refacturacion_origen_all ON public.refacturacion_origen FOR ALL USING (true) WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;

-- ── Verificación ───────────────────────────────────────────────────────────
--   SELECT tipo, COUNT(*), SUM(saldo) FROM v_refacturables GROUP BY tipo;
--   SELECT * FROM v_refacturables ORDER BY cliente, fecha_vencimiento;
--   SELECT * FROM v_refacturaciones_detalle ORDER BY id DESC;
