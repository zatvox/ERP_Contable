// ============================================================================
// cobranzas/refacturar.js — Elegir NV01 / letras y mandarlas a refacturar (2026-12-12)
// ----------------------------------------------------------------------------
// El botón vive aquí (Cobranzas) pero el modal de factura vive en Ventas, así
// que la selección viaja por sessionStorage y ventas.html la recoge al abrir
// (ver ventas/refacturacion.js). Mismo patrón que "Facturar" un PK.
//
// Solo entran: CxC de serie NV01 con saldo, y letras EMITIDAS vivas cuya CxC
// es una NV01. Todo del mismo cliente, misma moneda y misma empresa.
// ============================================================================
import { supabase, empresasActivasCtx, empresaTrabajoCtx } from '../supabase-client.js?v=25'
import { showToast, formatNumber, fechaDMY } from '../helpers.js?v=25'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const n = v => parseFloat(v) || 0
const LS = 'zv_refacturar_pendiente'

let _refacturables = null   // caché de v_refacturables
// Sets para consulta SÍNCRONA: los menús ⋮ de las tablas se arman en el
// render, sin await, así que necesitan saber al vuelo si la fila es elegible.
const _setLetras = new Set(), _setCxc = new Set()

/** Documentos refacturables de la(s) empresa(s) activas. */
export async function cargarRefacturables(forzar = false) {
  if (_refacturables && !forzar) return _refacturables
  const { data, error } = await supabase.from('v_refacturables').select('*')
  if (error) {
    if (/does not exist|schema cache/i.test(error.message)) throw new Error('Falta ejecutar assets/sql/214_refacturacion_nv01.sql')
    throw error
  }
  _refacturables = data || []
  _setLetras.clear(); _setCxc.clear()
  for (const r of _refacturables) {
    if (r.letra_id) _setLetras.add(Number(r.letra_id))
    else if (r.tipo === 'nv' && r.cxc_id) _setCxc.add(Number(r.cxc_id))
  }
  return _refacturables
}

/** Versión síncrona para los menús ⋮ (requiere cargarRefacturables() antes). */
export function esRefacturableSync({ cxcId = null, letraId = null }) {
  if (letraId != null) return _setLetras.has(Number(letraId))
  if (cxcId != null) return _setCxc.has(Number(cxcId))
  return false
}

/** La llama Cobranzas al cargar sus tablas, para tener los Sets listos. */
export async function precargarRefacturables() {
  try { await cargarRefacturables(true) } catch (e) { console.warn('refacturables:', e.message) }
}
export const invalidarRefacturables = () => { _refacturables = null }

/** ¿Este documento se puede refacturar? Lo usan los menús ⋮ de las tablas. */
export async function esRefacturable({ cxcId = null, letraId = null }) {
  try {
    const lista = await cargarRefacturables()
    return lista.some(r => (letraId && Number(r.letra_id) === Number(letraId)) ||
                           (!letraId && cxcId && r.tipo === 'nv' && Number(r.cxc_id) === Number(cxcId)))
  } catch (_) { return false }
}

// ── Validaciones de un conjunto ─────────────────────────────────────────────
function _validarSeleccion(docs) {
  if (!docs.length) return 'Elige al menos un documento.'
  const u = k => [...new Set(docs.map(d => String(d[k] ?? '')))]
  if (u('contact_id').length > 1) return 'Todos los documentos deben ser del MISMO cliente.'
  if (u('moneda').length > 1)     return 'Todos los documentos deben estar en la MISMA moneda.'
  if (u('empresa_id').length > 1) return 'Todos los documentos deben ser de la MISMA empresa.'
  return null
}

/** Manda la selección a Ventas y abre el modal de factura allá. */
export function irARefacturar(docs) {
  const err = _validarSeleccion(docs)
  if (err) { showToast('⛔ ' + err, 'warning', 8000); return }
  const d0 = docs[0]
  const payload = {
    docs: docs.map(d => ({
      tipo: d.tipo, cxc_id: d.cxc_id ?? null, letra_id: d.letra_id ?? null,
      documento: d.documento, saldo: n(d.saldo),
      fecha_emision: d.fecha_emision, venta_id: d.venta_id ?? null, moneda: d.moneda
    })),
    meta: { contact_id: d0.contact_id, moneda: d0.moneda, empresa_id: d0.empresa_id, packing_ref: 'PK90' }
  }
  try { sessionStorage.setItem(LS, JSON.stringify(payload)) }
  catch (_) { showToast('No se pudo preparar la refacturación en este navegador', 'danger'); return }
  window.location.href = 'ventas.html#refacturar'
}

/** Refacturar UN documento desde el menú ⋮ de una fila. */
window.refacturarDocumento = async function (tipo, id) {
  try {
    const lista = await cargarRefacturables(true)
    const d = lista.find(r => tipo === 'letra' ? Number(r.letra_id) === Number(id) : (r.tipo === 'nv' && Number(r.cxc_id) === Number(id)))
    if (!d) { showToast('Ese documento ya no se puede refacturar (sin saldo, anulado o no es NV01)', 'warning', 8000); return }
    if (!confirm(`Refacturar ${d.documento} (${d.moneda} ${formatNumber(d.saldo)}) de ${d.cliente}?\n\nSe abrirá la factura nueva precargada. Al guardarla, ese documento queda saldado por canje.`)) return
    irARefacturar([d])
  } catch (e) { showToast('Error: ' + e.message, 'danger', 9000) }
}

// ── Modal de selección (refacturar masivo) ──────────────────────────────────
function _inyectarModal() {
  if (document.getElementById('modal-refacturar')) return
  const div = document.createElement('div')
  div.id = 'modal-refacturar'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(96vw, 1040px); max-width:min(96vw, 1040px);">
      <div class="modal-header">
        <h3>🔄 Refacturar notas de venta y letras</h3>
        <button class="modal-close" onclick="closeModal('modal-refacturar')">&times;</button>
      </div>
      <div class="modal-body" style="padding:16px 20px;">
        <p style="margin:0 0 12px; color:var(--text-secondary); font-size:0.88rem; line-height:1.5;">
          Elige las NV01 y/o letras que quieres cancelar con una factura nueva. Deben ser del
          <strong>mismo cliente y la misma moneda</strong>. Al guardar la factura, esos documentos se saldan por canje
          y queda el rastro de dónde nació la deuda. <strong>No mueve stock</strong>: la guía se emite después, como siempre.
        </p>
        <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end; margin-bottom:12px;">
          <div class="form-group" style="margin:0; min-width:260px;">
            <label>Cliente</label>
            <select id="refCliente" onchange="window._refPintar()"><option value="">-- Elige el cliente --</option></select>
          </div>
          <div class="form-group" style="margin:0; min-width:140px;">
            <label>Moneda</label>
            <select id="refMoneda" onchange="window._refPintar()"><option value="">Todas</option><option value="PEN">PEN</option><option value="USD">USD</option></select>
          </div>
          <div style="margin-left:auto; text-align:right;">
            <div style="font-size:0.78rem; color:var(--text-secondary);">Seleccionado</div>
            <div id="refTotal" style="font-size:1.25rem; font-weight:700;">—</div>
          </div>
        </div>
        <div id="refLista" style="max-height:48vh; overflow:auto; border:1px solid var(--border-color); border-radius:var(--radius-md);"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-refacturar')">Cancelar</button>
        <button class="btn btn-primary" id="refBtnIr" onclick="window._refIr()" disabled>Continuar a la factura →</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

const _sel = () => [...document.querySelectorAll('#refLista .ref-chk:checked')].map(c => JSON.parse(c.dataset.doc))

window._refPintar = function () {
  const cont = document.getElementById('refLista')
  if (!cont) return
  const cli = document.getElementById('refCliente')?.value || ''
  const mon = document.getElementById('refMoneda')?.value || ''
  let lista = (_refacturables || [])
  if (cli) lista = lista.filter(d => String(d.contact_id) === cli)
  if (mon) lista = lista.filter(d => d.moneda === mon)
  lista = lista.sort((a, b) => String(a.fecha_vencimiento || '').localeCompare(String(b.fecha_vencimiento || '')))

  cont.innerHTML = lista.length ? `
    <table style="width:100%; border-collapse:collapse;">
      <thead><tr style="position:sticky; top:0; background:var(--bg-secondary);">
        <th style="width:34px;"></th><th>Documento</th><th>Tipo</th><th>Cliente</th>
        <th>Emisión</th><th>Vencimiento</th><th>Mon.</th><th style="text-align:right;">Saldo</th>
      </tr></thead>
      <tbody>${lista.map(d => `<tr>
        <td style="text-align:center;"><input type="checkbox" class="ref-chk" onchange="window._refTotal()" data-doc='${_esc(JSON.stringify(d))}'></td>
        <td><strong>${_esc(d.documento)}</strong></td>
        <td>${d.tipo === 'letra' ? '<span class="badge badge-info">Letra</span>' : '<span class="badge badge-secondary">Nota de venta</span>'}</td>
        <td style="max-width:230px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${_esc(d.cliente)}">${_esc(d.cliente)}</td>
        <td>${fechaDMY(d.fecha_emision, '—')}</td>
        <td>${fechaDMY(d.fecha_vencimiento, '—')}</td>
        <td>${_esc(d.moneda)}</td>
        <td style="text-align:right; font-weight:600;">${formatNumber(d.saldo)}</td>
      </tr>`).join('')}</tbody>
    </table>`
    : '<p style="text-align:center; color:var(--text-secondary); padding:20px;">No hay notas de venta ni letras con saldo para refacturar.</p>'
  window._refTotal()
}

window._refTotal = function () {
  const sel = _sel()
  const mons = {}
  sel.forEach(d => { mons[d.moneda] = (mons[d.moneda] || 0) + n(d.saldo) })
  const txt = Object.entries(mons).map(([m, v]) => `${m} ${formatNumber(v)}`).join(' · ')
  const el = document.getElementById('refTotal'); if (el) el.textContent = sel.length ? `${txt} (${sel.length})` : '—'
  const btn = document.getElementById('refBtnIr'); if (btn) btn.disabled = sel.length === 0
}

window._refIr = function () { irARefacturar(_sel()) }

/** Abre el modal de selección (botón "Refacturar masivo"). */
window.abrirRefacturarMasivo = async function () {
  _inyectarModal()
  const cont = document.getElementById('refLista')
  if (cont) cont.innerHTML = '<p style="text-align:center; padding:20px;">Cargando…</p>'
  window.openModal('modal-refacturar')
  try {
    const lista = await cargarRefacturables(true)
    const activas = empresasActivasCtx()
    const ids = (activas?.length ? activas : [empresaTrabajoCtx()]).filter(x => x != null).map(Number)
    _refacturables = ids.length ? lista.filter(d => ids.includes(Number(d.empresa_id))) : lista
    // Clientes con documentos refacturables
    const cli = [...new Map(_refacturables.map(d => [String(d.contact_id), d.cliente])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
    const sel = document.getElementById('refCliente')
    if (sel) sel.innerHTML = '<option value="">-- Todos los clientes --</option>' + cli.map(([id, nom]) => `<option value="${id}">${_esc(nom)}</option>`).join('')
    window._refPintar()
  } catch (e) {
    if (cont) cont.innerHTML = `<p style="text-align:center; color:var(--color-danger); padding:20px;">${_esc(e.message)}</p>`
  }
}
