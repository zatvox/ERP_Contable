-- 181_app_movil_reportes_auditables.sql  (2026-11-26) — App móvil: cada total/subtotal de Reportes se puede abrir y auditar
-- Qué hace:
--  1) movil_ventas_base(empresa): UNA sola fuente de las ventas del reporte (antes estaba repetida dentro de movil_reporte).
--     Cada comprobante trae su conversión PEN↔USD y DE DÓNDE salió el T.C. (tc_fuente):
--        'documento'   → T.C. guardado en el comprobante (> 1)
--        'sunat_fecha' → el comprobante no tenía T.C. válido: se usa el SUNAT de su fecha de emisión (tipos_cambio)
--        'referencia'  → ni eso: último T.C. registrado (se marca para revisar)
--     ⚠ Corrección: antes un comprobante en SOLES con tipo_cambio = 1 (valor por defecto) se convertía a USD ÷ 1,
--       inflando la vista en USD. Ahora un T.C. ≤ 1 no se toma como válido.
--  2) movil_reporte(): mismos números + ids (empresa_id, vendedor_id, contact_id, item_id) para poder abrir el detalle.
--  3) movil_reporte_detalle(p jsonb): las filas que forman cada número.
--     p = { tipo: 'ventas' | 'stock' | 'cotizaciones' | 'cxc', desde, hasta, empresa_id?,
--           criterio?: 'factura' (fecha de comprobante, default) | 'packing' (fecha de PK, la del gráfico mensual),
--           vendedor_id? (0 = sin vendedor), contact_id?, item_id?, moneda? (cxc) }
--     Devuelve { filas[], n, truncado, resumen (por moneda original), total {pen, usd}, tc_ref, ... }
--     Los totales se calculan con TODAS las filas (aunque la lista se corte en 300).
-- Seguridad: SECURITY INVOKER (RLS por tenant/empresa) + solo rol admin o superadmin, igual que movil_reporte.

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Base de ventas
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_ventas_base(p_empresa int default null)
returns table (id bigint, empresa_id int, contact_id bigint, vendedor_id bigint, tipo text, numero text,
               fecha date, fecha_pk date, moneda text, base numeric, tc numeric, tc_fuente text, sg int,
               pen numeric, usd numeric, conv_pen numeric, conv_usd numeric)
language sql stable security invoker set search_path = public as $$
  with ref as (
    select coalesce((select t.venta from public.tipos_cambio t
                      where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 1 order by t.fecha desc limit 1), 3.75) as tc
  )
  select v.id, v.empresa_id, v.contact_id, v.vendedor_id, v.tipo_comprobante::text,
         coalesce(nullif(concat_ws('-', nullif(btrim(v.serie), ''), nullif(btrim(v.correlativo), '')), ''), v.numero)::text,
         v.fecha_emision, coalesce(pk.fecha_emision, pkr.fecha_emision, v.fecha_emision),
         x.mon, coalesce(v.base_imponible, 0), x.tc, x.tcf, x.sg,
         round(x.sg * coalesce(v.base_imponible, 0) * case when x.mon = 'USD' then x.tc else 1 end, 2),
         round(x.sg * coalesce(v.base_imponible, 0) / case when x.mon = 'USD' then 1 else x.tc end, 2),
         case when x.mon = 'USD' then x.tc else 1 end,
         case when x.mon = 'USD' then 1 else 1 / x.tc end
    from public.ventas v
   cross join ref
    left join lateral (select t.venta from public.tipos_cambio t
                        where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 1 and t.fecha <= v.fecha_emision
                        order by t.fecha desc limit 1) tf on coalesce(v.tipo_cambio, 0) <= 1
   cross join lateral (select case when v.tipo_comprobante = '07' then -1 else 1 end as sg,
                              case when upper(coalesce(v.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end as mon,
                              case when coalesce(v.tipo_cambio, 0) > 1 then v.tipo_cambio
                                   when tf.venta is not null then tf.venta else ref.tc end as tc,
                              case when coalesce(v.tipo_cambio, 0) > 1 then 'documento'
                                   when tf.venta is not null then 'sunat_fecha' else 'referencia' end as tcf) x
    left join public.packing pk  on pk.id = v.packing_id
    left join public.ventas  vr  on vr.id = v.venta_referencia_id
    left join public.packing pkr on pkr.id = vr.packing_id
   where v.tipo_comprobante in ('01', '03', '07', '08')
     and not coalesce(v.comprobante_anulado, false) and coalesce(v.estado, '') <> 'anulada'
     and (p_empresa is null or v.empresa_id = p_empresa)
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Reporte (mismos números que el 175, ahora desde la base + ids)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_reporte(p_desde date, p_hasta date, p_empresa int default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_tc numeric; v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if not (coalesce(public.fn_rol_actual(), '') = 'admin' or public.mx_es_superadmin()) then
    raise exception 'Los reportes son solo para gerencia (rol Administrador)' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then raise exception 'Rango de fechas inválido'; end if;
  select t.venta into v_tc from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 1 order by t.fecha desc limit 1;
  v_tc := coalesce(v_tc, 3.75);

  with _mv as (select * from public.movil_ventas_base(p_empresa)),
       _per as (select * from _mv where fecha between p_desde and p_hasta)
  select jsonb_build_object(
    'desde', p_desde, 'hasta', p_hasta, 'tc_ref', v_tc,
    'kpi', (select jsonb_build_object(
              'ventas_pen', round(coalesce(sum(pen), 0), 2), 'ventas_usd', round(coalesce(sum(usd), 0), 2),
              'comprobantes', count(*) filter (where tipo in ('01', '03')),
              'notas_credito', count(*) filter (where tipo = '07'),
              'clientes', count(distinct contact_id) filter (where tipo in ('01', '03')),
              'tc_sin_documento', count(*) filter (where tc_fuente <> 'documento'))
              from _per),
    'mensual', (select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(g.m, 'YYYY-MM'),
                         'pen', round(coalesce(x.pen, 0), 2), 'usd', round(coalesce(x.usd, 0), 2)) order by g.m), '[]'::jsonb)
                  from generate_series(date_trunc('month', p_hasta) - interval '11 month', date_trunc('month', p_hasta), interval '1 month') g(m)
                  left join (select date_trunc('month', fecha_pk) as m, sum(pen) as pen, sum(usd) as usd from _mv group by 1) x on x.m = g.m),
    'por_empresa', (select coalesce(jsonb_agg(jsonb_build_object('empresa_id', x.empresa_id, 'empresa', coalesce(e.codigo, '—'),
                                     'pen', round(x.pen, 2), 'usd', round(x.usd, 2)) order by x.pen desc), '[]'::jsonb)
                      from (select empresa_id, sum(pen) pen, sum(usd) usd from _per group by 1) x
                      left join public.empresa_config e on e.id = x.empresa_id),
    'por_vendedor', (select coalesce(jsonb_agg(jsonb_build_object('vendedor_id', coalesce(x.vendedor_id, 0), 'nombre', coalesce(c.nombre, '(sin vendedor)'),
                                      'pen', round(x.pen, 2), 'usd', round(x.usd, 2), 'docs', x.docs) order by x.pen desc), '[]'::jsonb)
                       from (select vendedor_id, sum(pen) pen, sum(usd) usd, count(*) filter (where tipo in ('01', '03')) docs
                               from _per group by 1) x
                       left join public.contacts c on c.id = x.vendedor_id),
    'top_clientes', (select coalesce(jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'nombre', coalesce(c.nombre, '—'),
                                      'pen', round(x.pen, 2), 'usd', round(x.usd, 2)) order by x.pen desc), '[]'::jsonb)
                       from (select contact_id, sum(pen) pen, sum(usd) usd from _per group by 1 order by 2 desc limit 10) x
                       left join public.contacts c on c.id = x.contact_id),
    'top_productos', (select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'nombre', coalesce(i.nombre, '—'), 'sku', i.sku,
                                       'kg', round(x.kg, 2), 'pen', round(x.pen, 2), 'usd', round(x.usd, 2)) order by x.pen desc), '[]'::jsonb)
                        from (select dv.item_id, sum(v.sg * dv.cantidad) filter (where upper(coalesce(dv.unidad_medida, 'KG')) = 'KG') kg,
                                     sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_pen) pen, sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_usd) usd
                                from public.detalle_ventas dv join _per v on v.id = dv.venta_id
                               where dv.item_id is not null
                               group by 1 order by 3 desc nulls last limit 10) x
                        left join public.items i on i.id = x.item_id),
    'cxc', (select coalesce(jsonb_agg(jsonb_build_object('moneda', moneda, 'pendiente', round(pend, 2), 'vencido', round(venc, 2), 'docs', docs)
                                      order by moneda desc), '[]'::jsonb)
              from (select case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end moneda, sum(s) pend,
                           coalesce(sum(s) filter (where cc.fecha_vencimiento < v_hoy), 0) venc, count(*) docs
                      from (select cc.*, coalesce(cc.monto_total, 0) + coalesce(cc.monto_notas_debito, 0) - coalesce(cc.monto_notas_credito, 0)
                                   - coalesce(cc.monto_cobrado, 0) - coalesce(cc.monto_retenido, 0) - coalesce(cc.monto_canjeado, 0)
                                   - coalesce(cc.monto_anticipo_aplicado, 0) as s
                              from public.cuentas_cobrar cc
                             where coalesce(cc.estado, '') not in ('cobrado', 'anulado') and (p_empresa is null or cc.empresa_id = p_empresa)) cc
                     where cc.s > 0.01 group by 1) z),
    'stock', (select jsonb_build_object('lotes', count(*), 'kg', round(coalesce(sum(stock) filter (where unidad = 'KG'), 0), 2),
                       'valor_usd', round(coalesce(sum(stock * costo_usd), 0), 2),
                       'lotes_sin_costo', count(*) filter (where costo_usd is null))
                from public.movil_stock(p_empresa)),
    'abiertos', (select jsonb_build_object(
                   'cotizaciones', count(*) filter (where estado = 'cotizacion'),
                   'cot_pen', round(coalesce(sum(total * case when upper(coalesce(moneda, 'PEN')) = 'USD'
                                                         then case when coalesce(tipo_cambio, 0) > 1 then tipo_cambio else v_tc end else 1 end)
                                             filter (where estado = 'cotizacion'), 0), 2),
                   'pk_pendientes', count(*) filter (where estado in ('borrador', 'enviado', 'parcial')))
                   from public.packing where tipo = 'venta' and (p_empresa is null or empresa_id = p_empresa))
  ) into r;
  return r;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Detalle auditable
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_reporte_detalle(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_tipo  text := coalesce(nullif(p->>'tipo', ''), 'ventas');
  v_desde date := nullif(p->>'desde', '')::date;
  v_hasta date := nullif(p->>'hasta', '')::date;
  v_emp   int  := nullif(p->>'empresa_id', '')::int;
  v_crit  text := coalesce(nullif(p->>'criterio', ''), 'factura');
  v_vend  bigint := nullif(p->>'vendedor_id', '')::bigint;
  v_cli   bigint := nullif(p->>'contact_id', '')::bigint;
  v_item  bigint := nullif(p->>'item_id', '')::bigint;
  v_mon   text := upper(nullif(p->>'moneda', ''));
  v_hoy   date := (now() at time zone 'America/Lima')::date;
  v_tc    numeric; v_lim int := 300; r jsonb;
begin
  if not (coalesce(public.fn_rol_actual(), '') = 'admin' or public.mx_es_superadmin()) then
    raise exception 'Los reportes son solo para gerencia (rol Administrador)' using errcode = '42501';
  end if;
  select t.venta into v_tc from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 1 order by t.fecha desc limit 1;
  v_tc := coalesce(v_tc, 3.75);

  -- ── Ventas (comprobantes o líneas de un producto) ──────────────────────────
  if v_tipo = 'ventas' then
    if v_desde is null or v_hasta is null or v_desde > v_hasta then raise exception 'Rango de fechas inválido'; end if;
    with b as (
      select v.*, case when v_crit = 'packing' then v.fecha_pk else v.fecha end as f
        from public.movil_ventas_base(v_emp) v
    ), f as (
      select b.* from b
       where b.f between v_desde and v_hasta
         and (v_vend is null or coalesce(b.vendedor_id, 0) = v_vend)
         and (v_cli is null or b.contact_id = v_cli)
    ), filas as (   -- por comprobante, o por línea si se pidió un producto
      select f.id, f.numero, f.tipo, f.f as fecha, f.empresa_id, f.contact_id, f.vendedor_id, f.moneda, f.tc, f.tc_fuente,
             f.sg * f.base as original, f.pen, f.usd, null::numeric as cantidad, null::text as unidad
        from f where v_item is null
      union all
      select f.id, f.numero, f.tipo, f.f, f.empresa_id, f.contact_id, f.vendedor_id, f.moneda, f.tc, f.tc_fuente,
             f.sg * coalesce(dv.subtotal, 0), round(f.sg * coalesce(dv.subtotal, 0) * f.conv_pen, 2),
             round(f.sg * coalesce(dv.subtotal, 0) * f.conv_usd, 2), f.sg * dv.cantidad, upper(coalesce(dv.unidad_medida, 'KG'))
        from f join public.detalle_ventas dv on dv.venta_id = f.id
       where v_item is not null and dv.item_id = v_item
    )
    select jsonb_build_object(
      'tipo', 'ventas', 'criterio', v_crit, 'tc_ref', v_tc, 'n', (select count(*) from filas),
      'truncado', (select count(*) from filas) > v_lim,
      'filas', coalesce((select jsonb_agg(z order by z.fecha desc, z.numero desc) from (
                  select x.id, x.numero, x.tipo, x.fecha, e.codigo as empresa, c.nombre as cliente, vd.nombre as vendedor,
                         x.moneda, round(x.original, 2) as original, round(x.tc, 4) as tc, x.tc_fuente, x.pen, x.usd,
                         round(x.cantidad, 2) as cantidad, x.unidad
                    from filas x
                    left join public.empresa_config e on e.id = x.empresa_id
                    left join public.contacts c  on c.id = x.contact_id
                    left join public.contacts vd on vd.id = x.vendedor_id
                   order by x.fecha desc, x.numero desc limit v_lim) z), '[]'::jsonb),
      'resumen', coalesce((select jsonb_agg(jsonb_build_object('moneda', moneda, 'docs', docs, 'nc', nc, 'original', round(o, 2),
                                   'pen', round(pe, 2), 'usd', round(us, 2), 'tc_sin_documento', sd) order by moneda desc)
                             from (select moneda, count(distinct id) filter (where tipo <> '07') docs, count(distinct id) filter (where tipo = '07') nc,
                                          sum(original) o, sum(pen) pe, sum(usd) us, count(distinct id) filter (where tc_fuente <> 'documento') sd
                                     from filas group by 1) q), '[]'::jsonb),
      'total', (select jsonb_build_object('pen', round(coalesce(sum(pen), 0), 2), 'usd', round(coalesce(sum(usd), 0), 2),
                                          'kg', round(coalesce(sum(cantidad) filter (where unidad = 'KG'), 0), 2)) from filas)
    ) into r;

  -- ── Stock valorizado ────────────────────────────────────────────────────────
  elsif v_tipo = 'stock' then
    with s as (select * from public.movil_stock(v_emp))
    select jsonb_build_object(
      'tipo', 'stock', 'tc_ref', v_tc, 'n', (select count(*) from s), 'truncado', (select count(*) from s) > v_lim,
      'filas', coalesce((select jsonb_agg(z) from (
                  select lote_id as id, numero_lote as numero, empresa, producto, sku, round(stock, 2) as stock, unidad,
                         round(costo_usd, 4) as costo_usd, costo_fuente, round(stock * costo_usd, 2) as valor_usd
                    from s order by (costo_usd is null) desc, stock * costo_usd desc nulls last limit v_lim) z), '[]'::jsonb),
      'resumen', coalesce((select jsonb_agg(jsonb_build_object('fuente', coalesce(costo_fuente, 'sin_costo'), 'lotes', n, 'valor_usd', round(v, 2))
                                   order by v desc nulls last)
                             from (select costo_fuente, count(*) n, sum(stock * costo_usd) v from s group by 1) q), '[]'::jsonb),
      'total', (select jsonb_build_object('usd', round(coalesce(sum(stock * costo_usd), 0), 2),
                                          'pen', round(coalesce(sum(stock * costo_usd), 0) * v_tc, 2),
                                          'kg', round(coalesce(sum(stock) filter (where unidad = 'KG'), 0), 2),
                                          'sin_costo', count(*) filter (where costo_usd is null)) from s)
    ) into r;

  -- ── Cotizaciones abiertas ───────────────────────────────────────────────────
  elsif v_tipo = 'cotizaciones' then
    with q as (
      select pk.id, coalesce(pk.cot_numero, pk.numero)::text as numero, pk.fecha_emision as fecha, pk.fecha_validez,
             pk.empresa_id, pk.contact_id, pk.vendedor_id,
             case when upper(coalesce(pk.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end as moneda,
             coalesce(pk.total, 0) as original,
             case when coalesce(pk.tipo_cambio, 0) > 1 then pk.tipo_cambio else v_tc end as tc,
             case when coalesce(pk.tipo_cambio, 0) > 1 then 'documento' else 'referencia' end as tc_fuente
        from public.packing pk
       where pk.tipo = 'venta' and pk.estado = 'cotizacion' and (v_emp is null or pk.empresa_id = v_emp)
    ), x as (
      select q.*, round(case when moneda = 'USD' then original * tc else original end, 2) as pen,
                  round(case when moneda = 'USD' then original else original / tc end, 2) as usd from q
    )
    select jsonb_build_object(
      'tipo', 'cotizaciones', 'tc_ref', v_tc, 'n', (select count(*) from x), 'truncado', (select count(*) from x) > v_lim,
      'filas', coalesce((select jsonb_agg(z order by z.fecha desc, z.id desc) from (
                  select x.id, x.numero, x.fecha, x.fecha_validez, e.codigo as empresa, c.nombre as cliente, vd.nombre as vendedor,
                         x.moneda, round(x.original, 2) as original, round(x.tc, 4) as tc, x.tc_fuente, x.pen, x.usd,
                         (x.fecha_validez is not null and x.fecha_validez < v_hoy) as vencida
                    from x left join public.empresa_config e on e.id = x.empresa_id
                    left join public.contacts c on c.id = x.contact_id left join public.contacts vd on vd.id = x.vendedor_id
                   order by x.fecha desc, x.id desc limit v_lim) z), '[]'::jsonb),
      'resumen', coalesce((select jsonb_agg(jsonb_build_object('moneda', moneda, 'docs', d, 'original', round(o, 2), 'pen', round(pe, 2), 'usd', round(us, 2))
                                   order by moneda desc)
                             from (select moneda, count(*) d, sum(original) o, sum(pen) pe, sum(usd) us from x group by 1) w), '[]'::jsonb),
      'total', (select jsonb_build_object('pen', round(coalesce(sum(pen), 0), 2), 'usd', round(coalesce(sum(usd), 0), 2)) from x)
    ) into r;

  -- ── Por cobrar (una moneda; los saldos NO se convierten) ────────────────────
  elsif v_tipo = 'cxc' then
    with c as (
      select cc.id, cc.contact_id, cc.empresa_id, cc.fecha_emision, cc.fecha_vencimiento,
             coalesce(nullif(concat_ws('-', nullif(btrim(cc.serie), ''), nullif(btrim(cc.numero_comprobante), '')), ''), v.numero, '#' || cc.id)::text as numero,
             case when upper(coalesce(cc.moneda, 'PEN')) = 'USD' then 'USD' else 'PEN' end as moneda,
             coalesce(cc.monto_total, 0) as total,
             coalesce(cc.monto_total, 0) + coalesce(cc.monto_notas_debito, 0) - coalesce(cc.monto_notas_credito, 0)
               - coalesce(cc.monto_cobrado, 0) - coalesce(cc.monto_retenido, 0) - coalesce(cc.monto_canjeado, 0)
               - coalesce(cc.monto_anticipo_aplicado, 0) as saldo
        from public.cuentas_cobrar cc
        left join public.ventas v on v.id = cc.venta_id
       where coalesce(cc.estado, '') not in ('cobrado', 'anulado') and (v_emp is null or cc.empresa_id = v_emp)
    ), x as (select * from c where saldo > 0.01 and (v_mon is null or moneda = v_mon))
    select jsonb_build_object(
      'tipo', 'cxc', 'moneda', v_mon, 'tc_ref', v_tc, 'n', (select count(*) from x), 'truncado', (select count(*) from x) > v_lim,
      'filas', coalesce((select jsonb_agg(z) from (
                  select x.id, x.numero, x.fecha_emision as fecha, x.fecha_vencimiento, e.codigo as empresa, ct.nombre as cliente,
                         x.moneda, round(x.total, 2) as total, round(x.saldo, 2) as saldo,
                         case when x.fecha_vencimiento < v_hoy then v_hoy - x.fecha_vencimiento end as dias_vencido
                    from x left join public.empresa_config e on e.id = x.empresa_id left join public.contacts ct on ct.id = x.contact_id
                   order by (x.fecha_vencimiento < v_hoy) desc nulls last, x.fecha_vencimiento nulls last, x.id limit v_lim) z), '[]'::jsonb),
      'resumen', coalesce((select jsonb_agg(jsonb_build_object('moneda', moneda, 'docs', d, 'pendiente', round(s, 2), 'vencido', round(vv, 2)) order by moneda desc)
                             from (select moneda, count(*) d, sum(saldo) s, coalesce(sum(saldo) filter (where fecha_vencimiento < v_hoy), 0) vv
                                     from x group by 1) w), '[]'::jsonb),
      'total', (select jsonb_build_object('saldo', round(coalesce(sum(saldo), 0), 2),
                                          'vencido', round(coalesce(sum(saldo) filter (where fecha_vencimiento < v_hoy), 0), 2)) from x)
    ) into r;
  else
    raise exception 'Tipo de detalle inválido: %', v_tipo;
  end if;
  return r;
end $$;

revoke all on function public.movil_ventas_base(int), public.movil_reporte_detalle(jsonb) from public, anon;
grant execute on function public.movil_ventas_base(int), public.movil_reporte(date, date, int), public.movil_reporte_detalle(jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Verificación (el editor SQL no tiene sesión de app: se mira la base directo)
-- 1) De dónde sale el T.C. de los comprobantes de este mes
select tc_fuente, moneda, count(*) as comprobantes, sum(pen) as total_pen, sum(usd) as total_usd
  from public.movil_ventas_base(null)
 where fecha >= date_trunc('month', (now() at time zone 'America/Lima')::date)
 group by 1, 2 order by 1, 2;
-- 2) Comprobantes en soles con T.C. ≤ 1 (antes inflaban la vista en USD)
select count(*) as soles_con_tc_1 from public.ventas
 where upper(coalesce(moneda, 'PEN')) <> 'USD' and coalesce(tipo_cambio, 0) <= 1
   and tipo_comprobante in ('01', '03', '07', '08') and coalesce(estado, '') <> 'anulada';
