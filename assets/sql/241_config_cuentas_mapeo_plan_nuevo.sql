-- 241_config_cuentas_mapeo_plan_nuevo.sql  (2026-12-30)
-- Conecta cada proceso del ERP con su cuenta del PLAN NUEVO de 6 dígitos, y deja
-- una LISTA DE REVISIÓN con lo que no se puede decidir sin el contador.
--
-- POR QUÉ EXISTE
--   El motor de asientos no conoce códigos: pide "la cuenta de cxc_cliente del
--   módulo ventas" y config_cuentas le responde con el código. Al cambiar el
--   plan, esta tabla es lo único que hay que reapuntar — el código no se toca.
--
-- CÓMO SE USA EN OTRA EMPRESA
--   Cambiar v_empresa abajo y volver a correrlo. El plan de ANDINA, DELTA,
--   JHIRO, BENJI y RAMA es el mismo, así que el mapeo vale para todas.
--
-- QUÉ NO HACE
--   No borra ni desactiva cuentas, no toca asientos y no inventa cuentas: si un
--   código no está en el plan de la empresa, esa clave queda EN REVISIÓN con su
--   nota, en vez de apuntar a cualquier cosa.
--
-- VERIFICACIÓN: el SELECT del final lista lo que quedó en revisión. Con la lista
-- en 0, el motor está listo para generar asientos.

begin;

-- ══ 1) Columnas de revisión ════════════════════════════════════════════════
alter table public.config_cuentas add column if not exists revisar boolean not null default false;
alter table public.config_cuentas add column if not exists nota    text;

comment on column public.config_cuentas.revisar is
  'true = la cuenta no está decidida; el contador tiene que elegirla. El motor avisa y no genera el asiento.';
comment on column public.config_cuentas.nota is
  'Por qué va a esa cuenta, o qué hay que decidir si está en revisión.';

-- ══ 2) El mapeo ════════════════════════════════════════════════════════════
do $$
declare
  v_empresa  int := 5;            -- ← ANDINA. Cambiar para aplicarlo a otra empresa.
  r          record;
  v_existe   boolean;
  v_existeU  boolean;

  -- modulo, clave, cuenta PEN, cuenta USD, por qué va ahí
  v_mapa text[][] := array[
    -- ─── VENTAS ────────────────────────────────────────────────────────────
    -- Factura de venta: CxC al Debe contra Ventas + IGV al Haber.
    ['ventas','cxc_cliente',        '121211','121212','Lo que el cliente debe por comprobantes ya emitidos. PCGE 1212; la 1211 es "no emitidas" y no corresponde a una factura girada.'],
    ['ventas','ventas_mercaderia',  '701111',null,    'Ingreso por venta de mercaderías a terceros (PCGE 7011). Relacionadas van en 7012.'],
    ['ventas','igv_ventas',         '401111',null,    'IGV de cuenta propia: el mismo código recibe el débito fiscal de ventas y el crédito fiscal de compras.'],
    ['ventas','anticipo_cliente',   '122111','122112','Anticipo cobrado antes de devengar el ingreso. PCGE 122 (pasivo por contrato), NO 44x, que son cuentas con accionistas.'],
    ['ventas','costo_ventas',       '691111',null,    'Costo de ventas de mercaderías - terceros (PCGE 6911), contra la salida de existencias.'],
    ['ventas','salida_existencias', '201111',null,    'Mercaderías al costo. Es la que se abona cuando sale el stock.'],

    -- ─── COMPRAS ───────────────────────────────────────────────────────────
    ['compras','cxp_proveedor',     '421211','421212','Lo que se debe al proveedor por comprobantes recibidos. PCGE 4212 "emitidas"; la 4211 es para las que todavía no llegaron.'],
    ['compras','compras_mercaderia','601111',null,    'Compra de mercaderías (PCGE 6011). El elemento 6 recibe la compra; el 20 la recibe vía la 61.'],
    ['compras','igv_compras',       '401111',null,    'Crédito fiscal. Misma cuenta que el IGV de ventas: la 40111 es de cuenta propia y neta ambos lados.'],
    ['compras','honorarios_rh',     '632111',null,    'Honorarios de asesoría administrativa (PCGE 6321).'],
    ['compras','rh_por_pagar',      '424111','424112','Honorarios por pagar al profesional independiente (PCGE 424).'],
    ['compras','retencion_4ta',     '401721',null,    'Renta de 4ta categoría retenida al recibo por honorarios (PCGE 40172).'],
    ['compras','percepcion_igv',    '401131',null,    'IGV - Régimen de percepciones (PCGE 40113), cuando el proveedor percibe.'],
    ['compras','existencias',       '201111',null,    'Mercaderías al costo: donde entra el stock comprado.'],
    ['compras','variacion_existencias','611111',null, 'Variación de mercaderías (PCGE 6111): el puente entre la compra del elemento 6 y la existencia del 20.'],

    -- ─── COBRANZAS Y PAGOS ─────────────────────────────────────────────────
    ['cobranzas','banco_default',   '104111','104112','Cuenta corriente operativa por defecto. Si hay varias, el cobro elige la suya; esta es el respaldo.'],
    ['cobranzas','caja',            '101111','101112','Caja en efectivo.'],
    ['cobranzas','letras_por_cobrar','123111','123112','Letras en cartera (PCGE 1231), antes de descontarlas o mandarlas a cobranza.'],
    ['cobranzas','retencion_igv_cliente','401141',null,'IGV - Régimen de retenciones (PCGE 40114): lo que el cliente agente de retención descuenta al pagar.'],
    ['cobranzas','dif_cambio_ganancia','776111',null, 'Ganancia por diferencia de cambio sobre activos monetarios (PCGE 7761).'],
    ['cobranzas','dif_cambio_perdida','676111',null,  'Pérdida por diferencia de cambio sobre activos monetarios (PCGE 6761).'],
    ['cobranzas','redondeo_gasto',  '659311',null,    'Otros gastos de gestión: absorbe el céntimo cuando el cobro no cuadra por redondeo.'],
    ['cobranzas','redondeo_ingreso','759911',null,    'Otros ingresos de gestión: el mismo caso con signo contrario.'],

    -- ─── TESORERÍA ─────────────────────────────────────────────────────────
    ['tesoreria','caja_chica',      '102111','102112','Fondos fijos (PCGE 102): la caja chica con monto asignado, distinta de la caja general.'],
    ['tesoreria','transferencia_transito','103111','103112','Efectivo en tránsito (PCGE 103): la plata que salió de un banco y todavía no llegó al otro.'],
    ['tesoreria','gastos_varios',   '659311',null,    'Otros gastos de gestión, para el gasto de tesorería sin cuenta específica.'],

    -- ─── IMPORTACIONES ─────────────────────────────────────────────────────
    ['importaciones','derechos_aduana','609131',null, 'Derechos aduaneros como costo vinculado a la compra (PCGE 6091): van AL COSTO, no a gasto.'],
    ['importaciones','existencias_transito','281111',null,'Mercaderías por recibir (PCGE 2811): el stock embarcado que todavía no llegó al almacén.'],
    ['importaciones','igv_importacion','401151',null, 'IGV de importaciones (PCGE 40115), separado del IGV de cuenta propia porque se paga en aduana.'],

    -- ─── RRHH ──────────────────────────────────────────────────────────────
    ['rrhh','sueldos',              '621111',null,    'Sueldos y salarios del personal (PCGE 6211).'],
    ['rrhh','remuneraciones_pagar', '411111',null,    'Sueldos y salarios por pagar (PCGE 4111).'],
    ['rrhh','essalud',              '627111',null,    'Régimen de prestaciones de salud: el aporte del empleador es GASTO (PCGE 6271).'],
    ['rrhh','essalud_por_pagar',    '403111',null,    'EsSalud por pagar (PCGE 40311).'],
    ['rrhh','onp',                  '403211',null,    'ONP por pagar (PCGE 40321). La AFP es otra cuenta (417) porque es una institución distinta, no un tributo.'],
    ['rrhh','renta_5ta',            '401731',null,    'Renta de 5ta categoría retenida al trabajador (PCGE 40173).']
  ];

  -- Lo que NO se puede decidir sin el contador
  v_revisar text[][] := array[
    ['ventas','devolucion_ventas',
     'El PCGE usa 709 "Devoluciones sobre ventas", pero el plan solo trae 7096 "Devoluciones esperadas" (provisión NIIF 15), 70971 "Descuentos" y 70972 "Bonificaciones". Falta la cuenta de la devolución efectiva: o se agrega, o se decide usar 709611.'],
    ['compras','servicios_terceros',
     'Es la cuenta por defecto de una compra de servicio sin cuenta de gasto propia. El grupo 639 "Otros servicios prestados por terceros" solo tiene hojas específicas (gastos bancarios, laboratorio, estacionamiento, información y sistemas): no hay una genérica. Decidir cuál usar o agregar una.']
  ];
begin
  if not exists (select 1 from public.empresa_config where id = v_empresa) then
    raise exception 'No existe la empresa %', v_empresa;
  end if;

  -- 2a) Las decididas
  for i in 1 .. array_length(v_mapa, 1) loop
    select exists(select 1 from public.plan_cuentas
                   where empresa_id = v_empresa and codigo = v_mapa[i][3] and activo)
      into v_existe;
    select v_mapa[i][4] is null or exists(select 1 from public.plan_cuentas
                   where empresa_id = v_empresa and codigo = v_mapa[i][4] and activo)
      into v_existeU;

    if v_existe and v_existeU then
      update public.config_cuentas
         set cuenta_codigo = v_mapa[i][3],
             cuenta_codigo_usd = v_mapa[i][4],
             revisar = false,
             nota = v_mapa[i][5],
             updated_at = now()
       where empresa_id = v_empresa and modulo = v_mapa[i][1] and clave = v_mapa[i][2];
    else
      -- El código no está en el plan de ESTA empresa: a revisión, nunca a ciegas.
      update public.config_cuentas
         set revisar = true,
             nota = format('La cuenta %s%s no está en el plan de esta empresa. %s',
                           v_mapa[i][3],
                           case when v_mapa[i][4] is not null then ' / '||v_mapa[i][4] else '' end,
                           v_mapa[i][5]),
             updated_at = now()
       where empresa_id = v_empresa and modulo = v_mapa[i][1] and clave = v_mapa[i][2];
    end if;
  end loop;

  -- 2b) Las que dependen de una decisión contable
  for i in 1 .. array_length(v_revisar, 1) loop
    update public.config_cuentas
       set revisar = true, nota = v_revisar[i][3], updated_at = now()
     where empresa_id = v_empresa and modulo = v_revisar[i][1] and clave = v_revisar[i][2];
  end loop;
end $$;

commit;

-- ══ VERIFICACIÓN — la lista de revisión ════════════════════════════════════
select set_config('app.tenant_id','2',false);

select modulo, clave, etiqueta, cuenta_codigo, cuenta_codigo_usd, nota
  from public.config_cuentas
 where empresa_id = 5 and revisar
 order by modulo, clave;

-- Resumen: con "por_revisar" en 0 el motor está listo.
select count(*) filter (where not revisar)                      as listas,
       count(*) filter (where revisar)                          as por_revisar,
       count(*) filter (where cuenta_codigo is null)            as sin_cuenta
  from public.config_cuentas
 where empresa_id = 5;
