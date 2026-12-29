// ============================================================================
// validar-movimiento.js — Reglas de sentido común para TODO movimiento de stock
// ----------------------------------------------------------------------------
// Nace el 2026-12-29, después de que Luis encontrara en el Kardex una guía de
// despacho que mandaba 36 kg de SJL2/Zona B a SJL2/Zona B: la mercadería salía
// y entraba en el mismo sitio. Era el único caso en 1,621 movimientos, pero no
// había nada que lo impidiera.
//
// Las mismas reglas viven en el SQL 238 como trigger de Postgres. El validador
// de aquí da el mensaje claro en pantalla; el trigger las vuelve imposibles de
// saltar, venga el movimiento de donde venga (un import, un script, o una
// pantalla que alguien escriba el año que viene).
//
// Si cambias una regla aquí, cámbiala también en el SQL 238.
// ============================================================================

/**
 * Revisa un movimiento antes de grabarlo.
 *
 * @param {object} mov  La fila de kardex tal como se va a insertar.
 * @param {object} ctx  Ayudas para redactar el mensaje:
 *        zonaNombre(id)        -> "SJL2/Zona B"
 *        esZonaVirtual(id)     -> true para Partners/Customers y Partners/Vendors
 *        primeraEntradaLote    -> 'YYYY-MM-DD' de la primera entrada del lote, o null
 *        loteNombre            -> n° de lote, para nombrarlo en el aviso
 *        productoNombre        -> nombre del producto
 * @returns {Array<{codigo, mensaje, comoCorregir, ayuda}>}  vacío = todo bien
 */
export function validarMovimientoStock(mov, ctx = {}) {
  const errores = []
  const zona    = ctx.zonaNombre    || (id => `zona #${id}`)
  const virtual = ctx.esZonaVirtual || (() => false)
  const lote    = ctx.loteNombre ? `el lote ${ctx.loteNombre}` : 'este lote'
  const ent = parseFloat(mov?.cantidad_entrada || 0)
  const sal = parseFloat(mov?.cantidad_salida  || 0)
  const tipo = mov?.tipo_movimiento || ''

  // ── 1) Origen y destino iguales ───────────────────────────────────────────
  // El caso que destapó todo esto. No existe operación legítima donde la
  // mercadería salga y entre en la misma zona: o no se movió, o el destino
  // está mal elegido.
  if (mov?.ubicacion_origen_id && mov?.ubicacion_destino_id &&
      mov.ubicacion_origen_id === mov.ubicacion_destino_id) {
    errores.push({
      codigo: 'ORIGEN_IGUAL_DESTINO',
      mensaje: `El origen y el destino son la misma zona (${zona(mov.ubicacion_origen_id)}). La mercadería no se estaría moviendo a ningún lado.`,
      comoCorregir: 'Elige una zona de destino distinta a la de origen. Si lo que querías era dejar el stock donde está, no hace falta registrar el movimiento.',
      ayuda: 'guia-despacho'
    })
  }

  // ── 2) Sin cantidad ───────────────────────────────────────────────────────
  if (!(ent > 0) && !(sal > 0)) {
    errores.push({
      codigo: 'SIN_CANTIDAD',
      mensaje: 'El movimiento no tiene cantidad de entrada ni de salida.',
      comoCorregir: 'Escribe la cantidad que estás moviendo antes de guardar.',
      ayuda: null
    })
  }

  // ── 3) Cantidades negativas ───────────────────────────────────────────────
  // Una devolución es una entrada, no una salida en negativo. Permitir el
  // negativo rompería todos los saldos y los totales del kardex.
  if (ent < 0 || sal < 0) {
    errores.push({
      codigo: 'CANTIDAD_NEGATIVA',
      mensaje: 'Hay una cantidad en negativo.',
      comoCorregir: 'Para devolver mercadería registra una ENTRADA (o una nota de crédito), nunca una salida con signo menos.',
      ayuda: null
    })
  }

  // ── 4) Zonas virtuales al revés ───────────────────────────────────────────
  // Partners/Vendors y Partners/Customers son el "afuera": una compra entra
  // DESDE Vendors y una venta sale HACIA Customers. Al revés no tiene sentido.
  if (tipo === 'salida' && mov?.ubicacion_origen_id && virtual(mov.ubicacion_origen_id)) {
    errores.push({
      codigo: 'SALIDA_DESDE_VIRTUAL',
      mensaje: `La salida está saliendo de ${zona(mov.ubicacion_origen_id)}, que es una zona externa, no una zona real del almacén.`,
      comoCorregir: 'La mercadería tiene que salir de la zona física donde está guardada.',
      ayuda: null
    })
  }
  if (tipo === 'entrada' && mov?.ubicacion_destino_id && virtual(mov.ubicacion_destino_id)) {
    errores.push({
      codigo: 'ENTRADA_A_VIRTUAL',
      mensaje: `La entrada está llegando a ${zona(mov.ubicacion_destino_id)}, que es una zona externa, no una zona real del almacén.`,
      comoCorregir: 'Elige la zona física donde vas a guardar la mercadería.',
      ayuda: null
    })
  }

  // ── 5) Salida fechada antes de que el lote existiera ─────────────────────
  // Decisión de Luis (29/12): BLOQUEO, con el aviso diciendo qué corregir.
  // Se encontraron 3 casos históricos; el peor despachaba el 28/09 un lote
  // que recién entró el 21/12. Si de verdad la mercadería llegó antes, lo que
  // está mal es la fecha de la ENTRADA, y ahí es donde hay que corregir.
  if (sal > 0 && ctx.primeraEntradaLote && mov?.fecha && mov.fecha < ctx.primeraEntradaLote) {
    errores.push({
      codigo: 'SALIDA_ANTES_DE_EXISTIR',
      mensaje: `Estás despachando ${lote} con fecha ${_dmy(mov.fecha)}, pero ese lote recién entró al almacén el ${_dmy(ctx.primeraEntradaLote)}. No se puede vender mercadería que todavía no había llegado.`,
      comoCorregir: `Si la mercadería sí llegó antes, corrige la FECHA DE ENTRADA del lote en Inventario → Kardex (ajuste o guía de ingreso del ${_dmy(ctx.primeraEntradaLote)}). Si la fecha de entrada es correcta, corrige la fecha de esta guía.`,
      ayuda: 'kardex-fecha-entrada'
    })
  }

  return errores
}

/** Un solo texto para mostrar en un toast o un modal. */
export function textoErroresMovimiento(errores, encabezado = '') {
  if (!errores?.length) return ''
  const cuerpo = errores.map(e => `• ${e.mensaje}\n   ${e.comoCorregir}`).join('\n\n')
  return (encabezado ? encabezado + '\n\n' : '') + cuerpo
}

function _dmy(iso) {
  if (!iso) return '—'
  const [a, m, d] = String(iso).slice(0, 10).split('-')
  return d && m && a ? `${d}/${m}/${a}` : iso
}
