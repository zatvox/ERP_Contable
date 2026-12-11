// ============================================================================
// ventas/despacho-nc.js — Despacho vs Notas de Crédito (2026-11-28)
// ----------------------------------------------------------------------------
// Regla: lo que hay que despachar de una factura = lo vendido − lo que sus NC
// ya "sacaron" del despacho.
//   · NC TOTAL (motivos 01 Anulación, 02 Error de RUC, 06 Devolución total):
//     nada queda por despachar.
//   · NC parcial con devolución por ítem (nota_credito_venta_detalle): baja la
//     cantidad de ese ítem. Si esa mercadería ya había salido con guía, la guía
//     sigue contando como despachada: no queda saldo de más.
//   · Descuentos y rebajas (04, 05, 08, 09, 10): no tocan el despacho.
// ventas.nc_despacho_decision (SQL 186) guarda qué se eligió con NC total sin guía:
//   'no_despachado'  → no salió mercadería: no requiere guía (también si es null)
//   'guia_revertida' → sí salió y volvió: la guía real queda registrada y revertida
//                      (solo como documento, sin mover stock: salió y volvió, efecto 0)
//   'pendiente'      → se ignora la NC para el despacho: sigue pendiente de guía
// Estado nuevo de ventas.estado_despacho: 'anulada_nc' (sin saldo por despachar).
// ============================================================================
import { supabase } from '../supabase-client.js?v=25'
import { estaAnulado } from '../anulacion.js?v=25'
import { showToast } from '../helpers.js?v=25'

export const MOTIVOS_NC_TOTAL = ['01', '02', '06']
export const LBL_ANULADA_NC = 'Sin despacho (NC)'

/** NC activas que referencian a la venta. */
export async function notasCreditoDeVenta(ventaId) {
  const { data } = await supabase.from('ventas').select('*').eq('venta_referencia_id', ventaId).eq('tipo_comprobante', '07')
  return (data || []).filter(n => !estaAnulado(n))
}

/**
 * Cantidad que YA NO hay que despachar, por detalle_venta_id.
 * @returns {{ total:boolean, decision:string|null, notas:Array, porDetalle:Object }}
 */
export async function reduccionDespachoPorNC(ventaId, detalles) {
  const notas = await notasCreditoDeVenta(ventaId)
  const vacio = { total: false, decision: null, notas, porDetalle: {}, reingresado: 0 }
  if (!notas.length) return vacio
  let decision = null
  try {
    const { data, error } = await supabase.from('ventas').select('nc_despacho_decision').eq('id', ventaId).maybeSingle()
    if (!error) decision = data?.nc_despacho_decision || null
  } catch (_) { /* SQL 186 sin correr: se asume null */ }
  if (decision === 'pendiente') return { ...vacio, decision }

  const total = notas.some(n => MOTIVOS_NC_TOTAL.includes(String(n.motivo_nota_codigo || '').padStart(2, '0')))
  const porDetalle = {}
  // Devoluciones por ítem registradas en las NC (y cuánto de eso REINGRESÓ al stock)
  const { data: dev } = await supabase.from('nota_credito_venta_detalle').select('item_id, cantidad, reingresa_stock').in('nota_venta_id', notas.map(n => n.id))
  const reingresado = (dev || []).reduce((s, r) => s + (r.reingresa_stock ? (parseFloat(r.cantidad) || 0) : 0), 0)
  if (total) {
    (detalles || []).forEach(d => { porDetalle[d.id] = parseFloat(d.cantidad) || 0 })
    return { total, decision, notas, porDetalle, reingresado }
  }
  const porItem = {}
  ;(dev || []).forEach(r => { porItem[r.item_id] = (porItem[r.item_id] || 0) + (parseFloat(r.cantidad) || 0) })
  for (const d of (detalles || [])) {
    const resto = porItem[d.item_id] || 0
    if (resto <= 0) continue
    const q = Math.min(resto, parseFloat(d.cantidad) || 0)
    porDetalle[d.id] = q
    porItem[d.item_id] = resto - q
  }
  return { total, decision, notas, porDetalle, reingresado }
}

// ── Modal: NC total a una factura SIN guía vigente ───────────────────────────
function _asegurarModal() {
  if (document.getElementById('modal-nc-despacho')) return
  const div = document.createElement('div')
  div.id = 'modal-nc-despacho'; div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="max-width:560px;">
      <div class="modal-header"><h3 class="modal-title" id="ncdTitulo">¿Qué pasó con la mercadería?</h3>
        <button class="modal-close" onclick="window.closeModal('modal-nc-despacho')">✕</button></div>
      <div style="padding:16px; display:flex; flex-direction:column; gap:10px;">
        <p id="ncdIntro" style="margin:0; color:var(--text-secondary); font-size:.88rem;"></p>
        <label class="ncd-op"><input type="radio" name="ncdOp" value="no_despachado" checked>
          <span><b>No salió mercadería</b><small>La factura sale de pendientes: no requiere guía.</small></span></label>
        <label class="ncd-op"><input type="radio" name="ncdOp" value="guia_revertida">
          <span><b>Sí salió con guía y volvió</b><small>Registra la guía real (ej. T001-00000511) como <i>revertida</i>: queda como documento, sin mover stock (salió y volvió = efecto 0). No necesitas tener stock.</small></span></label>
        <div id="ncdGuiaDatos" style="display:none; gap:8px; padding-left:28px;">
          <input type="text" id="ncdGuiaNum" placeholder="N° de guía (T001-00000511)" maxlength="20" style="flex:1.4">
          <input type="date" id="ncdGuiaFecha" style="flex:1">
        </div>
        <label class="ncd-op"><input type="radio" name="ncdOp" value="pendiente">
          <span><b>Dejarla pendiente</b><small>La mercadería igual saldrá: podrás emitir la guía luego (y la devolución irá por otra NC/guía).</small></span></label>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.closeModal('modal-nc-despacho')">Decidir después</button>
        <button class="btn btn-primary" id="ncdGuardar" onclick="window._ncdGuardar()">Guardar</button>
      </div>
    </div>`
  document.body.appendChild(div)
  const st = document.createElement('style')
  st.textContent = `.ncd-op,.ncd-op *{text-transform:none!important;letter-spacing:normal!important;font-weight:inherit}.ncd-op b{font-weight:700;color:var(--text-primary);font-size:.92rem}
    .ncd-op input[type=radio]{width:auto!important;height:auto;flex:none;margin:3px 0 0;box-shadow:none}
    .ncd-op{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;cursor:pointer}
    .ncd-op:has(input:checked){border-color:var(--color-primary);background:color-mix(in srgb,var(--color-primary) 10%,transparent)}
    .ncd-op span{display:flex;flex-direction:column;gap:2px}.ncd-op small{color:var(--text-secondary);font-size:.78rem}`
  document.head.appendChild(st)
  div.addEventListener('change', () => {
    const v = div.querySelector('input[name="ncdOp"]:checked')?.value
    document.getElementById('ncdGuiaDatos').style.display = v === 'guia_revertida' ? 'flex' : 'none'
  })
}

let _ctx = null   // { venta, nota, alTerminar }

/** ¿La venta tiene alguna guía vigente? */
async function _tieneGuiaVigente(ventaId) {
  const { data } = await supabase.from('guias_despacho_venta').select('id, estado').eq('venta_id', ventaId)
  return (data || []).some(g => g.estado !== 'anulada' && g.estado !== 'revertida')
}

/**
 * Abre el modal si la venta tiene NC TOTAL y NO tiene guía vigente.
 * Lo llama notas.js al emitir la NC y el ⋮ de la tabla de Ventas.
 */
export async function preguntarDespachoNC(ventaId, { forzar = false, alTerminar = null } = {}) {
  const { data: venta } = await supabase.from('ventas').select('*').eq('id', ventaId).maybeSingle()
  if (!venta) return false
  const notas = await notasCreditoDeVenta(ventaId)
  const nota = notas.find(n => MOTIVOS_NC_TOTAL.includes(String(n.motivo_nota_codigo || '').padStart(2, '0')))
  if (!nota && !forzar) return false
  if (await _tieneGuiaVigente(ventaId)) return false
  _asegurarModal()
  _ctx = { venta, nota, alTerminar }
  const num = venta.numero || `${venta.serie}-${venta.correlativo}`
  // Sin decisión previa: si la NC salió ≤ 2 días después de la factura, lo normal es que la mercadería
  // no llegara a salir → «No salió». Si pasó más tiempo, probablemente hubo guía → «Sí salió y volvió».
  const dias = nota?.fecha_emision && venta.fecha_emision ? Math.round((new Date(nota.fecha_emision) - new Date(venta.fecha_emision)) / 864e5) : 0
  document.getElementById('ncdTitulo').textContent = `${num} · ¿Qué pasó con la mercadería?`
  document.getElementById('ncdIntro').innerHTML = `La factura tiene la NC <b>${nota?.numero || ''}</b> que la anula completa y <b>no tiene guía registrada</b> en el ERP.`
    + (dias > 2 ? ` La NC salió <b>${dias} días</b> después de la factura: lo más probable es que sí hubo guía.` : ` La NC salió ${dias ? dias + ' día(s)' : 'el mismo día'} que la factura: lo más probable es que no salió mercadería.`)
  const dec = venta.nc_despacho_decision || (dias > 2 ? 'guia_revertida' : 'no_despachado')
  document.querySelectorAll('#modal-nc-despacho input[name="ncdOp"]').forEach(r => { r.checked = r.value === dec })
  document.getElementById('ncdGuiaDatos').style.display = dec === 'guia_revertida' ? 'flex' : 'none'
  document.getElementById('ncdGuiaNum').value = ''
  document.getElementById('ncdGuiaFecha').value = nota?.fecha_emision || venta.fecha_emision || ''
  window.openModal('modal-nc-despacho')
  return true
}

window._ncdGuardar = async function () {
  if (!_ctx) return
  const { venta, nota } = _ctx
  const op = document.querySelector('#modal-nc-despacho input[name="ncdOp"]:checked')?.value || 'no_despachado'
  const btn = document.getElementById('ncdGuardar')
  try {
    btn.disabled = true
    if (op === 'guia_revertida') {
      const numero = (document.getElementById('ncdGuiaNum').value || '').trim().toUpperCase()
      const fecha = document.getElementById('ncdGuiaFecha').value || venta.fecha_emision
      if (!/^[A-Z0-9]{2,4}-\d{1,8}$/.test(numero)) { showToast('Escribe el N° de guía con serie, ej. T001-00000511', 'warning'); return }
      const [ser, cor] = numero.split('-'), numGuia = `${ser}-${cor.padStart(8, '0')}`
      const { data: dup } = await supabase.from('guias_despacho_venta').select('id').eq('numero_guia', numGuia)
      if (dup?.length) { showToast(`La guía ${numGuia} ya está registrada`, 'warning'); return }
      const { data: g, error } = await supabase.from('guias_despacho_venta').insert({
        venta_id: venta.id, numero_guia: numGuia, fecha_guia: fecha, estado: 'revertida', empresa_id: venta.empresa_id,
        fecha_anulacion: nota?.fecha_emision || fecha,
        motivo_anulacion: `Registrada y revertida por NC ${nota?.numero || ''} (salió y volvió: no mueve stock)`,
        observaciones: 'Guía emitida fuera del ERP y revertida por Nota de Crédito total'
      }).select('id').single()
      if (error) throw error
      // Líneas solo como referencia (qué decía la guía): sin kardex ni stock
      const { data: det } = await supabase.from('detalle_ventas').select('id, item_id, cantidad, cantidad_unidades, lote_id').eq('venta_id', venta.id)
      if (det?.length) {
        const { error: e2 } = await supabase.from('detalle_guias_despacho_venta').insert(det.map(d => ({
          guia_id: g.id, detalle_venta_id: d.id, item_id: d.item_id, cantidad: d.cantidad,
          cantidad_unidades: d.cantidad_unidades ?? null, lote_id: d.lote_id ?? null
        })))
        if (e2) console.warn('Líneas de la guía revertida:', e2.message)
      }
    }
    const { error: eDec } = await supabase.from('ventas').update({ nc_despacho_decision: op }).eq('id', venta.id)
    if (eDec) showToast('Falta correr el SQL 186 (nc_despacho_decision): se aplicó la regla por defecto', 'warning', 8000)
    const { _recalcularEstadoDespachoVenta } = await import('./guias-despacho-lista.js?v=25')
    await _recalcularEstadoDespachoVenta(venta.id)
    window.closeModal('modal-nc-despacho')
    showToast(op === 'pendiente' ? 'La factura sigue pendiente de guía' : op === 'guia_revertida' ? 'Guía registrada como revertida ✅' : 'Factura marcada: no requiere guía ✅', 'success')
    await _ctx.alTerminar?.()
  } catch (e) {
    showToast('Error: ' + e.message, 'danger')
  } finally { btn.disabled = false }
}

window.resolverDespachoNC = (ventaId) => preguntarDespachoNC(ventaId, {
  forzar: true,
  alTerminar: async () => { const m = await import('./ventas-lista.js?v=25'); await m.renderVentas?.(true) }
})
