// ============================================================================
// compras/compra-nueva.js — parte de compras.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { validarPerfilContacto } from '../shared/perfil-contacto.js?v=67'
import { vincularTCEnVivo } from '../tc-en-vivo.js?v=67'
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { getCompraById, getCompras, getOrderCompraById, getOrderCompraDetalles, getItemById, updateOrderCompra, addCompra, addCompraDetalle, getSuppliers, getContactById, generarAsientoCompra, subirAdjuntoCompra, getUrlAdjuntoCompra, eliminarAdjuntoCompra } from '../supabase-data.js?v=67'
import { ASIENTOS_AUTO_COMPRAS_ACTIVO } from '../config-asientos-auto.js?v=67'
import { showToast, formatNumber, pintarDocumentoContacto } from '../helpers.js?v=67'
import { getModuloConfig } from '../config-modulo.js?v=67'
import { renderEditorCronograma, actualizarCronograma, leerCronograma } from '../cronograma.js?v=67'
import { _invalidarCacheCompras } from './anulacion.js?v=67'
import { _aplicarAnticiposSeleccionados, _cargarAnticiposDisponiblesProveedor } from './compra-servicio-anticipo.js?v=67'
import { renderCompras } from './compras-lista.js?v=67'
import { _crearCuentaPagarSiFactura, cargarItemsSelectDetalle, renderOrdenes } from './ordenes-compra.js?v=67'
import { refrescarBuscador } from '../buscador-select.js?v=67'
import { poblarTodosIGV } from '../shared/igv-tipos.js?v=67'
import { poblarSelectComprobante } from '../shared/tipos-comprobante.js?v=67'

// ============================================================================
// ADJUNTO DE COMPRA — 1 documento (PDF/JPEG/PNG) por compra. Pensado para
// gastos que se registran antes de que llegue la factura física (ej.
// comisión bancaria de una letra: se conoce el monto de inmediato, el PDF
// del banco llega después). Se sube/reemplaza/ve/borra desde el kebab de
// cualquier fila de la tabla Compras.
// ============================================================================

window.abrirModalAdjuntoCompra = async function (compraId) {
  try {
    const compra = await getCompraById(compraId)
    if (!compra) { showToast('Compra no encontrada', 'danger'); return }

    document.getElementById('adjCompraId').value = compraId
    const archivoInput = document.getElementById('adjArchivo')
    if (archivoInput) archivoInput.value = ''

    const actualDiv = document.getElementById('adjActual')
    const btnEliminar = document.getElementById('btnEliminarAdjunto')

    if (compra.adjunto_url) {
      let urlFirmada = null
      try { urlFirmada = await getUrlAdjuntoCompra(compra.adjunto_url) } catch (e) { console.error(e) }
      actualDiv.innerHTML = urlFirmada
        ? `<div class="badge badge-success">📎 ${compra.adjunto_nombre || 'Documento'}</div> · <a href="${urlFirmada}" target="_blank" rel="noopener">Ver / descargar</a>`
        : `<div class="badge badge-warning">📎 ${compra.adjunto_nombre || 'Documento'} (no se pudo generar el enlace)</div>`
      if (btnEliminar) btnEliminar.style.display = ''
    } else {
      actualDiv.innerHTML = '<span style="color:var(--text-secondary);">Esta compra todavía no tiene documento adjunto.</span>'
      if (btnEliminar) btnEliminar.style.display = 'none'
    }

    window.openModal('modal-adjunto-compra')
  } catch (error) {
    console.error('Error en abrirModalAdjuntoCompra:', error)
    showToast('Error: ' + error.message, 'danger')
  }
}

window.guardarAdjuntoCompra = async function () {
  try {
    const compraId = parseInt(document.getElementById('adjCompraId')?.value || 0)
    const archivo = document.getElementById('adjArchivo')?.files?.[0]
    if (!compraId) { showToast('Compra no válida', 'danger'); return }
    if (!archivo) { showToast('Selecciona un archivo', 'warning'); return }

    await subirAdjuntoCompra(compraId, archivo)
    showToast('Documento subido', 'success')
    window.closeModal('modal-adjunto-compra')
    _invalidarCacheCompras()
    await renderCompras(true)
  } catch (error) {
    console.error('Error en guardarAdjuntoCompra:', error)
    showToast('Error: ' + error.message, 'danger')
  }
}

window.eliminarAdjuntoCompraActual = async function () {
  try {
    const compraId = parseInt(document.getElementById('adjCompraId')?.value || 0)
    if (!compraId) return
    if (!confirm('¿Eliminar el documento adjunto de esta compra?')) return

    await eliminarAdjuntoCompra(compraId)
    showToast('Documento eliminado', 'success')
    window.closeModal('modal-adjunto-compra')
    _invalidarCacheCompras()
    await renderCompras(true)
  } catch (error) {
    console.error('Error en eliminarAdjuntoCompraActual:', error)
    showToast('Error: ' + error.message, 'danger')
  }
}

// ============================================================================
// COMPRA DE MERCADERÍA — registro directo, sin pasar por Orden de Compra.
// Por cada producto se pide N° de Lote (obligatorio) y N° de Partida
// (opcional); al guardar se crea la compra + detalle + el lote (stock
// directo en Inventario). Mismo criterio que ejecutarConfirmarCompra:
// Contabilidad en standby, sin asiento_id.
// ============================================================================

export let _detallesCompraEnCreacion = []

// Familias comerciales para enlazar la línea de compra (SQL 250, 2027-01-01).
// La familia se elige AQUÍ y el lote se engancha solo al registrar la guía de
// ingreso: así un contenedor nuevo entra a su familia sin editarla a mano.
const _escFam = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
let _famCompraCache = null
async function _familiasCompra() {
  if (_famCompraCache) return _famCompraCache
  try {
    const { getFamilias } = await import('../supabase-data.js?v=67')
    _famCompraCache = (await getFamilias() || []).filter(f => f.activo !== false)
      .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'))
  } catch (_) { _famCompraCache = [] }
  return _famCompraCache
}
/**
 * Al elegir familia, el selector de producto se acota a los items que YA
 * pertenecen a esa familia (pedido de Luis, 2027-01-01): en una compra de
 * 30/1 Spun Crudo no tiene sentido ver los 400 items del catálogo.
 * Sin familia elegida vuelve la lista completa. Si la familia todavía no tiene
 * items (recién creada), tampoco se filtra: no dejaría elegir nada.
 */
window._famCompraFiltrarItems = async function () {
  const selFam = document.getElementById('newDetalleCompraFamilia')
  const selIt  = document.getElementById('newDetalleCompraProducto')
  if (!selIt) return
  const famId = Number(selFam?.value) || null
  try {
    if (!_itemsTodosCache) _itemsTodosCache = [...selIt.options].map(o => ({ v: o.value, t: o.textContent, sub: o.dataset.sub || '' }))
    let permitidos = null
    if (famId) {
      const { getFamiliaLotes, getLotes } = await import('../supabase-data.js?v=67')
      const [fl] = await Promise.all([getFamiliaLotes()])
      permitidos = new Set((fl || []).filter(x => Number(x.familia_id) === famId).map(x => String(x.item_id)))
      if (!permitidos.size) permitidos = null     // familia nueva: no acotar
    }
    selIt.innerHTML = _itemsTodosCache
      .filter(o => !o.v || !permitidos || permitidos.has(String(o.v)))
      .map(o => `<option value="${o.v}"${o.sub ? ` data-sub="${_escFam(o.sub)}"` : ''}>${_escFam(o.t)}</option>`).join('')
    const { refrescarBuscador } = await import('../buscador-select.js?v=67')
    refrescarBuscador('newDetalleCompraProducto')
    if (permitidos) showToast(`Productos acotados a los ${permitidos.size} de esa familia`, 'info', 4000)
  } catch (e) { console.warn('filtrar items por familia:', e.message) }
}
let _itemsTodosCache = null

/** Llena el select de familia del formulario de línea. */
async function _llenarSelectFamiliaLinea() {
  const sel = document.getElementById('newDetalleCompraFamilia')
  if (!sel) return
  const fams = await _familiasCompra()
  sel.innerHTML = '<option value="">— sin familia —</option>' +
    fams.map(f => `<option value="${f.id}">${_escFam(f.nombre)}</option>`).join('')
}

window._setFamiliaDetalleCompra = function (idx, valor) {
  if (_detallesCompraEnCreacion[idx]) {
    _detallesCompraEnCreacion[idx].familia_id = valor ? Number(valor) : null
  }
}

// Tipo actualmente seleccionado en el modal unificado: 'mercaderia' | 'servicio' | 'anticipo'.
export let _tipoCompraActual = 'mercaderia'

// OC que se está confirmando en este modal (null = compra directa normal).
let _ocOrigen = null

/** Muestra/oculta el selector de Tipo (en modo OC el tipo queda fijo: Mercadería). */
function _modoOC(oc) {
  _ocOrigen = oc || null
  const bar = document.getElementById('tcBtnMercaderia')?.parentElement
  if (bar) bar.style.display = oc ? 'none' : ''
  const num = document.getElementById('nqNumeroComprobante')
  if (num) num.required = !!oc
}

/** Punto de entrada único del botón "+ Nueva Compra" — reemplaza a los
 * antiguos abrirModalNuevaCompraMercaderia/abrirModalCompraServicio, hoy
 * fusionados en un solo modal con selector de Tipo (2026-09-07). */
window.abrirModalNuevaCompra = function () {
  poblarTodosIGV()   // tipos de IGV vigentes en Configuración
  // Catálogo 10 de SUNAT (SQL 208). Es async y no se espera a propósito: el
  // <select> ya trae en el HTML los códigos de siempre, así que el modal abre
  // utilizable al instante y la lista completa entra apenas llega.
  poblarSelectComprobante('nqTipoComprobante', { ambito: 'compra' })
    .then(() => window.onCambiarComprobanteCompra?.())
  _modoOC(null)
  _detallesCompraEnCreacion = []
  _totalesCompraManual = false
  const form = document.getElementById('formNewCompraMercaderia')
  if (form) form.reset()
  const fechaEl = document.getElementById('nqFecha')
  if (fechaEl) fechaEl.value = new Date().toISOString().split('T')[0]
  const monedaEl = document.getElementById('nqMoneda')
  if (monedaEl) monedaEl.value = getModuloConfig('compras').monedaDefault || 'USD'
  // form.reset() devuelve el <select> a su opción `selected` del HTML y deja
  // el bloque del T.C. como estaba; hay que re-aplicar la regla a mano.
  window.onCambiarMonedaCompra()
  // T.C. COMPRA automático según la fecha (en vivo, candado 🔒)
  vincularTCEnVivo({ idFecha: 'nqFecha', idMoneda: 'nqMoneda', idTC: 'nqTipoCambio', idAviso: 'nqTCAviso', tipo: 'compra' }).reiniciar()
  _renderTablaDetalleCompra()
  _cronogramaCompraListo = false
  _prepararCronogramaCompra(true)
  const atDesc = document.getElementById('atDescripcion')
  if (atDesc) atDesc.value = 'ANTICIPO'
  window._csDetrReiniciar?.()   // limpia la caja de detracción del modal anterior
  window.cambiarTipoCompra('mercaderia')
  window.openModal('modal-nueva-compra-mercaderia')
}

/** Alterna qué sección de detalle se ve dentro del modal unificado de Nueva
 * Compra, según el Tipo elegido. Nunca se mezclan tipos en un mismo
 * comprobante (decisión confirmada con Luis 2026-09-07). */
window.cambiarTipoCompra = function (tipo) {
  _tipoCompraActual = tipo

  const cuerpos = { mercaderia: 'tcBodyMercaderia', servicio: 'tcBodyServicio', anticipo: 'tcBodyAnticipo' }
  Object.entries(cuerpos).forEach(([t, id]) => {
    const el = document.getElementById(id)
    if (el) el.style.display = (t === tipo) ? '' : 'none'
  })

  const botones = { mercaderia: 'tcBtnMercaderia', servicio: 'tcBtnServicio', anticipo: 'tcBtnAnticipo' }
  Object.entries(botones).forEach(([t, id]) => {
    document.getElementById(id)?.classList.toggle('on', t === tipo)
  })

  // El cronograma de cuotas solo aplica a Mercadería (Servicio/Anticipo usan
  // Crédito/Contado simple, igual que siempre tuvo Servicio). Los anticipos
  // disponibles del proveedor no tienen sentido si esta MISMA compra es un
  // anticipo (no se puede aplicar un anticipo a otro anticipo).
  if (tipo === 'servicio') window._csPrepararModal?.()   // buscador de ítems + cuenta automática (2026-12-28)
  const selComp = document.getElementById('nqTipoComprobante')
  if (selComp && tipo !== 'servicio' && selComp.value === '02') { selComp.value = '01'; document.getElementById('csRHBox')?.style.setProperty('display', 'none') }   // RH solo en Servicio
  const cronoWrap = document.getElementById('nqCronogramaWrap')
  if (cronoWrap) cronoWrap.style.display = (tipo === 'mercaderia') ? '' : 'none'

  const titulo = { mercaderia: 'Nuevo Registro (Mercadería)', servicio: 'Nuevo Registro de Servicio/Gasto', anticipo: 'Nuevo Registro — Anticipo a Proveedor' }
  const tituloEl = document.getElementById('ncTituloModal')
  if (tituloEl) tituloEl.textContent = _ocOrigen ? `Facturar ${_ocOrigen.numero} — Registro de compra (Mercadería)` : (titulo[tipo] || 'Nuevo Registro')

  _cargarAnticiposDisponiblesProveedor()
}

/** Confirmar OC: abre este mismo modal (Mercadería) con los datos de la OC.
 *  Reglas (acordadas con Luis 2026-11-11): 1 OC = 1 compra · N° de comprobante
 *  obligatorio, formato SERIE-NÚMERO y sin duplicar por proveedor · líneas
 *  editables (quitar/agregar producto; Subtotal/IGV ajustables) · el stock
 *  entra por la Guía de Remisión, por eso no se piden lote ni partida aquí. */
// 2026-12-04: FACTURAS PARCIALES. Sin `seleccion` abre primero el modal «Facturar OC»
// (oc-facturacion.js: pedido / facturado / pendiente); con `seleccion` = [{detalle_oc_id,
// cantidad, unidades, linea}] prellena solo eso y cada línea queda enlazada (detalle_oc_id).
window.abrirNuevaCompraDesdeOC = async function (ocId, seleccion = null) {
  const oc = await getOrderCompraById(ocId)
  if (!oc) { showToast('Orden no encontrada', 'warning'); return }
  if (oc.es_importacion) { showToast('Las OC de importación se confirman con "Confirmar Proforma"', 'warning'); return }
  if (!seleccion) { await import('./oc-facturacion.js?v=67'); return window.facturarOC(ocId) }

  const detalles = seleccion.map(s => ({ ...s.linea, cantidad: s.cantidad, cantidad_unidades: s.unidades, _detalle_oc_id: s.detalle_oc_id }))
  if (!detalles.length) { showToast('No elegiste líneas para facturar', 'warning'); return }

  const items = {}
  await Promise.all([...new Set(detalles.map(d => d.item_id))].map(async id => { items[id] = await getItemById(id) }))

  window.abrirModalNuevaCompra()           // limpia y abre el modal
  _modoOC({ id: oc.id, numero: oc.numero || `OC-${oc.id}` })
  window.cambiarTipoCompra('mercaderia')   // refresca el título

  const prov = document.getElementById('nqProveedor')
  if (prov) { prov.value = String(oc.contact_id || ''); refrescarBuscador('nqProveedor'); window.onCambiarProveedorCompra() }
  const mon = document.getElementById('nqMoneda')
  if (mon) { mon.value = oc.currency || 'PEN'; mon.dispatchEvent(new Event('change', { bubbles: true })); window.onCambiarMonedaCompra?.() }
  const fec = document.getElementById('nqFecha')
  if (fec) { fec.value = new Date().toISOString().split('T')[0]; fec.dispatchEvent(new Event('change', { bubbles: true })) }

  _detallesCompraEnCreacion.length = 0
  for (const d of detalles) {
    const it = items[d.item_id]
    _detallesCompraEnCreacion.push({
      item_id: d.item_id,
      nombre: it?.nombre || it?.name || `Item #${d.item_id}`,
      glosa: '',
      cantidad: parseFloat(d.cantidad) || 0,
      unidad_medida: d.unidad_medida || 'KG',
      precio_unitario: parseFloat(d.precio_unitario) || 0,
      igv_porcentaje: parseFloat(d.igv_porcentaje) || 0,
      subtotal: parseFloat(d.subtotal) || 0,
      igv_monto: parseFloat(d.igv_monto) || 0,
      total: parseFloat(d.total) || 0,
      unidades: parseFloat(d.cantidad_unidades) || null,
      detalle_oc_id: d._detalle_oc_id || null
    })
  }
  _totalesCompraManual = false
  _renderTablaDetalleCompra()
  document.getElementById('nqNumeroComprobante')?.focus()
}

/** Despacha el guardado al flujo correcto según el Tipo de Compra elegido. */
window.guardarCompraUnificada = function () {
  if (_tipoCompraActual === 'servicio') return window.guardarCompraServicio()
  if (_tipoCompraActual === 'anticipo') return window.guardarCompraAnticipo()
  return window.guardarCompraMercaderia()
}

// ============================================================================
// CRONOGRAMA DE PAGO EN NUEVA COMPRA (mercadería) — espejo de ventas.js
// ============================================================================

let _cronogramaCompraListo = false

window.onCambiarFechaCompra = function () {
  const fecha = document.getElementById('nqFecha')?.value
  if (!fecha) return
  if (_cronogramaCompraListo) actualizarCronograma('compra-cronograma', { fechaEmision: fecha })
}

/** Pinta el RUC/DNI del proveedor elegido debajo de su selector — reutilizable
 * en cualquier selector de Proveedor de Compras (Orden de Compra, Nueva
 * Compra). getSuppliers() ya está cacheado por getContacts() internamente,
 * así que llamarlo de nuevo aquí no pega otra vez a la BD. */
async function _pintarDocProveedorCompras(selectId, infoId) {
  const supplierId = parseInt(document.getElementById(selectId)?.value || 0)
  if (!supplierId) { pintarDocumentoContacto(infoId, null); return }
  const proveedores = await getSuppliers()
  pintarDocumentoContacto(infoId, proveedores.find(p => p.id === supplierId) || null)
}

/** Orden de Compra: mismo patrón que Nueva Compra. */
window._onCambiarProveedorOC = function () {
  _pintarDocProveedorCompras('ocProveedor', 'ocProveedorDocInfo')
}

/** Se llama al elegir proveedor: precarga el término habitual de ESE proveedor
 * y refresca la lista de anticipos disponibles de ese mismo proveedor. */
window.onCambiarProveedorCompra = function () {
  _pintarDocProveedorCompras('nqProveedor', 'nqProveedorDocInfo')
  if (_cronogramaCompraListo) _prepararCronogramaCompra(true)
  _cargarAnticiposDisponiblesProveedor()
}

/** Se llama al abrir el modal y cada vez que cambia el total de la compra. */
async function _prepararCronogramaCompra(forzarRender = false) {
  const cont = document.getElementById('compra-cronograma')
  if (!cont) return

  const total = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.total) || 0), 0)
  const fechaEmision = document.getElementById('nqFecha')?.value || new Date().toISOString().slice(0, 10)

  if (!_cronogramaCompraListo || forzarRender) {
    // El término del proveedor solo PRECARGA el selector: la condición real
    // se negocia por operación, así que la compra guarda la suya y nunca se
    // reescribe la ficha del contacto desde aquí.
    const contactId = parseInt(document.getElementById('nqProveedor')?.value || 0)
    const prov = contactId ? await getContactById(contactId) : null

    await renderEditorCronograma('compra-cronograma', {
      total, fechaEmision, aplicaA: 'compra',
      terminoId: prov?.termino_pago_id || null,
      onCambio: (crono) => {
        // La fecha de vencimiento del comprobante = última cuota.
        const ultima = crono?.cuotas?.[crono.cuotas.length - 1]
        const fv = document.getElementById('nqFechaVencimiento')
        if (fv && ultima) fv.value = ultima.fecha_vencimiento
      }
    })
    _cronogramaCompraListo = true
    window.onCambiarVencimientoCompra = async () => {
      const fv = document.getElementById('nqFechaVencimiento')
      const { fijarVencimientoUltimaCuota } = await import('../cronograma.js?v=67')
      const r = fijarVencimientoUltimaCuota('compra-cronograma', fv?.value)
      if (!r.ok) {
        if (r.motivo) showToast('Fecha de vencimiento: ' + r.motivo, 'warning')
        const c = leerCronograma('compra-cronograma'); const u = c?.cuotas?.[c.cuotas.length - 1]
        if (fv && u) fv.value = u.fecha_vencimiento
      }
    }
  } else {
    actualizarCronograma('compra-cronograma', { total, fechaEmision })
  }
}

/** El cronograma se re-prorratea cada vez que cambian las líneas de la compra. */
function _refrescarCronogramaCompra() {
  if (_cronogramaCompraListo) _prepararCronogramaCompra(false)
}

window.abrirModalDetalleCompraMercaderia = async function () {
  try {
    const proveedorId = document.getElementById('nqProveedor')?.value || ''
    if (!proveedorId) { showToast('Primero selecciona un proveedor', 'warning'); return }

    await cargarItemsSelectDetalle('newDetalleCompraProducto')
    _itemsTodosCache = null               // la lista base se recaptura por modal
    await _llenarSelectFamiliaLinea()

    const form = document.getElementById('formNewDetalleCompra')
    if (form) form.reset()
    document.getElementById('newDetalleCompraIGV').value = String(getModuloConfig('compras').igvDefault ?? 18)
    document.getElementById('newDetalleCompraDescuento').value = '0'
    const gl = document.getElementById('newDetalleCompraGlosa'); if (gl) gl.value = ''
    window.calcularDetalleCompraMercaderia()

    window.openModal('modal-nuevo-detalle-compra')
  } catch (error) {
    console.error('Error en abrirModalDetalleCompraMercaderia:', error)
    showToast('Error al abrir el formulario', 'danger')
  }
}

// Separado del cálculo porque lo usan tanto la vista previa en vivo
// (calcularDetalleCompraMercaderia) como el guardado real
// (crearDetalleCompraMercaderia) — antes cada uno repetía la fórmula, y al
// agregar "18% incluido" hubiera sido fácil actualizar una y olvidar la otra.
export function _calcularMontosDetalleCompra(cantidad, precio, descuento, igvValor) {
  const incluido = String(igvValor).endsWith('-inc')
  const igvPct = parseFloat(igvValor) || 0

  let bruto = cantidad * precio
  if (descuento > 0) bruto -= bruto * (descuento / 100)

  let subtotal, igvMonto, total
  if (incluido && igvPct > 0) {
    // El Precio Unitario ya trae el IGV adentro: se extrae, no se suma encima.
    total = bruto
    subtotal = bruto / (1 + igvPct / 100)
    igvMonto = total - subtotal
  } else {
    subtotal = bruto
    igvMonto = (subtotal * igvPct) / 100
    total = subtotal + igvMonto
  }

  // Precio unitario SIN IGV (lo que se guarda en detalle_compras.precio_unitario).
  // Con "18% incluido" el usuario tipea el precio con IGV: se guarda el neto,
  // porque la Guía de Ingreso usa este precio como COSTO del lote — 2026-10-09.
  const precioNeto = (incluido && igvPct > 0) ? parseFloat((precio / (1 + igvPct / 100)).toFixed(6)) : precio
  return { subtotal, igvMonto, total, igvPct, precioNeto }
}

/** Costo unitario de una línea de compra (moneda de la compra, SIN IGV y con
 *  descuento aplicado) = subtotal / cantidad. Fuente del costo del lote. */
export function costoNetoLineaCompra(d) {
  const q = parseFloat(d?.cantidad) || 0, s = parseFloat(d?.subtotal) || 0
  if (q > 0 && s > 0) return parseFloat((s / q).toFixed(6))
  return parseFloat(d?.precio_unitario) || 0
}

window.calcularDetalleCompraMercaderia = function () {
  const cantidad  = parseFloat(document.getElementById('newDetalleCompraCantidad')?.value || 0)
  const precio    = parseFloat(document.getElementById('newDetalleCompraPrecio')?.value || 0)
  const descuento = parseFloat(document.getElementById('newDetalleCompraDescuento')?.value || 0)
  const igvValor  = document.getElementById('newDetalleCompraIGV')?.value || '18'

  const { subtotal, igvMonto, total } = _calcularMontosDetalleCompra(cantidad, precio, descuento, igvValor)

  document.getElementById('newDetalleCompraSubtotal').value = subtotal.toFixed(2)
  document.getElementById('newDetalleCompraIGVMonto').value = igvMonto.toFixed(2)
  document.getElementById('newDetalleCompraTotal').value = total.toFixed(2)
}

window.crearDetalleCompraMercaderia = function () {
  try {
    const sel    = document.getElementById('newDetalleCompraProducto')
    const itemId = parseInt(sel?.value || 0)
    if (!itemId) { showToast('Selecciona un producto', 'warning'); return }

    const cantidad    = parseFloat(document.getElementById('newDetalleCompraCantidad')?.value || 0)
    const unidad      = document.getElementById('newDetalleCompraUnidad')?.value || 'KG'
    const precio      = parseFloat(document.getElementById('newDetalleCompraPrecio')?.value || 0)
    const descuento   = parseFloat(document.getElementById('newDetalleCompraDescuento')?.value || 0)
    const igvValor    = document.getElementById('newDetalleCompraIGV')?.value || '18'
    const nroUnidades = parseFloat(document.getElementById('newDetalleCompraUnidades')?.value || 0) || null
    const glosa       = (document.getElementById('newDetalleCompraGlosa')?.value || '').trim()

    if (cantidad <= 0 || precio <= 0) { showToast('Cantidad y precio deben ser mayores a 0', 'warning'); return }

    const { subtotal, igvMonto, total, igvPct, precioNeto } = _calcularMontosDetalleCompra(cantidad, precio, descuento, igvValor)

    const _famLinea = Number(document.getElementById('newDetalleCompraFamilia')?.value) || null
    _detallesCompraEnCreacion.push({
      item_id:         itemId,
      familia_id:      _famLinea,
      nombre:          sel?.selectedOptions[0]?.text || '',
      glosa,           // vacío = usa el nombre del ítem; se escribe aquí o se edita después en la tabla (ej. "incluye flete")
      cantidad,
      unidad_medida:   unidad,
      precio_unitario: precioNeto,   // sin IGV aunque se haya tipeado con IGV incluido
      igv_porcentaje:  igvPct,
      subtotal:        parseFloat(subtotal.toFixed(2)),
      igv_monto:       parseFloat(igvMonto.toFixed(2)),
      total:           parseFloat(total.toFixed(2)),
      unidades:        nroUnidades
    })

    _renderTablaDetalleCompra()
    window.cerrarModalDetalleCompraMercaderia()
    showToast('Producto agregado a la compra', 'success')
  } catch (error) {
    console.error('Error en crearDetalleCompraMercaderia:', error)
    showToast('Error al agregar el producto', 'danger')
  }
}

window.cerrarModalDetalleCompraMercaderia = function () {
  window.closeModal('modal-nuevo-detalle-compra')
}

window.quitarDetalleCompraMercaderia = function (idx) {
  _detallesCompraEnCreacion.splice(idx, 1)
  _renderTablaDetalleCompra()
}

// Si el usuario edita Subtotal o IGV a mano (ajuste por redondeo contra el
// comprobante físico del proveedor), dejamos de pisarlos con la suma del
// detalle en cada render — hasta que presione "↺ Recalcular desde el detalle".
let _totalesCompraManual = false

function _renderTablaDetalleCompra() {
  const container = document.getElementById('tabla-detalle-nueva-compra')
  if (container) {
    if (!_detallesCompraEnCreacion || _detallesCompraEnCreacion.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin productos agregados</p>'
    } else {
      let html = `<table>
        <thead>
          <tr>
            <th>Producto</th><th>Glosa</th><th>Cantidad</th><th>Unidad</th>
            <th style="text-align:right;">P. Unitario</th>
            <th style="text-align:right;">Total</th>
            <th>N° Unidades</th>
            <th title="Los lotes que nazcan de esta línea entrarán solos a esta familia al registrar la guía de ingreso">Familia</th><th></th>
          </tr>
        </thead>
        <tbody>`
      _detallesCompraEnCreacion.forEach((d, idx) => {
        html += `<tr>
          <td>${d.nombre || `Item #${d.item_id}`}</td>
          <td><input type="text" value="${(d.glosa || '').replace(/"/g, '&quot;')}" placeholder="${(d.nombre || '').replace(/"/g, '&quot;')}" oninput="window._setGlosaDetalleCompra(${idx}, this.value)" style="width:100%; min-width:120px;"></td>
          <td>${(parseFloat(d.cantidad) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
          <td>${d.unidad_medida}</td>
          <td style="text-align:right;">${parseFloat(d.precio_unitario).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}</td>
          <td style="text-align:right; font-weight:bold;">${parseFloat(d.total).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td>${d.unidades ? parseFloat(d.unidades).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-'}</td>
          <td><select data-fam-linea="${idx}" onchange="window._setFamiliaDetalleCompra(${idx}, this.value)" style="min-width:150px;"><option value="">— sin familia —</option></select></td>
          <td><button type="button" class="btn btn-small btn-danger" onclick="window.quitarDetalleCompraMercaderia(${idx})">✕</button></td>
        </tr>`
      })
      html += '</tbody></table>'
      container.innerHTML = html
      // Los <select> se llenan después de pintar: getFamilias es async y la
      // tabla se repinta en cada cambio de línea.
      _familiasCompra().then(fams => {
        container.querySelectorAll('[data-fam-linea]').forEach(sel => {
          const i = Number(sel.dataset.famLinea)
          const actual = _detallesCompraEnCreacion[i]?.familia_id || ''
          sel.innerHTML = '<option value="">— sin familia —</option>' +
            fams.map(f => `<option value="${f.id}" ${String(f.id) === String(actual) ? 'selected' : ''}>${_escFam(f.nombre)}</option>`).join('')
        })
      })
    }
  }

  const totCant = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.cantidad) || 0), 0)
  const totUnid = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.unidades) || 0), 0)
  const totSub  = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.subtotal) || 0), 0)
  const totIgv  = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.igv_monto) || 0), 0)
  const elCant = document.getElementById('totalCantidadCompra')
  const elUnid = document.getElementById('totalUnidadesCompra')
  const elSub  = document.getElementById('totalSubtotalCompra')
  const elIgv  = document.getElementById('totalIGVCompra')
  const elTot  = document.getElementById('totalMontoCompra')
  if (elCant) elCant.textContent = totCant.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (elUnid) elUnid.textContent = totUnid.toLocaleString('en-US', { maximumFractionDigits: 2 })

  // Subtotal/IGV: en modo automático (el usuario no los tocó) siguen la suma
  // del detalle. En modo manual se respeta lo que el usuario escribió.
  if (!_totalesCompraManual) {
    if (elSub) elSub.value = totSub.toFixed(2)
    if (elIgv) elIgv.value = totIgv.toFixed(2)
  }
  window._recalcularTotalCompraDesdeInputs()

  const btnReset = document.getElementById('btnRecalcularTotalesCompra')
  if (btnReset) btnReset.style.display = _totalesCompraManual ? '' : 'none'

  _refrescarCronogramaCompra()
}

window._setGlosaDetalleCompra = function (idx, valor) {
  if (_detallesCompraEnCreacion[idx]) _detallesCompraEnCreacion[idx].glosa = valor
}

/** Total = Subtotal + IGV, siempre recalculado desde lo que se ve en pantalla
 *  (sea la suma automática del detalle o lo que el usuario haya tipeado). */
window._recalcularTotalCompraDesdeInputs = function () {
  const sub = parseFloat(document.getElementById('totalSubtotalCompra')?.value || 0)
  const igv = parseFloat(document.getElementById('totalIGVCompra')?.value || 0)
  const elTot = document.getElementById('totalMontoCompra')
  if (elTot) elTot.textContent = (sub + igv).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

window._onEditarTotalesCompra = function () {
  _totalesCompraManual = true
  const btnReset = document.getElementById('btnRecalcularTotalesCompra')
  if (btnReset) btnReset.style.display = ''
  window._recalcularTotalCompraDesdeInputs()
}

window._recalcularTotalesCompraDesdeDetalle = function () {
  _totalesCompraManual = false
  _renderTablaDetalleCompra()
}

window.guardarCompraMercaderia = async function () {
  // Evita doble-submit: si el usuario percibe lentitud y hace doble clic,
  // el segundo intento antes chocaba en silencio contra la restricción
  // UNIQUE de `referencia` sin que quedara claro qué pasó.
  const btn = document.getElementById('btnGuardarCompraMercaderia')
  if (btn?.disabled) return
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...' }
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const contactId      = parseInt(document.getElementById('nqProveedor')?.value || 0)
    const moneda          = document.getElementById('nqMoneda')?.value || 'USD'
    const fecha           = document.getElementById('nqFecha')?.value
    const nroComprobante  = document.getElementById('nqNumeroComprobante')?.value?.trim() || null
    // PEN siempre es 1. En USD se usa el valor del campo (manual o el que
    // trajo el botón "↻ Auto" desde la SBS).
    // 2026-10-05: en SOLES también se guarda el T.C. SUNAT del día como referencia
    // (reportes / registro). Solo CONVIERTE montos cuando la moneda es USD.
    const tipoCambio = parseFloat(document.getElementById('nqTipoCambio')?.value || 0) || 1

    if (!contactId) { showToast('Selecciona un proveedor', 'warning'); return }
    if (!(await validarPerfilContacto(contactId, { rol: 'proveedor' }))) return
    // Un T.C. de 1 en una compra en dólares dejaría el costo del lote en
    // soles igual al valor en USD, y ese costo es el que después valoriza el
    // inventario y el costo de venta. Se bloquea antes de guardar.
    if (moneda === 'USD' && tipoCambio <= 1) {
      showToast('Ingresa el Tipo de Cambio para una compra en dólares (usa "↻ Auto" para traer el de la SBS)', 'warning')
      return
    }
    if (!fecha)     { showToast('Ingresa la fecha', 'warning'); return }
    if (!_detallesCompraEnCreacion || _detallesCompraEnCreacion.length === 0) {
      showToast('Agrega al menos un producto', 'warning')
      return
    }

    // Confirmación de OC: comprobante obligatorio, con formato y sin duplicar
    if (_ocOrigen) {
      if (!nroComprobante) { showToast('Ingresa el N° de comprobante del proveedor para facturar la OC', 'warning'); return }
      if (!/^[A-Za-z0-9]{1,4}-\d{1,8}$/.test(nroComprobante)) {
        showToast('El N° de comprobante debe tener formato SERIE-NÚMERO (ej. F001-00012345)', 'warning'); return
      }
      const dup = (await getCompras() || []).find(c => c.contact_id === contactId &&
        String(c.referencia || '').toUpperCase() === nroComprobante.toUpperCase() && !c.comprobante_anulado)
      if (dup) { showToast(`Ese proveedor ya tiene registrado el comprobante ${nroComprobante}`, 'warning'); return }
    }

    const prov = await getContactById(contactId)
    const cantidadTotal = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.cantidad) || 0), 0) || 1
    const unidadesTotal = _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.unidades) || 0), 0) || null
    // Subtotal/IGV vienen del input (igual a la suma del detalle salvo que el
    // usuario los haya ajustado a mano por redondeo contra el comprobante
    // físico) — el Total de cabecera siempre es Subtotal + IGV, nunca la suma
    // de líneas directa, para que cuadre con lo que se ve en pantalla.
    const subtotalC = parseFloat(document.getElementById('totalSubtotalCompra')?.value || 0)
      || _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.subtotal) || 0), 0)
    const igvC      = parseFloat(document.getElementById('totalIGVCompra')?.value || 0)
      || _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.igv_monto) || 0), 0)
    const totalC    = parseFloat((subtotalC + igvC).toFixed(2))
    const referencia = nroComprobante || `COMP-${Date.now()}`
    const [serieC, numeroC] = (nroComprobante && nroComprobante.includes('-'))
      ? nroComprobante.split(/-(.+)/)
      : [null, referencia]

    // Cronograma de pago: si las cuotas no suman el total, la CxP quedaría
    // descuadrada desde el día uno. Se valida aquí, antes de escribir nada.
    const cronograma = leerCronograma('compra-cronograma')
    if (cronograma && !cronograma.cuadra) {
      showToast(
        `Las cuotas suman ${formatNumber(cronograma.suma)} pero el total es ${formatNumber(totalC)}. ` +
        `Usa "= Prorratear al total" en el cronograma o corrige los importes.`,
        'warning'
      )
      return
    }

    // Tipo de comprobante: '01' Factura nacional o '91' Comprobante de Pago
    // No Domiciliado (invoice de proveedor extranjero, importaciones
    // registradas directo aquí). Boleta no está entre las opciones: no da
    // derecho a crédito fiscal de IGV, Compras no la acepta.
    const tipoComprobanteC = document.getElementById('nqTipoComprobante')?.value || '01'

    const compra = await addCompra({
      referencia,
      tipo_referencia:        _ocOrigen ? 'orden_compra' : 'compra_directa',
      orden_compra_id:        _ocOrigen?.id || null,
      tipo_comprobante:       tipoComprobanteC,
      serie:                  serieC,
      numero:                 numeroC,
      periodo_mes:            parseInt(fecha.slice(5, 7)),
      periodo_ano:            parseInt(fecha.slice(0, 4)),
      fecha_emision:          fecha,
      fecha_recepcion:        fecha,
      contact_id:             contactId,
      proveedor_ruc:          prov?.nro_documento || '-',
      proveedor_nombre:       prov?.nombre || '-',
      tipo_compra:            'mercaderia',
      descripcion:            _ocOrigen ? `Compra ${_ocOrigen.numero} - ${prov?.nombre || ''}` : `Compra directa - ${prov?.nombre || ''}`,
      cantidad:               cantidadTotal,
      total_unidades:         unidadesTotal,
      precio_unitario:        parseFloat((subtotalC / cantidadTotal).toFixed(6)) || 0,
      base_imponible_gravada: subtotalC,
      igv_gravado:            igvC,
      subtotal:               subtotalC,
      total:                  totalC,
      currency:               moneda,
      tipo_cambio:            tipoCambio,
      estado_pago:            'pendiente',
      asiento_id:             null,
      termino_pago_id:        cronograma?.terminoId || null,
      cronograma_personalizado: !!cronograma?.personalizado,
      created_by:             user.db_id
    })

    if (!compra?.id) {
      showToast('No se pudo registrar la compra (¿referencia duplicada?)', 'danger')
      return
    }
    const cxpMercaderia = await _crearCuentaPagarSiFactura(compra, user.db_id, cronograma)
    await _aplicarAnticiposSeleccionados(compra, cxpMercaderia, user.db_id)

    // Asiento contable de la factura (601111/40111C debe, 42111 haber).
    // Detrás del candado de desarrollo: ver config-asientos-auto.js.
    // TODO CONTABILIDAD: si esta compra tuvo anticipo(s) aplicado(s) (ver
    // _aplicarAnticiposSeleccionados arriba), el asiento de esta factura NO
    // debe generar una CxP nueva por el monto ya cubierto por el anticipo —
    // debe reclasificar 281111/422112 (anticipo) → 60/20 Mercaderías por el
    // monto aplicado, y solo generar CxP real por el saldo restante (si
    // queda alguno). Ver TODO detallado en 55_anticipos_proveedor_cliente.sql.
    // Motor C1: una sola llamada, no lanza nunca y respeta el interruptor.
    // Sustituye a generarAsientoCompra (motor de plantillas, retirado).
    {
      const { contabilizarDocumento } = await import('../contabilidad/motor-asientos.js?v=67')
      const r = await contabilizarDocumento({
        origenTipo: 'compra', origenId: compra.id, userId: user?.db_id,
        activo: ASIENTOS_AUTO_COMPRAS_ACTIVO
      })
      if (ASIENTOS_AUTO_COMPRAS_ACTIVO && !r.ok && r.motivo !== 'sin_lineas') {
        showToast('Compra registrada. Asiento no generado: ' + (r.detalle || ''), 'warning')
      }
    }

    // El stock YA NO se agrega aquí. Se agrega al registrar la Guía de
    // Remisión (tab "Guía de Remisión"), donde se pide N° de Lote, Marca y
    // Partida por producto recibido.
    let _sinColOC = false
    for (const d of _detallesCompraEnCreacion) {
      const _fila = {
        compra_id:       compra.id,
        item_id:         d.item_id,
        familia_id:      d.familia_id || null,
        descripcion:     (d.glosa || '').trim() || d.nombre || `Item #${d.item_id}`,
        unidad_medida:   d.unidad_medida,
        cantidad:        d.cantidad,
        precio_unitario: d.precio_unitario,
        subtotal:        d.subtotal,
        // 0% de IGV = operacion NO GRAVADA (factura del exterior / inafecta).
        // Antes caia en 'exonerada', que va a otra casilla del PDT 621:
        // exonerada = Apendice I de la Ley del IGV; no gravada = fuera del ambito.
        tipo_base:       d.igv_porcentaje > 0 ? 'gravada' : 'no_gravada',
        igv_porcentaje:  d.igv_porcentaje,
        igv_monto:       d.igv_monto,
        total_linea:     d.total,
        unidades:        d.unidades
      }
      // Enlace con la línea de la OC (facturas parciales, SQL 199). Sin la columna se guarda igual sin enlace.
      if (d.detalle_oc_id && !_sinColOC) {
        const r = await addCompraDetalle({ ..._fila, detalle_oc_id: d.detalle_oc_id })
        if (r) continue
        _sinColOC = true
      }
      await addCompraDetalle(_fila)
    }
    if (_sinColOC) showToast('Falta correr el SQL 199: la compra se guardó sin enlazar sus líneas a la OC', 'warning', 8000)

    if (_ocOrigen) {
      // Estado de la OC según lo facturado (parcial / facturada) y ajuste a cantidad real si se facturó de más
      try {
        const { ajustarOCtrasCompra } = await import('./oc-facturacion.js?v=67')
        const aj = await ajustarOCtrasCompra(_ocOrigen.id)
        if (aj) showToast(`${_ocOrigen.numero}: ${aj} línea(s) ajustada(s) a la cantidad real facturada`, 'info', 6000)
      } catch (e) { showToast(`Compra registrada, pero no se pudo actualizar ${_ocOrigen.numero}: ${e.message}`, 'warning', 8000) }
      _modoOC(null)
      renderOrdenes().catch(() => {})
    }
    showToast('Compra registrada. Registra la Guía de Remisión para ingresar el stock a Inventario.', 'success')
    window.closeModal('modal-nueva-compra-mercaderia')
    _detallesCompraEnCreacion = []
    _totalesCompraManual = false
    _cronogramaCompraListo = false
    const form = document.getElementById('formNewCompraMercaderia')
    if (form) form.reset()
    await renderCompras(true)
  } catch (error) {
    console.error('Error en guardarCompraMercaderia:', error)
    showToast('Error: ' + error.message, 'danger')
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Guardar Compra' }
  }
}


// ============================================================================
// MODO EMBEBIDO — lo usa Tesorería (gasto pagado con caja → «Cargar factura»)
// Abre este MISMO modal (tipo Servicio/Gasto) en un iframe: compras.html?embed=gasto&fecha=&monto=&detalle=&moneda=
// Avisa al padre con postMessage: compra-guardada {compraId, cxpId} · compra-cerrada · compra-error.
// El gasto ya está pagado desde la caja: Tesorería vincula la compra y salda la CxP sin crear otro egreso.
// ============================================================================
window.__zvAbrirCompraGastoEmbebida = function (p = {}) {
  const avisar = (zv, extra = {}) => { try { window.parent.postMessage({ zv, ...extra }, location.origin) } catch { /* sin padre */ } }
  try {
    document.body.classList.add('zv-embed')
    window.abrirModalNuevaCompra()
    window.cambiarTipoCompra('servicio')
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null && v !== '') el.value = v }
    set('nqFecha', p.fecha)
    set('nqMoneda', p.moneda || 'PEN')
    window.onCambiarMonedaCompra?.()
    window._csSetConcepto?.(p.detalle)   // el campo visible es el buscador de ítems; csDescripcion va oculto
    // El monto del gasto es lo que salió de caja = total del comprobante (IGV incluido)
    set('csIGV', '18')
    if (p.monto > 0) set('csSubtotal', (p.monto / 1.18).toFixed(2))
    window.calcularCompraServicio()
    window.addEventListener('zv-compra-guardada', ev => avisar('compra-guardada', ev.detail))
    const m = document.getElementById('modal-nueva-compra-mercaderia')
    new MutationObserver(() => { if (!m.classList.contains('show')) avisar('compra-cerrada') }).observe(m, { attributes: true, attributeFilter: ['class'] })
  } catch (e) { console.error('compra embebida:', e); avisar('compra-error', { motivo: e.message }) }
}
