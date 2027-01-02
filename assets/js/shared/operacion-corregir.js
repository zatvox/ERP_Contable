// ============================================================================
// operacion-corregir.js — INC-0007
// Desde Bancos (movimientos y conciliación): ver el voucher y corregir el N° de
// operación del banco y el correlativo interno. Se actualiza el movimiento y su
// cobro / pago de origen, para que ambos lados digan lo mismo.
// ============================================================================
import { supabase } from '../supabase-client.js?v=67'
import { showToast, formatNumber, fechaDMY } from '../helpers.js?v=67'
import { getAdjuntos, getUrlAdjunto } from '../supabase-data.js?v=67'

const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
let _mov = null

function _modal() {
  if ($('modal-op-corregir')) return
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-op-corregir" class="modal" style="z-index:2400;"><div class="modal-content" style="max-width:760px;">
    <div class="modal-header"><h3 class="modal-title">🧾 N° de operación</h3><button class="modal-close" onclick="window.closeModal('modal-op-corregir')">✕</button></div>
    <div class="modal-body">
      <p id="opcResumen" style="color:var(--text-secondary);"></p>
      <div class="form-row">
        <div class="form-group"><label>N° de operación (estado de cuenta)</label><input type="text" id="opcBanco"></div>
        <div class="form-group"><label>Correlativo interno de oficina</label><input type="text" id="opcInterno"></div>
      </div>
      <div id="opcVoucher"></div>
    </div>
    <div class="modal-footer"><button class="btn btn-secondary" onclick="window.closeModal('modal-op-corregir')">Cancelar</button>
      <button class="btn btn-primary" id="opcGuardar" onclick="window.guardarOperacion()">💾 Guardar</button></div>
  </div></div>`)
}

async function _voucher(mov) {
  const origen = mov.cobro_id ? ['cobro', mov.cobro_id] : mov.pago_proveedor_id ? ['pago', mov.pago_proveedor_id] : null
  const adj = origen ? await getAdjuntos(origen[0], origen[1]) : []
  if (!adj.length) return '<small style="color:var(--text-secondary);">Este registro no tiene voucher adjunto.</small>'
  const partes = await Promise.all(adj.map(async a => {
    const url = await getUrlAdjunto(a.path)
    return /^image\//.test(a.mime || '')
      ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${esc(a.nombre)}" style="max-width:100%; max-height:360px; border-radius:8px;"></a>`
      : /pdf/.test(a.mime || '') ? `<iframe src="${url}" style="width:100%; height:360px; border:0;"></iframe>`
        : `<a href="${url}" target="_blank" rel="noopener">📎 ${esc(a.nombre)}</a>`
  }))
  return partes.join('')
}

window.corregirOperacion = async function (movId) {
  try {
    _modal()
    const { data, error } = await supabase.from('movimientos_banco').select('*').eq('id', movId).single()
    if (error) throw new Error(error.message)
    _mov = data
    $('opcResumen').textContent = `${fechaDMY(data.fecha)} · ${data.tipo} · ${formatNumber(data.monto)} · ${data.concepto || ''}`
    $('opcBanco').value = data.numero_operacion || ''
    $('opcInterno').value = data.correlativo_interno || ''
    $('opcInterno').disabled = !('correlativo_interno' in data)
    $('opcInterno').placeholder = 'correlativo_interno' in data ? '' : 'Falta correr el SQL 233'
    $('opcVoucher').innerHTML = 'Cargando voucher…'
    window.openModal('modal-op-corregir')
    $('opcVoucher').innerHTML = await _voucher(data)
  } catch (e) { showToast(e.message, 'danger') }
}

window.guardarOperacion = async function () {
  const btn = $('opcGuardar'); btn.disabled = true
  try {
    const nuevo = $('opcBanco').value.trim() || null
    const cambios = { numero_operacion: nuevo }
    if (!$('opcInterno').disabled) cambios.correlativo_interno = $('opcInterno').value.trim() || null
    // «referencia» solo se toca si repetía el número anterior
    const conRef = fila => (fila.referencia && fila.referencia === _mov.numero_operacion ? { ...cambios, referencia: nuevo } : cambios)
    const guardar = async (tabla, id, fila) => {
      const r = await supabase.from(tabla).update(conRef(fila)).eq('id', id).select('id')
      if (r.error || !r.data?.length) throw new Error(`No se pudo actualizar ${tabla}${r.error ? ': ' + r.error.message : ''}`)
    }
    await guardar('movimientos_banco', _mov.id, _mov)
    if (_mov.cobro_id) await guardar('cobros', _mov.cobro_id, _mov)
    if (_mov.pago_proveedor_id) await guardar('pagos_proveedores', _mov.pago_proveedor_id, _mov)
    showToast('N° de operación actualizado ✅', 'success')
    window.closeModal('modal-op-corregir')
    window.dispatchEvent(new CustomEvent('mx:operacion-corregida'))
  } catch (e) { showToast(e.message, 'danger') } finally { btn.disabled = false }
}
