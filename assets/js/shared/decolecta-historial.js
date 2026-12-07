// ============================================================================
// shared/decolecta-historial.js — Historial auditable de consultas Decolecta (SQL 177)
// Configuración (cualquier módulo) → APIs externas → «📜 Historial de consultas».
//  · Ciclo real de la cuenta (día de corte en decolecta_config, hoy 3).
//  · Cada fila = una consulta: gastó crédito (api) o se resolvió gratis (caché / contacto existente).
//  · Sincronizar: si Decolecta muestra otro número, se ajusta el contador del ciclo.
// ============================================================================
import { supabase } from '../supabase-client.js?v=23'
import { showToast } from '../helpers.js?v=23'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const _fh = iso => new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const _fd = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
const TIPO = { ruc: 'RUC', dni: 'DNI', tc: 'T.C.' }
const MOD = m => ({ perfil: 'Configuración', ventas: 'Ventas', compras: 'Compras', cobranzas: 'Cobranzas', dashboard: 'Dashboard', crm: 'CRM', inventario: 'Inventario', tesoreria: 'Tesorería', 'costeo-importaciones': 'Importaciones' }[m] || m || '—')

let _ov = null, _offset = 0, _filas = [], _uso = null

function _css() {
  if (document.getElementById('dch-css')) return
  const st = document.createElement('style')
  st.id = 'dch-css'
  st.textContent = `
  .dch-ov { position: fixed; inset: 0; z-index: 9500; background: rgba(10,15,36,.55); display: flex; align-items: flex-start; justify-content: center; padding: 4vh 12px; overflow: auto; }
  .dch { width: min(1100px, 100%); background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 14px; box-shadow: 0 20px 50px rgba(0,0,0,.3); }
  .dch-cab { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--border-color); position: sticky; top: 0; background: var(--bg-primary); border-radius: 14px 14px 0 0; z-index: 1; }
  .dch-cab h3 { margin: 0; flex: 1; font-size: 1.1rem; }
  .dch-x { background: none; border: none; font-size: 1.4rem; cursor: pointer; color: var(--text-secondary); }
  .dch-body { padding: 16px 18px 20px; display: grid; gap: 14px; }
  .dch-fila { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .dch-fila select { width: auto !important; min-width: 150px; flex: 0 0 auto; } .dch-fila input[type=search] { width: auto !important; }
  .dch-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .dch-kpi { border: 1px solid var(--border-color); border-radius: 10px; padding: 10px 12px; background: var(--bg-secondary); }
  .dch-kpi small { display: block; font-size: .7rem; text-transform: uppercase; letter-spacing: .05em; color: var(--text-secondary); }
  .dch-kpi b { font-size: 1.35rem; font-variant-numeric: tabular-nums; }
  .dch-kpi span { display: block; font-size: .75rem; color: var(--text-secondary); }
  .dch-chip { border: 1px solid var(--border-color); background: var(--bg-primary); color: var(--text-primary); border-radius: 999px; padding: 5px 12px; cursor: pointer; font-size: .82rem; }
  .dch-chip.on { background: var(--color-primary); border-color: var(--color-primary); color: #fff; }
  body.dark-mode .dch-chip.on { background: var(--color-info); border-color: var(--color-info); }
  .dch-tabla-wrap { max-height: 52vh; overflow: auto; border: 1px solid var(--border-color); border-radius: 10px; }
  .dch table { width: 100%; border-collapse: collapse; font-size: .84rem; }
  .dch th { position: sticky; top: 0; background: var(--bg-secondary); text-align: left; padding: 8px 10px; font-size: .72rem; text-transform: uppercase; letter-spacing: .04em; color: var(--text-secondary); border-bottom: 1px solid var(--border-color); }
  .dch td { padding: 7px 10px; border-bottom: 1px solid var(--border-color); vertical-align: top; }
  .dch td small { color: var(--text-secondary); }
  .dch-b { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: .72rem; font-weight: 700; white-space: nowrap; }
  .dch-b.gasto { background: rgba(239,68,68,.14); color: #b91c1c; } body.dark-mode .dch-b.gasto { color: #fca5a5; }
  .dch-b.gratis { background: rgba(16,185,129,.15); color: #047857; } body.dark-mode .dch-b.gratis { color: #6ee7b7; }
  .dch-b.err { background: rgba(245,158,11,.16); color: #b45309; } body.dark-mode .dch-b.err { color: #fbbf24; }
  .dch-rep { color: var(--color-danger); font-weight: 700; }
  .dch-sync { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: .85rem; color: var(--text-secondary); }
  .dch-sync input { width: 90px; }
  .dch-vacio { padding: 30px; text-align: center; color: var(--text-secondary); }`
  document.head.appendChild(st)
}

export async function abrirHistorialDecolecta() {
  _css()
  _ov?.remove()
  _offset = 0
  _ov = document.createElement('div')
  _ov.className = 'dch-ov'
  _ov.innerHTML = `<div class="dch" role="dialog" aria-label="Historial de consultas Decolecta">
    <div class="dch-cab"><h3>📜 Historial de consultas Decolecta</h3>
      <button class="btn btn-secondary btn-small" id="dchCsv">⬇ Exportar CSV</button>
      <button class="dch-x" id="dchX" aria-label="Cerrar">✕</button></div>
    <div class="dch-body">
      <div class="dch-fila" id="dchCiclos">
        <button class="dch-chip on" data-o="0">Ciclo actual</button><button class="dch-chip" data-o="1">Ciclo anterior</button><button class="dch-chip" data-o="2">Hace 2 ciclos</button>
        <span id="dchRango" style="font-size:.85rem;color:var(--text-secondary);"></span>
      </div>
      <div class="dch-kpis" id="dchKpis"></div>
      <div class="dch-sync" id="dchSync"></div>
      <div class="dch-fila">
        <select id="dchTipo"><option value="">Todo tipo</option><option value="ruc">RUC</option><option value="dni">DNI</option><option value="tc">T.C.</option></select>
        <select id="dchFuente"><option value="">Todas</option><option value="gasto">Gastó crédito</option><option value="gratis">Sin gastar (caché / contacto)</option><option value="rep">Pagadas repetidas</option><option value="err">Con error</option></select>
        <input type="search" id="dchQ" placeholder="Buscar N°, nombre, usuario…" style="flex:1; min-width:200px;">
      </div>
      <div class="dch-tabla-wrap" id="dchTabla"><div class="dch-vacio">Cargando…</div></div>
    </div></div>`
  document.body.appendChild(_ov)
  const cerrar = () => { _ov?.remove(); _ov = null }
  _ov.querySelector('#dchX').onclick = cerrar
  _ov.addEventListener('click', e => { if (e.target === _ov) cerrar() })
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { cerrar(); document.removeEventListener('keydown', esc) } })
  _ov.querySelector('#dchCiclos').addEventListener('click', e => {
    const b = e.target.closest('[data-o]'); if (!b) return
    _ov.querySelectorAll('#dchCiclos .dch-chip').forEach(x => x.classList.toggle('on', x === b))
    _offset = +b.dataset.o; _cargar()
  })
  ;['dchTipo', 'dchFuente', 'dchQ'].forEach(id => _ov.querySelector('#' + id).addEventListener('input', _pintarTabla))
  _ov.querySelector('#dchCsv').onclick = _csv
  await _cargar()
}

async function _cargar() {
  const tabla = _ov?.querySelector('#dchTabla'); if (!tabla) return
  tabla.innerHTML = '<div class="dch-vacio">Cargando…</div>'
  const { data: uso, error: e1 } = await supabase.rpc('decolecta_uso_ciclo', { p_offset: _offset })
  if (e1) { tabla.innerHTML = `<div class="dch-vacio">Falta correr el SQL 177 en Supabase (${_esc(e1.message)}).</div>`; return }
  _uso = uso
  const { data, error } = await supabase.rpc('decolecta_historial', { p_desde: uso.desde, p_hasta: uso.hasta })
  if (error) { tabla.innerHTML = `<div class="dch-vacio">${_esc(error.message)}</div>`; return }
  _filas = data || []
  // Repetidas: misma (tipo, número) pagada más de una vez en el ciclo
  const pagadas = {}
  _filas.filter(f => f.consumio).forEach(f => { const k = f.tipo + '|' + f.numero; pagadas[k] = (pagadas[k] || 0) + 1 })
  _filas.forEach(f => { f._rep = f.consumio && pagadas[f.tipo + '|' + f.numero] > 1 })
  _ov.querySelector('#dchRango').textContent = `${_fd(uso.desde)} → ${_fd(uso.hasta)} (renueva cada día ${uso.dia_corte})`
  _pintarKpis(); _pintarSync(); _pintarTabla()
}

function _pintarKpis() {
  const u = _uso
  const color = u.porcentaje >= 90 ? 'var(--color-danger)' : u.porcentaje >= 70 ? 'var(--color-warning)' : 'var(--color-success)'
  const porTipo = t => _filas.filter(f => f.consumio && f.tipo === t).length
  _ov.querySelector('#dchKpis').innerHTML = `
    <div class="dch-kpi"><small>Usadas en el ciclo</small><b style="color:${color}">${u.usadas} / ${u.limite}</b><span>${u.restantes} restantes${u.ajuste ? ` · incluye ajuste ${u.ajuste > 0 ? '+' : ''}${u.ajuste}` : ''}</span></div>
    <div class="dch-kpi"><small>Gastaron crédito</small><b>${u.registradas}</b><span>RUC ${porTipo('ruc')} · DNI ${porTipo('dni')} · T.C. ${porTipo('tc')}</span></div>
    <div class="dch-kpi"><small>Sin gastar</small><b style="color:var(--color-success)">${u.ahorradas}</b><span>caché o contacto ya registrado</span></div>
    <div class="dch-kpi"><small>Pagadas repetidas</small><b style="color:${u.repetidas ? 'var(--color-danger)' : 'inherit'}">${u.repetidas}</b><span>mismo N° consultado otra vez</span></div>
    <div class="dch-kpi"><small>Con error</small><b>${u.fallidas}</b><span>no encontrado / T.C. sin publicar (igual gastan)</span></div>`
}

function _pintarSync() {
  const el = _ov.querySelector('#dchSync')
  if (_offset !== 0) { el.innerHTML = ''; return }
  el.innerHTML = `<div style="flex-basis:100%">¿Decolecta muestra otro número? Escribe lo que dice su panel (ej. 101) y sincroniza el contador:
    <input type="number" min="0" id="dchUsadas" placeholder="${_uso.usadas}"> <button class="btn btn-secondary btn-small" id="dchSyncBtn">Sincronizar</button></div>
    <div style="flex-basis:100%">Plan Decolecta: <input type="number" min="1" id="dchLimite" value="${_uso.limite}"> consultas por ciclo · se renueva el día
    <input type="number" min="1" max="28" id="dchCorte" value="${_uso.dia_corte}" style="width:60px"> <button class="btn btn-secondary btn-small" id="dchPlanBtn">Guardar plan</button></div>`
  el.querySelector('#dchPlanBtn').onclick = async () => {
    const limite = parseInt(el.querySelector('#dchLimite').value, 10), corte = parseInt(el.querySelector('#dchCorte').value, 10)
    if (!(limite > 0) || !(corte >= 1 && corte <= 28)) { showToast('Límite > 0 y día de renovación entre 1 y 28', 'warning'); return }
    const { data, error } = await supabase.from('decolecta_config').update({ limite_mensual: limite, dia_corte: corte, updated_at: new Date().toISOString() }).eq('id', 1).select()
    if (error || !data?.length) { showToast('No se pudo guardar (solo el administrador): ' + (error?.message || 'sin permiso'), 'danger'); return }
    showToast(`Plan guardado: ${limite} consultas por ciclo, renueva el día ${corte}`, 'success')
    _cargar()
  }
  el.querySelector('#dchSyncBtn').onclick = async () => {
    const n = parseInt(el.querySelector('#dchUsadas').value, 10)
    if (!(n >= 0)) { showToast('Escribe cuántas consultas usadas muestra Decolecta', 'warning'); return }
    const { error } = await supabase.rpc('decolecta_sincronizar', { p_usadas_en_decolecta: n })
    if (error) { showToast('No se pudo sincronizar: ' + error.message, 'danger'); return }
    showToast(`Contador sincronizado: ${n} usadas en este ciclo`, 'success')
    _cargar()
  }
}

function _filtradas() {
  const t = _ov.querySelector('#dchTipo').value, fu = _ov.querySelector('#dchFuente').value
  const q = _ov.querySelector('#dchQ').value.trim().toLowerCase()
  return _filas.filter(f => {
    if (t && f.tipo !== t) return false
    if (fu === 'gasto' && !f.consumio) return false
    if (fu === 'gratis' && f.consumio) return false
    if (fu === 'rep' && !f._rep) return false
    if (fu === 'err' && f.exitosa) return false
    if (q && !`${f.numero} ${f.resultado} ${f.usuario} ${f.mensaje_error} ${MOD(f.origen)}`.toLowerCase().includes(q)) return false
    return true
  })
}

function _pintarTabla() {
  const filas = _filtradas()
  const variosTenants = new Set(_filas.map(f => f.tenant)).size > 1
  const tabla = _ov.querySelector('#dchTabla')
  if (!filas.length) { tabla.innerHTML = '<div class="dch-vacio">Sin consultas para este filtro.</div>'; return }
  tabla.innerHTML = `<table><thead><tr><th>Fecha</th><th>Usuario</th><th>Tipo</th><th>N° / fecha</th><th>Resultado</th><th>Crédito</th><th>Módulo</th>${variosTenants ? '<th>Tenant</th>' : ''}</tr></thead><tbody>
    ${filas.map(f => `<tr>
      <td style="white-space:nowrap">${_fh(f.creado)}</td>
      <td>${_esc(f.usuario)}</td>
      <td>${TIPO[f.tipo] || f.tipo}</td>
      <td style="font-variant-numeric:tabular-nums">${_esc(f.numero)}${f._rep ? ' <span class="dch-rep" title="Este N° se pagó más de una vez en el ciclo">↻</span>' : ''}</td>
      <td>${f.exitosa ? _esc(f.resultado || (f.consumio || f.fuente !== 'api' ? '✓' : '—')) : `<span class="dch-b err">${f.status_http ? 'HTTP ' + f.status_http : 'Error'}</span> <small>${_esc(f.mensaje_error || '')}</small>`}</td>
      <td>${f.consumio ? '<span class="dch-b gasto">−1 crédito</span>'
        : f.fuente === 'api' ? '<span class="dch-b err" title="La misma consulta ya está registrada por el servidor">duplicado · no cuenta</span>'
        : `<span class="dch-b gratis">gratis · ${f.fuente === 'contacto' ? 'contacto' : 'caché'}</span>`}</td>
      <td>${_esc(MOD(f.origen))}</td>
      ${variosTenants ? `<td>${_esc(f.tenant || '—')}</td>` : ''}
    </tr>`).join('')}</tbody></table>`
}

function _csv() {
  const filas = _filtradas()
  const cab = ['fecha', 'usuario', 'tipo', 'numero', 'resultado', 'credito', 'fuente', 'http', 'error', 'modulo', 'tenant']
  const lin = filas.map(f => [new Date(f.creado).toISOString(), f.usuario, f.tipo, f.numero, f.resultado || '', f.consumio ? 1 : 0, f.fuente,
    f.status_http ?? '', f.mensaje_error || '', MOD(f.origen), f.tenant || ''].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
  const blob = new Blob(['﻿' + [cab.join(','), ...lin].join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `decolecta_${_uso?.desde || 'ciclo'}.csv`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
