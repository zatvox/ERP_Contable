-- ============================================================================
-- 228_ayuda_estadisticas.sql — Ayuda contextual (?): votos «¿te sirvió?» y vistas (2026-12-24)   [Nº PROVISIONAL: revisar assets/sql antes de correr]
-- Requiere SQL 161 (fn_user_id) y 164/165 (mx_tenant_id). Los TEXTOS de la ayuda viven en assets/js/ayuda/*.js (versionados en Git);
-- aquí solo se guarda la experiencia del usuario: qué ayudas se abren, cuáles sirven y cuáles confunden.
-- Sin acceso directo a las tablas: todo pasa por funciones. La estadística la ve el admin SOLO de su propio cliente (tenant).
-- Idempotente. No escribe datos (no requiere app.tenant_id).
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ayuda_vistas (
  id         bigserial   PRIMARY KEY,
  clave      text        NOT NULL,
  user_id    integer     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  tipo       text        NOT NULL CHECK (tipo IN ('burbuja','panel')),
  pagina     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.ayuda_votos (
  clave      text        NOT NULL,
  user_id    integer     NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  util       boolean     NOT NULL,
  comentario text,
  pagina     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clave, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ayuda_vistas_clave ON public.ayuda_vistas(clave, tipo);
CREATE INDEX IF NOT EXISTS idx_ayuda_vistas_user  ON public.ayuda_vistas(user_id);
CREATE INDEX IF NOT EXISTS idx_ayuda_votos_clave  ON public.ayuda_votos(clave);

ALTER TABLE public.ayuda_vistas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ayuda_votos  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ayuda_vistas, public.ayuda_votos FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ayuda_vistas_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ayuda_registrar(p_clave text, p_tipo text, p_pagina text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me integer := public.fn_user_id();
BEGIN
  IF v_me IS NULL OR p_tipo NOT IN ('burbuja','panel') OR length(COALESCE(p_clave,'')) NOT BETWEEN 1 AND 120 THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.ayuda_vistas WHERE clave = p_clave AND user_id = v_me AND tipo = p_tipo AND created_at > now() - interval '10 minutes') THEN RETURN; END IF;
  INSERT INTO public.ayuda_vistas (clave, user_id, tipo, pagina) VALUES (p_clave, v_me, p_tipo, left(p_pagina, 60));
END $$;

CREATE OR REPLACE FUNCTION public.ayuda_votar(p_clave text, p_util boolean, p_comentario text DEFAULT NULL, p_pagina text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me integer := public.fn_user_id();
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  IF length(COALESCE(p_clave,'')) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Ayuda no válida'; END IF;
  INSERT INTO public.ayuda_votos (clave, user_id, util, comentario, pagina)
  VALUES (p_clave, v_me, p_util, left(NULLIF(btrim(COALESCE(p_comentario,'')),''), 500), left(p_pagina, 60))
  ON CONFLICT (clave, user_id) DO UPDATE SET util = EXCLUDED.util, comentario = EXCLUDED.comentario, updated_at = now();
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.ayuda_mi_voto(p_clave text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT jsonb_build_object('util', util) FROM public.ayuda_votos WHERE clave = p_clave AND user_id = public.fn_user_id()), 'null'::jsonb)
$$;

-- Solo admin: ranking de ayudas (las que más confunden primero), limitado a los usuarios de SU cliente (tenant)
CREATE OR REPLACE FUNCTION public.ayuda_estadisticas() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_is_admin() THEN RAISE EXCEPTION 'Solo el administrador'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(x ORDER BY (x->>'no_sirvio')::int DESC, (x->>'paneles')::int DESC)
      FROM (SELECT jsonb_build_object(
              'clave', k.clave,
              'burbujas', COALESCE(v.burbujas, 0), 'paneles', COALESCE(v.paneles, 0),
              'sirvio', COALESCE(o.si, 0), 'no_sirvio', COALESCE(o.no, 0),
              'comentarios', COALESCE(o.coms, '[]'::jsonb)) AS x
              FROM (SELECT clave FROM public.ayuda_vistas UNION SELECT clave FROM public.ayuda_votos) k
              LEFT JOIN (SELECT a.clave, count(*) FILTER (WHERE a.tipo='burbuja') AS burbujas, count(*) FILTER (WHERE a.tipo='panel') AS paneles
                           FROM public.ayuda_vistas a JOIN public.users u ON u.id = a.user_id WHERE u.tenant_id = public.mx_tenant_id() GROUP BY a.clave) v USING (clave)
              LEFT JOIN (SELECT b.clave, count(*) FILTER (WHERE b.util) AS si, count(*) FILTER (WHERE NOT b.util) AS no,
                                COALESCE(jsonb_agg(b.comentario) FILTER (WHERE b.comentario IS NOT NULL), '[]'::jsonb) AS coms
                           FROM public.ayuda_votos b JOIN public.users u ON u.id = b.user_id WHERE u.tenant_id = public.mx_tenant_id() GROUP BY b.clave) o USING (clave)
             WHERE v.clave IS NOT NULL OR o.clave IS NOT NULL) q), '[]'::jsonb);
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS f FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.proname LIKE 'ayuda\_%'
  LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.f); EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.f); END LOOP;
END $$;

-- Verificación (visible en el panel): tablas_ayuda = 2 y funciones_ayuda = 4
SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('ayuda_vistas','ayuda_votos')) AS tablas_ayuda,
       (SELECT count(*) FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname LIKE 'ayuda\_%') AS funciones_ayuda;
