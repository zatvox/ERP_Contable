-- ============================================================================
-- 247_revertir_produccion.sql                                      01-01-2027
-- ----------------------------------------------------------------------------
-- DEVUELVE JHIRO, BENJI y RAMA (empresas 1, 2, 3) AL ESTADO PREVIO.
--
-- QUÉ PASÓ
-- El script 245 recorría "las empresas que tienen la cuenta 701111" para crear
-- las cuentas faltantes. Esa condición no excluye el tenant de producción: las
-- tres empresas del tenant 1 también tienen 701111, así que entraron al bucle.
-- Debió acotarse al tenant de prueba. Las pruebas del motor van en ANDINA y
-- DELTA; producción recibe el plan nuevo recién cuando el motor esté afinado.
--
-- QUÉ SE TOCÓ (15 cambios, 5 por empresa)
--   · 3 INSERT  · 7091, 70911, 709111 — creadas, SIN movimientos
--   · 2 UPDATE  · 632108 y 639902 reapuntadas de padre
--   · config_cuentas · devolucion_ventas y servicios_terceros
--
-- QUÉ SE REVIERTE Y CON QUÉ CERTEZA
--   BLOQUE 1 · padres — valores EXACTOS, recuperados de audit_logs:
--               632108: 6321 (no 63291)   ·   639902: 6394 (no 63991)
--   BLOQUE 2 · cuentas nuevas — se borran. El script verifica primero que no
--               tengan movimientos y ABORTA si alguna los tiene.
--   BLOQUE 3 · config_cuentas — ⚠ RECONSTRUIDO POR INFERENCIA, no recuperado.
--               Esa tabla NO tiene trigger de auditoría, así que el valor
--               anterior se perdió. Se restaura a 707111 y 632108 porque:
--                 · es lo que tenía ANDINA antes del cambio, y las cuatro
--                   empresas comparten el mismo set de 37 claves
--                 · ambas cuentas existen en las tres empresas
--                   (707111 "Descuentos Concedidos", 632108 "SERVICIOS VARIOS")
--               CONFIRMAR ANTES DE CORRER. Si tenían otra cosa, cambiar los
--               dos valores marcados abajo.
--
-- TENANT: los cambios disparan fn_erp_audit(). Se fija el tenant 1.
-- ============================================================================

begin;

select set_config('app.tenant_id', '1', true);

-- ── Seguro: si alguna de las 3 cuentas tiene movimientos, no se borra nada ──
do $$
declare v_mov int;
begin
  select count(*) into v_mov
    from public.journal_entry_lines jel
    join public.plan_cuentas pc on pc.id = jel.account_id
   where pc.empresa_id in (1,2,3)
     and pc.codigo in ('7091','70911','709111');
  if v_mov > 0 then
    raise exception 'ABORTADO: las cuentas a borrar tienen % movimiento(s). Revisar a mano.', v_mov;
  end if;
end $$;


-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 1 · Padres, a su valor original (de audit_logs)
-- ════════════════════════════════════════════════════════════════════════════

update public.plan_cuentas
   set codigo_padre = '6321'
 where empresa_id in (1,2,3) and codigo = '632108'
   and codigo_padre is distinct from '6321';

update public.plan_cuentas
   set codigo_padre = '6394'
 where empresa_id in (1,2,3) and codigo = '639902'
   and codigo_padre is distinct from '6394';


-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 2 · Config del motor
-- ════════════════════════════════════════════════════════════════════════════
-- ⚠ Los dos códigos de abajo son INFERIDOS (ver cabecera). Ajustar si hacía
--   falta otra cuenta.

update public.config_cuentas
   set cuenta_codigo = '707111',          -- ⚠ inferido
       revisar = false,
       nota = 'Revertido 01-01-2027 al valor previo a la prueba del tenant 2.',
       updated_at = now()
 where empresa_id in (1,2,3) and modulo = 'ventas' and clave = 'devolucion_ventas';

update public.config_cuentas
   set cuenta_codigo = '632108',          -- ⚠ inferido
       revisar = false,
       nota = 'Revertido 01-01-2027 al valor previo a la prueba del tenant 2.',
       updated_at = now()
 where empresa_id in (1,2,3) and modulo = 'compras' and clave = 'servicios_terceros';


-- ════════════════════════════════════════════════════════════════════════════
-- BLOQUE 3 · Borrar las 3 cuentas creadas por error
-- ════════════════════════════════════════════════════════════════════════════
-- Sin movimientos (verificado arriba). De hijo a padre, para no dejar huérfanos.

delete from public.plan_cuentas where empresa_id in (1,2,3) and codigo = '709111';
delete from public.plan_cuentas where empresa_id in (1,2,3) and codigo = '70911';
delete from public.plan_cuentas where empresa_id in (1,2,3) and codigo = '7091';

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- VERIFICACIÓN — ninguna fila debe decir REVISAR
-- ════════════════════════════════════════════════════════════════════════════
-- Nota: el subdiario de journal_entries NO se revierte. Es una columna nueva
-- que solo agrega información y no cambia ningún importe; cuando producción
-- reciba el plan nuevo la va a necesitar igual.

select * from (

  select 1 as orden, 'Producción' as bloque,
         'Cuentas de prueba que quedan en empresas 1-3' as chequeo,
         count(*)::text as valor,
         case when count(*) = 0 then 'OK' else 'REVISAR' end as estado
    from public.plan_cuentas
   where empresa_id in (1,2,3)
     and codigo in ('7091','70911','709111','6399','63991','639911')

  union all
  select 2, 'Producción', 'Empresa ' || empresa_id || ' · ' || codigo || ' padre',
         codigo_padre, 'info'
    from public.plan_cuentas
   where empresa_id in (1,2,3) and codigo in ('632108','639902')

  union all
  select 3, 'Producción', 'Empresa ' || empresa_id || ' · ' || clave,
         cuenta_codigo || case when revisar then ' [EN REVISIÓN]' else '' end, 'info'
    from public.config_cuentas
   where empresa_id in (1,2,3)
     and clave in ('devolucion_ventas','servicios_terceros')

  union all
  select 4, 'Producción', 'Claves apuntando a cuentas inexistentes', count(*)::text,
         case when count(*) = 0 then 'OK' else 'REVISAR' end
    from public.config_cuentas cc
   where cc.empresa_id in (1,2,3) and cc.cuenta_codigo is not null
     and not exists (select 1 from public.plan_cuentas pc
                      where pc.empresa_id = cc.empresa_id and pc.codigo = cc.cuenta_codigo)

  union all
  -- El tenant de prueba NO se toca: ahí las cuentas deben seguir existiendo.
  select 5, 'Prueba (intacto)', 'Empresa ' || empresa_id || ' · de las 6 nuevas',
         count(*)::text,
         case when count(*) = 6 then 'OK' else 'REVISAR' end
    from public.plan_cuentas
   where empresa_id in (5,6)
     and codigo in ('7091','70911','709111','6399','63991','639911')
   group by empresa_id

) v order by orden, chequeo;
