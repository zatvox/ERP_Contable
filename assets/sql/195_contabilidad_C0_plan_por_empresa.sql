-- ============================================================================
-- 195_contabilidad_C0_plan_por_empresa.sql   (2026-12-03)
-- MÓDULO CONTABILIDAD — ETAPA C0: "cada empresa, su propia contabilidad".
--
-- Analogía: hasta hoy las 3 empresas comían del mismo menú (un solo plan de
-- cuentas). Si JHIRO renombraba una cuenta, BENJI veía el cambio. Desde aquí
-- cada empresa tiene SU carta: mismo origen, pero la edita sin tocar a nadie.
--
-- Qué hace (idempotente, se puede correr dos veces):
--   1) plan_cuentas pasa a ser POR EMPRESA (empresa_id) y se clona a cada una.
--      Las líneas de asientos ya existentes se reapuntan a la copia correcta.
--   2) series_documentos.cuenta_contable → cuenta de CxC por serie de venta
--      (FFFI → 1212..01, NV01 → 1212..02) para agrupar reportes por serie.
--   3) config_cuentas → qué cuenta usa cada módulo por defecto, editable por
--      empresa desde Contabilidad → Configuración.
--   4) glosas_contables → nota del usuario para el asiento de un documento,
--      escrita ANTES de guardar el documento (tab "Apuntes contables").
--   5) journal_entries: un solo asiento vivo por documento origen (idempotencia).
--   6) periodos_contables: mes cerrado = mes BLOQUEADO (trigger), con
--      reapertura justificada y asistida (periodos_reaperturas).
--
-- MULTI-TENANT (164–168): todas las tablas nuevas llevan empresa_id NOT NULL y
-- política restrictiva mx_tenant_iso, igual que el 165/193. Este script INSERTA
-- filas (clon del plan + seed de config), por eso fija app.tenant_id.
-- ============================================================================
begin;

select set_config('app.tenant_id', '1', false);   -- JHIRO-GROUP (JHIRO y BENJI)

-- ════════════════════════════════════════════════════════════════════════════
-- 1) PLAN DE CUENTAS POR EMPRESA
-- ════════════════════════════════════════════════════════════════════════════
alter table public.plan_cuentas
  add column if not exists empresa_id integer references public.empresa_config(id);

-- 1.0 · Soltar ANTES los únicos viejos que impiden repetir el código.
-- El 165 convirtió plan_cuentas en catálogo por tenant y dejó el único como
-- (tenant_id, codigo). Si no se suelta primero, el clon del plan a la segunda
-- empresa choca contra él (error 23505). Se busca por contenido, no por nombre,
-- porque cada base pudo quedar con un nombre distinto.
do $$
declare r record;
begin
  for r in
    select con.conname, con.contype
      from pg_constraint con
     where con.conrelid = 'public.plan_cuentas'::regclass
       and con.contype = 'u'
       and exists (select 1 from unnest(con.conkey) k
                    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k
                   where a.attname = 'codigo')
       and not exists (select 1 from unnest(con.conkey) k
                        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k
                       where a.attname = 'empresa_id')
  loop
    execute format('alter table public.plan_cuentas drop constraint %I', r.conname);
  end loop;

  for r in
    select i.relname as idx
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
     where x.indrelid = 'public.plan_cuentas'::regclass
       and x.indisunique and not x.indisprimary
       and exists (select 1 from unnest(string_to_array(x.indkey::text, ' ')::smallint[]) k
                    join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k
                   where a.attname = 'codigo')
       and not exists (select 1 from unnest(string_to_array(x.indkey::text, ' ')::smallint[]) k
                        join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k
                       where a.attname = 'empresa_id')
  loop
    execute format('drop index if exists public.%I', r.idx);
  end loop;
end $$;

-- 1.1 · La empresa más antigua se queda con el plan actual; las demás reciben
--       una copia idéntica con saldos en cero (los saldos se recalculan abajo).
do $$
declare v_base int; r record; v_tiene_tenant boolean;
begin
  select min(id) into v_base from public.empresa_config where activo;
  if v_base is null then return; end if;

  update public.plan_cuentas set empresa_id = v_base where empresa_id is null;

  v_tiene_tenant := exists (select 1 from information_schema.columns
                             where table_schema = 'public' and table_name = 'plan_cuentas'
                               and column_name = 'tenant_id');

  for r in select id, tenant_id from public.empresa_config where activo and id <> v_base loop
    if v_tiene_tenant then
      -- El tenant del clon es el de SU empresa, no el de la empresa base.
      insert into public.plan_cuentas
        (codigo, nombre, tipo, categoria_balance, nivel, codigo_padre, moneda,
         permite_conciliacion, grupo_reporte, subgrupo, subgrupo_fino,
         naturaleza_saldo, saldo_debe, saldo_haber, activo, empresa_id, tenant_id)
      select
         pc.codigo, pc.nombre, pc.tipo, pc.categoria_balance, pc.nivel, pc.codigo_padre, pc.moneda,
         pc.permite_conciliacion, pc.grupo_reporte, pc.subgrupo, pc.subgrupo_fino,
         pc.naturaleza_saldo, 0, 0, pc.activo, r.id, r.tenant_id
      from public.plan_cuentas pc
      where pc.empresa_id = v_base
        and not exists (select 1 from public.plan_cuentas x
                         where x.empresa_id = r.id and x.codigo = pc.codigo);
    else
      insert into public.plan_cuentas
        (codigo, nombre, tipo, categoria_balance, nivel, codigo_padre, moneda,
         permite_conciliacion, grupo_reporte, subgrupo, subgrupo_fino,
         naturaleza_saldo, saldo_debe, saldo_haber, activo, empresa_id)
      select
         pc.codigo, pc.nombre, pc.tipo, pc.categoria_balance, pc.nivel, pc.codigo_padre, pc.moneda,
         pc.permite_conciliacion, pc.grupo_reporte, pc.subgrupo, pc.subgrupo_fino,
         pc.naturaleza_saldo, 0, 0, pc.activo, r.id
      from public.plan_cuentas pc
      where pc.empresa_id = v_base
        and not exists (select 1 from public.plan_cuentas x
                         where x.empresa_id = r.id and x.codigo = pc.codigo);
    end if;
  end loop;
end $$;

-- 1.2 · Reapuntar las líneas de asientos a la copia de SU empresa.
update public.journal_entry_lines jel
   set account_id = pc2.id
  from public.journal_entries je,
       public.plan_cuentas pc1,
       public.plan_cuentas pc2
 where je.id  = jel.journal_entry_id
   and pc1.id = jel.account_id
   and pc2.empresa_id = je.empresa_id
   and pc2.codigo     = pc1.codigo
   and pc1.empresa_id is distinct from je.empresa_id;

-- 1.3 · Unicidad: el código ya no es único en el mundo, es único DENTRO de la empresa.
create unique index if not exists ux_plan_cuentas_empresa_codigo
  on public.plan_cuentas (empresa_id, codigo);

update public.plan_cuentas set empresa_id = (select min(id) from public.empresa_config where activo)
 where empresa_id is null;
alter table public.plan_cuentas alter column empresa_id set not null;
create index if not exists idx_plan_cuentas_empresa on public.plan_cuentas (empresa_id);

-- 1.4 · Recalcular saldos acumulados por cuenta (ahora que cada una es de su empresa).
update public.plan_cuentas pc
   set saldo_debe  = coalesce(s.d, 0),
       saldo_haber = coalesce(s.h, 0)
  from (select account_id, sum(debe) d, sum(haber) h
          from public.journal_entry_lines group by account_id) s
 where s.account_id = pc.id;

update public.plan_cuentas pc
   set saldo_debe = 0, saldo_haber = 0
 where not exists (select 1 from public.journal_entry_lines l where l.account_id = pc.id)
   and (pc.saldo_debe <> 0 or pc.saldo_haber <> 0);

-- 1.5 · RLS: plan_cuentas deja de ser catálogo global y pasa a aislarse por empresa.
do $$ begin
  execute 'alter table public.plan_cuentas enable row level security';
  execute 'drop policy if exists mx_global_ins on public.plan_cuentas';
  execute 'drop policy if exists mx_global_upd on public.plan_cuentas';
  execute 'drop policy if exists mx_global_del on public.plan_cuentas';
  execute 'drop policy if exists mx_auth_all on public.plan_cuentas';
  execute 'create policy mx_auth_all on public.plan_cuentas for all to authenticated using (true) with check (true)';
  execute 'drop policy if exists mx_tenant_iso on public.plan_cuentas';
  execute 'create policy mx_tenant_iso on public.plan_cuentas as restrictive for all to public
             using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
             with check (empresa_id = any ((select public.mx_empresas_ids())::int[]))';
  execute 'grant select, insert, update, delete on public.plan_cuentas to authenticated';
  execute 'grant usage, select on sequence public.plan_cuentas_id_seq to authenticated';
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 2) CUENTA CONTABLE POR SERIE DE VENTA  (FFFI → 1212..01, NV01 → 1212..02)
-- ════════════════════════════════════════════════════════════════════════════
alter table public.series_documentos
  add column if not exists cuenta_contable text;

comment on column public.series_documentos.cuenta_contable is
  'Cuenta de cuentas por cobrar que usa esta serie al generar el asiento de venta. '
  'Si está vacía se usa config_cuentas (ventas/cxc_cliente). Permite agrupar reportes por serie.';

-- ════════════════════════════════════════════════════════════════════════════
-- 3) CUENTAS POR DEFECTO DE CADA MÓDULO  (editable por empresa)
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.config_cuentas (
  id             bigserial primary key,
  empresa_id     integer not null references public.empresa_config(id),
  modulo         text    not null,          -- ventas | compras | cobranzas | tesoreria | importaciones | rrhh | inventario
  clave          text    not null,          -- identificador estable que usa el código
  etiqueta       text    not null,          -- lo que lee el usuario
  cuenta_codigo  text,                      -- null = sin configurar (el motor avisa)
  descripcion    text,
  obligatoria    boolean not null default true,
  activo         boolean not null default true,
  created_at     timestamptz default now(),
  updated_at     timestamptz default now(),
  unique (empresa_id, modulo, clave)
);
create index if not exists idx_config_cuentas_empresa on public.config_cuentas (empresa_id, modulo);

-- 3.1 · Seed: el estándar PCGE que ya usaba el código, ahora visible y editable.
do $$
declare e record; c record;
  seed constant text[][] := array[
    -- modulo, clave, etiqueta, cuenta, descripcion, obligatoria
    array['ventas','cxc_cliente','Cuentas por cobrar (cliente)','1212','Debe del asiento de venta. Puede sobreescribirse por serie.','t'],
    array['ventas','ventas_mercaderia','Ingreso por ventas','7011','Haber: venta de mercadería (base imponible).','t'],
    array['ventas','igv_ventas','IGV de ventas (débito fiscal)','40111','Haber: IGV que cobras al cliente.','t'],
    array['ventas','anticipo_cliente','Anticipos de clientes','1221','Haber: dinero recibido antes de facturar.','f'],
    array['ventas','devolucion_ventas','Devoluciones sobre ventas (NC)','7411','Debe: nota de crédito de venta.','f'],
    array['ventas','costo_ventas','Costo de ventas','6911','Debe: costo del lote que sale con la guía de despacho.','t'],
    array['ventas','salida_existencias','Existencias (salida por despacho)','2011','Haber: baja de inventario al despachar.','t'],
    array['compras','cxp_proveedor','Cuentas por pagar (proveedor)','4212','Haber del asiento de compra.','t'],
    array['compras','compras_mercaderia','Compras de mercadería','6011','Debe: compra nacional de bienes.','t'],
    array['compras','igv_compras','IGV de compras (crédito fiscal)','40111','Debe: IGV que te cobra el proveedor.','t'],
    array['compras','existencias','Existencias (ingreso por guía)','2011','Debe: alta de inventario con la guía de ingreso.','t'],
    array['compras','variacion_existencias','Variación de existencias','6111','Haber: contrapartida del ingreso a almacén.','t'],
    array['compras','servicios_terceros','Servicios prestados por terceros','6391','Debe: compras de servicio sin inventario.','t'],
    array['compras','honorarios_rh','Honorarios profesionales (RH)','6321','Debe: recibo por honorarios.','f'],
    array['compras','rh_por_pagar','Honorarios por pagar','4241','Haber: neto a pagar del RH.','f'],
    array['compras','retencion_4ta','Retención renta 4ta categoría','40172','Haber: 8% retenido del RH.','f'],
    array['compras','percepcion_igv','Percepciones IGV por aplicar','40113','Debe: percepción que te cobró el proveedor.','f'],
    array['cobranzas','banco_default','Banco por defecto','1041','Si la cuenta bancaria no tiene cuenta contable propia.','t'],
    array['cobranzas','caja','Caja','1011','Cobros y pagos en efectivo.','t'],
    array['cobranzas','retencion_igv_cliente','Retenciones IGV de clientes','401141','Debe: comprobante de retención que te entrega el cliente.','f'],
    array['cobranzas','letras_por_cobrar','Letras por cobrar','1233','Debe: canje de factura por letra.','f'],
    array['cobranzas','dif_cambio_ganancia','Ganancia por diferencia de cambio','77611','Haber: el dólar subió a tu favor.','t'],
    array['cobranzas','dif_cambio_perdida','Pérdida por diferencia de cambio','67611','Debe: el dólar se movió en contra.','t'],
    array['cobranzas','redondeo_ingreso','Sobrante por redondeo','7599','Haber: céntimos a favor al cobrar.','f'],
    array['cobranzas','redondeo_gasto','Faltante por redondeo','6599','Debe: céntimos en contra al cobrar.','f'],
    array['tesoreria','gastos_varios','Gastos diversos de gestión','6391','Debe: gasto suelto registrado en Tesorería.','t'],
    array['tesoreria','caja_chica','Caja chica','1012','Fondo fijo de oficina.','f'],
    array['tesoreria','transferencia_transito','Transferencias en tránsito','1031','Puente entre dos cuentas propias.','f'],
    array['importaciones','existencias_transito','Mercadería en tránsito','2811','Debe: lo embarcado que aún no llega.','f'],
    array['importaciones','derechos_aduana','Derechos aduaneros','6091','Debe: ad valorem y derechos de la DAM.','f'],
    array['importaciones','igv_importacion','IGV de importación','40111','Debe: IGV pagado en la DAM.','f'],
    array['rrhh','sueldos','Sueldos y salarios','6211','Debe: remuneración bruta de la planilla.','f'],
    array['rrhh','essalud','EsSalud (aporte del empleador)','6271','Debe: 9% de aporte.','f'],
    array['rrhh','onp','ONP por pagar','40321','Haber: 13% retenido al trabajador.','f'],
    array['rrhh','renta_5ta','Retención renta 5ta categoría','40173','Haber: retención de 5ta.','f'],
    array['rrhh','remuneraciones_pagar','Remuneraciones por pagar','4111','Haber: neto a depositar al trabajador.','f']
  ];
  i int;
begin
  for e in select id from public.empresa_config where activo loop
    for i in 1 .. array_length(seed, 1) loop
      insert into public.config_cuentas
        (empresa_id, modulo, clave, etiqueta, cuenta_codigo, descripcion, obligatoria)
      values
        (e.id, seed[i][1], seed[i][2], seed[i][3], seed[i][4], seed[i][5], seed[i][6] = 't')
      on conflict (empresa_id, modulo, clave) do nothing;
    end loop;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 4) GLOSAS CONTABLES DEL DOCUMENTO (el usuario las escribe antes de guardar)
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.glosas_contables (
  id          bigserial primary key,
  empresa_id  integer not null references public.empresa_config(id),
  origen_tipo text    not null,       -- 'venta','compra','cobro','pago_proveedor','guia_despacho',...
  origen_id   bigint  not null,
  glosa       text    not null,
  created_by  bigint  references public.users(id),
  created_at  timestamptz default now(),
  updated_at  timestamptz default now(),
  unique (empresa_id, origen_tipo, origen_id)
);
comment on table public.glosas_contables is
  'Nota libre del usuario que se copia a la descripción del asiento del documento. '
  'Se escribe desde el tab "Apuntes contables" del modal; el asiento en sí NUNCA se edita desde ahí.';

-- ════════════════════════════════════════════════════════════════════════════
-- 5) UN SOLO ASIENTO VIVO POR DOCUMENTO  (idempotencia del motor)
-- ════════════════════════════════════════════════════════════════════════════
-- Si un documento se edita, el motor reversa el asiento anterior (status
-- 'reversado') y crea el nuevo. Este índice impide dos asientos vivos del mismo
-- documento, que es el bug clásico de los ERP: el reporte suma dos veces.
create unique index if not exists ux_journal_origen_vivo
  on public.journal_entries (empresa_id, origen_tipo, origen_id)
  where origen_tipo is not null and origen_id is not null and status <> 'reversado';

create index if not exists idx_journal_origen
  on public.journal_entries (origen_tipo, origen_id);

alter table public.journal_entries
  add column if not exists generado_automatico boolean not null default false,
  add column if not exists version_motor       integer not null default 1,
  add column if not exists regenerado_at       timestamptz;

-- ════════════════════════════════════════════════════════════════════════════
-- 6) MES CERRADO = MES BLOQUEADO
-- ════════════════════════════════════════════════════════════════════════════
alter table public.periodos_contables
  add column if not exists declarado         boolean not null default false,
  add column if not exists fecha_declaracion date,
  add column if not exists conciliado        boolean not null default false;

alter table public.periodos_contables drop constraint if exists periodos_contables_estado_check;
alter table public.periodos_contables
  add constraint periodos_contables_estado_check
  check (estado in ('abierto', 'cerrado', 'reabierto'));

-- 6.1 · Expediente de reapertura: por qué se abrió un mes ya declarado.
create table if not exists public.periodos_reaperturas (
  id                bigserial primary key,
  empresa_id        integer     not null references public.empresa_config(id),
  periodo           varchar(7)  not null,
  motivo_tipo       text        not null
                      check (motivo_tipo in ('igv_ventas','igv_compras','renta','detraccion',
                                             'cuenta_errada','importe_errado','documento_faltante','otro')),
  motivo_detalle    text        not null,
  cuentas_revisadas text,                       -- códigos que el asistente exploró
  importe_declarado numeric(14,2),              -- lo que dice la declaración / SUNAT
  importe_sistema   numeric(14,2),              -- lo que dice el ERP
  diferencia        numeric(14,2),
  correccion_propuesta text,
  estado            text        not null default 'abierta'
                      check (estado in ('abierta','resuelta','anulada')),
  asiento_ajuste_id bigint      references public.journal_entries(id),
  abierto_por       bigint      references public.users(id),
  abierto_at        timestamptz default now(),
  cerrado_por       bigint      references public.users(id),
  cerrado_at        timestamptz
);
create index if not exists idx_reaperturas_periodo on public.periodos_reaperturas (empresa_id, periodo);

-- 6.2 · El candado de verdad: en la base de datos, no solo en la pantalla.
create or replace function public.fn_bloquea_periodo_cerrado() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_estado text; v_emp int; v_per varchar(7);
begin
  v_emp := coalesce(new.empresa_id, old.empresa_id);
  v_per := coalesce(new.periodo_contable, old.periodo_contable);
  if v_emp is null or v_per is null then return coalesce(new, old); end if;

  select estado into v_estado
    from public.periodos_contables
   where empresa_id = v_emp and periodo = v_per;

  if v_estado = 'cerrado' then
    raise exception 'El período % está CERRADO para esta empresa. Para modificarlo, reábrelo desde Contabilidad → Períodos indicando el motivo.', v_per
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists trg_bloquea_periodo on public.journal_entries;
create trigger trg_bloquea_periodo
  before insert or update or delete on public.journal_entries
  for each row execute function public.fn_bloquea_periodo_cerrado();

-- 6.3 · RLS de las tablas nuevas (mismo criterio que el 165/193).
do $$ declare t text; begin
  foreach t in array array['config_cuentas', 'glosas_contables', 'periodos_reaperturas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists mx_auth_all on public.%I', t);
    execute format('create policy mx_auth_all on public.%I for all to authenticated using (true) with check (true)', t);
    execute format('drop policy if exists mx_tenant_iso on public.%I', t);
    execute format('create policy mx_tenant_iso on public.%I as restrictive for all to public
                      using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
                      with check (empresa_id = any ((select public.mx_empresas_ids())::int[]))', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant usage, select on sequence public.%I to authenticated', t || '_id_seq');
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 7) VISTA: cuentas configuradas que NO existen en el plan de la empresa
--     (el "semáforo" de la pantalla de Configuración contable)
-- ════════════════════════════════════════════════════════════════════════════
create or replace view public.v_config_cuentas_estado as
select cc.id, cc.empresa_id, cc.modulo, cc.clave, cc.etiqueta,
       cc.cuenta_codigo, cc.obligatoria,
       pc.nombre as cuenta_nombre,
       case
         when cc.cuenta_codigo is null or cc.cuenta_codigo = '' then 'sin_configurar'
         when pc.id is null                                     then 'no_existe'
         when not pc.activo                                     then 'inactiva'
         else 'ok'
       end as estado
  from public.config_cuentas cc
  left join public.plan_cuentas pc
         on pc.empresa_id = cc.empresa_id and pc.codigo = cc.cuenta_codigo
 where cc.activo;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN (resultados visibles en el panel de Supabase)
-- ════════════════════════════════════════════════════════════════════════════
select 'plan de cuentas por empresa' as control,
       e.nombre_comercial, count(pc.id) as cuentas
  from public.empresa_config e
  left join public.plan_cuentas pc on pc.empresa_id = e.id
 where e.activo group by e.nombre_comercial order by 2;

select 'cuentas configuradas con problema' as control, empresa_id, modulo, clave, cuenta_codigo, estado
  from public.v_config_cuentas_estado
 where estado <> 'ok' order by empresa_id, modulo, clave;

select 'lineas de asiento apuntando a otra empresa (debe ser 0)' as control, count(*) as filas
  from public.journal_entry_lines jel
  join public.journal_entries je on je.id = jel.journal_entry_id
  join public.plan_cuentas pc    on pc.id = jel.account_id
 where pc.empresa_id <> je.empresa_id;

select 'documentos con mas de un asiento vivo (debe ser 0)' as control, count(*) as filas
  from (select empresa_id, origen_tipo, origen_id
          from public.journal_entries
         where origen_tipo is not null and origen_id is not null and status <> 'reversado'
         group by 1,2,3 having count(*) > 1) x;
