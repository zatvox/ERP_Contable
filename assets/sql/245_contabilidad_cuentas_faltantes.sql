-- ============================================================================
-- 245_contabilidad_cuentas_faltantes.sql            PARTE 2 de 2 · 01-01-2027
-- ----------------------------------------------------------------------------
-- Crea las cuentas que el plan entregado no trae, apunta el motor y corrige
-- dos cuentas que cuelgan de un padre inexistente. Correr DESPUÉS del 244.
--
-- POR QUÉ ESTAS DOS CUENTAS
--   · Devolución efectiva de venta: el plan trae 7096 DEVOLUCIONES ESPERADAS
--     (la provisión NIIF 15, no la devolución real), 70971 DESCUENTOS y 70972
--     BONIFICACIONES. Faltaba la devolución que de verdad ocurre. PCGE la
--     ubica en 7091, espejo de la 701 que ya se usa para el ingreso.
--   · Servicio de tercero sin cuenta propia: el grupo 639 solo trae hojas
--     específicas (gastos bancarios, laboratorio, información y sistemas,
--     estacionamiento). Se crea la genérica bajo 6399, grupo que el plan ya
--     usa implícitamente con la 639902.
--
-- ⚠ CÓMO SE RELLENAN LAS COLUMNAS OBLIGATORIAS
--   plan_cuentas tiene SEIS columnas NOT NULL sin default: codigo, nombre,
--   tipo, nivel, grupo_reporte, subgrupo, subgrupo_fino y naturaleza_saldo
--   (esta última con CHECK que acepta solo 'deudor' / 'acreedor' — en
--   masculino). Y sus valores NO son derivables del código: la rama 639 usa
--   códigos en subgrupo ('63' / '6391') mientras la 70 usa texto
--   ('Ingresos' / 'Ventas'). Por eso cada cuenta nueva COPIA esos campos de
--   una cuenta hermana real del mismo grupo, en el propio INSERT. Así nunca
--   hay un momento con NULL y los valores son los que la contadora ya usa.
--
-- TENANT: el INSERT dispara fn_erp_audit() → audit_logs → mx_tenant_default().
-- Se fija el tenant de cada empresa dentro de la transacción.
--
-- Idempotente: las cuentas que ya existan se saltan.
-- ============================================================================

begin;

do $$
declare
  r_emp record;
  -- Cambiar a 1 el día que producción reciba el plan nuevo, a conciencia.
  v_tenant_destino constant int := 2;   -- tenant de prueba
begin
  -- SOLO EL TENANT DE PRUEBA. La versión anterior filtraba por "tiene la
  -- cuenta 701111", y las empresas de producción también la tienen: el script
  -- entró a JHIRO, BENJI y RAMA y hubo que revertirlo (SQL 247). Producción
  -- recibe el plan nuevo recién cuando el motor esté afinado, y será una
  -- corrida aparte y consciente, no un efecto lateral de un filtro amplio.
  for r_emp in
    select distinct pc.empresa_id,
           coalesce(ec.tenant_id, 1) as tenant
      from public.plan_cuentas pc
      join public.empresa_config ec on ec.id = pc.empresa_id
     where pc.codigo = '701111'
       and ec.tenant_id = v_tenant_destino
  loop
    perform set_config('app.tenant_id', r_emp.tenant::text, true);

    -- Cada fila nueva hereda tipo, categoría, grupo y naturaleza de su
    -- hermana. subgrupo_fino se fija aparte porque identifica la rama nueva.
    insert into public.plan_cuentas
      (empresa_id, codigo, nombre, codigo_padre, nivel, moneda, activo,
       tipo, categoria_balance, grupo_reporte, subgrupo, subgrupo_fino,
       naturaleza_saldo, permite_conciliacion)
    select r_emp.empresa_id, n.codigo, n.nombre, n.padre, length(n.codigo),
           'PEN', true,
           g.tipo, g.categoria_balance, g.grupo_reporte, g.subgrupo, n.subfino,
           g.naturaleza_saldo, false
      from (values
        -- codigo  , nombre                             , padre  , hermana , subfino
        ('7091'    , 'MERCADERÍAS - VENTA LOCAL'        , '709'  , '701111', '7091'),
        ('70911'   , 'TERCEROS'                         , '7091' , '701111', '7091'),
        ('709111'  , 'TERCEROS'                         , '70911', '701111', '7091'),
        ('6399'    , 'OTROS SERVICIOS'                  , '639'  , '639111', '6399'),
        ('63991'   , 'OTROS SERVICIOS'                  , '6399' , '639111', '6399'),
        ('639911'  , 'OTROS SERVICIOS DE TERCEROS'      , '63991', '639111', '6399')
      ) as n(codigo, nombre, padre, hermana, subfino)
      join public.plan_cuentas g
        on g.empresa_id = r_emp.empresa_id and g.codigo = n.hermana
     where not exists (
       select 1 from public.plan_cuentas x
        where x.empresa_id = r_emp.empresa_id and x.codigo = n.codigo);

    -- Apuntar el motor a las cuentas nuevas y sacarlas de la lista de revisión
    update public.config_cuentas
       set cuenta_codigo = '709111', revisar = false,
           nota = 'Resuelta 01-01-2027: PCGE 7091, espejo de la 701111 del ingreso.',
           updated_at = now()
     where empresa_id = r_emp.empresa_id
       and modulo = 'ventas' and clave = 'devolucion_ventas';

    update public.config_cuentas
       set cuenta_codigo = '639911', revisar = false,
           nota = 'Resuelta 01-01-2027: generica bajo 6399, grupo que el plan ya usaba con la 639902.',
           updated_at = now()
     where empresa_id = r_emp.empresa_id
       and modulo = 'compras' and clave = 'servicios_terceros';
  end loop;
end $$;


-- ── Dos cuentas que cuelgan de un padre inexistente ─────────────────────────
-- (también acotado al tenant de prueba, por lo mismo)
-- No bloquean nada, pero dejan huecos en el árbol y descuadran los subtotales
-- por nivel. Se reapuntan al grupo que les corresponde.
do $$
declare r record;
begin
  for r in
    select coalesce(ec.tenant_id, 1) as tenant, array_agg(pc.id) as ids
      from public.plan_cuentas pc
      left join public.empresa_config ec on ec.id = pc.empresa_id
      join public.empresa_config e2 on e2.id = pc.empresa_id and e2.tenant_id = 2
     where (pc.codigo = '632108' and pc.codigo_padre is distinct from '63291')
        or (pc.codigo = '639902' and pc.codigo_padre is distinct from '63991')
     group by coalesce(ec.tenant_id, 1)
  loop
    perform set_config('app.tenant_id', r.tenant::text, true);
    update public.plan_cuentas
       set codigo_padre = case when codigo = '632108' then '63291' else '63991' end
     where id = any(r.ids);
  end loop;
end $$;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN — ninguna fila debe decir REVISAR
-- ════════════════════════════════════════════════════════════════════════════

select * from (

  select 1 as orden, 'Cuentas' as bloque,
         'Empresa ' || empresa_id || ' · de las 6 nuevas existen' as chequeo,
         count(*)::text as valor,
         case when count(*) = 6 then 'OK' else 'REVISAR' end as estado
    from public.plan_cuentas
   where codigo in ('7091','70911','709111','6399','63991','639911')
   group by empresa_id

  union all
  select 2, 'Cuentas', 'Nuevas con alguna columna obligatoria vacía', count(*)::text,
         case when count(*) = 0 then 'OK' else 'REVISAR' end
    from public.plan_cuentas
   where codigo in ('7091','70911','709111','6399','63991','639911')
     and (tipo is null or grupo_reporte is null or subgrupo is null
          or subgrupo_fino is null or naturaleza_saldo is null)

  union all
  select 3, 'Motor', 'Claves aún en revisión (debe ser 0)', count(*)::text,
         case when count(*) = 0 then 'OK' else 'REVISAR' end
    from public.config_cuentas where revisar

  union all
  select 4, 'Motor', 'Empresa ' || empresa_id || ' · ' || clave, cuenta_codigo, 'info'
    from public.config_cuentas
   where clave in ('devolucion_ventas','servicios_terceros')

  union all
  -- Informativo: cuántas cuentas quedan colgando de un padre que no existe.
  -- En ANDINA hay ~67, casi todas del plan VIEJO que convive con el nuevo
  -- (las 143 que no se desactivaron). No lo arregla este script.
  select 5, 'Árbol', 'Empresa ' || h.empresa_id || ' · cuentas con padre inexistente',
         count(*)::text, 'info'
    from public.plan_cuentas h
   where h.codigo_padre is not null
     and not exists (select 1 from public.plan_cuentas p
                      where p.empresa_id = h.empresa_id and p.codigo = h.codigo_padre)
   group by h.empresa_id

  union all
  select 6, 'Muestra', codigo || ' ' || left(nombre, 26),
         tipo || ' · ' || naturaleza_saldo || ' · ' || subgrupo || '/' || subgrupo_fino, 'info'
    from public.plan_cuentas
   where codigo in ('709111','639911') and empresa_id = 5

) v order by orden, chequeo;
