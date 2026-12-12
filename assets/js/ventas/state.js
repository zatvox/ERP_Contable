// ============================================================================
// ventas/state.js — parte de ventas.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
// Estado compartido entre submódulos (antes eran `let` sueltos en ventas.js).
// Se usa como S.nombre para que cualquier submódulo pueda reasignarlo.
export const S = {
  _packingOrigen: null,   // { id, numero } del PK que se está facturando (2026-09-30)
  // Refacturación en curso (2026-12-12): NV01/letras que esta factura va a
  // saldar por canje. null = factura normal. Ver ventas/refacturacion.js.
  _refacturacion: null,
  _clientes: [],
  _items: [],
  _lotes: [],
  _vendedores: [],
  _ventaLineas: [],
  _ventaLineaEditIdx: null,
  _stockUbic: [],
  _lotesMap: {},
  _tipoVentaActual: 'mercaderia',
  _anticiposVentaDisponiblesCache: [],
  _guiaDespachoLineas: [],
  _guiaDespachoZonasCache: [],
  _guiasDespachoLista: null,
  _guiaDespachoEditId: null,
  // Modo del modal de guía (2026-12-10): 'crear' | 'cabecera' | 'lineas'.
  // Al editar una guía ya emitida se abre en 'cabecera' (líneas en solo
  // lectura, no se mueve stock); el botón "Editar líneas" pasa a 'lineas',
  // que es el flujo pesado de revertir + reaplicar stock/kardex.
  _guiaDespachoModo: 'crear',
  // Map 'loteId|ubicacionId' -> { cantidad, unidades } que la guía EN EDICIÓN
  // ya tiene fuera del almacén. Se acredita al validar stock: esa cantidad ya
  // se descontó cuando se emitió la guía, así que vuelve a estar disponible
  // para ella misma (sin esto, reeditar una guía siempre daba "stock insuficiente").
  _guiaDespachoReservaPropia: null,
}
