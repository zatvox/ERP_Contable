-- ============================================================================
-- 246_fix_subdiario_reversiones_y_config.sql                       01-01-2027
-- ----------------------------------------------------------------------------
-- Dos cosas que destaparon las verificaciones del 244 y el 245.
--
--   BLOQUE 1 · La reversión va al subdiario de su original
--     fn_subdiario_de() manda a '05 Diario general' todo origen_tipo que no
--     reconoce, y las reversiones llevan origen_tipo = 'reversion'. Resultado:
--     la venta queda en el registro de ventas (14) pero su reversión en el
--     diario general (05), así que ningún subdiario cuadra consigo mismo.
--     Una reversión pertenece al MISMO libro que el asiento que anula.
--     Medido en ANDINA: 33 reversiones mal clasificadas.
--
--   BLOQUE 2 · Config apuntando a cuentas que no existen
--     El 245 recorre las empresas que tienen 701111 y copia las columnas
--     obligatorias de una cuenta hermana. En JHIRO, BENJI y RAMA existe la
--     701111 pero NO la 639111, así que se crearon las 3 cuentas de la rama
--     709 y ninguna de la 639 — pero el update de config_cuentas corrió igual.
--     Esas tres empresas quedaron con compras/servicios_terceros apuntando a
--     639911, que ahí no existe: el motor fallaría al contabilizar un
--     servicio. Se devuelven a la lista de revisión hasta que suban el plan
--     nuevo, que sí trae la 639111.
--
-- TENANT: los UPDATE disparan fn_erp_audit() → audit_logs → mx_tenant_default().
-- Se fija el tenant de cada grupo de filas dentro de la transacción.
--
-- Idempotente.
-- ============================================================================

begin;

-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 1 · LA REVERSIÓN HEREDA EL SUBDIARIO DE SU ORIGINAL
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.fn_je_subdiario()
returns trigger language plpgsql as $$
declare v_sub varchar(2);
begin
  -- Una reversión pertenece al mismo libro que el asiento que anula. Si no,
  -- el Libro Diario por subdiario nunca cuadra: el cargo queda en un libro y
  -- el abono que lo anula en otro.
  if new.asiento_origen_id is not null then
    select subdiario into v_sub
      from public.journal_entries where id = new.asiento_origen_id;
    if v_sub is not null then
      new.subdiario := v_sub;
      return new;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if new.subdiario is null then
      new.subdiario := public.fn_subdiario_de(new.origen_tipo, new.tipo_movimiento);
    end if;
  elsif new.origen_tipo is distinct from old.origen_tipo
     and new.subdiario is not distinct from old.subdiario then
    new.subdiario := public.fn_subdiario_de(new.origen_tipo, new.tipo_movimiento);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_je_subdiario on public.journal_entries;
create trigger trg_je_subdiario
  before insert or update on public.journal_entries
  for each row execute function public.fn_je_subdiario();

-- Backfill de las reversiones ya existentes, por tenant
do $$
declare r record;
begin
  for r in
    select coalesce(ec.tenant_id, 1) as tenant, array_agg(j.id) as ids
      from public.journal_entries j
      join public.journal_entries o on o.id = j.asiento_origen_id
      left join public.empresa_config ec on ec.id = j.empresa_id
     where j.asiento_origen_id is not null
       and o.subdiario is not null
       and j.subdiario is distinct from o.subdiario
     group by coalesce(ec.tenant_id, 1)
  loop
    perform set_config('app.tenant_id', r.tenant::text, true);
    update public.journal_entries j
       set subdiario = o.subdiario
      from public.journal_entries o
     where j.id = any(r.ids) and o.id = j.asiento_origen_id;
  end loop;
end $$;


-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 2 · DEVOLVER A REVISIÓN LO QUE APUNTA A CUENTAS INEXISTENTES
-- ════════════════════════════════════════════════════════════════════════════
-- No solo las dos claves del 245: se revisa TODA la configuración del motor.
-- Una clave que apunta a una cuenta que no existe en esa empresa es una bomba
-- silenciosa — el motor se niega a generar el asiento y recién ahí se nota.

do $$
declare r record;
begin
  for r in
    select coalesce(ec.tenant_id, 1) as tenant, array_agg(cc.id) as ids
      from public.config_cuentas cc
      left join public.empresa_config ec on ec.id = cc.empresa_id
     where cc.cuenta_codigo is not null
       and not exists (
         select 1 from public.plan_cuentas pc
          where pc.empresa_id = cc.empresa_id and pc.codigo = cc.cuenta_codigo)
     group by coalesce(ec.tenant_id, 1)
  loop
    perform set_config('app.tenant_id', r.tenant::text, true);
    update public.config_cuentas
       set revisar = true,
           nota = coalesce(nota || ' | ', '')
                  || 'Revisado 01-01-2027: la cuenta ' || cuenta_codigo
                  || ' no existe en el plan de esta empresa.',
           updated_at = now()
     where id = any(r.ids);
  end loop;
end $$;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN — ninguna fila debe decir REVISAR
-- ════════════════════════════════════════════════════════════════════════════

select * from (

  select 1 as orden, 'Subdiarios' as bloque,
         'Reversiones en distinto libro que su original' as chequeo,
         count(*)::text as valor,
         case when count(*) = 0 then 'OK' else 'REVISAR' end as estado
    from public.journal_entries j
    join public.journal_entries o on o.id = j.asiento_origen_id
   where j.subdiario is distinct from o.subdiario

  union all
  select 2, 'Subdiarios',
         'Reparto ' || subdiario || ' · ' || case subdiario
            when '14' then 'Registro de ventas'    when '08' then 'Registro de compras'
            when '01' then 'Libro caja y bancos'   when '07' then 'Diario de inventarios'
            when '05' then 'Diario general'        else '(?)' end,
         count(*)::text, 'info'
    from public.journal_entries group by subdiario

  union all
  -- Diagnóstico: qué origen_tipo está cayendo en el diario general. Lo que
  -- salga acá con volumen son asientos que quizá merecen su propio subdiario.
  select 3, 'Subdiarios',
         'En 05 con origen: ' || coalesce(origen_tipo, '(null)'),
         count(*)::text, 'info'
    from public.journal_entries
   where subdiario = '05' group by origen_tipo

  union all
  select 4, 'Motor', 'Claves apuntando a cuentas inexistentes', count(*)::text,
         case when count(*) = 0 then 'OK' else 'REVISAR' end
    from public.config_cuentas cc
   where cc.cuenta_codigo is not null
     and not exists (select 1 from public.plan_cuentas pc
                      where pc.empresa_id = cc.empresa_id and pc.codigo = cc.cuenta_codigo)

  union all
  select 5, 'Motor', 'Empresa ' || empresa_id || ' · claves en revisión',
         count(*)::text, 'info'
    from public.config_cuentas where revisar group by empresa_id

  union all
  select 6, 'Motor', 'Empresa ' || empresa_id || ' · ' || clave
         || case when revisar then ' (EN REVISIÓN)' else '' end,
         cuenta_codigo, 'info'
    from public.config_cuentas
   where clave in ('devolucion_ventas','servicios_terceros')

) v order by orden, chequeo;
