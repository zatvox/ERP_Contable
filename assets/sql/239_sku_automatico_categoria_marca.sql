-- ============================================================================
-- 239 · SKU AUTOMÁTICO  =  CATEGORÍA(3) + MARCA(2) - CORRELATIVO(4)     (2026-12-29)
--
-- Ejemplo: categoría Lubricantes = 001, marca Shell = 01  →  00101-0001, 00101-0002…
--          sin marca → 00100-0001 · otra marca (02) → 00102-0001 (su propio correlativo)
--
-- Reglas
--   · Cada categoría/marca recibe SOLA su código numérico, correlativo POR TENANT
--     (categorías: 001, 002…; marcas: 01, 02…). El código se puede editar a mano.
--   · Un correlativo por combinación (tenant, categoría, marca). Se toma en la BD de forma
--     atómica: dos personas creando a la vez nunca repiten SKU.
--   · Si items.sku llega vacío, un trigger BEFORE INSERT lo arma. Así TODA vía de alta
--     (Crear y usar, modal rápido, Inventario, importador, app móvil) queda cubierta
--     sin tocar cada formulario. Un SKU escrito a mano se respeta tal cual.
--   · El SKU es identidad: NO cambia si luego se edita la categoría o la marca del producto.
--   · Los SKU actuales (SPUN-10-1-RW, etc.) no se tocan.
--   · «00» está reservado para «sin marca»; las marcas arrancan en 01.
-- Idempotente. Antes de correrlo en producción conviene un respaldo de categorias/marcas/items.
-- ============================================================================
begin;

-- 1) Código en categorías y marcas ----------------------------------------------------------------
alter table public.categorias add column if not exists codigo varchar;
alter table public.marcas     add column if not exists codigo varchar;
comment on column public.categorias.codigo is 'Código numérico de 3 dígitos (001…) por tenant. Primer tramo del SKU automático.';
comment on column public.marcas.codigo     is 'Código numérico de 2 dígitos (01…) por tenant; 00 = sin marca. Segundo tramo del SKU automático.';

-- Asigna el siguiente código libre del tenant a quien no lo tenga (alta nueva)
create or replace function public.trg_catalogo_codigo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ancho int := tg_argv[0]::int; v_max int;
begin
  if new.codigo is not null and btrim(new.codigo) <> '' then new.codigo := btrim(new.codigo); return new; end if;
  perform pg_advisory_xact_lock(hashtext(tg_table_name || ':' || coalesce(new.tenant_id, 0)::text));
  execute format('select coalesce(max(codigo::int), 0) from public.%I where tenant_id is not distinct from $1 and codigo ~ ''^[0-9]+$''', tg_table_name)
    into v_max using new.tenant_id;
  new.codigo := lpad((v_max + 1)::text, v_ancho, '0');
  return new;
end $$;

drop trigger if exists categorias_codigo_auto on public.categorias;
create trigger categorias_codigo_auto before insert on public.categorias
  for each row execute function public.trg_catalogo_codigo(3);
drop trigger if exists marcas_codigo_auto on public.marcas;
create trigger marcas_codigo_auto before insert on public.marcas
  for each row execute function public.trg_catalogo_codigo(2);

-- Relleno de lo que ya existe (por tenant, en orden de creación). Se respeta cualquier código previo.
do $$
declare t int; n int; r record;
begin
  for t in select distinct tenant_id from public.categorias loop
    select coalesce(max(codigo::int), 0) into n from public.categorias where tenant_id is not distinct from t and codigo ~ '^[0-9]+$';
    for r in select id from public.categorias where tenant_id is not distinct from t and (codigo is null or btrim(codigo) = '') order by id loop
      n := n + 1; update public.categorias set codigo = lpad(n::text, 3, '0') where id = r.id;
    end loop;
  end loop;
  for t in select distinct tenant_id from public.marcas loop
    select coalesce(max(codigo::int), 0) into n from public.marcas where tenant_id is not distinct from t and codigo ~ '^[0-9]+$';
    for r in select id from public.marcas where tenant_id is not distinct from t and (codigo is null or btrim(codigo) = '') order by id loop
      n := n + 1; update public.marcas set codigo = lpad(n::text, 2, '0') where id = r.id;
    end loop;
  end loop;
end $$;

-- El código no se repite dentro del tenant
create unique index if not exists categorias_tenant_codigo_uk on public.categorias (tenant_id, codigo) where codigo is not null;
create unique index if not exists marcas_tenant_codigo_uk     on public.marcas     (tenant_id, codigo) where codigo is not null;

-- 2) Contador de correlativos por (tenant, categoría, marca) --------------------------------------
create table if not exists public.sku_secuencias (
  tenant_id    int    not null,
  categoria_id bigint not null,
  marca_id     bigint not null default 0,      -- 0 = sin marca
  ultimo       int    not null default 0,
  primary key (tenant_id, categoria_id, marca_id)
);
alter table public.sku_secuencias enable row level security;   -- sin políticas: solo las funciones SECURITY DEFINER lo tocan
revoke all on public.sku_secuencias from anon, authenticated;

-- 3) Generador de SKU -----------------------------------------------------------------------------
create or replace function public.fn_generar_sku(p_tenant int, p_categoria_id bigint, p_marca_id bigint)
returns text language plpgsql security definer set search_path = public as $$
declare v_cat text; v_mar text := '00'; v_n int; v_sku text; v_pref text; v_t int := coalesce(p_tenant, 0);
begin
  select codigo into v_cat from public.categorias where id = p_categoria_id;
  v_cat := lpad(coalesce(nullif(btrim(v_cat), ''), '0'), 3, '0');
  if p_marca_id is not null then
    select lpad(coalesce(nullif(btrim(codigo), ''), '0'), 2, '0') into v_mar from public.marcas where id = p_marca_id;
    v_mar := coalesce(v_mar, '00');
  end if;
  v_pref := v_cat || v_mar;
  loop
    insert into public.sku_secuencias (tenant_id, categoria_id, marca_id, ultimo)
    values (v_t, coalesce(p_categoria_id, 0), coalesce(p_marca_id, 0), 1)
    on conflict (tenant_id, categoria_id, marca_id) do update set ultimo = public.sku_secuencias.ultimo + 1
    returning ultimo into v_n;
    v_sku := v_pref || '-' || lpad(v_n::text, 4, '0');
    exit when not exists (select 1 from public.items where sku = v_sku and tenant_id is not distinct from p_tenant);  -- salta SKU ya usados a mano
  end loop;
  return v_sku;
end $$;
revoke all on function public.fn_generar_sku(int, bigint, bigint) from public, anon, authenticated;

-- Vista previa para los formularios («SKU automático: 00101-0004»). No consume el número.
create or replace function public.fn_preview_sku(p_categoria_id bigint, p_marca_id bigint)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_t int := public.mx_tenant_id(); v_cat text; v_mar text := '00'; v_n int;
begin
  select codigo into v_cat from public.categorias where id = p_categoria_id and tenant_id is not distinct from v_t;
  v_cat := lpad(coalesce(nullif(btrim(v_cat), ''), '0'), 3, '0');
  if p_marca_id is not null then
    select lpad(coalesce(nullif(btrim(codigo), ''), '0'), 2, '0') into v_mar from public.marcas where id = p_marca_id and tenant_id is not distinct from v_t;
    v_mar := coalesce(v_mar, '00');
  end if;
  select coalesce(ultimo, 0) + 1 into v_n from public.sku_secuencias
   where tenant_id = coalesce(v_t, 0) and categoria_id = coalesce(p_categoria_id, 0) and marca_id = coalesce(p_marca_id, 0);
  return v_cat || v_mar || '-' || lpad(coalesce(v_n, 1)::text, 4, '0');
end $$;
grant execute on function public.fn_preview_sku(bigint, bigint) to authenticated;

-- 4) Trigger en items: SKU vacío → automático ----------------------------------------------------
create or replace function public.trg_items_sku_auto() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.sku is null or btrim(new.sku) = '' then
    new.sku := public.fn_generar_sku(new.tenant_id, new.categoria_id, new.marca_id);
  else
    new.sku := btrim(new.sku);
  end if;
  return new;
end $$;
drop trigger if exists items_sku_auto on public.items;
create trigger items_sku_auto before insert on public.items
  for each row execute function public.trg_items_sku_auto();

commit;

-- ── Verificación (corre esto después) ────────────────────────────────────────────────────────────
-- select tenant_id, codigo, nombre from public.categorias order by tenant_id, codigo;
-- select tenant_id, codigo, nombre from public.marcas     order by tenant_id, codigo;
-- select public.fn_preview_sku((select id from public.categorias order by id limit 1), null);
--
-- ── OPCIONAL: darle SKU automático a los ítems que hoy no tienen (no toca los que ya tienen SKU) ──
-- update public.items set sku = public.fn_generar_sku(tenant_id, categoria_id, marca_id) where sku is null or btrim(sku) = '';
