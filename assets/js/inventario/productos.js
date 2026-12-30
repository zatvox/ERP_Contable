// ============================================================================
// inventario/productos.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=48'
import { empresaTrabajoCtx } from '../supabase-client.js?v=48'
import { nombreEmpresa } from '../empresa.js?v=48'
import { getItems, addItem, updateItem, deleteItem, getItemById, getLotes, getCategorias, getMarcas } from '../supabase-data.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { refrescarBuscador } from '../buscador-select.js?v=48'
import { cargarProductosSelect } from './formularios.js?v=48'
import { renderLotes } from './lotes.js?v=48'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros } from '../shared/buscador-odoo.js?v=48'

// ============================================================================
// PRODUCTOS
// ============================================================================

// Cache para filtros (se llena una sola vez por carga, sin N+1)
let _prodCache = null

async function _cargarDatosProductos(forzar = false) {
  if (_prodCache && !forzar) return _prodCache
  // Una sola consulta por tabla, en paralelo (antes: getLotes por cada producto)
  const [productos, lotes, categorias, marcas] = await Promise.all([
    getItems(), getLotes(), getCategorias(), getMarcas()
  ])
  const catMap = {}, marMap = {}, stockMap = {}, valorMap = {}
  ;(categorias || []).forEach(c => { catMap[c.id] = c.nombre })
  ;(marcas || []).forEach(m => { marMap[m.id] = m.nombre })
  ;(lotes || []).forEach(l => {
    // lotes usa item_id/cantidad, NO product_id/stock (esas columnas no existen en la BD)
    stockMap[l.item_id] = (stockMap[l.item_id] || 0) + (parseFloat(l.cantidad) || 0)
    valorMap[l.item_id] = (valorMap[l.item_id] || 0) + (parseFloat(l.cantidad) || 0) * (parseFloat(l.costo_unitario) || 0)
  })
  _prodCache = { productos: productos || [], categorias: categorias || [], catMap, marMap, stockMap, valorMap }
  return _prodCache
}

// _poblarFiltroCategorias se eliminó: el <select> de categoría ya no existe.
// Categoría ahora es un grupo y un filtro personalizado del buscador, con los
// valores sacados de la propia data (2026-12-24).

// ── Buscador estilo Odoo en Productos (2026-12-24) ──────────────────────────
// Reemplaza buscarProducto + filtroProdCategoria/Stock/Estado. Los defaults
// de siempre (con stock y activos) se mantienen cuando no eliges nada.
let _prodCtx = { stockMap: {}, valorMap: {}, catMap: {}, marMap: {} }

const FILTROS_PRODUCTOS = [
  { key: 'con_stock', label: 'Con stock',  grupo: 'stock' },
  { key: 'sin_stock', label: 'Sin stock',  grupo: 'stock' },
  { key: 'activo',   label: 'Activos',    grupo: 'estado', sep: true },
  { key: 'inactivo', label: 'Inactivos',  grupo: 'estado' },
  { key: 'sin_cat',   label: 'Sin categoría', grupo: 'faltan', sep: true },
  { key: 'sin_marca', label: 'Sin marca',     grupo: 'faltan' },
  { key: 'sin_desc',  label: 'Sin descripción', grupo: 'faltan' }
]

const GRUPOS_PRODUCTOS = [
  { key: 'categoria', label: 'Categoría', valor: p => _prodCtx.catMap[p.categoria_id] || '(sin categoría)' },
  { key: 'marca',     label: 'Marca',     valor: p => _prodCtx.marMap[p.marca_id] || '(sin marca)' },
  { key: 'estado',    label: 'Estado',    valor: p => p.activo ? 'Activo' : 'Inactivo' },
  { key: 'unidad',    label: 'Unidad de medida', valor: p => p.unidad_medida || '-' }
]

const CAMPOS_PRODUCTOS = [
  ...GRUPOS_PRODUCTOS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'sku',    label: 'SKU',    valor: p => p.sku || '' },
  { key: 'nombre', label: 'Nombre', valor: p => p.nombre || '' },
  { key: 'desc',   label: 'Descripción', valor: p => p.descripcion || '' },
  { key: 'stock',  label: 'Stock total',      valor: p => String(_prodCtx.stockMap[p.id] ?? '') },
  { key: 'valor',  label: 'Valor inventario', valor: p => String(_prodCtx.valorMap[p.id] ?? '') }
]

function _testFiltroProd(p, key) {
  const stock = _prodCtx.stockMap[p.id] || 0
  switch (key) {
    case 'con_stock': return stock > 0
    case 'sin_stock': return stock <= 0
    case 'activo':    return !!p.activo
    case 'inactivo':  return !p.activo
    case 'sin_cat':   return !p.categoria_id
    case 'sin_marca': return !p.marca_id
    case 'sin_desc':  return !String(p.descripcion || '').trim()
    default: return true
  }
}

function _montarBuscadorProductos(productos) {
  montarBuscadorOdoo('productosBuscadorHost', {
    id: 'productos',
    placeholder: 'Buscar por nombre, SKU o descripción...',
    filtros: FILTROS_PRODUCTOS,
    grupos: GRUPOS_PRODUCTOS,
    campos: CAMPOS_PRODUCTOS,
    valoresDe: (key) => {
      const def = CAMPOS_PRODUCTOS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const p of (productos || [])) { const v = def.valor(p); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.aplicarFiltrosProductos()
  })
}

const _prodGruposAbiertos = new Set()

function _productosHtmlAgrupado(lista, claves, filaHTML) {
  const defs = claves.map(k => GRUPOS_PRODUCTOS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(p => filaHTML(p)).join('')
    const mapa = new Map()
    for (const p of filas) {
      const k = String(def.valor(p) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(p)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _prodGruposAbiertos.has(clave)
      // Stock POR UNIDAD DE MEDIDA: el catálogo mezcla KG y UND, y una sola
      // cifra juntándolos no significa nada (2026-12-24). El valor de
      // inventario sí se suma: está todo en soles.
      const porUni = {}
      for (const p of hijas) {
        const u = p.unidad_medida || '—'
        porUni[u] = (porUni[u] || 0) + (_prodCtx.stockMap[p.id] || 0)
      }
      const _todas = Object.entries(porUni).sort((a, b) => b[1] - a[1])
      const _conSaldo = _todas.filter(([, v]) => Math.abs(v) > 0.0001)
      const entradas = _conSaldo.length ? _conSaldo : _todas.slice(0, 1)
      const valor = hijas.reduce((t, p) => t + (_prodCtx.valorMap[p.id] || 0), 0)
      const mezcla = entradas.length > 1
      out += `<tr class="vg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._prodToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="5" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_escProd(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length} producto${hijas.length === 1 ? '' : 's'})</span>
        </td>
        <td style="text-align:center; white-space:nowrap;" title="Stock total del grupo, desglosado por unidad de medida">${entradas.map(([u, v]) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${_escProd(u)}`).join('<br>')}</td>
        <td>S/. ${valor.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td></td><td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._prodToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _prodGruposAbiertos.has(clave) ? _prodGruposAbiertos.delete(clave) : _prodGruposAbiertos.add(clave)
  window.aplicarFiltrosProductos()
}

export async function renderProductos(forzar = false) {
  try {
    const container = document.getElementById('tabla-productos')
    if (!container) return

    const { productos, categorias, catMap, marMap, stockMap, valorMap } = await _cargarDatosProductos(forzar)
    _prodCtx = { stockMap, valorMap, catMap, marMap }
    _montarBuscadorProductos(productos)
    const est = estadoBuscador('productos')
    const fBusqueda = String(est.texto || '').trim().toLowerCase()
    // Defaults de siempre cuando no eliges nada en ese bloque: con stock y activos.
    const tocaStock  = est.filtros.some(k => k === 'con_stock' || k === 'sin_stock')
    const tocaEstado = est.filtros.some(k => k === 'activo' || k === 'inactivo')
    let filtrados = productos.filter(p => {
      if (!tocaStock && (stockMap[p.id] || 0) <= 0) return false
      if (!tocaEstado && !p.activo) return false
      return true
    })
    filtrados = aplicarFiltros('productos', filtrados, (p, k) => _testFiltroProd(p, k))
    if (fBusqueda) filtrados = filtrados.filter(p => `${p.nombre || ''} ${p.sku || ''} ${p.descripcion || ''}`.toLowerCase().includes(fBusqueda))
    const fStock = tocaStock ? '' : 'con'
    const fCat = ''

    if (filtrados.length === 0) {
      // MULTIEMPRESA: `items` es catálogo COMPARTIDO por las 3 empresas, pero
      // el stock sale de `lotes`, que sí tiene dueño. En una empresa sin lotes
      // el filtro "Con stock" deja la tabla muda y parece que el catálogo no
      // existe. Aquí se dice en voz alta qué pasó y se ofrece la salida.
      const soloPorStock = fStock === 'con' && !fCat && !fBusqueda && productos.length > 0
      container.innerHTML = soloPorStock
        ? `<div style="text-align:center; padding:28px 20px; color:var(--text-secondary); line-height:1.6;">
             <div style="font-size:1.6rem; margin-bottom:6px;">📦</div>
             <strong style="color:var(--text-primary);">${productos.length} productos en el catálogo</strong><br>
             El catálogo de productos es <strong>compartido</strong> por todas las empresas,
             pero ninguno tiene stock en <strong>${_escProd(nombreEmpresa(empresaTrabajoCtx()))}</strong>.<br>
             <small>El stock nace de los lotes, y los lotes son de cada empresa.</small><br>
             <button class="btn btn-secondary btn-small" style="margin-top:12px;"
                     onclick="window._prodVerTodos()">Ver todos los productos</button>
           </div>`
        : '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin productos que coincidan con los filtros</p>'
      return
    }

    let html = `
      <table>
        <thead>
          <tr>
            <th>SKU</th>
            <th>Nombre</th>
            <th>Descripción</th>
            <th>Categoría</th>
            <th>Marca</th>
            <th>Stock Total</th>
            <th>Valor Inventario</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
    `

    // Una fila <tr>. Separada para reusarla al agrupar (2026-12-24).
    const _prodFilaHTML = (prod) => {
      const stockTotal = stockMap[prod.id] || 0
      const valorTotal = valorMap[prod.id] || 0
      const estado = prod.activo ? 'Activo' : 'Inactivo'
      const badgeClass = prod.activo ? 'badge-success' : 'badge-secondary'

      return `
        <tr>
          <td><strong>${prod.sku}</strong></td>
          <td>${prod.nombre}</td>
          <td>${prod.descripcion || '-'}</td>
          <td>${catMap[prod.categoria_id] || '-'}</td>
          <td>${marMap[prod.marca_id] || '-'}</td>
          <td style="text-align: center; font-weight: bold;">${stockTotal.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
          <td>S/. ${valorTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td><span class="badge ${badgeClass}">${estado}</span></td>
          <td>
            <button class="btn btn-small btn-secondary" onclick="window.editarProducto(${prod.id})">Editar</button>
            <button class="btn btn-small btn-danger" onclick="window.eliminarProducto(${prod.id})">Eliminar</button>
          </td>
        </tr>
      `
    }

    html += est.grupos.length
      ? _productosHtmlAgrupado(filtrados, est.grupos, _prodFilaHTML)
      : filtrados.map(_prodFilaHTML).join('')

    html += '</tbody></table>'
    container.innerHTML = html
  } catch (error) {
    console.error('Error en renderProductos:', error)
    showToast('Error al cargar productos', 'danger')
  }
}

window.aplicarFiltrosProductos = async function () {
  await renderProductos()  // usa cache, solo re-filtra
}

// ID del producto en edición (null = modo crear)
let _prodEditandoId = null

function _leerFormProducto() {
  return {
    nombre: document.getElementById('prodNombre')?.value || '',
    sku: document.getElementById('prodSKU')?.value || '',
    unidad_medida: document.getElementById('prodUnidadMedida')?.value || '',
    descripcion: document.getElementById('prodDescripcion')?.value || '',
    categoria_id: parseInt(document.getElementById('prodCategoria')?.value || 0) || null,
    marca_id: parseInt(document.getElementById('prodMarca')?.value || 0) || null,
    tipo_item: 'mercaderia',
    activo: document.getElementById('prodActivo')?.value === 'true'
  }
}

function _resetModalProducto() {
  _prodEditandoId = null
  const titulo = document.getElementById('modalProductoTitle')
  if (titulo) titulo.textContent = 'Nuevo Producto'
  const form = document.getElementById('formNewProducto')
  if (form) form.reset()
  refrescarBuscador('prodCategoria'); refrescarBuscador('prodMarca')   // form.reset() no avisa al buscador
}

window.abrirModalNuevoProducto = function () {
  _resetModalProducto()
  window.openModal('modal-nuevo-producto')
}

window.guardarProducto = async function () {
  try {
    const user = await getCurrentUser()
    if (!user) {
      showToast('Usuario no autenticado', 'danger')
      return
    }

    const prod = _leerFormProducto()  // sin 'id': la columna es GENERATED ALWAYS

    if (!prod.nombre) {
      showToast('Complete campos requeridos', 'warning')
      return
    }
    // SKU vacío: en alta lo arma la BD (CCCMM-NNNN, SQL 239); en edición se conserva el actual.
    prod.sku = String(prod.sku || '').trim()
    if (!prod.sku) { if (_prodEditandoId) delete prod.sku; else prod.sku = null }

    if (_prodEditandoId) {
      await updateItem(_prodEditandoId, prod)
      showToast('Producto actualizado', 'success')
    } else {
      await addItem(prod)
      showToast('Producto creado exitosamente', 'success')
    }

    window.closeModal('modal-nuevo-producto')
    _resetModalProducto()
    await renderProductos(true)
    await cargarProductosSelect()
  } catch (error) {
    console.error('Error en guardarProducto:', error)
    showToast('Error al guardar producto', 'danger')
  }
}

window.editarProducto = async function (prodId) {
  try {
    const prod = await getItemById(prodId)
    if (!prod) return

    // Columnas reales: nombre, sku, descripcion, unidad_medida, categoria_id, marca_id, activo
    document.getElementById('prodNombre').value = prod.nombre || ''
    document.getElementById('prodSKU').value = prod.sku || ''
    document.getElementById('prodUnidadMedida').value = prod.unidad_medida || ''
    document.getElementById('prodDescripcion').value = prod.descripcion || ''
    document.getElementById('prodCategoria').value = prod.categoria_id || ''
    document.getElementById('prodMarca').value = prod.marca_id || ''
    refrescarBuscador('prodCategoria'); refrescarBuscador('prodMarca')
    document.getElementById('prodActivo').value = prod.activo ? 'true' : 'false'

    _prodEditandoId = prodId
    const titulo = document.getElementById('modalProductoTitle')
    if (titulo) titulo.textContent = `Editar Producto #${prodId}`
    window.openModal('modal-nuevo-producto')
  } catch (error) {
    console.error('Error en editarProducto:', error)
    showToast('Error al editar producto', 'danger')
  }
}

window.eliminarProducto = async function (prodId) {
  try {
    if (!confirm('¿Estás seguro de que deseas eliminar este producto?')) return

    await deleteItem(prodId)
    showToast('Producto eliminado', 'success')
    await renderProductos(true)
    await renderLotes(true)
    await cargarProductosSelect()
  } catch (error) {
    console.error('Error en eliminarProducto:', error)
    showToast('Error al eliminar producto', 'danger')
  }
}


/** Quita el filtro de stock y repinta — el catálogo compartido sí está ahí. */
window._prodVerTodos = function () {
  // El <select> de stock ya no existe: se marcan los dos filtros del buscador
  // (con y sin stock), que juntos equivalen a "todos" — mismo efecto que
  // dejaba el select vacío (2026-12-24).
  const bo = document.getElementById('bo-panel-productos')
  for (const k of ['con_stock', 'sin_stock']) {
    const est = estadoBuscador('productos')
    if (!est.filtros.includes(k)) bo?.querySelector(`[data-bo-f="${k}"]`)?.click()
  }
  if (typeof window.aplicarFiltrosProductos === 'function') window.aplicarFiltrosProductos()
  else renderProductos(false)
}

function _escProd(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
