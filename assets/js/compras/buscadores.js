// ============================================================================
// compras/buscadores.js — parte de compras.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { convertirVarios } from '../buscador-select.js?v=67'
import { crearItemRapido, etiquetaItem } from '../shared/producto-rapido.js?v=67'

// «＋ Crear "texto" y usar» para productos: crea el item con lo escrito (categoría General, SKU
// automático, unidad = la que ya está elegida en el modal) y lo deja seleccionado.
// Si ya existe uno con ese nombre devuelve el existente (no duplica).
const _crearProductoDesdeTexto = idUnidad => ({
  label: t => `Crear producto "${t}" y usar`,
  onCrear: async texto => {
    const unidad = document.getElementById(idUnidad)?.value || 'UNIDAD'
    const it = await crearItemRapido({ nombre: texto, tipo_item: 'mercaderia', unidad_medida: unidad })
    window.showToast?.(it._existente ? `Ya existía «${it.nombre}»: se usó ese` : `Producto «${it.nombre}» creado`, it._existente ? 'info' : 'success')
    return { value: it.id, label: etiquetaItem(it) }
  }
})

// ============================================================================
// BUSCADORES EN VIVO — selects largos del módulo Compras
// ============================================================================
// Mismos selects que antes, pero con filtrado por texto. El <select> original
// sigue oculto detrás, así que ni las validaciones ni los onchange cambian.
// Se convierten después de que cada select ya tiene sus opciones cargadas.

export function _activarBuscadoresCompras() {
  convertirVarios([
    { id: 'ocProveedor',              placeholder: 'Escribe el nombre o RUC del proveedor...', sinResultados: 'Ningún proveedor coincide',
      alCrearNuevo: { label: 'Registrar proveedor nuevo', onClick: () => window.abrirModalNuevoProveedor?.() } },
    { id: 'nqProveedor',              placeholder: 'Escribe el nombre o RUC del proveedor...', sinResultados: 'Ningún proveedor coincide',
      alCrearNuevo: { label: 'Registrar proveedor nuevo', onClick: () => window.abrirModalNuevoProveedor?.() } },
    { id: 'ngCompra',                 placeholder: 'Escribe el N° de compra o proveedor...',   sinResultados: 'Sin compras pendientes de guía' },
    { id: 'newDetalleCompraProducto', placeholder: 'Escribe el producto o SKU...',             sinResultados: 'Sin productos',
      crearDesdeTexto: _crearProductoDesdeTexto('newDetalleCompraUnidad') },
    { id: 'newDetalleOCProducto',     placeholder: 'Escribe el producto o SKU...',             sinResultados: 'Sin productos',
      crearDesdeTexto: _crearProductoDesdeTexto('newDetalleOCUnidad') },
    { id: 'loteProducto',             placeholder: 'Escribe el producto o SKU...',             sinResultados: 'Sin productos' },
    { id: 'csItem',                    placeholder: 'Escribe el servicio o gasto (ej. Alquiler, Luz)...', sinResultados: 'Sin coincidencias: escribe el nombre y crea uno',
      crearDesdeTexto: {
        label: t => `Crear "${t}" y usar`,
        onCrear: async texto => {
          const it = await crearItemRapido({ nombre: texto, tipo_item: 'servicio', unidad_medida: 'UNIDAD' })
          window.showToast?.(it._existente ? `Ya existía «${it.nombre}»: se usó ese` : `«${it.nombre}» creado`, it._existente ? 'info' : 'success')
          return { value: it.id, label: it.nombre }
        } } },
    { id: 'csCuentaGasto',            placeholder: 'Escribe la cuenta contable...',            sinResultados: 'Sin cuentas',
      alCrearNuevo: { label: 'Nueva cuenta de gasto', onClick: () => import('./cuenta-gasto-nueva.js?v=67').then(() => window.abrirModalCuentaGasto?.()) } }
  ])
}

export function _escCompras(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
