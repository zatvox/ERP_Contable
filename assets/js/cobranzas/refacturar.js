// ============================================================================
// cobranzas/refacturar.js — Elegir NV01 / letras y mandarlas a refacturar (2026-12-12)
// ----------------------------------------------------------------------------
// El botón vive aquí (Cobranzas) pero el modal de factura vive en Ventas, así
// que la selección viaja por sessionStorage y ventas.html la recoge al abrir
// (ver ventas/refacturacion.js). Mismo patrón que "Facturar" un PK.
//
// Solo entran: CxC de serie NV01 con saldo, y letras EMITIDAS vivas cuya CxC
// es una NV01. Todo del mismo cliente, misma moneda y misma empresa.
// ============================================================================
import { supabase, fromSinFiltro, empresasActivasCtx, empresaTrabajoCtx, update } from '../supabase-client.js?v=67'
import { showToast, formatNumber, fechaDMY } from '../helpers.js?v=67'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const n = v => parseFloat(v) || 0
const LS = 'zv_refacturar_pendiente'

let _refacturables = null   // caché de v_refacturables
// Sets para consulta SÍNCRONA: los menús ⋮ de las tablas se arman en el
// render, sin await, así que necesitan saber al vuelo si la fila es elegible.
const _setLetras = new Set(), _setCxc = new Set()

/** Documentos refacturables de la(s) empresa(s) activas. */
export async function cargarRefacturables(forzar = false) {
  if (_refacturables && !forzar) return _refacturables
  const { data, error } = await supabase.from('v_refacturables').select('*')
  if (error) {
    if (/does not exist|schema cache/i.test(error.message)) throw new Error('Falta ejecutar assets/sql/214_refacturacion_nv01.sql')
    throw error
  }
  _refacturables = data || []
  _setLetras.clear(); _setCxc.clear()
  for (const r of _refacturables) {
    if (r.letra_id) _setLetras.add(Number(r.letra_id))
    else if (r.tipo === 'nv' && r.cxc_id) _setCxc.add(Number(r.cxc_id))
  }
  return _refacturables
}

/** Versión síncrona para los menús ⋮ (requiere cargarRefacturables() antes). */
export function esRefacturableSync({ cxcId = null, letraId = null }) {
  if (letraId != null) return _setLetras.has(Number(letraId))
  if (cxcId != null) return _setCxc.has(Number(cxcId))
  return false
}

/** La llama Cobranzas al cargar sus tablas, para tener los Sets listos. */
export async function precargarRefacturables() {
  try { await cargarRefacturables(true) } catch (e) { console.warn('refacturables:', e.message) }
}
export const invalidarRefacturables = () => { _refacturables = null }

/** ¿Este documento se puede refacturar? Lo usan los menús ⋮ de las tablas. */
export async function esRefacturable({ cxcId = null, letraId = null }) {
  try {
    const lista = await cargarRefacturables()
    return lista.some(r => (letraId && Number(r.letra_id) === Number(letraId)) ||
                           (!letraId && cxcId && r.tipo === 'nv' && Number(r.cxc_id) === Number(cxcId)))
  } catch (_) { return false }
}

// ── Validaciones de un conjunto ─────────────────────────────────────────────
function _validarSeleccion(docs) {
  if (!docs.length) return 'Elige al menos un documento.'
  // Regla dura (Luis, 31/12): las FFFI NO se refacturan. v_refacturables ya
  // las excluye, pero si alguna se colara por un cambio de la vista o por una
  // llamada directa, se corta aquí antes de salir del módulo.
  const prohibidos = docs.filter(d => d.tipo !== 'nv' && d.tipo !== 'letra')
  if (prohibidos.length) return 'Solo se pueden refacturar notas de venta (NV01) y letras nacidas de ellas.'
  const seriesMal = docs.filter(d => d.tipo === 'nv' && !/^NV/i.test(String(d.documento || '')))
  if (seriesMal.length) return `No se puede refacturar ${seriesMal.map(d => d.documento).join(', ')}: solo entran notas de venta NV01.`
  const u = k => [...new Set(docs.map(d => String(d[k] ?? '')))]
  if (u('contact_id').length > 1) return 'Todos los documentos deben ser del MISMO cliente.'
  if (u('moneda').length > 1)     return 'Todos los documentos deben estar en la MISMA moneda.'
  if (u('empresa_id').length > 1) return 'Todos los documentos deben ser de la MISMA empresa.'
  return null
}

/** Manda la selección a Ventas y abre el modal de factura allá. */
export function irARefacturar(docs) {
  const err = _validarSeleccion(docs)
  if (err) { showToast('⛔ ' + err, 'warning', 8000); return }
  const d0 = docs[0]
  const payload = {
    docs: docs.map(d => ({
      tipo: d.tipo, cxc_id: d.cxc_id ?? null, letra_id: d.letra_id ?? null,
      documento: d.documento, saldo: n(d.saldo),
      fecha_emision: d.fecha_emision, venta_id: d.venta_id ?? null, moneda: d.moneda
    })),
    meta: { contact_id: d0.contact_id, moneda: d0.moneda, empresa_id: d0.empresa_id, packing_ref: 'PK90' }
  }
  try { sessionStorage.setItem(LS, JSON.stringify(payload)) }
  catch (_) { showToast('No se pudo preparar la refacturación en este navegador', 'danger'); return }
  window.location.href = 'ventas.html#refacturar'
}

/** Refacturar UN documento desde el menú ⋮ de una fila. */
window.refacturarDocumento = async function (tipo, id) {
  try {
    const lista = await cargarRefacturables(true)
    const d = lista.find(r => tipo === 'letra' ? Number(r.letra_id) === Number(id) : (r.tipo === 'nv' && Number(r.cxc_id) === Number(id)))
    if (!d) { showToast('Ese documento ya no se puede refacturar (sin saldo, anulado o no es NV01)', 'warning', 8000); return }
    if (!confirm(`Refacturar ${d.documento} (${d.moneda} ${formatNumber(d.saldo)}) de ${d.cliente}?\n\nSe abrirá la factura nueva precargada. Al guardarla, ese documento queda saldado por canje.`)) return
    irARefacturar([d])
  } catch (e) { showToast('Error: ' + e.message, 'danger', 9000) }
}

// ── Modal de selección (refacturar masivo) ──────────────────────────────────
function _inyectarModal() {
  if (document.getElementById('modal-refacturar')) return
  const div = document.createElement('div')
  div.id = 'modal-refacturar'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(96vw, 1100px); max-width:min(96vw, 1100px);">
      <div class="modal-header">
        <h3>🔄 Refacturar notas de venta y letras</h3>
        <button class="modal-close" onclick="closeModal('modal-refacturar')">&times;</button>
      </div>
      <div class="modal-body" style="padding:14px 20px;">
        <p style="margin:0 0 10px; color:var(--text-secondary); font-size:0.86rem; line-height:1.5;">
          Marca las NV01 y/o letras que una factura nueva va a cancelar — se pueden combinar.
          Al marcar la primera, el resto se acota a su <strong>cliente, moneda y empresa</strong>.
          Al guardar la factura esos documentos se saldan por canje y queda el rastro.
          <strong>No mueve stock</strong>: la guía se emite después, como siempre.
        </p>

        <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:flex-end; margin-bottom:10px;">
          <div class="form-group" style="margin:0; min-width:300px; flex:1;">
            <label>Cliente</label>
            <select id="refCliente" onchange="window._refPintar()"><option value="">-- Todos los clientes --</option></select>
          </div>
          <div class="form-group" style="margin:0; min-width:130px;">
            <label>Moneda</label>
            <select id="refMoneda" onchange="window._refPintar()"><option value="">Todas</option><option value="PEN">PEN</option><option value="USD">USD</option></select>
          </div>
          <div class="form-group" style="margin:0; min-width:170px;">
            <label>Tipo</label>
            <select id="refTipo" onchange="window._refPintar()">
              <option value="">NV01 y letras</option>
              <option value="nv">Solo notas de venta</option>
              <option value="letra">Solo letras</option>
            </select>
          </div>
        </div>

        <div id="refLista" style="max-height:44vh; overflow:auto; border:1px solid var(--border-color); border-radius:var(--radius-md);"></div>

        <!-- Resumen del combinado: es lo que la factura nueva tendrá que cubrir -->
        <div id="refResumen" style="margin-top:12px; padding:11px 14px; border-radius:var(--radius-md);
             background:rgba(168,85,247,.12); border-left:3px solid #a855f7; font-size:0.87rem; line-height:1.6;">
          <span style="color:var(--text-secondary);">Marca documentos para ver el monto combinado a cubrir.</span>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-refacturar')">Cancelar</button>
        <button class="btn btn-primary" id="refBtnIr" onclick="window._refIr()" disabled>Continuar a la factura →</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

const _sel = () => [...document.querySelectorAll('#refLista .ref-chk:checked')].map(c => JSON.parse(c.dataset.doc))

/** Clave de compatibilidad: todo lo marcado debe compartirla. */
const _clave = d => `${d.contact_id}|${d.moneda}|${d.empresa_id}`

function _filaHTML(d) {
  const esLetra = d.tipo === 'letra'
  return `<tr data-clave="${_esc(_clave(d))}">
    <td style="text-align:center; padding:5px 6px;">
      <input type="checkbox" class="ref-chk" onchange="window._refTotal()"
             data-clave="${_esc(_clave(d))}" data-doc='${_esc(JSON.stringify(d))}' style="width:auto; margin:0;"></td>
    <td style="padding:5px 6px;"><strong>${_esc(d.documento)}</strong></td>
    <td style="padding:5px 6px;">${esLetra ? '<span class="badge badge-info">Letra</span>' : '<span class="badge badge-secondary">Nota de venta</span>'}</td>
    <td style="padding:5px 6px; max-width:230px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${_esc(d.cliente)}">${_esc(d.cliente)}</td>
    <td style="padding:5px 6px;">${fechaDMY(d.fecha_emision, '—')}</td>
    <td style="padding:5px 6px;">${fechaDMY(d.fecha_vencimiento, '—')}</td>
    <td style="padding:5px 6px;">${_esc(d.moneda)}</td>
    <td style="padding:5px 6px; text-align:right; font-weight:600;">${formatNumber(d.saldo)}</td>
  </tr>`
}

window._refPintar = function () {
  const cont = document.getElementById('refLista')
  if (!cont) return
  const cli = document.getElementById('refCliente')?.value || ''
  const mon = document.getElementById('refMoneda')?.value || ''
  const tip = document.getElementById('refTipo')?.value || ''
  let lista = (_refacturables || [])
  if (cli) lista = lista.filter(d => String(d.contact_id) === cli)
  if (mon) lista = lista.filter(d => d.moneda === mon)
  if (tip) lista = lista.filter(d => d.tipo === tip)

  // Agrupado por cliente: con varios clientes a la vista, una lista plana no
  // deja ver qué se puede combinar con qué (2026-12-31).
  const porCliente = new Map()
  for (const d of lista) {
    const k = `${d.contact_id}|${d.cliente}`
    if (!porCliente.has(k)) porCliente.set(k, [])
    porCliente.get(k).push(d)
  }

  const cab = `<thead><tr style="position:sticky; top:0; background:var(--bg-secondary); z-index:1;">
      <th style="width:34px; padding:6px;"></th><th style="padding:6px; text-align:left;">Documento</th>
      <th style="padding:6px; text-align:left;">Tipo</th><th style="padding:6px; text-align:left;">Cliente</th>
      <th style="padding:6px; text-align:left;">Emisión</th><th style="padding:6px; text-align:left;">Vencimiento</th>
      <th style="padding:6px; text-align:left;">Mon.</th><th style="padding:6px; text-align:right;">Saldo</th>
    </tr></thead>`

  const cuerpo = [...porCliente.entries()]
    .sort((a, b) => String(a[0].split('|')[1]).localeCompare(String(b[0].split('|')[1]), 'es'))
    .map(([k, docs]) => {
      const nombre = k.split('|').slice(1).join('|')
      // Dentro del cliente, por moneda: solo se puede combinar misma moneda.
      const porMon = {}
      docs.forEach(d => { porMon[d.moneda] = (porMon[d.moneda] || 0) + n(d.saldo) })
      const resumen = Object.entries(porMon).map(([m, v]) => `${m} ${formatNumber(v)}`).join(' · ')
      const idGrupo = encodeURIComponent(k)
      const ordenados = docs.slice().sort((a, b) =>
        (a.tipo === b.tipo ? 0 : a.tipo === 'nv' ? -1 : 1) ||
        String(a.fecha_vencimiento || '').localeCompare(String(b.fecha_vencimiento || '')))
      return `<tr style="background:var(--bg-secondary);">
          <td style="text-align:center; padding:5px 6px;">
            <input type="checkbox" class="ref-grp" data-grp="${_esc(idGrupo)}"
                   onchange="window._refMarcarGrupo('${_esc(idGrupo)}', this.checked)" style="width:auto; margin:0;" title="Marcar todos los de este cliente"></td>
          <td colspan="6" style="padding:5px 6px; font-weight:600;">${_esc(nombre)}
            <small style="font-weight:400; color:var(--text-secondary);">· ${docs.length} doc(s)</small></td>
          <td style="padding:5px 6px; text-align:right; color:var(--text-secondary); white-space:nowrap;">${resumen}</td>
        </tr>` + ordenados.map(_filaHTML).join('')
    }).join('')

  cont.innerHTML = lista.length
    ? `<table style="width:100%; border-collapse:collapse; font-size:0.86rem;">${cab}<tbody>${cuerpo}</tbody></table>`
    : '<p style="text-align:center; color:var(--text-secondary); padding:20px;">No hay notas de venta ni letras con saldo para refacturar.</p>'
  window._refTotal()
}

/** Marca o desmarca de golpe los documentos de un cliente. */
window._refMarcarGrupo = function (idGrupo, on) {
  const filas = [...document.querySelectorAll('#refLista .ref-chk')]
  const clave = decodeURIComponent(idGrupo).split('|')[0]
  for (const c of filas) {
    const d = JSON.parse(c.dataset.doc)
    if (String(d.contact_id) !== clave) continue
    if (on && c.disabled) continue          // incompatible por moneda/empresa
    c.checked = on
  }
  window._refTotal()
}

window._refTotal = function () {
  const sel = _sel()
  const marcados = [...document.querySelectorAll('#refLista .ref-chk:checked')]
  const clave = marcados.length ? marcados[0].dataset.clave : null

  // Lo incompatible se deshabilita en vivo en vez de dejar que el usuario lo
  // marque y recién fallar al continuar (2026-12-31).
  for (const c of document.querySelectorAll('#refLista .ref-chk')) {
    const incompat = !!clave && c.dataset.clave !== clave
    c.disabled = incompat
    const tr = c.closest('tr')
    if (tr) { tr.style.opacity = incompat ? '.38' : ''; tr.title = incompat ? 'Otro cliente, moneda o empresa: no se puede combinar en la misma factura' : '' }
  }

  const box = document.getElementById('refResumen')
  const btn = document.getElementById('refBtnIr')
  if (btn) btn.disabled = sel.length === 0
  if (!box) return

  if (!sel.length) {
    box.innerHTML = '<span style="color:var(--text-secondary);">Marca documentos para ver el monto combinado a cubrir.</span>'
    return
  }
  const nvs    = sel.filter(d => d.tipo === 'nv')
  const letras = sel.filter(d => d.tipo === 'letra')
  const total  = sel.reduce((t, d) => t + n(d.saldo), 0)
  const mon    = sel[0].moneda
  const parte  = (arr, etq) => arr.length
    ? `${arr.length} ${etq}: <b>${mon} ${formatNumber(arr.reduce((t, d) => t + n(d.saldo), 0))}</b>` : ''
  const detalle = sel.slice().sort((a, b) => String(a.fecha_emision || '').localeCompare(String(b.fecha_emision || '')))
    .map(d => `${_esc(d.documento)} <span style="opacity:.75;">${formatNumber(d.saldo)}</span>`).join(' · ')

  box.innerHTML = `
    <div style="display:flex; justify-content:space-between; gap:14px; flex-wrap:wrap; align-items:baseline;">
      <div><b>${sel.length} documento(s)</b> de ${_esc(sel[0].cliente)}
        ${[parte(nvs, 'NV01'), parte(letras, 'letra(s)')].filter(Boolean).join(' &nbsp;+&nbsp; ')}</div>
      <div style="text-align:right;">
        <div style="font-size:0.74rem; color:var(--text-secondary); text-transform:uppercase; letter-spacing:.4px;">Monto combinado a cubrir</div>
        <div style="font-size:1.35rem; font-weight:700;">${mon} ${formatNumber(total)}</div>
      </div>
    </div>
    <div style="margin-top:5px; font-size:0.8rem; color:var(--text-secondary);">${detalle}</div>`
}

window._refIr = function () { irARefacturar(_sel()) }

/** Abre el modal de selección (botón "Refacturar masivo"). */
window.abrirRefacturarMasivo = async function () {
  _inyectarModal()
  const cont = document.getElementById('refLista')
  if (cont) cont.innerHTML = '<p style="text-align:center; padding:20px;">Cargando…</p>'
  window.openModal('modal-refacturar')
  try {
    const lista = await cargarRefacturables(true)
    const activas = empresasActivasCtx()
    const ids = (activas?.length ? activas : [empresaTrabajoCtx()]).filter(x => x != null).map(Number)
    _refacturables = ids.length ? lista.filter(d => ids.includes(Number(d.empresa_id))) : lista
    // Clientes con documentos refacturables
    const cli = [...new Map(_refacturables.map(d => [String(d.contact_id), d.cliente])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
    const sel = document.getElementById('refCliente')
    if (sel) sel.innerHTML = '<option value="">-- Todos los clientes --</option>' + cli.map(([id, nom]) => `<option value="${id}">${_esc(nom)}</option>`).join('')
    // Buscador vivo con la persona de contacto (2026-12-31): la oficina busca
    // "david", no la razón social.
    try {
      const { convertirEnBuscador, refrescarBuscador } = await import('../buscador-select.js?v=67')
      convertirEnBuscador('refCliente', { contactos: true, placeholder: 'Todos los clientes — escribe para filtrar...', sinResultados: 'Ningún cliente con documentos refacturables' })
      refrescarBuscador('refCliente')
    } catch (_) { /* sin buscador vivo el <select> sigue sirviendo */ }
    window._refPintar()
  } catch (e) {
    if (cont) cont.innerHTML = `<p style="text-align:center; color:var(--color-danger); padding:20px;">${_esc(e.message)}</p>`
  }
}


// ============================================================================
// DESHACER UNA REFACTURACIÓN (2027-01-01)
// ----------------------------------------------------------------------------
// Devuelve cada NV01/letra al estado exacto que tenía antes del canje, usando
// el rastro que guarda `refacturacion_origen` (saldo_previo, canjeado_previo,
// estado_previo) desde el SQL 214.
//
// REGLA DURA: no se deshace mientras la factura destino siga viva.
// Si se restauraran los orígenes con la FFFI todavía vigente, el cliente
// quedaría debiendo DOS VECES lo mismo: la deuda original restaurada y la
// factura nueva. Por eso el orden correcto es anular primero la factura y
// después deshacer. El sistema lo exige en vez de confiar en que se recuerde.
// ============================================================================

/** Qué impide deshacer, o null si se puede. */
async function _bloqueoParaDeshacer(refact) {
  if (!refact?.venta_id) return null          // sin factura enlazada: nada que estorbe

  // fromSinFiltro, NO supabase.from: el wrapper filtra por empresas activas y
  // una factura de OTRA empresa volvería vacía. El candado se abriría solo por
  // estar mirando BENJI en vez de JHIRO — justo lo contrario de lo que debe
  // hacer una verificación de integridad (2027-01-01).
  const { data: vs } = await fromSinFiltro('ventas')
    .select('id, numero, serie, correlativo, estado, comprobante_anulado').eq('id', refact.venta_id)
  const v = vs?.[0]
  if (!v) return null                         // la factura ya no existe: restaurar es lo correcto
  const doc = v.numero || `${v.serie}-${v.correlativo}`
  const anulada = v.estado === 'anulada' || v.comprobante_anulado
  if (!anulada) {
    return `La factura ${doc} sigue vigente. Anúlala primero y después deshaz la refacturación:\n\n` +
           `si se restauran las deudas de origen con ${doc} todavía viva, el cliente queda debiendo dos veces lo mismo.`
  }
  // Anulada pero con cobros: el dinero ya entró contra ella, hay que revertirlo antes.
  const { data: cxc } = await fromSinFiltro('cuentas_cobrar').select('id').eq('venta_id', v.id)
  const ids = (cxc || []).map(c => c.id)
  if (ids.length) {
    const { data: cob } = await fromSinFiltro('cobros').select('id, numero_recibo, monto').in('cxc_id', ids)
    if (cob?.length) {
      return `${doc} tiene ${cob.length} cobro(s) registrado(s) (${cob.map(c => c.numero_recibo || '#' + c.id).join(', ')}). ` +
             `Revierte esos cobros antes de deshacer la refacturación.`
    }
  }
  return null
}

/**
 * Deshace la refacturación: restaura los orígenes y borra el rastro.
 * No toca la factura — ya debe estar anulada para llegar hasta aquí.
 */
window.deshacerRefacturacion = async function (refactId) {
  try {
    const { data: rfs } = await fromSinFiltro('refacturaciones').select('*').eq('id', refactId)
    const refact = rfs?.[0]
    if (!refact) { showToast('Esa refacturación ya no existe', 'warning'); return }

    const bloqueo = await _bloqueoParaDeshacer(refact)
    if (bloqueo) { alert('⛔ No se puede deshacer todavía\n\n' + bloqueo); return }

    const { data: origenes } = await fromSinFiltro('refacturacion_origen').select('*').eq('refacturacion_id', refactId)
    if (!origenes?.length) { showToast('La refacturación no tiene documentos de origen registrados', 'warning'); return }

    const detalle = origenes.map(o => `• ${o.tipo === 'letra' ? 'Letra' : 'NV01'} #${o.letra_id || o.cxc_id}: vuelve a «${o.estado_previo || '—'}» con saldo ${formatNumber(o.saldo_previo)}`).join('\n')
    if (!confirm(`Deshacer la refacturación #${refactId}\n\n${detalle}\n\nSe borra el rastro del canje. ¿Continuar?`)) return

    const avisos = []
    for (const o of origenes) {
      try {
        if (o.tipo === 'letra') {
          const { data: existe } = await fromSinFiltro('letras_cambio').select('id').eq('id', o.letra_id)
          if (!existe?.length) { avisos.push(`letra #${o.letra_id}: ya no existe, no se restauró`); continue }
          const r = await update('letras_cambio', o.letra_id, {
            monto_pagado: n(o.canjeado_previo), estado: o.estado_previo || 'cartera'
          })
          if (r === null) avisos.push(`letra #${o.letra_id}: no se pudo restaurar`)
        } else {
          const r = await update('cuentas_cobrar', o.cxc_id, {
            monto_canjeado: n(o.canjeado_previo), estado: o.estado_previo || 'pendiente'
          })
          if (r === null) avisos.push(`CxC #${o.cxc_id}: no se pudo restaurar`)
        }
      } catch (e) { avisos.push(`#${o.letra_id || o.cxc_id}: ${e.message}`) }
    }

    // Desligar la factura y borrar el rastro. El ON DELETE CASCADE de
    // refacturacion_origen se lleva las filas hijas.
    if (refact.venta_id) { try { await update('ventas', refact.venta_id, { refacturacion_id: null }) } catch (e) { avisos.push('no se pudo desligar la factura: ' + e.message) } }
    const { error: eDel } = await fromSinFiltro('refacturaciones').delete().eq('id', refactId)
    if (eDel) { showToast('Los documentos se restauraron, pero el registro de la refacturación no se pudo borrar: ' + eDel.message, 'warning', 12000) }

    invalidarRefacturables()
    if (avisos.length) showToast('⚠️ ' + avisos.join(' · '), 'warning', 12000)
    showToast(`Refacturación #${refactId} deshecha ✅ — ${origenes.length} documento(s) restaurado(s)`, 'success', 8000)
    window.closeModal?.('modal-detalle-cp')
    try { await window.cargarLetras?.(); await window.cargarCuentasCobrar?.() } catch (_) {}
  } catch (e) {
    showToast('Error al deshacer: ' + e.message, 'danger', 10000)
  }
}

/** La refacturación que cerró este documento, o null. */
export async function refacturacionDe({ letraId = null, cxcId = null }) {
  const q = supabase.from('refacturacion_origen').select('refacturacion_id').limit(1)
  const { data } = letraId ? await q.eq('letra_id', letraId) : await q.eq('cxc_id', cxcId).eq('tipo', 'nv')
  return data?.[0]?.refacturacion_id || null
}
