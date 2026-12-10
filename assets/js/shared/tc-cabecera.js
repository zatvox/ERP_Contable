// ============================================================================
// shared/tc-cabecera.js — T.C. del día (compra / venta) en la cabecera (2026-11-26)
//  · Lee la tabla tipos_cambio (SUNAT guardado) — no gasta créditos al cargar.
//  · Si aún no está el de HOY (hora Lima), muestra el último anterior con aviso ámbar.
//  · Si falta el de hoy, mira la caché del servidor (otro usuario ya lo consultó) → gratis.
//  · Con aviso: clic → consulta SUNAT (Decolecta, 1 crédito) y guarda el del día.
//  · Se refresca cada 30 min y al volver a la pestaña. Colores por variables → claro/oscuro.
// ============================================================================
import { supabase } from '../supabase-client.js?v=23'
import { getTipoCambioDia } from '../sunat-api.js?v=23'

const hoyLima = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10)
const dm = f => { const [, m, d] = String(f).split('-'); return `${d}/${m}` }
const n3 = v => (+v).toFixed(3)
let _el = null, _dato = null, _consultando = false

function _cargarCss() {
  if (document.querySelector('link[data-tc-cab]')) return
  const l = document.createElement('link')
  l.rel = 'stylesheet'; l.dataset.tcCab = '1'
  l.href = new URL('../../css/tc-cabecera.css?v=23', import.meta.url).href
  document.head.appendChild(l)
}

async function _leer() {
  const hoy = hoyLima()
  const { data, error } = await supabase.from('tipos_cambio')
    .select('fecha, compra, venta, moneda').lte('fecha', hoy)
    .order('fecha', { ascending: false }).limit(6)
  if (error) throw error
  const r = (data || []).find(x => (x.moneda || 'USD') === 'USD' && +x.venta > 0)
  if (r?.fecha !== hoy) {
    // ¿Otro usuario (otro tenant o la app móvil) ya lo consultó hoy? Caché del servidor: gratis
    const { data: c } = await supabase.from('decolecta_cache').select('respuesta, status_http')
      .eq('tipo', 'tc').eq('clave', hoy).limit(1)
    const d = c?.[0]?.respuesta || {}
    if (c?.[0]?.status_http >= 200 && c[0].status_http < 300 && +d.sell_price > 0) {
      // (SQL 186: el trigger del servidor ya lo dejó en tipos_cambio para todos)
      return { fecha: hoy, compra: +d.buy_price, venta: +d.sell_price, hoy, atrasado: false }
    }
  }
  return r ? { fecha: r.fecha, compra: +r.compra, venta: +r.venta, hoy, atrasado: r.fecha < hoy } : { hoy, vacio: true }
}

function _pintar() {
  if (!_el) return
  const d = _dato
  _el.hidden = false
  if (!d || d.vacio) {
    _el.className = 'tc-cab tc-cab--aviso'
    _el.innerHTML = '<span class="tc-cab-ico">$</span><span class="tc-cab-vacio">Sin T.C. registrado</span>'
    _el.title = 'No hay tipo de cambio guardado. Clic para consultar SUNAT.'
    return
  }
  _el.className = 'tc-cab' + (d.atrasado ? ' tc-cab--aviso' : '')
  _el.innerHTML = `
    <span class="tc-cab-ico" aria-hidden="true">$</span>
    <span class="tc-cab-par"><small>Compra</small><b>${n3(d.compra)}</b></span>
    <span class="tc-cab-sep" aria-hidden="true"></span>
    <span class="tc-cab-par"><small>Venta</small><b>${n3(d.venta)}</b></span>
    <span class="tc-cab-fecha">${d.atrasado ? `⚠ del ${dm(d.fecha)}` : `Hoy ${dm(d.fecha)}`}</span>`
  _el.title = d.atrasado
    ? `Aún no se registra el T.C. de hoy (${dm(d.hoy)}). Se muestra el del ${dm(d.fecha)}.\nClic para consultar SUNAT ahora.`
    : `T.C. SUNAT del ${dm(d.fecha)} · Compra ${n3(d.compra)} · Venta ${n3(d.venta)}`
  _el.setAttribute('aria-label', `Tipo de cambio: compra ${n3(d.compra)}, venta ${n3(d.venta)}${d.atrasado ? `, del ${dm(d.fecha)}` : ''}`)
}

async function _refrescar() {
  try { _dato = await _leer(); _pintar() } catch (e) { console.warn('tc-cabecera:', e.message) }
}

async function _consultarHoy() {
  if (_consultando || !(_dato?.atrasado || _dato?.vacio)) return
  // Antes de gastar: releer BD + caché del servidor (quizá otro usuario ya lo trajo)
  await _refrescar()
  if (!(_dato?.atrasado || _dato?.vacio)) return
  if (!confirm(`Aún no está el T.C. de hoy (${dm(hoyLima())}).\n¿Consultar a SUNAT ahora? Consume 1 crédito de Decolecta.`)) return
  _consultando = true
  _el.classList.add('tc-cab--cargando')
  try {
    const r = await getTipoCambioDia(hoyLima(), { permitirApi: true })
    if (r?.error) {
      _el.title = `SUNAT aún no publica el T.C. de hoy (${r.error}). Se mantiene el del ${dm(_dato?.fecha || '')}.`
      window.showToast?.(`SUNAT aún no publica el T.C. de hoy. Se usa el del ${dm(_dato?.fecha || '')}.`, 'warning', 6000)
    }
    await _refrescar()
  } finally {
    _consultando = false
    _el?.classList.remove('tc-cab--cargando')
  }
}

export function initTcCabecera() {
  const hc = document.querySelector('.header-controls')
  if (!hc || document.getElementById('tcCabecera')) return
  _cargarCss()
  _el = document.createElement('button')
  _el.type = 'button'; _el.id = 'tcCabecera'; _el.className = 'tc-cab'; _el.hidden = true
  _el.addEventListener('click', _consultarHoy)
  hc.insertBefore(_el, hc.firstChild)
  _refrescar()
  setInterval(_refrescar, 30 * 60 * 1000)
  window.addEventListener('focus', () => { if (_dato?.atrasado) _refrescar() })
}
