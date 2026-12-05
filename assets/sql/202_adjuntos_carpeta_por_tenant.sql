-- ============================================================================
-- 202_adjuntos_carpeta_por_tenant.sql  (2026-12-04)
-- ARCHIVOS ADJUNTOS AISLADOS POR TENANT (bucket `tesoreria-adjuntos`: vouchers, recibos, CRE, facturas,
-- documentos de importación, gastos, vouchers de la app…).
--
-- Antes (SQL 60): cualquier usuario autenticado podía leer/subir/borrar CUALQUIER archivo del bucket.
-- Ahora:
--   · SUBIR: solo dentro de la carpeta de tu tenant →  t<tenant_id>/<entidad>-<id>/<archivo>
--   · VER / BORRAR / REEMPLAZAR: archivos de tu carpeta  o  archivos registrados en `adjuntos`
--     que TU tenant puede ver (la tabla `adjuntos` ya tiene RLS por tenant desde el 165).
--     Así los archivos antiguos (sin carpeta de tenant) siguen abriéndose sin moverlos,
--     pero solo para el tenant dueño del registro.
--   · Un archivo suelto antiguo sin registro en `adjuntos` deja de ser visible (era basura huérfana).
--
-- Solo cambia políticas (no mueve ni borra archivos, no escribe datos de negocio). Idempotente.
-- Respaldo de las políticas anteriores en respaldo.storage_politicas_20261204.
-- Requiere: 60 (bucket), 165 (RLS de adjuntos por tenant), 164 (mx_tenant_id).
-- Código que acompaña: web supabase-data.js (subirAdjuntos) y app lib/cobranza.ts suben ya con t<tenant>/.
-- ============================================================================
begin;

-- Búsqueda rápida del archivo en `adjuntos` (la usa la política de lectura)
create index if not exists idx_adjuntos_path on public.adjuntos (path);

-- Respaldo de las políticas actuales del bucket y borrado (cualquier nombre que tengan)
create schema if not exists respaldo;
create table if not exists respaldo.storage_politicas_20261204 as
  select policyname, cmd, roles::text as roles, qual, with_check, now() as guardado
    from pg_policies where schemaname = 'storage' and tablename = 'objects' and false;
do $$
declare r record;
begin
  for r in select policyname, cmd, roles::text as roles, qual, with_check
             from pg_policies
            where schemaname = 'storage' and tablename = 'objects'
              and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ilike '%tesoreria-adjuntos%'
              and policyname not like 'adj_tenant_%' loop
    insert into respaldo.storage_politicas_20261204 values (r.policyname, r.cmd, r.roles, r.qual, r.with_check, now());
    execute format('drop policy %I on storage.objects', r.policyname);
  end loop;
end $$;

-- Carpeta del tenant actual: 't' || id
drop policy if exists adj_tenant_ver     on storage.objects;
drop policy if exists adj_tenant_subir   on storage.objects;
drop policy if exists adj_tenant_editar  on storage.objects;
drop policy if exists adj_tenant_borrar  on storage.objects;

create policy adj_tenant_ver on storage.objects for select to authenticated
  using (bucket_id = 'tesoreria-adjuntos' and (
           (storage.foldername(name))[1] = 't' || (select public.mx_tenant_id())
           or exists (select 1 from public.adjuntos a where a.path = storage.objects.name)));

create policy adj_tenant_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'tesoreria-adjuntos' and (storage.foldername(name))[1] = 't' || (select public.mx_tenant_id()));

create policy adj_tenant_editar on storage.objects for update to authenticated
  using (bucket_id = 'tesoreria-adjuntos' and (
           (storage.foldername(name))[1] = 't' || (select public.mx_tenant_id())
           or exists (select 1 from public.adjuntos a where a.path = storage.objects.name)))
  with check (bucket_id = 'tesoreria-adjuntos' and (storage.foldername(name))[1] = 't' || (select public.mx_tenant_id()));

create policy adj_tenant_borrar on storage.objects for delete to authenticated
  using (bucket_id = 'tesoreria-adjuntos' and (
           (storage.foldername(name))[1] = 't' || (select public.mx_tenant_id())
           or exists (select 1 from public.adjuntos a where a.path = storage.objects.name)));

-- La web/app piden su número de tenant para armar la carpeta
grant execute on function public.mx_tenant_id() to authenticated;

commit;

-- ── Verificación ─────────────────────────────────────────────────────────────
select 'políticas del bucket' as que, string_agg(policyname || ' (' || cmd || ')', ', ' order by policyname) as valor
  from pg_policies where schemaname = 'storage' and tablename = 'objects'
   and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ilike '%tesoreria-adjuntos%'
union all
select 'políticas anteriores respaldadas', count(*)::text from respaldo.storage_politicas_20261204
union all
-- ¡Ojo! Una política GENERAL (sin bucket) sobre storage.objects anularía el aislamiento: debe salir 0
select 'políticas generales sin bucket (debe ser 0)', count(*)::text
  from pg_policies where schemaname = 'storage' and tablename = 'objects'
   and coalesce(qual, '') || coalesce(with_check, '') not ilike '%bucket_id%';
-- Esperado: adj_tenant_borrar, adj_tenant_editar, adj_tenant_subir, adj_tenant_ver · respaldadas 4 · generales 0
