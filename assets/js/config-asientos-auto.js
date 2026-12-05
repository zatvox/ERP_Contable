// ============================================================================
// CONFIG-ASIENTOS-AUTO.JS — Los interruptores del motor contable
// ============================================================================
// Un interruptor por módulo. Mientras están en `false`, el ERP registra los
// documentos exactamente como hoy y NO escribe ni un asiento: el módulo de
// Contabilidad funciona en modo espejo (vista previa en los modales y en el
// tab 📒 Apuntes, que calculan sin guardar).
//
// Así se puede construir y validar todo el motor con el sistema en producción,
// sin tocar un solo dato real.
//
// ── CÓMO SE ENCIENDE (el orden importa) ─────────────────────────────────────
//   1. La contadora valida los modelos en Contabilidad → Registro → Diarios.
//   2. Se cierran los meses ya declarados a SUNAT (Contabilidad → Períodos):
//      el candado del período impide que nada reescriba un mes ya presentado.
//   3. Se enciende UN módulo, se registra UN documento real y se revisa su
//      asiento en el tab 📒 Apuntes.
//   4. Recién entonces el siguiente módulo.
//   5. Al final, y una sola vez, la regeneración masiva del histórico desde
//      Contabilidad → Asientos → «Generar / regenerar asientos».
//
// Esto NO es una preferencia de usuario: es un candado a nivel de código, a
// propósito, para que nadie pueda encenderlo por accidente desde una pantalla.
// ============================================================================

/** Ventas: factura, boleta, notas de crédito y débito, anticipos. */
export const ASIENTOS_AUTO_VENTAS_ACTIVO = false

/** Compras: factura de bien y de servicio, recibo por honorarios. */
export const ASIENTOS_AUTO_COMPRAS_ACTIVO = false

/** Almacén: guía de ingreso (valuación) y guía de despacho (costo de ventas). */
export const ASIENTOS_AUTO_ALMACEN_ACTIVO = false

/** Cobranzas y Tesorería: cobros, pagos a proveedor, gastos. */
export const ASIENTOS_AUTO_COBRANZAS_ACTIVO = false

/** true si algún módulo está encendido (lo usan los avisos de pantalla). */
export const ALGUN_ASIENTO_ACTIVO =
  ASIENTOS_AUTO_VENTAS_ACTIVO || ASIENTOS_AUTO_COMPRAS_ACTIVO ||
  ASIENTOS_AUTO_ALMACEN_ACTIVO || ASIENTOS_AUTO_COBRANZAS_ACTIVO
