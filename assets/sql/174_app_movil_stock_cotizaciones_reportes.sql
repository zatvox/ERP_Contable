-- 174_app_movil_stock_cotizaciones_reportes.sql  (2026-11-25) — funciones para la app móvil (Genko Mobile)
-- Requiere 115 (cotizaciones en packing), 131/133/136 (roles CRM, PV lista), 165–168 (tenants).
-- Todas son SECURITY INVOKER: corren con los permisos y el RLS del usuario (tenant + empresas permitidas).
-- No cambia tablas ni datos existentes: solo crea funciones. Una transacción.
--
--  · movil_contexto()                 → quién soy, mis empresas, vendedor vinculado, términos, T.C., permisos
--  · movil_stock(p_empresa)           → stock por LOTE y EMPRESA (desde kardex) + costos, peso/caja, marca, comprometido
--  · movil_crear_cotizacion(p jsonb)  → crea COT-000N en packing (misma lógica que la web: calcLineaIGV, COT por empresa)
--      Regla anti-error JHIRO/BENJI: el lote debe ser de la empresa de la cotización (bloquea); si el producto no tiene
--      stock en esa empresa pero sí en otra, bloquea con HINT 'otra_empresa' salvo que la app mande forzar_sin_stock=true.
--  · movil_reporte(desde, hasta, empresa) → KPIs de gerencia (solo rol admin / superadmin)

begin;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) Contexto de la sesión
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_contexto() returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare u record; v_vend record; v_tc numeric; v_tc_fecha date; v_ten record;
begin
  select id, nombre, email, role, coalesce(es_superadmin, false) as es_superadmin, tenant_id, empresa_id_default
    into u from public.users where auth_id = auth.uid() and coalesce(active, true) limit 1;
  if u.id is null then raise exception 'Tu cuenta no está activa en ningún tenant'; end if;

  select c.id, c.nombre into v_vend from public.contacts c
   where lower(coalesce(c.email, '')) = lower(coalesce(u.email, '')) and coalesce(u.email, '') <> ''
     and 'vendedor' = any (c.tipo_contacto)
   order by c.id limit 1;

  select t.venta, t.fecha into v_tc, v_tc_fecha from public.tipos_cambio t
   where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1;

  select id, codigo, nombre into v_ten from public.tenants where id = u.tenant_id;

  return jsonb_build_object(
    'usuario', jsonb_build_object('id', u.id, 'nombre', u.nombre, 'email', u.email, 'rol', coalesce(u.role, 'user'),
                                  'es_superadmin', u.es_superadmin, 'empresa_default', u.empresa_id_default),
    'tenant', jsonb_build_object('id', v_ten.id, 'codigo', v_ten.codigo, 'nombre', v_ten.nombre),
    'vendedor', case when v_vend.id is null then null else jsonb_build_object('id', v_vend.id, 'nombre', v_vend.nombre) end,
    'empresas', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'codigo', e.codigo, 'razon_social', e.razon_social,
                                   'nombre_comercial', e.nombre_comercial, 'color', e.color, 'igv', coalesce(e.igv_porcentaje, 18))
                                   order by e.orden nulls last, e.id)
                            from public.empresa_config e
                           where e.id = any (public.mx_empresas_ids()) and coalesce(e.activo, true)), '[]'::jsonb),
    'vendedores', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre) order by c.nombre)
                              from public.contacts c where 'vendedor' = any (c.tipo_contacto) and coalesce(c.activo, true)), '[]'::jsonb),
    'terminos', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'nombre', t.nombre, 'tipo', t.tipo) order by t.orden nulls last, t.id)
                            from public.terminos_pago t
                           where coalesce(t.activo, true) and coalesce(t.aplica_a, 'ambos') in ('venta', 'ambos')), '[]'::jsonb),
    'tc', jsonb_build_object('venta', v_tc, 'fecha', v_tc_fecha),
    'hoy', (now() at time zone 'America/Lima')::date,
    'permisos', jsonb_build_object(
       'cotizar',  coalesce(u.role, '') in ('admin', 'oficina', 'vendedor'),
       'ver_todas_cot', coalesce(u.role, '') in ('admin', 'oficina'),
       'reportes', coalesce(u.role, '') = 'admin' or u.es_superadmin,
       'ver_costos', coalesce(u.role, '') in ('admin', 'oficina', 'vendedor'))
  );
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) Stock por lote y empresa (fuente de verdad = stock_ubicaciones ← kardex)
--    comprometido_item = lo pendiente de facturar en PK abiertos (borrador/enviado/parcial)
--    de ese producto en esa empresa (informativo; las cotizaciones no comprometen).
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_stock(p_empresa int default null)
returns table (lote_id bigint, empresa_id int, empresa text, item_id bigint, sku text, producto text, categoria text, marca text,
               numero_lote text, partida text, stock numeric, unidades numeric, peso_por_unidad numeric, unidad text,
               peso_variable boolean, costo_comercial_usd numeric, costo_unitario numeric, costo_moneda text,
               precio_lista numeric, precio_lista_moneda text, fecha_ingreso date, dias_stock int, ubicaciones text,
               comprometido_item numeric)
language sql stable security invoker set search_path = public as $$
  with su as (
    select s.lote_id, sum(s.cantidad) as cant, sum(coalesce(s.cantidad_unidades, 0)) as und,
           string_agg(distinct coalesce(a.nombre, '') || ' · ' || coalesce(u.codigo, u.nombre, ''), ', ') as ubic
      from public.stock_ubicaciones s
      join public.ubicaciones u on u.id = s.ubicacion_id
      join public.almacenes  a on a.id = u.almacen_id
     where p_empresa is null or s.empresa_id = p_empresa
     group by s.lote_id
    having sum(s.cantidad) > 0.0001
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
         upper(coalesce(l.unidad_medida, i.unidad_medida, 'KG'))::text, coalesce(l.es_peso_variable, false),
         l.costo_comercial, l.costo_unitario, coalesce(l.moneda, 'PEN')::text, l.precio_lista, l.precio_lista_moneda::text,
         l.fecha_ingreso::date, ((now() at time zone 'America/Lima')::date - l.fecha_ingreso::date)::int, su.ubic,
         coalesce(cp.pend, 0)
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

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) Crear cotización (COT-000N por empresa, estado 'cotizacion', sin N° PK)
--    p = { empresa_id, contact_id, vendedor_id?, moneda, tipo_cambio?, termino_pago_id?, fecha_validez?,
--          orden_compra_cliente?, observaciones?, termino_despacho? ('recoge_cliente'|'despacho'),
--          despacho_direccion?, despacho_distrito?, despacho_maps_url?, forzar_sin_stock?,
--          lineas: [{ item_id, lote_id?, cantidad, unidad_medida?, cantidad_unidades?, precio, tipo_igv, nota? }] }
--    tipo_igv: gravada | gravada_incluido | exonerada | inafecta  (igual que la web; IGV 18 %)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_crear_cotizacion(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public as $$
declare
  v_uid    bigint := public.fn_usuario_id();
  v_rol    text   := public.fn_rol_actual();
  v_emp    int    := nullif(p->>'empresa_id', '')::int;
  v_hoy    date   := (now() at time zone 'America/Lima')::date;
  v_cli    record; v_emp_cod text;
  v_vend   bigint := nullif(p->>'vendedor_id', '')::bigint;
  v_email  text;
  v_mon    text   := upper(coalesce(nullif(p->>'moneda', ''), 'PEN'));
  v_tc     numeric := nullif(p->>'tipo_cambio', '')::numeric;
  v_term   bigint := nullif(p->>'termino_pago_id', '')::bigint;
  v_val    date   := nullif(p->>'fecha_validez', '')::date;
  v_serie  text; v_dias int;
  v_desp   text   := nullif(p->>'termino_despacho', '');
  v_dir    text   := nullif(btrim(p->>'despacho_direccion'), '');
  v_dist   text   := nullif(btrim(p->>'despacho_distrito'), '');
  v_maps   text   := nullif(btrim(p->>'despacho_maps_url'), '');
  v_forzar boolean := coalesce((p->>'forzar_sin_stock')::boolean, false);
  v_td text; v_nro text;
  l jsonb; v_i int := 0;
  it record; lo record; v_lote bigint; v_ot_cod text; v_ot_cant numeric;
  v_pv_precio numeric; v_pv_mon text; v_pv_incl boolean; v_pv_pct numeric;
  v_cant numeric; v_precio numeric; v_tipo text; v_incl boolean; v_pct numeric;
  v_sub numeric; v_igvm numeric; v_tot numeric; v_base numeric; v_stock numeric; v_sin numeric;
  t_sub numeric := 0; t_igv numeric := 0; t_tot numeric := 0;
  v_avisos jsonb := '[]'::jsonb; v_bajo boolean := false;
  v_n int; v_pk bigint; v_num text; v_try int := 0;
begin
  -- Quién
  if v_uid is null then raise exception 'Sesión no válida: vuelve a iniciar sesión'; end if;
  if coalesce(v_rol, '') not in ('admin', 'oficina', 'vendedor') then
    raise exception 'Tu rol (%) no puede crear cotizaciones', coalesce(v_rol, 'sin rol') using errcode = '42501';
  end if;
  if v_emp is null or not (v_emp = any (public.mx_empresas_ids())) then
    raise exception 'No tienes acceso a esa empresa' using errcode = '42501';
  end if;
  select codigo into v_emp_cod from public.empresa_config where id = v_emp;

  -- Cliente: tipo cliente y documento peruano válido (misma regla que la web 2026-11-07)
  select c.id, c.nombre, c.tipo_documento, c.nro_documento, c.direccion, c.termino_pago_id, c.tipo_contacto
    into v_cli from public.contacts c where c.id = nullif(p->>'contact_id', '')::bigint;
  if v_cli.id is null then raise exception 'Selecciona un cliente válido'; end if;
  if not ('cliente' = any (v_cli.tipo_contacto) or 'ambos' = any (v_cli.tipo_contacto)) then
    raise exception '"%" no está registrado como cliente', v_cli.nombre;
  end if;
  v_td := lower(btrim(coalesce(v_cli.tipo_documento, ''))); v_nro := btrim(coalesce(v_cli.nro_documento, ''));
  if v_td not in ('ruc', 'dni', 'ce', 'pasaporte') or v_nro = ''
     or (v_td = 'ruc' and v_nro !~ '^\d{11}$') or (v_td = 'dni' and v_nro !~ '^\d{8}$')
     or v_nro ~ '^(\d)\1+$' then
    raise exception 'El cliente "%" tiene documento % %. Debe ser RUC, DNI, Carné ext. o Pasaporte válido: corrígelo en Contactos del ERP.',
      v_cli.nombre, coalesce(nullif(v_cli.tipo_documento, ''), '(vacío)'), v_nro;
  end if;

  -- Moneda y T.C.
  if v_mon not in ('PEN', 'USD') then raise exception 'Moneda inválida: %', v_mon; end if;
  if v_tc is null or v_tc <= 0 then
    select t.venta into v_tc from public.tipos_cambio t
     where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1;
  end if;
  if v_mon = 'USD' and (v_tc is null or v_tc <= 0) then raise exception 'No hay tipo de cambio registrado para cotizar en USD'; end if;
  v_tc := coalesce(v_tc, 1);

  -- Vendedor: el rol vendedor siempre cotiza a su nombre (contacto Vendedor con su mismo correo)
  if v_rol = 'vendedor' then
    select email into v_email from public.users where id = v_uid;
    select c.id into v_vend from public.contacts c
     where lower(coalesce(c.email, '')) = lower(coalesce(v_email, '')) and coalesce(v_email, '') <> ''
       and 'vendedor' = any (c.tipo_contacto) order by c.id limit 1;
    if v_vend is null then
      raise exception 'Tu usuario no está vinculado a un contacto Vendedor (mismo correo %). Pídele a oficina que lo registre en Contactos.', v_email;
    end if;
  elsif v_vend is not null and not exists (select 1 from public.contacts c where c.id = v_vend and 'vendedor' = any (c.tipo_contacto)) then
    raise exception 'El vendedor elegido no es un contacto con rol Vendedor';
  end if;

  v_term := coalesce(v_term, v_cli.termino_pago_id);
  select s.serie, s.dias_validez into v_serie, v_dias from public.series_documentos s
   where s.tipo_documento = 'PK' and (s.empresa_id = v_emp or s.empresa_id is null) and coalesce((to_jsonb(s)->>'activo')::boolean, true)
   order by (s.empresa_id = v_emp) desc nulls last, s.por_defecto desc nulls last limit 1;
  v_serie := coalesce(v_serie, 'PK');
  v_val := coalesce(v_val, v_hoy + coalesce(v_dias, 15));
  if v_val < v_hoy then raise exception 'La fecha de validez no puede ser anterior a hoy'; end if;

  -- Despacho (opcional al guardar, como la web; solo se bloquea un link de Maps inválido)
  if v_desp is not null and v_desp not in ('recoge_cliente', 'despacho') then raise exception 'Término de despacho inválido'; end if;
  if v_desp = 'despacho' and v_maps is not null
     and v_maps !~* '^https?://((maps\.app\.goo\.gl|goo\.gl/maps)/|(www\.)?google\.[a-z.]+/maps|maps\.google\.[a-z.]+)' then
    raise exception 'El link no parece de Google Maps (ej.: https://maps.app.goo.gl/…)';
  end if;

  if jsonb_typeof(p->'lineas') <> 'array' or jsonb_array_length(p->'lineas') = 0 then
    raise exception 'Agrega al menos un producto';
  end if;

  -- Cabecera: COT-000N por empresa (candado por empresa + reintento por si acaso)
  perform pg_advisory_xact_lock(hashtext('movil_cot_' || v_emp));
  select coalesce(max(pk.cot_correlativo), 0) + 1 into v_n from public.packing pk
   where pk.empresa_id = v_emp and pk.cot_correlativo is not null;
  loop
    v_num := 'COT-' || lpad(v_n::text, 4, '0');
    begin
      insert into public.packing (tipo, serie, correlativo, cot_correlativo, numero, cot_numero, contact_id, fecha_emision, fecha_validez,
                                  moneda, tipo_cambio, termino_pago_id, vendedor_id, orden_compra_cliente, observaciones,
                                  subtotal, igv, total, estado, created_by, empresa_id,
                                  termino_despacho, despacho_usa_dir_cliente, despacho_direccion, despacho_distrito, despacho_maps_url,
                                  bajo_pv_lista, updated_at)
      values ('venta', v_serie, null, v_n, v_num, v_num, v_cli.id, v_hoy, v_val,
              v_mon, v_tc, v_term, v_vend, nullif(btrim(p->>'orden_compra_cliente'), ''), nullif(btrim(p->>'observaciones'), ''),
              0, 0, 0, 'cotizacion', v_uid, v_emp,
              v_desp, case when v_desp = 'despacho' then v_dir is null else true end,
              case when v_desp = 'despacho' then coalesce(v_dir, v_cli.direccion) end,
              case when v_desp = 'despacho' then v_dist end, case when v_desp = 'despacho' then v_maps end,
              false, now())
      returning id into v_pk;
      exit;
    exception when unique_violation then
      v_try := v_try + 1; v_n := v_n + 1;
      if v_try > 10 then raise exception 'No se pudo reservar el N° de cotización, intenta otra vez'; end if;
    end;
  end loop;

  -- Líneas
  for l in select value from jsonb_array_elements(p->'lineas') loop
    v_i := v_i + 1;
    select i.id, i.sku, i.nombre, i.unidad_medida into it from public.items i where i.id = nullif(l->>'item_id', '')::bigint;
    if it.id is null then raise exception 'Línea %: producto no encontrado', v_i; end if;
    v_cant := nullif(l->>'cantidad', '')::numeric;
    v_precio := coalesce(nullif(l->>'precio', '')::numeric, 0);
    v_tipo := coalesce(nullif(l->>'tipo_igv', ''), 'gravada');
    if v_cant is null or v_cant <= 0 then raise exception 'Línea % (%): la cantidad debe ser mayor a 0', v_i, it.nombre; end if;
    if v_precio < 0 then raise exception 'Línea % (%): el precio no puede ser negativo', v_i, it.nombre; end if;
    if v_tipo not in ('gravada', 'gravada_incluido', 'exonerada', 'inafecta') then raise exception 'Línea %: tipo de IGV inválido', v_i; end if;

    -- Lote (opcional, informativo): debe ser del producto y de ESTA empresa
    v_lote := null;
    if nullif(l->>'lote_id', '') is not null then
      select x.id, x.numero_lote, x.item_id, x.empresa_id, e.codigo as emp_cod into lo
        from public.lotes x left join public.empresa_config e on e.id = x.empresa_id
       where x.id = (l->>'lote_id')::bigint;
      if lo.id is null then raise exception 'Línea %: lote no encontrado', v_i; end if;
      if lo.item_id <> it.id then raise exception 'Línea %: el lote % no es de %', v_i, lo.numero_lote, it.nombre; end if;
      if lo.empresa_id <> v_emp then
        raise exception 'El lote % de % está en %, no en %. Cambia la empresa de la cotización o elige un lote de %.',
          lo.numero_lote, it.nombre, coalesce(lo.emp_cod, '?'), coalesce(v_emp_cod, '?'), coalesce(v_emp_cod, '?')
          using hint = 'otra_empresa';
      end if;
      v_lote := lo.id;
    end if;

    -- Stock del producto en ESTA empresa (y del lote, si se eligió)
    select coalesce(sum(s.cantidad), 0) into v_stock
      from public.stock_ubicaciones s join public.lotes x on x.id = s.lote_id
     where x.item_id = it.id and s.empresa_id = v_emp and (v_lote is null or s.lote_id = v_lote);
    if v_stock <= 0.0001 then
      v_ot_cod := null; v_ot_cant := null;
      select e.codigo, sum(s.cantidad) into v_ot_cod, v_ot_cant
        from public.stock_ubicaciones s join public.lotes x on x.id = s.lote_id join public.empresa_config e on e.id = s.empresa_id
       where x.item_id = it.id and s.empresa_id <> v_emp and s.empresa_id = any (public.mx_empresas_ids())
       group by e.codigo having sum(s.cantidad) > 0.0001 order by 2 desc limit 1;
      if v_ot_cod is not null and not v_forzar then
        raise exception '% no tiene stock en %, pero sí en % (% disponibles). ¿Cotizaste en la empresa equivocada?',
          it.nombre, coalesce(v_emp_cod, '?'), v_ot_cod, round(v_ot_cant, 2) using hint = 'otra_empresa';
      end if;
      v_avisos := v_avisos || jsonb_build_array(format('%s: sin stock en %s (se cotiza como mercadería por llegar)', it.nombre, coalesce(v_emp_cod, '?')));
    elsif v_stock < v_cant - 0.0001 then
      v_avisos := v_avisos || jsonb_build_array(format('%s: se cotiza %s y hay %s disponibles en %s', it.nombre, v_cant, round(v_stock, 2), coalesce(v_emp_cod, '?')));
    end if;

    -- Importes: idéntico a calcLineaIGV (ventas/helpers.js)
    v_incl := v_tipo = 'gravada_incluido';
    v_pct := case when v_tipo in ('gravada', 'gravada_incluido') then 18 else 0 end;
    if v_incl then
      v_tot := round(v_cant * v_precio, 2); v_sub := round(v_tot / 1.18, 2); v_igvm := round(v_tot - v_sub, 2);
      v_base := round(v_sub / v_cant, 6);
    else
      v_sub := round(v_cant * v_precio, 2); v_igvm := round(v_sub * v_pct / 100, 2); v_tot := round(v_sub + v_igvm, 2);
      v_base := v_precio;
    end if;
    if v_precio = 0 then v_avisos := v_avisos || jsonb_build_array(format('%s: precio 0', it.nombre)); end if;

    -- PV de lista (no bloquea; marca la cotización igual que la web)
    begin
      v_pv_precio := null;
      select x.precio_lista, x.moneda, x.igv_incluido, x.igv_pct into v_pv_precio, v_pv_mon, v_pv_incl, v_pv_pct
        from public.crm_pv_lista_items(v_emp, array[it.id]::bigint[]) x limit 1;
      if v_pv_precio is not null and v_pv_precio > 0 then
        v_sin := case when v_pv_incl then v_pv_precio / (1 + coalesce(v_pv_pct, 18) / 100) else v_pv_precio end;
        if coalesce(v_pv_mon, 'PEN') <> v_mon then v_sin := case when coalesce(v_pv_mon, 'PEN') = 'PEN' then v_sin / v_tc else v_sin * v_tc end; end if;
        if v_base < v_sin - 0.0049 then
          v_bajo := true;
          v_avisos := v_avisos || jsonb_build_array(format('%s: precio bajo el PV de lista (%s %s sin IGV)', it.nombre, v_mon, round(v_sin, 2)));
        end if;
      end if;
    exception when others then null;   -- sin función/permiso de PV: no bloquea
    end;

    insert into public.detalle_packing (packing_id, orden, item_id, lote_id, descripcion, nota, cantidad, unidad_medida, cantidad_unidades,
                                        precio_unitario, tipo_base, igv_porcentaje, subtotal, igv_monto, total_linea, igv_incluido, precio_con_igv, tenant_id)
    values (v_pk, v_i - 1, it.id, v_lote,
            left(case when coalesce(it.sku, '') <> '' then '[' || it.sku || '] ' else '' end || it.nombre, 250),
            nullif(btrim(l->>'nota'), ''), v_cant,
            upper(coalesce(nullif(l->>'unidad_medida', ''), it.unidad_medida, 'KG')),
            coalesce(nullif(l->>'cantidad_unidades', '')::numeric, 0),
            v_base, case when v_incl then 'gravada' else v_tipo end, v_pct, v_sub, v_igvm, v_tot,
            v_incl, case when v_incl then round(v_precio, 6) end, public.mx_tenant_id());
    t_sub := t_sub + v_sub; t_igv := t_igv + v_igvm; t_tot := t_tot + v_tot;
  end loop;

  update public.packing set subtotal = round(t_sub, 2), igv = round(t_igv, 2), total = round(t_tot, 2), bajo_pv_lista = v_bajo
   where id = v_pk;

  return jsonb_build_object('id', v_pk, 'numero', v_num, 'empresa', v_emp_cod, 'moneda', v_mon,
                            'subtotal', round(t_sub, 2), 'igv', round(t_igv, 2), 'total', round(t_tot, 2), 'avisos', v_avisos);
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) Reporte de gerencia (solo admin / superadmin)
--    Ventas netas = base imponible sin IGV; NC (07) resta; anuladas fuera. USD↔PEN con el T.C. del comprobante.
--    KPIs y rankings por FECHA DE FACTURA; la serie mensual por FECHA DE PACKING (como Evolución de ventas en la web).
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.movil_reporte(p_desde date, p_hasta date, p_empresa int default null) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare v_tc numeric; v_hoy date := (now() at time zone 'America/Lima')::date; r jsonb;
begin
  if not (coalesce(public.fn_rol_actual(), '') = 'admin' or public.mx_es_superadmin()) then
    raise exception 'Los reportes son solo para gerencia (rol Administrador)' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then raise exception 'Rango de fechas inválido'; end if;
  select t.venta into v_tc from public.tipos_cambio t where coalesce(t.moneda, 'USD') = 'USD' and t.venta > 0 order by t.fecha desc limit 1;
  v_tc := coalesce(v_tc, 3.75);

  with _mv_ventas as (
  select v.id, v.empresa_id, v.contact_id, v.vendedor_id, v.tipo_comprobante as tipo, v.fecha_emision as fecha,
         coalesce(pk.fecha_emision, pkr.fecha_emision, v.fecha_emision) as fecha_pk,
         v.sg * coalesce(v.base_imponible, 0) * case when v.moneda = 'USD' then v.tc else 1 end as pen,
         v.sg * coalesce(v.base_imponible, 0) / case when v.moneda = 'USD' then 1 else v.tc end as usd,
         v.sg, case when v.moneda = 'USD' then v.tc else 1 end as conv_pen, case when v.moneda = 'USD' then 1 else 1 / v.tc end as conv_usd
    from (select v.*, case when v.tipo_comprobante = '07' then -1 else 1 end as sg,
                 case when coalesce(v.tipo_cambio, 0) > 0 then v.tipo_cambio else v_tc end as tc
            from public.ventas v
           where v.tipo_comprobante in ('01', '03', '07', '08')
             and not coalesce(v.comprobante_anulado, false) and coalesce(v.estado, '') <> 'anulada'
             and (p_empresa is null or v.empresa_id = p_empresa)) v
    left join public.packing pk on pk.id = v.packing_id
    left join public.ventas vr on vr.id = v.venta_referencia_id
    left join public.packing pkr on pkr.id = vr.packing_id
  )
  select jsonb_build_object(
    'desde', p_desde, 'hasta', p_hasta, 'tc_ref', v_tc,
    'kpi', (select jsonb_build_object(
              'ventas_pen', round(coalesce(sum(pen), 0), 2), 'ventas_usd', round(coalesce(sum(usd), 0), 2),
              'comprobantes', count(*) filter (where tipo in ('01', '03')),
              'notas_credito', count(*) filter (where tipo = '07'),
              'clientes', count(distinct contact_id) filter (where tipo in ('01', '03')))
              from _mv_ventas where fecha between p_desde and p_hasta),
    'mensual', (select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(g.m, 'YYYY-MM'),
                         'pen', round(coalesce(x.pen, 0), 2), 'usd', round(coalesce(x.usd, 0), 2)) order by g.m), '[]'::jsonb)
                  from generate_series(date_trunc('month', p_hasta) - interval '11 month', date_trunc('month', p_hasta), interval '1 month') g(m)
                  left join (select date_trunc('month', fecha_pk) as m, sum(pen) as pen, sum(usd) as usd from _mv_ventas group by 1) x on x.m = g.m),
    'por_empresa', (select coalesce(jsonb_agg(jsonb_build_object('empresa', coalesce(e.codigo, '—'), 'pen', round(x.pen, 2), 'usd', round(x.usd, 2))
                                     order by x.pen desc), '[]'::jsonb)
                      from (select empresa_id, sum(pen) pen, sum(usd) usd from _mv_ventas where fecha between p_desde and p_hasta group by 1) x
                      left join public.empresa_config e on e.id = x.empresa_id),
    'por_vendedor', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(c.nombre, '(sin vendedor)'), 'pen', round(x.pen, 2),
                                      'usd', round(x.usd, 2), 'docs', x.docs) order by x.pen desc), '[]'::jsonb)
                       from (select vendedor_id, sum(pen) pen, sum(usd) usd, count(*) filter (where tipo in ('01', '03')) docs
                               from _mv_ventas where fecha between p_desde and p_hasta group by 1) x
                       left join public.contacts c on c.id = x.vendedor_id),
    'top_clientes', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(c.nombre, '—'), 'pen', round(x.pen, 2), 'usd', round(x.usd, 2))
                                      order by x.pen desc), '[]'::jsonb)
                       from (select contact_id, sum(pen) pen, sum(usd) usd from _mv_ventas where fecha between p_desde and p_hasta
                              group by 1 order by 2 desc limit 10) x
                       left join public.contacts c on c.id = x.contact_id),
    'top_productos', (select coalesce(jsonb_agg(jsonb_build_object('nombre', coalesce(i.nombre, '—'), 'sku', i.sku, 'kg', round(x.kg, 2),
                                       'pen', round(x.pen, 2), 'usd', round(x.usd, 2)) order by x.pen desc), '[]'::jsonb)
                        from (select dv.item_id, sum(v.sg * dv.cantidad) filter (where upper(coalesce(dv.unidad_medida, 'KG')) = 'KG') kg,
                                     sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_pen) pen, sum(v.sg * coalesce(dv.subtotal, 0) * v.conv_usd) usd
                                from public.detalle_ventas dv join _mv_ventas v on v.id = dv.venta_id
                               where v.fecha between p_desde and p_hasta and dv.item_id is not null
                               group by 1 order by 3 desc nulls last limit 10) x
                        left join public.items i on i.id = x.item_id),
    'cxc', (select coalesce(jsonb_agg(jsonb_build_object('moneda', moneda, 'pendiente', round(pend, 2), 'vencido', round(venc, 2), 'docs', docs)), '[]'::jsonb)
              from (select coalesce(cc.moneda, 'PEN') moneda, sum(s) pend, coalesce(sum(s) filter (where cc.fecha_vencimiento < v_hoy), 0) venc, count(*) docs
                      from (select cc.*, coalesce(cc.monto_total, 0) + coalesce(cc.monto_notas_debito, 0) - coalesce(cc.monto_notas_credito, 0)
                                   - coalesce(cc.monto_cobrado, 0) - coalesce(cc.monto_retenido, 0) - coalesce(cc.monto_canjeado, 0)
                                   - coalesce(cc.monto_anticipo_aplicado, 0) as s
                              from public.cuentas_cobrar cc
                             where coalesce(cc.estado, '') not in ('cobrado', 'anulado') and (p_empresa is null or cc.empresa_id = p_empresa)) cc
                     where cc.s > 0.01 group by 1) z),
    'stock', (select jsonb_build_object('lotes', count(*), 'kg', round(coalesce(sum(stock) filter (where unidad = 'KG'), 0), 2),
                       'valor_usd', round(coalesce(sum(stock * costo_comercial_usd), 0), 2),
                       'lotes_sin_costo', count(*) filter (where costo_comercial_usd is null))
                from public.movil_stock(p_empresa)),
    'abiertos', (select jsonb_build_object(
                   'cotizaciones', count(*) filter (where estado = 'cotizacion'),
                   'cot_pen', round(coalesce(sum(total * case when moneda = 'USD' then coalesce(nullif(tipo_cambio, 0), v_tc) else 1 end) filter (where estado = 'cotizacion'), 0), 2),
                   'pk_pendientes', count(*) filter (where estado in ('borrador', 'enviado', 'parcial')))
                   from public.packing where tipo = 'venta' and (p_empresa is null or empresa_id = p_empresa))
  ) into r;
  return r;
end $$;

-- Permisos
revoke all on function public.movil_contexto(), public.movil_stock(int), public.movil_crear_cotizacion(jsonb),
                       public.movil_reporte(date, date, int) from public, anon;
grant execute on function public.movil_contexto(), public.movil_stock(int), public.movil_crear_cotizacion(jsonb),
                          public.movil_reporte(date, date, int) to authenticated;

notify pgrst, 'reload schema';
commit;

select count(*) as funciones_ok from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('movil_contexto', 'movil_stock', 'movil_crear_cotizacion', 'movil_reporte');
