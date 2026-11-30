-- ============================================================================
-- 180_ordenes_servicio_transformacion.sql · 2026-11-26
-- MÓDULO "Órdenes de Servicio" (transformación): estampado de tela (y futuro tejeduría).
--
-- Flujo (decidido con Luis):
--   COT sin stock → Orden de Servicio (OS) → GUÍA DE TRASLADO al taller (stock sale de tu
--   zona hacia Partners/ESTAMPADO) → el taller factura el SERVICIO (compra tipo servicio, con
--   detracción, vinculada a la OS) y entrega su guía con los ROLLOS → INGRESO: un lote por
--   diseño del ítem estampado, con costo = tela enviada + servicio → venta normal.
--
-- Qué crea (todo idempotente; no borra nada):
--   1) disenos_estampado        catálogo de diseños (código = N° de lote del ítem estampado)
--   2) ordenes_servicio + os_lineas   cabecera (por empresa) y líneas por DISEÑO/PK · estados abierta/enviada/recibida_parcial/recibida/anulada
--   3) os_envios + os_envio_lineas        guía de traslado al taller (registro; se emite en Odoo)
--   4) os_recepciones + os_recepcion_lineas   ingreso desde el taller (lote por diseño, rollos, costos)
--   5) compras.os_id            vínculo factura de servicio ↔ OS
--   6) lote_bultos.estado 'en_servicio' (rollos que están en el taller; no cuentan como stock)
--   7) adjuntos: entidad 'orden_servicio' y concepto 'diseno' (foto del diseño, guías)
--   8) Zona ESTAMPADO dentro del almacén virtual PARTNERS de JHIRO y BENJI
--
-- MULTI-TENANT (164–168): tablas con empresa_id NOT NULL → política restrictiva mx_tenant_iso por
-- empresa; tablas hijas/catálogo → tenant_id con default mx_tenant_default() y política por tenant.
-- Este script usa set_config('app.tenant_id') porque hay 2 tenants activos y se insertan filas.
-- kardex NO se toca: ya admite 'salida' y 'entrada'; el tenant lo pone su default al insertar logueado.
-- ============================================================================
select set_config('app.tenant_id', '1', false);   -- JHIRO-GROUP (JHIRO y BENJI son del tenant 1)

begin;

-- ── 1) Catálogo de diseños ───────────────────────────────────────────────────
create table if not exists public.disenos_estampado (
  id          bigserial primary key,
  tenant_id   int         not null default public.mx_tenant_default(),
  codigo      varchar     not null check (btrim(codigo) <> ''),
  nombre      varchar,
  observaciones text,
  activo      boolean     not null default true,
  created_by  bigint,
  created_at  timestamptz not null default now()
);
create unique index if not exists ux_disenos_tenant_codigo on public.disenos_estampado (tenant_id, upper(btrim(codigo)));
create index if not exists idx_disenos_tenant on public.disenos_estampado (tenant_id);

-- ── 2) Orden de servicio ─────────────────────────────────────────────────────
create table if not exists public.ordenes_servicio (
  id              bigserial primary key,
  empresa_id      int         not null references public.empresa_config(id),
  numero          varchar     not null,
  proceso         varchar     not null default 'estampado',
  fecha           date        not null default current_date,
  estado          varchar     not null default 'abierta'
                  check (estado in ('abierta','enviada','recibida_parcial','recibida','anulada')),
  proveedor_id    bigint      references public.contacts(id),
  item_origen_id  bigint      references public.items(id),
  item_destino_id bigint      references public.items(id),
  diseno_id       bigint      references public.disenos_estampado(id),
  cantidad_pedida numeric     check (cantidad_pedida is null or cantidad_pedida > 0),
  packing_id      bigint      references public.packing(id) on delete set null,
  cot_numero      varchar,
  observaciones   text,
  cerrada_at      timestamptz,
  motivo_anulacion text,
  anulado_por     bigint,
  created_by      bigint,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists ux_os_empresa_numero on public.ordenes_servicio (empresa_id, numero);
create index if not exists idx_os_empresa    on public.ordenes_servicio (empresa_id, estado);
create index if not exists idx_os_packing    on public.ordenes_servicio (packing_id);
create index if not exists idx_os_proveedor  on public.ordenes_servicio (proveedor_id);

-- ── 2b) Líneas de la orden: un DISEÑO por línea, cada una con su PK/COT de origen y metros pedidos ──
-- (una OS puede agrupar varios PK del mismo cliente; la cabecera conserva diseno_id/packing_id solo por compatibilidad)
create table if not exists public.os_lineas (
  id              bigserial primary key,
  tenant_id       int         not null default public.mx_tenant_default(),
  os_id           bigint      not null references public.ordenes_servicio(id) on delete cascade,
  diseno_id       bigint      not null references public.disenos_estampado(id),
  packing_id      bigint      references public.packing(id) on delete set null,
  cot_numero      varchar,
  cantidad_pedida numeric     check (cantidad_pedida is null or cantidad_pedida > 0),
  observaciones   text,
  created_at      timestamptz not null default now()
);
create index if not exists idx_os_lineas_os      on public.os_lineas (os_id);
create index if not exists idx_os_lineas_packing on public.os_lineas (packing_id);
create index if not exists idx_os_lineas_tenant  on public.os_lineas (tenant_id);

-- ── 3) Guía de traslado al taller ───────────────────────────────────────────
create table if not exists public.os_envios (
  id              bigserial primary key,
  os_id           bigint      not null references public.ordenes_servicio(id) on delete cascade,
  empresa_id      int         not null references public.empresa_config(id),
  numero_guia     varchar     not null check (btrim(numero_guia) <> ''),
  fecha           date        not null default current_date,
  motivo          varchar     not null default '17',        -- SUNAT Cat.20: 17 = traslado de bienes para transformación
  punto_partida   text,
  punto_llegada   text,                                      -- dirección del taller según la guía (editable)
  observaciones   text,
  estado          varchar     not null default 'emitida' check (estado in ('emitida','anulada')),
  fecha_anulacion date,
  motivo_anulacion text,
  anulado_por     bigint,
  created_by      bigint,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists ux_os_envios_guia on public.os_envios (empresa_id, upper(numero_guia)) where estado <> 'anulada';
create index if not exists idx_os_envios_os on public.os_envios (os_id);

create table if not exists public.os_envio_lineas (
  id              bigserial primary key,
  tenant_id       int         not null default public.mx_tenant_default(),
  envio_id        bigint      not null references public.os_envios(id) on delete cascade,
  item_id         bigint      not null references public.items(id),
  lote_id         bigint      not null references public.lotes(id),
  ubicacion_id    integer     not null references public.ubicaciones(id),
  cantidad        numeric     not null check (cantidad > 0),
  cantidad_unidades numeric   not null default 0,
  costo_unitario  numeric     not null default 0,           -- PEN por unidad de medida (del lote)
  valor           numeric     not null default 0,
  bulto_ids       jsonb       not null default '[]'::jsonb, -- rollos enviados (lote_bultos.id), si el lote es de peso variable
  kardex_id       bigint,                                    -- fila de kardex de la salida (kardex es partitioned: sin FK)
  created_at      timestamptz not null default now()
);
create index if not exists idx_os_envio_lineas_envio on public.os_envio_lineas (envio_id);
create index if not exists idx_os_envio_lineas_lote  on public.os_envio_lineas (lote_id);
create index if not exists idx_os_envio_lineas_ten   on public.os_envio_lineas (tenant_id);

-- ── 4) Ingreso desde el taller (guía del proveedor) ─────────────────────────
create table if not exists public.os_recepciones (
  id              bigserial primary key,
  os_id           bigint      not null references public.ordenes_servicio(id) on delete cascade,
  empresa_id      int         not null references public.empresa_config(id),
  numero_guia     varchar,                                   -- guía de remisión del proveedor (opcional)
  fecha           date        not null default current_date,
  observaciones   text,
  estado          varchar     not null default 'emitida' check (estado in ('emitida','anulada')),
  fecha_anulacion date,
  motivo_anulacion text,
  anulado_por     bigint,
  created_by      bigint,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists idx_os_recepciones_os on public.os_recepciones (os_id);

create table if not exists public.os_recepcion_lineas (
  id              bigserial primary key,
  tenant_id       int         not null default public.mx_tenant_default(),
  recepcion_id    bigint      not null references public.os_recepciones(id) on delete cascade,
  diseno_id       bigint      references public.disenos_estampado(id),
  item_id         bigint      not null references public.items(id),
  lote_id         bigint      references public.lotes(id) on delete set null,
  numero_lote     varchar     not null,
  ubicacion_id    integer     not null references public.ubicaciones(id),
  cantidad        numeric     not null check (cantidad > 0),   -- metros
  cantidad_unidades numeric   not null default 0,              -- rollos
  rollos          jsonb       not null default '[]'::jsonb,    -- metros de cada rollo
  compra_id       bigint      references public.compras(id) on delete restrict,   -- factura del servicio que cubre esta línea
  costo_tela_unit numeric     not null default 0,              -- PEN/m: tela cruda enviada
  costo_servicio_unit numeric not null default 0,              -- PEN/m: servicio facturado
  costo_unitario  numeric     not null default 0,              -- total PEN/m
  costo_estado    varchar     not null default 'provisional' check (costo_estado in ('provisional','definitivo')),
  kardex_id       bigint,
  created_at      timestamptz not null default now()
);
create index if not exists idx_os_recep_lineas_recep  on public.os_recepcion_lineas (recepcion_id);
create index if not exists idx_os_recep_lineas_lote   on public.os_recepcion_lineas (lote_id);
create index if not exists idx_os_recep_lineas_compra on public.os_recepcion_lineas (compra_id);
create index if not exists idx_os_recep_lineas_ten    on public.os_recepcion_lineas (tenant_id);

-- Coherencia de empresa: la guía/ingreso es de la MISMA empresa que su orden de servicio
create or replace function public.fn_os_empresa_coherente() returns trigger
language plpgsql set search_path = public as $$
declare v int;
begin
  select empresa_id into v from public.ordenes_servicio where id = new.os_id;
  if v is distinct from new.empresa_id then
    raise exception 'OS: este documento es de la empresa % pero la orden de servicio es de la empresa %.', new.empresa_id, v;
  end if;
  return new;
end $$;
drop trigger if exists trg_os_envios_empresa on public.os_envios;
create trigger trg_os_envios_empresa before insert or update on public.os_envios for each row execute function public.fn_os_empresa_coherente();
drop trigger if exists trg_os_recep_empresa on public.os_recepciones;
create trigger trg_os_recep_empresa before insert or update on public.os_recepciones for each row execute function public.fn_os_empresa_coherente();

-- ── 5) Factura del servicio ↔ OS ────────────────────────────────────────────
alter table public.compras add column if not exists os_id bigint references public.ordenes_servicio(id) on delete set null;
create index if not exists idx_compras_os on public.compras (os_id) where os_id is not null;

-- ── 6) Rollos en el taller: nuevo estado de lote_bultos ─────────────────────
do $$
declare v_def text; v_vals text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'lote_bultos_estado_check';
  if v_def is not null and v_def not like '%en_servicio%' then
    v_vals := replace(replace((regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1], '::character varying', ''), '::text', '');
    execute 'alter table public.lote_bultos drop constraint lote_bultos_estado_check';
    execute 'alter table public.lote_bultos add constraint lote_bultos_estado_check check (estado in (' || v_vals || ', ''en_servicio''))';
  end if;
end $$;

-- ── 7) Adjuntos: entidad 'orden_servicio' (+ guías) y concepto 'diseno' ─────
do $$
declare v_def text; v_vals text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'adjuntos_entidad_check';
  if v_def is not null and v_def not like '%orden_servicio%' then
    v_vals := replace(replace((regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1], '::character varying', ''), '::text', '');
    execute 'alter table public.adjuntos drop constraint adjuntos_entidad_check';
    execute 'alter table public.adjuntos add constraint adjuntos_entidad_check check (entidad in (' || v_vals || ', ''orden_servicio'', ''os_envio'', ''os_recepcion''))';
  end if;
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'adjuntos_concepto_check';
  if v_def is not null and v_def not like '%''diseno''%' then
    v_vals := replace(replace((regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1], '::character varying', ''), '::text', '');
    execute 'alter table public.adjuntos drop constraint adjuntos_concepto_check';
    execute 'alter table public.adjuntos add constraint adjuntos_concepto_check check (concepto in (' || v_vals || ', ''diseno''))';
  end if;
end $$;

-- ── 8) RLS + permisos (patrón del SQL 165) ──────────────────────────────────
do $$
declare t text;
begin
  -- Con empresa_id NOT NULL → aislamiento por empresas del usuario
  foreach t in array array['ordenes_servicio','os_envios','os_recepciones'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists mx_auth_all on public.%I', t);
    execute format('create policy mx_auth_all on public.%I for all to authenticated using (true) with check (true)', t);
    execute format('drop policy if exists mx_tenant_iso on public.%I', t);
    execute format('create policy mx_tenant_iso on public.%I as restrictive for all to public
      using (empresa_id = any ((select public.mx_empresas_ids())::int[]))
      with check (empresa_id = any ((select public.mx_empresas_ids())::int[]))', t);
  end loop;
  -- Hijas y catálogo → por tenant
  foreach t in array array['disenos_estampado','os_lineas','os_envio_lineas','os_recepcion_lineas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists mx_auth_all on public.%I', t);
    execute format('create policy mx_auth_all on public.%I for all to authenticated using (true) with check (true)', t);
    execute format('drop policy if exists mx_tenant_iso on public.%I', t);
    execute format('create policy mx_tenant_iso on public.%I as restrictive for all to public
      using (tenant_id = (select public.mx_tenant_id())) with check (tenant_id = (select public.mx_tenant_id()))', t);
  end loop;
  foreach t in array array['ordenes_servicio','os_lineas','os_envios','os_recepciones','disenos_estampado','os_envio_lineas','os_recepcion_lineas'] loop
    execute format('revoke all on public.%I from anon, public', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('grant usage, select on sequence public.%I to authenticated, service_role', t || '_id_seq');
  end loop;
end $$;

-- ── 9) Zona Partners/ESTAMPADO en JHIRO y BENJI (almacén virtual PARTNERS de cada empresa) ──
insert into public.ubicaciones (almacen_id, codigo, nombre, tipo, activo)
select a.id, 'ESTAMPADO', 'Estampado (taller externo)', 'otro', true
  from public.almacenes a
  join public.empresa_config e on e.id = a.empresa_id
 where a.codigo = 'PARTNERS' and e.codigo in ('JHIRO', 'BENJI')
   and not exists (select 1 from public.ubicaciones u where u.almacen_id = a.id and u.codigo = 'ESTAMPADO');

commit;

-- ── VERIFICACIÓN (debe mostrar: 7 tablas, política restrictiva en cada una, 2 zonas ESTAMPADO, compras.os_id) ──
select 'tablas_os' as chequeo, count(*)::text as valor
  from information_schema.tables where table_schema = 'public'
   and table_name in ('disenos_estampado','ordenes_servicio','os_lineas','os_envios','os_envio_lineas','os_recepciones','os_recepcion_lineas')
union all
select 'politicas_mx_tenant_iso', count(*)::text from pg_policies
 where schemaname = 'public' and policyname = 'mx_tenant_iso'
   and tablename in ('disenos_estampado','ordenes_servicio','os_lineas','os_envios','os_envio_lineas','os_recepciones','os_recepcion_lineas')
union all
select 'zonas_ESTAMPADO', string_agg(e.codigo, ', ') from public.ubicaciones u
  join public.almacenes a on a.id = u.almacen_id join public.empresa_config e on e.id = a.empresa_id where u.codigo = 'ESTAMPADO'
union all
select 'compras.os_id', count(*)::text from information_schema.columns where table_schema='public' and table_name='compras' and column_name='os_id'
union all
select 'bultos_en_servicio', (pg_get_constraintdef(oid) like '%en_servicio%')::text from pg_constraint where conname = 'lote_bultos_estado_check'
union all
select 'adjuntos_orden_servicio', (pg_get_constraintdef(oid) like '%orden_servicio%')::text from pg_constraint where conname = 'adjuntos_entidad_check';
