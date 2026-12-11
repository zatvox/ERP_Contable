// ============================================================================
// compras/oc-facturacion.js — FACTURAS PARCIALES de una OC nacional (2026-12-04)
// ----------------------------------------------------------------------------
// Mismo flujo que PK → Factura en Ventas (packing.js · _facturacionPK):
//   · Facturado por línea de la OC = Σ cantidad de las líneas de compras
//     VIGENTES que la referencian (detalle_compras.detalle_oc_id, SQL 199).
//     No se guarda: se calcula — anular/eliminar la compra devuelve lo suyo a
//     "pendiente" sola. Compras antiguas sin enlace se reparten por producto.
//   · Estado de la OC: todo facturado → 'confirmado' (Facturada); algo →
//     'parcial'; nada → 'borrador'.
//   · Modal «Facturar OC»: pedido · ya facturado · pendiente · a facturar.
//     «✕ Retirar saldo»: el proveedor ya no envía el resto → la línea se ajusta
//     a lo facturado (o se quita si no tiene nada). Facturar MÁS de lo pedido
//     (peso real) → la OC se ajusta a la cantidad real al guardar la compra.
//   · Las OC de IMPORTACIÓN siguen su flujo (Proforma → carpeta → CI).
// ============================================================================
import { supabase } from '../supabase-client.js?v=25'
import { estaAnulado } from '../anulacion.js?v=25'
import { showToast, formatNumber } from '../helpers.js?v=25'

const _TOL = 0.005
const _esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const _r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100

/** Facturación por línea de una OC. → { oc, lineas, porLinea, compras } */
export async function facturacionOC(ocId) {
  const [{ data: oc }, { data: lineasRaw }, { data: cs }] = await Promise.all([
    supabase.from('orden_compra').select('*').eq('id', ocId).maybeSingle(),
    supabase.from('detalle_orden_compra').select('*').eq('orden_compra_id', ocId).order('id'),
    supabase.from('compras').select('id, referencia, serie, numero, fecha_emision, subtotal, total, estado, comprobante_anulado, estado_comprobante, tipo_comprobante').eq('orden_compra_id', ocId)
  ])
  const lineas = lineasRaw || []
  const compras = (cs || []).filter(c => !estaAnulado(c) && String(c.tipo_comprobante) !== '07')
  const porLinea = {}
  if (!compras.length || !lineas.length) return { oc, lineas, porLinea, compras }
  const { data: dets, error } = await supabase.from('detalle_compras').select('*').in('compra_id', compras.map(c => c.id))
  const ids = new Set(lineas.map(l => l.id))
  const sueltas = []
  for (const d of (dets || [])) {
    if (!error && d.detalle_oc_id && ids.has(d.detalle_oc_id)) porLinea[d.detalle_oc_id] = (porLinea[d.detalle_oc_id] || 0) + (parseFloat(d.cantidad) || 0)
    else sueltas.push(d)
  }
  // Compras de la OC sin enlace por línea (anteriores al SQL 199): se reparten por producto
  for (const d of sueltas) {
    let resto = parseFloat(d.cantidad) || 0
    const mismas = lineas.filter(l => l.item_id === d.item_id)
    for (const l of (mismas.length ? mismas : lineas)) {
      if (resto <= _TOL) break
      const saldo = (+l.cantidad) - (porLinea[l.id] || 0)
      const toma = l === (mismas.length ? mismas : lineas).at(-1) ? resto : Math.min(Math.max(0, saldo), resto)
      if (toma <= 0) continue
      porLinea[l.id] = (porLinea[l.id] || 0) + toma
      resto -= toma
    }
  }
  return { oc, lineas, porLinea, compras }
}

/** Estado de la OC nacional según lo facturado. */
export async function recalcularEstadoOC(ocId) {
  if (!ocId) return
  const { oc, lineas, porLinea, compras } = await facturacionOC(ocId)
  if (!oc || oc.es_importacion || ['anulado', 'cancelado', 'reversado'].includes(oc.status)) return
  const algo = lineas.some(l => (porLinea[l.id] || 0) > _TOL) || compras.length > 0
  const todo = lineas.length > 0 && lineas.every(l => (porLinea[l.id] || 0) >= (+l.cantidad) - _TOL)
  const status = todo ? 'confirmado' : algo ? 'parcial' : 'borrador'
  if (status !== oc.status) {
    const { error } = await supabase.from('orden_compra').update({ status, updated_at: new Date().toISOString() }).eq('id', ocId)
    if (error && status === 'parcial') showToast('Falta correr el SQL 199 (estado «parcial» de la OC)', 'warning', 8000)
  }
  return status
}
window.recalcularEstadoOC = recalcularEstadoOC

/** Línea de OC con otra cantidad (mismo precio, descuento e IGV). */
function _lineaOC(l, cant) {
  const old = parseFloat(l.cantidad) || 0
  const f = old > 0 ? cant / old : 0
  const sub = old > 0 ? (+l.subtotal) * f : cant * (+l.precio_unitario || 0)
  const igv = sub * (parseFloat(l.igv_porcentaje) || 0) / 100
  return { cantidad: +(+cant).toFixed(3), subtotal: _r2(sub), igv_monto: _r2(igv), total: _r2(sub + igv) }
}

async function _recalcularTotalesOC(ocId) {
  const { data: ls } = await supabase.from('detalle_orden_compra').select('cantidad, subtotal, igv_monto, total').eq('orden_compra_id', ocId)
  const t = (ls || []).reduce((a, l) => ({ c: a.c + (+l.cantidad || 0), s: a.s + (+l.subtotal || 0), i: a.i + (+l.igv_monto || 0), t: a.t + (+l.total || 0) }), { c: 0, s: 0, i: 0, t: 0 })
  await supabase.from('orden_compra').update({ cantidad_total: t.c, total_subtotal: _r2(t.s), total_igv: _r2(t.i), total_oc: _r2(t.t), updated_at: new Date().toISOString() }).eq('id', ocId)
}

/** Tras guardar la compra: si se facturó MÁS de lo pedido, la OC toma la cantidad real. */
export async function ajustarOCtrasCompra(ocId) {
  const { lineas, porLinea } = await facturacionOC(ocId)
  let cambios = 0
  for (const l of lineas) {
    const f = porLinea[l.id] || 0
    if (f > (+l.cantidad) + _TOL) { await supabase.from('detalle_orden_compra').update(_lineaOC(l, f)).eq('id', l.id); cambios++ }
  }
  if (cambios) await _recalcularTotalesOC(ocId)
  await recalcularEstadoOC(ocId)
  return cambios
}

// ── Modal «Facturar OC» ───────────────────────────────────────────────────────
let _oF = null
function _asegurarModal() {
  if (document.getElementById('modal-oc-facturar')) return
  const div = document.createElement('div')
  div.id = 'modal-oc-facturar'; div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="max-width:1080px;">
      <div class="modal-header"><h3 class="modal-title" id="ocFacTitulo">Facturar OC</h3>
        <button class="modal-close" onclick="window.closeModal('modal-oc-facturar')">✕</button></div>
      <div style="padding:14px 16px;">
        <div id="ocFacInfo" class="info-card" style="margin-bottom:12px;"></div>
        <div class="table-container"><table style="width:100%;">
          <thead><tr><th style="width:40px;"></th><th>Producto</th><th style="text-align:right;">Pedido</th><th style="text-align:right;">Facturado</th>
            <th style="text-align:right;">Pendiente</th><th style="width:140px;">A facturar</th><th style="width:100px;">Unid.</th>
            <th style="text-align:right;">P. unit.</th><th style="text-align:right;">Subtotal</th><th style="width:130px;"></th></tr></thead>
          <tbody id="ocFacBody"></tbody></table></div>
        <div id="ocFacResumen" style="display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-top:10px; font-size:.9rem;"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.closeModal('modal-oc-facturar')">Cancelar</button>
        <button class="btn btn-primary" id="ocFacOk" onclick="window._ocFacContinuar()">🧾 Continuar a la factura</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

window.facturarOC = async function (ocId) {
  try {
    const { oc, lineas, porLinea, compras } = await facturacionOC(ocId)
    if (!oc) { showToast('Orden no encontrada', 'warning'); return }
    if (oc.es_importacion) { showToast('Las OC de importación se confirman con «Confirmar Proforma»', 'warning'); return }
    if (oc.status === 'confirmado' && lineas.every(l => (porLinea[l.id] || 0) >= (+l.cantidad) - _TOL)) { showToast('Esta OC ya está facturada por completo', 'warning'); return }
    if (!lineas.length) { showToast('La OC no tiene productos', 'warning'); return }
    const { data: its } = await supabase.from('items').select('id, nombre, sku').in('id', [...new Set(lineas.map(l => l.item_id))])
    const itMap = Object.fromEntries((its || []).map(i => [i.id, i]))
    _oF = {
      oc,
      filas: lineas.map(l => {
        const fact = porLinea[l.id] || 0, pend = Math.max(0, (+l.cantidad) - fact)
        return { l, it: itMap[l.item_id], fact, pend, sel: pend > _TOL, aFact: +pend.toFixed(3), unid: null, retirar: false }
      })
    }
    _asegurarModal()
    let prov = ''
    try { const { data } = await supabase.from('contacts').select('nombre').eq('id', oc.contact_id).maybeSingle(); prov = data?.nombre || '' } catch (_) {}
    const num = oc.numero || `OC-${oc.id}`
    document.getElementById('ocFacTitulo').textContent = `Facturar ${num}`
    document.getElementById('ocFacInfo').innerHTML = `
      <div style="font-size:.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">Orden de compra</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(num)} · ${_esc(prov)}</div>
      <div style="font-size:.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(oc.currency || 'PEN')} ${formatNumber(oc.total_oc)} · ${compras.length ? `Ya facturado en: ${_esc(compras.map(c => c.referencia || `${c.serie}-${c.numero}`).join(', '))}` : 'Aún sin facturas'}</div>`
    _pintar()
    window.openModal('modal-oc-facturar')
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
}

function _pintar() {
  const tb = document.getElementById('ocFacBody'); if (!tb || !_oF) return
  const mon = _oF.oc.currency === 'USD' ? '$' : 'S/'
  tb.innerHTML = _oF.filas.map((f, i) => {
    const l = f.l, completa = f.pend <= _TOL
    const sub = f.sel && !f.retirar ? _lineaOC(l, f.aFact || 0).subtotal : 0
    const exceso = f.sel && !f.retirar && f.aFact > f.pend + _TOL
    const estilo = f.retirar ? 'opacity:.5; text-decoration:line-through;' : (completa ? 'opacity:.6;' : '')
    const nom = f.it ? `${f.it.sku ? '(' + f.it.sku + ') ' : ''}${f.it.nombre}` : (l.descripcion || `Item #${l.item_id}`)
    return `<tr style="border-top:1px solid var(--border-color); ${estilo}">
      <td style="text-align:center;"><input type="checkbox" ${f.sel && !f.retirar ? 'checked' : ''} ${completa || f.retirar ? 'disabled' : ''} onchange="window._ocFacSel(${i}, this.checked)" style="width:18px; height:18px; accent-color:var(--color-info);"></td>
      <td>${_esc(nom)}</td>
      <td style="text-align:right;">${formatNumber(l.cantidad)} ${_esc(l.unidad_medida || '')}</td>
      <td style="text-align:right; color:var(--color-success);">${f.fact ? formatNumber(f.fact) : '—'}</td>
      <td style="text-align:right; color:var(--color-warning); font-weight:600;">${completa ? '✓' : formatNumber(f.pend)}</td>
      <td><input type="number" step="0.001" min="0" value="${f.aFact}" ${!f.sel || f.retirar || completa ? 'disabled' : ''} oninput="window._ocFacCant(${i}, this.value)" style="width:100%; text-align:right;">
        ${exceso ? `<small style="color:var(--color-info); display:block; line-height:1.2;">La OC se ajustará a ${formatNumber(f.fact + f.aFact)} (cantidad real)</small>` : ''}</td>
      <td><input type="number" step="1" min="0" value="${f.unid ?? ''}" placeholder="—" ${!f.sel || f.retirar || completa ? 'disabled' : ''} oninput="window._ocFacUnid(${i}, this.value)" style="width:100%; text-align:right;"></td>
      <td style="text-align:right;">${(+l.precio_unitario || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</td>
      <td style="text-align:right; font-weight:600;">${sub ? formatNumber(sub) : '—'}</td>
      <td style="text-align:center;">${completa ? '' : `<button type="button" class="btn btn-small ${f.retirar ? 'btn-secondary' : 'btn-danger'}" onclick="window._ocFacRetirar(${i})"
          title="${f.fact > _TOL ? 'El proveedor no enviará el resto: la línea queda en lo ya facturado' : 'El proveedor ya no enviará este ítem: se quita de la OC'}">${f.retirar ? '↩ Deshacer' : (f.fact > _TOL ? '✕ Retirar saldo' : '✕ Retirar')}</button>`}</td></tr>`
  }).join('')
  const sel = _oF.filas.filter(f => f.sel && !f.retirar && f.aFact > 0)
  const base = sel.reduce((s, f) => s + _lineaOC(f.l, f.aFact).subtotal, 0)
  const total = sel.reduce((s, f) => s + _lineaOC(f.l, f.aFact).total, 0)
  const cambios = _oF.filas.filter(f => f.retirar || (f.sel && f.aFact > f.pend + _TOL)).length
  document.getElementById('ocFacResumen').innerHTML = `
    <span style="color:var(--text-secondary);">${sel.length} línea(s) a facturar${cambios ? ` · <strong style="color:var(--color-info);">${cambios} cambio(s) se guardarán en la OC</strong>` : ''}</span>
    <span>Base ${mon} <strong>${formatNumber(base)}</strong> · Total ${mon} <strong style="color:var(--color-success);">${formatNumber(total)}</strong></span>`
  const ok = document.getElementById('ocFacOk')
  if (ok) ok.textContent = sel.length ? '🧾 Continuar a la factura' : (_oF.filas.some(f => f.retirar) ? '💾 Guardar cambios de la OC' : '🧾 Continuar a la factura')
}
window._ocFacSel = (i, v) => { _oF.filas[i].sel = v; _pintar() }
window._ocFacUnid = (i, v) => { _oF.filas[i].unid = v === '' ? null : (parseFloat(v) || 0) }
window._ocFacCant = (i, v) => { _oF.filas[i].aFact = Math.max(0, parseFloat(v) || 0); clearTimeout(window._tOcFac); window._tOcFac = setTimeout(_pintar, 400) }
window._ocFacRetirar = (i) => { const f = _oF.filas[i]; f.retirar = !f.retirar; if (f.retirar) f.sel = false; else f.sel = f.pend > _TOL; _pintar() }

window._ocFacContinuar = async function () {
  if (!_oF) return
  const btn = document.getElementById('ocFacOk')
  try {
    btn.disabled = true
    const ocId = _oF.oc.id
    // 1) Retirar saldo: la línea queda en lo facturado (o se quita si no tiene nada)
    const ret = _oF.filas.filter(f => f.retirar)
    for (const f of ret) {
      if (f.fact > _TOL) await supabase.from('detalle_orden_compra').update(_lineaOC(f.l, f.fact)).eq('id', f.l.id)
      else await supabase.from('detalle_orden_compra').delete().eq('id', f.l.id)
    }
    if (ret.length) { await _recalcularTotalesOC(ocId); await recalcularEstadoOC(ocId) }
    const sel = _oF.filas.filter(f => f.sel && !f.retirar && f.aFact > 0)
    window.closeModal('modal-oc-facturar')
    if (!sel.length) {
      showToast(ret.length ? 'OC actualizada: saldo retirado' : 'No elegiste líneas para facturar', ret.length ? 'success' : 'info')
      try { (await import('./ordenes-compra.js?v=25')).renderOrdenes?.() } catch (_) {}
      return
    }
    // 2) Nueva compra prellenada solo con lo elegido (enlazada línea a línea a la OC)
    await window.abrirNuevaCompraDesdeOC(ocId, sel.map(f => ({ detalle_oc_id: f.l.id, cantidad: f.aFact, unidades: f.unid, linea: { ...f.l, ..._lineaOC(f.l, f.aFact) } })))
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
  finally { if (btn) btn.disabled = false }
}

/** Para la tabla de OC: { ocId: { avance %, facturas:[N°] } } de las OC nacionales de la página. */
export async function resumenFacturacionOCs(ocs) {
  const nac = (ocs || []).filter(o => !o.es_importacion)
  const out = {}
  if (!nac.length) return out
  const { data: cs } = await supabase.from('compras').select('id, orden_compra_id, referencia, serie, numero, subtotal, estado, comprobante_anulado, estado_comprobante, tipo_comprobante').in('orden_compra_id', nac.map(o => o.id))
  for (const o of nac) {
    const vig = (cs || []).filter(c => c.orden_compra_id === o.id && !estaAnulado(c) && String(c.tipo_comprobante) !== '07')
    const fact = vig.reduce((s, c) => s + (parseFloat(c.subtotal) || 0), 0)
    out[o.id] = { facturas: vig.map(c => ({ id: c.id, num: c.referencia || `${c.serie || ''}-${c.numero || ''}` })), avance: (+o.total_subtotal) > 0 ? Math.min(100, fact / (+o.total_subtotal) * 100) : 0 }
  }
  return out
}
