// ============================================================================
// shared/contacto-asociado.js — La persona de contacto de un cliente
// ----------------------------------------------------------------------------
// `contacts.contacto_asociado_id` apunta a otro contacto: la persona con la
// que realmente se habla en esa empresa. En el día a día la oficina dice
// "lo de David", no "GRUPO TEXTIL D&D E.I.R.L.", así que todo buscador de
// clientes debe encontrar la empresa escribiendo el nombre de la persona.
//
// El Map lo arma getContacts() (supabase-data.js) en window.__asocContactos,
// para no re-consultar la tabla en cada buscador. Si todavía no cargó, estas
// funciones devuelven '' y el buscador sigue funcionando como antes.
// ============================================================================

/** Nombre de la persona de contacto de ese cliente, o '' si no tiene. */
export function asociadoDe(contactId) {
  if (contactId == null) return ''
  try { return window.__asocContactos?.get(String(contactId)) || '' } catch (_) { return '' }
}

/** Para concatenar en un texto buscable: ' DAVID MESTANZA' o ''. */
export function textoAsociado(contactId) {
  const n = asociadoDe(contactId)
  return n ? ' ' + n : ''
}
