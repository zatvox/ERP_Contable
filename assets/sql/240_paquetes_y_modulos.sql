-- ============================================================================
-- 240 · PAQUETES Y MÓDULOS POR CLIENTE (tenant)                        (2026-12-29)
--
-- Hasta hoy `tenants.plan` ('base'/'premium') solo decía DÓNDE vive el cliente
-- (base = este proyecto Supabase; premium = proyecto propio) y NADA filtraba módulos:
-- todos los clientes veían todo. Aquí se separa lo comercial de lo técnico:
--   · tenants.plan          → infraestructura (NO se toca; sigue igual).
--   · tenants.paquete       → 'basico' | 'premium'  (lo que dice el landing).
--   · tenants.modulos_extra → módulos sueltos contratados (cualquiera del catálogo).
--
-- Módulo habilitado =  grupo 'siempre' | 'basico'
--                   OR (grupo 'premium' y paquete = 'premium')
--                   OR (código dentro de modulos_extra, de cualquier grupo).
-- Precios según landing (2026-12-29): Básico S/ 99 (lista 129), Premium S/ 179,
-- Costeo S/ 59, Inmuebles S/ 39, RRHH S/ 39, Tareas S/ 29. Cobranzas/Contabilidad sueltos: sin precio publicado.
-- Idempotente.
-- ============================================================================
begin;

-- 1) Columnas en tenants -----------------------------------------------------------------------
alter table public.tenants add column if not exists paquete text not null default 'basico';
alter table public.tenants drop constraint if exists tenants_paquete_chk;
alter table public.tenants add constraint tenants_paquete_chk check (paquete in ('basico', 'premium'));
alter table public.tenants add column if not exists modulos_extra text[] not null default '{}';
comment on column public.tenants.paquete is 'Paquete comercial (landing): basico | premium. Distinto de plan, que indica si usa proyecto Supabase propio.';
comment on column public.tenants.modulos_extra is 'Códigos de modulos_catalogo contratados aparte (costeo, rrhh, tareas, inmuebles, y también cobranzas/contabilidad… sueltos).';

-- 2) Catálogos ---------------------------------------------------------------------------------
create table if not exists public.paquetes (
  codigo         text primary key,
  nombre         text not null,
  precio_mensual numeric(10,2) not null,
  precio_lista   numeric(10,2),
  nota           text
);
insert into public.paquetes (codigo, nombre, precio_mensual, precio_lista, nota) values
  ('basico',  'Básico',  99.00,  129.00, 'Precio de lanzamiento (primeros 10 clientes), congelado mientras la suscripción siga activa.'),
  ('premium', 'Premium', 179.00, null,   'Precio de lanzamiento (primeros 10 clientes). Incluye el Básico + Cobranzas, Tesorería, Contabilidad y CRM.')
on conflict (codigo) do update set nombre = excluded.nombre, precio_mensual = excluded.precio_mensual,
  precio_lista = excluded.precio_lista, nota = excluded.nota;

create table if not exists public.modulos_catalogo (
  codigo         text primary key,
  nombre         text not null,
  grupo          text not null check (grupo in ('siempre', 'basico', 'premium', 'suelto')),
  precio_mensual numeric(10,2),            -- solo se cobra aparte si el módulo va en modulos_extra; NULL = sin precio publicado
  orden          int not null default 100,
  activo         boolean not null default true
);
insert into public.modulos_catalogo (codigo, nombre, grupo, precio_mensual, orden, activo) values
  ('dashboard',    'Dashboard',                      'siempre', null,  10, true),
  ('configuracion','Configuración, usuarios y permisos','siempre', null, 20, true),
  ('inventario',   'Inventario y Kardex',            'basico',  null,  30, true),
  ('ventas',       'Ventas',                         'basico',  null,  40, true),
  ('compras',      'Compras',                        'basico',  null,  50, true),
  ('reportes',     'Reportes',                       'basico',  null,  60, true),
  ('cobranzas',    'Cobranzas y pagos',              'premium', null,  70, true),
  ('tesoreria',    'Bancos y Tesorería',             'premium', null,  80, true),
  ('contabilidad', 'Contabilidad',                   'premium', null,  90, true),
  ('crm',          'CRM y catálogo web',             'premium', null, 100, true),
  ('facturacion_electronica','Facturación electrónica (SUNAT)','premium', null, 110, false),   -- en desarrollo: se activa cuando salga
  ('costeo',       'Costeo de importaciones',        'suelto',  59.00, 120, true),
  ('inmuebles',    'Inmuebles',                      'suelto',  39.00, 130, true),
  ('rrhh',         'RRHH',                           'suelto',  39.00, 140, true),
  ('tareas',       'Tareas y proyectos',             'suelto',  29.00, 150, true)
on conflict (codigo) do update set nombre = excluded.nombre, grupo = excluded.grupo,
  precio_mensual = excluded.precio_mensual, orden = excluded.orden, activo = excluded.activo;

alter table public.paquetes enable row level security;
alter table public.modulos_catalogo enable row level security;
drop policy if exists paquetes_sel on public.paquetes;
create policy paquetes_sel on public.paquetes for select to authenticated using (true);
drop policy if exists paquetes_w on public.paquetes;
create policy paquetes_w on public.paquetes for all to authenticated using (public.mx_es_superadmin()) with check (public.mx_es_superadmin());
drop policy if exists modcat_sel on public.modulos_catalogo;
create policy modcat_sel on public.modulos_catalogo for select to authenticated using (true);
drop policy if exists modcat_w on public.modulos_catalogo;
create policy modcat_w on public.modulos_catalogo for all to authenticated using (public.mx_es_superadmin()) with check (public.mx_es_superadmin());
grant select on public.paquetes, public.modulos_catalogo to authenticated;

-- 3) Funciones -----------------------------------------------------------------------------------
create or replace function public.modulos_de_tenant(p_tenant int) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct m.codigo order by m.codigo), '{}')
    from public.tenants t
    join public.modulos_catalogo m on m.activo
   where t.id = p_tenant
     and ( m.grupo in ('siempre', 'basico')
        or (m.grupo = 'premium' and t.paquete = 'premium')
        or m.codigo = any (t.modulos_extra) )
$$;
revoke all on function public.modulos_de_tenant(int) from public, anon;
grant execute on function public.modulos_de_tenant(int) to authenticated;

-- Lo que usa el front: módulos del tenant ACTIVO del usuario
create or replace function public.mis_modulos() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('tenant_id', t.id, 'paquete', t.paquete, 'modulos', to_jsonb(public.modulos_de_tenant(t.id)))
    from public.tenants t where t.id = public.mx_tenant_id()
$$;
grant execute on function public.mis_modulos() to authenticated;

-- Cobro mensual de lista de un cliente (solo superadmin): paquete + módulos sueltos con precio
create or replace function public.cobro_mensual(p_tenant int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.mx_es_superadmin() then raise exception 'Solo el superadmin'; end if;
  select jsonb_build_object(
           'paquete', t.paquete,
           'precio_paquete', p.precio_mensual,
           'extras', coalesce((select jsonb_agg(jsonb_build_object('codigo', m.codigo, 'nombre', m.nombre, 'precio', m.precio_mensual) order by m.orden)
                                 from public.modulos_catalogo m where m.codigo = any (t.modulos_extra) and m.activo), '[]'::jsonb),
           'total', p.precio_mensual + coalesce((select sum(m.precio_mensual) from public.modulos_catalogo m where m.codigo = any (t.modulos_extra) and m.activo), 0))
    into v
    from public.tenants t join public.paquetes p on p.codigo = t.paquete where t.id = p_tenant;
  return v;
end $$;
grant execute on function public.cobro_mensual(int) to authenticated;

-- 4) Datos actuales ------------------------------------------------------------------------------
-- JHIRO-GROUP (tenant 1) usa todo: Premium + Costeo + RRHH + Tareas + Inmuebles. (Quita 'inmuebles' si no lo usa.)
update public.tenants set paquete = 'premium', modulos_extra = array['costeo', 'rrhh', 'tareas', 'inmuebles'] where id = 1;
-- MAYFER y PRUEBA quedan en 'basico' sin extras (valor por defecto).

commit;

-- ── Verificación ──────────────────────────────────────────────────────────────────────────────────
-- select id, codigo, plan, paquete, modulos_extra, public.modulos_de_tenant(id) as modulos from public.tenants order by id;
-- select public.cobro_mensual(1);
