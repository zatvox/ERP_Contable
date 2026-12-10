// ============================================================================
// shared/detalle-conectado.js — «Detalle conectado» (2026-11-23)
// ----------------------------------------------------------------------------
// Qué agrega a cualquier modal de detalle:
//   1) CIFRAS: total, cobrado/pagado, saldo, estado SUNAT… siempre arriba.
//   2) CADENA DOCUMENTAL clicable: Packing → Guía → Comprobante → CxC → Cobro → Banco (+ asientos),
//      cada nodo con estado y monto. Clic → CAJÓN lateral apilado (el modal de origen sigue visible).
//   3) SEMÁFORO de integridad: asiento cuadrado, guía emitida, SUNAT aceptado, cobrado, banco…
// Uso (una línea al abrir el modal):  montarConexiones('modal-editar-venta', 'venta', id)
// Tipos: venta · packing · guia_despacho · cxc · cobro · banco · asiento · compra · guia_ingreso · cxp · pago
// El cajón funciona en CUALQUIER página (vista rápida con datos propios); «Abrir ficha completa»
// usa el modal real si está en la página, o navega a su módulo con ?ver=tipo:id.
// ============================================================================
import { supabase } from '../supabase-client.js?v=23'
import { formatNumber, fechaDMY } from '../helpers.js?v=23'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const _n = v => parseFloat(v || 0) || 0
const _fm = (m, mon) => `${(mon || 'PEN') === 'USD' ? 'USD' : 'PEN'} ${formatNumber(_n(m))}`
const _pad = (n, l = 8) => String(n ?? '').padStart(l, '0')
const _ids = a => [...new Set((a || []).filter(x => x != null))]
const _TIPO_CP = { '01': 'Factura', '03': 'Boleta', '07': 'Nota de crédito', '08': 'Nota de débito', '12': 'Ticket', '91': 'Comprobante exterior' }
const _nomCP = t => _TIPO_CP[String(t || '').padStart(2, '0')] || 'Comprobante'

// ── Catálogo de tipos ───────────────────────────────────────────────────────
const TIPOS = {
  packing:       { ico: '📦', nom: 'Packing',            pagina: 'ventas.html',    fn: 'abrirModalPacking',             abrir: id => window.abrirModalPacking(id) },
  guia_despacho: { ico: '🚚', nom: 'Guía de despacho',   pagina: 'ventas.html',    fn: 'verDetalleGuiaDespachoVenta',   abrir: id => window.verDetalleGuiaDespachoVenta(id) },
  venta:         { ico: '🧾', nom: 'Comprobante',        pagina: 'ventas.html',    fn: 'editarVenta',                   abrir: id => window.editarVenta(id) },
  cxc:           { ico: '📥', nom: 'Cuenta por cobrar',  pagina: 'cobranzas.html' },
  cobro:         { ico: '💵', nom: 'Cobro',              pagina: 'cobranzas.html', fn: 'verDetalleCP',                  abrir: id => window.verDetalleCP('cobro', id) },
  banco:         { ico: '🏦', nom: 'Mov. bancario',      pagina: 'bancos.html' },
  asiento:       { ico: '📒', nom: 'Asiento contable',   pagina: 'contabilidad.html' },
  compra:        { ico: '🛒', nom: 'Compra',             pagina: 'compras.html',   fn: 'editarCompra',                  abrir: id => window.editarCompra(id) },
  guia_ingreso:  { ico: '📥', nom: 'Guía de ingreso',    pagina: 'compras.html',   fn: 'verDetalleGuiaIngreso',         abrir: id => window.verDetalleGuiaIngreso(id) },
  cxp:           { ico: '📤', nom: 'Cuenta por pagar',   pagina: 'cobranzas.html' },
  pago:          { ico: '💸', nom: 'Pago a proveedor',   pagina: 'cobranzas.html', fn: 'verDetalleCP',                  abrir: id => window.verDetalleCP('pago', id) }
}
const _puedeAbrirReal = t => !!TIPOS[t]?.fn && typeof window[TIPOS[t].fn] === 'function'
const _tienePagina = t => !!(TIPOS[t]?.fn && TIPOS[t]?.pagina)

function _css() {
  if (document.getElementById('dc-css')) return
  const l = document.createElement('link')
  l.id = 'dc-css'; l.rel = 'stylesheet'
  l.href = new URL('../../css/detalle-conectado.css?v=23', import.meta.url).href
  document.head.appendChild(l)
}

// ── Tono por estado ─────────────────────────────────────────────────────────
const _tono = est => {
  const e = String(est || '').toLowerCase()
  if (/anulad|rechaz|error|descuadrad/.test(e)) return 'bad'
  if (/pagad|cobrad|aceptad|procesad|completo|entregad|emitid|cerrad|vigente|aplicad|cuadrad|registrad|confirmad/.test(e)) return 'ok'
  if (/pendiente|parcial|borrador|enviad|por /.test(e)) return 'warn'
  return 'mute'
}

// ── Lectura de datos (cada loader devuelve {cifras, etapas, contable, checks}) ─
async function _contactos(ids) {
  ids = _ids(ids); if (!ids.length) return {}
  const { data } = await supabase.from('contacts').select('id, razon_social, nombre, numero_documento').in('id', ids)
  return Object.fromEntries((data || []).map(c => [c.id, c.razon_social || c.nombre || '']))
}
const _porId = a => Object.fromEntries((a || []).map(x => [x.id, x]))
const _saldoCxC = c => _n(c.monto_total) + _n(c.monto_notas_debito) - _n(c.monto_notas_credito) - _n(c.monto_cobrado) - _n(c.monto_retenido) - _n(c.monto_canjeado) - _n(c.monto_anticipo_aplicado)
const _saldoCxP = c => _n(c.monto_total) + _n(c.monto_notas_debito) - _n(c.monto_notas_credito) - _n(c.monto_pagado) - _n(c.monto_canjeado) - _n(c.monto_anticipo_aplicado)
const _numVenta = v => `${v.serie || ''}-${_pad(v.correlativo)}`
const _legible = t => { t = String(t || '').replace(/_/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : '' }
const _nodo = (k, id, rot, est, monto, sub) => ({ k, id, rot, est: _legible(est), monto: monto || '', sub: sub || '', tono: _tono(est) })

async function _asientosDe(ids) {
  ids = _ids(ids); if (!ids.length) return []
  const { data } = await supabase.from('journal_entries').select('id, numero_asiento, total_debe, total_haber, descripcion').in('id', ids)
  return data || []
}
const _nodoAsiento = a => _nodo('asiento', a.id, a.numero_asiento || `AS-${_pad(a.id, 6)}`, Math.abs(_n(a.total_debe) - _n(a.total_haber)) < 0.01 ? 'Cuadrado' : 'Descuadrado', _fm(a.total_debe, 'PEN'))

async function _cadenaVenta(v) {
  const [pk, gd, cx, nt] = await Promise.all([
    supabase.from('packing').select('id, numero, estado, total, moneda').or(`venta_id.eq.${v.id}${v.packing_id ? `,id.eq.${v.packing_id}` : ''}`),
    supabase.from('guias_despacho_venta').select('id, numero_guia, estado, fecha_guia').eq('venta_id', v.id),
    supabase.from('cuentas_cobrar').select('*').eq('venta_id', v.id),
    supabase.from('ventas').select('id, tipo_comprobante, serie, correlativo, total, moneda, estado, comprobante_anulado').eq('venta_referencia_id', v.id)
  ])
  const packs = pk.data || [], guias = gd.data || [], cxcs = cx.data || [], notas = nt.data || []
  const cobros = cxcs.length ? ((await supabase.from('cobros').select('*').in('cxc_id', cxcs.map(c => c.id))).data || []) : []
  const movs = cobros.length ? ((await supabase.from('movimientos_banco').select('id, banco_id, fecha, tipo, monto, cobro_id, asiento_id').in('cobro_id', cobros.map(c => c.id))).data || []) : []
  const asientos = await _asientosDe([v.asiento_id, ...cobros.map(c => c.asiento_id), ...cxcs.map(c => c.asiento_id)])
  const cxc = cxcs[0]
  const mon = v.moneda || 'PEN'
  const total = _n(v.total), cobrado = cxc ? _n(cxc.monto_cobrado) + _n(cxc.monto_retenido) : 0
  const saldo = cxc ? Math.max(0, _saldoCxC(cxc)) : total
  const vigGuias = guias.filter(g => !/anulad/i.test(g.estado || ''))
  const etapas = [
    { nom: 'Packing', k: 'packing', items: packs.map(p => _nodo('packing', p.id, p.numero || `PK #${p.id}`, p.estado, _fm(p.total, p.moneda))), vacio: v.tipo_venta === 'anticipo' ? null : 'Sin packing' },
    { nom: 'Guía despacho', k: 'guia_despacho', items: guias.map(g => _nodo('guia_despacho', g.id, g.numero_guia || `Guía #${g.id}`, g.estado, '', fechaDMY(g.fecha_guia))), vacio: 'Sin guía' },
    { nom: 'Comprobante', k: 'venta', items: [_nodo('venta', v.id, `${_nomCP(v.tipo_comprobante)} ${_numVenta(v)}`, v.comprobante_anulado ? 'Anulado' : (v.cpe_estado || v.estado), _fm(total, mon))].concat(notas.map(n => _nodo('venta', n.id, `${_nomCP(n.tipo_comprobante)} ${_numVenta(n)}`, n.comprobante_anulado ? 'Anulado' : n.estado, _fm(n.total, n.moneda)))) },
    { nom: 'Por cobrar', k: 'cxc', items: cxcs.map(c => _nodo('cxc', c.id, `CxC #${c.id}`, c.estado, _fm(saldo, c.moneda), 'saldo')), vacio: 'Sin CxC' },
    { nom: 'Cobros', k: 'cobro', items: cobros.map(c => _nodo('cobro', c.id, c.numero_recibo ? `Recibo ${c.numero_recibo}` : `Cobro #${c.id}`, 'Aplicado', _fm(c.monto, c.moneda), fechaDMY(c.fecha))), vacio: 'Sin cobros' },
    { nom: 'Banco', k: 'banco', items: movs.map(m => _nodo('banco', m.id, `Mov. ${_pad(m.id, 6)}`, 'Registrado', _fm(m.monto, 'PEN'), fechaDMY(m.fecha))), vacio: cobros.length ? 'Sin mov. bancario' : null }
  ]
  const cuadra = asientos.every(a => Math.abs(_n(a.total_debe) - _n(a.total_haber)) < 0.01)
  const conBanco = cobros.filter(c => c.banco_id).length
  const checks = [
    { ok: !!v.asiento_id, t: v.asiento_id ? 'Asiento generado' : 'Sin asiento contable' },
    ...(asientos.length ? [{ ok: cuadra, t: cuadra ? 'Asientos cuadrados' : 'Asiento descuadrado' }] : []),
    ...(['01', '03'].includes(String(v.tipo_comprobante).padStart(2, '0')) ? [{ ok: v.cpe_estado === 'aceptado', t: v.cpe_estado === 'aceptado' ? 'SUNAT aceptó' : `SUNAT: ${_legible(v.cpe_estado) || 'sin enviar'}` }] : []),
    ...(v.tipo_venta === 'anticipo' ? [] : [{ ok: vigGuias.length > 0 || v.estado_despacho === 'despachado', t: vigGuias.length ? 'Despachado con guía' : 'Sin guía de despacho' }]),
    ...(cxc ? [{ ok: saldo <= 0.01, t: saldo <= 0.01 ? 'Cobrado al 100 %' : `Saldo por cobrar ${_fm(saldo, mon)}` }] : [{ ok: false, t: 'Sin cuenta por cobrar' }]),
    ...(conBanco ? [{ ok: movs.length >= conBanco, t: movs.length >= conBanco ? 'Cobros en banco' : 'Cobro sin mov. bancario' }] : [])
  ]
  const cifras = [
    { k: 'Total', v: _fm(total, mon), big: true },
    { k: 'Cobrado', v: _fm(cobrado, mon) },
    { k: 'Saldo', v: _fm(saldo, mon), tono: saldo <= 0.01 ? 'ok' : 'warn' },
    { k: 'SUNAT', v: _legible(v.cpe_estado) || '—', tono: _tono(v.cpe_estado) },
    { k: 'Despacho', v: _legible(v.estado_despacho) || (vigGuias.length ? 'Con guía' : 'Pendiente'), tono: _tono(v.estado_despacho) }
  ]
  return { cifras, etapas, contable: asientos.map(_nodoAsiento), checks }
}

async function _cadenaCompra(c) {
  const [gi, cp] = await Promise.all([
    supabase.from('guias_ingreso_compra').select('id, numero_guia, estado, fecha_guia').eq('compra_id', c.id),
    supabase.from('cuentas_pagar').select('*').eq('compra_id', c.id)
  ])
  const guias = gi.data || [], cxps = cp.data || []
  const pagos = cxps.length ? ((await supabase.from('pagos_proveedores').select('*').in('cxp_id', cxps.map(x => x.id))).data || []) : []
  const movs = pagos.length ? ((await supabase.from('movimientos_banco').select('id, banco_id, fecha, tipo, monto, pago_proveedor_id').in('pago_proveedor_id', pagos.map(p => p.id))).data || []) : []
  const asientos = await _asientosDe([c.asiento_id, ...cxps.map(x => x.asiento_id), ...pagos.map(p => p.asiento_id)])
  const cxp = cxps[0], mon = c.currency || c.moneda || 'PEN'   // compras usa «currency»
  const total = _n(c.total), pagado = cxp ? _n(cxp.monto_pagado) : 0
  const saldo = cxp ? Math.max(0, _saldoCxP(cxp)) : total
  const vig = guias.filter(g => !/anulad/i.test(g.estado || ''))
  const etapas = [
    { nom: 'Compra', k: 'compra', items: [_nodo('compra', c.id, `${_nomCP(c.tipo_comprobante)} ${c.serie || ''}-${c.numero || ''}`, c.estado || 'Registrada', _fm(total, mon))] },
    { nom: 'Guía ingreso', k: 'guia_ingreso', items: guias.map(g => _nodo('guia_ingreso', g.id, g.numero_guia || `Guía #${g.id}`, g.estado, '', fechaDMY(g.fecha_guia))), vacio: 'Sin guía' },
    { nom: 'Por pagar', k: 'cxp', items: cxps.map(x => _nodo('cxp', x.id, `CxP #${x.id}`, x.estado, _fm(saldo, x.moneda), 'saldo')), vacio: 'Sin CxP' },
    { nom: 'Pagos', k: 'pago', items: pagos.map(p => _nodo('pago', p.id, `Pago #${p.id}`, 'Aplicado', _fm(p.monto, p.moneda), fechaDMY(p.fecha))), vacio: 'Sin pagos' },
    { nom: 'Banco', k: 'banco', items: movs.map(m => _nodo('banco', m.id, `Mov. ${_pad(m.id, 6)}`, 'Registrado', _fm(m.monto, 'PEN'), fechaDMY(m.fecha))), vacio: pagos.some(p => p.banco_id) ? 'Sin mov. bancario' : null }
  ]
  const cuadra = asientos.every(a => Math.abs(_n(a.total_debe) - _n(a.total_haber)) < 0.01)
  const conBanco = pagos.filter(p => p.banco_id).length
  const checks = [
    { ok: asientos.length > 0, t: asientos.length ? 'Asiento generado' : 'Sin asiento contable' },
    ...(asientos.length ? [{ ok: cuadra, t: cuadra ? 'Asientos cuadrados' : 'Asiento descuadrado' }] : []),
    { ok: vig.length > 0, t: vig.length ? 'Mercadería recibida (guía)' : 'Sin guía de ingreso' },
    ...(cxp ? [{ ok: saldo <= 0.01, t: saldo <= 0.01 ? 'Pagado al 100 %' : `Saldo por pagar ${_fm(saldo, mon)}` }] : [{ ok: false, t: 'Sin cuenta por pagar' }]),
    ...(conBanco ? [{ ok: movs.length >= conBanco, t: movs.length >= conBanco ? 'Pagos en banco' : 'Pago sin mov. bancario' }] : [])
  ]
  const cifras = [
    { k: 'Total', v: _fm(total, mon), big: true },
    { k: 'Pagado', v: _fm(pagado, mon) },
    { k: 'Saldo', v: _fm(saldo, mon), tono: saldo <= 0.01 ? 'ok' : 'warn' },
    { k: 'Guía', v: vig.length ? `${vig.length} vigente(s)` : 'Pendiente', tono: vig.length ? 'ok' : 'warn' }
  ]
  return { cifras, etapas, contable: asientos.map(_nodoAsiento), checks }
}

/** Resuelve cualquier tipo a su cadena (sube hasta la venta o la compra raíz). */
async function _cadenaDe(tipo, id) {
  const uno = async (t, cols, idv = id) => (await supabase.from(t).select(cols).eq('id', idv).maybeSingle()).data
  let raiz = null
  if (tipo === 'venta') raiz = ['venta', id]
  else if (tipo === 'packing') { const d = await uno('packing', 'venta_id'); if (d?.venta_id) raiz = ['venta', d.venta_id] }
  else if (tipo === 'guia_despacho') { const d = await uno('guias_despacho_venta', 'venta_id'); if (d?.venta_id) raiz = ['venta', d.venta_id] }
  else if (tipo === 'cxc') { const d = await uno('cuentas_cobrar', 'venta_id'); if (d?.venta_id) raiz = ['venta', d.venta_id] }
  else if (tipo === 'cobro') { const c = await uno('cobros', 'cxc_id'); if (c?.cxc_id) { const d = await uno('cuentas_cobrar', 'venta_id', c.cxc_id); if (d?.venta_id) raiz = ['venta', d.venta_id] } }
  else if (tipo === 'banco') { const m = await uno('movimientos_banco', 'cobro_id, pago_proveedor_id'); if (m?.cobro_id) return _cadenaDe('cobro', m.cobro_id); if (m?.pago_proveedor_id) return _cadenaDe('pago', m.pago_proveedor_id) }
  else if (tipo === 'compra') raiz = ['compra', id]
  else if (tipo === 'guia_ingreso') { const d = await uno('guias_ingreso_compra', 'compra_id'); if (d?.compra_id) raiz = ['compra', d.compra_id] }
  else if (tipo === 'cxp') { const d = await uno('cuentas_pagar', 'compra_id'); if (d?.compra_id) raiz = ['compra', d.compra_id] }
  else if (tipo === 'pago') { const p = await uno('pagos_proveedores', 'cxp_id'); if (p?.cxp_id) return _cadenaDe('cxp', p.cxp_id) }
  else if (tipo === 'asiento') {
    const [v, c, cp, pg, mb] = await Promise.all(['ventas', 'compras', 'cobros', 'pagos_proveedores', 'movimientos_banco'].map(t => supabase.from(t).select('id').eq('asiento_id', id).limit(1)))
    if (v.data?.[0]) raiz = ['venta', v.data[0].id]
    else if (c.data?.[0]) raiz = ['compra', c.data[0].id]
    else if (cp.data?.[0]) return _cadenaDe('cobro', cp.data[0].id)
    else if (pg.data?.[0]) return _cadenaDe('pago', pg.data[0].id)
    else if (mb.data?.[0]) return _cadenaDe('banco', mb.data[0].id)
  }
  if (!raiz) return null
  if (raiz[0] === 'venta') { const v = await uno('ventas', '*', raiz[1]); return v ? _cadenaVenta(v) : null }
  const c = await uno('compras', '*', raiz[1])
  return c ? _cadenaCompra(c) : null
}

// ── Pintado ─────────────────────────────────────────────────────────────────
function _htmlNodo(n, actual) {
  const es = actual && actual.k === n.k && String(actual.id) === String(n.id)
  return `<button type="button" class="dc-nodo dc-${n.tono}${es ? ' dc-actual' : ''}" data-dc-k="${n.k}" data-dc-id="${n.id}" title="${es ? 'Estás aquí' : 'Ver ' + _esc(TIPOS[n.k]?.nom || '')}">
      <span class="dc-n-rot">${TIPOS[n.k]?.ico || ''} ${_esc(n.rot)}</span>
      <span class="dc-n-met">${n.est ? `<i class="dc-pto"></i>${_esc(n.est)}` : ''}${n.monto ? `<b>${_esc(n.monto)}</b>` : ''}${n.sub ? `<em>${_esc(n.sub)}</em>` : ''}</span>
    </button>`
}

const MAX_VISIBLE = 2
function _alternarMas(btn) {
  const r = btn.previousElementSibling; if (!r) return
  r.hidden = !r.hidden
  btn.textContent = r.hidden ? `+${r.children.length} más` : 'Ver menos'
}
const _esActual = (n, a) => !!a && a.k === n.k && String(a.id) === String(n.id)
/** 2 nodos visibles (el «actual» siempre primero) y el resto plegado en «+N más». */
function _htmlItems(items, actual) {
  const l = [...items].sort((x, y) => _esActual(y, actual) - _esActual(x, actual))
  const vis = l.slice(0, MAX_VISIBLE).map(n => _htmlNodo(n, actual)).join('')
  if (l.length <= MAX_VISIBLE) return vis
  return vis + `<div class="dc-resto" hidden>${l.slice(MAX_VISIBLE).map(n => _htmlNodo(n, actual)).join('')}</div><button type="button" class="dc-mas" data-dc-mas>+${l.length - MAX_VISIBLE} más</button>`
}
function _htmlBloque(d, actual) {
  const etapas = d.etapas.filter(e => e.items.length || e.vacio)
  return `
    <div class="dc-cifras">${d.cifras.map(c => `<div class="dc-cifra${c.big ? ' dc-big' : ''}${c.tono ? ' dc-t-' + c.tono : ''}"><span>${_esc(c.k)}</span><b>${_esc(c.v)}</b></div>`).join('')}</div>
    <div class="dc-cadena" role="list">${etapas.map((e, i) => `
      ${i ? '<span class="dc-flecha" aria-hidden="true">›</span>' : ''}
      <div class="dc-etapa" role="listitem"><div class="dc-e-nom">${_esc(e.nom)}</div>
        ${e.items.length ? _htmlItems(e.items, actual) : `<div class="dc-vacio">${_esc(e.vacio)}</div>`}
      </div>`).join('')}
    </div>
    ${d.contable.length ? `<div class="dc-contable"><span class="dc-e-nom">Contable</span>${d.contable.map(n => _htmlNodo(n, actual)).join('')}</div>` : ''}
    <div class="dc-semaforo">${d.checks.map(c => `<span class="dc-chk ${c.ok ? 'ok' : 'warn'}">${c.ok ? '✓' : '⚠'} ${_esc(c.t)}</span>`).join('')}</div>`
}

/** Monta el bloque al inicio del cuerpo de un modal (o dentro de un elemento host). */
export async function montarConexiones(destino, tipo, id, opc = {}) {
  _css()
  try {
    let host = typeof destino === 'string' ? document.getElementById(destino) : destino
    if (!host) return
    if (host.classList.contains('modal')) {
      const cont = host.querySelector('.modal-content') || host
      let h = cont.querySelector(':scope > .dc-host')
      if (!h) {
        h = document.createElement('div'); h.className = 'dc-host'
        const cab = cont.querySelector(':scope > .modal-header')
        cab ? cab.after(h) : cont.prepend(h)
      }
      host = h
    }
    host.dataset.dcTipo = tipo; host.dataset.dcId = String(id)
    host.innerHTML = '<div class="dc-cargando">Cargando conexiones…</div>'
    const d = await _cadenaDe(tipo, id)
    if (host.dataset.dcId !== String(id)) return          // se abrió otro documento mientras cargaba
    if (!d) { host.innerHTML = ''; host.style.display = 'none'; return }
    host.style.display = ''
    host.innerHTML = _htmlBloque(d, { k: tipo, id })
    host.onclick = ev => {
      const mas = ev.target.closest('[data-dc-mas]'); if (mas) return _alternarMas(mas)
      const b = ev.target.closest('.dc-nodo'); if (!b) return
      if (b.classList.contains('dc-actual') && !opc.permitirActual) return
      const tit = document.querySelector('.modal.show .modal-title')?.textContent?.trim()
      abrirCajon(b.dataset.dcK, b.dataset.dcId, { origen: { tipo, id, titulo: tit || TIPOS[tipo].nom } })
    }
  } catch (e) { console.warn('montarConexiones:', e) }
}

// ── Fichas de vista rápida (cajón) ──────────────────────────────────────────
const _fila = (k, v) => `<tr><td>${_esc(k)}</td><td>${v}</td></tr>`
async function _ficha(tipo, id) {
  const get = async (t, cols = '*') => (await supabase.from(t).select(cols).eq('id', id).maybeSingle()).data
  let titulo = `${TIPOS[tipo].nom} #${id}`, sub = '', filas = [], tabla = ''
  if (tipo === 'venta') {
    const v = await get('ventas'); if (!v) return null
    const cli = (await _contactos([v.contact_id]))[v.contact_id]
    titulo = `${_nomCP(v.tipo_comprobante)} ${_numVenta(v)}`; sub = cli || ''
    filas = [['Emisión', fechaDMY(v.fecha_emision)], ['Vencimiento', fechaDMY(v.fecha_vencimiento)], ['Moneda / T.C.', `${v.moneda || 'PEN'} · ${v.tipo_cambio ?? '—'}`], ['Base', _fm(v.base_imponible, v.moneda)], ['IGV', _fm(v.igv, v.moneda)], ['Total', `<b>${_fm(v.total, v.moneda)}</b>`], ['SUNAT', _esc(v.cpe_estado || '—')], ['Despacho', _esc(v.estado_despacho || '—')], ['Pago', _esc(v.estado_pago || '—')]]
    const det = (await supabase.from('detalle_ventas').select('descripcion, cantidad, precio_unitario, total_linea').eq('venta_id', id)).data || []
    if (det.length) tabla = `<table class="dc-tabla"><thead><tr><th>Producto</th><th>Cant.</th><th>P.U.</th><th>Total</th></tr></thead><tbody>${det.map(l => `<tr><td>${_esc(l.descripcion || '')}</td><td>${formatNumber(_n(l.cantidad), 2)}</td><td>${formatNumber(_n(l.precio_unitario), 4)}</td><td>${formatNumber(_n(l.total_linea))}</td></tr>`).join('')}</tbody></table>`
  } else if (tipo === 'packing') {
    const p = await get('packing'); if (!p) return null
    const cli = (await _contactos([p.contact_id]))[p.contact_id]
    titulo = p.numero || `PK #${id}`; sub = cli || ''
    filas = [['Emisión', fechaDMY(p.fecha_emision)], ['Validez', fechaDMY(p.fecha_validez)], ['Moneda', p.moneda || 'PEN'], ['Subtotal', _fm(p.subtotal, p.moneda)], ['IGV', _fm(p.igv, p.moneda)], ['Total', `<b>${_fm(p.total, p.moneda)}</b>`], ['Estado', _esc(p.estado || '—')], ['O/C del cliente', _esc(p.orden_compra_cliente || '—')]]
  } else if (tipo === 'guia_despacho') {
    const g = await get('guias_despacho_venta'); if (!g) return null
    titulo = `Guía ${g.numero_guia || '#' + id}`
    filas = [['Fecha', fechaDMY(g.fecha_guia)], ['Estado', _esc(g.estado || '—')], ['Llegada', _esc([g.punto_llegada_direccion, g.punto_llegada_distrito].filter(Boolean).join(' · ') || '—')], ['Observaciones', _esc(g.observaciones || '—')]]
  } else if (tipo === 'cxc' || tipo === 'cxp') {
    const c = await get(tipo === 'cxc' ? 'cuentas_cobrar' : 'cuentas_pagar'); if (!c) return null
    const nom = (await _contactos([c.contact_id]))[c.contact_id]
    const saldo = tipo === 'cxc' ? _saldoCxC(c) : _saldoCxP(c)
    titulo = `${tipo === 'cxc' ? 'CxC' : 'CxP'} #${id}`; sub = nom || ''
    filas = [['Comprobante', _esc(`${c.serie || ''}-${c.numero_comprobante || ''}`)], ['Emisión', fechaDMY(c.fecha_emision)], ['Vence', fechaDMY(c.fecha_vencimiento)], ['Total', _fm(c.monto_total, c.moneda)], [tipo === 'cxc' ? 'Cobrado' : 'Pagado', _fm(tipo === 'cxc' ? c.monto_cobrado : c.monto_pagado, c.moneda)], ...(tipo === 'cxc' ? [['Retenido', _fm(c.monto_retenido, c.moneda)]] : []), ['Saldo', `<b>${_fm(Math.max(0, saldo), c.moneda)}</b>`], ['Estado', _esc(c.estado || '—')]]
  } else if (tipo === 'cobro' || tipo === 'pago') {
    const c = await get(tipo === 'cobro' ? 'cobros' : 'pagos_proveedores'); if (!c) return null
    const nom = (await _contactos([c.contact_id]))[c.contact_id]
    titulo = tipo === 'cobro' ? (c.numero_recibo ? `Recibo ${c.numero_recibo}` : `Cobro #${id}`) : `Pago #${id}`; sub = nom || ''
    filas = [['Fecha', fechaDMY(c.fecha)], ['Monto', `<b>${_fm(c.monto, c.moneda)}</b>`], ...(tipo === 'cobro' && _n(c.monto_retencion) > 0 ? [['Retención IGV', _fm(c.monto_retencion, c.moneda)]] : []), ['T.C.', c.tipo_cambio ?? '—'], ['Medio', _esc(c.medio_pago || '—')], ['Operación', _esc(c.referencia || c.numero_operacion || '—')], ['Observaciones', _esc(c.observaciones || '—')]]
  } else if (tipo === 'banco') {
    const m = await get('movimientos_banco'); if (!m) return null
    const b = m.banco_id ? (await supabase.from('bancos').select('nombre, moneda, numero_cuenta').eq('id', m.banco_id).maybeSingle()).data : null
    titulo = `Movimiento ${_pad(m.id, 6)}`; sub = b ? `${b.nombre} · ${b.numero_cuenta || ''}` : ''
    filas = [['Fecha', fechaDMY(m.fecha)], ['Tipo', _esc(m.tipo || '—')], ['Monto', `<b>${_fm(m.monto, b?.moneda)}</b>`], ['Saldo posterior', m.saldo_posterior != null ? _fm(m.saldo_posterior, b?.moneda) : '—'], ['Concepto', _esc(m.concepto || '—')], ['Conciliado', m.reconciliado ? 'Sí' : 'No']]
  } else if (tipo === 'asiento') {
    const a = await get('journal_entries'); if (!a) return null
    const lin = (await supabase.from('journal_entry_lines').select('account_id, debe, haber, descripcion').eq('journal_entry_id', id)).data || []
    const cu = _porId((await supabase.from('plan_cuentas').select('id, codigo, nombre').in('id', _ids(lin.map(l => l.account_id)))).data)
    titulo = a.numero_asiento || `AS-${_pad(id, 6)}`; sub = a.descripcion || ''
    filas = [['Fecha', fechaDMY(a.fecha)], ['Periodo', _esc(a.periodo_contable || '—')], ['Total debe', _fm(a.total_debe, 'PEN')], ['Total haber', _fm(a.total_haber, 'PEN')]]
    tabla = `<table class="dc-tabla"><thead><tr><th>Cuenta</th><th>Debe</th><th>Haber</th></tr></thead><tbody>${lin.map(l => { const c = cu[l.account_id]; return `<tr><td>${_esc(c ? `${c.codigo} ${c.nombre}` : (l.descripcion || l.account_id))}</td><td>${_n(l.debe) ? formatNumber(l.debe) : ''}</td><td>${_n(l.haber) ? formatNumber(l.haber) : ''}</td></tr>` }).join('')}</tbody></table>`
  } else if (tipo === 'compra') {
    const c = await get('compras'); if (!c) return null
    titulo = `${_nomCP(c.tipo_comprobante)} ${c.serie || ''}-${c.numero || ''}`; sub = c.proveedor_nombre || ''
    filas = [['Emisión', fechaDMY(c.fecha_emision)], ['Recepción', fechaDMY(c.fecha_recepcion)], ['Moneda / T.C.', `${c.currency || c.moneda || 'PEN'} · ${c.tipo_cambio ?? '—'}`], ['Total', `<b>${_fm(c.total, c.currency || c.moneda)}</b>`], ['Referencia', _esc(c.referencia || '—')], ['Estado', _esc(c.estado || '—')]]
  } else if (tipo === 'guia_ingreso') {
    const g = await get('guias_ingreso_compra'); if (!g) return null
    titulo = `Guía ${g.numero_guia || '#' + id}`
    filas = [['Fecha', fechaDMY(g.fecha_guia)], ['Estado', _esc(g.estado || '—')], ['Observaciones', _esc(g.observaciones || '—')]]
  }
  return { titulo, sub, filas, tabla }
}

// ── Cajón lateral apilado ───────────────────────────────────────────────────
const _pila = []   // [{ tipo, id, titulo }]
function _migas() {
  return _pila.map((p, i) => i === _pila.length - 1
    ? `<span class="dc-miga-act">${TIPOS[p.tipo].ico} ${_esc(p.titulo)}</span>`
    : `<button type="button" class="dc-miga" data-dc-miga="${i}">${_esc(p.titulo)}</button><span class="dc-sep">›</span>`).join('')
}
function _cajon() {
  let el = document.getElementById('dc-cajon')
  if (el) return el
  el = document.createElement('div'); el.id = 'dc-cajon'; el.className = 'dc-cajon'
  el.innerHTML = '<div class="dc-vel"></div><aside class="dc-panel" role="dialog" aria-label="Documento vinculado"><header class="dc-cab"><nav class="dc-migas"></nav><button type="button" class="dc-x" aria-label="Cerrar">✕</button></header><div class="dc-cuerpo"></div></aside>'
  document.body.appendChild(el)
  el.querySelector('.dc-vel').onclick = () => cerrarCajon()
  el.querySelector('.dc-x').onclick = () => cerrarCajon()
  el.addEventListener('click', ev => {
    const mas = ev.target.closest('[data-dc-mas]'); if (mas) return _alternarMas(mas)
    const m = ev.target.closest('[data-dc-miga]'); if (m) { if (_pila[+m.dataset.dcMiga]?.origen) return cerrarCajon(); _pila.length = +m.dataset.dcMiga + 1; _pintarCajon(); return }
    const n = ev.target.closest('.dc-nodo'); if (n && !n.classList.contains('dc-actual')) return abrirCajon(n.dataset.dcK, n.dataset.dcId)
    const f = ev.target.closest('[data-dc-full]'); if (f) abrirFicha(f.dataset.dcFull, f.dataset.dcFid)
  })
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && _pila.length) { ev.stopPropagation(); (_pila.length > 1 && !(_pila.length === 2 && _pila[0].origen)) ? (_pila.pop(), _pintarCajon()) : cerrarCajon() } }, true)
  return el
}

export function abrirCajon(tipo, id, opc = {}) {
  if (!TIPOS[tipo]) return
  _css(); _cajon()
  if (!_pila.length && opc.origen) _pila.push({ ...opc.origen, origen: true })   // el modal de origen es la 1.ª miga
  const i = _pila.findIndex(p => p.tipo === tipo && String(p.id) === String(id))
  if (i >= 0) _pila.length = i + 1; else _pila.push({ tipo, id, titulo: TIPOS[tipo].nom })
  _pintarCajon()
}
export function cerrarCajon() { _pila.length = 0; document.getElementById('dc-cajon')?.classList.remove('abierto') }

async function _pintarCajon() {
  const el = _cajon(), top = _pila[_pila.length - 1]
  if (!top) return cerrarCajon()
  el.classList.add('abierto')
  el.querySelector('.dc-migas').innerHTML = _migas()
  const cuerpo = el.querySelector('.dc-cuerpo')
  cuerpo.innerHTML = '<div class="dc-cargando">Cargando…</div>'
  const token = `${top.tipo}:${top.id}:${_pila.length}`
  el.dataset.token = token
  try {
    const [f, d] = await Promise.all([_ficha(top.tipo, top.id), _cadenaDe(top.tipo, top.id)])
    if (el.dataset.token !== token) return
    if (!f) { cuerpo.innerHTML = '<p class="dc-vacio">No se encontró el documento (¿es de otra empresa?).</p>'; return }
    top.titulo = f.titulo
    el.querySelector('.dc-migas').innerHTML = _migas()
    const full = TIPOS[top.tipo].fn
    cuerpo.innerHTML = `
      <div class="dc-titulo"><h3>${_esc(f.titulo)}</h3>${f.sub ? `<p>${_esc(f.sub)}</p>` : ''}</div>
      ${d ? _htmlBloque(d, { k: top.tipo, id: top.id }) : ''}
      <table class="dc-ficha"><tbody>${f.filas.map(([k, v]) => _fila(k, v)).join('')}</tbody></table>
      ${f.tabla || ''}
      ${full ? `<div class="dc-pie"><button type="button" class="btn btn-secondary" data-dc-full="${top.tipo}" data-dc-fid="${top.id}">Abrir ficha completa ↗</button></div>` : ''}`
  } catch (e) { console.warn('cajón:', e); cuerpo.innerHTML = `<p class="dc-vacio">No se pudo cargar: ${_esc(e.message)}</p>` }
}

/** Ficha completa: modal real si está en esta página; si no, navega al módulo con ?ver=tipo:id. */
export function abrirFicha(tipo, id) {
  const t = TIPOS[tipo]; if (!t) return
  if (_puedeAbrirReal(tipo)) { cerrarCajon(); return t.abrir(id) }
  if (_tienePagina(tipo)) location.href = `${t.pagina}?ver=${tipo}:${id}`
}

// ── Enlace profundo ?ver=tipo:id (lo usa «Abrir ficha completa» entre módulos) ──
function _enlaceProfundo() {
  const p = new URLSearchParams(location.search).get('ver'); if (!p) return
  const [tipo, id] = p.split(':'); const t = TIPOS[tipo]; if (!t?.fn) return
  let n = 0
  const timer = setInterval(() => {
    if (typeof window[t.fn] === 'function') {
      clearInterval(timer)
      try { const u = new URL(location.href); u.searchParams.delete('ver'); history.replaceState(null, '', u) } catch {}
      setTimeout(() => t.abrir(Number(id)), 600)
    } else if (++n > 40) clearInterval(timer)
  }, 250)
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _enlaceProfundo); else _enlaceProfundo()

window.abrirCajonDoc = abrirCajon
window.montarConexiones = montarConexiones
