-- ============================================================================
-- 207_asistencia_foto_ubicacion.sql  (2026-12-05)
-- ASISTENCIA DESDE LA APP CON EVIDENCIA: cada marca guarda la ubicación GPS del celular
-- y, si es EN CAMPO (fuera de oficina), una foto obligatoria.
--
--  • asistencia_evidencias: 1 fila por marca hecha desde la app (lat, lng, precisión, foto, en_campo).
--  • rrhh_marcar_app(...): llama a rrhh_marcar (misma lógica y hora del servidor) y guarda la evidencia
--    en la MISMA transacción. La web sigue usando rrhh_marcar sin cambios.
--  • Foto: bucket tesoreria-adjuntos, carpeta del tenant  t<tenant>/asistencia-<empleado>/...  (SQL 202).
--
-- Solo estructura (no escribe datos de negocio). RLS por empresa (como 165/193). Idempotente.
-- ============================================================================
begin;

create table if not exists public.asistencia_evidencias (
  id            bigserial    primary key,
  empresa_id    integer      not null references public.empresa_config(id),
  empleado_id   integer      not null references public.empleados(id),
  asistencia_id integer      references public.asistencias(id) on delete cascade,
  fecha         date         not null,
  tipo          varchar      not null check (tipo in ('entrada','almuerzo_salida','almuerzo_regreso','salida','otro')),
  hora          timestamptz  not null default now(),
  en_campo      boolean      not null default false,
  lat           numeric(10,7),
  lng           numeric(10,7),
  precision_m   numeric(8,1),
  foto_path     text,
  marcado_por   integer      references public.users(id),
  created_at    timestamptz  not null default now()
);
create index if not exists idx_asis_evid_emp_fecha on public.asistencia_evidencias(empresa_id, fecha);
create index if not exists idx_asis_evid_asis      on public.asistencia_evidencias(asistencia_id);

alter table public.asistencia_evidencias enable row level security;
drop policy if exists mx_auth_all on public.asistencia_evidencias;
create policy mx_auth_all on public.asistencia_evidencias for select to authenticated using (true);   -- se escribe solo vía la función
drop policy if exists mx_tenant_iso on public.asistencia_evidencias;
create policy mx_tenant_iso on public.asistencia_evidencias as restrictive for all to public
  using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
  with check (empresa_id = any ((select public.mx_empresas_ids())::int[]));
grant select on public.asistencia_evidencias to authenticated;

create or replace function public.rrhh_marcar_app(
  p_empleado_id integer, p_tipo text, p_nota text default null,
  p_lat numeric default null, p_lng numeric default null, p_precision numeric default null,
  p_en_campo boolean default false, p_foto_path text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_r    jsonb;
  v_emp  public.empleados%rowtype;
  v_user integer := public.fn_usuario_id();
  v_ten  integer := public.mx_tenant_id();
  v_hoy  date := (now() at time zone 'America/Lima')::date;
  v_asis integer;
begin
  if coalesce(p_en_campo, false) and nullif(btrim(coalesce(p_foto_path, '')), '') is null then
    raise exception 'Para marcar en campo debes tomar una foto';
  end if;
  if p_foto_path is not null and (v_ten is null or split_part(p_foto_path, '/', 1) is distinct from 't' || v_ten) then
    raise exception 'Ruta de foto inválida';
  end if;
  if p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180) then
    raise exception 'Ubicación inválida';
  end if;

  v_r := public.rrhh_marcar(p_empleado_id, p_tipo, p_nota);   -- valida, marca y fija la hora del servidor

  select * into v_emp from public.empleados where id = p_empleado_id;
  select id into v_asis from public.asistencias where empleado_id = p_empleado_id and fecha = v_hoy;
  perform set_config('app.tenant_id', v_ten::text, true);
  insert into public.asistencia_evidencias (empresa_id, empleado_id, asistencia_id, fecha, tipo, en_campo, lat, lng, precision_m, foto_path, marcado_por)
  values (v_emp.empresa_id, p_empleado_id, v_asis, v_hoy, p_tipo, coalesce(p_en_campo, false), p_lat, p_lng, p_precision, p_foto_path, v_user);

  return v_r || jsonb_build_object('en_campo', coalesce(p_en_campo, false), 'con_ubicacion', p_lat is not null);
end $$;
grant execute on function public.rrhh_marcar_app(integer, text, text, numeric, numeric, numeric, boolean, text) to authenticated;

commit;

-- Prueba rápida (solo lectura):
-- select e.id as empleado, v.tipo, v.hora at time zone 'America/Lima' as hora, v.en_campo, v.lat, v.lng, v.foto_path
--   from asistencia_evidencias v join empleados e on e.id = v.empleado_id order by v.id desc limit 20;
