-- ============================================================================
-- 244_contabilidad_subdiarios_y_vistas.sql          PARTE 1 de 2  · 01-01-2027
-- ----------------------------------------------------------------------------
-- No toca plan_cuentas ni datos de cuentas: solo journal_entries y dos vistas.
-- La parte 2 (245) crea las cuentas que faltan.
--
--   BLOQUE 1 · Subdiario SUNAT
--     El PLE exige identificar el subdiario de cada asiento y journal_entries
--     no guarda ese dato. No se configura: se deriva del tipo de documento.
--
--   BLOQUE 2 · Reversiones
--     Al regenerar un documento el original queda 'reversado' y nace su
--     reversión en 'confirmado'. El Mayor y el Balance filtran por
--     'confirmado': dejan fuera al original pero DENTRO a la reversión, que
--     resta sin que nada la compense. Un documento regenerado daba CERO.
--     Medido en ANDINA: la 601111 mostraba D 137,095.99 / H 137,095.99.
--
-- TENANT: el UPDATE del backfill dispara fn_erp_audit(), que inserta en
-- audit_logs, y esa tabla usa mx_tenant_default() → sin app.tenant_id la
-- transacción aborta. Se fija el tenant de cada grupo de filas dentro de la
-- transacción (3er parámetro = true), igual que los scripts 183/186/216.
--
-- Idempotente: se puede correr las veces que haga falta.
-- ============================================================================

begin;

-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 1 · SUBDIARIO SUNAT EN CADA ASIENTO
-- ════════════════════════════════════════════════════════════════════════════

alter table public.journal_entries
  add column if not exists subdiario varchar(2);

comment on column public.journal_entries.subdiario is
  'Código de subdiario SUNAT (Tabla 8) para el PLE. Derivado de origen_tipo por fn_subdiario_de().';

-- Un asiento de venta es registro de ventas, siempre. Pedirlo por documento
-- sería trabajo manual para un dato que ya está implícito en el origen.
create or replace function public.fn_subdiario_de(p_origen text, p_tipo_mov text default null)
returns varchar(2) language sql immutable as $$
  select case coalesce(p_origen, p_tipo_mov, 'manual')
    when 'venta'          then '14'
    when 'compra'         then '08'
    when 'cobro'          then '01'
    when 'pago_proveedor' then '01'
    when 'pago'           then '01'
    when 'guia_despacho'  then '07'
    when 'guia_ingreso'   then '07'
    when 'importacion'    then '08'   -- la DUA entra por el registro de compras
    else '05'                          -- gasto, manual, apertura, cierre
  end::varchar(2)
$$;

-- Se respeta un valor puesto a mano (un ajuste que la contadora quiera mandar
-- a otro diario), por eso el "is null" en el insert.
create or replace function public.fn_je_subdiario()
returns trigger language plpgsql as $$
begin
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

-- Backfill, por tenant (ver nota de arriba)
do $$
declare r record;
begin
  for r in
    select coalesce(ec.tenant_id, 1) as tenant, array_agg(j.id) as ids
      from public.journal_entries j
      left join public.empresa_config ec on ec.id = j.empresa_id
     where j.subdiario is null
     group by coalesce(ec.tenant_id, 1)
  loop
    perform set_config('app.tenant_id', r.tenant::text, true);
    update public.journal_entries
       set subdiario = public.fn_subdiario_de(origen_tipo, tipo_movimiento)
     where id = any(r.ids);
  end loop;
end $$;

create index if not exists ix_je_subdiario_periodo
  on public.journal_entries (empresa_id, periodo_contable, subdiario);


-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 2 · LAS VISTAS DEJAN FUERA LAS REVERSIONES
-- ════════════════════════════════════════════════════════════════════════════
-- Una reversión solo tiene sentido al lado de su original: o entran las dos, o
-- ninguna. Se reconoce por asiento_origen_id.
--
-- ⚠ Las columnas NUEVAS van AL FINAL: CREATE OR REPLACE VIEW solo admite
--   añadir al final; reordenar o quitar hace fallar el script entero.

CREATE OR REPLACE VIEW public.v_libro_mayor AS
SELECT
  je.fecha                                       AS fecha,
  je.numero_asiento, je.descripcion, je.tipo_movimiento,
  pc.codigo                                      AS cuenta_codigo,
  pc.nombre                                      AS cuenta_nombre,
  jel.debe, jel.haber,
  jel.debe - jel.haber                           AS movimiento,
  c.nombre                                       AS contacto,
  jel.referencia_doc, jel.fecha_vencimiento,
  COALESCE(jel.moneda_original, 'PEN')           AS moneda,
  COALESCE(jel.tipo_cambio, 1)                   AS tc,
  jel.importe_original,
  jel.descripcion                                AS glosa_linea,
  je.id                                          AS journal_entry_id,
  jel.id                                         AS journal_entry_line_id,
  je.empresa_id,
  je.status,
  je.origen_tipo,
  je.origen_id,
  pc.grupo_reporte,
  pc.naturaleza_saldo,
  je.asiento_origen_id,                          -- no nulo = es una reversión
  je.subdiario,
  pc.tipo                                        AS cuenta_tipo
FROM public.journal_entry_lines jel
JOIN public.journal_entries je ON je.id = jel.journal_entry_id
JOIN public.plan_cuentas pc    ON pc.id = jel.account_id
LEFT JOIN public.contacts c    ON c.id  = jel.contact_id;

CREATE OR REPLACE VIEW public.v_balance_comprobacion AS
SELECT
  pc.codigo, pc.nombre, pc.tipo, pc.naturaleza_saldo,
  COALESCE(SUM(jel.debe),  0)  AS total_debe,
  COALESCE(SUM(jel.haber), 0)  AS total_haber,
  COALESCE(SUM(jel.debe), 0) - COALESCE(SUM(jel.haber), 0)              AS saldo_deudor,
  GREATEST(COALESCE(SUM(jel.haber), 0) - COALESCE(SUM(jel.debe), 0), 0) AS saldo_acreedor,
  e.id                         AS empresa_id,
  pc.grupo_reporte             -- nueva: al final, por la misma razón
FROM public.plan_cuentas pc
CROSS JOIN public.empresa_config e
LEFT JOIN public.journal_entries je
       ON je.empresa_id = e.id
      AND je.status = 'confirmado'
      AND je.asiento_origen_id IS NULL     -- ← el arreglo
LEFT JOIN public.journal_entry_lines jel
       ON jel.journal_entry_id = je.id AND jel.account_id = pc.id
WHERE e.activo
GROUP BY e.id, pc.id, pc.codigo, pc.nombre, pc.tipo, pc.naturaleza_saldo, pc.grupo_reporte;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN — ninguna fila debe decir REVISAR
-- ════════════════════════════════════════════════════════════════════════════

select * from (

  select 1 as orden, 'Subdiarios' as bloque, 'Asientos sin subdiario' as chequeo,
         count(*)::text as valor,
         case when count(*) = 0 then 'OK' else 'REVISAR' end as estado
    from public.journal_entries where subdiario is null

  union all
  select 2, 'Subdiarios',
         'Reparto ' || subdiario || ' · ' || case subdiario
            when '14' then 'Registro de ventas'    when '08' then 'Registro de compras'
            when '01' then 'Libro caja y bancos'   when '07' then 'Diario de inventarios'
            when '05' then 'Diario general'        else '(?)' end,
         count(*)::text, 'info'
    from public.journal_entries group by subdiario

  union all
  select 3, 'Reversiones', 'Empresa ' || empresa_id || ': vivos / anulados / reversiones',
         count(*) filter (where status = 'confirmado' and asiento_origen_id is null)::text
         || ' / ' || count(*) filter (where status = 'reversado')::text
         || ' / ' || count(*) filter (where asiento_origen_id is not null)::text,
         'info'
    from public.journal_entries group by empresa_id

  union all
  -- La prueba de fuego: la 601111 de ANDINA mostraba D y H iguales (saldo 0).
  select 4, 'Reversiones', 'ANDINA 601111 · saldo deudor (debe ser > 0)',
         coalesce(max(saldo_deudor), 0)::text,
         case when coalesce(max(saldo_deudor), 0) > 0 then 'OK' else 'REVISAR' end
    from public.v_balance_comprobacion where empresa_id = 5 and codigo = '601111'

) v order by orden, chequeo;
