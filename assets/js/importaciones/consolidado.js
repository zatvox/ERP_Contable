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
import { query } from '../supabase-client.js?v=23'
import { getItems } from '../supabase-data.js?v=23'
import { montarTabla, confirmarPequeno } from '../rrhh/tabla.js?v=23'
import { badgeEmpresa, textoEmpresa } from '../empresa.js?v=23'
import { colStyle } from '../col-menu.js?v=23'
import { formatNumber, fechaDMY } from '../helpers.js?v=23'
import { getTipoCambioDia } from '../sunat-api.js?v=23'
import { anticipoDeCI } from './ci-multi.js?v=23'
import { calcularCronograma } from './hoja-costeo.js?v=23'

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
let _filasCache = [], _tcCache = { tc: 0, origen: '' }, _pctCache = 30

/** Productos del CI como «(SKU) Nombre»; 1–2 se muestran completos, más de 2 → los 2 primeros y «…» (todos en el tooltip). */
function _productosCI(D, ci, car) {
  const por = new Map()
  for (const l of D.lineas.filter(x => x.comercial_invoice_id === ci.id)) {
    const id = l.product_id ?? l.item_id
    const it = D.items.find(i => i.id === id)
    const nom = it ? (it.sku ? `(${it.sku}) ${it.nombre}` : it.nombre) : (l.descripcion || '')
    if (nom && !por.has(nom)) por.set(nom, true)
  }
  const lista = [...por.keys()]
  return lista.length ? lista : [_articulo(car, ci)]
}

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
    const { supabase } = await import('../supabase-client.js?v=23')
    const { data } = await supabase.from('tipos_cambio').select('*').order('fecha', { ascending: false }).limit(1)
    if (data?.[0]) return { tc: parseFloat(data[0].venta), origen: 'SUNAT ' + _dm(data[0].fecha) }
  } catch { /* sin tipos_cambio */ }
  return { tc: 0, origen: 'sin T.C.' }
}

async function _datos() {
  const [carpetas, cis, bls, conts, pagos, apps, liqs, abonos, dams, guias, ocs, lineas, items] = await Promise.all([
    query('carpetas_importacion', {}), query('comercial_invoices', {}), query('bill_of_ladings', {}), query('bl_contenedores', {}),
    query('importacion_pagos', {}), query('importacion_pago_aplicaciones', {}), query('importacion_liquidaciones_agente', {}),
    query('importacion_liquidacion_abonos', {}), query('dams', {}), query('guias_ingreso_compra', {}), query('orden_compra', {}), query('detalle_comercial_invoice', {}), getItems().catch(() => [])
  ])
  return { carpetas: carpetas || [], cis: cis || [], bls: bls || [], conts: conts || [], pagos: pagos || [], apps: apps || [], liqs: liqs || [], abonos: abonos || [], dams: dams || [], guias: guias || [], ocs: ocs || [], lineas: lineas || [], items: items || [] }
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
          carpeta: car, ci, bl: b, productos: _productosCI(D, ci, car), kg: kgCI * k, cnts,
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

function _articuloHtml(f) {
  const p = f.productos, mas = p.length > 2
  const vis = p.slice(0, 2).map(x => `<div>${esc(x)}</div>`).join('') + (mas ? '<div title="' + esc(p.join('\n')) + '">…</div>' : '')
  return `<div style="min-width:300px;" title="${esc(p.join('\n'))}">${vis}</div><div style="font-size:.7rem; color:var(--text-secondary);">Carpeta ${esc(f.carpeta.numero_carpeta || f.carpeta.id)} · ${esc(f.ci.invoice_number || '')}</div>`
}

function _montar() {
  const hoy = _hoy(), pct = _pctCache
  const fd = iso => iso ? fechaDMY(iso) : '<span style="color:var(--text-secondary);">—</span>'
  const guion = '<span style="color:var(--text-secondary);">—</span>'
  const filas = _verTodas ? _filasCache : _filasCache.filter(f => !f.almacenado)
  const rojo = 'color:#ef4444;'
  const T = _tcCache
  const cols = [
    { key: 'Empresa', label: 'Empresa', val: f => textoEmpresa(f.carpeta.empresa_id), html: f => badgeEmpresa(f.carpeta.empresa_id) },
    { key: 'Artículo', label: 'Artículo', val: f => f.productos.join(' ') + ' ' + (f.carpeta.numero_carpeta || '') + ' ' + (f.ci.invoice_number || ''), html: _articuloHtml },
    { key: 'BL', label: 'BL', val: f => f.bl?.nro_bill_lading || '',
      html: f => (f.bl ? `<a href="#" onclick="event.preventDefault(); window.consIrCarpeta(${f.carpeta.id})">${esc(f.bl.nro_bill_lading)}</a>` : guion) + (f.sinBL ? '<div style="font-size:.7rem; color:#f59e0b;">⚠ Falta registrar el B/L</div>' : f.sinETA ? '<div style="font-size:.7rem; color:#f59e0b;">⚠ B/L sin ETA: actualiza el rastreo</div>' : '') },
    { key: 'Cnt', label: 'Cnt', der: true, val: f => f.cnts, html: f => f.cnts || guion },
    { key: 'Cantidad kg', label: 'Cantidad kg', der: true, val: f => f.kg, html: f => n0(f.kg) },
    { key: 'Balance US$', label: 'Balance US$', der: true, val: f => f.balance, html: f => f.balance > 0.01 ? n2(f.balance) : guion },
    { key: 'Local US$', label: 'Local US$', der: true, val: f => f.local, html: f => f.local > 0.01 ? `<span title="${esc(f.localInfo)}">${n2(f.local)}</span>` : guion },
    { key: 'Fecha pago', label: 'Fecha pago', der: true, val: f => f.fPago || '9999-12-31', html: f => f.fPago ? `<span style="${f.fPago < hoy && !f.almacenado ? rojo : ''}">${fd(f.fPago)}</span>` : guion },
    { key: 'CIF US$', label: 'CIF US$', der: true, val: f => f.cif, html: f => n2(f.cif) },
    { key: 'Impuestos S/', label: 'Impuestos S/', der: true, val: f => f.imp, html: f => `<span title="${f.impReal ? 'Liquidado en la DAM' : 'Estimado al ' + pct + '% del CIF'}">${f.impReal ? '' : '≈ '}${n0(f.imp)}</span>` },
    { key: 'Fecha imp.', label: 'Fecha imp.', der: true, val: f => f.fImp || '9999-12-31', html: f => f.fImp ? `<span style="${rojo}">${fd(f.fImp)}</span>` : guion },
    { key: 'Almacén', label: 'Almacén', der: true, val: f => f.fAlm || '9999-12-31', html: f => fd(f.fAlm) },
    { key: 'ETA', label: 'ETA', der: true, val: f => f.eta || '9999-12-31', html: f => f.eta ? `<b>${fd(f.eta)}</b>` : guion }
  ]
  const sub = `<div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; font-size:.85rem;">
      <span>T.C. <b>${T.tc ? formatNumber(T.tc, 3) : '—'}</b> <small style="color:var(--text-secondary);">(${esc(T.origen)})</small> <button type="button" class="btn btn-secondary btn-small" onclick="window.consCambiarTC()" title="Cambiar T.C.">✎</button></span>
      <span>Impuestos efectivos <b>${pct}%</b> del CIF <button type="button" class="btn btn-secondary btn-small" onclick="window.consCambiarPct()" title="Cambiar %">✎</button></span>
      <label style="display:flex; align-items:center; gap:6px; margin-left:auto; cursor:pointer;"><input type="checkbox" style="width:auto; margin:0;" ${_verTodas ? 'checked' : ''} onchange="window.consVerTodas(this.checked)"> Ver todas (${_filasCache.length})</label></div>`
  const pie = fs => {
    const S = fs.reduce((a, f) => ({ kg: a.kg + f.kg, cnt: a.cnt + f.cnts, bal: a.bal + f.balance, loc: a.loc + f.local, cif: a.cif + f.cif, imp: a.imp + f.imp }), { kg: 0, cnt: 0, bal: 0, loc: 0, cif: 0, imp: 0 })
    const v = { 'Artículo': `Total · ${fs.length} B/L`, 'Cnt': S.cnt, 'Cantidad kg': n0(S.kg), 'Balance US$': n2(S.bal), 'Local US$': n2(S.loc), 'Fecha pago': `<small style="font-weight:400; color:var(--text-secondary);">a pagar ${n2(S.bal + S.loc)}</small>`, 'CIF US$': n2(S.cif), 'Impuestos S/': n0(S.imp) }
    return `<tr style="background:var(--bg-secondary,#1f2937); font-weight:700;">${cols.map(c => `<td data-col-tabla="imp-consolidado" data-col="${c.key}" style="${c.der ? 'text-align:right;' : ''}${colStyle('imp-consolidado', c.key) ? ' display:none;' : ''}">${v[c.key] ?? ''}</td>`).join('')}</tr>`
  }
  montarTabla('cons-card', {
    nombre: 'imp-consolidado', titulo: 'Consolidado de contenedores en camino', buscar: true,
    placeholder: 'Buscar: artículo, BL, carpeta, CI, empresa… (varias palabras = todas deben aparecer)',
    botones: '<button type="button" class="btn btn-primary btn-small" onclick="window.renderConsolidado()">↻ Actualizar</button>',
    sub, cols, filas, pie, sort: { col: 'ETA', dir: 'asc' },
    vacio: 'No hay contenedores pendientes de ingresar al almacén.'
  })
}

export async function renderConsolidado() {
  const card = document.getElementById('cons-card'); if (!card) return
  if (!card.innerHTML.trim()) card.innerHTML = '<p style="text-align:center; padding:24px; color:var(--text-secondary);">Cargando consolidado…</p>'
  try {
    const [D, T] = await Promise.all([_datos(), _tc()])
    _tcCache = T; _pctCache = num(LS('zv_cons_pct', '30')) || 30
    _filasCache = _filas(D, T.tc, _pctCache)
    _montar()
  } catch (e) {
    card.innerHTML = `<div style="padding:16px; color:#ef4444;">No se pudo armar el consolidado: ${esc(e.message || e)}</div>`
  }
}
window.renderConsolidado = renderConsolidado
window.consVerTodas = v => { _verTodas = !!v; _montar() }
window.consCambiarPct = async () => {
  const r = await confirmarPequeno({ titulo: '% efectivo de impuestos', texto: 'Porcentaje del CIF que se estima en impuestos mientras no exista la DAM.', okLabel: 'Guardar', campo: { label: '% sobre el CIF', type: 'number', valor: LS('zv_cons_pct', '30') } })
  if (r.ok && num(r.valor) > 0) { LSset('zv_cons_pct', String(num(r.valor))); renderConsolidado() }
}
window.consCambiarTC = async () => {
  const r = await confirmarPequeno({ titulo: 'T.C. del consolidado', texto: 'Déjalo vacío para usar el de SUNAT del día.', okLabel: 'Guardar', campo: { label: 'T.C. (S/ por US$)', type: 'number', valor: LS('zv_cons_tc', '') } })
  if (r.ok) { LSset('zv_cons_tc', String(r.valor || '').trim() === '' ? '' : String(num(r.valor))); renderConsolidado() }
}
window.consIrCarpeta = id => {
  const s = document.getElementById('costeoSelector'); if (!s) return
  document.querySelector('#costeoTabs .tab-btn[data-tab="cabecera"]')?.click()
  s.value = String(id); s.dispatchEvent(new Event('change', { bubbles: true }))
}
export default { renderConsolidado }
