// ============================================================================
// Soporte de Genko — panel de incidencias (sólo desarrollador)
// ============================================================================
// Tabla operativa según project_estandar_diseno_tablas §2 y modal Ver/Editar
// según project_estandar_diseno_modales.
//
// Las incidencias son defectos DEL PRODUCTO, no datos de una empresa: la tabla
// no se aísla por tenant (SQL 221). El permiso vive en users.es_desarrollador,
// NO en users.role: cambiarle el rol a Luis le quitaría accesos en todo el ERP
// porque `role === 'admin'` está cableado en main.js, perfil.js y rrhh.js.
import { supabase } from '../supabase-client.js?v=39'
import { getCurrentUser } from '../auth-supabase.js?v=39'
import { getAdjuntos, getUrlAdjunto } from '../supabase-data.js?v=39'

const MODULOS = {
  dashboard: 'Dashboard', inventario: 'Inventario', compras: 'Compras', ventas: 'Ventas',
  crm: 'CRM', cobranzas: 'Cobranza y pagos', tesoreria: 'Tesorería', tareas: 'Tareas',
  rrhh: 'RRHH', costeo: 'Carpetas de Importación', contabilidad: 'Contabilidad',
  perfil: 'Configuración', soporte: 'Soporte', otro: 'Otro'
}

// El orden importa: es el flujo real y lo usa el botón "avanzar".
const ESTADOS = {
  nueva:      { label: 'Nueva',        color: '#6b7280', sig: 'analisis' },
  analisis:   { label: 'En análisis',  color: '#3b82f6', sig: 'desarrollo' },
  desarrollo: { label: 'En desarrollo', color: '#8b5cf6', sig: 'resuelta' },
  resuelta:   { label: 'Resuelta',     color: '#f59e0b', sig: 'verificada' },
  verificada: { label: 'Verificada',   color: '#10b981', sig: null },
  descartada: { label: 'Descartada',   color: '#4b5563', sig: null }
}
const SEVERIDADES = {
  bloqueante: { label: 'Bloqueante', color: '#dc2626' },
  alta:       { label: 'Alta',       color: '#f59e0b' },
  media:      { label: 'Media',      color: '#3b82f6' },
  baja:       { label: 'Baja',       color: '#6b7280' }
}
const TIPOS = { bug: '🐞 Bug', mejora: '✨ Mejora', consulta: '❓ Consulta' }

let _incidencias = []
let _incActual = null
let _orden = { col: 'reportado_en', dir: 'desc' }
let _incSnap = null       // estado del formulario al abrir la incidencia

const _huella = () => JSON.stringify([
  document.getElementById('incEstado')?.value,
  document.getElementById('incSeveridad')?.value,
  document.getElementById('incSolucion')?.value,
  document.getElementById('incNuevoCom')?.value
])

/** Cierra el detalle avisando si hay cambios sin guardar. Lo llama el botón
 *  «Cerrar», la ✕ del encabezado y el clic fuera del modal (main.js). */
window.cerrarIncidencia = function () {
  const com = document.getElementById('incNuevoCom')?.value.trim()
  const cambios = _incSnap !== null && _huella() !== _incSnap
  if (cambios && !confirm(
    'Tienes cambios sin guardar en esta incidencia' + (com ? ', incluido un comentario escrito' : '') + '.\n\n'
    + '¿Cerrar y perderlos?')) return
  _incSnap = null
  window.closeModal('modal-incidencia')
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const fecha = d => d ? new Date(d).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—'
const fechaHora = d => d ? new Date(d).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const badge = (txt, color) => `<span style="display:inline-block; padding:2px 8px; border-radius:11px; font-size:.72rem; font-weight:600; background:${color}22; color:${color}; border:1px solid ${color}55; white-space:nowrap;">${esc(txt)}</span>`

// ── Carga ───────────────────────────────────────────────────────────────────
async function cargar() {
  const { data, error } = await supabase
    .from('soporte_incidencias').select('*').order('reportado_en', { ascending: false })
  if (error) {
    console.error('soporte/cargar:', error)
    window.showToast?.(/relation .* does not exist/i.test(error.message)
      ? 'Falta correr assets/sql/221_soporte_incidencias.sql'
      : 'No se pudieron cargar las incidencias', 'danger')
    _incidencias = []
    return
  }
  _incidencias = data || []
}

// ── KPIs ────────────────────────────────────────────────────────────────────
function pintarKpis() {
  const abiertas = _incidencias.filter(i => !['verificada', 'descartada'].includes(i.estado))
  const bloq = abiertas.filter(i => i.severidad === 'bloqueante').length
  const porVerificar = _incidencias.filter(i => i.estado === 'resuelta').length
  const tile = (label, valor, sub, color) => `
    <div class="card" style="padding:14px 16px; margin:0;">
      <div style="font-size:.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${esc(label)}</div>
      <div style="font-size:1.7rem; font-weight:700; line-height:1.2; ${color ? `color:${color};` : ''}">${valor}</div>
      <div style="font-size:.75rem; color:var(--text-secondary);">${esc(sub)}</div>
    </div>`
  document.getElementById('sopKpis').innerHTML =
    tile('Abiertas', abiertas.length, 'sin cerrar', abiertas.length ? '' : '#10b981') +
    tile('Bloqueantes', bloq, 'frenan a alguien', bloq ? '#dc2626' : '#10b981') +
    tile('Por verificar', porVerificar, 'esperan al que reportó', porVerificar ? '#f59e0b' : '') +
    tile('Total', _incidencias.length, 'histórico', '')
}

// ── Tabla ───────────────────────────────────────────────────────────────────
const COLS = [
  { k: 'codigo', t: 'Código' }, { k: 'severidad', t: 'Sev.' }, { k: 'titulo', t: 'Título' },
  { k: 'modulo', t: 'Módulo' }, { k: 'tipo', t: 'Tipo' }, { k: 'estado', t: 'Estado' },
  { k: 'reportado_por_nombre', t: 'Reportó' }, { k: 'reportado_en', t: 'Fecha' }, { k: '_acc', t: '' }
]

window.ordenarIncidencias = function (col) {
  if (_orden.col === col) _orden.dir = _orden.dir === 'asc' ? 'desc' : 'asc'
  else _orden = { col, dir: 'asc' }
  window.renderIncidencias()
}

window.renderIncidencias = function () {
  const q = (document.getElementById('sopBuscar')?.value || '').toLowerCase().trim()
  const fe = document.getElementById('sopFiltroEstado')?.value ?? 'abiertas'
  const fs = document.getElementById('sopFiltroSeveridad')?.value || ''
  const fm = document.getElementById('sopFiltroModulo')?.value || ''

  let filas = _incidencias.filter(i => {
    if (fe === 'abiertas') { if (['verificada', 'descartada'].includes(i.estado)) return false }
    else if (fe && i.estado !== fe) return false
    if (fs && i.severidad !== fs) return false
    if (fm && i.modulo !== fm) return false
    if (q) {
      const txt = `${i.codigo} ${i.titulo} ${i.descripcion || ''} ${MODULOS[i.modulo] || i.modulo || ''} ${i.reportado_por_nombre || ''} ${i.referencia || ''}`.toLowerCase()
      if (!txt.includes(q)) return false
    }
    return true
  })

  // Severidad se ordena por gravedad real, no alfabéticamente: "alta" antes
  // que "bloqueante" en A-Z sería engañoso en una lista de bugs.
  const pesoSev = { bloqueante: 0, alta: 1, media: 2, baja: 3 }
  const pesoEst = Object.keys(ESTADOS).reduce((a, k, n) => (a[k] = n, a), {})
  filas.sort((a, b) => {
    const c = _orden.col
    let va, vb
    if (c === 'severidad') { va = pesoSev[a.severidad] ?? 9; vb = pesoSev[b.severidad] ?? 9 }
    else if (c === 'estado') { va = pesoEst[a.estado] ?? 9; vb = pesoEst[b.estado] ?? 9 }
    else { va = String(a[c] ?? '').toLowerCase(); vb = String(b[c] ?? '').toLowerCase() }
    return (va < vb ? -1 : va > vb ? 1 : 0) * (_orden.dir === 'asc' ? 1 : -1)
  })

  document.getElementById('sopThead').innerHTML = `<tr>${COLS.map(c => c.k === '_acc'
    ? '<th></th>'
    : `<th class="th-ordenable" onclick="window.ordenarIncidencias('${c.k}')">${esc(c.t)} ${_orden.col === c.k ? (_orden.dir === 'asc' ? '▲' : '▼') : '⇅'}</th>`).join('')}</tr>`

  document.getElementById('sopTbody').innerHTML = filas.length ? filas.map(i => {
    const e = ESTADOS[i.estado] || ESTADOS.nueva, s = SEVERIDADES[i.severidad] || SEVERIDADES.media
    return `<tr>
      <td><strong>${esc(i.codigo || '—')}</strong></td>
      <td>${badge(s.label, s.color)}</td>
      <td style="max-width:360px;"><div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${esc(i.titulo)}">${esc(i.titulo)}</div>
        ${i.referencia ? `<small style="color:var(--text-secondary);">${esc(i.referencia)}</small>` : ''}</td>
      <td>${esc(MODULOS[i.modulo] || i.modulo || '—')}</td>
      <td>${TIPOS[i.tipo] || esc(i.tipo)}</td>
      <td>${badge(e.label, e.color)}</td>
      <td>${esc(i.reportado_por_nombre || '—')}</td>
      <td style="white-space:nowrap;">${fecha(i.reportado_en)}</td>
      <td style="white-space:nowrap;">
        <button class="btn btn-small" onclick="window.verIncidencia(${i.id})" title="Ver detalle">👁</button>
        <button class="btn btn-small btn-danger" onclick="window.conCarga(this, () => window.eliminarIncidencia(${i.id}), 'Eliminando…')" title="Eliminar">✕</button>
      </td>
    </tr>`
  }).join('') : `<tr><td colspan="${COLS.length}" style="text-align:center; padding:28px; color:var(--text-secondary);">
      ${_incidencias.length ? 'Ninguna incidencia con esos filtros.' : 'Sin incidencias todavía. El botón 🐞 de cada pantalla las crea solo.'}</td></tr>`

  // El filtro de módulos se arma del dato real, no de la constante: así no
  // ofrece módulos de los que nadie reportó nunca.
  const selM = document.getElementById('sopFiltroModulo')
  const mods = [...new Set(_incidencias.map(i => i.modulo).filter(Boolean))].sort()
  if (selM && selM.dataset.firma !== mods.join('|')) {
    const v = selM.value
    selM.innerHTML = '<option value="">Todos los módulos</option>' +
      mods.map(m => `<option value="${esc(m)}">${esc(MODULOS[m] || m)}</option>`).join('')
    selM.value = v
    selM.dataset.firma = mods.join('|')
  }
  pintarKpis()
}

// ── Detalle ─────────────────────────────────────────────────────────────────
window.verIncidencia = async function (id) {
  const i = _incidencias.find(x => x.id === id)
  if (!i) return
  _incActual = i
  const e = ESTADOS[i.estado] || ESTADOS.nueva, s = SEVERIDADES[i.severidad] || SEVERIDADES.media

  document.getElementById('incTitulo').innerHTML = `${esc(i.codigo)} · ${esc(i.titulo)}`

  const ctx = i.contexto || {}
  const consola = Array.isArray(ctx.consola) ? ctx.consola : []

  document.getElementById('incCuerpo').innerHTML = `
    <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid ${e.color}; margin-bottom:16px;">
      <div style="font-size:.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${TIPOS[i.tipo] || esc(i.tipo)} · ${esc(MODULOS[i.modulo] || i.modulo || 'Sin módulo')}</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${esc(i.titulo)}</div>
      <div style="font-size:.85rem; color:var(--text-secondary); margin-top:4px;">
        ${badge(e.label, e.color)} ${badge(s.label, s.color)}
        · Reportó <strong>${esc(i.reportado_por_nombre || '—')}</strong> el ${fechaHora(i.reportado_en)}
        ${i.referencia ? ` · Ref: <strong>${esc(i.referencia)}</strong>` : ''}
      </div>
    </div>

    ${i.descripcion ? `<div style="margin-bottom:16px;">
      <strong style="display:block; margin-bottom:4px; font-size:.9rem;">📝 Descripción</strong>
      <div style="white-space:pre-wrap; line-height:1.6; font-size:.9rem;">${esc(i.descripcion)}</div>
    </div>` : ''}

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:16px;">
      <div class="form-group">
        <label>Estado</label>
        <select id="incEstado">${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}" ${i.estado === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      </div>
      <div class="form-group">
        <label>Severidad</label>
        <select id="incSeveridad">${Object.entries(SEVERIDADES).map(([k, v]) => `<option value="${k}" ${i.severidad === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      </div>
    </div>

    <div class="form-group" style="margin-bottom:16px;">
      <label>Solución / diagnóstico</label>
      <textarea id="incSolucion" rows="14" style="min-height:260px; resize:vertical; font-family:inherit; line-height:1.55;" placeholder="Causa raíz, qué se cambió y en qué archivo.">${esc(i.solucion || '')}</textarea>
    </div>

    <div id="incAdjuntos" style="margin-bottom:16px;"></div>

    ${(ctx.url || consola.length) ? `
    <details style="margin-bottom:16px; background:var(--bg-secondary); border-radius:var(--radius-md); padding:10px 14px;">
      <summary style="cursor:pointer; font-size:.85rem; font-weight:600;">🔧 Contexto técnico${consola.length ? ` · ${consola.length} error(es)` : ''}</summary>
      <div style="font-size:.78rem; color:var(--text-secondary); margin-top:10px; line-height:1.7;">
        ${ctx.url ? `<div><b>URL:</b> ${esc(ctx.url)}</div>` : ''}
        ${ctx.empresa_nombre ? `<div><b>Empresa:</b> ${esc(ctx.empresa_nombre)}</div>` : ''}
        ${ctx.pantalla ? `<div><b>Pantalla:</b> ${esc(ctx.pantalla)}</div>` : ''}
        ${ctx.navegador ? `<div style="word-break:break-all;"><b>Navegador:</b> ${esc(ctx.navegador)}</div>` : ''}
        ${consola.length ? `<div style="margin-top:8px;"><b>Consola:</b><pre style="white-space:pre-wrap; font-size:.72rem; margin:4px 0 0; max-height:180px; overflow:auto;">${consola.map(c => esc(`[${(c.t || '').slice(11, 19)}] ${c.msg}`)).join('\n')}</pre></div>` : ''}
      </div>
    </details>` : ''}

    <div>
      <strong style="display:block; margin-bottom:8px; font-size:.9rem;">💬 Seguimiento</strong>
      <div id="incComentarios" style="margin-bottom:10px;"></div>
      <div style="display:flex; gap:8px; align-items:flex-start;">
        <textarea id="incNuevoCom" rows="2" placeholder="Agregar un comentario…" style="flex:1;"></textarea>
        <button class="btn btn-small" onclick="window.conCarga(this, window.agregarComentarioIncidencia, 'Enviando…')">Enviar</button>
      </div>
      <label style="font-size:.78rem; color:var(--text-secondary); display:flex; align-items:center; gap:6px; margin-top:6px;">
        <input type="checkbox" id="incComInterno"> Nota interna (no la ve quien reportó)
      </label>
    </div>`

  const sig = e.sig
  document.getElementById('incPie').innerHTML = `
    <button class="btn" onclick="window.cerrarIncidencia()">Cerrar</button>
    ${sig ? `<button class="btn btn-secondary" onclick="window.conCarga(this, () => window.avanzarIncidencia('${sig}'), 'Guardando…')">➡ Pasar a ${ESTADOS[sig].label}</button>` : ''}
    <button class="btn btn-primary" onclick="window.conCarga(this, window.guardarIncidencia, 'Guardando…')">💾 Guardar</button>`

  window.openModal('modal-incidencia')
  // Huella de lo que había al abrir, para avisar si se cierra con cambios.
  _incSnap = _huella()
  _pintarComentarios(id)
  _pintarAdjuntos(id)
}

async function _pintarAdjuntos(id) {
  const cont = document.getElementById('incAdjuntos')
  if (!cont) return
  try {
    const adjs = await getAdjuntos('incidencia', id)
    if (!adjs?.length) { cont.innerHTML = ''; return }
    const urls = await Promise.all(adjs.map(a => getUrlAdjunto(a.path).catch(() => null)))
    cont.innerHTML = `<strong style="display:block; margin-bottom:6px; font-size:.9rem;">📎 Capturas (${adjs.length})</strong>
      <div style="display:flex; flex-wrap:wrap; gap:8px;">${adjs.map((a, n) => urls[n]
        ? `<a href="${esc(urls[n])}" target="_blank" rel="noopener" style="display:block; border:1px solid var(--border-color); border-radius:7px; overflow:hidden; width:120px;">
             <img src="${esc(urls[n])}" alt="captura" style="width:100%; height:80px; object-fit:cover; display:block;" onerror="this.parentElement.innerHTML='📄 Ver archivo'">
           </a>`
        : '').join('')}</div>`
  } catch { cont.innerHTML = '' }
}

async function _pintarComentarios(id) {
  const cont = document.getElementById('incComentarios')
  if (!cont) return
  const { data } = await supabase.from('soporte_comentarios')
    .select('*').eq('incidencia_id', id).order('creado_en', { ascending: true })
  cont.innerHTML = (data || []).length ? data.map(c => `
    <div style="padding:8px 11px; border-radius:7px; margin-bottom:6px; background:${c.es_interno ? 'rgba(245,158,11,.10)' : 'var(--bg-secondary)'}; ${c.es_interno ? 'border-left:3px solid #f59e0b;' : ''}">
      <div style="font-size:.74rem; color:var(--text-secondary);">
        <strong>${esc(c.autor_nombre || 'Alguien')}</strong> · ${fechaHora(c.creado_en)}${c.es_interno ? ' · nota interna' : ''}
      </div>
      <div style="font-size:.88rem; white-space:pre-wrap; line-height:1.5; margin-top:2px;">${esc(c.texto)}</div>
    </div>`).join('')
    : '<div style="font-size:.82rem; color:var(--text-secondary);">Sin comentarios todavía.</div>'
}

window.agregarComentarioIncidencia = async function () {
  const txt = document.getElementById('incNuevoCom')?.value.trim()
  if (!txt || !_incActual) return
  const u = getCurrentUser()
  const { error } = await supabase.from('soporte_comentarios').insert({
    incidencia_id: _incActual.id, texto: txt,
    autor_id: u?.db_id || null, autor_nombre: u?.nombre || u?.email || 'Desarrollador',
    es_interno: !!document.getElementById('incComInterno')?.checked
  })
  if (error) { console.error(error); window.showToast?.('No se pudo guardar el comentario', 'danger'); return }
  document.getElementById('incNuevoCom').value = ''
  _incSnap = _huella()
  await _pintarComentarios(_incActual.id)
}

async function _guardar(cambios) {
  if (!_incActual) return false
  const { error } = await supabase.from('soporte_incidencias').update(cambios).eq('id', _incActual.id)
  if (error) { console.error('guardarIncidencia:', error); window.showToast?.('No se pudo guardar: ' + error.message, 'danger'); return false }
  await cargar()
  window.renderIncidencias()
  return true
}

window.guardarIncidencia = async function () {
  const ok = await _guardar({
    estado: document.getElementById('incEstado').value,
    severidad: document.getElementById('incSeveridad').value,
    solucion: document.getElementById('incSolucion').value.trim() || null
  })
  if (ok) { _incSnap = null; window.closeModal('modal-incidencia'); window.showToast?.('Incidencia actualizada', 'success') }
}

window.avanzarIncidencia = async function (nuevo) {
  // Se guarda también lo editado en pantalla: pasar de estado sin arrastrar la
  // solución recién escrita la perdería.
  const ok = await _guardar({
    estado: nuevo,
    severidad: document.getElementById('incSeveridad').value,
    solucion: document.getElementById('incSolucion').value.trim() || null
  })
  if (ok) { _incSnap = null; window.closeModal('modal-incidencia'); window.showToast?.(`Pasó a ${ESTADOS[nuevo].label}`, 'success') }
}

window.eliminarIncidencia = async function (id) {
  const i = _incidencias.find(x => x.id === id)
  if (!i) return
  if (!confirm(`¿Eliminar ${i.codigo} "${i.titulo}"?\n\nSe borran también sus comentarios. No se puede deshacer.`)) return
  const { error } = await supabase.from('soporte_incidencias').delete().eq('id', id)
  if (error) { console.error(error); window.showToast?.('No se pudo eliminar', 'danger'); return }
  await cargar(); window.renderIncidencias()
  window.showToast?.('Incidencia eliminada', 'success')
}

// ── Alta manual ─────────────────────────────────────────────────────────────
window.nuevaIncidencia = function () {
  const sel = document.getElementById('niModulo')
  sel.innerHTML = '<option value="">— Sin módulo —</option>' +
    Object.entries(MODULOS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')
  for (const id of ['niTitulo', 'niDesc', 'niReporta', 'niRef']) document.getElementById(id).value = ''
  document.getElementById('niTipo').value = 'bug'
  document.getElementById('niSeveridad').value = 'media'
  document.getElementById('niOrigen').value = 'manual'
  window.openModal('modal-nueva-incidencia')
  document.getElementById('niTitulo').focus()
}

window.guardarNuevaIncidencia = async function () {
  const titulo = document.getElementById('niTitulo').value.trim()
  if (!titulo) { document.getElementById('niTitulo').focus(); window.showToast?.('El título es obligatorio', 'warning'); return }
  const u = getCurrentUser()
  const { error } = await supabase.from('soporte_incidencias').insert({
    titulo,
    descripcion: document.getElementById('niDesc').value.trim() || null,
    modulo: document.getElementById('niModulo').value || null,
    tipo: document.getElementById('niTipo').value,
    severidad: document.getElementById('niSeveridad').value,
    origen: document.getElementById('niOrigen').value,
    referencia: document.getElementById('niRef').value.trim() || null,
    // Quien reporta puede ser alguien sin cuenta (llegó por WhatsApp): el
    // nombre va igual aunque no haya user al que apuntar.
    reportado_por: u?.db_id || null,
    reportado_por_nombre: document.getElementById('niReporta').value.trim() || u?.nombre || 'Manual',
    tenant_id: u?.tenant_id ?? null
  })
  if (error) { console.error(error); window.showToast?.('No se pudo crear: ' + error.message, 'danger'); return }
  window.closeModal('modal-nueva-incidencia')
  await cargar(); window.renderIncidencias()
  window.showToast?.('Incidencia creada', 'success')
}

// ── Exportar ────────────────────────────────────────────────────────────────
window.exportarIncidencias = function () {
  const filas = [...document.querySelectorAll('#sopTabla tr')].map(tr =>
    [...tr.querySelectorAll('th,td')].slice(0, -1).map(td => `"${td.innerText.replace(/"/g, '""').replace(/\s+/g, ' ').trim()}"`).join(','))
  const blob = new Blob(['\uFEFF' + filas.join('\n')], { type: 'text/csv;charset=utf-8;' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `incidencias_${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

// ── Arranque ────────────────────────────────────────────────────────────────
async function iniciar(intentos = 0) {
  const u = getCurrentUser()
  if (!u) { if (intentos < 40) setTimeout(() => iniciar(intentos + 1), 150); return }
  if (!u.es_desarrollador) {
    document.getElementById('sopSinPermiso').style.display = ''
    return
  }
  document.getElementById('sopRoot').style.display = ''
  await cargar()
  window.renderIncidencias()
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => iniciar())
else iniciar()
