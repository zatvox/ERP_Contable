// ============================================================================
// importaciones/consolidado.js — Consolidado de contenedores en camino (1 fila por B/L)
// Formato del Excel de Luis: ARTICULO · BL · CNT · CANTIDAD · BALANCE · LOCAL · FECHA · CIF · IMPUESTOS · FECHA · ALMACEN · ETA
//   BALANCE  = valor del CI − su parte del anticipo − saldo ya pagado (lo que falta pagar al proveedor, US$)
//   LOCAL    = anticipo pendiente del agente de aduanas (proforma − abonos), US$
//   FECHA 1  = fecha estimada de pago de balance + local ≈ ETA − 10 días
//   CIF      = valor del CI (US$)
//   IMPUESTOS= S/ estimados con el T.C. de arriba y un % efectivo configurable (≈30 %) hasta que exista la DAM; con DAM = lo liquidado
//   FECHA 2  = pago estimado de impuestos ≈ ETA − 5 días (rojo)
//   ALMACEN  = ingreso estimado ≈ ETA + 7 días
//   ETA      = del B/L (se actualiza al aplicar el rastreo)
// Solo lee: no modifica nada.
// ============================================================================
import { query } from '../supabase-client.js'
import { formatNumber, fechaDMY } from '../helpers.js'
import { getTipoCambioDia } from '../sunat-api.js'
import { anticipoDeCI } from './ci-multi.js'
import { calcularCronograma } from './hoja-costeo.js'

const num = v => parseFloat(v) || 0
const n2 = v => formatNumber(num(v), 2)
const n0 = v => formatNumber(num(v), 0)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const LS = (k, d) => { try { return localStorage.getItem(k) ?? d } catch { return d } }
const LSset = (k, v) => { try { localStorage.setItem(k, v) } catch { /* sin storage */ } }

const _suma = (iso, dias) => { if (!iso) return null; const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + dias); return d.toISOString().slice(0, 10) }
const _hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const _dm = iso => iso ? fechaDMY(iso).slice(0, 5) : ''

let _verTodas = false

/** Producto: lo toma de la etiqueta del selector («Carpeta N - CI xxx - PRODUCTO - DAM yyy»), que ya sabe armarlo. */
function _articulo(car, ci) {
  const t = document.querySelector(`#costeoSelector option[value="${car.id}"]`)?.textContent || ''
  const m = t.replace(/^Carpeta\s+\S+\s+-\s+(?:CI|PI)\s+\S+\s*-?\s*/, '').replace(/\s+-\s+DAM\s.*$/, '').replace(/\s+·\s+[A-ZÁÉÍÓÚ]+$/, '').trim()
  return m || ci.product || car.descripcion || '—'
}

async function _tc() {
  const manual = num(LS('zv_cons_tc', ''))
  if (manual > 0) return { tc: manual, origen: 'manual' }
  try { const r = await getTipoCambioDia(null, { permitirApi: false }); if (r?.venta > 0) return { tc: r.venta, origen: 'SUNAT ' + _dm(r.fecha) } } catch { /* sigue */ }
  try {   // último guardado
    const { supabase } = await import('../supabase-client.js')
    const { data } = await supabase.from('tipos_cambio').select('*').order('fecha', { ascending: false }).limit(1)
    if (data?.[0]) return { tc: parseFloat(data[0].venta), origen: 'SUNAT ' + _dm(data[0].fecha) }
  } catch { /* sin tipos_cambio */ }
  return { tc: 0, origen: 'sin T.C.' }
}

async function _datos() {
  const [carpetas, cis, bls, conts, pagos, apps, liqs, abonos, dams, guias, ocs] = await Promise.all([
    query('carpetas_importacion', {}), query('comercial_invoices', {}), query('bill_of_ladings', {}), query('bl_contenedores', {}),
    query('importacion_pagos', {}), query('importacion_pago_aplicaciones', {}), query('importacion_liquidaciones_agente', {}),
    query('importacion_liquidacion_abonos', {}), query('dams', {}), query('guias_ingreso_compra', {}), query('orden_compra', {})
  ])
  return { carpetas: carpetas || [], cis: cis || [], bls: bls || [], conts: conts || [], pagos: pagos || [], apps: apps || [], liqs: liqs || [], abonos: abonos || [], dams: dams || [], guias: guias || [], ocs: ocs || [] }
}

/** Filas: una por B/L; carpeta con CI pero sin B/L = fila vacía con alerta suave. */
function _filas(D, tcVal, pctImp) {
  const filas = []
  for (const car of D.carpetas.slice().sort((a, b) => b.id - a.id)) {
    const cisC = D.cis.filter(c => c.carpeta_importacion_id === car.id).sort((a, b) => a.id - b.id)
    if (!cisC.length) continue
    const pi = D.ocs.find(o => o.id === car.orden_compra_id) || D.ocs.find(o => o.carpeta_importacion_id === car.id) || null
    const guiasC = D.guias.filter(g => g.carpeta_importacion_id === car.id && g.estado !== 'anulada')
    const almacenado = guiasC.length > 0 || car.estado === 'cerrada'
    const pagosC = D.pagos.filter(p => p.carpeta_importacion_id === car.id)
    const appsC = D.apps.filter(a => a.carpeta_importacion_id === car.id)
    const liq = D.liqs.find(l => l.carpeta_importacion_id === car.id)
    // LOCAL: proforma del agente − abonos de la etapa «proforma» (US$; los S/ se convierten con el T.C. de la proforma o el de arriba)
    let local = 0, localInfo = ''
    if (liq?.proforma_items) {
      const tcP = num(liq.proforma_tc) || tcVal
      const it = liq.proforma_items
      const gl = (it.gl || []).reduce((t, l) => t + num(l.monto), 0), tr = (it.tr || []).reduce((t, l) => t + num(l.monto), 0)
      const totUSD = gl + (tcP > 0 ? tr / tcP : 0)
      const ab = D.abonos.filter(a => a.liquidacion_agente_id === liq.id && a.concepto === 'proforma')
        .reduce((t, a) => t + (a.moneda === 'PEN' ? (num(a.tipo_cambio) || tcP || tcVal ? num(a.monto) / (num(a.tipo_cambio) || tcP || tcVal) : 0) : num(a.monto)), 0)
      local = Math.max(0, totUSD - ab)
      localInfo = `Proforma ${n2(totUSD)} − abonos ${n2(ab)}`
    }
    const damC = D.dams.find(d => d.carpeta_importacion_id === car.id || cisC.some(c => c.id === d.importacion_id)) || null
    for (const ci of cisC) {
      const blsCI = D.bls.filter(b => b.importacion_id === ci.id)
      const d = { pi: pi || {}, ci, cis: cisC, bls: blsCI, pagos: pagosC, apps: appsC, ocs: [] }
      let cr = null; try { if (pi) cr = calcularCronograma(d) } catch { cr = null }
      const cif = num(ci.valor_total_final_ci)
      // balance = lo que falta del CI (total − anticipo asignado − saldo pagado)
      const balanceCI = cr ? Math.max(0, cr.salEsp - cr.salPag) : cif
      const kgCI = num(ci.cantidad_total_neto)
      const n = Math.max(1, blsCI.length)
      const peso = b => num(D.conts.filter(c => c.bl_id === b.id).reduce((t, c) => t + num(c.peso_bruto), 0)) || num(b.peso_bruto) || 1
      const sumPeso = blsCI.reduce((t, b) => t + peso(b), 0)
      const part = b => blsCI.length <= 1 ? 1 : (sumPeso > 0 ? peso(b) / sumPeso : 1 / n)
      const lista = blsCI.length ? blsCI : [null]
      lista.forEach((b, idx) => {
        const k = b ? part(b) : 1
        const eta = b?.fecha_eta || b?.fecha_llegada || null
        const cnts = b ? D.conts.filter(c => c.bl_id === b.id).length || (b.contenedor_number ? 1 : 0) : 0
        const impReal = damC && num(damC.total_liquidacion_sol) > 0 ? num(damC.total_liquidacion_sol) * (blsCI.length > 1 ? k : 1) : null
        const impEst = tcVal > 0 ? cif * k * tcVal * pctImp / 100 : 0
        filas.push({
          carpeta: car, ci, bl: b, articulo: _articulo(car, ci), kg: kgCI * k, cnts,
          balance: balanceCI * k, local: idx === 0 ? local : 0, localInfo,
          fPago: eta ? _suma(eta, -10) : null, cif: cif * k, imp: impReal ?? impEst, impReal: impReal != null,
          fImp: eta ? _suma(eta, -5) : null, fAlm: eta ? _suma(eta, 7) : null, eta, almacenado,
          sinBL: !b, sinETA: !!b && !eta
        })
      })
    }
  }
  return filas
}

export async function renderConsolidado() {
  const cont = document.getElementById('contenido-consolidado'); if (!cont) return
  cont.innerHTML = '<div style="padding:20px; text-align:center; color:var(--text-secondary);">Cargando consolidado…</div>'
  try {
    const [D, T] = await Promise.all([_datos(), _tc()])
    const pct = num(LS('zv_cons_pct', '30')) || 30
    let filas = _filas(D, T.tc, pct)
    const total = filas.length
    if (!_verTodas) filas = filas.filter(f => !f.almacenado)
    const hoy = _hoy()
    const S = filas.reduce((a, f) => ({ kg: a.kg + f.kg, cnt: a.cnt + f.cnts, bal: a.bal + f.balance, loc: a.loc + f.local, cif: a.cif + f.cif, imp: a.imp + f.imp }), { kg: 0, cnt: 0, bal: 0, loc: 0, cif: 0, imp: 0 })
    const TH = 'padding:7px 10px; background:var(--bg-tertiary,#2a3447); color:var(--text-primary); font-size:.74rem; text-transform:uppercase; letter-spacing:.02em; text-align:right; white-space:nowrap;'
    const TD = 'padding:6px 10px; border-bottom:1px solid var(--border-color); text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap;'
    const TDL = TD.replace('text-align:right;', 'text-align:left;')
    const rojo = 'color:#ef4444;'
    const fila = f => {
      const vencida = d => d && d < hoy && !f.almacenado ? rojo : ''
      const alerta = f.sinBL ? 'Falta registrar el B/L' : f.sinETA ? 'B/L sin ETA — actualiza con el rastreo' : ''
      return `<tr title="Carpeta ${esc(f.carpeta.numero_carpeta || f.carpeta.id)}${f.localInfo ? ' · LOCAL: ' + esc(f.localInfo) : ''}${f.impReal ? '' : ' · impuestos estimados al ' + pct + '%'}">
        <td style="${TDL}">${esc(f.articulo)}<div style="font-size:.7rem; color:var(--text-secondary);">Carpeta ${esc(f.carpeta.numero_carpeta || f.carpeta.id)} · ${esc(f.ci.invoice_number || '')}</div></td>
        <td style="${TDL}">${f.bl ? `<a href="#" onclick="event.preventDefault(); window.consIrCarpeta(${f.carpeta.id})">${esc(f.bl.nro_bill_lading)}</a>` : `<span style="color:var(--text-secondary);">—</span>`}${alerta ? `<div style="font-size:.7rem; color:#f59e0b;">⚠ ${alerta}</div>` : ''}</td>
        <td style="${TD}">${f.cnts || '—'}</td>
        <td style="${TD}">${n0(f.kg)}</td>
        <td style="${TD}">${f.balance > 0.01 ? n2(f.balance) : '—'}</td>
        <td style="${TD}">${f.local > 0.01 ? n2(f.local) : '—'}</td>
        <td style="${TD}${vencida(f.fPago)}">${f.fPago ? _dm(f.fPago) : '—'}</td>
        <td style="${TD}">${n2(f.cif)}</td>
        <td style="${TD}" title="${f.impReal ? 'Liquidado en la DAM' : 'Estimado'}">${f.impReal ? '' : '≈ '}${n0(f.imp)}</td>
        <td style="${TD}${rojo}">${f.fImp ? _dm(f.fImp) : '—'}</td>
        <td style="${TD}">${f.fAlm ? _dm(f.fAlm) : '—'}</td>
        <td style="${TD}font-weight:600;">${f.eta ? fechaDMY(f.eta) : '—'}</td>
      </tr>`
    }
    const pie = `<tr style="font-weight:700; background:var(--bg-secondary,#1f2937);">
      <td style="${TDL}" colspan="2">Total · ${filas.length} B/L</td><td style="${TD}">${S.cnt}</td><td style="${TD}">${n0(S.kg)}</td>
      <td style="${TD}">${n2(S.bal)}</td><td style="${TD}">${n2(S.loc)}</td><td style="${TD}">${n2(S.bal + S.loc)}</td>
      <td style="${TD}">${n2(S.cif)}</td><td style="${TD}">${n0(S.imp)}</td><td style="${TD}" colspan="3"></td></tr>`
    cont.innerHTML = `
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-bottom:10px;">
        <span style="font-size:.85rem;">T.C. <b>${T.tc ? formatNumber(T.tc, 3) : '—'}</b> <small style="color:var(--text-secondary);">(${esc(T.origen)})</small>
          <button type="button" class="btn btn-secondary btn-small" onclick="window.consCambiarTC()">✎</button></span>
        <span style="font-size:.85rem;">Impuestos efectivos <b>${pct}%</b> del CIF
          <button type="button" class="btn btn-secondary btn-small" onclick="window.consCambiarPct()">✎</button></span>
        <label style="margin-left:auto; display:flex; align-items:center; gap:6px; font-size:.85rem; cursor:pointer;"><input type="checkbox" ${_verTodas ? 'checked' : ''} onchange="window.consVerTodas(this.checked)"> Ver todas (${total})</label>
        <button type="button" class="btn btn-primary btn-small" onclick="window.renderConsolidado()">↻ Actualizar</button>
      </div>
      ${filas.length ? `<div style="overflow-x:auto;"><table style="width:100%; border-collapse:collapse;">
        <thead><tr><th style="${TH}text-align:left;">Artículo</th><th style="${TH}text-align:left;">BL</th><th style="${TH}">Cnt</th><th style="${TH}">Cantidad kg</th>
          <th style="${TH}">Balance US$</th><th style="${TH}">Local US$</th><th style="${TH}">Fecha pago</th><th style="${TH}">CIF US$</th>
          <th style="${TH}">Impuestos S/</th><th style="${TH}${rojo}">Fecha imp.</th><th style="${TH}">Almacén</th><th style="${TH}">ETA</th></tr></thead>
        <tbody>${filas.map(fila).join('')}</tbody><tfoot>${pie}</tfoot></table></div>
        <div style="margin-top:8px; font-size:.75rem; color:var(--text-secondary);">Fecha pago ≈ ETA − 10 d · Fecha imp. ≈ ETA − 5 d · Almacén ≈ ETA + 7 d. «≈» = impuestos estimados (aún sin DAM). Pasa el mouse sobre una fila para ver el detalle.</div>`
        : '<div style="padding:20px; text-align:center; color:var(--text-secondary); border:1px dashed var(--border-color); border-radius:8px;">No hay contenedores pendientes de ingresar al almacén.</div>'}`
  } catch (e) {
    cont.innerHTML = `<div style="padding:16px; color:#ef4444;">No se pudo armar el consolidado: ${esc(e.message || e)}</div>`
  }
}
window.renderConsolidado = renderConsolidado
window.consVerTodas = v => { _verTodas = !!v; renderConsolidado() }
window.consCambiarPct = () => { const v = prompt('% efectivo de impuestos sobre el CIF (mientras no exista la DAM):', LS('zv_cons_pct', '30')); if (v != null && num(v) > 0) { LSset('zv_cons_pct', String(num(v))); renderConsolidado() } }
window.consCambiarTC = () => { const v = prompt('T.C. a usar (vacío = el de SUNAT):', LS('zv_cons_tc', '')); if (v != null) { LSset('zv_cons_tc', v.trim() === '' ? '' : String(num(v))); renderConsolidado() } }
window.consIrCarpeta = id => {
  const s = document.getElementById('costeoSelector'); if (!s) return
  document.querySelector('#costeoTabs .tab-btn[data-tab="cabecera"]')?.click()
  s.value = String(id); s.dispatchEvent(new Event('change', { bubbles: true }))
}
export default { renderConsolidado }
