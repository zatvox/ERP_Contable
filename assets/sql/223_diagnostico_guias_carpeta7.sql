-- ============================================================================
-- 223 · DIAGNÓSTICO (solo lectura) — guías que exceden la cantidad del CI
-- ============================================================================
-- Fecha: 2026-12-23 · Incidencia INC-0006
--
-- Cristian: las guías de la carpeta 7 suman 105,586 kg y el CI dice 21,114
-- (exceden en 84,454). 105,568 / 21,114 ≈ 5.
--
-- El cálculo (guia-carpeta-modal.js:139) suma detalle_guias_ingreso_compra.cantidad
-- de todas las guías «emitida» de la compra, sin joins que multipliquen filas.
-- Así que o hay ~5 guías con el mismo contenido, o las líneas están repetidas
-- dentro de una guía. Esto lo distingue, y de paso busca el mismo exceso en
-- TODAS las carpetas: el doble clic que lo causa no distingue carpetas.
--
-- Columnas verificadas contra el esquema (01, 17, 34, 92, 110):
--   compras.comprobante_anulado (NO `anulado`) · guias_ingreso_compra.estado
--   ('emitida'|'anulada', SQL 34) · detalle_guias_ingreso_compra.cantidad
--
-- NO MODIFICA NADA. Solo SELECT.
-- ============================================================================

-- 1) Panorama: toda carpeta cuyas guías no cuadran con su CI.
--    `veces` ≈ 5 significa que lo mismo se registró 5 veces.
select
  c.numero_carpeta,
  c.estado                                  as estado_carpeta,
  co.id                                     as compra_id,
  concat_ws('-', co.serie, co.numero)       as comprobante,
  co.cantidad                               as kg_ci,
  sum(d.cantidad)                           as kg_guias,
  sum(d.cantidad) - co.cantidad             as exceso,
  round((sum(d.cantidad) / nullif(co.cantidad,0))::numeric, 2) as veces,
  count(distinct g.id)                      as guias,
  count(d.id)                               as lineas
from public.carpetas_importacion c
join public.compras co
  on co.carpeta_importacion_id = c.id
 and coalesce(co.comprobante_anulado,false) = false
join public.guias_ingreso_compra g
  on g.compra_id = co.id
 and coalesce(g.estado,'emitida') = 'emitida'
join public.detalle_guias_ingreso_compra d
  on d.guia_id = g.id
group by c.numero_carpeta, c.estado, co.id, co.serie, co.numero, co.cantidad
having sum(d.cantidad) > co.cantidad * 1.01
order by veces desc nulls last;

-- 2) Las guías, una por una, de las compras que salieron en el paso 1.
--    Si aparecen ~5 guías con el MISMO número y el mismo total → se guardó
--    varias veces (doble clic). Mira created_at: segundos de diferencia lo confirma.
select
  c.numero_carpeta, g.compra_id, g.id as guia_id, g.numero_guia, g.fecha_guia,
  g.estado, g.carpeta_importacion_id, g.created_at,
  count(d.id) as lineas, sum(d.cantidad) as kg
from public.guias_ingreso_compra g
join public.compras co on co.id = g.compra_id
join public.carpetas_importacion c on c.id = co.carpeta_importacion_id
left join public.detalle_guias_ingreso_compra d on d.guia_id = g.id
where g.compra_id in (
  select co2.id
    from public.compras co2
    join public.guias_ingreso_compra g2
      on g2.compra_id = co2.id and coalesce(g2.estado,'emitida') = 'emitida'
    join public.detalle_guias_ingreso_compra d2 on d2.guia_id = g2.id
   where coalesce(co2.comprobante_anulado,false) = false
   group by co2.id, co2.cantidad
  having sum(d2.cantidad) > co2.cantidad * 1.01)
group by c.numero_carpeta, g.compra_id, g.id, g.numero_guia, g.fecha_guia,
         g.estado, g.carpeta_importacion_id, g.created_at
order by c.numero_carpeta, g.compra_id, g.id;

-- 3) ¿El mismo lote ingresado varias veces?
--    Un lote físico entra UNA vez. Si sale con veces = 5, hay 4 ingresos de más.
select
  c.numero_carpeta, d.lote_id, l.numero_lote,
  count(*)                                   as veces,
  min(d.cantidad)                            as kg_por_linea,
  sum(d.cantidad)                            as kg_sumado,
  string_agg(distinct g.id::text, ', ')      as en_guias
from public.detalle_guias_ingreso_compra d
join public.guias_ingreso_compra g
  on g.id = d.guia_id and coalesce(g.estado,'emitida') = 'emitida'
join public.compras co
  on co.id = g.compra_id and coalesce(co.comprobante_anulado,false) = false
join public.carpetas_importacion c on c.id = co.carpeta_importacion_id
left join public.lotes l on l.id = d.lote_id
group by c.numero_carpeta, d.lote_id, l.numero_lote
having count(*) > 1
order by veces desc, c.numero_carpeta, l.numero_lote;

-- 4) ¿Y el kardex? Si la guía duplicada también duplicó movimientos, el stock
--    está inflado. Esto compara lo que dice la guía contra lo que entró al kardex.
select
  c.numero_carpeta, l.numero_lote,
  sum(d.cantidad)                                   as kg_en_guias,
  (select coalesce(sum(k.cantidad_entrada),0)
     from public.kardex k
    where k.lote_id = l.id and k.tipo_movimiento = 'entrada') as kg_en_kardex,
  l.cantidad                                        as kg_en_lote
from public.detalle_guias_ingreso_compra d
join public.guias_ingreso_compra g
  on g.id = d.guia_id and coalesce(g.estado,'emitida') = 'emitida'
join public.compras co
  on co.id = g.compra_id and coalesce(co.comprobante_anulado,false) = false
join public.carpetas_importacion c on c.id = co.carpeta_importacion_id
join public.lotes l on l.id = d.lote_id
group by c.numero_carpeta, l.id, l.numero_lote, l.cantidad
having count(d.id) > 1
order by c.numero_carpeta, l.numero_lote;
