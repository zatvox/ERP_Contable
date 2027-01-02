import { textoAsociado } from '../shared/contacto-asociado.js?v=67'
import { fechaDMY } from '../helpers.js?v=67'
// ============================================================================
// ventas/guias-despacho-lista.js — parte de ventas.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { S } from './state.js?v=67'
import { badgeEmpresa, textoEmpresa } from '../empresa.js?v=67'
import { registrarColumnas, colStyle } from '../col-menu.js?v=67'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros } from '../shared/buscador-odoo.js?v=67'
import { supabase } from '../supabase-client.js?v=67'
import { getAlmacenes, getUbicaciones } from '../supabase-data.js?v=67'
import { formatQty } from '../helpers.js?v=67'
import { getCustomers, getLoteById, getVentas, updateVenta, getDetalleVentas, ultimoErrorDelete, getKardexByVenta, deleteKardexMovimiento, getGuiasDespachoVenta, getGuiaDespachoVentaById, deleteGuiaDespachoVenta, getDetalleGuiasDespachoVenta, getDetalleGuiasDespachoVentaByVenta, invalidateGuiasDespachoVentaCache, recalcularLoteDesdeBultos, revertirBultosDeDetalleGuiaDespacho, borrarKardexDeGuiaEstricto } from '../supabase-data.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { menuAccionesFila } from '../main.js?v=67'
import { estaAnulado, badgeAnulado, ESTILO_FILA_ANULADA } from '../anulacion.js?v=67'
import { _invalidarCacheVentas } from './anulacion.js?v=67'
import '../shared/despacho-viaje.js?v=67'
import { _esc } from './init.js?v=67'
import { _guiaEstaVigente } from './ventas-editar.js?v=67'
import { reduccionDespachoPorNC } from './despacho-nc.js?v=67'
import { _compararValoresOrdenVentas, _devolverAUnaZona, renderVentas } from './ventas-lista.js?v=67'

/** Compara lo despachado (detalle_guias_despacho_venta) contra lo vendido (detalle_ventas) y actualiza ventas.estado_despacho. */
export async function _recalcularEstadoDespachoVenta(ventaId) {
  const [detalles, despachos] = await Promise.all([
    getDetalleVentas(ventaId),
    getDetalleGuiasDespachoVentaByVenta(ventaId)
  ])
  // Las guías anuladas ya devolvieron su stock, así que no cuentan como
  // despachado: si contaran, una venta con su única guía anulada seguiría
  // apareciendo como "despachada" y no se podría volver a despachar.
  const guiasVenta = await getGuiasDespachoVenta(true)
  const guiasAnuladas = new Set((guiasVenta || []).filter(g => !_guiaEstaVigente(g)).map(g => g.id))

  const despachadoPorDetalle = {}
  for (const d of (despachos || [])) {
    if (guiasAnuladas.has(d.guia_id)) continue
    despachadoPorDetalle[d.detalle_venta_id] = (despachadoPorDetalle[d.detalle_venta_id] || 0) + (parseFloat(d.cantidad) || 0)
  }
  // 2026-11-28: lo que sus NC sacaron del despacho (NC total → todo; devolución por ítem → esa cantidad)
  let red = { porDetalle: {} }
  try { red = await reduccionDespachoPorNC(ventaId, detalles) } catch (e) { console.warn('NC vs despacho:', e.message) }
  let totalVendido = 0, totalDespachado = 0
  for (const d of (detalles || [])) {
    const debe = Math.max(0, (parseFloat(d.cantidad) || 0) - (red.porDetalle[d.id] || 0))
    totalVendido += debe
    totalDespachado += Math.min(debe, despachadoPorDetalle[d.id] || 0)
  }
  // Guía vigente con NC total: si la mercadería NO volvió (sin reingreso) sigue "despachado";
  // si la NC la reingresó toda al stock → no queda nada afuera → 'anulada_nc'.
  const salido = Object.values(despachadoPorDetalle).reduce((a, q) => a + q, 0)
  const salioAlgo = salido - (red.reingresado || 0) > 0.0001
  let estado = 'pendiente'
  if (totalVendido <= 0.0001) estado = salioAlgo ? 'despachado' : 'anulada_nc'
  else if (totalDespachado > 0 && totalDespachado + 0.0001 >= totalVendido) estado = 'despachado'
  else if (totalDespachado > 0) estado = 'parcial'
  await updateVenta(ventaId, { estado_despacho: estado })
}

// Lógica núcleo de eliminación (sin confirm ni toasts) — la usan tanto el
// borrado individual como el masivo. Lanza Error con mensaje claro si algo
// impide eliminar, para que el masivo pueda seguir con las demás y reportar
// al final cuáles fallaron.
/**
 * Revierte TODO el stock/kardex/bultos que una guía de despacho movió —
 * pero sin borrar la guía ni sus detalles (eso lo decide quien llama: al
 * eliminar se borra todo; al EDITAR se revierte esto y luego se vuelve a
 * aplicar con los valores nuevos sobre la misma guía). Aislado en su propio
 * helper para que ambos flujos compartan exactamente la misma lógica de
 * reversión — escribirla dos veces es como se cuelan descuadres de stock.
 */
export async function _revertirStockGuiaDespacho(id) {
  const guiaActual = await getGuiaDespachoVentaById(id)
  if (!guiaActual) throw new Error(`Guía #${id}: no se encontró`)

  const detalles = await getDetalleGuiasDespachoVenta(id)

  // Revertir stock. _devolverAUnaZona actualiza lote.cantidad + la fila
  // espejo de stock_ubicaciones. Para lotes de peso variable (bultos), el
  // valor que escribe en lote.cantidad ahí es solo intermedio: se pisa abajo
  // con recalcularLoteDesdeBultos, que es la fuente de verdad real para esos
  // productos (mismo patrón dual-write que Fase 1 en compras — stock_
  // ubicaciones se mantiene en paralelo aunque el lote se recalcule aparte).
  const lotesPesoVariableTocados = new Set()
  for (const dg of (detalles || [])) {
    await _devolverAUnaZona(dg.lote_id, dg.ubicacion_id, parseFloat(dg.cantidad) || 0, parseFloat(dg.cantidad_unidades) || 0)
    const lote = dg.lote_id ? await getLoteById(dg.lote_id) : null
    if (lote?.es_peso_variable) {
      // Revierte a 'disponible' los bultos concretos que esta línea marcó
      // 'vendido', ANTES de borrar la guía (mismo orden que el fix de
      // compras: revertir/desvincular referencias primero, borrar después).
      await revertirBultosDeDetalleGuiaDespacho(dg.id, dg.ubicacion_id)
      lotesPesoVariableTocados.add(dg.lote_id)
    }
  }
  // Recalcular cada lote de peso variable UNA sola vez, después de revertir
  // TODOS sus bultos (no por línea) — evita recalcular con bultos aún a
  // medio revertir si la guía tocó el mismo lote en más de una línea.
  for (const loteId of lotesPesoVariableTocados) {
    await recalcularLoteDesdeBultos(loteId)
  }

  // Kardex: se borran las filas 'salida' de esta venta que correspondan a
  // los lotes tocados por esta guía específica (documento_referencia =
  // numero_guia de esta guía).
  if (guiaActual.venta_id) {
    // Estricto: lanza si la lectura/borrado falla o si queda alguna fila
    // (antes un error de lectura devolvía [] y la guía se borraba igual).
    await borrarKardexDeGuiaEstricto(guiaActual.venta_id, guiaActual.numero_guia)
  }

  return { guiaActual, detalles: detalles || [] }
}

async function _eliminarGuiaDespachoCore(id) {
  const { guiaActual, detalles } = await _revertirStockGuiaDespacho(id)

  const ok = await deleteGuiaDespachoVenta(id) // detalle_guias_despacho_venta se borra solo (ON DELETE CASCADE)
  if (!ok) {
    const motivo = ultimoErrorDelete()
    throw new Error(`Guía ${guiaActual.numero_guia}: ${motivo?.mensaje || 'no se pudo eliminar'}`)
  }

  if (guiaActual.venta_id) await _recalcularEstadoDespachoVenta(guiaActual.venta_id)
  return { numero: guiaActual.numero_guia, ventaId: guiaActual.venta_id, lineas: detalles?.length || 0 }
}

window.eliminarGuiaDespachoVenta = async function (id) {
  try {
    const detalles = await getDetalleGuiasDespachoVenta(id)
    if (!confirm(
      `Se eliminará la guía de despacho y se revertirá el stock (${detalles?.length || 0} línea(s)) a Inventario. ¿Continuar?`
    )) return

    await _eliminarGuiaDespachoCore(id)

    _invalidarCacheVentas()
    showToast('Guía de despacho eliminada: stock revertido en Inventario', 'success')
    await renderGuiasDespachoVenta(true)
    await renderVentas(true)
  } catch (error) {
    console.error('Error en eliminarGuiaDespachoVenta:', error)
    showToast('Error al eliminar la guía: ' + error.message, 'danger')
  }
}

// ── Selección múltiple ──────────────────────────────────────────────────────
// Las guías anuladas quedan fuera de la selección: su stock YA se revirtió al
// anularlas, así que eliminarlas en lote junto a guías vigentes aplicaría la
// reversión dos veces sobre el mismo lote.

window.toggleSeleccionTodasGuiasDespacho = function (checked) {
  document.querySelectorAll('.gd-sel:not(:disabled)').forEach(cb => { cb.checked = checked })
  window.actualizarBotonEliminarGuiasDespacho()
}

window.actualizarBotonEliminarGuiasDespacho = function () {
  const n = document.querySelectorAll('.gd-sel:checked').length
  const btn = document.getElementById('btnEliminarGuiasDespachoSel')
  if (!btn) return
  btn.style.display = n > 0 ? 'inline-flex' : 'none'
  btn.textContent = `🗑 Eliminar seleccionadas (${n})`
}

window.eliminarGuiasDespachoSeleccionadas = async function () {
  const ids = Array.from(document.querySelectorAll('.gd-sel:checked')).map(cb => parseInt(cb.value))
  if (ids.length === 0) { showToast('Selecciona al menos una guía', 'warning'); return }

  if (!confirm(
    `Se eliminarán ${ids.length} guía(s) de despacho y se devolverá su stock (kg y unidades) a Inventario.\n\n` +
    `También se recalculará el estado de despacho de las ventas afectadas.\n\n` +
    `Esta acción no se puede deshacer. ¿Continuar?`
  )) return

  const btn = document.getElementById('btnEliminarGuiasDespachoSel')
  if (btn) { btn.disabled = true; btn.textContent = 'Eliminando...' }

  let ok = 0
  const errores = []
  for (const id of ids) {
    try {
      await _eliminarGuiaDespachoCore(id)
      ok++
    } catch (e) {
      console.error(`Error eliminando guía de despacho ${id}:`, e)
      errores.push(e.message || `Guía #${id}: error inesperado`)
    }
  }

  if (ok > 0) showToast(`${ok} guía(s) eliminada(s): stock devuelto a Inventario`, 'success')
  if (errores.length > 0) showToast(`${errores.length} no se pudo(eron) eliminar: ${errores.join(' | ')}`, 'danger', 8000)

  if (btn) { btn.disabled = false }
  _invalidarCacheVentas()
  await renderGuiasDespachoVenta(true)
  await renderVentas(true)
}

// Orden por columna (click en header) — mismo patrón que _ventasSort en este
// mismo archivo (comparador genérico _compararValoresOrdenVentas reusado).
let _guiasDespachoSort = { col: null, dir: 'asc' }

function _flechaOrdenGuiasDespacho(campo) {
  if (_guiasDespachoSort.col !== campo) return ''
  return _guiasDespachoSort.dir === 'asc' ? ' ▲' : ' ▼'
}

function _thOrdenableGuiasDespacho(label, campo) {
  const oculto = colStyle('guias-despacho', campo) !== ''
  return `<th data-col-tabla="guias-despacho" data-col="${campo}" style="cursor:pointer; user-select:none;${oculto ? ' display:none;' : ''}" onclick="window.ordenarGuiasDespacho('${campo}')" title="Ordenar por ${label}">${label}${_flechaOrdenGuiasDespacho(campo)}</th>`
}

function _valorOrdenGuiaDespacho(g, campo) {
  switch (campo) {
    case 'empresa':     return textoEmpresa(g.empresa_id)
    case 'numero_guia': return g.numero_guia || ''
    case 'venta':        return g.ventaNumero || ''
    case 'cliente':      return g.clienteNombre || ''
    case 'fecha':        return g.fecha_guia || ''
    case 'kg':           return g._kg || 0
    case 'unidades':     return g._unid || 0
    case 'origen':       return g._origen || ''
    case 'destino':      return g._destino || ''
    case 'estado':       return estaAnulado(g) ? 'anulada' : 'emitida'
    default: return ''
  }
}

window.ordenarGuiasDespacho = function (campo) {
  if (_guiasDespachoSort.col === campo) {
    _guiasDespachoSort.dir = _guiasDespachoSort.dir === 'asc' ? 'desc' : 'asc'
  } else {
    _guiasDespachoSort.col = campo
    _guiasDespachoSort.dir = 'asc'
  }
  renderGuiasDespachoVenta(false)
}

// ── Buscador estilo Odoo de Guías de Despacho (2026-12-24) ─────────────────
const FILTROS_GUIAS = [
  { key: 'emitida',   label: 'Emitidas',   grupo: 'estado' },
  { key: 'revertida', label: 'Revertidas', grupo: 'estado' },
  { key: 'anulada',   label: 'Anuladas',   grupo: 'estado' },
  { key: 'con_obs',   label: 'Con observaciones',  grupo: 'obs',  sep: true },
  { key: 'sin_unid',  label: 'Sin N° de unidades', grupo: 'unid', sep: true }
]

const GRUPOS_GUIAS = [
  { key: 'cliente',  label: 'Cliente',  valor: g => g.clienteNombre || '(sin cliente)' },
  { key: 'empresa',  label: 'Empresa',  valor: g => textoEmpresa(g.empresa_id) || '-' },
  { key: 'estado',   label: 'Estado',   valor: g => g.estado || '-' },
  { key: 'mes',      label: 'Mes de guía',  valor: g => String(g.fecha_guia || '').slice(0, 7) || '-' },
  { key: 'origen',   label: 'Zona origen',  valor: g => g._origen || '(sin zona)' },
  { key: 'destino',  label: 'Zona destino', valor: g => g._destino || '(sin destino)' },
  { key: 'serie',    label: 'Serie de guía', valor: g => String(g.numero_guia || '').split('-')[0] || '-' }
]

// Campos para filtro/grupo personalizado: también los que no son columnas.
const CAMPOS_GUIAS = [
  ...GRUPOS_GUIAS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'numero_guia', label: 'N° de guía',    valor: g => g.numero_guia || '' },
  { key: 'venta',       label: 'N° de venta',   valor: g => g.ventaNumero || '' },
  { key: 'fecha',       label: 'Fecha de guía', valor: g => g.fecha_guia || '' },
  { key: 'observaciones', label: 'Observaciones', valor: g => g.observaciones || '' },
  { key: 'direccion',   label: 'Dirección de entrega', valor: g => g.direccion_entrega || '' },
  { key: 'distrito',    label: 'Distrito',      valor: g => g.distrito_entrega || '' },
  { key: 'destino_kardex', label: 'Destino (kardex)', valor: g => g.destino_kardex || '' },
  { key: 'kg',          label: 'Cantidad (kg)',  valor: g => String(g._kg ?? '') },
  { key: 'unidades',    label: 'N° de unidades', valor: g => String(g._unid ?? '') }
]

function _testFiltroGuia(g, key) {
  switch (key) {
    case 'emitida': case 'revertida': case 'anulada': return String(g.estado || '') === key
    case 'con_obs':  return !!String(g.observaciones || '').trim()
    case 'sin_unid': return !(parseFloat(g._unid) > 0)
    default: return true
  }
}

function _textoBusquedaGuia(g) {
  return `${g.numero_guia || ''} ${textoEmpresa(g.empresa_id)} ${g.clienteNombre || ''}${textoAsociado(g.contact_id)} ${g.ventaNumero || ''} ${g._origen || ''} ${g._destino || ''} ${g.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorGuias() {
  montarBuscadorOdoo('guiasBuscadorHost', {
    id: 'guias',
    placeholder: 'Buscar por N° guía, cliente, N° de venta, zona u observación...',
    filtros: FILTROS_GUIAS,
    grupos: GRUPOS_GUIAS,
    campos: CAMPOS_GUIAS,
    valoresDe: (key) => {
      const def = CAMPOS_GUIAS.find(c => c.key === key)
      if (!def) return []
      const set = new Set()
      for (const g of (S._guiasDespachoLista || [])) { const v = def.valor(g); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.filtrarGuiasDespacho()
  })
}

// ── Agrupación con subtotal de kg (2026-12-24) ─────────────────────────────
const _guiasGruposAbiertos = new Set()
const _escGd = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function _guiasHtmlAgrupado(lista, claves) {
  const defs = claves.map(k => GRUPOS_GUIAS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const vis = c => !colStyle('guias-despacho', c)
  const antes = ['sel', 'empresa', 'numero_guia', 'venta', 'cliente', 'fecha'].filter(vis).length || 1
  const despues = ['unidades', 'origen', 'destino', 'estado', 'observaciones', 'acciones'].filter(vis).length

  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(g => _guiaFilaHTML(g)).join('')
    const mapa = new Map()
    for (const g of filas) {
      const k = String(def.valor(g) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(g)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _guiasGruposAbiertos.has(clave)
      const kg = hijas.reduce((t, g) => t + (parseFloat(g._kg) || 0), 0)
      out += `<tr class="gdg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._guiasToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="${antes}" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_escGd(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right; white-space:nowrap;">${kg ? formatQty(kg) : '-'}</td>
        ${'<td></td>'.repeat(despues)}
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._guiasToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _guiasGruposAbiertos.has(clave) ? _guiasGruposAbiertos.delete(clave) : _guiasGruposAbiertos.add(clave)
  window.filtrarGuiasDespacho()
}

/** Una fila <tr> de guía. Separada para reusarla al agrupar (2026-12-24). */
function _guiaFilaHTML(g) {
            const anulada   = estaAnulado(g)
            const revertida = !anulada && g.estado === 'revertida'
            const inactiva  = anulada || revertida
            return `
            <tr${anulada ? ` style="${ESTILO_FILA_ANULADA}"` : (revertida ? ' style="opacity:.7;"' : '')}>
              <td data-col-tabla="guias-despacho" data-col="sel" style="text-decoration:none; opacity:1;${colStyle('guias-despacho','sel') ? ' display:none;' : ''}">${inactiva
                ? `<input type="checkbox" disabled title="${anulada ? 'Guía anulada' : 'Guía revertida'}: su stock ya fue revertido">`
                : `<input type="checkbox" class="gd-sel" value="${g.id}" onchange="window.actualizarBotonEliminarGuiasDespacho()">`}</td>
              <td data-col-tabla="guias-despacho" data-col="empresa"${colStyle('guias-despacho','empresa')}>${badgeEmpresa(g.empresa_id)}</td>
              <td data-col-tabla="guias-despacho" data-col="numero_guia"${colStyle('guias-despacho','numero_guia')}>${g.numero_guia}</td>
              <td data-col-tabla="guias-despacho" data-col="venta"${colStyle('guias-despacho','venta')}>${g.ventaNumero}</td>
              <td data-col-tabla="guias-despacho" data-col="cliente"${colStyle('guias-despacho','cliente')}>${g.clienteNombre}</td>
              <td data-col-tabla="guias-despacho" data-col="fecha"${colStyle('guias-despacho','fecha')}>${fechaDMY(g.fecha_guia, '-')}</td>
              <td data-col-tabla="guias-despacho" data-col="kg" style="text-align:right; white-space:nowrap;${colStyle('guias-despacho','kg') ? ' display:none;' : ''}">${g._kg ? formatQty(g._kg) : '-'}</td>
              <td data-col-tabla="guias-despacho" data-col="unidades" style="text-align:right;${colStyle('guias-despacho','unidades') ? ' display:none;' : ''}">${g._unid ? formatQty(g._unid) : '-'}</td>
              <td data-col-tabla="guias-despacho" data-col="origen" style="font-size:0.82rem;${colStyle('guias-despacho','origen') ? ' display:none;' : ''}">${_esc(g._origen || '-')}</td>
              <td data-col-tabla="guias-despacho" data-col="destino" style="font-size:0.82rem;${colStyle('guias-despacho','destino') ? ' display:none;' : ''}">${_esc(g._destino || '-')}</td>
              <td data-col-tabla="guias-despacho" data-col="estado"${colStyle('guias-despacho','estado')}>${anulada ? badgeAnulado(g) : (revertida ? `<span class="badge badge-warning" title="Su mercadería reingresó por una Nota de Crédito${g.motivo_anulacion ? ' — ' + _esc(g.motivo_anulacion) : ''}">REVERTIDA</span>` : '<span class="badge badge-success">Emitida</span>')}</td>
              <td data-col-tabla="guias-despacho" data-col="observaciones"${colStyle('guias-despacho','observaciones')}>${g.observaciones ? _esc(g.observaciones) : (inactiva && g.motivo_anulacion ? `<em style="color:var(--text-secondary);">${anulada ? 'Anulado' : 'Revertida'}: ${_esc(g.motivo_anulacion)}</em>` : '-')}</td>
              <td data-col-tabla="guias-despacho" data-col="acciones" class="col-acciones" style="text-decoration:none; opacity:1;${colStyle('guias-despacho','acciones') ? ' display:none;' : ''}">
                ${menuAccionesFila(inactiva
                  ? [{ label: anulada ? 'Ver motivo de anulación' : 'Ver detalle de reversión', icono: 'ℹ️', onclick: `window.verMotivoAnulacion('guia', ${g.id})` }]
                  : [
                      { label: 'Ver detalle', icono: '📋', onclick: `window.verDetalleGuiaDespachoVenta(${g.id})` },
                      ...(g.hora_salida ? (g.hora_llegada ? [] : [{ label: 'Confirmar llegada', icono: '✅', onclick: `window.entregarGuia(${g.id})` }]) : [{ label: 'Despachar (inicia viaje)', icono: '🚚', onclick: `window.despacharGuia(${g.id})` }]),
                      { label: 'Editar guía', icono: '✏️', onclick: `window.editarGuiaDespachoVenta(${g.id})` },
                      { label: 'Anular guía', icono: '🚫', onclick: `window.anularGuiaDespachoVenta(${g.id})`, peligro: true },
                      { label: 'Eliminar', icono: '🗑️', onclick: `window.eliminarGuiaDespachoVenta(${g.id})`, peligro: true }
                    ])}
              </td>
            </tr>`
}

export async function renderGuiasDespachoVenta(forzar = false) {
  try {
    const container = document.getElementById('tabla-guias-despacho')
    if (!container) return

    if (!S._guiasDespachoLista || forzar) {
      invalidateGuiasDespachoVentaCache()
      const [guias, ventas, clientes, detGuias, zonas, almacenes] = await Promise.all([getGuiasDespachoVenta(true), getVentas(), getCustomers(), getDetalleGuiasDespachoVenta(), getUbicaciones(), getAlmacenes()])
      // kg / unidades / zona origen por guía (detalle) y zona destino (kardex) — 2026-10-31
      const almMap = {}; for (const a of (almacenes || [])) almMap[a.id] = a
      const zonaTxt = id => { const z = (zonas || []).find(x => x.id === id); return z ? `${almMap[z.almacen_id]?.nombre ? almMap[z.almacen_id].nombre + ' — ' : ''}${z.nombre}` : `Zona #${id}` }
      const porGuia = {}
      for (const d of (detGuias || [])) {
        const a = (porGuia[d.guia_id] ||= { kg: 0, unid: 0, origen: new Set() })
        a.kg += parseFloat(d.cantidad) || 0; a.unid += parseFloat(d.cantidad_unidades) || 0
        if (d.ubicacion_id) a.origen.add(zonaTxt(d.ubicacion_id))
      }
      const destinoPorGuia = {}
      try {
        for (let desde = 0; ; desde += 1000) {
          const { data } = await supabase.from('kardex').select('venta_id, documento_referencia, ubicacion_destino_id')
            .eq('tipo_movimiento', 'salida').not('venta_id', 'is', null).order('id').range(desde, desde + 999)
          for (const k of (data || [])) if (k.ubicacion_destino_id) ((destinoPorGuia[`${k.venta_id}|${k.documento_referencia}`] ||= new Set())).add(zonaTxt(k.ubicacion_destino_id))
          if (!data || data.length < 1000) break
        }
      } catch (e) { console.warn('Destino guías:', e) }
      const ventasMap = {}
      for (const v of (ventas || [])) ventasMap[v.id] = v
      const clientesMap = {}
      for (const c of (clientes || [])) clientesMap[c.id] = c
      S._guiasDespachoLista = (guias || []).map(g => {
        const v = ventasMap[g.venta_id]
        return {
          ...g,
          ventaNumero: v ? `${v.serie || ''}-${String(v.correlativo || '').padStart(8,'0')}` : `Venta #${g.venta_id}`,
          clienteNombre: v ? (clientesMap[v.contact_id]?.razon_social || clientesMap[v.contact_id]?.nombre || '-') : '-',
          _kg: porGuia[g.id]?.kg || 0,
          _unid: porGuia[g.id]?.unid || 0,
          _origen: [...(porGuia[g.id]?.origen || [])].join(', '),
          _destino: [...(destinoPorGuia[`${g.venta_id}|${g.numero_guia}`] || [])].join(', ')
        }
      }).sort((a, b) => new Date(b.fecha_guia || 0) - new Date(a.fecha_guia || 0))
    }

    _montarBuscadorGuias()
    const est = estadoBuscador('guias')
    const busqueda = String(est.texto || '').trim().toLowerCase()
    let lista = aplicarFiltros('guias', [...S._guiasDespachoLista], (g, k) => _testFiltroGuia(g, k))
    if (busqueda) lista = lista.filter(g => _textoBusquedaGuia(g).includes(busqueda))

    if (_guiasDespachoSort.col) {
      lista.sort((a, b) => {
        const cmp = _compararValoresOrdenVentas(_valorOrdenGuiaDespacho(a, _guiasDespachoSort.col), _valorOrdenGuiaDespacho(b, _guiasDespachoSort.col))
        return _guiasDespachoSort.dir === 'asc' ? cmp : -cmp
      })
    }

    if (!lista || lista.length === 0) {
      container.innerHTML = `<p style="text-align:center; color:var(--text-secondary); padding:20px;">${busqueda ? 'Sin resultados para la búsqueda' : 'Sin guías de despacho registradas'}</p>`
      return
    }

    container.innerHTML = `
      <table>
        <thead>
          <tr>
            <th data-col-tabla="guias-despacho" data-col="sel" style="width:32px;${colStyle('guias-despacho','sel') ? 'display:none;' : ''}"><input type="checkbox" id="selAllGuiasDespacho" onchange="window.toggleSeleccionTodasGuiasDespacho(this.checked)" title="Seleccionar todas"></th>
            ${_thOrdenableGuiasDespacho('Empresa', 'empresa')}
            ${_thOrdenableGuiasDespacho('N° Guía', 'numero_guia')}
            ${_thOrdenableGuiasDespacho('Venta', 'venta')}
            ${_thOrdenableGuiasDespacho('Cliente', 'cliente')}
            ${_thOrdenableGuiasDespacho('Fecha', 'fecha')}
            ${_thOrdenableGuiasDespacho('Cantidad (kg)', 'kg')}
            ${_thOrdenableGuiasDespacho('N° Unidades', 'unidades')}
            ${_thOrdenableGuiasDespacho('Zona origen', 'origen')}
            ${_thOrdenableGuiasDespacho('Zona destino', 'destino')}
            ${_thOrdenableGuiasDespacho('Estado', 'estado')}
            <th data-col-tabla="guias-despacho" data-col="observaciones"${colStyle('guias-despacho','observaciones')}>Observaciones</th>
            <th data-col-tabla="guias-despacho" data-col="acciones"${colStyle('guias-despacho','acciones')}>Acciones</th>
          </tr>
        </thead>
        <tbody>
          ${est.grupos.length ? _guiasHtmlAgrupado(lista, est.grupos) : lista.map(g => _guiaFilaHTML(g)).join('')}
        </tbody>
      </table>
    `
  } catch (error) {
    console.error('Error en renderGuiasDespachoVenta:', error)
    showToast('Error al cargar las guías de despacho', 'danger')
  }
}

window.filtrarGuiasDespacho = function () {
  renderGuiasDespachoVenta(false)
}

registrarColumnas('guias-despacho', [
  { key: 'sel',           label: 'Seleccionar' },
  { key: 'empresa',       label: 'Empresa' },
  { key: 'numero_guia',   label: 'N° Guía' },
  { key: 'venta',         label: 'Venta' },
  { key: 'cliente',       label: 'Cliente' },
  { key: 'fecha',         label: 'Fecha' },
  { key: 'kg',            label: 'Cantidad (kg)' },
  { key: 'unidades',      label: 'N° Unidades' },
  { key: 'origen',        label: 'Zona origen', oculta: true },
  { key: 'destino',       label: 'Zona destino', oculta: true },
  { key: 'estado',        label: 'Estado' },
  { key: 'observaciones', label: 'Observaciones' },
  { key: 'acciones',      label: 'Acciones' }
])
