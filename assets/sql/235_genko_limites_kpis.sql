-- ============================================================================
-- 235 · Genko: conversación, categoría, KPIs y brechas del manual
-- Correr ANTES de desplegar genko-soporte. Idempotente; no borra datos.
-- ============================================================================
alter table public.genko_chat add column if not exists conversacion_id text;
alter table public.genko_chat add column if not exists turno int;
alter table public.genko_chat add column if not exists categoria text
  check (categoria in ('consulta','incidencia','desarrollo','fuera'));
alter table public.genko_chat add column if not exists revisado boolean not null default false;
create index if not exists ix_genko_chat_fecha on public.genko_chat(creado_en desc);

create or replace function public.genko_tokens_mes() returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(coalesce(tokens_in,0) + coalesce(tokens_out,0)), 0)::bigint
    from public.genko_chat
   where creado_en >= date_trunc('month', now() at time zone 'America/Lima') at time zone 'America/Lima'
$$;
revoke all on function public.genko_tokens_mes() from public, anon, authenticated;
grant execute on function public.genko_tokens_mes() to service_role;

-- Dudas que el manual no resolvió (materia prima para mejorarlo)
create or replace view public.genko_brechas with (security_invoker = on) as
  select id, creado_en, pagina, categoria, pregunta, respuesta, sin_respuesta, util
    from public.genko_chat
   where tipo = 'chat' and not revisado and (sin_respuesta or util is false)
   order by creado_en desc;

-- KPIs por mes del agente
create or replace view public.genko_kpis with (security_invoker = on) as
  with c as (
    select coalesce(conversacion_id, id::text) as conv,
           to_char(min(creado_en) at time zone 'America/Lima', 'YYYY-MM') as mes,
           count(*) as turnos,
           bool_or(sin_respuesta) as sin_resp,
           bool_or(util is false) as no_util,
           sum(coalesce(tokens_in,0) + coalesce(tokens_out,0)) as tokens
      from public.genko_chat
     where tipo = 'chat' and respuesta is not null and categoria is distinct from 'fuera'
     group by 1)
  select mes, count(*) as conversaciones,
         round(avg(turnos), 2) as interacciones_promedio,
         round(100.0 * count(*) filter (where turnos = 1 and not sin_resp and not no_util) / count(*), 1) as pct_resuelto_al_primer_contacto,
         round(100.0 * count(*) filter (where sin_resp) / count(*), 1) as pct_sin_manual,
         round(100.0 * count(*) filter (where no_util) / count(*), 1) as pct_no_util,
         sum(tokens) as tokens
    from c group by mes order by mes desc;

grant select on public.genko_brechas, public.genko_kpis to authenticated;
notify pgrst, 'reload schema';

select * from public.genko_brechas limit 50;
