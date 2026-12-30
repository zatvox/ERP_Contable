-- ============================================================================
-- 242 · INVENTARIO FÍSICO POR LOTE + FOTO DE ETIQUETA (app móvil)        (2026-12-30)
--
-- Qué hace
--   · lote_conteos   → cada conteo físico: unidades × peso por unidad = kg físicos, junto al stock del
--                       sistema en ESE momento (de la zona contada). SOLO REGISTRO: no mueve kardex ni stock.
--   · lote_etiquetas → fotos de la etiqueta de cada lote (por lote_id). La más reciente es la vigente;
--                       sirve para reconocer la mercadería en conteos futuros (las etiquetas se parecen).
--   · movil_conteo_registrar(...)  → guarda el conteo; el stock del sistema lo calcula el SERVIDOR
--                       (stock_ubicaciones), el celular no puede falsearlo. Roles: admin, oficina, almacén.
--   · movil_etiqueta_registrar(...) → registra la foto ya subida al bucket tesoreria-adjuntos
--                       (carpeta t<tenant>/lote-etiqueta-<lote>/, que ya permite el SQL 202).
-- Aislamiento: RLS restrictiva por empresa (mismo criterio que el 165). Idempotente. No escribe datos de negocio.
-- Requiere: 164/165 (tenants), 176 (ubicaciones/stock_ubicaciones), 202 (bucket por tenant).
-- ============================================================================
begin;

create table if not exists public.lote_conteos (
  id               bigint generated always as identity primary key,
  empresa_id       integer not null references public.empresa_config(id) on delete cascade,
  lote_id          bigint  not null references public.lotes(id) on delete cascade,
  ubicacion_id     bigint  references public.ubicaciones(id) on delete set null,   -- zona contada (null = todo el lote)
  fecha            date    not null default ((now() at time zone 'America/Lima')::date),
  unidades_fisicas numeric not null check (unidades_fisicas >= 0),
  peso_unidad      numeric not null check (peso_unidad > 0),
  kg_fisico        numeric generated always as (round(unidades_fisicas * peso_unidad, 3)) stored,
  unidades_sistema numeric,
  kg_sistema       numeric not null,
  nota             text,
  usuario_id       bigint  references public.users(id) on delete set null,
  created_at       timestamptz not null default now()
);
create index if not exists idx_lote_conteos_lote on public.lote_conteos (lote_id, created_at desc);
comment on table public.lote_conteos is 'Conteos físicos por lote (app móvil). Solo registro: no ajusta stock ni kardex.';

create table if not exists public.lote_etiquetas (
  id          bigint generated always as identity primary key,
  empresa_id  integer not null references public.empresa_config(id) on delete cascade,
  lote_id     bigint  not null references public.lotes(id) on delete cascade,
  path        text    not null,
  usuario_id  bigint  references public.users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists idx_lote_etiquetas_lote on public.lote_etiquetas (lote_id, created_at desc);
comment on table public.lote_etiquetas is 'Fotos de la etiqueta de cada lote (bucket tesoreria-adjuntos, carpeta t<tenant>/lote-etiqueta-<lote>/). La más reciente es la vigente.';

-- RLS: lectura para autenticados dentro de su tenant/empresas; escritura SOLO por las funciones de abajo
do $$ declare t text; begin
  foreach t in array array['lote_conteos', 'lote_etiquetas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_sel', t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_sel', t);
    execute format('drop policy if exists mx_tenant_iso on public.%I', t);
    execute format('create policy mx_tenant_iso on public.%I as restrictive for all to public
       using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
       with check (empresa_id = any ((select public.mx_empresas_ids())::int[]))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- ── Registrar un conteo ──────────────────────────────────────────────────────────────────────────
create or replace function public.movil_conteo_registrar(
  p_lote bigint, p_ubicacion bigint, p_unidades numeric, p_peso numeric, p_nota text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  u record; v_emp int; v_kg numeric; v_und numeric; v_id bigint; v_fis numeric;
begin
  select id, coalesce(role, '') as rol into u from public.users where auth_id = auth.uid() and coalesce(active, true) limit 1;
  if u.id is null then raise exception 'Sesión no válida'; end if;
  if u.rol not in ('admin', 'oficina', 'almacen') then raise exception 'Tu rol no puede registrar inventario físico'; end if;

  select empresa_id into v_emp from public.lotes where id = p_lote;
  if v_emp is null or not (v_emp = any (public.mx_empresas_ids()::int[])) then raise exception 'Lote no encontrado'; end if;
  if p_unidades is null or p_unidades < 0 then raise exception 'Escribe las unidades contadas (0 o más)'; end if;
  if p_peso is null or p_peso <= 0 then raise exception 'Escribe el peso por unidad (mayor que 0)'; end if;

  -- stock del sistema de la zona contada (o de todo el lote si no se indica zona)
  select coalesce(sum(s.cantidad), 0), coalesce(sum(coalesce(s.cantidad_unidades, 0)), 0)
    into v_kg, v_und
    from public.stock_ubicaciones s
   where s.lote_id = p_lote and (p_ubicacion is null or s.ubicacion_id = p_ubicacion);

  insert into public.lote_conteos (empresa_id, lote_id, ubicacion_id, unidades_fisicas, peso_unidad, unidades_sistema, kg_sistema, nota, usuario_id)
  values (v_emp, p_lote, p_ubicacion, p_unidades, p_peso, round(v_und, 2), round(v_kg, 3), nullif(btrim(coalesce(p_nota, '')), ''), u.id)
  returning id, kg_fisico into v_id, v_fis;

  return jsonb_build_object('ok', true, 'id', v_id, 'kg_fisico', v_fis, 'kg_sistema', round(v_kg, 3), 'diferencia_kg', round(v_fis - v_kg, 3));
end $$;

-- ── Registrar la foto de la etiqueta (el archivo ya está en el bucket) ───────────────────────────────
create or replace function public.movil_etiqueta_registrar(p_lote bigint, p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare u record; v_emp int; v_id bigint;
begin
  select id, coalesce(role, '') as rol into u from public.users where auth_id = auth.uid() and coalesce(active, true) limit 1;
  if u.id is null then raise exception 'Sesión no válida'; end if;
  if u.rol not in ('admin', 'oficina', 'almacen') then raise exception 'Tu rol no puede subir etiquetas'; end if;
  select empresa_id into v_emp from public.lotes where id = p_lote;
  if v_emp is null or not (v_emp = any (public.mx_empresas_ids()::int[])) then raise exception 'Lote no encontrado'; end if;
  if coalesce(btrim(p_path), '') = '' then raise exception 'Falta la ruta de la foto'; end if;
  insert into public.lote_etiquetas (empresa_id, lote_id, path, usuario_id) values (v_emp, p_lote, p_path, u.id) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

revoke all on function public.movil_conteo_registrar(bigint, bigint, numeric, numeric, text), public.movil_etiqueta_registrar(bigint, text) from public, anon;
grant execute on function public.movil_conteo_registrar(bigint, bigint, numeric, numeric, text), public.movil_etiqueta_registrar(bigint, text) to authenticated;
notify pgrst, 'reload schema';

commit;

-- ── Verificación ─────────────────────────────────────────────────────────────────────────────────
select proname from pg_proc where proname in ('movil_conteo_registrar', 'movil_etiqueta_registrar') order by 1;
