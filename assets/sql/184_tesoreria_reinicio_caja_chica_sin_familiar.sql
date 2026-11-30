-- 184_tesoreria_reinicio_caja_chica_sin_familiar.sql  (2026-11-28)
-- Tesorería SOLO de empresa y caja chica desde cero (nueva apertura):
--   · Borra la prueba de octubre de la CAJA EFECTIVO SOLES (JHIRO): movimientos (incluida la apertura), gastos REC-xxx
--     y sus adjuntos, y todo lo de ámbito 'familiar'. La CAJA FAMILIAR queda inactiva.
--   · NO toca cajas SCHWARTZ, bancos ni pagos/cobros reales (un movimiento enlazado a un pago/cobro se conserva).
--   · Respaldo previo en el esquema `respaldo` (tablas *_20261127).
-- Todo va en UN solo bloque: funciona en el editor de Supabase aunque ejecute sentencia por sentencia.

do $$
declare
  r record; n bigint; v_set text; v_excl text;
begin
  perform set_config('app.tenant_id', '1', true);   -- auditoría: grupo 1 (Jhiro/Benji)
  create schema if not exists respaldo;

  -- ── Qué se borra ───────────────────────────────────────────────────────────
  drop table if exists _cajas, _mov, _gastos, _entregas, _repos;
  create temp table _cajas as
    select id from public.bancos
     where (tipo_cuenta = 'caja' and empresa_id = 1 and upper(nombre) = 'CAJA EFECTIVO SOLES') or ambito = 'familiar';
  create temp table _mov as
    select m.id from public.movimientos_banco m
     where (m.banco_id in (select id from _cajas) or m.ambito = 'familiar')
       and not exists (select 1 from jsonb_each(to_jsonb(m)) j
                        where j.key in ('pago_proveedor_id', 'cobro_id', 'pago_id', 'cobro_masivo_id', 'letra_id', 'pago_importacion_id')
                          and j.value <> 'null'::jsonb);
  create temp table _gastos as
    select g.id from public.gastos g
     where g.caja_id in (select id from _cajas) or g.ambito = 'familiar' or g.movimiento_id in (select id from _mov);
  create temp table _entregas as
    select e.id from public.entregas_a_rendir e where e.caja_id in (select id from _cajas) or e.ambito = 'familiar';
  create temp table _repos as
    select x.id from public.reposiciones_caja x where x.caja_id in (select id from _cajas);

  -- ── Respaldo ───────────────────────────────────────────────────────────────
  drop table if exists respaldo.movimientos_banco_20261127, respaldo.gastos_20261127, respaldo.entregas_a_rendir_20261127,
                       respaldo.reposiciones_caja_20261127, respaldo.adjuntos_gasto_20261127;
  create table respaldo.movimientos_banco_20261127 as select * from public.movimientos_banco where id in (select id from _mov);
  create table respaldo.gastos_20261127            as select * from public.gastos            where id in (select id from _gastos);
  create table respaldo.entregas_a_rendir_20261127 as select * from public.entregas_a_rendir where id in (select id from _entregas);
  create table respaldo.reposiciones_caja_20261127 as select * from public.reposiciones_caja where id in (select id from _repos);
  create table respaldo.adjuntos_gasto_20261127    as select * from public.adjuntos where entidad = 'gasto' and entidad_id in (select id from _gastos);

  -- ── Referencias desde otras tablas: se sueltan (NULL); si el campo es obligatorio, se aborta todo ──
  for r in
    select c.conrelid::regclass::text as tabla, a.attname as col, a.attnotnull as obligatorio, c.confrelid::regclass::text as destino
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and array_length(c.conkey, 1) = 1
       and c.confrelid in ('public.movimientos_banco'::regclass, 'public.gastos'::regclass,
                           'public.entregas_a_rendir'::regclass, 'public.reposiciones_caja'::regclass)
  loop
    v_set := case r.destino when 'movimientos_banco' then '_mov' when 'gastos' then '_gastos'
                            when 'entregas_a_rendir' then '_entregas' else '_repos' end;
    v_excl := case r.tabla when 'movimientos_banco' then ' and t.id not in (select id from _mov)'
                           when 'gastos' then ' and t.id not in (select id from _gastos)'
                           when 'entregas_a_rendir' then ' and t.id not in (select id from _entregas)'
                           when 'reposiciones_caja' then ' and t.id not in (select id from _repos)' else '' end;
    execute format('select count(*) from %s t where t.%I in (select id from %s)%s', r.tabla, r.col, v_set, v_excl) into n;
    if n > 0 then
      if r.obligatorio then
        raise exception 'No se puede borrar: % fila(s) de %.% apuntan a % (campo obligatorio).', n, r.tabla, r.col, r.destino;
      end if;
      execute format('update %s set %I = null where %I in (select id from %s)', r.tabla, r.col, r.col, v_set);
    end if;
  end loop;

  update public.gastos set movimiento_id = null, entrega_id = null, reposicion_id = null where id in (select id from _gastos);
  update public.entregas_a_rendir set movimiento_salida_id = null, movimiento_vuelto_id = null where id in (select id from _entregas);
  update public.reposiciones_caja set movimiento_ingreso_id = null where id in (select id from _repos);

  -- ── Borrado ────────────────────────────────────────────────────────────────
  delete from public.adjuntos where entidad = 'gasto' and entidad_id in (select id from _gastos);
  delete from public.gastos            where id in (select id from _gastos);
  delete from public.entregas_a_rendir where id in (select id from _entregas);
  delete from public.reposiciones_caja where id in (select id from _repos);
  delete from public.movimientos_banco where id in (select id from _mov);

  update public.bancos set activo = false where ambito = 'familiar';

  drop table _cajas, _mov, _gastos, _entregas, _repos;
end $$;

-- ── Resultado ────────────────────────────────────────────────────────────────
select (select count(*) from public.movimientos_banco m join public.bancos b on b.id = m.banco_id
         where upper(b.nombre) = 'CAJA EFECTIVO SOLES' and b.empresa_id = 1) as movimientos_que_quedan_en_caja_chica,
       (select count(*) from public.gastos where ambito = 'familiar')        as gastos_familiares_que_quedan,
       (select string_agg(nombre || ' (activo=' || activo || ')', ', ') from public.bancos where ambito = 'familiar') as caja_familiar,
       to_regclass('respaldo.gastos_20261127') is not null                   as respaldo_creado;
-- movimientos_que_quedan_en_caja_chica = 0 (si no, son movimientos enlazados a pagos/cobros reales: se conservaron).
