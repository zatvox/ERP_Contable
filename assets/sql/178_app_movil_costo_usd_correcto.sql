-- 178_app_movil_costo_usd_correcto.sql  (2026-11-26) — corrige el costo en USD de movil_stock
-- Error: lotes.costo_unitario está SIEMPRE en SOLES (= costo original × T.C. de la compra), aunque lotes.moneda diga USD.
--        El 175/176 lo tomaba como dólares → costo 3.4 veces más alto → margen muy negativo en la app (ej. COT-0035).
-- Regla nueva (USD por unidad): comercial → real → costo_unit_original si el lote es USD → costo_unitario (S/) ÷ T.C. del lote.
-- costo_unitario se devuelve como "costo de compra en S/" (costo_moneda = 'PEN'). Misma firma: solo reemplaza la función.

begin;
create or replace function public.movil_stock(p_empresa int default null)
returns table (lote_id bigint, empresa_id int, empresa text, item_id bigint, sku text, producto text, categoria text, marca text,
               numero_lote text, partida text, stock numeric, unidades numeric, peso_por_unidad numeric, unidad text,
               peso_variable boolean, costo_comercial_usd numeric, costo_usd numeric, costo_fuente text, costo_unitario numeric, costo_moneda text,
               precio_lista numeric, precio_lista_moneda text, fecha_ingreso date, dias_stock int, ubicaciones text,
               comprometido_item numeric, zonas jsonb)
language sql stable security invoker set search_path = public as $$
  with tc as (
    select coalesce((select t.venta from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1), 3.75) as tc
  ),
  sz as (
    select s.lote_id, s.ubicacion_id, sum(s.cantidad) as cant, sum(coalesce(s.cantidad_unidades, 0)) as und,
           max(a.nombre) as almacen, max(coalesce(u.codigo, u.nombre, '')) as zona, max(u.nombre) as zona_nombre, max(s.empresa_id) as emp
      from public.stock_ubicaciones s
      join public.ubicaciones u on u.id = s.ubicacion_id
      join public.almacenes  a on a.id = u.almacen_id
     where p_empresa is null or s.empresa_id = p_empresa
     group by s.lote_id, s.ubicacion_id
    having sum(s.cantidad) > 0.0001
  ),
  su as (
    select lote_id, sum(cant) as cant, sum(und) as und,
           string_agg(coalesce(almacen, '') || ' · ' || zona, ', ' order by almacen, zona) as ubic,
           jsonb_agg(jsonb_build_object('id', ubicacion_id, 'almacen', almacen, 'zona', zona, 'nombre', zona_nombre,
                                        'empresa_id', emp, 'stock', round(cant, 4), 'unidades', round(und, 2)) order by almacen, zona) as zonas
      from sz group by lote_id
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
                    when l.costo_real is not null then l.costo_real
                    when l.moneda = 'USD' and l.costo_unit_original is not null then l.costo_unit_original
                    else l.costo_unitario / case when coalesce(l.tipo_cambio, 0) > 1 then l.tipo_cambio else (select tc from tc) end end, 4),
         case when l.costo_comercial is not null then 'comercial' when l.costo_real is not null then 'real' when l.costo_unitario is not null or l.costo_unit_original is not null then 'compra' end,
         l.costo_unitario, 'PEN'::text, l.precio_lista, l.precio_lista_moneda::text,
         l.fecha_ingreso::date, ((now() at time zone 'America/Lima')::date - l.fecha_ingreso::date)::int, su.ubic,
         coalesce(cp.pend, 0), su.zonas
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

notify pgrst, 'reload schema';
commit;

select count(*) filter (where costo_fuente = 'compra') as con_costo_compra, round(avg(costo_usd), 2) as costo_usd_promedio
  from public.movil_stock(null);
