// ============================================================================
// compras/ordenes-servicio.js — PANTALLA de Órdenes de Servicio (transformación) · 2026-11-26
// Lógica y candados: os-logica.js · SQL: 180_ordenes_servicio_transformacion.sql
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js'
import { getCurrentUser } from '../auth-supabase.js'
import { getItems, getSuppliers, getAdjuntos, subirAdjuntos, eliminarAdjuntosDe } from '../supabase-data.js'
import { showToast, formatQty, fechaDMY } from '../helpers.js'
import { crearBuscador } from '../shared/buscador-vivo.js'
import { badgeEmpresa, nombreEmpresa } from '../empresa.js'
import { menuAccionesFila } from '../main.js'
import * as L from './os-logica.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const hoy = () => new Date().toISOString().slice(0, 10)
const money = n => (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cost4 = n => (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })
const nomC = c => c ? (c.nombre || c.razon_social || c.name || c.nombre_comercial || `Contacto #${c.id}`) : '—'
const docC = c => c?.nro_documento || c?.numero_documento || c?.ruc || c?.documento || ''
const nomI = i => i ? (i.sku ? `(${i.sku}) ` : '') + (i.nombre || i.name || `Ítem #${i.id}`) : '—'

let _cache = { items: [], prov: [], disenos: [] }
async function _cargarCatalogos() {
  const [items, prov, disenos] = await Promise.all([getItems(), getSuppliers(), L.getDisenos()])
  _cache = { items: items || [], prov: prov || [], disenos: disenos || [] }
}
const _item = id => _cache.items.find(i => i.id === +id)
const _prov = id => _cache.prov.find(p => p.id === +id)
const _dis = id => _cache.disenos.find(d => d.id === +id)

// ─── Utilidades de modal ─────────────────────────────────────────────────────
function _modal(id, titulo, cuerpo, ancho = 860) {
  document.getElementById(id)?.remove()
  document.body.insertAdjacentHTML('beforeend', `<div id="${id}" class="modal"><div class="modal-content" style="max-width:min(96vw,${ancho}px);width:96vw;max-height:92vh;overflow-y:auto;box-sizing:border-box;">
    <div class="modal-header"><h3 class="modal-title">${titulo}</h3><button type="button" class="modal-close" onclick="closeModal('${id}')">✕</button></div>
    <div style="padding:18px 20px;">${cuerpo}</div></div></div>`)
  window.openModal(id)
  return document.getElementById(id)
}
const _cerrar = id => { window.closeModal(id); setTimeout(() => document.getElementById(id)?.remove(), 250) }
const _sec = (t, h) => `<div style="margin-bottom:16px;"><h4 style="margin:0 0 8px;font-size:.95rem;">${t}</h4>${h}</div>`
const _lbl = (t, h, ancho = '') => `<div class="form-group" style="${ancho ? `flex:0 0 ${ancho};` : 'flex:1;'}min-width:150px;"><label>${t}</label>${h}</div>`
const _fila = h => `<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;">${h}</div>`

function _pedirMotivo(titulo, aviso = '') {
  return new Promise(res => {
    const id = 'os-motivo'
    _modal(id, titulo, `${aviso ? `<p style="color:var(--text-secondary);margin-top:0;">${aviso}</p>` : ''}
      <div class="form-group"><label>Motivo *</label><textarea id="osMotivoTxt" rows="3" style="width:100%;"></textarea></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;"><button class="btn btn-secondary" id="osMotivoNo">Cancelar</button><button class="btn btn-danger" id="osMotivoSi">Confirmar</button></div>`, 520)
    document.getElementById('osMotivoNo').onclick = () => { _cerrar(id); res(null) }
    document.getElementById('osMotivoSi').onclick = () => {
      const v = document.getElementById('osMotivoTxt').value.trim()
      if (!v) { showToast('Indica el motivo', 'error'); return }
      _cerrar(id); res(v)
    }
  })
}
async function _hacer(fn, ok) {
  try { const r = await fn(); if (ok) showToast(ok, 'success'); return r ?? true }
  catch (e) { console.error(e); showToast(e.message || String(e), 'error'); return false }
}

// ─── LISTA ───────────────────────────────────────────────────────────────────
export async function renderOS() {
  const host = document.getElementById('tabla-os'); if (!host) return
  host.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Cargando...</p>'
  try {
    await _cargarCatalogos()
    const lista = (await L.getOSLista()).sort((a, b) => b.id - a.id)
    if (!lista.length) { host.innerHTML = '<p style="text-align:center;color:var(--text-secondary);">Aún no hay órdenes de servicio. Se crean desde una COT sin stock o con «＋ Nueva Orden de Servicio».</p>'; return }
    const ids = lista.map(o => o.id)
    const { data: lins } = await supabase.from('os_lineas').select('os_id, diseno_id, cot_numero').in('os_id', ids)
    const [{ data: env }, { data: rec }] = await Promise.all([
      supabase.from('os_envios').select('id, os_id, estado').in('os_id', ids),
      supabase.from('os_recepciones').select('id, os_id, estado').in('os_id', ids)])
    const eIds = (env || []).filter(e => e.estado === 'emitida').map(e => e.id), rIds = (rec || []).filter(e => e.estado === 'emitida').map(e => e.id)
    const [{ data: le }, { data: lr }] = await Promise.all([
      eIds.length ? supabase.from('os_envio_lineas').select('envio_id, cantidad').in('envio_id', eIds) : { data: [] },
      rIds.length ? supabase.from('os_recepcion_lineas').select('recepcion_id, cantidad').in('recepcion_id', rIds) : { data: [] }])
    const sumEnv = {}, sumRec = {}
    for (const l of le || []) { const o = env.find(e => e.id === l.envio_id).os_id; sumEnv[o] = (sumEnv[o] || 0) + (+l.cantidad || 0) }
    for (const l of lr || []) { const o = rec.find(e => e.id === l.recepcion_id).os_id; sumRec[o] = (sumRec[o] || 0) + (+l.cantidad || 0) }
    host.innerHTML = `<table class="data-table"><thead><tr><th>Empresa</th><th>N°</th><th>Fecha</th><th>Taller</th><th>Diseño</th><th>Tela → Estampada</th><th>COT</th><th style="text-align:right;">Enviado</th><th style="text-align:right;">Recibido</th><th>Estado</th><th></th></tr></thead><tbody>
      ${lista.map(o => {
        const [t, cls] = L.ESTADOS_OS[o.estado] || [o.estado, 'badge-secondary']
        const ml = (lins || []).filter(x => x.os_id === o.id)
        const disTxt = [...new Set(ml.map(x => _dis(x.diseno_id)?.codigo).filter(Boolean))].join(', ') || _dis(o.diseno_id)?.codigo || '—'
        const cotTxt = [...new Set(ml.map(x => x.cot_numero).filter(Boolean))].join(', ') || o.cot_numero || '—'
        return `<tr><td>${badgeEmpresa(o.empresa_id)}</td><td><strong>${esc(o.numero)}</strong></td><td>${fechaDMY(o.fecha, '-')}</td><td>${esc(nomC(_prov(o.proveedor_id)))}</td>
        <td>${esc(disTxt)}</td><td style="font-size:.85rem;">${esc(nomI(_item(o.item_origen_id)))}<br>→ ${esc(nomI(_item(o.item_destino_id)))}</td><td>${esc(cotTxt)}</td>
        <td style="text-align:right;">${sumEnv[o.id] ? formatQty(sumEnv[o.id], 2) + ' m' : '—'}</td><td style="text-align:right;">${sumRec[o.id] ? formatQty(sumRec[o.id], 2) + ' m' : '—'}</td>
        <td><span class="badge ${cls}">${t}</span></td>
        <td>${menuAccionesFila([
          { label: 'Ver / gestionar', icono: '👁', onclick: `window.osVer(${o.id})` },
          o.estado !== 'anulada' ? { label: 'Editar', icono: '✏️', onclick: `window.osEditar(${o.id})` } : null,
          { separador: true },
          o.estado === 'abierta' ? { label: 'Eliminar', icono: '🗑', peligro: true, onclick: `window.osEliminar(${o.id})` } : null,
          o.estado === 'abierta' ? { label: 'Anular', icono: '⛔', peligro: true, onclick: `window.osAnular(${o.id})` } : null
        ])}</td></tr>`
      }).join('')}</tbody></table>`
  } catch (e) { console.error(e); host.innerHTML = `<p style="color:var(--danger);text-align:center;">No se pudo cargar: ${esc(e.message)}. ¿Corriste el SQL 178?</p>` }
}

// ─── ORDEN: nueva / editar ───────────────────────────────────────────────────
function _opItems() { return _cache.items.filter(i => i.activo !== false).map(i => ({ v: i.id, l: nomI(i), sub: i.unidad_medida || '' })) }
function _opProv() { return _cache.prov.map(p => ({ v: p.id, l: nomC(p), sub: docC(p) })) }
function _opDis() { return _cache.disenos.filter(d => d.activo !== false).map(d => ({ v: d.id, l: d.codigo, sub: d.nombre || '' })) }

let _pkCache = null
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
  const m = _modal('os-form', os ? `Editar ${esc(os.numero)}` : 'Nueva Orden de Servicio · Estampado', `
    <p style="margin-top:0;color:var(--text-secondary);font-size:.85rem;">Empresa: <strong>${esc(nombreEmpresa(empId))}</strong> · Una orden puede agrupar varios PK/COT: una línea por diseño. La guía de traslado y el ingreso se registran después.</p>
    ${_fila(_lbl('Taller (proveedor) *', '<div id="osfProv"></div>') + _lbl('Fecha', `<input type="date" id="osfFecha" value="${v.fecha || hoy()}">`, '160px'))}
    ${_fila(_lbl('Tela que se envía (ítem origen) *', '<div id="osfOri"></div>') + _lbl('Tela que vuelve estampada (ítem destino) *', '<div id="osfDes"></div>'))}
    ${_sec('Diseños y PK/COT que atiende esta orden', '<div id="osfLineas"></div><button type="button" class="btn btn-secondary btn-small" id="osfAddLinea">＋ Agregar diseño / PK</button>')}
    ${_lbl('Observaciones', `<textarea id="osfObs" rows="2" style="width:100%;">${esc(v.observaciones || '')}</textarea>`)}
    ${_lbl('📷 Foto / archivo del diseño (opcional)', '<input type="file" id="osfFoto" accept="image/*,.pdf" multiple>')}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;"><button class="btn btn-secondary" onclick="closeModal('os-form')">Cancelar</button><button class="btn btn-primary" id="osfGuardar">${os ? 'Guardar cambios' : 'Crear orden'}</button></div>`, 980)
  const mk = (id, ops, val, ph, extra = {}) => crearBuscador(m.querySelector(id), { opciones: ops, valor: val || '', placeholder: ph, flotante: true, ...extra })
  const bProv = mk('#osfProv', _opProv(), v.proveedor_id, 'Elige el taller…')
  const bOri = mk('#osfOri', _opItems(), v.item_origen_id, 'Ej. Tela cruda')
  const bDes = mk('#osfDes', _opItems(), v.item_destino_id, 'Ej. Tela estampada (116/119)')
  const bloquear = (host, ok, msg) => { if (!ok) { host.style.pointerEvents = 'none'; host.style.opacity = '.55'; host.title = msg } }
  bloquear(m.querySelector('#osfProv'), perm.proveedor, 'Ya tiene guía o factura: no se cambia el taller')
  bloquear(m.querySelector('#osfOri'), perm.itemOrigen, 'Ya se envió tela: no se cambia el ítem origen')
  bloquear(m.querySelector('#osfDes'), perm.itemDestino, 'Ya hay ingresos: no se cambia el ítem destino')
  const host = m.querySelector('#osfLineas'), filas = []
  const nuevaFila = (l = {}) => {
    const box = document.createElement('div'); box.className = 'info-card'; box.style.cssText = 'margin-bottom:8px;padding:10px;'
    box.innerHTML = `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
      <div class="form-group" style="flex:1;min-width:240px;"><label>PK / COT (opcional)</label><select class="osfPk"><option value="">— sin PK —</option>${pks.map(p => `<option value="${p.id}" ${+l.packing_id === p.id ? 'selected' : ''}>${esc(p.numero)} · ${esc(p.cliente)} (${p.estado})</option>`).join('')}</select></div>
      <div class="form-group" style="flex:0 0 200px;"><label>Diseño *</label><div class="osfDis"></div></div>
      <div class="form-group" style="flex:0 0 130px;"><label>Metros pedidos</label><input type="number" class="osfMet" step="0.01" min="0" value="${l.cantidad_pedida ?? ''}"></div>
      <button type="button" class="btn btn-danger btn-small osfDel">✕</button></div><small class="osfHint" style="color:var(--text-secondary);display:block;margin-top:4px;"></small>`
    host.appendChild(box)
    const bd = crearBuscador(box.querySelector('.osfDis'), { opciones: _opDis(), valor: l.diseno_id || '', placeholder: 'Diseño…', flotante: true,
      nuevo: { label: 'Nuevo diseño', onClick: () => _nuevoDiseno(async d => { _cache.disenos.push(d); filas.forEach(f => f.bd.setOpciones(_opDis())); bd.set(String(d.id)) }) } })
    const sel = box.querySelector('.osfPk'), hint = box.querySelector('.osfHint')
    const alElegirPK = async (auto) => {
      const pk = pks.find(p => p.id === +sel.value)
      hint.textContent = pk ? `${pk.numero}${pk.observaciones ? ' — Obs.: ' + pk.observaciones.replace(/\s+/g, ' ').slice(0, 220) : ' (sin observaciones)'}` : ''
      if (pk && auto) { const r = await _lineasPK(pk.id); if (r.metros && !box.querySelector('.osfMet').value) box.querySelector('.osfMet').value = r.metros; if (r.itemId && !bDes.get()) bDes.set(String(r.itemId)) }
    }
    sel.onchange = () => alElegirPK(true); alElegirPK(false)
    box.querySelector('.osfDel').onclick = () => { if (filas.length > 1) { box.remove(); filas.splice(filas.findIndex(f => f.box === box), 1) } }
    filas.push({ box, bd, sel })
  }
  m.querySelector('#osfAddLinea').onclick = () => nuevaFila()
  ;(lineas0.length ? lineas0 : [{}]).forEach(nuevaFila)
  document.getElementById('osfGuardar').onclick = async ev => {
    const btn = ev.currentTarget; btn.disabled = true
    const lineas = filas.map(f => { const pk = pks.find(p => p.id === +f.sel.value); return { diseno_id: f.bd.get(), packing_id: pk?.id || null, cot_numero: pk?.numero || null, cantidad_pedida: f.box.querySelector('.osfMet').value } })
    const datos = { proveedor_id: bProv.get(), item_origen_id: bOri.get(), item_destino_id: bDes.get(), fecha: document.getElementById('osfFecha').value, observaciones: document.getElementById('osfObs').value.trim() || null, lineas }
    const r = await _hacer(async () => {
      const o = os ? await L.actualizarOS(os.id, datos) : await L.crearOS(datos)
      const files = [...document.getElementById('osfFoto').files]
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
  const m = _modal('os-diseno', 'Nuevo diseño', `${_fila(_lbl('Código (será el N° de lote) *', '<input type="text" id="osdCod" placeholder="Ej. DIS-045" style="text-transform:uppercase;">', '240px') + _lbl('Nombre / descripción', '<input type="text" id="osdNom" placeholder="Ej. Floral azul">'))}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px;"><button class="btn btn-secondary" onclick="closeModal('os-diseno')">Cancelar</button><button class="btn btn-primary" id="osdOk">Guardar</button></div>`, 560)
  document.getElementById('osdOk').onclick = async () => {
    const r = await _hacer(() => L.crearDiseno({ codigo: document.getElementById('osdCod').value, nombre: document.getElementById('osdNom').value }), 'Diseño creado')
    if (r) { _cerrar('os-diseno'); await alCrear(r) }
  }
}

window.osNueva = () => _abrirFormOS(null)
window.osEditar = async id => { const [o] = await supabase.from('ordenes_servicio').select('*').eq('id', id).then(r => r.data || []); if (o) _abrirFormOS(o) }
/** Gancho desde Ventas (COT): abre el formulario precargado con la COT. */
window.osNuevaDesdeCOT = async (packingId, pre = {}) => {
  const { data: pk } = await supabase.from('packing').select('id, numero, empresa_id').eq('id', packingId).single()
  if (pk && Number(pk.empresa_id) !== Number(empresaTrabajoCtx())) { showToast(`Esta COT es de ${nombreEmpresa(pk.empresa_id)}: cambia la empresa de trabajo en la cabecera.`, 'error'); return }
  const { data: lx } = await supabase.from('os_lineas').select('os_id').eq('packing_id', packingId)
  const { data: ya } = (lx || []).length ? await supabase.from('ordenes_servicio').select('id, numero, estado').in('id', lx.map(x => x.os_id)).neq('estado', 'anulada') : { data: [] }
  if (ya?.length && !confirm(`Este PK/COT ya está en la orden ${ya.map(o => o.numero).join(', ')}. ¿Crear otra de todas formas?`)) return
  const r = await _lineasPK(packingId)
  _abrirFormOS(null, { item_destino_id: r.itemId || '', lineas: [{ packing_id: packingId, cot_numero: pk?.numero || '', cantidad_pedida: r.metros || '' }], ...pre })
}
window.osEliminar = async id => {
  const d = await L.getOSDetalle(id); if (!d) return
  const err = await L.validarEliminarOS(d); if (err) { showToast(err, 'error'); return }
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
  const d = await L.getOSDetalle(osId); if (!d) { showToast('La orden ya no existe', 'error'); return }
  const o = d.os, r = L.resumenOS(d), [tEst, cEst] = L.ESTADOS_OS[o.estado] || [o.estado, '']
  const anulada = o.estado === 'anulada', cerrada = o.estado === 'recibida'
  const costos = L.calcularCostosOS(d)
  const adj = await _adjHtml('orden_servicio', o.id)
  const envHtml = d.envios.map(e => {
    const tot = e.lineas.reduce((s, l) => s + (+l.cantidad || 0), 0)
    return `<tr style="${e.estado === 'anulada' ? 'opacity:.5;text-decoration:line-through;' : ''}"><td><strong>${esc(e.numero_guia)}</strong></td><td>${fechaDMY(e.fecha, '-')}</td>
      <td style="font-size:.85rem;">${e.lineas.map(l => `Lote ${esc(l.lote_id)} · ${formatQty(l.cantidad, 2)} m · ${l.cantidad_unidades || 0} rollo(s)`).join('<br>')}</td>
      <td style="text-align:right;">${formatQty(tot, 2)} m</td><td>${e.estado === 'emitida' ? '<span class="badge badge-success">Vigente</span>' : `<span class="badge badge-danger" title="${esc(e.motivo_anulacion || '')}">Anulada</span>`}</td>
      <td>${e.estado === 'emitida' ? menuAccionesFila([{ label: 'Editar datos', icono: '✏️', onclick: `window.osEditarEnvio(${e.id},${o.id})` }, { label: 'Anular guía', icono: '⛔', peligro: true, onclick: `window.osAnularEnvio(${e.id},${o.id})` }]) : ''}</td></tr>`
  }).join('') || '<tr><td colspan="6" style="color:var(--text-secondary);text-align:center;">Aún no se envió tela al taller</td></tr>'
  const recHtml = d.recepciones.map(rc => rc.lineas.map((l, i) => {
    const c = d.compras.find(x => x.id === l.compra_id)
    const sel = rc.estado === 'emitida' && !anulada ? `<select onchange="window.osAsignarFactura(${l.id},this.value,${o.id})" style="max-width:190px;"><option value="">— sin factura —</option>${d.compras.filter(x => x.os_id === o.id && L.facturaVigente(x)).map(x => `<option value="${x.id}" ${x.id === l.compra_id ? 'selected' : ''}>${esc(x.referencia || x.numero || '#' + x.id)}</option>`).join('')}</select>` : esc(c?.referencia || c?.numero || '—')
    return `<tr style="${rc.estado === 'anulada' ? 'opacity:.5;text-decoration:line-through;' : ''}"><td>${i === 0 ? `<strong>${esc(rc.numero_guia || '(sin guía)')}</strong><br><small>${fechaDMY(rc.fecha, '-')}</small>` : ''}</td>
      <td>${esc(_dis(l.diseno_id)?.codigo || '—')}</td><td>${esc(l.numero_lote)}</td><td style="text-align:right;">${formatQty(l.cantidad, 2)} m<br><small>${l.cantidad_unidades || 0} rollo(s)</small></td>
      <td>${sel}</td><td style="text-align:right;">${cost4(l.costo_tela_unit)} + ${cost4(l.costo_servicio_unit)}<br><strong>${cost4(l.costo_unitario)}</strong> <span class="badge ${l.costo_estado === 'definitivo' ? 'badge-success' : 'badge-warning'}">${l.costo_estado}</span></td>
      <td>${i === 0 && rc.estado === 'emitida' ? menuAccionesFila([{ label: 'Editar datos', icono: '✏️', onclick: `window.osEditarRecepcion(${rc.id},${o.id})` }, { label: 'Anular ingreso', icono: '⛔', peligro: true, onclick: `window.osAnularRecepcion(${rc.id},${o.id})` }]) : (rc.estado === 'anulada' && i === 0 ? '<span class="badge badge-danger">Anulado</span>' : '')}</td></tr>`
  }).join('')).join('') || '<tr><td colspan="7" style="color:var(--text-secondary);text-align:center;">Aún no se recibió tela estampada</td></tr>'
  const factHtml = d.compras.filter(c => c.os_id === o.id).map(c => `<tr style="${L.facturaVigente(c) ? '' : 'opacity:.5;'}"><td><strong>${esc(c.referencia || c.numero)}</strong></td><td>${fechaDMY(c.fecha_emision, '-')}</td><td style="text-align:right;">${c.currency || 'PEN'} ${money(c.subtotal)} <small>(sin IGV)</small></td><td style="text-align:right;">${+c.cantidad > 1 ? formatQty(c.cantidad, 2) + ' m' : '—'}</td><td>${c.detraccion_aplica ? `Detr. ${money(c.detraccion_monto)}` : '—'}</td>
      <td>${menuAccionesFila([{ label: 'Desvincular', icono: '🔓', peligro: true, onclick: `window.osDesvincular(${o.id},${c.id})` }])}</td></tr>`).join('') || '<tr><td colspan="6" style="color:var(--text-secondary);text-align:center;">Sin facturas de servicio vinculadas</td></tr>'
  const th = (...c) => `<thead><tr>${c.map(x => `<th>${x}</th>`).join('')}</tr></thead>`
  const mermaTxt = r.enviado > 0 && r.recibido > 0 ? `<span style="color:${r.merma > 0.0005 ? 'var(--warning,#d97706)' : 'var(--success,#16a34a)'};">${formatQty(r.merma, 2)} m (${r.mermaPct.toFixed(1)} %)</span>` : '—'
  _modal('os-detalle', `${esc(o.numero)} · <span class="badge ${cEst}">${tEst}</span>`, `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:14px;">
      <div class="info-card"><small>Taller</small><br><strong>${esc(nomC(_prov(o.proveedor_id)))}</strong></div>
      <div class="info-card"><small>Diseños (pedido → recibido)</small><br>${L.resumenPorDiseno(d).map(x => `<strong>${esc(_dis(x.diseno_id)?.codigo || '—')}</strong> ${x.pedido ? formatQty(x.pedido, 2) : '—'} → ${formatQty(x.recibido, 2)} m${x.cots.length ? ' <small>(' + esc(x.cots.join(', ')) + ')</small>' : ''}`).join('<br>') || '—'}</div>
      <div class="info-card"><small>Tela → Estampada</small><br>${esc(nomI(_item(o.item_origen_id)))}<br>→ ${esc(nomI(_item(o.item_destino_id)))}</div>
      <div class="info-card"><small>PK / COT</small><br><strong>${esc([...new Set(d.lineas.map(l => l.cot_numero).filter(Boolean))].join(', ') || o.cot_numero || '—')}</strong> · pedido ${o.cantidad_pedida ? formatQty(o.cantidad_pedida, 2) + ' m' : '—'}</div>
      <div class="info-card"><small>Enviado / Recibido</small><br><strong>${formatQty(r.enviado, 2)} m</strong> / <strong>${formatQty(r.recibido, 2)} m</strong> · merma ${mermaTxt}</div>
      <div class="info-card"><small>Valor tela enviada</small><br><strong>S/ ${money(r.valorEnviado)}</strong></div></div>
    <div style="margin-bottom:12px;"><small>📎 Diseño:</small> ${adj}</div>
    ${r.sinFactura && r.recibido > 0 ? `<div class="alert" style="background:#fff7ed;border:1px solid #fdba74;padding:8px 12px;border-radius:6px;margin-bottom:12px;">⚠️ ${r.sinFactura} línea(s) de ingreso sin factura de servicio: el costo está <strong>provisional</strong> (solo tela).</div>` : ''}
    ${_sec('① Guías de traslado al taller', `<table class="data-table">${th('Guía', 'Fecha', 'Detalle', 'Metros', 'Estado', '')}<tbody>${envHtml}</tbody></table>
      ${!anulada && !cerrada ? '<button class="btn btn-secondary btn-small" style="margin-top:6px;" onclick="window.osNuevoEnvio(' + o.id + ')">＋ Registrar guía de traslado</button>' : ''}`)}
    ${_sec('② Facturas del taller (servicio de estampado)', `<table class="data-table">${th('Factura', 'Fecha', 'Importe', 'Metros fact.', 'Detracción', '')}<tbody>${factHtml}</tbody></table>
      ${!anulada ? '<button class="btn btn-secondary btn-small" style="margin-top:6px;" onclick="window.osVincular(' + o.id + ')">🔗 Vincular factura existente</button> <button class="btn btn-secondary btn-small" style="margin-top:6px;" onclick="window.osNuevaFactura(' + o.id + ')">＋ Registrar factura de servicio</button>' : ''}`)}
    ${_sec('③ Ingreso de tela estampada (un lote por diseño)', `<table class="data-table">${th('Guía taller', 'Diseño', 'Lote', 'Metros', 'Factura', 'Costo/m (tela + servicio)', '')}<tbody>${recHtml}</tbody></table>
      ${!anulada && !cerrada && d.envios.some(e => e.estado === 'emitida') ? '<button class="btn btn-secondary btn-small" style="margin-top:6px;" onclick="window.osNuevaRecepcion(' + o.id + ')">＋ Registrar ingreso</button>' : ''}`)}
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;border-top:1px solid var(--border-color);padding-top:12px;">
      ${o.estado === 'recibida' ? `<button class="btn btn-secondary" onclick="window.osReabrir(${o.id})">↩ Reabrir</button>` : ''}
      ${!anulada && !cerrada && d.recepciones.some(x => x.estado === 'emitida') ? `<button class="btn btn-primary" onclick="window.osCerrar(${o.id})">✔ Cerrar orden (confirma merma y costo)</button>` : ''}
      <button class="btn btn-secondary" onclick="closeModal('os-detalle')">Cerrar ventana</button></div>`, 1100)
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
  if (r?.advertencia) showToast(r.advertencia, 'warning')
  _refrescar(osId)
}
window.osDesvincular = async (osId, compraId) => { if (confirm('¿Desvincular esta factura de la orden?') && await _hacer(() => L.desvincularFactura(osId, compraId), 'Factura desvinculada')) _refrescar(osId) }

window.osVincular = async osId => {
  const d = await L.getOSDetalle(osId), cand = await L.facturasVinculables(d.os)
  const m = _modal('os-vincular', 'Vincular factura de servicio', cand.length ? `<p style="margin-top:0;color:var(--text-secondary);">Facturas de <strong>${esc(nomC(_prov(d.os.proveedor_id)))}</strong>, tipo Servicio, aún sin orden.</p>
    <table class="data-table"><thead><tr><th></th><th>Factura</th><th>Fecha</th><th style="text-align:right;">Subtotal</th></tr></thead><tbody>${cand.map(c => `<tr><td><button class="btn btn-primary btn-small" data-c="${c.id}">Vincular</button></td><td>${esc(c.referencia || c.numero)}</td><td>${fechaDMY(c.fecha_emision, '-')}</td><td style="text-align:right;">${c.currency || 'PEN'} ${money(c.subtotal)}</td></tr>`).join('')}</tbody></table>`
    : '<p>No hay facturas de servicio de este taller sin vincular. Usa «＋ Registrar factura de servicio».</p>', 720)
  m.querySelectorAll('button[data-c]').forEach(b => b.onclick = async () => { if (await _hacer(() => L.vincularFactura(osId, +b.dataset.c), 'Factura vinculada')) { _cerrar('os-vincular'); _refrescar(osId) } })
}
/** Ir a registrar la factura del taller: abre el modal de Compra Servicio con la orden preseleccionada. */
window.osNuevaFactura = osId => {
  _cerrar('os-detalle')
  if (typeof window.abrirCompraServicioParaOS === 'function') window.abrirCompraServicioParaOS(osId)
  else showToast('Abre Compras → «Servicio» y elige la orden en el bloque «Orden de servicio».', 'info')
}

// ─── GUÍA DE TRASLADO (envío) ────────────────────────────────────────────────
window.osNuevoEnvio = async osId => {
  const d = await L.getOSDetalle(osId), o = d.os
  const [stock, zonas] = await Promise.all([L.lotesConStockItem(o.item_origen_id, o.empresa_id), L.zonasReales(o.empresa_id)])
  const prov = _prov(o.proveedor_id)
  const dirProv = [prov?.direccion, prov?.distrito, prov?.provincia].filter(Boolean).join(' - ')
  const zlabel = id => zonas.find(z => z.id === id)?.label || `Zona ${id}`
  const m = _modal('os-envio', `Guía de traslado al taller · ${esc(o.numero)}`, `
    <p style="margin-top:0;color:var(--text-secondary);font-size:.85rem;">La guía se emite en Odoo; aquí solo se registra. Sale de tu almacén hacia <strong>Partners/Estampado</strong> y los rollos quedan «en servicio».</p>
    ${_fila(_lbl('N° guía (serie-número) *', '<input type="text" id="oseNum" placeholder="T001-00001234" style="text-transform:uppercase;">', '200px') + _lbl('Fecha *', `<input type="date" id="oseFecha" value="${hoy()}">`, '160px') + _lbl('Motivo (SUNAT)', `<input type="text" id="oseMot" value="${L.MOTIVO_GUIA_TRANSFORMACION}" style="width:70px;" title="17 = traslado para transformación">`, '110px'))}
    ${_fila(_lbl('Punto de partida', '<input type="text" id="osePar" placeholder="Dirección del almacén (opcional)">') + _lbl('Punto de llegada (taller) *', `<input type="text" id="oseLle" value="${esc(dirProv)}" placeholder="Dirección fiscal del taller según la guía">`))}
    ${_sec('Tela que sale — ' + esc(nomI(_item(o.item_origen_id))), `<div id="oseLineas"></div><button class="btn btn-secondary btn-small" id="oseAdd">＋ Agregar lote</button>`)}
    ${_lbl('Observaciones', '<textarea id="oseObs" rows="2" style="width:100%;"></textarea>')}
    ${_lbl('📎 Adjuntar guía (PDF/foto)', '<input type="file" id="oseFile" accept="image/*,.pdf">')}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;"><button class="btn btn-secondary" onclick="closeModal('os-envio')">Cancelar</button><button class="btn btn-primary" id="oseOk">Registrar guía</button></div>`, 980)
  if (!stock.length) m.querySelector('#oseLineas').innerHTML = '<p style="color:var(--danger);">No hay stock disponible de esta tela en zonas reales de la empresa.</p>'
  let n = 0
  const pintarLinea = () => {
    const id = n++
    const box = document.createElement('div'); box.className = 'info-card'; box.style.cssText = 'margin-bottom:8px;padding:10px;'; box.dataset.lin = id
    box.innerHTML = `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
      <div class="form-group" style="flex:1;min-width:220px;"><label>Lote / zona</label><select class="oseLz"><option value="">— elige —</option>${stock.flatMap(s => s.zonas.map(z => `<option value="${s.lote.id}|${z.ubicacion_id}">${esc(s.lote.numero_lote)} · ${esc(zlabel(z.ubicacion_id))} · ${formatQty(z.cantidad, 2)} m</option>`)).join('')}</select></div>
      <div class="oseCant form-group" style="width:150px;"></div><button class="btn btn-danger btn-small oseDel" type="button">✕</button></div><div class="oseRollos" style="margin-top:6px;"></div>`
    m.querySelector('#oseLineas').appendChild(box)
    box.querySelector('.oseDel').onclick = () => box.remove()
    box.querySelector('.oseLz').onchange = async ev => {
      const [lid, uid] = ev.target.value.split('|').map(Number)
      const cantHost = box.querySelector('.oseCant'), rolHost = box.querySelector('.oseRollos')
      if (!lid) { cantHost.innerHTML = ''; rolHost.innerHTML = ''; return }
      const s = stock.find(x => x.lote.id === lid)
      if (s.lote.es_peso_variable) {
        const bs = await L.bultosDisponiblesZona(lid, uid)
        cantHost.innerHTML = '<label>Total</label><input type="text" readonly class="oseTot" value="0.00 m">'
        rolHost.innerHTML = `<small>Marca los rollos que salen (${bs.length} disponibles):</small><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;">${bs.map(b => `<label style="border:1px solid var(--border-color);border-radius:6px;padding:3px 8px;cursor:pointer;"><input type="checkbox" class="oseB" value="${b.id}" data-m="${b.peso}"> ${esc(b.codigo_bulto || '#' + b.id)} · ${formatQty(b.peso, 2)} m</label>`).join('')}</div>`
        const act = () => { const t = [...rolHost.querySelectorAll('.oseB:checked')].reduce((a, c) => a + (+c.dataset.m || 0), 0); box.querySelector('.oseTot').value = formatQty(t, 2) + ' m' }
        rolHost.querySelectorAll('.oseB').forEach(c => c.onchange = act)
      } else { cantHost.innerHTML = '<label>Metros</label><input type="number" class="oseQ" step="0.01" min="0">'; rolHost.innerHTML = '' }
    }
  }
  m.querySelector('#oseAdd').onclick = pintarLinea; if (stock.length) pintarLinea()
  document.getElementById('oseOk').onclick = async ev => {
    const btn = ev.currentTarget; btn.disabled = true
    const lineas = [...m.querySelectorAll('[data-lin]')].map(b => {
      const [lid, uid] = (b.querySelector('.oseLz').value || '|').split('|').map(Number)
      return { lote_id: lid, ubicacion_id: uid, cantidad: +b.querySelector('.oseQ')?.value || 0, bulto_ids: [...b.querySelectorAll('.oseB:checked')].map(c => +c.value) }
    }).filter(l => l.lote_id)
    const r = await _hacer(async () => {
      const e = await L.registrarEnvio(osId, { numeroGuia: m.querySelector('#oseNum').value, fecha: m.querySelector('#oseFecha').value, motivo: m.querySelector('#oseMot').value.trim(), puntoPartida: m.querySelector('#osePar').value.trim(), puntoLlegada: m.querySelector('#oseLle').value, observaciones: m.querySelector('#oseObs').value.trim() || null, lineas })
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
  const m = _modal('os-envio-ed', 'Editar datos de la guía', `<p style="margin-top:0;color:var(--text-secondary);font-size:.85rem;">Solo datos del documento. Para cambiar lotes o metros: anula la guía y regístrala de nuevo.</p>
    ${_fila(_lbl('N° guía', `<input type="text" id="oeNum" value="${esc(e.numero_guia)}">`, '200px') + _lbl('Fecha', `<input type="date" id="oeFec" value="${e.fecha}">`, '160px'))}
    ${_lbl('Punto de llegada', `<input type="text" id="oeLle" value="${esc(e.punto_llegada || '')}">`)}${_lbl('Observaciones', `<textarea id="oeObs" rows="2" style="width:100%;">${esc(e.observaciones || '')}</textarea>`)}
    <div style="display:flex;gap:8px;justify-content:flex-end;"><button class="btn btn-secondary" onclick="closeModal('os-envio-ed')">Cancelar</button><button class="btn btn-primary" id="oeOk">Guardar</button></div>`, 640)
  m.querySelector('#oeOk').onclick = async () => { if (await _hacer(() => L.editarEnvio(envioId, { numeroGuia: m.querySelector('#oeNum').value, fecha: m.querySelector('#oeFec').value, puntoLlegada: m.querySelector('#oeLle').value, observaciones: m.querySelector('#oeObs').value }), 'Guía actualizada')) { _cerrar('os-envio-ed'); _refrescar(osId) } }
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
  const m = _modal('os-recep', `Ingreso de tela estampada · ${esc(o.numero)}`, `
    <p style="margin-top:0;color:var(--text-secondary);font-size:.85rem;">Una línea por <strong>diseño</strong> (= un lote). Escribe los metros de cada rollo separados por coma, espacio o salto de línea (como viene en la guía del taller), o solo los metros totales.</p>
    ${_fila(_lbl('N° guía del taller', '<input type="text" id="osrNum" placeholder="T001-00001234 (opcional)" style="text-transform:uppercase;">', '220px') + _lbl('Fecha de recepción *', `<input type="date" id="osrFecha" value="${hoy()}">`, '170px') + _lbl('Observaciones', '<input type="text" id="osrObs">'))}
    <div id="osrLineas" style="margin-top:10px;"></div>
    <button class="btn btn-secondary btn-small" id="osrAdd">＋ Agregar diseño</button>
    <div id="osrResumen" style="margin:12px 0;color:var(--text-secondary);font-size:.9rem;"></div>
    ${_lbl('📎 Adjuntar guía del taller', '<input type="file" id="osrFile" accept="image/*,.pdf">')}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;"><button class="btn btn-secondary" onclick="closeModal('os-recep')">Cancelar</button><button class="btn btn-primary" id="osrOk">Registrar ingreso</button></div>`, 1040)
  const res = L.resumenOS(d)
  const parse = txt => String(txt || '').split(/[\s,;]+/).map(x => parseFloat(x.replace(',', '.'))).filter(x => x > 0)
  const resumen = () => {
    let t = 0; m.querySelectorAll('[data-lin]').forEach(b => { const r = parse(b.querySelector('.osrRol').value); t += r.length ? r.reduce((a, c) => a + c, 0) : (+b.querySelector('.osrMet').value || 0) })
    m.querySelector('#osrResumen').innerHTML = `Este ingreso: <strong>${formatQty(t, 2)} m</strong> · ya recibido ${formatQty(res.recibido, 2)} m · enviado ${formatQty(res.enviado, 2)} m · quedaría una merma de <strong>${formatQty(res.enviado - res.recibido - t, 2)} m</strong>`
  }
  const nuevaLinea = async (disenoId = o.diseno_id) => {
    const box = document.createElement('div'); box.className = 'info-card'; box.style.cssText = 'margin-bottom:8px;padding:10px;'; box.dataset.lin = '1'
    box.innerHTML = `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
      <div class="form-group" style="flex:0 0 200px;"><label>Diseño *</label><div class="osrDis"></div></div>
      <div class="form-group" style="flex:0 0 150px;"><label>N° lote *</label><input class="osrLote" type="text" style="text-transform:uppercase;"></div>
      <div class="form-group" style="flex:1;min-width:200px;"><label>Zona de ingreso *</label><select class="osrZona"><option value="">— elige —</option>${zonas.map(z => `<option value="${z.id}">${esc(z.label)}</option>`).join('')}</select></div>
      <div class="form-group" style="flex:0 0 130px;"><label>Metros totales</label><input class="osrMet" type="number" step="0.01" min="0"></div>
      <div class="form-group" style="flex:0 0 200px;"><label>Factura que cubre</label><select class="osrFac"><option value="">${facts.length ? '— asignar después —' : '— sin factura aún —'}</option>${facts.map(c => `<option value="${c.id}" ${facts.length === 1 ? 'selected' : ''}>${esc(c.referencia || c.numero)}</option>`).join('')}</select></div>
      <button class="btn btn-danger btn-small osrDel" type="button">✕</button></div>
      <div class="form-group" style="margin:6px 0 0;"><label>Metros por rollo (opcional, uno por rollo)</label><textarea class="osrRol" rows="2" style="width:100%;" placeholder="Ej. 48.5, 51, 49.2 …"></textarea></div>`
    m.querySelector('#osrLineas').appendChild(box)
    const bd = crearBuscador(box.querySelector('.osrDis'), { opciones: _opDis(), valor: disenoId || '', placeholder: 'Diseño…', flotante: true,
      onChange: async v => { const dd = _dis(v); if (dd) box.querySelector('.osrLote').value = await L.sugerirNumeroLote(o.item_destino_id, o.empresa_id, dd.codigo, new Set([...m.querySelectorAll('.osrLote')].filter(x => x !== box.querySelector('.osrLote')).map(x => x.value.toUpperCase()))) },
      nuevo: { label: 'Nuevo diseño', onClick: () => _nuevoDiseno(async dn => { _cache.disenos.push(dn); bd.setOpciones(_opDis()); bd.set(String(dn.id)) }) } })
    box._bd = bd
    if (disenoId) { const dd = _dis(disenoId); if (dd) box.querySelector('.osrLote').value = await L.sugerirNumeroLote(o.item_destino_id, o.empresa_id, dd.codigo, new Set([...m.querySelectorAll('.osrLote')].map(x => x.value.toUpperCase()))) }
    box.querySelector('.osrDel').onclick = () => { box.remove(); resumen() }
    box.querySelectorAll('input,textarea').forEach(x => x.addEventListener('input', resumen))
    box.querySelector('.osrRol').addEventListener('input', () => { const r = parse(box.querySelector('.osrRol').value); if (r.length) box.querySelector('.osrMet').value = (+r.reduce((a, c) => a + c, 0).toFixed(4)) })
    resumen()
  }
  m.querySelector('#osrAdd').onclick = () => nuevaLinea('')
  const pend = L.resumenPorDiseno(d).filter(x => x.pedido > x.recibido + 0.0005 || !x.pedido)
  if (pend.length) { for (const x of pend) await nuevaLinea(x.diseno_id) } else await nuevaLinea()
  const enviar = async (permitirExceso = false) => {
    const lineas = [...m.querySelectorAll('[data-lin]')].map(b => { const rollos = parse(b.querySelector('.osrRol').value)
      return { diseno_id: b._bd.get(), numero_lote: b.querySelector('.osrLote').value, ubicacion_id: b.querySelector('.osrZona').value, cantidad: +b.querySelector('.osrMet').value || 0, rollos, compra_id: b.querySelector('.osrFac').value || null, unidad_medida: item?.unidad_medida || 'MTR' } })
    try {
      const c = await L.registrarRecepcion(osId, { numeroGuia: m.querySelector('#osrNum').value, fecha: m.querySelector('#osrFecha').value, observaciones: m.querySelector('#osrObs').value.trim() || null, lineas }, { permitirExceso })
      const f = m.querySelector('#osrFile').files[0]
      if (f) { const u = await getCurrentUser(); await subirAdjuntos('os_recepcion', c.id, [{ file: f, concepto: 'guia' }], u?.db_id || null) }
      showToast('Ingreso registrado: lote(s) creados', 'success'); _cerrar('os-recep'); _refrescar(osId)
    } catch (e) {
      if (e.codigo === 'EXCESO') { if (confirm(e.message + ' ¿Registrar de todas formas?')) await enviar(true) } else { console.error(e); showToast(e.message, 'error') }
    }
  }
  document.getElementById('osrOk').onclick = async ev => { ev.currentTarget.disabled = true; await enviar(); ev.currentTarget.disabled = false }
}
window.osEditarRecepcion = async (recepId, osId) => {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single(); if (!r) return
  const m = _modal('os-recep-ed', 'Editar datos del ingreso', `<p style="margin-top:0;color:var(--text-secondary);font-size:.85rem;">Solo datos del documento. Para cambiar metros o lotes: anula el ingreso y regístralo de nuevo (si el lote no tuvo movimientos).</p>
    ${_fila(_lbl('N° guía del taller', `<input type="text" id="orNum" value="${esc(r.numero_guia || '')}">`, '220px') + _lbl('Fecha', `<input type="date" id="orFec" value="${r.fecha}">`, '160px'))}
    ${_lbl('Observaciones', `<textarea id="orObs" rows="2" style="width:100%;">${esc(r.observaciones || '')}</textarea>`)}
    <div style="display:flex;gap:8px;justify-content:flex-end;"><button class="btn btn-secondary" onclick="closeModal('os-recep-ed')">Cancelar</button><button class="btn btn-primary" id="orOk">Guardar</button></div>`, 600)
  m.querySelector('#orOk').onclick = async () => { if (await _hacer(() => L.editarRecepcion(recepId, { numeroGuia: m.querySelector('#orNum').value, fecha: m.querySelector('#orFec').value, observaciones: m.querySelector('#orObs').value }), 'Ingreso actualizado')) { _cerrar('os-recep-ed'); _refrescar(osId) } }
}
window.osAnularRecepcion = async (recepId, osId) => {
  const mot = await _pedirMotivo('Anular ingreso de tela estampada', 'Se eliminan los lotes creados y su Kardex. Se bloquea si el lote ya tuvo ventas, despachos o traslados (punto de no retorno).'); if (!mot) return
  if (await _hacer(() => L.anularRecepcion(recepId, mot), 'Ingreso anulado, lotes revertidos')) _refrescar(osId)
}
window.renderOS = renderOS

/** Guía de Remisión → «Ingreso de servicio (OS)»: elige una factura con OS vinculada y abre el ingreso por diseño. */
window.osIngresoServicio = async () => {
  await _cargarCatalogos()
  const facts = await L.facturasConOS(empresaTrabajoCtx())
  const osIds = [...new Set(facts.map(f => f.os_id))]
  const { data: oss } = osIds.length ? await supabase.from('ordenes_servicio').select('id, numero, estado, proveedor_id').in('id', osIds) : { data: [] }
  const filas = facts.map(f => ({ f, o: (oss || []).find(x => x.id === f.os_id) })).filter(x => x.o && !['anulada'].includes(x.o.estado))
  const m = _modal('os-ingreso-srv', 'Ingreso de servicio (tela estampada)', filas.length ? `<p style="margin-top:0;color:var(--text-secondary);">Facturas de servicio vinculadas a una orden. Elige la que corresponde a la guía que te entregó el taller.</p>
    <table class="data-table"><thead><tr><th></th><th>Factura</th><th>Orden</th><th>Taller</th><th>Estado orden</th></tr></thead><tbody>${filas.map(({ f, o }) => `<tr><td><button class="btn btn-primary btn-small" data-os="${o.id}" ${o.estado === 'recibida' ? 'disabled title="Orden cerrada: reábrela"' : ''}>Registrar ingreso</button></td><td>${esc(f.referencia || f.numero)}</td><td>${esc(o.numero)}</td><td>${esc(nomC(_prov(o.proveedor_id)))}</td><td>${(L.ESTADOS_OS[o.estado] || [o.estado])[0]}</td></tr>`).join('')}</tbody></table>`
    : '<p>No hay facturas de servicio vinculadas a una orden. Registra primero la factura en Compras → Servicio, eligiendo la orden.</p>', 820)
  m.querySelectorAll('button[data-os]').forEach(b => b.onclick = () => { _cerrar('os-ingreso-srv'); window.osNuevaRecepcion(+b.dataset.os) })
}
