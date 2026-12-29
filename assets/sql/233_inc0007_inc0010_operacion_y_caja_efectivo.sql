-- ============================================================================
-- 233 · INC-0010 y INC-0007
--   * bancos.sin_movimientos: la CAJA EFECTIVO no admite ingresos ni salidas
--     (las cajas SCHWARTZ sí cobran y pagan).
--   * correlativo_interno en cobros, pagos y movimientos_banco.
-- Se puede correr más de una vez. No borra nada.
-- ============================================================================
alter table public.bancos            add column if not exists sin_movimientos boolean not null default false;
alter table public.cobros            add column if not exists correlativo_interno text;
alter table public.pagos_proveedores             add column if not exists correlativo_interno text;
alter table public.movimientos_banco add column if not exists correlativo_interno text;

do $$
declare t record;
begin
  for t in select id from public.tenants loop
    perform set_config('app.tenant_id', t.id::text, true);
    update public.bancos set sin_movimientos = true where nombre ilike 'CAJA EFECTIVO%';
  end loop;
end $$;

create or replace function public.mx_bloquear_caja_sin_movimientos()
returns trigger language plpgsql as $$
begin
  if new.banco_id is not null
     and exists (select 1 from public.bancos b where b.id = new.banco_id and b.sin_movimientos) then
    raise exception 'La CAJA EFECTIVO no admite ingresos ni salidas. Elige una cuenta de banco o caja SCHWARTZ.';
  end if;
  return new;
end $$;

drop trigger if exists trg_caja_sin_mov on public.movimientos_banco;
create trigger trg_caja_sin_mov before insert or update of banco_id on public.movimientos_banco
  for each row execute function public.mx_bloquear_caja_sin_movimientos();
drop trigger if exists trg_caja_sin_mov on public.cobros;
create trigger trg_caja_sin_mov before insert or update of banco_id on public.cobros
  for each row execute function public.mx_bloquear_caja_sin_movimientos();
drop trigger if exists trg_caja_sin_mov on public.pagos_proveedores;
create trigger trg_caja_sin_mov before insert or update of banco_id on public.pagos_proveedores
  for each row execute function public.mx_bloquear_caja_sin_movimientos();

notify pgrst, 'reload schema';

-- Verificación: cuentas y movimientos que ya existían en caja efectivo (no se tocan)
select b.id, b.nombre, b.sin_movimientos,
       (select count(*) from public.movimientos_banco m where m.banco_id = b.id) as movimientos_antiguos,
       (select count(*) from public.cobros c where c.banco_id = b.id) as cobros_antiguos
  from public.bancos b where b.medio = 'efectivo' order by b.nombre;
