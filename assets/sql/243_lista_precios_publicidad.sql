-- ============================================================================
-- 243 · LISTA DE PRECIOS PARA PUBLICIDAD (app móvil · CRM)                (2026-12-30)
--
-- Idea: la app arma una imagen publicitaria (lista de precios por categoría) a partir de las FAMILIAS de
-- lotes que ya existen en el ERP (66_familias_lotes.sql: "10/1 Spun colores", etc.) y de los precios de lista
-- del CRM (133_crm_precios_flete.sql: el precio de lista VIVE EN EL LOTE → lotes.precio_lista).
--
--   Categoría (SPUN, ALGODÓN…)  →  Línea (CRUDO, BLACK, COLORES)  →  Familia (10/1 Colores, 20/1 Colores…)
--
--   · familias.linea / familias.titulo / familias.orden_lista → cómo se ve cada familia en la lista (opcionales).
--   · crm_listas_borrador  → borrador por empresa + categoría (título, plantilla, filas con precio editado).
--   · movil_lista_base(empresa)   → familias con stock, precio vigente, costo y semáforo de margen (reusa crm_precios_sugeridos).
--   · movil_lista_guardar(...)    → guarda el borrador (+ línea/título de cada familia). NO toca precios del ERP.
--   · movil_lista_aplicar(...)    → botón «Aplicar»: escribe lotes.precio_lista de esas familias (igual que
--                                    crm_aplicar_precios) y limpia el precio manual del catálogo web para que gobierne el lote.
-- Solo gestores (admin / oficina), igual que el Panel CRM. Aislamiento por empresa/tenant. Idempotente.
-- Requiere: 66, 131, 133, 164/165.
-- ============================================================================
begin;

alter table public.familias add column if not exists linea       varchar;
alter table public.familias add column if not exists titulo      varchar;
alter table public.familias add column if not exists orden_lista integer;
comment on column public.familias.linea       is 'Sección en la lista de precios publicitaria (CRUDO, BLACK, COLORES…).';
comment on column public.familias.titulo      is 'Rótulo de la fila en la lista de precios (10/1, 20/1…).';
comment on column public.familias.orden_lista is 'Orden dentro de su línea en la lista de precios.';

create table if not exists public.crm_listas_borrador (
  id            bigint generated always as identity primary key,
  empresa_id    integer not null references public.empresa_config(id) on delete cascade,
  categoria_id  bigint  not null references public.categorias(id) on delete cascade,
  titulo        text,
  subtitulo     text,
  plantilla     text,
  filas         jsonb not null default '[]'::jsonb,   -- [{familia_id, linea, titulo, precio, preventa, visible, orden}]
  aplicado_at   timestamptz,
  updated_by    bigint references public.users(id) on delete set null,
  updated_at    timestamptz not null default now(),
  constraint crm_listas_borrador_uk unique (empresa_id, categoria_id)
);
alter table public.crm_listas_borrador enable row level security;
drop policy if exists crm_listas_sel on public.crm_listas_borrador;
create policy crm_listas_sel on public.crm_listas_borrador for select to authenticated using (public.fn_crm_gestor());
drop policy if exists mx_tenant_iso on public.crm_listas_borrador;
create policy mx_tenant_iso on public.crm_listas_borrador as restrictive for all to public
  using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
  with check (empresa_id = any ((select public.mx_empresas_ids())::int[]));
revoke all on public.crm_listas_borrador from anon, authenticated;
grant select on public.crm_listas_borrador to authenticated;

-- ── Base para armar la lista: familias con stock, por categoría ──────────────────────────────────
create or replace function public.movil_lista_base(p_empresa int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_moneda text := 'USD'; v_inc boolean := true; v_igv numeric := 18; v_res jsonb; v_sin jsonb;
begin
  if not public.fn_crm_gestor() then raise exception 'Solo administración puede armar la lista de precios.' using errcode = '42501'; end if;
  if p_empresa is null or not (p_empresa = any (public.mx_empresas_ids()::int[])) then raise exception 'Empresa no válida'; end if;

  select coalesce(c.moneda_precio::text, 'USD'), coalesce(c.igv_incluido, true) into v_moneda, v_inc
    from public.crm_config c where c.empresa_id = p_empresa;
  select coalesce(igv_porcentaje, 18) into v_igv from public.empresa_config where id = p_empresa;

  with ps as (select * from public.crm_precios_sugeridos(p_empresa, true)),
  fl as (
    select f.id as fam_id, f.nombre::text as fam_nombre, f.linea::text as linea, f.titulo::text as titulo, f.orden_lista,
           ps.categoria_id, ps.categoria, ps.stock_kg, ps.costo_total, ps.precio_actual, ps.margen_objetivo_pct, ps.margen_minimo_pct, ps.lote_id
      from ps
      join public.lotes l on l.id = ps.lote_id
      join public.familia_lotes x on x.item_id = l.item_id and x.numero_lote = l.numero_lote
      join public.familias f on f.id = x.familia_id and coalesce(f.activo, true)
  ),
  fam as (
    select fam_id, max(fam_nombre) as nombre, max(linea) as linea, max(titulo) as titulo, max(orden_lista) as orden_lista,
           (array_agg(categoria_id order by stock_kg desc nulls last))[1] as categoria_id,
           (array_agg(categoria order by stock_kg desc nulls last))[1] as categoria,
           sum(stock_kg) as stock_kg, count(*) as lotes,
           (array_agg(precio_actual order by stock_kg desc nulls last) filter (where precio_actual > 0))[1] as precio,
           sum(costo_total * stock_kg) filter (where costo_total is not null) / nullif(sum(stock_kg) filter (where costo_total is not null), 0) as costo,
           max(margen_objetivo_pct) as objetivo, max(margen_minimo_pct) as minimo
      from fl group by fam_id
  ),
  fm as (
    select fam.*, public.fn_crm_margen_calc(precio, costo, v_igv, v_inc) as margen
      from fam
  )
  select coalesce(jsonb_agg(c order by c->>'nombre'), '[]'::jsonb) into v_res from (
    select jsonb_build_object('id', categoria_id, 'nombre', categoria, 'familias', jsonb_agg(
             jsonb_build_object('familia_id', fam_id, 'nombre', nombre, 'linea', linea, 'titulo', titulo, 'orden', orden_lista,
               'stock_kg', round(stock_kg, 2), 'lotes', lotes, 'precio', precio, 'costo', round(costo, 4), 'margen', margen,
               'semaforo', public.fn_crm_semaforo(margen, objetivo, minimo), 'objetivo', objetivo, 'minimo', minimo)
             order by coalesce(orden_lista, 9999), nombre)) as c
      from fm
     group by categoria_id, categoria
  ) q;

  -- lotes con stock que no están en ninguna familia (aviso en la app)
  select jsonb_build_object('lotes', count(*), 'stock_kg', round(coalesce(sum(p.stock_kg), 0), 2)) into v_sin
    from public.crm_precios_sugeridos(p_empresa, true) p
    join public.lotes l on l.id = p.lote_id
   where not exists (select 1 from public.familia_lotes x where x.item_id = l.item_id and x.numero_lote = l.numero_lote);

  return jsonb_build_object('moneda', v_moneda, 'igv_incluido', v_inc, 'igv', v_igv, 'categorias', v_res, 'sin_familia', v_sin);
end $$;

-- ── Guardar borrador (no toca precios del ERP) ─────────────────────────────────────────────────────
create or replace function public.movil_lista_guardar(
  p_empresa int, p_categoria bigint, p_titulo text, p_subtitulo text, p_plantilla text, p_filas jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u bigint; f jsonb; v_n int := 0;
begin
  if not public.fn_crm_gestor() then raise exception 'Solo administración puede guardar la lista.' using errcode = '42501'; end if;
  if p_empresa is null or not (p_empresa = any (public.mx_empresas_ids()::int[])) then raise exception 'Empresa no válida'; end if;
  if p_filas is null or jsonb_typeof(p_filas) <> 'array' then raise exception 'Formato inválido'; end if;
  select id into u from public.users where auth_id = auth.uid() and coalesce(active, true) limit 1;

  insert into public.crm_listas_borrador (empresa_id, categoria_id, titulo, subtitulo, plantilla, filas, updated_by, updated_at)
  values (p_empresa, p_categoria, nullif(btrim(coalesce(p_titulo, '')), ''), nullif(btrim(coalesce(p_subtitulo, '')), ''),
          nullif(btrim(coalesce(p_plantilla, '')), ''), p_filas, u, now())
  on conflict (empresa_id, categoria_id) do update
     set titulo = excluded.titulo, subtitulo = excluded.subtitulo, plantilla = excluded.plantilla, filas = excluded.filas,
         updated_by = excluded.updated_by, updated_at = now();

  -- línea / rótulo / orden de cada familia quedan guardados en la familia (la próxima vez ya vienen puestos)
  for f in select * from jsonb_array_elements(p_filas) loop
    continue when (f->>'familia_id') is null;
    update public.familias fa set linea = nullif(btrim(coalesce(f->>'linea', '')), ''), titulo = nullif(btrim(coalesce(f->>'titulo', '')), ''),
           orden_lista = nullif(f->>'orden', '')::int
     where fa.id = (f->>'familia_id')::bigint
       and exists (select 1 from public.familia_lotes x join public.lotes l on l.item_id = x.item_id and l.numero_lote = x.numero_lote
                    where x.familia_id = fa.id and l.empresa_id = p_empresa);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'filas', v_n);
end $$;

-- ── Aplicar precios al ERP / catálogo web (el servidor decide; la app solo manda familia + precio) ────────
create or replace function public.movil_lista_aplicar(p_empresa int, p_categoria bigint, p_filas jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_moneda text := 'USD'; f jsonb; v_precio numeric; v_fam bigint; v_lotes int := 0; v_fams int := 0; v_n int;
begin
  if not public.fn_crm_gestor() then raise exception 'Solo administración puede cambiar precios.' using errcode = '42501'; end if;
  if p_empresa is null or not (p_empresa = any (public.mx_empresas_ids()::int[])) then raise exception 'Empresa no válida'; end if;
  if p_filas is null or jsonb_typeof(p_filas) <> 'array' then raise exception 'Formato inválido'; end if;
  select coalesce(moneda_precio::text, 'USD') into v_moneda from public.crm_config where empresa_id = p_empresa;
  v_moneda := coalesce(v_moneda, 'USD');

  for f in select * from jsonb_array_elements(p_filas) loop
    v_fam := nullif(f->>'familia_id', '')::bigint;
    v_precio := nullif(f->>'precio', '')::numeric;
    continue when v_fam is null or v_precio is null;
    if v_precio <= 0 or v_precio > 100000 then raise exception 'Precio fuera de rango en la familia %', v_fam; end if;

    with objetivo as (
      select l.id as lote_id, l.item_id
        from public.familia_lotes x
        join public.lotes l on l.item_id = x.item_id and l.numero_lote = x.numero_lote
       where x.familia_id = v_fam and l.empresa_id = p_empresa
         and coalesce((select sum(su.cantidad) from public.stock_ubicaciones su where su.lote_id = l.id), 0) > 0.0001
    ), up as (
      update public.lotes l set precio_lista = v_precio, precio_lista_moneda = v_moneda, precio_lista_at = now()
        from objetivo o where l.id = o.lote_id returning l.item_id
    ), cl as (
      update public.crm_catalogo_config cc set precio_lista = null
       where cc.empresa_id = p_empresa and cc.item_id in (select item_id from up) returning 1
    )
    select count(*) into v_n from up;
    if v_n > 0 then v_lotes := v_lotes + v_n; v_fams := v_fams + 1; end if;
  end loop;

  update public.crm_listas_borrador set aplicado_at = now() where empresa_id = p_empresa and categoria_id = p_categoria;
  return jsonb_build_object('ok', true, 'familias', v_fams, 'lotes', v_lotes, 'moneda', v_moneda);
end $$;

revoke all on function public.movil_lista_base(int), public.movil_lista_guardar(int, bigint, text, text, text, jsonb),
                       public.movil_lista_aplicar(int, bigint, jsonb) from public, anon;
grant execute on function public.movil_lista_base(int), public.movil_lista_guardar(int, bigint, text, text, text, jsonb),
                          public.movil_lista_aplicar(int, bigint, jsonb) to authenticated;
notify pgrst, 'reload schema';

commit;

select proname from pg_proc where proname in ('movil_lista_base', 'movil_lista_guardar', 'movil_lista_aplicar') order by 1;
