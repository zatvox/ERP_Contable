// ============================================================================
// DASHBOARD-INIT.JS — Panel gerencial con dos vistas y filtros
// ============================================================================
//   Vista 1 (por defecto): Financiero / Contable — liquidez, cobranza, IGV.
//   Vista 2:               Ventas / Inventario  — comercial y operativo.
//
// Todo se calcula en el navegador sobre datasets ya cacheados (data-cache.js),
// así que cambiar el período o la moneda es instantáneo y no vuelve a
// consultar Supabase. Cada tarjeta y cada botón "Ver detalle →" navega al
// módulo y tab correspondiente vía ?tab=..., que cada módulo lee al arrancar.
// ============================================================================

import { getCurrentUser } from './auth-supabase.js?v=48'
import {
  getVentas, getCompras, getContacts, getItems, getLotes,
  getCuentasCobrar, getCuentasPagar, getCobros, getPagosProveedores,
  getBancos, getDetalleVentas
} from './supabase-data.js?v=48'
import { showToast, formatNumber } from './helpers.js?v=48'
import { initModuleNavDropdowns } from './main.js?v=48'
import { getModuloConfig, renderConfiguracionTab, aplicarPreferenciasVista } from './config-modulo.js?v=48'
import { cacheado, invalidarTodo } from './data-cache.js?v=48'
import { nombreMes, diasVencidos, tramoAntiguedad } from './reportes.js?v=48'
import { estaAnulado } from './anulacion.js?v=48'
import { signoDocumento, esNota } from './notas.js?v=48'

const MODULO = 'dashboard'
let _cfg = getModuloConfig(MODULO)

const D = {
  ventas: [], compras: [], contactos: [], items: [], lotes: [],
  cxc: [], cxp: [], cobros: [], pagos: [], bancos: [], detalleVentas: []
}
let _contactoMap = {}
let _itemMap = {}
let _timerAuto = null

// ============================================================================
// INIT
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  try {
    aplicarPreferenciasVista(MODULO)
    _cfg = getModuloConfig(MODULO)

    const user = getCurrentUser()
    const ud = document.getElementById('userDisplay')
    if (ud && user) ud.textContent = user.nombre || user.email

    initTabs()
    initModuleNavDropdowns('#dashTabs')

    // Vista y período por defecto vienen de Configuración.
    _valor('dashPeriodo', _cfg.periodo || 'mes')
    if ((_cfg.vista || 'financiero') === 'comercial') {
      document.querySelector('#dashTabs .tab-btn[data-tab="comercial"]')?.click()
    }

    renderConfiguracionTab(MODULO, 'dash-config-container', {
      onGuardar: () => { _cfg = getModuloConfig(MODULO); programarAutoRefresco(); showToast('Configuración guardada ✅', 'success') }
    })

    // Resumen de tareas oculto a pedido (2026-12-04); el módulo sigue existiendo.
    // import('./shared/tareas-resumen.js?v=48').then(m => m.montarResumenTareas('.content')).catch(() => {})
    await cargarDatos()
    window.refrescarDashboard()
    programarAutoRefresco()
  } catch (e) {
    console.error('dashboard DOMContentLoaded:', e)
    showToast('Error al cargar el dashboard: ' + e.message, 'danger')
  }
})

function initTabs() {
  const btns     = document.querySelectorAll('#dashTabs .tab-btn')
  const contents = document.querySelectorAll('.tab-content')
  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      btns.forEach(b => b.classList.remove('active'))
      contents.forEach(c => c.classList.remove('active'))
      btn.classList.add('active')
      document.getElementById(`tab-${btn.getAttribute('data-tab')}`)?.classList.add('active')
    })
  })
}

function programarAutoRefresco() {
  if (_timerAuto) clearInterval(_timerAuto)
  const min = parseInt(_cfg.autoRefrescar) || 0
  if (min > 0) _timerAuto = setInterval(() => window.recargarDashboard(true), min * 60000)
}

async function cargarDatos() {
  const [ventas, compras, contactos, items, lotes, cxc, cxp, cobros, pagos, bancos, detalleVentas] = await Promise.all([
    cacheado('ventas', getVentas),
    cacheado('compras', getCompras),
    cacheado('contactos', getContacts),
    cacheado('items', getItems),
    cacheado('lotes', getLotes),
    cacheado('cuentas_cobrar', getCuentasCobrar),
    cacheado('cuentas_pagar', getCuentasPagar),
    cacheado('cobros', getCobros),
    cacheado('pagos_proveedores', getPagosProveedores),
    cacheado('bancos', getBancos),
    cacheado('detalle_ventas', getDetalleVentas)
  ])
  // Las ventas anuladas (incluidos los correlativos dados de baja) no son data
  // de negocio: fuera de los indicadores (2026-12-19).
  Object.assign(D, { ventas: (ventas || []).filter(v => v?.estado !== 'anulada'),
    compras, contactos, items, lotes, cxc, cxp, cobros, pagos, bancos, detalleVentas })

  _contactoMap = {}; (contactos || []).forEach(c => { _contactoMap[c.id] = c })
  _itemMap = {};     (items || []).forEach(i => { _itemMap[i.id] = i })

  _set('dash-ultima-act', `Datos actualizados: ${new Date().toLocaleString('es-PE')}`)
}

window.recargarDashboard = async function(silencioso) {
  try {
    invalidarTodo()
    await cargarDatos()
    window.refrescarDashboard()
    if (!silencioso) showToast('Dashboard actualizado ✅', 'success')
  } catch (e) {
    showToast('Error al recargar: ' + e.message, 'danger')
  }
}

// ============================================================================
// PERÍODO
// ============================================================================

window.onCambiarPeriodoDash = function() {
  const p = document.getElementById('dashPeriodo')?.value
  const caja = document.getElementById('dash-rango-personalizado')
  if (caja) caja.style.display = p === 'personalizado' ? '' : 'none'
  window.refrescarDashboard()
}

function rangoPeriodo() {
  const p = document.getElementById('dashPeriodo')?.value || 'mes'
  const hoy = new Date()
  const iso = (d) => d.toISOString().slice(0, 10)
  const primerDia = (y, m) => iso(new Date(Date.UTC(y, m, 1)))
  const ultimoDia = (y, m) => iso(new Date(Date.UTC(y, m + 1, 0)))
  const y = hoy.getUTCFullYear(), m = hoy.getUTCMonth()

  switch (p) {
    case 'mes':          return { desde: primerDia(y, m), hasta: ultimoDia(y, m), etiqueta: 'Mes actual' }
    case 'mes_anterior': return { desde: primerDia(y, m - 1), hasta: ultimoDia(y, m - 1), etiqueta: 'Mes anterior' }
    case 'trimestre':    return { desde: primerDia(y, m - 2), hasta: ultimoDia(y, m), etiqueta: 'Últimos 3 meses' }
    case 'anio':         return { desde: primerDia(y, 0), hasta: ultimoDia(y, 11), etiqueta: `Año ${y}` }
    case '12m':          return { desde: primerDia(y, m - 11), hasta: ultimoDia(y, m), etiqueta: 'Últimos 12 meses' }
    case 'todo':         return { desde: '0000-01-01', hasta: '9999-12-31', etiqueta: 'Todo el historial' }
    case 'personalizado':
      return {
        desde: document.getElementById('dashDesde')?.value || '0000-01-01',
        hasta: document.getElementById('dashHasta')?.value || '9999-12-31',
        etiqueta: 'Rango personalizado'
      }
    default: return { desde: primerDia(y, m), hasta: ultimoDia(y, m), etiqueta: 'Mes actual' }
  }
}

function monedaFiltro() { return document.getElementById('dashMoneda')?.value || '' }

function enRango(fecha, r) {
  const f = String(fecha || '')
  return f >= r.desde && f <= r.hasta
}

function coincideMoneda(m) {
  const f = monedaFiltro()
  return !f || (m || 'PEN') === f
}

// ============================================================================
// REFRESCO PRINCIPAL
// ============================================================================

window.refrescarDashboard = function() {
  const r = rangoPeriodo()
  _set('dash-rango-texto', r.desde === '0000-01-01' && r.hasta === '9999-12-31'
    ? `${r.etiqueta}`
    : `${r.etiqueta}: ${r.desde} → ${r.hasta}`)
  try {
    pintarFinanciero(r)
    pintarComercial(r)
  } catch (e) {
    console.error('refrescarDashboard:', e)
    showToast('Error al calcular indicadores: ' + e.message, 'danger')
  }
}

// ============================================================================
// VISTA FINANCIERO / CONTABLE
// ============================================================================

// Misma fórmula que en Cobranzas: las notas de crédito/débito ajustan el
// importe exigible sin mover dinero, así que forman parte del saldo.
function _saldoCxC(c) {
  return parseFloat(c.monto_total || 0) + parseFloat(c.monto_notas_debito || 0)
       - parseFloat(c.monto_notas_credito || 0) - parseFloat(c.monto_cobrado || 0)
       - parseFloat(c.monto_retenido || 0) - parseFloat(c.monto_anticipo_aplicado || 0)
}
function _saldoCxP(c) {
  return parseFloat(c.monto_total || 0) + parseFloat(c.monto_notas_debito || 0)
       - parseFloat(c.monto_notas_credito || 0) - parseFloat(c.monto_pagado || 0)
       - parseFloat(c.monto_anticipo_aplicado || 0)
}

// Soles y dólares NO se suman entre sí: cada cifra se agrupa por moneda.
const SIMBOLO = { PEN: 'S/', USD: 'US$' }
const _mon = x => x.currency || x.moneda || 'PEN'
const _sumas = (lista, valor) => lista.reduce((o, x) => (o[_mon(x)] = (o[_mon(x)] || 0) + (valor(x) || 0), o), {})
function _dinero(o, sep = ' · ') {
  const ms = Object.keys(o).sort()
  if (!ms.length) ms.push(monedaFiltro() || 'PEN')
  return ms.map(m => `${SIMBOLO[m] || m} ${formatNumber(o[m] || 0)}`).join(sep)
}
// Tarjeta principal: una línea por moneda
function _kpi(id, o) { const el = document.getElementById(id); if (el) { el.style.whiteSpace = 'pre-line'; el.textContent = _dinero(o, '\n') } }
// Tablas y gráficos: un bloque por moneda (con título solo si hay más de una o no es soles)
function _porMoneda(listas, pintar, vacio) {
  const ms = [...new Set(listas.flat().map(_mon))].sort()
  if (!ms.length) return `<p class="reporte-vacio">${vacio}</p>`
  return ms.map(m => (ms.length > 1 || m !== 'PEN' ? `<p style="font-weight:600; margin:8px 0 4px;">En ${m === 'USD' ? 'dólares (US$)' : m === 'PEN' ? 'soles (S/)' : m}</p>` : '') +
    pintar(...listas.map(l => l.filter(x => _mon(x) === m)))).join('')
}

function pintarFinanciero(r) {
  const hoy = new Date().toISOString().slice(0, 10)

  // --- CxC / CxP abiertas (no dependen del rango: son saldos "a hoy")
  const cxcAbiertas = D.cxc.filter(c => c.estado !== 'cobrado' && c.estado !== 'anulado' && coincideMoneda(c.moneda) && _saldoCxC(c) > 0.01)
  const cxpAbiertas = D.cxp.filter(c => c.estado !== 'pagado' && c.estado !== 'anulado' && coincideMoneda(c.moneda) && _saldoCxP(c) > 0.01)

  const vencidaCxC = cxcAbiertas.filter(c => c.fecha_vencimiento && c.fecha_vencimiento < hoy)
  const vencidaCxP = cxpAbiertas.filter(c => c.fecha_vencimiento && c.fecha_vencimiento < hoy)
  const totalCxC = _sumas(cxcAbiertas, _saldoCxC), totalCxP = _sumas(cxpAbiertas, _saldoCxP)
  const vencCxC = _sumas(vencidaCxC, _saldoCxC), vencCxP = _sumas(vencidaCxP, _saldoCxP)

  _kpi('f-kpi-cxc', totalCxC)
  _set('f-kpi-cxc-sub', `${cxcAbiertas.length} doc. · vencido ${_dinero(vencCxC)}`)
  _kpi('f-kpi-cxp', totalCxP)
  _set('f-kpi-cxp-sub', `${cxpAbiertas.length} doc. · vencido ${_dinero(vencCxP)}`)

  // --- Bancos
  const bancos = D.bancos.filter(b => coincideMoneda(b.moneda))
  const disponible = _sumas(bancos, b => parseFloat(b.saldo_actual ?? b.saldo_inicial ?? 0))
  _kpi('f-kpi-bancos', disponible)
  _set('f-kpi-bancos-sub', `${bancos.length} cuenta(s)`)

  const posicion = {}
  for (const m of new Set([disponible, totalCxC, totalCxP].flatMap(Object.keys))) posicion[m] = (disponible[m] || 0) + (totalCxC[m] || 0) - (totalCxP[m] || 0)
  _kpi('f-kpi-posicion', posicion)
  const elPos = document.getElementById('f-kpi-posicion')
  if (elPos) elPos.style.color = Object.values(posicion).some(v => v < 0) ? 'var(--color-danger)' : 'var(--color-success)'

  // --- Cobrado y pagado en el período
  const cobrosP = D.cobros.filter(c => enRango(c.fecha, r) && coincideMoneda(c.moneda))
  const pagosP  = D.pagos.filter(p => enRango(p.fecha, r) && coincideMoneda(p.moneda))
  const totRetenido = _sumas(cobrosP, c => parseFloat(c.monto_retencion || 0))
  _kpi('f-kpi-cobrado', _sumas(cobrosP, c => parseFloat(c.monto || 0)))
  _set('f-kpi-cobrado-sub', `${cobrosP.length} cobro(s)${Object.values(totRetenido).some(v => v > 0) ? ` · ret. ${_dinero(totRetenido)}` : ''}`)
  _kpi('f-kpi-pagado', _sumas(pagosP, p => parseFloat(p.monto || 0)))
  _set('f-kpi-pagado-sub', `${pagosP.length} pago(s)`)

  // --- IGV estimado: débito de ventas menos crédito de compras del período.
  // Los comprobantes anulados no generan ni débito ni crédito fiscal.
  const ventasP  = D.ventas.filter(v => enRango(v.fecha_emision, r) && coincideMoneda(v.moneda) && !estaAnulado(v))
  const comprasP = D.compras.filter(c => enRango(c.fecha_emision, r) && coincideMoneda(c.currency || c.moneda) && !estaAnulado(c))
  // Las notas de crédito restan del débito/crédito fiscal del periodo.
  const igvVentas  = _sumas(ventasP, v => (parseFloat(v.igv || 0) || 0) * signoDocumento(v.tipo_comprobante))
  const igvCompras = _sumas(comprasP, c => (parseFloat(c.igv_gravado || c.igv || 0) || 0) * signoDocumento(c.tipo_comprobante))
  const igvNeto = {}
  for (const m of new Set([igvVentas, igvCompras].flatMap(Object.keys))) igvNeto[m] = (igvVentas[m] || 0) - (igvCompras[m] || 0)
  _kpi('f-kpi-igv', igvNeto)
  const elIgv = document.getElementById('f-kpi-igv')
  if (elIgv) elIgv.style.color = Object.values(igvNeto).some(v => v > 0) ? 'var(--color-warning)' : 'var(--color-success)'
  _set('f-kpi-igv-sub', `Débito ${_dinero(igvVentas)} − Crédito ${_dinero(igvCompras)}`)

  // --- Retenciones sin comprobante
  const retSin = D.cobros.filter(c => (parseFloat(c.monto_retencion) || 0) > 0 && !c.numero_comprobante_retencion)
  _kpi('f-kpi-retenciones', _sumas(retSin, c => parseFloat(c.monto_retencion || 0)))
  _set('f-kpi-retenciones-sub', `${retSin.length} cobro(s) sin N° de comprobante`)

  // --- Antigüedad
  _html('f-aging', _porMoneda([cxcAbiertas], lista => {
    const tramos = {}
    lista.forEach(c => {
      const t = tramoAntiguedad(c.fecha_vencimiento ? diasVencidos(c.fecha_vencimiento) : 0)
      tramos[t] = (tramos[t] || 0) + _saldoCxC(c)
    })
    return _barras(Object.entries(tramos).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => ({ label: k, valor: v })), '')
  }, 'Sin cuentas por cobrar abiertas.'))

  // --- Flujo cobros vs pagos por mes (últimos 6 meses del rango)
  _html('f-flujo', _porMoneda([D.cobros.filter(c => enRango(c.fecha, r) && coincideMoneda(c.moneda)), D.pagos.filter(p => enRango(p.fecha, r) && coincideMoneda(p.moneda))], (cobros, pagos) => {
    const porMes = {}
    const acumular = (lista, campo) => lista.forEach(x => {
      const k = (x.fecha || '').slice(0, 7); if (!k) return
      porMes[k] = porMes[k] || { cobros: 0, pagos: 0 }
      porMes[k][campo] += parseFloat(x.monto || 0)
    })
    acumular(cobros, 'cobros'); acumular(pagos, 'pagos')
    return _barrasDobles(Object.entries(porMes).sort().slice(-6).map(([k, v]) => ({ label: nombreMes(k), a: v.cobros, b: v.pagos })), 'Cobros', 'Pagos', '')
  }, 'Sin cobros ni pagos en el período.'))

  // --- Top deudores
  _html('f-top-deudores', _porMoneda([cxcAbiertas], lista => {
    const deuda = {}
    lista.forEach(c => { const n = _nombre(c.contact_id); deuda[n] = (deuda[n] || 0) + _saldoCxC(c) })
    return _tabla(['Cliente', 'Saldo'], Object.entries(deuda).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([n, v]) => [_esc(n), `<span style="font-weight:600;">${formatNumber(v)}</span>`]), '')
  }, 'Sin deudores pendientes ✅'))

  // --- Próximos vencimientos
  const en30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  const prox = cxcAbiertas
    .filter(c => c.fecha_vencimiento && c.fecha_vencimiento >= hoy && c.fecha_vencimiento <= en30)
    .sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento)).slice(0, 8)
  _html('f-vencimientos', _tabla(
    ['Vence', 'Cliente', 'Saldo'],
    prox.map(c => [c.fecha_vencimiento, _esc(_nombre(c.contact_id)), `${SIMBOLO[_mon(c)] || _mon(c)} ${formatNumber(_saldoCxC(c))}`]),
    'Sin vencimientos en los próximos 30 días.'))

  // --- Alertas
  const alertas = []
  if (vencidaCxC.length) alertas.push({ t: 'danger', txt: `${_dinero(vencCxC)} en cuentas por cobrar ya vencidas`, href: 'cobranzas.html', tab: 'cxc' })
  if (vencidaCxP.length) alertas.push({ t: 'warning', txt: `${_dinero(vencCxP)} en cuentas por pagar vencidas`, href: 'cobranzas.html', tab: 'cxp' })
  if (retSin.length > 0) alertas.push({ t: 'info', txt: `${retSin.length} retención(es) sin comprobante que sustente la deducción del IGV`, href: 'cobranzas.html', tab: 'retenciones' })

  const sinVenc = D.cxc.filter(c => c.estado !== 'cobrado' && !c.fecha_vencimiento).length
  if (sinVenc > 0) alertas.push({ t: 'warning', txt: `${sinVenc} cuenta(s) por cobrar sin fecha de vencimiento — no aparecen en el flujo proyectado`, href: 'cobranzas.html', tab: 'cxc' })

  const bancosNeg = D.bancos.filter(b => parseFloat(b.saldo_actual ?? b.saldo_inicial ?? 0) < 0)
  if (bancosNeg.length > 0) alertas.push({ t: 'danger', txt: `${bancosNeg.length} cuenta(s) bancaria(s) en saldo negativo`, href: 'bancos.html', tab: 'cuentas-banco' })

  _html('f-alertas', alertas.length === 0
    ? '<p style="color:var(--color-success); padding:8px 0;">✅ Todo en orden: sin vencidos, sin saldos negativos y sin retenciones pendientes de sustento.</p>'
    : alertas.map(a => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; padding:9px 0; border-bottom:1px solid var(--border-color);">
          <span><span class="badge badge-${a.t}">${a.t === 'danger' ? 'Urgente' : a.t === 'warning' ? 'Atención' : 'Aviso'}</span> ${a.txt}</span>
          <button class="btn btn-small btn-secondary" onclick="window.irA('${a.href}','${a.tab}')">Ir →</button>
        </div>`).join(''))
}

// ============================================================================
// VISTA COMERCIAL / INVENTARIO
// ============================================================================

function pintarComercial(r) {
  const ventasP  = D.ventas.filter(v => enRango(v.fecha_emision, r) && coincideMoneda(v.moneda) && !estaAnulado(v))
  const comprasP = D.compras.filter(c => enRango(c.fecha_emision, r) && coincideMoneda(c.currency || c.moneda) && !estaAnulado(c))

  // Venta y compra NETAS: las notas de crédito se restan.
  const neto = v => parseFloat(v.total || 0) * signoDocumento(v.tipo_comprobante)
  const totVentas = _sumas(ventasP, neto), totCompras = _sumas(comprasP, neto)

  // Comparativo con el período anterior de igual longitud (por moneda).
  const dias = Math.max(1, Math.round((new Date(r.hasta) - new Date(r.desde)) / 86400000) + 1)
  const rPrev = {
    desde: new Date(new Date(r.desde).getTime() - dias * 86400000).toISOString().slice(0, 10),
    hasta: new Date(new Date(r.desde).getTime() - 86400000).toISOString().slice(0, 10)
  }
  const prev = _sumas(D.ventas.filter(v => enRango(v.fecha_emision, rPrev) && coincideMoneda(v.moneda) && !estaAnulado(v)), neto)
  const variacion = Object.keys(totVentas).sort().filter(m => prev[m] > 0).map(m => {
    const p = (totVentas[m] - prev[m]) / prev[m] * 100
    return `${p >= 0 ? '▲' : '▼'} ${formatNumber(Math.abs(p), 1)}% ${SIMBOLO[m] || m}`
  }).join(' · ')

  _kpi('c-kpi-ventas', totVentas)
  _set('c-kpi-ventas-sub', `${ventasP.length} comprobante(s)` + (variacion ? ` · ${variacion} vs período anterior` : ''))
  _kpi('c-kpi-compras', totCompras)
  _set('c-kpi-compras-sub', `${comprasP.length} documento(s)`)

  // Valor del inventario: cantidad × costo unitario de cada lote.
  const valorInv = D.lotes.reduce((s, l) => s + (parseFloat(l.cantidad) || 0) * (parseFloat(l.costo_unitario) || 0), 0)
  const lotesConStock = D.lotes.filter(l => (parseFloat(l.cantidad) || 0) > 0)
  _set('c-kpi-inventario', `S/ ${formatNumber(valorInv)}`)
  _set('c-kpi-inventario-sub', `${lotesConStock.length} lote(s) con stock`)

  // Pendiente de despacho
  const pendientes = D.ventas.filter(v => !estaAnulado(v) && !esNota(v.tipo_comprobante) && v.estado_despacho && !['despachado', 'anulada_nc'].includes(v.estado_despacho))
  _set('c-kpi-despacho', String(pendientes.length))
  _set('c-kpi-despacho-sub', `${_dinero(_sumas(pendientes, v => parseFloat(v.total || 0)))} en ventas`)

  const porMesNeto = lista => lista.reduce((o, v) => { const k = (v.fecha_emision || '').slice(0, 7); if (k) o[k] = (o[k] || 0) + neto(v); return o }, {})

  // Ventas por mes
  _html('c-ventas-mes', _porMoneda([ventasP], lista => _barras(
    Object.entries(porMesNeto(lista)).sort().slice(-12).map(([k, v]) => ({ label: nombreMes(k), valor: v })), ''),
    'Sin ventas en el período seleccionado.'))

  // Compras vs Ventas
  _html('c-compras-ventas', _porMoneda([ventasP, comprasP], (vs, cs) => {
    const v = porMesNeto(vs), c = porMesNeto(cs)
    return _barrasDobles([...new Set([...Object.keys(v), ...Object.keys(c)])].sort().slice(-6)
      .map(k => ({ label: nombreMes(k), a: v[k] || 0, b: c[k] || 0 })), 'Ventas', 'Compras', '')
  }, 'Sin movimientos en el período.'))

  // Top clientes
  _html('c-top-clientes', _porMoneda([ventasP], lista => {
    const porCliente = {}
    lista.forEach(v => { const n = _nombre(v.contact_id); porCliente[n] = (porCliente[n] || 0) + neto(v) })
    const total = lista.reduce((s, v) => s + neto(v), 0)
    return _tabla(['Cliente', 'Vendido', '% del total'], Object.entries(porCliente).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([n, v]) => [_esc(n), formatNumber(v), total ? formatNumber(v / total * 100, 1) + '%' : '—']), '')
  }, 'Sin ventas en el período.'))

  // Top productos (a partir del detalle de las ventas del período)
  const monedaDeVenta = new Map(ventasP.map(v => [v.id, _mon(v)]))
  const lineas = D.detalleVentas.filter(d => monedaDeVenta.has(d.venta_id)).map(d => ({ ...d, moneda: monedaDeVenta.get(d.venta_id), currency: null }))
  _html('c-top-productos', _porMoneda([lineas], lista => {
    const porItem = {}
    lista.forEach(d => {
      const nombre = _itemMap[d.item_id]?.nombre || d.descripcion || `Item ${d.item_id}`
      porItem[nombre] = porItem[nombre] || { cantidad: 0, monto: 0 }
      porItem[nombre].cantidad += parseFloat(d.cantidad || 0)
      porItem[nombre].monto    += parseFloat(d.total_linea || d.subtotal || 0)
    })
    return _tabla(['Producto', 'Cantidad', 'Monto'], Object.entries(porItem).sort((a, b) => b[1].monto - a[1].monto).slice(0, 8)
      .map(([n, v]) => [_esc(n), formatNumber(v.cantidad), formatNumber(v.monto)]), '')
  }, 'Sin líneas de venta en el período.'))

  // Stock crítico (usa el umbral configurado en Inventario)
  const umbral = parseFloat(getModuloConfig('inventario').stockCritico) || 5
  const stockPorItem = {}
  D.lotes.forEach(l => {
    stockPorItem[l.item_id] = (stockPorItem[l.item_id] || 0) + (parseFloat(l.cantidad) || 0)
  })
  const criticos = Object.entries(stockPorItem)
    .filter(([, cant]) => cant <= umbral)
    .sort((a, b) => a[1] - b[1]).slice(0, 8)
  _html('c-stock-critico', _tabla(
    ['Producto', 'SKU', 'Stock'],
    criticos.map(([id, cant]) => [
      _esc(_itemMap[id]?.nombre || `Item ${id}`),
      _esc(_itemMap[id]?.sku || '—'),
      `<span style="color:var(--color-danger); font-weight:600;">${formatNumber(cant)}</span>`
    ]),
    `Ningún producto por debajo de ${umbral} unidades ✅`))

  // Ventas pendientes de despacho
  _html('c-pendientes-despacho', _tabla(
    ['Documento', 'Cliente', 'Estado', 'Total'],
    pendientes.slice(0, 8).map(v => [
      _esc(v.numero || '—'), _esc(_nombre(v.contact_id)),
      `<span class="badge badge-warning">${_esc(v.estado_despacho || 'pendiente')}</span>`,
      formatNumber(v.total)
    ]),
    'Todo despachado ✅'))
}

// ============================================================================
// NAVEGACIÓN CRUZADA
// ============================================================================
// Abre el módulo destino ya posicionado en el tab correcto. Cada módulo lee
// ?tab= en su arranque (ver leerTabDeUrl en main.js).

window.irA = function(href, tab) {
  window.location.href = tab ? `${href}?tab=${encodeURIComponent(tab)}` : href
}

// ============================================================================
// COMPONENTES DE RENDER (sin librerías externas)
// ============================================================================

function _barras(filas, vacio) {
  if (!filas || filas.length === 0) return `<p class="reporte-vacio">${vacio}</p>`
  const max = Math.max(...filas.map(f => Math.abs(f.valor)), 1)
  return filas.map(f => `
    <div class="reporte-barra-fila">
      <div class="reporte-barra-label" title="${_esc(f.label)}">${_esc(f.label)}</div>
      <div class="reporte-barra-track"><div class="reporte-barra-fill" style="width:${(Math.abs(f.valor) / max * 100).toFixed(1)}%;"></div></div>
      <div class="reporte-barra-valor">${formatNumber(f.valor)}</div>
    </div>`).join('')
}

function _barrasDobles(filas, labelA, labelB, vacio) {
  if (!filas || filas.length === 0) return `<p class="reporte-vacio">${vacio}</p>`
  const max = Math.max(...filas.flatMap(f => [f.a, f.b]), 1)
  return `
    <div style="display:flex; gap:16px; font-size:0.75rem; color:var(--text-secondary); margin-bottom:10px;">
      <span><span style="display:inline-block; width:10px; height:10px; background:var(--color-success); border-radius:2px;"></span> ${labelA}</span>
      <span><span style="display:inline-block; width:10px; height:10px; background:var(--color-danger); border-radius:2px;"></span> ${labelB}</span>
    </div>
    ${filas.map(f => `
      <div style="margin-bottom:9px;">
        <div style="display:flex; justify-content:space-between; font-size:0.76rem; color:var(--text-secondary); margin-bottom:2px;">
          <span>${_esc(f.label)}</span>
          <span>${formatNumber(f.a)} / ${formatNumber(f.b)}</span>
        </div>
        <div class="reporte-barra-track" style="height:9px; margin-bottom:2px;">
          <div class="reporte-barra-fill" style="width:${(f.a / max * 100).toFixed(1)}%; background:var(--color-success);"></div>
        </div>
        <div class="reporte-barra-track" style="height:9px;">
          <div class="reporte-barra-fill" style="width:${(f.b / max * 100).toFixed(1)}%; background:var(--color-danger);"></div>
        </div>
      </div>`).join('')}`
}

function _tabla(cabeceras, filas, vacio) {
  if (!filas || filas.length === 0) return `<p class="reporte-vacio">${vacio}</p>`
  return `
    <table>
      <thead><tr>${cabeceras.map((c, i) => `<th${i > 0 && i === cabeceras.length - 1 ? ' style="text-align:right;"' : ''}>${c}</th>`).join('')}</tr></thead>
      <tbody>
        ${filas.map(f => `<tr>${f.map((c, i) => `<td${i > 0 && i === f.length - 1 ? ' style="text-align:right;"' : ''}>${c}</td>`).join('')}</tr>`).join('')}
      </tbody>
    </table>`
}

function _nombre(contactId) {
  const c = _contactoMap[contactId]
  return c?.razon_social || c?.nombre || `ID ${contactId}`
}

function _set(id, txt) { const el = document.getElementById(id); if (el) el.textContent = txt }
function _html(id, h)  { const el = document.getElementById(id); if (el) el.innerHTML = h }
function _valor(id, v) { const el = document.getElementById(id); if (el) el.value = v }
function _esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
