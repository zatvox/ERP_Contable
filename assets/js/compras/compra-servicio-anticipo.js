// ============================================================================
// compras/compra-servicio-anticipo.js — parte de compras.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { validarPerfilContacto } from '../shared/perfil-contacto.js?v=48'
import { esSoloServicio, nombreComprobante, avisoComprobante } from '../shared/tipos-comprobante.js?v=48'
import { getCurrentUser } from '../auth-supabase.js?v=48'
import { getItems, getCuentasGasto, getCompras, addCompra, addCompraDetalle, getContactById, updateCuentaPagar, getTodosComprasAnticiposAplicados, addCompraAnticipoAplicado, subirAdjuntoCompra } from '../supabase-data.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { supabase as _sbOS, empresaTrabajoCtx as _empOS } from '../supabase-client.js?v=48'
import { alVincularFactura as _osAlVincular, resumenEnviadoOS as _osEnviado } from './os-logica.js?v=48'
import { query as _qRH } from '../supabase-client.js?v=48'
import { estaAnulado } from '../anulacion.js?v=48'
import { _escCompras } from './buscadores.js?v=48'
import { crearItemRapido, etiquetaItem, normTxt } from '../shared/producto-rapido.js?v=48'
import { refrescarBuscador } from '../buscador-select.js?v=48'
import { opcionesIGVHtml } from '../shared/igv-tipos.js?v=48'
import { _detallesCompraEnCreacion, _tipoCompraActual } from './compra-nueva.js?v=48'
import { renderCompras } from './compras-lista.js?v=48'
import { _crearCuentaPagarSiFactura } from './ordenes-compra.js?v=48'
import { montarDetraccion, guardarDetraccionCompra } from '../shared/detraccion.js?v=48'

// ============================================================================
// COMPRA DE SERVICIO / GASTO (sin producto, sin stock — ej: transporte, luz)
// ============================================================================

const _r2 = n => Math.round((+n || 0) * 100) / 100
let _csManual = null   // 'igv' | 'total': el usuario ajustó ese campo a mano (redondeo contra el comprobante)
const _csTipo = v => ({ pct: parseFloat(v) || 0, inc: String(v ?? '').endsWith('-inc') })
/** Desglose de un importe según su tipo de IGV: si es «incluido» el importe ya trae el IGV. */
const _csDesglose = (monto, valor) => { const { pct, inc } = _csTipo(valor); const base = inc ? monto / (1 + pct / 100) : monto; return { base, igv: inc ? monto - base : base * pct / 100, pct } }

function _csLeerCargos() {
  return [...document.querySelectorAll('#csCargosHost .csCg')].map(r => ({
    glosa: r.querySelector('.csCgGlosa').value.trim(), valor: r.querySelector('.csCgIgv').value, monto: parseFloat(r.querySelector('.csCgMonto').value) || 0 })).filter(c => c.monto > 0 || c.glosa)
}
/** Todos los montos del comprobante (principal + otros cargos), respetando ajustes manuales de IGV/Total. */
function _csMontos() {
  const esRH = document.getElementById('nqTipoComprobante')?.value === '02'
  const valor = esRH ? '0' : (document.getElementById('csIGV')?.value || '0')
  const typed = parseFloat(document.getElementById('csSubtotal')?.value || 0) || 0
  const m = _csDesglose(typed, valor)
  let baseMain = _r2(m.base), igvMain = m.igv
  const cargos = _csLeerCargos().map(c => { const d = _csDesglose(c.monto, c.valor); return { ...c, base: _r2(d.base), igv: _r2(d.igv), pct: d.pct } })
  const gravada = (m.pct > 0 ? baseMain : 0) + cargos.filter(c => c.pct > 0).reduce((a, c) => a + c.base, 0)
  const noGrav = (m.pct > 0 ? 0 : baseMain) + cargos.filter(c => !(c.pct > 0)).reduce((a, c) => a + c.base, 0)
  const subtotal = _r2(baseMain + cargos.reduce((a, c) => a + c.base, 0))
  let igv = _r2(igvMain + cargos.reduce((a, c) => a + c.igv, 0)), total
  if (_csManual === 'igv') { igv = _r2(parseFloat(document.getElementById('csIGVMonto')?.value || 0) || 0); total = _r2(subtotal + igv) }
  else if (_csManual === 'total') { total = _r2(parseFloat(document.getElementById('csTotal')?.value || 0) || 0); igv = _r2(total - subtotal) }
  else total = _r2(subtotal + igv)
  return { esRH, pct: m.pct, inc: _csTipo(valor).inc, baseMain, cargos, gravada: _r2(gravada), noGrav: _r2(noGrav), subtotal, igv, total, igvAuto: _r2(igvMain + cargos.reduce((a, c) => a + c.igv, 0)) }
}
window._csMontos = _csMontos

/** fuente = campo que el usuario está escribiendo (no se reescribe para no mover el cursor). */
window.calcularCompraServicio = function (fuente) {
  const M = _csMontos()
  const igvEl = document.getElementById('csIGVMonto'), totalEl = document.getElementById('csTotal')
  if (igvEl && fuente !== 'igv') igvEl.value = M.igv.toFixed(2)
  if (totalEl && fuente !== 'total') totalEl.value = M.total.toFixed(2)
  const lbl = document.getElementById('csSubLbl'); if (lbl) lbl.textContent = M.inc ? 'Importe con IGV *' : 'Subtotal *'
  const res = document.getElementById('csResumen')
  if (res) res.textContent = `Base gravada ${M.gravada.toFixed(2)} · No gravada ${M.noGrav.toFixed(2)} · IGV ${M.igv.toFixed(2)}${_csManual ? ` (ajustado; calculado ${M.igvAuto.toFixed(2)})` : ''}`
  const bt = document.getElementById('csBtnRecalc'); if (bt) bt.style.display = _csManual ? '' : 'none'
  if (M.esRH) window.calcularRetencion4ta?.(_rhEditada)
  window._csDetrActualizar?.()
}
window._csCambio = function () { _csManual = null; window.calcularCompraServicio() }
window._csEditar = function (campo) { _csManual = campo; window.calcularCompraServicio(campo) }
window._csAgregarCargo = function () {
  const host = document.getElementById('csCargosHost'); if (!host) return
  const row = document.createElement('div'); row.className = 'csCg'
  row.style.cssText = 'display:grid;grid-template-columns:2fr 1.6fr 1fr 40px;gap:8px;margin-bottom:6px;align-items:center;'
  row.innerHTML = `<input type="text" class="csCgGlosa" placeholder="Glosa (ej. Alumbrado público)"><select class="csCgIgv">${opcionesIGVHtml({ incluido: true, valor: '0' })}</select>
    <input type="number" class="csCgMonto" step="0.01" min="0" placeholder="Monto" style="text-align:right;"><button type="button" class="btn btn-secondary btn-small" title="Quitar">✕</button>`
  row.querySelector('button').onclick = () => { row.remove(); window._csCambio() }
  row.querySelector('.csCgIgv').onchange = window._csCambio
  row.querySelector('.csCgMonto').oninput = window._csCambio
  host.appendChild(row)
}

// ── Detracción (SPOT) — SQL 157. Caja embebida: detecta si corresponde y deja elegir código/%/monto (2026-11-11) ──
let _csDetr = null
async function _csDetrAsegurar() {
  if (_csDetr) return _csDetr
  const host = document.getElementById('csDetrHost'); if (!host) return null
  _csDetr = await montarDetraccion(host, { prefijo: 'csd' })
  for (const id of ['nqProveedor', 'nqMoneda', 'nqTipoCambio', 'nqFecha', 'csDescripcion', 'nqTipoComprobante'])
    document.getElementById(id)?.addEventListener('change', () => window.calcularCompraServicio())
  return _csDetr
}
window._csDetrActualizar = async function () {
  const c = await _csDetrAsegurar(); if (!c) return
  const g = id => document.getElementById(id)
  await c.actualizar({ tipoCompra: 'servicio', tipoComprobante: g('nqTipoComprobante')?.value || '01', igvMonto: parseFloat(g('csIGVMonto')?.value || 0),
    total: parseFloat(g('csTotal')?.value || 0), moneda: g('nqMoneda')?.value || 'PEN', tc: parseFloat(g('nqTipoCambio')?.value || 0) || 1,
    proveedorId: parseInt(g('nqProveedor')?.value || 0) || null, texto: g('csDescripcion')?.value || '' })
}
window._csDetrReiniciar = function () { _csDetr = null; _csManual = null; const h = document.getElementById('csDetrHost'); if (h) h.innerHTML = ''; const c = document.getElementById('csCargosHost'); if (c) c.innerHTML = '' }


// ── Recibo por Honorarios: retención de 4ta categoría (2026-11-07) ───────────
// Regla: 8% si el recibo supera S/ 1,500 (por recibo, no acumulado) y el proveedor no tiene suspensión vigente (Form. 1609).
// Parámetros en parametros_renta4ta (tasa, umbral); suspensión en contacts.suspension_4ta_anio. Editable por si SUNAT/contador indica otra cosa.
let _rhEditada = false
let _rhParams = null
async function _rhParametros(anio) {
  if (_rhParams?.anio === anio) return _rhParams
  let p = null
  try { p = ((await _qRH('parametros_renta4ta', { anio })) || [])[0] } catch { /* tabla aún sin SQL 142 */ }
  _rhParams = { anio, tasa: parseFloat(p?.tasa_retencion) || 0.08, umbral: parseFloat(p?.umbral_retencion_pen) || 1500, bancPen: parseFloat(p?.umbral_bancariz_pen) || 2000, bancUsd: parseFloat(p?.umbral_bancariz_usd) || 500 }
  return _rhParams
}

window.onCambiarComprobanteCompra = function () {
  const cod   = document.getElementById('nqTipoComprobante')?.value || ''
  const esRH  = cod === '02'
  // Qué tipos son "solo servicio" ya no está quemado aquí: lo dice el
  // catálogo (SQL 208), así que la contadora puede marcar otro sin tocar código.
  if (esSoloServicio(cod) && _tipoCompraActual !== 'servicio') {
    showToast(`${nombreComprobante(cod)} solo aplica a Servicio/Gasto`, 'warning')
    document.getElementById('nqTipoComprobante').value = '01'
    window.onCambiarComprobanteCompra(); return
  }
  const av = document.getElementById('nqComprobanteAviso')
  if (av) av.textContent = avisoComprobante(cod)
  const box = document.getElementById('csRHBox'); if (box) box.style.display = esRH ? '' : 'none'
  _rhEditada = false
  window.calcularCompraServicio()
}

window.calcularRetencion4ta = async function (manual = false) {
  _rhEditada = !!manual
  const total = parseFloat(document.getElementById('csTotal')?.value || 0) || 0
  const retEl = document.getElementById('csRetencion4ta'), netoEl = document.getElementById('csNetoPagar'), av = document.getElementById('csRHAviso')
  if (!retEl) return
  if (!manual) {
    const fecha = document.getElementById('nqFecha')?.value || new Date().toISOString().slice(0, 10)
    const anio = parseInt(fecha.slice(0, 4)), par = await _rhParametros(anio)
    const moneda = document.getElementById('nqMoneda')?.value || 'PEN'
    const tc = moneda === 'USD' ? (parseFloat(document.getElementById('nqTipoCambio')?.value || 0) || 1) : 1
    const totalPen = total * tc
    const contactId = parseInt(document.getElementById('nqProveedor')?.value || document.getElementById('csProveedor')?.value || 0)
    const prov = contactId ? await getContactById(contactId) : null
    const suspendido = prov && prov.suspension_4ta_anio === anio
    let ret = 0, motivo
    if (suspendido) motivo = `Proveedor con suspensión de 4ta vigente ${anio}${prov.suspension_4ta_constancia ? ' (' + prov.suspension_4ta_constancia + ')' : ''}: no se retiene.`
    else if (totalPen <= par.umbral) motivo = `Recibo ≤ S/ ${par.umbral.toLocaleString('en-US')}: no se retiene.`
    else { ret = parseFloat((total * par.tasa).toFixed(2)); motivo = `Recibo > S/ ${par.umbral.toLocaleString('en-US')} y sin suspensión: retención ${(par.tasa * 100).toFixed(0)}%.` }
    retEl.value = ret.toFixed(2)
    const banc = (moneda === 'USD' ? total > par.bancUsd : total > par.bancPen) ? ` ⚠ Supera el monto de bancarización (${moneda === 'USD' ? 'US$ ' + par.bancUsd : 'S/ ' + par.bancPen}): págalo por banco para que el gasto sea deducible.` : ''
    if (av) av.textContent = motivo + banc + (prov ? '' : ' (Elige el proveedor para validar su suspensión.)')
  }
  const ret = parseFloat(retEl.value || 0) || 0
  if (netoEl) netoEl.value = Math.max(0, total - ret).toFixed(2)
}

/** [PENDIENTE contable — sin registros] Asiento del RH: 63x gasto (honorarios) al debe · 4241 RH por pagar (neto) al haber ·
 *  40171 renta 4ta por pagar (retención) al haber. Se activa cuando el contador confirme cuentas y ASIENTOS_AUTO_COMPRAS_ACTIVO. */
export async function generarAsientoRH(/* compra */) { /* intencionalmente vacío: solo estructura */ }

window.guardarCompraServicio = async function () {
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const contactId    = parseInt(document.getElementById('nqProveedor')?.value || 0)
    const moneda       = document.getElementById('nqMoneda')?.value || 'PEN'
    // PEN siempre es 1; en USD se toma el valor del campo (manual o el que
    // dejó el botón "↻ Auto"). Antes se guardaba 1 fijo aunque la compra
    // fuera en dólares, así que el costo en soles quedaba mal.
    const tipoCambioServicio = moneda === 'USD'
      ? (parseFloat(document.getElementById('nqTipoCambio')?.value || 0) || 1)
      : 1
    const fecha          = document.getElementById('nqFecha')?.value
    const nroComprobante = document.getElementById('nqNumeroComprobante')?.value?.trim() || null
    const tipoComprobante = document.getElementById('nqTipoComprobante')?.value || '01'
    // 2026-12-28 · la descripción sale del buscador de ítems (csItem). Si quedó un texto suelto
    // (p.ej. precargado por Tesorería) se crea el ítem ahora; si ya existía uno igual se reutiliza.
    const itemSel = document.getElementById('csItem')
    let itemId = parseInt(itemSel?.value || 0) || null
    let concepto = document.getElementById('csDescripcion')?.value?.trim() || ''
    if (!itemId && String(itemSel?.value || '').startsWith('txt:') && concepto) {
      const it = await crearItemRapido({ nombre: concepto, tipo_item: 'servicio', unidad_medida: 'UNIDAD' })
      itemId = it.id; concepto = it.nombre
    }
    const glosa = document.getElementById('csGlosa')?.value?.trim() || ''
    const descripcion = concepto ? (glosa ? `${concepto} — ${glosa}` : concepto) : ''
    // La cuenta de gasto va sola (recordada por ítem o por palabras clave) mientras no se haya tocado
    if (!document.getElementById('csCuentaGasto')?.value && !document.getElementById('csOS')?.value) await window._csAutoCuenta?.()
    const cuentaSelect = document.getElementById('csCuentaGasto')
    const cuentaCodigo = cuentaSelect?.value || ''
    const cuentaNombre = cuentaSelect?.selectedOptions?.[0]?.textContent || ''
    const typedSub     = parseFloat(document.getElementById('csSubtotal')?.value || 0)

    if (!contactId)    { showToast('Selecciona un proveedor', 'warning'); return }
    if (!(await validarPerfilContacto(contactId, { rol: 'proveedor' }))) return
    if (!fecha)        { showToast('Ingresa la fecha', 'warning'); return }
    if (moneda === 'USD' && tipoCambioServicio <= 1) {
      showToast('Ingresa el Tipo de Cambio para una compra en dólares (usa "↻ Auto" para traer el de la SBS)', 'warning')
      return
    }
    if (!descripcion)  { showToast('Busca o escribe el servicio o gasto (usa «＋ Crear y usar» si es nuevo)', 'warning'); return }
    const osId = parseInt(document.getElementById('csOS')?.value || 0) || null
    const osMetros = osId ? (parseFloat(document.getElementById('csOSMetros')?.value || 0) || 0) : 0
    if (osId && !(osMetros > 0)) { showToast('Indica los metros facturados de la orden de servicio', 'warning'); return }
    if (osId && window._csOSEnviado?.enviado > 0 && osMetros > window._csOSEnviado.enviado + 0.0005 && !confirm(`Facturas ${osMetros} m pero a la orden solo salieron ${window._csOSEnviado.enviado} m. ¿Continuar?`)) return
    if (osId) {
      const { data: osx } = await _sbOS.from('ordenes_servicio').select('id, estado, proveedor_id, empresa_id, numero').eq('id', osId).single()
      if (!osx || osx.estado === 'anulada') { showToast('La orden de servicio está anulada o ya no existe', 'warning'); return }
      if (+osx.proveedor_id !== contactId) { showToast(`La orden ${osx.numero} es de otro taller distinto al proveedor elegido`, 'warning'); return }
      if (+osx.empresa_id !== +_empOS()) { showToast('La orden pertenece a otra empresa: cambia la empresa de trabajo', 'warning'); return }
      if (tipoComprobante === '02') { showToast('Una orden de servicio se factura con Factura (01), no con RH', 'warning'); return }
    }
    if (!cuentaCodigo && !osId) {
      window._csMostrarAvanzado?.(true)
      showToast('No pude deducir la cuenta de gasto: elígela en «Más opciones»', 'warning'); return
    }
    if (!typedSub || typedSub <= 0) { showToast('Ingresa un subtotal válido', 'warning'); return }

    // Asegura que csIGVMonto/csTotal estén calculados aunque el usuario no
    // haya disparado el evento onchange (ej: pegó el valor y guardó directo).
    window.calcularCompraServicio()
    const M = _csMontos()
    const igvPct = M.pct, igvMonto = M.igv, total = M.total, subtotal = M.baseMain   // subtotal = base del servicio principal; los cargos van en líneas aparte
    if (osId && M.cargos.length) { showToast('Una orden de servicio no admite «otros cargos» en el mismo comprobante', 'warning'); return }
    if (M.cargos.some(c => c.monto > 0 && !c.glosa)) { showToast('Pon glosa a cada otro cargo', 'warning'); return }

    const retencionRH = tipoComprobante === '02' ? (parseFloat(document.getElementById('csRetencion4ta')?.value || 0) || 0) : 0
    // Detracción: se valida ANTES de crear nada (si falta el código/monto, no se registra a medias)
    await window._csDetrActualizar?.()
    const detr = (_csDetr && tipoComprobante === '01') ? _csDetr.leer() : null
    if (detr?.error) { showToast(detr.error, 'warning'); return }
    const prov = await getContactById(contactId)
    // Si el usuario dejó el N° de Comprobante (campo ahora compartido con
    // Mercadería/Anticipo), se usa igual que allá; si no, se mantiene el
    // comportamiento histórico de un correlativo interno.
    const referencia = nroComprobante || `SERV-${Date.now()}`
    const [serieServ, numeroServ] = (nroComprobante && nroComprobante.includes('-'))
      ? nroComprobante.split(/-(.+)/)
      : [null, referencia]

    // compras no tiene columna de cuenta contable: se deja trazado en la descripción.
    const compra = await addCompra({
      referencia,
      tipo_referencia:        'compra_directa',
      tipo_comprobante:       tipoComprobante,
      serie:                  serieServ,
      numero:                 numeroServ,
      periodo_mes:            parseInt(fecha.slice(5, 7)),
      periodo_ano:            parseInt(fecha.slice(0, 4)),
      fecha_emision:          fecha,
      fecha_recepcion:        fecha,
      contact_id:             contactId,
      proveedor_ruc:          prov?.nro_documento || '-',
      proveedor_nombre:       prov?.nombre || '-',
      tipo_compra:            'servicio',
      descripcion:            osId ? `${descripcion} [Orden de servicio]` : `${descripcion} [Cuenta: ${cuentaNombre || cuentaCodigo}]`,
      unidad_medida:          osId ? 'MTR' : 'UND',
      cantidad:               osId ? osMetros : 1,
      precio_unitario:        osId ? parseFloat((subtotal / osMetros).toFixed(6)) : subtotal,
      os_id:                  osId,
      base_imponible_gravada: M.gravada,
      monto_exonerado:        M.noGrav,
      igv_gravado:            igvMonto,
      subtotal:               M.subtotal,
      total,
      currency:               moneda,
      tipo_cambio:            tipoCambioServicio,
      estado_pago:            'pendiente',
      asiento_id:             null,
      ...(tipoComprobante === '02' ? { retencion_4ta: retencionRH, neto_pagado: parseFloat((total - retencionRH).toFixed(2)) } : {}),
      ...(detr?.valores?.detraccion_aplica ? detr.valores : {}),
      created_by:             user.db_id
    })

    if (!compra?.id) {
      showToast('No se pudo registrar la compra de servicio (¿referencia duplicada?)', 'danger')
      return
    }
    const cxpServicio = await _crearCuentaPagarSiFactura(compra, user.db_id)
    await _aplicarAnticiposSeleccionados(compra, cxpServicio, user.db_id)

    await addCompraDetalle({
      compra_id:       compra.id,
      item_id:         itemId,
      descripcion,
      unidad_medida:   osId ? 'MTR' : 'UND',
      cantidad:        osId ? osMetros : 1,
      precio_unitario: osId ? parseFloat((subtotal / osMetros).toFixed(6)) : subtotal,
      subtotal,
      tipo_base:       igvPct > 0 ? 'gravada' : 'exonerada',
      igv_porcentaje:  igvPct,
      igv_monto:       _r2(igvMonto - M.cargos.reduce((a, c) => a + c.igv, 0)),   // incluye el ajuste manual de IGV
      total_linea:     _r2(subtotal + igvMonto - M.cargos.reduce((a, c) => a + c.igv, 0))
    })
    for (const c of M.cargos) {
      await addCompraDetalle({ compra_id: compra.id, item_id: null, descripcion: c.glosa, unidad_medida: 'UND', cantidad: 1, precio_unitario: c.base, subtotal: c.base,
        tipo_base: c.pct > 0 ? 'gravada' : 'exonerada', igv_porcentaje: c.pct, igv_monto: c.igv, total_linea: _r2(c.base + c.igv) })
    }

    // Adjunto opcional: si no llegó la factura todavía, se sube después
    // desde el kebab de la tabla (window.abrirModalAdjuntoCompra).
    const archivoServicio = document.getElementById('csAdjunto')?.files?.[0]
    if (archivoServicio) {
      try {
        await subirAdjuntoCompra(compra.id, archivoServicio)
      } catch (errorAdjunto) {
        console.error('Error subiendo adjunto de compra de servicio:', errorAdjunto)
        showToast(errorAdjunto.message || 'Compra registrada, pero no se pudo subir el documento', 'warning')
      }
    }

    if (detr?.valores?.detraccion_aplica && detr.perfilPatch && Object.keys(detr.perfilPatch).length) {
      try { await guardarDetraccionCompra({ compraId: compra.id, valores: detr.valores, perfilPatch: detr.perfilPatch, contactId }) } catch (e) { console.warn('perfil detracción', e) }
    }
    if (osId) { try { await _osAlVincular(osId, compra.id) } catch (e) { console.warn('OS vincular', e); showToast('Compra registrada, pero no se pudo recostear la orden: ' + e.message, 'warning') } }
    window._csRecordarCuenta?.(itemId, cuentaCodigo)
    window._csDetrReiniciar?.()
    showToast('Compra de servicio registrada exitosamente', 'success')
    // Modo embebido (Tesorería): avisa qué compra y CxP nacieron para vincularlas al gasto
    window.dispatchEvent(new CustomEvent('zv-compra-guardada', { detail: { compraId: compra.id, cxpId: cxpServicio?.id || null } }))
    window.closeModal('modal-nueva-compra-mercaderia')
    const form = document.getElementById('formNewCompraMercaderia')
    if (form) form.reset()
    await renderCompras(true)
  } catch (error) {
    console.error('Error en guardarCompraServicio:', error)
    showToast('Error: ' + error.message, 'danger')
  }
}

/** Espejo de calcularCompraServicio, para la sección Anticipo del modal unificado. */
window.calcularCompraAnticipo = function () {
  const subtotal = parseFloat(document.getElementById('atSubtotal')?.value || 0)
  const igvPct   = parseFloat(document.getElementById('atIGV')?.value || 0)
  const igvMonto = parseFloat((subtotal * igvPct / 100).toFixed(2))
  const total    = parseFloat((subtotal + igvMonto).toFixed(2))

  const igvEl   = document.getElementById('atIGVMonto')
  const totalEl = document.getElementById('atTotal')
  if (igvEl)   igvEl.value   = igvMonto.toFixed(2)
  if (totalEl) totalEl.value = total.toFixed(2)
}

// ============================================================================
// COMPRA — ANTICIPO A PROVEEDOR (Art. 5° Reglamento de Comprobantes de Pago:
// el pago anticipado, total o parcial, obliga a emitir el comprobante ANTES
// de que exista mercadería que recibir). Se registra como una compra más
// (para el Registro de Compras/IGV/CxP de SUNAT), pero con tipo_compra=
// 'anticipo' para que NUNCA aparezca en el selector de Nueva Guía de Ingreso
// (ese selector solo lista tipo_compra='mercaderia' — ver
// _cargarComprasSelectGuia) ni mueva stock. Más adelante se aplica contra la
// factura real desde la sección "Anticipos disponibles" (ver
// _cargarAnticiposDisponiblesProveedor / _aplicarAnticiposSeleccionados).
// Decisión confirmada con Luis 2026-09-07 a partir del caso real BENJI
// BILLION E.I.R.L. (factura FFFI-00000185, anticipo 100% Spun 20/1 RW).
// ============================================================================

window.guardarCompraAnticipo = async function () {
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const contactId  = parseInt(document.getElementById('nqProveedor')?.value || 0)
    const moneda     = document.getElementById('nqMoneda')?.value || 'USD'
    const tipoCambio = moneda === 'USD'
      ? (parseFloat(document.getElementById('nqTipoCambio')?.value || 0) || 1)
      : 1
    const fecha           = document.getElementById('nqFecha')?.value
    const nroComprobante  = document.getElementById('nqNumeroComprobante')?.value?.trim() || null
    const tipoComprobante = document.getElementById('nqTipoComprobante')?.value || '01'
    const descripcion     = document.getElementById('atDescripcion')?.value?.trim() || 'ANTICIPO'
    const refPedido       = document.getElementById('atReferenciaPedido')?.value?.trim() || ''
    const igvPct = parseFloat(document.getElementById('atIGV')?.value || 0)
    const subtotal = parseFloat(document.getElementById('atSubtotal')?.value || 0)

    if (!contactId) { showToast('Selecciona un proveedor', 'warning'); return }
    if (!(await validarPerfilContacto(contactId, { rol: 'proveedor' }))) return
    if (!fecha)     { showToast('Ingresa la fecha', 'warning'); return }
    if (moneda === 'USD' && tipoCambio <= 1) {
      showToast('Ingresa el Tipo de Cambio para un anticipo en dólares (usa "↻ Auto" para traer el de la SBS)', 'warning')
      return
    }
    if (!descripcion) { showToast('Ingresa la descripción del anticipo', 'warning'); return }
    if (!subtotal || subtotal <= 0) { showToast('Ingresa un subtotal válido', 'warning'); return }

    window.calcularCompraAnticipo()
    const igvMonto = parseFloat(document.getElementById('atIGVMonto')?.value || 0)
    const total    = parseFloat(document.getElementById('atTotal')?.value || 0)

    const prov = await getContactById(contactId)
    const referencia = nroComprobante || `ANT-${Date.now()}`
    const [serieAnt, numeroAnt] = (nroComprobante && nroComprobante.includes('-'))
      ? nroComprobante.split(/-(.+)/)
      : [null, referencia]
    const descripcionFinal = refPedido ? `${descripcion} [Pedido: ${refPedido}]` : descripcion

    const compra = await addCompra({
      referencia,
      tipo_referencia:        'compra_directa',
      tipo_comprobante:       tipoComprobante,
      serie:                  serieAnt,
      numero:                 numeroAnt,
      periodo_mes:            parseInt(fecha.slice(5, 7)),
      periodo_ano:            parseInt(fecha.slice(0, 4)),
      fecha_emision:          fecha,
      fecha_recepcion:        fecha,
      contact_id:             contactId,
      proveedor_ruc:          prov?.nro_documento || '-',
      proveedor_nombre:       prov?.nombre || '-',
      tipo_compra:            'anticipo',
      descripcion:            descripcionFinal,
      unidad_medida:          'UND',
      cantidad:               1,
      precio_unitario:        subtotal,
      base_imponible_gravada: igvPct > 0 ? subtotal : 0,
      monto_exonerado:        igvPct === 0 ? subtotal : 0,
      igv_gravado:            igvMonto,
      subtotal,
      total,
      currency:               moneda,
      tipo_cambio:            tipoCambio,
      estado_pago:            'pendiente',
      asiento_id:             null,
      created_by:             user.db_id
    })

    if (!compra?.id) {
      showToast('No se pudo registrar el anticipo (¿referencia duplicada?)', 'danger')
      return
    }

    // TODO CONTABILIDAD (detrás de ASIENTOS_AUTO_COMPRAS_ACTIVO cuando se
    // active el módulo): Debe 281111 Anticipo de Mercadería (o 422112
    // Anticipos a Proveedores ME si es en moneda extranjera) + 40111 IGV /
    // Haber Bancos (si se pagó de inmediato, término CONTADO como en el caso
    // BENJI) o 42111 Facturas por Pagar (si queda a crédito). Ver detalle
    // completo en 55_anticipos_proveedor_cliente.sql. NO se genera CxP con
    // cronograma de cuotas aquí (igual que Servicio): un anticipo se paga
    // completo, no se financia en cuotas.
    await _crearCuentaPagarSiFactura(compra, user.db_id)

    await addCompraDetalle({
      compra_id:       compra.id,
      item_id:         null,
      descripcion:     descripcionFinal,
      unidad_medida:   'UND',
      cantidad:        1,
      precio_unitario: subtotal,
      subtotal,
      tipo_base:       igvPct > 0 ? 'gravada' : 'exonerada',
      igv_porcentaje:  igvPct,
      igv_monto:       igvMonto,
      total_linea:     total
    })

    const archivoAnticipo = document.getElementById('atAdjunto')?.files?.[0]
    if (archivoAnticipo) {
      try {
        await subirAdjuntoCompra(compra.id, archivoAnticipo)
      } catch (errorAdjunto) {
        console.error('Error subiendo adjunto del anticipo:', errorAdjunto)
        showToast(errorAdjunto.message || 'Anticipo registrado, pero no se pudo subir el documento', 'warning')
      }
    }

    showToast('Anticipo a proveedor registrado. Podrás aplicarlo al registrar la factura real de mercadería.', 'success')
    window.closeModal('modal-nueva-compra-mercaderia')
    const form = document.getElementById('formNewCompraMercaderia')
    if (form) form.reset()
    await renderCompras(true)
  } catch (error) {
    console.error('Error en guardarCompraAnticipo:', error)
    showToast('Error: ' + error.message, 'danger')
  }
}

// ============================================================================
// APLICAR ANTICIPO A PROVEEDOR — al elegir proveedor en el modal de Nueva
// Compra (tipos Mercadería/Servicio), se buscan sus facturas tipo_compra=
// 'anticipo' con saldo sin aplicar y se ofrecen para descontar del total de
// ESTA factura. La aplicación es un DESCUENTO APARTE en la CxP recién creada
// (monto_anticipo_aplicado, mismo patrón que monto_notas_credito) — nunca
// una línea dentro de detalle_compras, para no ensuciar la tabla de
// productos real que usan Guía de Ingreso/kardex/reportes.
// ============================================================================

let _anticiposDisponiblesCache = []

/** Recalcula saldo disponible = compras.total del anticipo - lo ya aplicado en compras_anticipos_aplicados. */
async function _obtenerAnticiposDisponibles(contactId) {
  if (!contactId) return []
  const [compras, aplicaciones] = await Promise.all([getCompras(), getTodosComprasAnticiposAplicados()])
  const aplicadoPorAnticipo = new Map()
  for (const a of (aplicaciones || [])) {
    aplicadoPorAnticipo.set(a.compra_anticipo_id, (aplicadoPorAnticipo.get(a.compra_anticipo_id) || 0) + (parseFloat(a.monto_aplicado) || 0))
  }
  return (compras || [])
    .filter(c => c.contact_id === contactId && c.tipo_compra === 'anticipo' && !estaAnulado(c))
    .map(c => {
      const aplicado = aplicadoPorAnticipo.get(c.id) || 0
      const saldo = parseFloat((parseFloat(c.total || 0) - aplicado).toFixed(2))
      return { id: c.id, referencia: c.serie ? `${c.serie}-${c.numero}` : (c.numero || c.referencia), fecha: c.fecha_emision, moneda: c.currency || 'PEN', saldo }
    })
    .filter(a => a.saldo > 0.01)
    .sort((a, b) => new Date(a.fecha || 0) - new Date(b.fecha || 0))
}

/** Total actual del formulario, según el Tipo de Compra elegido — sirve para prellenar el monto a aplicar. */
function _totalActualFormularioCompra() {
  if (_tipoCompraActual === 'servicio') return parseFloat(document.getElementById('csTotal')?.value || 0) || 0
  if (_tipoCompraActual === 'anticipo') return 0 // no aplica: un anticipo no recibe otro anticipo
  return _detallesCompraEnCreacion.reduce((s, d) => s + (parseFloat(d.total) || 0), 0)
}

export async function _cargarAnticiposDisponiblesProveedor() {
  const wrap = document.getElementById('nqAnticiposDisponibles')
  const lista = document.getElementById('nqAnticiposLista')
  if (!wrap || !lista) return

  const contactId = parseInt(document.getElementById('nqProveedor')?.value || 0)
  if (!contactId || _tipoCompraActual === 'anticipo') {
    wrap.style.display = 'none'
    lista.innerHTML = ''
    _anticiposDisponiblesCache = []
    return
  }

  try {
    _anticiposDisponiblesCache = await _obtenerAnticiposDisponibles(contactId)
  } catch (e) {
    console.error('Error cargando anticipos disponibles:', e)
    _anticiposDisponiblesCache = []
  }

  if (_anticiposDisponiblesCache.length === 0) {
    wrap.style.display = 'none'
    lista.innerHTML = ''
    return
  }

  wrap.style.display = ''
  lista.innerHTML = _anticiposDisponiblesCache.map(a => `
    <div style="display:flex; align-items:center; gap:10px; padding:6px 8px; background:var(--bg-primary); border-radius:var(--radius-sm);">
      <input type="checkbox" id="nqAntSel-${a.id}" onchange="window._toggleAnticipoAplicar(${a.id})">
      <span style="flex:1; font-size:0.85rem;">Factura ${_escCompras(a.referencia || '')} — ${a.fecha || ''} · Saldo disponible: ${a.moneda} ${a.saldo.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
      <input type="number" id="nqAntMonto-${a.id}" style="width:110px;" step="0.01" min="0" max="${a.saldo}" value="${a.saldo.toFixed(2)}" disabled>
    </div>
  `).join('')
}

window._toggleAnticipoAplicar = function (anticipoId) {
  const chk = document.getElementById(`nqAntSel-${anticipoId}`)
  const input = document.getElementById(`nqAntMonto-${anticipoId}`)
  if (!input) return
  input.disabled = !chk?.checked
  if (chk?.checked) {
    const a = _anticiposDisponiblesCache.find(x => x.id === anticipoId)
    const totalActual = _totalActualFormularioCompra()
    if (a) input.value = Math.min(a.saldo, totalActual > 0 ? totalActual : a.saldo).toFixed(2)
  }
}

/** Aplica los anticipos marcados en el modal contra la CxP recién creada de
 * `compraDestino`. Se llama después de _crearCuentaPagarSiFactura en los 3
 * flujos de guardado (Mercadería/Servicio; Anticipo nunca llama esto). */
export async function _aplicarAnticiposSeleccionados(compraDestino, cxpDestino, userId) {
  if (!compraDestino?.id || !_anticiposDisponiblesCache.length) return

  let totalAplicado = 0
  for (const a of _anticiposDisponiblesCache) {
    const chk = document.getElementById(`nqAntSel-${a.id}`)
    if (!chk?.checked) continue
    const monto = parseFloat(document.getElementById(`nqAntMonto-${a.id}`)?.value || 0)
    if (!monto || monto <= 0) continue
    if (monto > a.saldo + 0.01) {
      showToast(`El monto a aplicar del anticipo ${a.referencia} supera su saldo disponible — se omitió`, 'warning')
      continue
    }

    const guardado = await addCompraAnticipoAplicado({
      compra_anticipo_id: a.id,
      compra_destino_id:  compraDestino.id,
      monto_aplicado:     monto,
      moneda:             compraDestino.currency || 'PEN',
      tipo_cambio:        parseFloat(compraDestino.tipo_cambio) || 1,
      created_by:         userId
    })
    if (!guardado?.id) {
      showToast(`No se pudo aplicar el anticipo ${a.referencia} — revísalo manualmente en Cuentas por Pagar`, 'warning')
      continue
    }
    totalAplicado += monto
  }

  if (totalAplicado <= 0) return
  if (!cxpDestino?.id) {
    showToast('Anticipo(s) aplicado(s), pero esta compra no generó Cuenta por Pagar (no es factura/invoice) — revísalo manualmente', 'warning')
    return
  }

  // TODO CONTABILIDAD (cuando se active el módulo): este es el momento de
  // generar el asiento de reclasificación Debe 60/20 Mercaderías (o la
  // cuenta de gasto de Servicio) / Haber 281111-422112 Anticipo, por
  // `totalAplicado` — NO un asiento de "pago" nuevo, es solo mover el saldo
  // de una cuenta transitoria a la definitiva. Ver 55_anticipos_proveedor_cliente.sql.
  const nuevoAplicado = parseFloat((parseFloat(cxpDestino.monto_anticipo_aplicado || 0) + totalAplicado).toFixed(2))
  const saldoRestante = parseFloat(cxpDestino.monto_total || 0) - parseFloat(cxpDestino.monto_pagado || 0) - parseFloat(cxpDestino.monto_notas_credito || 0) - nuevoAplicado
  const nuevoEstado = saldoRestante <= 0.01 ? 'pagado' : (nuevoAplicado > 0 ? 'parcial' : 'pendiente')
  await updateCuentaPagar(cxpDestino.id, { monto_anticipo_aplicado: nuevoAplicado, estado: nuevoEstado })
  showToast(`Anticipo aplicado: -${(compraDestino.currency || 'PEN')} ${totalAplicado.toFixed(2)}`, 'success')
}


// ============================================================================
// ORDEN DE SERVICIO dentro del modal Servicio (2026-11-26): vincula la factura del taller a la OS
// ============================================================================
window._csOSCargar = async function () {
  const sel = document.getElementById('csOS'); if (!sel) return
  const prov = parseInt(document.getElementById('nqProveedor')?.value || 0) || null
  const actual = sel.value
  let q = _sbOS.from('ordenes_servicio').select('id, numero, estado, proveedor_id, cot_numero, diseno_id').eq('empresa_id', _empOS()).neq('estado', 'anulada').order('id', { ascending: false })
  if (prov) q = q.eq('proveedor_id', prov)
  const { data } = await q
  sel.innerHTML = '<option value="">— No es de una orden de servicio —</option>' + (data || []).map(o => `<option value="${o.id}">${o.numero}${o.cot_numero ? ' · COT ' + o.cot_numero : ''} (${o.estado})</option>`).join('')
  if (actual) sel.value = actual
}
window._csOSCambio = async function () {
  const on = !!document.getElementById('csOS')?.value
  const box = document.getElementById('csOSBox'); if (box) box.style.display = on ? '' : 'none'
  const d = document.getElementById('csDescripcion')
  if (on && d && !d.value.trim()) window._csSetConcepto?.('Servicio de estampado de tela')
  const info = document.getElementById('csOSInfo')
  if (on) {
    try {
      const e = await _osEnviado(parseInt(document.getElementById('csOS').value))
      window._csOSEnviado = e
      if (info && e) info.innerHTML = e.enviado > 0
        ? `📦 <strong>Salió al taller:</strong> ${e.enviado.toLocaleString('en-US')} m en ${e.rollos} rollo(s) · guía(s) ${e.guias.join(', ') || '—'} · ya recibido ${e.recibido.toLocaleString('en-US')} m`
        : '⚠️ Esta orden aún no tiene guía de traslado: no hay metros enviados que cruzar.'
      const mt = document.getElementById('csOSMetros')
      if (e?.enviado > 0 && mt && !mt.value) mt.value = e.enviado
    } catch (err) { console.warn('resumen OS', err) }
  } else { window._csOSEnviado = null; if (info) info.innerHTML = '' }
  window._csOSCalc()
}
window._csOSCalc = function () {
  if (!document.getElementById('csOS')?.value) return
  const m = parseFloat(document.getElementById('csOSMetros')?.value || 0) || 0
  const p = parseFloat(document.getElementById('csOSPrecio')?.value || 0) || 0
  const sub = parseFloat((m * p).toFixed(2))
  const st = document.getElementById('csSubtotal'); if (st) st.value = sub ? sub.toFixed(2) : ''
  const so = document.getElementById('csOSSub'); if (so) so.value = sub ? sub.toFixed(2) : ''
  window._csCambio?.()
}
window.abrirCompraServicioParaOS = async function (osId) {
  const { data: o } = await _sbOS.from('ordenes_servicio').select('id, proveedor_id').eq('id', osId).single()
  if (!o) return
  window.abrirModalNuevaCompra()
  window.cambiarTipoCompra('servicio')
  const prov = document.getElementById('nqProveedor')
  if (prov) { prov.value = String(o.proveedor_id); const { refrescarBuscador } = await import('../buscador-select.js?v=48'); refrescarBuscador('nqProveedor'); window.onCambiarProveedorCompra?.() }
  await window._csOSCargar(); const sel = document.getElementById('csOS'); if (sel) sel.value = String(osId)
  window._csOSCambio()
}


// ============================================================================
// MODO SIMPLE DEL SERVICIO/GASTO (2026-12-28)
//   · Descripción = buscador de ítems (tipo servicio/otro) con «＋ Crear y usar».
//   · Cuenta de gasto y Orden de servicio quedan tras «Más opciones»; la cuenta se asigna sola:
//       1) la que se usó la última vez con ese ítem (localStorage), 2) palabras clave del nombre
//       sobre el plan de cuentas de ESTE tenant (por nombre, no por código fijo), 3) «otros servicios».
//     Si nada calza, se abre «Más opciones» al guardar para que la elijan. No se quita ninguna validación.
// ============================================================================
const _CTA_REGLAS = [
  [/alquiler|arrendamiento|renta del local/,                  ['alquiler']],
  [/\bluz\b|energia|electric/,                                ['energia electrica', 'electricidad', 'energia']],
  [/\bagua\b|desague|sedapal/,                                ['agua']],
  [/internet|telefon|celular|movil|comunicac/,                ['comunicac', 'telefon', 'internet']],
  [/transporte|flete|movilidad|taxi|delivery|pasaje|envio/,   ['transporte', 'pasaje']],
  [/mantenimiento|reparac|taller|mecanic|soldadura|pintura/,  ['mantenimiento', 'reparac']],
  [/honorario|asesor|consult|contab|abogad|legal/,            ['honorarios', 'asesor', 'consult']],
  [/publicidad|marketing|anuncio|volante|facebook|instagram/, ['publicidad']],
  [/seguro|poliza/,                                           ['seguro']],
  [/limpieza|vigilancia|seguridad|guardian/,                  ['limpieza', 'vigilancia']],
  [/comision|bancari|banco/,                                  ['bancari', 'comision']],
  [/estampad|bordado|confeccion|maquila/,                     ['maquila', 'confeccion', 'estampad']],
]
const _ctaKey = itemId => `zv_cuenta_item_${itemId}`
window._csRecordarCuenta = function (itemId, codigo) {
  try { if (itemId && codigo) localStorage.setItem(_ctaKey(itemId), String(codigo)) } catch { /* sin storage */ }
}

async function _csSugerirCuenta(itemId, texto) {
  const cuentas = await getCuentasGasto()
  const porCodigo = c => cuentas.find(x => String(x.codigo).trim() === String(c))
  let recordada = null
  try { recordada = itemId ? localStorage.getItem(_ctaKey(itemId)) : null } catch { /* sin storage */ }
  if (recordada && porCodigo(recordada)) return porCodigo(recordada)
  const t = normTxt(texto)
  const gastos = cuentas.filter(c => /^6/.test(String(c.codigo)))   // clase 6: gastos por naturaleza
  const busca = claves => gastos.find(c => claves.some(k => normTxt(c.nombre).includes(k)))
  for (const [re, claves] of _CTA_REGLAS) if (re.test(t)) { const r = busca(claves); if (r) return r }
  return busca(['otros servicios']) || gastos.find(c => /^639/.test(String(c.codigo))) || null
}

function _csPintarCuentaAuto(c, manual) {
  const el = document.getElementById('csCuentaAuto'); if (!el) return
  const desc = document.getElementById('csDescripcion')?.value
  el.innerHTML = !desc ? '' : c
    ? `Cuenta de gasto: <strong>${_escCompras(c.codigo)} · ${_escCompras(c.nombre)}</strong> ${manual ? '' : '(automática)'} · <a href="#" onclick="window._csMostrarAvanzado(true);return false;">cambiar</a>`
    : `Cuenta de gasto: <em>sin sugerencia</em> · <a href="#" onclick="window._csMostrarAvanzado(true);return false;">elegir</a>`
}

/** Pone la cuenta sugerida en el select (si el usuario no eligió otra antes). Devuelve true si quedó una. */
window._csAutoCuenta = async function (forzar = false) {
  const sel = document.getElementById('csCuentaGasto'); if (!sel) return false
  if (sel.value && !forzar && sel.dataset.manual === '1') return true
  const itemId = parseInt(document.getElementById('csItem')?.value || 0) || null
  const c = await _csSugerirCuenta(itemId, document.getElementById('csDescripcion')?.value || '')
  if (c) { sel.value = String(c.codigo).trim(); sel.dataset.manual = ''; refrescarBuscador(sel) }
  _csPintarCuentaAuto(c, false)
  return !!c
}

window._csMostrarAvanzado = function (on) {
  const box = document.getElementById('csAvanzado'), chk = document.getElementById('csMasOpc')
  if (box) box.style.display = on ? '' : 'none'
  if (chk) chk.checked = !!on
  if (!on) {   // cerrar = volver a lo simple: sin orden de servicio ni glosa
    const os = document.getElementById('csOS'); if (os?.value) { os.value = ''; window._csOSCambio?.() }
    const g = document.getElementById('csGlosa'); if (g) g.value = ''
  }
}

let _csItemsListos = Promise.resolve()
async function _csCargarItems() {
  const sel = document.getElementById('csItem'); if (!sel) return
  const actual = sel.value, textoActual = sel.selectedOptions?.[0]?.textContent
  const items = ((await getItems()) || []).filter(i => i.activo !== false && i.tipo_item !== 'mercaderia')
    .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)))
  sel.innerHTML = '<option value="">-- Ej: Alquiler del local, Luz, Transporte --</option>' +
    items.map(i => `<option value="${i.id}">${_escCompras(i.nombre)}</option>`).join('')
  if (actual && [...sel.options].some(o => o.value === actual)) sel.value = actual
  else if (actual?.startsWith('txt:')) { sel.insertAdjacentHTML('beforeend', `<option value="${_escCompras(actual)}">${_escCompras(textoActual || '')}</option>`); sel.value = actual }
  refrescarBuscador(sel)
}

/** Se llama al abrir la pestaña Servicio/Gasto: limpia lo simple y carga los ítems. */
window._csPrepararModal = function () {
  const dsc = document.getElementById('csDescripcion')
  if (!document.getElementById('csItem')?.value && dsc) dsc.value = ''
  const cta = document.getElementById('csCuentaGasto'); if (cta && !document.getElementById('csItem')?.value) { cta.dataset.manual = ''; refrescarBuscador(cta) }
  _csPintarCuentaAuto(null)
  window._csMostrarAvanzado(!!document.getElementById('csOS')?.value)
  _csItemsListos = _csCargarItems()
  return _csItemsListos
}

/** Pone un texto como concepto (p.ej. Tesorería o la orden de servicio): reutiliza el ítem si ya existe. */
window._csSetConcepto = async function (texto) {
  const t = String(texto || '').trim(); if (!t) return
  await _csItemsListos
  const sel = document.getElementById('csItem'); if (!sel) return
  let op = [...sel.options].find(o => o.value && normTxt(o.textContent) === normTxt(t))
  if (!op) { op = document.createElement('option'); op.value = 'txt:' + t; op.textContent = t; sel.appendChild(op) }
  sel.value = op.value
  sel.dispatchEvent(new Event('change', { bubbles: true }))
}

document.addEventListener('change', async ev => {
  if (ev.target?.id === 'csItem') {
    const sel = ev.target
    const op = sel.selectedOptions?.[0]
    const dsc = document.getElementById('csDescripcion')
    if (dsc) { dsc.value = sel.value ? (op?.textContent || '').replace(/^\([^)]*\)\s*/, '').trim() : ''; dsc.dispatchEvent(new Event('change', { bubbles: true })) }
    const cta = document.getElementById('csCuentaGasto'); if (cta) cta.dataset.manual = ''
    if (sel.value) await window._csAutoCuenta(true); else _csPintarCuentaAuto(null)
  }
  if (ev.target?.id === 'csCuentaGasto') {   // el auto-llenado NO dispara 'change': todo change es una elección del usuario → se respeta y se recuerda
    ev.target.dataset.manual = '1'
    const c = (await getCuentasGasto()).find(x => String(x.codigo).trim() === ev.target.value)
    _csPintarCuentaAuto(c || null, true)
    window._csRecordarCuenta(parseInt(document.getElementById('csItem')?.value || 0) || null, ev.target.value)
  }
})
