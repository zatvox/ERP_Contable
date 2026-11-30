-- 187_tipo_cambio_global.sql  (2026-11-28) — El T.C. SUNAT es UNO para todo el sistema (por encima de los tenants)
-- Problema: tipos_cambio quedó "por tenant" (SQL 165) y el navegador no podía guardar los T.C. nuevos
--   → del 26/11 en adelante solo estaban en decolecta_cache; módulos que leen tipos_cambio (pagos de importación,
--   PDT 621, app móvil, reportes) no los veían.
-- Solución:
--   1) tipos_cambio pasa a ser GLOBAL: una fila por fecha (y moneda) para todos los clientes/tenants.
--      Lectura: cualquier usuario. Escritura desde el navegador: solo superadmin.
--   2) Se alimenta SOLA desde decolecta_cache (trigger): cada T.C. que trae el servidor (Edge Function) queda
--      guardado una vez para todos. Nadie vuelve a gastar crédito por una fecha ya consultada.
--   3) Se recuperan los T.C. que solo estaban en la caché (26, 27, 28/11…).
--   4) Historial de Decolecta: una consulta nunca deja de registrarse por no tener tenant
--      (antes, si no se reconocía el usuario, el registro fallaba y el contador del ERP quedaba corto).
-- Todo en un bloque: funciona en el editor de Supabase.

do $$
declare r record;
begin
  perform set_config('app.tenant_id', '1', true);

  -- ── 1) tipos_cambio global ────────────────────────────────────────────────
  -- Quitar únicos / PK que incluyan tenant_id (los puso el 165)
  for r in
    select k.conname from pg_constraint k
     where k.conrelid = 'public.tipos_cambio'::regclass and k.contype in ('u', 'p')
       and exists (select 1 from unnest(k.conkey) a join pg_attribute t on t.attrelid = k.conrelid and t.attnum = a where t.attname = 'tenant_id')
  loop
    execute format('alter table public.tipos_cambio drop constraint %I', r.conname);
  end loop;
  for r in
    select i.indexrelid::regclass::text as idx from pg_index i
     where i.indrelid = 'public.tipos_cambio'::regclass and i.indisunique
       and pg_get_indexdef(i.indexrelid) ilike '%tenant_id%'
  loop
    execute format('drop index if exists %s', r.idx);
  end loop;

  -- Duplicados por fecha+moneda (uno por tenant): se queda el más antiguo
  delete from public.tipos_cambio a
   using public.tipos_cambio b
   where a.fecha = b.fecha and coalesce(a.moneda, 'USD') = coalesce(b.moneda, 'USD')
     and (coalesce(a.created_at, 'infinity'), a.ctid) > (coalesce(b.created_at, 'infinity'), b.ctid);

  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tipos_cambio' and column_name = 'tenant_id') then
    alter table public.tipos_cambio alter column tenant_id drop not null;
    alter table public.tipos_cambio alter column tenant_id drop default;
    update public.tipos_cambio set tenant_id = null where tenant_id is not null;
  end if;

  create unique index if not exists ux_tipos_cambio_fecha_moneda on public.tipos_cambio (fecha, moneda);

  -- RLS: lectura para todos; escritura del navegador solo superadmin (la Edge Function/trigger no pasan por RLS)
  drop policy if exists mx_tenant_iso   on public.tipos_cambio;
  drop policy if exists mx_global_ins   on public.tipos_cambio;
  drop policy if exists mx_global_upd   on public.tipos_cambio;
  drop policy if exists mx_global_del   on public.tipos_cambio;
  create policy mx_global_ins on public.tipos_cambio as restrictive for insert to public with check ((select public.mx_es_superadmin()));
  create policy mx_global_upd on public.tipos_cambio as restrictive for update to public using ((select public.mx_es_superadmin())) with check ((select public.mx_es_superadmin()));
  create policy mx_global_del on public.tipos_cambio as restrictive for delete to public using ((select public.mx_es_superadmin()));
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'tipos_cambio' and permissive = 'PERMISSIVE') then
    create policy tipos_cambio_lectura on public.tipos_cambio for select to authenticated using (true);
  end if;

  -- ── 4) Historial de Decolecta: el registro nunca falla por tenant ──────────
  alter table public.decolecta_consultas_log alter column tenant_id drop not null;
  alter table public.decolecta_consultas_log alter column tenant_id drop default;
end $$;

-- ── 2) La caché del servidor alimenta tipos_cambio ──────────────────────────
create or replace function public.fn_tc_desde_cache() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_c numeric; v_v numeric; v_pub date;
begin
  if new.tipo <> 'tc' or new.status_http < 200 or new.status_http >= 300 then return new; end if;
  v_c := nullif(new.respuesta->>'buy_price', '')::numeric;
  v_v := nullif(new.respuesta->>'sell_price', '')::numeric;
  if coalesce(v_c, 0) <= 0 or coalesce(v_v, 0) <= 0 or new.clave !~ '^\d{4}-\d{2}-\d{2}$' then return new; end if;
  v_pub := coalesce(nullif(new.respuesta->>'date', '')::date, new.clave::date);
  update public.tipos_cambio set compra = v_c, venta = v_v, fecha_publicacion = v_pub
   where fecha = new.clave::date and moneda = 'USD';
  if not found then
    insert into public.tipos_cambio (fecha, compra, venta, fecha_publicacion, moneda, fuente)
    values (new.clave::date, v_c, v_v, v_pub, 'USD', 'decolecta-sunat')
    on conflict do nothing;
  end if;
  return new;
end $$;

drop trigger if exists trg_tc_desde_cache on public.decolecta_cache;
create trigger trg_tc_desde_cache after insert or update on public.decolecta_cache
  for each row execute function public.fn_tc_desde_cache();

-- ── 3) Recuperar lo que solo estaba en la caché ─────────────────────────────
do $$ begin
  perform set_config('app.tenant_id', '1', true);
  insert into public.tipos_cambio (fecha, compra, venta, fecha_publicacion, moneda, fuente)
  select c.clave::date, (c.respuesta->>'buy_price')::numeric, (c.respuesta->>'sell_price')::numeric,
         coalesce(nullif(c.respuesta->>'date', '')::date, c.clave::date), 'USD', 'decolecta-sunat'
    from public.decolecta_cache c
   where c.tipo = 'tc' and c.status_http between 200 and 299 and c.clave ~ '^\d{4}-\d{2}-\d{2}$'
     and coalesce((c.respuesta->>'sell_price')::numeric, 0) > 0
     and not exists (select 1 from public.tipos_cambio t where t.fecha = c.clave::date and t.moneda = 'USD');
end $$;

notify pgrst, 'reload schema';

-- ── Verificación ─────────────────────────────────────────────────────────────
select fecha, compra, venta, tenant_id, fuente from public.tipos_cambio where fecha >= current_date - 6 order by fecha;
