-- ============================================================
-- 231 · RUBROS — catálogo compartido filtrado por tipo de empresa
--
-- Problema: items y contacts son del TENANT, no de la empresa.
-- Una ferretería y una empresa de servicios en el mismo tenant
-- ven el mismo catálogo, y eso ensucia los selectores.
--
-- Diseño:
--   · La EMPRESA tiene un rubro (uno).
--   · El ITEM tiene rubros[] (varios): un cable es ferretería Y construcción.
--   · rubros[] VACÍO = aparece en TODAS las empresas.
--     Ahí viven los genéricos: flete, servicio, embalaje, redondeo.
--   · El filtro es un valor por defecto, NO una cárcel: la UI deja
--     "ver todos". El día que el ferretero venda un servicio, no se
--     le puede bloquear.
-- ============================================================

-- ---------- 1 · Catálogo de rubros ----------
create table if not exists public.rubros (
  codigo      varchar primary key,
  nombre      varchar not null,
  orden       int     not null default 100,
  activo      boolean not null default true
);

insert into public.rubros (codigo, nombre, orden) values
  ('ferreteria',    'Ferretería',                10),
  ('textil',        'Textil y confección',       20),
  ('alimentos',     'Alimentos y bebidas',       30),
  ('quimicos',      'Químicos e insumos',        40),
  ('autopartes',    'Autopartes y repuestos',    50),
  ('construccion',  'Construcción',              60),
  ('distribucion',  'Distribución y consumo',    70),
  ('servicios',     'Servicios',                 80),
  ('salud',         'Salud y bienestar',         90),
  ('otros',         'Otros',                    999)
on conflict (codigo) do nothing;

-- ---------- 2 · La empresa declara su rubro ----------
alter table public.empresa_config
  add column if not exists rubro varchar references public.rubros(codigo);

comment on column public.empresa_config.rubro is
  'Rubro de la empresa. Filtra por defecto el catálogo compartido de items.';

-- ---------- 3 · El item puede pertenecer a varios rubros ----------
alter table public.items
  add column if not exists rubros varchar[] not null default '{}';

comment on column public.items.rubros is
  'Rubros a los que pertenece. VACÍO = visible en todas las empresas (genéricos: flete, servicio, embalaje).';

-- índice GIN: el filtro por rubro es la consulta más frecuente del selector
create index if not exists items_rubros_idx on public.items using gin (rubros);

-- Integridad: cada código de rubros[] debe existir en el catálogo
create or replace function public.fn_items_rubros_validos()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  invalido varchar;
begin
  if new.rubros is null then new.rubros := '{}'; end if;
  select r into invalido
  from unnest(new.rubros) r
  where not exists (select 1 from public.rubros x where x.codigo = r)
  limit 1;
  if invalido is not null then
    raise exception 'Rubro "%" no existe en el catálogo de rubros.', invalido;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_items_rubros on public.items;
create trigger trg_items_rubros
  before insert or update of rubros on public.items
  for each row execute function public.fn_items_rubros_validos();

-- ---------- 4 · La consulta que usa el selector de productos ----------
-- Devuelve los items visibles para una empresa: los de su rubro
-- MÁS los genéricos (rubros vacío). Con todos = true, devuelve todo.
create or replace function public.fn_items_por_empresa(
  p_empresa bigint,
  p_todos   boolean default false
)
returns setof public.items
language sql
stable
security invoker
set search_path = public
as $$
  select i.*
  from public.items i
  where i.activo
    and (
      p_todos
      or cardinality(i.rubros) = 0                 -- genérico: siempre visible
      or exists (
           select 1 from public.empresa_config e
           where e.id = p_empresa
             and (e.rubro is null or e.rubro = any (i.rubros))
         )
    )
  order by i.nombre;
$$;

grant execute on function public.fn_items_por_empresa(bigint, boolean) to authenticated;

-- ---------- 5 · Plantillas de arranque por rubro ----------
-- Al crear una empresa nueva y elegir su rubro, se le ofrece precargar
-- items típicos. Esto es lo que acelera el alta de un cliente nuevo.
create table if not exists public.rubro_plantilla_items (
  id            bigint generated always as identity primary key,
  rubro         varchar not null references public.rubros(codigo) on delete cascade,
  sku           varchar,
  nombre        varchar not null,
  tipo_item     varchar not null default 'mercaderia'
                  check (tipo_item in ('mercaderia','servicio','otro')),
  unidad_medida varchar not null default 'UND',
  categoria     varchar,
  orden         int     not null default 100
);
create index if not exists rubro_plantilla_items_rubro_idx
  on public.rubro_plantilla_items (rubro, orden);

alter table public.rubros                enable row level security;
alter table public.rubro_plantilla_items enable row level security;

drop policy if exists rubros_lee on public.rubros;
create policy rubros_lee on public.rubros
  for select to authenticated using (true);

drop policy if exists rubro_plantilla_lee on public.rubro_plantilla_items;
create policy rubro_plantilla_lee on public.rubro_plantilla_items
  for select to authenticated using (true);
