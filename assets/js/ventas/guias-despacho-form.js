import { hoyLima } from '../shared/fecha-lima.js?v=67'
import { fechaDMY } from '../helpers.js?v=67'
// ============================================================================
// ventas/guias-despacho-form.js — parte de ventas.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { S } from './state.js?v=67'
import { supabase } from '../supabase-client.js?v=67'
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { getCustomers, getLotes, getLoteById, updateLote, getVentas, getVentaById, getDetalleVentas, updateDetalleVenta, getAlmacenes, getStockUbicaciones, updateStockUbicacion, deleteStockUbicacion, getUbicacionCustomers, addKardexMovimiento, getGuiasDespachoVenta, getGuiaDespachoVentaById, addGuiaDespachoVenta, updateGuiaDespachoVenta, getDetalleGuiasDespachoVenta, getDetalleGuiasDespachoVentaByVenta, addDetalleGuiaDespachoVenta, deleteDetalleGuiaDespachoVenta, getLoteBultosDisponiblesZona, updateLoteBulto, recalcularLoteDesdeBultos, getKardexDeGuia } from '../supabase-data.js?v=67'
import { showToast, formatQty } from '../helpers.js?v=67'
import { getUbicaciones, getKardexByVenta, deleteGuiaDespachoVenta, numeroDocKardex, getKardex } from '../supabase-data.js?v=67'
import { validarMovimientoStock, textoErroresMovimiento } from '../shared/validar-movimiento.js?v=67'
import { estaAnulado } from '../anulacion.js?v=67'
import { convertirEnBuscador, refrescarBuscador } from '../buscador-select.js?v=67'
import { _invalidarCacheVentas } from './anulacion.js?v=67'
import { _recalcularEstadoDespachoVenta, _revertirStockGuiaDespacho, renderGuiasDespachoVenta } from './guias-despacho-lista.js?v=67'
import { _refrescarStockLoteEnVivo } from './helpers.js?v=67'
import { _almacenes, _zonas } from './init.js?v=67'
import { _guiaEstaVigente, _setEv } from './ventas-editar.js?v=67'
import { renderVentas } from './ventas-lista.js?v=67'
import { prefillLlegada, leerLlegada, validarLlegada, abrirLlegada, pintarResumenLlegada } from './guia-llegada.js?v=67'   // dirección de entrega (SQL 136)
import { serieGuiaDeComprobante, serieDeNumeroGuia, registrarUsoGuia, montarNumeroConSerie } from '../series.js?v=67'
export { _numGuiaDespacho }


/** Destino de la venta en el kardex según la serie de la guía (T001 →
 *  Partners/Customers, GN01 → Partners/90). Sin serie registrada o sin
 *  destino configurado → Partners/Customers, como siempre. */
async function _destinoKardexGuia(numeroGuia, customersZona) {
  const sg = await serieDeNumeroGuia(numeroGuia)
  return sg?.ubicacion_destino_id || customersZona?.id || null
}

/** N° de guía = [Serie ▾] + [Correlativo 🔒] (series.js montarNumeroConSerie).
 *  La serie se propone según el comprobante de la venta (FFFI/BBOL → T001,
 *  NV01 → GN01) y solo se puede elegir entre las series 09 activas. */
function _numGuiaDespacho() { return montarNumeroConSerie('gdNumeroGuia', { tipo: '09', onCambio: () => _sugerirDestinoGuia() }) }

// ── Destino de la guía (editable) — 2026-10-06 ───────────────────────────────
// Lista = ubicaciones de almacenes virtuales (Partners/…). Se PROPONE según la
// serie (series_documentos.ubicacion_destino_id; sin dato → Customers) y se
// re-propone al cambiar la serie, salvo que el usuario ya lo haya elegido a mano.
let _gdDestinoManual = false
async function _poblarDestinosGuia() {
  const sel = document.getElementById('gdDestino')
  if (!sel) return
  const alms = (_almacenes && _almacenes.length) ? _almacenes : ((await getAlmacenes().catch(() => [])) || [])
  const almVirt = new Set(alms.filter(a => a.es_virtual).map(a => a.id))
  const almNom = {}; alms.forEach(a => { almNom[a.id] = a.nombre })
  const ubic = (await getUbicaciones().catch(() => [])) || []
  const todas = ubic.filter(u => u.activo !== false && almNom[u.almacen_id] !== undefined)
    .map(u => ({ id: u.id, virtual: almVirt.has(u.almacen_id), label: `${almNom[u.almacen_id] || ''} / ${u.nombre}` }))
    .sort((a, b) => a.label.localeCompare(b.label))
  _gdDestinosReales = new Map(todas.filter(d => !d.virtual).map(d => [String(d.id), d.label]))
  const opt = (d) => `<option value="${d.id}">${_escGD(d.label)}</option>`
  const virt = todas.filter(d => d.virtual), reales = todas.filter(d => !d.virtual)
  const actual = sel.value
  sel.innerHTML =
    (virt.length ? `<optgroup label="Partners (virtual · no suma stock)">${virt.map(opt).join('')}</optgroup>` : '') +
    (reales.length ? `<optgroup label="Zonas reales (⚠ suman stock)">${reales.map(opt).join('')}</optgroup>` : '')
  if (actual && todas.some(d => String(d.id) === actual)) sel.value = actual
}
// id → etiqueta de las ubicaciones de almacenes REALES (no virtuales)
let _gdDestinosReales = new Map()
function _pintarInfoDestino(texto) {
  const info = document.getElementById('gdDestinoInfo')
  if (!info) return
  const v = document.getElementById('gdDestino')?.value || ''
  const real = _gdDestinosReales.has(v)
  info.textContent = real ? `⚠ Zona real: la mercadería vuelve a sumar stock aquí` : texto
  info.style.color = real ? 'var(--warning, #b45309)' : ''
}
/** Si el destino elegido es una zona real, pide confirmación. true = seguir. */
function _confirmarDestinoRealGuia() {
  const v = document.getElementById('gdDestino')?.value || ''
  if (!_gdDestinosReales.has(v)) return true
  return confirm(
    `El destino "${_gdDestinosReales.get(v)}" es una zona REAL del almacén.\n\n` +
    `La venta quedará despachada en el kardex y además la mercadería volverá a sumar stock en esa zona.\n\n¿Continuar?`
  )
}
const _escGD = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

async function _sugerirDestinoGuia() {
  const sel = document.getElementById('gdDestino')
  const info = document.getElementById('gdDestinoInfo')
  if (!sel || _gdDestinoManual) return
  const numero = document.getElementById('gdNumeroGuia')?.value || ''
  const sg = await serieDeNumeroGuia(numero)
  const cust = await getUbicacionCustomers()
  const id = sg?.ubicacion_destino_id || cust?.id || null
  if (id) sel.value = String(id)
  if (info) _pintarInfoDestino(sg?.ubicacion_destino_id ? `Según serie ${sg.serie}` : 'Por defecto: Customers')
}

window._gdOnCambiarDestino = function () {
  _gdDestinoManual = true
  _pintarInfoDestino('Elegido a mano')
}

/** Prepara el selector de destino. Edición: toma el destino que ya usó la guía en el kardex. */
export async function _prepararDestinoGuia({ numeroGuia = null, ventaId = null } = {}) {
  _gdDestinoManual = false
  await _poblarDestinosGuia()
  if (numeroGuia && ventaId) {
    const ks = (await getKardexByVenta(ventaId).catch(() => [])) || []
    const k = ks.find(x => x.documento_referencia === numeroGuia && x.tipo_movimiento === 'salida' && x.ubicacion_destino_id)
    if (k) {
      const sel = document.getElementById('gdDestino')
      if (sel) sel.value = String(k.ubicacion_destino_id)
      _gdDestinoManual = true
      _pintarInfoDestino('Destino actual de la guía')
      return
    }
  }
  await _sugerirDestinoGuia()
}

/** Destino elegido en el modal (o el de la serie como respaldo). */
async function _destinoElegidoGuia(numeroGuia, customersZona) {
  const v = parseInt(document.getElementById('gdDestino')?.value || 0)
  return v || await _destinoKardexGuia(numeroGuia, customersZona)
}

async function _sugerirNumeroGuia(venta) {
  if (S._guiaDespachoEditId) return
  const sg = await serieGuiaDeComprobante(venta?.tipo_comprobante, venta?.serie)
  await _numGuiaDespacho()?.preparar({ serie: sg?.serie || null })
  const ancla = document.getElementById('gdNumeroGuia-serie')?.parentElement
  let hint = document.getElementById('gdNumeroGuiaInfo')
  if (!hint && ancla) {
    hint = document.createElement('small')
    hint.id = 'gdNumeroGuiaInfo'
    hint.style.cssText = 'color:var(--text-secondary); font-size:0.8rem;'
    ancla.insertAdjacentElement('afterend', hint)
  }
  if (hint) hint.textContent = sg ? `Serie ${sg.serie} según comprobante ${venta?.serie || ''}${sg.es_cpe ? '' : ' · física (no SUNAT)'}` : ''
}

// ============================================================================
// TAB: GUÍAS DE DESPACHO DE VENTA (espejo exacto de Guías de Remisión en
// Compras, ver compras.js). La Venta solo registra el comprobante; recién
// acá se elige lote+zona real y se descuenta stock/kardex. Una venta puede
// despacharse en varias guías (envíos parciales) — cada línea de venta
// puede repartirse entre varios lotes/zonas ("despachos"), igual que en
// Compras una línea comprada puede recibirse en varias "recepciones".
// ============================================================================

/* _guiaDespachoLineas: movido a ventas/state.js (S._guiaDespachoLineas) */   // [{ detalle_venta_id, item_id, nombre, unidad_medida, cantidad_vendida, cantidad_despachada_previa, despachos:[{cantidad, cantidad_unidades, ubicacion_id, lote_id, numero_lote}] }]
/* _guiaDespachoZonasCache: movido a ventas/state.js (S._guiaDespachoZonasCache) */
/* _guiasDespachoLista: movido a ventas/state.js (S._guiasDespachoLista) */   // cache de guias_despacho_venta enriquecidas para el tab
let _ventasPendientesGuiaCache = null

/** Ventas con estado_despacho pendiente o parcial (candidatas a recibir una guía). */
async function _cargarVentasPendientesDespacho(forzar = false) {
  if (_ventasPendientesGuiaCache && !forzar) return _ventasPendientesGuiaCache
  const [ventas, clientes] = await Promise.all([getVentas(), getCustomers()])
  const clientesMap = {}
  for (const c of (clientes || [])) clientesMap[c.id] = c
  _ventasPendientesGuiaCache = (ventas || [])
    // Una venta anulada nunca despachó nada y nunca va a despachar: aunque
    // su estado_despacho haya quedado en 'pendiente' (anular no lo toca),
    // no debe seguir apareciendo como candidata a Guía de Despacho.
    // Una Nota de Crédito/Débito se guarda como "una venta más" (tipo_comprobante
    // '07'/'08') y hereda estado_despacho='pendiente' por defecto aunque NUNCA
    // se despacha — no es una venta de mercadería, es un ajuste de otra venta.
    // Sin este filtro aparecía en el selector como si fuera una venta real.
    // Un anticipo de cliente (tipo_venta='anticipo') tampoco se despacha —
    // es solo el cobro adelantado, sin productos; se excluye igual que NC/ND.
    .filter(v => (v.estado_despacho === 'pendiente' || v.estado_despacho === 'parcial') && !estaAnulado(v) &&
      v.tipo_comprobante !== '07' && v.tipo_comprobante !== '08' && v.tipo_venta !== 'anticipo')
    .map(v => ({ ...v, clienteNombre: clientesMap[v.contact_id]?.razon_social || clientesMap[v.contact_id]?.nombre || '-' }))
    .sort((a, b) => new Date(b.fecha_emision || 0) - new Date(a.fecha_emision || 0))
  return _ventasPendientesGuiaCache
}

/** Zonas reales (no virtuales) donde el ítem tiene stock > 0. */
function _zonasConStockItem(itemId) {
  const almacenesMap = {}
  for (const a of (_almacenes || [])) almacenesMap[a.id] = a
  const zonaIds = new Set(
    (S._stockUbic || [])
      .filter(su => S._lotesMap[su.lote_id]?.item_id === itemId && (parseFloat(su.cantidad) || 0) > 0)
      .map(su => su.ubicacion_id)
  )
  return (_zonas || [])
    .filter(z => zonaIds.has(z.id) && !almacenesMap[z.almacen_id]?.es_virtual)
    .map(z => ({ id: z.id, nombre: z.nombre, almacenNombre: almacenesMap[z.almacen_id]?.nombre || '?' }))
}

/** Lotes con stock > 0 del ítem en la zona elegida, más antiguos primero (FIFO sugerido). */
// ── Reserva propia de la guía en edición (2026-12-10) ───────────────────────
// Una guía YA EMITIDA descontó su stock al emitirse. Al reeditarla, ese stock
// sigue "afuera" pero le pertenece a ella: hay que sumárselo al disponible o
// cualquier reedición con las mismas cantidades choca contra "stock
// insuficiente" (era el caso de T001-00000159: lote con 1,917.4 → la guía se
// llevó 959.4 → quedan 958 → validaba 959.4 > 958 y bloqueaba).
// Es como revisar tu propio retiro del banco: esa plata ya salió, pero a la
// hora de recalcular TU movimiento vuelve a contar como tuya.
export const _claveReserva = (loteId, ubicacionId) => `${loteId}|${ubicacionId}`
/** { cantidad, unidades } que la guía en edición ya tiene afuera en ese lote+zona. */
function _reservaPropia(loteId, ubicacionId) {
  const m = S._guiaDespachoReservaPropia
  if (!m || !loteId || !ubicacionId) return { cantidad: 0, unidades: 0 }
  return m.get(_claveReserva(loteId, ubicacionId)) || { cantidad: 0, unidades: 0 }
}

function _lotesConStockZona(itemId, zonaId) {
  // Stock real de la zona + lo que la guía en edición tiene reservado ahí
  // (si el lote quedó en 0 su fila de stock_ubicaciones ni siquiera existe,
  // así que la reserva propia también lo hace reaparecer en la lista).
  const filas = (S._stockUbic || []).filter(su => su.ubicacion_id === zonaId && S._lotesMap[su.lote_id]?.item_id === itemId)
  const porLote = new Map()
  for (const su of filas) {
    const r = _reservaPropia(su.lote_id, zonaId)
    porLote.set(su.lote_id, {
      stock_ubicacion_id: su.id,
      lote_id: su.lote_id,
      numero_lote: S._lotesMap[su.lote_id]?.numero_lote || '?',
      disponible: (parseFloat(su.cantidad) || 0) + r.cantidad,
      disponibleUnid: (parseFloat(su.cantidad_unidades) || 0) + r.unidades,
      reservadoAqui: r.cantidad
    })
  }
  for (const [clave, r] of (S._guiaDespachoReservaPropia || new Map())) {
    const [loteIdTxt, ubicIdTxt] = clave.split('|')
    const loteId = parseInt(loteIdTxt), ubicId = parseInt(ubicIdTxt)
    if (ubicId !== zonaId || porLote.has(loteId)) continue
    if (S._lotesMap[loteId]?.item_id !== itemId) continue
    porLote.set(loteId, {
      stock_ubicacion_id: null,
      lote_id: loteId,
      numero_lote: S._lotesMap[loteId]?.numero_lote || '?',
      disponible: r.cantidad,
      disponibleUnid: r.unidades,
      reservadoAqui: r.cantidad
    })
  }
  return [...porLote.values()]
    .filter(l => l.disponible > 0)
    .sort((a, b) => new Date(S._lotesMap[a.lote_id]?.fecha_ingreso || 0) - new Date(S._lotesMap[b.lote_id]?.fecha_ingreso || 0))
}

window.abrirModalNuevaGuiaDespacho = async function (ventaIdPre = null) {
  try {
    S._guiaDespachoLineas = []
    S._guiaDespachoEditId = null
    S._guiaDespachoModo = 'crear'
    S._guiaDespachoReservaPropia = null
    const btnLineasNueva = document.getElementById('btnEditarLineasGuia')
    if (btnLineasNueva) btnLineasNueva.style.display = 'none'
    abrirLlegada(false)
    const form = document.getElementById('formNuevaGuiaDespacho')
    if (form) form.reset()
    await _numGuiaDespacho()?.preparar()   // T001 por defecto hasta elegir la venta
    await _prepararDestinoGuia()
    _numGuiaDespacho()?.bloquear(false)
    const _hint = document.getElementById('gdNumeroGuiaInfo'); if (_hint) _hint.textContent = ''
    document.getElementById('gdInfoVenta').style.display = 'none'
    document.getElementById('gdFechaGuia').value = hoyLima()
    document.getElementById('tabla-detalle-guia-despacho').innerHTML =
      '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Selecciona una venta para ver sus productos pendientes.</p>'
    const aviso = document.getElementById('gd-edicion-aviso')
    if (aviso) aviso.style.display = 'none'
    _setEv('gd-titulo-modal', 'Nueva Guía de Despacho de Venta')
    const btnGuardar = document.getElementById('btnGuardarGuiaDespachoVenta')
    if (btnGuardar) { btnGuardar.textContent = 'Guardar Guía (descuenta stock)'; btnGuardar.onclick = () => window.guardarGuiaDespachoVenta() }

    const ventasPend = await _cargarVentasPendientesDespacho(true)
    const sel = document.getElementById('gdVenta')
    if (sel) {
      sel.disabled = false
      sel.innerHTML = '<option value="">-- Selecciona una venta pendiente/parcial --</option>' +
        ventasPend.map(v => `<option value="${v.id}">${v.serie || ''}-${String(v.correlativo || '').padStart(8,'0')} — ${v.clienteNombre} (${v.estado_despacho})</option>`).join('')
    }
    refrescarBuscador('gdVenta')
    window.openModal('modal-nueva-guia-despacho')
    // Desde Ventas ⋮ → "Emitir guía": la venta ya viene elegida (2026-10-31)
    if (ventaIdPre && sel && [...sel.options].some(o => o.value === String(ventaIdPre))) {
      sel.value = String(ventaIdPre)
      refrescarBuscador('gdVenta')   // el buscador visible muestra la venta elegida (2026-11-07)
      await window.onSeleccionarVentaGuiaDespacho()
    } else if (ventaIdPre) showToast('Esa venta ya no tiene productos pendientes de despacho', 'info')
  } catch (error) {
    console.error('Error en abrirModalNuevaGuiaDespacho:', error)
    showToast('Error al abrir el formulario de guía de despacho', 'danger')
  }
}

/* _guiaDespachoEditId: movido a ventas/state.js (S._guiaDespachoEditId) */   // null = modo "crear"; id de la guía = modo "editar" (mismo modal, mismo array _guiaDespachoLineas)

window.cerrarModalNuevaGuiaDespacho = function () {
  S._guiaDespachoEditId = null
  S._guiaDespachoModo = 'crear'
  S._guiaDespachoReservaPropia = null
  const btnLineas = document.getElementById('btnEditarLineasGuia')
  if (btnLineas) btnLineas.style.display = 'none'
  abrirLlegada(false)
  const selVenta = document.getElementById('gdVenta')
  if (selVenta) selVenta.disabled = false
  const aviso = document.getElementById('gd-edicion-aviso')
  if (aviso) aviso.style.display = 'none'
  _setEv('gd-titulo-modal', 'Nueva Guía de Despacho de Venta')
  const btn = document.getElementById('btnGuardarGuiaDespachoVenta')
  if (btn) { btn.textContent = 'Guardar Guía (descuenta stock)'; btn.onclick = () => window.guardarGuiaDespachoVenta() }
  window.closeModal('modal-nueva-guia-despacho')
}

window.onSeleccionarVentaGuiaDespacho = async function () {
  try {
    const ventaId = parseInt(document.getElementById('gdVenta')?.value || 0)
    const infoDiv = document.getElementById('gdInfoVenta')
    const tablaDiv = document.getElementById('tabla-detalle-guia-despacho')

    if (!ventaId) {
      infoDiv.style.display = 'none'
      tablaDiv.innerHTML = '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Selecciona una venta para ver sus productos pendientes.</p>'
      S._guiaDespachoLineas = []
      return
    }

    const [venta, detalles, despachosVenta, almacenes] = await Promise.all([
      getVentaById(ventaId),
      getDetalleVentas(ventaId),
      getDetalleGuiasDespachoVentaByVenta(ventaId),
      getAlmacenes()
    ])

    const cliente = S._clientes.find(c => c.id === venta?.contact_id)
    infoDiv.style.display = 'block'
    infoDiv.innerHTML = `
      <strong>Cliente:</strong> ${cliente?.razon_social || cliente?.nombre || '-'} &nbsp;|&nbsp;
      <strong>Comprobante:</strong> ${venta?.serie || ''}-${String(venta?.correlativo || '').padStart(8,'0')} &nbsp;|&nbsp;
      <strong>Fecha venta:</strong> ${fechaDMY(venta?.fecha_emision, '-')} &nbsp;|&nbsp;
      <strong>Estado despacho:</strong> ${venta?.estado_despacho || 'pendiente'}
    `
    await _sugerirNumeroGuia(venta)
    await prefillLlegada(venta, cliente)   // dirección de entrega: del PK si difiere, si no la del cliente

    const almacenesMap = {}
    for (const a of (almacenes || [])) almacenesMap[a.id] = a
    S._guiaDespachoZonasCache = (_zonas || [])
      .filter(z => !almacenesMap[z.almacen_id]?.es_virtual)
      .map(z => ({ id: z.id, nombre: z.nombre, almacen_id: z.almacen_id, almacenNombre: almacenesMap[z.almacen_id]?.nombre || `Almacén #${z.almacen_id}` }))

    // Ya despachado por cada detalle_venta_id (sumando sus guías previas).
    // Las guías ANULADAS no cuentan: su stock ya volvió a Inventario, así que
    // esa cantidad está otra vez pendiente de despachar.
    const guiasDeEstaVenta = (await getGuiasDespachoVenta(true) || []).filter(g => g.venta_id === ventaId)
    const anuladasIds = new Set(guiasDeEstaVenta.filter(g => !_guiaEstaVigente(g)).map(g => g.id))

    const despachadoPorDetalle = {}
    for (const d of (despachosVenta || [])) {
      if (anuladasIds.has(d.guia_id)) continue
      despachadoPorDetalle[d.detalle_venta_id] = (despachadoPorDetalle[d.detalle_venta_id] || 0) + (parseFloat(d.cantidad) || 0)
    }

    // NC de la venta (2026-11-28): lo devuelto/anulado ya no se despacha
    let _redNC = { porDetalle: {} }
    try { _redNC = await (await import('./despacho-nc.js?v=67')).reduccionDespachoPorNC(ventaId, detalles) } catch (e) { console.warn('NC vs guía:', e.message) }

    S._guiaDespachoLineas = (detalles || [])
      .map(d => {
        const cantidadVendida = parseFloat(d.cantidad) || 0
        const yaDespachado = despachadoPorDetalle[d.id] || 0
        const pendiente = Math.max(0, parseFloat((cantidadVendida - (_redNC.porDetalle[d.id] || 0) - yaDespachado).toFixed(4)))
        const itemRef = (S._items || []).find(it => it.id === d.item_id)
        return {
          detalle_venta_id: d.id,
          item_id: d.item_id,
          nombre: itemRef?.nombre || d.descripcion || `Item #${d.item_id}`,
          sku: itemRef?.sku || '',
          unidad_medida: d.unidad_medida,
          cantidad_vendida: cantidadVendida,
          cantidad_despachada_previa: yaDespachado,
          cantidad_pendiente: pendiente,
          // esPesoVariable/bultosDisponibles/bultosSeleccionados se llenan al
          // elegir un lote con lotes.es_peso_variable=true (Fase 2): ahí la
          // cantidad/unidades dejan de escribirse a mano y se derivan de qué
          // bultos concretos se marcan (mismo patrón que Fase 1 en compras,
          // pero seleccionando bultos existentes en vez de creando nuevos).
          despachos: pendiente > 0 ? [{
            cantidad: pendiente, cantidad_unidades: null, ubicacion_id: '', lote_id: '',
            esPesoVariable: false, bultosDisponibles: [], bultosSeleccionados: []
          }] : []
        }
      })
      .filter(l => l.cantidad_pendiente > 0)

    _renderTablaDetalleGuiaDespacho()
  } catch (error) {
    console.error('Error en onSeleccionarVentaGuiaDespacho:', error)
    showToast('Error al cargar el detalle de la venta', 'danger')
  }
}

function _sincronizarDespachosGuiaDesdeDOM() {
  S._guiaDespachoLineas.forEach((l, idx) => {
    l.despachos.forEach((desp, subIdx) => {
      const zona = document.getElementById(`gd-${idx}-${subIdx}-zona`)
      const lote = document.getElementById(`gd-${idx}-${subIdx}-lote`)
      if (zona) desp.ubicacion_id = parseInt(zona.value || 0) || ''
      if (lote) desp.lote_id = parseInt(lote.value || 0) || ''
      // Para peso variable, cantidad/cantidad_unidades se derivan SIEMPRE de
      // los bultos marcados (toggleBultoDespachoGuia ya los mantiene al día
      // en desp.cantidad/desp.cantidad_unidades) — los inputs son readonly,
      // leerlos del DOM aquí solo repetiría lo mismo o, peor, pisaría el
      // valor correcto con un string a medio formatear.
      if (!desp.esPesoVariable) {
        const cant = document.getElementById(`gd-${idx}-${subIdx}-cantidad`)
        const cantUnid = document.getElementById(`gd-${idx}-${subIdx}-unidades`)
        if (cant)     desp.cantidad = parseFloat(cant.value || 0)
        if (cantUnid) desp.cantidad_unidades = cantUnid.value !== '' ? parseFloat(cantUnid.value) : null
      }
    })
  })
}

window.agregarDespachoGuia = function (idx) {
  _sincronizarDespachosGuiaDesdeDOM()
  const l = S._guiaDespachoLineas[idx]
  if (!l) return
  l.despachos.push({
    cantidad: 0, cantidad_unidades: null, ubicacion_id: '', lote_id: '',
    esPesoVariable: false, bultosDisponibles: [], bultosSeleccionados: []
  })
  _renderTablaDetalleGuiaDespacho()
}

window.quitarDespachoGuia = function (idx, subIdx) {
  _sincronizarDespachosGuiaDesdeDOM()
  const l = S._guiaDespachoLineas[idx]
  if (!l) return
  l.despachos.splice(subIdx, 1)
  _renderTablaDetalleGuiaDespacho()
}

/** Al elegir zona en una fila de despacho: repuebla el select de lote de ESA fila con los lotes que tienen stock ahí, y si ya había un lote de peso variable elegido, refresca su lista de bultos disponibles EN LA NUEVA zona. */
window.onCambiarZonaDespachoGuia = async function (idx, subIdx) {
  _sincronizarDespachosGuiaDesdeDOM()
  // Mismo estándar que "Agregar Producto a la Venta": leer stock fresco
  // justo antes de poblar el select de Lote, no una foto vieja de cuando se
  // abrió el modal de la guía.
  await _refrescarStockLoteEnVivo()
  const l = S._guiaDespachoLineas[idx]
  const desp = l?.despachos[subIdx]
  if (desp) {
    // Cambiar de zona invalida cualquier selección de bultos previa (eran de
    // otra ubicación): se limpia y, si el lote sigue siendo válido para la
    // nueva zona, se re-carga la lista de bultos disponibles ahí.
    desp.bultosSeleccionados = []
    desp.bultosDisponibles = []
    if (desp.esPesoVariable && desp.lote_id && desp.ubicacion_id) {
      desp.bultosDisponibles = await getLoteBultosDisponiblesZona(desp.lote_id, desp.ubicacion_id)
    }
    // Peso variable: la cantidad sale de los bultos → 0. Normal: se CONSERVA
    // lo que el usuario puso (antes se borraba al elegir zona, 2026-10-31).
    if (desp.esPesoVariable) { desp.cantidad = 0; desp.cantidad_unidades = 0 }
  }
  _renderTablaDetalleGuiaDespacho()
}

/** Al elegir lote en una fila de despacho: si el lote es de peso variable (bultos), carga la lista de bultos disponibles en esa zona para que el usuario los marque uno por uno (Cantidad/Unidades pasan a ser de solo lectura, calculadas de la selección). Si no, mantiene el comportamiento anterior (sugerir N° de Unidades según peso_por_unidad). */
window.onCambiarLoteDespachoGuia = async function (idx, subIdx) {
  _sincronizarDespachosGuiaDesdeDOM()
  const l = S._guiaDespachoLineas[idx]
  const desp = l?.despachos[subIdx]
  if (desp) {
    const lote = desp.lote_id ? S._lotesMap[desp.lote_id] : null
    if (lote?.es_peso_variable) {
      desp.esPesoVariable = true
      desp.bultosSeleccionados = []
      desp.cantidad = 0
      desp.cantidad_unidades = 0
      desp.bultosDisponibles = desp.ubicacion_id ? await getLoteBultosDisponiblesZona(desp.lote_id, desp.ubicacion_id) : []
    } else {
      desp.esPesoVariable = false
      desp.bultosDisponibles = []
      desp.bultosSeleccionados = []
      if (lote?.peso_por_unidad && lote.peso_por_unidad > 0) {
        desp.cantidad_unidades = parseFloat(((desp.cantidad || 0) / lote.peso_por_unidad).toFixed(2))
      }
    }
  }
  _renderTablaDetalleGuiaDespacho()
}

/**
 * N° de unidades: campo INDEPENDIENTE de la cantidad (2026-12-17).
 * Antes recalculaba la cantidad (unidades × peso por unidad) y viceversa, así
 * que al corregir uno se pisaba el otro y no se podía guardar una guía con el
 * descuadre de decimales que trae el peso real. Ahora cada campo guarda lo que
 * se escribe; el peso por unidad solo SUGIERE el valor al elegir el lote o al
 * usar "Todo". El descuadre se ajusta después en Kardex.
 */
window.onCambiarUnidadesDespachoGuia = function (idx, subIdx) {
  _sincronizarDespachosGuiaDesdeDOM()
  _renderTablaDetalleGuiaDespacho()
}

/** Guía parcial rápida: 'todo' = todo lo pendiente en la 1ª fila; 'nada' = 0 (la línea queda pendiente para otra guía). */
window.despacharLineaGuia = function (idx, modo) {
  _sincronizarDespachosGuiaDesdeDOM()
  const l = S._guiaDespachoLineas[idx]
  if (!l) return
  // "Todo" REPARTE lo pendiente entre las filas, cada lote hasta donde da
  // (2026-12-12). Antes volcaba todo en la primera fila y dejaba las demás en
  // 0: con varios lotes eso pedía más de lo que ese lote tenía y había que
  // teclear cada cantidad a mano.
  let resta = modo === 'todo' ? (parseFloat(l.cantidad_pendiente) || 0) : 0
  l.despachos.forEach(d => {
    let toma = 0
    if (resta > 0.0001) {
      const disp = _dispDeFila(l, d)
      // Sin lote elegido todavía no hay tope: se le deja el resto, como antes.
      toma = disp == null ? resta : Math.min(resta, disp)
      toma = Math.max(0, parseFloat(toma.toFixed(4)))
      resta = parseFloat((resta - toma).toFixed(4))
    }
    d.cantidad = toma
    const lote = d.lote_id ? S._lotesMap[d.lote_id] : null
    const ppu = parseFloat(lote?.peso_por_unidad) || 0
    d.cantidad_unidades = d.cantidad > 0 && ppu > 0 ? parseFloat((d.cantidad / ppu).toFixed(2)) : (d.cantidad > 0 ? d.cantidad_unidades : null)
  })
  if (modo === 'todo' && resta > 0.0001) {
    showToast(`Faltan ${formatQty(resta)} ${l.unidad_medida || ''} por asignar: los lotes elegidos no alcanzan. Agrega otra fila con otro lote.`, 'warning', 8000)
  }
  _renderTablaDetalleGuiaDespacho()
}

/** Tope de una fila: lo disponible de su lote en su zona (ya incluye lo que
 *  esta misma guía tiene reservado ahí). null = sin lote/zona aún, sin tope. */
function _dispDeFila(l, d) {
  if (!d.lote_id || !d.ubicacion_id) return null
  const lo = _lotesConStockZona(l.item_id, d.ubicacion_id).find(x => String(x.lote_id) === String(d.lote_id))
  return lo ? (parseFloat(lo.disponible) || 0) : (parseFloat(d.cantidad) || 0)
}

/**
 * Cantidad: tampoco toca el N° de unidades (ver nota arriba, 2026-12-17).
 * Los dos campos son independientes a propósito.
 */
window.onCambiarCantidadDespachoGuia = function (idx, subIdx) {
  _sincronizarDespachosGuiaDesdeDOM()
  _renderTablaDetalleGuiaDespacho()
}

/**
 * Marca/desmarca un bulto en una fila de despacho de peso variable y
 * recalcula cantidad/cantidad_unidades como la suma/cuenta de lo
 * seleccionado (mismo patrón que la lista de empaque de Fase 1 en compras,
 * pero aquí se SELECCIONAN bultos ya existentes en vez de crearlos).
 * Bloquea seleccionar un bulto que ya está marcado en OTRA fila de este
 * mismo guardado (evita vender el mismo bulto físico dos veces).
 */
window.toggleBultoDespachoGuia = function (idx, subIdx, bultoId) {
  _sincronizarDespachosGuiaDesdeDOM()
  const l = S._guiaDespachoLineas[idx]
  const desp = l?.despachos[subIdx]
  if (!desp) return

  const yaSeleccionado = desp.bultosSeleccionados.includes(bultoId)
  if (!yaSeleccionado) {
    const usadoEnOtraFila = S._guiaDespachoLineas.some((ll, i2) =>
      ll.despachos.some((d2, s2) => (i2 !== idx || s2 !== subIdx) && (d2.bultosSeleccionados || []).includes(bultoId))
    )
    if (usadoEnOtraFila) {
      showToast('Ese bulto ya fue asignado a otra línea de esta guía', 'warning')
      return
    }
    desp.bultosSeleccionados.push(bultoId)
  } else {
    desp.bultosSeleccionados = desp.bultosSeleccionados.filter(id => id !== bultoId)
  }

  const seleccionados = (desp.bultosDisponibles || []).filter(b => desp.bultosSeleccionados.includes(b.id))
  desp.cantidad = parseFloat(seleccionados.reduce((s, b) => s + (parseFloat(b.peso) || 0), 0).toFixed(4))
  desp.cantidad_unidades = seleccionados.length

  _renderTablaDetalleGuiaDespacho()
}

export function _renderTablaDetalleGuiaDespacho() {
  const container = document.getElementById('tabla-detalle-guia-despacho')
  if (!container) return

  if (!S._guiaDespachoLineas || S._guiaDespachoLineas.length === 0) {
    container.innerHTML = '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Esta venta no tiene productos pendientes de despacho.</p>'
    return
  }

  const zonaOptions = (S._guiaDespachoZonasCache || [])
    .map(z => `<option value="${z.id}">${z.almacenNombre} — ${z.nombre}</option>`).join('')

  let html = ''
  S._guiaDespachoLineas.forEach((l, idx) => {
    const totalDespachando = l.despachos.reduce((s, d) => s + (parseFloat(d.cantidad) || 0), 0)
    const colorTotal = Math.abs(totalDespachando - l.cantidad_pendiente) < 0.0001 ? 'var(--color-success)' : 'var(--color-warning)'

    html += `
      <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); margin-bottom:10px; padding:8px 10px;">
        <!-- Cabecera compacta (2026-12-22): el nombre ya no va en <strong> grande
             y el resumen se lee en una sola línea con los botones al final. -->
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px; flex-wrap:wrap;">
          <span style="font-size:0.88rem; font-weight:600; flex:1; min-width:200px;">${l.sku ? '<span style="color:var(--text-secondary); font-weight:400;">(' + l.sku + ')</span> ' : ''}${l.nombre}</span>
          <span style="font-size:0.78rem; color:var(--text-secondary); display:flex; align-items:center; gap:6px; white-space:nowrap;">
            <span>Vendido <b style="color:var(--text-primary);">${formatQty(l.cantidad_vendida)}</b> ${l.unidad_medida || ''}</span>
            <span>· Desp. ${formatQty(l.cantidad_despachada_previa)}</span>
            <span>· Pend. ${formatQty(l.cantidad_pendiente)}</span>
            <span>· Ahora <b style="color:${colorTotal};">${formatQty(totalDespachando)}</b></span>
            ${l.despachos.every(d => !d.esPesoVariable) ? `<button type="button" class="btn btn-small btn-secondary" style="padding:2px 8px;" onclick="window.despacharLineaGuia(${idx}, 'todo')" title="Despachar todo lo pendiente de esta línea">Todo</button>
            <button type="button" class="btn btn-small btn-secondary" style="padding:2px 8px;" onclick="window.despacharLineaGuia(${idx}, 'nada')" title="No despachar esta línea en esta guía (queda pendiente para otra guía)">Nada</button>` : ''}
          </span>
        </div>
        <div style="overflow-x:auto;">
        <!-- Anchos fijos: lo que sobraba en Zona y Unidad se le dio al N° de
             lote, que es el campo cuyo texto se cortaba (2026-12-22). -->
        <table style="min-width:900px; width:100%; table-layout:fixed;" class="gd-tabla-lineas">
          <colgroup>
            <col style="width:92px;"><col style="width:58px;"><col style="width:76px;"><col style="width:86px;">
            <col style="width:170px;"><col><col style="width:40px;">
          </colgroup>
          <thead>
            <tr>
              <th>Cant. (${l.unidad_medida || 'KG'}) *</th><th>Unid.</th><th>Peso x U.</th><th>N° Unid.</th>
              <th>Almacén / Zona *</th><th>N° de Lote *</th><th></th>
            </tr>
          </thead>
          <tbody>
    `
    l.despachos.forEach((desp, subIdx) => {
      const lotesDeZona = desp.ubicacion_id ? _lotesConStockZona(l.item_id, desp.ubicacion_id) : []
      // El lote ya asignado a ESTA fila (al editar una guía existente) puede
      // no traer stock disponible > 0 en esa zona: su cantidad ya está
      // "reservada" por esta misma guía, así que _lotesConStockZona no lo
      // devuelve. Sin su <option>, `select.value = desp.lote_id` (más abajo)
      // falla en silencio y el desplegable se ve en blanco. Se agrega a mano
      // si falta, para que siempre se pueda preseleccionar correctamente.
      const yaIncluido = lotesDeZona.some(lo => String(lo.lote_id) === String(desp.lote_id))
      if (desp.lote_id && !yaIncluido) {
        const loteAsignado = S._lotesMap[desp.lote_id]
        lotesDeZona.push({
          lote_id: desp.lote_id,
          numero_lote: loteAsignado?.numero_lote || `#${desp.lote_id}`,
          disponible: parseFloat(desp.cantidad) || 0,
          disponibleUnid: 0,
          reservadoAqui: parseFloat(desp.cantidad) || 0
        })
      }
      // El disponible ya incluye la reserva de esta misma guía; se dice en la
      // etiqueta para que el número no parezca sacado de la manga.
      const loteOptions = lotesDeZona.map(lo =>
        `<option value="${lo.lote_id}">${lo.numero_lote} — disp: ${formatQty(lo.disponible)}${lo.disponibleUnid > 0 ? ' / ' + formatQty(lo.disponibleUnid) + ' und' : ''}${lo.reservadoAqui > 0 ? ` (incluye ${formatQty(lo.reservadoAqui)} de esta guía)` : ''}</option>`
      ).join('')
      const pesoPorUnidad = desp.lote_id ? S._lotesMap[desp.lote_id]?.peso_por_unidad : null
      const soloLectura = desp.esPesoVariable
      html += `
        <tr>
          <td><input type="number" id="gd-${idx}-${subIdx}-cantidad" value="${desp.cantidad}" step="0.01" min="0" style="width:100%;" ${soloLectura ? 'readonly' : ''} onchange="window.onCambiarCantidadDespachoGuia(${idx}, ${subIdx})"></td>
          <td><input type="text" id="gd-${idx}-${subIdx}-unidadmedida" value="${l.unidad_medida || ''}" readonly style="width:100%; background:var(--bg-primary); color:var(--text-secondary); text-align:center;"></td>
          <td><input type="text" id="gd-${idx}-${subIdx}-pesounidad" value="${pesoPorUnidad ? formatQty(pesoPorUnidad) : ''}" readonly style="width:100%; background:var(--bg-primary); color:var(--text-secondary); text-align:right;"></td>
          <td><input type="number" id="gd-${idx}-${subIdx}-unidades" value="${desp.cantidad_unidades ?? ''}" placeholder="Ej: 10" step="1" min="0" style="width:100%;" ${soloLectura ? 'readonly' : ''} onchange="window.onCambiarUnidadesDespachoGuia(${idx}, ${subIdx})" title="Independiente de la cantidad: se sugiere al elegir el lote, pero puedes corregirlo sin que cambie la cantidad"></td>
          <td><select id="gd-${idx}-${subIdx}-zona" style="width:100%;" onchange="window.onCambiarZonaDespachoGuia(${idx}, ${subIdx})">
                <option value="">-- Selecciona --</option>${zonaOptions}
              </select></td>
          <td><select id="gd-${idx}-${subIdx}-lote" style="width:100%;" ${!desp.ubicacion_id ? 'disabled' : ''} onchange="window.onCambiarLoteDespachoGuia(${idx}, ${subIdx})">
                <option value="">${desp.ubicacion_id ? '-- Selecciona lote (FIFO sugerido primero) --' : '-- Elige zona --'}</option>${loteOptions}
              </select></td>
          <td>${l.despachos.length > 1 ? `<button type="button" class="btn btn-small btn-danger" onclick="window.quitarDespachoGuia(${idx}, ${subIdx})">✕</button>` : ''}</td>
        </tr>
      `
      if (desp.esPesoVariable) {
        const otrosSeleccionados = new Set()
        S._guiaDespachoLineas.forEach((ll, i2) => ll.despachos.forEach((d2, s2) => {
          if (i2 !== idx || s2 !== subIdx) (d2.bultosSeleccionados || []).forEach(id => otrosSeleccionados.add(id))
        }))
        const bultos = desp.bultosDisponibles || []
        const checklist = bultos.length === 0
          ? '<span style="color:var(--text-secondary); font-size:0.85rem;">No hay bultos disponibles de este lote en esa zona.</span>'
          : bultos.map(b => {
              const marcado = (desp.bultosSeleccionados || []).includes(b.id)
              const usadoEnOtraFila = otrosSeleccionados.has(b.id)
              return `
                <label style="display:inline-flex; align-items:center; gap:4px; margin:2px 10px 2px 0; ${usadoEnOtraFila ? 'opacity:0.4;' : ''}">
                  <input type="checkbox" ${marcado ? 'checked' : ''} ${usadoEnOtraFila ? 'disabled' : ''}
                    onchange="window.toggleBultoDespachoGuia(${idx}, ${subIdx}, ${b.id})">
                  ${b.codigo_bulto || ('Bulto #' + b.id)} — ${formatQty(b.peso)} ${l.unidad_medida || ''}${usadoEnOtraFila ? ' (usado en otra línea)' : ''}
                </label>`
            }).join('')
        html += `
          <tr>
            <td colspan="7" style="background:var(--bg-secondary); padding:8px 10px;">
              <div style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:4px;">Peso variable — marca los bultos concretos a despachar:</div>
              ${checklist}
            </td>
          </tr>
        `
      }
    })
    html += `
          </tbody>
        </table>
        </div>
        <button type="button" class="btn btn-small btn-secondary" style="margin-top:6px;" onclick="window.agregarDespachoGuia(${idx})">+ Agregar otro lote/zona para este producto</button>
      </div>
    `
  })

  container.innerHTML = html

  // Preseleccionar valores guardados en el estado + listeners para no perder foco al escribir.
  // Estos selects se recrean enteros en cada render (container.innerHTML =
  // html), así que convertirEnBuscador() se vuelve a llamar cada vez —
  // envuelve el <select> NUEVO, no queda ninguno del render anterior sin
  // wrapper (mismo patrón que Traslado Interno en Inventario: tdProducto/
  // tdLote).
  S._guiaDespachoLineas.forEach((l, idx) => {
    l.despachos.forEach((desp, subIdx) => {
      const cant = document.getElementById(`gd-${idx}-${subIdx}-cantidad`)
      const cantUnid = document.getElementById(`gd-${idx}-${subIdx}-unidades`)
      const zona = document.getElementById(`gd-${idx}-${subIdx}-zona`)
      const lote = document.getElementById(`gd-${idx}-${subIdx}-lote`)
      if (zona && desp.ubicacion_id) zona.value = desp.ubicacion_id
      if (lote && desp.lote_id) lote.value = desp.lote_id

      cant?.addEventListener('input', () => { desp.cantidad = parseFloat(cant.value || 0) })
      cantUnid?.addEventListener('input', () => { desp.cantidad_unidades = cantUnid.value !== '' ? parseFloat(cantUnid.value) : null })

      if (zona) {
        convertirEnBuscador(zona, { placeholder: 'Escribe el almacén o zona...', sinResultados: 'Sin zonas con stock' })
        refrescarBuscador(zona)
      }
      if (lote) {
        convertirEnBuscador(lote, { placeholder: 'Escribe el N° de lote...', sinResultados: 'Sin lotes disponibles' })
        refrescarBuscador(lote)
      }
    })
  })
}

window.guardarGuiaDespachoVenta = async function () {
  const btn = document.getElementById('btnGuardarGuiaDespachoVenta')
  if (btn?.disabled) return
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...' }
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const ventaId       = parseInt(document.getElementById('gdVenta')?.value || 0)
    const numeroGuia     = document.getElementById('gdNumeroGuia')?.value?.trim()
    const fechaGuia      = document.getElementById('gdFechaGuia')?.value
    const observaciones  = document.getElementById('gdObservaciones')?.value?.trim() || null

    if (!ventaId)     { showToast('Selecciona la venta que estás despachando', 'warning'); return }
    { const eLl = validarLlegada(); if (eLl) { abrirLlegada(true); showToast(eLl, 'warning', 6000); document.getElementById('gdLlegadaDir')?.focus(); return } }
    if (!numeroGuia)  { showToast('Ingresa el N° de Guía', 'warning'); return }
    if (!fechaGuia)   { showToast('Ingresa la fecha de la guía', 'warning'); return }
    if (!S._guiaDespachoLineas || S._guiaDespachoLineas.length === 0) { showToast('Esta venta no tiene productos pendientes', 'warning'); return }
    // Término de despacho OBLIGATORIO antes de la guía (2026-11-10): de la factura o, si no, de su PK
    {
      const vD = await getVentaById(ventaId)
      let termino = vD?.termino_despacho || null
      if (!termino && vD?.packing_id) {
        const { data: pkD } = await supabase.from('packing').select('termino_despacho, numero').eq('id', vD.packing_id).maybeSingle()
        termino = pkD?.termino_despacho || null
      }
      if (!termino) {
        showToast(`Falta el término de despacho de ${vD?.numero || 'la venta'}: defínelo (¿recoge el cliente o lo llevamos?) en Editar factura → Packing y despacho, o en su PK, y vuelve a emitir la guía.`, 'warning', 9000)
        return
      }
    }

    _sincronizarDespachosGuiaDesdeDOM()

    // Validar cantidad + zona + lote en cada despacho, y que no se despache
    // más de lo pendiente por línea, antes de escribir nada. Cuando hay
    // varias líneas del MISMO producto (mismo nombre) el mensaje de error
    // no alcanza para distinguir cuál falta — se agrega "línea N de M" +
    // la cantidad pendiente de esa línea puntual.
    // reservaZona acumula, POR lote+zona, lo que ya se validó en despachos
    // anteriores de este mismo guardado — necesario porque varias líneas
    // (incluso de productos distintos) pueden repartirse del mismo
    // lote+zona, y comparar cada una por separado contra el stock crudo
    // permitiría "reservar" el mismo stock más de una vez.
    const reservaZona = new Map() // filaStockId -> { cantidad, unidades } ya reservado en este guardado
    const despachosValidados = []
    const totalLineas = S._guiaDespachoLineas.length
    for (const [i, l] of S._guiaDespachoLineas.entries()) {
      const etiquetaLinea = totalLineas > 1 ? `"${l.nombre}" (línea ${i + 1} de ${totalLineas}, pendiente ${formatQty(l.cantidad_pendiente)})` : `"${l.nombre}"`
      let totalLinea = 0
      for (const d of l.despachos) {
        if (!d.cantidad || d.cantidad <= 0) continue // fila vacía: se ignora, no bloquea
        if (!d.ubicacion_id) { showToast(`Falta el Almacén/Zona en ${etiquetaLinea}`, 'warning'); return }
        if (!d.lote_id)      { showToast(`Falta el Lote en ${etiquetaLinea}`, 'warning'); return }

        const filaStock = (S._stockUbic || []).find(su => su.lote_id === d.lote_id && su.ubicacion_id === d.ubicacion_id)
        if (!filaStock) {
          showToast(`Stock insuficiente para ${etiquetaLinea} en el lote/zona elegidos (disponible 0).`, 'danger')
          return
        }

        const yaReservado = reservaZona.get(filaStock.id) || { cantidad: 0, unidades: 0 }
        const disponible = parseFloat(filaStock.cantidad || 0) - yaReservado.cantidad
        const disponibleUnid = parseFloat(filaStock.cantidad_unidades || 0) - yaReservado.unidades
        if (d.cantidad > disponible) {
          showToast(`Stock insuficiente para ${etiquetaLinea} en el lote/zona elegidos (disponible ${formatQty(disponible)}).`, 'danger')
          return
        }
        if ((d.cantidad_unidades || 0) > 0 && d.cantidad_unidades > disponibleUnid) {
          showToast(`Unidades insuficientes para ${etiquetaLinea} en el lote/zona elegidos (disponible ${formatQty(disponibleUnid)} und).`, 'danger')
          return
        }
        // Peso variable: la cantidad SIEMPRE debe venir de bultos marcados
        // (toggleBultoDespachoGuia ya la deriva ahí) — si por algún motivo
        // llegó en 0 bultos pero con cantidad > 0 (desincronización de
        // estado), se bloquea en vez de vender "cantidad sin bultos".
        if (d.esPesoVariable && (!d.bultosSeleccionados || d.bultosSeleccionados.length === 0)) {
          showToast(`Marca al menos un bulto para ${etiquetaLinea} (lote de peso variable)`, 'warning')
          return
        }

        reservaZona.set(filaStock.id, { cantidad: yaReservado.cantidad + d.cantidad, unidades: yaReservado.unidades + (d.cantidad_unidades || 0) })

        totalLinea += d.cantidad
        despachosValidados.push({
          detalle_venta_id: l.detalle_venta_id,
          item_id: l.item_id,
          cantidad: d.cantidad,
          cantidad_unidades: d.cantidad_unidades || 0,
          ubicacion_id: d.ubicacion_id,
          lote_id: d.lote_id,
          filaStockId: filaStock.id,
          bultosSeleccionados: d.esPesoVariable ? [...(d.bultosSeleccionados || [])] : null
        })
      }
      if (totalLinea - l.cantidad_pendiente > 0.0001) {
        showToast(`${etiquetaLinea}: estás despachando ${formatQty(totalLinea)} pero solo hay ${formatQty(l.cantidad_pendiente)} pendiente.`, 'danger')
        return
      }
    }

    if (despachosValidados.length === 0) { showToast('No hay cantidades a despachar', 'warning'); return }
    // Guía PARCIAL (2026-10-31): se avisa cuánto queda pendiente para la siguiente guía.
    const _pendTotal = S._guiaDespachoLineas.reduce((t, l) => t + (+l.cantidad_pendiente || 0), 0)
    const _ahora = despachosValidados.reduce((t, d) => t + (+d.cantidad || 0), 0)
    const _queda = parseFloat((_pendTotal - _ahora).toFixed(4))
    if (_queda > 0.0001) {
      const detalle = S._guiaDespachoLineas.map(l => {
        const va = despachosValidados.filter(d => d.detalle_venta_id === l.detalle_venta_id).reduce((t, d) => t + d.cantidad, 0)
        const q = parseFloat((l.cantidad_pendiente - va).toFixed(4))
        return q > 0.0001 ? `• ${l.nombre}: quedan ${formatQty(q)} ${l.unidad_medida || ''}` : null
      }).filter(Boolean).join('\n')
      if (!confirm(`Guía PARCIAL: despachas ${formatQty(_ahora)} de ${formatQty(_pendTotal)} pendientes.\n\n${detalle}\n\nLa venta quedará en estado "parcial" y podrás emitir otra guía por el saldo. ¿Continuar?`)) return
    }
    if (!_confirmarDestinoRealGuia()) return

    const venta = await getVentaById(ventaId)

    // Guardia anti-huérfanos: si ya hay Kardex de esta venta con este mismo
    // N° de guía (restos de una guía borrada a medias), no se crea otra
    // encima — se duplicaría la salida/traslado del stock.
    const restos = await getKardexDeGuia(ventaId, numeroGuia)
    if (restos.length > 0) {
      showToast(`Ya existen ${restos.length} movimiento(s) de Kardex con ${numeroGuia} para esta venta (#${restos.map(r => r.id).join(', #')}) sin guía vigente. Revísalos antes de volver a emitirla.`, 'danger', 9000)
      return
    }

    const guia = await addGuiaDespachoVenta({
      venta_id:      ventaId,
      numero_guia:   numeroGuia,
      fecha_guia:    fechaGuia,
      observaciones,
      ...leerLlegada(),
      created_by:    user.db_id
    })

    if (!guia?.id) { showToast('No se pudo registrar la guía de despacho', 'danger'); return }
    // 2026-11-07: si algo falla DESPUÉS de crear la cabecera, no puede quedar
    // una guía "emitida" sin líneas ni kardex (caso GN01-00000052): se revierte.
    let _lineasOk = 0, _stockTocado = false
    try {
    await registrarUsoGuia(numeroGuia)

    // Destino de la salida en el Kardex: lo define la serie de la guía
    // (T001 → Partners/Customers, GN01 → Partners/90). Fallback Customers.
    const customersZona = await getUbicacionCustomers()
    const destinoKardexId = await _destinoElegidoGuia(numeroGuia, customersZona)
    const destinoReal = _gdDestinosReales.has(String(destinoKardexId))

    // ── VALIDACIONES DE SENTIDO COMÚN (2026-12-29) ──────────────────────────
    // Van AQUÍ, antes de tocar un solo registro: si algo no cuadra la guía no
    // se crea y no hay nada que revertir. Lo disparó la guía GN01-00000089,
    // que mandó 36 kg de SJL2/Zona B a SJL2/Zona B porque nada lo impedía.
    {
      const [_ubs, _alms, _kx, _lts] = await Promise.all([getUbicaciones(), getAlmacenes(), getKardex(), getLotes()])
      const _lM = new Map((_lts || []).map(l => [l.id, l]))
      const _uM = new Map((_ubs || []).map(u => [u.id, u]))
      const _aM = new Map((_alms || []).map(a => [a.id, a]))
      const _zonaNombre = id => { const z = _uM.get(id); return z ? `${_aM.get(z.almacen_id)?.nombre || '?'}/${z.nombre}` : `zona #${id}` }
      const _esVirtual  = id => { const z = _uM.get(id); return z ? !!_aM.get(z.almacen_id)?.es_virtual : false }
      // Primera entrada de cada lote: con eso se detecta una guía fechada
      // antes de que la mercadería existiera.
      const _primeraEnt = {}
      for (const mv of (_kx || [])) {
        if (!(parseFloat(mv.cantidad_entrada || 0) > 0) || !mv.lote_id) continue
        if (!_primeraEnt[mv.lote_id] || mv.fecha < _primeraEnt[mv.lote_id]) _primeraEnt[mv.lote_id] = mv.fecha
      }
      const _fallos = []
      for (const d of despachosValidados) {
        const _lote = _lM.get(d.lote_id) || null
        const errs = validarMovimientoStock({
          tipo_movimiento: 'salida',
          ubicacion_origen_id: d.ubicacion_id,
          ubicacion_destino_id: destinoKardexId,
          fecha: fechaGuia,
          cantidad_entrada: destinoReal ? d.cantidad : 0,
          cantidad_salida: d.cantidad
        }, {
          zonaNombre: _zonaNombre,
          esZonaVirtual: _esVirtual,
          primeraEntradaLote: _primeraEnt[d.lote_id] || null,
          loteNombre: _lote?.numero_lote || ''
        })
        for (const e of errs) if (!_fallos.some(f => f.codigo === e.codigo)) _fallos.push(e)
      }
      if (_fallos.length) {
        showToast(textoErroresMovimiento(_fallos, `La guía ${numeroGuia} no se puede guardar:`), 'danger', 14000)
        const _conAyuda = _fallos.find(f => f.ayuda)
        if (_conAyuda && typeof window.abrirAyuda === 'function') {
          setTimeout(() => window.abrirAyuda(_conAyuda.ayuda), 600)
        }
        return
      }
    }

    // Copia local de las filas de stock_ubicaciones tocadas, para decrementar
    // ACUMULATIVAMENTE cuando varios despachos comparten el mismo
    // filaStockId (mismo lote+zona) — si se leyera cada vez de _stockUbic
    // (caché sin refrescar durante el loop) se pisaría el descuento anterior
    // en vez de sumarlo.
    const stockLocalPorFila = new Map()
    for (const su of (S._stockUbic || [])) stockLocalPorFila.set(su.id, { ...su })

    // Un solo correlativo para toda la guía: las N líneas de kardex que salen
    // de este bucle comparten ALM-01/OUT/00042, igual que en Odoo. Se pide
    // ANTES del bucle — pedirlo por línea daría un documento por producto.
    // Al EDITAR una guía se saca un correlativo nuevo: las filas de kardex se
    // borran y se vuelven a crear, así que el documento se reescribe entero.
    let numDocGuiaDespacho = null
    try {
      numDocGuiaDespacho = await numeroDocKardex({
        tipo_movimiento: 'salida',
        ubicacion_origen_id: (despachosValidados)[0]?.ubicacion_id || null
      })
    } catch (e) { console.warn('correlativo de guía no generado:', e?.message || e) }

    for (const d of despachosValidados) {
      const lote = await getLoteById(d.lote_id)
      const esPesoVariable = d.bultosSeleccionados && d.bultosSeleccionados.length > 0

      // Peso variable: NO se resta a mano — el lote se recalcula desde sus
      // bultos DESPUÉS de marcarlos 'vendido' (más abajo, una vez que existe
      // el id de detalle_guias_despacho_venta que necesitan). Estos valores
      // son provisionales solo para no dejar variables sin definir; el
      // Kardex usa los definitivos, calculados después del recálculo.
      let nuevaCantidadLote, nuevaUnidadesLote
      if (esPesoVariable) {
        nuevaCantidadLote = parseFloat(lote?.cantidad || 0)
        nuevaUnidadesLote = parseFloat(lote?.cantidad_unidades || 0)
      } else {
        nuevaCantidadLote = parseFloat(((parseFloat(lote?.cantidad) || 0) - d.cantidad).toFixed(4))
        nuevaUnidadesLote = Math.max(0, parseFloat(((parseFloat(lote?.cantidad_unidades) || 0) - (d.cantidad_unidades || 0)).toFixed(4)))
        _stockTocado = true
        await updateLote(d.lote_id, { cantidad: nuevaCantidadLote, cantidad_unidades: nuevaUnidadesLote })
      }

      const filaStock = stockLocalPorFila.get(d.filaStockId)
      _stockTocado = true
      const nuevaCantidadZona = parseFloat(((parseFloat(filaStock?.cantidad) || 0) - d.cantidad).toFixed(4))
      const nuevaUnidadesZona = Math.max(0, parseFloat(((parseFloat(filaStock?.cantidad_unidades) || 0) - (d.cantidad_unidades || 0)).toFixed(4)))
      if (filaStock) { filaStock.cantidad = nuevaCantidadZona; filaStock.cantidad_unidades = nuevaUnidadesZona } // acumular para el próximo despacho de esta misma fila
      if (nuevaCantidadZona <= 0) {
        await deleteStockUbicacion(d.filaStockId)
        stockLocalPorFila.delete(d.filaStockId)
      } else {
        await updateStockUbicacion(d.filaStockId, { cantidad: nuevaCantidadZona, cantidad_unidades: nuevaUnidadesZona })
      }

      // El detalle de guía de despacho se inserta ANTES del Kardex: si el
      // lote es de peso variable, marcar los bultos vendidos necesita el id
      // de esta fila (detalle_guia_despacho_id), y el recálculo del lote que
      // sigue debe terminar antes de armar el saldo del Kardex.
      const detalleGuia = await addDetalleGuiaDespachoVenta({
        guia_id:            guia.id,
        detalle_venta_id:   d.detalle_venta_id,
        item_id:            d.item_id,
        cantidad:           d.cantidad,
        cantidad_unidades:  d.cantidad_unidades || 0,
        numero_lote:        lote?.numero_lote || '',
        lote_id:            d.lote_id,
        ubicacion_id:       d.ubicacion_id
      })
      if (!detalleGuia?.id) throw new Error(`no se pudo registrar la línea de ${S._guiaDespachoLineas.find(l => l.detalle_venta_id === d.detalle_venta_id)?.nombre || 'un producto'} en la guía`)
      _lineasOk++

      if (esPesoVariable) {
        for (const bultoId of d.bultosSeleccionados) {
          // Destino zona real → 'custodiado' y el bulto pasa físicamente a esa zona.
          await updateLoteBulto(bultoId, {
            estado: destinoReal ? 'custodiado' : 'vendido',
            ...(destinoReal ? { ubicacion_id: destinoKardexId } : {}),
            detalle_venta_id: d.detalle_venta_id,
            detalle_guia_despacho_id: detalleGuia?.id || null
          })
        }
        const recalc = await recalcularLoteDesdeBultos(d.lote_id)
        nuevaCantidadLote = recalc.cantidad
        nuevaUnidadesLote = recalc.cantidad_unidades
      }

      // Kardex: salida de la zona real hacia Partners/Customers (externo).
      // costo_unitario viene del lote (costeo por identificación específica).
      // saldo_* usa nuevaCantidadLote/nuevaUnidadesLote YA definitivos
      // (recalculados desde bultos arriba si aplica).
      const costoUnitLote = parseFloat(lote?.costo_unitario || 0)
      await addKardexMovimiento({
        item_id:              d.item_id,
        lote_id:               d.lote_id,
        ubicacion_origen_id:   d.ubicacion_id,
        ubicacion_destino_id:  destinoKardexId,
        fecha:                 fechaGuia,
        tipo_movimiento:       'salida',
        numero_documento:      numDocGuiaDespacho,
        concepto:              'Venta - salida de almacén (guía de despacho)' + (destinoReal ? ' → zona real' : ''),
        documento_referencia:  numeroGuia,
        // Destino = zona REAL (no virtual): la mercadería entra a esa zona en
        // la MISMA fila (como un traslado) para que stock_ubicaciones la sume.
        cantidad_entrada:      destinoReal ? d.cantidad : 0,
        cantidad_salida:       d.cantidad,
        cantidad_unidades_entrada: destinoReal ? (d.cantidad_unidades || 0) : 0,
        cantidad_unidades_salida:  d.cantidad_unidades || 0,
        costo_unitario:        costoUnitLote,
        valor_entrada:         destinoReal ? parseFloat((d.cantidad * costoUnitLote).toFixed(2)) : 0,
        valor_salida:          parseFloat((d.cantidad * costoUnitLote).toFixed(2)),
        moneda:                lote?.moneda || 'PEN',
        tipo_cambio:            parseFloat(lote?.tipo_cambio) || 1,
        costo_unit_original:    parseFloat(lote?.costo_unit_original ?? costoUnitLote),
        saldo_cantidad:        (destinoReal && !esPesoVariable) ? nuevaCantidadLote + d.cantidad : nuevaCantidadLote,
        saldo_valor:           parseFloat((((destinoReal && !esPesoVariable) ? nuevaCantidadLote + d.cantidad : nuevaCantidadLote) * costoUnitLote).toFixed(2)),
        saldo_unidades:        (destinoReal && !esPesoVariable) ? nuevaUnidadesLote + (d.cantidad_unidades || 0) : nuevaUnidadesLote,
        venta_id:              ventaId,
        created_by:            user.db_id
      })

      // Trazabilidad rápida en detalle_ventas (referencial): si la línea se
      // despachó de un solo lote, queda ese lote/zona; si se repartió entre
      // varios, queda el ÚLTIMO — para el detalle exacto por lote, la fuente
      // real es detalle_guias_despacho_venta.
      await updateDetalleVenta(d.detalle_venta_id, {
        lote_id: d.lote_id,
        ubicacion_id: d.ubicacion_id,
        costo_unitario: costoUnitLote
      })
    }
    } catch (errLineas) {
      if (_lineasOk === 0 && !_stockTocado) {
        try { await deleteGuiaDespachoVenta(guia.id) } catch (_) { /* se reporta abajo */ }
        throw new Error(`la guía ${numeroGuia} NO se registró (${errLineas.message}). No se movió stock: corrige y vuelve a guardar.`)
      }
      throw new Error(`la guía ${numeroGuia} quedó INCOMPLETA (${_lineasOk} línea(s) grabadas): ${errLineas.message}. Revísala en Guías de Despacho antes de seguir.`)
    }

    // Recalcular estado_despacho de la venta: comparar total despachado
    // (incluye esta guía recién guardada) contra el total vendido.
    await _recalcularEstadoDespachoVenta(ventaId)

    showToast('Guía de despacho registrada: stock actualizado en Inventario', 'success')
    window.cerrarModalNuevaGuiaDespacho()
    S._guiaDespachoLineas = []

    // Refrescar cachés locales de stock/lotes (se acaban de consumir).
    const [lotesFrescos, stockFresco] = await Promise.all([getLotes(), getStockUbicaciones()])
    S._lotes = lotesFrescos
    S._stockUbic = stockFresco
    S._lotesMap = {}
    for (const lo of (S._lotes || [])) S._lotesMap[lo.id] = lo

    await renderGuiasDespachoVenta(true)
    await renderVentas(true)
  } catch (error) {
    console.error('Error en guardarGuiaDespachoVenta:', error)
    showToast('Error: ' + error.message, 'danger')
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Guardar Guía (descuenta stock)' }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// EDITAR GUÍA EN 2 MODOS (2026-12-10)
// ────────────────────────────────────────────────────────────────────────────
// La gran mayoría de las correcciones a una guía emitida son de CABECERA
// (dirección de entrega, fecha, N°, observaciones) y no tocan un gramo de
// mercadería. Antes, cualquier edición revertía y reaplicaba TODO el
// stock/kardex — como demoler la casa para cambiar el número de la puerta.
// Ahora "Editar guía" abre en modo 'cabecera' con las líneas en SOLO LECTURA,
// y el botón "Editar líneas" es el único que activa el flujo pesado.
// ════════════════════════════════════════════════════════════════════════════

/** Tabla de líneas en solo lectura (modo 'cabecera'). */
export function _renderLineasGuiaSoloLectura() {
  const container = document.getElementById('tabla-detalle-guia-despacho')
  if (!container) return
  const zonaNombre = (id) => {
    const z = (S._guiaDespachoZonasCache || []).find(zz => zz.id === id)
    return z ? `${z.almacenNombre} — ${z.nombre}` : (id ? `Zona #${id}` : '—')
  }
  const lineas = (S._guiaDespachoLineas || []).filter(l => (l.despachos || []).some(d => (parseFloat(d.cantidad) || 0) > 0))
  if (lineas.length === 0) {
    container.innerHTML = '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Esta guía no tiene líneas con cantidad.</p>'
    return
  }
  let filas = ''
  for (const l of lineas) {
    for (const d of l.despachos) {
      if (!(parseFloat(d.cantidad) > 0)) continue
      filas += `
        <tr>
          <td>${_escGD(l.sku ? '(' + l.sku + ') ' : '')}${_escGD(l.nombre)}</td>
          <td style="text-align:right;">${formatQty(d.cantidad)} ${_escGD(l.unidad_medida || '')}</td>
          <td style="text-align:right;">${d.cantidad_unidades ? formatQty(d.cantidad_unidades) : '—'}</td>
          <td>${_escGD(zonaNombre(d.ubicacion_id))}</td>
          <td>${_escGD(S._lotesMap[d.lote_id]?.numero_lote || (d.lote_id ? '#' + d.lote_id : '—'))}</td>
        </tr>`
    }
  }
  container.innerHTML = `
    <div style="padding:8px 10px; margin-bottom:10px; border-radius:var(--radius-md); background:var(--bg-secondary); color:var(--text-secondary); font-size:0.85rem;">
      🔒 Líneas en solo lectura: guardando así <strong>no se mueve stock ni kardex</strong>, solo se actualiza la cabecera.
      Para cambiar productos, cantidades, lotes o zonas usa <strong>✏️ Editar líneas</strong>.
    </div>
    <div style="overflow-x:auto;">
      <table style="min-width:640px;">
        <thead><tr><th>Producto</th><th style="text-align:right;">Cantidad</th><th style="text-align:right;">N° Unid.</th><th>Almacén / Zona</th><th>N° de Lote</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
    </div>`
}

/** Pasa el modal de 'cabecera' a 'lineas' (flujo que revierte y reaplica stock). */
window.activarEdicionLineasGuia = async function () {
  if (S._guiaDespachoModo !== 'cabecera' || !S._guiaDespachoEditId) return
  const conPesoVariable = (S._guiaDespachoLineas || []).some(l => (l.despachos || []).some(d => S._lotesMap[d.lote_id]?.es_peso_variable))
  if (conPesoVariable) {
    showToast('Esta guía tiene lotes de peso variable (bultos): las líneas no se pueden editar aquí. La cabecera sí — para cambiar líneas, elimínala y créala de nuevo.', 'warning', 8000)
    return
  }
  if (!confirm(
    'Vas a editar las LÍNEAS de la guía.\n\n' +
    'Al guardar se revertirá el stock/kardex que esta guía movió y se volverá a aplicar con los valores nuevos.\n\n' +
    '¿Continuar?'
  )) return

  S._guiaDespachoModo = 'lineas'
  const btnLineas = document.getElementById('btnEditarLineasGuia')
  if (btnLineas) btnLineas.style.display = 'none'
  const aviso = document.getElementById('gd-edicion-aviso')
  if (aviso) {
    aviso.style.display = 'block'
    aviso.textContent = 'Editando LÍNEAS: al guardar se revierte el stock/kardex anterior y se vuelve a aplicar con estos valores — no hace falta eliminar y recrear.'
  }
  const btn = document.getElementById('btnGuardarGuiaDespachoVenta')
  if (btn) { btn.textContent = 'Guardar cambios (recalcula stock)'; btn.onclick = () => window.guardarEdicionGuiaDespachoVenta() }
  await _refrescarStockLoteEnVivo()
  _renderTablaDetalleGuiaDespacho()
}

/**
 * Guarda SOLO la cabecera de una guía emitida: dirección de entrega, fecha,
 * N° de guía, destino y observaciones. No toca lotes, stock_ubicaciones ni
 * cantidades. Lo único que sincroniza en el kardex son los datos que viven
 * también ahí (documento_referencia = N° de guía, fecha, destino), porque si
 * no se desincronizan y después la guía ya no se puede revertir ni eliminar.
 * Cambiar el destino hacia/desde una ZONA REAL sí mueve stock → se exige
 * pasar por "Editar líneas".
 */
window.guardarCabeceraGuiaDespacho = async function () {
  const btn = document.getElementById('btnGuardarGuiaDespachoVenta')
  if (btn?.disabled) return
  const guiaId = S._guiaDespachoEditId
  if (!guiaId) { showToast('No hay guía en edición', 'danger'); return }
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...' }
  try {
    const numeroGuia    = document.getElementById('gdNumeroGuia')?.value?.trim()
    const fechaGuia     = document.getElementById('gdFechaGuia')?.value
    const observaciones = document.getElementById('gdObservaciones')?.value?.trim() || null

    { const eLl = validarLlegada(); if (eLl) { abrirLlegada(true); showToast(eLl, 'warning', 6000); document.getElementById('gdLlegadaDir')?.focus(); return } }
    if (!numeroGuia) { showToast('Ingresa el N° de Guía', 'warning'); return }
    if (!fechaGuia)  { showToast('Ingresa la fecha de la guía', 'warning'); return }

    const guiaOriginal = await getGuiaDespachoVentaById(guiaId)
    if (!guiaOriginal) { showToast('La guía ya no existe', 'danger'); return }
    if (estaAnulado(guiaOriginal)) { showToast('Esta guía está anulada: no se puede editar', 'warning'); return }

    const cambiaNumero = numeroGuia !== guiaOriginal.numero_guia
    if (cambiaNumero) {
      const existe = (await getGuiasDespachoVenta(true) || []).some(g => g.id !== guiaId && g.numero_guia === numeroGuia && _guiaEstaVigente(g))
      if (existe) { showToast(`Ya existe la guía ${numeroGuia}`, 'danger'); return }
    }
    const cambiaFecha = String(fechaGuia) !== String(guiaOriginal.fecha_guia || '')

    // ── Destino: solo se admite aquí si NO mueve stock ────────────────────
    const ventaId = guiaOriginal.venta_id
    const kardexGuia = ((await getKardexByVenta(ventaId).catch(() => [])) || [])
      .filter(k => k.documento_referencia === guiaOriginal.numero_guia)
    const destinoViejo = kardexGuia.find(k => k.tipo_movimiento === 'salida' && k.ubicacion_destino_id)?.ubicacion_destino_id || null
    const destinoNuevo = parseInt(document.getElementById('gdDestino')?.value || 0) || null
    const cambiaDestino = !!(destinoNuevo && destinoViejo && destinoNuevo !== destinoViejo)
    if (cambiaDestino && (_gdDestinosReales.has(String(destinoNuevo)) || _gdDestinosReales.has(String(destinoViejo)))) {
      showToast('Ese cambio de destino involucra una ZONA REAL: mueve stock, así que no se puede hacer desde la cabecera. Usa "✏️ Editar líneas (recalcula stock)".', 'warning', 9000)
      return
    }

    // ── Kardex primero: si falla, la guía queda intacta ───────────────────
    const camposKardex = {}
    if (cambiaNumero)  camposKardex.documento_referencia = numeroGuia
    if (cambiaFecha)   camposKardex.fecha = fechaGuia
    if (cambiaDestino) camposKardex.ubicacion_destino_id = destinoNuevo
    const tocaKardex = Object.keys(camposKardex).length > 0 && kardexGuia.length > 0
    if (tocaKardex) {
      const { error } = await supabase.from('kardex').update(camposKardex).in('id', kardexGuia.map(k => k.id))
      if (error) throw new Error(`no se pudo actualizar el Kardex de ${guiaOriginal.numero_guia}: ${error.message}. No se cambió nada.`)
    }

    try {
      await updateGuiaDespachoVenta(guiaId, { numero_guia: numeroGuia, fecha_guia: fechaGuia, observaciones, ...leerLlegada() })
    } catch (errCab) {
      // Deshacer el kardex para no dejarlo apuntando a un N° que la guía no tiene.
      if (tocaKardex) {
        const revertir = {}
        if (cambiaNumero)  revertir.documento_referencia = guiaOriginal.numero_guia
        if (cambiaFecha)   revertir.fecha = guiaOriginal.fecha_guia
        if (cambiaDestino) revertir.ubicacion_destino_id = destinoViejo
        await supabase.from('kardex').update(revertir).in('id', kardexGuia.map(k => k.id))
      }
      throw errCab
    }

    if (cambiaNumero) await registrarUsoGuia(numeroGuia)

    showToast(`Guía ${numeroGuia} actualizada (cabecera): no se movió stock ✅`, 'success')
    window.cerrarModalNuevaGuiaDespacho()
    S._guiaDespachoLineas = []
    _invalidarCacheVentas()
    await renderGuiasDespachoVenta(true)
    await renderVentas(true)
  } catch (error) {
    console.error('Error en guardarCabeceraGuiaDespacho:', error)
    showToast('Error al guardar la cabecera de la guía: ' + error.message, 'danger')
  } finally {
    // Solo se repone el texto si el modal sigue en edición: al guardar bien,
    // cerrarModalNuevaGuiaDespacho ya lo dejó en "Guardar Guía".
    if (btn) { btn.disabled = false; if (S._guiaDespachoEditId) btn.textContent = 'Guardar cambios de cabecera' }
  }
}

/**
 * Guarda la edición de una guía YA emitida (abierta con editarGuiaDespachoVenta):
 * valida los despachos nuevos igual que al crear, y solo si todo cuadra
 * revierte el stock/kardex que la guía había movido y lo vuelve a aplicar con
 * los valores nuevos — sobre la MISMA fila de guías_despacho_venta (mismo N°
 * de guía, mismo id), sin pasar por eliminar+recrear.
 */
window.guardarEdicionGuiaDespachoVenta = async function () {
  const btn = document.getElementById('btnGuardarGuiaDespachoVenta')
  if (btn?.disabled) return
  const guiaId = S._guiaDespachoEditId
  if (!guiaId) { showToast('No hay guía en edición', 'danger'); return }
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...' }
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const ventaId       = parseInt(document.getElementById('gdVenta')?.value || 0)
    const numeroGuia     = document.getElementById('gdNumeroGuia')?.value?.trim()
    const fechaGuia      = document.getElementById('gdFechaGuia')?.value
    const observaciones  = document.getElementById('gdObservaciones')?.value?.trim() || null

    if (!ventaId)    { showToast('Venta inválida', 'danger'); return }
    { const eLl = validarLlegada(); if (eLl) { abrirLlegada(true); showToast(eLl, 'warning', 6000); document.getElementById('gdLlegadaDir')?.focus(); return } }
    if (!numeroGuia) { showToast('Ingresa el N° de Guía', 'warning'); return }
    if (!fechaGuia)  { showToast('Ingresa la fecha de la guía', 'warning'); return }
    if (!S._guiaDespachoLineas || S._guiaDespachoLineas.length === 0) { showToast('No hay productos en esta guía', 'warning'); return }

    const guiaOriginal = await getGuiaDespachoVentaById(guiaId)
    if (!guiaOriginal) { showToast('La guía ya no existe', 'danger'); return }
    if (numeroGuia !== guiaOriginal.numero_guia) {
      const existe = (await getGuiasDespachoVenta(true) || []).some(g => g.id !== guiaId && g.numero_guia === numeroGuia && _guiaEstaVigente(g))
      if (existe) { showToast(`Ya existe la guía ${numeroGuia}`, 'danger'); return }
    }

    _sincronizarDespachosGuiaDesdeDOM()

    // Misma validación que guardarGuiaDespachoVenta: cantidad/zona/lote por
    // línea, sin pasarse de lo pendiente — que ya excluye la reserva vieja de
    // esta misma guía (ver editarGuiaDespachoVenta), así que reusar el mismo
    // lote/zona con la misma cantidad de antes siempre pasa esta validación.
    const reservaZona = new Map()
    const despachosValidados = []
    const totalLineas = S._guiaDespachoLineas.length
    for (const [i, l] of S._guiaDespachoLineas.entries()) {
      const etiquetaLinea = totalLineas > 1 ? `"${l.nombre}" (línea ${i + 1} de ${totalLineas}, pendiente ${formatQty(l.cantidad_pendiente)})` : `"${l.nombre}"`
      let totalLinea = 0
      for (const d of l.despachos) {
        if (!d.cantidad || d.cantidad <= 0) continue
        if (!d.ubicacion_id) { showToast(`Falta el Almacén/Zona en ${etiquetaLinea}`, 'warning'); return }
        if (!d.lote_id)      { showToast(`Falta el Lote en ${etiquetaLinea}`, 'warning'); return }

        // Disponible = stock actual de esa zona + lo que ESTA guía ya tiene
        // afuera ahí (se le devuelve al revertir) − lo ya comprometido por
        // otras filas de este mismo guardado. Si la fila de stock desapareció
        // (el lote quedó en 0), la reserva propia alcanza para revalidarla:
        // _revertirStockGuiaDespacho la vuelve a crear.
        const filaStock = (S._stockUbic || []).find(su => su.lote_id === d.lote_id && su.ubicacion_id === d.ubicacion_id)
        const propia = _reservaPropia(d.lote_id, d.ubicacion_id)
        if (!filaStock && propia.cantidad <= 0) {
          showToast(`Stock insuficiente para ${etiquetaLinea} en el lote/zona elegidos (disponible 0).`, 'danger')
          return
        }
        const claveZona = _claveReserva(d.lote_id, d.ubicacion_id)
        const yaReservado = reservaZona.get(claveZona) || { cantidad: 0, unidades: 0 }
        const disponible = parseFloat(filaStock?.cantidad || 0) + propia.cantidad - yaReservado.cantidad
        const disponibleUnid = parseFloat(filaStock?.cantidad_unidades || 0) + propia.unidades - yaReservado.unidades
        if (d.cantidad > disponible) {
          showToast(`Stock insuficiente para ${etiquetaLinea} en el lote/zona elegidos (disponible ${formatQty(disponible)}${propia.cantidad > 0 ? `, incluye ${formatQty(propia.cantidad)} de esta guía` : ''}).`, 'danger')
          return
        }
        if ((d.cantidad_unidades || 0) > 0 && d.cantidad_unidades > disponibleUnid) {
          showToast(`Unidades insuficientes para ${etiquetaLinea} en el lote/zona elegidos (disponible ${formatQty(disponibleUnid)} und).`, 'danger')
          return
        }
        if (d.esPesoVariable) {
          showToast(`"${l.nombre}" quedó en un lote de peso variable: este editor no soporta bultos. Elimina la guía y créala de nuevo.`, 'danger')
          return
        }

        reservaZona.set(claveZona, { cantidad: yaReservado.cantidad + d.cantidad, unidades: yaReservado.unidades + (d.cantidad_unidades || 0) })
        totalLinea += d.cantidad
        // Sin filaStockId: al revertir, una fila que estaba en 0 se recrea con
        // id NUEVO (addStockUbicacion), así que el id de ahora puede quedar
        // obsoleto. Se re-resuelve por (lote, zona) después de revertir.
        despachosValidados.push({
          detalle_venta_id: l.detalle_venta_id, item_id: l.item_id,
          cantidad: d.cantidad, cantidad_unidades: d.cantidad_unidades || 0,
          ubicacion_id: d.ubicacion_id, lote_id: d.lote_id
        })
      }
      if (totalLinea - l.cantidad_pendiente > 0.0001) {
        showToast(`${etiquetaLinea}: estás despachando ${formatQty(totalLinea)} pero solo hay ${formatQty(l.cantidad_pendiente)} pendiente.`, 'danger')
        return
      }
    }

    if (despachosValidados.length === 0) { showToast('No hay cantidades a despachar', 'warning'); return }
    if (!_confirmarDestinoRealGuia()) return

    if (!confirm(
      `Se revertirá el stock/kardex que la guía ${guiaOriginal.numero_guia} había movido y se volverá a aplicar con los valores nuevos.\n\n¿Confirmar?`
    )) { if (btn) { btn.disabled = false; btn.textContent = 'Guardar cambios (recalcula stock)' }; return }

    // ── 1) Revertir TODO lo que esta guía había movido (sin borrar la guía) ──
    await _revertirStockGuiaDespacho(guiaId)
    const detallesViejos = await getDetalleGuiasDespachoVenta(guiaId)
    for (const dv of (detallesViejos || [])) await deleteDetalleGuiaDespachoVenta(dv.id)

    // ── 2) Cabecera de la guía (mismo id, mismo N° salvo que se haya editado) ─
    await updateGuiaDespachoVenta(guiaId, { numero_guia: numeroGuia, fecha_guia: fechaGuia, observaciones, ...leerLlegada() })

    // ── 3) Aplicar los despachos nuevos sobre la MISMA guía — idéntico al
    //       loop de guardarGuiaDespachoVenta, salvo que no vuelve a crear la
    //       fila de guías_despacho_venta (ya existe, recién actualizada). ──
    await _refrescarStockLoteEnVivo()
    const customersZona = await getUbicacionCustomers()
    const destinoKardexId = await _destinoElegidoGuia(numeroGuia, customersZona)
    const destinoReal = _gdDestinosReales.has(String(destinoKardexId))
    await registrarUsoGuia(numeroGuia)
    // Mapa por (lote|zona), NO por id de fila: la reversión de arriba pudo
    // recrear filas que estaban en 0, con ids nuevos.
    const stockLocalPorZona = new Map()
    for (const su of (S._stockUbic || [])) stockLocalPorZona.set(_claveReserva(su.lote_id, su.ubicacion_id), { ...su })

    // Chequeo previo: si alguna zona no reapareció tras revertir, se corta
    // ANTES de escribir nada (si no, la guía quedaría a medio reaplicar).
    {
      const faltan = despachosValidados
        .filter(d => !stockLocalPorZona.has(_claveReserva(d.lote_id, d.ubicacion_id)))
        .map(d => S._lotesMap[d.lote_id]?.numero_lote || `lote #${d.lote_id}`)
      if (faltan.length) throw new Error(`tras revertir la guía no se encontró el stock de ${[...new Set(faltan)].join(', ')} en la zona elegida. No se reaplicó nada: revisa Inventario.`)
    }

    // Un solo correlativo para toda la guía: las N líneas de kardex que salen
    // de este bucle comparten ALM-01/OUT/00042, igual que en Odoo. Se pide
    // ANTES del bucle — pedirlo por línea daría un documento por producto.
    // Al EDITAR una guía se saca un correlativo nuevo: las filas de kardex se
    // borran y se vuelven a crear, así que el documento se reescribe entero.
    let numDocGuiaDespacho = null
    try {
      numDocGuiaDespacho = await numeroDocKardex({
        tipo_movimiento: 'salida',
        ubicacion_origen_id: (despachosValidados)[0]?.ubicacion_id || null
      })
    } catch (e) { console.warn('correlativo de guía no generado:', e?.message || e) }

    for (const d of despachosValidados) {
      const lote = await getLoteById(d.lote_id)
      const nuevaCantidadLote = parseFloat(((parseFloat(lote?.cantidad) || 0) - d.cantidad).toFixed(4))
      const nuevaUnidadesLote = Math.max(0, parseFloat(((parseFloat(lote?.cantidad_unidades) || 0) - (d.cantidad_unidades || 0)).toFixed(4)))
      await updateLote(d.lote_id, { cantidad: nuevaCantidadLote, cantidad_unidades: nuevaUnidadesLote })

      const claveZona = _claveReserva(d.lote_id, d.ubicacion_id)
      const filaStock = stockLocalPorZona.get(claveZona)
      if (!filaStock) throw new Error(`no se encontró la fila de stock del lote ${lote?.numero_lote || d.lote_id} en la zona elegida después de revertir la guía. No se aplicó este despacho: revisa Inventario antes de reintentar.`)
      const nuevaCantidadZona = parseFloat(((parseFloat(filaStock.cantidad) || 0) - d.cantidad).toFixed(4))
      const nuevaUnidadesZona = Math.max(0, parseFloat(((parseFloat(filaStock.cantidad_unidades) || 0) - (d.cantidad_unidades || 0)).toFixed(4)))
      filaStock.cantidad = nuevaCantidadZona; filaStock.cantidad_unidades = nuevaUnidadesZona
      if (nuevaCantidadZona <= 0) {
        await deleteStockUbicacion(filaStock.id)
        stockLocalPorZona.delete(claveZona)
      } else {
        await updateStockUbicacion(filaStock.id, { cantidad: nuevaCantidadZona, cantidad_unidades: nuevaUnidadesZona })
      }

      await addDetalleGuiaDespachoVenta({
        guia_id:            guiaId,
        detalle_venta_id:   d.detalle_venta_id,
        item_id:            d.item_id,
        cantidad:           d.cantidad,
        cantidad_unidades:  d.cantidad_unidades || 0,
        numero_lote:        lote?.numero_lote || '',
        lote_id:            d.lote_id,
        ubicacion_id:       d.ubicacion_id
      })

      const costoUnitLote = parseFloat(lote?.costo_unitario || 0)
      await addKardexMovimiento({
        item_id:              d.item_id,
        lote_id:               d.lote_id,
        ubicacion_origen_id:   d.ubicacion_id,
        ubicacion_destino_id:  destinoKardexId,
        fecha:                 fechaGuia,
        tipo_movimiento:       'salida',
        numero_documento:      numDocGuiaDespacho,
        concepto:              'Venta - salida de almacén (guía de despacho, editada)' + (destinoReal ? ' → zona real' : ''),
        documento_referencia:  numeroGuia,
        // Destino = zona REAL (no virtual): la mercadería entra a esa zona en
        // la MISMA fila (como un traslado) para que stock_ubicaciones la sume.
        cantidad_entrada:      destinoReal ? d.cantidad : 0,
        cantidad_salida:       d.cantidad,
        cantidad_unidades_entrada: destinoReal ? (d.cantidad_unidades || 0) : 0,
        cantidad_unidades_salida:  d.cantidad_unidades || 0,
        costo_unitario:        costoUnitLote,
        valor_entrada:         destinoReal ? parseFloat((d.cantidad * costoUnitLote).toFixed(2)) : 0,
        valor_salida:          parseFloat((d.cantidad * costoUnitLote).toFixed(2)),
        moneda:                lote?.moneda || 'PEN',
        tipo_cambio:            parseFloat(lote?.tipo_cambio) || 1,
        costo_unit_original:    parseFloat(lote?.costo_unit_original ?? costoUnitLote),
        saldo_cantidad:        destinoReal ? nuevaCantidadLote + d.cantidad : nuevaCantidadLote,
        saldo_valor:           parseFloat(((destinoReal ? nuevaCantidadLote + d.cantidad : nuevaCantidadLote) * costoUnitLote).toFixed(2)),
        saldo_unidades:        destinoReal ? nuevaUnidadesLote + (d.cantidad_unidades || 0) : nuevaUnidadesLote,
        venta_id:              ventaId,
        created_by:            user.db_id
      })

      await updateDetalleVenta(d.detalle_venta_id, {
        lote_id: d.lote_id,
        ubicacion_id: d.ubicacion_id,
        costo_unitario: costoUnitLote
      })
    }

    await _recalcularEstadoDespachoVenta(ventaId)

    showToast(`Guía ${numeroGuia} actualizada: stock recalculado ✅`, 'success')
    window.cerrarModalNuevaGuiaDespacho()
    S._guiaDespachoLineas = []

    const [lotesFrescos, stockFresco] = await Promise.all([getLotes(), getStockUbicaciones()])
    S._lotes = lotesFrescos
    S._stockUbic = stockFresco
    S._lotesMap = {}
    for (const lo of (S._lotes || [])) S._lotesMap[lo.id] = lo

    _invalidarCacheVentas()
    await renderGuiasDespachoVenta(true)
    await renderVentas(true)
  } catch (error) {
    console.error('Error en guardarEdicionGuiaDespachoVenta:', error)
    showToast('Error al guardar la edición de la guía: ' + error.message, 'danger')
  } finally {
    if (btn) { btn.disabled = false; if (S._guiaDespachoEditId) btn.textContent = 'Guardar cambios (recalcula stock)' }
  }
}
