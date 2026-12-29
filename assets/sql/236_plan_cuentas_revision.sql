-- 236_plan_cuentas_revision.sql  (2026-12-29)
-- Área de revisión previa del plan de cuentas: el Excel entra acá, se sanea en
-- el visor, y recién cuando no quedan observaciones se aplica a plan_cuentas.
--
-- POR QUÉ UNA TABLA APARTE Y NO plan_cuentas DIRECTO
--   plan_cuentas tiene índice único (empresa_id, codigo). Un código repetido no
--   puede entrar: una de las dos filas se perdería en silencio y nunca se vería
--   en el visor para corregirla. Acá el código NO es único a propósito — es
--   justamente lo que hay que poder ver y resolver.
--
--   Además plan_cuentas es el plan oficial: lo usan los asientos, config_cuentas
--   y los reportes. Un plan a medio sanear no debe tocarlo.
--
-- LO QUE NO HACE
--   No toca plan_cuentas ni ninguna tabla existente. Solo crea una tabla nueva.
--
-- VERIFICACIÓN: el SELECT del final debe devolver la tabla creada, con RLS
-- activo y 0 filas.

begin;

-- ══ 0) Preflight ═══════════════════════════════════════════════════════════
do $$ begin
  if to_regclass('public.plan_cuentas') is null then
    raise exception 'No existe public.plan_cuentas';
  end if;
  if to_regprocedure('public.mx_empresas_ids()') is null then
    raise exception 'Falta correr el SQL de tenants (164/165)';
  end if;
end $$;

-- ══ 1) La tabla ════════════════════════════════════════════════════════════
create table if not exists public.plan_cuentas_revision (
  id                   bigserial primary key,
  empresa_id           bigint  not null references public.empresa_config(id) on delete cascade,
  tenant_id            bigint,

  -- orden original del archivo: para volver a la fila del Excel si hace falta
  fila                 integer,

  -- lo que trae el archivo
  codigo               text    not null,
  nivel                integer,
  codigo_padre         text,
  nombre               text    not null,
  moneda               text,
  tipo                 text,
  categoria_elemento   text,
  diario_destino       text,
  cuenta_destino_debe  text,
  denominacion_debe    text,
  cuenta_destino_haber text,
  denominacion_haber   text,

  -- lo que agrega el saneamiento
  codigo_original      text,          -- si se renumeró, de dónde venía
  resuelto             boolean not null default false,
  nota                 text,

  origen_archivo       text,
  cargado_en           timestamptz not null default now(),
  actualizado_en       timestamptz not null default now()
);

-- A PROPÓSITO sin unique sobre (empresa_id, codigo): los duplicados tienen que
-- poder convivir acá para poder resolverlos.
create index if not exists idx_pcrev_empresa        on public.plan_cuentas_revision (empresa_id);
create index if not exists idx_pcrev_empresa_codigo on public.plan_cuentas_revision (empresa_id, codigo);
create index if not exists idx_pcrev_padre          on public.plan_cuentas_revision (empresa_id, codigo_padre);

-- ══ 2) tenant_id automático, igual que el resto ════════════════════════════
do $$ begin
  if to_regprocedure('public.mx_tenant_default()') is not null then
    execute $f$
      alter table public.plan_cuentas_revision
        alter column tenant_id set default public.mx_tenant_default()
    $f$;
  end if;
end $$;

update public.plan_cuentas_revision r
   set tenant_id = e.tenant_id
  from public.empresa_config e
 where e.id = r.empresa_id and r.tenant_id is null;

-- ══ 3) actualizado_en ══════════════════════════════════════════════════════
create or replace function public.fn_pcrev_touch() returns trigger
language plpgsql as $$
begin
  new.actualizado_en := now();
  return new;
end $$;

drop trigger if exists tg_pcrev_touch on public.plan_cuentas_revision;
create trigger tg_pcrev_touch before update on public.plan_cuentas_revision
  for each row execute function public.fn_pcrev_touch();

-- ══ 4) RLS — mismo patrón que plan_cuentas ═════════════════════════════════
alter table public.plan_cuentas_revision enable row level security;

drop policy if exists pcrev_todo on public.plan_cuentas_revision;
create policy pcrev_todo on public.plan_cuentas_revision
  for all using (true) with check (true);

drop policy if exists mx_tenant_iso on public.plan_cuentas_revision;
create policy mx_tenant_iso on public.plan_cuentas_revision
  as restrictive for all
  using      (empresa_id = any (public.mx_empresas_ids()))
  with check (empresa_id = any (public.mx_empresas_ids()));

commit;

-- ══ VERIFICACIÓN ═══════════════════════════════════════════════════════════
select set_config('app.tenant_id','1',false);

select 'tabla'     as que,
       (select count(*)::text from public.plan_cuentas_revision)                    as filas,
       (select relrowsecurity::text from pg_class
         where oid = 'public.plan_cuentas_revision'::regclass)                      as rls_activo,
       (select count(*)::text from pg_policies
         where tablename = 'plan_cuentas_revision')                                 as politicas,
       (select count(*)::text from information_schema.columns
         where table_name = 'plan_cuentas_revision')                                as columnas;
