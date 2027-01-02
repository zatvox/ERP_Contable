-- ============================================================================
-- 250 · La familia se decide en la COMPRA; el lote se engancha en la GUÍA
-- ----------------------------------------------------------------------------
-- PROBLEMA
--   Hoy la familia se arma hacia atrás: hay que esperar a que el lote exista y
--   después meterlo a mano en el modal de Familias. Cada contenedor nuevo
--   obliga a editar la familia, y mientras tanto ese lote no tiene precio de
--   lista, así que la publicidad y el catálogo quedan incompletos.
--
-- LÓGICA NUEVA (decisiones de Luis, 01/01/2027)
--   1. En el detalle de la compra, cada línea puede apuntar a una familia.
--      Es OPCIONAL (hay compras que no son mercadería), pero la UI avisa si
--      una línea de mercadería queda sin familia.
--   2. Al registrar la guía de ingreso se escribe el N° de lote. Ahí el lote
--      se vincula solo a la familia que traía la compra.
--   3. El lote HEREDA el precio de lista vigente de la familia — el precio de
--      VENTA de la publicidad (`lotes.precio_lista`), no el costo de compra.
--      Sin esto habría que volver a pulsar «Aplicar» en cada ingreso, que es
--      justo lo que se quiere evitar.
--   4. Si el lote ya pertenece a OTRA familia, NO se mueve: se avisa y se
--      respeta la actual. Un lote = una familia (UNIQUE de familia_lotes), y
--      reasignar en silencio sacaría un lote de una lista ya publicada.
-- ============================================================================

-- ── 1 · La línea de compra recuerda a qué familia va ───────────────────────
alter table public.detalle_compras
  add column if not exists familia_id bigint references public.familias(id) on delete set null;

comment on column public.detalle_compras.familia_id is
  'Familia comercial a la que se enviarán los lotes que nazcan de esta línea al registrar la guía de ingreso (SQL 250).';

create index if not exists idx_detalle_compras_familia on public.detalle_compras(familia_id);

-- ── 2 · Precio de lista vigente de una familia ─────────────────────────────
-- Se toma del lote más recientemente tarifado, que es el que refleja la última
-- vez que se pulsó «Aplicar» en la publicidad.
create or replace function public.fn_familia_precio_lista(p_familia bigint)
returns table (precio numeric, moneda varchar)
language sql stable security definer set search_path = public as $$
  select l.precio_lista, l.precio_lista_moneda
    from public.familia_lotes x
    join public.lotes l on l.item_id = x.item_id and l.numero_lote = x.numero_lote
   where x.familia_id = p_familia
     and l.precio_lista is not null and l.precio_lista > 0
   order by l.precio_lista_at desc nulls last, l.id desc
   limit 1;
$$;

-- ── 3 · Vincular un lote a una familia, heredando el precio ────────────────
-- Devuelve jsonb: { ok, accion, familia_id, familia, precio, moneda, aviso }
--   accion: 'vinculado' | 'ya_estaba' | 'otra_familia' | 'sin_familia'
create or replace function public.fn_familia_vincular_lote(
  p_familia bigint, p_item_id bigint, p_numero_lote text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actual   bigint;
  v_nom      text;
  v_nom_act  text;
  v_precio   numeric;
  v_moneda   varchar;
  v_lote     bigint;
begin
  if p_familia is null or p_item_id is null or coalesce(trim(p_numero_lote), '') = '' then
    return jsonb_build_object('ok', false, 'accion', 'sin_familia');
  end if;

  select nombre into v_nom from public.familias where id = p_familia and coalesce(activo, true);
  if v_nom is null then
    return jsonb_build_object('ok', false, 'accion', 'sin_familia', 'aviso', 'La familia no existe o está inactiva.');
  end if;

  -- ¿El lote ya tiene dueño?
  select familia_id into v_actual
    from public.familia_lotes
   where item_id = p_item_id and numero_lote = trim(p_numero_lote);

  if v_actual is not null and v_actual <> p_familia then
    select nombre into v_nom_act from public.familias where id = v_actual;
    return jsonb_build_object('ok', false, 'accion', 'otra_familia',
      'familia_id', v_actual, 'familia', v_nom_act,
      'aviso', format('El lote %s ya pertenece a «%s». Se respeta esa familia; cámbialo desde Inventario → Familias si corresponde.',
                      trim(p_numero_lote), v_nom_act));
  end if;

  if v_actual = p_familia then
    return jsonb_build_object('ok', true, 'accion', 'ya_estaba', 'familia_id', p_familia, 'familia', v_nom);
  end if;

  insert into public.familia_lotes (familia_id, item_id, numero_lote)
  values (p_familia, p_item_id, trim(p_numero_lote))
  on conflict (item_id, numero_lote) do nothing;

  -- Hereda el precio de VENTA de la familia (publicidad / catálogo).
  select precio, moneda into v_precio, v_moneda from public.fn_familia_precio_lista(p_familia);
  if v_precio is not null then
    update public.lotes
       set precio_lista = v_precio, precio_lista_moneda = v_moneda, precio_lista_at = now()
     where item_id = p_item_id and numero_lote = trim(p_numero_lote)
       and (precio_lista is null or precio_lista <= 0)   -- nunca pisa un precio puesto a mano
    returning id into v_lote;
  end if;

  return jsonb_build_object('ok', true, 'accion', 'vinculado', 'familia_id', p_familia, 'familia', v_nom,
                            'precio', v_precio, 'moneda', v_moneda);
end $$;

grant execute on function public.fn_familia_vincular_lote(bigint, bigint, text) to authenticated;
grant execute on function public.fn_familia_precio_lista(bigint) to authenticated;

-- ── 4 · Qué familia propone una línea de compra (para el aviso de la guía) ─
-- Devuelve, por item de una compra, la familia elegida en el detalle.
create or replace function public.fn_compra_familias(p_compra bigint)
returns table (item_id bigint, familia_id bigint, familia text)
language sql stable security definer set search_path = public as $$
  select d.item_id, d.familia_id, f.nombre::text
    from public.detalle_compras d
    join public.familias f on f.id = d.familia_id
   where d.compra_id = p_compra and d.familia_id is not null;
$$;

grant execute on function public.fn_compra_familias(bigint) to authenticated;

-- ── Verificación ───────────────────────────────────────────────────────────
--   select * from public.fn_familia_precio_lista(<familia>);
--   select public.fn_familia_vincular_lote(<familia>, <item>, 'LOTE-X');
--   select * from public.fn_compra_familias(<compra>);
