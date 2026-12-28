// ============================================================================
// auditoria-log.js — Visor del log de cambios (SQL 219)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
// Pestaña Configuración → 🗂️ Auditoría. Es una pestaña APARTE de "Mi
// Actividad" a propósito: esa muestra lo que hizo EL USUARIO que mira, y esta
// muestra todo lo que pasó en el sistema. Mezclarlas confundiría dos preguntas
// distintas ("¿qué hice yo?" vs "¿quién tocó esto?").
//
// La tabla auditoria_cambios puede crecer mucho: NO se baja entera. Se
// consulta con filtros y límite en el servidor, y se pagina.
import { supabase } from './supabase-client.js?v=34'
import { registrarColumnas, colStyle } from './col-menu.js?v=34'
import { showToast } from './helpers.js?v=34'

const POR_PAGINA = 100
let _pagina = 1
let _filas = []
let _total = 0

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

registrarColumnas('auditoria', [
  { key: 'fecha',   label: 'Fecha y hora' },
  { key: 'usuario', label: 'Usuario' },
  { key: 'accion',  label: 'Acción' },
  { key: 'tabla',   label: 'Tabla' },
  { key: 'registro', label: 'Registro' },
  { key: 'origen',  label: 'Origen' },
  { key: 'cambios', label: 'Qué cambió' }
])

const BADGE = { INSERT: 'success', UPDATE: 'warning', DELETE: 'danger' }
const VERBO = { INSERT: 'Creó', UPDATE: 'Editó', DELETE: 'Eliminó' }

function _fechaHora(iso) {
  if (!iso) return '-'
  const d = new Date(iso)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// Resumen legible de los cambios. En UPDATE el trigger guarda
// {campo:{antes,despues}} — se muestran los primeros campos y el resto en el
// tooltip, mismo criterio que _formatearListaLotes en resumen-stock.
function _resumenCambios(f) {
  if (f.accion === 'DELETE') return '<span style="color:var(--text-secondary);">fila completa (ver detalle)</span>'
  if (f.accion === 'INSERT') return '<span style="color:var(--text-secondary);">registro nuevo</span>'
  const c = f.datos_antes || {}
  const claves = Object.keys(c)
  if (!claves.length) return '-'
  const corto = v => { const s = v === null || v === undefined ? '∅' : String(typeof v === 'object' ? JSON.stringify(v) : v); return s.length > 24 ? s.slice(0, 24) + '…' : s }
  const texto = claves.slice(0, 3).map(k => `${k}: ${corto(c[k]?.antes)} → ${corto(c[k]?.despues)}`).join(' · ')
  const todo = claves.map(k => `${k}: ${corto(c[k]?.antes)} → ${corto(c[k]?.despues)}`).join('\n')
  return `<span title="${_esc(todo)}">${_esc(texto)}${claves.length > 3 ? ` <small>(+${claves.length - 3})</small>` : ''}</span>`
}

async function _consultar() {
  const fTabla   = document.getElementById('audLogTabla')?.value || ''
  const fAccion  = document.getElementById('audLogAccion')?.value || ''
  const fDesde   = document.getElementById('audLogDesde')?.value || ''
  const fHasta   = document.getElementById('audLogHasta')?.value || ''
  const fTexto   = (document.getElementById('audLogBuscar')?.value || '').trim()

  let q = supabase.from('auditoria_cambios').select('*', { count: 'exact' })
  if (fTabla)  q = q.eq('tabla', fTabla)
  if (fAccion) q = q.eq('accion', fAccion)
  if (fDesde)  q = q.gte('fecha_hora', `${fDesde}T00:00:00`)
  if (fHasta)  q = q.lte('fecha_hora', `${fHasta}T23:59:59`)
  if (fTexto)  q = q.or(`usuario_nombre.ilike.%${fTexto}%,origen.ilike.%${fTexto}%`)

  const desde = (_pagina - 1) * POR_PAGINA
  const { data, error, count } = await q
    .order('fecha_hora', { ascending: false })
    .range(desde, desde + POR_PAGINA - 1)
  if (error) throw error
  _filas = data || []
  _total = count || 0
}

export async function renderAuditoria(containerId = 'perfil-auditoria-container') {
  const host = document.getElementById(containerId)
  if (!host) return
  if (!host.dataset.montado) {
    host.dataset.montado = '1'
    host.innerHTML = `
      <div class="card">
        <div class="card-header"><h3 class="card-title">Log de cambios del sistema</h3></div>
        <div style="padding:12px 16px; display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end;">
          <div class="form-group" style="flex:1; min-width:200px;">
            <label>Buscar</label>
            <input type="text" id="audLogBuscar" placeholder="Usuario u origen..." oninput="window._audLogFiltrar()">
          </div>
          <div class="form-group"><label>Tabla</label><select id="audLogTabla" onchange="window._audLogFiltrar()"><option value="">Todas</option></select></div>
          <div class="form-group"><label>Acción</label>
            <select id="audLogAccion" onchange="window._audLogFiltrar()">
              <option value="">Todas</option><option value="INSERT">Creó</option>
              <option value="UPDATE">Editó</option><option value="DELETE">Eliminó</option>
            </select></div>
          <div class="form-group"><label>Desde</label><input type="date" id="audLogDesde" onchange="window._audLogFiltrar()"></div>
          <div class="form-group"><label>Hasta</label><input type="date" id="audLogHasta" onchange="window._audLogFiltrar()"></div>
        </div>
        <div id="audLogTabla-cont" class="table-container"><p class="reporte-vacio">Cargando...</p></div>
      </div>`
    // El filtro de tabla se llena con lo que REALMENTE hay en el log, no con
    // una lista fija que habría que mantener en paralelo al SQL 219.
    try {
      const { data } = await supabase.from('auditoria_cambios').select('tabla').limit(2000)
      const tablas = [...new Set((data || []).map(r => r.tabla))].sort()
      const sel = document.getElementById('audLogTabla')
      if (sel) sel.innerHTML = '<option value="">Todas</option>' + tablas.map(t => `<option value="${_esc(t)}">${_esc(t)}</option>`).join('')
    } catch { /* el filtro queda solo con "Todas" */ }
  }

  const cont = document.getElementById('audLogTabla-cont')
  try {
    await _consultar()
  } catch (e) {
    console.error('renderAuditoria:', e)
    cont.innerHTML = `<p class="reporte-vacio">No se pudo leer el log: ${_esc(e.message)}<br><small>¿Corriste el SQL 219_auditoria_cambios.sql?</small></p>`
    return
  }

  if (!_filas.length) {
    cont.innerHTML = '<p class="reporte-vacio">Sin movimientos con esos filtros.</p>'
    return
  }

  const paginas = Math.max(1, Math.ceil(_total / POR_PAGINA))
  const pag = `<div style="display:flex; justify-content:space-between; align-items:center; padding:12px 16px;">
      <span style="color:var(--text-secondary); font-size:.85rem;">Mostrando ${(_pagina - 1) * POR_PAGINA + 1}–${(_pagina - 1) * POR_PAGINA + _filas.length} de ${_total}</span>
      <div style="display:flex; gap:8px; align-items:center;">
        <button class="btn btn-small btn-secondary" onclick="window._audLogPagina(-1)" ${_pagina <= 1 ? 'disabled' : ''}>← Anterior</button>
        <span style="font-size:.85rem;">Página ${_pagina} de ${paginas}</span>
        <button class="btn btn-small btn-secondary" onclick="window._audLogPagina(1)" ${_pagina >= paginas ? 'disabled' : ''}>Siguiente →</button>
      </div></div>`

  cont.innerHTML = pag + `
    <table>
      <thead><tr>
        <th data-col-tabla="auditoria" data-col="fecha"${colStyle('auditoria','fecha')}>Fecha y hora</th>
        <th data-col-tabla="auditoria" data-col="usuario"${colStyle('auditoria','usuario')}>Usuario</th>
        <th data-col-tabla="auditoria" data-col="accion"${colStyle('auditoria','accion')}>Acción</th>
        <th data-col-tabla="auditoria" data-col="tabla"${colStyle('auditoria','tabla')}>Tabla</th>
        <th data-col-tabla="auditoria" data-col="registro"${colStyle('auditoria','registro')}>Registro</th>
        <th data-col-tabla="auditoria" data-col="origen"${colStyle('auditoria','origen')}>Origen</th>
        <th data-col-tabla="auditoria" data-col="cambios"${colStyle('auditoria','cambios')}>Qué cambió</th>
      </tr></thead>
      <tbody>${_filas.map(f => `<tr>
        <td data-col-tabla="auditoria" data-col="fecha"${colStyle('auditoria','fecha')}>${_fechaHora(f.fecha_hora)}</td>
        <td data-col-tabla="auditoria" data-col="usuario"${colStyle('auditoria','usuario')}>${_esc(f.usuario_nombre || 'sistema')}</td>
        <td data-col-tabla="auditoria" data-col="accion"${colStyle('auditoria','accion')}><span class="badge badge-${BADGE[f.accion] || 'secondary'}">${VERBO[f.accion] || f.accion}</span></td>
        <td data-col-tabla="auditoria" data-col="tabla"${colStyle('auditoria','tabla')}>${_esc(f.tabla)}</td>
        <td data-col-tabla="auditoria" data-col="registro"${colStyle('auditoria','registro')}>#${f.registro_id ?? '-'}</td>
        <td data-col-tabla="auditoria" data-col="origen"${colStyle('auditoria','origen')}>${_esc(f.origen || '-')}</td>
        <td data-col-tabla="auditoria" data-col="cambios"${colStyle('auditoria','cambios')}>${_resumenCambios(f)}</td>
      </tr>`).join('')}</tbody>
    </table>` + pag
}

window._audLogFiltrar = async function () { _pagina = 1; await renderAuditoria() }
window._audLogPagina  = async function (d) { _pagina = Math.max(1, _pagina + d); await renderAuditoria() }

// Registro explícito en el log, para operaciones que el trigger NO cubre.
// Caso concreto: `kardex` queda fuera de la auditoría automática (ya es su
// propio historial y auditarlo duplicaría cada venta), pero una corrección
// masiva sobre kardex SÍ tiene que dejar rastro. Una entrada que resume toda
// la operación es además más útil que 100 entradas fila por fila.
export async function registrarAuditoria({ tabla, registroId = null, accion = 'UPDATE', antes = null, despues = null, origen }) {
  try {
    const { data: u } = await supabase.auth.getUser()
    let usuarioId = null, usuarioNombre = 'sistema'
    if (u?.user?.id) {
      const { data: fila } = await supabase.from('users').select('id, nombre').eq('auth_id', u.user.id).limit(1)
      if (fila?.[0]) { usuarioId = fila[0].id; usuarioNombre = fila[0].nombre }
    }
    const { error } = await supabase.from('auditoria_cambios').insert([{
      tabla, registro_id: registroId, accion,
      usuario_id: usuarioId, usuario_nombre: usuarioNombre,
      datos_antes: antes, datos_despues: despues, origen
    }])
    if (error) throw error
    return true
  } catch (e) {
    console.error('registrarAuditoria:', e)
    return false
  }
}
