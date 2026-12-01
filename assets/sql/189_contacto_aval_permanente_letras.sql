-- ============================================================================
-- 189_contacto_aval_permanente_letras.sql  (2026-11-30)
-- AVAL PERMANENTE del cliente para imprimir sus LETRAS DE CAMBIO (formato JHIRO):
-- nombre, D.O.I. y domicilio de la persona que avala (ej. la gerente del cliente).
-- Se llena una vez en la ficha del contacto (pestaña Fiscal) y sale solo en todas
-- sus letras; en la vista previa de impresión se puede corregir.
-- Solo agrega columnas (sin datos): no necesita set_config de tenant. No borra nada.
-- ============================================================================
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS aval_nombre    varchar(200);
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS aval_doc       varchar(20);
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS aval_domicilio varchar(300);

COMMENT ON COLUMN public.contacts.aval_nombre    IS 'Aval permanente de las letras de cambio del cliente (SQL 189).';
COMMENT ON COLUMN public.contacts.aval_doc       IS 'DNI / RUC del aval permanente.';
COMMENT ON COLUMN public.contacts.aval_domicilio IS 'Domicilio del aval permanente.';

-- VERIFICACIÓN: debe dar 3
SELECT count(*) AS columnas_aval FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name IN ('aval_nombre', 'aval_doc', 'aval_domicilio');
