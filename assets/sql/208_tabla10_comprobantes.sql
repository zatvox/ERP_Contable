-- ============================================================================
-- 208 · CATÁLOGO 10 DE SUNAT (tipos de comprobante) — 2026-12-07
-- ----------------------------------------------------------------------------
-- Hasta hoy los tipos de comprobante estaban escritos a mano en el HTML de
-- cada modal (3 opciones en Compras, otras en Ventas) y repetidos como mapa
-- en libros-tributarios.js. Cada código nuevo de SUNAT era un cambio de
-- código y un push.
--
-- Ahora es un catálogo POR TENANT (no por empresa: el Catálogo 10 es de
-- SUNAT, lo mismo para JHIRO que para BENJI), editable desde Configuración.
--
-- Banderas, y por qué existe cada una:
--   aplica_compra / aplica_venta  · en qué lado del negocio aparece
--   credito_fiscal                · si sustenta crédito fiscal de IGV. La
--                                   boleta común NO; la factura y la DAM SÍ.
--   requiere_referencia           · NC y ND no existen solas: apuntan al
--                                   comprobante que corrigen
--   registro_directo              · si se puede elegir en el modal de nuevo
--                                   registro. Las NC/ND van en FALSE a
--                                   propósito: nacen desde el documento
--                                   original para quedar enlazadas. Dejarlas
--                                   sueltas permite notas huérfanas que
--                                   descuadran el Registro de Compras.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

create table if not exists public.tipos_comprobante (
  id               bigserial primary key,
  tenant_id        int     not null default public.mx_tenant_default(),
  codigo           text    not null,
  nombre           text    not null,
  aplica_compra    boolean not null default false,
  aplica_venta     boolean not null default false,
  credito_fiscal   boolean not null default false,
  requiere_referencia boolean not null default false,
  registro_directo boolean not null default true,
  solo_servicio    boolean not null default false,
  orden            int     not null default 100,
  activo           boolean not null default true,
  nota             text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index if not exists ux_tipos_comprobante_tenant_codigo
  on public.tipos_comprobante (tenant_id, codigo);
create index if not exists idx_tipos_comprobante_tenant
  on public.tipos_comprobante (tenant_id);

-- ── RLS: mismo patrón de tabla por tenant del SQL 165 ───────────────────────
do $$ begin
  execute 'alter table public.tipos_comprobante enable row level security';
  execute 'drop policy if exists mx_auth_all on public.tipos_comprobante';
  execute 'create policy mx_auth_all on public.tipos_comprobante for all to authenticated using (true) with check (true)';
  execute 'drop policy if exists mx_tenant_iso on public.tipos_comprobante';
  execute 'create policy mx_tenant_iso on public.tipos_comprobante as restrictive for all to public
             using (tenant_id = (select public.mx_tenant_id()))
             with check (tenant_id = (select public.mx_tenant_id()))';
  execute 'grant select, insert, update, delete on public.tipos_comprobante to authenticated';
  execute 'grant usage, select on sequence public.tipos_comprobante_id_seq to authenticated';
end $$;

-- ── Semilla: Catálogo 10, los que de verdad circulan en el negocio ──────────
-- Se siembra para CADA tenant activo. Reejecutable: on conflict no pisa lo
-- que el usuario ya editó (solo rellena lo que falta).
do $$
declare t record;
begin
  for t in select id from public.tenants where estado = 'activo' loop
    insert into public.tipos_comprobante
      (tenant_id, codigo, nombre, aplica_compra, aplica_venta, credito_fiscal,
       requiere_referencia, registro_directo, solo_servicio, orden, nota)
    values
      (t.id,'01','Factura',                                  true,  true,  true,  false, true,  false,  10, 'El comprobante normal entre empresas. Sustenta crédito fiscal.'),
      (t.id,'03','Boleta de venta',                          true,  true,  false, false, true,  false,  20, 'No da crédito fiscal. En compras el gasto es deducible con tope (6% de lo anotado en el registro, máx. 200 UIT).'),
      (t.id,'02','Recibo por honorarios',                    true,  false, false, false, true,  true,   30, 'Renta de 4ta: retención de 8% si supera el umbral y el proveedor no tiene suspensión.'),
      (t.id,'04','Liquidación de compra',                    true,  false, true,  false, true,  false,  40, 'La emite el comprador cuando el vendedor no puede emitir (productor primario sin RUC). El comprador retiene el IGV.'),
      (t.id,'14','Recibo por servicios públicos',            true,  false, true,  false, true,  true,   50, 'Luz, agua, teléfono, telex. Sustenta crédito fiscal.'),
      (t.id,'50','Declaración Aduanera de Mercancías (DAM)', true,  false, true,  false, true,  false,  60, 'Importación definitiva. El crédito fiscal es el IGV pagado en aduana, no el de la factura del exterior.'),
      (t.id,'52','Despacho simplificado de importación',     true,  false, true,  false, true,  false,  70, 'Importación simplificada (envíos de menor valor).'),
      (t.id,'91','Comprobante de no domiciliado',            true,  false, false, false, true,  false,  80, 'Invoice del exterior. No lleva IGV: el IGV de la importación entra por la DAM (50).'),
      (t.id,'20','Comprobante de retención',                 true,  true,  false, false, true,  false,  90, 'Régimen de Retenciones del IGV.'),
      (t.id,'40','Comprobante de percepción',                true,  true,  false, false, true,  false, 100, 'Régimen de Percepciones del IGV.'),
      (t.id,'12','Ticket o cinta de máquina registradora',   true,  false, false, false, true,  false, 110, 'Solo da crédito fiscal si identifica al adquirente con RUC y discrimina el IGV.'),
      (t.id,'00','Otros',                                    true,  false, false, false, true,  false, 120, 'Comodín para documentos que no encajan en ningún código.'),
      (t.id,'07','Nota de crédito',                          true,  true,  false, true,  false, false, 130, 'Nace desde el comprobante que corrige, no desde el modal de nuevo registro.'),
      (t.id,'08','Nota de débito',                           true,  true,  false, true,  false, false, 140, 'Nace desde el comprobante que corrige, no desde el modal de nuevo registro.'),
      (t.id,'97','Nota de crédito - no domiciliado',         true,  false, false, true,  false, false, 150, null),
      (t.id,'98','Nota de débito - no domiciliado',          true,  false, false, true,  false, false, 160, null),
      (t.id,'09','Guía de remisión - remitente',             false, false, false, false, false, false, 170, 'No es comprobante de pago: no va al Registro de Compras ni de Ventas.'),
      (t.id,'31','Guía de remisión - transportista',         false, false, false, false, false, false, 180, 'No es comprobante de pago.')
    on conflict (tenant_id, codigo) do nothing;
  end loop;
end $$;

-- ── Verificación ────────────────────────────────────────────────────────────
select 'tipos sembrados por tenant' as control, tenant_id, count(*)::text as n
  from public.tipos_comprobante group by tenant_id order by tenant_id;

select 'los que salen en el modal de nueva compra' as control,
       string_agg(codigo || ' ' || nombre, ' · ' order by orden) as lista
  from public.tipos_comprobante
 where tenant_id = 1 and activo and aplica_compra and registro_directo;
