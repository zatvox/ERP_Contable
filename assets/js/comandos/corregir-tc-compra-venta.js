// ============================================================================
// corregir-tc-compra-venta.js — T.C. de adquisiciones: compra → venta (2026-12-30)
// ----------------------------------------------------------------------------
// LA NORMA
// Para ADQUISICIONES el tipo de cambio que manda es el de VENTA publicado por
// SUNAT para la fecha de la factura. Usar el de compra subvalúa el costo de
// inventario. Confirmado por la contadora de Luis (29/12).
//
// POR QUÉ UN COMANDO Y NO «Editar Compra»
// `_recostearGuiasPorCambioTC` (compras-editar.js) resuelve este caso, pero
// revierte y recrea los lotes, y se bloquea en cuanto un lote ya tuvo ventas.
// Aquí se corrigen compras históricas cuyos lotes YA se vendieron: hay que
// ajustar las cifras EN SU SITIO, sin borrar ni recrear nada.
//
// QUÉ ARRASTRA (medido el 30/12: 58 compras, 76 lotes, 338 salidas)
//   1. compras.tipo_cambio
//   2. kardex de la entrada: tipo_cambio, costo_unitario, valor_entrada
//   3. lotes.costo_unitario — recalculado como PROMEDIO PONDERADO de las
//      entradas del lote, que es como lo arma la guía de ingreso. Así un lote
//      alimentado por dos compras (hay 2) queda bien aunque solo una cambie.
//   4. las SALIDAS posteriores de esos lotes: su costo_unitario y valor_salida
//      salen del costo del lote, así que si no se tocan el margen de esas
//      ventas queda calculado contra un costo que ya no existe.
//   5. los saldos del kardex de cada lote tocado (saldo_valor depende del costo).
//
// LO QUE NO TOCA
//   · Precios de venta, facturas ni CxC: solo cambia el COSTO.
//   · Asientos contables ya generados. Si la compra tiene asiento_id, el
//     asiento queda con el valor viejo — mismo criterio que al editar una
//     compra (ver project_recosteo_tc_editar_compra). El diagnóstico lo avisa.
//   · Las compras cuyo T.C. no coincide NI con la compra NI con la venta de
//     ese día: ahí el T.C. salió de otra fecha (probablemente la DUA) y
//     forzarlo a la venta de la factura metería un error nuevo. Se listan
//     aparte para revisar a mano y NO entran en la propuesta.
// ============================================================================

import { supabase } from '../supabase-client.js?v=67'
import { getKardex, getCompras, getTiposCambio, getLotes, getKardexByLote } from '../supabase-data.js?v=67'
import { recalcularSaldosLote } from '../inventario/saldos-kardex.js?v=67'

const r2 = n => parseFloat((n || 0).toFixed(2))
const r6 = n => parseFloat((n || 0).toFixed(6))
const dmy = iso => { const [a, m, d] = String(iso || '').slice(0, 10).split('-'); return d ? `${d}/${m}/${a}` : (iso || '—') }

/**
 * Diagnóstico de SOLO LECTURA. No escribe nada.
 * @returns {{lineas: Array, propuesta: object|null}}
 */
export async function diagnosticarTcCompraVenta() {
  const lineas = []
  const push = (tipo, texto) => lineas.push({ tipo, texto })

  push('info', '$ diagnosticar-tc-compra-venta')
  push('info', 'Modo SOLO LECTURA: no se escribe nada todavía.')

  const [kardex, compras, tcs, lotes] = await Promise.all([
    getKardex(), getCompras(), getTiposCambio(), getLotes()
  ])
  const tcPorFecha = new Map((tcs || []).map(t => [t.fecha, t]))
  if (!tcPorFecha.size) {
    push('error', '✗ No hay tipos de cambio en caché. Abre Configuración → T.C. y trae los del período antes de correr esto.')
    return { lineas, propuesta: null }
  }

  // ── 1 · Separar las dos poblaciones ────────────────────────────────────
  const claras = []      // usan el T.C. compra: la norma dice venta
  const ambiguas = []    // no coinciden con ninguno de los dos
  for (const c of compras) {
    if ((c.currency || 'PEN') !== 'USD' || !c.tipo_cambio || !c.fecha_emision) continue
    const t = tcPorFecha.get(c.fecha_emision)
    if (!t) continue
    const tcAct = parseFloat(c.tipo_cambio)
    if (Math.abs(tcAct - parseFloat(t.venta)) < 0.0005) continue      // ya está bien
    const fila = {
      compraId: c.id,
      etiqueta: `${c.serie || ''}${c.correlativo ? '-' + c.correlativo : ''}`.replace(/^-/, '') || `compra #${c.id}`,
      fecha: c.fecha_emision, tcActual: tcAct,
      tcVenta: parseFloat(t.venta), tcCompra: parseFloat(t.compra),
      tieneAsiento: !!c.asiento_id
    }
    if (Math.abs(tcAct - parseFloat(t.compra)) < 0.0005) claras.push(fila)
    else ambiguas.push(fila)
  }

  if (!claras.length && !ambiguas.length) {
    push('ok', '✓ Todas las compras en USD ya usan el T.C. venta de su fecha de factura. No hay nada que corregir.')
    return { lineas, propuesta: null }
  }

  // ── 2 · Qué arrastra cada una ──────────────────────────────────────────
  const idsClaras = new Set(claras.map(c => c.compraId))
  const entradas = kardex.filter(k => k.compra_id && idsClaras.has(k.compra_id) && parseFloat(k.cantidad_entrada || 0) > 0)
  const lotesTocados = [...new Set(entradas.map(k => k.lote_id).filter(Boolean))]
  const salidas = kardex.filter(k => k.lote_id && lotesTocados.includes(k.lote_id) && parseFloat(k.cantidad_salida || 0) > 0)

  let deltaCosto = 0
  const sinOriginal = []
  for (const e of entradas) {
    const c = claras.find(x => x.compraId === e.compra_id)
    const orig = parseFloat(e.costo_unit_original || 0)
    if (!orig) { sinOriginal.push(e.id); continue }
    deltaCosto += (orig * c.tcVenta - orig * c.tcActual) * parseFloat(e.cantidad_entrada || 0)
  }

  push('ok', `✓ ${claras.length} compra(s) usan el T.C. COMPRA y deberían usar el de VENTA.`)
  push('info', `  Arrastran ${entradas.length} entrada(s) de kardex, ${lotesTocados.length} lote(s) y ${salidas.length} salida(s) ya registradas.`)
  push('info', `  El costo de inventario sube S/ ${deltaCosto.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`)
  push('aviso', '  Las salidas también se recuestean: su costo sale del lote, y si no se tocan el margen')
  push('aviso', '  de esas ventas queda calculado contra un costo que ya no existe. No cambia ningún precio de venta.')

  if (sinOriginal.length) {
    push('aviso', `⚠ ${sinOriginal.length} entrada(s) no tienen costo_unit_original guardado y se omiten (kardex #${sinOriginal.slice(0, 5).join(', #')}).`)
  }

  const conAsiento = claras.filter(c => c.tieneAsiento)
  if (conAsiento.length) {
    push('aviso', `⚠ ${conAsiento.length} compra(s) ya tienen asiento contable. El asiento NO se reversa ni regenera:`)
    push('aviso', '  queda con el valor viejo. Mismo criterio que al editar una compra. Avísale a la contadora.')
  }

  push('info', '')
  push('info', 'Detalle de las que se van a corregir:')
  for (const c of claras.slice(0, 25)) {
    push('info', `  ${c.etiqueta.padEnd(16)} ${dmy(c.fecha)}   ${c.tcActual.toFixed(3)} → ${c.tcVenta.toFixed(3)}`)
  }
  if (claras.length > 25) push('info', `  … y ${claras.length - 25} más.`)

  if (ambiguas.length) {
    push('info', '')
    push('aviso', `⚠ ${ambiguas.length} compra(s) NO entran en la corrección y hay que verlas a mano:`)
    push('aviso', '  su T.C. no coincide ni con la compra ni con la venta de ese día, así que salió de otra')
    push('aviso', '  fecha (probablemente la de la DUA). Forzarlas a la venta de la factura metería un error nuevo.')
    for (const c of ambiguas.slice(0, 15)) {
      push('aviso', `  ${c.etiqueta.padEnd(16)} ${dmy(c.fecha)}   tiene ${c.tcActual.toFixed(3)} · SUNAT ese día: compra ${c.tcCompra.toFixed(3)} / venta ${c.tcVenta.toFixed(3)}`)
    }
    if (ambiguas.length > 15) push('aviso', `  … y ${ambiguas.length - 15} más.`)
  }

  if (!claras.length) {
    push('info', 'No hay nada que aplicar automáticamente.')
    return { lineas, propuesta: null }
  }

  push('info', '')
  push('info', 'Nada de esto se ha escrito. Confirma dos veces abajo para aplicarlo.')

  return {
    lineas,
    propuesta: {
      claras, ambiguas, lotesTocados,
      nEntradas: entradas.length, nSalidas: salidas.length,
      deltaCosto: r2(deltaCosto),
      cambios: claras,
      guia: `${claras.length} compras`
    }
  }
}

/**
 * Aplica la corrección. Cada paso verifica su resultado y corta al primer
 * fallo, diciendo qué quedó hecho — no deja el inventario a medio recostear
 * en silencio.
 */
export async function aplicarTcCompraVenta(propuesta) {
  const lineas = []
  const push = (tipo, texto) => lineas.push({ tipo, texto })
  const { claras, lotesTocados } = propuesta
  const tcPorCompra = new Map(claras.map(c => [c.compraId, c.tcVenta]))

  push('info', '$ aplicar-tc-compra-venta')

  // ── 1 · El T.C. de la compra ───────────────────────────────────────────
  for (const c of claras) {
    const { error } = await supabase.from('compras')
      .update({ tipo_cambio: c.tcVenta }).eq('id', c.compraId)
    if (error) throw new Error(`Al actualizar el T.C. de ${c.etiqueta}: ${error.message}`)
  }
  push('ok', `✓ ${claras.length} compra(s) con el T.C. de venta.`)

  // ── 2 · Las entradas del kardex ────────────────────────────────────────
  const kardex = await getKardex()
  const entradas = kardex.filter(k => k.compra_id && tcPorCompra.has(k.compra_id) && parseFloat(k.cantidad_entrada || 0) > 0)
  let nEnt = 0
  for (const e of entradas) {
    const orig = parseFloat(e.costo_unit_original || 0)
    if (!orig) continue
    const tc = tcPorCompra.get(e.compra_id)
    const costo = r6(orig * tc)
    const { error } = await supabase.from('kardex').update({
      tipo_cambio: tc,
      costo_unitario: costo,
      valor_entrada: r2(costo * parseFloat(e.cantidad_entrada || 0))
    }).eq('id', e.id)
    if (error) throw new Error(`Al recostear el kardex #${e.id}: ${error.message}`)
    nEnt++
  }
  push('ok', `✓ ${nEnt} entrada(s) de kardex recosteadas.`)

  // ── 3 · El costo del lote, como promedio ponderado de SUS entradas ─────
  // Se recalcula desde el kardex ya corregido, no se "ajusta" el valor viejo:
  // así un lote alimentado por dos compras queda bien aunque solo una cambie.
  const costoPorLote = new Map()
  let nLotes = 0
  for (const loteId of lotesTocados) {
    const movs = (await getKardexByLote(loteId)) || []
    let num = 0, den = 0
    for (const m of movs) {
      const cant = parseFloat(m.cantidad_entrada || 0)
      if (cant <= 0) continue
      num += cant * parseFloat(m.costo_unitario || 0)
      den += cant
    }
    if (den <= 0) continue
    const costo = r6(num / den)
    costoPorLote.set(loteId, costo)
    const { error } = await supabase.from('lotes').update({ costo_unitario: costo }).eq('id', loteId)
    if (error) throw new Error(`Al recostear el lote ${loteId}: ${error.message}`)
    nLotes++
  }
  push('ok', `✓ ${nLotes} lote(s) con su costo recalculado (promedio ponderado de sus entradas).`)

  // ── 4 · Las salidas posteriores de esos lotes ──────────────────────────
  const kardex2 = await getKardex()
  const salidas = kardex2.filter(k => k.lote_id && costoPorLote.has(k.lote_id) && parseFloat(k.cantidad_salida || 0) > 0)
  let nSal = 0
  for (const s of salidas) {
    const costo = costoPorLote.get(s.lote_id)
    const { error } = await supabase.from('kardex').update({
      costo_unitario: costo,
      valor_salida: r2(costo * parseFloat(s.cantidad_salida || 0))
    }).eq('id', s.id)
    if (error) throw new Error(`Al recostear la salida #${s.id}: ${error.message}`)
    nSal++
  }
  push('ok', `✓ ${nSal} salida(s) recosteadas (el costo de venta sigue al del lote).`)

  // ── 5 · Los saldos, que dependen del costo ─────────────────────────────
  let nSaldos = 0
  for (const loteId of lotesTocados) {
    nSaldos += await recalcularSaldosLote(loteId, costoPorLote.get(loteId) ?? null)
  }
  push('ok', `✓ ${nSaldos} saldo(s) de kardex recalculados.`)

  // ── 6 · Verificación ───────────────────────────────────────────────────
  const verif = await verificarTcCompraVenta(claras, costoPorLote)
  for (const l of verif) push(l.tipo, l.texto)

  return lineas
}

/** Relee de la base y confirma que quedó como debía. */
export async function verificarTcCompraVenta(claras, costoPorLote) {
  const out = []
  const [compras, kardex, lotes] = await Promise.all([getCompras(), getKardex(), getLotes()])
  const cM = new Map(compras.map(c => [c.id, c]))

  const tcMal = claras.filter(c => Math.abs(parseFloat(cM.get(c.compraId)?.tipo_cambio || 0) - c.tcVenta) > 0.0005)
  out.push(tcMal.length
    ? { tipo: 'error', texto: `✗ ${tcMal.length} compra(s) no quedaron con el T.C. correcto.` }
    : { tipo: 'ok', texto: '✓ Verificado: todas las compras quedaron con el T.C. de venta.' })

  const tcPorCompra = new Map(claras.map(c => [c.compraId, c.tcVenta]))
  const entMal = kardex.filter(k => k.compra_id && tcPorCompra.has(k.compra_id) &&
    parseFloat(k.cantidad_entrada || 0) > 0 && parseFloat(k.costo_unit_original || 0) > 0 &&
    Math.abs(parseFloat(k.costo_unitario || 0) - parseFloat(k.costo_unit_original) * tcPorCompra.get(k.compra_id)) > 0.01)
  out.push(entMal.length
    ? { tipo: 'error', texto: `✗ ${entMal.length} entrada(s) de kardex no cuadran con costo_original × T.C.` }
    : { tipo: 'ok', texto: '✓ Verificado: cada entrada cuadra con su costo de origen por el T.C. nuevo.' })

  const lM = new Map(lotes.map(l => [l.id, l]))
  const loteMal = [...costoPorLote.entries()].filter(([id, costo]) =>
    Math.abs(parseFloat(lM.get(id)?.costo_unitario || 0) - costo) > 0.0001)
  out.push(loteMal.length
    ? { tipo: 'error', texto: `✗ ${loteMal.length} lote(s) no quedaron con el costo recalculado.` }
    : { tipo: 'ok', texto: '✓ Verificado: los lotes quedaron con su promedio ponderado.' })

  const negativos = kardex.filter(k => parseFloat(k.saldo_valor || 0) < -0.01)
  if (negativos.length) out.push({ tipo: 'aviso', texto: `⚠ ${negativos.length} fila(s) con saldo_valor negativo — revisar esos lotes.` })

  return out
}
