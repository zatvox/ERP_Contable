// ============================================================================
// validar-edicion-oc.js — Cuándo se pueden tocar las líneas de una OC/Proforma
// ----------------------------------------------------------------------------
// 2026-12-30. El agente de aduana de Luis invirtió los kg entre dos ítems de la
// Proforma NY 2491 y había que corregirlos. Las líneas YA eran editables en
// Compras → Órdenes de Compra, pero sin ninguna guarda: cambiar los kg de una
// OC que ya tiene su Comercial Invoice registrada las dejaba descuadradas en
// silencio, y el stock que entró por la guía seguía con las cantidades viejas.
//
// LA REGLA (decisión de Luis)
//   · Si la CI (compras.orden_compra_id = esta OC) YA está registrada, las
//     líneas NO se tocan. Hay que eliminar la CI primero — y si fue pagada,
//     eliminar su pago antes que la CI.
//   · El pago del ANTICIPO no bloquea. El % de anticipo es referencial casi
//     siempre: si cambia el total, el porcentaje efectivo cambia y ya está.
//     Solo se deja un aviso LEVE para que quede constancia en las notas.
// ============================================================================

import { getCompras, getCuentasPagarByCompra, getPagosProveedores } from '../supabase-data.js?v=48'

/**
 * @returns {{bloqueos: Array<{motivo, comoResolver}>, avisos: Array<string>, ci: object|null}}
 *   bloqueos vacío = se puede editar.
 */
export async function validarEdicionLineasOC(ocId, oc = null) {
  const bloqueos = []
  const avisos = []
  if (!ocId) return { bloqueos, avisos, ci: null }

  // ── ¿Hay una Comercial Invoice colgada de esta OC? ──────────────────────
  // Una CI anulada no cuenta: su comprobante ya no vale y no sostiene stock.
  const compras = (await getCompras()) || []
  const ci = compras.find(c => c.orden_compra_id === ocId && c.comprobante_anulado !== true) || null

  if (ci) {
    const etiqueta = `${ci.serie || ''}${ci.correlativo ? '-' + ci.correlativo : ''}`.replace(/^-/, '') || `compra #${ci.id}`

    // ¿Esa CI ya tiene plata encima? Entonces el orden de desarme importa.
    const cxps = (await getCuentasPagarByCompra(ci.id)) || []
    const idsCxP = cxps.map(x => x.id)
    const pagos = ((await getPagosProveedores()) || [])
      .filter(p => idsCxP.includes(p.cuenta_pagar_id) || p.compra_id === ci.id)
    const aplicado = cxps.reduce((t, x) =>
      t + parseFloat(x.monto_pagado || 0) + parseFloat(x.monto_canjeado || 0) + parseFloat(x.monto_anticipo_aplicado || 0), 0)

    if (pagos.length || aplicado > 0.01) {
      bloqueos.push({
        motivo: `La Comercial Invoice ${etiqueta} ya está registrada y ` +
                (pagos.length
                  ? `tiene ${pagos.length} pago${pagos.length === 1 ? '' : 's'} aplicado${pagos.length === 1 ? '' : 's'}`
                  : 'tiene importe aplicado') +
                (aplicado > 0.01 ? ` (${cxps[0]?.moneda || 'PEN'} ${aplicado.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : '') + '.',
        comoResolver: `Primero elimina ${pagos.length === 1 ? 'el pago' : 'los pagos'} de ${etiqueta} en Cobranzas → Pagos Registrados, después elimina la CI en Compras, y recién ahí corrige las líneas de la Proforma.`
      })
    } else {
      bloqueos.push({
        motivo: `La Comercial Invoice ${etiqueta} ya está registrada contra esta Proforma.`,
        comoResolver: `Elimina la CI ${etiqueta} en Compras y vuelve a corregir las líneas. Si ya generó guía de ingreso, anula la guía antes que la CI: el stock entró con las cantidades viejas.`
      })
    }
  }

  // ── El anticipo NO bloquea: es referencial ──────────────────────────────
  const pct = parseFloat(oc?.anticipo_porcentaje || 0)
  if (pct > 0) {
    avisos.push(`Esta Proforma tiene ${pct}% de anticipo pactado. Si cambia el total, el porcentaje ` +
      'efectivo del anticipo ya pagado cambia solo. No se recalcula nada ni se bloquea: el % es referencial.')
  }

  return { bloqueos, avisos, ci }
}

/** Texto listo para un toast o un confirm. */
export function textoValidacionOC({ bloqueos, avisos }) {
  if (bloqueos.length) {
    return 'No se pueden corregir las líneas todavía:\n\n' +
      bloqueos.map(b => `• ${b.motivo}\n   ${b.comoResolver}`).join('\n\n')
  }
  return avisos.length ? 'Aviso (no bloquea):\n\n' + avisos.map(a => '• ' + a).join('\n\n') : ''
}
