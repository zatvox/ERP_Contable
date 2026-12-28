-- ============================================================================
-- 218_app_movil_editar_cotizacion.sql  (2026-12-21)
-- APP MÓVIL: editar una COTIZACIÓN ya creada (los PK no se editan desde la app).
--
--  movil_editar_cotizacion(p jsonb)
--    p = lo mismo que movil_crear_cotizacion + { id } (id del packing en estado 'cotizacion').
--    · Solo cotizaciones (estado 'cotizacion' y sin N° de PK). El vendedor solo edita las suyas.
--    · Conserva el mismo N° COT, fecha de emisión y creador; la empresa NO cambia.
--    · Reutiliza TODA la validación y el cálculo de movil_crear_cotizacion (cliente, IGV, stock, PV de lista):
--      crea una cotización temporal, traspasa sus datos/líneas a la original y borra la temporal.
-- Todo en una sola transacción: si algo falla, la cotización original queda intacta.
-- ============================================================================
begin;

create or replace function public.movil_editar_cotizacion(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare
  v_uid   bigint := public.fn_usuario_id();
  v_rol   text   := public.fn_rol_actual();
  v_id    bigint := nullif(p->>'id', '')::bigint;
  o       record;
  v_email text; v_mi bigint;
  v_new   jsonb; v_nid bigint;
begin
  if v_uid is null then raise exception 'Sesión no válida: vuelve a iniciar sesión'; end if;
  if coalesce(v_rol, '') not in ('admin', 'oficina', 'vendedor') then
    raise exception 'Tu rol (%) no puede editar cotizaciones', coalesce(v_rol, 'sin rol') using errcode = '42501';
  end if;

  select pk.id, pk.estado, pk.empresa_id, pk.vendedor_id, pk.created_by, pk.numero, pk.correlativo into o
    from public.packing pk where pk.id = v_id for update;
  if o.id is null then raise exception 'No se encontró la cotización'; end if;
  if o.estado <> 'cotizacion' or o.correlativo is not null then
    raise exception '% ya es un PK: solo se pueden editar cotizaciones (el PK se edita en el ERP web)', o.numero;
  end if;
  if not (o.empresa_id = any (public.mx_empresas_ids())) then
    raise exception 'No tienes acceso a esa empresa' using errcode = '42501';
  end if;

  -- El vendedor solo edita las suyas (misma regla de vínculo usuario ↔ contacto Vendedor que al crear)
  if v_rol = 'vendedor' then
    select email into v_email from public.users where id = v_uid;
    select c.id into v_mi from public.contacts c
     where lower(coalesce(c.email, '')) = lower(coalesce(v_email, '')) and coalesce(v_email, '') <> ''
       and 'vendedor' = any (c.tipo_contacto) order by c.id limit 1;
    if o.created_by is distinct from v_uid and o.vendedor_id is distinct from v_mi then
      raise exception 'Solo puedes editar tus propias cotizaciones' using errcode = '42501';
    end if;
  end if;

  -- Cotización temporal con las reglas de siempre (la empresa es la de la original)
  v_new := public.movil_crear_cotizacion(jsonb_set(p, '{empresa_id}', to_jsonb(o.empresa_id)));
  v_nid := (v_new->>'id')::bigint;

  -- Traspaso: cabecera nueva → original (se conserva N° COT, emisión y creador)
  update public.packing d set
         contact_id = n.contact_id, moneda = n.moneda, tipo_cambio = n.tipo_cambio, termino_pago_id = n.termino_pago_id,
         vendedor_id = n.vendedor_id, fecha_validez = n.fecha_validez, orden_compra_cliente = n.orden_compra_cliente,
         observaciones = n.observaciones, subtotal = n.subtotal, igv = n.igv, total = n.total,
         termino_despacho = n.termino_despacho, despacho_usa_dir_cliente = n.despacho_usa_dir_cliente,
         despacho_direccion = n.despacho_direccion, despacho_distrito = n.despacho_distrito, despacho_maps_url = n.despacho_maps_url,
         bajo_pv_lista = n.bajo_pv_lista, updated_at = now()
    from public.packing n where d.id = v_id and n.id = v_nid;

  delete from public.detalle_packing where packing_id = v_id;
  update public.detalle_packing set packing_id = v_id where packing_id = v_nid;
  delete from public.packing where id = v_nid;

  return v_new || jsonb_build_object('id', v_id, 'numero', o.numero);
end $$;

revoke all on function public.movil_editar_cotizacion(jsonb) from public, anon;
grant execute on function public.movil_editar_cotizacion(jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;

select count(*) as funciones_ok from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'movil_editar_cotizacion';
