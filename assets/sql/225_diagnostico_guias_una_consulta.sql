-- ============================================================================
-- 225 · DIAGNÓSTICO en UNA sola consulta — guías vs CI (INC-0006)
-- ============================================================================
-- Fecha: 2026-12-24
-- Reemplaza al 223: ese traía 4 SELECT y el editor de Supabase solo devuelve el
-- resultado del ÚLTIMO, así que los tres primeros corrieron sin verse. Acá va
-- todo unido con una columna `bloque` que identifica cada parte.
--
-- NO MODIFICA NADA. Solo lectura.
-- ============================================================================

with guias_vivas as (
  select g.id as guia_id, g.numero_guia, g.fecha_guia, g.created_at,
         co.id as compra_id, co.cantidad as kg_ci, c.numero_carpeta, c.estado as estado_carpeta
    from public.guias_ingreso_compra g
    join public.compras co
      on co.id = g.compra_id and coalesce(co.comprobante_anulado, false) = false
    join public.carpetas_importacion c on c.id = co.carpeta_importacion_id
   where coalesce(g.estado, 'emitida') = 'emitida'
),
por_compra as (
  select gv.numero_carpeta, gv.compra_id, max(gv.kg_ci) as kg_ci,
         count(distinct gv.guia_id) as guias, count(d.id) as lineas,
         sum(d.cantidad) as kg_guias
    from guias_vivas gv
    left join public.detalle_guias_ingreso_compra d on d.guia_id = gv.guia_id
   group by gv.numero_carpeta, gv.compra_id
)

-- A · Carpetas donde las guías NO cuadran con el CI (esto es lo que vio Cristian)
select 'A · descuadre' as bloque,
       numero_carpeta as dato1,
       compra_id::text as dato2,
       to_char(kg_ci, 'FM999G999G990D00') as dato3,
       to_char(kg_guias, 'FM999G999G990D00') as dato4,
       'exceso ' || to_char(kg_guias - kg_ci, 'FM999G999G990D00')
         || ' · ' || round((kg_guias / nullif(kg_ci, 0))::numeric, 2)::text || ' veces'
         || ' · ' || guias || ' guía(s), ' || lineas || ' línea(s)' as dato5
  from por_compra
 where kg_guias > kg_ci * 1.01

union all

-- B · Las guías de esas compras, una por una. created_at con segundos: si dos
--     guías se crearon con segundos de diferencia, fue doble clic.
select 'B · guías', gv.numero_carpeta, gv.guia_id::text, gv.numero_guia,
       to_char(gv.created_at, 'DD/MM/YY HH24:MI:SS'),
       'líneas ' || count(d.id) || ' · kg ' || to_char(coalesce(sum(d.cantidad), 0), 'FM999G999G990D00')
  from guias_vivas gv
  left join public.detalle_guias_ingreso_compra d on d.guia_id = gv.guia_id
 where gv.compra_id in (select compra_id from por_compra where kg_guias > kg_ci * 1.01)
 group by gv.numero_carpeta, gv.guia_id, gv.numero_guia, gv.created_at

union all

-- C · Lotes que entraron más de una vez (un lote físico entra UNA vez)
select 'C · lote repetido', gv.numero_carpeta, d.lote_id::text,
       coalesce(l.numero_lote, '(sin lote)'),
       count(*)::text || ' veces',
       'kg por línea ' || to_char(min(d.cantidad), 'FM999G999G990D00')
         || ' · suma ' || to_char(sum(d.cantidad), 'FM999G999G990D00')
         || ' · guías ' || string_agg(distinct gv.guia_id::text, '/')
  from public.detalle_guias_ingreso_compra d
  join guias_vivas gv on gv.guia_id = d.guia_id
  left join public.lotes l on l.id = d.lote_id
 group by gv.numero_carpeta, d.lote_id, l.numero_lote
having count(*) > 1

union all

-- D · Guías vs KARDEX: decide si el stock quedó inflado o solo se ve mal
select 'D · guías vs kardex', gv.numero_carpeta, l.id::text, l.numero_lote,
       to_char(sum(d.cantidad), 'FM999G999G990D00'),
       'kardex ' || to_char((select coalesce(sum(k.cantidad_entrada), 0) from public.kardex k
                              where k.lote_id = l.id and k.tipo_movimiento = 'entrada'), 'FM999G999G990D00')
         || ' · lote ' || to_char(l.cantidad, 'FM999G999G990D00')
  from public.detalle_guias_ingreso_compra d
  join guias_vivas gv on gv.guia_id = d.guia_id
  join public.lotes l on l.id = d.lote_id
 group by gv.numero_carpeta, l.id, l.numero_lote, l.cantidad
having count(d.id) > 1

order by 1, 2, 3;
