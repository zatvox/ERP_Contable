-- ============================================================================
-- 209 · CUENTAS DE DESTINO EN EL PLAN DE CUENTAS — 2026-12-07
-- ----------------------------------------------------------------------------
-- El asiento de destino (clase 9 contra la 79) necesita saber, por cada cuenta
-- de gasto, a qué cuenta va el Debe y a qué cuenta va el Haber. Hasta ahora el
-- archivo del plan solo decía SI la cuenta aplica destino, no a dónde.
--
-- Estas dos columnas guardan esa respuesta. Quedan NULL en las cuentas que no
-- aplican destino, que son la mayoría.
--
-- Son códigos de cuenta en texto, no FKs: el plan se reimporta entero y una FK
-- obligaría a resolver el orden de inserción. La validación de que existan se
-- hace al generar el asiento, no aquí.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

alter table public.plan_cuentas
  add column if not exists aplica_destino        boolean not null default false,
  add column if not exists cuenta_destino_debe   text,
  add column if not exists cuenta_destino_haber  text;

comment on column public.plan_cuentas.aplica_destino is
  'La cuenta genera asiento de destino (clase 9 vs. 79).';
comment on column public.plan_cuentas.cuenta_destino_debe is
  'Código de la cuenta de clase 9 que va al DEBE del asiento de destino.';
comment on column public.plan_cuentas.cuenta_destino_haber is
  'Código de la cuenta (normalmente 79x) que va al HABER del asiento de destino.';

create index if not exists idx_plan_cuentas_destino
  on public.plan_cuentas (empresa_id) where aplica_destino;

-- ── Verificación ────────────────────────────────────────────────────────────
select 'columnas creadas' as control, column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'plan_cuentas'
   and column_name in ('aplica_destino', 'cuenta_destino_debe', 'cuenta_destino_haber')
 order by column_name;

select 'cuentas con destino por empresa' as control, empresa_id, count(*)::text as n
  from public.plan_cuentas where aplica_destino group by empresa_id order by empresa_id;
