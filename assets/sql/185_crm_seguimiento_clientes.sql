-- 185_crm_seguimiento_clientes.sql  (2026-11-28) — CRM → 👥 Clientes: a quién llamar
-- Por cliente, a partir de sus comprobantes (facturas/boletas, sin anuladas; usa movil_ventas_base del SQL 181):
--   compras, primera y última compra, días sin comprar, cada cuántos días compra (frecuencia),
--   próxima compra estimada, total de los últimos 12 meses (S/), ticket promedio y ESTADO:
--     nuevo       → 1 sola compra hace ≤ 90 días
--     al_dia      → no ha pasado su frecuencia (+20%)
--     por_llamar  → ya pasó su frecuencia habitual (+20%)
--     dormido     → más del doble de su frecuencia y al menos 60 días sin comprar
--     perdido     → 1 sola compra hace más de 90 días
-- Montos en S/ (los comprobantes en US$ se convierten con su propio T.C.).
-- SECURITY INVOKER: respeta RLS (tenant / empresas del usuario).

begin;

create or replace function public.crm_seguimiento_clientes(p_empresa int default null)
returns table (contact_id bigint, cliente text, documento text, telefono text, vendedor_id bigint, vendedor text,
               compras int, primera date, ultima date, dias_sin_comprar int, frecuencia_dias numeric,
               proxima_estimada date, total_pen_12m numeric, ticket_prom_pen numeric, estado text)
language sql stable security invoker set search_path = public as $$
  with hoy as (select (now() at time zone 'America/Lima')::date as d),
  v as (   -- un día de compra por cliente (varias facturas el mismo día = 1 compra)
    select b.contact_id, b.fecha, sum(b.pen) as pen, max(b.vendedor_id) as vend
      from public.movil_ventas_base(p_empresa) b
     where b.tipo in ('01', '03')
     group by 1, 2
  ),
  g as (
    select v.contact_id, count(*) as n, min(v.fecha) as primera, max(v.fecha) as ultima,
           sum(v.pen) filter (where v.fecha >= (select d from hoy) - 365) as t12,
           avg(v.pen) as ticket,
           case when count(*) > 1 then (max(v.fecha) - min(v.fecha))::numeric / (count(*) - 1) end as frec,
           (array_agg(v.vend order by v.fecha desc) filter (where v.vend is not null))[1] as vend
      from v group by 1
  )
  select g.contact_id, c.nombre::text, c.nro_documento::text, c.telefono::text, g.vend, vd.nombre::text,
         g.n::int, g.primera, g.ultima, ((select d from hoy) - g.ultima)::int,
         round(g.frec, 1), case when g.frec is not null then g.ultima + round(g.frec)::int end,
         round(coalesce(g.t12, 0), 2), round(g.ticket, 2),
         case
           when g.n = 1 then case when (select d from hoy) - g.ultima > 90 then 'perdido' else 'nuevo' end
           when (select d from hoy) - g.ultima > greatest(g.frec * 2, 60) then 'dormido'
           when (select d from hoy) - g.ultima > g.frec * 1.2 then 'por_llamar'
           else 'al_dia'
         end
    from g
    join public.contacts c on c.id = g.contact_id
    left join public.contacts vd on vd.id = g.vend
$$;

grant execute on function public.crm_seguimiento_clientes(int) to authenticated;
notify pgrst, 'reload schema';
commit;

-- Verificación (el editor SQL ve todas las empresas): cuántos clientes hay en cada estado
select estado, count(*) as clientes, round(sum(total_pen_12m)) as total_12m_pen
  from public.crm_seguimiento_clientes(null) group by 1 order by 2 desc;
