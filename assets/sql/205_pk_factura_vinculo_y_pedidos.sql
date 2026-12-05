-- ============================================================================
-- 205_pk_factura_vinculo_y_pedidos.sql  (2026-12-05)
-- PROBLEMA: PK-018641 decía "PK por facturar" en la app aunque la web lo muestra facturado.
--   Causa: es un PK antiguo enlazado al revés (packing.venta_id = 485) y la factura FFFI-493 no tenía
--   ventas.packing_id. Todo lo que mira el avance del pedido (v_packing_despacho → app, bandeja del CRM,
--   campanita "por despachar", mapa de entregas) solo miraba ventas.packing_id.
-- ARREGLO:
--   1. Repara el vínculo: ventas.packing_id ← packing.venta_id cuando falte (con el tenant de cada empresa
--      para la auditoría). Hoy es 1 fila; queda listo por si aparece otra.
--   2. v_packing_despacho entiende los dos vínculos (ventas.packing_id o, si falta, packing.venta_id).
--   3. movil_pedidos (app → Ventas):
--      · usa el mismo vínculo de respaldo (y esa factura ya no sale además como "venta directa");
--      · PK en BORRADOR con más de 30 días sin facturar = "antiguo": sale en "Todos", no en "Abiertos".
-- Todo en bloques que funcionan aunque el editor de Supabase ejecute sentencia por sentencia.
-- Idempotente. Requiere 136, 164 (tenant en empresa_config), 193, 203.
-- ============================================================================

-- 1) Reparación de datos (cada fila con el tenant de su empresa: lo pide el trigger de auditoría)
create schema if not exists respaldo;
create table if not exists respaldo.r205_reparadas (reparadas int, fecha timestamptz default now());
do $$
declare r record; n int := 0;
begin
  for r in
    select v.id as venta_id, p.id as packing_id, coalesce(e.tenant_id, 1) as tenant_id
      from public.packing p
      join public.ventas v on v.id = p.venta_id
      left join public.empresa_config e on e.id = v.empresa_id
     where p.venta_id is not null and v.packing_id is null and p.estado <> 'anulado'
       and v.tipo_comprobante in ('01', '03')
  loop
    perform set_config('app.tenant_id', r.tenant_id::text, true);
    update public.ventas set packing_id = r.packing_id where id = r.venta_id and packing_id is null;
    n := n + 1;
  end loop;
  delete from respaldo.r205_reparadas;
  insert into respaldo.r205_reparadas (reparadas) values (n);
end $$;

-- 2) Vista del avance de despacho: mismas columnas + vínculo de respaldo
create or replace view public.v_packing_despacho as
  with fv as (
    select coalesce(v.packing_id, pl.id) as packing_id, v.id as venta_id, v.serie, v.correlativo, v.fecha_emision
      from public.ventas v
      left join lateral (select p2.id from public.packing p2
                          where v.packing_id is null and p2.venta_id = v.id and p2.estado <> 'anulado' limit 1) pl on true
     where coalesce(v.packing_id, pl.id) is not null
       and v.tipo_comprobante in ('01', '03')
       and coalesce(v.estado, '') <> 'anulada'
       and coalesce((to_jsonb(v) ->> 'comprobante_anulado')::boolean, false) = false
       and coalesce(to_jsonb(v) ->> 'estado_comprobante', '1') <> '0'
  ),
  fk as (
    select fv.packing_id, sum(dv.cantidad) as kg
      from fv join public.detalle_ventas dv on dv.venta_id = fv.venta_id group by fv.packing_id
  ),
  gv as (
    select fv.packing_id, g.id as guia_id, g.numero_guia, g.fecha_guia
      from fv join public.guias_despacho_venta g on g.venta_id = fv.venta_id
     where coalesce(g.estado, 'emitida') <> 'anulada'
  ),
  gk as (
    select gv.packing_id, sum(dg.cantidad) as kg
      from gv join public.detalle_guias_despacho_venta dg on dg.guia_id = gv.guia_id group by gv.packing_id
  ),
  uf as (
    select distinct on (fv.packing_id) fv.packing_id, fv.venta_id,
           (coalesce(fv.serie, '') || '-' || lpad(coalesce(fv.correlativo, ''), 8, '0')) as numero, fv.fecha_emision
      from fv order by fv.packing_id, fv.fecha_emision desc, fv.venta_id desc
  ),
  ug as (
    select distinct on (gv.packing_id) gv.packing_id, gv.numero_guia, gv.fecha_guia
      from gv order by gv.packing_id, gv.fecha_guia desc, gv.guia_id desc
  )
  select p.id as packing_id, p.empresa_id,
         coalesce(fk.kg, 0) as facturado_kg,
         coalesce(gk.kg, 0) as despachado_kg,
         (case when fk.kg is null then 'sin_factura'
               when coalesce(gk.kg, 0) <= 0.0005 then 'sin_guia'
               when gk.kg < fk.kg - 0.01 then 'guia_parcial'
               else 'con_guia' end)::text as estado_despacho,
         uf.numero as ultima_factura, uf.fecha_emision as fecha_ultima_factura,
         ug.numero_guia as ultima_guia, ug.fecha_guia as fecha_ultima_guia
    from public.packing p
    left join fk on fk.packing_id = p.id
    left join gk on gk.packing_id = p.id
    left join uf on uf.packing_id = p.id
    left join ug on ug.packing_id = p.id;

-- 3) Pedidos de la app
create or replace function public.movil_pedidos(p_empresa int default null, p_desde date default null, p_hasta date default null,
                                                p_vendedor bigint default null, p_abiertos boolean default true) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_emps int[] := public.mx_empresas_ids(); v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if public.fn_usuario_id() is null then raise exception 'Sesión no válida' using errcode = '42501'; end if;

  with fv as (   -- facturas/boletas vigentes
    select v.id, coalesce(v.packing_id, pl.id) as packing_id, v.empresa_id, v.contact_id, v.vendedor_id, v.fecha_emision, v.moneda, v.total, v.tipo_comprobante,
           coalesce(nullif(concat_ws('-', nullif(btrim(v.serie::text), ''), nullif(btrim(v.correlativo::text), '')), ''), to_jsonb(v) ->> 'numero', '#' || v.id) as numero
      from public.ventas v
      left join lateral (select p2.id from public.packing p2
                          where v.packing_id is null and p2.venta_id = v.id and p2.estado <> 'anulado' limit 1) pl on true
     where v.empresa_id = any (v_emps) and v.tipo_comprobante in ('01', '03')
       and coalesce(v.estado, '') <> 'anulada'
       and coalesce((to_jsonb(v) ->> 'comprobante_anulado')::boolean, false) = false
  ), saldo as (  -- lo pendiente por venta
    select cc.venta_id, sum(greatest(public.fn_cxc_saldo(cc), 0)) as saldo
      from public.cuentas_cobrar cc
     where cc.venta_id in (select id from fv) and coalesce(cc.estado, '') <> 'anulado'
     group by cc.venta_id
  ), gv as (     -- última guía vigente por venta
    select distinct on (g.venta_id) g.venta_id, g.id, g.numero_guia, g.fecha_guia, g.hora_salida, g.hora_llegada
      from public.guias_despacho_venta g
     where g.venta_id in (select id from fv) and coalesce(g.estado, 'emitida') <> 'anulada'
     order by g.venta_id, g.fecha_guia desc, g.id desc
  ), pk as (     -- pedidos del ERP (cotización / PK)
    select 'p' || p.id as k, p.id as packing_id, null::bigint as venta_id, p.empresa_id, p.contact_id, p.vendedor_id,
           coalesce(p.cot_numero, case when p.estado = 'cotizacion' then p.numero end) as cot,
           case when p.estado <> 'cotizacion' then p.numero end as pk,
           d.ultima_factura as factura, d.ultima_guia as guia,
           p.fecha_emision as fecha, coalesce(d.fecha_ultima_guia, d.fecha_ultima_factura, p.fecha_emision) as fecha_doc,
           p.fecha_validez, p.moneda, p.total, p.termino_despacho, p.estado as pk_estado,
           coalesce(nullif(btrim(p.despacho_distrito), ''), null) as distrito, nullif(btrim(p.despacho_maps_url), '') as maps_url,
           (select sum(s.saldo) from fv join saldo s on s.venta_id = fv.id where fv.packing_id = p.id) as saldo,
           (select max(g.hora_llegada) from fv join gv g on g.venta_id = fv.id where fv.packing_id = p.id) as hora_llegada,
           case when p.estado = 'cotizacion' then 'cotizacion'
                when d.estado_despacho = 'sin_factura' then 'pk'
                when d.estado_despacho = 'sin_guia' then case when p.termino_despacho = 'recoge_cliente' then 'por_retirar' else 'facturado' end
                when d.estado_despacho = 'guia_parcial' then 'guia_parcial'
                when exists (select 1 from fv join gv g on g.venta_id = fv.id where fv.packing_id = p.id and g.hora_llegada is not null) then 'entregado'
                else 'despachado' end as etapa
      from public.packing p
      join public.v_packing_despacho d on d.packing_id = p.id
     where p.empresa_id = any (v_emps) and coalesce(p.tipo, 'venta') = 'venta' and p.estado <> 'anulado'
  ), directa as ( -- facturas/boletas SIN PK
    select 'v' || fv.id, null::bigint, fv.id, fv.empresa_id, fv.contact_id, fv.vendedor_id,
           null::text, null::text, fv.numero, g.numero_guia,
           fv.fecha_emision, coalesce(g.fecha_guia, fv.fecha_emision), null::date, fv.moneda, fv.total, null::text, null::text, null::text, null::text,
           s.saldo, g.hora_llegada,
           case when g.id is null then 'facturado' when g.hora_llegada is not null then 'entregado' else 'despachado' end
      from fv left join saldo s on s.venta_id = fv.id left join gv g on g.venta_id = fv.id
     where fv.packing_id is null
  ), todo as (select * from pk union all select * from directa)
  select coalesce(jsonb_agg(z order by z.fecha desc, z.k desc), '[]'::jsonb) into r
    from (
      select t.*, ct.nombre as cliente, vd.nombre as vendedor, ec.codigo as empresa,
             round(coalesce(t.saldo, 0), 2) as por_cobrar,
             (t.etapa = 'cotizacion' and t.fecha_validez < v_hoy) as vencida,
             -- PK en borrador hace más de 30 días sin facturar: pedido olvidado (no cuenta como abierto)
             (t.etapa = 'pk' and t.pk_estado = 'borrador' and t.fecha < v_hoy - 30) as antiguo,
             case when t.etapa in ('facturado', 'por_retirar', 'guia_parcial') then v_hoy - t.fecha_doc end as dias_espera
        from todo t
        left join public.contacts ct on ct.id = t.contact_id
        left join public.contacts vd on vd.id = t.vendedor_id
        left join public.empresa_config ec on ec.id = t.empresa_id
       where (p_empresa is null or t.empresa_id = p_empresa)
         and (p_vendedor is null or t.vendedor_id = p_vendedor)
         and (p_desde is null or t.fecha >= p_desde) and (p_hasta is null or t.fecha <= p_hasta)
         and (not coalesce(p_abiertos, true)
              or (t.etapa = 'cotizacion' and coalesce(t.fecha_validez, t.fecha) >= v_hoy - 30)
              or (t.etapa = 'pk' and not (t.pk_estado = 'borrador' and t.fecha < v_hoy - 30))
              or t.etapa in ('facturado', 'por_retirar', 'guia_parcial')
              or coalesce(t.saldo, 0) > 0.009)
       order by t.fecha desc, t.k desc
       limit 400) z;
  return r;
end $$;


revoke execute on function public.movil_pedidos(int, date, date, bigint, boolean) from public, anon;
grant execute on function public.movil_pedidos(int, date, date, bigint, boolean) to authenticated;
notify pgrst, 'reload schema';

-- ── Verificación ─────────────────────────────────────────────────────────────
select 'facturas re-vinculadas a su PK' as que, (select max(reparadas) from respaldo.r205_reparadas)::text as valor
union all
select 'PK-018641 según la vista', (select d.estado_despacho || ' · ' || coalesce(d.ultima_factura, '—')
                                     from public.v_packing_despacho d join public.packing p on p.id = d.packing_id
                                    where p.numero = 'PK-018641' limit 1)
union all
select 'PK facturados que la vista aún ve sin factura (debe ser 0)',
       (select count(*)::text from public.packing p join public.v_packing_despacho d on d.packing_id = p.id
         where p.estado = 'facturado' and d.estado_despacho = 'sin_factura');
-- Esperado: 1 · "sin_guia · FFFI-00000493" (o con_guia) · 0
