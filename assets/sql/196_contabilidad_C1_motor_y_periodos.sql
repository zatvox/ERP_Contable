-- ============================================================================
-- 196_contabilidad_C1_motor_y_periodos.sql   (2026-12-03)
-- MÓDULO CONTABILIDAD — ETAPA C1: el motor y el candado de los períodos.
--
-- ⚠ CORRIGE UN BUG REAL: fn_reversar_asiento (02_functions.sql) seguía usando
--   los nombres de columna viejos (numero, entry_id, tipo, importe) y no
--   seteaba empresa_id. Hoy reventaría en la primera reversión. Aquí se
--   reescribe con el esquema real (numero_asiento, journal_entry_id, debe/haber)
--   y respetando la empresa dueña del asiento.
--
-- Qué entrega:
--   1) fn_reversar_asiento corregido (y los saldos del plan de cuentas al día).
--   2) Períodos POR EMPRESA: abrir, cerrar con validaciones, reabrir con motivo.
--   3) Asistente de reapertura: explora cuentas de un período y muestra los
--      subtotales para que el usuario señale el importe equivocado.
--   4) Saldos al cierre → insumo del asiento de apertura.
--   5) Vistas de control: documentos sin asiento y asientos descuadrados.
--
-- Idempotente. Requiere el 195. No escribe datos de negocio (no fija tenant).
-- ============================================================================
begin;

-- ════════════════════════════════════════════════════════════════════════════
-- 1) REVERSIÓN CORRECTA
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.fn_reversar_asiento(
  p_asiento_id bigint,
  p_user_id    bigint default null,
  p_motivo     text   default 'Reversión manual'
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_a       public.journal_entries%rowtype;
  v_nuevo   bigint;
  v_numero  varchar;
  v_estado  text;
  v_l       record;
begin
  select * into v_a from public.journal_entries where id = p_asiento_id;
  if not found then raise exception 'Asiento % no encontrado', p_asiento_id; end if;
  if v_a.status = 'reversado' then raise exception 'El asiento % ya fue reversado', p_asiento_id; end if;
  if v_a.status <> 'confirmado' then raise exception 'Solo se reversan asientos confirmados (estado actual: %)', v_a.status; end if;

  -- La reversión nace HOY, así que lo que se comprueba es que el mes de hoy
  -- esté abierto. Si el asiento original está en un mes cerrado, el trigger
  -- del 195 bloquea igualmente el UPDATE de más abajo: es a propósito.
  select estado into v_estado from public.periodos_contables
   where empresa_id = v_a.empresa_id and periodo = to_char(current_date, 'YYYY-MM');
  if v_estado = 'cerrado' then
    raise exception 'El período % está cerrado: no se puede registrar la reversión.', to_char(current_date, 'YYYY-MM');
  end if;

  select 'REV-' || lpad(cast(coalesce(max(cast(substring(numero_asiento from '\d+$') as integer)), 0) + 1 as text), 6, '0')
    into v_numero
    from public.journal_entries
   where empresa_id = v_a.empresa_id and numero_asiento like 'REV-%';

  insert into public.journal_entries (
    empresa_id, numero_asiento, fecha, periodo_contable, descripcion,
    documento_referencia, tipo_movimiento, tipo_documento, moneda, tipo_cambio,
    contact_id, status, origen_tipo, asiento_origen_id, created_by,
    total_debe, total_haber, generado_automatico
  ) values (
    v_a.empresa_id, v_numero, current_date, to_char(current_date, 'YYYY-MM'),
    'REVERSIÓN: ' || coalesce(v_a.descripcion, '') || ' — ' || p_motivo,
    v_a.numero_asiento, 'reversion', v_a.tipo_documento, v_a.moneda, v_a.tipo_cambio,
    v_a.contact_id, 'confirmado', 'reversion', p_asiento_id, p_user_id,
    coalesce(v_a.total_haber, 0), coalesce(v_a.total_debe, 0), true
  ) returning id into v_nuevo;

  -- Líneas invertidas: lo que estaba en el debe pasa al haber y viceversa.
  for v_l in select * from public.journal_entry_lines where journal_entry_id = p_asiento_id loop
    insert into public.journal_entry_lines (
      journal_entry_id, account_id, debe, haber,
      importe_original, moneda_original, tipo_cambio,
      descripcion, fecha, contact_id, referencia_doc
    ) values (
      v_nuevo, v_l.account_id, v_l.haber, v_l.debe,
      v_l.importe_original, v_l.moneda_original, v_l.tipo_cambio,
      'REV: ' || coalesce(v_l.descripcion, ''), current_date, v_l.contact_id, v_l.referencia_doc
    );

    -- Saldos del plan de cuentas al día (sin esto el Balance miente).
    update public.plan_cuentas
       set saldo_debe  = coalesce(saldo_debe, 0)  + coalesce(v_l.haber, 0),
           saldo_haber = coalesce(saldo_haber, 0) + coalesce(v_l.debe, 0),
           updated_at  = now()
     where id = v_l.account_id;
  end loop;

  update public.journal_entries set status = 'reversado', updated_at = now() where id = p_asiento_id;
  return v_nuevo;
end $$;

comment on function public.fn_reversar_asiento is
  'Reversión por partida doble (debe↔haber invertidos) respetando empresa_id y actualizando saldos. Reescrito en el SQL 196 (C1).';

-- ════════════════════════════════════════════════════════════════════════════
-- 2) PERÍODOS POR EMPRESA
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.fn_periodo_asegurar(p_empresa int, p_fecha date default current_date)
returns text language plpgsql security definer set search_path = public as $$
declare v_per varchar(7); v_estado text;
begin
  v_per := to_char(p_fecha, 'YYYY-MM');
  select estado into v_estado from public.periodos_contables
   where empresa_id = p_empresa and periodo = v_per;
  if v_estado is null then
    insert into public.periodos_contables (empresa_id, periodo, ano, mes, estado)
    values (p_empresa, v_per, extract(year from p_fecha)::int, extract(month from p_fecha)::int, 'abierto');
    return 'abierto';
  end if;
  return v_estado;
end $$;

-- 2.1 · Cerrar: solo si el mes está sano. Cerrar un mes descuadrado es firmar
--       un error; el sistema lo impide y dice exactamente qué revisar.
create or replace function public.fn_periodo_cerrar(
  p_empresa int, p_periodo varchar(7), p_user_id bigint default null,
  p_declarado boolean default false, p_notas text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_descuadres int; v_borradores int;
begin
  select count(*) into v_descuadres
    from (select je.id from public.journal_entries je
           join public.journal_entry_lines jel on jel.journal_entry_id = je.id
          where je.empresa_id = p_empresa and je.periodo_contable = p_periodo
            and je.status = 'confirmado'
          group by je.id
         having round(sum(jel.debe)::numeric, 2) <> round(sum(jel.haber)::numeric, 2)) x;

  select count(*) into v_borradores from public.journal_entries
   where empresa_id = p_empresa and periodo_contable = p_periodo and status = 'borrador';

  if v_descuadres > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'descuadres', 'cantidad', v_descuadres,
      'detalle', format('Hay %s asiento(s) descuadrados en %s. Revísalos en Reportes → Control de asientos antes de cerrar.', v_descuadres, p_periodo));
  end if;
  if v_borradores > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'borradores', 'cantidad', v_borradores,
      'detalle', format('Hay %s asiento(s) en borrador en %s. Confírmalos o elimínalos antes de cerrar.', v_borradores, p_periodo));
  end if;

  insert into public.periodos_contables (empresa_id, periodo, ano, mes, estado, fecha_cierre, cerrado_por, declarado, notas)
  values (p_empresa, p_periodo, split_part(p_periodo,'-',1)::int, split_part(p_periodo,'-',2)::int,
          'cerrado', current_date, p_user_id, p_declarado, p_notas)
  on conflict (empresa_id, periodo) do update
    set estado = 'cerrado', fecha_cierre = current_date, cerrado_por = p_user_id,
        declarado = p_declarado, notas = coalesce(excluded.notas, public.periodos_contables.notas);

  return jsonb_build_object('ok', true, 'periodo', p_periodo);
end $$;

-- 2.2 · Reabrir: SIEMPRE con motivo. Queda el expediente de quién, cuándo y por qué.
create or replace function public.fn_periodo_reabrir(
  p_empresa int, p_periodo varchar(7), p_motivo_tipo text, p_motivo_detalle text,
  p_user_id bigint default null, p_importe_declarado numeric default null,
  p_importe_sistema numeric default null, p_cuentas text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if coalesce(trim(p_motivo_detalle), '') = '' then
    return jsonb_build_object('ok', false, 'detalle', 'Hay que explicar por qué se reabre el período.');
  end if;

  update public.periodos_contables set estado = 'reabierto'
   where empresa_id = p_empresa and periodo = p_periodo;
  if not found then
    return jsonb_build_object('ok', false, 'detalle', format('El período %s no existe para esta empresa.', p_periodo));
  end if;

  insert into public.periodos_reaperturas
    (empresa_id, periodo, motivo_tipo, motivo_detalle, cuentas_revisadas,
     importe_declarado, importe_sistema, diferencia, abierto_por)
  values
    (p_empresa, p_periodo, p_motivo_tipo, p_motivo_detalle, p_cuentas,
     p_importe_declarado, p_importe_sistema,
     round(coalesce(p_importe_sistema,0) - coalesce(p_importe_declarado,0), 2), p_user_id)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'reapertura_id', v_id, 'periodo', p_periodo);
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 3) ASISTENTE DE REAPERTURA — "¿qué importe está mal?"
-- ════════════════════════════════════════════════════════════════════════════
-- El usuario dice "el IGV de ventas está mal". El sistema abre las cuentas de
-- IGV de ese mes, muestra el subtotal de cada una y el detalle documento por
-- documento, para que señale el importe y proponga el reemplazo.
create or replace function public.fn_explorar_cuentas_periodo(
  p_empresa int, p_periodo varchar(7), p_prefijos text[] default null
) returns table (
  cuenta_codigo text, cuenta_nombre text, movimientos bigint,
  total_debe numeric, total_haber numeric, saldo numeric
)
language sql stable security definer set search_path = public as $$
  select pc.codigo::text, pc.nombre::text, count(*)::bigint,
         round(sum(jel.debe), 2), round(sum(jel.haber), 2),
         round(sum(jel.debe) - sum(jel.haber), 2)
    from public.journal_entry_lines jel
    join public.journal_entries je on je.id = jel.journal_entry_id
    join public.plan_cuentas pc    on pc.id = jel.account_id
   where je.empresa_id = p_empresa
     and je.periodo_contable = p_periodo
     and je.status = 'confirmado'
     and (p_prefijos is null or exists (select 1 from unnest(p_prefijos) p where pc.codigo like p || '%'))
   group by pc.codigo, pc.nombre
   order by pc.codigo;
$$;

-- Prefijos sugeridos por motivo (los usa la pantalla para no hacer pensar al usuario).
create or replace function public.fn_prefijos_por_motivo(p_motivo text)
returns text[] language sql immutable as $$
  select case p_motivo
    when 'igv_ventas'  then array['40111','4011','70','7011']
    when 'igv_compras' then array['40111','4011','60','6011','20']
    when 'renta'       then array['40171','40172','40173','4017','88','89']
    when 'detraccion'  then array['4212','42','104']
    else null end;
$$;

-- ════════════════════════════════════════════════════════════════════════════
-- 4) SALDOS AL CIERRE → insumo del asiento de apertura
-- ════════════════════════════════════════════════════════════════════════════
-- El asiento de apertura es, en cristiano: "con qué saldo arranca cada cuenta
-- el día 1". Se calcula sumando todo lo anterior a esa fecha y se registra como
-- un único asiento para que el nuevo ejercicio no empiece en blanco.
create or replace function public.fn_saldos_al_cierre(
  p_empresa int, p_hasta date, p_solo_balance boolean default true
) returns table (
  cuenta_codigo text, cuenta_nombre text, naturaleza text, saldo numeric
)
language sql stable security definer set search_path = public as $$
  select pc.codigo::text, pc.nombre::text, pc.naturaleza_saldo::text,
         round(sum(jel.debe) - sum(jel.haber), 2) as saldo
    from public.journal_entry_lines jel
    join public.journal_entries je on je.id = jel.journal_entry_id
    join public.plan_cuentas pc    on pc.id = jel.account_id
   where je.empresa_id = p_empresa
     and je.fecha <= p_hasta
     and je.status = 'confirmado'
     and (not p_solo_balance or pc.grupo_reporte in ('Activo', 'Pasivo', 'Patrimonio'))
   group by pc.codigo, pc.nombre, pc.naturaleza_saldo
  having round(sum(jel.debe) - sum(jel.haber), 2) <> 0
   order by pc.codigo;
$$;

-- ════════════════════════════════════════════════════════════════════════════
-- 5) VISTAS DE CONTROL
-- ════════════════════════════════════════════════════════════════════════════
create or replace view public.v_asientos_descuadrados as
select je.empresa_id, je.id, je.numero_asiento, je.fecha, je.periodo_contable, je.descripcion,
       round(sum(jel.debe), 2)  as total_debe,
       round(sum(jel.haber), 2) as total_haber,
       round(sum(jel.debe) - sum(jel.haber), 2) as diferencia
  from public.journal_entries je
  join public.journal_entry_lines jel on jel.journal_entry_id = je.id
 where je.status = 'confirmado'
 group by je.empresa_id, je.id, je.numero_asiento, je.fecha, je.periodo_contable, je.descripcion
having round(sum(jel.debe), 2) <> round(sum(jel.haber), 2);

-- Ventas y compras que todavía no tienen asiento vivo (la lista de trabajo
-- de la pantalla "Generar / regenerar asientos").
-- OJO con los nombres reales: ventas usa fecha_emision/correlativo/estado,
-- compras usa fecha_emision/numero/comprobante_anulado. No son iguales.
create or replace view public.v_documentos_sin_asiento as
select 'venta'::text as origen_tipo, v.id as origen_id, v.empresa_id,
       v.fecha_emision as fecha,
       concat_ws('-', v.serie, coalesce(v.correlativo, v.numero)) as referencia, v.total
  from public.ventas v
 where coalesce(v.estado, '') <> 'anulada'
   and not exists (select 1 from public.journal_entries je
                    where je.origen_tipo = 'venta' and je.origen_id = v.id and je.status <> 'reversado')
union all
select 'compra', c.id, c.empresa_id, c.fecha_emision,
       concat_ws('-', c.serie, c.numero), c.total
  from public.compras c
 where coalesce(c.comprobante_anulado, false) = false
   and not exists (select 1 from public.journal_entries je
                    where je.origen_tipo = 'compra' and je.origen_id = c.id and je.status <> 'reversado');

-- ════════════════════════════════════════════════════════════════════════════
-- 6) v_libro_mayor: exponer el ESTADO del asiento
-- ════════════════════════════════════════════════════════════════════════════
-- Sin esto, el Libro Mayor mezclaba asientos reversados con sus reversiones.
-- Se netean entre sí (el saldo no miente), pero el contador ve el doble de
-- líneas y no entiende nada. Ahora el reporte puede filtrar por status.
-- CREATE OR REPLACE VIEW solo admite AÑADIR columnas AL FINAL: no se pueden
-- insertar en medio ni renombrar (error 42P16). Se respeta el orden de las 19
-- columnas originales y las nuevas van después. Además se recrea desde cero
-- por si la vista viva quedó con otro orden: ninguna otra vista depende de
-- v_libro_mayor, así que soltarla no arrastra nada.
drop view if exists public.v_libro_mayor;
create view public.v_libro_mayor as
select
  je.fecha                                       as fecha,
  je.numero_asiento, je.descripcion, je.tipo_movimiento,
  pc.codigo                                      as cuenta_codigo,
  pc.nombre                                      as cuenta_nombre,
  jel.debe, jel.haber,
  jel.debe - jel.haber                           as movimiento,
  c.nombre                                       as contacto,
  jel.referencia_doc, jel.fecha_vencimiento,
  coalesce(jel.moneda_original, 'PEN')           as moneda,
  coalesce(jel.tipo_cambio, 1)                   as tc,
  jel.importe_original,
  jel.descripcion                                as glosa_linea,
  je.id                                          as journal_entry_id,
  jel.id                                         as journal_entry_line_id,
  je.empresa_id,
  -- ── columnas nuevas (C1) ──────────────────────────────────────────────
  je.status, je.origen_tipo, je.origen_id,
  pc.grupo_reporte, pc.naturaleza_saldo
from public.journal_entry_lines jel
join public.journal_entries je on je.id = jel.journal_entry_id
join public.plan_cuentas pc    on pc.id = jel.account_id
left join public.contacts c    on c.id  = jel.contact_id;

grant execute on function public.fn_periodo_asegurar(int, date),
                         public.fn_periodo_cerrar(int, varchar, bigint, boolean, text),
                         public.fn_periodo_reabrir(int, varchar, text, text, bigint, numeric, numeric, text),
                         public.fn_explorar_cuentas_periodo(int, varchar, text[]),
                         public.fn_prefijos_por_motivo(text),
                         public.fn_saldos_al_cierre(int, date, boolean),
                         public.fn_reversar_asiento(bigint, bigint, text)
  to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN
-- ════════════════════════════════════════════════════════════════════════════
select 'asientos descuadrados' as control, count(*) as filas from public.v_asientos_descuadrados;
select 'documentos sin asiento' as control, origen_tipo, empresa_id, count(*) as filas
  from public.v_documentos_sin_asiento group by origen_tipo, empresa_id order by 2, 3;
select 'periodos por empresa' as control, empresa_id, estado, count(*) as meses
  from public.periodos_contables group by empresa_id, estado order by 2, 3;
