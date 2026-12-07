// ============================================================================
// shared/notas-letras.js — NOTAS DE DÉBITO / CRÉDITO ↔ LETRAS (2026-12-03, SQL 192)
// ============================================================================
// Objetivo: que una misma deuda NUNCA quede dos veces (en la CxC y en las letras).
//
// Analogía: la factura canjeada es una deuda que se "mudó" a la casa de las letras.
// Si después llega una ND (más deuda) o una NC (menos deuda) para esa factura, hay
// que decidir en qué casa vive ese monto. Este módulo hace la mudanza y la anota.
//
// ND ↔ REFINANCIACIÓN (interés de refinanciación con IGV):
//   La ND es el sustento tributario; el dinero ya está dentro de las letras nuevas.
//   vincularNDaRefin(): refin.nd_venta_id = ND y la CxC de la factura de la ND suma
//   ese importe a monto_canjeado (no vuelve a pedirlo). desvincularND() lo revierte.
//   Funciona en cualquier orden:
//     A) refinanciación primero → al emitir la ND en Ventas se ofrece vincularla.
//     B) ND primero → al refinanciar se ofrece usarla como interés.
//
// NC → LETRAS (factura ya canjeada):
//   Si la NC supera el saldo LIBRE de la CxC (lo no canjeado), el exceso se aplica a
//   letras en cartera: abono tipo 'nota_credito' (sin banco) que baja su saldo, y la
//   CxC resta ese tramo de monto_canjeado. revertirNCdeLetras() lo deshace.
//
// CONTABILIDAD — ⏸ desactivada como en Cobranzas (ASIENTOS_COBRANZAS = false).
//   La sesión contable la activa con ASIENTOS_NOTAS_LETRAS = true. Asientos previstos:
//     ND emitida (Ventas):       D 1212 CxC        / H 40111 IGV / H 772110 interés
//     Refin. con ND vinculada:   el interés NO va a 772110 (ya lo reconoce la ND):
//                                H 1212 (el tramo de la ND pasa a la letra nueva)
//                                → ver _asientoLetras() en cobranzas.js
//     NC aplicada a letras:      D 1212 CxC (devuelve el tramo canjeado)
//                                / H 12131 Letras por cobrar  (asientoNCaLetras)
//     La NC en sí (Ventas):      D 70x + D 40111 / H 1212 (registro de ventas)
// ============================================================================
import { supabase } from '../supabase-client.js?v=23'
import { getCurrentUser } from '../auth-supabase.js?v=23'
import { crearAsientoMultiME, ctaCob } from '../supabase-data.js?v=23'

// Mismo interruptor que ASIENTOS_COBRANZAS (cobranzas.js). NO activar por separado.
export const ASIENTOS_NOTAS_LETRAS = false

const r2 = v => Math.round((parseFloat(v) || 0) * 100) / 100
const n = v => r2(v)
const anulada = v => !v || v.comprobante_anulado === true || v.estado === 'anulada' || String(v.estado_comprobante ?? '') === '0'
const _sb = async q => { const { data, error } = await q; if (error) throw new Error(error.message); return data }

/** Saldo exigible de una CxC (fórmula única del ERP, incluye lo canjeado en letras). */
export const saldoCxC = c => r2(n(c.monto_total) + n(c.monto_notas_debito) - n(c.monto_notas_credito)
  - n(c.monto_cobrado) - n(c.monto_retenido) - n(c.monto_canjeado) - n(c.monto_anticipo_aplicado))

/** Estado coherente con el saldo (cobrado / parcial / pendiente). */
export function estadoCxC(c) {
  if (c.estado === 'anulado') return 'anulado'
  const s = saldoCxC(c)
  const aplicado = n(c.monto_cobrado) + n(c.monto_retenido) + n(c.monto_canjeado) + n(c.monto_anticipo_aplicado) + n(c.monto_notas_credito)
  return s <= 0.01 ? 'cobrado' : (aplicado > 0.01 ? 'parcial' : 'pendiente')
}

async function _cxcDeVenta(ventaId) {
  const d = await _sb(supabase.from('cuentas_cobrar').select('*').eq('venta_id', ventaId).neq('estado', 'anulado').order('id').limit(1))
  return d?.[0] || null
}
async function _updCxC(c, campos) {
  const nueva = { ...c, ...campos }
  await _sb(supabase.from('cuentas_cobrar').update({ ...campos, estado: estadoCxC(nueva), updated_at: new Date().toISOString() }).eq('id', c.id))
  return nueva
}

// ════════════════════════════════════════════════════════════════════════════
// ND ↔ REFINANCIACIÓN
// ════════════════════════════════════════════════════════════════════════════

/** Refinanciaciones del cliente cuyo interés aún no tiene ND (caso A). */
export async function refinSinND(contactId, moneda) {
  try {
    let q = supabase.from('letras_refinanciacion')
      .select('id, fecha, modalidad, moneda, interes_refin, interes_base, interes_igv, empresa_id')
      .eq('tipo', 'emitida').eq('contact_id', contactId).eq('nd_requerida', true).is('nd_venta_id', null).gt('interes_refin', 0)
      .order('fecha', { ascending: false })
    if (moneda) q = q.eq('moneda', moneda)
    return await _sb(q)
  } catch (e) { console.warn('refinSinND (¿falta SQL 192?):', e.message); return [] }
}

/** NDs vigentes del cliente aún NO vinculadas a una refinanciación (caso B), con el saldo de su CxC. */
export async function ndsLibres(contactId, moneda) {
  try {
    let q = supabase.from('ventas')
      .select('id, numero, serie, correlativo, total, base_imponible, igv, moneda, fecha_emision, venta_referencia_id, estado, comprobante_anulado, estado_comprobante, motivo_nota_texto')
      .eq('tipo_comprobante', '08').eq('contact_id', contactId)
    if (moneda) q = q.eq('moneda', moneda)
    const nds = (await _sb(q)).filter(v => !anulada(v))
    if (!nds.length) return []
    let usadas = new Set()
    try { usadas = new Set((await _sb(supabase.from('letras_refinanciacion').select('nd_venta_id').not('nd_venta_id', 'is', null))).map(r => r.nd_venta_id)) }
    catch (e) { console.warn('SQL 192 pendiente (nd_venta_id):', e.message) }
    const libres = nds.filter(v => !usadas.has(v.id))
    const refIds = [...new Set(libres.map(v => v.venta_referencia_id).filter(Boolean))]
    const cxcs = refIds.length ? await _sb(supabase.from('cuentas_cobrar').select('*').in('venta_id', refIds).neq('estado', 'anulado')) : []
    const origenes = refIds.length ? await _sb(supabase.from('ventas').select('id, numero').in('id', refIds)) : []
    return libres.map(v => {
      const c = cxcs.find(x => x.venta_id === v.venta_referencia_id) || null
      return { ...v, cxc: c, saldoCxC: c ? saldoCxC(c) : 0, origen: origenes.find(o => o.id === v.venta_referencia_id)?.numero || '' }
    }).sort((a, b) => String(b.fecha_emision).localeCompare(String(a.fecha_emision)))
  } catch (e) { console.warn('ndsLibres:', e.message); return [] }
}

/**
 * Vincula una ND a una refinanciación: la ND sustenta el interés y su importe queda
 * CANJEADO en la CxC de su factura (la deuda vive en las letras).
 * Se canjea como máximo el saldo libre de la CxC (nunca la deja negativa).
 */
export async function vincularNDaRefin(ndId, refinId) {
  const [nd] = await _sb(supabase.from('ventas').select('*').eq('id', ndId))
  const [rf] = await _sb(supabase.from('letras_refinanciacion').select('*').eq('id', refinId))
  if (!nd || String(nd.tipo_comprobante) !== '08' || anulada(nd)) throw new Error('La Nota de Débito no existe o está anulada')
  if (!rf) throw new Error(`No existe la refinanciación #${refinId}`)
  if (rf.nd_venta_id && rf.nd_venta_id !== ndId) throw new Error(`La refinanciación #${refinId} ya tiene otra ND vinculada`)
  if (rf.nd_venta_id === ndId) return { canjeado: n(rf.nd_monto_canjeado) }
  const otra = await _sb(supabase.from('letras_refinanciacion').select('id').eq('nd_venta_id', ndId))
  if (otra.length) throw new Error(`Esa ND ya está vinculada a la refinanciación #${otra[0].id}`)
  if ((nd.moneda || 'PEN') !== (rf.moneda || 'PEN')) throw new Error('La ND y la refinanciación están en monedas distintas')
  const c = nd.venta_referencia_id ? await _cxcDeVenta(nd.venta_referencia_id) : null
  const canjear = c ? Math.max(0, Math.min(n(nd.total), saldoCxC(c))) : 0
  if (c && canjear > 0) await _updCxC(c, { monto_canjeado: r2(n(c.monto_canjeado) + canjear) })
  await _sb(supabase.from('letras_refinanciacion').update({
    nd_venta_id: ndId, nd_monto_canjeado: canjear, nd_requerida: true, nd_vinculada_at: new Date().toISOString(),
    interes_base: n(nd.base_imponible) || rf.interes_base, interes_igv: n(nd.igv) || rf.interes_igv
  }).eq('id', refinId))
  _resolverAvisos()
  return { canjeado: canjear, cxcId: c?.id || null }
}

/** Quita el vínculo (al anular/eliminar la ND o deshacer la refinanciación): devuelve lo canjeado. */
export async function desvincularND({ refinId = null, ndId = null } = {}) {
  let q = supabase.from('letras_refinanciacion').select('*')
  q = refinId ? q.eq('id', refinId) : q.eq('nd_venta_id', ndId)
  const [rf] = await _sb(q)
  if (!rf?.nd_venta_id) return null
  const [nd] = await _sb(supabase.from('ventas').select('id, venta_referencia_id').eq('id', rf.nd_venta_id))
  const c = nd?.venta_referencia_id ? await _cxcDeVenta(nd.venta_referencia_id) : null
  if (c && n(rf.nd_monto_canjeado) > 0) await _updCxC(c, { monto_canjeado: Math.max(0, r2(n(c.monto_canjeado) - n(rf.nd_monto_canjeado))) })
  await _sb(supabase.from('letras_refinanciacion').update({ nd_venta_id: null, nd_monto_canjeado: 0, nd_vinculada_at: null }).eq('id', rf.id))
  return { refinId: rf.id }
}

/** Marca que el interés de una refinanciación NO necesita ND (sale de la campanita). */
export async function marcarNoRequiereND(refinId, requiere = false) {
  await _sb(supabase.from('letras_refinanciacion').update({ nd_requerida: requiere }).eq('id', refinId))
  _resolverAvisos()
}

// ════════════════════════════════════════════════════════════════════════════
// NC → LETRAS
// ════════════════════════════════════════════════════════════════════════════

/** Letras emitidas de esa CxC con saldo. Solo las de CARTERA (o parciales en cartera) admiten NC. */
export async function letrasDeCxC(cxcId) {
  const ls = await _sb(supabase.from('letras_cambio').select('*').eq('cxc_id', cxcId).eq('tipo', 'emitida')
    .in('estado', ['cartera', 'parcial', 'banco', 'cobranza', 'protestada']).order('fecha_vencimiento', { ascending: true }))
  return ls.map(l => ({ ...l, saldo: Math.max(0, r2(n(l.monto) - n(l.monto_pagado))), aplicable: ['cartera', 'parcial'].includes(l.estado) }))   // en banco/cobranza el título está fuera: no se toca
    .filter(l => l.saldo > 0.005)
}

/**
 * Reparto sugerido: desde la ÚLTIMA letra hacia atrás (las cuotas próximas quedan
 * intactas; el crédito acorta el final del cronograma). Solo letras aplicables.
 */
export function repartoSugeridoNC(letras, monto) {
  let resto = r2(monto)
  const r = {}
  for (const l of [...letras].filter(x => x.aplicable).sort((a, b) => String(b.fecha_vencimiento).localeCompare(String(a.fecha_vencimiento)))) {
    if (resto <= 0.005) break
    const x = Math.min(l.saldo, resto)
    r[l.id] = r2(x); resto = r2(resto - x)
  }
  return { reparto: r, sinAplicar: resto }
}

/** Aplica la NC a letras: abono 'nota_credito' por letra y CxC monto_canjeado −= total aplicado. */
export async function aplicarNCaLetras({ nota, cxcId, reparto, fecha }) {
  const ids = Object.keys(reparto).map(Number).filter(id => n(reparto[id]) > 0)
  if (!ids.length) return { aplicado: 0 }
  const user = getCurrentUser()
  const letras = await _sb(supabase.from('letras_cambio').select('*').in('id', ids))
  let total = 0
  const numNota = nota.numero || `${nota.serie}-${nota.correlativo}`
  for (const l of letras) {
    const monto = Math.min(n(reparto[l.id]), Math.max(0, r2(n(l.monto) - n(l.monto_pagado))))
    if (!(monto > 0)) continue
    const pagado = r2(n(l.monto_pagado) + monto)
    const estado = pagado >= n(l.monto) - 0.005 ? 'cobrada' : 'parcial'
    await _sb(supabase.from('letras_abonos').insert({
      empresa_id: l.empresa_id, letra_id: l.id, tipo: 'emitida', contact_id: l.contact_id,
      tipo_abono: 'nota_credito', ubicacion: 'cartera', medio: 'nota_credito', fecha: fecha || nota.fecha_emision,
      moneda: l.moneda, tipo_cambio: l.tipo_cambio, monto_amortizado: monto, interes: 0, monto_neto: 0,
      estado_previo: l.estado, nota_venta_id: nota.id,
      observaciones: `Nota de Crédito ${numNota} aplicada a la letra (sin movimiento de banco)`,
      created_by: user?.db_id || null
    }))
    await _sb(supabase.from('letras_cambio').update({ monto_pagado: pagado, estado }).eq('id', l.id))
    total = r2(total + monto)
    await asientoNCaLetras({ nota, letra: l, monto, fecha: fecha || nota.fecha_emision })
  }
  const [c] = await _sb(supabase.from('cuentas_cobrar').select('*').eq('id', cxcId))
  if (c && total > 0) await _updCxC(c, { monto_canjeado: Math.max(0, r2(n(c.monto_canjeado) - total)) })
  _resolverAvisos()
  return { aplicado: total }
}

/** Deshace lo que una NC aplicó a letras (al anular/eliminar la NC). */
export async function revertirNCdeLetras(notaId) {
  let abonos = []
  try { abonos = await _sb(supabase.from('letras_abonos').select('*').eq('nota_venta_id', notaId)) } catch (_) { return { revertido: 0 } }
  if (!abonos.length) return { revertido: 0 }
  let total = 0
  let cxcId = null
  for (const a of abonos) {
    const [l] = await _sb(supabase.from('letras_cambio').select('*').eq('id', a.letra_id))
    if (l) {
      const pagado = Math.max(0, r2(n(l.monto_pagado) - n(a.monto_amortizado)))
      // Si no le queda ningún otro abono vuelve a su estado previo; si le quedan, 'parcial'
      const estado = pagado <= 0.005 ? (a.estado_previo && a.estado_previo !== 'cobrada' ? a.estado_previo : 'cartera') : (pagado >= n(l.monto) - 0.005 ? 'cobrada' : 'parcial')
      await _sb(supabase.from('letras_cambio').update({ monto_pagado: pagado, estado }).eq('id', l.id))
      cxcId = cxcId || l.cxc_id
    }
    if (a.asiento_id) { try { await supabase.from('journal_entries').delete().eq('id', a.asiento_id) } catch (_) {} }
    await _sb(supabase.from('letras_abonos').delete().eq('id', a.id))
    total = r2(total + n(a.monto_amortizado))
  }
  if (cxcId && total > 0) {
    const [c] = await _sb(supabase.from('cuentas_cobrar').select('*').eq('id', cxcId))
    if (c) await _updCxC(c, { monto_canjeado: r2(n(c.monto_canjeado) + total) })
  }
  return { revertido: total }
}

/**
 * Al anular o eliminar una NOTA: deshace sus vínculos con letras (ND↔refin, NC→letras).
 * Lo llaman ventas/anulacion.js y ventas/ventas-lista.js ANTES de tocar la CxC del origen.
 */
export async function revertirVinculosNota(nota) {
  const t = String(nota?.tipo_comprobante)
  if (t === '08') return { nd: await desvincularND({ ndId: nota.id }) }
  if (t === '07') return { nc: await revertirNCdeLetras(nota.id) }
  return {}
}

// ── Asiento: NC aplicada a letras (⏸ desactivado; ver cabecera) ──────────────
// D 1212 (facturas por cobrar: el tramo vuelve de la letra a la factura, donde la
// NC lo cancela en su propio asiento) / H 12131 (letras por cobrar).
export async function asientoNCaLetras({ nota, letra, monto, fecha }) {
  if (!ASIENTOS_NOTAS_LETRAS) return null
  try {
    const usd = (letra.moneda || 'PEN') === 'USD'
    const tc = parseFloat(letra.tipo_cambio) || 1
    const user = getCurrentUser()
    return await crearAsientoMultiME({
      fecha, descripcion: `NC ${nota.numero} aplicada a la letra ${letra.numero_letra}`,
      documentoReferencia: `NC-LETRA-${nota.id}-${letra.id}`, tipoMovimiento: 'NC aplicada a letra',
      contactId: letra.contact_id, userId: user?.db_id || null, moneda: letra.moneda || 'PEN', tcRef: tc,
      lineas: [
        { cuenta: usd ? ctaCob('ctaCxcME', '12112') : ctaCob('ctaCxcMN', '12111'), lado: 'debe', monto, tc, desc: `NC ${nota.numero}` },
        { cuenta: ctaCob('ctaLetrasCobrar', '12131'), lado: 'haber', monto, tc, desc: `Letra ${letra.numero_letra}` }
      ]
    })
  } catch (e) { console.warn('Asiento NC→letra no generado:', e.message); return null }
}

// La campanita recalcula sola; si está cargada en la página, se le pide refrescar.
function _resolverAvisos() { try { window.dispatchEvent(new Event('aviso-nuevo')) } catch (_) {} }
