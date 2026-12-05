-- ============================================================================
-- 203_app_movil_pedidos_unificados.sql  (2026-12-04)
-- APP · pestaña VENTAS unificada (antes "Cotizaciones" + "CRM → Pedidos").
--
-- movil_pedidos(p_empresa, p_desde, p_hasta, p_vendedor, p_abiertos): UNA fila por pedido con su avance
--     COT → PK → Factura → Guía → Entregado  y lo que falta cobrar.
--   · Pedido = un PK/cotización del ERP (packing), o una FACTURA/BOLETA SIN PK (venta directa de oficina):
--     en ese caso COT y PK salen "–".
--   · etapa: cotizacion | pk | facturado | por_retirar | guia_parcial | despachado | entregado
--   · abiertos = falta despachar o falta cobrar (las cotizaciones vencidas hace más de 30 días ya no cuentan).
--   · saldo = lo pendiente en Cuentas por cobrar de sus facturas (misma fórmula que la web, fn_cxc_saldo del 193).
-- Seguridad: solo empresas del tenant activo del usuario (mx_empresas_ids). Solo crea una función. Idempotente.
-- Requiere: 136 (v_packing_despacho), 139 (hora_llegada), 174 (despacho en packing), 193 (fn_cxc_saldo).
-- ============================================================================
begin;

create or replace function public.movil_pedidos(p_empresa int default null, p_desde date default null, p_hasta date default null,
                                                p_vendedor bigint default null, p_abiertos boolean default true) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_emps int[] := public.mx_empresas_ids(); v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if public.fn_usuario_id() is null then raise exception 'Sesión no válida' using errcode = '42501'; end if;

  with fv as (   -- facturas/boletas vigentes
    select v.id, v.packing_id, v.empresa_id, v.contact_id, v.vendedor_id, v.fecha_emision, v.moneda, v.total, v.tipo_comprobante,
           coalesce(nullif(concat_ws('-', nullif(btrim(v.serie::text), ''), nullif(btrim(v.correlativo::text), '')), ''), to_jsonb(v) ->> 'numero', '#' || v.id) as numero
      from public.ventas v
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
           p.fecha_validez, p.moneda, p.total, p.termino_despacho,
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
           fv.fecha_emision, coalesce(g.fecha_guia, fv.fecha_emision), null::date, fv.moneda, fv.total, null::text, null::text, null::text,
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
              or t.etapa in ('pk', 'facturado', 'por_retirar', 'guia_parcial')
              or coalesce(t.saldo, 0) > 0.009)
       order by t.fecha desc, t.k desc
       limit 400) z;
  return r;
end $$;

revoke execute on function public.movil_pedidos(int, date, date, bigint, boolean) from public, anon;
grant execute on function public.movil_pedidos(int, date, date, bigint, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Verificación: cuántos pedidos abiertos hay por etapa (el editor SQL ve todas las empresas del tenant 1)
select 'funcion' as que, count(*)::text as valor from pg_proc where proname = 'movil_pedidos';
-- Esperado: funcion 1
