// ============================================================================
// VOUCHERS DE LA APP EN LA WEB (2026-12-10, SQL 193 + 210)
// El vendedor/chofer sube el voucher desde la app (estado "por confirmar"): no toca deuda ni banco.
// Aquí la oficina lo VE (foto, datos, facturas sugeridas) y lo convierte en cobro con 1 clic:
//   • Bandeja "📱 Vouchers app": todos los por confirmar (con o sin facturas indicadas).
//   • Cobro masivo del cliente: tarjetas con "Usar" → llena el depósito y las facturas sugeridas.
//   • Registrar cobro (individual): aviso con miniaturas → abre el cobro por recibo con ese voucher.
// Al registrar el cobro masivo se llama a web_voucher_confirmar (queda CONFIRMADO y enlazado al lote).
// Deshacer el lote lo devuelve a "por confirmar" (trigger del SQL 210).
// ============================================================================
import { supabase } from './supabase-client.js?v=23'
import { showToast, formatNumber, fechaDMY } from './helpers.js?v=23'
import { getUrlsAdjuntos } from './supabase-data.js?v=23'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const $ = id => document.getElementById(id)
const MEDIO = { deposito: 'Depósito', transferencia: 'Transferencia', yape_plin: 'Yape / Plin', efectivo: 'Efectivo', cheque: 'Cheque', otro: 'Otro' }
const _mon = (m, v) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`
const _esImg = a => /^image\//.test(a?.mime || '') || /\.(jpe?g|png|webp|gif|heic)$/i.test(a?.nombre || a?.path || '')
let _cache = []          // último listado (para "Usar" y el visor)
let _urls = {}           // path → URL firmada (miniaturas)

/** Vouchers por confirmar (opcional: de un cliente). Devuelve [] si falta el SQL 193. */
export async function cargarVouchersApp({ contactId = null } = {}) {
  let q = supabase.from('cobro_vouchers')
    .select('id, empresa_id, contact_id, banco_id, fecha, moneda, monto, monto_aplicado, medio, numero_operacion, tc, observaciones, estado, created_at, created_by')
    .eq('estado', 'por_confirmar').order('fecha', { ascending: true })
  if (contactId) q = q.eq('contact_id', contactId)
  const { data, error } = await q
  if (error) { if (!/does not exist|schema cache/i.test(error.message)) console.warn('vouchers app:', error.message); return [] }
  const lista = data || []
  if (!lista.length) return []
  const ids = lista.map(v => v.id)
  const [adj, docs, users, cts, bancos] = await Promise.all([
    supabase.from('adjuntos').select('id, entidad_id, nombre, path, mime').eq('entidad', 'cobro_voucher').in('entidad_id', ids).order('id'),
    supabase.from('cobro_voucher_docs').select('voucher_id, cxc_id, monto, retencion').in('voucher_id', ids),
    supabase.from('users').select('id, nombre').in('id', [...new Set(lista.map(v => v.created_by).filter(Boolean))]),
    supabase.from('contacts').select('id, nombre').in('id', [...new Set(lista.map(v => v.contact_id))]),
    supabase.from('bancos').select('id, nombre, moneda').in('id', [...new Set(lista.map(v => v.banco_id).filter(Boolean))])
  ])
  const cxcIds = [...new Set((docs.data || []).map(d => d.cxc_id))]
  const { data: cxcs } = cxcIds.length ? await supabase.from('cuentas_cobrar').select('id, serie, numero_comprobante, moneda').in('id', cxcIds) : { data: [] }
  const docNum = Object.fromEntries((cxcs || []).map(c => [c.id, { n: [c.serie, c.numero_comprobante].filter(Boolean).join('-') || '#' + c.id, m: (c.moneda || 'PEN') === 'USD' ? 'USD' : 'PEN' }]))
  ;(docs.data || []).forEach(d => { d.numero = docNum[d.cxc_id]?.n || '#' + d.cxc_id; d.moneda = docNum[d.cxc_id]?.m || 'PEN' })
  const by = (arr, k) => (arr.data || []).reduce((m, x) => ((m[x[k]] ||= []).push(x), m), {})
  const adjDe = by(adj, 'entidad_id'), docsDe = by(docs, 'voucher_id')
  const nom = Object.fromEntries((users.data || []).map(u => [u.id, u.nombre]))
  const cli = Object.fromEntries((cts.data || []).map(c => [c.id, c.nombre]))
  const ban = Object.fromEntries((bancos.data || []).map(b => [b.id, b]))
  try { Object.assign(_urls, await getUrlsAdjuntos((adj.data || []).map(a => a.path))) } catch (e) { console.warn('miniaturas:', e.message) }
  const out = lista.map(v => ({
    ...v, monto: Number(v.monto), libre: Math.round((Number(v.monto) - Number(v.monto_aplicado || 0)) * 100) / 100,
    archivos: adjDe[v.id] || [], docs: docsDe[v.id] || [], subido_por: nom[v.created_by] || '—',
    cliente: cli[v.contact_id] || '—', banco: ban[v.banco_id]?.nombre || (v.medio === 'efectivo' ? 'Efectivo' : '—')
  }))
  out.forEach(v => { const i = _cache.findIndex(x => x.id === v.id); if (i >= 0) _cache[i] = v; else _cache.push(v) })
  return out
}
export const voucherApp = id => _cache.find(v => v.id === Number(id)) || null

/** Miniatura (imagen) o ícono (PDF/otro). Clic → visor con descarga. */
function _mini(v, tam = 64) {
  const a = v.archivos[0]
  const box = `width:${tam}px; height:${tam}px; border-radius:8px; flex:0 0 auto; cursor:pointer; border:1px solid var(--border-color);`
  if (!a) return `<div style="${box} display:flex; align-items:center; justify-content:center; font-size:.7rem; color:var(--text-secondary); cursor:default;">sin<br>archivo</div>`
  const extra = v.archivos.length > 1 ? `<span style="position:absolute; right:2px; bottom:2px; background:rgba(0,0,0,.65); color:#fff; font-size:.65rem; padding:0 4px; border-radius:4px;">+${v.archivos.length - 1}</span>` : ''
  const inner = _esImg(a) && _urls[a.path]
    ? `<img src="${_urls[a.path]}" alt="voucher" style="${box} object-fit:cover;">`
    : `<div style="${box} display:flex; align-items:center; justify-content:center; font-size:1.4rem;">📄</div>`
  return `<span style="position:relative; display:inline-block;" onclick="event.stopPropagation(); window.verVoucherApp(${v.id})" title="Ver archivo">${inner}${extra}</span>`
}

/** Tarjeta de un voucher. acciones: { usar: 'js(id)', cobrar: true, rechazar: true, usado: bool } */
export function htmlTarjetaVoucher(v, acc = {}) {
  const docs = v.docs.length ? `<div style="font-size:.78rem; color:var(--text-secondary);">Sugiere: ${v.docs.map(d => `<b>${_esc(d.numero)}</b> ${_mon(d.moneda, d.monto)}`).join(' · ')}</div>`
    : '<div style="font-size:.78rem; color:var(--text-secondary);">Sin facturas indicadas: tú decides a qué se aplica.</div>'
  const btns = [
    acc.usar ? (acc.usado ? `<button type="button" class="btn btn-small btn-secondary" onclick="${acc.usar}(${v.id}, false)">✕ Quitar</button>`
      : `<button type="button" class="btn btn-small btn-primary" onclick="${acc.usar}(${v.id}, true)">➕ Usar en este cobro</button>`) : '',
    acc.cobrar ? `<button type="button" class="btn btn-small btn-primary" onclick="window.cobrarVoucherApp(${v.id})">💰 Cobrar</button>` : '',
    acc.rechazar ? `<button type="button" class="btn btn-small btn-secondary" onclick="window.rechazarVoucherApp(${v.id})" title="No llegó el dinero / está mal">⛔ Rechazar</button>` : ''
  ].join('')
  return `<div style="display:flex; gap:12px; align-items:flex-start; padding:10px; border:1px solid ${acc.usado ? 'var(--color-success)' : 'var(--border-color)'}; border-radius:var(--radius-md); background:var(--bg-secondary);">
    ${_mini(v)}
    <div style="flex:1; min-width:0; display:flex; flex-direction:column; gap:3px;">
      <div style="display:flex; gap:8px; align-items:baseline; flex-wrap:wrap;">
        <strong style="font-size:1rem; font-variant-numeric:tabular-nums;">${_mon(v.moneda, v.libre)}</strong>
        ${v.libre < v.monto - 0.009 ? `<small style="color:var(--text-secondary);">de ${_mon(v.moneda, v.monto)}</small>` : ''}
        ${acc.conCliente ? `<span style="font-weight:600;">${_esc(v.cliente)}</span>` : ''}
        <span class="badge badge-info">#${v.id} · ${fechaDMY(v.fecha)}</span>
      </div>
      <div style="font-size:.82rem;">${_esc(v.banco)} · ${MEDIO[v.medio] || v.medio}${v.numero_operacion ? ` · Op. <b>${_esc(v.numero_operacion)}</b>` : ''}${v.tc ? ` · T.C. ${Number(v.tc)}` : ''}</div>
      <div style="font-size:.78rem; color:var(--text-secondary);">Subido por ${_esc(v.subido_por)} · ${new Date(v.created_at).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })}${v.observaciones ? ` · “${_esc(v.observaciones)}”` : ''}</div>
      ${docs}
    </div>
    <div style="display:flex; flex-direction:column; gap:6px;">${btns}</div>
  </div>`
}

// ── Visor del archivo (sin mostrar enlaces de Supabase) ─────────────────────
function _inyectar() {
  if ($('modal-vapp-visor')) return
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-vapp-visor" class="modal">
    <div class="modal-content" style="width:min(96vw, 760px); max-width:min(96vw, 760px);">
      <div class="modal-header"><h3 class="modal-title" id="vappVisorTit">Voucher</h3>
        <button class="modal-close" onclick="window.closeModal('modal-vapp-visor')">✕</button></div>
      <div id="vappVisor" style="display:flex; flex-direction:column; gap:10px; max-height:75vh; overflow:auto;"></div>
    </div>
  </div>
  <div id="modal-vapp-bandeja" class="modal">
    <div class="modal-content" style="width:min(96vw, 900px); max-width:min(96vw, 900px);">
      <div class="modal-header"><h3 class="modal-title">📱 Vouchers de la app por confirmar</h3>
        <button class="modal-close" onclick="window.closeModal('modal-vapp-bandeja')">✕</button></div>
      <p style="margin:0 0 10px; font-size:.85rem; color:var(--text-secondary);">Subidos por vendedores/choferes. Aún <b>no descuentan deuda ni entran al banco</b>. “Cobrar” abre el cobro por recibo del cliente con el voucher ya cargado; al registrarlo queda confirmado.</p>
      <div id="vappBandeja" style="display:flex; flex-direction:column; gap:8px; max-height:70vh; overflow:auto;"></div>
    </div>
  </div>`)
}

window.verVoucherApp = function (id) {
  _inyectar()
  const v = voucherApp(id); if (!v) return
  $('vappVisorTit').textContent = `Voucher #${v.id} · ${v.cliente} · ${_mon(v.moneda, v.monto)}`
  $('vappVisor').innerHTML = v.archivos.map(a => `
    <div style="display:flex; flex-direction:column; gap:6px;">
      ${_esImg(a) && _urls[a.path] ? `<img src="${_urls[a.path]}" alt="${_esc(a.nombre)}" style="width:100%; max-height:62vh; object-fit:contain; border-radius:8px; background:var(--bg-tertiary);">`
        : `<div style="padding:24px; text-align:center; border:1px dashed var(--border-color); border-radius:8px;">📄 ${_esc(a.nombre)}</div>`}
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <small style="color:var(--text-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${_esc(a.nombre)}</small>
        <button type="button" class="btn btn-small btn-secondary" onclick="window.descargarArchivoVoucher(${a.id})">⬇ Descargar</button>
      </div>
    </div>`).join('') || '<p>Sin archivos.</p>'
  window.openModal('modal-vapp-visor')
}

/** Descarga como archivo (blob local): no abre ni muestra la URL de Supabase. */
window.descargarArchivoVoucher = async function (adjId) {
  const a = _cache.flatMap(v => v.archivos).find(x => x.id === adjId); if (!a) return
  try {
    const { data, error } = await supabase.storage.from('tesoreria-adjuntos').download(a.path)
    if (error) throw error
    const url = URL.createObjectURL(data), el = document.createElement('a')
    el.href = url; el.download = a.nombre || 'voucher'; document.body.appendChild(el); el.click(); el.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  } catch (e) { showToast('No se pudo descargar: ' + e.message, 'danger') }
}

// ── Bandeja ─────────────────────────────────────────────────────────────────
window.abrirBandejaVouchers = async function () {
  _inyectar()
  $('vappBandeja').innerHTML = '<p>Cargando…</p>'
  window.openModal('modal-vapp-bandeja')
  const lista = await cargarVouchersApp()
  $('vappBandeja').innerHTML = lista.length
    ? lista.map(v => htmlTarjetaVoucher(v, { cobrar: true, rechazar: true, conCliente: true })).join('')
    : '<p style="text-align:center; padding:20px;">No hay vouchers por confirmar. 🎉</p>'
}
window.cobrarVoucherApp = function (id) {
  const v = voucherApp(id); if (!v) return
  window.closeModal('modal-vapp-bandeja')
  window.closeModal('modal-registrar-cobro')
  window.abrirCobroMasivo?.(v.contact_id, { voucherApp: v.id })
}
window.rechazarVoucherApp = async function (id) {
  const v = voucherApp(id); if (!v) return
  const motivo = prompt(`Rechazar el voucher #${v.id} de ${v.cliente} (${_mon(v.moneda, v.monto)}).\nEl vendedor verá el motivo en la app.\n\nMotivo:`)
  if (motivo == null) return
  const { error } = await supabase.rpc('web_voucher_rechazar', { p_id: v.id, p_motivo: motivo })
  if (error) { showToast(/function .* does not exist|schema cache/i.test(error.message) ? 'Falta ejecutar el SQL 210' : error.message, 'danger'); return }
  showToast(`Voucher #${v.id} rechazado`, 'success')
  _cache = _cache.filter(x => x.id !== v.id)
  if ($('modal-vapp-bandeja')?.classList.contains('show')) window.abrirBandejaVouchers()
  if ($('modal-cobro-masivo')?.classList.contains('show')) window._cmCambioCliente?.()
  pintarBotonVouchers()
}

/** Botón en la cabecera de Cuentas por Cobrar con el conteo (se oculta si no hay). */
export async function pintarBotonVouchers() {
  const cont = document.querySelector('#tab-cxc .card-acciones > div'); if (!cont) return
  let b = $('btnVouchersApp')
  const lista = await cargarVouchersApp()
  if (!lista.length) { if (b) b.remove(); return }
  const tot = {}; lista.forEach(v => { tot[v.moneda] = (tot[v.moneda] || 0) + v.libre })
  if (!b) {
    b = document.createElement('button')
    b.id = 'btnVouchersApp'; b.className = 'btn btn-small btn-warning'
    b.onclick = () => window.abrirBandejaVouchers()
    cont.prepend(b)
  }
  b.innerHTML = `📱 Vouchers app <b>${lista.length}</b>`
  b.title = `Por confirmar: ${Object.entries(tot).map(([m, x]) => _mon(m, x)).join(' + ')}`
}

/** Aviso dentro de "Registrar cobro" (individual): vouchers del cliente → abrir cobro por recibo con él. */
export async function avisoVouchersEnCobro(contactId, cont, vigente = () => true) {
  if (!cont || !contactId) return
  const lista = await cargarVouchersApp({ contactId })
  if (!lista.length || !vigente()) return
  cont.insertAdjacentHTML('beforeend', `<div style="margin-top:8px; padding:10px; border-radius:var(--radius-sm); background:rgba(59,130,246,.10); border:1px solid rgba(59,130,246,.4); display:flex; flex-direction:column; gap:8px;">
    <div style="font-size:.85rem;">📱 <b>${lista.length} voucher(s) de la app por confirmar</b> de este cliente. Úsalo para registrar el cobro (queda confirmado):</div>
    ${lista.map(v => htmlTarjetaVoucher(v, { cobrar: true, rechazar: true })).join('')}
  </div>`)
}

let _ten
const _tenant = async () => { if (_ten === undefined) { const { data } = await supabase.rpc('mx_tenant_id'); _ten = data ?? null } return _ten }

/** Copia los archivos del voucher al cobro (archivo NUEVO: borrar uno no borra el otro). */
export async function copiarArchivosACobro(voucherId, cobroId) {
  const v = voucherApp(voucherId); if (!v || !cobroId) return
  for (const a of v.archivos) {
    try {
      const ten = await _tenant()
      const carpeta = ten ? `t${ten}/` : ''
      const destino = `${carpeta}cobro-${cobroId}/${Date.now()}-app-${a.nombre || 'voucher'}`.replace(/\s+/g, '_')
      const { error } = await supabase.storage.from('tesoreria-adjuntos').copy(a.path, destino)
      if (error) throw error
      await supabase.from('adjuntos').insert({ entidad: 'cobro', entidad_id: cobroId, concepto: 'voucher', nombre: a.nombre, path: destino, mime: a.mime })
    } catch (e) { console.warn('copiar archivo del voucher:', e.message) }
  }
}

/** Marca el voucher como confirmado y enlazado al lote del cobro masivo. */
export async function confirmarVoucherApp(voucherId, loteId) {
  const { error } = await supabase.rpc('web_voucher_confirmar', { p_id: voucherId, p_lote_id: loteId })
  if (error) throw new Error(/does not exist|schema cache/i.test(error.message) ? 'Falta ejecutar el SQL 210 (el cobro sí se registró)' : error.message)
  _cache = _cache.filter(x => x.id !== voucherId)
}
