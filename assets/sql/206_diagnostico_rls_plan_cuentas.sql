-- ============================================================================
-- 206 · DIAGNÓSTICO: "new row violates row-level security policy mx_tenant_iso
--       for table plan_cuentas"  (2026-12-05)
-- ----------------------------------------------------------------------------
-- NO cambia nada: solo mira. Son 5 SELECT; corre uno por uno o todo de golpe.
--
-- Contexto: el SQL 195 (C0) volvió el plan de cuentas POR EMPRESA y cambió la
-- política a:   empresa_id = any (mx_empresas_ids())
-- Así que el insert falla cuando la fila llega con empresa_id NULL, o con una
-- empresa que ese usuario no tiene permitida.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

-- 1) ¿Cómo quedó la política? Debe decir empresa_id, no tenant_id.
select policyname, permissive, cmd, qual, with_check
  from pg_policies
 where schemaname = 'public' and tablename = 'plan_cuentas'
 order by policyname;

-- 2) ¿La columna empresa_id existe y es obligatoria?
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema = 'public' and table_name = 'plan_cuentas'
   and column_name in ('empresa_id', 'tenant_id');

-- 3) ¿Hay cuentas huérfanas (sin empresa)? Deberían ser 0.
select count(*) filter (where empresa_id is null) as sin_empresa,
       count(*)                                   as total
  from public.plan_cuentas;

-- 4) EL PUNTO CLAVE: qué empresas ve cada usuario.
--    'empresas_permitidas' en NULL = ve todas las de su tenant (lo normal).
--    Si un usuario tiene una lista y la empresa de trabajo NO está en ella,
--    la RLS lo rechaza aunque el switch se la muestre.
select u.id, u.email, u.nombre, u.tenant_id, u.active,
       u.empresas_permitidas,
       (select array_agg(e.id order by e.id) from public.empresa_config e
         where e.tenant_id = u.tenant_id
           and (u.empresas_permitidas is null or e.id = any (u.empresas_permitidas))
       ) as empresas_que_puede_escribir
  from public.users u
 order by u.tenant_id, u.id;

-- 5) ¿Alguna empresa quedó en otro tenant que el de sus usuarios?
--    (si el tenant_id de la empresa no coincide, mx_empresas_ids no la devuelve)
select e.id, e.nombre_comercial, e.tenant_id, e.activo
  from public.empresa_config e
 order by e.tenant_id, e.id;
