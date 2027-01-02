// ============================================================================
// inventario/init.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { registrarColumnas } from '../col-menu.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { initModuleNavDropdowns, initSubtabs } from '../main.js?v=67'
import { renderConfiguracionTab, aplicarPreferenciasVista } from '../config-modulo.js?v=67'
import { convertirVarios } from '../buscador-select.js?v=67'
import { renderAlmacenes } from './almacenes-zonas.js?v=67'
import { renderCategorias, renderMarcas } from './catalogos.js?v=67'
import { categoriaPorNombre, marcaPorNombre } from '../shared/producto-rapido.js?v=67'
import { cargarCategoriasSelect, cargarMarcasSelect, cargarProductosSelect } from './formularios.js?v=67'
import { renderHistorialMovimientos } from './historial-movimientos.js?v=67'
import { renderKardex } from './kardex.js?v=67'
import { renderLotes } from './lotes.js?v=67'
import './partidas.js?v=67'  // tabla legacy `partidas` — ya no tiene tab (ver Familias y atributos › Partidas)
import { renderFamilias } from './familias.js?v=67'
import { renderProductos } from './productos.js?v=67'
import '../shared/importar-maestros.js?v=67'   // expone window.abrirModalImportarMaestros
import { construirReporteInv, renderReportePartidas } from './reportes.js?v=67'

registrarColumnas('lotes', [
  { key: 'empresa',        label: 'Empresa' },
  { key: 'numero_lote',    label: 'Lote' },
  { key: 'partida',        label: 'Partida' },
  { key: 'codigo',         label: 'Código' },
  { key: 'producto',       label: 'Producto' },
  { key: 'stock',          label: 'Stock' },
  { key: 'unidad',         label: 'Unidad' },
  { key: 'unidades',       label: 'N° Unidades' },
  { key: 'peso_unidad',    label: 'Peso/Unidad' },
  { key: 'costo_unit',     label: 'Costo Unit.' },
  { key: 'costo_total',    label: 'Costo Total Lote' },
  { key: 'costo_cif',      label: 'Costo CIF / factura' },
  { key: 'costo_real',     label: 'Costo real (contable)' },
  { key: 'costo_comercial', label: 'Costo comercial' },
  { key: 'vencimiento',    label: 'Vencimiento' },
  { key: 'dias_restantes', label: 'Días Restantes' }
])

registrarColumnas('resumen-stock', [
  { key: 'sku',             label: 'SKU' },
  { key: 'producto',        label: 'Producto' },
  { key: 'categoria',       label: 'Categoría' },
  { key: 'lotes',           label: 'N° Lote' },
  { key: 'stock_total',     label: 'Stock Total' },
  { key: 'total_unidades',  label: 'Total Unidades' },
  { key: 'costo_promedio',  label: 'Costo Promedio Unit.' },
  { key: 'valor_total',     label: 'Valor Total Inventario' },
  { key: 'stock_critico',   label: 'Stock Crítico' },
  { key: 'acciones',        label: 'Acciones' }
])

registrarColumnas('stock-zonas', [
  { key: 'sel',       label: 'Seleccionar' },
  { key: 'empresa',   label: 'Empresa' },
  { key: 'codigo',    label: 'Código' },
  { key: 'producto',  label: 'Producto' },
  { key: 'categoria', label: 'Categoría' },
  { key: 'lote',      label: 'N° Lote' },
  { key: 'marca',     label: 'Marca' },
  { key: 'zona',      label: 'Almacén — Zona' },
  { key: 'cantidad',  label: 'Cantidad' },
  { key: 'unidades',  label: 'Unidades' },
  { key: 'peso_unidad', label: 'Peso/Unidad' },
  { key: 'moneda',    label: 'Moneda' },
  { key: 'tc',        label: 'T.C.' },
  { key: 'costo_orig', label: 'Costo Orig.' },
  { key: 'costo',     label: 'Costo S/.' },
  { key: 'total_orig', label: 'Costo Total Orig.' },
  { key: 'total_soles', label: 'Costo Total S/.' },
  { key: 'acciones',  label: 'Acciones' }
])

registrarColumnas('stock-partida', [
  { key: 'partida',       label: 'Partida' },
  { key: 'sku',           label: 'SKU' },
  { key: 'producto',      label: 'Producto' },
  { key: 'lotes',         label: 'N° Lotes' },
  { key: 'cantidad',      label: 'Cantidad Total' },
  { key: 'costo_prom',    label: 'Costo Promedio' },
  { key: 'valor',         label: 'Valor Total' },
  { key: 'zonas',         label: 'Zona(s)' }
])

registrarColumnas('historial-movimientos', [
  { key: 'empresa',      label: 'Empresa' },
  { key: 'fecha',        label: 'Fecha' },
  { key: 'documento',    label: 'N° Documento' },
  { key: 'docReferencia', label: 'Doc. Referencia' },
  { key: 'contacto',     label: 'Contacto' },
  { key: 'producto',     label: 'Producto' },
  { key: 'lote',        label: 'Lote' },
  { key: 'tipo',        label: 'Tipo' },
  { key: 'desde',       label: 'Desde' },
  { key: 'a',           label: 'A' },
  { key: 'cantidad',    label: 'Cantidad' },
  { key: 'unidades',    label: 'Unidades' }
])

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const user = await getCurrentUser()
    const userDisplay = document.getElementById('userDisplay')
    if (userDisplay && user) {
      userDisplay.textContent = user.nombre || user.email
    }

    const loteUsuario = document.getElementById('loteUsuario')
    if (loteUsuario && user) {
      loteUsuario.value = user.email
    }

    aplicarPreferenciasVista('inventario')
    initTabsInventario()
    // Selects con muchos productos/lotes: buscador con filtrado en vivo.
    convertirVarios([
      { id: 'loteProducto',    placeholder: 'Escribe el producto o SKU...', sinResultados: 'Sin productos' },
      // 2026-12-28 · Categoría y Marca se crean al escribir (sin salir del modal de producto)
      { id: 'prodCategoria',   placeholder: 'Escribe o elige la categoría...', sinResultados: 'Sin categorías',
        crearDesdeTexto: { label: t => `Crear categoría "${t}" y usar`, onCrear: categoriaPorNombre } },
      { id: 'prodMarca',       placeholder: 'Escribe o elige la marca...',     sinResultados: 'Sin marcas',
        crearDesdeTexto: { label: t => `Crear marca "${t}" y usar`, onCrear: marcaPorNombre } },
      { id: 'partProducto',    placeholder: 'Escribe el producto o SKU...', sinResultados: 'Sin productos' },
      { id: 'tdProducto',      placeholder: 'Escribe el producto...',       sinResultados: 'Sin productos en esa zona' },
      { id: 'tdLote',          placeholder: 'Escribe el N° de lote...',     sinResultados: 'Sin lotes disponibles' },
      { id: 'tiZonaOrigen',    placeholder: 'Escribe el almacén o zona...', sinResultados: 'Sin zonas' },
      { id: 'tiZonaDestino',   placeholder: 'Escribe el almacén o zona...', sinResultados: 'Sin zonas' },
      { id: 'ajusteKardexItem', placeholder: 'Nombre, SKU o marca...', sinResultados: 'Sin ítems' },
      { id: 'ajusteKardexLote', placeholder: 'N° de lote...',            sinResultados: 'Sin lotes' },
      { id: 'ajusteKardexNLProveedor', placeholder: 'Escribe el proveedor...', sinResultados: 'Sin proveedores' },
      { id: 'ajusteKardexNLPartida',   placeholder: 'Escribe la partida...',   sinResultados: 'Sin partidas' },
      { id: 'zonaAlmacen',     placeholder: 'Escribe el almacén...',        sinResultados: 'Sin almacenes' }
    ])
    await cargarProductosSelect()
    await cargarCategoriasSelect()
    await cargarMarcasSelect()
    await renderProductos()
  } catch (error) {
    console.error('Error en DOMContentLoaded:', error)
    showToast('Error al cargar el módulo de inventario', 'danger')
  }
})

function initTabsInventario() {
  const btns = document.querySelectorAll('#inventarioTabs .tab-btn')
  const contents = document.querySelectorAll('.tab-content')

  btns.forEach(btn => {
    btn.addEventListener('click', async () => {
      const tab = btn.getAttribute('data-tab')

      btns.forEach(b => b.classList.remove('active'))
      contents.forEach(c => c.classList.remove('active'))

      btn.classList.add('active')
      const tabContent = document.getElementById(`tab-${tab}`)
      if (tabContent) {
        tabContent.classList.add('active')
      }

      if (tab === 'productos')  await renderProductos()
      if (tab === 'lotes')      await renderLotes()
      if (tab === 'resumen') await window.renderResumenStockUnificado()
      if (tab === 'atributos')  await _renderSubtabAtributos()
      if (tab === 'kardex')     await renderKardex()
      // 2026-12-28: Historial de Movimientos y Kardex Valorizado se fusionaron
      // en un solo tab «Kardex» (misma tabla `kardex`, una sola vista). El
      // botón del tab viejo ya no existe; este alias queda por si algún enlace
      // guardado apunta todavía a #historial.
      if (tab === 'historial')  await renderKardex()
      if (tab === 'reportes-gerenciales') {
        const activo = document.querySelector('#inv-subtabs-reportes .subtab.active')?.getAttribute('data-sub') || 'repi-valorizacion'
        await construirReporteInv(activo)
      }
      if (tab === 'configuracion') {
        // Configuración tiene sus propios subtabs (General / Almacenes) —
        // se carga el que esté activo en ese momento.
        const activo = document.querySelector('#inv-subtabs-config .subtab.active')?.getAttribute('data-sub') || 'cfg-general'
        if (activo === 'cfg-general') renderConfiguracionTab('inventario', 'cfg-general')
        if (activo === 'cfg-almacenes') await renderAlmacenes()
      }
    })
  })

  initSubtabs('#inv-subtabs-reportes', (panel) => construirReporteInv(panel))

  // Familias y atributos (2026-10-05): Familias · Categorías · Marcas ·
  // Partidas en subtabs internos de un solo botón del menú Catálogo.
  initSubtabs('#inv-subtabs-atributos', () => _renderSubtabAtributos())

  // Resumen Stock: ya no son 2 subtabs con 2 tablas — es una sola tabla-vista
  // con un botón de agrupamiento (window.setModoResumenStock), ver bloque
  // "RESUMEN DE STOCK" más abajo.

  // Subtabs de Configuración: General (parámetros del módulo) y Almacenes
  // (estructura física de almacenes/zonas — antes vivía como tab aparte del
  // menú principal, se movió aquí por ser configuración, no operación diaria).
  initSubtabs('#inv-subtabs-config', async (panel) => {
    if (panel === 'cfg-general') renderConfiguracionTab('inventario', 'cfg-general')
    if (panel === 'cfg-almacenes') await renderAlmacenes()
  })

  // Convierte la fila de tabs (ahora agrupada en dropdowns dentro del header)
  // en un submenú desplegable estilo Odoo. No reemplaza el listener de arriba,
  // solo agrega abrir/cerrar y resaltar el grupo activo.
  initModuleNavDropdowns('#inventarioTabs')
}

async function _renderSubtabAtributos() {
  const activo = document.querySelector('#inv-subtabs-atributos .subtab.active')?.getAttribute('data-sub') || 'atr-familias'
  if (activo === 'atr-familias')   await renderFamilias()
  if (activo === 'atr-categorias') await renderCategorias()
  if (activo === 'atr-marcas')     await renderMarcas()
  if (activo === 'atr-partidas')   await renderReportePartidas()
}
