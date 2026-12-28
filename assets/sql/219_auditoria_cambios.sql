-- ============================================================================
-- 219 · Log de auditoría de cambios (quién, cuándo, qué cambió)
-- ----------------------------------------------------------------------------
-- PROBLEMA
--   Luis daba por hecho que ya existía una tabla que registra todos los
--   cambios del sistema con usuario y fecha/hora. NO existe. Lo que hay hoy:
--     · columnas sueltas created_by / created_at / updated_at en algunas
--       tablas → solo cuentan la CREACIÓN, nunca una edición ni un borrado;
--     · decolecta_consultas_log, que es solo de la cuota de la API.
--   Resultado: una corrección sobre stock histórico (p. ej. el comando de
--   «Corregir unidades») no deja rastro de quién la hizo.
--
-- SOLUCIÓN
--   Una tabla `auditoria_cambios` + un trigger genérico que se engancha a las
--   tablas críticas. En UPDATE se guardan SOLO los campos que cambiaron (una
--   fila completa por cada edición haría crecer la tabla sin necesidad y se
--   lee peor); en DELETE se guarda la fila entera, que es lo único que queda.
--
-- QUÉ NO SE AUDITA, A PROPÓSITO
--   `kardex`. Es la tabla con más escrituras del sistema (cada venta y cada
--   guía insertan varias filas) y auditarla duplicaría ese volumen — pero
--   sobre todo: el kardex YA ES su propio historial, cada movimiento es una
--   fila inmutable con su fecha y su created_by. Auditar un historial es
--   redundante. Si algún día se quiere, basta agregarlo a v_tablas.
--
-- REGLAS DE TENANTS (SQL 164-165) QUE ESTE SCRIPT RESPETA
--   · tenant_id NOT NULL DEFAULT public.mx_tenant_default()
--   · política RESTRICTIVA mx_tenant_iso + una permisiva, o RLS bloquea todo
--   · el trigger deduce tenant/empresa de la propia fila cuando las tiene
--
-- Idempotente: se puede volver a correr sin duplicar nada.
-- ============================================================================

BEGIN;

-- ── 1 · La tabla ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.auditoria_cambios (
  id              bigserial     PRIMARY KEY,
  tenant_id       int           NOT NULL DEFAULT public.mx_tenant_default(),
  empresa_id      int,                       -- NULL en catálogos compartidos
  tabla           text          NOT NULL,
  registro_id     bigint,
  accion          text          NOT NULL CHECK (accion IN ('INSERT','UPDATE','DELETE')),
  usuario_id      bigint,                    -- FK lógica a users (no dura: el log sobrevive al usuario)
  usuario_nombre  text,                      -- copia desnormalizada a propósito
  fecha_hora      timestamptz   NOT NULL DEFAULT now(),
  datos_antes     jsonb,
  datos_despues   jsonb,
  origen          text                       -- módulo o comando que lo disparó
);

COMMENT ON TABLE public.auditoria_cambios IS
  'Log de cambios del ERP. UPDATE guarda solo los campos que cambiaron; DELETE guarda la fila completa. kardex NO se audita: ya es su propio historial.';
COMMENT ON COLUMN public.auditoria_cambios.usuario_nombre IS
  'Nombre copiado al momento del cambio: si el usuario se borra o cambia de nombre, el log sigue siendo legible.';
COMMENT ON COLUMN public.auditoria_cambios.origen IS
  'Lo setea el front con  select set_config(''app.origen'',''<modulo>'',true)  antes de la operación. NULL = escritura directa.';

CREATE INDEX IF NOT EXISTS ix_auditoria_tabla_reg  ON public.auditoria_cambios (tabla, registro_id);
CREATE INDEX IF NOT EXISTS ix_auditoria_fecha      ON public.auditoria_cambios (fecha_hora DESC);
CREATE INDEX IF NOT EXISTS ix_auditoria_tenant     ON public.auditoria_cambios (tenant_id, fecha_hora DESC);
CREATE INDEX IF NOT EXISTS ix_auditoria_usuario    ON public.auditoria_cambios (usuario_id, fecha_hora DESC);

-- ── 2 · RLS por tenant (mismo patrón del SQL 165) ──────────────────────────
ALTER TABLE public.auditoria_cambios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mx_auth_all     ON public.auditoria_cambios;
DROP POLICY IF EXISTS mx_tenant_iso   ON public.auditoria_cambios;

CREATE POLICY mx_auth_all ON public.auditoria_cambios
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY mx_tenant_iso ON public.auditoria_cambios
  AS RESTRICTIVE FOR ALL TO authenticated
  USING      (tenant_id = (SELECT public.mx_tenant_id()) OR (SELECT public.mx_es_superadmin()))
  WITH CHECK (tenant_id = (SELECT public.mx_tenant_id()) OR (SELECT public.mx_es_superadmin()));

-- El log NO se edita ni se borra desde la app: solo se inserta y se lee.
-- Quitar el UPDATE/DELETE al rol normal es lo que hace que sirva como prueba.
REVOKE UPDATE, DELETE ON public.auditoria_cambios FROM authenticated;
GRANT  SELECT, INSERT  ON public.auditoria_cambios TO authenticated;
GRANT  USAGE, SELECT   ON SEQUENCE public.auditoria_cambios_id_seq TO authenticated;

-- ── 3 · El trigger genérico ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_auditoria()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_antes    jsonb;
  v_despues  jsonb;
  v_cambios  jsonb := '{}'::jsonb;
  v_fila     jsonb;
  v_tenant   int;
  v_empresa  int;
  v_uid      bigint;
  v_nombre   text;
  k          text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_antes := to_jsonb(OLD); v_fila := v_antes;
  ELSIF TG_OP = 'INSERT' THEN
    v_despues := to_jsonb(NEW); v_fila := v_despues;
  ELSE
    v_antes := to_jsonb(OLD); v_despues := to_jsonb(NEW); v_fila := v_despues;
    -- Solo los campos que realmente cambiaron. updated_at se ignora: cambia
    -- en cada UPDATE y ensuciaría todas las entradas sin aportar nada.
    FOR k IN SELECT jsonb_object_keys(v_despues) LOOP
      IF k NOT IN ('updated_at') AND (v_antes -> k) IS DISTINCT FROM (v_despues -> k) THEN
        v_cambios := v_cambios || jsonb_build_object(k, jsonb_build_object('antes', v_antes -> k, 'despues', v_despues -> k));
      END IF;
    END LOOP;
    -- Un UPDATE que no cambió nada (o solo updated_at) no se registra.
    IF v_cambios = '{}'::jsonb THEN RETURN NULL; END IF;
  END IF;

  -- Tenant y empresa salen de la propia fila cuando las tiene; si no, del
  -- contexto de sesión. Así sirve igual para tablas por empresa y para
  -- catálogos compartidos.
  v_tenant  := COALESCE(NULLIF(v_fila ->> 'tenant_id','')::int, public.mx_tenant_default());
  v_empresa := NULLIF(v_fila ->> 'empresa_id','')::int;

  SELECT u.id, u.nombre INTO v_uid, v_nombre
  FROM public.users u WHERE u.auth_id = auth.uid() LIMIT 1;

  INSERT INTO public.auditoria_cambios
    (tenant_id, empresa_id, tabla, registro_id, accion, usuario_id, usuario_nombre,
     datos_antes, datos_despues, origen)
  VALUES
    (v_tenant, v_empresa, TG_TABLE_NAME, NULLIF(v_fila ->> 'id','')::bigint, TG_OP,
     v_uid, COALESCE(v_nombre, 'sistema'),
     CASE WHEN TG_OP = 'DELETE' THEN v_antes
          WHEN TG_OP = 'UPDATE' THEN v_cambios
          ELSE NULL END,
     CASE WHEN TG_OP = 'INSERT' THEN v_despues ELSE NULL END,
     NULLIF(current_setting('app.origen', true), ''));

  RETURN NULL;   -- AFTER trigger: el valor devuelto se ignora
END $$;

COMMENT ON FUNCTION public.fn_auditoria() IS
  'Trigger genérico de auditoría. AFTER INSERT/UPDATE/DELETE. En UPDATE guarda {campo:{antes,despues}} solo de lo que cambió e ignora updated_at.';

-- ── 4 · Enganchar las tablas críticas ──────────────────────────────────────
DO $$
DECLARE
  t text;
  -- Tablas elegidas: documentos y maestros donde "quién lo cambió" importa.
  -- kardex queda fuera a propósito (ver cabecera).
  v_tablas text[] := ARRAY[
    'lotes','items','contacts',
    'compras','ventas','orden_compra','packing',
    'guias_ingreso_compra','guias_despacho_venta',
    'cuentas_cobrar','cuentas_pagar','cobros','pagos','pagos_proveedores',
    'letras_cambio','ordenes_servicio'
  ];
BEGIN
  FOREACH t IN ARRAY v_tablas LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables
               WHERE table_schema = 'public' AND table_name = t) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_auditoria ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER trg_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.%I
           FOR EACH ROW EXECUTE FUNCTION public.fn_auditoria()', t);
    END IF;
  END LOOP;
END $$;

-- ── 5 · Retención: 12 meses en caliente ────────────────────────────────────
-- Sin purga la tabla crece sin techo. No se programa sola (no hay pg_cron
-- garantizado): se corre a mano o desde el panel de Comandos.
CREATE OR REPLACE FUNCTION public.purgar_auditoria(p_meses int DEFAULT 12)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM public.auditoria_cambios
   WHERE fecha_hora < now() - make_interval(months => p_meses);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.purgar_auditoria(int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.purgar_auditoria(int) TO authenticated;

COMMIT;

-- ── Verificación (SELECT, se ve en el panel de Supabase) ───────────────────
SELECT tgrelid::regclass AS tabla_auditada
  FROM pg_trigger
 WHERE tgname = 'trg_auditoria' AND NOT tgisinternal
 ORDER BY 1;

SELECT count(*) AS filas_de_log FROM public.auditoria_cambios;
