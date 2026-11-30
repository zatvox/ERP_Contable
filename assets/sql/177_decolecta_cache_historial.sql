-- 177_decolecta_cache_historial.sql  (2026-11-26) — Decolecta: caché, historial auditable y ciclo real de la cuenta
-- Por qué: Decolecta marcaba 101/100 y el ERP 67 usadas.
--   · Las respuestas con error (RUC no encontrado, T.C. aún no publicado, cuota agotada…) SÍ consumen en Decolecta
--     pero no quedaban en el log (el navegador recibía un error y no registraba nada).
--   · Consultar de nuevo un RUC/DNI ya consultado (o de un contacto que ya existe) volvía a gastar 1 crédito.
--   · El T.C. de un día aún no publicado se reintentaba y gastaba en cada clic.
-- Qué hace:
--   1) decolecta_consultas_log: + fuente (api | cache | contacto), consumio, status_http, resultado, auth_id.
--      Desde ahora lo escribe la Edge Function (servidor) en CADA llamada real, con o sin error.
--   2) decolecta_cache: última respuesta por (tipo, número/fecha). La Edge Function responde desde aquí sin gastar:
--      DNI siempre · RUC 30 días · "no encontrado" 1 día · T.C. del día sin publicar: no reintenta antes de 3 h.
--   3) decolecta_config: límite y DÍA DE CORTE del ciclo (tu cuenta renueva el día 3).
--   4) decolecta_uso_ciclo(offset) y decolecta_historial(desde, hasta) para Configuración → APIs externas.
-- Requiere volver a desplegar la Edge Function decolecta-proxy (ver index.ts nuevo). Sin eso, todo sigue como antes.

begin;

-- 1) Log
alter table public.decolecta_consultas_log
  add column if not exists fuente      varchar not null default 'api',
  add column if not exists consumio    boolean not null default true,
  add column if not exists status_http integer,
  add column if not exists resultado   text,
  add column if not exists auth_id     uuid;
alter table public.decolecta_consultas_log drop constraint if exists decolecta_consultas_log_fuente_check;
alter table public.decolecta_consultas_log add constraint decolecta_consultas_log_fuente_check check (fuente in ('api', 'cache', 'contacto'));
create index if not exists idx_decolecta_log_numero on public.decolecta_consultas_log (tipo, numero);
comment on column public.decolecta_consultas_log.fuente is 'api = llamada real a Decolecta (consume) · cache = respondida desde decolecta_cache · contacto = se usaron los datos de un contacto ya registrado';

-- 2) Caché (datos públicos de SUNAT/RENIEC: compartida por todos los tenants; solo la escribe la Edge Function)
create table if not exists public.decolecta_cache (
  tipo          varchar     not null check (tipo in ('ruc', 'dni', 'tc')),
  clave         varchar     not null,
  respuesta     jsonb,
  status_http   integer     not null,
  consultado_at timestamptz not null default now(),
  primary key (tipo, clave)
);
alter table public.decolecta_cache enable row level security;
drop policy if exists decolecta_cache_select on public.decolecta_cache;
create policy decolecta_cache_select on public.decolecta_cache for select to authenticated using (true);
revoke all on public.decolecta_cache from anon;
revoke insert, update, delete on public.decolecta_cache from authenticated;
grant select on public.decolecta_cache to authenticated;

-- Semilla: lo ya guardado en tipos_cambio cuenta como caché de T.C.
insert into public.decolecta_cache (tipo, clave, respuesta, status_http, consultado_at)
select 'tc', t.fecha::text,
       jsonb_build_object('buy_price', t.compra, 'sell_price', t.venta, 'base_currency', coalesce(t.moneda, 'USD'), 'quote_currency', 'PEN', 'date', t.fecha),
       200, coalesce(t.created_at, now())
  from public.tipos_cambio t
 where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0
on conflict (tipo, clave) do nothing;

-- 3) Configuración de la cuenta (una fila)
create table if not exists public.decolecta_config (
  id                 integer primary key default 1 check (id = 1),
  limite_mensual     integer not null default 100,
  dia_corte          integer not null default 3 check (dia_corte between 1 and 28),
  dias_cache_ruc     integer not null default 30,
  horas_reintento_tc integer not null default 3,
  updated_at         timestamptz not null default now()
);
insert into public.decolecta_config (id) values (1) on conflict (id) do nothing;
alter table public.decolecta_config enable row level security;
drop policy if exists decolecta_config_select on public.decolecta_config;
drop policy if exists decolecta_config_update on public.decolecta_config;
create policy decolecta_config_select on public.decolecta_config for select to authenticated using (true);
create policy decolecta_config_update on public.decolecta_config for update to authenticated
  using ((select public.fn_tiene_rol('admin')) or (select public.mx_es_superadmin()))
  with check ((select public.fn_tiene_rol('admin')) or (select public.mx_es_superadmin()));
grant select, update on public.decolecta_config to authenticated;

-- 4a) Uso del ciclo (la cuenta Decolecta es UNA para todo el sistema: cuenta todos los tenants)
create or replace function public.decolecta_uso_ciclo(p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.decolecta_config%rowtype; hoy date := (now() at time zone 'America/Lima')::date;
        ini date; fin date; v_cons int; v_ahorro int; v_fall int; v_rep int; v_aj int; v_per text;
begin
  select * into c from public.decolecta_config where id = 1;
  c.limite_mensual := coalesce(c.limite_mensual, 100); c.dia_corte := coalesce(c.dia_corte, 3);
  ini := make_date(extract(year from hoy)::int, extract(month from hoy)::int, c.dia_corte);
  if hoy < ini then ini := (ini - interval '1 month')::date; end if;
  ini := (ini - make_interval(months => greatest(p_offset, 0)))::date;
  fin := (ini + interval '1 month')::date;
  v_per := to_char(ini, 'YYYY-MM');

  select count(*) filter (where consumio),
         count(*) filter (where not consumio),
         count(*) filter (where consumio and not exitosa)
    into v_cons, v_ahorro, v_fall
    from public.decolecta_consultas_log
   where created_at >= (ini::timestamp at time zone 'America/Lima') and created_at < (fin::timestamp at time zone 'America/Lima');
  select coalesce(sum(n - 1), 0) into v_rep from (
    select count(*) n from public.decolecta_consultas_log
     where consumio and created_at >= (ini::timestamp at time zone 'America/Lima') and created_at < (fin::timestamp at time zone 'America/Lima')
     group by tipo, numero having count(*) > 1) r;
  select coalesce(max(ajuste_manual), 0) into v_aj from public.decolecta_uso_ajuste where periodo = v_per;

  return jsonb_build_object(
    'periodo', v_per, 'desde', ini, 'hasta', fin - 1, 'limite', c.limite_mensual, 'dia_corte', c.dia_corte,
    'registradas', v_cons, 'ajuste', v_aj, 'usadas', v_cons + v_aj,
    'restantes', greatest(c.limite_mensual - v_cons - v_aj, 0),
    'porcentaje', least(100, round((v_cons + v_aj) * 100.0 / nullif(c.limite_mensual, 0))),
    'ahorradas', v_ahorro, 'fallidas', v_fall, 'repetidas', v_rep);
end $$;

-- 4b) Historial (admin / oficina; el superadmin ve todos los tenants)
create or replace function public.decolecta_historial(p_desde date, p_hasta date)
returns table (id bigint, creado timestamptz, tipo text, numero text, fuente text, consumio boolean, exitosa boolean,
               status_http int, resultado text, mensaje_error text, origen text, usuario text, tenant text)
language plpgsql stable security definer set search_path = public as $$
declare v_super boolean := public.mx_es_superadmin(); v_ten int := public.mx_tenant_id();
begin
  if not (v_super or public.fn_tiene_rol('admin', 'oficina')) then
    raise exception 'Solo administración ve el historial de Decolecta' using errcode = '42501';
  end if;
  return query
  select l.id, l.created_at, l.tipo::text, l.numero::text, l.fuente::text, l.consumio, l.exitosa, l.status_http, l.resultado,
         l.mensaje_error, l.origen_modulo::text, coalesce(u.nombre, u2.nombre, '—')::text, t.codigo::text
    from public.decolecta_consultas_log l
    left join public.users u on u.id = l.created_by
    left join public.users u2 on u2.auth_id = l.auth_id and l.created_by is null
    left join public.tenants t on t.id = l.tenant_id
   where l.created_at >= (p_desde::timestamp at time zone 'America/Lima')
     and l.created_at < ((p_hasta + 1)::timestamp at time zone 'America/Lima')
     and (v_super or l.tenant_id = v_ten)
   order by l.created_at desc
   limit 2000;
end $$;

-- Ajuste manual: permitir corregirlo desde la pantalla (solo admin/superadmin)
create or replace function public.decolecta_sincronizar(p_usadas_en_decolecta int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u jsonb;
begin
  if not (public.fn_tiene_rol('admin') or public.mx_es_superadmin()) then raise exception 'Solo el administrador' using errcode = '42501'; end if;
  if p_usadas_en_decolecta is null or p_usadas_en_decolecta < 0 then raise exception 'Número inválido'; end if;
  u := public.decolecta_uso_ciclo(0);
  insert into public.decolecta_uso_ajuste (periodo, ajuste_manual, limite_mensual, nota, updated_at)
  values (u->>'periodo', p_usadas_en_decolecta - (u->>'registradas')::int, (u->>'limite')::int,
          format('Sincronizado a mano: Decolecta indicaba %s usadas (%s)', p_usadas_en_decolecta, now()::date), now())
  on conflict (periodo) do update set ajuste_manual = excluded.ajuste_manual, nota = excluded.nota, updated_at = now();
  return public.decolecta_uso_ciclo(0);
end $$;

revoke all on function public.decolecta_uso_ciclo(int), public.decolecta_historial(date, date), public.decolecta_sincronizar(int) from public, anon;
grant execute on function public.decolecta_uso_ciclo(int), public.decolecta_historial(date, date), public.decolecta_sincronizar(int) to authenticated;

notify pgrst, 'reload schema';
commit;

select (select count(*) from public.decolecta_cache) as en_cache,
       (select dia_corte from public.decolecta_config) as dia_corte,
       public.decolecta_uso_ciclo(0) as ciclo;
