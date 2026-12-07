import { fechaDMY } from '../helpers.js?v=23'
import { exigirEmpresaDeTrabajo } from '../empresa.js?v=23'
// ============================================================================
// ventas/notas.js — parte de ventas.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getLoteById, updateLote, getItemById, addVenta, getVentas, getVentaById, getCuentasCobrarByVenta, updateCuentaCobrar, generarNumeroVenta, getStockUbicacionesByLote, addStockUbicacion, updateStockUbicacion, getUbicacionCustomers, getKardexByVenta, addKardexMovimiento, getGuiasDespachoVenta, updateGuiaDespachoVenta, getDetalleGuiasDespachoVentaByVenta, recalcularLoteDesdeBultos, getLoteBultosByLote, reingresarBultosPorNotaCredito, addNotaCreditoVentaDetalle, getNotaCreditoVentaDetalleByNota, getDetalleVentas } from '../supabase-data.js?v=23'
import { showToast, formatNumber, formatQty } from '../helpers.js?v=23'
import { estaAnulado } from '../anulacion.js?v=23'
import { abrirModalNota, TIPO_NC, TIPO_ND, esNota, nombreTipoComprobante } from '../notas.js?v=23'
import { getModuloConfig } from '../config-modulo.js?v=23'
import { _invalidarCacheVentas } from './anulacion.js?v=23'
import { _recalcularEstadoDespachoVenta } from './guias-despacho-lista.js?v=23'
import { _nombreCliente } from './helpers.js?v=23'
import { _guiaEstaVigente } from './ventas-editar.js?v=23'
import { renderVentas } from './ventas-lista.js?v=23'
import { serieDefault, getSerie, siguienteCorrelativo, registrarUsoSerie, seriesDeTipo } from '../series.js?v=23'
// SQL 192 — ND ↔ refinanciación de letras y NC → letras (la deuda no se duplica)
import { refinSinND, vincularNDaRefin, letrasDeCxC, repartoSugeridoNC, aplicarNCaLetras, saldoCxC, estadoCxC } from '../shared/notas-letras.js?v=23'

// ============================================================================
// NOTAS DE CRÉDITO Y DÉBITO — EMITIDAS AL CLIENTE
// ============================================================================
// Una nota se guarda como una venta más, con tipo_comprobante '07' o '08' y
// apuntando a la venta que modifica (venta_referencia_id). Su importe se
// guarda en positivo; el signo lo aplican los reportes vía signoDocumento().
//
// Efecto sobre la Cuenta por Cobrar del comprobante origen:
//   NC → sube `monto_notas_credito` (baja el saldo exigible)
//   ND → sube `monto_notas_debito`  (sube el saldo exigible)
//
// FACTURA YA CANJEADA EN LETRAS (2026-12-03, SQL 192) — que nada se cobre dos veces:
//   ND por INTERÉS DE REFINANCIACIÓN: si el cliente tiene una refinanciación con interés
//     sin ND, se ofrece vincularla (prellena motivo 01, importe y descripción). Al emitir,
//     la ND queda vinculada y su importe pasa a CANJEADO (la deuda ya está en las letras).
//   NC: lo que exceda el saldo LIBRE de la CxC (lo no canjeado) se APLICA a letras en
//     cartera (abono 'nota_credito', sin banco), desde la última letra hacia atrás; la
//     CxC devuelve ese tramo del canje. Si no se aplica, queda saldo a favor (campanita).
//   Saldo de la CxC = fórmula única saldoCxC() (incluye monto_canjeado).
// Si el motivo anula la operación (01, 02 o 06 del Catálogo 09), además se
// marca la venta original como anulada y su CxC como 'anulado'.

window.abrirModalNotaCredito = async function (ventaId) {
  if (!await exigirEmpresaDeTrabajo('ventas', ventaId, 'La factura')) return
  _abrirNotaVenta(ventaId, TIPO_NC)
}
window.abrirModalNotaDebito = async function (ventaId) {
  if (!await exigirEmpresaDeTrabajo('ventas', ventaId, 'La factura')) return
  _abrirNotaVenta(ventaId, TIPO_ND)
}

// ── Devolución de mercadería dentro de una NC ───────────────────────────────
// Solo aplica a Notas de Crédito sobre una venta que SÍ tiene guía de
// despacho (algo realmente salió del almacén). Si no hay guía, la NC es
// puramente un ajuste monetario (como era antes) — nunca salió mercadería,
// no hay nada que reingresar a Kardex.
//
// Patrón de reingreso (ver 46_nota_credito_devolucion_stock.sql): el bulto
// vendido NO se "resucita" tal cual (ese registro es el historial de ESA
// venta) — pasa a estado='devuelto_cliente' y se crea un BULTO NUEVO
// 'disponible' con bulto_origen_id apuntando al vendido, porque casi nunca
// pesa exactamente igual al repesarlo en recepción.
let _ncDevLineas = []       // líneas de despacho de la venta con algo pendiente de devolver
let _ncDevTieneDespacho = false
let _ncDevMoneda = 'PEN'       // moneda de la venta origen (precios de las líneas)

/** Arma _ncDevLineas a partir de las guías de despacho (no anuladas) de la venta. Cada línea de peso variable trae sus bultos vendidos aún reingresables (no devueltos antes); las de peso fijo traen la cantidad despachada como tope. */
async function _prepararDevolucionStockNota(ventaId) {
  const guiasVenta = (await getGuiasDespachoVenta(true) || []).filter(g => g.venta_id === ventaId && _guiaEstaVigente(g))
  if (guiasVenta.length === 0) { _ncDevTieneDespacho = false; _ncDevLineas = []; return }
  const guiaPorId = new Map(guiasVenta.map(g => [g.id, g.numero_guia || `#${g.id}`]))

  const [detalles, detallesVenta] = await Promise.all([getDetalleGuiasDespachoVentaByVenta(ventaId), getDetalleVentas(ventaId)])
  // Precio de venta por línea (2026-09-28): detalle_ventas.precio_unitario es
  // SIN IGV (ver venta-nueva.js). Cada línea de guía apunta a su línea de
  // venta por detalle_venta_id — de ahí sale el precio y el % de IGV.
  const dvPorId = new Map((detallesVenta || []).map(d => [d.id, d]))
  const precioDe = (dg) => {
    const dv = dvPorId.get(dg.detalle_venta_id)
    return { precioUnit: parseFloat(dv?.precio_unitario) || 0, igvPct: dv ? (parseFloat(dv.igv_porcentaje) || 0) : 18 }
  }
  const lineas = []
  for (const dg of (detalles || [])) {
    if (!dg.lote_id) continue
    const [lote, item] = await Promise.all([getLoteById(dg.lote_id), getItemById(dg.item_id)])
    if (!lote) continue
    const guiaNumero = guiaPorId.get(dg.guia_id) || ''

    if (lote.es_peso_variable) {
      const bultosLote = await getLoteBultosByLote(lote.id)
      const vendidos = (bultosLote || []).filter(b => b.detalle_guia_despacho_id === dg.id && b.estado === 'vendido')
      if (vendidos.length === 0) continue
      lineas.push({
        detalleGuiaId: dg.id, itemId: dg.item_id, nombre: item?.nombre || `Item #${dg.item_id}`,
        loteId: lote.id, numeroLote: lote.numero_lote, ubicacionId: dg.ubicacion_id, guiaNumero, guiaId: dg.guia_id,
        unidadMedida: lote.unidad_medida || 'KG', esPesoVariable: true, ...precioDe(dg),
        bultos: vendidos.map(b => ({ id: b.id, peso: parseFloat(b.peso) || 0 }))
      })
    } else {
      lineas.push({
        detalleGuiaId: dg.id, itemId: dg.item_id, nombre: item?.nombre || `Item #${dg.item_id}`,
        loteId: dg.lote_id, numeroLote: dg.numero_lote, ubicacionId: dg.ubicacion_id, guiaNumero, guiaId: dg.guia_id,
        unidadMedida: item?.unidad_medida || 'KG', esPesoVariable: false, ...precioDe(dg),
        pesoPorUnidad: parseFloat(lote.peso_por_unidad) || 0,
        unidadesDespachadas: parseFloat(dg.cantidad_unidades) || 0,
        cantidadDespachada: parseFloat(dg.cantidad) || 0
      })
    }
  }
  _ncDevTieneDespacho = true
  _ncDevLineas = lineas
}

/** HTML de la sección de devolución, inyectada en #nota-extra del modal genérico. Vacío si la venta no tiene guía de despacho. */
function _renderDevolucionStockNota() {
  if (!_ncDevTieneDespacho) return ''
  if (_ncDevLineas.length === 0) {
    return `<div style="margin-top:6px; padding:10px 12px; border-radius:var(--radius-md); background:var(--bg-secondary); font-size:0.82rem; color:var(--text-secondary);">
      Esta venta tiene guía de despacho, pero ya no queda nada pendiente de devolver (todo lo despachado ya fue devuelto o vendido nuevamente).
    </div>`
  }
  const filas = _ncDevLineas.map((l, idx) => {
    if (l.esPesoVariable) {
      const bultosHtml = l.bultos.map((b, bIdx) => `
        <div style="display:flex; align-items:center; gap:6px; padding:4px 0;">
          <input type="checkbox" id="ncDev-${idx}-b${bIdx}-chk" onchange="window.toggleBultoDevolucionNota(${idx},${bIdx})">
          <label for="ncDev-${idx}-b${bIdx}-chk" style="min-width:70px;">Bulto #${b.id}</label>
          <span style="color:var(--text-secondary); font-size:0.78rem;">vendido: ${b.peso.toFixed(2)} ${l.unidadMedida}</span>
          <span style="font-size:0.78rem;">devuelto:</span>
          <input type="number" id="ncDev-${idx}-b${bIdx}-peso" value="${b.peso}" step="0.01" min="0.01" style="width:80px;" disabled oninput="window._recalcularImporteDevolucionNota()">
        </div>`).join('')
      return `
        <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); padding:10px 12px; margin-bottom:8px;">
          <strong>${l.nombre}</strong> <span style="color:var(--text-secondary); font-size:0.8rem;">— lote ${l.numeroLote} (peso variable)</span>
          <div style="font-size:0.78rem; color:var(--text-secondary); margin:4px 0;">
            Precio de venta (sin IGV): <strong>${_ncDevMoneda} ${_fmtPrecioNC(l.precioUnit)}</strong> / ${l.unidadMedida}
            · Subtotal devuelto: <strong id="ncDev-${idx}-subtotal">${_ncDevMoneda} 0.00</strong>
          </div>
          ${bultosHtml}
        </div>`
    }
    return `
      <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); padding:10px 12px; margin-bottom:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <div><strong>${l.nombre}</strong> <span style="color:var(--text-secondary); font-size:0.8rem;">— lote ${l.numeroLote}</span></div>
        <span style="color:var(--text-secondary); font-size:0.78rem;">despachado: ${l.cantidadDespachada} ${l.unidadMedida}</span>
        <span style="color:var(--text-secondary); font-size:0.78rem;">precio de venta (sin IGV): <strong>${_ncDevMoneda} ${_fmtPrecioNC(l.precioUnit)}</strong></span>
        <div style="flex-basis:100%; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <label style="font-size:0.78rem;">Cantidad a devolver (${l.unidadMedida}):</label>
          <input type="number" id="ncDev-${idx}-cantidad" value="0" step="0.01" min="0" max="${l.cantidadDespachada}" style="width:90px;" oninput="window._onCambiarCantidadDevNota(${idx})">
          <label style="font-size:0.78rem;">N° de unidades:</label>
          <input type="number" id="ncDev-${idx}-unidades" value="0" step="1" min="0" style="width:80px;" oninput="this.dataset.manual='1'" title="Se sugiere kg ÷ peso por unidad del lote${l.pesoPorUnidad ? ' (' + l.pesoPorUnidad + ')' : ''}; puedes corregirlo. Es lo que entra al Kardex.">
          <span style="font-size:0.78rem; margin-left:auto;">Subtotal: <strong id="ncDev-${idx}-subtotal">${_ncDevMoneda} 0.00</strong></span>
        </div>
      </div>`
  }).join('')

  return `
    <div id="ncDev-requerido-aviso" style="display:none; margin-top:10px; padding:8px 10px; border-radius:var(--radius-md); background:rgba(245,158,11,.14); color:var(--color-warning); font-size:0.8rem;">
      El motivo elegido es una devolución: selecciona qué se devuelve para reingresarlo al stock.
    </div>
    <div id="ncDev-motivo-incorrecto-aviso" style="display:none; margin-top:10px; padding:8px 10px; border-radius:var(--radius-md); background:rgba(245,158,11,.14); color:var(--color-warning); font-size:0.8rem;">
      ⚠ Marcaste mercadería para devolver, pero el motivo elegido no es de devolución ("06"/"07") ni anula la operación completa — revisa que el motivo sea el correcto: al emitir la nota, lo marcado aquí SIEMPRE reingresa a Inventario, sin importar el motivo elegido.
    </div>
    <div style="margin-top:10px;">
      <strong style="display:block; margin-bottom:6px; font-size:0.85rem;">📦 Devolución de mercadería (esta venta tiene guía de despacho)</strong>
      <small style="display:block; margin-bottom:8px; color:var(--text-secondary);">
        Marca/ingresa lo que el cliente realmente devuelve. Se reingresa a la MISMA zona de donde salió (se puede reubicar después con un Traslado Interno). El importe de la nota se calcula solo (cantidad × precio de venta + IGV) y puedes corregirlo abajo si acordaste otro valor.
      </small>
      ${filas}
    </div>`
}

// Advierte cuando el usuario ya marcó mercadería para devolver pero el
// motivo elegido no es de devolución (06/07) ni anula la operación
// completa (ej. lo dejó marcado bajo "04 — Descuento global"). El reingreso
// de onEmitir NO filtra por motivo: lo que esté marcado en el checklist al
// emitir SIEMPRE reingresa a Inventario — este aviso es solo para que el
// usuario confirme que el motivo elegido tiene sentido con eso, no para
// decirle que "no va a pasar nada" (antes decía eso y era falso). Caso que
// originó este checklist: BBOL-00000012, motivo 01 sin nada marcado a mano
// — ver project_historial_movimientos_correlativo.md.
// ── Precio / unidades / importe automático de la devolución (2026-09-28) ──
// Decisión de Luis: el precio de venta es SOLO LECTURA (se valoriza al mismo
// precio facturado); las unidades se prellenan con kg ÷ peso_por_unidad y
// son editables; el importe de la NC se AUTOCALCULA (Σ cantidad × precio +
// IGV de cada línea) pero sigue siendo editable abajo.
function _fmtPrecioNC(n) {
  return (parseFloat(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

function _unidadesSugeridasNC(l, cantidad) {
  if (!(cantidad > 0)) return 0
  if (l.pesoPorUnidad > 0) return Math.round(cantidad / l.pesoPorUnidad)
  // Sin peso_por_unidad: proporción de lo despachado (si se despacharon unidades)
  if (l.unidadesDespachadas > 0 && l.cantidadDespachada > 0) return Math.round(cantidad * l.unidadesDespachadas / l.cantidadDespachada)
  return 0
}

/** Cantidad (kg) devuelta en la línea idx según lo que hay en el DOM. */
function _cantidadDevueltaLineaNC(l, idx) {
  if (l.esPesoVariable) {
    return l.bultos.reduce((s, b, bIdx) => {
      if (!document.getElementById(`ncDev-${idx}-b${bIdx}-chk`)?.checked) return s
      return s + (parseFloat(document.getElementById(`ncDev-${idx}-b${bIdx}-peso`)?.value || 0) || 0)
    }, 0)
  }
  const c = parseFloat(document.getElementById(`ncDev-${idx}-cantidad`)?.value || 0) || 0
  return Math.min(c, l.cantidadDespachada)
}

function _pintarSubtotalLineaNC(idx) {
  const l = _ncDevLineas[idx]; if (!l) return
  const el = document.getElementById(`ncDev-${idx}-subtotal`)
  if (el) el.textContent = `${_ncDevMoneda} ${formatNumber(_cantidadDevueltaLineaNC(l, idx) * (l.precioUnit || 0))}`
}

window._onCambiarCantidadDevNota = function (idx) {
  const l = _ncDevLineas[idx]
  const inpU = document.getElementById(`ncDev-${idx}-unidades`)
  if (l && inpU && inpU.dataset.manual !== '1') {
    inpU.value = _unidadesSugeridasNC(l, _cantidadDevueltaLineaNC(l, idx))
  }
  window._actualizarAvisoMotivoIncorrectoNota()
  window._recalcularImporteDevolucionNota()
}

window._recalcularImporteDevolucionNota = function () {
  let base = 0, igv = 0
  _ncDevLineas.forEach((l, idx) => {
    _pintarSubtotalLineaNC(idx)
    const b = _cantidadDevueltaLineaNC(l, idx) * (l.precioUnit || 0)
    base += b
    igv  += b * (l.igvPct || 0) / 100
  })
  // Motivo que anula TODO: el importe ya lo fija notas.js (= total del
  // comprobante), no se pisa con la suma de líneas.
  const sel = document.getElementById('notaMotivo')
  if (sel?.selectedOptions?.[0]?.getAttribute('data-anula') === '1') return
  if (base <= 0) return // nada marcado: no se toca lo que el usuario haya escrito
  base = parseFloat(base.toFixed(2)); igv = parseFloat(igv.toFixed(2))
  window.setTotalesNotaDesdeDetalle?.({ base, igv, importe: base + igv })
}

window._actualizarAvisoMotivoIncorrectoNota = function () {
  const aviso = document.getElementById('ncDev-motivo-incorrecto-aviso')
  if (!aviso) return
  const sel = document.getElementById('notaMotivo')
  const motivo = sel?.value
  const anulaTotal = sel?.selectedOptions?.[0]?.getAttribute('data-anula') === '1'
  const esMotivoDevolucion = motivo === '06' || motivo === '07' || anulaTotal
  const seleccion = _leerDevolucionStockNota()
  aviso.style.display = (!esMotivoDevolucion && seleccion.length > 0) ? 'block' : 'none'
}

window.toggleBultoDevolucionNota = function (idx, bIdx) {
  const chk = document.getElementById(`ncDev-${idx}-b${bIdx}-chk`)
  const inp = document.getElementById(`ncDev-${idx}-b${bIdx}-peso`)
  if (inp) inp.disabled = !chk?.checked
  window._actualizarAvisoMotivoIncorrectoNota()
  window._recalcularImporteDevolucionNota()
}

/** Marca Y BLOQUEA todas las líneas del checklist de devolución al 100% —
 *  se usa cuando el motivo elegido anula/revierte la operación completa (ver
 *  onMotivoCambio en _abrirNotaVenta): con guía activa, un motivo "anula
 *  todo" no deja otra opción que devolver TODA la mercadería, así que el
 *  checklist se bloquea (no solo se premarca) para que no se pueda guardar
 *  una devolución parcial con un motivo que dice "total". Al salir de un
 *  motivo así, vuelve al estado normal editable. */
function _ncDevMarcarTodo(bloquear) {
  _ncDevLineas.forEach((l, idx) => {
    if (l.esPesoVariable) {
      l.bultos.forEach((b, bIdx) => {
        const chk = document.getElementById(`ncDev-${idx}-b${bIdx}-chk`)
        const inp = document.getElementById(`ncDev-${idx}-b${bIdx}-peso`)
        if (chk) { chk.checked = bloquear; chk.disabled = bloquear }
        if (inp) {
          if (bloquear) inp.value = b.peso
          inp.disabled = true // solo se habilita al marcar el checkbox a mano (toggleBultoDevolucionNota)
        }
      })
    } else {
      const inp = document.getElementById(`ncDev-${idx}-cantidad`)
      if (inp) {
        inp.value = bloquear ? l.cantidadDespachada : 0
        inp.disabled = bloquear
      }
      const inpU = document.getElementById(`ncDev-${idx}-unidades`)
      if (inpU) {
        inpU.value = bloquear ? _unidadesSugeridasNC(l, l.cantidadDespachada) : 0
        inpU.disabled = bloquear
        delete inpU.dataset.manual
      }
      _pintarSubtotalLineaNC(idx)
    }
  })
  window._actualizarAvisoMotivoIncorrectoNota()
}

/** Lee del DOM lo que el usuario seleccionó/tipeó. Solo incluye líneas con algo realmente marcado (>0). */
function _leerDevolucionStockNota() {
  const seleccion = []
  _ncDevLineas.forEach((l, idx) => {
    if (l.esPesoVariable) {
      const bultos = []
      l.bultos.forEach((b, bIdx) => {
        const chk = document.getElementById(`ncDev-${idx}-b${bIdx}-chk`)
        if (!chk?.checked) return
        const peso = parseFloat(document.getElementById(`ncDev-${idx}-b${bIdx}-peso`)?.value || 0)
        if (peso > 0) bultos.push({ bultoId: b.id, pesoDevuelto: peso })
      })
      if (bultos.length > 0) seleccion.push({ ...l, bultos })
    } else {
      const cantidad = parseFloat(document.getElementById(`ncDev-${idx}-cantidad`)?.value || 0)
      const unidadesInput = parseFloat(document.getElementById(`ncDev-${idx}-unidades`)?.value || 0)
      if (cantidad > 0) seleccion.push({ ...l, cantidadDevuelta: Math.min(cantidad, l.cantidadDespachada), unidadesDevueltas: Math.max(0, unidadesInput || 0) })
    }
  })
  return seleccion
}

async function _abrirNotaVenta(ventaId, tipoNota) {
  try {
    const venta = await getVentaById(ventaId)
    if (!venta) { showToast('No se encontró la venta', 'danger'); return }

    const numeroOrigen = `${venta.serie || ''}-${String(venta.correlativo || '').padStart(8, '0')}`
    const bloqueos = []

    if (estaAnulado(venta)) {
      bloqueos.push('El comprobante ya está anulado: no se le pueden emitir notas.')
    }
    if (esNota(venta.tipo_comprobante)) {
      bloqueos.push('Este documento ya es una nota. Las notas se emiten sobre facturas o boletas, no sobre otras notas.')
    }

    // Total ya afectado por notas previas: una NC no puede llevar el
    // comprobante a un importe negativo.
    const todas = await getVentas()
    const notasPrevias = (todas || []).filter(v => v.venta_referencia_id === ventaId && !estaAnulado(v))
    const ncPrevias = notasPrevias.filter(v => String(v.tipo_comprobante) === TIPO_NC)
      .reduce((s, v) => s + (parseFloat(v.total) || 0), 0)
    const ndPrevias = notasPrevias.filter(v => String(v.tipo_comprobante) === TIPO_ND)
      .reduce((s, v) => s + (parseFloat(v.total) || 0), 0)

    const totalOrigen = parseFloat(venta.total || 0)
    const disponibleNC = parseFloat((totalOrigen + ndPrevias - ncPrevias).toFixed(2))

    if (tipoNota === TIPO_NC && disponibleNC <= 0.01 && bloqueos.length === 0) {
      bloqueos.push(`El comprobante ya está totalmente acreditado con notas previas (${formatNumber(ncPrevias)}).`)
    }

    const cxcs = await getCuentasCobrarByVenta(ventaId)
    const cxc = (cxcs || [])[0] || null
    // 2026-12-03: incluye lo canjeado en letras (antes se ignoraba → saldo inflado)
    const saldo = cxc ? saldoCxC(cxc) : totalOrigen

    // ── SQL 192: contexto de letras ──
    // ND: refinanciaciones del cliente con interés aún sin ND (caso A)
    _ndRefins = []; _ndRefinSel = null; _ncLetras = []; _ncCxc = cxc
    if (tipoNota === TIPO_ND) _ndRefins = await refinSinND(venta.contact_id, venta.moneda || 'PEN')
    // NC: letras en las que vive la deuda de esta factura (si está canjeada)
    if (tipoNota === TIPO_NC && cxc && parseFloat(cxc.monto_canjeado || 0) > 0) {
      try { _ncLetras = await letrasDeCxC(cxc.id) } catch (e) { console.warn('letras de la CxC:', e.message) }
    }

    const cliente = await _nombreCliente(venta.contact_id)
    const cfg = getModuloConfig('ventas')
    // SUNAT (RS 097-2012) exige que la serie de la nota inicie con la misma
    // letra que el comprobante que modifica: 'F' si es Factura, 'B' si es
    // Boleta. Antes se usaba siempre la serie de Factura (FC01/FD01) sin
    // importar el origen.
    const esBoletaOrigen = String(venta.tipo_comprobante) === '03'
    // 2026-09-30: primero la tabla series_documentos (tipo 07/08 + aplica_a);
    // la configuración del navegador queda solo de respaldo.
    // 2026-11-25: la nota usa series de su misma naturaleza: comprobante FÍSICO (ej. NV01) → serie NC/ND física;
    // electrónico → serie electrónica. Así NV01 y FFFI conviven con su propia NC/ND por defecto.
    const _serieOrigen = await getSerie(venta.tipo_comprobante, venta.serie).catch(() => null)
    const _origenFisico = _serieOrigen?.es_cpe === false
    const _serieCompat = (s) => (s.es_cpe === false) === _origenFisico
    const _listaSeries = (await seriesDeTipo(tipoNota, esBoletaOrigen ? '03' : '01').catch(() => [])).filter(_serieCompat)
    const serieTabla = _listaSeries.find(s => s.por_defecto) || _listaSeries[0] || null
    if (_origenFisico && !serieTabla) {
      showToast(`No hay una serie de ${tipoNota === TIPO_NC ? 'Nota de Crédito' : 'Nota de Débito'} física para ${venta.serie}. Créala en Ventas → Configuración → Series con el botón "＋ ${tipoNota === TIPO_NC ? 'NC' : 'ND'}" de esa fila.`, 'warning', 9000)
      return
    }
    const serieSugerida = serieTabla?.serie || (tipoNota === TIPO_NC
      ? (esBoletaOrigen ? (cfg.serieNotaCreditoBoleta || 'BC01') : (cfg.serieNotaCredito || 'FC01'))
      : (esBoletaOrigen ? (cfg.serieNotaDebitoBoleta  || 'BD01') : (cfg.serieNotaDebito  || 'FD01')))
    const correlativo = siguienteCorrelativo(serieTabla || await getSerie(tipoNota, serieSugerida).catch(() => null),
      (await generarNumeroVenta(tipoNota, serieSugerida)) - 1)

    // Devolución de mercadería: solo tiene sentido en una NC (una ND nunca
    // "devuelve" stock, suma valor). Se arma ANTES de abrir el modal para
    // que la sección ya esté lista si el motivo elegido es de devolución.
    _ncDevMoneda = venta.moneda || 'PEN'
    if (tipoNota === TIPO_NC) {
      await _prepararDevolucionStockNota(ventaId)
    } else {
      _ncDevTieneDespacho = false
      _ncDevLineas = []
    }

    await abrirModalNota({
      tipoNota, contexto: 'venta',
      moneda: venta.moneda || 'PEN', tipoCambio: venta.tipo_cambio,
      documento: `${nombreTipoComprobante(venta.tipo_comprobante)} ${numeroOrigen}`,
      detalle: `${cliente} · ${fechaDMY(venta.fecha_emision, '')} · ${venta.moneda || 'PEN'} ${formatNumber(totalOrigen)}`,
      totalOrigen: disponibleNC,
      saldoOrigen: saldo,
      igvPorcentaje: parseFloat(cfg.igvDefault) || 18,
      serieSugerida,
      numeroSugerido: String(correlativo).padStart(8, '0'),
      // Selector: solo series 07/08 activas que aplican a Factura o Boleta según el origen
      seriesOpciones: (await seriesDeTipo(tipoNota, esBoletaOrigen ? '03' : '01').catch(() => []))
        .filter(x => !x.aplica_a || x.aplica_a === (esBoletaOrigen ? '03' : '01')).filter(_serieCompat).map(x => x.serie),
      onCambiarSerie: async (s) => {
        const fila = await getSerie(tipoNota, s).catch(() => null)
        return String(siguienteCorrelativo(fila, (await generarNumeroVenta(tipoNota, s)) - 1)).padStart(8, '0')
      },
      bloqueos,
      // Modal ancho + detalle de mercadería ARRIBA de los importes cuando hay
      // guía de despacho de por medio — mismo estándar que Compras, salvo que
      // aquí los importes de la NC los sigue escribiendo el usuario a mano
      // (soloReposicionar): el detalle de devolución trae cantidades/lotes,
      // no el precio de venta, así que no hay de dónde sumar el importe solo.
      anchoAmplio: _ncDevTieneDespacho,
      renderExtra: () => _renderDevolucionStockNota() + (tipoNota === TIPO_ND ? _renderNDRefin(cxc) : _renderNCLetras()),
      onMotivoCambio: (motivo, anulaTotal) => {
        window.setModoDetalleNota?.(_ncDevTieneDespacho, { soloReposicionar: true })
        // Los motivos '06' (devolución total) y '07' (devolución por ítem)
        // del Catálogo 09 SUNAT son los que exigen seleccionar qué se
        // devuelve; el resto (descuentos, correcciones, etc.) la dejan
        // opcional aunque haya guía de despacho.
        const aviso = document.getElementById('ncDev-requerido-aviso')
        if (aviso) aviso.style.display = (_ncDevTieneDespacho && (motivo === '06' || motivo === '07')) ? 'block' : 'none'

        // Motivo que anula la operación completa (ej. '01') con guía activa:
        // TODA la mercadería despachada vuelve a Inventario, no es opcional
        // — se premarca el 100% del checklist en vez de dejarlo vacío a la
        // espera de que el usuario recuerde marcarlo a mano (así se perdió
        // el reingreso de BBOL-00000012, ver project_historial_movimientos_correlativo.md).
        // Al salir de un motivo "anula todo" se vuelve a limpiar, para no
        // dejar mercadería marcada por accidente si el usuario cambia de
        // opinión sobre el motivo.
        if (_ncDevTieneDespacho) _ncDevMarcarTodo(anulaTotal)
        if (_ncDevTieneDespacho) window._recalcularImporteDevolucionNota()

        window._actualizarAvisoMotivoIncorrectoNota()
      },
      validarExtra: () => {
        const rLet = tipoNota === TIPO_ND ? _validarNDRefin() : _validarNCLetras()
        if (rLet.ok === false) return rLet
        if (!_ncDevTieneDespacho) return { ok: true }
        const sel = document.getElementById('notaMotivo')
        const motivo = sel?.value
        const anulaTotal = sel?.selectedOptions?.[0]?.getAttribute('data-anula') === '1'
        const esMotivoDevolucion = motivo === '06' || motivo === '07' || anulaTotal
        if (!esMotivoDevolucion) return { ok: true }
        const seleccion = _leerDevolucionStockNota()
        if (seleccion.length === 0) {
          return { ok: false, mensaje: 'El motivo elegido implica devolución de mercadería y la venta tiene guía de despacho: selecciona qué se devuelve para reingresarlo al stock (o cambia el motivo si no corresponde devolver mercadería).' }
        }
        // Motivo "anula todo" con guía activa: no hay devolución parcial que
        // valga — si alguna línea quedó sin marcar al 100%, no se guarda
        // (defensa extra: el checklist ya viene bloqueado al 100% desde
        // _ncDevMarcarTodo, esto cubre que igual se intente forzar).
        if (anulaTotal) {
          const completo = _ncDevLineas.every((l, idx) => {
            if (l.esPesoVariable) {
              return l.bultos.every((b, bIdx) => document.getElementById(`ncDev-${idx}-b${bIdx}-chk`)?.checked)
            }
            const val = parseFloat(document.getElementById(`ncDev-${idx}-cantidad`)?.value || 0)
            return val >= l.cantidadDespachada - 0.0001
          })
          if (!completo) {
            return { ok: false, mensaje: 'Este motivo anula/revierte el 100% de la operación: no se puede dejar mercadería sin devolver. Marca todas las líneas o elige otro motivo.' }
          }
        }
        return { ok: true }
      },
      onEmitir: async (d) => {
        // 0. Si va a reingresar mercadería de una guía, confirmar ANTES de
        // escribir nada — con el detalle producto por producto (y de qué
        // guía sale cada uno) y avisando qué más se mueve (kardex, guía).
        if (_ncDevTieneDespacho) {
          const seleccionConfirmar = _leerDevolucionStockNota()
          if (seleccionConfirmar.length > 0) {
            const porGuia = new Map()
            for (const l of seleccionConfirmar) {
              const key = l.guiaNumero || '(sin guía)'
              const cantidad = l.esPesoVariable
                ? l.bultos.reduce((s, b) => s + (b.pesoDevuelto || 0), 0)
                : l.cantidadDevuelta
              if (!porGuia.has(key)) porGuia.set(key, [])
              porGuia.get(key).push(`  • ${l.nombre} — lote ${l.numeroLote} — ${formatQty(cantidad)} ${l.unidadMedida}`)
            }
            const bloques = [...porGuia.entries()]
              .map(([guia, filas]) => `Guía ${guia} pasará a REVERTIDA:\n${filas.join('\n')}`)
              .join('\n\n')
            const mensaje = `Esta nota va a reingresar mercadería a Inventario:\n\n${bloques}\n\n` +
              `Se generará un movimiento de INGRESO en Kardex por cada línea.` +
              (d.anulaTotal ? '\nEl comprobante origen quedará marcado como anulado.' : '') +
              `\n\n¿Confirmas guardar la nota?`
            if (!window.confirm(mensaje)) {
              const cancelado = new Error('Emisión cancelada por el usuario')
              cancelado.cancelado = true
              throw cancelado
            }
          }
        }

        // 1. Crear la nota como un documento de venta propio
        const nota = await addVenta({
          numero: `${d.serie}-${String(d.numero || '').padStart(8, '0')}`,
          tipo_comprobante: tipoNota,
          serie: d.serie,
          correlativo: d.numero,
          contact_id: venta.contact_id,
          fecha_emision: d.fecha,
          fecha_vencimiento: null,
          periodo_contable: (d.fecha || '').slice(0, 7),
          moneda: venta.moneda || 'PEN',
          tipo_cambio: parseFloat(venta.tipo_cambio) || 1,
          base_imponible: parseFloat(d.base.toFixed(2)),
          igv: parseFloat(d.igv.toFixed(2)),
          total: parseFloat(d.importe.toFixed(2)),
          estado: 'emitida',
          estado_pago: 'pendiente',
          cpe_estado: 'no_enviado',
          vendedor_id: venta.vendedor_id || null,
          descripcion: d.descripcion,
          observaciones: `${d.motivoTexto} — ref. ${numeroOrigen}`,
          // Referencia al documento que modifica (FK + los campos de texto
          // que exige el CPE/SUNAT)
          venta_referencia_id: ventaId,
          doc_referencia_tipo: venta.tipo_comprobante,
          doc_referencia_serie: venta.serie,
          doc_referencia_numero: String(venta.correlativo || ''),
          motivo_nota_codigo: d.motivo,
          motivo_nota_texto: d.motivoTexto,
          created_by: d.usuarioId
        })
        if (nota?.id) await registrarUsoSerie(tipoNota, d.serie, parseInt(String(d.numero || '').replace(/\D/g, '')) || 0)

        // 1.5. Reingreso de stock por devolución (si el usuario marcó algo)
        if (_ncDevTieneDespacho) {
          const seleccion = _leerDevolucionStockNota()
          if (seleccion.length > 0) {
            try {
              const lotesPesoVariableTocados = new Set()
              for (const linea of seleccion) {
                if (linea.esPesoVariable) {
                  const devoluciones = linea.bultos.map(b => ({
                    bultoVendidoId: b.bultoId, pesoDevuelto: b.pesoDevuelto, ubicacionId: linea.ubicacionId
                  }))
                  const resultado = await reingresarBultosPorNotaCredito(devoluciones, nota.id, d.usuarioId)
                  for (let i = 0; i < resultado.length; i++) {
                    const r = resultado[i]
                    lotesPesoVariableTocados.add(r.loteId)
                    await addNotaCreditoVentaDetalle({
                      nota_venta_id: nota.id, venta_origen_id: ventaId, item_id: linea.itemId,
                      lote_id: r.loteId, cantidad: devoluciones[i].pesoDevuelto, unidad_medida: linea.unidadMedida,
                      lote_bulto_nuevo_id: r.bultoNuevo?.id || null, reingresa_stock: true, created_by: d.usuarioId
                    })
                  }
                } else {
                  const lote = await getLoteById(linea.loteId)
                  const nuevaCantidadLote = parseFloat(((parseFloat(lote?.cantidad) || 0) + linea.cantidadDevuelta).toFixed(4))
                  // Unidades: se derivan de peso_por_unidad (mismo criterio
                  // que Despacho/Traslados) — esta devolución no declara
                  // unidades por línea, así que no hay un dato real que leer,
                  // pero sí un peso_por_unidad confiable del lote. Antes esto
                  // se ignoraba por completo: el peso volvía al lote pero las
                  // unidades se quedaban desfasadas.
                  // 2026-09-28: ahora SÍ se declara por línea (campo "N° de
                  // unidades", prellenado con kg ÷ peso_por_unidad y editable).
                  const unidadesDevueltas = parseFloat(linea.unidadesDevueltas) || 0
                  const nuevaUnidadesLote = parseFloat(((parseFloat(lote?.cantidad_unidades) || 0) + unidadesDevueltas).toFixed(4))
                  await updateLote(linea.loteId, { cantidad: nuevaCantidadLote, cantidad_unidades: nuevaUnidadesLote })

                  const filas = await getStockUbicacionesByLote(linea.loteId)
                  const fila = (filas || []).find(f => f.ubicacion_id === linea.ubicacionId)
                  if (fila) {
                    await updateStockUbicacion(fila.id, {
                      cantidad: parseFloat(((parseFloat(fila.cantidad) || 0) + linea.cantidadDevuelta).toFixed(4)),
                      cantidad_unidades: parseFloat(((parseFloat(fila.cantidad_unidades) || 0) + unidadesDevueltas).toFixed(4))
                    })
                  } else {
                    await addStockUbicacion({
                      lote_id: linea.loteId, ubicacion_id: linea.ubicacionId,
                      cantidad: linea.cantidadDevuelta, cantidad_unidades: unidadesDevueltas
                    })
                  }

                  await addNotaCreditoVentaDetalle({
                    nota_venta_id: nota.id, venta_origen_id: ventaId, item_id: linea.itemId,
                    lote_id: linea.loteId, cantidad: linea.cantidadDevuelta, unidad_medida: linea.unidadMedida,
                    reingresa_stock: true, created_by: d.usuarioId
                  })
                }
              }

              // Lotes con bultos: recalcular cantidad/cantidad_unidades desde
              // los bultos disponibles reales (los de peso fijo ya se
              // actualizaron directamente arriba, no se tocan de nuevo).
              for (const loteId of lotesPesoVariableTocados) await recalcularLoteDesdeBultos(loteId)

              // Kardex: un movimiento 'entrada' por línea devuelta, desde la
              // zona virtual Partners/Customers (espejo exacto de la salida
              // que hizo la guía de despacho) hacia la zona real de recepción.
              // Origen = DESTINO de la salida original de la factura amarrada
              // (guía T001 → Partners/Customers, GN01 → Partners/90…): se
              // busca en el kardex de esa venta la salida del mismo lote;
              // si no hay, cualquier salida de la venta; si tampoco, Customers.
              const customersZona = await getUbicacionCustomers()
              const salidasVenta = ((await getKardexByVenta(ventaId)) || [])
                .filter(k => k.tipo_movimiento === 'salida' && k.ubicacion_destino_id)
              const _origenDevolucion = (loteId) =>
                (salidasVenta.find(k => k.lote_id === loteId) || salidasVenta[0])?.ubicacion_destino_id || customersZona?.id || null
              for (const linea of seleccion) {
                const loteActual = await getLoteById(linea.loteId)
                const costoUnitLote = parseFloat(loteActual?.costo_unitario || 0)
                const cantidadLinea = linea.esPesoVariable
                  ? linea.bultos.reduce((s, b) => s + (b.pesoDevuelto || 0), 0)
                  : linea.cantidadDevuelta
                // Unidades del movimiento de Kardex: antes quedaba
                // hardcodeado en 0 aunque el lote/stock_ubicaciones SÍ ya
                // recibían las unidades correctas más arriba — esto dejaba
                // el propio Kardex (y por tanto la vista stock_ubicaciones,
                // que se calcula desde acá) mostrando 0 unidades en la
                // devolución. Peso variable: 1 bulto devuelto = 1 unidad
                // (mismo criterio que recalcularLoteDesdeBultos). Peso fijo:
                // se deriva de peso_por_unidad, igual que arriba.
                const unidadesLinea = linea.esPesoVariable
                  ? linea.bultos.length
                  : (parseFloat(linea.unidadesDevueltas) || 0)
                await addKardexMovimiento({
                  item_id: linea.itemId, lote_id: linea.loteId,
                  ubicacion_origen_id: _origenDevolucion(linea.loteId), ubicacion_destino_id: linea.ubicacionId,
                  fecha: d.fecha, tipo_movimiento: 'entrada', concepto: 'Devolución de cliente (Nota de Crédito)',
                  documento_referencia: `${d.serie}-${d.numero}`,
                  cantidad_entrada: cantidadLinea, cantidad_salida: 0,
                  cantidad_unidades_entrada: unidadesLinea, cantidad_unidades_salida: 0,
                  costo_unitario: costoUnitLote,
                  valor_entrada: parseFloat((cantidadLinea * costoUnitLote).toFixed(2)), valor_salida: 0,
                  moneda: loteActual?.moneda || 'PEN', tipo_cambio: parseFloat(loteActual?.tipo_cambio) || 1,
                  costo_unit_original: parseFloat(loteActual?.costo_unit_original ?? costoUnitLote),
                  saldo_cantidad: parseFloat(loteActual?.cantidad || 0),
                  saldo_valor: parseFloat(((parseFloat(loteActual?.cantidad) || 0) * costoUnitLote).toFixed(2)),
                  saldo_unidades: parseFloat(loteActual?.cantidad_unidades || 0),
                  venta_id: ventaId, created_by: d.usuarioId
                })
              }

              // Guías: si TODO lo pendiente de una guía quedó cubierto en esta
              // devolución, esa guía pasa a 'revertida' — no 'anulada', porque
              // a diferencia de anular/eliminar una guía (que BORRA su kardex
              // de salida), acá el kardex de salida original se queda intacto
              // y solo se agregó el de entrada arriba (ver 6.4 del manual). Si
              // solo se devolvió una parte, la guía se deja como estaba: no
              // existe "revertida parcial".
              try {
                const lineasPorGuia = new Map()
                for (const l of _ncDevLineas) {
                  if (!l.guiaId) continue
                  if (!lineasPorGuia.has(l.guiaId)) lineasPorGuia.set(l.guiaId, [])
                  lineasPorGuia.get(l.guiaId).push(l)
                }
                for (const [guiaId, lineasGuia] of lineasPorGuia) {
                  const totalmenteCubierta = lineasGuia.every(l => {
                    const sel = seleccion.find(s => s.detalleGuiaId === l.detalleGuiaId)
                    if (!sel) return false
                    return l.esPesoVariable
                      ? l.bultos.every(b => (sel.bultos || []).some(sb => sb.bultoId === b.id))
                      : (sel.cantidadDevuelta || 0) >= l.cantidadDespachada - 0.0001
                  })
                  if (totalmenteCubierta) {
                    await updateGuiaDespachoVenta(guiaId, {
                      estado: 'revertida',
                      fecha_anulacion: d.fecha,
                      motivo_anulacion: `Revertida por NC ${d.serie}-${d.numero}: ${d.motivoTexto}`,
                      anulado_por: d.usuarioId
                    })
                  }
                }
              } catch (eGuia) {
                console.error('Error marcando guía como revertida:', eGuia)
                showToast('Nota emitida ⚠️ el stock reingresó pero no se pudo actualizar el estado de la guía: ' + eGuia.message, 'warning', 9000)
              }

              // Con la(s) guía(s) ya marcadas (o no) como revertidas, el
              // % despachado de la venta origen puede haber bajado.
              try { await _recalcularEstadoDespachoVenta(ventaId) } catch (e) { console.warn('estado_despacho tras NC:', e.message) }

              showToast('Stock reingresado a Inventario por la devolución', 'success')
            } catch (eDev) {
              console.error('Error reingresando stock por NC:', eDev)
              showToast('Nota emitida ⚠️ el reingreso de stock falló: ' + eDev.message + ' — revísalo manualmente en Inventario', 'warning', 9000)
            }
          }
        }

        // 2. Ajustar la Cuenta por Cobrar del comprobante original
        if (cxc) {
          try {
            const campos = tipoNota === TIPO_NC
              ? { monto_notas_credito: parseFloat((parseFloat(cxc.monto_notas_credito || 0) + d.importe).toFixed(2)) }
              : { monto_notas_debito:  parseFloat((parseFloat(cxc.monto_notas_debito || 0) + d.importe).toFixed(2)) }

            // Si la NC deja el saldo en cero, la cuenta queda saldada.
            // 2026-12-03: saldo con la fórmula única (incluye canjeado en letras) y estado coherente
            const despues = { ...cxc, ...campos }
            const nuevoSaldo = saldoCxC(despues)
            campos.estado = nuevoSaldo <= 0.01 && d.anulaTotal && !_ncLetras.length ? 'anulado' : estadoCxC(despues)
            void nuevoSaldo

            await updateCuentaCobrar(cxc.id, campos)
          } catch (e) {
            console.warn('CxC no ajustada por la nota:', e.message)
            showToast('Nota emitida ⚠️ no se pudo ajustar la Cuenta por Cobrar: ' + e.message, 'warning')
          }
        }

        // 2b. SQL 192 — vínculos con letras (después de ajustar la CxC)
        if (nota?.id && tipoNota === TIPO_ND && _ndRefinSel) {
          try {
            const r = await vincularNDaRefin(nota.id, _ndRefinSel.id)
            showToast(`🔗 ND vinculada a la refinanciación #${_ndRefinSel.id}: ${formatNumber(r.canjeado)} canjeados en letras (no se cobra dos veces)`, 'info', 8000)
          } catch (e) { showToast(`Nota emitida ⚠️ no se pudo vincular a la refinanciación #${_ndRefinSel.id}: ${e.message}. Vincúlala desde el detalle de una letra.`, 'warning', 12000) }
        }
        if (nota?.id && tipoNota === TIPO_NC && cxc && _ncRepartoFinal) {
          try {
            const r = await aplicarNCaLetras({ nota: { ...nota, numero: nota.numero || `${d.serie}-${d.numero}` }, cxcId: cxc.id, reparto: _ncRepartoFinal, fecha: d.fecha })
            if (r.aplicado > 0) showToast(`NC aplicada a letras: ${formatNumber(r.aplicado)} (bajó el saldo de las letras, sin banco)`, 'info', 8000)
          } catch (e) { showToast('Nota emitida ⚠️ no se pudo aplicar a las letras: ' + e.message + ' — la CxC queda con saldo a favor (ver campanita).', 'warning', 12000) }
        }

        // 3. Ya NO se marca el comprobante origen como anulado aquí (hasta
        // 2026-09-15 sí se hacía, con camposAnulacion + estado:'anulada').
        // SUNAT distingue dos mecanismos: comunicación de baja (deja el
        // comprobante oficialmente anulado, solo procede sin efecto económico
        // todavía) vs. Nota de Crédito (el comprobante queda "registrado pero
        // neutralizado" — sigue vigente/aceptado). Emitir una NC nunca debe
        // anular el comprobante origen — ver 6.4 del manual de diseño. El
        // aviso de "revertido por NC" se calcula al vuelo para mostrarlo
        // (ver disponibleNC más arriba y el badge en la tabla de Ventas), sin
        // tocar comprobante_anulado/estado_comprobante.

        _invalidarCacheVentas()
        showToast(`${tipoNota === TIPO_NC ? 'Nota de Crédito' : 'Nota de Débito'} ${d.serie}-${d.numero} emitida ✅`, 'success')
        void nota
        // 2026-11-28: la NC cambia lo que falta despachar (total → nada; devolución por ítem → menos).
        // Si es TOTAL y la factura no tiene guía vigente → preguntar qué pasó con la mercadería.
        if (tipoNota === TIPO_NC) {
          try {
            const { _recalcularEstadoDespachoVenta } = await import('./guias-despacho-lista.js?v=23')
            await _recalcularEstadoDespachoVenta(ventaId)
            const { preguntarDespachoNC } = await import('./despacho-nc.js?v=23')
            await preguntarDespachoNC(ventaId, { alTerminar: () => renderVentas(true) })
          } catch (e) { console.warn('Despacho tras NC:', e.message) }
        }
        await renderVentas(true)
      }
    })
  } catch (e) {
    console.error('_abrirNotaVenta:', e)
    showToast('Error al preparar la nota: ' + e.message, 'danger')
  }
}

// ============================================================================
// VER DETALLE DE UNA NOTA DE CRÉDITO/DÉBITO YA EMITIDA
// ============================================================================
// Muestra las glosas (ítem/lote/cantidad) que componen el importe de la
// nota — leídas de `nota_credito_venta_detalle`. Se arma SIEMPRE, sin
// importar el motivo usado (antes solo se preguntaba por esto para 06/07;
// ahora con el premarcado automático de _ncDevMarcarTodo una NC motivo "01"
// con guía activa también genera detalle, y hay que poder revisarlo).
// Si la nota no tiene filas de detalle (ninguna reingresó stock), se avisa
// en vez de mostrar una tabla vacía.

function _asegurarModalDetalleNotaVenta() {
  if (document.getElementById('modal-detalle-nota-venta')) return
  const div = document.createElement('div')
  div.id = 'modal-detalle-nota-venta'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" id="ndv-content" style="width:min(94vw, 700px); max-width:min(94vw, 700px);">
      <div class="modal-header">
        <h3 class="modal-title">Detalle de la nota</h3>
        <button class="modal-close" onclick="window.closeModal('modal-detalle-nota-venta')">&times;</button>
      </div>
      <div style="padding:20px; display:flex; flex-direction:column; gap:14px;">
        <div id="ndv-cabecera" style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.88rem; line-height:1.6;"></div>
        <div id="ndv-detalle"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-nota-venta')">Cerrar</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

window.verDetalleNotaVenta = async function (notaId) {
  try {
    const nota = await getVentaById(notaId)
    if (!nota) { showToast('No se encontró la nota', 'danger'); return }

    const numero = `${nota.serie || ''}-${String(nota.correlativo || '').padStart(8, '0')}`
    const detalles = await getNotaCreditoVentaDetalleByNota(notaId)

    let detalleHtml
    if (!detalles || detalles.length === 0) {
      detalleHtml = `<div style="padding:14px; border-radius:var(--radius-md); background:var(--bg-secondary); font-size:0.85rem; color:var(--text-secondary);">
        Esta nota no tiene registrado un detalle de devolución de mercadería — no se marcó nada en el checklist de devolución al emitirla (o el importe corresponde a algo que no mueve stock, ej. un descuento).
      </div>`
    } else {
      const filas = await Promise.all(detalles.map(async d => {
        const [item, lote] = await Promise.all([
          d.item_id ? getItemById(d.item_id) : null,
          d.lote_id ? getLoteById(d.lote_id) : null
        ])
        return `<tr style="border-top:1px solid var(--border-color);">
          <td style="padding:8px 10px;">${item?.nombre || `Item #${d.item_id}`}</td>
          <td style="padding:8px 10px;">${lote?.numero_lote || d.lote_id || '-'}</td>
          <td style="padding:8px 10px; text-align:right;">${formatQty(parseFloat(d.cantidad) || 0)} ${d.unidad_medida || ''}</td>
        </tr>`
      }))
      detalleHtml = `
        <div>
          <strong style="display:block; margin-bottom:6px; font-size:0.85rem;">📦 Mercadería reingresada a Inventario</strong>
          <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
            <table style="width:100%; border-collapse:collapse; margin:0;">
              <thead><tr style="background:var(--bg-secondary);">
                <th style="text-align:left; padding:8px 10px; font-size:0.78rem;">Producto</th>
                <th style="text-align:left; padding:8px 10px; font-size:0.78rem;">Lote</th>
                <th style="text-align:right; padding:8px 10px; font-size:0.78rem;">Cantidad</th>
              </tr></thead>
              <tbody>${filas.join('')}</tbody>
            </table>
          </div>
        </div>`
    }

    _asegurarModalDetalleNotaVenta()
    document.getElementById('ndv-cabecera').innerHTML = `
      <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${nombreTipoComprobante(nota.tipo_comprobante)}</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${numero}</div>
      <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">
        ${nota.motivo_nota_codigo ? `Motivo ${nota.motivo_nota_codigo} — ${nota.motivo_nota_texto || ''}` : ''}
        ${nota.doc_referencia_serie ? ` · ref. ${nota.doc_referencia_serie}-${String(nota.doc_referencia_numero || '').padStart(8, '0')}` : ''}
        ${nota.moneda ? ` · ${nota.moneda} ${formatNumber(nota.total)}` : ''}
      </div>`
    document.getElementById('ndv-detalle').innerHTML = detalleHtml
    window.openModal('modal-detalle-nota-venta')
  } catch (e) {
    console.error('verDetalleNotaVenta:', e)
    showToast('Error al cargar el detalle de la nota: ' + e.message, 'danger')
  }
}


// ============================================================================
// SQL 192 — NOTAS ↔ LETRAS (ND de interés de refinanciación · NC sobre factura canjeada)
// ============================================================================
let _ndRefins = []          // refinanciaciones del cliente con interés sin ND
let _ndRefinSel = null      // la elegida para vincular
let _ncLetras = []          // letras (con saldo) de la CxC de esta factura
let _ncCxc = null
let _ncRepartoFinal = null  // { letraId: monto } validado al emitir
const _r2n = v => Math.round((parseFloat(v) || 0) * 100) / 100
const _escN = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// ── ND: caso A (la refinanciación ya existe y su interés espera la ND) ──
function _renderNDRefin(cxc) {
  const canjeada = cxc && parseFloat(cxc.monto_canjeado || 0) > 0
  if (!_ndRefins.length) return canjeada
    ? `<div class="nota-aviso" style="margin-top:12px; padding:8px 10px; border-radius:8px; background:rgba(59,130,246,.12); font-size:0.82rem;">ℹ Esta factura está canjeada en letras: la ND quedará como <b>saldo aparte</b> en su CxC (no entra a las letras). Si es el interés de una refinanciación, primero regístrala en Letras y se vinculará aquí.</div>` : ''
  return `<div style="margin-top:12px; padding:10px 12px; border-radius:8px; background:rgba(245,158,11,.14); font-size:0.84rem;">
    <b>🔗 Interés de refinanciación pendiente de Nota de Débito</b>
    <div style="color:var(--text-secondary); font-size:0.78rem; margin:2px 0 6px;">Si esta ND sustenta ese interés, elígelo: se prellenan motivo, importe y descripción, y al emitir su importe queda <b>canjeado en letras</b> (el cliente no lo paga dos veces).</div>
    ${_ndRefins.map(r => `<label style="display:flex; gap:8px; align-items:center; cursor:pointer; margin:4px 0;">
      <input type="radio" name="ndRefinSel" value="${r.id}" style="width:auto; margin:0;" onchange="window._ndElegirRefin(${r.id})">
      ${r.modalidad === 'renovacion' ? 'Renovación' : 'Unificación'} #${r.id} · ${fechaDMY(r.fecha)} · <b>${r.moneda} ${formatNumber(r.interes_refin)}</b>
      <small style="color:var(--text-secondary);">(base ${formatNumber(r.interes_base || 0)} + IGV ${formatNumber(r.interes_igv || 0)})</small></label>`).join('')}
    <label style="display:flex; gap:8px; align-items:center; cursor:pointer; margin:4px 0;"><input type="radio" name="ndRefinSel" value="" checked style="width:auto; margin:0;" onchange="window._ndElegirRefin(null)"> No, es otro concepto</label>
  </div>`
}
window._ndElegirRefin = function (id) {
  _ndRefinSel = id ? _ndRefins.find(r => r.id === id) || null : null
  if (!_ndRefinSel) return
  const sel = document.getElementById('notaMotivo')
  if (sel && [...sel.options].some(o => o.value === '01')) { sel.value = '01'; window.onCambiarMotivoNota?.() }
  const imp = document.getElementById('notaImporte')
  if (imp) { imp.value = _r2n(_ndRefinSel.interes_refin).toFixed(2); window.onCambiarTotalesNota?.('importe') }
  const desc = document.getElementById('notaDescripcion')
  if (desc && !desc.value.trim()) desc.value = `Intereses por refinanciación de letras (${_ndRefinSel.modalidad === 'renovacion' ? 'renovación' : 'unificación'} #${_ndRefinSel.id} del ${fechaDMY(_ndRefinSel.fecha)})`
}
function _validarNDRefin() {
  if (!_ndRefinSel) return { ok: true }
  const imp = _r2n(document.getElementById('notaImporte')?.value)
  if (Math.abs(imp - _r2n(_ndRefinSel.interes_refin)) >= 0.01
    && !window.confirm(`El importe de la ND (${formatNumber(imp)}) no es igual al interés de la refinanciación #${_ndRefinSel.id} (${formatNumber(_ndRefinSel.interes_refin)}).\nSe vinculará igual y se canjeará en letras como máximo el saldo libre de la factura.\n\n¿Continuar?`))
    return { ok: false, mensaje: 'Ajusta el importe de la ND o elige «No, es otro concepto».' }
  return { ok: true }
}

// ── NC sobre factura canjeada: aplicar a letras ──
// Analogía: la deuda se mudó a las letras; si la NC es más grande que lo que quedó en la
// factura, el resto tiene que ir a buscarla a las letras (si no, sería un saldo a favor
// mientras las letras siguen pidiendo el total).
function _libreNC() { return _ncCxc ? Math.max(0, saldoCxC(_ncCxc)) : 0 }
function _renderNCLetras() {
  _ncRepartoFinal = null
  if (!_ncLetras.length) return ''
  setTimeout(() => {   // el input del importe ya existe: aviso en vivo
    const imp = document.getElementById('notaImporte')
    if (imp && !imp.dataset.ncLetras) { imp.dataset.ncLetras = '1'; imp.addEventListener('input', () => window._ncLetrasAviso()) }
    window._ncLetrasAviso()
  }, 0)
  const mon = _ncCxc?.moneda || ''
  return `<div style="margin-top:12px; padding:10px 12px; border-radius:8px; background:rgba(59,130,246,.10); font-size:0.84rem;">
    <b>🔁 Esta factura está canjeada en letras</b>
    <div style="color:var(--text-secondary); font-size:0.78rem; margin:2px 0 6px;">Saldo libre en la factura (no canjeado): <b>${mon} ${formatNumber(_libreNC())}</b>. Lo que la NC exceda se aplica a estas letras (baja su saldo, sin banco). Solo letras en cartera; las que están en el banco no se tocan.</div>
    <div id="ncLetAviso" style="font-size:0.8rem; margin-bottom:6px;"></div>
    <table style="width:100%; font-size:0.8rem; border-collapse:collapse;">
      <tr style="color:var(--text-secondary);"><th style="text-align:left;">Letra</th><th style="text-align:left;">Vence</th><th style="text-align:left;">Estado</th><th style="text-align:right;">Saldo</th><th style="text-align:right;">Aplicar NC</th></tr>
      ${_ncLetras.map(l => `<tr style="border-top:1px solid var(--border-color);">
        <td>${_escN(l.numero_letra)}</td><td>${fechaDMY(l.fecha_vencimiento)}</td><td>${_escN(l.estado)}</td>
        <td style="text-align:right;">${formatNumber(l.saldo)}</td>
        <td style="text-align:right;">${l.aplicable ? `<input type="number" step="0.01" min="0" max="${l.saldo}" id="ncLet-${l.id}" style="width:110px; text-align:right;" oninput="this.dataset.manual='1'; window._ncLetrasAviso(true)">` : '<small style="color:var(--text-secondary);">en banco</small>'}</td></tr>`).join('')}
    </table>
    <button type="button" class="btn btn-sm btn-secondary" style="margin-top:6px;" onclick="window._ncLetrasSugerir()">↻ Repartir sugerido (desde la última letra)</button>
  </div>`
}
const _ncExceso = () => Math.max(0, _r2n(_r2n(document.getElementById('notaImporte')?.value) - _libreNC()))
const _ncSumaInputs = () => _r2n(_ncLetras.reduce((s, l) => s + _r2n(document.getElementById(`ncLet-${l.id}`)?.value), 0))
window._ncLetrasSugerir = function () {
  const { reparto } = repartoSugeridoNC(_ncLetras, _ncExceso())
  for (const l of _ncLetras) { const el = document.getElementById(`ncLet-${l.id}`); if (el) { el.value = reparto[l.id] ? reparto[l.id].toFixed(2) : ''; delete el.dataset.manual } }
  window._ncLetrasAviso(true)
}
window._ncLetrasAviso = function (sinAuto) {
  const box = document.getElementById('ncLetAviso')
  if (!box) return
  const exc = _ncExceso()
  const manual = _ncLetras.some(l => document.getElementById(`ncLet-${l.id}`)?.dataset.manual)
  if (!sinAuto && !manual) {   // mientras no toque nada, el reparto sigue al importe
    const { reparto } = repartoSugeridoNC(_ncLetras, exc)
    for (const l of _ncLetras) { const el = document.getElementById(`ncLet-${l.id}`); if (el) el.value = reparto[l.id] ? reparto[l.id].toFixed(2) : '' }
  }
  const suma = _ncSumaInputs()
  box.innerHTML = exc <= 0.005 && suma <= 0.005
    ? '<span style="color:var(--color-success);">✔ La NC entra en el saldo libre de la factura: no toca las letras.</span>'
    : `La NC excede el saldo libre en <b>${formatNumber(exc)}</b> · aplicado a letras <b>${formatNumber(suma)}</b>`
      + (Math.abs(suma - exc) < 0.01 ? ' <span style="color:var(--color-success);">✔ cuadra</span>'
        : suma < exc ? ` <span style="color:var(--color-warning);">⚠ ${formatNumber(_r2n(exc - suma))} quedará como saldo a favor</span>`
        : ' <span style="color:var(--color-warning);">⚠ aplicas a letras más que el exceso (la factura conservará saldo por cobrar)</span>')
}
function _validarNCLetras() {
  _ncRepartoFinal = null
  if (!_ncLetras.length) return { ok: true }
  const importe = _r2n(document.getElementById('notaImporte')?.value)
  const exc = _ncExceso()
  const reparto = {}
  for (const l of _ncLetras) {
    const v = _r2n(document.getElementById(`ncLet-${l.id}`)?.value)
    if (v < 0) return { ok: false, mensaje: `Letra ${l.numero_letra}: el monto no puede ser negativo` }
    if (v > l.saldo + 0.005) return { ok: false, mensaje: `Letra ${l.numero_letra}: aplicas ${formatNumber(v)} y su saldo es ${formatNumber(l.saldo)}` }
    if (v > 0) reparto[l.id] = v
  }
  const suma = _r2n(Object.values(reparto).reduce((s, v) => s + v, 0))
  if (suma > importe + 0.005) return { ok: false, mensaje: `Aplicas a letras ${formatNumber(suma)}, más que el importe de la NC (${formatNumber(importe)})` }
  if (exc - suma > 0.01 && !window.confirm(`La NC excede el saldo libre de la factura en ${formatNumber(exc)} y solo aplicas ${formatNumber(suma)} a letras.\nLa diferencia (${formatNumber(_r2n(exc - suma))}) quedará como SALDO A FAVOR del cliente mientras las letras siguen completas (aparecerá en la campanita).\n\n¿Continuar así?`))
    return { ok: false, mensaje: 'Reparte el exceso en las letras (↻ Repartir sugerido).' }
  _ncRepartoFinal = suma > 0 ? reparto : null
  return { ok: true }
}
