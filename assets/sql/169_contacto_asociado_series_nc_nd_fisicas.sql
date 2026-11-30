-- 169_contacto_asociado_series_nc_nd_fisicas.sql (2026-11-25)
-- 1) contacts.contacto_asociado_id: persona de contacto (otro contacto tipo cliente) de una razón social.
-- 2) Series por defecto de NC/ND: ahora una por (empresa, tipo, aplica_a, ELECTRÓNICA/FÍSICA), para poder tener
--    NC/ND de facturas electrónicas (FFFI…) y NC/ND de notas de venta físicas (NV01) como "por defecto" a la vez.
-- Una transacción. Idempotente.
begin;

alter table public.contacts add column if not exists contacto_asociado_id bigint references public.contacts(id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'contacts_asociado_no_self') then
    alter table public.contacts add constraint contacts_asociado_no_self check (contacto_asociado_id is null or contacto_asociado_id <> id);
  end if;
end $$;
create index if not exists idx_contacts_asociado on public.contacts (contacto_asociado_id) where contacto_asociado_id is not null;
comment on column public.contacts.contacto_asociado_id is 'Persona de contacto (otro contact, normalmente cliente) por la que se conoce a esta razón social.';

do $$ begin
  if to_regclass('public.series_documentos') is not null then
    drop index if exists public.ux_series_default_empresa;
    create unique index ux_series_default_empresa
      on public.series_documentos (empresa_id, tipo_documento, coalesce(aplica_a, ''), coalesce(es_cpe, true))
      where por_defecto;
  end if;
end $$;

commit;

select (select count(*) from information_schema.columns where table_name = 'contacts' and column_name = 'contacto_asociado_id') as columna_ok,
       (select count(*) from pg_indexes where indexname = 'ux_series_default_empresa') as indice_ok;
