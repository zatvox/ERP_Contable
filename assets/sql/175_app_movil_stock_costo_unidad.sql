-- 175_app_movil_stock_costo_unidad.sql  (2026-11-26) — ajuste de movil_stock tras la prueba con datos reales
-- 1) Unidad del stock = la del PRODUCTO (KG/MTRS). lotes.unidad_medida a veces dice UND (la unidad de conteo/caja).
-- 2) costo_usd: costo de referencia en USD por unidad = comercial → real → compra (PEN se pasa con el último T.C.).
--    241 de 273 lotes con stock aún no tienen costo comercial; así la app muestra costo y margen igual.
-- Cambia las columnas que devuelve → se borra y recrea (no toca datos).

begin;
drop function if exists public.movil_stock(int);
create or replace function public.movil_stock(p_empresa int default null)
returns table (lote_id bigint, empresa_id int, empresa text, item_id bigint, sku text, producto text, categoria text, marca text,
               numero_lote text, partida text, stock numeric, unidades numeric, peso_por_unidad numeric, unidad text,
               peso_variable boolean, costo_comercial_usd numeric, costo_usd numeric, costo_fuente text, costo_unitario numeric, costo_moneda text,
               precio_lista numeric, precio_lista_moneda text, fecha_ingreso date, dias_stock int, ubicaciones text,
               comprometido_item numeric)
language sql stable security invoker set search_path = public as $$
  with tc as (
    select coalesce((select t.venta from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1), 3.75) as tc
  ),
  su as (
    select s.lote_id, sum(s.cantidad) as cant, sum(coalesce(s.cantidad_unidades, 0)) as und,
           string_agg(distinct coalesce(a.nombre, '') || ' · ' || coalesce(u.codigo, u.nombre, ''), ', ') as ubic
      from public.stock_ubicaciones s
      join public.ubicaciones u on u.id = s.ubicacion_id
      join public.almacenes  a on a.id = u.almacen_id
     where p_empresa is null or s.empresa_id = p_empresa
     group by s.lote_id
    having sum(s.cantidad) > 0.0001
  ),
  comp as (
    select p.empresa_id as emp, d.item_id as itm, sum(greatest(d.cantidad - coalesce(f.fact, 0), 0)) as pend
      from public.detalle_packing d
      join public.packing p on p.id = d.packing_id
      left join lateral (
        select sum(dv.cantidad) as fact
          from public.detalle_ventas dv join public.ventas v on v.id = dv.venta_id
         where dv.detalle_packing_id = d.id and v.tipo_comprobante in ('01', '03')
           and not coalesce(v.comprobante_anulado, false) and coalesce(v.estado, '') <> 'anulada') f on true
     where p.tipo = 'venta' and p.estado in ('borrador', 'enviado', 'parcial') and d.item_id is not null
       and (p_empresa is null or p.empresa_id = p_empresa)
     group by 1, 2
  )
  select l.id, l.empresa_id, e.codigo::text, i.id, i.sku::text, i.nombre::text, c.nombre::text, coalesce(m.nombre, mi.nombre)::text,
         l.numero_lote::text, l.codigo_partida::text, round(su.cant, 4), round(su.und, 2), l.peso_por_unidad,
         upper(coalesce(i.unidad_medida, l.unidad_medida, 'KG'))::text, coalesce(l.es_peso_variable, false),
         l.costo_comercial,
         round(case when l.costo_comercial is not null then l.costo_comercial
                    else coalesce(l.costo_real, l.costo_unitario) / case when coalesce(l.moneda, 'PEN') = 'USD' then 1 else (select tc from tc) end end, 4),
         case when l.costo_comercial is not null then 'comercial' when l.costo_real is not null then 'real' when l.costo_unitario is not null then 'compra' end, l.costo_unitario, coalesce(l.moneda, 'PEN')::text, l.precio_lista, l.precio_lista_moneda::text,
         l.fecha_ingreso::date, ((now() at time zone 'America/Lima')::date - l.fecha_ingreso::date)::int, su.ubic,
         coalesce(cp.pend, 0)
    from su
    join public.lotes l on l.id = su.lote_id
    join public.items i on i.id = l.item_id
    left join public.empresa_config e on e.id = l.empresa_id
    left join public.categorias c on c.id = i.categoria_id
    left join public.marcas m on m.id = l.marca_id
    left join public.marcas mi on mi.id = i.marca_id
    left join comp cp on cp.emp = l.empresa_id and cp.itm = l.item_id
   order by i.nombre, l.empresa_id, l.fecha_ingreso
$$;

revoke all on function public.movil_stock(int) from public, anon;
grant execute on function public.movil_stock(int) to authenticated;

-- Stock valorizado del reporte con el costo de referencia
create or replace function public.movil_reporte(p_desde date, p_hasta date, p_empresa int default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_tc numeric; v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if not (coalesce(public.fn_rol_actual(), '') = 'admin' or public.mx_es_superadmin()) then
    raise exception 'Los reportes son solo para gerencia (rol Administrador)' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then raise exception 'Rango de fechas inválido'; end if;
  select t.venta into v_tc from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1;
  v_tc := coalesce(v_tc, 3.75);

  with _mv_ventas as (
  select v.id, v.empresa_id, v.contact_id, v.vendedor_id, v.tipo_comprobante as tipo, v.fecha_emision as fecha,
         coalesce(pk.fecha_emision, pkr.fecha_emision, v.fecha_emision) as fecha_pk,
         v.sg * coalesce(v.base_imponible, 0) * case when v.moneda = 'USD' then v.tc else 1 end as pen,
         v.sg * coalesce(v.base_imponible, 0) / case when v.moneda = 'USD' then 1 else v.tc end as usd,
         v.sg, case when v.moneda = 'USD' then v.tc else 1 end as conv_pen, case when v.moneda = 'USD' then 1 else 1 / v.tc end as conv_usd
    from (select v.*, case when v.tipo_comprobante = '07' then -1 else 1 end as sg,
                 case when coalesce(v.tipo_cambio, 0) > 0 then v.tipo_cambio else v_tc end as tc
            from public.ventas v
           where v.tipo_comprobante in ('01', '03', '07', '08')
             and not coalesce(v.comprobante_anulado, false) and coalesce(v.estado, '') <> 'anulada'
             and (p_empresa is null or v.empresa_id = p_empresa)) v
    left join public.packing pk on pk.id = v.packing_id
    left join public.ventas vr on vr.id = v.venta_referencia_id
    left join public.packing pkr on pkr.id = vr.packing_id
  )
  select jsonb_build_object(
    'desde', p_desde, 'hasta', p_hasta, 'tc_ref', v_tc,
    'kpi', (select jsonb_build_object(
              'ventas_pen', round(coalesce(sum(pen), 0), 2), 'ventas_usd', round(coalesce(sum(usd), 0), 2),
              'comprobantes', count(*) filter (where tipo in ('01', '03')),
              'notas_credito', count(*) filter (where tipo = '07'),
              'clientes', count(distinct contact_id) filter (where tipo in ('01', '03')))
              from _mv_ventas where fecha between p_desde and p_hasta),
    'mensual', (select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(g.m, 'YYYY-MM'),
                         'pen', round(coalesce(x.pen, 0), 2), 'usd', round(coalesce(x.usd, 0), 2)) order by g.m), '[]'::jsonb)
                  from generate_series(date_trunc('month', p_hasta) - interval '11 month', date_trunc('month', p_hasta), interval '1 month') g(m)
                  left join (select date_trunc('month', fecha_pk) as m, sum(pen) as pen, sum(usd) as usd from _mv_ventas group by 1) x on x.m = g.m),
    'por_empresa', (select coalesce(jsonb_agg(jsonb_build_object('empresa', coalesce(e.codigo, '—'), 'pen', round(x.pen, 2), 'usd', round(x.usd, 2))
                                     order by x.pen desc), '[]'::jsonb)
                      from (select empresa_id, sum(pen) pen, sum(usd) usd from _mv_ventas where fecha between p_desde and p_hasta group by 1) x
                      left join public.empresa_config e on e.id = x.empresa_id),
    'por_vendedor', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(c.nombre, '(sin vendedor)'), 'pen', round(x.pen, 2),
                                      'usd', round(x.usd, 2), 'docs', x.docs) order by x.pen desc), '[]'::jsonb)
                       from (select vendedor_id, sum(pen) pen, sum(usd) usd, count(*) filter (where tipo in ('01', '03')) docs
                               from _mv_ventas where fecha between p_desde and p_hasta group by 1) x
                       left join public.contacts c on c.id = x.vendedor_id),
    'top_clientes', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(c.nombre, '—'), 'pen', round(x.pen, 2), 'usd', round(x.usd, 2))
                                      order by x.pen desc), '[]'::jsonb)
                       from (select contact_id, sum(pen) pen, sum(usd) usd from _mv_ventas where fecha between p_desde and p_hasta
                              group by 1 order by 2 desc limit 10) x
                       left join public.contacts c on c.id = x.contact_id),
    'top_productos', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(i.nombre, '—'), 'sku', i.sku, 'kg', round(x.kg, 2),
                                       'pen', round(x.pen, 2), 'usd', round(x.usd, 2)) order by x.pen desc), '[]'::jsonb)
                        from (select dv.item_id, sum(v.sg * dv.cantidad) filter (where upper(coalesce(dv.unidad_medida, 'KG')) = 'KG') kg,
                                     sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_pen) pen, sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_usd) usd
                                from public.detalle_ventas dv join _mv_ventas v on v.id = dv.venta_id
                               where v.fecha between p_desde and p_hasta and dv.item_id is not null
                               group by 1 order by 3 desc nulls last limit 10) x
                        left join public.items i on i.id = x.item_id),
    'cxc', (select coalesce(jsonb_agg(jsonb_build_object('moneda', moneda, 'pendiente', round(pend, 2), 'vencido', round(venc, 2), 'docs', docs)), '[]'::jsonb)
              from (select coalesce(cc.moneda, 'PEN') moneda, sum(s) pend, coalesce(sum(s) filter (where cc.fecha_vencimiento < v_hoy), 0) venc, count(*) docs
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
                   'cot_pen', round(coalesce(sum(total * case when moneda = 'USD' then coalesce(nullif(tipo_cambio, 0), v_tc) else 1 end) filter (where estado = 'cotizacion'), 0), 2),
                   'pk_pendientes', count(*) filter (where estado in ('borrador', 'enviado', 'parcial')))
                   from public.packing where tipo = 'venta' and (p_empresa is null or empresa_id = p_empresa))
  ) into r;
  return r;
end $$;

notify pgrst, 'reload schema';
commit;

select count(*) as ok from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('movil_stock', 'movil_reporte');
