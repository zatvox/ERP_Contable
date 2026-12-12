// ============================================================================
// cobranzas/cartera-cxc.js — «Cuentas x Cobrar Saldos» (2026-12-11)
// ----------------------------------------------------------------------------
// Reemplaza la vista pivote de "Antigüedad CxC" por el formato de cartera que
// usa la oficina (el Excel de Odoo):
//
//   Cliente | Saldo S/ | Saldo US$ | Incobrable S/ | Incobrable US$
//           | Total CxC S/ | Total CxC US$ | PKs | Observaciones
//
// DOS SECCIONES: facturas/boletas (FFFI, BBOL) arriba y notas de venta (NV01)
// abajo, cada una con su subtotal, y un total general al final. Las letras se
// cuelgan de su factura o NV (letras_cambio.cxc_id) y suman en esa sección,
// así que un mismo cliente puede salir en las dos. Eso es correcto.
//
// "Incobrable por ahora" es una marca POR CLIENTE que se elige a dedo: su
// saldo pasa a la columna de incobrables y NO suma al Total CxC. Se marca
// desde aquí mismo, igual que la observación y el color de la fila — las tres
// viven en contacts (SQL 213) y se guardan al vuelo.
//
// Los importes NO van en rojo: en el Excel el rojo no significaba nada.
// ============================================================================
import { supabase, update, empresasActivasCtx, empresaTrabajoCtx, fromSinFiltro } from '../supabase-client.js?v=25'
import { showToast, formatNumber } from '../helpers.js?v=25'
import { empresaById } from '../empresa.js?v=25'
import { excelDesdeModelo, temaPDF } from '../shared/reporte-estilo.js?v=25'
import { descargarPDFDesdeHTML, emisorPDF } from '../shared/pdf-documento.js?v=25'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const n = v => parseFloat(v) || 0
const r2 = v => Math.round(v * 100) / 100
const fmt = v => n(v) ? formatNumber(v) : ''

// Paleta de sombreado. El primero es el naranja del Excel («PTE DEPOSITAR»).
const COLORES = [
  { id: '#fde3cf', nombre: 'Naranja' },
  { id: '#fff3b0', nombre: 'Amarillo' },
  { id: '#d4edda', nombre: 'Verde' },
  { id: '#d6e4f7', nombre: 'Azul' },
  { id: '#f3d9f7', nombre: 'Lila' },
  { id: '', nombre: 'Sin color' }
]
const SECCIONES = [
  { id: 'FAC', titulo: 'Facturas y boletas', ref: 'Comprobantes de venta (FFFI, BBOL) y las letras canjeadas de esos documentos.' },
  { id: 'NV',  titulo: 'Notas de venta',     ref: 'Serie NV01 y las letras canjeadas de esas notas.' }
]

let _filas = []          // filas crudas de v_cartera_cxc
let _empresa = null      // empresa elegida (obligatoria si hay varias activas)
let _verVencido = false  // toggle «separar vencido», apagado por defecto
let _buscar = ''
// Rango de fechas (2026-12-12). Vacío = TODO el historial, que es el default
// y lo que se veía antes de existir este filtro.
let _desde = '', _hasta = '', _campoFecha = 'emision'
let _cont = null

// ── Datos ───────────────────────────────────────────────────────────────────
async function _cargar() {
  // Función en vez de vista: el rango de fechas tiene que entrar ANTES de que
  // el SQL agregue por cliente, si no el filtro no podría aplicarse (SQL 215).
  const { data, error } = await supabase.rpc('fn_cartera_cxc', {
    p_desde: _desde || null, p_hasta: _hasta || null, p_campo: _campoFecha
  })
  if (error) {
    if (/fn_cartera_cxc|function.*does not exist|schema cache/i.test(error.message)) {
      throw new Error('Falta ejecutar assets/sql/215_cartera_cxc_rango_fechas.sql — ' + error.message)
    }
    throw error
  }
  return data || []
}

// Nombres de empresa: empresaById() depende de que el módulo de empresa ya
// haya cargado su caché, y este reporte puede abrirse antes. Se leen una vez
// de empresa_config (sin el filtro de empresas activas, que aquí estorba).
let _nombresEmp = null
async function _cargarNombresEmpresa() {
  if (_nombresEmp) return _nombresEmp
  _nombresEmp = {}
  try {
    // empresa_config no tiene "nombre": el switch muestra `codigo` (BENJI, JHIRO).
    const { data } = await fromSinFiltro('empresa_config').select('id, codigo, nombre_comercial, razon_social')
    for (const e of (data || [])) _nombresEmp[Number(e.id)] = e.codigo || e.nombre_comercial || e.razon_social || `Empresa ${e.id}`
  } catch (_) { /* se cae al nombre de empresaById o al id */ }
  return _nombresEmp
}

/** Empresas entre las que se puede elegir (las activas del switch). */
function _empresasDisponibles() {
  const activas = empresasActivasCtx()
  const ids = (activas?.length ? activas : [empresaTrabajoCtx()]).filter(x => x != null)
  return ids.map(id => ({
    id: Number(id),
    nombre: _nombresEmp?.[Number(id)] || empresaById(id)?.nombre || `Empresa ${id}`
  }))
}

// ── Cálculo de una fila de pantalla ─────────────────────────────────────────
// El incobrable no se resta: se MUEVE de columna. Lo que el cliente debe sigue
// siendo lo mismo; lo que cambia es si cuenta como cobrable hoy.
function _calc(f) {
  const inc = !!f.incobrable
  return {
    ...f,
    saldoPen: n(f.saldo_pen), saldoUsd: n(f.saldo_usd),
    incPen: inc ? n(f.saldo_pen) : 0, incUsd: inc ? n(f.saldo_usd) : 0,
    totPen: inc ? 0 : n(f.saldo_pen), totUsd: inc ? 0 : n(f.saldo_usd),
    vencPen: n(f.vencido_pen), vencUsd: n(f.vencido_usd)
  }
}

const _totales = (filas) => filas.reduce((t, x) => ({
  saldoPen: r2(t.saldoPen + x.saldoPen), saldoUsd: r2(t.saldoUsd + x.saldoUsd),
  incPen: r2(t.incPen + x.incPen), incUsd: r2(t.incUsd + x.incUsd),
  totPen: r2(t.totPen + x.totPen), totUsd: r2(t.totUsd + x.totUsd),
  vencPen: r2(t.vencPen + x.vencPen), vencUsd: r2(t.vencUsd + x.vencUsd)
}), { saldoPen: 0, saldoUsd: 0, incPen: 0, incUsd: 0, totPen: 0, totUsd: 0, vencPen: 0, vencUsd: 0 })

function _visibles(seccion) {
  const q = _buscar.toLowerCase().trim()
  return _filas
    .filter(f => f.seccion === seccion && Number(f.empresa_id) === Number(_empresa))
    .filter(f => !q || `${f.cliente || ''} ${f.nro_documento || ''} ${f.observacion || ''} ${f.pks || ''}`.toLowerCase().includes(q))
    .map(_calc)
    .sort((a, b) => (a.cliente || '').localeCompare(b.cliente || ''))
}

// ── Render ──────────────────────────────────────────────────────────────────
const COLS_BASE = [
  { h: 'Cliente', k: 'cliente', fmt: 'text', w: 38 },
  { h: 'Saldo S/', k: 'saldoPen', fmt: 'money' },
  { h: 'Saldo US$', k: 'saldoUsd', fmt: 'money' },
  { h: 'Incobrable S/', k: 'incPen', fmt: 'money' },
  { h: 'Incobrable US$', k: 'incUsd', fmt: 'money' },
  { h: 'Total CxC S/', k: 'totPen', fmt: 'money' },
  { h: 'Total CxC US$', k: 'totUsd', fmt: 'money' }
]
const COLS_VENC = [
  { h: 'Vencido S/', k: 'vencPen', fmt: 'money' },
  { h: 'Vencido US$', k: 'vencUsd', fmt: 'money' }
]
const _cols = () => _verVencido ? [...COLS_BASE, ...COLS_VENC] : [...COLS_BASE]

function _pkHtml(f) {
  if (!f.pks) return '<span style="color:var(--text-secondary);">—</span>'
  const lista = String(f.pks).split(' · ')
  const texto = _esc(lista.join(' · '))
  if (lista.length <= 2) return `<span>${texto}</span>`
  // El enlace va FUERA del span recortado: si se mete dentro, el ellipsis se
  // lo come justo cuando hay muchos PKs, que es cuando hace falta.
  return `<div style="display:flex; align-items:center; gap:6px; min-width:0;">
    <span class="cxc-pk-txt" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0;">${texto}</span>
    <a href="#" onclick="return window.cxcVerPks(this)" style="font-size:0.75rem; white-space:nowrap; flex:0 0 auto;">Ver ${lista.length}</a>
  </div>`
}

function _filaHtml(f) {
  const cols = _cols()
  // El color va en CADA celda, no en el <tr>: sobre tema oscuro las celdas
  // heredan su propio color de texto y el contenido quedaba ilegible sobre
  // el sombreado claro. Con fondo claro se fuerza texto oscuro.
  const tc = f.color ? 'background:' + _esc(f.color) + '; color:#111827;' : ''
  const td = (extra = '') => `<td style="${tc}${extra}">`
  const fondo = f.color ? ` data-color="1"` : ''
  // Nombre en UNA sola línea: se recorta con … y el nombre completo queda en
  // el title. Sin el RUC debajo, que doblaba el alto de cada fila.
  const celdas = cols.map((c, i) => i === 0
    ? `${td('max-width:280px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;')}` +
      `<span title="${_esc(f.cliente || '')}${f.nro_documento ? ' · ' + _esc(f.nro_documento) : ''}">${_esc(f.cliente || '')}</span></td>`
    : `${td('text-align:right; white-space:nowrap;')}${fmt(f[c.k])}</td>`).join('')
  const estiloInput = f.color ? 'color:#111827; border-bottom:1px dashed rgba(17,24,39,.35);' : 'color:inherit; border-bottom:1px dashed var(--border-color);'
  return `<tr data-contact="${f.contact_id}"${fondo}>
    ${celdas}
    ${td('max-width:230px; font-size:0.8rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;')}${_pkHtml(f)}</td>
    ${td('min-width:200px;')}
      <input type="text" class="cxc-obs" value="${_esc(f.observacion || '')}" placeholder="—"
             data-contact="${f.contact_id}" onchange="window.cxcGuardarObs(this)"
             style="width:100%; background:transparent; border:none; ${estiloInput} font-size:0.84rem;">
    </td>
    ${td('white-space:nowrap; text-align:center;')}
      <div style="display:inline-flex; align-items:center; gap:6px;">
        <input type="checkbox" ${f.incobrable ? 'checked' : ''} data-contact="${f.contact_id}" onchange="window.cxcMarcarIncobrable(this)"
               title="Incobrable por ahora: su saldo pasa a la columna de incobrables y no suma al Total CxC" style="margin:0; cursor:pointer;">
        <select onchange="window.cxcColor(this)" data-contact="${f.contact_id}" title="Sombrear la fila"
                style="font-size:0.72rem; padding:0 2px; height:22px; width:74px; margin:0;">
          ${COLORES.map(c => `<option value="${c.id}" ${String(f.color || '') === c.id ? 'selected' : ''}>${c.nombre}</option>`).join('')}
        </select>
      </div>
    </td>
  </tr>`
}

function _tablaSeccion(sec) {
  const filas = _visibles(sec.id)
  const cols = _cols()
  const t = _totales(filas)
  const nCols = cols.length + 3
  return `
  <div class="card" style="margin-bottom:26px;">
    <h4 style="margin:0 0 2px;">${_esc(sec.titulo)}</h4>
    <p style="margin:0 0 10px; color:var(--text-secondary); font-size:0.82rem;">${_esc(sec.ref)}</p>
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse;">
        <thead><tr>
          ${cols.map((c, i) => `<th style="${i ? 'text-align:right;' : ''} white-space:nowrap;">${_esc(c.h)}</th>`).join('')}
          <th>PK asociados</th><th>Observaciones</th><th style="text-align:center;">Incob. / Color</th>
        </tr></thead>
        <tbody>
          ${filas.length ? filas.map(_filaHtml).join('')
            : `<tr><td colspan="${nCols}" style="text-align:center; color:var(--text-secondary); padding:16px;">Sin saldos en esta sección.</td></tr>`}
        </tbody>
        <tfoot><tr class="fila-subtotal" style="font-weight:700;">
          <td>Subtotal ${_esc(sec.titulo)} · ${filas.length} cliente(s)</td>
          ${cols.slice(1).map(c => `<td style="text-align:right;">${fmt(t[c.k])}</td>`).join('')}
          <td colspan="3"></td>
        </tr></tfoot>
      </table>
    </div>
  </div>`
}

function _totalGeneral() {
  const todas = SECCIONES.flatMap(s => _visibles(s.id))
  const t = _totales(todas)
  const cols = _cols()
  return `
  <div class="card" style="border:2px solid var(--color-primary);">
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse;">
        <tfoot><tr style="font-weight:800; font-size:1.02rem;">
          <td>TOTAL GENERAL</td>
          ${cols.slice(1).map(c => `<td style="text-align:right; white-space:nowrap;">${fmt(t[c.k])}</td>`).join('')}
        </tr></tfoot>
      </table>
    </div>
  </div>`
}

function _barra() {
  const emps = _empresasDisponibles()
  const varias = emps.length > 1
  return `
  <div class="card" style="margin-bottom:14px;">
    <div style="display:flex; align-items:flex-end; gap:14px; flex-wrap:wrap;">
      <div class="form-group" style="margin:0; min-width:220px;">
        <label>Empresa ${varias ? '*' : ''}</label>
        <select id="cxcEmpresa" onchange="window.cxcCambiarEmpresa(this.value)">
          ${varias ? '<option value="">-- Elige la empresa --</option>' : ''}
          ${emps.map(e => `<option value="${e.id}" ${Number(_empresa) === e.id ? 'selected' : ''}>${_esc(e.nombre)}</option>`).join('')}
        </select>
        ${varias ? '<small style="color:var(--text-secondary);">La cartera se lee de una empresa a la vez.</small>' : ''}
      </div>
      <div class="form-group" style="margin:0;">
        <label>Desde <small style="font-weight:400; color:var(--text-secondary);">(vacío = todo)</small></label>
        <input type="date" id="cxcDesde" value="${_esc(_desde)}" onchange="window.cxcRango('desde', this.value)" style="min-width:150px;">
      </div>
      <div class="form-group" style="margin:0;">
        <label>Hasta</label>
        <input type="date" id="cxcHasta" value="${_esc(_hasta)}" onchange="window.cxcRango('hasta', this.value)" style="min-width:150px;">
      </div>
      <div class="form-group" style="margin:0;">
        <label>Por fecha de</label>
        <select id="cxcCampoFecha" onchange="window.cxcRango('campo', this.value)" style="min-width:140px;">
          <option value="emision" ${_campoFecha === 'emision' ? 'selected' : ''}>Emisión</option>
          <option value="vencimiento" ${_campoFecha === 'vencimiento' ? 'selected' : ''}>Vencimiento</option>
        </select>
      </div>
      ${(_desde || _hasta) ? `<button class="btn btn-secondary btn-small" onclick="window.cxcRango('limpiar')" style="margin-bottom:6px;" title="Volver a todo el historial">✕ Quitar fechas</button>` : ''}
      <div class="form-group" style="margin:0; min-width:220px;">
        <label>Buscar</label>
        <input type="text" id="cxcBuscar" value="${_esc(_buscar)}" placeholder="Cliente, RUC, PK u observación…" oninput="window.cxcBuscar(this.value)">
      </div>
      <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer; padding-bottom:6px;">
        <input type="checkbox" ${_verVencido ? 'checked' : ''} onchange="window.cxcVerVencido(this.checked)">
        <span>Separar vencido</span>
      </label>
      <div style="margin-left:auto; display:flex; gap:8px; padding-bottom:4px;">
        <button class="btn btn-secondary btn-small" onclick="window.cxcExcel()">⬇ Excel</button>
        <button class="btn btn-secondary btn-small" onclick="window.cxcPDF()">🖨 PDF</button>
        <button class="btn btn-secondary btn-small" onclick="window.cxcRefrescar()">↻ Actualizar</button>
      </div>
    </div>
  </div>`
}

// Filas compactas: el tema trae celdas con mucho aire y aquí interesa ver
// muchos clientes de un vistazo, como en el Excel.
const CSS_COMPACTO = `<style>
  #rep-antiguedad-cxc table td, #rep-antiguedad-cxc table th { padding:5px 8px; line-height:1.25; vertical-align:middle; }
  #rep-antiguedad-cxc table td input[type=text] { padding:1px 2px; height:22px; }
  #rep-antiguedad-cxc table { font-size:0.86rem; }
</style>`

function _pintar() {
  if (!_cont) return
  if (!_empresa) {
    _cont.innerHTML = CSS_COMPACTO + _barra() + `<div class="card"><p class="reporte-vacio">Elige una empresa para ver su cartera.</p></div>`
    return
  }
  _cont.innerHTML = CSS_COMPACTO + _barra() + SECCIONES.map(_tablaSeccion).join('') + _totalGeneral()
}

// ── Acciones ────────────────────────────────────────────────────────────────
window.cxcCambiarEmpresa = (v) => { _empresa = v ? Number(v) : null; _pintar() }
/** Cambiar el rango obliga a releer: el filtro se aplica dentro del SQL. */
window.cxcRango = async (que, v = '') => {
  if (que === 'limpiar') { _desde = ''; _hasta = '' }
  else if (que === 'desde') _desde = v
  else if (que === 'hasta') _hasta = v
  else if (que === 'campo') { _campoFecha = v; if (!_desde && !_hasta) { _pintar(); return } }
  if (_desde && _hasta && _desde > _hasta) { showToast('La fecha "Desde" es posterior a "Hasta"', 'warning'); return }
  await window.cxcRefrescar()
}
window.cxcBuscar = (v) => {
  _buscar = v
  const foco = document.activeElement?.id
  _pintar()
  if (foco === 'cxcBuscar') { const el = document.getElementById('cxcBuscar'); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length) }
}
window.cxcVerVencido = (v) => { _verVencido = !!v; _pintar() }
window.cxcVerPks = (a) => {
  const txt = a.parentElement.querySelector('.cxc-pk-txt')
  const celda = a.closest('td')
  if (!txt) return false
  const plegado = txt.style.whiteSpace !== 'normal'
  txt.style.whiteSpace = plegado ? 'normal' : 'nowrap'
  txt.style.overflow = plegado ? 'visible' : 'hidden'
  if (celda) { celda.style.whiteSpace = plegado ? 'normal' : 'nowrap'; celda.style.overflow = plegado ? 'visible' : 'hidden' }
  a.textContent = plegado ? 'Ocultar' : `Ver ${String(txt.textContent).split('·').length}`
  return false
}

/** Las tres marcas viven en contacts y se guardan al vuelo. */
async function _guardarMarca(contactId, campos, etiqueta) {
  const ok = await update('contacts', contactId, campos)
  if (!ok) { showToast(`No se pudo guardar ${etiqueta} (¿corriste el SQL 213?)`, 'danger', 8000); return false }
  for (const f of _filas) if (Number(f.contact_id) === Number(contactId)) Object.assign(f, {
    ...(('cxc_observacion' in campos) ? { observacion: campos.cxc_observacion } : {}),
    ...(('cxc_color' in campos) ? { color: campos.cxc_color } : {}),
    ...(('cxc_incobrable' in campos) ? { incobrable: campos.cxc_incobrable } : {})
  })
  return true
}

window.cxcGuardarObs = async (el) => {
  const id = parseInt(el.dataset.contact)
  if (await _guardarMarca(id, { cxc_observacion: el.value.trim() || null }, 'la observación')) showToast('Observación guardada', 'success', 2500)
}
window.cxcColor = async (el) => {
  const id = parseInt(el.dataset.contact)
  if (await _guardarMarca(id, { cxc_color: el.value || null }, 'el color')) _pintar()
}
window.cxcMarcarIncobrable = async (el) => {
  const id = parseInt(el.dataset.contact)
  // Afecta a las DOS secciones del cliente: la marca es del cliente, no de la fila.
  if (await _guardarMarca(id, { cxc_incobrable: el.checked }, 'la marca de incobrable')) _pintar()
}
/** Leyenda del rango para los títulos de PDF/Excel. */
function _leyendaRango() {
  if (!_desde && !_hasta) return 'todo el historial'
  const f = v => v ? v.split('-').reverse().join('/') : '—'
  const campo = _campoFecha === 'vencimiento' ? 'vence' : 'emitido'
  return `${campo} ${_desde ? 'del ' + f(_desde) : ''}${_desde && _hasta ? ' al ' : (_hasta ? 'hasta el ' : '')}${_hasta ? f(_hasta) : ''}`.trim()
}

window.cxcRefrescar = async () => { await construirCarteraCxC(); showToast('Cartera actualizada', 'success', 2500) }

// ── Exportar ────────────────────────────────────────────────────────────────
function _modeloExport() {
  const cols = _cols()
  // Anchos pensados para A4 horizontal: el nombre del cliente completo sin
  // cortarse (el más largo del padrón ronda los 45 caracteres).
  const columnas = [
    { h: 'Cliente', fmt: 'text', w: 46, wrap: false },
    ...cols.slice(1).map(c => ({ h: c.h, fmt: 'money', w: 15 })),
    { h: 'PK asociados', fmt: 'text', w: 32 },
    { h: 'Observaciones', fmt: 'text', w: 32 }
  ]
  const filas = []
  for (const [iSec, sec] of SECCIONES.entries()) {
    const vis = _visibles(sec.id)
    if (iSec > 0) filas.push({ tipo: 'dato', v: [] })   // aire entre secciones
    filas.push({ tipo: 'grupo', texto: `${sec.titulo.toUpperCase()} — ${sec.ref}` })
    for (const f of vis) filas.push({ tipo: 'dato', v: [f.cliente, ...cols.slice(1).map(c => n(f[c.k]) || null), f.pks || '', f.observacion || ''] })
    const t = _totales(vis)
    filas.push({ tipo: 'subtotal', v: [`Subtotal ${sec.titulo} · ${vis.length} cliente(s)`, ...cols.slice(1).map(c => t[c.k] || null), '', ''] })
  }
  const tg = _totales(SECCIONES.flatMap(s => _visibles(s.id)))
  filas.push({ tipo: 'total', v: ['TOTAL GENERAL', ...cols.slice(1).map(c => tg[c.k] || null), '', ''] })
  return { columnas, filas }
}

window.cxcExcel = async () => {
  try {
    const { columnas, filas } = _modeloExport()
    const emp = empresaById(_empresa)?.nombre || ''
    await excelDesdeModelo({
      archivo: `Cuentas x Cobrar Saldos - ${emp} - ${new Date().toISOString().slice(0, 10)}.xlsx`,
      empresaId: _empresa,
      hojas: [{ titulo: 'Cuentas x Cobrar — Saldos', subtitulo: `${emp} · al ${new Date().toLocaleDateString('es-PE')} · ${_leyendaRango()}`, columnas, filas, orientacion: 'landscape' }]
    })
  } catch (e) { console.error('cxcExcel:', e); showToast('No se pudo exportar: ' + e.message, 'danger', 8000) }
}

window.cxcPDF = async () => {
  try {
    const { P } = await temaPDF(_empresa)
    const E = await emisorPDF({ empresa_id: _empresa }).catch(() => ({}))
    const cols = _cols()
    const th = [...cols.map(c => c.h), 'PK asociados', 'Observaciones']
    const cuerpo = SECCIONES.map((sec, iSec) => {
      const vis = _visibles(sec.id)
      const t = _totales(vis)
      return `
        ${iSec > 0 ? `<tr class="esp"><td colspan="${th.length}"></td></tr>` : ''}
        <tr class="g"><td colspan="${th.length}">${_esc(sec.titulo)} — ${_esc(sec.ref)}</td></tr>
        ${vis.map(f => `<tr${f.color ? ` style="background:${_esc(f.color)};"` : ''}>
          <td class="c">${_esc(f.cliente || '')}</td>
          ${cols.slice(1).map(c => `<td class="r">${fmt(f[c.k])}</td>`).join('')}
          <td class="s">${_esc(f.pks || '')}</td><td class="s">${_esc(f.observacion || '')}</td></tr>`).join('')}
        <tr class="st"><td>Subtotal ${_esc(sec.titulo)} · ${vis.length} cliente(s)</td>
          ${cols.slice(1).map(c => `<td class="r">${fmt(t[c.k])}</td>`).join('')}<td></td><td></td></tr>`
    }).join('')
    const tg = _totales(SECCIONES.flatMap(s => _visibles(s.id)))
    const html = `<html><head><meta charset="utf-8"><style>
      body{font-family:Arial,Helvetica,sans-serif;font-size:9.5px;color:#111827;}
      table{table-layout:fixed;}
      col.c{width:20%;} col.n{width:8%;} col.p{width:14%;} col.o{width:14%;}
      td.c{word-break:break-word;}
      h1{font-size:17px;color:${P.titulo};margin:0 0 2px;}
      .sub{color:#6b7280;margin:0 0 10px;font-size:10px;}
      table{width:100%;border-collapse:collapse;}
      th{background:${P.cabBg};color:${P.cabTx};padding:5px 4px;text-align:left;font-size:9px;}
      td{padding:4px;border-bottom:1px solid ${P.borde};}
      .r{text-align:right;white-space:nowrap;} .s{font-size:8px;}
      tr.g td{background:${P.grupoBg};color:${P.grupoTx};font-weight:bold;padding:8px 4px;font-size:10.5px;border-top:2px solid ${P.grupoTx};}
      tr.esp td{height:18px;border:none;background:transparent;}
      tr.st td{background:${P.subBg};font-weight:bold;}
      tr.tot td{background:${P.totBg};color:${P.totTx};font-weight:bold;font-size:11px;}
    </style></head><body>
      <h1>Cuentas x Cobrar — Saldos</h1>
      <p class="sub">${_esc(E.nombre || empresaById(_empresa)?.nombre || '')} · al ${new Date().toLocaleDateString('es-PE')} · ${_esc(_leyendaRango())}</p>
      <table>
        <colgroup><col class="c">${cols.slice(1).map(() => '<col class="n">').join('')}<col class="p"><col class="o"></colgroup>
        <thead><tr>${th.map((h, i) => `<th${i ? ' class="r"' : ''}>${_esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${cuerpo}
        <tr class="tot"><td>TOTAL GENERAL</td>${cols.slice(1).map(c => `<td class="r">${fmt(tg[c.k])}</td>`).join('')}<td></td><td></td></tr>
      </tbody></table></body></html>`
    await descargarPDFDesdeHTML(html, `Cuentas x Cobrar Saldos - ${new Date().toISOString().slice(0, 10)}.pdf`,
      { numerar: 'Cuentas x Cobrar — Saldos', orientacion: 'landscape' })
  } catch (e) { console.error('cxcPDF:', e); showToast('No se pudo generar el PDF: ' + e.message, 'danger', 8000) }
}

// ── Entrada ─────────────────────────────────────────────────────────────────
export async function construirCarteraCxC(containerId = 'rep-antiguedad-cxc') {
  _cont = document.getElementById(containerId)
  if (!_cont) return
  _cont.innerHTML = '<div class="card"><p class="reporte-vacio">Cargando cartera…</p></div>'
  try {
    const [filas] = await Promise.all([_cargar(), _cargarNombresEmpresa()])
    _filas = filas
    const emps = _empresasDisponibles()
    // Con una sola empresa activa se elige sola; con varias hay que escoger.
    if (_empresa == null && emps.length === 1) _empresa = emps[0].id
    if (_empresa != null && !emps.some(e => e.id === Number(_empresa))) _empresa = emps.length === 1 ? emps[0].id : null
    _pintar()
  } catch (e) {
    console.error('construirCarteraCxC:', e)
    _cont.innerHTML = `<div class="card"><p class="reporte-vacio">
      No se pudo cargar la cartera: ${_esc(e.message)}<br>
      <small>Si dice que falta <code>v_cartera_cxc</code>, corre <code>assets/sql/213_cartera_cxc_marcas_y_vista.sql</code>.</small>
    </p></div>`
  }
}
