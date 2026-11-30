-- 172_diagnostico_post_prueba_tenants.sql (2026-11-25) — SOLO LECTURA. Corre en Supabase SQL Editor (como postgres, ve todo).
-- Objetivo: (a) ver por qué en la app salen menos filas que antes de la prueba y (b) por qué PRUEBA quedó sin almacenes/series.
-- (to_jsonb permite agrupar aunque la tabla no tenga la columna tenant_id o empresa_id: sale NULL.)
select * from (
select 'ventas' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.ventas x group by 2,3
union all
select 'compras' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.compras x group by 2,3
union all
select 'kardex' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.kardex x group by 2,3
union all
select 'lotes' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.lotes x group by 2,3
union all
select 'movimientos_banco' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.movimientos_banco x group by 2,3
union all
select 'cuentas_cobrar' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.cuentas_cobrar x group by 2,3
union all
select 'almacenes' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.almacenes x group by 2,3
union all
select 'series_documentos' as tabla, to_jsonb(x)->>'tenant_id' as tenant_id, to_jsonb(x)->>'empresa_id' as empresa_id, count(*) as filas from public.series_documentos x group by 2,3
) r order by tabla, tenant_id nulls first, empresa_id nulls first;

-- Empresas y a qué tenant pertenece cada una, y a qué empresas tiene acceso hoy tu usuario
select 'empresa' as k, e.id::text as a, e.codigo as b, e.tenant_id::text as c, null::text as d from public.empresa_config e
union all
select 'tu_usuario', u.id::text, u.nombre, u.tenant_id::text, coalesce(u.empresas_permitidas::text, 'NULL=todas') from public.users u where u.es_superadmin
order by 1, 2;
