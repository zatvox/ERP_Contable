-- ============================================================================
-- 210_vouchers_app_confirmar_web.sql  (2026-12-10)
-- COBRANZA APP ↔ WEB (entrega 2): la oficina CONFIRMA en la web los vouchers que sube la app.
--
--  • cobro_vouchers.lote_id: el cobro masivo (cobros_lote) con el que se confirmó.
--  • web_voucher_confirmar(voucher, lote): enlaza el voucher al lote, guarda las aplicaciones
--      (cobros y saldo a favor de ese lote) y lo marca CONFIRMADO.
--  • Deshacer el cobro masivo → el voucher VUELVE a "por confirmar" solo (trigger en cobros_lote).
--  • web_voucher_rechazar(voucher, motivo): oficina lo rechaza (el vendedor lo ve en la app).
--  • movil_voucher_eliminar(voucher): borra un voucher ANULADO o RECHAZADO (quien lo subió o admin)
--      y devuelve las rutas de sus archivos para que la app los borre del Storage.
--  • movil_mis_vouchers: ahora devuelve también la lista de adjuntos (para la vista previa).
--  • cobro_vouchers.tc pasa a 8 decimales (T.C. editado/calzado en la app).
--
-- Solo estructura + funciones (no escribe datos de negocio). Tenant: todo va por empresa_id con
-- RLS (mx_tenant_iso, SQL 193); las funciones son SECURITY INVOKER (respetan esa RLS). Idempotente.
-- ============================================================================
begin;

alter table public.cobro_vouchers add column if not exists lote_id bigint references public.cobros_lote(id) on delete set null;
create index if not exists idx_cvou_lote on public.cobro_vouchers (lote_id);
-- T.C. con 8 decimales (igual que los cobros): la app puede "calzar" el T.C. para que no sobre ni falte un céntimo
alter table public.cobro_vouchers alter column tc type numeric(14,8);

-- ── Confirmar: voucher ↔ cobro masivo ────────────────────────────────────────
create or replace function public.web_voucher_confirmar(p_id bigint, p_lote_id bigint) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare
  v_uid bigint := public.fn_usuario_id();
  v public.cobro_vouchers; l public.cobros_lote; c record; s record; v_n int := 0;
begin
  if coalesce(public.fn_rol_actual(), '') not in ('admin', 'oficina') then raise exception 'Solo oficina o admin confirma vouchers' using errcode = '42501'; end if;
  select * into v from public.cobro_vouchers where id = p_id for update;
  if v.id is null then raise exception 'Voucher no encontrado'; end if;
  if v.estado <> 'por_confirmar' then raise exception 'El voucher #% ya está %', p_id, v.estado; end if;
  select * into l from public.cobros_lote where id = p_lote_id;
  if l.id is null then raise exception 'Cobro masivo L% no encontrado', p_lote_id; end if;
  if l.contact_id is distinct from v.contact_id then raise exception 'El cobro es de otro cliente'; end if;

  perform set_config('app.tenant_id', coalesce(public.mx_tenant_id()::text, ''), true);
  -- Aplicaciones (en la moneda del VOUCHER): cada cobro con banco del lote + el saldo a favor que generó
  for c in select id, monto, upper(coalesce(moneda, 'PEN')) mon, coalesce(nullif(tipo_cambio, 0), l.tipo_cambio, 1) tc
             from public.cobros where lote_id = l.id and coalesce(medio_pago, '') not in ('saldo_favor', 'ajuste_redondeo') loop
    insert into public.cobro_voucher_aplicaciones (voucher_id, empresa_id, cobro_id, monto, created_by)
    values (v.id, v.empresa_id, c.id,
            round(case when c.mon = v.moneda then c.monto when v.moneda = 'PEN' then c.monto * c.tc else c.monto / c.tc end, 2), v_uid);
    v_n := v_n + 1;
  end loop;
  for s in select id, monto from public.saldos_favor_cliente where lote_id = l.id and monto > 0 loop
    insert into public.cobro_voucher_aplicaciones (voucher_id, empresa_id, saldo_favor_id, monto, created_by)
    values (v.id, v.empresa_id, s.id, s.monto, v_uid);
  end loop;

  update public.cobro_vouchers
     set estado = 'confirmado', lote_id = l.id, revisado_por = v_uid, revisado_at = now(), motivo_rechazo = null
   where id = v.id;
  return jsonb_build_object('ok', true, 'aplicaciones', v_n);
end $$;

-- ── Deshacer el cobro masivo → el voucher vuelve a "por confirmar" ───────────
create or replace function public.fn_voucher_liberar_lote() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.tenant_id', coalesce(public.mx_tenant_id()::text, ''), true);
  update public.cobro_vouchers
     set estado = 'por_confirmar', lote_id = null, revisado_por = null, revisado_at = null
   where lote_id = old.id and estado = 'confirmado';
  return old;
end $$;
drop trigger if exists trg_voucher_liberar_lote on public.cobros_lote;
create trigger trg_voucher_liberar_lote before delete on public.cobros_lote
  for each row execute function public.fn_voucher_liberar_lote();

-- ── Rechazar (oficina) ───────────────────────────────────────────────────────
create or replace function public.web_voucher_rechazar(p_id bigint, p_motivo text) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare v_uid bigint := public.fn_usuario_id(); v public.cobro_vouchers;
begin
  if coalesce(public.fn_rol_actual(), '') not in ('admin', 'oficina') then raise exception 'Solo oficina o admin rechaza vouchers' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Escribe el motivo del rechazo'; end if;
  select * into v from public.cobro_vouchers where id = p_id for update;
  if v.id is null then raise exception 'Voucher no encontrado'; end if;
  if v.estado <> 'por_confirmar' then raise exception 'El voucher #% ya está %', p_id, v.estado; end if;
  update public.cobro_vouchers set estado = 'rechazado', motivo_rechazo = btrim(p_motivo), revisado_por = v_uid, revisado_at = now() where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- ── App: eliminar un voucher anulado/rechazado ───────────────────────────────
create or replace function public.movil_voucher_eliminar(p_id bigint) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare v_uid bigint := public.fn_usuario_id(); v public.cobro_vouchers; v_paths jsonb;
begin
  select * into v from public.cobro_vouchers where id = p_id;
  if v.id is null then raise exception 'Voucher no encontrado'; end if;
  if v.created_by is distinct from v_uid and coalesce(public.fn_rol_actual(), '') <> 'admin' then
    raise exception 'Solo quien lo subió puede eliminarlo' using errcode = '42501';
  end if;
  if v.estado not in ('anulado', 'rechazado') then raise exception 'Primero anúlalo: solo se eliminan vouchers anulados o rechazados'; end if;
  select coalesce(jsonb_agg(path), '[]'::jsonb) into v_paths from public.adjuntos where entidad = 'cobro_voucher' and entidad_id = v.id;
  delete from public.adjuntos where entidad = 'cobro_voucher' and entidad_id = v.id;
  delete from public.cobro_vouchers where id = v.id;          -- docs y aplicaciones caen en cascada
  return jsonb_build_object('ok', true, 'paths', v_paths);
end $$;

-- ── App: mis vouchers (+ lista de adjuntos para la vista previa) ─────────────
create or replace function public.movil_mis_vouchers(p_estado text default null, p_todos boolean default false, p_limite int default 200)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare v_uid bigint := public.fn_usuario_id(); v_rol text := public.fn_rol_actual(); v_todos boolean; r jsonb;
begin
  v_todos := coalesce(p_todos, false) and coalesce(v_rol, '') in ('admin', 'oficina');
  select coalesce(jsonb_agg(z order by z.created_at desc), '[]'::jsonb) into r from (
    select v.id, v.empresa_id, e.codigo as empresa, v.contact_id, ct.nombre as cliente, v.fecha, v.moneda, v.monto, v.monto_aplicado,
           v.medio, v.numero_operacion, v.estado, v.motivo_rechazo, v.observaciones, v.created_at, v.revisado_at, v.tc, v.lote_id,
           u.nombre as subido_por, rv.nombre as revisado_por, b.nombre as banco,
           (select count(*) from public.adjuntos a where a.entidad = 'cobro_voucher' and a.entidad_id = v.id)::int as adjuntos,
           coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nombre', a.nombre, 'path', a.path, 'mime', a.mime) order by a.id)
                       from public.adjuntos a where a.entidad = 'cobro_voucher' and a.entidad_id = v.id), '[]'::jsonb) as archivos,
           coalesce((select jsonb_agg(jsonb_build_object('cxc_id', d.cxc_id, 'monto', d.monto, 'retencion', d.retencion,
                                 'numero', coalesce(nullif(concat_ws('-', nullif(btrim(cc.serie), ''), nullif(btrim(cc.numero_comprobante), '')), ''), '#' || cc.id),
                                 'moneda', case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end))
                       from public.cobro_voucher_docs d join public.cuentas_cobrar cc on cc.id = d.cxc_id where d.voucher_id = v.id), '[]'::jsonb) as docs
      from public.cobro_vouchers v
      left join public.empresa_config e on e.id = v.empresa_id
      left join public.contacts ct on ct.id = v.contact_id
      left join public.users u on u.id = v.created_by
      left join public.users rv on rv.id = v.revisado_por
      left join public.bancos b on b.id = v.banco_id
     where (v_todos or v.created_by = v_uid) and (p_estado is null or v.estado = p_estado)
     order by v.created_at desc limit greatest(1, least(coalesce(p_limite, 200), 500))) z;
  return r;
end $$;

grant execute on function public.web_voucher_confirmar(bigint, bigint) to authenticated;
grant execute on function public.web_voucher_rechazar(bigint, text) to authenticated;
grant execute on function public.movil_voucher_eliminar(bigint) to authenticated;
grant execute on function public.movil_mis_vouchers(text, boolean, int) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Verificación
select proname from pg_proc where proname in ('web_voucher_confirmar', 'web_voucher_rechazar', 'movil_voucher_eliminar', 'fn_voucher_liberar_lote') order by 1;
