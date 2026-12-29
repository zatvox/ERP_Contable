// ============================================================================
// Qué cuentas pueden usarse para COBRAR y PAGAR  (INC-0003)
// ============================================================================
// La caja efectivo tiene otro tratamiento: sus movimientos viven en Tesorería →
// Libro de caja (arqueo, fondo fijo, custodio). Mezclarla con los cobros y pagos
// formales descuadra el libro y deja operaciones sin respaldo bancario.
//
// NO hizo falta crear una categoría nueva: `bancos.medio` ya existe desde el
// SQL 123 — es NOT NULL, con CHECK ('efectivo','yape','plin','banco') — así que
// el filtro sale solo del dato. Hoy se bloquea únicamente 'efectivo'; si más
// adelante Yape y Plin también deben salir, se agregan a MEDIOS_BLOQUEADOS y
// cambia en los cuatro selectores a la vez.
const MEDIOS_BLOQUEADOS = ['efectivo']

// INC-0010 (2026-12-28): solo la CAJA EFECTIVO queda fuera. Las cajas SCHWARTZ también son
// medio='efectivo' pero sí cobran y pagan. Manda el dato `sin_movimientos` (SQL 233).
// Antes: export const esCajaBloqueada = b => MEDIOS_BLOQUEADOS.includes(String(b?.medio || '').toLowerCase())
export const esCajaBloqueada = b => b?.sin_movimientos ?? /caja\s+efectivo/i.test(b?.nombre || '')

/**
 * Cuentas elegibles para un cobro o un pago.
 * @param {Array} bancos      todas las cuentas
 * @param {number|string} [idActual]  cuenta ya guardada en el registro que se
 *        está editando: se conserva aunque esté bloqueada. Si se filtrara, el
 *        <select> no encontraría su valor, se pondría en la primera opción y al
 *        guardar MOVERÍA el cobro a otra cuenta sin que nadie lo note.
 */
export function cuentasParaCobroPago(bancos, idActual = null) {
  const id = idActual == null ? null : String(idActual)
  return (bancos || []).filter(b =>
    b.activo !== false && (!esCajaBloqueada(b) || (id && String(b.id) === id)))
}

/** Aviso corto para poner debajo del selector. */
export const NOTA_CAJA_FUERA = 'La caja efectivo no se usa para cobrar ni pagar: sus movimientos van en Tesorería → Libro de caja.'

/** ¿Se escondió al menos una cuenta? Sirve para mostrar el aviso solo si aplica. */
export const hayCajaEscondida = (bancos, idActual = null) =>
  (bancos || []).some(b => b.activo !== false && esCajaBloqueada(b) && !(idActual != null && String(b.id) === String(idActual)))
