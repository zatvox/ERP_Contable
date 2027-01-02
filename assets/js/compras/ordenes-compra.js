import { espejoCxP } from '../shared/detraccion.js?v=67'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros } from '../shared/buscador-odoo.js?v=67'
import { poblarSelectIGV } from '../shared/igv-tipos.js?v=67'
import { ultimoErrorInsert, query, update as updateRecord } from '../supabase-client.js?v=67'
import { registrarColumnas, colStyle } from '../col-menu.js?v=67'
import { badgeEmpresa, textoEmpresa } from '../empresa.js?v=67'
import { menuAccionesFila } from '../main.js?v=67'
import { fechaDMY } from '../helpers.js?v=67'
import { validarCamposPI } from '../importaciones/pi-validaciones.js?v=67'
// ============================================================================
// compras/ordenes-compra.js — parte de compras.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { getOrderCompras, getOrderComprasPage, getOrderCompraById, addOrderCompra, updateOrderCompra, getCompraById, getCompraDetalles, updateCompra, addCompra, addCompraDetalle, getOrderCompraDetalles, addOrderCompraDetalle, updateOrderCompraDetalle, deleteOrderCompraDetalle, addLote, getItems, getItemById, getSuppliers, getContactById, getCategorias, getMarcas, getPartidas, cargarSelectTipoDocumentos, addCuentaPagar, addCuotaPagar } from '../supabase-data.js?v=67'
import { validarEdicionLineasOC, textoValidacionOC } from './validar-edicion-oc.js?v=67'
import { showToast, formatNumber, formatQty } from '../helpers.js?v=67'
import { refrescarBuscador } from '../buscador-select.js?v=67'
import { _escCompras } from './buscadores.js?v=67'
import { renderCompras } from './compras-lista.js?v=67'
import { _autoFetchTCCompra } from './init.js?v=67'
import './oc-pdf.js?v=67'
import { resumenFacturacionOCs, facturacionOC, recalcularEstadoOC } from './oc-facturacion.js?v=67'   // facturas parciales (2026-12-04)

// ============================================================================
// ÓRDENES DE COMPRA
// ============================================================================

// Paginación server-side: solo se piden 50 órdenes por página a Supabase
const OC_POR_PAGINA = 50
let _ocPagina = 1

registrarColumnas('ordenes-compra', [
  { key: 'empresa', label: 'Empresa' }, { key: 'numero', label: 'Número' }, { key: 'pi', label: 'Proforma (PI)' }, { key: 'proveedor', label: 'Proveedor' },
  { key: 'fecha', label: 'Fecha' }, { key: 'moneda', label: 'Moneda' }, { key: 'subtotal', label: 'Subtotal' },
  { key: 'igv', label: 'IGV' }, { key: 'total', label: 'Total' }, { key: 'estado', label: 'Estado' }, { key: 'carpeta', label: 'Carpeta' }
])

// ── Buscador estilo Odoo en Órdenes de Compra (2026-12-24) ──────────────────
// La tabla de OC no tenía NINGÚN filtro: había que leerla entera a ojo para
// saber qué falta facturar o recibir. Como solo hay decenas de OC, se traen
// todas y se filtra en cliente (la paginación del servidor a 50 nunca se
// alcanzaba, y paginando en servidor un filtro solo vería la página actual).
let _ocTodas = null
let _ocCtx = { proveedoresMap: {}, carpetaNum: {}, factOC: {}, recOC: {} }

/**
 * Cuánto se RECIBIÓ físicamente de cada OC (2026-12-24).
 * Pedido: suma de `detalle_orden_compra.cantidad`.
 * Recibido: las guías de ingreso de las compras ligadas a esa OC.
 * Es solo lectura: no escribe nada, solo pinta el avance.
 * Las compras anuladas no cuentan — su stock nunca entró (o ya se retiró).
 */
async function _recepcionOCs(ordenes) {
  const ids = (ordenes || []).map(o => o.id).filter(Boolean)
  if (!ids.length) return {}
  const [detOC, comprasOC] = await Promise.all([
    query('detalle_orden_compra', {}),
    query('compras', {})
  ])
  const pedido = {}
  for (const d of (detOC || [])) {
    if (!ids.includes(d.orden_compra_id)) continue
    pedido[d.orden_compra_id] = (pedido[d.orden_compra_id] || 0) + (parseFloat(d.cantidad) || 0)
  }
  // compra → OC (solo vigentes)
  const ocDeCompra = {}
  for (const c of (comprasOC || [])) {
    if (c.orden_compra_id && ids.includes(c.orden_compra_id) && c.comprobante_anulado !== true) ocDeCompra[c.id] = c.orden_compra_id
  }
  const compraIds = Object.keys(ocDeCompra).map(Number)
  let recibido = {}
  if (compraIds.length) {
    const guias = (await query('guias_ingreso_compra', {}) || []).filter(g => compraIds.includes(g.compra_id))
    const guiaOC = {}
    for (const g of guias) guiaOC[g.id] = ocDeCompra[g.compra_id]
    const dets = (await query('detalle_guias_ingreso_compra', {}) || []).filter(d => guiaOC[d.guia_id])
    for (const d of dets) {
      const oc = guiaOC[d.guia_id]
      recibido[oc] = (recibido[oc] || 0) + (parseFloat(d.cantidad) || 0)
    }
  }
  const out = {}
  for (const id of ids) {
    const ped = pedido[id] || 0, rec = recibido[id] || 0
    out[id] = { pedido: ped, recibido: rec, pct: ped > 0 ? Math.min(100, (rec / ped) * 100) : null }
  }
  return out
}

/** Texto del avance de recepción para la celda Estado. */
function _avanceRecepcion(ocId) {
  const r = _ocCtx.recOC?.[ocId]
  if (!r || r.pct == null) return ''
  const n0 = v => v.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (r.pct >= 99.5) return `<br><small style="color:var(--color-success);" title="Pedido ${n0(r.pedido)} · recibido ${n0(r.recibido)}">📦 recibida completa</small>`
  if (r.recibido <= 0.0001) return `<br><small style="color:var(--text-secondary);" title="Pedido ${n0(r.pedido)}, aún sin guía de ingreso">📦 sin recibir</small>`
  return `<div title="Pedido ${n0(r.pedido)} · recibido ${n0(r.recibido)}" style="margin-top:3px; height:5px; background:var(--bg-secondary); border-radius:3px; overflow:hidden;"><div style="height:100%; width:${r.pct.toFixed(0)}%; background:var(--color-info,#0369a1);"></div></div><small style="color:var(--text-secondary);">📦 ${r.pct.toFixed(0)} % recibido</small>`
}

const FILTROS_OC = [
  { key: 's_borrador',   label: 'Borrador',  grupo: 'estado' },
  { key: 's_parcial',    label: 'Parcial',   grupo: 'estado' },
  { key: 's_confirmado', label: 'Facturada / Confirmada', grupo: 'estado' },
  { key: 's_anulado',    label: 'Anulada',   grupo: 'estado' },
  { key: 's_cancelado',  label: 'Cancelada', grupo: 'estado' },
  { key: 'pend_facturar', label: 'Pendientes de facturar', grupo: 'pend', sep: true },
  { key: 'pend_recibir',  label: '📦 Pendientes de recibir',  grupo: 'pend' },
  { key: 'recibida_ok',   label: '📦 Recibidas completas',    grupo: 'pend' },
  { key: 'pi_sin_carpeta', label: 'Proforma sin carpeta asignada', grupo: 'pend' },
  { key: 'pi_sin_confirmar', label: 'Proforma por confirmar', grupo: 'pend' },
  { key: 'importacion', label: 'De importación (PI)', grupo: 'tipo', sep: true },
  { key: 'local',       label: 'Locales',           grupo: 'tipo' },
  { key: 'PEN', label: 'Soles (PEN)',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'con_carpeta', label: 'Ligadas a una carpeta', grupo: 'extra', sep: true },
  { key: 'con_anticipo', label: 'Con anticipo pactado', grupo: 'extra' }
]

const GRUPOS_OC = [
  { key: 'proveedor', label: 'Proveedor', valor: oc => _ocCtx.proveedoresMap[oc.contact_id] || '(sin proveedor)' },
  { key: 'estado',    label: 'Estado',    valor: oc => oc.status || 'borrador' },
  { key: 'moneda',    label: 'Moneda',    valor: oc => oc.currency || 'PEN' },
  { key: 'empresa',   label: 'Empresa',   valor: oc => textoEmpresa(oc.empresa_id) || '-' },
  { key: 'mes',       label: 'Mes',       valor: oc => String(oc.fecha || '').slice(0, 7) || '-' },
  { key: 'tipo',      label: 'Tipo',      valor: oc => oc.es_importacion ? 'Importación (PI)' : 'Local' },
  { key: 'carpeta',   label: 'Carpeta de importación', valor: oc => oc.carpeta_importacion_id && _ocCtx.carpetaNum[oc.carpeta_importacion_id] != null ? 'Carpeta ' + _ocCtx.carpetaNum[oc.carpeta_importacion_id] : '(sin carpeta)' },
  { key: 'incoterm',  label: 'Incoterm',  valor: oc => oc.incoterm || '(sin incoterm)' }
]

const CAMPOS_OC = [
  ...GRUPOS_OC.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'numero',   label: 'Número de OC', valor: oc => String(oc.id ?? '') },
  { key: 'pi',       label: 'N° de proforma del proveedor', valor: oc => oc.numero_proforma_proveedor || '' },
  { key: 'fecha',    label: 'Fecha',    valor: oc => oc.fecha || '' },
  { key: 'subtotal', label: 'Subtotal', valor: oc => String(oc.total_subtotal ?? '') },
  { key: 'igv',      label: 'IGV',      valor: oc => String(oc.total_igv ?? '') },
  { key: 'total',    label: 'Total',    valor: oc => String(oc.total_oc ?? '') },
  { key: 'anticipo', label: 'Anticipo %', valor: oc => String(oc.anticipo_porcentaje ?? '') },
  { key: 'recibido', label: '% recibido', valor: oc => { const r = _ocCtx.recOC?.[oc.id]; return r?.pct == null ? '' : r.pct.toFixed(0) } },
  { key: 'obs',      label: 'Observaciones', valor: oc => oc.observaciones || '' }
]

function _testFiltroOC(oc, key) {
  if (key.startsWith('s_')) return (oc.status || 'borrador') === key.slice(2)
  switch (key) {
    case 'pend_facturar':   return !oc.es_importacion && ['borrador', 'parcial'].includes(oc.status || 'borrador')
    case 'pend_recibir':    { const r = _ocCtx.recOC?.[oc.id]; return !!r && r.pct != null && r.pct < 99.5 && !['anulado','cancelado'].includes(oc.status) }
    case 'recibida_ok':     { const r = _ocCtx.recOC?.[oc.id]; return !!r && r.pct != null && r.pct >= 99.5 }
    case 'pi_sin_carpeta':  return !!oc.es_importacion && !oc.carpeta_importacion_id
    case 'pi_sin_confirmar': return !!oc.es_importacion && (oc.status || 'borrador') === 'borrador'
    case 'importacion':     return !!oc.es_importacion
    case 'local':           return !oc.es_importacion
    case 'PEN': case 'USD': return (oc.currency || 'PEN') === key
    case 'con_carpeta':     return !!oc.carpeta_importacion_id
    case 'con_anticipo':    return parseFloat(oc.anticipo_porcentaje || 0) > 0
    default: return true
  }
}

function _textoBusquedaOC(oc) {
  return `${oc.id} ${_ocCtx.proveedoresMap[oc.contact_id] || ''} ${oc.numero_proforma_proveedor || ''} ${oc.incoterm || ''} ${oc.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorOC() {
  montarBuscadorOdoo('ocBuscadorHost', {
    id: 'oc',
    placeholder: 'Buscar por N° de OC, proveedor, proforma o incoterm...',
    filtros: FILTROS_OC,
    grupos: GRUPOS_OC,
    campos: CAMPOS_OC,
    rango: { label: '📅 Órdenes entre', campo: oc => oc.fecha },
    valoresDe: (key) => {
      const def = CAMPOS_OC.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const oc of (_ocTodas || [])) { const v = def.valor(oc); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => { _ocPagina = 1; renderOrdenes() }
  })
}

const _OC_ANTES = ['empresa', 'numero', 'pi', 'proveedor', 'fecha', 'moneda']
const _ocGruposAbiertos = new Set()

function _ocHtmlAgrupado(lista, claves, filaHTML) {
  const defs = claves.map(k => GRUPOS_OC.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const antes = _OC_ANTES.filter(c => !colStyle('ordenes-compra', c)).length
  const n2 = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(oc => filaHTML(oc)).join('')
    const mapa = new Map()
    for (const oc of filas) {
      const k = String(def.valor(oc) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(oc)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _ocGruposAbiertos.has(clave)
      // Subtotal POR MONEDA: las OC de importación van en USD y las locales en
      // PEN; una sola cifra juntándolas no significa nada.
      const porMon = {}
      for (const oc of hijas) {
        if (['anulado', 'cancelado'].includes(oc.status)) continue
        const m = oc.currency || 'PEN'
        porMon[m] = porMon[m] || { sub: 0, igv: 0, tot: 0 }
        porMon[m].sub += parseFloat(oc.total_subtotal) || 0
        porMon[m].igv += parseFloat(oc.total_igv) || 0
        porMon[m].tot += parseFloat(oc.total_oc) || 0
      }
      const sim = m => m === 'USD' ? 'US$' : m === 'EUR' ? '€' : 'S/'
      const mons = Object.entries(porMon).filter(([, v]) => Math.abs(v.tot) > 0.009)
      const celda = (campo) => mons.map(([m, v]) => `${sim(m)} ${n2(v[campo])}`).join('<br>') || '—'
      out += `<tr class="vg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._ocToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="${antes}" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_escCompras(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length} OC)</span>
        </td>
        <td data-col-tabla="ordenes-compra" data-col="subtotal" style="white-space:nowrap;${colStyle('ordenes-compra','subtotal') ? ' display:none;' : ''}">${celda('sub')}</td>
        <td data-col-tabla="ordenes-compra" data-col="igv" style="white-space:nowrap;${colStyle('ordenes-compra','igv') ? ' display:none;' : ''}">${celda('igv')}</td>
        <td data-col-tabla="ordenes-compra" data-col="total" style="white-space:nowrap;${colStyle('ordenes-compra','total') ? ' display:none;' : ''}"><strong>${celda('tot')}</strong></td>
        <td data-col-tabla="ordenes-compra" data-col="estado"${colStyle('ordenes-compra','estado')}></td>
        <td data-col-tabla="ordenes-compra" data-col="carpeta"${colStyle('ordenes-compra','carpeta')}></td>
        <td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._ocToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _ocGruposAbiertos.has(clave) ? _ocGruposAbiertos.delete(clave) : _ocGruposAbiertos.add(clave)
  renderOrdenes()
}

export async function renderOrdenes() {
  try {
    const container = document.getElementById('tabla-oc')
    if (!container) return

    // Se piden TODAS (porPagina alto): con la paginación del servidor, un
    // filtro solo habría visto la página en pantalla.
    const [{ data: _ocCrudas }, proveedores] = await Promise.all([
      getOrderComprasPage({ pagina: 1, porPagina: 5000 }),
      getSuppliers() // cacheado; para mostrar nombre de proveedor
    ])
    _ocTodas = _ocCrudas || []

    if (_ocTodas.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin órdenes de compra</p>'
      return
    }
    const ordenesTodas = _ocTodas

    let factOC = {}
    try { factOC = await resumenFacturacionOCs(ordenesTodas) } catch (e) { console.warn('Facturación de OC:', e) }
    let recOC = {}
    try { recOC = await _recepcionOCs(ordenesTodas) } catch (e) { console.warn('Recepción de OC:', e) }
    const _estadoOC = (oc) => {
      const f = factOC[oc.id]
      if (oc.es_importacion) return `<span class="badge badge-${oc.status === 'confirmado' ? 'success' : 'secondary'}">${oc.status === 'confirmado' ? 'Confirmada' : (oc.status || 'borrador')}</span>${_avanceRecepcion(oc.id)}`
      const lbl = { borrador: ['Borrador', 'secondary'], parcial: ['Parcial', 'warning'], confirmado: ['Facturada', 'success'], anulado: ['Anulada', 'danger'], cancelado: ['Cancelada', 'danger'] }[oc.status] || [oc.status || 'Borrador', 'secondary']
      const barra = oc.status === 'parcial' && f ? `<div title="Facturado sobre el subtotal de la OC" style="margin-top:3px; height:5px; background:var(--bg-secondary); border-radius:3px; overflow:hidden;"><div style="height:100%; width:${f.avance.toFixed(0)}%; background:var(--color-warning);"></div></div><small style="color:var(--text-secondary);">${f.avance.toFixed(0)} % facturado</small>` : ''
      const facs = f?.facturas?.length ? `<br><small style="color:var(--text-secondary); white-space:nowrap;">${f.facturas.map(x => _escCompras(x.num)).join('<br>')}</small>` : ''
      return `<span class="badge badge-${lbl[1]}">${lbl[0]}</span>${barra}${facs}${_avanceRecepcion(oc.id)}`
    }
    const carpetaNum = {}
    try { for (const c of (await query('carpetas_importacion', {})) || []) carpetaNum[c.id] = c.numero_carpeta } catch (_) {}
    const proveedoresMap = {}
    proveedores.forEach(p => { proveedoresMap[p.id] = p.nombre || 'Sin nombre' })

    _ocCtx = { proveedoresMap, carpetaNum, factOC, recOC }
    _montarBuscadorOC()
    const estOC = estadoBuscador('oc')
    const qOC = String(estOC.texto || '').trim().toLowerCase()
    let listaOC = aplicarFiltros('oc', ordenesTodas, (oc, k) => _testFiltroOC(oc, k))
    if (qOC) listaOC = listaOC.filter(oc => _textoBusquedaOC(oc).includes(qOC))

    if (listaOC.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin órdenes para los filtros seleccionados</p>'
      return
    }

    // Agrupar y paginar se contradicen: un grupo partido en dos páginas da
    // subtotales falsos. Con agrupación se muestra todo.
    const total = listaOC.length
    const agrupadoOC = estOC.grupos.length > 0
    const totalPaginas = agrupadoOC ? 1 : Math.max(1, Math.ceil(total / OC_POR_PAGINA))
    if (_ocPagina > totalPaginas) _ocPagina = totalPaginas
    if (_ocPagina < 1) _ocPagina = 1
    const inicio = agrupadoOC ? 0 : (_ocPagina - 1) * OC_POR_PAGINA
    const ordenes = agrupadoOC ? listaOC : listaOC.slice(inicio, inicio + OC_POR_PAGINA)
    const paginador = agrupadoOC ? `
      <div style="padding:12px 16px; color:var(--text-secondary); font-size:0.85rem;">
        Agrupado: se muestran las ${total} órdenes del filtro (sin paginar, para que los subtotales cuadren).
      </div>` : `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 16px;">
        <span style="color:var(--text-secondary); font-size:0.85rem;">
          Mostrando ${inicio + 1}–${inicio + ordenes.length} de ${total} órdenes
        </span>
        <div style="display:flex; gap:8px; align-items:center;">
          <button class="btn btn-small btn-secondary" onclick="window.cambiarPaginaOrdenes(-1)" ${_ocPagina <= 1 ? 'disabled' : ''}>← Anterior</button>
          <span style="font-size:0.85rem;">Página ${_ocPagina} de ${totalPaginas}</span>
          <button class="btn btn-small btn-secondary" onclick="window.cambiarPaginaOrdenes(1)" ${_ocPagina >= totalPaginas ? 'disabled' : ''}>Siguiente →</button>
        </div>
      </div>
    `

    let html = paginador + `
      <table>
        <thead>
          <tr>
            <th data-col-tabla="ordenes-compra" data-col="empresa"${colStyle('ordenes-compra','empresa')}>Empresa</th>
            <th data-col-tabla="ordenes-compra" data-col="numero"${colStyle('ordenes-compra','numero')}>Número</th>
            <th data-col-tabla="ordenes-compra" data-col="pi"${colStyle('ordenes-compra','pi')}>Proforma (PI)</th>
            <th data-col-tabla="ordenes-compra" data-col="proveedor"${colStyle('ordenes-compra','proveedor')}>Proveedor</th>
            <th data-col-tabla="ordenes-compra" data-col="fecha"${colStyle('ordenes-compra','fecha')}>Fecha</th>
            <th data-col-tabla="ordenes-compra" data-col="moneda"${colStyle('ordenes-compra','moneda')}>Moneda</th>
            <th data-col-tabla="ordenes-compra" data-col="subtotal"${colStyle('ordenes-compra','subtotal')}>Subtotal</th>
            <th data-col-tabla="ordenes-compra" data-col="igv"${colStyle('ordenes-compra','igv')}>IGV</th>
            <th data-col-tabla="ordenes-compra" data-col="total"${colStyle('ordenes-compra','total')}>Total</th>
            <th data-col-tabla="ordenes-compra" data-col="estado"${colStyle('ordenes-compra','estado')}>Estado</th>
            <th data-col-tabla="ordenes-compra" data-col="carpeta"${colStyle('ordenes-compra','carpeta')}>Carpeta</th>
            <th style="width:48px;"></th>
          </tr>
        </thead>
        <tbody>
    `
    // Una fila <tr>. Separada para reusarla al agrupar (2026-12-24).
    const _ocFilaHTML = (oc) => {
      return `
        <tr>
          <td data-col-tabla="ordenes-compra" data-col="empresa"${colStyle('ordenes-compra','empresa')}>${badgeEmpresa(oc.empresa_id)}</td>
          <td data-col-tabla="ordenes-compra" data-col="numero"${colStyle('ordenes-compra','numero')}><strong>${oc.id}</strong></td>
          <td data-col-tabla="ordenes-compra" data-col="pi"${colStyle('ordenes-compra','pi')}>${oc.es_importacion
            ? `<strong>${_escCompras(oc.numero_proforma_proveedor || '—')}</strong><br><small style="color:var(--text-secondary);">${_escCompras(oc.incoterm || 'sin incoterm')}${oc.anticipo_porcentaje ? ' · anticipo ' + oc.anticipo_porcentaje + '%' : ''}</small>`
            : '<span style="color:var(--text-secondary);">—</span>'}</td>
          <td data-col-tabla="ordenes-compra" data-col="proveedor"${colStyle('ordenes-compra','proveedor')}>${proveedoresMap[oc.contact_id] || '-'}</td>
          <td data-col-tabla="ordenes-compra" data-col="fecha"${colStyle('ordenes-compra','fecha')}>${fechaDMY(oc.fecha, '-')}</td>
          <td data-col-tabla="ordenes-compra" data-col="moneda"${colStyle('ordenes-compra','moneda')}>${oc.currency || 'PEN'}</td>
          <td data-col-tabla="ordenes-compra" data-col="subtotal"${colStyle('ordenes-compra','subtotal')}>${(oc.total_subtotal || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="ordenes-compra" data-col="igv"${colStyle('ordenes-compra','igv')}>${(oc.total_igv || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="ordenes-compra" data-col="total"${colStyle('ordenes-compra','total')}><strong>${(oc.total_oc || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></td>
          <td data-col-tabla="ordenes-compra" data-col="estado"${colStyle('ordenes-compra','estado')}>${_estadoOC(oc)}</td>
          <td data-col-tabla="ordenes-compra" data-col="carpeta"${colStyle('ordenes-compra','carpeta')}>${oc.carpeta_importacion_id && carpetaNum[oc.carpeta_importacion_id] != null ? 'Carpeta ' + carpetaNum[oc.carpeta_importacion_id] : (oc.es_importacion ? '<span style="color:var(--text-secondary);">—</span>' : '')}</td>
          <td>${menuAccionesFila([
            { label: 'Ver', icono: '👁', onclick: `window.verOC(${oc.id})` },
            { label: 'PDF', icono: '📄', onclick: `window.imprimirOC(${oc.id})` },
            oc.es_importacion && !oc.carpeta_importacion_id ? { label: 'Completar PI', icono: '📝', onclick: `window.completarProformaOC(${oc.id})` } : null,
            oc.es_importacion
              ? (oc.status === 'borrador' ? { label: 'Confirmar Proforma', icono: '✅', onclick: `window.confirmarProformaOC(${oc.id})` } : null)
              : (['borrador', 'parcial'].includes(oc.status || 'borrador') ? { label: oc.status === 'parcial' ? 'Facturar saldo' : 'Facturar', icono: '🧾', onclick: `window.facturarOC(${oc.id})` } : null)
          ])}</td>
        </tr>
      `
    }

    html += agrupadoOC
      ? _ocHtmlAgrupado(listaOC, estOC.grupos, _ocFilaHTML)
      : ordenes.map(_ocFilaHTML).join('')

    html += '</tbody></table>' + paginador
    container.innerHTML = html
  } catch (error) {
    console.error('Error en renderOrdenes:', error)
    showToast('Error al cargar las órdenes', 'danger')
  }
}

window.cambiarPaginaOrdenes = async function (delta) {
  _ocPagina += delta
  if (_ocPagina < 1) _ocPagina = 1
  await renderOrdenes()  // pide solo los 50 de la nueva página al servidor
}

let _ocEditId = null          // OC abierta en el modal (null = OC nueva)
let _ocDetalleIdsOrig = []    // ids de detalle al abrir, para sincronizar al guardar
// Copia de las líneas tal como estaban al ABRIR: sirve para saber si de verdad
// cambiaron cantidades/precios antes de exigir las validaciones de la CI
// (2026-12-30). Sin esto, guardar la OC sin tocar líneas pediría permiso igual.
let _ocDetallesOrig = []

/** Una OC se puede editar mientras no haya generado compra ni carpeta. */
function _ocEditable(oc) {
  if (oc.carpeta_importacion_id) return { ok: false, motivo: 'ya tiene carpeta de importación' }
  if (!oc.es_importacion && oc.status === 'confirmado') return { ok: false, motivo: 'ya está facturada por completo' }   // parcial = editable (con saldo)
  if (oc.status === 'anulado' || oc.status === 'cancelado') return { ok: false, motivo: 'está anulada' }
  return { ok: true }
}

/** Marca (o no) los botones de la tabla de productos según el modo del modal. */
function _ocAplicarModoTabla() {
  const lectura = document.getElementById('modal-nueva-oc')?.dataset.modo === 'lectura'
  document.querySelectorAll('#tabla-detalle-nueva-oc [data-fila-acc]').forEach(e => { e.style.display = lectura ? 'none' : '' })
}

window.verOC = async function (id) {
  try {
    const oc = await getOrderCompraById(id)
    if (!oc) { showToast('Orden no encontrada', 'warning'); return }
    const detalles = await getOrderCompraDetalles(id) || []
    const items = await getItems() || []
    const mapa = {}; for (const it of items) mapa[it.id] = it

    _ocEditId = id; window._ocIdActual = id
    _ocCompraOrigenId = null
    _ocDetalleIdsOrig = detalles.map(d => d.id)
    _ocDetallesOrig = (detalles || []).map(d => ({
      id: d.id, item_id: d.item_id,
      cantidad: parseFloat(d.cantidad || 0),
      precio_unitario: parseFloat(d.precio_unitario || 0)
    }))
    const form = document.getElementById('formNewOC'); if (form) form.reset()
    const set = (k, val) => { const e = document.getElementById(k); if (e) e.value = val ?? '' }

    const sel = document.getElementById('ocProveedor')
    if (sel) { sel.value = String(oc.contact_id || ''); refrescarBuscador(sel) }
    if (typeof window._onCambiarProveedorOC === 'function') window._onCambiarProveedorOC()
    set('ocMoneda', oc.currency || 'PEN'); set('ocFecha', oc.fecha); set('ocTipoPago', oc.tipo_pago || 'credito')
    const chk = document.getElementById('ocEsImportacion'); if (chk) chk.checked = !!oc.es_importacion
    window.ocToggleImportacion()
    if (oc.es_importacion) {
      set('ocNumeroProforma', oc.numero_proforma_proveedor); set('ocIncoterm', oc.incoterm || 'CIF'); set('ocMarca', oc.marca)
      set('ocPuertoEmbarque', oc.puerto_embarque); set('ocPuertoDestino', oc.puerto_destino); set('ocPaisOrigen', oc.pais_origen)
      set('ocFleteEstimado', oc.flete_estimado || ''); set('ocSeguroEstimado', oc.seguro_estimado || '')
      set('ocAnticipoPct', oc.anticipo_porcentaje); set('ocToleranciaPct', oc.tolerancia_porcentaje)
      set('ocDiasValidezAnticipo', oc.dias_validez_anticipo); set('ocDiasEmbarque', oc.dias_embarque)
      set('ocEntregaPactada', oc.entrega_pactada); set('ocDiasSaldoBL', oc.dias_saldo_desde_bl); set('ocValidezOferta', oc.validez_oferta)
      window.ocOnIncoterm()
    }

    detallesOCEnCreacion = detalles.map(d => {
      const cant = parseFloat(d.cantidad) || 0, precio = parseFloat(d.precio_unitario) || 0
      const it = mapa[d.item_id], sub = parseFloat(d.subtotal) || 0
      const bruto = cant * precio
      return {
        _id: d.id, item_id: d.item_id,
        nombre: it ? (it.sku ? `(${it.sku}) ${it.nombre || it.name}` : (it.nombre || it.name)) : `Item #${d.item_id}`,
        cantidad: cant, unidad_medida: d.unidad_medida || 'KG',
        peso_neto: d.peso_neto ?? null, peso_bruto: d.peso_bruto ?? null, bultos: d.bultos ?? null,
        partida_arancelaria: d.partida_arancelaria ?? null,
        precio_unitario: precio,
        descuento: bruto > 0 ? Math.max(0, Math.round((1 - sub / bruto) * 10000) / 100) : 0,
        igv_porcentaje: parseFloat(d.igv_porcentaje) || 0,
        subtotal: sub, igv_monto: parseFloat(d.igv_monto) || 0, total: parseFloat(d.total) || 0
      }
    })
    _renderTablaDetalleOC()
    window.ocCalcularAnticipo()

    const ed = _ocEditable(oc)
    const bEd = document.getElementById('btnEditarOC')
    if (bEd) { bEd.disabled = !ed.ok; bEd.title = ed.ok ? '' : 'No editable: ' + ed.motivo }
    const t = document.getElementById('ocTituloModal'); if (t) t.textContent = `Orden de Compra ${oc.numero || '#' + oc.id}`
    window.aplicarModoVerEditar('modal-nueva-oc', true)
    _ocAplicarModoTabla()
    window.openModal('modal-nueva-oc')
  } catch (error) {
    console.error('Error en verOC:', error)
    showToast('Error al ver la orden', 'danger')
  }
}

window.ocHabilitarEdicion = function () {
  window.aplicarModoVerEditar('modal-nueva-oc', false)
  if (document.getElementById('ocEsImportacion')?.checked) window.ocOnIncoterm()   // respeta flete/seguro bloqueados por incoterm
  _ocAplicarModoTabla()
}

/** Cancelar: descarta cambios (OC existente → vuelve a lectura; nueva → cierra). */
window.ocCancelarEdicion = function () {
  if (_ocEditId) window.verOC(_ocEditId)
  else window.closeModal('modal-nueva-oc')
}

/**
 * Confirmar una PROFORMA (OC de importación): solo cambia el estado. NO crea
 * compra ni stock: la compra nace con el Commercial Invoice cuando embarcan.
 * Con la PI confirmada ya se puede abrir la carpeta (Importaciones → Nueva carpeta).
 */
window.confirmarProformaOC = async function (id) {
  try {
    const oc = await getOrderCompraById(id)
    if (!oc) { showToast('Proforma no encontrada', 'warning'); return }
    if (oc.status === 'confirmado') { showToast('Esta Proforma ya está confirmada', 'warning'); return }
    if (!confirm(`¿Confirmar la Proforma ${oc.numero_proforma_proveedor || oc.numero}?\n\nQueda aceptada con el proveedor. No crea compra ni mueve stock.`)) return
    const ok = await updateOrderCompra(id, { status: 'confirmado' })
    if (!ok) { showToast('No se pudo confirmar la Proforma', 'danger'); return }
    showToast('Proforma confirmada. Ya puedes abrir su carpeta en Importaciones.', 'success')
    await renderOrdenes()
  } catch (e) {
    console.error('confirmarProformaOC:', e)
    showToast('Error al confirmar la Proforma', 'danger')
  }
}

/**
 * Generar la Proforma (PI) de una compra de importación ya registrada
 * (caso histórico, ej. carpeta 8). Abre el formulario de OC con los datos y
 * las líneas de la compra; al guardar, la compra queda enlazada a la PI
 * (compras.orden_compra_id) y la PI aparece en "Nueva carpeta".
 * No guarda nada hasta que el usuario pulse Guardar.
 */
let _ocCompraOrigenId = null

// ─── Completar una Proforma ya guardada (datos que la PI no traía) ──────────
const CAMPOS_COMPLETAR_PI = [
  ['cpMarca', 'marca', 'Marca', 'text'], ['cpPuertoEmb', 'puerto_embarque', 'Puerto de embarque', 'text'],
  ['cpPuertoDest', 'puerto_destino', 'Puerto de destino', 'text'], ['cpPais', 'pais_origen', 'País de origen', 'text'],
  ['cpAnticipo', 'anticipo_porcentaje', 'Anticipo (%)', 'number'], ['cpTolerancia', 'tolerancia_porcentaje', 'Tolerancia cantidad (%)', 'number'],
  ['cpDiasAnt', 'dias_validez_anticipo', 'Plazo para pagar el anticipo (días)', 'number'], ['cpDiasEmb', 'dias_embarque', 'Plazo de embarque (días desde el anticipo)', 'number'],
  ['cpEntrega', 'entrega_pactada', 'Entrega pactada (ej. JULIO 2026)', 'text'], ['cpDiasSaldo', 'dias_saldo_desde_bl', 'Saldo: días desde el B/L', 'number'],
  ['cpValidez', 'validez_oferta', 'Validez de la oferta (hasta)', 'date']
]
let _cpOcId = null

window.completarProformaOC = async function (id) {
  const oc = await getOrderCompraById(id)
  if (!oc) { showToast('Proforma no encontrada', 'warning'); return }
  _cpOcId = id
  if (!document.getElementById('modal-completar-pi')) {
    document.body.insertAdjacentHTML('beforeend', `
    <div id="modal-completar-pi" class="modal">
      <div class="modal-content" style="max-width:820px; max-height:90vh; overflow-y:auto;">
        <div class="modal-header"><h3 class="modal-title" id="cpTitulo">Completar Proforma</h3>
          <button class="modal-close" onclick="closeModal('modal-completar-pi')">✕</button></div>
        <div style="padding:16px 20px;">
          <small style="display:block; margin-bottom:12px; color:var(--text-secondary);">Todo es opcional: llena solo lo que ya sepas. El flete y el seguro de una PI CIF se registran en el Commercial Invoice.</small>
          <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:10px;">
            ${CAMPOS_COMPLETAR_PI.map(([i, , l, t]) => `<div class="form-group"><label>${l}</label><input type="${t}" id="${i}" ${t === 'number' ? 'step="1" min="0"' : ''}></div>`).join('')}
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="closeModal('modal-completar-pi')">Cancelar</button>
          <button class="btn btn-primary" onclick="window.conCarga(this, window.guardarCompletarPI)">💾 Guardar</button>
        </div>
      </div>
    </div>`)
  }
  document.getElementById('cpTitulo').textContent = `Completar Proforma ${oc.numero_proforma_proveedor || oc.numero}`
  for (const [i, c] of CAMPOS_COMPLETAR_PI) document.getElementById(i).value = oc[c] ?? ''
  window.openModal('modal-completar-pi')
}

window.guardarCompletarPI = async function () {
  try {
    const oc = await getOrderCompraById(_cpOcId)
    const datos = {}
    for (const [i, c, , t] of CAMPOS_COMPLETAR_PI) {
      const val = document.getElementById(i).value.trim()
      datos[c] = val === '' ? null : (t === 'number' ? parseFloat(val) : val)
    }
    const err = _validarCamposPI({ ...datos, incoterm: oc.incoterm }, oc.fecha)
    if (err) { showToast(err, 'warning'); return }
    let ok = await updateOrderCompra(_cpOcId, datos)
    if (!ok) {   // sin el SQL 99 las 3 columnas nuevas no existen: guardar el resto
      const reducido = { ...datos }; for (const k of ['entrega_pactada', 'dias_saldo_desde_bl', 'validez_oferta']) delete reducido[k]
      ok = await updateOrderCompra(_cpOcId, reducido)
      if (ok) showToast('Guardado, pero faltan 3 campos del SQL 99 (entrega, saldo, validez). Córrelo y vuelve a completar.', 'warning')
    }
    if (!ok) { showToast('No se pudo guardar', 'danger'); return }
    window.closeModal('modal-completar-pi')
    showToast('Proforma actualizada', 'success')
    await renderOrdenes()
  } catch (e) { console.error(e); showToast('Error al guardar la Proforma', 'danger') }
}

/** Abrir el formulario de OC en blanco (descarta cualquier compra de origen pendiente). */
window.ocNueva = function () {
  _ocCompraOrigenId = null
  _ocEditId = null
  detallesOCEnCreacion = []
  const form = document.getElementById('formNewOC'); if (form) form.reset()
  const t = document.getElementById('ocTituloModal'); if (t) t.textContent = 'Nueva Orden de Compra'
  window.aplicarModoVerEditar('modal-nueva-oc', false)
  _renderTablaDetalleOC()
  window.openModal('modal-nueva-oc')
}

window.ocDesdeCompra = async function (compraId) {
  try {
    const compra = await getCompraById(compraId)
    if (!compra) { showToast('Compra no encontrada', 'warning'); return }
    if (compra.orden_compra_id) { showToast('Esta compra ya tiene su Proforma', 'warning'); return }
    const detalles = (await getCompraDetalles(compraId)) || []
    if (!detalles.length) { showToast('La compra no tiene detalle', 'warning'); return }

    _ocEditId = null
    { const t = document.getElementById('ocTituloModal'); if (t) t.textContent = 'Nueva Orden de Compra' }
    window.aplicarModoVerEditar('modal-nueva-oc', false)
    window.openModal('modal-nueva-oc')
    const form = document.getElementById('formNewOC'); if (form) form.reset()

    const sel = document.getElementById('ocProveedor')
    if (sel) { sel.value = String(compra.contact_id || ''); refrescarBuscador(sel) }
    if (typeof window._onCambiarProveedorOC === 'function') window._onCambiarProveedorOC()
    const set = (id, val) => { const e = document.getElementById(id); if (e && val != null) e.value = val }
    set('ocMoneda', compra.currency || 'USD')
    set('ocFecha', compra.fecha_emision || compra.fecha)
    set('ocTipoPago', compra.tipo_pago || 'credito')
    const chk = document.getElementById('ocEsImportacion'); if (chk) chk.checked = true
    window.ocToggleImportacion()

    const items = await getItems()
    const mapa = {}; for (const i of items || []) mapa[i.id] = i
    detallesOCEnCreacion = detalles.map(d => {
      const cant = parseFloat(d.cantidad) || 0
      const precio = parseFloat(d.precio_unitario) || 0
      const sub = parseFloat(d.subtotal) || cant * precio
      const it = mapa[d.item_id]
      return {
        item_id: d.item_id,
        nombre: it ? (it.sku ? `(${it.sku}) ${it.nombre}` : it.nombre) : `Item #${d.item_id}`,
        cantidad: cant, unidad_medida: d.unidad_medida || 'KG',
        peso_neto: cant, peso_bruto: null, bultos: null, partida_arancelaria: null,
        precio_unitario: precio, igv_porcentaje: 0,
        subtotal: parseFloat(sub.toFixed(2)), igv_monto: 0, total: parseFloat(sub.toFixed(2))
      }
    })
    _renderTablaDetalleOC()
    window.ocCalcularAnticipo()
    _ocCompraOrigenId = compraId
    showToast('Completa N° de PI, incoterm y anticipo de la Proforma y guarda. La compra quedará enlazada.', 'info')
  } catch (e) {
    console.error('ocDesdeCompra:', e)
    showToast('No se pudo preparar la Proforma desde la compra', 'danger')
  }
}

/**
 * Confirmar OC (2026-11-11): ya no hay modal propio. Abre el modal de Nueva
 * Compra (Mercadería) con los datos de la OC; el N° de comprobante lo escribe
 * el usuario (obligatorio). Al guardar se crea la compra enlazada
 * (compras.orden_compra_id) y la OC pasa a 'confirmado'. El stock entra por la
 * Guía de Remisión (lote/partida se piden allí). Ver compra-nueva.js.
 */
window.confirmarOC = async function (id) {
  try {
    await window.abrirNuevaCompraDesdeOC(id)
  } catch (error) {
    console.error('Error en confirmarOC:', error)
    showToast(error.message || 'Error al abrir confirmación de OC', 'danger')
  }
}

/**
 * Crea la Cuenta por Pagar de una compra recién registrada — SOLO si es
 * comprobante '01' (factura nacional) o '91' (Comprobante de Pago No
 * Domiciliado — invoice de proveedor extranjero, usado en compras de
 * importación registradas directamente en este módulo, no en costeo-
 * importaciones.js). Boleta ('03') queda fuera a propósito: no da derecho a
 * crédito fiscal de IGV (Art. 19° Ley IGV / Reglamento de Comprobantes de
 * Pago), así que Compras no la acepta como comprobante de compra.
 * Espejo exacto de lo que ventas.js hace con cuentas_cobrar al facturar. Se
 * llama justo después de addCompra() en los 4 flujos que registran una
 * compra. Las Guías (de Remisión) NUNCA llaman esto — solo mueven stock, no
 * generan ni tocan CxP.
 * No lanza si falla: la compra ya quedó registrada, no tiene sentido
 * abortar todo el flujo por un problema en la CxP (se avisa y sigue).
 *
 * @param {object} crono  cronograma leído de leerCronograma() (opcional). Si
 *   viene con cuotas, la fecha de vencimiento de la CxP es la de la ÚLTIMA
 *   cuota y se generan las filas en cuotas_pagar. Los flujos que aún no
 *   tienen editor de cronograma (servicio, importación masiva) simplemente
 *   no lo pasan y quedan igual que antes (fecha_vencimiento null).
 */
export async function _crearCuentaPagarSiFactura(compra, userId, crono = null) {
  if (!compra?.id || !['01', '02', '91'].includes(compra.tipo_comprobante)) return
  try {
    const fechaVenc = crono?.cuotas?.length
      ? crono.cuotas[crono.cuotas.length - 1].fecha_vencimiento
      : null
    const cxp = await addCuentaPagar({
      contact_id:         compra.contact_id,
      compra_id:          compra.id,
      tipo_comprobante:   compra.tipo_comprobante,
      serie:              compra.serie || null,
      numero_comprobante: compra.numero,
      fecha_emision:      compra.fecha_emision,
      fecha_vencimiento:  fechaVenc,
      moneda:             compra.currency || 'PEN',
      tipo_cambio:        parseFloat(compra.tipo_cambio) || 1,
      // RH con retención de 4ta: lo que se le debe al proveedor es el NETO (la retención va a SUNAT)
      monto_total:        (compra.tipo_comprobante === '02' && compra.neto_pagado != null) ? parseFloat(compra.neto_pagado) : (parseFloat(compra.total) || 0),
      monto_pagado:       0,
      estado:             'pendiente',
      termino_pago_id:         crono?.terminoId ?? null,
      cronograma_personalizado: !!crono?.personalizado,
      ...espejoCxP(compra),   // detracción (SQL 157): la CxP queda por el TOTAL y muestra la detracción pendiente
      created_by:         userId
    })

    // Cuotas: el cronograma real. Si falla alguna, la compra NO se revierte
    // — el comprobante ya está registrado; las cuotas se pueden regenerar
    // después desde Cuentas x Pagar.
    if (crono?.cuotas?.length && cxp?.id) await _guardarCuotasDeCxP(cxp.id, crono)

    return cxp
  } catch (e) {
    console.warn('Compra registrada pero la Cuenta por Pagar falló:', e.message)
    showToast('Compra registrada ⚠️ no se pudo crear la Cuenta por Pagar: ' + e.message, 'warning')
  }
}

/** Guarda el cronograma como cuotas de la CxP recién creada (espejo de ventas.js). */
async function _guardarCuotasDeCxP(cxpId, crono) {
  if (!cxpId || !crono?.cuotas?.length) return
  for (const c of crono.cuotas) {
    try {
      await addCuotaPagar({
        cxp_id: cxpId,
        numero_cuota: c.numero_cuota,
        fecha_vencimiento: c.fecha_vencimiento,
        monto: parseFloat(c.monto.toFixed(2)),
        monto_pagado: 0,
        estado: 'pendiente',
        hito: c.hito || null
      })
    } catch (e) {
      console.warn(`Cuota ${c.numero_cuota} no se pudo crear:`, e.message)
      showToast(`⚠️ La cuota ${c.numero_cuota} no se guardó: ${e.message}`, 'warning')
    }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// OC DE IMPORTACIÓN (Proforma Invoice)
// ════════════════════════════════════════════════════════════════════════════
// El INCOTERM manda: con CIF/CFR/DAP el precio del proveedor ya incluye el
// flete (y el seguro), así que cargarlos otra vez en el costeo los cuenta dos
// veces. Con FOB/FCA/EXW sí son costo aparte. El modal lo impone solo.
const INCOTERMS_CON_FLETE_INCLUIDO = ['CIF', 'CFR', 'CIP', 'CPT', 'DAP', 'DDP']

export const incotermIncluyeFlete = i => INCOTERMS_CON_FLETE_INCLUIDO.includes(String(i || '').toUpperCase())

/** Campos que solo existen después de correr el SQL 93. */
const CAMPOS_OC_SQL93 = ['puerto_destino', 'tolerancia_porcentaje', 'dias_validez_anticipo', 'dias_embarque', 'marca',
  // SQL 99
  'entrega_pactada', 'dias_saldo_desde_bl', 'validez_oferta']

window.ocToggleImportacion = function () {
  const esImp = !!document.getElementById('ocEsImportacion')?.checked
  const sec = document.getElementById('ocSeccionImportacion')
  if (sec) sec.style.display = esImp ? '' : 'none'

  // La factura del exterior no lleva IGV peruano: el IGV de la importación
  // se paga con la DAM, no en la factura del proveedor.
  const igv = document.getElementById('newDetalleOCIGV')
  if (igv && esImp) igv.value = '0'

  const grupoDet = document.getElementById('ocDetalleGrupoImportacion')
  if (grupoDet) grupoDet.style.display = esImp ? 'grid' : 'none'

  if (esImp) window.ocOnIncoterm()
}

window.ocOnIncoterm = function () {
  const inc = document.getElementById('ocIncoterm')?.value || 'CIF'
  const incluido = incotermIncluyeFlete(inc)
  const flete = document.getElementById('ocFleteEstimado')
  const seguro = document.getElementById('ocSeguroEstimado')
  const aviso = document.getElementById('ocFleteAviso')

  for (const el of [flete, seguro]) {
    if (!el) continue
    el.disabled = incluido
    if (incluido) el.value = ''
    el.style.opacity = incluido ? '0.5' : ''
  }
  if (aviso) {
    aviso.textContent = incluido
      ? `${inc}: el precio YA incluye flete y seguro — no se cargan aparte. El desglose FOB / flete / seguro se registra después en el Commercial Invoice.`
      : `${inc}: el flete y el seguro son costo aparte y se registran en el ledger de la carpeta.`
    aviso.style.color = incluido ? 'var(--color-warning)' : 'var(--text-secondary)'
  }
  window.ocCalcularAnticipo()
}

window.ocCalcularAnticipo = function () {
  const pct = parseFloat(document.getElementById('ocAnticipoPct')?.value || 0)
  const total = (detallesOCEnCreacion || []).reduce((t, d) => t + (parseFloat(d.total) || 0), 0)
  const el = document.getElementById('ocAnticipoMonto')
  if (!el) return
  const moneda = document.getElementById('ocMoneda')?.value || 'USD'
  el.textContent = total && pct ? `Anticipo: ${moneda} ${formatNumber(total * pct / 100, 2)}` : ''
}

/** Lee los campos de importación del modal. */
function _datosImportacionOC() {
  const v = id => { const e = document.getElementById(id); return e && e.value ? String(e.value).trim() : '' }
  const n = id => { const x = parseFloat(v(id)); return Number.isFinite(x) ? x : null }
  if (!document.getElementById('ocEsImportacion')?.checked) return { es_importacion: false }
  return {
    es_importacion: true,
    numero_proforma_proveedor: v('ocNumeroProforma') || null,
    incoterm: v('ocIncoterm') || null,
    puerto_embarque: v('ocPuertoEmbarque') || null,
    pais_origen: v('ocPaisOrigen') || null,
    flete_estimado: n('ocFleteEstimado') || 0,
    seguro_estimado: n('ocSeguroEstimado') || 0,
    anticipo_porcentaje: n('ocAnticipoPct'),
    // --- SQL 93 ---
    puerto_destino: v('ocPuertoDestino') || null,
    tolerancia_porcentaje: n('ocToleranciaPct'),
    dias_validez_anticipo: n('ocDiasValidezAnticipo'),
    dias_embarque: n('ocDiasEmbarque'),
    marca: v('ocMarca') || null,
    // --- SQL 99 ---
    entrega_pactada: v('ocEntregaPactada') || null,
    dias_saldo_desde_bl: n('ocDiasSaldoBL'),
    validez_oferta: v('ocValidezOferta') || null
  }
}

// Reglas de la PI: importaciones/pi-validaciones.js (compartidas con Ver/Editar PI)
const _validarCamposPI = validarCamposPI

/** Campos opcionales de la PI que quedaron vacíos (para avisar, no para bloquear). */
function _camposPIFaltantes(imp) {
  const f = []
  if (!imp.puerto_embarque) f.push('puerto de embarque')
  if (!imp.pais_origen) f.push('país de origen')
  if (imp.anticipo_porcentaje == null) f.push('% de anticipo')
  if (imp.dias_saldo_desde_bl == null) f.push('plazo del saldo')
  if (imp.dias_embarque == null && !imp.entrega_pactada) f.push('fecha/plazo de embarque')
  return f
}

window.guardarOC = async function () {
  try {
    const user = await getCurrentUser()
    if (!user) {
      showToast('Usuario no autenticado', 'danger')
      return
    }

    const supplierId = parseInt(document.getElementById('ocProveedor')?.value || 0)
    const fecha = document.getElementById('ocFecha')?.value || new Date().toISOString().split('T')[0]
    const moneda = document.getElementById('ocMoneda')?.value || 'PEN'
    const tipoPago = document.getElementById('ocTipoPago')?.value || 'credito'

    if (!supplierId) {
      showToast('Selecciona un proveedor', 'warning')
      return
    }

    if (!detallesOCEnCreacion || detallesOCEnCreacion.length === 0) {
      showToast('Agrega al menos un producto', 'warning')
      return
    }

    const imp = _datosImportacionOC()
    if (imp.es_importacion) {
      if (!imp.numero_proforma_proveedor) {
        showToast('Falta el N° de proforma del proveedor (ej. NY 2491)', 'warning'); return
      }
      if (!imp.incoterm) { showToast('Elige el incoterm de la proforma', 'warning'); return }
      const errPI = _validarCamposPI(imp, fecha)
      if (errPI) { showToast(errPI, 'warning'); return }
      // La misma PI del mismo proveedor no se registra dos veces.
      const yaExiste = (await getOrderCompras() || []).find(o => o.es_importacion && o.contact_id === supplierId &&
        o.id !== _ocEditId && String(o.numero_proforma_proveedor || '').trim().toUpperCase() === imp.numero_proforma_proveedor.toUpperCase())
      if (yaExiste) { showToast(`Ya existe la proforma ${imp.numero_proforma_proveedor} de este proveedor (OC ${yaExiste.numero || yaExiste.id})`, 'warning'); return }
      const sinPeso = detallesOCEnCreacion.filter(d => !(parseFloat(d.peso_neto) > 0))
      if (sinPeso.length) {
        if (!confirm(`${sinPeso.length} linea(s) sin peso neto.\n\nSin peso, el flete y los gastos fisicos no se pueden prorratear por kilo.\n\n¿Guardar igual?`)) return
      }
    }

    // Calcular totales
    let totalSubtotal = 0
    let totalIGV = 0
    let totalMonto = 0

    detallesOCEnCreacion.forEach(detalle => {
      totalSubtotal += detalle.subtotal
      totalIGV += detalle.igv_monto
      totalMonto += detalle.total
    })

    // ── EDICIÓN de una OC existente: actualiza cabecera y sincroniza líneas ──
    if (_ocEditId) {
      const id = _ocEditId
      const actual = await getOrderCompraById(id)
      const ed = actual ? _ocEditable(actual) : { ok: false, motivo: 'no existe' }
      if (!ed.ok) { showToast('No se puede editar: ' + ed.motivo, 'warning'); return }
      // OC con facturas (parcial): ninguna línea puede quedar por debajo de lo ya facturado
      if (!actual.es_importacion) {
        const { lineas: lOC, porLinea } = await facturacionOC(id)
        for (const l of lOC) {
          const f = porLinea[l.id] || 0
          if (f <= 0.005) continue
          const nueva = detallesOCEnCreacion.find(d => d._id === l.id)
          if (!nueva) { showToast(`Una línea ya tiene ${formatNumber(f)} facturado: no se puede quitar de la OC (usa «Retirar saldo» al facturar).`, 'warning', 7000); return }
          if ((parseFloat(nueva.cantidad) || 0) < f - 0.005) { showToast(`«${nueva.nombre}»: la cantidad no puede ser menor a lo ya facturado (${formatNumber(f)}).`, 'warning', 7000); return }
        }
      }
      const cab = {
        contact_id: supplierId, fecha, currency: moneda, tipo_pago: tipoPago,
        cantidad_total: detallesOCEnCreacion.reduce((t, d) => t + d.cantidad, 0),
        total_subtotal: totalSubtotal, total_igv: totalIGV, total_oc: totalMonto,
        ...imp
      }
      if (!imp.es_importacion) Object.assign(cab, { numero_proforma_proveedor: null, incoterm: null })
      let okCab = await updateOrderCompra(id, cab)
      if (!okCab) {   // columnas SQL 93/99 ausentes: reintento reducido
        const red = { ...cab }; for (const c of CAMPOS_OC_SQL93) delete red[c]
        okCab = await updateOrderCompra(id, red)
        if (okCab) showToast('Guardada, pero faltan columnas de los SQL 93/99 (plazos, entrega, validez).', 'warning')
      }
      if (!okCab) { showToast('No se pudo actualizar la OC', 'danger'); return }
      // ── ¿Se pueden tocar las líneas? (2026-12-30) ────────────────────────
      // Va ANTES de escribir una sola línea. Si la Comercial Invoice de esta
      // OC ya está registrada, cambiar los kg aquí las dejaría descuadradas y
      // el stock que entró por la guía se quedaría con las cantidades viejas.
      // El anticipo NO bloquea: su % es referencial y solo deja aviso.
      {
        const lineasCambiaron = detallesOCEnCreacion.some(d => {
          if (!d._id) return true                       // línea nueva
          const orig = (_ocDetallesOrig || []).find(o => o.id === d._id)
          if (!orig) return true
          return Math.abs(parseFloat(orig.cantidad || 0) - parseFloat(d.cantidad || 0)) > 0.0001 ||
                 Math.abs(parseFloat(orig.precio_unitario || 0) - parseFloat(d.precio_unitario || 0)) > 0.000001 ||
                 orig.item_id !== d.item_id
        }) || _ocDetalleIdsOrig.some(oid => !detallesOCEnCreacion.some(d => d._id === oid))

        if (lineasCambiaron) {
          const v = await validarEdicionLineasOC(id, actual)
          if (v.bloqueos.length) {
            showToast(textoValidacionOC(v), 'danger', 16000)
            return
          }
          if (v.avisos.length && !confirm(textoValidacionOC(v) + '\n\n¿Continuar con la corrección?')) return
        }
      }

      const filaDe = d => ({
        item_id: d.item_id, cantidad: d.cantidad, precio_unitario: d.precio_unitario, unidad_medida: d.unidad_medida,
        peso_neto: d.peso_neto ?? null, peso_bruto: d.peso_bruto ?? null, bultos: d.bultos ?? null,
        partida_arancelaria: d.partida_arancelaria ?? null, igv_porcentaje: d.igv_porcentaje,
        subtotal: d.subtotal, igv_monto: d.igv_monto, total: d.total
      })
      let fallos = 0
      const conservados = new Set(detallesOCEnCreacion.filter(d => d._id).map(d => d._id))
      for (const d of detallesOCEnCreacion) {
        const r = d._id ? await updateOrderCompraDetalle(d._id, filaDe(d)) : await addOrderCompraDetalle({ orden_compra_id: id, ...filaDe(d) })
        if (!r) fallos++
      }
      for (const oid of _ocDetalleIdsOrig) if (!conservados.has(oid)) { if (!(await deleteOrderCompraDetalle(oid))) fallos++ }
      if (!actual.es_importacion) { try { await recalcularEstadoOC(id) } catch (_) {} }
      showToast(fallos ? `OC actualizada con ${fallos} línea(s) con error. Revisa y vuelve a guardar.` : 'Orden de Compra actualizada', fallos ? 'warning' : 'success')
      await renderOrdenes()
      await window.verOC(id)
      return
    }

    // 1. Crear OC principal (sin detalles de productos)
    const idPrevio = await getOrderCompras().then(ocs => ocs.length > 0 ? Math.max(...ocs.map(o => o.id)) + 1 : 1)

    const ocPrincipal = {
      numero: `OC-${idPrevio}`,
      contact_id: supplierId,
      fecha: fecha,
      currency: moneda,
      tipo_pago: tipoPago,
      status: 'borrador',
      cantidad_total: detallesOCEnCreacion.reduce((sum, d) => sum + d.cantidad, 0),
      total_subtotal: totalSubtotal,
      total_igv: totalIGV,
      total_oc: totalMonto,
      ...imp
    }

    let ocGuardada = await addOrderCompra(ocPrincipal)

    // Los campos del SQL 93 pueden no existir todavia: si la BD los rechaza,
    // se reintenta sin ellos y se avisa, en vez de perder la OC entera.
    if (!ocGuardada || !ocGuardada.id) {
      const msg = ultimoErrorInsert()?.mensaje || ''
      if (/column|columna/i.test(msg) && CAMPOS_OC_SQL93.some(c => msg.includes(c))) {
        const reducido = { ...ocPrincipal }
        for (const c of CAMPOS_OC_SQL93) delete reducido[c]
        ocGuardada = await addOrderCompra(reducido)
        if (ocGuardada?.id) {
          showToast('OC creada, pero faltan campos del SQL 93 (puerto destino, tolerancia, plazos). Corre assets/sql/93 y vuelve a editarla.', 'warning')
        }
      }
    }
    if (!ocGuardada || !ocGuardada.id) {
      showToast('Error al crear la orden de compra: ' + (ultimoErrorInsert()?.mensaje || 'revisa la consola'), 'danger')
      return
    }

    // 2. Guardar cada detalle asociado a la OC
    for (const detalle of detallesOCEnCreacion) {
      const detalleOC = {
        orden_compra_id: ocGuardada.id,
        item_id: detalle.item_id,
        cantidad: detalle.cantidad,
        precio_unitario: detalle.precio_unitario,
        unidad_medida: detalle.unidad_medida,
        peso_neto: detalle.peso_neto ?? null,
        peso_bruto: detalle.peso_bruto ?? null,
        bultos: detalle.bultos ?? null,
        partida_arancelaria: detalle.partida_arancelaria ?? null,
        igv_porcentaje: detalle.igv_porcentaje,
        subtotal: detalle.subtotal,
        igv_monto: detalle.igv_monto,
        total: detalle.total
      }

      const resultadoDetalle = await addOrderCompraDetalle(detalleOC)
      if (!resultadoDetalle) {
        showToast('Error al guardar un detalle de la orden', 'warning')
        // Continuamos con los demás detalles
      }
    }

    // Proforma generada desde una compra: enlazarlas (compras.orden_compra_id)
    if (_ocCompraOrigenId) {
      const enlazado = await updateCompra(_ocCompraOrigenId, { orden_compra_id: ocGuardada.id })
      if (!enlazado) showToast('Proforma creada, pero no se pudo enlazar con la compra. Revisa el SQL 92.', 'warning')

      // 2026-12-21 · La carpeta también tiene que apuntar a la PI.
      // Caso real (carpeta 6): la carpeta nació de un CI SIN proforma, así que
      // `carpetas_importacion.orden_compra_id` quedó NULL. Después se generó la
      // PI con «Generar Proforma (PI)», que solo enlazaba la COMPRA — y la
      // Hoja de costeo busca la PI justamente por `carpeta.orden_compra_id`
      // (ver modeloHojaCosteo), así que seguía mostrando "—" aunque la PI
      // existiera y estuviera confirmada.
      // Se busca la carpeta por los dos caminos posibles: la que la compra
      // declara (compras.carpeta_importacion_id) o la que nació de esa compra
      // (carpetas_importacion.compra_origen_id).
      try {
        const compraOrigen = await getCompraById(_ocCompraOrigenId)
        let carpeta = compraOrigen?.carpeta_importacion_id
          ? ((await query('carpetas_importacion', { id: compraOrigen.carpeta_importacion_id })) || [])[0]
          : null
        if (!carpeta) carpeta = ((await query('carpetas_importacion', { compra_origen_id: _ocCompraOrigenId })) || [])[0]
        if (carpeta && !carpeta.orden_compra_id) {
          const ok = await updateRecord('carpetas_importacion', carpeta.id, { orden_compra_id: ocGuardada.id })
          if (ok) showToast(`PI enlazada a la carpeta ${carpeta.numero_carpeta || carpeta.id} ✅`, 'success')
          else showToast('La PI se creó pero no se pudo enlazar a su carpeta de importación', 'warning')
        }
      } catch (e) {
        console.warn('No se pudo enlazar la PI a la carpeta:', e)
      }

      _ocCompraOrigenId = null
      if (typeof renderCompras === 'function') renderCompras()
    }

    if (imp.es_importacion) {
      const falt = _camposPIFaltantes(imp)
      showToast('Proforma creada. Confírmala para poder abrir su carpeta.' +
        (falt.length ? ` Quedó en blanco: ${falt.join(', ')} (se completa con «Completar PI» o con el CI).` : ''), falt.length ? 'info' : 'success')
    } else showToast('Orden de Compra creada exitosamente', 'success')
    window.closeModal('modal-nueva-oc')
    _ocEditId = null
    _ocCompraOrigenId = null
    detallesOCEnCreacion = []
    await renderOrdenes()
    const form = document.getElementById('formNewOC')
    if (form) form.reset()
    document.getElementById('tabla-detalle-nueva-oc').innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin productos agregados</p>'
  } catch (error) {
    console.error('Error en guardarOC:', error)
    showToast('Error al crear la orden de compra', 'danger')
  }
}

// ============================================================================
// DETALLES OC EN CREACIÓN - Array y funciones
// ============================================================================

let detallesOCEnCreacion = []
let _detalleOCEditIdx = null   // índice de la línea que se está editando (null = agregando)

window.abrirModalDetalleDesdeCrearOC = async function () {
  try {
    const supplierId = document.getElementById('ocProveedor')?.value || ''
    
    if (!supplierId || supplierId === '') {
      showToast('Primero debes seleccionar un proveedor', 'warning')
      return
    }

    // Cargar productos en el select
    await cargarItemsSelectDetalle()
    
    // Limpiar formulario
    _detalleOCEditIdx = null
    { const t = document.getElementById('tituloModalDetalleOC'); if (t) t.textContent = 'Agregar Producto a OC'; const b = document.getElementById('btnGuardarDetalleOC'); if (b) b.textContent = 'Agregar Producto' }
    document.getElementById('formNewDetalleOC').reset()
    document.getElementById('newDetalleOCDescuento').value = '0'

    // Importación: sin IGV peruano (se paga con la DAM) y con peso visible,
    // que es la base del prorrateo del flete y de los gastos físicos.
    const esImp = !!document.getElementById('ocEsImportacion')?.checked
    document.getElementById('newDetalleOCIGV').value = esImp ? '0' : '18'
    const grupoImp = document.getElementById('ocDetalleGrupoImportacion')
    if (grupoImp) grupoImp.style.display = esImp ? 'grid' : 'none'
    if (esImp) {
      // El peso neto suele ser la misma cantidad cuando se compra por kilo
      const unidad = document.getElementById('newDetalleOCUnidad')
      if (unidad && !unidad.value) unidad.value = 'KG'
    }

    // Actualizar campos calculados
    calcularDetalleOC()
    
    // Abrir modal
    window.openModal('modal-nuevo-detalle-oc')
  } catch (error) {
    console.error('Error en abrirModalDetalleDesdeCrearOC:', error)
    showToast('Error al abrir el formulario', 'danger')
  }
}

export async function cargarItemsSelectDetalle(targetId = 'newDetalleOCProducto') {
  try {
    const productos = await getItems()
    const select = document.getElementById(targetId)

    if (!select) return

    select.innerHTML = '<option value="">-- Selecciona un producto --</option>' +
      productos.map(p => `<option value="${p.id}">${p.sku ? '(' + _escCompras(p.sku) + ') ' : ''}${_escCompras(p.nombre || p.name || '')}</option>`).join('')
    refrescarBuscador(select)
  } catch (error) {
    console.error('Error en cargarItemsSelectDetalle:', error)
  }
}

window.calcularDetalleOC = function () {
  try {
    // Peso neto: con unidad KG es la misma cantidad (automático); con M o unidad hay que indicarlo
    {
      const pn = document.getElementById('newDetalleOCPesoNeto'), lbl = document.getElementById('lblDetalleOCPesoNeto'), ay = document.getElementById('ayudaDetalleOCPesoNeto')
      const esKg = (document.getElementById('newDetalleOCUnidad')?.value || 'KG') === 'KG'
      if (pn) {
        pn.readOnly = esKg
        if (esKg) pn.value = document.getElementById('newDetalleOCCantidad')?.value || ''
        if (lbl) lbl.textContent = esKg ? 'Peso neto (KG)' : 'Peso neto total de la línea (KG) *'
        if (ay) ay.textContent = esKg ? 'Igual a la cantidad (se compra por kilo).' : 'Cuánto pesa en total esta línea; sirve para repartir el flete.'
      }
    }
    const cantidad = parseFloat(document.getElementById('newDetalleOCCantidad')?.value || 0)
    const precio = parseFloat(document.getElementById('newDetalleOCPrecio')?.value || 0)
    const descuento = parseFloat(document.getElementById('newDetalleOCDescuento')?.value || 0)
    const igvPorcentaje = parseInt(document.getElementById('newDetalleOCIGV')?.value || 18)
    
    // Calcular subtotal
    let subtotal = cantidad * precio
    
    // Aplicar descuento
    if (descuento > 0) {
      subtotal = subtotal - (subtotal * (descuento / 100))
    }
    
    // Calcular IGV
    const igvMonto = (subtotal * igvPorcentaje) / 100
    
    // Calcular total
    const total = subtotal + igvMonto
    
    // Actualizar campos
    document.getElementById('newDetalleOCSubtotal').value = subtotal.toFixed(2)
    document.getElementById('newDetalleOCIGVMonto').value = igvMonto.toFixed(2)
    document.getElementById('newDetalleOCTotal').value = total.toFixed(2)
  } catch (error) {
    console.error('Error en calcularDetalleOC:', error)
  }
}

function _renderTablaDetalleOC() {
  const container = document.getElementById('tabla-detalle-nueva-oc')
  if (container) {
    if (!detallesOCEnCreacion || detallesOCEnCreacion.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin productos agregados</p>'
    } else {
      let html = `<table>
        <thead>
          <tr>
            <th>Producto</th><th>Cantidad</th><th>Unidad</th>
            <th style="text-align:right;">P. Unitario</th>
            <th style="text-align:right;">Subtotal</th>
            <th style="text-align:right;">IGV</th>
            <th style="text-align:right;">Total</th><th data-fila-acc></th>
          </tr>
        </thead>
        <tbody>`
      detallesOCEnCreacion.forEach((d, idx) => {
        html += `<tr>
          <td>${d.nombre || `Item #${d.item_id}`}</td>
          <td>${formatQty(d.cantidad)}</td>
          <td>${d.unidad_medida}</td>
          <td style="text-align:right;">${(parseFloat(d.precio_unitario) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</td>
          <td style="text-align:right;">${formatNumber(d.subtotal)}</td>
          <td style="text-align:right;">${formatNumber(d.igv_monto)}</td>
          <td style="text-align:right; font-weight:bold;">${formatNumber(d.total)}</td>
          <td style="white-space:nowrap;" data-fila-acc><button type="button" class="btn btn-small btn-secondary" onclick="window.editarDetalleOC(${idx})" title="Editar este producto">✏️</button> <button type="button" class="btn btn-small btn-danger" onclick="window.quitarDetalleOC(${idx})" title="Quitar">✕</button></td>
        </tr>`
      })
      html += '</tbody></table>'
      container.innerHTML = html
      _ocAplicarModoTabla()
    }
  }

  const totCant = detallesOCEnCreacion.reduce((s, d) => s + (parseFloat(d.cantidad) || 0), 0)
  const totSub  = detallesOCEnCreacion.reduce((s, d) => s + (parseFloat(d.subtotal) || 0), 0)
  const totMon  = detallesOCEnCreacion.reduce((s, d) => s + (parseFloat(d.total) || 0), 0)
  const elCant = document.getElementById('totalCantidadOC')
  const elSub  = document.getElementById('totalSubtotalOC')
  const elTot  = document.getElementById('totalMontOC')
  if (elCant) elCant.textContent = totCant.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (elSub)  elSub.textContent  = totSub.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (elTot)  elTot.textContent  = totMon.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

window.crearDetalleOC = function () {
  try {
    const sel    = document.getElementById('newDetalleOCProducto')
    const itemId = parseInt(sel?.value || 0)
    if (!itemId) { showToast('Selecciona un producto', 'warning'); return }

    const cantidad  = parseFloat(document.getElementById('newDetalleOCCantidad')?.value || 0)
    const unidad    = document.getElementById('newDetalleOCUnidad')?.value || 'KG'
    const precio    = parseFloat(document.getElementById('newDetalleOCPrecio')?.value || 0)
    const descuento = parseFloat(document.getElementById('newDetalleOCDescuento')?.value || 0)
    const igvPct    = parseInt(document.getElementById('newDetalleOCIGV')?.value || 18)

    if (cantidad <= 0 || precio <= 0) {
      showToast('Cantidad y precio deben ser mayores a 0', 'warning')
      return
    }

    let subtotal = cantidad * precio
    if (descuento > 0) subtotal -= subtotal * (descuento / 100)
    const igvMonto = (subtotal * igvPct) / 100
    const total = subtotal + igvMonto

    const numOrNull = id => { const x = parseFloat(document.getElementById(id)?.value); return Number.isFinite(x) ? x : null }

    const _lineaNueva = {
      item_id:         itemId,
      nombre:          sel?.selectedOptions[0]?.text || '',
      cantidad,
      unidad_medida:   unidad,
      // Importación: el peso es la base del prorrateo del flete y de los
      // gastos fisicos (estiba, almacen, transporte local).
      peso_neto:           numOrNull('newDetalleOCPesoNeto'),
      peso_bruto:          numOrNull('newDetalleOCPesoBruto'),
      bultos:              numOrNull('newDetalleOCBultos'),
      partida_arancelaria: document.getElementById('newDetalleOCPartida')?.value?.trim() || null,
      precio_unitario: precio,
      descuento:       descuento,
      igv_porcentaje:  igvPct,
      subtotal:        parseFloat(subtotal.toFixed(2)),
      igv_monto:       parseFloat(igvMonto.toFixed(2)),
      total:           parseFloat(total.toFixed(2))
    }
    const _editando = _detalleOCEditIdx != null && detallesOCEnCreacion[_detalleOCEditIdx]
    if (_editando) detallesOCEnCreacion[_detalleOCEditIdx] = { ...detallesOCEnCreacion[_detalleOCEditIdx], ..._lineaNueva }
    else detallesOCEnCreacion.push(_lineaNueva)

    _renderTablaDetalleOC()
    window.ocCalcularAnticipo()
    window.cerrarModalDetalleOC()
    showToast(_editando ? 'Producto actualizado' : 'Producto agregado a la orden', 'success')
  } catch (error) {
    console.error('Error en crearDetalleOC:', error)
    showToast('Error al agregar el producto', 'danger')
  }
}

/** Edita una línea ya agregada: abre el mismo modal con sus datos. */
window.editarDetalleOC = async function (idx) {
  const d = detallesOCEnCreacion[idx]; if (!d) return
  try {
    await cargarItemsSelectDetalle()
    const $ = id => document.getElementById(id)
    const sel = $('newDetalleOCProducto'); sel.value = String(d.item_id); refrescarBuscador(sel)
    $('newDetalleOCCantidad').value = d.cantidad ?? ''
    $('newDetalleOCUnidad').value = d.unidad_medida || 'KG'
    $('newDetalleOCPrecio').value = d.precio_unitario ?? ''
    const bruto = (parseFloat(d.cantidad) || 0) * (parseFloat(d.precio_unitario) || 0)
    $('newDetalleOCDescuento').value = d.descuento ?? (bruto > 0 ? Math.max(0, Math.round((1 - (parseFloat(d.subtotal) || 0) / bruto) * 10000) / 100) : 0)
    poblarSelectIGV('newDetalleOCIGV', { valor: String(parseFloat(d.igv_porcentaje) || 0) })
    $('newDetalleOCPesoNeto').value = d.peso_neto ?? ''
    $('newDetalleOCPesoBruto').value = d.peso_bruto ?? ''
    $('newDetalleOCBultos').value = d.bultos ?? ''
    $('newDetalleOCPartida').value = d.partida_arancelaria || ''
    const esImp = !!$('ocEsImportacion')?.checked
    const grupoImp = $('ocDetalleGrupoImportacion'); if (grupoImp) grupoImp.style.display = esImp ? 'grid' : 'none'
    _detalleOCEditIdx = idx
    $('tituloModalDetalleOC').textContent = 'Editar producto de la OC'
    $('btnGuardarDetalleOC').textContent = 'Guardar cambios'
    calcularDetalleOC()
    if (d.peso_neto != null && (d.unidad_medida || 'KG') !== 'KG') $('newDetalleOCPesoNeto').value = d.peso_neto
    window.openModal('modal-nuevo-detalle-oc')
  } catch (e) { console.error('editarDetalleOC:', e); showToast('No se pudo abrir el producto', 'danger') }
}
window.quitarDetalleOC = function (idx) {
  detallesOCEnCreacion.splice(idx, 1)
  _renderTablaDetalleOC()
}

window.cerrarModalDetalleOC = function () {
  _detalleOCEditIdx = null
  const form = document.getElementById('formNewDetalleOC')
  if (form) form.reset()
  window.closeModal('modal-nuevo-detalle-oc')
}
