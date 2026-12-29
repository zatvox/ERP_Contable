-- ============================================================================
-- 234 · INC-0011 — PK-000253 (BENJI): cliente BRUNO PALOMINO → PAL & MODA E.I.R.L.
-- Autorizado por Luis (usuario desarrollador). Revisado el 28/12: el PK está en
-- borrador, sin ventas, cuentas por cobrar, cobros ni kardex.
-- Si ya no cumple esas condiciones, NO cambia nada.
-- ============================================================================
select set_config('app.tenant_id', '1', false);

update public.packing p
   set contact_id = 446
 where p.id = 170 and p.numero = 'PK-000253' and p.contact_id = 1180 and p.estado = 'borrador'
   and not exists (select 1 from public.ventas v where v.packing_id = p.id);

update public.contacts set contacto_asociado_id = 1180
 where id = 446 and contacto_asociado_id is distinct from 1180;

-- Verificación: debe mostrar PAL & MODA y, como asociado, BRUNO PALOMINO
select p.numero, p.estado, p.total, c.nombre as cliente, a.nombre as contacto_asociado
  from public.packing p
  join public.contacts c on c.id = p.contact_id
  left join public.contacts a on a.id = c.contacto_asociado_id
 where p.id = 170;
