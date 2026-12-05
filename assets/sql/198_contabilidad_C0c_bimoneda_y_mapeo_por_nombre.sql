-- ============================================================================
-- 198_contabilidad_C0c_bimoneda_y_mapeo_por_nombre.sql   (2026-12-04)
--
-- Dos problemas reales que dejó el 197:
--
--  1) BIMONEDA. Tu plan separa por moneda (12111 Facturas por Cobrar PEN vs
--     12112 USD, 10411 BCP PEN vs 10413 BCP USD, 42121 MN vs 42122 USD).
--     Una sola cuenta configurada por concepto obliga a mandar las facturas en
--     dólares a la cuenta de soles. Desde aquí cada concepto puede tener DOS
--     cuentas: la de soles y la de dólares, y el motor elige por la moneda del
--     documento.
--
--  2) EL CÓDIGO MIENTE, EL NOMBRE NO. El 197 eligió "la cuenta más usada de la
--     familia" y por eso ONP terminó apuntando a EsSalud y la retención de 4ta
--     a Renta de 2da: comparten familia (403, 4017). Aquí se busca primero por
--     NOMBRE (ilike) y recién después por familia. Lo que no calce por nombre
--     se deja VACÍO y sale listado al final: esas son las cuentas que tu plan
--     no tiene y hay que crear con tu contadora.
--
-- No inventa cuentas. No crea cuentas. Solo apunta y reporta.
-- Idempotente. Requiere el 195 y el 197.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

-- ── 1) Columna de la cuenta en moneda extranjera ─────────────────────────────
alter table public.config_cuentas
  add column if not exists cuenta_codigo_usd text;

comment on column public.config_cuentas.cuenta_codigo_usd is
  'Cuenta que usa el motor cuando el documento es en USD. Si está vacía se usa '
  'cuenta_codigo (plan de una sola cuenta por concepto).';

-- ── 2) Remapeo por NOMBRE, con familia como respaldo ─────────────────────────
do $$
declare
  -- modulo | clave | patrones de NOMBRE (|) | familias de respaldo (,) | bimoneda
  mapa constant text[][] := array[
    array['ventas','cxc_cliente',              '%FACTURA%COBRAR%',                         '1212,1211,121',    'si'],
    array['ventas','ventas_mercaderia',        '%VENTA%MERCADER%|%VENTAS MERCA%',          '7011,701,70',      'si'],
    array['ventas','igv_ventas',               '%IGV%CUENTA PROPIA%|%IGV - %|%IGV VENTAS%','40111,4011',       'no'],
    array['ventas','anticipo_cliente',         '%ANTICIPO%CLIENTE%|%ADELANTO%CLIENTE%',    '1221,122',         'si'],
    array['ventas','devolucion_ventas',        '%DEVOLUC%VENTA%|%DESCUENTO%CONCEDIDO%|%REBAJA%CONCEDIDA%','7411,741','no'],
    array['ventas','costo_ventas',             '%COSTO%VENTA%',                            '6911,691',         'no'],
    array['ventas','salida_existencias',       '%MERCADER%COSTO%|%MERCADERIAS PEN%|%MERCADERIAS%','2011,201',  'si'],
    array['compras','cxp_proveedor',           '%FACTURA%PAGAR%',                          '4212,4211,421',    'si'],
    array['compras','compras_mercaderia',      '%COMPRA%MERCA%',                           '6011,601',         'no'],
    array['compras','igv_compras',             '%IGV%CUENTA PROPIA%|%IGV - %',             '40111,4011',       'no'],
    array['compras','existencias',             '%MERCADER%COSTO%|%MERCADERIAS PEN%|%MERCADERIAS%','2011,201',  'si'],
    array['compras','variacion_existencias',   '%VARIACION%INVENTARIO%|%VARIACION%EXISTENCIA%','6111,611',     'no'],
    array['compras','servicios_terceros',      '%SERVICIOS VARIOS%|%OTROS SERVICIOS%|%SERVICIOS PRESTADOS%','6391,639','no'],
    array['compras','honorarios_rh',           '%HONORARIO%',                              '6321,632',         'no'],
    array['compras','rh_por_pagar',            '%HONORARIO%PAGAR%',                        '4241,424',         'no'],
    array['compras','retencion_4ta',           '%4TA%|%CUARTA CATEGORIA%|%RENTA 4%',       null,               'no'],
    array['compras','percepcion_igv',          '%PERCEPCION%',                             null,               'no'],
    array['cobranzas','banco_default',         '%BCP%PEN%|%CTAS CTES%PEN%|%CUENTA CORRIENTE%MN%','1041,104',   'si'],
    array['cobranzas','caja',                  '%CAJA GENERAL%|%CAJA%MN%|%CAJA%',          '1011,101',         'si'],
    array['cobranzas','retencion_igv_cliente', '%IGV RETENCION%|%RETENCION%IGV%',          '401141,40114',     'no'],
    array['cobranzas','letras_por_cobrar',     '%LETRA%COBRAR%|%LETRAS EN CARTERA%',       '1233,1231,123',    'si'],
    array['cobranzas','dif_cambio_ganancia',   '%CAMBIO%GANANCIA%|%GANANCIA%CAMBIO%',      '7761,776',         'no'],
    array['cobranzas','dif_cambio_perdida',    '%CAMBIO%PERDIDA%|%DIFERENCIA DE CAMBIO%',  '6761,676',         'no'],
    array['cobranzas','redondeo_ingreso',      '%REDONDEO%|%OTROS INGRESOS DE GESTION%',   '7599,759',         'no'],
    array['cobranzas','redondeo_gasto',        '%REDONDEO%|%OTROS GASTOS DE GESTION%',     null,               'no'],
    array['tesoreria','gastos_varios',         '%GASTOS DIVERSOS%|%OTROS GASTOS DE GESTION%|%SERVICIOS VARIOS%',null,'no'],
    array['tesoreria','caja_chica',            '%FONDO%FIJO%|%CAJA CHICA%',                '1012',             'no'],
    array['tesoreria','transferencia_transito','%TRANSITO%',                               '1031,103',         'no'],
    array['importaciones','existencias_transito','%MERCADER%TRANSITO%|%TRANSITO%',         '2811,281',         'no'],
    array['importaciones','derechos_aduana',   '%ADUAN%|%AD VALOREM%|%DERECHOS%',          null,               'no'],
    array['importaciones','igv_importacion',   '%IGV%CUENTA PROPIA%|%IGV - %',             '40111,4011',       'no'],
    array['rrhh','sueldos',                    '%SUELDO%|%REMUNERACION%',                  '6211,621',         'no'],
    array['rrhh','essalud',                    '%ESSALUD%',                                '6271,627',         'no'],
    array['rrhh','onp',                        '%ONP%|%SISTEMA NACIONAL%PENSION%',         null,               'no'],
    array['rrhh','renta_5ta',                  '%5TA%|%QUINTA CATEGORIA%|%RENTA 5%',       null,               'no'],
    array['rrhh','remuneraciones_pagar',       '%SUELDO%PAGAR%|%REMUNERACION%PAGAR%',      '4111,411',         'no']
  ];
  c          record;
  i          int;
  pat        text;
  fam        text;
  v_pats     text;
  v_fams     text;
  v_bim      text;
  v_pen      text;
  v_usd      text;
  es_usd     constant text := '%USD%';
  es_usd2    constant text := '% ME%';
  es_usd3    constant text := '%DOLAR%';
begin
  for c in select cc.id, cc.empresa_id, cc.modulo, cc.clave from public.config_cuentas cc where cc.activo
  loop
    v_pats := null; v_fams := null; v_bim := 'no';
    for i in 1 .. array_length(mapa, 1) loop
      if mapa[i][1] = c.modulo and mapa[i][2] = c.clave then
        v_pats := mapa[i][3]; v_fams := mapa[i][4]; v_bim := mapa[i][5];
        exit;
      end if;
    end loop;

    v_pen := null; v_usd := null;

    -- (a) por NOMBRE, descartando las que son claramente de moneda extranjera
    if v_pats is not null then
      foreach pat in array string_to_array(v_pats, '|') loop
        select pc.codigo into v_pen
          from public.plan_cuentas pc
         where pc.empresa_id = c.empresa_id and pc.activo
           and upper(pc.nombre) like upper(pat)
           and not (upper(pc.nombre) like es_usd or upper(pc.nombre) like es_usd2 or upper(pc.nombre) like es_usd3)
         order by length(pc.codigo) asc, pc.codigo asc
         limit 1;
        exit when v_pen is not null;
      end loop;

      -- (b) la hermana en moneda extranjera, solo si el concepto es bimoneda
      if v_bim = 'si' then
        foreach pat in array string_to_array(v_pats, '|') loop
          select pc.codigo into v_usd
            from public.plan_cuentas pc
           where pc.empresa_id = c.empresa_id and pc.activo
             and upper(pc.nombre) like upper(pat)
             and (upper(pc.nombre) like es_usd or upper(pc.nombre) like es_usd2 or upper(pc.nombre) like es_usd3)
           order by length(pc.codigo) asc, pc.codigo asc
           limit 1;
          exit when v_usd is not null;
        end loop;
      end if;
    end if;

    -- (c) respaldo por familia SOLO si el nombre no dio nada y hay familia definida
    if v_pen is null and v_fams is not null then
      foreach fam in array string_to_array(v_fams, ',') loop
        select pc.codigo into v_pen
          from public.plan_cuentas pc
          left join public.journal_entry_lines jel on jel.account_id = pc.id
         where pc.empresa_id = c.empresa_id and pc.activo and pc.codigo like fam || '%'
           and not (upper(pc.nombre) like es_usd or upper(pc.nombre) like es_usd2 or upper(pc.nombre) like es_usd3)
         group by pc.codigo
         order by count(jel.id) desc, length(pc.codigo) asc, pc.codigo asc
         limit 1;
        exit when v_pen is not null;
      end loop;
    end if;

    update public.config_cuentas
       set cuenta_codigo     = v_pen,
           cuenta_codigo_usd = v_usd,
           updated_at        = now()
     where id = c.id;
  end loop;
end $$;

-- ── 3) El semáforo entiende la cuenta en dólares ─────────────────────────────
drop view if exists public.v_config_cuentas_estado;
create view public.v_config_cuentas_estado as
select cc.id, cc.empresa_id, cc.modulo, cc.clave, cc.etiqueta,
       cc.cuenta_codigo, cc.obligatoria,
       pc.nombre  as cuenta_nombre,
       case
         when cc.cuenta_codigo is null or cc.cuenta_codigo = '' then 'sin_configurar'
         when pc.id is null                                     then 'no_existe'
         when not pc.activo                                     then 'inactiva'
         else 'ok'
       end as estado,
       cc.cuenta_codigo_usd,
       pu.nombre as cuenta_nombre_usd,
       case
         when cc.cuenta_codigo_usd is null or cc.cuenta_codigo_usd = '' then 'sin_usd'
         when pu.id is null then 'no_existe'
         else 'ok'
       end as estado_usd
  from public.config_cuentas cc
  left join public.plan_cuentas pc on pc.empresa_id = cc.empresa_id and pc.codigo = cc.cuenta_codigo
  left join public.plan_cuentas pu on pu.empresa_id = cc.empresa_id and pu.codigo = cc.cuenta_codigo_usd
 where cc.activo;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN
-- ════════════════════════════════════════════════════════════════════════════

-- A) Mapeo final (revisar con la contadora)
select e.nombre_comercial, v.modulo, v.clave, v.etiqueta,
       v.cuenta_codigo as cta_pen, v.cuenta_nombre as nombre_pen,
       v.cuenta_codigo_usd as cta_usd, v.cuenta_nombre_usd as nombre_usd,
       v.estado, v.obligatoria
  from public.v_config_cuentas_estado v
  join public.empresa_config e on e.id = v.empresa_id
 order by e.nombre_comercial, v.modulo, v.clave;

-- B) ⚠ ESTAS SON LAS CUENTAS QUE TU PLAN NO TIENE (hay que crearlas)
select e.nombre_comercial, v.modulo, v.clave, v.etiqueta,
       case when v.obligatoria then 'OBLIGATORIA' else 'opcional' end as prioridad
  from public.v_config_cuentas_estado v
  join public.empresa_config e on e.id = v.empresa_id
 where v.estado <> 'ok'
 order by v.obligatoria desc, e.nombre_comercial, v.modulo, v.clave;

-- C) Conceptos bimoneda que quedaron sin su cuenta en dólares
select e.nombre_comercial, v.modulo, v.clave, v.etiqueta, v.cuenta_codigo as solo_tiene_pen
  from public.v_config_cuentas_estado v
  join public.empresa_config e on e.id = v.empresa_id
 where v.clave in ('cxc_cliente','cxp_proveedor','banco_default','letras_por_cobrar',
                   'anticipo_cliente','existencias','salida_existencias','ventas_mercaderia','caja')
   and v.estado_usd = 'sin_usd'
 order by e.nombre_comercial, v.modulo, v.clave;

-- D) 🔍 Cuentas duplicadas: el mismo concepto con dos códigos distintos.
--    Si tu plan trae a la vez la codificación corta del ERP (12111) y la larga
--    importada (121201), los saldos se parten en dos y ningún reporte cuadra.
select e.nombre_comercial, upper(pc.nombre) as nombre, count(*) as veces,
       string_agg(pc.codigo, ' | ' order by pc.codigo) as codigos
  from public.plan_cuentas pc
  join public.empresa_config e on e.id = pc.empresa_id
 where pc.activo
 group by e.nombre_comercial, upper(pc.nombre)
having count(*) > 1
 order by count(*) desc, e.nombre_comercial, nombre;
