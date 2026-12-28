-- ============================================================================
-- 229_tareas_aislamiento_tenant.sql — Tareas: aislamiento por cliente (tenant) (2026-12-24)   [Nº PROVISIONAL: revisar assets/sql antes de correr]
-- Motivo: el SQL 161 se escribió antes de los tenants (165). Las funciones de Tareas son SECURITY DEFINER (no pasan por RLS):
--   sin este parche, un admin de un cliente podría ver o crear tareas en empresas de OTRO cliente.
-- Regla: toda tarea, persona o recurrente debe pertenecer a una empresa de mx_empresas_ids() (las del usuario).
-- Idempotente. No escribe datos (no requiere app.tenant_id).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_empresa_ok(p_empresa integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_empresa IS NOT NULL AND p_empresa = ANY ((SELECT public.mx_empresas_ids())::int[])
$$;

CREATE OR REPLACE FUNCTION public.fn_puede_ver_tarea(t public.tareas) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.fn_user_id() IS NOT NULL AND public.fn_empresa_ok(t.empresa_id) AND (
       public.fn_is_admin()
    OR t.solicitante_id = public.fn_user_id()
    OR EXISTS (SELECT 1 FROM public.empleados e
                WHERE e.user_id = public.fn_user_id() AND e.id IN (t.responsable_empleado_id, t.bloqueada_por_empleado_id))
    OR (t.area IS NOT NULL AND lower(btrim(t.area)) = ANY (public.fn_areas_jefe()))
  )
$$;
CREATE OR REPLACE FUNCTION public.tareas_personas(p_empresas integer[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.fn_user_id() IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', e.id, 'nombre', c.nombre, 'empresa_id', e.empresa_id, 'area', e.area,
                                         'tiene_cuenta', e.user_id IS NOT NULL, 'es_yo', e.user_id = public.fn_user_id()) ORDER BY c.nombre)
      FROM public.empleados e JOIN public.contacts c ON c.id = e.contact_id
     WHERE e.estado = 'activo' AND public.fn_empresa_ok(e.empresa_id) AND (p_empresas IS NULL OR e.empresa_id = ANY (p_empresas))), '[]'::jsonb);   -- nunca sueldos ni datos de planilla
END $$;
CREATE OR REPLACE FUNCTION public.tareas_crear(
  p_empresa_id integer, p_titulo text, p_responsable_empleado_id integer, p_fecha_limite date,
  p_detalle text DEFAULT NULL, p_area text DEFAULT NULL, p_prioridad text DEFAULT 'normal',
  p_modulo_ref text DEFAULT NULL, p_registro_ref text DEFAULT NULL, p_registro_etiqueta text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me integer := public.fn_user_id();
  v_area text := NULLIF(btrim(COALESCE(p_area, '')), '');
  v_id uuid;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  IF length(btrim(COALESCE(p_titulo, ''))) < 3 THEN RAISE EXCEPTION 'Escribe qué hay que hacer (mínimo 3 letras)'; END IF;
  IF NOT public.fn_empresa_ok(p_empresa_id) THEN RAISE EXCEPTION 'Empresa no válida'; END IF;
  IF p_responsable_empleado_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.empleados WHERE id = p_responsable_empleado_id AND estado = 'activo' AND public.fn_empresa_ok(empresa_id)) THEN
      RAISE EXCEPTION 'El responsable no existe o no está activo';
    END IF;
    IF v_area IS NULL THEN SELECT area INTO v_area FROM public.empleados WHERE id = p_responsable_empleado_id; END IF;   -- semi-automático: hereda el área del responsable
  END IF;
  INSERT INTO public.tareas (empresa_id, titulo, detalle, area, modulo_ref, registro_ref, registro_etiqueta, solicitante_id,
                             responsable_empleado_id, prioridad, fecha_limite)
  VALUES (p_empresa_id, btrim(p_titulo), NULLIF(btrim(COALESCE(p_detalle, '')), ''), v_area, p_modulo_ref, p_registro_ref, p_registro_etiqueta,
          v_me, p_responsable_empleado_id, COALESCE(p_prioridad, 'normal'), p_fecha_limite)
  RETURNING id INTO v_id;
  INSERT INTO public.tareas_bitacora (tarea_id, usuario_id, tipo, detalle, estado_despues) VALUES (v_id, v_me, 'creacion', 'Tarea creada', 'pendiente');
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END $$;
CREATE OR REPLACE FUNCTION public.tareas_bloquear(p_tarea_id uuid, p_bloqueada_por_empleado_id integer, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me integer := public.fn_user_id();
  v_t  public.tareas%ROWTYPE;
  v_nom text;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  SELECT * INTO v_t FROM public.tareas WHERE id = p_tarea_id FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_puede_ver_tarea(v_t) THEN RAISE EXCEPTION 'Tarea no encontrada'; END IF;
  IF NOT (public.fn_tarea_permisos(v_t)->>'bloquear')::boolean THEN
    RAISE EXCEPTION 'No puedes marcar esta tarea como bloqueada (solo su responsable o un jefe, y si sigue abierta)';
  END IF;
  IF length(btrim(COALESCE(p_motivo, ''))) < 3 THEN RAISE EXCEPTION 'Cuenta en una línea por qué estás esperando'; END IF;
  IF p_bloqueada_por_empleado_id IS NOT NULL THEN
    IF p_bloqueada_por_empleado_id = v_t.responsable_empleado_id THEN RAISE EXCEPTION 'No puedes estar esperando a la misma persona responsable'; END IF;
    SELECT c.nombre INTO v_nom FROM public.empleados e JOIN public.contacts c ON c.id = e.contact_id WHERE e.id = p_bloqueada_por_empleado_id AND public.fn_empresa_ok(e.empresa_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'La persona indicada no existe'; END IF;
  END IF;
  UPDATE public.tareas SET estado = 'bloqueada', bloqueada_por_empleado_id = p_bloqueada_por_empleado_id, bloqueo_motivo = btrim(p_motivo),
         bloqueada_desde = now(), updated_at = now() WHERE id = p_tarea_id;
  INSERT INTO public.tareas_bitacora (tarea_id, usuario_id, tipo, detalle, estado_antes, estado_despues)
  VALUES (p_tarea_id, v_me, 'bloqueo', 'Esperando a ' || COALESCE(v_nom, 'un tercero externo') || ': ' || btrim(p_motivo), v_t.estado, 'bloqueada');
  RETURN jsonb_build_object('ok', true);
END $$;
CREATE OR REPLACE FUNCTION public.tareas_reasignar(p_tarea_id uuid, p_responsable_empleado_id integer, p_nota text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me integer := public.fn_user_id();
  v_t  public.tareas%ROWTYPE;
  v_ant text; v_nuevo text;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  SELECT * INTO v_t FROM public.tareas WHERE id = p_tarea_id FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_puede_ver_tarea(v_t) THEN RAISE EXCEPTION 'Tarea no encontrada'; END IF;
  IF NOT (public.fn_tarea_permisos(v_t)->>'reasignar')::boolean THEN RAISE EXCEPTION 'Solo quien la pidió o un jefe puede reasignarla'; END IF;
  IF p_responsable_empleado_id IS NOT DISTINCT FROM v_t.responsable_empleado_id THEN RAISE EXCEPTION 'Ya es de esa persona'; END IF;
  SELECT c.nombre INTO v_nuevo FROM public.empleados e JOIN public.contacts c ON c.id = e.contact_id WHERE e.id = p_responsable_empleado_id AND e.estado = 'activo' AND public.fn_empresa_ok(e.empresa_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'La persona no existe o no está activa'; END IF;
  SELECT c.nombre INTO v_ant FROM public.empleados e JOIN public.contacts c ON c.id = e.contact_id WHERE e.id = v_t.responsable_empleado_id;
  UPDATE public.tareas SET responsable_empleado_id = p_responsable_empleado_id, visto_resp_at = NULL, updated_at = now() WHERE id = p_tarea_id;
  INSERT INTO public.tareas_bitacora (tarea_id, usuario_id, tipo, detalle)
  VALUES (p_tarea_id, v_me, 'reasignacion', COALESCE(v_ant, 'sin responsable') || ' → ' || v_nuevo || COALESCE('. ' || NULLIF(btrim(COALESCE(p_nota, '')), ''), ''));
  RETURN jsonb_build_object('ok', true);
END $$;
CREATE OR REPLACE FUNCTION public.tareas_kpis(p_empresas integer[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_hoy date := (now() AT TIME ZONE 'America/Lima')::date;
  v_ini timestamptz := date_trunc('week', now() AT TIME ZONE 'America/Lima') AT TIME ZONE 'America/Lima';
BEGIN
  IF NOT (public.fn_is_admin() OR public.fn_es_jefe()) THEN RAISE EXCEPTION 'Esta vista es solo para gerencia y jefes de área'; END IF;
  RETURN (
    SELECT jsonb_build_object(
      'pendientes',  count(*) FILTER (WHERE t.estado IN ('pendiente','en_proceso','bloqueada','en_revision')),
      'vencidas',    count(*) FILTER (WHERE t.estado IN ('pendiente','en_proceso','bloqueada','en_revision') AND t.fecha_limite < v_hoy),
      'bloqueadas',  count(*) FILTER (WHERE t.estado = 'bloqueada'),
      'cerradas_semana', count(*) FILTER (WHERE t.estado = 'hecha' AND t.fecha_hecha >= v_ini))
    FROM public.tareas t
   WHERE public.fn_empresa_ok(t.empresa_id) AND (public.fn_is_admin() OR (t.area IS NOT NULL AND lower(btrim(t.area)) = ANY (public.fn_areas_jefe())))
     AND (p_empresas IS NULL OR t.empresa_id = ANY (p_empresas)));
END $$;
CREATE OR REPLACE FUNCTION public.tareas_recurrentes_listar() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (public.fn_is_admin() OR public.fn_es_jefe()) THEN RAISE EXCEPTION 'Solo gerencia o jefes de área'; END IF;
  RETURN COALESCE((SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('responsable_nombre', c.nombre) ORDER BY r.activa DESC, r.titulo)
                     FROM public.tareas_recurrentes r
                     LEFT JOIN public.empleados e ON e.id = r.responsable_empleado_id LEFT JOIN public.contacts c ON c.id = e.contact_id
                    WHERE public.fn_empresa_ok(r.empresa_id) AND (public.fn_is_admin() OR (r.area IS NOT NULL AND lower(btrim(r.area)) = ANY (public.fn_areas_jefe())))), '[]'::jsonb);
END $$;
CREATE OR REPLACE FUNCTION public.tareas_recurrente_guardar(
  p_id uuid, p_empresa_id integer, p_titulo text, p_detalle text, p_area text, p_responsable_empleado_id integer,
  p_periodicidad text, p_dia_referencia integer, p_prioridad text DEFAULT 'normal'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me integer := public.fn_user_id();
  v_area text := NULLIF(btrim(COALESCE(p_area, '')), '');
  v_id uuid := p_id;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  IF NOT public.fn_empresa_ok(p_empresa_id) THEN RAISE EXCEPTION 'Empresa no válida'; END IF;
  IF p_responsable_empleado_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.empleados WHERE id = p_responsable_empleado_id AND public.fn_empresa_ok(empresa_id)) THEN RAISE EXCEPTION 'El responsable no es válido'; END IF;
  IF v_area IS NULL AND p_responsable_empleado_id IS NOT NULL THEN SELECT area INTO v_area FROM public.empleados WHERE id = p_responsable_empleado_id; END IF;
  IF NOT (public.fn_is_admin() OR (v_area IS NOT NULL AND lower(btrim(v_area)) = ANY (public.fn_areas_jefe()))) THEN
    RAISE EXCEPTION 'Solo gerencia o el jefe del área puede crear tareas recurrentes';
  END IF;
  IF length(btrim(COALESCE(p_titulo, ''))) < 3 THEN RAISE EXCEPTION 'Escribe el título (mínimo 3 letras)'; END IF;
  IF p_responsable_empleado_id IS NULL THEN RAISE EXCEPTION 'Elige al responsable'; END IF;
  IF p_periodicidad = 'semanal' AND COALESCE(p_dia_referencia, 0) NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'Elige el día de la semana límite'; END IF;
  IF p_periodicidad = 'mensual' AND COALESCE(p_dia_referencia, 0) NOT BETWEEN 1 AND 31 THEN RAISE EXCEPTION 'Elige el día del mes límite'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.tareas_recurrentes (empresa_id, titulo, detalle, area, responsable_empleado_id, solicitante_id, prioridad, periodicidad, dia_referencia)
    VALUES (p_empresa_id, btrim(p_titulo), NULLIF(btrim(COALESCE(p_detalle, '')), ''), v_area, p_responsable_empleado_id, v_me, COALESCE(p_prioridad, 'normal'), p_periodicidad, p_dia_referencia)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.tareas_recurrentes SET empresa_id = p_empresa_id, titulo = btrim(p_titulo), detalle = NULLIF(btrim(COALESCE(p_detalle, '')), ''), area = v_area,
           responsable_empleado_id = p_responsable_empleado_id, prioridad = COALESCE(p_prioridad, 'normal'), periodicidad = p_periodicidad, dia_referencia = p_dia_referencia
     WHERE id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Recurrente no encontrada'; END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END $$;
CREATE OR REPLACE FUNCTION public.tareas_recurrente_toggle(p_id uuid, p_activa boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_r public.tareas_recurrentes%ROWTYPE;
BEGIN
  SELECT * INTO v_r FROM public.tareas_recurrentes WHERE id = p_id;
  IF NOT FOUND OR NOT public.fn_empresa_ok(v_r.empresa_id) THEN RAISE EXCEPTION 'Recurrente no encontrada'; END IF;
  IF NOT (public.fn_is_admin() OR (v_r.area IS NOT NULL AND lower(btrim(v_r.area)) = ANY (public.fn_areas_jefe()))) THEN RAISE EXCEPTION 'No tienes permiso'; END IF;
  UPDATE public.tareas_recurrentes SET activa = p_activa WHERE id = p_id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Red de seguridad en las propias tablas (mismo patrón mx_tenant_iso del SQL 165)
DROP POLICY IF EXISTS mx_tenant_iso ON public.tareas;
CREATE POLICY mx_tenant_iso ON public.tareas AS RESTRICTIVE FOR ALL TO public
  USING (empresa_id = ANY ((SELECT public.mx_empresas_ids())::int[])) WITH CHECK (empresa_id = ANY ((SELECT public.mx_empresas_ids())::int[]));
DROP POLICY IF EXISTS mx_tenant_iso ON public.tareas_recurrentes;
CREATE POLICY mx_tenant_iso ON public.tareas_recurrentes AS RESTRICTIVE FOR ALL TO public
  USING (empresa_id = ANY ((SELECT public.mx_empresas_ids())::int[])) WITH CHECK (empresa_id = ANY ((SELECT public.mx_empresas_ids())::int[]));

REVOKE ALL ON FUNCTION public.fn_empresa_ok(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_empresa_ok(integer) TO authenticated;

-- Verificación (visible en el panel): debe dar politicas_tenant = 2 y fn_empresa_ok = 1
SELECT (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN ('tareas','tareas_recurrentes') AND policyname='mx_tenant_iso') AS politicas_tenant,
       (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_empresa_ok') AS fn_empresa_ok;
