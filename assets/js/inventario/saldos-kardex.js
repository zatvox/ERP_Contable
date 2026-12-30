// ============================================================================
// saldos-kardex.js — Línea de tiempo y recálculo de saldos por lote (2026-12-30)
// ----------------------------------------------------------------------------
// El kardex guarda `saldo_cantidad` / `saldo_valor` / `saldo_unidades` como una
// FOTO del saldo tras cada movimiento. Esa foto depende del ORDEN, así que si
// se cambia la fecha de un movimiento el orden cambia y todas las fotos
// posteriores de ese lote quedan mal.
//
// Aquí vive lo necesario para:
//   1. simular el saldo día a día ANTES de tocar nada (para bloquear un cambio
//      que dejaría el lote en negativo en algún punto intermedio), y
//   2. volver a escribir las fotos ya corregidas después del cambio.
// ============================================================================

import { getKardexByLote } from '../supabase-data.js?v=48'
import { supabase } from '../supabase-client.js?v=48'

/** Orden canónico del kardex de un lote: por fecha y, a igual fecha, por id. */
function _ordenar(movs) {
  return [...movs].sort((a, b) =>
    String(a.fecha).localeCompare(String(b.fecha)) || (a.id - b.id))
}

/**
 * Neto de un movimiento sobre el stock del lote.
 * Un traslado interno tiene entrada = salida (cambia de zona, no de stock),
 * así que su neto es 0 — restarlos como salida vaciaría el lote.
 */
function _neto(m) {
  return (parseFloat(m.cantidad_entrada || 0) - parseFloat(m.cantidad_salida || 0))
}
function _netoUnid(m) {
  return (parseFloat(m.cantidad_unidades_entrada || 0) - parseFloat(m.cantidad_unidades_salida || 0))
}

/**
 * Recorre los movimientos de un lote en orden y devuelve el saldo tras cada uno.
 *
 * @param {Array} movs            movimientos del lote
 * @param {object} [cambioFechas] { [kardexId]: 'YYYY-MM-DD' } fechas a simular
 * @returns {{ linea: Array, negativos: Array }}
 *   linea     — [{ mov, fecha, saldo, saldoUnid }] en el orden resultante
 *   negativos — los puntos donde el saldo queda por debajo de 0
 */
export function lineaDeTiempo(movs, cambioFechas = null) {
  const conFecha = (movs || []).map(m => cambioFechas && cambioFechas[m.id]
    ? { ...m, fecha: cambioFechas[m.id] }
    : m)
  const orden = _ordenar(conFecha)
  const linea = []
  const negativos = []
  let saldo = 0, saldoUnid = 0
  for (const m of orden) {
    saldo += _neto(m)
    saldoUnid += _netoUnid(m)
    const punto = { mov: m, fecha: m.fecha, saldo: parseFloat(saldo.toFixed(4)), saldoUnid: parseFloat(saldoUnid.toFixed(4)) }
    linea.push(punto)
    // El margen de 0.0001 absorbe el redondeo del peso variable: un lote que
    // cierra en -0.00003 kg no es un descuadre, es la coma flotante.
    if (punto.saldo < -0.0001) negativos.push(punto)
  }
  // ── Negativos POR DÍA ────────────────────────────────────────────────────
  // El bloqueo se juzga con el saldo al CIERRE de cada día, no después de cada
  // movimiento suelto. Dentro de un mismo día el orden lo decide el `id`, que
  // es el orden en que se tecleó, no el orden en que pasaron las cosas en el
  // almacén: si la venta se registró antes que su ajuste de entrada, mirar
  // movimiento a movimiento inventaría un negativo intermedio y bloquearía un
  // arreglo legítimo del mismo día. Un kardex se lleva por día.
  const porDia = []
  let acum = 0
  for (const p of linea) {
    if (!porDia.length || porDia.at(-1).fecha !== p.fecha) porDia.push({ fecha: p.fecha, saldo: 0 })
    porDia.at(-1).saldo = p.saldo
  }
  const negativosPorDia = porDia.filter(d => d.saldo < -0.0001)

  return { linea, negativos, negativosPorDia, porDia }
}

/**
 * Reescribe las fotos de saldo de un lote según su orden actual.
 * Se llama DESPUÉS de cambiar una fecha; sin esto el kardex muestra saldos
 * que no corresponden al orden en que ahora se leen los movimientos.
 *
 * Devuelve cuántas filas cambiaron de verdad (las que ya estaban bien no se
 * tocan, para no escribir sin necesidad).
 */
export async function recalcularSaldosLote(loteId, costoUnitario = null) {
  const movs = (await getKardexByLote(loteId)) || []
  if (!movs.length) return 0
  const { linea } = lineaDeTiempo(movs)
  let tocadas = 0
  for (const p of linea) {
    const costo = costoUnitario != null ? costoUnitario : parseFloat(p.mov.costo_unitario || 0)
    const valor = parseFloat((p.saldo * costo).toFixed(2))
    const igual =
      Math.abs(parseFloat(p.mov.saldo_cantidad || 0) - p.saldo) < 0.0001 &&
      Math.abs(parseFloat(p.mov.saldo_unidades  || 0) - p.saldoUnid) < 0.0001 &&
      Math.abs(parseFloat(p.mov.saldo_valor     || 0) - valor) < 0.01
    if (igual) continue
    const { error } = await supabase.from('kardex')
      .update({ saldo_cantidad: p.saldo, saldo_unidades: p.saldoUnid, saldo_valor: valor })
      .eq('id', p.mov.id)
    if (error) throw new Error(`Al recalcular el saldo del kardex #${p.mov.id}: ${error.message}`)
    tocadas++
  }
  return tocadas
}
