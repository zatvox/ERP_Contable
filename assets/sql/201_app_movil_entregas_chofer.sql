-- ============================================================================
-- 201_app_movil_entregas_chofer.sql  (2026-12-04)
-- APP · ENTREGAS (chofer) y CRM móvil.
--
--  • movil_entregas(p_empresa, p_dias): los pedidos "Lo llevamos" con la ubicación EXACTA que puso el
--      vendedor en la cotización (link de Maps / dirección / distrito; si el PK no tiene, la del cliente),
--      teléfono del cliente, kg y unidades, factura y guía. Etapas:
--        preparando   → PK confirmado, aún sin factura
--        por_despachar→ facturado, sin guía o guía parcial (o guía emitida sin salir)
--        en_ruta      → la guía ya salió (hora_salida) y falta la llegada
--        entregado    → llegó en los últimos p_dias días
--  • movil_entrega_marcar(p_guia, 'salida'|'llegada'): lo mismo que los botones "Despachar" y
--      "Confirmar llegada" de Ventas → Guías (shared/despacho-viaje.js). Alimenta el mapa de entregas del CRM.
--
--  Quién: cualquier usuario de la app con acceso a la empresa (el chofer usa el rol "almacen").
--  Solo crea funciones; no escribe datos. Idempotente.
-- ============================================================================
begin;

create or replace function public.movil_entregas(p_empresa int default null, p_dias int default 2) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_emps int[] := public.mx_empresas_ids(); v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if public.fn_usuario_id() is null then raise exception 'Sesión no válida' using errcode = '42501'; end if;
  with base as (
    select p.id, p.empresa_id, coalesce(p.cot_numero, p.numero) as numero, p.numero as pk, p.fecha_emision, p.observaciones,
           ct.nombre as cliente, ct.telefono,
           coalesce(nullif(btrim(p.despacho_direccion), ''), nullif(btrim(ct.direccion), '')) as direccion,
           coalesce(nullif(btrim(p.despacho_distrito), ''), nullif(btrim(ct.distrito), '')) as distrito,
           nullif(btrim(p.despacho_maps_url), '') as maps_url,
           (nullif(btrim(p.despacho_maps_url), '') is null and nullif(btrim(p.despacho_direccion), '') is null) as ubicacion_del_cliente,
           d.estado_despacho, d.ultima_factura, d.fecha_ultima_factura, d.facturado_kg, d.despachado_kg,
           g.id as guia_id, g.numero_guia, g.fecha_guia, g.hora_salida, g.hora_llegada,
           coalesce(g.punto_llegada_lat, p.despacho_lat) as lat, coalesce(g.punto_llegada_lng, p.despacho_lng) as lng,
           (select round(sum(dp.cantidad), 2) from public.detalle_packing dp where dp.packing_id = p.id) as kg,
           (select round(sum(coalesce(dp.cantidad_unidades, 0)), 2) from public.detalle_packing dp where dp.packing_id = p.id) as unidades,
           ec.codigo as empresa, ec.color as empresa_color
      from public.packing p
      join public.v_packing_despacho d on d.packing_id = p.id
      left join public.contacts ct on ct.id = p.contact_id
      left join public.empresa_config ec on ec.id = p.empresa_id
      left join lateral (
        select gd.id, gd.numero_guia, gd.fecha_guia, gd.hora_salida, gd.hora_llegada, gd.punto_llegada_lat, gd.punto_llegada_lng
          from public.guias_despacho_venta gd join public.ventas v on v.id = gd.venta_id
         where v.packing_id = p.id and coalesce(gd.estado, 'emitida') <> 'anulada'
         order by gd.fecha_guia desc, gd.id desc limit 1) g on true
     where p.empresa_id = any (v_emps) and (p_empresa is null or p.empresa_id = p_empresa)
       and p.termino_despacho = 'despacho' and p.estado not in ('anulado', 'cotizacion') and coalesce(p.tipo, 'venta') = 'venta'
  ), et as (
    select b.*,
           case when b.hora_llegada is not null then 'entregado'
                when b.hora_salida is not null then 'en_ruta'
                when b.estado_despacho = 'sin_factura' then 'preparando'
                else 'por_despachar' end as etapa
      from base b
  )
  select coalesce(jsonb_agg(to_jsonb(et)
                            order by case et.etapa when 'en_ruta' then 0 when 'por_despachar' then 1 when 'preparando' then 2 else 3 end,
                                     coalesce(et.fecha_ultima_factura, et.fecha_emision), et.id), '[]'::jsonb)
    into r
    from et
   where case et.etapa
           when 'entregado' then (et.hora_llegada at time zone 'America/Lima')::date >= v_hoy - greatest(coalesce(p_dias, 2), 0)
           -- guía ya completa que nunca se marcó: solo las recientes (las antiguas se entregaron sin marcar)
           when 'por_despachar' then et.estado_despacho <> 'con_guia' or et.fecha_guia >= v_hoy - 3
           when 'preparando' then et.fecha_emision >= v_hoy - 60
           else true end;
  return r;
end $$;

create or replace function public.movil_entrega_marcar(p_guia bigint, p_accion text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare v_emp int; v_sal timestamptz; v_lle timestamptz;
begin
  if public.fn_usuario_id() is null then raise exception 'Sesión no válida' using errcode = '42501'; end if;
  select v.empresa_id, g.hora_salida, g.hora_llegada into v_emp, v_sal, v_lle
    from public.guias_despacho_venta g join public.ventas v on v.id = g.venta_id
   where g.id = p_guia and coalesce(g.estado, 'emitida') <> 'anulada';
  if v_emp is null then raise exception 'Guía no encontrada o anulada'; end if;
  if not (v_emp = any (public.mx_empresas_ids())) then raise exception 'No tienes acceso a esa empresa' using errcode = '42501'; end if;
  if p_accion = 'salida' then
    if v_sal is not null then raise exception 'Esa guía ya salió a las %', to_char(v_sal at time zone 'America/Lima', 'HH24:MI'); end if;
    update public.guias_despacho_venta set hora_salida = now() where id = p_guia;
  elsif p_accion = 'llegada' then
    if v_lle is not null then raise exception 'Esa entrega ya se marcó a las %', to_char(v_lle at time zone 'America/Lima', 'HH24:MI'); end if;
    update public.guias_despacho_venta set hora_llegada = now(), hora_salida = coalesce(hora_salida, now()) where id = p_guia;
  else
    raise exception 'Acción no válida';
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.movil_entregas(int, int) from public, anon;
revoke execute on function public.movil_entrega_marcar(bigint, text) from public, anon;
grant execute on function public.movil_entregas(int, int) to authenticated;
grant execute on function public.movil_entrega_marcar(bigint, text) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Verificación: funciones creadas y cuántas entregas ve hoy el editor (todas las empresas)
select 'funciones' as que, count(*)::text as valor from pg_proc where proname in ('movil_entregas', 'movil_entrega_marcar');
-- Esperado: funciones 2
