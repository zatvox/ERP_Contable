-- ============================================================================
-- 248 — Diferencia de cambio / redondeo en el cobro individual
-- ============================================================================
-- Hasta hoy el modal de cobro "despejaba" el T.C. para que
--   recibido x TC = aplicado  (exacto, sin residuo).
-- Eso guardaba un T.C. calculado (p.ej. 3.50299625) en vez del T.C. real de
-- SBS/SUNAT. El art. 61 de la LIR exige el T.C. publicado, y la NIC 21 (p.28)
-- exige reconocer en resultados la diferencia que aparece al liquidar.
--
-- A partir de aquí el T.C. MANDA y el residuo se guarda explicitamente:
--   cobros.diferencia_cambio  (+ ganancia / - perdida, en moneda del documento)
--   cobros.cuenta_ajuste      (ya existia) = a que cuenta va ese residuo
--
-- QUE CUENTA CORRESPONDE (criterio contable, no cosmetico):
--   * Factura en PEN cobrada en USD -> la CxC es una partida monetaria en la
--     moneda funcional. NO hay exposicion cambiaria: el cliente debe soles y
--     esos soles se extinguen. El residuo es REDONDEO DE CONVERSION.
--         ganancia 759911  /  perdida 659311
--   * Factura en USD (cobrada en USD o en PEN) -> la CxC es partida monetaria
--     en moneda extranjera. Si el T.C. de cobro difiere del de emision, hay
--     DIFERENCIA DE CAMBIO real (NIC 21 p.28, art. 61 LIR).
--         ganancia 776111  /  perdida 676111
--
-- Bloque 1: columna + comentarios
-- Bloque 2: vista de rastreo
-- Bloque 3: verificacion
-- ============================================================================

-- ── BLOQUE 1 ────────────────────────────────────────────────────────────────
alter table public.cobros
  add column if not exists diferencia_cambio numeric(14,2) not null default 0;

alter table public.pagos_proveedores
  add column if not exists diferencia_cambio numeric(14,2) not null default 0;

alter table public.pagos_proveedores
  add column if not exists cuenta_ajuste text;

comment on column public.cobros.diferencia_cambio is
  'Residuo al liquidar: (recibido x TC real) - aplicado, en moneda del documento. '
  '+ ganancia / - perdida. La cuenta destino va en cuenta_ajuste.';
comment on column public.cobros.cuenta_ajuste is
  'Codigo de cuenta que recibe diferencia_cambio. Factura PEN cobrada en otra '
  'moneda: 759911/659311 (redondeo). Factura en ME: 776111/676111 (NIC 21).';
comment on column public.pagos_proveedores.diferencia_cambio is
  'Igual que cobros.diferencia_cambio, para el lado de cuentas por pagar.';

-- ── BLOQUE 2: rastreo ───────────────────────────────────────────────────────
create or replace view public.v_diferencias_cambio_cobranza as
select
  'cobro'::text                           as origen,
  c.id                                    as documento_id,
  c.empresa_id,
  c.fecha,
  cc.serie || '-' || cc.numero_comprobante as comprobante,
  cc.moneda                               as moneda_documento,
  c.moneda                                as moneda_cobro,
  c.tipo_cambio,
  c.monto                                 as monto_aplicado,
  c.diferencia_cambio,
  c.cuenta_ajuste,
  case
    when c.diferencia_cambio = 0 then 'sin diferencia'
    when cc.moneda = 'PEN'       then 'redondeo de conversion'
    else 'diferencia de cambio (NIC 21)'
  end                                     as clasificacion,
  c.asiento_id
from public.cobros c
join public.cuentas_cobrar cc on cc.id = c.cxc_id
union all
select
  'pago', p.id, p.empresa_id, p.fecha,
  cp.serie || '-' || cp.numero_comprobante,
  cp.moneda, p.moneda, p.tipo_cambio, p.monto,
  p.diferencia_cambio, p.cuenta_ajuste,
  case
    when p.diferencia_cambio = 0 then 'sin diferencia'
    when cp.moneda = 'PEN'       then 'redondeo de conversion'
    else 'diferencia de cambio (NIC 21)'
  end,
  p.asiento_id
from public.pagos_proveedores p
join public.cuentas_pagar cp on cp.id = p.cxp_id;

-- ── BLOQUE 3: verificacion ──────────────────────────────────────────────────
select
  (select count(*) from information_schema.columns
     where table_name='cobros' and column_name='diferencia_cambio') as col_cobros,
  (select count(*) from information_schema.columns
     where table_name='pagos_proveedores' and column_name='diferencia_cambio') as col_pagos,
  (select count(*) from information_schema.columns
     where table_name='pagos_proveedores' and column_name='cuenta_ajuste')     as col_pagos_cta,
  (select count(*) from public.v_diferencias_cambio_cobranza)       as filas_vista;
