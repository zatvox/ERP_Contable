-- ============================================================================
-- 193_cobranza_vouchers_app.sql  (2026-12-03)
-- COBRANZA EN LA APP: "el usuario registra el voucher, la oficina confirma".
--
--  • cobro_vouchers: el depósito/transferencia que sube cualquier usuario de la app.
--      estado: por_confirmar → confirmado | rechazado (motivo) | anulado (lo anuló quien lo subió).
--      Mientras está "por confirmar" NO toca la deuda ni el banco: es un "voucher al aire".
--  • cobro_voucher_docs: a qué facturas lo sugiere el usuario (opcional, parcial o total).
--      La web lo muestra en Cuentas por cobrar como "⏳ Por confirmar" con el importe.
--  • cobro_voucher_aplicaciones (entrega 2, web): voucher ↔ cobro(s) reales. Un voucher puede
--      repartirse en varios recibos y un recibo juntar varios vouchers (N:M). monto_aplicado se
--      recalcula solo; lo que sobra queda libre ("al aire") o pasa a saldo a favor.
--  • Adjuntos: tabla `adjuntos` (entidad 'cobro_voucher', bucket tesoreria-adjuntos, cualquier archivo).
--  • RPC para la app: movil_cobranza_resumen, movil_cobranza_cliente, movil_voucher_registrar,
--      movil_mis_vouchers, movil_voucher_anular.  Vista web: v_cxc_por_confirmar.
--
-- Solo estructura (no escribe datos de negocio). Tablas con empresa_id → RLS por empresa (como el 165).
-- Idempotente. Contabilidad: el voucher NO genera asiento; el asiento nace del cobro al confirmarse
--   (gancho: 104x Banco / 1212 Clientes — ver generarAsientoCobro en la web).
-- ============================================================================
begin;

-- ── 1) Vouchers ───────────────────────────────────────────────────────────────
create table if not exists public.cobro_vouchers (
  id               bigserial primary key,
  empresa_id       integer      not null references public.empresa_config(id),
  contact_id       bigint       not null references public.contacts(id),
  banco_id         integer      references public.bancos(id),
  fecha            date         not null,
  moneda           varchar      not null default 'PEN' check (moneda in ('PEN', 'USD')),
  monto            numeric(14,2) not null check (monto > 0),
  medio            varchar      not null default 'deposito'
                     check (medio in ('deposito', 'transferencia', 'yape_plin', 'efectivo', 'cheque', 'otro')),
  numero_operacion varchar,
  tc               numeric(10,4),                       -- T.C. SUNAT venta de la fecha (si se aplica a otra moneda)
  observaciones    text,
  estado           varchar      not null default 'por_confirmar'
                     check (estado in ('por_confirmar', 'confirmado', 'rechazado', 'anulado')),
  monto_aplicado   numeric(14,2) not null default 0,    -- en la moneda del voucher (lo ya convertido en cobros)
  motivo_rechazo   text,
  origen           varchar      not null default 'app' check (origen in ('app', 'web')),
  created_by       bigint       references public.users(id),
  created_at       timestamptz  not null default now(),
  revisado_por     bigint       references public.users(id),
  revisado_at      timestamptz
);
create index if not exists idx_cvou_empresa_estado on public.cobro_vouchers (empresa_id, estado);
create index if not exists idx_cvou_contact        on public.cobro_vouchers (contact_id, estado);
create index if not exists idx_cvou_created_by     on public.cobro_vouchers (created_by, created_at desc);
-- mismo banco + N° de operación + fecha = el mismo depósito (solo entre los vigentes)
create unique index if not exists ux_cvou_operacion on public.cobro_vouchers (banco_id, upper(btrim(numero_operacion)), fecha)
  where estado in ('por_confirmar', 'confirmado') and numero_operacion is not null and btrim(numero_operacion) <> '';
comment on table public.cobro_vouchers is
  'Vouchers de cobranza subidos desde la app (o la web). Por confirmar = no toca deuda ni banco hasta que la oficina lo confirma y lo convierte en cobro(s).';

-- ── 2) Facturas sugeridas por quien subió el voucher ─────────────────────────
create table if not exists public.cobro_voucher_docs (
  id          bigserial primary key,
  voucher_id  bigint        not null references public.cobro_vouchers(id) on delete cascade,
  empresa_id  integer       not null,
  cxc_id      bigint        not null references public.cuentas_cobrar(id) on delete cascade,
  monto       numeric(14,2) not null check (monto > 0),       -- en la moneda del DOCUMENTO
  retencion   numeric(14,2) not null default 0,                -- retención IGV que corresponde (la deposita el cliente a SUNAT)
  created_at  timestamptz   not null default now()
);
create index if not exists idx_cvdoc_voucher on public.cobro_voucher_docs (voucher_id);
create index if not exists idx_cvdoc_cxc     on public.cobro_voucher_docs (cxc_id);

-- ── 3) Aplicaciones reales (entrega 2: la oficina confirma desde la web) ──────
create table if not exists public.cobro_voucher_aplicaciones (
  id              bigserial primary key,
  voucher_id      bigint        not null references public.cobro_vouchers(id) on delete cascade,
  empresa_id      integer       not null,
  cobro_id        bigint        references public.cobros(id) on delete cascade,
  saldo_favor_id  bigint        references public.saldos_favor_cliente(id) on delete cascade,
  monto           numeric(14,2) not null check (monto > 0),     -- en la moneda del VOUCHER
  created_by      bigint        references public.users(id),
  created_at      timestamptz   not null default now(),
  check (cobro_id is not null or saldo_favor_id is not null)
);
create index if not exists idx_cvapl_voucher on public.cobro_voucher_aplicaciones (voucher_id);
create index if not exists idx_cvapl_cobro   on public.cobro_voucher_aplicaciones (cobro_id);

create or replace function public.fn_voucher_recalcular() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  foreach v_id in array array[case when tg_op <> 'INSERT' then old.voucher_id end,
                              case when tg_op <> 'DELETE' then new.voucher_id end] loop
    continue when v_id is null;
    update public.cobro_vouchers v
       set monto_aplicado = coalesce((select round(sum(a.monto), 2) from public.cobro_voucher_aplicaciones a where a.voucher_id = v_id), 0)
     where v.id = v_id;
  end loop;
  return coalesce(new, old);
end $$;
drop trigger if exists trg_voucher_recalcular on public.cobro_voucher_aplicaciones;
create trigger trg_voucher_recalcular after insert or update or delete on public.cobro_voucher_aplicaciones
  for each row execute function public.fn_voucher_recalcular();

-- ── 4) RLS por empresa (mismo criterio que el 165) ───────────────────────────
do $$ declare t text; begin
  foreach t in array array['cobro_vouchers', 'cobro_voucher_docs', 'cobro_voucher_aplicaciones'] loop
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

-- ── 5) adjuntos.entidad acepta 'cobro_voucher' (conserva lo que ya aceptaba) ──
do $$
declare v_def text; v_vals text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint where conname = 'adjuntos_entidad_check';
  if v_def is not null and v_def not like '%cobro_voucher%' then
    v_vals := (regexp_match(v_def, 'ARRAY\[(.*?)\]'))[1];
    v_vals := replace(replace(v_vals, '::character varying', ''), '::text', '');
    execute 'alter table public.adjuntos drop constraint adjuntos_entidad_check';
    execute 'alter table public.adjuntos add constraint adjuntos_entidad_check check (entidad in (' || v_vals || ', ''cobro_voucher''))';
  end if;
end $$;

-- ── 6) Saldo de una cuenta por cobrar (misma fórmula que _saldoCxC de la web) ──
create or replace function public.fn_cxc_saldo(cc public.cuentas_cobrar) returns numeric
language sql immutable as $$
  select coalesce(cc.monto_total, 0) + coalesce(cc.monto_notas_debito, 0) - coalesce(cc.monto_notas_credito, 0)
       - coalesce(cc.monto_cobrado, 0) - coalesce(cc.monto_retenido, 0) - coalesce(cc.monto_canjeado, 0)
       - coalesce(cc.monto_anticipo_aplicado, 0)
$$;

-- ── 7) Vista web: lo que está "por confirmar" en cada documento ──────────────
create or replace view public.v_cxc_por_confirmar with (security_invoker = true) as
  select d.cxc_id, round(sum(d.monto), 2) as monto, count(distinct v.id)::int as vouchers,
         max(v.fecha) as ultima_fecha, string_agg(distinct coalesce(u.nombre, '?'), ', ') as subido_por
    from public.cobro_voucher_docs d
    join public.cobro_vouchers v on v.id = d.voucher_id and v.estado = 'por_confirmar'
    left join public.users u on u.id = v.created_by
   group by d.cxc_id;
grant select on public.v_cxc_por_confirmar to authenticated;

-- ── 8) App: resumen (KPIs + clientes con deuda) ──────────────────────────────
create or replace function public.movil_cobranza_resumen(p_empresa int default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_hoy date := (now() at time zone 'America/Lima')::date; v_uid bigint := public.fn_usuario_id(); r jsonb;
begin
  with doc as (
    select cc.id, cc.contact_id, cc.empresa_id, cc.fecha_vencimiento,
           case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end as moneda,
           public.fn_cxc_saldo(cc) as saldo, coalesce(pc.monto, 0) as por_conf
      from public.cuentas_cobrar cc
      left join public.v_cxc_por_confirmar pc on pc.cxc_id = cc.id
     where coalesce(cc.estado, '') not in ('cobrado', 'anulado') and (p_empresa is null or cc.empresa_id = p_empresa)
  ), d as (select * from doc where saldo > 0.009),
  vou as (
    select v.contact_id, v.moneda, v.monto - v.monto_aplicado as libre, v.fecha
      from public.cobro_vouchers v
     where v.estado = 'por_confirmar' and (p_empresa is null or v.empresa_id = p_empresa)
  ), cm as (   -- por cliente y moneda
    select contact_id, moneda, round(sum(saldo), 2) pend,
           round(coalesce(sum(saldo) filter (where fecha_vencimiento < v_hoy), 0), 2) venc, count(*) docs,
           round(sum(por_conf), 2) pc,
           max(v_hoy - fecha_vencimiento) filter (where fecha_vencimiento < v_hoy) dias
      from d group by 1, 2
  ), cli as (
    select contact_id,
           jsonb_object_agg(moneda, jsonb_build_object('pendiente', pend, 'vencido', venc, 'docs', docs, 'por_confirmar', pc)) as monedas,
           max(dias) as max_dias, sum(docs)::int as docs
      from cm group by contact_id
  )
  select jsonb_build_object(
    'hoy', v_hoy,
    'kpi', coalesce((select jsonb_agg(jsonb_build_object('moneda', z.moneda, 'pendiente', z.pend, 'vencido', z.venc, 'docs', z.docs,
                                                         'por_confirmar', coalesce(z.pc, 0)) order by z.moneda desc)
                       from (select m.moneda, round(sum(d.saldo), 2) pend,
                                    round(coalesce(sum(d.saldo) filter (where d.fecha_vencimiento < v_hoy), 0), 2) venc, count(*) docs,
                                    (select round(sum(libre), 2) from vou where vou.moneda = m.moneda) pc
                               from (select distinct moneda from d union select distinct moneda from vou) m
                               left join d on d.moneda = m.moneda
                              group by m.moneda) z), '[]'::jsonb),
    'vouchers_por_confirmar', (select count(*) from vou),
    'mis_por_confirmar', (select count(*) from public.cobro_vouchers v where v.estado = 'por_confirmar' and v.created_by = v_uid),
    'clientes', coalesce((select jsonb_agg(jsonb_build_object(
                     'contact_id', c.id, 'nombre', c.nombre, 'documento', c.nro_documento, 'telefono', c.telefono,
                     'agente_retencion', coalesce(c.sujeto_retencion, false),
                     'monedas', x.monedas, 'docs', x.docs, 'max_dias_vencido', x.max_dias,
                     'vouchers_por_confirmar', (select count(*) from vou where vou.contact_id = c.id),
                     'ultimo_voucher', (select max(fecha) from vou where vou.contact_id = c.id))
                   order by coalesce(x.max_dias, -1) desc, c.nombre)
                  from cli x join public.contacts c on c.id = x.contact_id), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- ── 9) App: estado de cuenta de un cliente ───────────────────────────────────
create or replace function public.movil_cobranza_cliente(p_contact bigint, p_empresa int default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_hoy date := (now() at time zone 'America/Lima')::date; c record; r jsonb;
begin
  select id, nombre, nro_documento, telefono, coalesce(sujeto_retencion, false) as agente into c
    from public.contacts where id = p_contact;
  if c.id is null then raise exception 'Cliente no encontrado'; end if;

  select jsonb_build_object(
    'cliente', jsonb_build_object('id', c.id, 'nombre', c.nombre, 'documento', c.nro_documento, 'telefono', c.telefono, 'agente_retencion', c.agente),
    'tasa_retencion', 0.03,
    'docs', coalesce((select jsonb_agg(z order by z.vencido desc, z.fecha_vencimiento nulls last, z.id) from (
        select cc.id, cc.empresa_id, e.codigo as empresa,
               coalesce(nullif(concat_ws('-', nullif(btrim(cc.serie), ''), nullif(btrim(cc.numero_comprobante), '')), ''), '#' || cc.id) as numero,
               cc.tipo_comprobante as tipo, cc.fecha_emision, cc.fecha_vencimiento,
               case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end as moneda,
               round(coalesce(cc.monto_total, 0), 2) as total, round(public.fn_cxc_saldo(cc), 2) as saldo,
               coalesce(cc.fecha_vencimiento < v_hoy, false) as vencido,
               case when cc.fecha_vencimiento < v_hoy then v_hoy - cc.fecha_vencimiento end as dias_vencido,
               coalesce(pc.monto, 0) as por_confirmar,
               -- retención IGV que le falta (solo facturas de un cliente agente de retención): 3% del total − lo ya retenido
               case when c.agente and regexp_replace(coalesce(cc.tipo_comprobante, ''), '^0', '') = '1'
                    then greatest(0, least(round(coalesce(cc.monto_total, 0) * 0.03, 2) - coalesce(cc.monto_retenido, 0), public.fn_cxc_saldo(cc)))
                    else 0 end as retencion
          from public.cuentas_cobrar cc
          left join public.empresa_config e on e.id = cc.empresa_id
          left join public.v_cxc_por_confirmar pc on pc.cxc_id = cc.id
         where cc.contact_id = p_contact and coalesce(cc.estado, '') not in ('cobrado', 'anulado')
           and (p_empresa is null or cc.empresa_id = p_empresa) and public.fn_cxc_saldo(cc) > 0.009) z), '[]'::jsonb),
    'saldo_favor', coalesce((select jsonb_agg(jsonb_build_object('empresa_id', s.empresa_id, 'moneda', s.moneda, 'disponible', round(s.d, 2)))
                               from (select empresa_id, moneda, sum(monto - monto_aplicado) d from public.saldos_favor_cliente
                                      where contact_id = p_contact and estado = 'disponible' and (p_empresa is null or empresa_id = p_empresa)
                                      group by 1, 2 having sum(monto - monto_aplicado) > 0.009) s), '[]'::jsonb),
    'vouchers', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'fecha', v.fecha, 'moneda', v.moneda, 'monto', v.monto,
                                     'estado', v.estado, 'numero_operacion', v.numero_operacion, 'empresa_id', v.empresa_id) order by v.created_at desc)
                            from (select * from public.cobro_vouchers where contact_id = p_contact and estado in ('por_confirmar', 'rechazado')
                                    and (p_empresa is null or empresa_id = p_empresa) order by created_at desc limit 20) v), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- ── 10) App: registrar voucher ───────────────────────────────────────────────
-- p = { empresa_id, contact_id, banco_id, fecha, moneda, monto, medio, numero_operacion, observaciones,
--       tc?, docs: [{cxc_id, monto (moneda del doc), retencion?}], forzar_duplicado? }
-- Si encuentra el mismo N° de operación en el mismo banco (voucher o cobro ya registrado) y no viene
-- forzar_duplicado=true, NO guarda: devuelve {ok:false, duplicados:[…]} para que la app avise.
create or replace function public.movil_voucher_registrar(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare
  v_uid  bigint := public.fn_usuario_id();
  v_hoy  date   := (now() at time zone 'America/Lima')::date;
  v_emp  int    := nullif(p->>'empresa_id', '')::int;
  v_cli  bigint := nullif(p->>'contact_id', '')::bigint;
  v_ban  int    := nullif(p->>'banco_id', '')::int;
  v_fec  date   := coalesce(nullif(p->>'fecha', '')::date, v_hoy);
  v_mon  text   := upper(coalesce(nullif(p->>'moneda', ''), 'PEN'));
  v_mto  numeric := round(coalesce(nullif(p->>'monto', '')::numeric, 0), 2);
  v_med  text   := coalesce(nullif(p->>'medio', ''), 'deposito');
  v_op   text   := nullif(btrim(coalesce(p->>'numero_operacion', '')), '');
  v_tc   numeric := nullif(p->>'tc', '')::numeric;
  v_forz boolean := coalesce((p->>'forzar_duplicado')::boolean, false);
  b record; d jsonb; cc public.cuentas_cobrar; v_id bigint; v_dup jsonb; v_aplica numeric := 0; v_m numeric; v_sal numeric; v_pc numeric;
  v_mon_doc text;
begin
  if v_uid is null then raise exception 'Sesión no válida: vuelve a iniciar sesión'; end if;
  if v_emp is null or not (v_emp = any (public.mx_empresas_ids())) then raise exception 'No tienes acceso a esa empresa' using errcode = '42501'; end if;
  if v_cli is null or not exists (select 1 from public.contacts where id = v_cli) then raise exception 'Elige el cliente'; end if;
  if v_mon not in ('PEN', 'USD') then raise exception 'Moneda no válida'; end if;
  if v_mto <= 0 then raise exception 'El importe debe ser mayor a cero'; end if;
  if v_fec > v_hoy then raise exception 'La fecha del voucher no puede ser futura'; end if;
  if v_med not in ('deposito', 'transferencia', 'yape_plin', 'efectivo', 'cheque', 'otro') then raise exception 'Medio no válido'; end if;

  if v_ban is not null then
    select id, empresa_id, nombre, moneda, coalesce(activo, true) activo into b from public.bancos where id = v_ban;
    if b.id is null or b.empresa_id is distinct from v_emp then raise exception 'La cuenta de destino no es de esa empresa'; end if;
    if not b.activo then raise exception 'La cuenta % está inactiva', b.nombre; end if;
    if upper(coalesce(b.moneda, 'PEN')) <> v_mon then
      raise exception 'La cuenta % es en %, y el voucher en %. Elige la cuenta correcta o cambia la moneda.', b.nombre, b.moneda, v_mon;
    end if;
  elsif v_med <> 'efectivo' then
    raise exception 'Elige la cuenta a la que llegó el dinero';
  end if;

  -- ¿Ya existe ese N° de operación en ese banco?
  if v_op is not null and v_ban is not null then
    select jsonb_agg(x) into v_dup from (
      select 'voucher' as tipo, v.id, v.fecha, v.moneda, v.monto, v.estado, ct.nombre as cliente
        from public.cobro_vouchers v left join public.contacts ct on ct.id = v.contact_id
       where v.banco_id = v_ban and upper(btrim(v.numero_operacion)) = upper(v_op) and v.estado in ('por_confirmar', 'confirmado')
      union all
      select 'cobro', c.id, c.fecha, c.moneda, c.monto, 'registrado', ct.nombre
        from public.cobros c left join public.cuentas_cobrar x on x.id = c.cxc_id left join public.contacts ct on ct.id = x.contact_id
       where c.banco_id = v_ban and upper(btrim(c.numero_operacion)) = upper(v_op)
      limit 5) x;
    if v_dup is not null then
      if exists (select 1 from jsonb_array_elements(v_dup) e where (e->>'tipo') = 'voucher' and (e->>'fecha')::date = v_fec) then
        raise exception 'Ese voucher ya fue subido (mismo banco, N° de operación % y fecha).', v_op;
      end if;
      if not v_forz then return jsonb_build_object('ok', false, 'duplicados', v_dup); end if;
    end if;
  end if;

  -- T.C. del día (SUNAT venta) si se aplica a documentos de otra moneda
  if v_tc is null then
    select t.venta into v_tc from public.tipos_cambio t
     where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 and t.fecha <= v_fec order by t.fecha desc limit 1;
  end if;

  insert into public.cobro_vouchers (empresa_id, contact_id, banco_id, fecha, moneda, monto, medio, numero_operacion, tc, observaciones, created_by, origen)
  values (v_emp, v_cli, v_ban, v_fec, v_mon, v_mto, v_med, v_op, v_tc, nullif(btrim(coalesce(p->>'observaciones', '')), ''), v_uid, 'app')
  returning id into v_id;

  for d in select * from jsonb_array_elements(coalesce(p->'docs', '[]'::jsonb)) loop
    v_m := round(coalesce(nullif(d->>'monto', '')::numeric, 0), 2);
    continue when v_m <= 0;
    select * into cc from public.cuentas_cobrar where id = (d->>'cxc_id')::bigint;
    if cc.id is null or cc.contact_id <> v_cli or cc.empresa_id <> v_emp then
      raise exception 'Uno de los documentos no es de este cliente o de esta empresa';
    end if;
    v_sal := public.fn_cxc_saldo(cc);
    select coalesce(sum(x.monto), 0) into v_pc from public.cobro_voucher_docs x join public.cobro_vouchers v on v.id = x.voucher_id
     where x.cxc_id = cc.id and v.estado = 'por_confirmar' and v.id <> v_id;
    if v_m > v_sal - v_pc + 0.01 then
      raise exception 'Al documento % le quedan % por cobrar (ya hay % por confirmar). No se puede aplicar %.',
        coalesce(cc.serie || '-' || cc.numero_comprobante, '#' || cc.id), round(v_sal, 2), round(v_pc, 2), v_m;
    end if;
    v_mon_doc := case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end;
    if v_mon_doc <> v_mon and coalesce(v_tc, 0) <= 0 then
      raise exception 'Falta el T.C. del % para aplicar a un documento en otra moneda', to_char(v_fec, 'DD/MM/YYYY');
    end if;
    v_aplica := v_aplica + case when v_mon_doc = v_mon then v_m when v_mon = 'PEN' then v_m * v_tc else v_m / v_tc end;
    insert into public.cobro_voucher_docs (voucher_id, empresa_id, cxc_id, monto, retencion)
    values (v_id, v_emp, cc.id, v_m, round(coalesce(nullif(d->>'retencion', '')::numeric, 0), 2));
  end loop;

  if round(v_aplica, 2) > v_mto + 0.05 then
    raise exception 'Lo aplicado a las facturas (% %) supera el voucher (% %).', v_mon, round(v_aplica, 2), v_mon, v_mto;
  end if;

  return jsonb_build_object('ok', true, 'id', v_id, 'aplicado', round(v_aplica, 2), 'libre', round(v_mto - v_aplica, 2), 'tc', v_tc);
end $$;

-- ── 11) App: mis vouchers (o todos, si es admin/oficina y lo pide) ───────────
create or replace function public.movil_mis_vouchers(p_estado text default null, p_todos boolean default false, p_limite int default 200)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare v_uid bigint := public.fn_usuario_id(); v_rol text := public.fn_rol_actual(); v_todos boolean; r jsonb;
begin
  v_todos := coalesce(p_todos, false) and coalesce(v_rol, '') in ('admin', 'oficina');
  select coalesce(jsonb_agg(z order by z.created_at desc), '[]'::jsonb) into r from (
    select v.id, v.empresa_id, e.codigo as empresa, v.contact_id, ct.nombre as cliente, v.fecha, v.moneda, v.monto, v.monto_aplicado,
           v.medio, v.numero_operacion, v.estado, v.motivo_rechazo, v.observaciones, v.created_at, v.revisado_at, v.tc,
           u.nombre as subido_por, rv.nombre as revisado_por, b.nombre as banco,
           (select count(*) from public.adjuntos a where a.entidad = 'cobro_voucher' and a.entidad_id = v.id)::int as adjuntos,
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

-- ── 12) App: anular un voucher propio que sigue por confirmar ────────────────
create or replace function public.movil_voucher_anular(p_id bigint, p_motivo text default null) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare v_uid bigint := public.fn_usuario_id(); v record;
begin
  select * into v from public.cobro_vouchers where id = p_id;
  if v.id is null then raise exception 'Voucher no encontrado'; end if;
  if v.created_by is distinct from v_uid and coalesce(public.fn_rol_actual(), '') <> 'admin' then
    raise exception 'Solo quien lo subió puede anularlo' using errcode = '42501';
  end if;
  if v.estado <> 'por_confirmar' then raise exception 'Ya fue %: no se puede anular desde la app', v.estado; end if;
  update public.cobro_vouchers
     set estado = 'anulado', motivo_rechazo = nullif(btrim(coalesce(p_motivo, '')), ''), revisado_por = v_uid, revisado_at = now()
   where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.fn_cxc_saldo(public.cuentas_cobrar) to authenticated;
grant execute on function public.movil_cobranza_resumen(int) to authenticated;
grant execute on function public.movil_cobranza_cliente(bigint, int) to authenticated;
grant execute on function public.movil_voucher_registrar(jsonb) to authenticated;
grant execute on function public.movil_mis_vouchers(text, boolean, int) to authenticated;
grant execute on function public.movil_voucher_anular(bigint, text) to authenticated;

notify pgrst, 'reload schema';
commit;

-- ── Verificación ─────────────────────────────────────────────────────────────
select 'tablas' as que, count(*)::text as valor from information_schema.tables
 where table_schema = 'public' and table_name in ('cobro_vouchers', 'cobro_voucher_docs', 'cobro_voucher_aplicaciones')
union all select 'funciones app', count(*)::text from pg_proc
 where proname in ('movil_cobranza_resumen', 'movil_cobranza_cliente', 'movil_voucher_registrar', 'movil_mis_vouchers', 'movil_voucher_anular')
union all select 'adjuntos acepta cobro_voucher',
       coalesce((select (pg_get_constraintdef(oid) like '%cobro_voucher%')::text from pg_constraint where conname = 'adjuntos_entidad_check'), 'sin check (ok)')
union all select 'vista v_cxc_por_confirmar', (to_regclass('public.v_cxc_por_confirmar') is not null)::text;
-- Esperado: tablas 3 · funciones app 5 · adjuntos true (o "sin check") · vista true
