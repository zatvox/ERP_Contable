-- 171a — DIAGNÓSTICO (solo lectura) para "Servicio de transformación" (estampado). v2 2026-11-25
-- Corregido tras el modelo de tenants (164/165): la tabla de empresas es `empresa_config`
-- (no `empresas`), el kardex está PARTICIONADO por tenant_id y las tablas llevan empresa_id/tenant_id + política mx_tenant_iso.
-- Corre en Supabase SQL Editor (rol postgres: ve todos los tenants; no escribe nada) y pega la celda JSON.
-- Con 2+ tenants activos NO hace falta set_config: solo hay SELECTs.
select jsonb_pretty(jsonb_build_object(
  'columnas', (
    select jsonb_object_agg(t, cols) from (
      select table_name t, jsonb_agg(column_name||':'||data_type||case when is_nullable='NO' then '!' else '' end order by ordinal_position) cols
      from information_schema.columns
      where table_schema='public'
        and table_name in ('lotes','kardex','items','compras','detalle_compras','guias_ingreso_compra',
                           'detalle_guias_ingreso_compra','cuentas_pagar','contacts','almacenes','empresa_config')
      group by table_name) x),
  'checks', (
    select jsonb_agg(conrelid::regclass||' · '||conname||' · '||pg_get_constraintdef(oid))
    from pg_constraint
    where contype='c' and connamespace='public'::regnamespace
      and conrelid::regclass::text in ('kardex','lotes','compras','detalle_compras','guias_ingreso_compra')),
  'unicos_lotes_compras', (
    select jsonb_agg(indexdef) from pg_indexes
    where schemaname='public' and tablename in ('lotes','compras','guias_ingreso_compra') and indexdef ilike '%unique%'),
  'kardex_particion', (
    select jsonb_build_object('tipo', pg_get_partkeydef('public.kardex'::regclass),
                              'particiones', (select jsonb_agg(inhrelid::regclass::text) from pg_inherits where inhparent='public.kardex'::regclass),
                              'pk', (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.kardex'::regclass and contype='p')) ),
  'tenants', (select jsonb_agg(jsonb_build_object('id',id,'codigo',codigo,'plan',plan,'estado',estado)) from public.tenants),
  'empresas', (select jsonb_agg(jsonb_build_object('id',id,'tenant_id',tenant_id,'codigo',codigo,'razon_social',razon_social)) from public.empresa_config),
  'tipo_compra_usados', (select jsonb_agg(distinct tipo_compra) from public.compras),
  'tipo_mov_usados', (select jsonb_agg(distinct tipo_movimiento) from public.kardex),
  'items_tafeta', (select jsonb_agg(jsonb_build_object('id',i.id,'item',to_jsonb(i)->>'nombre'))
                   from public.items i where to_jsonb(i)::text ilike '%tafeta%' or to_jsonb(i)::text ilike '%bolsillera%'),
  'politicas', (select jsonb_agg(tablename||' · '||policyname||' · '||permissive||' · '||cmd) from pg_policies
                where schemaname='public' and tablename in ('lotes','guias_ingreso_compra','compras','detalle_compras')),
  'triggers', (select jsonb_agg(tgname||' on '||tgrelid::regclass) from pg_trigger
               where not tgisinternal and tgrelid::regclass::text in ('kardex','lotes','compras'))
)) as diagnostico;
