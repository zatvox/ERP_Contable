// ============================================================================
// ventas/refacturacion.js — Refacturar NV01 y letras nacidas de una NV01 (2026-12-12)
// ----------------------------------------------------------------------------
// Cancela 1..n notas de venta (serie NV01) y/o letras que salieron de ellas
// emitiendo UNA factura/boleta que absorbe esa deuda.
//
// NO es una venta nueva: es un CANJE documento → documento, igual que el canje
// a letras. Por eso NO mueve stock — la mercadería ya salió con la guía GN01
// de la NV01, y la factura nueva emitirá su propia guía T001 después, por el
// flujo de siempre. El origen no se borra: se salda con monto_canjeado, así
// queda el rastro de dónde nació la deuda y cómo se fue canjeando.
//
// Decisiones de Luis (2026-12-12):
//   · IGV: la FFFI sale por el MISMO total que el origen, con el IGV
//     desglosado hacia adentro (la NV01 va exonerada).
//   · Serie: se propone por el documento del cliente (RUC → FFFI, DNI → BBOL)
//     y queda editable.
//   · Solo se refactura el SALDO: lo ya cobrado se queda en la NV01.
//   · La guía GN01 no se toca: sigue colgada de su NV01.
// ============================================================================
import { S } from './state.js?v=67'
import { supabase, insert, update, ultimoErrorInsert } from '../supabase-client.js?v=67'
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { getCuentaCobrarById, updateCuentaCobrar } from '../supabase-data.js?v=67'
import { showToast, formatNumber } from '../helpers.js?v=67'

const LS = 'zv_refacturar_pendiente'
const n = v => parseFloat(v) || 0
const r2 = v => Math.round(v * 100) / 100

/** Estado de una CxC tras cambiarle el canjeado (misma fórmula que Cobranzas). */
function _estadoCxC(d) {
  const total = n(d.monto_total) + n(d.monto_notas_debito) - n(d.monto_notas_credito)
  const apl = n(d.monto_cobrado) + n(d.monto_retenido) + n(d.monto_canjeado) + n(d.monto_anticipo_aplicado)
  return apl >= total - 0.01 ? 'cobrado' : (apl > 0.01 ? 'parcial' : 'pendiente')
}

/** Saldo vivo de una CxC. */
const _saldoCxC = d => Math.max(0, r2(
  n(d.monto_total) + n(d.monto_notas_debito) - n(d.monto_notas_credito)
  - n(d.monto_cobrado) - n(d.monto_retenido) - n(d.monto_canjeado) - n(d.monto_anticipo_aplicado)))

// ── Traspaso entre módulos ──────────────────────────────────────────────────
// El botón vive en Cobranzas y el modal de Nueva Venta en Ventas: la selección
// viaja por sessionStorage y ventas.html la recoge al abrir.
export function dejarSeleccionRefacturar(sel) {
  try { sessionStorage.setItem(LS, JSON.stringify(sel)) } catch (_) {}
}
function _tomarSeleccion() {
  try { const v = sessionStorage.getItem(LS); sessionStorage.removeItem(LS); return v ? JSON.parse(v) : null }
  catch (_) { return null }
}

// ── Apertura ────────────────────────────────────────────────────────────────
// El armado del modal vive en venta-nueva.js (window.abrirNuevaVentaDesdeRefacturacion),
// porque ahí están _renderLineasVenta / _aplicarIGVDeSerieVenta / _prepararCronogramaVenta,
// que son locales a ese módulo. Aquí solo se arma el contexto y se aplica el canje.

/**
 * docs = [{ tipo:'nv'|'letra', cxc_id, letra_id, documento, saldo, fecha_emision, venta_id, moneda }]
 * Todos del mismo cliente, moneda y empresa (lo valida quien llama).
 */
export function armarContexto(docs, meta = {}) {
  const totalOrigen = r2(docs.reduce((s, d) => s + n(d.saldo), 0))
  // La factura no puede tener fecha anterior a ningún documento de origen.
  const fechaMin = docs.map(d => String(d.fecha_emision || '').slice(0, 10)).filter(Boolean).sort().pop() || ''
  return {
    docs: docs.map(d => ({ ...d })), totalOrigen, fechaMin,
    contact_id: meta.contact_id || null, moneda: meta.moneda || 'PEN',
    empresa_id: meta.empresa_id ?? null, packing_ref: meta.packing_ref || 'PK90'
  }
}

/** Ventas NV01 de origen: de ahí salen las líneas que se prellenan. */
export function ventaIdsDeOrigen(docs) {
  return [...new Set(docs.map(d => d.venta_id).filter(Boolean))]
}

export function pintarAvisoRefacturacion() { _pintarAviso() }

function _pintarAviso() {
  const ctx = S._refacturacion
  const cab = document.querySelector('#modal-nueva-venta .modal-header')
  if (!ctx || !cab) return
  let av = document.getElementById('ventaAvisoRefact')
  if (!av) {
    av = document.createElement('div')
    av.id = 'ventaAvisoRefact'
    av.style.cssText = 'margin:10px 20px 0; padding:9px 12px; border-radius:var(--radius-md); background:rgba(168,85,247,.14); color:#c084fc; font-size:0.85rem; line-height:1.45;'
    cab.after(av)
  }
  const nvs    = ctx.docs.filter(d => d.tipo === 'nv')
  const letras = ctx.docs.filter(d => d.tipo === 'letra')
  const suma   = arr => arr.reduce((t, d) => t + n(d.saldo), 0)
  const mix    = nvs.length && letras.length
  const parte  = (arr, etq) => arr.length ? `${arr.length} ${etq} (${ctx.moneda} ${formatNumber(suma(arr))})` : ''

  // Cada documento con su saldo: con un combinado de 5-6 orígenes, una línea
  // corrida no deja verificar nada (2026-12-31).
  const filas = ctx.docs.slice()
    .sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'nv' ? -1 : 1) || String(a.fecha_emision || '').localeCompare(String(b.fecha_emision || '')))
    .map(d => `<tr>
      <td style="padding:1px 10px 1px 0; white-space:nowrap;">${d.tipo === 'letra' ? '📄' : '🧾'} ${d.documento}</td>
      <td style="padding:1px 0; text-align:right; white-space:nowrap;"><b>${formatNumber(d.saldo)}</b></td>
    </tr>`).join('')

  av.innerHTML = `
    <div style="display:flex; justify-content:space-between; gap:14px; flex-wrap:wrap; align-items:baseline;">
      <div><strong>🔄 Refacturación${mix ? ' combinada' : ''}</strong> — ${[parte(nvs, 'NV01'), parte(letras, 'letra(s)')].filter(Boolean).join(' + ')}</div>
      <div style="text-align:right;">
        <div style="font-size:0.72rem; opacity:.8; text-transform:uppercase; letter-spacing:.4px;">Monto a cubrir</div>
        <div style="font-size:1.3rem; font-weight:700; line-height:1.15;">${ctx.moneda} ${formatNumber(ctx.totalOrigen)}</div>
      </div>
    </div>
    <table style="margin:6px 0 4px; border-collapse:collapse; font-size:0.82rem;">${filas}
      <tr><td style="padding:3px 10px 0 0; border-top:1px solid rgba(192,132,252,.4);">Total combinado</td>
          <td style="padding:3px 0 0; text-align:right; border-top:1px solid rgba(192,132,252,.4);"><b>${ctx.moneda} ${formatNumber(ctx.totalOrigen)}</b></td></tr>
    </table>
    ${ctx.prorrateado ? `<div style="font-size:0.8rem; margin:2px 0 4px; padding:5px 8px; background:rgba(0,0,0,.18); border-radius:5px;">
      ⚖️ Las líneas se <b>prorratearon</b> de ${formatNumber(ctx.prorrateado.de)} a ${formatNumber(ctx.prorrateado.a)}:
      el origen se refactura solo en parte. Revisa cantidades y precios antes de guardar.</div>` : ''}
    <div id="ventaRefactProgreso" style="font-size:0.82rem; margin-bottom:3px;"></div>
    <div style="font-size:0.8rem; opacity:.9;">La fecha no puede ser anterior al <b>${ctx.fechaMin ? ctx.fechaMin.split('-').reverse().join('/') : '—'}</b>.
      Al guardar se saldan por canje. <strong>No mueve stock</strong>: la guía la emites después como siempre.</div>`
  _pintarProgreso()
}

/**
 * Cuánto del combinado lleva cubierto la factura que se está armando.
 * Se repinta solo mientras el usuario agrega líneas: es la forma de saber si
 * ya llegó al monto o se pasó, sin tener que calcularlo a mano (2026-12-31).
 */
function _pintarProgreso() {
  const ctx = S._refacturacion
  const el = document.getElementById('ventaRefactProgreso')
  if (!ctx || !el) return
  const total = parseFloat(String(document.getElementById('ventaTotalFinal')?.textContent || '0').replace(/,/g, '')) || 0
  const falta = r2(ctx.totalOrigen - total)
  if (total <= 0.009) { el.innerHTML = `<span style="opacity:.85;">Aún no hay líneas: falta cubrir ${ctx.moneda} ${formatNumber(ctx.totalOrigen)}.</span>`; return }
  if (Math.abs(falta) <= 0.01) { el.innerHTML = `<b style="color:#4ade80;">✓ Cubre exactamente el combinado.</b>`; return }
  if (falta > 0) { el.innerHTML = `Lleva <b>${ctx.moneda} ${formatNumber(total)}</b> · falta <b>${ctx.moneda} ${formatNumber(falta)}</b> <span style="opacity:.8;">(el resto queda pendiente y se puede refacturar luego)</span>`; return }
  el.innerHTML = `<b style="color:#fca5a5;">Se pasa por ${ctx.moneda} ${formatNumber(Math.abs(falta))}</b> — no se puede guardar: baja el importe o agrega otro documento de origen.`
}

/** La llama el recálculo de totales de Nueva Venta. */
export function refrescarProgresoRefacturacion() { _pintarProgreso() }

// ── Validación antes de guardar (la llama guardarNuevaVenta) ────────────────
export function validarRefacturacion() {
  const ctx = S._refacturacion
  if (!ctx) return null
  const fecha = document.getElementById('ventaFechaEmision')?.value || ''
  if (ctx.fechaMin && fecha < ctx.fechaMin) {
    return `La fecha no puede ser anterior a la del documento de origen más reciente (${ctx.fechaMin.split('-').reverse().join('/')}).`
  }
  const total = parseFloat(String(document.getElementById('ventaTotalFinal')?.textContent || '0').replace(/,/g, '')) || 0
  if (total > ctx.totalOrigen + 0.01) {
    return `El total (${formatNumber(total)}) supera lo que se está refacturando (${formatNumber(ctx.totalOrigen)}). Baja el importe o agrega otro documento de origen.`
  }
  if (total <= 0.009) return 'El total de la refacturación debe ser mayor a cero.'
  return null
}

// ── Aplicación tras crear la venta ──────────────────────────────────────────
/**
 * Salda los documentos de origen y deja el rastro. Se reparte de MÁS ANTIGUO a
 * más nuevo (igual que el cobro masivo): si se refactura menos que el total,
 * lo viejo se cancela primero y el resto queda pendiente en el documento.
 */
/**
 * CANDADO (2026-12-31, regla de Luis): **las FFFI no se refacturan, nunca.**
 * Solo entran NV01 con saldo y letras nacidas de una NV01 — que es justo lo
 * que devuelve `v_refacturables`.
 *
 * La vista ya filtra al elegir, pero este chequeo corre JUSTO ANTES de
 * escribir: entre abrir el modal y guardar pueden pasar minutos, el documento
 * pudo cobrarse o canjearse, y el payload viaja por sessionStorage, que es
 * editable. Una regla prohibida se bloquea donde se escribe, no solo donde se
 * elige.
 *
 * Devuelve { ok, docs, rechazados }.
 */
async function _revalidarOrigenes(docs) {
  const { data, error } = await supabase.from('v_refacturables')
    .select('tipo, cxc_id, letra_id, saldo, documento')
  if (error) throw new Error('No se pudo verificar los documentos de origen: ' + error.message)
  const vivos = new Map((data || []).map(r => [`${r.tipo}:${r.tipo === 'letra' ? r.letra_id : r.cxc_id}`, r]))
  const ok = [], rechazados = []
  for (const d of docs) {
    const k = `${d.tipo}:${d.tipo === 'letra' ? d.letra_id : d.cxc_id}`
    const v = vivos.get(k)
    if (!v) { rechazados.push(`${d.documento}: ya no es refacturable (cobrado, canjeado, anulado o no es una NV01)`); continue }
    // El saldo manda el de la BD, no el que viajó en el payload.
    ok.push({ ...d, saldo: Math.min(n(d.saldo), n(v.saldo)) })
  }
  return { ok, rechazados }
}

export async function aplicarRefacturacion(venta) {
  const ctx = S._refacturacion
  if (!ctx || !venta?.id) return null
  S._refacturacion = null
  const user = getCurrentUser()
  const totalFact = r2(n(venta.total))

  // Candado: ningún documento se salda sin volver a comprobarlo contra
  // v_refacturables. Si una FFFI se colara por aquí, saldría rechazada.
  const { ok: docsOk, rechazados } = await _revalidarOrigenes(ctx.docs)
  if (rechazados.length) showToast('⚠️ Documentos omitidos — ' + rechazados.join(' · '), 'warning', 12000)
  if (!docsOk.length) throw new Error('Ninguno de los documentos de origen sigue siendo refacturable. La factura se creó, pero no se canjeó nada.')

  const orden = [...docsOk].sort((a, b) => String(a.fecha_emision || '').localeCompare(String(b.fecha_emision || '')))
  let resta = totalFact
  const aplicados = []
  for (const d of orden) {
    if (resta <= 0.009) break
    const toma = r2(Math.min(n(d.saldo), resta))
    if (toma <= 0.009) continue
    aplicados.push({ ...d, toma })
    resta = r2(resta - toma)
  }

  const refact = await insert('refacturaciones', {
    empresa_id: ctx.empresa_id ?? venta.empresa_id ?? null,
    contact_id: ctx.contact_id, fecha: venta.fecha_emision, moneda: ctx.moneda,
    tipo_cambio: n(venta.tipo_cambio) || null,
    total_origen: ctx.totalOrigen, total_refacturado: totalFact,
    venta_id: venta.id, created_by: user?.db_id || null
  })
  // insert() devuelve null SIN lanzar: hay que preguntarle el motivo.
  if (!refact?.id) throw new Error(_motivo('No se pudo registrar la refacturación'))

  const avisos = []
  for (const a of aplicados) {
    try {
      if (a.tipo === 'nv') {
        const cxc = await getCuentaCobrarById(a.cxc_id)
        if (!cxc) { avisos.push(`${a.documento}: ya no existe`); continue }
        const previo = { saldo: _saldoCxC(cxc), canjeado: n(cxc.monto_canjeado), estado: cxc.estado }
        const canjeado = r2(previo.canjeado + a.toma)
        await updateCuentaCobrar(a.cxc_id, { monto_canjeado: canjeado, estado: _estadoCxC({ ...cxc, monto_canjeado: canjeado }) })
        const ok = await insert('refacturacion_origen', {
          refacturacion_id: refact.id, tipo: 'nv', cxc_id: a.cxc_id,
          monto_refacturado: a.toma, saldo_previo: previo.saldo, canjeado_previo: previo.canjeado, estado_previo: previo.estado
        })
        if (!ok?.id) throw new Error(_motivo('no se pudo guardar el rastro'))
      } else {
        const { data: letra } = await supabase.from('letras_cambio').select('*').eq('id', a.letra_id).maybeSingle()
        if (!letra) { avisos.push(`${a.documento}: ya no existe`); continue }
        const saldoPrev = Math.max(0, r2(n(letra.monto) - n(letra.monto_pagado)))
        const pagado = r2(n(letra.monto_pagado) + a.toma)
        const cancelada = pagado >= n(letra.monto) - 0.01
        await update('letras_cambio', a.letra_id, { monto_pagado: pagado, estado: cancelada ? 'refacturada' : letra.estado })
        const ok = await insert('refacturacion_origen', {
          refacturacion_id: refact.id, tipo: 'letra', letra_id: a.letra_id, cxc_id: letra.cxc_id || null,
          monto_refacturado: a.toma, saldo_previo: saldoPrev, canjeado_previo: n(letra.monto_pagado), estado_previo: letra.estado
        })
        if (!ok?.id) throw new Error(_motivo('no se pudo guardar el rastro'))
      }
    } catch (e) { avisos.push(`${a.documento}: ${e.message}`) }
  }

  try { await update('ventas', venta.id, { refacturacion_id: refact.id }) } catch (e) { avisos.push('no se pudo enlazar la factura: ' + e.message) }

  const txt = aplicados.map(a => `${a.documento} ${formatNumber(a.toma)}`).join(' · ')
  showToast(`🔄 Refacturación #${refact.id}: se saldaron ${txt}${resta > 0.009 ? ` · sobran ${formatNumber(resta)} sin aplicar` : ''}${avisos.length ? ' — ⚠ ' + avisos.join('; ') : ''}`,
    avisos.length ? 'warning' : 'success', avisos.length ? 12000 : 8000)
  return refact
}

/** Traduce el último error de insert(); avisa si falta correr el SQL 214. */
function _motivo(prefijo) {
  const e = ultimoErrorInsert()
  const m = e?.mensaje || 'error desconocido'
  return /does not exist|schema cache|refacturacion/i.test(m) && /does not exist|schema cache/i.test(m)
    ? `${prefijo}: falta ejecutar assets/sql/214_refacturacion_nv01.sql (${m})`
    : `${prefijo}: ${m}`
}

// ── Arranque: ¿venimos de Cobranzas con una selección? ──────────────────────
export async function iniciarRefacturacionPendiente() {
  const sel = _tomarSeleccion()
  if (!sel?.docs?.length) return false
  try {
    await window.abrirNuevaVentaDesdeRefacturacion(sel.docs, sel.meta || {})
    return true
  } catch (e) {
    console.error('iniciarRefacturacionPendiente:', e)
    showToast('No se pudo abrir la refacturación: ' + e.message, 'danger', 9000)
    return false
  }
}
