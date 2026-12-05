  -- ============================================================================
  -- 197_contabilidad_C0b_mapeo_cuentas_reales.sql   (2026-12-04)
  -- Ajusta config_cuentas al PLAN REAL de cada empresa.
  --
  -- Por qué hace falta: el seed del 195 trajo los códigos "de manual" del PCGE
  -- (1212, 7011, 4212…), pero tu plan usa su propio detalle (12111, 70111,
  -- 42121…). Por eso el semáforo salió todo en "no_existe": no es que falten
  -- cuentas, es que el seed apuntaba a códigos que tu plan no usa.
  --
  -- Cómo resuelve cada cuenta, en orden:
  --   1) Si el código configurado YA existe en el plan de esa empresa → no se toca.
  --   2) Si no, busca dentro de la FAMILIA correcta (ej. "la cuenta por cobrar
  --      está en el 121") y elige la que YA SE ESTÁ USANDO: la que tiene más
  --      movimientos en los asientos. Los datos mandan sobre la teoría.
  --   3) Si ninguna tiene movimientos, elige la de código más corto de la familia.
  --   4) Si la familia no existe en el plan, la deja vacía y la reporta.
  --
  -- Nada de esto es definitivo: todo queda editable en
  -- Contabilidad → Configuración → Cuentas por módulo.
  --
  -- OJO: sin tablas temporales. El editor de Supabase confirma cada statement por
  -- separado, así que un `create temporary table ... on commit drop` desaparece
  -- antes de que el bloque DO llegue a usarlo. El mapa va dentro del propio DO.
  --
  -- Idempotente. Requiere el 195.
  -- ============================================================================
  select set_config('app.tenant_id', '1', false);

  do $$
  declare
    -- modulo | clave | familias candidatas separadas por coma, en orden de preferencia
    mapa constant text[][] := array[
      array['ventas','cxc_cliente',             '1212,1211,121'],
      array['ventas','ventas_mercaderia',       '7011,701,70'],
      array['ventas','igv_ventas',              '40111,4011,401'],
      array['ventas','anticipo_cliente',        '1221,122,12'],
      array['ventas','devolucion_ventas',       '7411,741,74'],
      array['ventas','costo_ventas',            '6911,691,69'],
      array['ventas','salida_existencias',      '2011,201,20'],
      array['compras','cxp_proveedor',          '4212,4211,421,42'],
      array['compras','compras_mercaderia',     '6011,601,60'],
      array['compras','igv_compras',            '40111,4011,401'],
      array['compras','existencias',            '2011,201,20'],
      array['compras','variacion_existencias',  '6111,611,61'],
      array['compras','servicios_terceros',     '6391,639,63'],
      array['compras','honorarios_rh',          '6321,632,63'],
      array['compras','rh_por_pagar',           '4241,424,42'],
      array['compras','retencion_4ta',          '40172,4017,401'],
      array['compras','percepcion_igv',         '40113,4011,401'],
      array['cobranzas','banco_default',        '1041,104,10'],
      array['cobranzas','caja',                 '1011,101,10'],
      array['cobranzas','retencion_igv_cliente','401141,40114,4011'],
      array['cobranzas','letras_por_cobrar',    '1233,123,12'],
      array['cobranzas','dif_cambio_ganancia',  '77611,7761,776,77'],
      array['cobranzas','dif_cambio_perdida',   '67611,6761,676,67'],
      array['cobranzas','redondeo_ingreso',     '7599,759,75'],
      array['cobranzas','redondeo_gasto',       '6599,659,65'],
      array['tesoreria','gastos_varios',        '6391,639,63'],
      array['tesoreria','caja_chica',           '1012,101,10'],
      array['tesoreria','transferencia_transito','1031,103,10'],
      array['importaciones','existencias_transito','2811,281,28'],
      array['importaciones','derechos_aduana',  '6091,609,60'],
      array['importaciones','igv_importacion',  '40111,4011,401'],
      array['rrhh','sueldos',                   '6211,621,62'],
      array['rrhh','essalud',                   '6271,627,62'],
      array['rrhh','onp',                       '40321,4032,403'],
      array['rrhh','renta_5ta',                 '40173,4017,401'],
      array['rrhh','remuneraciones_pagar',      '4111,411,41']
    ];
    c         record;
    i         int;
    p         text;
    v_fams    text;
    v_elegida text;
  begin
    for c in
      select cc.id, cc.empresa_id, cc.modulo, cc.clave
        from public.config_cuentas cc
      where cc.activo
        and not exists (select 1 from public.plan_cuentas pc
                          where pc.empresa_id = cc.empresa_id
                            and pc.codigo = cc.cuenta_codigo
                            and pc.activo)
    loop
      v_fams := null;
      for i in 1 .. array_length(mapa, 1) loop
        if mapa[i][1] = c.modulo and mapa[i][2] = c.clave then
          v_fams := mapa[i][3];
          exit;
        end if;
      end loop;

      v_elegida := null;
      if v_fams is not null then
        foreach p in array string_to_array(v_fams, ',') loop
          select pc.codigo into v_elegida
            from public.plan_cuentas pc
            left join public.journal_entry_lines jel on jel.account_id = pc.id
          where pc.empresa_id = c.empresa_id
            and pc.activo
            and pc.codigo like p || '%'
          group by pc.codigo
          order by count(jel.id) desc, length(pc.codigo) asc, pc.codigo asc
          limit 1;
          exit when v_elegida is not null;
        end loop;
      end if;

      update public.config_cuentas
        set cuenta_codigo = v_elegida,       -- null = sin resolver, sale en el semáforo
            updated_at    = now()
      where id = c.id;
    end loop;
  end $$;

  -- ════════════════════════════════════════════════════════════════════════════
  -- VERIFICACIÓN — revisa esta tabla con tu contadora antes de generar asientos
  -- ════════════════════════════════════════════════════════════════════════════
  select e.nombre_comercial, v.modulo, v.clave, v.etiqueta,
        v.cuenta_codigo, v.cuenta_nombre, v.estado, v.obligatoria
    from public.v_config_cuentas_estado v
    join public.empresa_config e on e.id = v.empresa_id
  order by e.nombre_comercial, v.modulo, v.clave;

  select 'cuentas obligatorias aun sin resolver' as control, count(*) as filas
    from public.v_config_cuentas_estado
  where obligatoria and estado <> 'ok';
