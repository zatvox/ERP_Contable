// ============================================================================
// ESTADO DE CUENTA DEL CLIENTE — vista previa + descarga PDF / PNG (2026-10-10)
// ============================================================================
// Uno o varios clientes (p. ej. la empresa y su vinculada) en un solo documento:
//   Cuadro 1 · Comprobantes pendientes: facturas/boletas con saldo propio o
//              canjeadas en letras que siguen vivas (una fila por artículo,
//              con packing y LOTE). Subtotal por moneda.
//   Cuadro 2 · Letras pendientes de esas facturas (incluye renovadas /
//              unificadas, cuyo origen se rastrea hasta la factura).
//   Saldo al corte = saldo propio de las facturas + saldo de las letras.
// Días: en facturas "Días" = desde la emisión y "Atraso" = vs. vencimiento;
// en letras "Días" = corte − vencimiento (negativo = faltan, positivo = vencida).
// Analogía: el cuadro 1 es lo que el cliente compró; el 2, cómo lo está pagando.
// ============================================================================

import { asociadoDe } from './shared/contacto-asociado.js?v=67'
import { supabase, fromSinFiltro, empresasActivasCtx, empresaTrabajoCtx } from './supabase-client.js?v=67'
import { formatNumber, fechaDMY, showToast, docComp } from './helpers.js?v=67'
import { getModuloConfig } from './config-modulo.js?v=67'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const _n = v => Math.round((parseFloat(v) || 0) * 100) / 100
const _hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })   // Lima, no UTC (2026-12-24): con toISOString, un registro hecho después de las 19:00 quedaba fechado al día siguiente.
const _dias = (desde, hasta) => (desde && hasta) ? Math.round((new Date(hasta + 'T00:00:00') - new Date(desde + 'T00:00:00')) / 86400000) : null
const _SIMB = m => (m === 'USD' ? 'US$' : 'S/')
const _ABIERTAS = ['cartera', 'banco', 'cobranza', 'parcial', 'protestada']

const _st = { sel: new Set(), corte: _hoy(), vencDesde: '', moneda: '', contactos: [], datos: null, cont: null, opts: {} }

function _empresa() {
  const c = (() => { try { return getModuloConfig('cobranzas') || {} } catch (_) { return {} } })()
  return {
    // El pie es el único dato de cabecera que sigue viniendo de la config del
    // módulo: es el mismo texto comercial para cualquier empresa.
    pie: c.textoPieEstadoCuenta || 'La línea de crédito será renovada a finales de julio y fines de diciembre de cada año, por lo tanto las cuentas deben estar en cero... ¡Gracias por su apoyo y confianza!',
    web: c.empresaWeb || ''
  }
}

// ── Empresas del encabezado (2026-12-12) ────────────────────────────────────
// Antes el logo y los datos estaban fijos a JHIRO: con BENJI seleccionado el
// estado de cuenta salía con membrete ajeno. Ahora se leen de empresa_config
// según la(s) empresa(s) activas en el switch.
//   · 1 empresa  → logo + datos completos (como siempre, pero los correctos)
//   · N empresas → los logos juntos y solo razón social · RUC de cada una,
//     para que todo calce en una cabecera de la misma altura.
let _empCache = null
async function _empresasCabecera() {
  const activas = empresasActivasCtx()
  const ids = (activas?.length ? activas : [empresaTrabajoCtx()]).filter(x => x != null).map(Number)
  const clave = ids.join(',')
  if (_empCache?.clave === clave) return _empCache.lista
  let lista = []
  try {
    const { data } = await fromSinFiltro('empresa_config')
      .select('id, codigo, ruc, razon_social, nombre_comercial, direccion, distrito, telefono, email, logo_url')
    lista = (data || []).filter(e => !ids.length || ids.includes(Number(e.id)))
    if (!lista.length) lista = (data || []).slice(0, 1)
  } catch (e) { console.warn('empresa_config:', e.message) }
  lista = lista.map(e => ({
    id: e.id,
    nombre: e.razon_social || e.nombre_comercial || e.codigo || '—',
    ruc: e.ruc || '',
    direccion: [e.direccion, e.distrito].filter(Boolean).join(' — '),
    email: e.email || '', telefono: e.telefono || '',
    logo: _logoDe(e)
  }))
  // Si la consulta falló por completo, al menos no dejar la cabecera vacía.
  if (!lista.length) lista = [{ id: null, nombre: '', ruc: '', direccion: '', email: '', telefono: '', logo: 'assets/img/isotipo-jhiro.png' }]
  _empCache = { clave, lista }
  return lista
}
/** logo_url si está cargado; si no, el archivo por código (logo-benji.png…). */
function _logoDe(e) {
  if (e.logo_url) return e.logo_url
  const cod = String(e.codigo || e.nombre_comercial || '').toLowerCase().replace(/[^a-z]/g, '')
  return cod ? `assets/img/logo-${cod}.png` : 'assets/img/isotipo-jhiro.png'
}
// El cache se invalida solo: su clave son los ids de las empresas activas, así
// que cambiar el switch ya fuerza una relectura.

// ── Datos ────────────────────────────────────────────────────────────────────
async function _q(tabla, sel, fn) {
  let q = supabase.from(tabla).select(sel)
  if (fn) q = fn(q)
  const { data, error } = await q
  if (error) throw new Error(`${tabla}: ${error.message}`)
  return data || []
}
const _enLotes = async (tabla, sel, campo, ids) => {
  const out = []
  const u = [...new Set(ids.filter(Boolean))]
  for (let i = 0; i < u.length; i += 200) out.push(...await _q(tabla, sel, q => q.in(campo, u.slice(i, i + 200))))
  return out
}

function _saldoCxC(c) {
  return _n(parseFloat(c.monto_total || 0) + parseFloat(c.monto_notas_debito || 0) - parseFloat(c.monto_notas_credito || 0)
    - parseFloat(c.monto_cobrado || 0) - parseFloat(c.monto_retenido || 0) - parseFloat(c.monto_canjeado || 0) - parseFloat(c.monto_anticipo_aplicado || 0))
}
const _saldoLetra = l => _ABIERTAS.includes(l.estado) ? Math.max(0, _n(parseFloat(l.monto || 0) - parseFloat(l.monto_pagado || 0))) : 0

async function _cargarContactos() {
  const cxc = await _q('cuentas_cobrar', 'contact_id, estado')
  const ids = [...new Set(cxc.filter(c => c.estado !== 'anulado').map(c => c.contact_id))]
  const cts = await _enLotes('contacts', 'id, nombre, nro_documento', 'id', ids)
  _st.contactos = cts.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es'))
}

/**
 * «Saldo al» = saldo RETROACTIVO: los abonos posteriores a esa fecha no se
 * descuentan, así el reporte dice cuánto debía el cliente ESE día aunque hoy
 * ya esté pagado. Los abonos sin fecha (importados) cuentan siempre.
 * Con el corte en hoy —el caso normal— no cambia nada (2026-12-31).
 *
 * Se recalcula desde los valores base en CADA refresco, porque cambiar la
 * fecha no vuelve a consultar la BD.
 */
function _aplicarCorte(d) {
  const corte = _st.corte
  if (!d) return
  const ajustar = (fila, campoPagado, baseSaldo, basePagado, umbral) => {
    const futuros = (fila.abonos || []).filter(a => a.fecha && String(a.fecha) > corte)
    futuros.forEach(a => { a.futuro = true })
    ;(fila.abonos || []).filter(a => !a.fecha || String(a.fecha) <= corte).forEach(a => { a.futuro = false })
    const monto = futuros.reduce((t, a) => t + a.monto, 0)
    fila.saldo = _n(fila[baseSaldo] + monto)
    fila[campoPagado] = _n(fila[basePagado] - monto)
    fila.cancelada = fila.saldo <= umbral
  }
  ;(d.filasF || []).forEach(f => ajustar(f, 'cobrado', '_saldoBase', '_cobradoBase', 0.009))
  ;(d.filasL || []).forEach(l => ajustar(l, 'pagado', '_saldoBase', '_pagadoBase', 0.005))
}

async function _cargarDatos() {
  const ids = [..._st.sel]
  if (!ids.length) return null
  const [cxcs, letras, bancos] = await Promise.all([
    _enLotes('cuentas_cobrar', '*', 'contact_id', ids),
    _enLotes('letras_cambio', '*', 'contact_id', ids),
    _q('bancos', 'id, nombre, moneda')
  ])
  const letrasE = letras.filter(l => l.tipo === 'emitida')
  // "vivas" manda en qué facturas se arrastran; el historial de letras pagadas
  // se resuelve aparte para no alterar esa lógica (2026-12-31).
  const vivas = letrasE.filter(l => _saldoLetra(l) > 0.005)
  // Origen de cada letra viva → factura (sigue renovaciones/unificaciones)
  let origen = []
  try { origen = await _q('letras_refinanciacion_origen', 'refinanciacion_id, letra_id') } catch (_) { origen = [] }
  const letraPorId = new Map(letrasE.map(l => [l.id, l]))
  const faltan = origen.map(o => o.letra_id).filter(id => !letraPorId.has(id))
  if (faltan.length) (await _enLotes('letras_cambio', '*', 'id', faltan)).forEach(l => letraPorId.set(l.id, l))
  const cxcDeLetra = (l, prof = 0) => {
    if (!l || prof > 8) return []
    if (l.cxc_id) return [l.cxc_id]
    if (!l.refinanciacion_id) return []
    return origen.filter(o => o.refinanciacion_id === l.refinanciacion_id).flatMap(o => cxcDeLetra(letraPorId.get(o.letra_id), prof + 1))
  }
  const cxcMap = new Map(cxcs.map(c => [c.id, c]))
  const faltanCxc = vivas.flatMap(l => cxcDeLetra(l)).filter(id => !cxcMap.has(id))
  if (faltanCxc.length) (await _enLotes('cuentas_cobrar', '*', 'id', faltanCxc)).forEach(c => cxcMap.set(c.id, c))
  const conLetras = new Set(vivas.flatMap(l => cxcDeLetra(l)))
  // El vencimiento puede vivir en la venta y no en la CxC, y hace falta ANTES
  // de filtrar para saber si una pagada entra en el rango (2026-12-31).
  const ventaMapVenc = new Map()
  if (_st.vencDesde) {
    const cands = [...cxcMap.values()].filter(c => c.estado !== 'anulado' && !c.fecha_vencimiento && c.venta_id)
    if (cands.length) {
      const vs = await _enLotes('ventas', 'id, fecha_vencimiento', 'id', cands.map(c => c.venta_id))
      vs.forEach(v => ventaMapVenc.set(v.id, v.fecha_vencimiento))
    }
  }
  // Con «Vencimiento desde» entran también las YA PAGADAS que vencieron a
  // partir de esa fecha: el reporte pasa a ser un historial (2026-12-31).
  // Sin el filtro, se comporta igual que siempre (solo lo que tiene saldo).
  const _vd = _st.vencDesde || ''
  const _vencCxC = c => String(c.fecha_vencimiento || ventaMapVenc.get(c.venta_id) || '')
  const facturas = [...cxcMap.values()].filter(c => c.estado !== 'anulado' && (
      _saldoCxC(c) > 0.009 || conLetras.has(c.id) || (_vd && _vencCxC(c) >= _vd)))
    .filter(c => !_st.moneda || (c.moneda || 'PEN') === _st.moneda)
    .sort((a, b) => String(a.fecha_emision).localeCompare(String(b.fecha_emision)) || String(a.numero_comprobante).localeCompare(String(b.numero_comprobante)))

  // Detalle de la venta: artículo, lote, cajas, cantidad, packing
  const ventas = await _enLotes('ventas', 'id, packing_id, numero, fecha_vencimiento', 'id', facturas.map(f => f.venta_id))
  const dets = await _enLotes('detalle_ventas', 'venta_id, descripcion, cantidad, cantidad_unidades, unidad_medida, total_linea, lote_id', 'venta_id', ventas.map(v => v.id))
  const lotes = await _enLotes('lotes', 'id, numero_lote', 'id', dets.map(d => d.lote_id))
  let packs = []
  try { packs = await _enLotes('packing', 'id, numero', 'id', ventas.map(v => v.packing_id)) } catch (_) {}
  const ventaMap = new Map(ventas.map(v => [v.id, v]))
  const loteMap = new Map(lotes.map(l => [l.id, l.numero_lote]))
  const packMap = new Map(packs.map(p => [p.id, p.numero]))
  const contMap = new Map(_st.contactos.map(c => [c.id, c]))

  // Abonos por factura (vertical en el estado de cuenta): recibos de cobro
  // (incluye los repartidos por un cobro masivo), retenciones, NC y anticipos.
  const cobros = await _enLotes('cobros', 'id, cxc_id, fecha, monto, numero_recibo, lote_id, monto_retencion, numero_comprobante_retencion', 'cxc_id', facturas.map(f => f.id))
  let lotesCobro = []
  try { lotesCobro = await _enLotes('cobros_lote', 'id, numero_recibo', 'id', cobros.map(c => c.lote_id)) } catch (_) {}
  const reciboLote = new Map(lotesCobro.map(l => [l.id, l.numero_recibo]))
  // Notas de crédito / débito emitidas contra estas ventas (2026-12-12).
  // Una ND no crea CxC propia: sube monto_notas_debito de la factura origen,
  // así que sin este renglón la factura aparecía "cancelada" con un saldo
  // suelto y sin explicación de dónde salía.
  let notas = []
  try {
    notas = (await _enLotes('ventas',
      'id, serie, correlativo, numero, tipo_comprobante, total, fecha_emision, venta_referencia_id, motivo_nota_texto, estado',
      'venta_referencia_id', facturas.map(f => f.venta_id)))
      .filter(x => ['07', '08'].includes(String(x.tipo_comprobante)) && x.estado !== 'anulada')
  } catch (e) { console.warn('notas ND/NC:', e.message) }
  const notasPorVenta = new Map()
  for (const nt of notas) {
    const k = Number(nt.venta_referencia_id)
    if (!notasPorVenta.has(k)) notasPorVenta.set(k, [])
    notasPorVenta.get(k).push(nt)
  }

  let terminos = []
  try { terminos = await _q('terminos_pago', 'id, nombre') } catch (_) {}
  const terminoMap = new Map(terminos.map(t => [t.id, t.nombre]))

  const docTxt = c => docComp(c.serie, c.numero_comprobante)
  const filasF = facturas.map(c => {
    const v = ventaMap.get(c.venta_id)
    const lineas = dets.filter(d => d.venta_id === c.venta_id).map(d => ({
      articulo: d.descripcion || '', lote: loteMap.get(d.lote_id) || '—',
      cajas: parseFloat(d.cantidad_unidades) || 0, cantidad: parseFloat(d.cantidad) || 0, um: d.unidad_medida || '',
      precio: (parseFloat(d.cantidad) || 0) ? (parseFloat(d.total_linea) || 0) / parseFloat(d.cantidad) : 0,
      total: parseFloat(d.total_linea) || 0
    }))
    const total = _n(parseFloat(c.monto_total || 0) + parseFloat(c.monto_notas_debito || 0) - parseFloat(c.monto_notas_credito || 0))
    // Abonos: un renglón por recibo (y por retención), en orden de fecha.
    const abonos = []
    cobros.filter(x => x.cxc_id === c.id).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.id - b.id).forEach(x => {
      const rec = x.numero_recibo || reciboLote.get(x.lote_id) || ''
      if (parseFloat(x.monto) > 0) abonos.push({ fecha: x.fecha, txt: rec ? `REC-${rec}` : 'Cobro', monto: _n(x.monto), masivo: !!x.lote_id })
      if (parseFloat(x.monto_retencion) > 0) abonos.push({ fecha: x.fecha, txt: x.numero_comprobante_retencion ? `RET-${x.numero_comprobante_retencion}` : 'Retención', monto: _n(x.monto_retencion) })
    })
    // Lo cobrado que no tiene renglón (cobros antiguos/importados) se muestra como un solo abono
    const sinDetalle = _n(parseFloat(c.monto_cobrado || 0) + parseFloat(c.monto_retenido || 0) - abonos.reduce((t, a) => t + a.monto, 0))
    if (sinDetalle > 0.009) abonos.push({ fecha: null, txt: 'Abonos ant.', monto: sinDetalle })
    // Notas reales de esta factura: la ND es un CARGO (suma) y la NC un abono.
    const misNotas = (notasPorVenta.get(Number(c.venta_id)) || [])
      .sort((a, b) => String(a.fecha_emision).localeCompare(String(b.fecha_emision)))
    const cargos = misNotas.filter(nt => String(nt.tipo_comprobante) === '08').map(nt => ({
      fecha: nt.fecha_emision, txt: docComp(nt.serie, nt.correlativo) || nt.numero || 'N. débito',
      monto: _n(nt.total), motivo: nt.motivo_nota_texto || ''
    }))
    const ncDetalle = misNotas.filter(nt => String(nt.tipo_comprobante) === '07')
    ncDetalle.forEach(nt => abonos.push({
      fecha: nt.fecha_emision, txt: docComp(nt.serie, nt.correlativo) || nt.numero || 'N. crédito', monto: _n(nt.total)
    }))
    // NC sin renglón (importadas o de otra ruta): se resume en una línea.
    const ncSuelto = _n(parseFloat(c.monto_notas_credito || 0) - ncDetalle.reduce((t, x) => t + _n(x.total), 0))
    if (ncSuelto > 0.009) abonos.push({ fecha: null, txt: 'N. crédito', monto: ncSuelto })
    const ndSuelto = Math.max(0, _n(parseFloat(c.monto_notas_debito || 0) - cargos.reduce((t, x) => t + x.monto, 0)))
    if (parseFloat(c.monto_anticipo_aplicado) > 0) abonos.push({ fecha: null, txt: 'Anticipo', monto: _n(c.monto_anticipo_aplicado) })
    return {
      cond: terminoMap.get(c.termino_pago_id) || '', abonos, cargos,
      id: c.id, cliente: contMap.get(c.contact_id)?.nombre || '', moneda: c.moneda || 'PEN',
      packing: packMap.get(v?.packing_id) || '—', doc: docTxt(c), emision: c.fecha_emision, venc: c.fecha_vencimiento || v?.fecha_vencimiento,
      lineas: lineas.length ? lineas : [{ articulo: '(sin detalle)', lote: '—', cajas: 0, cantidad: 0, um: '', precio: 0, total }],
      // El bruto de la línea NO puede llevar las ND que ya salen como renglón
      // propio, o el importe se contaría dos veces. Solo se le suma la parte
      // de ND sin detalle (importadas o de otra ruta).
      bruto: _n(parseFloat(c.monto_total || 0) + ndSuelto),
      total, cobrado: _n(parseFloat(c.monto_cobrado || 0) + parseFloat(c.monto_retenido || 0) + parseFloat(c.monto_anticipo_aplicado || 0)),
      canjeado: _n(c.monto_canjeado), saldo: _saldoCxC(c),
      cancelada: _saldoCxC(c) <= 0.009
    }
  })
  // Los valores BASE (saldo real de hoy) se guardan aparte: el ajuste por
  // «Saldo al» se recalcula SIEMPRE desde ellos, nunca sobre el resultado
  // anterior, o cambiar la fecha dos veces acumularía el descuento.
  filasF.forEach(f => { f._saldoBase = f.saldo; f._cobradoBase = f.cobrado })
  const docPorCxc = new Map(facturas.map(c => [c.id, docTxt(c)]))
  // Las pagadas que vencieron dentro del rango se suman a las vivas; al ordenar
  // por vencimiento quedan arriba, que es la secuencia natural (2026-12-31).
  const _letrasMostrar = _st.vencDesde
    ? [...new Set([...vivas, ...letrasE.filter(l => l.estado !== 'anulada' && _saldoLetra(l) <= 0.005 && String(l.fecha_vencimiento || '') >= _st.vencDesde)])]
    : vivas
  // Abonos de cada letra, para pintarlos debajo igual que los de las facturas.
  let abonosL = []
  try { abonosL = await _enLotes('letras_abonos', 'letra_id, fecha, monto_neto, monto_amortizado, numero_recibo', 'letra_id', _letrasMostrar.map(l => l.id)) } catch (_) { abonosL = [] }
  const abonosPorLetra = new Map()
  abonosL.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
    .forEach(a => {
      const m = _n(a.monto_amortizado ?? a.monto_neto)
      if (m <= 0.009) return
      if (!abonosPorLetra.has(a.letra_id)) abonosPorLetra.set(a.letra_id, [])
      abonosPorLetra.get(a.letra_id).push({ fecha: a.fecha, txt: a.numero_recibo ? `REC-${a.numero_recibo}` : 'Abono', monto: m })
    })
  const filasL = _letrasMostrar.filter(l => !_st.moneda || (l.moneda || 'PEN') === _st.moneda)
    .sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)))
    .map(l => {
      const dias = _dias(l.fecha_vencimiento, _st.corte)
      const est = l.estado === 'parcial' ? 'Parcial' : l.estado === 'protestada' ? 'Protestada' : (l.refinanciacion_id ? 'Renovada' : (['banco', 'cobranza'].includes(l.estado) ? 'En banco' : 'Vigente'))
      return {
        id: l.id, cliente: contMap.get(l.contact_id)?.nombre || '', moneda: l.moneda || 'PEN', dias, numero: l.numero_letra,
        emision: l.fecha_emision, venc: l.fecha_vencimiento,
        factura: [...new Set(cxcDeLetra(l).map(id => docPorCxc.get(id) || (cxcMap.get(id) ? docTxt(cxcMap.get(id)) : '')))].filter(Boolean).join(', ') || '—',
        importe: _n(l.monto), pagado: _n(l.monto_pagado), saldo: _saldoLetra(l), unico: l.numero_operacion || '',
        ubicacion: ['banco', 'cobranza'].includes(l.estado) ? (bancos.find(b => b.id === l.banco_id)?.nombre || 'Banco') : 'Cartera', estado: est,
        abonos: abonosPorLetra.get(l.id) || [], cancelada: _saldoLetra(l) <= 0.005
      }
    })
  filasL.forEach(l => { l._saldoBase = l.saldo; l._pagadoBase = l.pagado })
  const clientes = ids.map(id => contMap.get(id)).filter(Boolean)
  return { filasF, filasL, clientes, multiCliente: clientes.length > 1 }
}

// ── Totales por moneda ───────────────────────────────────────────────────────
function _porMoneda(filas, campos) {
  const out = {}
  filas.forEach(f => {
    const m = f.moneda || 'PEN'
    out[m] ||= Object.fromEntries(campos.map(c => [c, 0]))
    campos.forEach(c => { out[m][c] = _n(out[m][c] + (parseFloat(f[c]) || 0)) })
  })
  return out
}
function _saldoFinal(d) {
  const fx = _porMoneda(d.filasF, ['saldo']), lx = _porMoneda(d.filasL, ['saldo'])
  const mons = [...new Set([...Object.keys(fx), ...Object.keys(lx)])].sort((a, b) => (a === 'USD' ? -1 : 1))
  return mons.map(m => ({ moneda: m, facturas: fx[m]?.saldo || 0, letras: lx[m]?.saldo || 0, total: _n((fx[m]?.saldo || 0) + (lx[m]?.saldo || 0)) }))
}

// ── Cuadro 1 como modelo de filas (lo usan la vista previa y el PDF) ─────────
// Por comprobante: renglón(es) de artículo con el importe en SU columna de
// moneda (US$ o S/), luego un renglón por abono (recibo, retención, NC,
// anticipo) en negativo en esa misma columna, y el renglón "Saldo" del
// comprobante. "Letras" = parte canjeada en letras (se detalla en el cuadro 2).
// Columnas sin datos (otra moneda, letras, lote, cajas, cond.) no se muestran.
function _modeloComprobantes(d) {
  const F = d.filasF
  const hay = {
    USD: F.some(f => f.moneda === 'USD'), PEN: F.some(f => f.moneda !== 'USD'),
    letras: F.some(f => f.canjeado > 0.009), lote: F.some(f => f.lineas.some(l => l.lote && l.lote !== '—')),
    cajas: F.some(f => f.lineas.some(l => l.cajas)), cond: F.some(f => f.cond)
  }
  const cols = [
    { k: 'packing', t: 'Packing' }, { k: 'doc', t: 'Comprobante' }, { k: 'emision', t: 'Emisión' },
    hay.cond && { k: 'cond', t: 'Cond. pago' }, { k: 'articulo', t: 'Artículo', w: 1 },
    hay.lote && { k: 'lote', t: 'Lote' }, hay.cajas && { k: 'cajas', t: 'Cajas', r: 1 },
    { k: 'cantidad', t: 'Cantidad', r: 1 }, { k: 'precio', t: 'Precio', r: 1 },
    hay.USD && { k: 'USD', t: 'Total US$', r: 1, mon: 1 }, hay.PEN && { k: 'PEN', t: 'Total S/', r: 1, mon: 1 },
    hay.letras && { k: 'letras', t: 'En letras', r: 1 }, { k: 'dias', t: 'Días', r: 1 }
  ].filter(Boolean)
  const fm = v => formatNumber(v, 2)
  const rows = []
  const tot = { USD: 0, PEN: 0, letrasUSD: 0, letrasPEN: 0 }
  F.forEach(f => {
    const m = f.moneda === 'USD' ? 'USD' : 'PEN'
    const atraso = _dias(f.venc, _st.corte)
    const diasE = _dias(f.emision, _st.corte)
    f.lineas.forEach((ln, i) => rows.push({ tipo: 'art', ini: i === 0, c: {
      packing: i ? '' : f.packing, doc: i ? '' : f.doc, sub: i || !d.multiCliente ? '' : f.cliente,
      emision: i ? '' : fechaDMY(f.emision), cond: i ? '' : f.cond, articulo: ln.articulo, lote: ln.lote === '—' ? '' : ln.lote,
      cajas: ln.cajas ? formatNumber(ln.cajas, 0) : '', cantidad: formatNumber(ln.cantidad, 2), precio: formatNumber(ln.precio, 2),
      [m]: fm(f.lineas.length === 1 ? f.bruto : ln.total),
      letras: i || !(f.canjeado > 0.009) ? '' : `-${fm(f.canjeado)}`,
      dias: i ? '' : (diasE ?? '')
    }, vencido: !i && f.saldo > 0.009 && atraso > 0 }))
    // Como la hoja de siempre: fecha bajo Cantidad, N° de recibo bajo Precio, importe al costado
    // Cargos (notas de débito): suman, así que van en + y antes de los abonos.
    ;(f.cargos || []).forEach(x => rows.push({ tipo: 'cargo', c: {
      cantidad: x.fecha ? fechaDMY(x.fecha) : '', precio: x.txt, articulo: x.motivo || '', [m]: `+${fm(x.monto)}`
    } }))
    f.abonos.forEach(a => rows.push({ tipo: 'abono', masivo: a.masivo, c: {
      cantidad: a.fecha ? fechaDMY(a.fecha) : '', precio: a.txt, [m]: `-${fm(a.monto)}`
    } }))
    if (f.abonos.length || f.cargos?.length || f.canjeado > 0.009 || f.lineas.length > 1) rows.push({ tipo: 'saldo', c: { [m]: `${_SIMB(m)} ${fm(f.saldo)}` } })
    else rows[rows.length - 1].saldoEnLinea = m
    tot[m] = _n(tot[m] + f.saldo)
    if (f.canjeado > 0.009) tot['letras' + m] = _n(tot['letras' + m] + f.canjeado)
  })
  return { cols, rows, tot, hay }
}

// ── Vista previa (hoja blanca, independiente del tema) ───────────────────────
const _CSS = `
.ecc-paper { background:#fff; color:#1f2937; font-family: 'Segoe UI', Arial, sans-serif; font-size:12px; font-weight:500; padding:22px 26px; border-radius:6px; max-width:1180px; margin:0 auto; box-shadow:0 4px 18px rgba(0,0,0,.25); }
.ecc-head { display:flex; align-items:center; gap:16px; border-bottom:2px solid #111827; padding-bottom:8px; }
.ecc-logos { display:flex; align-items:center; gap:12px; flex-shrink:0; }
.ecc-head img { height:36px; }
/* Multiempresa: los logos comparten el espacio de uno, así la cabecera
   mantiene la misma altura con dos membretes. */
.ecc-head.multi .ecc-logos { gap:9px; }
.ecc-head.multi img { height:28px; }
.ecc-head.multi .ecc-emp { font-size:10.5px; line-height:1.5; }
.ecc-head.multi .ecc-emp b { font-size:11.5px; }
.ecc-emp { font-size:10.5px; line-height:1.4; color:#374151; flex:1; font-weight:600; }
.ecc-emp b { font-size:12.5px; color:#111827; font-weight:800; }
.ecc-fecha { text-align:right; font-size:11px; color:#6b7280; font-weight:600; }
.ecc-fecha b { display:block; font-size:16px; color:#b91c1c; }
.ecc-tit { text-align:center; font-size:17px; font-weight:800; letter-spacing:.5px; margin:10px 0 6px; text-decoration:underline; }
.ecc-cli { background:#fef3c7; border-left:4px solid #f59e0b; padding:7px 10px; margin-bottom:10px; font-size:12px; font-weight:600; }
.ecc-cli div { line-height:1.5; } .ecc-cli span { color:#6b7280; display:inline-block; min-width:92px; }
.ecc-sec { font-size:12px; font-weight:800; text-transform:uppercase; letter-spacing:.4px; margin:12px 0 4px; color:#111827; }
.ecc-t { width:100%; border-collapse:collapse; font-size:11px; }
.ecc-t th { background:#111827; color:#fff; padding:4px 5px; text-align:left; font-weight:600; white-space:nowrap; }
.ecc-t td { padding:3px 5px; border-bottom:1px solid #e5e7eb; vertical-align:top; color:#1f2937; }
.ecc-t .r { text-align:right; white-space:nowrap; } .ecc-t .c { text-align:center; }
.ecc-t tr.doc-ini td { border-top:1px solid #9ca3af; }
.ecc-t tfoot td { background:#f3f4f6; font-weight:700; border-top:2px solid #111827; }
.ecc-venc { color:#b91c1c; font-weight:700; } .ecc-ok { color:#047857; }
.ecc-saldo { display:flex; justify-content:space-between; align-items:center; background:#fde68a; border:2px solid #f59e0b; padding:9px 12px; margin-top:12px; font-weight:800; font-size:14px; }
.ecc-saldo small { font-weight:600; font-size:11px; color:#374151; display:block; }
.ecc-pie { margin-top:10px; background:#fef3c7; padding:7px 10px; text-align:center; font-size:10.5px; font-weight:600; color:#374151; }
.ecc-vacio { padding:30px; text-align:center; color:#6b7280; }
/* Aislar la hoja de los estilos globales de tablas (tema oscuro) */
.ecc-paper table.ecc-t, .ecc-paper table.ecc-t tbody, .ecc-paper table.ecc-t thead, .ecc-paper table.ecc-t tfoot { background:#fff !important; border:0 !important; box-shadow:none !important; }
.ecc-paper table.ecc-t tr { background:#fff !important; height:auto !important; }
.ecc-paper table.ecc-t tr:hover td { background:#f9fafb !important; }
.ecc-paper table.ecc-t th { background:#111827 !important; color:#fff !important; padding:5px 6px !important; font-size:10.5px !important; font-weight:700 !important; line-height:1.3 !important; text-transform:none !important; letter-spacing:0 !important; position:static !important; border:0 !important; }
.ecc-paper table.ecc-t td { background:#fff !important; color:#1f2937 !important; padding:4px 6px !important; font-size:10.5px !important; font-weight:600 !important; line-height:1.35 !important; border:0 !important; border-bottom:1px solid #e5e7eb !important; opacity:1 !important; }
.ecc-paper table.ecc-t td small { color:#6b7280 !important; font-size:9.5px !important; font-weight:500 !important; }
.ecc-paper table.ecc-t tr.doc-ini td { border-top:1px solid #9ca3af !important; }
.ecc-paper table.ecc-t tfoot td { background:#f3f4f6 !important; font-weight:700 !important; border-top:2px solid #111827 !important; }
.ecc-paper table.ecc-t td.ecc-venc { color:#b91c1c !important; font-weight:700 !important; }
.ecc-paper table.ecc-t td.ecc-ok { color:#047857 !important; }
.ecc-paper table.ecc-t .r { text-align:right !important; } .ecc-paper table.ecc-t .c { text-align:center !important; }
.ecc-paper table.ecc-t td.art { min-width:170px; }
.ecc-paper table.ecc-t1 tr.abono td { color:#b91c1c !important; font-size:10px !important; border-bottom:0 !important; padding-top:1px !important; padding-bottom:1px !important; }
.ecc-paper table.ecc-t1 tr.abono td { font-style:italic; }
/* Nota de débito: mismo renglón chico que el abono, pero suma (va en ámbar
   oscuro para que no se confunda con un cobro). */
.ecc-paper table.ecc-t1 tr.cargo td { color:#92400e !important; font-size:10px !important; font-style:italic; border-bottom:0 !important; padding-top:1px !important; padding-bottom:1px !important; }
.ecc-paper table.ecc-t1 tr.saldo td { font-weight:700 !important; border-bottom:1px solid #9ca3af !important; }
.ecc-paper table.ecc-t1 tr.saldo td.ecc-sal { border-top:1px solid #111827 !important; }
.ecc-paper table.ecc-t1 tr.saldo td.art { text-align:right; color:#374151 !important; }
.ecc-paper table.ecc-t1 td.ecc-sal { background:#fde68a !important; font-weight:700 !important; }
.ecc-paper table.ecc-t1 td.mon { min-width:84px; }
.ecc-paper table.ecc-t1 th.r { text-align:right !important; }
.ecc-paper table.ecc-t1 td.neg { color:#b91c1c !important; }
.ecc-paper table.ecc-t1 tfoot tr.tot td { background:#fde68a !important; font-size:11.5px !important; font-weight:800 !important; color:#111827 !important; }
`

function _htmlPaper(d) {
  const e = _empresa()
  const emps = d.empresas || []
  const multi = emps.length > 1
  const corte = fechaDMY(_st.corte)
  const fm = v => formatNumber(v, 2)
  const totL = _porMoneda(d.filasL, ['importe', 'pagado', 'saldo'])
  const cli = d.multiCliente
  const M = _modeloComprobantes(d)
  const celda = (r, col) => {
    const v = r.c[col.k] ?? ''
    if (col.k === 'doc') return `<td><b>${_esc(v)}</b>${r.c.sub ? `<br><small>${_esc(r.c.sub)}</small>` : ''}</td>`
    const cls = [col.r ? 'r' : '', col.mon ? 'mon' : '', col.k === 'articulo' ? 'art' : '',
      col.k === 'dias' && r.vencido ? 'ecc-venc' : '', col.k === 'letras' && v && r.tipo === 'art' ? 'neg' : '', (r.saldoEnLinea === col.k || (r.tipo === 'saldo' && col.mon && v)) ? 'ecc-sal' : ''].filter(Boolean).join(' ')
    const tip = r.masivo && col.k === 'precio' ? ' title="Parte de un cobro masivo (un depósito repartido en varios comprobantes)"' : ''
    return `<td class="${cls}"${tip}>${r.saldoEnLinea === col.k && v ? `${_SIMB(col.k)} ${_esc(v)}` : _esc(v)}</td>`
  }
  const filasF = M.rows.map(r => `<tr class="${r.tipo}${r.ini ? ' doc-ini' : ''}">${M.cols.map(col => celda(r, col)).join('')}</tr>`).join('')
  const iMon = M.cols.findIndex(c => c.mon)
  const pieF = `<tr class="tot"><td colspan="${iMon}" class="r">${d.filasL.length ? 'SALDO COMPROBANTES' : 'SALDO'} AL ${corte}</td>${M.cols.slice(iMon).map(col =>
    col.mon ? `<td class="r mon">${_SIMB(col.k)} ${fm(M.tot[col.k])}</td>`
    : col.k === 'letras' ? `<td class="r">${['USD', 'PEN'].filter(m => M.tot['letras' + m]).map(m => `${_SIMB(m)} ${fm(M.tot['letras' + m])}`).join('<br>')}</td>` : '<td></td>').join('')}</tr>`
  const filasL = d.filasL.map(l => `<tr>
      <td class="r ${l.dias > 0 ? 'ecc-venc' : 'ecc-ok'}">${l.dias === null ? '—' : (l.dias > 0 ? '+' : '') + l.dias}</td>
      <td><b>${_esc(l.numero)}</b>${cli ? `<br><small style="color:#6b7280;">${_esc(l.cliente)}</small>` : ''}</td>
      <td>${fechaDMY(l.emision)}</td><td>${fechaDMY(l.venc)}</td><td>${_esc(l.factura)}</td><td class="c">${l.moneda}</td>
      <td class="r">${fm(l.importe)}</td><td class="r">${l.pagado ? fm(l.pagado) : '—'}</td><td class="r"><b>${fm(l.saldo)}</b></td>
      <td>${_esc(l.unico || '')}</td><td>${_esc(l.ubicacion)}</td><td>${l.cancelada ? '<b style="color:#15803d;">Cancelada</b>' : _esc(l.estado)}</td></tr>` +
    // Igual que en los comprobantes: cada pago como renglón propio en rojo.
    (l.abonos || []).map(a => `<tr class="ecc-abono">
      <td></td><td colspan="4" style="padding-left:18px; color:#b91c1c;${a.futuro ? ' opacity:.45;' : ''}">↳ ${fechaDMY(a.fecha)} · ${_esc(a.txt)}${a.futuro ? ' <i>(posterior al corte)</i>' : ''}</td>
      <td class="c">${l.moneda}</td><td></td><td class="r" style="color:#b91c1c;${a.futuro ? ' opacity:.45;' : ''}">${fm(a.monto)}</td>
      <td colspan="4"></td></tr>`).join('')).join('')
  const pieL = Object.entries(totL).map(([m, t]) => `<tr><td colspan="5">Subtotal letras ${m}</td><td class="c">${m}</td><td class="r">${fm(t.importe)}</td><td class="r">${fm(t.pagado)}</td><td class="r">${_SIMB(m)} ${fm(t.saldo)}</td><td colspan="3"></td></tr>`).join('')
  const saldos = _saldoFinal(d)
  return `<div class="ecc-paper" id="ecc-paper">
    <div class="ecc-head${multi ? ' multi' : ''}">
      <div class="ecc-logos">${emps.map(x => `<img src="${_esc(x.logo)}" alt="${_esc(x.nombre)}" crossorigin="anonymous" onerror="this.style.display='none'">`).join('')}</div>
      <div class="ecc-emp">${multi
        // Varias empresas: solo razón social · RUC, una por línea, para que la
        // cabecera no crezca y los dos logos entren al costado.
        ? emps.map(x => `<div><b>${_esc(x.nombre)}</b> · RUC ${_esc(x.ruc)}</div>`).join('')
        : emps.map(x => `<b>${_esc(x.nombre)}</b> · RUC ${_esc(x.ruc)}<br>${_esc(x.direccion)}<br>${[x.email, x.telefono && 'Tel. ' + x.telefono, e.web].filter(Boolean).map(_esc).join(' · ')}`).join('')}</div>
      <div class="ecc-fecha">Saldo al<b>${corte}</b></div>
    </div>
    <div class="ecc-tit">ESTADO DE CUENTA</div>
    <div class="ecc-cli">${d.clientes.map(c => `<div><span>RUC ${_esc(c.nro_documento || '—')}</span> <b>${_esc(c.nombre)}</b></div>`).join('')}</div>

    <div class="ecc-sec">1 · Comprobantes pendientes (${d.filasF.length})</div>
    ${d.filasF.length ? `<table class="ecc-t ecc-t1"><thead><tr>${M.cols.map(c => `<th class="${c.r ? 'r' : ''}">${c.t}</th>`).join('')}</tr></thead>
      <tbody>${filasF}</tbody><tfoot>${pieF}</tfoot></table>` : '<div class="ecc-vacio">Sin comprobantes pendientes.</div>'}

    ${d.filasL.length ? `<div class="ecc-sec">2 · Letras pendientes (${d.filasL.length})</div>
    <table class="ecc-t"><thead><tr>
      <th class="r" title="− faltan días · + vencida">Días</th><th>N° Letra</th><th>Emisión</th><th>Vencimiento</th><th>Factura</th><th class="c">Mon.</th>
      <th class="r">Importe</th><th class="r">Pagado</th><th class="r">Saldo</th><th>N° único</th><th>Banco</th><th>Estado</th>
    </tr></thead><tbody>${filasL}</tbody><tfoot>${pieL}</tfoot></table>

    <div class="ecc-saldo"><div>SALDO TOTAL AL ${corte}<small>Comprobantes + letras</small></div>
      <div style="display:flex; gap:28px;">${saldos.map(s => `<div style="text-align:right;">${_SIMB(s.moneda)} ${fm(s.total)}<small>Comp. ${fm(s.facturas)} + Letras ${fm(s.letras)}</small></div>`).join('')}</div></div>` : ''}
    <div class="ecc-pie">${_esc(e.pie)}</div>
  </div>`
}

// ── UI ───────────────────────────────────────────────────────────────────────
function _htmlSelector() {
  const sel = _st.sel
  const txt = !sel.size ? 'Elige cliente(s)…' : sel.size === 1 ? (_st.contactos.find(c => sel.has(c.id))?.nombre || '1 cliente') : `${sel.size} clientes`
  return `<div class="rp-ms" id="ecc-ms" style="min-width:300px;">
    <button type="button" class="rp-ms-btn ${sel.size ? 'activo' : ''}"><span class="rp-ms-txt">${_esc(txt)}</span> <span>▾</span></button>
    <div class="rp-ms-panel" hidden style="min-width:340px;">
      <input type="text" class="rp-ms-buscar" placeholder="Buscar cliente, RUC o persona de contacto...">
      <div class="rp-ms-acc"><a href="#" data-ecc-limpiar>Limpiar</a></div>
      <div class="rp-ms-lista">${_st.contactos.map(c => {
        // La oficina dice "lo de David", no la razón social: la persona de
        // contacto entra al texto buscable y se muestra debajo (2026-12-31).
        const asoc = asociadoDe(c.id)
        return `<label class="rp-ms-op" data-txt="${_esc((c.nombre + ' ' + (c.nro_documento || '') + ' ' + asoc).toLowerCase())}">
        <input type="checkbox" value="${c.id}" ${sel.has(c.id) ? 'checked' : ''}> <span>${_esc(c.nombre)} <small style="color:var(--text-secondary);">${_esc(c.nro_documento || '')}</small>${asoc ? `<br><small style="color:var(--text-secondary); font-size:0.72rem;">Contacto: ${_esc(asoc)}</small>` : ''}</span></label>`
      }).join('')}</div>
    </div></div>`
}

export async function renderEstadoCuentaCliente(cont, opts = {}) {
  _st.cont = cont; _st.opts = opts
  cont.innerHTML = '<p style="text-align:center; padding:20px;">Cargando clientes…</p>'
  try { await _cargarContactos() } catch (e) { cont.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>`; return }
  cont.innerHTML = `<style>${_CSS}</style>
    <div class="card reporte-card">
      <div class="card-header">
        <div><h3 class="card-title">Estado de cuenta del cliente</h3>
          <div class="reporte-desc">Comprobantes y letras pendientes con sus recibos de cobro (US$ y S/ en columnas separadas). «Vencimiento desde» suma al historial los documentos ya pagados; «Saldo al» calcula el saldo retroactivo a esa fecha.</div></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${opts.onMovimientos ? '<button class="btn btn-secondary btn-small" id="ecc-mov" title="Tabla dinámica de todos los movimientos (cargos y abonos)">📊 Movimientos</button>' : ''}
          <button class="btn btn-secondary btn-small" id="ecc-png">⬇ PNG</button>
          <button class="btn btn-primary btn-small" id="ecc-pdf">⬇ PDF</button>
        </div>
      </div>
      <div class="reporte-filtros">
        <div class="reporte-filtro"><label>Cliente(s)</label><div id="ecc-sel">${_htmlSelector()}</div></div>
        <div class="reporte-filtro"><label title="Trae también los documentos YA PAGADOS que vencieron desde esta fecha, con sus pagos debajo. Vacío = solo lo pendiente.">Vencimiento desde</label><input type="date" id="ecc-vdesde" value="${_st.vencDesde}"></div>
        <div class="reporte-filtro"><label title="Saldo retroactivo: los pagos hechos DESPUÉS de esta fecha no se descuentan, así ves cuánto debía el cliente ese día.">Saldo al</label><input type="date" id="ecc-corte" value="${_st.corte}"></div>
        <div class="reporte-filtro"><label>Moneda</label><select id="ecc-moneda"><option value="">Todas</option><option value="USD" ${_st.moneda === 'USD' ? 'selected' : ''}>USD</option><option value="PEN" ${_st.moneda === 'PEN' ? 'selected' : ''}>PEN</option></select></div>
      </div>
      <div id="ecc-prev" style="padding:14px; background:var(--bg-tertiary, rgba(127,127,127,.12)); border-radius:var(--radius-md); overflow-x:auto;"></div>
    </div>`
  _bind()
  await _refrescar()
}

function _bind() {
  const c = _st.cont
  const box = c.querySelector('#ecc-ms')
  const panel = box.querySelector('.rp-ms-panel')
  box.querySelector('.rp-ms-btn').onclick = ev => { ev.stopPropagation(); panel.hidden = !panel.hidden; if (!panel.hidden) box.querySelector('.rp-ms-buscar').focus() }
  panel.onclick = ev => ev.stopPropagation()
  if (!window.__eccCierre) { window.__eccCierre = true; document.addEventListener('click', () => document.querySelectorAll('#ecc-ms .rp-ms-panel').forEach(p => { p.hidden = true })) }
  box.querySelector('.rp-ms-buscar').oninput = ev => {
    const q = ev.target.value.toLowerCase().trim()
    box.querySelectorAll('.rp-ms-op').forEach(l => { l.hidden = !!q && !l.dataset.txt.includes(q) })
  }
  const actualizarBtn = () => {
    const s = _st.sel
    box.querySelector('.rp-ms-txt').textContent = !s.size ? 'Elige cliente(s)…' : s.size === 1 ? (_st.contactos.find(x => s.has(x.id))?.nombre || '1 cliente') : `${s.size} clientes`
    box.querySelector('.rp-ms-btn').classList.toggle('activo', s.size > 0)
  }
  box.querySelectorAll('.rp-ms-op input').forEach(i => i.onchange = () => {
    const id = parseInt(i.value); if (i.checked) _st.sel.add(id); else _st.sel.delete(id)
    actualizarBtn(); _refrescar()
  })
  box.querySelector('[data-ecc-limpiar]').onclick = ev => { ev.preventDefault(); _st.sel.clear(); box.querySelectorAll('.rp-ms-op input').forEach(i => { i.checked = false }); actualizarBtn(); _refrescar() }
  // `oninput` además de `onchange`: el <input type=date> solo dispara change al
  // perder el foco, y Luis quiere que se vea al instante (2026-12-31).
  const corteEl = c.querySelector('#ecc-corte')
  const aplicarCorte = ev => { _st.corte = ev.target.value || _hoy(); _refrescar(false) }
  corteEl.onchange = aplicarCorte; corteEl.oninput = aplicarCorte
  // Cambiar el rango sí obliga a volver a consultar: trae documentos que antes
  // no se habían descargado.
  const vdEl = c.querySelector('#ecc-vdesde')
  const aplicarVD = ev => { _st.vencDesde = ev.target.value || ''; _refrescar(true) }
  vdEl.onchange = aplicarVD; vdEl.oninput = aplicarVD
  c.querySelector('#ecc-moneda').onchange = ev => { _st.moneda = ev.target.value; _refrescar() }
  c.querySelector('#ecc-pdf').onclick = () => _pdf()
  c.querySelector('#ecc-png').onclick = () => _png()
  const mov = c.querySelector('#ecc-mov'); if (mov) mov.onclick = () => _st.opts.onMovimientos()
}

let _token = 0
async function _refrescar(recargar = true) {
  const prev = _st.cont.querySelector('#ecc-prev')
  if (!_st.sel.size) { prev.innerHTML = '<div class="ecc-paper"><div class="ecc-vacio">Elige uno o más clientes para ver su estado de cuenta.</div></div>'; _st.datos = null; return }
  const t = ++_token
  if (recargar || !_st.datos) {
    prev.innerHTML = '<div class="ecc-paper"><div class="ecc-vacio">Cargando…</div></div>'
    try { const d = await _cargarDatos(); if (t !== _token) return; _st.datos = d }
    catch (e) { prev.innerHTML = `<div class="ecc-paper"><div class="ecc-vacio" style="color:#b91c1c;">Error: ${_esc(e.message)}</div></div>`; return }
  } else {
    // solo cambió la fecha de corte: recalcula días de letras
    _st.datos.filasL.forEach(l => { l.dias = _dias(l.venc, _st.corte) })
  }
  // Días y saldo retroactivo se recalculan siempre, haya recargado o no.
  _st.datos.filasL.forEach(l => { l.dias = _dias(l.venc, _st.corte) })
  _aplicarCorte(_st.datos)
  // La cabecera sigue al switch de empresas, no a una config fija (2026-12-12).
  _st.datos.empresas = await _empresasCabecera()
  prev.innerHTML = _htmlPaper(_st.datos)
}

function _nombreArchivo(ext) {
  const c = _st.datos?.clientes || []
  const base = c.length === 1 ? c[0].nombre : `${c.length}_clientes`
  return `Estado_de_cuenta_${String(base).replace(/[^\w]+/g, '_').slice(0, 40)}_${_st.corte}.${ext}`
}

async function _imgDataUrl(src) {
  const r = await fetch(src); const b = await r.blob()
  return await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b) })
}

// ── PDF A4 horizontal: todas las columnas en el ancho de la hoja; filas en varias páginas
async function _pdf() {
  const d = _st.datos
  if (!d) { showToast('Elige al menos un cliente', 'warning'); return }
  try {
    const { jsPDF } = await import('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm')
    const { applyPlugin } = await import('https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/+esm')
    applyPlugin(jsPDF)
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const W = doc.internal.pageSize.getWidth(), M = 8
    const e = _empresa(), corte = fechaDMY(_st.corte), fm = v => formatNumber(v, 2)
    let logo = null
    // Membrete de la(s) empresa(s) activas, no uno fijo (2026-12-12).
    const emps = d.empresas?.length ? d.empresas : await _empresasCabecera()
    const multi = emps.length > 1
    const logos = []
    for (const x of emps) { try { logos.push(await _imgDataUrl(x.logo)) } catch (_) { logos.push(null) } }
    const cabecera = () => {
      // Multiempresa: logos más chicos uno al lado del otro y solo razón
      // social · RUC, para que la cabecera no crezca.
      const anchoL = multi ? 22 : 30, altoL = multi ? 6.6 : 9, sep = multi ? 2 : 0
      let xL = M
      logos.forEach(l => { if (l) { try { doc.addImage(l, 'PNG', xL, 6, anchoL, altoL) } catch (_) {} } xL += anchoL + sep })
      const xT = xL + 4
      if (multi) {
        doc.setFontSize(7.4).setFont('helvetica', 'bold').setTextColor(20)
        emps.forEach((x, i) => doc.text(`${x.nombre}  ·  RUC ${x.ruc}`, xT, 9 + i * 4))
      } else {
        const x = emps[0] || {}
        doc.setFontSize(8).setFont('helvetica', 'bold').setTextColor(20)
        doc.text(`${x.nombre || ''}  ·  RUC ${x.ruc || ''}`, xT, 8.5)
        doc.setFont('helvetica', 'normal').setFontSize(6.8).setTextColor(70)
        doc.text(x.direccion || '', xT, 12)
        doc.text([x.email, x.telefono && 'Tel. ' + x.telefono, e.web].filter(Boolean).join(' · '), xT, 15)
      }
      doc.setFontSize(7).setTextColor(110).text('Saldo al', W - M, 8, { align: 'right' })
      doc.setFontSize(12).setFont('helvetica', 'bold').setTextColor(185, 28, 28).text(corte, W - M, 14, { align: 'right' })
      doc.setDrawColor(17).setLineWidth(0.5).line(M, 18, W - M, 18)
    }
    cabecera()
    doc.setTextColor(17).setFontSize(13).setFont('helvetica', 'bold').text('ESTADO DE CUENTA', W / 2, 25, { align: 'center' })
    let y = 29
    doc.setFillColor(254, 243, 199).rect(M, y, W - 2 * M, 4.5 * d.clientes.length + 2, 'F')
    doc.setFontSize(8)
    d.clientes.forEach((c, i) => { doc.setFont('helvetica', 'normal').setTextColor(90).text(`RUC ${c.nro_documento || '—'}`, M + 2, y + 4.5 + i * 4.5); doc.setFont('helvetica', 'bold').setTextColor(17).text(c.nombre, M + 30, y + 4.5 + i * 4.5) })
    y += 4.5 * d.clientes.length + 6
    const estilos = { fontSize: 7.4, fontStyle: 'bold', cellPadding: 1.25, overflow: 'linebreak', textColor: 30, lineColor: [229, 231, 235], lineWidth: 0.1 }
    const head = { fillColor: [17, 24, 39], textColor: 255, fontStyle: 'bold', fontSize: 7.4 }
    const foot = { fillColor: [243, 244, 246], textColor: 17, fontStyle: 'bold' }
    const comun = { margin: { left: M, right: M, top: 22 }, tableWidth: W - 2 * M, styles: estilos, headStyles: head, footStyles: foot, showFoot: 'lastPage',
      didDrawPage: (data) => { if (data.pageNumber > 1) cabecera(); doc.setFontSize(6.5).setTextColor(130).text(`Página ${doc.internal.getNumberOfPages()}`, W - M, doc.internal.pageSize.getHeight() - 4, { align: 'right' }) } }
    const sec = (t) => { doc.setFontSize(8.5).setFont('helvetica', 'bold').setTextColor(17).text(t, M, y); y += 1.5 }

    sec(`1 · COMPROBANTES PENDIENTES (${d.filasF.length})`)
    const MC = _modeloComprobantes(d)
    const iMon = MC.cols.findIndex(c => c.mon)
    const bodyF = MC.rows.map(r => MC.cols.map(col => {
      let v = r.c[col.k] ?? ''
      if (col.k === 'doc' && r.c.sub) v = `${v}\n${r.c.sub}`
      if (r.saldoEnLinea === col.k && v) v = `${_SIMB(col.k)} ${v}`
      return String(v)
    }))
    const footF = [[{ content: `${d.filasL.length ? 'SALDO COMPROBANTES' : 'SALDO'} AL ${corte}`, colSpan: iMon, styles: { halign: 'right' } },
      ...MC.cols.slice(iMon).map(col => col.mon ? `${_SIMB(col.k)} ${fm(MC.tot[col.k])}`
        : col.k === 'letras' ? ['USD', 'PEN'].filter(m => MC.tot['letras' + m]).map(m => `${_SIMB(m)} ${fm(MC.tot['letras' + m])}`).join('\n') : '')]]
    const colSt = {}
    MC.cols.forEach((col, idx) => { colSt[idx] = { halign: col.r ? 'right' : 'left', ...(col.k === 'articulo' ? { cellWidth: 'auto', minCellWidth: 50 } : {}), ...(col.mon ? { minCellWidth: 22 } : {}) } })
    doc.autoTable({ ...comun, startY: y,
      head: [MC.cols.map(c => c.t)],
      body: bodyF.length ? bodyF : [[{ content: 'Sin comprobantes pendientes', colSpan: MC.cols.length }]],
      foot: bodyF.length ? footF : [], footStyles: { ...foot, fillColor: [253, 230, 138], fontSize: 7.5 },
      columnStyles: colSt,
      didParseCell: (c) => {
        if (c.section !== 'body') return
        const r = MC.rows[c.row.index]; const col = MC.cols[c.column.index]
        if (!r || !col) return
        if (r.tipo === 'abono') { c.cell.styles.textColor = [185, 28, 28]; c.cell.styles.fontSize = 6.4; c.cell.styles.fontStyle = 'italic'; c.cell.styles.overflow = 'visible' }
        if (r.tipo === 'cargo') { c.cell.styles.textColor = [146, 64, 14]; c.cell.styles.fontSize = 6.4; c.cell.styles.fontStyle = 'italic'; c.cell.styles.overflow = 'visible' }
        if (r.tipo === 'saldo') { c.cell.styles.fontStyle = 'bold'; if (col.k === 'articulo') c.cell.styles.halign = 'right' }
        if (r.ini) c.cell.styles.lineWidth = { top: 0.25, bottom: 0.1, left: 0, right: 0 }
        if ((r.saldoEnLinea === col.k || (r.tipo === 'saldo' && col.mon)) && c.cell.raw) { c.cell.styles.fillColor = [253, 230, 138]; c.cell.styles.fontStyle = 'bold' }
        if (col.k === 'letras' && r.tipo === 'art' && c.cell.raw) c.cell.styles.textColor = [185, 28, 28]
        if (col.k === 'dias' && r.vencido) { c.cell.styles.textColor = [185, 28, 28]; c.cell.styles.fontStyle = 'bold' }
      }
    })
    y = doc.lastAutoTable.finalY + 6
    if (d.filasL.length) {
      if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); cabecera(); y = 26 }
      sec(`2 · LETRAS PENDIENTES (${d.filasL.length})`)
      const totL = _porMoneda(d.filasL, ['importe', 'pagado', 'saldo'])
      doc.autoTable({ ...comun, startY: y,
        head: [['Días', 'N° Letra', 'Emisión', 'Vencimiento', 'Factura', 'Mon.', 'Importe', 'Pagado', 'Saldo', 'N° único', 'Banco', 'Estado']],
        // Cada letra, y debajo sus abonos como renglón propio — igual que en
        // pantalla, o el PDF que se le manda al cliente no cuadraría con lo
        // que ve en el sistema (2026-12-31).
        body: d.filasL.flatMap(l => [
          [l.dias === null ? '—' : (l.dias > 0 ? '+' : '') + l.dias, d.multiCliente ? `${l.numero}\n${l.cliente}` : l.numero, fechaDMY(l.emision), fechaDMY(l.venc), l.factura, l.moneda, fm(l.importe), l.pagado ? fm(l.pagado) : '—', fm(l.saldo), l.unico || '', l.ubicacion, l.cancelada ? 'Cancelada' : l.estado],
          ...(l.abonos || []).map(a => ({ _abono: true, fila: ['', `   ↳ ${fechaDMY(a.fecha)} · ${a.txt}${a.futuro ? ' (post. corte)' : ''}`, '', '', '', l.moneda, '', fm(a.monto), '', '', '', ''] }))
        ]).map(x => x._abono ? x.fila : x),
        foot: Object.entries(totL).map(([m, t]) => [{ content: `Subtotal letras ${m}`, colSpan: 5 }, m, fm(t.importe), fm(t.pagado), `${_SIMB(m)} ${fm(t.saldo)}`, '', '', '']),
        columnStyles: { 0: { halign: 'right' }, 5: { halign: 'center' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right', fontStyle: 'bold' } },
        didParseCell: (c) => {
          if (c.section !== 'body') return
          // Renglón de abono: se reconoce por la flecha en la 2ª columna.
          const esAbono = String(c.row.raw?.[1] || '').trim().startsWith('↳')
          if (esAbono) { c.cell.styles.textColor = [185, 28, 28]; c.cell.styles.fontStyle = 'normal'; return }
          if (c.column.index === 0) c.cell.styles.textColor = String(c.cell.raw).startsWith('+') ? [185, 28, 28] : [4, 120, 87]
        }
      })
      y = doc.lastAutoTable.finalY + 5
      const saldos = _saldoFinal(d)
      if (y + 26 > doc.internal.pageSize.getHeight()) { doc.addPage(); cabecera(); y = 26 }
      doc.setFillColor(253, 230, 138).setDrawColor(245, 158, 11).setLineWidth(0.6).rect(M, y, W - 2 * M, 11, 'FD')
      doc.setTextColor(17).setFont('helvetica', 'bold').setFontSize(10).text(`SALDO TOTAL AL ${corte}`, M + 3, y + 5)
      doc.setFont('helvetica', 'normal').setFontSize(6.8).text('Comprobantes + letras', M + 3, y + 9)
      let x = W - M - 3
      saldos.slice().reverse().forEach(sx => {
        doc.setFont('helvetica', 'bold').setFontSize(11.5).text(`${_SIMB(sx.moneda)} ${fm(sx.total)}`, x, y + 5.5, { align: 'right' })
        doc.setFont('helvetica', 'normal').setFontSize(6.3).text(`Comp. ${fm(sx.facturas)} + Letras ${fm(sx.letras)}`, x, y + 9.3, { align: 'right' })
        x -= 55
      })
      y += 13
    }
    if (y + 12 > doc.internal.pageSize.getHeight()) { doc.addPage(); cabecera(); y = 26 }
    doc.setFillColor(254, 243, 199).rect(M, y, W - 2 * M, 8, 'F')
    doc.setFont('helvetica', 'bold').setFontSize(7).setTextColor(60)
    doc.text(doc.splitTextToSize(e.pie, W - 2 * M - 6), W / 2, y + 3.5, { align: 'center' })
    doc.save(_nombreArchivo('pdf'))
    showToast('PDF generado ✅', 'success')
  } catch (e) { console.error('estado cuenta PDF:', e); showToast('Error al generar el PDF: ' + e.message, 'danger') }
}

// ── PNG: foto de la vista previa (para WhatsApp)
async function _png() {
  const el = _st.cont.querySelector('#ecc-paper')
  if (!el || !_st.datos) { showToast('Elige al menos un cliente', 'warning'); return }
  try {
    const mod = await import('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm')
    const html2canvas = mod.default || mod
    const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff', useCORS: true, windowWidth: Math.max(1200, el.scrollWidth) })
    const a = document.createElement('a')
    a.href = canvas.toDataURL('image/png'); a.download = _nombreArchivo('png'); a.click()
    showToast('PNG generado ✅', 'success')
  } catch (e) { console.error('estado cuenta PNG:', e); showToast('Error al generar el PNG: ' + e.message, 'danger') }
}
