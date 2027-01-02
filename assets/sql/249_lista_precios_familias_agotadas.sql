-- ============================================================================
-- 249 · Lista de precios: incluir las familias AGOTADAS
-- ----------------------------------------------------------------------------
-- POR QUÉ
--   `movil_lista_base` arranca de `crm_precios_sugeridos`, que solo devuelve
--   LOTES CON STOCK. Una familia cuyos lotes se agotaron desaparece de la
--   lista, y entonces no se le puede poner el aviso «STOCK LIMITADO»: el
--   10/1 Spun Crudo y el 30/1 Spun Black no salían en la publicidad.
--
--   Comercialmente eso está al revés: justo lo que se acabó es lo que conviene
--   anunciar como limitado para que el cliente reserve, no ocultarlo.
--
-- QUÉ CAMBIA
--   Se agrega un segundo bloque (`fam_sin`) con las familias activas cuyos
--   lotes NO tienen stock. Llegan con `stock_kg = 0` y `lotes = 0`; la app las
--   marca sola como «STOCK LIMITADO» (`limitado` se deriva de stock_kg <= 0) y
--   el usuario puede forzarlo o quitarlo con el switch.
--
--   El precio de una familia agotada sale del último `precio_lista` que se le
--   aplicó a sus lotes; si nunca tuvo, llega NULL y se escribe a mano.
--   No hay costo ni margen, así que el semáforo queda 'sin_costo'.
--
-- NO CAMBIA
--   `movil_lista_guardar` ni `movil_lista_aplicar`: «Aplicar» sigue escribiendo
--   precio solo en lotes CON stock, así que una familia agotada no mueve nada
--   del ERP — es únicamente un renglón de la publicidad.
-- ============================================================================

create or replace function public.movil_lista_base(p_empresa int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_moneda text := 'USD'; v_inc boolean := true; v_igv numeric := 18; v_res jsonb; v_sin jsonb;
begin
  if not public.fn_crm_gestor() then raise exception 'Solo administración puede armar la lista de precios.' using errcode = '42501'; end if;
  if p_empresa is null or not (p_empresa = any (public.mx_empresas_ids()::int[])) then raise exception 'Empresa no válida'; end if;

  select coalesce(c.moneda_precio::text, 'USD'), coalesce(c.igv_incluido, true) into v_moneda, v_inc
    from public.crm_config c where c.empresa_id = p_empresa;
  select coalesce(igv_porcentaje, 18) into v_igv from public.empresa_config where id = p_empresa;

  with ps as (select * from public.crm_precios_sugeridos(p_empresa, true)),
  fl as (
    select f.id as fam_id, f.nombre::text as fam_nombre, f.linea::text as linea, f.titulo::text as titulo, f.orden_lista,
           ps.categoria_id, ps.categoria, ps.stock_kg, ps.costo_total, ps.precio_actual, ps.margen_objetivo_pct, ps.margen_minimo_pct, ps.lote_id
      from ps
      join public.lotes l on l.id = ps.lote_id
      join public.familia_lotes x on x.item_id = l.item_id and x.numero_lote = l.numero_lote
      join public.familias f on f.id = x.familia_id and coalesce(f.activo, true)
  ),
  fam as (
    select fam_id, max(fam_nombre) as nombre, max(linea) as linea, max(titulo) as titulo, max(orden_lista) as orden_lista,
           (array_agg(categoria_id order by stock_kg desc nulls last))[1] as categoria_id,
           (array_agg(categoria order by stock_kg desc nulls last))[1] as categoria,
           sum(stock_kg) as stock_kg, count(*) as lotes,
           (array_agg(precio_actual order by stock_kg desc nulls last) filter (where precio_actual > 0))[1] as precio,
           sum(costo_total * stock_kg) filter (where costo_total is not null) / nullif(sum(stock_kg) filter (where costo_total is not null), 0) as costo,
           max(margen_objetivo_pct) as objetivo, max(margen_minimo_pct) as minimo
      from fl group by fam_id
  ),
  -- ── NUEVO: familias activas sin NINGÚN lote con stock ─────────────────────
  -- La categoría y el precio salen de sus propios lotes, aunque estén en cero.
  fam_sin as (
    select f.id as fam_id,
           max(f.nombre)::text as nombre, max(f.linea)::text as linea, max(f.titulo)::text as titulo,
           max(f.orden_lista) as orden_lista,
           (array_agg(i.categoria_id order by l.id desc) filter (where i.categoria_id is not null))[1] as categoria_id,
           (array_agg(cat.nombre order by l.id desc) filter (where cat.nombre is not null))[1]::text as categoria,
           0::numeric as stock_kg, 0::bigint as lotes,
           -- último precio de lista que se le aplicó a algún lote de la familia
           (array_agg(l.precio_lista order by l.precio_lista_at desc nulls last)
              filter (where l.precio_lista is not null and l.precio_lista > 0))[1] as precio,
           null::numeric as costo, null::numeric as objetivo, null::numeric as minimo
      from public.familias f
      join public.familia_lotes x on x.familia_id = f.id
      join public.lotes l on l.item_id = x.item_id and l.numero_lote = x.numero_lote
      left join public.items i on i.id = l.item_id
      left join public.categorias cat on cat.id = i.categoria_id
     where coalesce(f.activo, true)
       and f.id not in (select fam_id from fam)      -- las que ya entraron con stock
     group by f.id
  ),
  fm as (
    select fam.*, public.fn_crm_margen_calc(fam.precio, fam.costo, v_igv, v_inc) as margen from fam
    union all
    select fam_sin.*, null::numeric as margen from fam_sin
  )
  select coalesce(jsonb_agg(c order by c->>'nombre'), '[]'::jsonb) into v_res from (
    select jsonb_build_object('id', categoria_id, 'nombre', categoria, 'familias', jsonb_agg(
             jsonb_build_object('familia_id', fam_id, 'nombre', nombre, 'linea', linea, 'titulo', titulo, 'orden', orden_lista,
               'stock_kg', round(stock_kg, 2), 'lotes', lotes, 'precio', precio, 'costo', round(costo, 4), 'margen', margen,
               'semaforo', public.fn_crm_semaforo(margen, objetivo, minimo), 'objetivo', objetivo, 'minimo', minimo)
             order by coalesce(orden_lista, 9999), nombre)) as c
      from fm
     where categoria_id is not null          -- una familia sin categoría no se puede ubicar en la lista
     group by categoria_id, categoria
  ) q;

  -- lotes con stock que no están en ninguna familia (aviso en la app)
  select jsonb_build_object('lotes', count(*), 'stock_kg', round(coalesce(sum(p.stock_kg), 0), 2)) into v_sin
    from public.crm_precios_sugeridos(p_empresa, true) p
    join public.lotes l on l.id = p.lote_id
   where not exists (select 1 from public.familia_lotes x where x.item_id = l.item_id and x.numero_lote = l.numero_lote);

  return jsonb_build_object('moneda', v_moneda, 'igv_incluido', v_inc, 'igv', v_igv, 'categorias', v_res, 'sin_familia', v_sin);
end $$;

-- ── Verificación ───────────────────────────────────────────────────────────
-- Familias que ahora entran con stock 0 (antes no salían):
--   select c->>'nombre' as categoria, f->>'titulo' as titulo, f->>'stock_kg' as kg
--     from jsonb_array_elements(public.movil_lista_base(1)->'categorias') c,
--          jsonb_array_elements(c->'familias') f
--    where (f->>'stock_kg')::numeric = 0
--    order by 1, 2;
