-- 182_app_movil_pdf_cotizacion.sql  (2026-11-26) — App móvil: PDF de la cotización igual al de la web
-- La app arma el MISMO PDF que Ventas → Packing → 📄 PDF (cabecera de la empresa, logo, color, cuentas).
-- Un vendedor puede no tener permiso de leer `bancos` o todo `empresa_config` (RLS por rol). Esta función
-- entrega SOLO lo que va impreso en el PDF y SOLO de una empresa a la que el usuario tiene acceso.
--   movil_pdf_empresa(empresa_id) → { emisor: {...empresa_config}, cuentas: [ {banco, moneda, numero_cuenta, cci, tipo_cuenta} ] }
--   cuentas = las marcadas "Mostrar en PDF" en Perfil → Multiempresa → Cuentas para depósito (SQL 147), activas.

begin;

create or replace function public.movil_pdf_empresa(p_empresa int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if p_empresa is null or not (p_empresa = any ((select public.mx_empresas_ids())::int[]) or public.mx_es_superadmin()) then
    raise exception 'No tienes acceso a esta empresa' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'emisor', (select jsonb_build_object('id', e.id, 'codigo', e.codigo, 'razon_social', e.razon_social, 'nombre_comercial', e.nombre_comercial,
                                         'ruc', e.ruc, 'direccion', e.direccion, 'email', e.email, 'telefono', e.telefono, 'web', e.web,
                                         'logo_url', e.logo_url, 'logo_alto', e.logo_alto, 'logo_align', e.logo_align, 'color', e.color)
                 from public.empresa_config e where e.id = p_empresa),
    'cuentas', coalesce((select jsonb_agg(jsonb_build_object('banco', coalesce(nullif(b.banco, ''), b.nombre), 'moneda', b.moneda,
                                                            'numero_cuenta', b.numero_cuenta, 'cci', b.cci, 'tipo_cuenta', b.tipo_cuenta)
                                          order by b.moneda, b.banco)
                           from public.bancos b
                          where b.empresa_id = p_empresa and coalesce(b.mostrar_en_pdf, false) and coalesce(b.activo, true)), '[]'::jsonb)
  ) into r;
  return r;
end $$;

revoke all on function public.movil_pdf_empresa(int) from public, anon;
grant execute on function public.movil_pdf_empresa(int) to authenticated;

notify pgrst, 'reload schema';
commit;

-- Verificación: empresas y cuántas cuentas saldrían en el PDF
select e.id, e.codigo, (select count(*) from public.bancos b
                         where b.empresa_id = e.id and coalesce(b.mostrar_en_pdf, false) and coalesce(b.activo, true)) as cuentas_pdf
  from public.empresa_config e order by e.id;
