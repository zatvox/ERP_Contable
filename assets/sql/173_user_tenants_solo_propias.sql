-- 173_user_tenants_solo_propias.sql (2026-11-25) — cada cuenta ve solo SUS accesos.
-- El panel del superadmin y el selector de tenants leen por funciones security definer (panel_tenants, mis_tenants), no por esta tabla.
begin;
drop policy if exists user_tenants_select on public.user_tenants;
create policy user_tenants_select on public.user_tenants for select to authenticated
  using (auth_id = auth.uid());
commit;

select count(*) as politicas_ok from pg_policies
 where schemaname='public' and tablename='user_tenants' and policyname='user_tenants_select' and qual not ilike '%superadmin%';
