// Adaptador real de Genko: Supabase (tickets, chat) y Edge Function `genko-soporte`.
import { supabase } from '../supabase-client.js?v=48'
import { getCurrentUser } from '../auth-supabase.js?v=48'
import { montarGenko } from './widget.js?v=48'
import * as consultas from './consultas.js?v=48'

export const api = {
  usuario: () => getCurrentUser()?.nombre || '',
  consultas,
  async preguntar(body) {
    const { data, error } = await supabase.functions.invoke('genko-soporte', { body })
    if (error) { console.warn('genko-soporte:', error.message); return null }
    return data?.error ? null : data
  },
  valorar: (id, ok) => supabase.rpc('genko_valorar', { p_id: id, p_ok: ok }).then(() => {}, () => {}),
  async misTickets() {
    const u = getCurrentUser()
    const { data, error } = await supabase.from('soporte_incidencias')
      .select('id, codigo, titulo, estado, solucion').eq('reportado_por', u?.db_id || 0)
      .order('reportado_en', { ascending: false }).limit(30)
    return { data: data || [], error: error?.message }
  },
  async verificar(id) {
    const { data, error } = await supabase.from('soporte_incidencias')
      .update({ estado: 'verificada', verificada_por: getCurrentUser()?.db_id || null }).eq('id', id).select('id')
    return { error: error?.message || (data?.length ? null : 'sin permiso') }
  },
  reportar: pre => window.abrirReportarProblema(pre)
}

export function iniciarGenko() {
  const pagina = (location.pathname.split('/').pop() || '').replace('.html', '') || 'dashboard'
  const modulo = pagina === 'costeo-importaciones' ? 'costeo' : pagina
  consultas.aplicarEnlace()
  let intentos = 0
  const revisar = () => {
    if (getCurrentUser()) return montarGenko(api, { pagina: modulo })
    if (++intentos < 40) setTimeout(revisar, 150)
  }
  revisar()
}
