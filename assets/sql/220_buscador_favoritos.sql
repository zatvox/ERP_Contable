-- ============================================================================
-- 220 · Favoritos del buscador Odoo — compartidos por tenant
-- ----------------------------------------------------------------------------
-- POR QUÉ
--   Las vistas guardadas del buscador vivían en localStorage
--   (`zv_buscador_fav_<id>`): se perdían al cambiar de navegador, al limpiar
--   caché o al entrar desde otra máquina, y nadie más del equipo las veía.
--
-- DECISIÓN (Luis, 25/12/2026)
--   Los favoritos son COMPARTIDOS por tenant: lo que guarda uno lo ve todo el
--   equipo. Para que eso no degenere en "Vencidas", "Vencidas 2", "vencidas
--   agama", al guardar el front compara la vista nueva contra las existentes
--   y sugiere actualizar la parecida en vez de duplicarla.
--
--   `por_defecto` también es compartido, como consecuencia de lo anterior:
--   marcar una vista por defecto la aplica para todos al abrir esa tabla.
--   Solo puede haber una por (tenant, buscador) — lo garantiza un índice único
--   parcial, no el código.
--
-- QUÉ GUARDA
--   `estado` es el estado completo del buscador tal cual lo maneja
--   shared/buscador-odoo.js: { texto, filtros[], grupos[], custF[], rango{} }.
--   Se guarda como jsonb y no en columnas: las keys de filtro las define cada
--   tabla y cambian seguido; normalizarlas obligaría a migrar la BD cada vez
--   que se agrega un filtro nuevo.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.buscador_favoritos (
  id             bigserial     PRIMARY KEY,
  tenant_id      int           NOT NULL DEFAULT public.mx_tenant_default(),
  buscador_id    text          NOT NULL,   -- 'ventas', 'cxc', 'letras', 'packing'...
  nombre         text          NOT NULL,
  estado         jsonb         NOT NULL,   -- { texto, filtros, grupos, custF, rango }
  por_defecto    boolean       NOT NULL DEFAULT false,
  creado_por     bigint,                   -- FK lógica a users (la vista sobrevive al usuario)
  creado_nombre  text,                     -- copia desnormalizada, para mostrar quién la hizo
  created_at     timestamptz   NOT NULL DEFAULT now(),
  updated_at     timestamptz   NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.buscador_favoritos IS
  'Vistas guardadas del buscador Odoo, compartidas por tenant. Reemplaza localStorage zv_buscador_fav_<id>.';
COMMENT ON COLUMN public.buscador_favoritos.estado IS
  'Estado completo del buscador: { texto, filtros[], grupos[], custF[], rango{} }. jsonb a propósito: las keys las define cada tabla.';
COMMENT ON COLUMN public.buscador_favoritos.por_defecto IS
  'Se aplica sola al abrir esa tabla. Compartida: afecta a todo el tenant. Máximo una por (tenant, buscador).';

-- Un mismo nombre no se repite dentro de la misma tabla y tenant.
CREATE UNIQUE INDEX IF NOT EXISTS ux_buscador_fav_nombre
  ON public.buscador_favoritos (tenant_id, buscador_id, lower(nombre));

-- Una sola vista por defecto por tabla. Índice parcial: las no-default no estorban.
CREATE UNIQUE INDEX IF NOT EXISTS ux_buscador_fav_default
  ON public.buscador_favoritos (tenant_id, buscador_id)
  WHERE por_defecto;

CREATE INDEX IF NOT EXISTS ix_buscador_fav_lookup
  ON public.buscador_favoritos (tenant_id, buscador_id, nombre);

-- ── RLS por tenant (mismo patrón del SQL 165 / 219) ────────────────────────
ALTER TABLE public.buscador_favoritos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mx_auth_all   ON public.buscador_favoritos;
DROP POLICY IF EXISTS mx_tenant_iso ON public.buscador_favoritos;

CREATE POLICY mx_auth_all ON public.buscador_favoritos
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY mx_tenant_iso ON public.buscador_favoritos
  AS RESTRICTIVE FOR ALL TO authenticated
  USING      (tenant_id = (SELECT public.mx_tenant_id()) OR (SELECT public.mx_es_superadmin()))
  WITH CHECK (tenant_id = (SELECT public.mx_tenant_id()) OR (SELECT public.mx_es_superadmin()));

-- ── updated_at automático ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_buscador_fav_touch()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_buscador_fav_touch ON public.buscador_favoritos;
CREATE TRIGGER trg_buscador_fav_touch
  BEFORE UPDATE ON public.buscador_favoritos
  FOR EACH ROW EXECUTE FUNCTION public.fn_buscador_fav_touch();

-- ── Marcar una vista por defecto sin pelearse con el índice único ──────────
-- Apagar la anterior y encender la nueva en una sola transacción. Hacerlo
-- desde el front en dos llamadas deja una ventana donde el índice revienta.
CREATE OR REPLACE FUNCTION public.fn_buscador_fav_default(p_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE
  v_tenant int;
  v_busc   text;
  v_estaba boolean;
BEGIN
  SELECT tenant_id, buscador_id, por_defecto
    INTO v_tenant, v_busc, v_estaba
    FROM public.buscador_favoritos WHERE id = p_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el favorito %', p_id;
  END IF;

  -- Apaga TODAS las del mismo buscador (incluida esta).
  UPDATE public.buscador_favoritos
     SET por_defecto = false
   WHERE tenant_id = v_tenant AND buscador_id = v_busc AND por_defecto;

  -- Volver a tocar la misma la apaga: así el botón sirve de interruptor.
  IF NOT v_estaba THEN
    UPDATE public.buscador_favoritos SET por_defecto = true WHERE id = p_id;
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION public.fn_buscador_fav_default(bigint) TO authenticated;

-- ── Verificación ───────────────────────────────────────────────────────────
-- SELECT buscador_id, nombre, por_defecto, creado_nombre
--   FROM public.buscador_favoritos ORDER BY buscador_id, nombre;
