-- ============================================================================
-- 232 · Genko IA — registro de preguntas al asistente (2026-12-28)
-- ============================================================================
-- Requiere 221 (mx_es_desarrollador). Idempotente, no toca datos existentes.
-- Solo la Edge Function (service role) inserta: el navegador no puede falsear
-- el registro ni saltarse el límite diario.
begin;

create table if not exists public.genko_chat (
  id            bigserial primary key,
  user_id       bigint references public.users(id) on delete set null,
  tenant_id     int,
  pagina        text,
  tipo          text not null default 'chat' check (tipo in ('chat','borrador')),
  pregunta      text not null,
  respuesta     text,
  sin_respuesta boolean not null default false,
  util          boolean,
  proveedor     text,
  modelo        text,
  tokens_in     int,
  tokens_out    int,
  creado_en     timestamptz not null default now()
);
create index if not exists ix_genko_chat_user on public.genko_chat(user_id, creado_en desc);

alter table public.genko_chat enable row level security;
drop policy if exists genko_chat_select on public.genko_chat;
create policy genko_chat_select on public.genko_chat for select to authenticated
  using (public.mx_es_desarrollador()
         or user_id = (select id from public.users where auth_id = auth.uid() and active limit 1));

create or replace function public.genko_valorar(p_id bigint, p_ok boolean) returns void
language sql security definer set search_path = public as $$
  update public.genko_chat set util = p_ok
   where id = p_id and user_id = (select id from public.users where auth_id = auth.uid() and active limit 1)
$$;
revoke all on function public.genko_valorar(bigint, boolean) from public, anon;
grant execute on function public.genko_valorar(bigint, boolean) to authenticated;

commit;

select 'genko_chat' as tabla, count(*) from public.genko_chat;
