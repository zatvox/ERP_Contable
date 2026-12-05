-- ============================================================================
-- 200_contabilidad_C0d_mapeo_estricto_y_duplicados.sql   (2026-12-04)
--
-- Corrige DOS errores del 198 y crea las cuentas que el plan no tenía.
--
-- ERROR 1 · El filtro de moneda extranjera usaba LIKE '% ME%', que se come
--   MERCADERÍAS y MERCANCIAS. Por eso "Ventas Mercaderías PEN" quedó fuera y el
--   ingreso por ventas terminó apuntando a "Descuentos Concedidos", y las
--   cuentas de compras y de variación de existencias quedaron vacías.
--   Ahora se usa una expresión regular con límite de palabra: \mME\M.
--
-- ERROR 2 · Buscaba por nombre SIN exigir la familia. "HONORARIOS" existe en
--   632 (gasto) y en 424 (por pagar), y ganaba el código más corto: el gasto de
--   honorarios terminaba en una cuenta de pasivo. Lo mismo con SUELDOS (621 vs
--   411) y ESSALUD (627 vs 403). Ahora la familia es OBLIGATORIA: si la cuenta
--   no pertenece a la familia del concepto, no se elige aunque el nombre calce.
--
-- Además:
--   · Nueva clave rrhh/essalud_por_pagar, para separar el gasto del pasivo.
--   · Crea las cuentas faltantes (renta 4ta y 5ta, y las versiones en dólares
--     de caja y anticipo de clientes) SOLO si el código está libre.
--   · Reporta los duplicados CON su número de movimientos. No borra nada:
--     esa decisión es de la contadora.
--
-- Idempotente. Requiere el 195, 197 y 198.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

-- ════════════════════════════════════════════════════════════════════════════
-- 1) Clave nueva: el aporte a EsSalud es gasto (627) Y pasivo (403)
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare e record;
begin
  for e in select id from public.empresa_config where activo loop
    insert into public.config_cuentas (empresa_id, modulo, clave, etiqueta, descripcion, obligatoria)
    values (e.id, 'rrhh', 'essalud_por_pagar', 'EsSalud por pagar (pasivo)',
            'Haber: el aporte que queda por depositar. El gasto va en la cuenta 627.', false)
    on conflict (empresa_id, modulo, clave) do nothing;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 2) Cuentas que el plan no tenía
-- ════════════════════════════════════════════════════════════════════════════
-- Se crean copiando la estructura de una cuenta "hermana" ya existente, para
-- que hereden tipo, grupo y naturaleza sin inventar nada. Si el código ya está
-- ocupado, no se toca.
do $$
declare
  nuevas constant text[][] := array[
    -- codigo | nombre | codigo de la cuenta hermana de la que copia estructura
    array['40172', 'Renta 4ta Categoría por Pagar',      '40111'],
    array['40173', 'Renta 5ta Categoría por Pagar',      '40111'],
    array['10112', 'Caja General USD',                   '10111'],
    array['44112', 'Anticipo Recibido de Clientes USD',  '44111']
  ];
  e record; i int; h record;
begin
  for e in select id from public.empresa_config where activo loop
    for i in 1 .. array_length(nuevas, 1) loop
      if exists (select 1 from public.plan_cuentas where empresa_id = e.id and codigo = nuevas[i][1]) then
        continue;
      end if;
      select * into h from public.plan_cuentas where empresa_id = e.id and codigo = nuevas[i][3] limit 1;
      if not found then continue; end if;   -- sin hermana no se adivina la estructura

      insert into public.plan_cuentas
        (codigo, nombre, tipo, categoria_balance, nivel, codigo_padre, moneda,
         permite_conciliacion, grupo_reporte, subgrupo, subgrupo_fino,
         naturaleza_saldo, saldo_debe, saldo_haber, activo, empresa_id)
      values
        (nuevas[i][1], nuevas[i][2], h.tipo, h.categoria_balance, h.nivel, h.codigo_padre,
         case when nuevas[i][1] in ('10112','44112') then 'USD' else h.moneda end,
         h.permite_conciliacion, h.grupo_reporte, h.subgrupo, h.subgrupo_fino,
         h.naturaleza_saldo, 0, 0, true, e.id);
    end loop;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 2b) DUPLICADOS: un concepto, un solo código
-- ════════════════════════════════════════════════════════════════════════════
-- Tu plan trae seis conceptos repetidos en dos codificaciones (5 y 6 dígitos).
-- Los datos ya dijeron cuál se usa de verdad: en JHIRO los movimientos están
-- siempre en UNA sola de las dos, y la otra está en cero en las 4 empresas.
--
-- Regla aplicada, en este orden:
--   1. Gana la que TIENE movimientos (en cualquier empresa del grupo).
--   2. Si ninguna tiene movimientos, gana la de código más corto.
--   3. La perdedora se DESACTIVA (activo = false). No se borra: queda ahí por
--      si la contadora quiere revisarla, y se reactiva con un clic.
--   4. Si las DOS tienen movimientos, NO se toca ninguna y se reporta: eso hay
--      que migrarlo a mano, no lo decide un script.
--
-- El mismo ganador se aplica a las 4 empresas, para que el mismo concepto
-- tenga el mismo código en todas (si no, los reportes consolidados no suman).
do $$
declare
  d           record;
  v_ganador   text;
  v_con_movs  int;
begin
  for d in
    select distinct x.concepto from (
      select pc.empresa_id, upper(pc.nombre) as concepto
        from public.plan_cuentas pc
       where pc.activo
       group by pc.empresa_id, upper(pc.nombre)
      having count(*) > 1) x
  loop
    -- ¿Cuántos códigos distintos de este concepto tienen movimientos?
    select count(distinct pc.codigo) into v_con_movs
      from public.plan_cuentas pc
      join public.journal_entry_lines jel on jel.account_id = pc.id
     where upper(pc.nombre) = d.concepto;

    if v_con_movs > 1 then
      continue;   -- ambiguo de verdad: lo decide una persona, no el script
    end if;

    -- (1) el que tiene movimientos; si ninguno, (2) el código más corto
    select pc.codigo into v_ganador
      from public.plan_cuentas pc
      left join public.journal_entry_lines jel on jel.account_id = pc.id
     where upper(pc.nombre) = d.concepto and pc.activo
     group by pc.codigo
     order by count(jel.id) desc, length(pc.codigo) asc, pc.codigo asc
     limit 1;

    if v_ganador is null then continue; end if;

    update public.plan_cuentas
       set activo = false, updated_at = now()
     where upper(nombre) = d.concepto
       and codigo <> v_ganador
       and activo
       and not exists (select 1 from public.journal_entry_lines jel where jel.account_id = plan_cuentas.id);
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- 3) Remapeo ESTRICTO: familia obligatoria + nombre + moneda por palabra
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare
  -- modulo | clave | familias OBLIGATORIAS (,) | patrones de nombre (|) | bimoneda
  mapa constant text[][] := array[
    array['ventas','cxc_cliente',             '121',          '%FACTURA%COBRAR%',                      'si'],
    array['ventas','ventas_mercaderia',       '701,70',       '%VENTA%MERCADER%|%VENTA%',              'si'],
    array['ventas','igv_ventas',              '4011,401',     '%IGV%CUENTA PROPIA%|%IGV%',             'no'],
    array['ventas','anticipo_cliente',        '122,441,44',   '%ANTICIPO%CLIENTE%|%ADELANTO%CLIENTE%', 'si'],
    array['ventas','devolucion_ventas',       '707,741,709',  '%DESCUENTO%CONCEDIDO%|%DEVOLUC%',       'no'],
    array['ventas','costo_ventas',            '691,69',       '%COSTO%VENTA%',                         'si'],
    array['ventas','salida_existencias',      '201,20',       '%MERCADER%',                            'si'],
    array['compras','cxp_proveedor',          '421,42',       '%FACTURA%PAGAR%',                       'si'],
    array['compras','compras_mercaderia',     '601,60',       '%COMPRA%MERCA%|%COMPRA%',               'si'],
    array['compras','igv_compras',            '4011,401',     '%IGV%CUENTA PROPIA%|%IGV%',             'no'],
    array['compras','existencias',            '201,20',       '%MERCADER%',                            'si'],
    array['compras','variacion_existencias',  '611,61',       '%VARIACION%',                           'no'],
    array['compras','servicios_terceros',     '632,639,63',   '%SERVICIOS VARIOS%|%OTROS SERVICIOS%|%SERVICIO%','no'],
    array['compras','honorarios_rh',          '632,63',       '%HONORARIO%|%ASESOR%',                  'no'],
    array['compras','rh_por_pagar',           '424,42',       '%HONORARIO%',                           'no'],
    array['compras','retencion_4ta',          '4017,401',     '%4TA%|%CUARTA%',                        'no'],
    array['compras','percepcion_igv',         '4018,4011',    '%PERCEPCION%',                          'no'],
    array['cobranzas','banco_default',        '104,10',       '%CTAS CTES%|%CUENTA CORRIENTE%|%BCP%',  'si'],
    array['cobranzas','caja',                 '101,10',       '%CAJA GENERAL%|%CAJA%',                 'si'],
    array['cobranzas','retencion_igv_cliente','4011,401',     '%IGV RETENCION%|%RETENCION%',           'no'],
    array['cobranzas','letras_por_cobrar',    '123,12',       '%LETRA%',                               'si'],
    array['cobranzas','dif_cambio_ganancia',  '776,77',       '%GANANCIA%|%CAMBIO%',                   'no'],
    array['cobranzas','dif_cambio_perdida',   '676,67',       '%PERDIDA%|%CAMBIO%',                    'no'],
    array['cobranzas','redondeo_ingreso',     '759,75,659',   '%REDONDEO%|%OTROS INGRESOS%',           'no'],
    array['cobranzas','redondeo_gasto',       '659,65',       '%REDONDEO%|%OTROS GASTOS%',             'no'],
    array['tesoreria','gastos_varios',        '659,639,63',   '%DIVERSOS%|%VARIOS%',                   'no'],
    array['tesoreria','caja_chica',           '101,10',       '%FONDO%FIJO%|%CAJA CHICA%',             'no'],
    array['tesoreria','transferencia_transito','103,104,10',  '%TRANSITO%|%TRANSITORIA%|%LIQUIDEZ%',   'no'],
    array['importaciones','existencias_transito','28,2',      '%TRANSITO%|%MERCADER%',                 'si'],
    array['importaciones','derechos_aduana',  '401,609,64',   '%AD VALOREM%|%ADUAN%',                  'no'],
    array['importaciones','igv_importacion',  '4011,401',     '%IGV%CUENTA PROPIA%|%IGV%',             'no'],
    array['rrhh','sueldos',                   '621,62',       '%SUELDO%|%REMUNERACION%',               'no'],
    array['rrhh','essalud',                   '627,62',       '%ESSALUD%|%SALUD%',                     'no'],
    array['rrhh','essalud_por_pagar',         '403,40',       '%ESSALUD%',                             'no'],
    array['rrhh','onp',                       '403,407,40',   '%ONP%|%AFP%|%PENSION%',                 'no'],
    array['rrhh','renta_5ta',                 '4017,401',     '%5TA%|%QUINTA%',                        'no'],
    array['rrhh','remuneraciones_pagar',      '411,41',       '%SUELDO%PAGAR%|%REMUNERACION%PAGAR%|%SUELDO%','no']
  ];
  -- Moneda extranjera detectada por PALABRA COMPLETA: \mME\M no toca MERCADERÍAS.
  re_me constant text := '(usd|d[oó]lar|\mme\M|\mm\.e\.?\M)';
  c      record;
  i      int;
  pat    text;
  fam    text;
  v_pats text; v_fams text; v_bim text;
  v_pen  text; v_usd text;
begin
  for c in select cc.id, cc.empresa_id, cc.modulo, cc.clave from public.config_cuentas cc where cc.activo
  loop
    v_pats := null; v_fams := null; v_bim := 'no';
    for i in 1 .. array_length(mapa, 1) loop
      if mapa[i][1] = c.modulo and mapa[i][2] = c.clave then
        v_fams := mapa[i][3]; v_pats := mapa[i][4]; v_bim := mapa[i][5]; exit;
      end if;
    end loop;
    if v_fams is null then continue; end if;   -- clave sin mapa: se deja como está

    v_pen := null; v_usd := null;

    -- (a) familia obligatoria + nombre, en moneda nacional
    foreach fam in array string_to_array(v_fams, ',') loop
      foreach pat in array string_to_array(v_pats, '|') loop
        select pc.codigo into v_pen
          from public.plan_cuentas pc
         where pc.empresa_id = c.empresa_id and pc.activo
           and pc.codigo like fam || '%'
           and upper(pc.nombre) like upper(pat)
           and pc.nombre !~* re_me
         order by length(pc.codigo) asc, pc.codigo asc
         limit 1;
        exit when v_pen is not null;
      end loop;
      exit when v_pen is not null;
    end loop;

    -- (b) la hermana en moneda extranjera
    if v_bim = 'si' then
      foreach fam in array string_to_array(v_fams, ',') loop
        foreach pat in array string_to_array(v_pats, '|') loop
          select pc.codigo into v_usd
            from public.plan_cuentas pc
           where pc.empresa_id = c.empresa_id and pc.activo
             and pc.codigo like fam || '%'
             and upper(pc.nombre) like upper(pat)
             and pc.nombre ~* re_me
           order by length(pc.codigo) asc, pc.codigo asc
           limit 1;
          exit when v_usd is not null;
        end loop;
        exit when v_usd is not null;
      end loop;
    end if;

    -- (c) respaldo: la más usada de la familia (nunca fuera de la familia)
    if v_pen is null then
      foreach fam in array string_to_array(v_fams, ',') loop
        select pc.codigo into v_pen
          from public.plan_cuentas pc
          left join public.journal_entry_lines jel on jel.account_id = pc.id
         where pc.empresa_id = c.empresa_id and pc.activo
           and pc.codigo like fam || '%'
           and pc.nombre !~* re_me
         group by pc.codigo
         order by count(jel.id) desc, length(pc.codigo) asc, pc.codigo asc
         limit 1;
        exit when v_pen is not null;
      end loop;
    end if;

    update public.config_cuentas
       set cuenta_codigo = v_pen, cuenta_codigo_usd = v_usd, updated_at = now()
     where id = c.id;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN
-- ════════════════════════════════════════════════════════════════════════════

-- A) Mapeo final (esto es lo que revisa y edita tu contadora)
select e.nombre_comercial, v.modulo, v.clave, v.etiqueta,
       v.cuenta_codigo as cta_pen, v.cuenta_nombre as nombre_pen,
       v.cuenta_codigo_usd as cta_usd, v.cuenta_nombre_usd as nombre_usd,
       v.estado, v.obligatoria
  from public.v_config_cuentas_estado v
  join public.empresa_config e on e.id = v.empresa_id
 order by e.nombre_comercial, v.modulo, v.clave;

-- B) Lo que sigue sin cuenta
select e.nombre_comercial, v.modulo, v.clave, v.etiqueta,
       case when v.obligatoria then 'OBLIGATORIA' else 'opcional' end as prioridad
  from public.v_config_cuentas_estado v
  join public.empresa_config e on e.id = v.empresa_id
 where v.estado <> 'ok'
 order by v.obligatoria desc, e.nombre_comercial, v.modulo;

-- C) ⚠ PUNTO 1 · Cuentas duplicadas CON movimientos: cuál se queda y cuál se va.
--    Regla segura: la que tiene movimientos se queda; la que tiene 0 se desactiva.
--    Si las DOS tienen movimientos, hay que migrar antes de desactivar nada.
select e.nombre_comercial,
       upper(pc.nombre)              as concepto,
       pc.codigo,
       count(jel.id)                 as movimientos,
       coalesce(sum(jel.debe), 0)    as total_debe,
       coalesce(sum(jel.haber), 0)   as total_haber,
       case when count(jel.id) = 0 then 'se puede desactivar' else 'TIENE MOVIMIENTOS' end as veredicto
  from public.plan_cuentas pc
  join public.empresa_config e on e.id = pc.empresa_id
  left join public.journal_entry_lines jel on jel.account_id = pc.id
 where pc.activo
   and upper(pc.nombre) in (
     select upper(p2.nombre) from public.plan_cuentas p2
      where p2.empresa_id = pc.empresa_id and p2.activo
      group by upper(p2.nombre) having count(*) > 1)
 group by e.nombre_comercial, upper(pc.nombre), pc.codigo
 order by e.nombre_comercial, concepto, pc.codigo;

-- C2) Duplicados que quedaron SIN resolver (los dos códigos con movimientos)
select e.nombre_comercial, upper(pc.nombre) as concepto,
       string_agg(pc.codigo || ' (' || (select count(*) from public.journal_entry_lines l where l.account_id = pc.id) || ' movs)', ' | ' order by pc.codigo) as codigos
  from public.plan_cuentas pc
  join public.empresa_config e on e.id = pc.empresa_id
 where pc.activo
 group by e.nombre_comercial, pc.empresa_id, upper(pc.nombre)
having count(*) > 1
 order by e.nombre_comercial, concepto;

-- C3) Cuentas desactivadas por duplicadas
select e.nombre_comercial, pc.codigo, pc.nombre
  from public.plan_cuentas pc
  join public.empresa_config e on e.id = pc.empresa_id
 where not pc.activo
 order by e.nombre_comercial, pc.codigo;

-- D) Cuentas creadas por este script
select e.nombre_comercial, pc.codigo, pc.nombre, pc.moneda
  from public.plan_cuentas pc
  join public.empresa_config e on e.id = pc.empresa_id
 where pc.codigo in ('40172','40173','10112','44112')
 order by e.nombre_comercial, pc.codigo;
