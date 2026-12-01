-- ============================================================================
-- 190_contacto_aval_desde_contactos.sql  (2026-12-01)
-- El AVAL PERMANENTE de un cliente ahora se ELIGE de la lista de contactos
-- (igual que "Contacto asociado"): contacts.aval_contacto_id → contacts.id.
-- Sus datos (nombre, DNI, domicilio) salen EN VIVO de la ficha del aval: si se
-- corrige su dirección, todas las letras del cliente salen con la nueva.
-- Las columnas de texto del SQL 189 (aval_nombre/doc/domicilio) quedan como copia
-- de respaldo (y para avales cargados a mano antes de este cambio).
-- Requiere el SQL 189. Solo agrega una columna: no borra nada.
-- ============================================================================
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS aval_contacto_id bigint REFERENCES public.contacts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_aval_contacto ON public.contacts(aval_contacto_id);
COMMENT ON COLUMN public.contacts.aval_contacto_id IS 'Aval permanente de sus letras (otro contacto). SQL 190.';

-- VERIFICACIÓN: debe dar 1
SELECT count(*) AS columna_aval_contacto FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name = 'aval_contacto_id';
