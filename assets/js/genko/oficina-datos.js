// Datos reales para la oficina. Solo el desarrollador (RLS + users.es_desarrollador).
import { supabase } from '../supabase-client.js?v=67'
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { montarOficina } from './oficina.js?v=67'

const api = {
  async datos() {
    const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10)
    const [a, b] = await Promise.all([
      supabase.from('soporte_incidencias').select('id, codigo, titulo, estado, severidad').order('reportado_en', { ascending: false }).limit(500),
      supabase.from('genko_chat').select('id, pregunta, sin_respuesta, util, creado_en').eq('tipo', 'chat').order('creado_en', { ascending: false }).limit(300),
    ])
    const aviso = a.error ? 'No se leyeron los tickets (¿SQL 221?): ' + a.error.message : b.error ? 'Falta correr assets/sql/232_genko_ia.sql' : ''
    const k = await supabase.from('genko_kpis').select('*').limit(1) // SQL 235
    return {
      kpi: k.data?.[0] || null,
      aviso,
      incidencias: a.data || [],
      preguntas: (b.data || []).map(p => ({ ...p, hoy: new Date(new Date(p.creado_en) - 5 * 3600e3).toISOString().slice(0, 10) === hoy })),
    }
  },
  async borrador(id) {
    const { data, error } = await supabase.functions.invoke('genko-soporte', { body: { borrador_de: id } })
    return error ? null : data
  },
}

const raiz = document.getElementById('oficina')
let n = 0
const espera = () => {
  const u = getCurrentUser()
  if (u) return u.es_desarrollador ? montarOficina(raiz, api) : (raiz.innerHTML = '<p>🔒 Solo para el desarrollador del sistema.</p>')
  if (++n < 40) setTimeout(espera, 150); else raiz.innerHTML = '<p>Inicia sesión en el ERP para ver la oficina. <a href="index.html">Ir al inicio</a></p>'
}
espera()
