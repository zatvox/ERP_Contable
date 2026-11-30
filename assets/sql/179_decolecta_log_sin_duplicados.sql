-- 179_decolecta_log_sin_duplicados.sql  (2026-11-26) — una consulta = una fila en el historial de Decolecta
-- Qué pasó: desde el 177 la Edge Function registra cada consulta en el servidor (con status_http y resultado).
--   Un navegador con la versión ANTERIOR del ERP en caché (ej. el de Cristian, T.C. del 26/11 11:50) además
--   registraba la misma consulta desde el navegador (sin status_http) → se contaba 2 veces.
-- Arreglo:
--   1) Las filas del navegador que duplican una del servidor (mismo tipo y N°, ±2 min) pasan a consumio = false.
--   2) Desde ahora el navegador SOLO puede insertar filas que no consumen (fuente 'contacto'); un ERP viejo en
--      caché ya no puede sumar créditos falsos. Lo que consume lo registra solo el servidor.
--   3) Se corrige el ajuste del ciclo actual para que el contador siga igual a Decolecta.

begin;

with dup as (
  update public.decolecta_consultas_log c
     set consumio = false,
         mensaje_error = coalesce(c.mensaje_error || ' · ', '') || 'Duplicado: el servidor ya registró esta consulta (navegador con versión anterior)'
   where c.status_http is null and c.consumio
     and exists (select 1 from public.decolecta_consultas_log s
                  where s.status_http is not null and s.tipo = c.tipo and s.numero = c.numero
                    and abs(extract(epoch from (s.created_at - c.created_at))) <= 120)
  returning c.created_at
), ciclo as (select public.decolecta_uso_ciclo(0) as u)
update public.decolecta_uso_ajuste a
   set ajuste_manual = a.ajuste_manual + (select count(*) from dup d, ciclo
                                           where d.created_at >= ((ciclo.u->>'desde')::date::timestamp at time zone 'America/Lima')),
       updated_at = now()
  from ciclo
 where a.periodo = ciclo.u->>'periodo';

-- Solo el servidor (service role) registra consultas que consumen
drop policy if exists decolecta_consultas_log_insert_auth on public.decolecta_consultas_log;
create policy decolecta_consultas_log_insert_auth on public.decolecta_consultas_log for insert to authenticated
  with check (consumio = false);

commit;

select public.decolecta_uso_ciclo(0) as ciclo,
       (select count(*) from public.decolecta_consultas_log where mensaje_error like '%Duplicado: el servidor%') as duplicados_marcados;
