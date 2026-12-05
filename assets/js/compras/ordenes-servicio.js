// ============================================================================
// compras/ordenes-servicio.js — PANTALLA de Órdenes de Servicio (transformación) · 2026-12-03 (rediseño al estándar)
// Lógica y candados: os-logica.js · SQL: 180_ordenes_servicio_transformacion.sql + 191_empresa_direccion_2.sql
// Estándares aplicados: buscador vivo (shared/buscador-vivo.js) en TODO selector, modales con info-card de contexto +
// secciones en MAYÚSCULAS + tablas reales con borde + modal-footer, tabla operativa con filtros y ⋮ de columnas.
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js'
import { getCurrentUser } from '../auth-supabase.js'
import { getItems, getSuppliers, getAdjuntos, subirAdjuntos } from '../supabase-data.js'
import { showToast, formatQty, fechaDMY } from '../helpers.js'
import { crearBuscador } from '../shared/buscador-vivo.js'
import { badgeEmpresa, nombreEmpresa } from '../empresa.js'
import { menuAccionesFila } from '../main.js'
import { columnasAuto } from '../col-menu.js'
import * as L from './os-logica.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const hoy = () => new Date().toISOString().slice(0, 10)
const money = n => (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cost4 = n => (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
const nomC = c => c ? (c.nombre || c.razon_social || c.name || c.nombre_comercial || `Contacto #${c.id}`) : '—'
const docC = c => c?.nro_documento || c?.numero_documento || c?.ruc || c?.documento || ''
const nomI = i => i ? (i.sku ? `(${i.sku}) ` : '') + (i.nombre || i.name || `Ítem #${i.id}`) : '—'   // estándar «(SKU) Nombre»

let _cache = { items: [], prov: [], disenos: [] }
async function _cargarCatalogos() {
  const [items, prov, disenos] = await Promise.all([getItems(), getSuppliers(), L.getDisenos()])
  _cache = { items: items || [], prov: prov || [], disenos: disenos || [] }
}
const _item = id => _cache.items.find(i => i.id === +id)
const _prov = id => _cache.prov.find(p => p.id === +id)
const _dis = id => _cache.disenos.find(d => d.id === +id)
const _opItems = () => _cache.items.filter(i => i.activo !== false).map(i => ({ v: i.id, l: nomI(i), sub: i.unidad_medida || '' }))
const _opProv = () => _cache.prov.map(p => ({ v: p.id, l: nomC(p), sub: docC(p) ? 'RUC ' + docC(p) : '' }))   // busca por nombre Y RUC
const _opDis = () => _cache.disenos.filter(d => d.activo !== false).map(d => ({ v: d.id, l: d.codigo, sub: d.nombre || '' }))

// ─── Piezas de diseño (estándar de modales del ERP) ──────────────────────────
const TIT = 'display:block;margin:0 0 10px;color:var(--text-secondary);font-size:.85rem;text-transform:uppercase;letter-spacing:.03em;'
const _sec = (t, h) => `<div style="margin-bottom:18px;"><strong style="${TIT}">${t}</strong>${h}</div>`
const _lbl = (t, h) => `<div class="form-group" style="margin:0;"><label>${t}</label>${h}</div>`
const _grid = (cols, h) => `<div style="display:grid;grid-template-columns:${cols};gap:12px;margin-bottom:12px;">${h}</div>`
const _ctx = (etq, titulo, sub = '', color = 'info') => `<div style="padding:12px 14px;background:var(--bg-secondary);border-radius:var(--radius-md);border-left:3px solid var(--color-${color});font-size:.88rem;line-height:1.6;margin-bottom:16px;">
  <div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.4px;color:var(--text-secondary);">${etq}</div>
  <div style="font-weight:600;font-size:1.05rem;margin-top:2px;">${titulo}</div>${sub ? `<div style="font-size:.85rem;color:var(--text-secondary);margin-top:2px;">${sub}</div>` : ''}</div>`
const _tbl = (heads, body, extra = '') => `<div style="border:1px solid var(--border-color);border-radius:var(--radius-md);overflow:visible;overflow-x:auto;${extra}"><table style="width:100%;border-collapse:collapse;margin:0;">
  <thead><tr style="background:var(--bg-secondary);">${heads.map(h => `<th style="text-align:${h.r ? 'right' : 'left'};padding:8px 10px;font-size:.78rem;${h.w ? `width:${h.w};` : ''}">${h.t ?? h}</th>`).join('')}</tr></thead>
  <tbody>${body}</tbody></table></div>`
const _td = (h, r = false) => `<td style="padding:8px 10px;vertical-align:top;${r ? 'text-align:right;' : ''}">${h}</td>`
const _tr = (h, anul = false) => `<tr style="border-top:1px solid var(--border-color);${anul ? 'opacity:.5;text-decoration:line-through;' : ''}">${h}</tr>`
const _vacio = (n, t) => `<tr><td colspan="${n}" style="padding:14px;text-align:center;color:var(--text-secondary);">${t}</td></tr>`
const _kpi = (t, h) => `<div style="padding:10px 12px;background:var(--bg-secondary);border-radius:var(--radius-md);"><div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.4px;color:var(--text-secondary);">${t}</div><div style="margin-top:3px;">${h}</div></div>`
const _aviso = (h, color = 'warning') => `<div style="padding:10px 12px;border-left:3px solid var(--color-${color});background:var(--bg-secondary);border-radius:var(--radius-md);margin-bottom:14px;font-size:.88rem;">${h}</div>`

function _modal(id, titulo, cuerpo, ancho = 860, pie = '') {
  document.getElementById(id)?.remove()
  document.body.insertAdjacentHTML('beforeend', `<div id="${id}" class="modal"><div class="modal-content" style="width:min(94vw,${ancho}px);max-width:min(94vw,${ancho}px);max-height:90vh;overflow-y:auto;box-sizing:border-box;">
    <div class="modal-header"><h3 class="modal-title">${titulo}</h3><button type="button" class="modal-close" onclick="closeModal('${id}')">✕</button></div>
    <div style="padding:16px 20px 4px;">${cuerpo}</div>${pie ? `<div class="modal-footer">${pie}</div>` : ''}</div></div>`)
  window.openModal(id)
  return document.getElementById(id)
}
const _cerrar = id => { window.closeModal(id); setTimeout(() => document.getElementById(id)?.remove(), 250) }
const _btn = (id, t, cls = 'btn-secondary') => `<button type="button" class="btn ${cls}" id="${id}">${t}</button>`

function _pedirMotivo(titulo, aviso = '') {
  return new Promise(res => {
    const id = 'os-motivo'
    _modal(id, titulo, `${aviso ? _aviso(aviso, 'warning') : ''}${_lbl('Motivo *', '<textarea id="osMotivoTxt" rows="3" style="width:100%;"></textarea>')}`, 520,
      _btn('osMotivoNo', 'Cancelar') + _btn('osMotivoSi', 'Confirmar', 'btn-primary'))
    document.getElementById('osMotivoNo').onclick = () => { _cerrar(id); res(null) }
    document.getElementById('osMotivoSi').onclick = () => {
      const v = document.getElementById('osMotivoTxt').value.trim()
      if (!v) { showToast('Indica el motivo', 'warning'); return }
      _cerrar(id); res(v)
    }
  })
}
async function _hacer(fn, ok) {
  try { const r = await fn(); if (ok) showToast(ok, 'success'); return r ?? true }
  catch (e) { console.error(e); showToast(e.message || String(e), 'danger', 7000); return false }
}

// ─── LISTA (tabla operativa: filtros + ⋮ columnas) ───────────────────────────
let _osFilas = []
export async function renderOS() {
  const host = document.getElementById('tabla-os'); if (!host) return
  host.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Cargando...</p>'
  try {
    await _cargarCatalogos()
    const lista = (await L.getOSLista()).sort((a, b) => b.id - a.id)
    if (!lista.length) { _osFilas = []; host.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Aún no hay órdenes de servicio. Se crean desde un PK/COT de tela estampada o con «＋ Nueva Orden de Servicio».</p>'; return }
    const ids = lista.map(o => o.id)
    const { data: lins } = await supabase.from('os_lineas').select('os_id, diseno_id, cot_numero').in('os_id', ids)
    const [{ data: env }, { data: rec }] = await Promise.all([
      supabase.from('os_envios').select('id, os_id, estado').in('os_id', ids), supabase.from('os_recepciones').select('id, os_id, estado').in('os_id', ids)])
    const eIds = (env || []).filter(e => e.estado === 'emitida').map(e => e.id), rIds = (rec || []).filter(e => e.estado === 'emitida').map(e => e.id)
    const [{ data: le }, { data: lr }] = await Promise.all([
      eIds.length ? supabase.from('os_envio_lineas').select('envio_id, cantidad').in('envio_id', eIds) : { data: [] },
      rIds.length ? supabase.from('os_recepcion_lineas').select('recepcion_id, cantidad').in('recepcion_id', rIds) : { data: [] }])
    const sumEnv = {}, sumRec = {}
    for (const l of le || []) { const o = env.find(e => e.id === l.envio_id).os_id; sumEnv[o] = (sumEnv[o] || 0) + (+l.cantidad || 0) }
    for (const l of lr || []) { const o = rec.find(e => e.id === l.recepcion_id).os_id; sumRec[o] = (sumRec[o] || 0) + (+l.cantidad || 0) }
    _osFilas = lista.map(o => {
      const ml = (lins || []).filter(x => x.os_id === o.id)
      const dis = [...new Set(ml.map(x => _dis(x.diseno_id)?.codigo).filter(Boolean))].join(', ') || _dis(o.diseno_id)?.codigo || '—'
      const cot = [...new Set(ml.map(x => x.cot_numero).filter(Boolean))].join(', ') || o.cot_numero || '—'
      const prov = nomC(_prov(o.proveedor_id))
      return { o, dis, cot, prov, env: sumEnv[o.id] || 0, rec: sumRec[o.id] || 0,
        q: `${o.numero} ${prov} ${docC(_prov(o.proveedor_id))} ${dis} ${cot} ${nomI(_item(o.item_origen_id))} ${nomI(_item(o.item_destino_id))}`.toLowerCase() }
    })
    _pintarOS()
  } catch (e) { console.error(e); host.innerHTML = `<p style="color:var(--color-danger);text-align:center;">No se pudo cargar: ${esc(e.message)}. ¿Corriste los SQL 180 y 191?</p>` }
}
function _pintarOS() {
  const host = document.getElementById('tabla-os'); if (!host) return
  const q = (document.getElementById('osFiltroTxt')?.value || '').trim().toLowerCase(), est = document.getElementById('osFiltroEstado')?.value || ''
  const f = _osFilas.filter(r => (!est || r.o.estado === est) && (!q || q.split(/\s+/).every(w => r.q.includes(w))))
  if (!f.length) { host.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Ninguna orden coincide con el filtro.</p>'; return }
  host.innerHTML = `<table id="tbl-os"><thead><tr><th>Empresa</th><th>N°</th><th>Fecha</th><th>Taller</th><th>Diseños</th><th>Tela → Estampada</th><th>PK / COT</th><th style="text-align:right;">Enviado</th><th style="text-align:right;">Recibido</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
    ${f.map(({ o, dis, cot, prov, env, rec }) => {
      const [t, cls] = L.ESTADOS_OS[o.estado] || [o.estado, 'badge-secondary']
      return `<tr><td>${badgeEmpresa(o.empresa_id)}</td><td><strong>${esc(o.numero)}</strong></td><td>${fechaDMY(o.fecha, '-')}</td><td>${esc(prov)}</td><td>${esc(dis)}</td>
        <td style="font-size:.85rem;">${esc(nomI(_item(o.item_origen_id)))}<br>→ ${esc(nomI(_item(o.item_destino_id)))}</td><td>${esc(cot)}</td>
        <td style="text-align:right;white-space:nowrap;">${env ? formatQty(env, 2) + ' m' : '—'}</td><td style="text-align:right;white-space:nowrap;">${rec ? formatQty(rec, 2) + ' m' : '—'}</td>
        <td><span class="badge ${cls}">${t}</span></td>
        <td>${menuAccionesFila([
          { label: 'Ver detalle', icono: '👁', onclick: `window.osVer(${o.id})` },
          o.estado !== 'anulada' ? { label: 'Editar', icono: '✏️', onclick: `window.osEditar(${o.id})` } : null,
          o.estado === 'abierta' ? { separador: true } : null,
          o.estado === 'abierta' ? { label: 'Anular', icono: '🚫', peligro: true, onclick: `window.osAnular(${o.id})` } : null,
          o.estado === 'abierta' ? { label: 'Eliminar', icono: '✕', peligro: true, onclick: `window.osEliminar(${o.id})` } : null
        ])}</td></tr>`
    }).join('')}</tbody></table>`
  try { columnasAuto(document.getElementById('tbl-os'), 'os_lista') } catch { /* sin menú ⋮ */ }
}
window.osFiltrar = _pintarOS

// ─── ORDEN: nueva / editar ───────────────────────────────────────────────────
async function _packingsAbiertos(empresaId) {
  const { data } = await supabase.from('packing').select('id, numero, estado, observaciones, contact_id, empresa_id').eq('empresa_id', empresaId).in('estado', ['cotizacion', 'borrador', 'enviado', 'parcial']).order('id', { ascending: false }).limit(300)
  const ids = [...new Set((data || []).map(p => p.contact_id).filter(Boolean))]
  const { data: cs } = ids.length ? await supabase.from('contacts').select('id, nombre').in('id', ids) : { data: [] }
  return (data || []).map(p => ({ ...p, cliente: (cs || []).find(c => c.id === p.contact_id)?.nombre || '' }))
}
/** Metros e ítem estampado de un PK (líneas cuya descripción dice ESTAMPAD; si no hay, todas). */
async function _lineasPK(packingId) {
  const { data } = await supabase.from('detalle_packing').select('item_id, descripcion, cantidad, cantidad_unidades').eq('packing_id', packingId)
  const ls = data || [], est = ls.filter(l => /ESTAMPAD/i.test(l.descripcion || ''))
  const use = est.length ? est : ls
  return { itemId: use[0]?.item_id || null, metros: +use.reduce((t, l) => t + (+l.cantidad || 0), 0).toFixed(2), unidades: use.reduce((t, l) => t + (+l.cantidad_unidades || 0), 0) }
}

async function _abrirFormOS(os, pre = {}) {
  await _cargarCatalogos()
  const empId = os?.empresa_id ?? empresaTrabajoCtx()
  let perm = { proveedor: true, itemOrigen: true, itemDestino: true }, lineas0 = pre.lineas || []
  if (os) { const d = await L.getOSDetalle(os.id); perm = L.permisosEdicion(d); lineas0 = d.lineas }
  const pks = await _packingsAbiertos(empId)
  const v = { ...pre, ...(os || {}) }
  const m = _modal('os-form', os ? `Editar ${esc(os.numero)}` : 'Nueva Orden de Servicio', `
    ${_ctx(os ? 'Orden de servicio' : 'Nueva orden · estampado', os ? esc(os.numero) : 'Define qué tela sale y cuál vuelve estampada', `Empresa: <strong>${esc(nombreEmpresa(empId))}</strong> · una orden puede agrupar varios PK/COT (una línea por diseño). La guía de traslado y el ingreso se registran después.`)}
    ${_sec('Datos de la orden', _grid('2fr 1fr', _lbl('Taller (proveedor) *', '<div id="osfProv"></div>') + _lbl('Fecha', `<input type="date" id="osfFecha" value="${v.fecha || hoy()}">`)) +
      _grid('1fr 1fr', _lbl('Tela que se envía (ítem origen) *', '<div id="osfOri"></div>') + _lbl('Tela que vuelve estampada (ítem destino) *', '<div id="osfDes"></div>')))}
    ${_sec('Diseños y PK/COT que atiende', '<div id="osfLineasHost"></div><button type="button" class="btn btn-secondary btn-small" id="osfAddLinea" style="margin-top:8px;">＋ Agregar diseño / PK</button>')}
    ${_sec('Adicionales', _lbl('Observaciones', `<textarea id="osfObs" rows="2" style="width:100%;">${esc(v.observaciones || '')}</textarea>`) + '<div style="height:10px;"></div>' + _lbl('📷 Foto / archivo del diseño (opcional)', '<input type="file" id="osfFoto" accept="image/*,.pdf" multiple>'))}`,
    980, _btn('osfCancel', 'Cancelar') + _btn('osfGuardar', os ? '💾 Guardar cambios' : '💾 Crear orden', 'btn-primary'))
  const mk = (id, ops, val, ph, extra = {}) => crearBuscador(m.querySelector(id), { opciones: ops, valor: val || '', placeholder: ph, flotante: true, ...extra })
  const bProv = mk('#osfProv', _opProv(), v.proveedor_id, 'Busca por nombre o RUC…')
  const bOri = mk('#osfOri', _opItems(), v.item_origen_id, 'Ej. Tela cruda')
  const bDes = mk('#osfDes', _opItems(), v.item_destino_id, 'Ej. Tela estampada (116/119)')
  const bloquear = (host, ok, msg) => { if (!ok) { host.style.pointerEvents = 'none'; host.style.opacity = '.55'; host.title = msg } }
  bloquear(m.querySelector('#osfProv'), perm.proveedor, 'Ya tiene guía o factura: no se cambia el taller')
  bloquear(m.querySelector('#osfOri'), perm.itemOrigen, 'Ya se envió tela: no se cambia el ítem origen')
  bloquear(m.querySelector('#osfDes'), perm.itemDestino, 'Ya hay ingresos: no se cambia el ítem destino')
  const filas = []
  m.querySelector('#osfLineasHost').innerHTML = _tbl([{ t: 'PK / COT (opcional)' }, { t: 'Diseño *', w: '210px' }, { t: 'Metros pedidos', w: '140px' }, { t: '', w: '44px' }], '')
  const tbody = m.querySelector('#osfLineasHost tbody')
  const nuevaFila = (l = {}) => {
    const tr = document.createElement('tr'); tr.style.borderTop = '1px solid var(--border-color)'
    tr.innerHTML = `${_td('<div class="osfPk"></div><small class="osfHint" style="display:block;margin-top:4px;color:var(--text-secondary);"></small>')}${_td('<div class="osfDis"></div>')}${_td(`<input type="number" class="osfMet" step="0.01" min="0" style="width:100%;" value="${l.cantidad_pedida ?? ''}">`)}${_td('<button type="button" class="btn btn-secondary btn-small osfDel" title="Quitar">✕</button>')}`
    tbody.appendChild(tr)
    const hint = tr.querySelector('.osfHint')
    const bpk = crearBuscador(tr.querySelector('.osfPk'), { opciones: pks.map(p => ({ v: p.id, l: p.numero, sub: `${p.cliente} · ${p.estado}` })), valor: l.packing_id || '', placeholder: '— sin PK —', flotante: true,
      onChange: v => alElegirPK(v, true) })
    const bd = crearBuscador(tr.querySelector('.osfDis'), { opciones: _opDis(), valor: l.diseno_id || '', placeholder: 'Diseño…', flotante: true,
      nuevo: { label: 'Nuevo diseño', onClick: () => _nuevoDiseno(async d => { _cache.disenos.push(d); filas.forEach(f => f.bd.setOpciones(_opDis())); bd.set(String(d.id)) }) } })
    async function alElegirPK(val, auto) {
      const pk = pks.find(p => p.id === +val)
      hint.textContent = pk ? (pk.observaciones ? 'Obs.: ' + pk.observaciones.replace(/\s+/g, ' ').slice(0, 220) : '(sin observaciones)') : ''
      if (pk && auto) { const r = await _lineasPK(pk.id); const mi = tr.querySelector('.osfMet'); if (r.metros && !mi.value) mi.value = r.metros; if (r.itemId && !bDes.get()) bDes.set(String(r.itemId)) }
    }
    alElegirPK(l.packing_id, false)
    tr.querySelector('.osfDel').onclick = () => { if (filas.length > 1) { tr.remove(); filas.splice(filas.findIndex(f => f.tr === tr), 1) } }
    filas.push({ tr, bd, bpk })
  }
  m.querySelector('#osfAddLinea').onclick = () => nuevaFila()
  ;(lineas0.length ? lineas0 : [{}]).forEach(nuevaFila)
  m.querySelector('#osfCancel').onclick = () => _cerrar('os-form')
  m.querySelector('#osfGuardar').onclick = async ev => {
    const btn = ev.currentTarget; btn.disabled = true
    const lineas = filas.map(f => { const pk = pks.find(p => p.id === +f.bpk.get()); return { diseno_id: f.bd.get(), packing_id: pk?.id || null, cot_numero: pk?.numero || null, cantidad_pedida: f.tr.querySelector('.osfMet').value } })
    const datos = { proveedor_id: bProv.get(), item_origen_id: bOri.get(), item_destino_id: bDes.get(), fecha: m.querySelector('#osfFecha').value, observaciones: m.querySelector('#osfObs').value.trim() || null, lineas }
    const r = await _hacer(async () => {
      const o = os ? await L.actualizarOS(os.id, datos) : await L.crearOS(datos)
      const files = [...m.querySelector('#osfFoto').files]
      if (files.length) {
        const u = await getCurrentUser()
        const rs = await subirAdjuntos('orden_servicio', o.id, files.map(file => ({ file, concepto: 'diseno' })), u?.db_id || null)
        if (rs.errores.length) showToast('Orden guardada, pero: ' + rs.errores.join(' · '), 'warning')
      }
      return o
    }, os ? 'Orden actualizada' : 'Orden creada')
    btn.disabled = false
    if (r) { _cerrar('os-form'); await renderOS(); if (!os) window.osVer(r.id) }
  }
}
function _nuevoDiseno(alCrear) {
  const m = _modal('os-diseno', 'Nuevo diseño', `${_ctx('Catálogo de diseños', 'El código del diseño será el N° de lote', 'Ej. DIS-045 — sin espacios.')}
    ${_grid('1fr 2fr', _lbl('Código *', '<input type="text" id="osdCod" placeholder="DIS-045" style="text-transform:uppercase;">') + _lbl('Nombre / descripción', '<input type="text" id="osdNom" placeholder="Ej. Floral azul">'))}`, 600,
    _btn('osdNo', 'Cancelar') + _btn('osdOk', '💾 Guardar diseño', 'btn-primary'))
  m.querySelector('#osdNo').onclick = () => _cerrar('os-diseno')
  m.querySelector('#osdOk').onclick = async () => {
    const r = await _hacer(() => L.crearDiseno({ codigo: m.querySelector('#osdCod').value, nombre: m.querySelector('#osdNom').value }), 'Diseño creado')
    if (r) { _cerrar('os-diseno'); await alCrear(r) }
  }
}

window.osNueva = () => _abrirFormOS(null)
window.osEditar = async id => { const { data } = await supabase.from('ordenes_servicio').select('*').eq('id', id).single(); if (data) _abrirFormOS(data) }
/** Gancho desde Ventas (PK/COT): abre el formulario precargado con el PK. */
window.osNuevaDesdeCOT = async (packingId, pre = {}) => {
  const { data: pk } = await supabase.from('packing').select('id, numero, empresa_id').eq('id', packingId).single()
  if (pk && Number(pk.empresa_id) !== Number(empresaTrabajoCtx())) { showToast(`Este PK/COT es de ${nombreEmpresa(pk.empresa_id)}: cambia la empresa de trabajo en la cabecera.`, 'warning', 6000); return }
  const { data: lx } = await supabase.from('os_lineas').select('os_id').eq('packing_id', packingId)
  const { data: ya } = (lx || []).length ? await supabase.from('ordenes_servicio').select('id, numero, estado').in('id', lx.map(x => x.os_id)).neq('estado', 'anulada') : { data: [] }
  if (ya?.length && !confirm(`Este PK/COT ya está en la orden ${ya.map(o => o.numero).join(', ')}. ¿Crear otra de todas formas?`)) return
  const r = await _lineasPK(packingId)
  _abrirFormOS(null, { item_destino_id: r.itemId || '', lineas: [{ packing_id: packingId, cot_numero: pk?.numero || '', cantidad_pedida: r.metros || '' }], ...pre })
}
window.osEliminar = async id => {
  const d = await L.getOSDetalle(id); if (!d) return
  const err = await L.validarEliminarOS(d); if (err) { showToast(err, 'warning', 6000); return }
  if (!confirm(`¿Eliminar ${d.os.numero}? No se puede deshacer.`)) return
  if (await _hacer(() => L.eliminarOS(id), 'Orden eliminada')) { _cerrar('os-detalle'); renderOS() }
}
window.osAnular = async id => {
  const m = await _pedirMotivo('Anular orden de servicio'); if (!m) return
  if (await _hacer(() => L.anularOS(id, m), 'Orden anulada')) { _cerrar('os-detalle'); renderOS() }
}

// ─── DETALLE ─────────────────────────────────────────────────────────────────
async function _adjHtml(entidad, id) {
  const a = await getAdjuntos(entidad, id)
  if (!a.length) return '<span style="color:var(--text-secondary);">Sin archivos</span>'
  const out = []
  for (const x of a) {
    const { data } = await supabase.storage.from('tesoreria-adjuntos').createSignedUrl(x.path, 3600)
    out.push(data?.signedUrl ? `<a href="${data.signedUrl}" target="_blank" rel="noopener">${esc(x.nombre)}</a>` : esc(x.nombre))
  }
  return out.join(' · ')
}

window.osVer = async osId => {
  try { await _cargarCatalogos() } catch { /* se reintenta abajo */ }
  try { await L.recostearOS(osId) } catch (e) { console.warn('recosteo OS', e) }   // por si la factura se editó/anuló
  const d = await L.getOSDetalle(osId); if (!d) { showToast('La orden ya no existe', 'warning'); return }
  const o = d.os, r = L.resumenOS(d), [tEst, cEst] = L.ESTADOS_OS[o.estado] || [o.estado, '']
  const anulada = o.estado === 'anulada', cerrada = o.estado === 'recibida'
  const adj = await _adjHtml('orden_servicio', o.id)
  const idsLote = [...new Set(d.envios.flatMap(e => e.lineas.map(l => l.lote_id)))]
  const { data: lotesEnv } = idsLote.length ? await supabase.from('lotes').select('id, numero_lote').in('id', idsLote) : { data: [] }
  const nLote = id => (lotesEnv || []).find(x => x.id === id)?.numero_lote || `#${id}`
  const lineasLotes = (ls, uid) => {
    const fila = l => `<div style="white-space:nowrap;">Lote <strong>${esc(nLote(l.lote_id))}</strong> · ${formatQty(l.cantidad, 2)} m · ${l.cantidad_unidades || 0} rollo(s)</div>`
    if (ls.length <= 3) return ls.map(fila).join('')
    return ls.slice(0, 3).map(fila).join('') + `<div id="${uid}" style="display:none;">${ls.slice(3).map(fila).join('')}</div>` +
      `<a href="#" style="font-size:.82rem;" onclick="event.preventDefault();var b=document.getElementById('${uid}');var o=b.style.display==='none';b.style.display=o?'':'none';this.textContent=o?'▴ Ocultar':'▾ Ver ${ls.length - 3} más';">▾ Ver ${ls.length - 3} más</a>`
  }
  const envHtml = d.envios.map(e => {
    const tot = e.lineas.reduce((s, l) => s + (+l.cantidad || 0), 0)
    return _tr(`${_td(`<strong>${esc(e.numero_guia)}</strong><br><small>${fechaDMY(e.fecha, '-')} · ${esc(L.motivoTxt(e.motivo))}</small>`)}
      ${_td(lineasLotes(e.lineas, 'envl' + e.id))}
      ${_td(`<strong>${formatQty(tot, 2)} m</strong><br><small>${e.lineas.reduce((a, l) => a + (+l.cantidad_unidades || 0), 0)} rollo(s) · ${e.lineas.length} lote(s)</small>`, true)}${_td(e.estado === 'emitida' ? '<span class="badge badge-success">Vigente</span>' : `<span class="badge badge-danger" title="${esc(e.motivo_anulacion || '')}">Anulada</span>`)}
      ${_td(e.estado === 'emitida' && !anulada ? menuAccionesFila([{ label: 'Editar datos', icono: '✏️', onclick: `window.osEditarEnvio(${e.id},${o.id})` }, { label: 'Anular guía', icono: '🚫', peligro: true, onclick: `window.osAnularEnvio(${e.id},${o.id})` }]) : '')}`, e.estado === 'anulada')
  }).join('') || _vacio(5, 'Aún no se envió tela al taller')
  const facsVig = d.compras.filter(x => x.os_id === o.id && L.facturaVigente(x))
  const recHtml = d.recepciones.map(rc => rc.lineas.map((l, i) => {
    const c = d.compras.find(x => x.id === l.compra_id)
    const sel = rc.estado === 'emitida' && !anulada
      ? `<select onchange="window.osAsignarFactura(${l.id},this.value,${o.id})" style="max-width:190px;"><option value="">— sin factura —</option>${facsVig.map(x => `<option value="${x.id}" ${x.id === l.compra_id ? 'selected' : ''}>${esc(x.referencia || x.numero || '#' + x.id)}</option>`).join('')}</select>` : esc(c?.referencia || c?.numero || '—')
    return _tr(`${_td(i === 0 ? `<strong>${esc(rc.numero_guia || '(sin guía)')}</strong><br><small>${fechaDMY(rc.fecha, '-')}</small>` : '')}
      ${_td(esc(_dis(l.diseno_id)?.codigo || '—'))}${_td(esc(l.numero_lote))}${_td(`${formatQty(l.cantidad, 2)} m<br><small>${l.cantidad_unidades || 0} rollo(s)</small>`, true)}
      ${_td(sel)}${_td(`${cost4(l.costo_tela_unit)} + ${cost4(l.costo_servicio_unit)}<br><strong>${cost4(l.costo_unitario)}</strong> <span class="badge ${l.costo_estado === 'definitivo' ? 'badge-success' : 'badge-warning'}">${l.costo_estado}</span>`, true)}
      ${_td(i === 0 ? (rc.estado === 'emitida' && !anulada ? menuAccionesFila([{ label: 'Editar datos', icono: '✏️', onclick: `window.osEditarRecepcion(${rc.id},${o.id})` }, { label: 'Anular ingreso', icono: '🚫', peligro: true, onclick: `window.osAnularRecepcion(${rc.id},${o.id})` }]) : (rc.estado === 'anulada' ? '<span class="badge badge-danger">Anulado</span>' : '')) : '')}`, rc.estado === 'anulada')
  }).join('')).join('') || _vacio(7, 'Aún no se recibió tela estampada')
  const factHtml = d.compras.filter(c => c.os_id === o.id).map(c => _tr(`${_td(`<strong>${esc(c.referencia || c.numero)}</strong><br><small>${fechaDMY(c.fecha_emision, '-')}</small>`)}
    ${_td(`${c.currency || 'PEN'} ${money(c.subtotal)} <small>(sin IGV)</small>`, true)}${_td(+c.cantidad > 1 ? formatQty(c.cantidad, 2) + ' m' : '—', true)}${_td(c.detraccion_aplica ? `Detr. ${money(c.detraccion_monto)}` : '—')}
    ${_td(anulada ? '' : menuAccionesFila([{ label: 'Desvincular', icono: '🔓', peligro: true, onclick: `window.osDesvincular(${o.id},${c.id})` }]))}`, !L.facturaVigente(c))).join('') || _vacio(5, 'Sin facturas de servicio vinculadas')
  const mermaTxt = r.enviado > 0 && r.recibido > 0 ? `<span style="color:${r.merma > 0.0005 ? 'var(--color-warning)' : 'var(--color-success)'};font-weight:600;">${formatQty(r.merma, 2)} m (${r.mermaPct.toFixed(1)} %)</span>` : '—'
  const porDis = L.resumenPorDiseno(d)
  const pie = (o.estado === 'recibida' ? _btn('osdReab', '↩ Reabrir') : '') +
    (!anulada && !cerrada && d.recepciones.some(x => x.estado === 'emitida') ? _btn('osdCerrar', '✔ Cerrar orden', 'btn-primary') : '') +
    (!anulada ? _btn('osdEditar', '✏️ Editar') : '') + _btn('osdFin', 'Cerrar ventana')
  const m = _modal('os-detalle', `Orden de servicio ${esc(o.numero)} <span class="badge ${cEst}" style="margin-left:8px;">${tEst}</span>`, `
    ${_ctx('Taller', esc(nomC(_prov(o.proveedor_id))), `${badgeEmpresa(o.empresa_id)} · ${fechaDMY(o.fecha, '-')} · ${esc(nomI(_item(o.item_origen_id)))} → ${esc(nomI(_item(o.item_destino_id)))}`)}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:16px;">
      ${_kpi('Diseños (pedido → recibido)', porDis.map(x => { const dd = _dis(x.diseno_id); return `<div style="margin-bottom:6px;"><div style="font-size:1.05rem;font-weight:700;line-height:1.2;">${esc(dd?.nombre || dd?.codigo || '—')} <small style="font-size:.7rem;font-weight:400;color:var(--text-secondary);">${esc(dd?.codigo || '')}</small></div><div style="font-size:.85rem;">${x.pedido ? formatQty(x.pedido, 2) : '—'} → ${formatQty(x.recibido, 2)} m${x.cots.length ? ' <small style="color:var(--text-secondary);">(' + esc(x.cots.join(', ')) + ')</small>' : ''}</div></div>` }).join('') || '—')}
      ${_kpi('Enviado / Recibido', `<strong>${formatQty(r.enviado, 2)} m</strong> / <strong>${formatQty(r.recibido, 2)} m</strong><br><small>${r.rollosEnv} → ${r.rollosRec} rollos</small>`)}
      ${_kpi('Merma', mermaTxt)}
      ${_kpi('Valor de la tela enviada', `<strong>S/ ${money(r.valorEnviado)}</strong>`)}</div>
    <div style="margin-bottom:14px;font-size:.88rem;">📎 Diseño: ${adj}</div>
    ${r.sinFactura && r.recibido > 0 ? _aviso(`⚠️ ${r.sinFactura} línea(s) de ingreso sin factura de servicio: el costo está <strong>provisional</strong> (solo tela).`) : ''}
    ${_sec('① Guías de traslado al taller', _tbl([{ t: 'Guía' }, { t: 'Detalle' }, { t: 'Metros', r: true }, { t: 'Estado' }, { t: 'Acciones', w: '80px' }], envHtml) +
      (!anulada && !cerrada ? '<button type="button" class="btn btn-secondary btn-small" style="margin-top:8px;" onclick="window.osNuevoEnvio(' + o.id + ')">＋ Registrar guía de traslado</button>' : ''))}
    ${_sec('② Facturas del taller (servicio de estampado)', _tbl([{ t: 'Factura' }, { t: 'Importe', r: true }, { t: 'Metros fact.', r: true }, { t: 'Detracción' }, { t: 'Acciones', w: '80px' }], factHtml) +
      (!anulada ? '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;"><button type="button" class="btn btn-secondary btn-small" onclick="window.osVincular(' + o.id + ')">🔗 Vincular factura existente</button><button type="button" class="btn btn-secondary btn-small" onclick="window.osNuevaFactura(' + o.id + ')">＋ Registrar factura de servicio</button></div>' : ''))}
    ${_sec('③ Ingreso de tela estampada (un lote por diseño)', _tbl([{ t: 'Guía taller' }, { t: 'Diseño' }, { t: 'Lote' }, { t: 'Metros', r: true }, { t: 'Factura' }, { t: 'Costo/m (tela + servicio)', r: true }, { t: 'Acciones', w: '80px' }], recHtml) +
      (!anulada && !cerrada && d.envios.some(e => e.estado === 'emitida') ? '<button type="button" class="btn btn-secondary btn-small" style="margin-top:8px;" onclick="window.osNuevaRecepcion(' + o.id + ')">＋ Registrar ingreso</button>' : ''))}`, 1120, pie)
  m.querySelector('#osdFin').onclick = () => _cerrar('os-detalle')
  m.querySelector('#osdEditar') && (m.querySelector('#osdEditar').onclick = () => { _cerrar('os-detalle'); window.osEditar(osId) })
  m.querySelector('#osdCerrar') && (m.querySelector('#osdCerrar').onclick = () => window.osCerrar(osId))
  m.querySelector('#osdReab') && (m.querySelector('#osdReab').onclick = () => window.osReabrir(osId))
}
const _refrescar = async id => { await renderOS(); if (document.getElementById('os-detalle')) window.osVer(id) }

window.osCerrar = async id => {
  const d = await L.getOSDetalle(id), r = L.resumenOS(d)
  const msg = r.merma > 0.0005 ? `Se enviaron ${formatQty(r.enviado, 2)} m y se recibieron ${formatQty(r.recibido, 2)} m. La merma de ${formatQty(r.merma, 2)} m quedará cargada al costo y se avisará en la campanita. ¿Cerrar la orden?` : '¿Cerrar la orden? El costo pasará a definitivo (si todas las líneas tienen factura).'
  if (!confirm(msg)) return
  if (await _hacer(() => L.cerrarOS(id), 'Orden cerrada')) _refrescar(id)
}
window.osReabrir = async id => { if (confirm('¿Reabrir la orden? Volverá a repartirse el costo con los metros enviados.') && await _hacer(() => L.reabrirOS(id), 'Orden reabierta')) _refrescar(id) }
window.osAsignarFactura = async (lineaId, compraId, osId) => {
  const r = await _hacer(() => L.asignarFacturaLinea(lineaId, compraId || null), 'Factura asignada, costo recalculado')
  if (r?.advertencia) showToast(r.advertencia, 'warning', 6000)
  _refrescar(osId)
}
window.osDesvincular = async (osId, compraId) => { if (confirm('¿Desvincular esta factura de la orden?') && await _hacer(() => L.desvincularFactura(osId, compraId), 'Factura desvinculada')) _refrescar(osId) }

window.osVincular = async osId => {
  const d = await L.getOSDetalle(osId), cand = await L.facturasVinculables(d.os)
  const m = _modal('os-vincular', 'Vincular factura de servicio', `${_ctx('Orden de servicio', esc(d.os.numero), `Facturas de <strong>${esc(nomC(_prov(d.os.proveedor_id)))}</strong>, tipo Servicio, aún sin orden.`)}
    ${cand.length ? _tbl([{ t: '', w: '100px' }, 'Factura', 'Fecha', { t: 'Subtotal', r: true }], cand.map(c => _tr(`${_td(`<button type="button" class="btn btn-primary btn-small" data-c="${c.id}">Vincular</button>`)}${_td(esc(c.referencia || c.numero))}${_td(fechaDMY(c.fecha_emision, '-'))}${_td(`${c.currency || 'PEN'} ${money(c.subtotal)}`, true)}`)).join(''))
      : '<p style="color:var(--text-secondary);">No hay facturas de servicio de este taller sin vincular. Usa «＋ Registrar factura de servicio».</p>'}`, 760, _btn('osvNo', 'Cerrar'))
  m.querySelector('#osvNo').onclick = () => _cerrar('os-vincular')
  m.querySelectorAll('button[data-c]').forEach(b => b.onclick = async () => { if (await _hacer(() => L.vincularFactura(osId, +b.dataset.c), 'Factura vinculada')) { _cerrar('os-vincular'); _refrescar(osId) } })
}
window.osNuevaFactura = osId => {
  _cerrar('os-detalle')
  if (typeof window.abrirCompraServicioParaOS === 'function') window.abrirCompraServicioParaOS(osId)
  else showToast('Abre Compras → «Servicio» y elige la orden en el bloque «Orden de servicio».', 'info')
}

// ─── GUÍA DE TRASLADO (envío) ────────────────────────────────────────────────
async function _direccionesEmpresa(empresaId) {
  const { data } = await supabase.from('empresa_config').select('razon_social, direccion, direccion_2').eq('id', empresaId).single()
  return { principal: (data?.direccion || '').trim(), segunda: (data?.direccion_2 || '').trim() }
}
window.osNuevoEnvio = async osId => {
  const d = await L.getOSDetalle(osId), o = d.os
  const [stock, zonas, dirs] = await Promise.all([L.lotesConStockItem(o.item_origen_id, o.empresa_id), L.zonasReales(o.empresa_id), _direccionesEmpresa(o.empresa_id)])
  const prov = _prov(o.proveedor_id)
  const dirProv = [prov?.direccion, prov?.distrito, prov?.provincia].filter(Boolean).join(' - ')
  const zlabel = id => zonas.find(z => z.id === id)?.label || `Zona ${id}`
  const opsLote = stock.flatMap(s => s.zonas.map(z => ({ v: `${s.lote.id}|${z.ubicacion_id}`, l: `Lote ${s.lote.numero_lote} · ${zlabel(z.ubicacion_id)}`, sub: `${formatQty(z.cantidad, 2)} m${s.lote.es_peso_variable ? ' · rollos' : ''}` })))
  const opsPartida = [{ v: 'p', l: 'Domicilio fiscal (principal)', sub: dirs.principal.slice(0, 60) }, ...(dirs.segunda ? [{ v: 's', l: '2.º domicilio fiscal', sub: dirs.segunda.slice(0, 60) }] : [])]
  const m = _modal('os-envio', `Guía de traslado al taller · ${esc(o.numero)}`, `
    ${_ctx('Salida hacia Partners/Estampado', esc(nomI(_item(o.item_origen_id))), `Taller: <strong>${esc(nomC(prov))}</strong> · la guía se emite en Odoo; aquí solo se registra. Los rollos quedan «en servicio».`)}
    ${_sec('Datos de la guía', _grid('1.2fr 0.8fr 2fr', _lbl('N° guía (serie-número) *', '<input type="text" id="oseNum" placeholder="T001-00001234" style="text-transform:uppercase;">') + _lbl('Fecha *', `<input type="date" id="oseFecha" value="${hoy()}">`) + _lbl('Motivo de traslado (SUNAT) *', '<div id="oseMot"></div>')) +
      _grid(dirs.segunda ? '1fr 1.6fr 1.6fr' : '1fr 1fr', (dirs.segunda ? _lbl('Establecimiento de partida', '<div id="osePartSel"></div>') : '') + _lbl('Punto de partida', `<input type="text" id="osePar" value="${esc(dirs.principal)}" placeholder="Dirección del almacén">`) + _lbl('Punto de llegada (taller) *', `<input type="text" id="oseLle" value="${esc(dirProv)}" placeholder="Dirección fiscal del taller según la guía">`)))}
    ${_sec('Tela que sale — marca los lotes que viajan', `<div id="oseLineasHost"></div>`)}
    ${_sec('Adicionales', _lbl('Observaciones', '<textarea id="oseObs" rows="2" style="width:100%;"></textarea>') + '<div style="height:10px;"></div>' + _lbl('📎 Adjuntar guía (PDF/foto)', '<input type="file" id="oseFile" accept="image/*,.pdf">'))}`,
    1020, _btn('oseNo', 'Cancelar') + _btn('oseOk', '💾 Registrar guía', 'btn-primary'))
  const bMot = crearBuscador(m.querySelector('#oseMot'), { opciones: L.MOTIVOS_GRE.map(x => ({ v: x.c, l: `${x.c} - ${x.t}` })), valor: L.MOTIVO_GUIA_TRANSFORMACION, placeholder: 'Motivo…', flotante: true })
  if (dirs.segunda) crearBuscador(m.querySelector('#osePartSel'), { opciones: opsPartida, valor: 'p', placeholder: 'Domicilio…', flotante: true, onChange: v => { m.querySelector('#osePar').value = v === 's' ? dirs.segunda : dirs.principal } })
  // ── Lista de stock con casillas: marcas varios lotes a la vez; subtotales al pie ──
  const host = m.querySelector('#oseLineasHost')
  const num = 'width:100%;text-align:right;padding:4px 8px;'
  const filas = []   // { key, lid, uid, s, z, tr, tr2, chk, q, u, bultos }
  if (!stock.length) host.innerHTML = '<p style="color:var(--color-danger);margin:0;">No hay stock disponible de esta tela en zonas reales de la empresa.</p>'
  else {
    host.innerHTML = `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
        <input type="text" id="oseBus" placeholder="🔎 Filtrar lote o zona…" style="flex:1;min-width:200px;">
        <button type="button" class="btn btn-secondary btn-small" id="oseTodos">☑ Marcar visibles</button><button type="button" class="btn btn-secondary btn-small" id="oseNinguno">☐ Quitar todos</button></div>
      <div style="border:1px solid var(--border-color);border-radius:var(--radius-md);max-height:340px;overflow:auto;">
      <table style="width:100%;border-collapse:collapse;margin:0;"><thead><tr style="background:var(--bg-secondary);position:sticky;top:0;z-index:1;">
        <th style="width:36px;padding:8px 10px;"></th><th style="text-align:left;padding:8px 10px;font-size:.78rem;">Lote</th><th style="text-align:left;padding:8px 10px;font-size:.78rem;">Zona</th>
        <th style="text-align:right;padding:8px 10px;font-size:.78rem;width:110px;">Disp. (m)</th><th style="text-align:right;padding:8px 10px;font-size:.78rem;width:80px;">Disp. rollos</th>
        <th style="text-align:right;padding:8px 10px;font-size:.78rem;width:120px;">Enviar (m)</th><th style="text-align:right;padding:8px 10px;font-size:.78rem;width:90px;">Enviar rollos</th></tr></thead>
        <tbody id="oseBody"></tbody>
        <tfoot><tr style="background:var(--bg-secondary);font-weight:600;border-top:2px solid var(--border-color);"><td colspan="3" style="padding:8px 10px;" id="oseSubLotes"></td>
          <td style="padding:8px 10px;text-align:right;" id="oseSubDisp"></td><td style="padding:8px 10px;text-align:right;" id="oseSubDispU"></td>
          <td style="padding:8px 10px;text-align:right;" id="oseSubM">0.00</td><td style="padding:8px 10px;text-align:right;" id="oseSubU">0</td></tr></tfoot></table></div>`
    const tbody = host.querySelector('#oseBody')
    const resumen = () => {
      const sel = filas.filter(f => f.chk.checked)
      const tm = sel.reduce((a, f) => a + (+f.q.value || 0), 0), tu = sel.reduce((a, f) => a + (+f.u.value || 0), 0)
      host.querySelector('#oseSubLotes').textContent = `Seleccionado: ${sel.length} de ${filas.length} lote(s)`
      host.querySelector('#oseSubM').textContent = formatQty(tm, 2); host.querySelector('#oseSubU').textContent = tu
      host.querySelector('#oseSubDisp').textContent = formatQty(filas.reduce((a, f) => a + f.z.cantidad, 0), 2); host.querySelector('#oseSubDispU').textContent = filas.reduce((a, f) => a + f.z.unidades, 0)
    }
    const aplicar = async (f, on) => {
      f.chk.checked = on; f.tr.style.background = on ? 'var(--bg-secondary)' : ''
      if (f.s.lote.es_peso_variable) {
        if (on && !f.bultos) f.bultos = await L.bultosDisponiblesZona(f.lid, f.uid)
        f.tr2.style.display = on ? '' : 'none'
        if (on && !f.tr2.dataset.ok) {
          f.tr2.dataset.ok = 1
          f.tr2.firstChild.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:4px;">${f.bultos.map(b => `<label style="border:1px solid var(--border-color);border-radius:6px;padding:2px 7px;cursor:pointer;font-size:.8rem;text-transform:none;letter-spacing:0;font-weight:400;margin:0;"><input type="checkbox" class="oseB" value="${b.id}" data-m="${b.peso}" checked> ${esc(b.codigo_bulto || '#' + b.id)} · ${formatQty(b.peso, 2)} m</label>`).join('')}</div>`
          f.tr2.querySelectorAll('.oseB').forEach(c => c.onchange = () => { sumarRollos(f); resumen() })
        }
        if (on) sumarRollos(f); else { f.q.value = ''; f.u.value = '' }
      } else {
        f.q.disabled = f.u.disabled = !on
        f.q.value = on ? f.z.cantidad : ''; f.u.value = on ? f.z.unidades : ''
      }
      resumen()
    }
    const sumarRollos = f => { const c = [...f.tr2.querySelectorAll('.oseB:checked')]; f.q.value = +c.reduce((a, x) => a + (+x.dataset.m || 0), 0).toFixed(2); f.u.value = c.length }
    for (const s of stock) for (const z of s.zonas) {
      const tr = document.createElement('tr'); tr.style.borderTop = '1px solid var(--border-color)'
      const pv = s.lote.es_peso_variable
      tr.innerHTML = `<td style="padding:6px 10px;"><input type="checkbox" class="oseChk"></td><td style="padding:6px 10px;font-weight:600;">${esc(s.lote.numero_lote)}</td><td style="padding:6px 10px;">${esc(zlabel(z.ubicacion_id))}</td>
        <td style="padding:6px 10px;text-align:right;">${formatQty(z.cantidad, 2)}</td><td style="padding:6px 10px;text-align:right;">${z.unidades}</td>
        <td style="padding:4px 10px;"><input type="number" class="oseQ" step="0.01" min="0" max="${z.cantidad}" disabled ${pv ? 'readonly' : ''} style="${num}"></td>
        <td style="padding:4px 10px;"><input type="number" class="oseU" step="1" min="0" max="${z.unidades}" disabled readonly style="${num}"></td>`
      const tr2 = document.createElement('tr'); tr2.style.display = 'none'; tr2.innerHTML = '<td></td><td colspan="6" style="padding:0 10px 8px;"></td>'
      tr2.firstChild.remove()   // deja colspan=6 desplazado: celda vacía a la izquierda no hace falta
      tr2.firstChild.colSpan = 7
      tbody.appendChild(tr); tbody.appendChild(tr2)
      const f = { key: `${s.lote.id}|${z.ubicacion_id}`, lid: s.lote.id, uid: z.ubicacion_id, s, z, tr, tr2, chk: tr.querySelector('.oseChk'), q: tr.querySelector('.oseQ'), u: tr.querySelector('.oseU'), q0: z.cantidad }
      f.q.disabled = true; f.u.disabled = true
      if (!pv) { f.u.readOnly = false
        f.q.addEventListener('input', () => { f.u.value = z.cantidad > 0 ? Math.min(z.unidades, Math.round((+f.q.value || 0) / z.cantidad * z.unidades)) : 0; resumen() })   // rollos en proporción (editable)
        f.u.addEventListener('input', resumen) }
      f.chk.onchange = () => aplicar(f, f.chk.checked)
      filas.push(f)
    }
    host.querySelector('#oseBus').addEventListener('input', e => {
      const q = e.target.value.trim().toLowerCase()
      filas.forEach(f => { const ok = !q || `${f.s.lote.numero_lote} ${zlabel(f.uid)}`.toLowerCase().includes(q); f.tr.style.display = ok ? '' : 'none'; f.vis = ok; if (!ok) f.tr2.style.display = 'none'; else if (f.chk.checked && f.s.lote.es_peso_variable) f.tr2.style.display = '' })
    })
    host.querySelector('#oseTodos').onclick = async () => { for (const f of filas) if (f.tr.style.display !== 'none' && !f.chk.checked) await aplicar(f, true) }
    host.querySelector('#oseNinguno').onclick = async () => { for (const f of filas) if (f.chk.checked) await aplicar(f, false) }
    resumen()
  }
  m.querySelector('#oseNo').onclick = () => _cerrar('os-envio')
  m.querySelector('#oseOk').onclick = async ev => {
    const btn = ev.currentTarget; btn.disabled = true
    const lineas = filas.filter(f => f.chk.checked).map(f => ({ lote_id: f.lid, ubicacion_id: f.uid, cantidad: +f.q.value || 0, cantidad_unidades: +f.u.value || 0, bulto_ids: [...f.tr2.querySelectorAll('.oseB:checked')].map(c => +c.value) }))
    const r = await _hacer(async () => {
      const e = await L.registrarEnvio(osId, { numeroGuia: m.querySelector('#oseNum').value, fecha: m.querySelector('#oseFecha').value, motivo: bMot.get() || L.MOTIVO_GUIA_TRANSFORMACION, puntoPartida: m.querySelector('#osePar').value.trim(), puntoLlegada: m.querySelector('#oseLle').value, observaciones: m.querySelector('#oseObs').value.trim() || null, lineas })
      const f = m.querySelector('#oseFile').files[0]
      if (f) { const u = await getCurrentUser(); await subirAdjuntos('os_envio', e.id, [{ file: f, concepto: 'guia' }], u?.db_id || null) }
      return e
    }, 'Guía de traslado registrada')
    btn.disabled = false
    if (r) { _cerrar('os-envio'); _refrescar(osId) }
  }
}
window.osEditarEnvio = async (envioId, osId) => {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single(); if (!e) return
  const m = _modal('os-envio-ed', 'Editar datos de la guía', `${_ctx('Guía de traslado', esc(e.numero_guia), 'Solo datos del documento. Para cambiar lotes o metros: anula la guía y regístrala de nuevo.')}
    ${_grid('1fr 1fr 2fr', _lbl('N° guía', `<input type="text" id="oeNum" value="${esc(e.numero_guia)}">`) + _lbl('Fecha', `<input type="date" id="oeFec" value="${e.fecha}">`) + _lbl('Motivo (SUNAT)', '<div id="oeMot"></div>'))}
    ${_grid('1fr 1fr', _lbl('Punto de partida', `<input type="text" id="oePar" value="${esc(e.punto_partida || '')}">`) + _lbl('Punto de llegada', `<input type="text" id="oeLle" value="${esc(e.punto_llegada || '')}">`))}
    ${_lbl('Observaciones', `<textarea id="oeObs" rows="2" style="width:100%;">${esc(e.observaciones || '')}</textarea>`)}<div style="height:12px;"></div>`, 760,
    _btn('oeNo', 'Cancelar') + _btn('oeOk', '💾 Guardar', 'btn-primary'))
  const bm = crearBuscador(m.querySelector('#oeMot'), { opciones: L.MOTIVOS_GRE.map(x => ({ v: x.c, l: `${x.c} - ${x.t}` })), valor: e.motivo || L.MOTIVO_GUIA_TRANSFORMACION, placeholder: 'Motivo…', flotante: true })
  m.querySelector('#oeNo').onclick = () => _cerrar('os-envio-ed')
  m.querySelector('#oeOk').onclick = async () => { if (await _hacer(() => L.editarEnvio(envioId, { numeroGuia: m.querySelector('#oeNum').value, fecha: m.querySelector('#oeFec').value, motivo: bm.get(), puntoPartida: m.querySelector('#oePar').value, puntoLlegada: m.querySelector('#oeLle').value, observaciones: m.querySelector('#oeObs').value }), 'Guía actualizada')) { _cerrar('os-envio-ed'); _refrescar(osId) } }
}
window.osAnularEnvio = async (envioId, osId) => {
  const mot = await _pedirMotivo('Anular guía de traslado', 'La tela vuelve a tu almacén y los rollos quedan disponibles. Se bloquea si ya hay ingresos de tela estampada.'); if (!mot) return
  if (await _hacer(() => L.anularEnvio(envioId, mot), 'Guía anulada, stock revertido')) _refrescar(osId)
}

// ─── INGRESO (recepción) ─────────────────────────────────────────────────────
window.osNuevaRecepcion = async osId => {
  const d = await L.getOSDetalle(osId), o = d.os
  const zonas = await L.zonasReales(o.empresa_id)
  const facts = d.compras.filter(c => c.os_id === osId && L.facturaVigente(c))
  const item = _item(o.item_destino_id)
  const res = L.resumenOS(d)
  const opsZona = zonas.map(z => ({ v: z.id, l: z.label }))
  const opsFact = facts.map(c => ({ v: c.id, l: c.referencia || c.numero || '#' + c.id, sub: `${c.currency || 'PEN'} ${money(c.subtotal)}` }))
  const m = _modal('os-recep', `Ingreso de tela estampada · ${esc(o.numero)}`, `
    ${_ctx('Ingreso desde el taller', esc(nomI(item)), `Taller: <strong>${esc(nomC(_prov(o.proveedor_id)))}</strong> · enviado ${formatQty(res.enviado, 2)} m · ya recibido ${formatQty(res.recibido, 2)} m. Una línea por <strong>diseño</strong> (= un lote).`)}
    ${_sec('Datos de la guía del taller', _grid('1.2fr 0.8fr 2fr', _lbl('N° guía del taller', '<input type="text" id="osrNum" placeholder="T001-00001234 (opcional)" style="text-transform:uppercase;">') + _lbl('Fecha de recepción *', `<input type="date" id="osrFecha" value="${hoy()}">`) + _lbl('Observaciones', '<input type="text" id="osrObs">')))}
    ${_sec('Diseños recibidos', `<div id="osrLineasHost"></div><button type="button" class="btn btn-secondary btn-small" id="osrAdd" style="margin-top:8px;">＋ Agregar diseño</button>
      <div id="osrResumen" style="margin-top:10px;color:var(--text-secondary);font-size:.9rem;"></div>
      <small style="display:block;margin-top:6px;color:var(--text-secondary);">Metros por rollo: escríbelos separados por coma, espacio o salto de línea (como vienen en la guía). Si no hay detalle, usa solo los metros totales.</small>`)}
    ${_sec('Adicionales', _lbl('📎 Adjuntar guía del taller', '<input type="file" id="osrFile" accept="image/*,.pdf">'))}`,
    1120, _btn('osrNo', 'Cancelar') + _btn('osrOk', '💾 Registrar ingreso', 'btn-primary'))
  m.querySelector('#osrLineasHost').innerHTML = _tbl([{ t: 'Diseño *', w: '190px' }, { t: 'N° lote *', w: '150px' }, { t: 'Zona de ingreso *' }, { t: 'Metros', w: '120px' }, { t: 'Factura que cubre', w: '190px' }, { t: '', w: '44px' }], '')
  const tbody = m.querySelector('#osrLineasHost tbody')
  const parse = txt => String(txt || '').split(/[\s,;]+/).map(x => parseFloat(x.replace(',', '.'))).filter(x => x > 0)
  const filas = []
  const resumen = () => {
    let t = 0; filas.forEach(f => { const r = parse(f.rol.value); t += r.length ? r.reduce((a, c) => a + c, 0) : (+f.met.value || 0) })
    m.querySelector('#osrResumen').innerHTML = `Este ingreso: <strong>${formatQty(t, 2)} m</strong> · quedaría una merma de <strong>${formatQty(res.enviado - res.recibido - t, 2)} m</strong>`
  }
  const nuevaLinea = async (disenoId = o.diseno_id) => {
    const tr = document.createElement('tr'); tr.style.borderTop = '1px solid var(--border-color)'
    tr.innerHTML = `${_td('<div class="osrDis"></div>')}${_td('<input class="osrLote" type="text" style="width:100%;text-transform:uppercase;">')}${_td('<div class="osrZona"></div>')}${_td('<input class="osrMet" type="number" step="0.01" min="0" style="width:100%;">')}${_td('<div class="osrFac"></div>')}${_td('<button type="button" class="btn btn-secondary btn-small osrDel" title="Quitar">✕</button>')}`
    const tr2 = document.createElement('tr'); tr2.innerHTML = `<td colspan="6" style="padding:0 10px 10px;"><textarea class="osrRol" rows="2" style="width:100%;" placeholder="Metros por rollo (opcional): 48.5, 51, 49.2 …"></textarea></td>`
    tbody.appendChild(tr); tbody.appendChild(tr2)
    const lote = tr.querySelector('.osrLote'), met = tr.querySelector('.osrMet'), rol = tr2.querySelector('.osrRol')
    const otros = () => new Set(filas.filter(f => f.lote !== lote).map(f => f.lote.value.toUpperCase()))
    const bd = crearBuscador(tr.querySelector('.osrDis'), { opciones: _opDis(), valor: disenoId || '', placeholder: 'Diseño…', flotante: true,
      onChange: async v => { const dd = _dis(v); if (dd) lote.value = await L.sugerirNumeroLote(o.item_destino_id, o.empresa_id, dd.codigo, otros()) },
      nuevo: { label: 'Nuevo diseño', onClick: () => _nuevoDiseno(async dn => { _cache.disenos.push(dn); filas.forEach(f => f.bd.setOpciones(_opDis())); bd.set(String(dn.id)); lote.value = await L.sugerirNumeroLote(o.item_destino_id, o.empresa_id, dn.codigo, otros()) }) } })
    const bz = crearBuscador(tr.querySelector('.osrZona'), { opciones: opsZona, valor: zonas.length === 1 ? zonas[0].id : '', placeholder: 'Zona…', flotante: true })
    const bf = crearBuscador(tr.querySelector('.osrFac'), { opciones: opsFact, valor: facts.length === 1 ? facts[0].id : '', placeholder: facts.length ? '— asignar después —' : '— sin factura aún —', flotante: true })
    const f = { tr, tr2, bd, bz, bf, lote, met, rol }; filas.push(f)
    if (disenoId) { const dd = _dis(disenoId); if (dd) lote.value = await L.sugerirNumeroLote(o.item_destino_id, o.empresa_id, dd.codigo, otros()) }
    tr.querySelector('.osrDel').onclick = () => { tr.remove(); tr2.remove(); filas.splice(filas.indexOf(f), 1); resumen() }
    ;[met, rol, lote].forEach(x => x.addEventListener('input', resumen))
    rol.addEventListener('input', () => { const r = parse(rol.value); if (r.length) met.value = +r.reduce((a, c) => a + c, 0).toFixed(4); resumen() })
    resumen()
  }
  m.querySelector('#osrAdd').onclick = () => nuevaLinea('')
  const pend = L.resumenPorDiseno(d).filter(x => x.pedido > x.recibido + 0.0005 || !x.pedido)
  if (pend.length) { for (const x of pend) await nuevaLinea(x.diseno_id) } else await nuevaLinea()
  m.querySelector('#osrNo').onclick = () => _cerrar('os-recep')
  const enviar = async (permitirExceso = false) => {
    const lineas = filas.map(f => ({ diseno_id: f.bd.get(), numero_lote: f.lote.value, ubicacion_id: f.bz.get(), cantidad: +f.met.value || 0, rollos: parse(f.rol.value), compra_id: f.bf.get() || null, unidad_medida: item?.unidad_medida || 'MTR' }))
    try {
      const c = await L.registrarRecepcion(osId, { numeroGuia: m.querySelector('#osrNum').value, fecha: m.querySelector('#osrFecha').value, observaciones: m.querySelector('#osrObs').value.trim() || null, lineas }, { permitirExceso })
      const fl = m.querySelector('#osrFile').files[0]
      if (fl) { const u = await getCurrentUser(); await subirAdjuntos('os_recepcion', c.id, [{ file: fl, concepto: 'guia' }], u?.db_id || null) }
      showToast('Ingreso registrado: lote(s) creados', 'success'); _cerrar('os-recep'); _refrescar(osId)
    } catch (e) {
      if (e.codigo === 'EXCESO') { if (confirm(e.message + ' ¿Registrar de todas formas?')) await enviar(true) } else { console.error(e); showToast(e.message, 'danger', 7000) }
    }
  }
  m.querySelector('#osrOk').onclick = async ev => { ev.currentTarget.disabled = true; await enviar(); ev.currentTarget.disabled = false }
}
window.osEditarRecepcion = async (recepId, osId) => {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single(); if (!r) return
  const m = _modal('os-recep-ed', 'Editar datos del ingreso', `${_ctx('Ingreso de tela estampada', esc(r.numero_guia || '(sin guía)'), 'Solo datos del documento. Para cambiar metros o lotes: anula el ingreso y regístralo de nuevo (si el lote no tuvo movimientos).')}
    ${_grid('1fr 1fr', _lbl('N° guía del taller', `<input type="text" id="orNum" value="${esc(r.numero_guia || '')}">`) + _lbl('Fecha', `<input type="date" id="orFec" value="${r.fecha}">`))}
    ${_lbl('Observaciones', `<textarea id="orObs" rows="2" style="width:100%;">${esc(r.observaciones || '')}</textarea>`)}<div style="height:12px;"></div>`, 640,
    _btn('orNo', 'Cancelar') + _btn('orOk', '💾 Guardar', 'btn-primary'))
  m.querySelector('#orNo').onclick = () => _cerrar('os-recep-ed')
  m.querySelector('#orOk').onclick = async () => { if (await _hacer(() => L.editarRecepcion(recepId, { numeroGuia: m.querySelector('#orNum').value, fecha: m.querySelector('#orFec').value, observaciones: m.querySelector('#orObs').value }), 'Ingreso actualizado')) { _cerrar('os-recep-ed'); _refrescar(osId) } }
}
window.osAnularRecepcion = async (recepId, osId) => {
  const mot = await _pedirMotivo('Anular ingreso de tela estampada', 'Se eliminan los lotes creados y su Kardex. Se bloquea si el lote ya tuvo ventas, despachos o traslados (punto de no retorno).'); if (!mot) return
  if (await _hacer(() => L.anularRecepcion(recepId, mot), 'Ingreso anulado, lotes revertidos')) _refrescar(osId)
}

/** Guía de Remisión → «Ingreso de servicio (OS)»: elige una factura con OS vinculada y abre el ingreso por diseño. */
window.osIngresoServicio = async () => {
  await _cargarCatalogos()
  const facts = await L.facturasConOS(empresaTrabajoCtx())
  const osIds = [...new Set(facts.map(f => f.os_id))]
  const { data: oss } = osIds.length ? await supabase.from('ordenes_servicio').select('id, numero, estado, proveedor_id').in('id', osIds) : { data: [] }
  const filas = facts.map(f => ({ f, o: (oss || []).find(x => x.id === f.os_id) })).filter(x => x.o && x.o.estado !== 'anulada')
  const m = _modal('os-ingreso-srv', 'Ingreso de servicio (tela estampada)', `${_ctx('Guía de Remisión', 'Facturas de servicio con orden vinculada', 'Elige la factura que corresponde a la guía que te entregó el taller.')}
    ${filas.length ? _tbl([{ t: '', w: '150px' }, 'Factura', 'Orden', 'Taller', 'Estado orden'], filas.map(({ f, o }) => _tr(`${_td(`<button type="button" class="btn btn-primary btn-small" data-os="${o.id}" ${o.estado === 'recibida' ? 'disabled title="Orden cerrada: reábrela"' : ''}>Registrar ingreso</button>`)}${_td(esc(f.referencia || f.numero))}${_td(esc(o.numero))}${_td(esc(nomC(_prov(o.proveedor_id))))}${_td((L.ESTADOS_OS[o.estado] || [o.estado])[0])}`)).join(''))
      : '<p style="color:var(--text-secondary);">No hay facturas de servicio vinculadas a una orden. Registra primero la factura en Compras → Servicio, eligiendo la orden.</p>'}`, 860, _btn('osiNo', 'Cerrar'))
  m.querySelector('#osiNo').onclick = () => _cerrar('os-ingreso-srv')
  m.querySelectorAll('button[data-os]').forEach(b => b.onclick = () => { _cerrar('os-ingreso-srv'); window.osNuevaRecepcion(+b.dataset.os) })
}
window.renderOS = renderOS
