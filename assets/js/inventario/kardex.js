// ============================================================================
// inventario/kardex.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getItems, getLotes, getLotesByItemId, getAlmacenes, getUbicaciones, getKardexByItem, getKardex, getTiposCambio, getVentas, getCompras, getContacts } from '../supabase-data.js?v=48'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros } from '../shared/buscador-odoo.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { supabase } from '../supabase-client.js?v=48'
import { badgeEmpresa, textoEmpresa, esMultiEmpresaActiva } from '../empresa.js?v=48'
import { convertirEnBuscador } from '../buscador-select.js?v=48'
import { _escInv } from './ajuste-inventario.js?v=48'

// ============================================================================
// KARDEX VALORIZADO (Método Promedio Ponderado)
// ============================================================================

export async function renderKardex() {
  try {
    // Items en vivo (no de una foto vieja) — mismo estándar que el resto del
    // sistema: refrescar la fuente de datos justo antes de poblar el select.
    const [items, zonas, almacenes] = await Promise.all([getItems(true), getUbicaciones(), getAlmacenes()])
    const container = document.getElementById('content-kardex')
    if (!container) return

    // Select real convertido a buscador (convertirEnBuscador), mismo
    // componente que Ventas/Compras — reemplaza el datalist nativo que tenía
    // antes (funcionaba, pero sin resaltado de coincidencias, sin botón de
    // limpiar y con estilo inconsistente entre navegadores).
    const itemsOrdenados = items
      .slice()
      .sort((a, b) => (a.nombre || a.name || '').localeCompare(b.nombre || b.name || ''))
    const opcionesHtml = itemsOrdenados.map(i => {
      const label = `${i.codigo || i.sku ? '(' + (i.codigo || i.sku) + ') ' : ''}${i.nombre || i.name}`
      return `<option value="${i.id}">${label}</option>`
    }).join('')

    // Opciones de zona (Almacén — Zona) para los filtros "Desde"/"A" —
    // incluye las zonas virtuales Partners/Customers y Partners/Vendors, que
    // ya son filas normales de `ubicaciones` (así el filtro también sirve
    // para ver solo las entradas/salidas hacia/desde afuera del almacén).
    // Header en dos filas: título + acciones arriba (space-between), y
    // filtros abajo en 2 filas de 3 columnas fijas (buscador/lote/tipo arriba,
    // desde/a/mes abajo) — antes era un grid auto-fit de 1 sola fila con 6
    // campos, que reordenaba todo según el ancho disponible. Los botones de
    // lote/tipo usan .filtro-selectlike (mismo look que los <select> de al
    // lado) en vez de .btn-secondary, para que se vean como parte de la
    // barra de filtros y no como un botón de acción suelto.
    container.innerHTML = `
      <div class="col-menu card-corner-menu" id="kardexColMenu">
        <button type="button" class="card-menu-btn" onclick="window.toggleMenuColumnasKardex(event)" title="Elegir qué columnas mostrar">⋮</button>
        <div class="col-menu-dropdown" id="kardexColMenuDropdown"></div>
      </div>
      <div class="card-header" style="flex-direction:column; align-items:stretch; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; padding-right:34px;">
          <h3 class="card-title">Kardex</h3>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button class="btn btn-secondary btn-small" onclick="window.abrirModalAjusteKardex()">+ Ajuste Inventario</button>
            <div class="col-menu menu-tuerca">
              <button type="button" class="card-menu-btn" onclick="event.stopPropagation(); this.parentElement.classList.toggle('open')" title="Más acciones">⚙️</button>
              <div class="col-menu-dropdown">
                <label style="font-weight:600; color:var(--text-secondary); cursor:default; font-size:0.78rem; text-transform:uppercase; letter-spacing:.04em;">Vista de cantidades</label>
                <label onclick="window._kardexSetModo('separada')"><input type="radio" name="kardexModoCant" ${_kardexModoCant() === 'separada' ? 'checked' : ''}> Entrada / Salida por separado <small style="color:var(--text-secondary);">(sin signo)</small></label>
                <label onclick="window._kardexSetModo('combinada')"><input type="radio" name="kardexModoCant" ${_kardexModoCant() === 'combinada' ? 'checked' : ''}> Una columna combinada <small style="color:var(--text-secondary);">(con + y −)</small></label>
                <label style="border-top:1px solid var(--border-color); margin-top:4px; padding-top:6px;" onclick="this.closest('.col-menu').classList.remove('open'); window.exportarKardexExcel()">📊 Exportar Excel <small style="color:var(--text-secondary);">(seleccionadas o todas)</small></label>
              </div>
            </div>
          </div>
        </div>
        <!-- 2026-12-29: el selector de producto se eliminó. Eran DOS
             buscadores en la misma pantalla: para filtrar por producto se usa
             el buscador Odoo (campo «Producto» o «Agrupar por»), igual que
             para todo lo demás. El tab muestra el kardex completo por defecto. -->
        <div id="kardexBuscadorHost" style="margin:0 -16px -10px; border-top:1px solid var(--border-color);"></div>
      </div>
      <div id="kardex-body" style="padding:10px;">
        <p style="text-align:center; color:var(--text-secondary);">Cargando kardex...</p>
      </div>
    `
    // Los multiselect de Lote y Tipo se reemplazaron por el buscador (2026-12-24).
    // El tab ya no espera a que elijas producto: pinta el kardex completo.
    window.cargarKardex()
  } catch (e) {
    console.error('renderKardex:', e)
    showToast('Error al cargar kardex', 'danger')
  }
}

// ============================================================================
// KARDEX — Tipos de movimiento. Los multiselect de Lote y Tipo que vivían aquí
// se eliminaron el 2026-12-24: ahora son filtros del buscador estilo Odoo
// (shared/buscador-odoo.js), que además agrupa y guarda favoritos. Esta lista
// la siguen usando los filtros y los grupos del buscador.
// ============================================================================
const KARDEX_TIPOS_MOV = [
  { value: 'entrada', label: 'Entrada (compra)' },
  { value: 'salida', label: 'Salida (venta)' },
  { value: 'traslado_interno', label: 'Traslado interno' },
  { value: 'ajuste_entrada', label: 'Ajuste — entrada' },
  { value: 'ajuste_salida', label: 'Ajuste — salida' }
]

// Cierra el menú .col-menu de Columnas al hacer click fuera. Antes servía
// también a los multiselect de Lote y Tipo, que ya no existen (2026-12-24).
if (!window._kardexMenusListener) {
  window._kardexMenusListener = true
  document.addEventListener('click', (ev) => {
    document.querySelectorAll('.col-menu.open').forEach(menu => {
      if (!menu.contains(ev.target)) menu.classList.remove('open')
    })
  })
}

let _kardexOrdenFecha = 'asc' // 'asc' | 'desc' — se conserva entre recargas hasta que el usuario haga click en el header

// Ojo: NO se usa `new Date(fecha).toLocaleDateString()` acá — `fecha` viene
// como 'AAAA-MM-DD' (fecha sin hora) de Supabase, y JS la interpreta como
// medianoche UTC; en un huso horario negativo (Perú, UTC-5) eso muestra el
// día ANTERIOR al convertir a hora local (23/08 se veía como 22/08). Se
// parsea el string directo, sin pasar por Date, para evitar ese corrimiento.
export function _fechaDDMMAAAA(fechaISO) {
  if (!fechaISO) return '-'
  const m = String(fechaISO).match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : fechaISO
}

/** Invierte el orden de la tabla por fecha y vuelve a pintar (sin re-pedir datos, ya están cargados en pantalla). */
window.ordenarKardexPorFecha = function () {
  _kardexOrdenFecha = _kardexOrdenFecha === 'asc' ? 'desc' : 'asc'
  window.cargarKardex()
}

// ============================================================================
// KARDEX — Menú de columnas mostrar/ocultar (persistido en localStorage)
// ============================================================================
// Cada <th>/<td> de la tabla lleva un atributo data-col="clave" — ocultar una
// columna solo pone display:none en esas celdas (la tabla no usa
// table-layout:fixed, así que el resto se reacomoda solo, sin huecos ni
// desbordes). El estado se guarda por navegador, no por usuario del sistema.
const KARDEX_COLS_KEY = 'kardexColumnasVisibles'

function _kardexColDefs() {
  return [
    { key: 'sel',        label: 'Seleccionar' },
    { key: 'empresa',    label: 'Empresa' },
    { key: 'id',         label: 'ID' },
    { key: 'fecha',      label: 'Fecha' },
    { key: 'tipo',       label: 'Tipo Movimiento' },
    { key: 'concepto',   label: 'Concepto' },
    { key: 'contacto',   label: 'Contacto' },
    { key: 'packing',    label: 'Packing' },
    { key: 'producto',   label: 'Producto' },
    { key: 'numdoc',     label: 'N° Documento' },
    { key: 'docref',     label: 'Doc. Referencia' },
    { key: 'lote',       label: 'Lote' },
    { key: 'desde',      label: 'Desde' },
    { key: 'a',          label: 'A' },
    // Vista SEPARADA (entrada/salida sin signo) — ver _kardexModoCant()
    { key: 'entrada',    label: 'Entrada',     modo: 'separada' },
    { key: 'salida',     label: 'Salida',      modo: 'separada' },
    { key: 'unidentrada', label: 'Unid. Entrada', modo: 'separada' },
    { key: 'unidsalida',  label: 'Unid. Salida',  modo: 'separada' },
    // Vista COMBINADA (una columna con + y −)
    { key: 'cantidad',   label: 'Cantidad',    modo: 'combinada' },
    { key: 'unidades',   label: 'Unidades',    modo: 'combinada' },
    { key: 'costounit',  label: 'Costo Unit. S/' },
    { key: 'costototal', label: 'Valorizado S/' },
    { key: 'saldocant',  label: 'Saldo Cant.' },
    { key: 'saldovalor', label: 'Saldo Valor' },
    { key: 'tc',         label: 'T.C.' },
    { key: 'costoorig',  label: 'Costo origen' },
    { key: 'acciones',   label: 'Acciones' }
  ]
}

// Modo de las columnas de cantidad, elegido por el usuario en la tuerca:
//   'separada'  — Entrada / Salida y Unid. Entrada / Unid. Salida, SIN signo
//                 (cada columna ya dice la dirección). Es el kardex clásico.
//   'combinada' — una sola columna Cantidad y otra Unidades, CON + y −.
// No es una preferencia de columnas sueltas: elegir un modo apaga las
// columnas del otro, por eso vive en su propia clave y manda sobre lo
// guardado en el menú ⋮.
const KARDEX_MODO_KEY = 'zv_kardex_modo_cantidades'
export function _kardexModoCant() {
  const v = localStorage.getItem(KARDEX_MODO_KEY)
  return v === 'combinada' ? 'combinada' : 'separada'
}

function _kardexColsVisibles() {
  let guardado = {}
  try { guardado = JSON.parse(localStorage.getItem(KARDEX_COLS_KEY) || '{}') } catch { guardado = {} }
  const cols = {}
  const modo = _kardexModoCant()
  for (const c of _kardexColDefs()) cols[c.key] = guardado[c.key] !== false // todas visibles por defecto
  // El modo manda: las columnas del modo contrario se apagan aunque el menú
  // ⋮ las tenga marcadas, y las del modo activo se respetan tal cual.
  for (const c of _kardexColDefs()) if (c.modo && c.modo !== modo) cols[c.key] = false
  // T.C. y Costo origen son referencia de auditoría: ocultas por defecto para
  // no ensanchar la tabla del día a día (se activan en el menú ⋮).
  for (const k of ['tc', 'costoorig']) if (!(k in guardado)) cols[k] = false
  // Empresa (2026-10-31): visible sola con 2+ empresas; la elección manual se guarda por modo
  const kEmp = `empresa@${esMultiEmpresaActiva() ? 'multi' : 'uno'}`
  cols.empresa = (kEmp in guardado) ? guardado[kEmp] !== false : esMultiEmpresaActiva()
  return cols
}

function _kardexColStyle(cols, key) {
  return cols[key] ? '' : ' style="display:none;"'
}

// Pinta los checkboxes del menú desplegable (una sola vez; los toggles luego
// solo tocan display, no vuelven a pintar la tabla).
function _pintarMenuColumnasKardex() {
  const dd = document.getElementById('kardexColMenuDropdown')
  if (!dd) return
  const cols = _kardexColsVisibles()
  dd.innerHTML = _kardexColDefs().map(c => `
    <label><input type="checkbox" data-colkey="${c.key}" ${cols[c.key] ? 'checked' : ''} onchange="window._toggleColumnaKardex('${c.key}', this.checked)"> ${c.label}</label>
  `).join('')
}

// Texto y color de una celda en vista combinada.
function _kardexComb(m, ent, sal) {
  const fmt = n => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (m.tipo_movimiento === 'traslado_interno') {
    const v = ent || sal || 0
    return { txt: v ? fmt(v) : '', color: 'var(--text-secondary)' }
  }
  if (ent > 0) return { txt: '+' + fmt(ent), color: 'var(--color-success)' }
  if (sal > 0) return { txt: '−' + fmt(sal), color: 'var(--color-danger)' }
  return { txt: '', color: 'inherit' }
}

// T.C. del movimiento, marcado cuando no es el T.C. VENTA que SUNAT publicó
// para la fecha de la factura de compra. Para adquisiciones la norma manda el
// T.C. venta; usar el de compra subvalúa el costo de inventario.
// Solo marca: no corrige nada. La corrección vive en el comando
// «Corregir T.C. compra → venta» de Configuración.
function _kardexTcHtml(m, tc, comprasMap, tcPorFecha) {
  const txt = tc.toFixed(3)
  if ((m.moneda || 'PEN') !== 'USD') return txt
  // Solo se juzga lo que se puede juzgar: una ENTRADA con su compra detrás.
  // En una salida el T.C. viene heredado del lote y no hay forma de saber
  // desde el movimiento qué factura de compra lo originó — compararlo contra
  // la fecha de la VENTA marcaría el 74% de las filas con una alarma falsa.
  const compra = m.compra_id ? comprasMap[m.compra_id] : null
  if (!compra?.fecha_emision) return txt
  const ref = tcPorFecha[compra.fecha_emision]
  if (!ref) return txt                                   // sin T.C. en caché: no se puede juzgar
  if (Math.abs(tc - parseFloat(ref.venta)) < 0.0005) return txt
  const esCompra = Math.abs(tc - parseFloat(ref.compra)) < 0.0005
  const motivo = esCompra
    ? `Usa el T.C. COMPRA (${(+ref.compra).toFixed(3)}). Para adquisiciones la norma manda el T.C. VENTA de la fecha de la factura: ${(+ref.venta).toFixed(3)}.`
    : `No coincide con el T.C. SUNAT del ${compra.fecha_emision} (compra ${(+ref.compra).toFixed(3)} / venta ${(+ref.venta).toFixed(3)}).`
  return `<span title="${_escInv(motivo)}" style="color:var(--color-warning); border-bottom:1px dotted var(--color-warning); cursor:help;">${txt} ⚠</span>`
}

window._kardexSetModo = function (modo) {
  localStorage.setItem(KARDEX_MODO_KEY, modo === 'combinada' ? 'combinada' : 'separada')
  // Repinta la tabla entera: cambiar de modo no es ocultar una columna, es
  // cambiar qué columnas existen y cómo se calcula cada celda.
  window.cargarKardex()
}

// Aviso bajo la tabla cuando se ven varios productos/lotes a la vez: el saldo
// de cada fila es correcto (es el del lote tras ESE movimiento), pero la
// columna no acumula hacia abajo porque está mezclando lotes distintos.
function _kardexAvisoSaldos(hayItem, cols) {
  if (hayItem || (!cols.saldocant && !cols.saldovalor)) return ''
  return `<p style="margin:8px 4px 0; font-size:0.8rem; color:var(--text-secondary);">
    ℹ️ Saldo Cant. y Saldo Valor son el saldo <strong>de cada lote</strong> después de ese movimiento.
    Mientras veas varios lotes mezclados no suman hacia abajo — elige un producto arriba para leerlos como saldo corrido.
  </p>`
}

window.toggleMenuColumnasKardex = function (ev) {
  ev?.stopPropagation()
  const menu = document.getElementById('kardexColMenu')
  if (!menu) return
  const abriendo = !menu.classList.contains('open')
  if (abriendo) _pintarMenuColumnasKardex()
  menu.classList.toggle('open', abriendo)
}

// Cierra el menú al hacer click fuera — se registra una sola vez por carga
// de página (el listener vive en window, no en el menú que se re-pinta).
if (!window._kardexColMenuListener) {
  window._kardexColMenuListener = true
  document.addEventListener('click', (ev) => {
    const menu = document.getElementById('kardexColMenu')
    if (menu && !menu.contains(ev.target)) menu.classList.remove('open')
  })
}

window._toggleColumnaKardex = function (key, visible) {
  const cols = _kardexColsVisibles()
  let guardado = {}
  try { guardado = JSON.parse(localStorage.getItem(KARDEX_COLS_KEY) || '{}') } catch { guardado = {} }
  if (key === 'empresa') { delete cols.empresa; cols[`empresa@${esMultiEmpresaActiva() ? 'multi' : 'uno'}`] = visible }
  else { cols[key] = visible; delete cols.empresa }
  for (const k of Object.keys(guardado)) if (k.startsWith('empresa@') && !(k in cols)) cols[k] = guardado[k]
  try { localStorage.setItem(KARDEX_COLS_KEY, JSON.stringify(cols)) } catch { /* modo privado */ }
  document.querySelectorAll(`#kardex-body [data-col="${key}"]`).forEach(el => {
    el.style.display = visible ? '' : 'none'
  })
}

// Checkbox "seleccionar todo" del header — marca/desmarca todas las filas de
// datos (la fila de totales no tiene checkbox).
window._kardexToggleSelTodo = function (checked) {
  document.querySelectorAll('#kardex-body .kardex-sel').forEach(chk => { chk.checked = checked })
}

// ============================================================================
// KARDEX — Exportar a Excel (respeta filas marcadas y columnas visibles)
// ============================================================================
// Lee directamente del DOM ya renderizado (no vuelve a pedir datos ni
// recalcula nada): así lo que se exporta es exactamente "lo que se ve" en
// pantalla — mismas columnas mostradas/ocultas del menú ⚙️ Columnas, mismo
// orden, mismo filtro aplicado. Si el usuario marcó checkboxes, exporta solo
// esas filas; si no marcó ninguna, exporta todas las filas visibles.
window.exportarKardexExcel = async function () {
  const tabla = document.querySelector('#kardex-body table')
  if (!tabla) { showToast('Primero carga un Kardex para poder exportarlo', 'warning'); return }

  // Columnas a exportar: las visibles del thead, sin el checkbox ni Acciones
  // (no son datos exportables).
  const thsExcluidos = new Set(['sel', 'acciones'])
  const ths = Array.from(tabla.querySelectorAll('thead th'))
    .filter(th => th.style.display !== 'none' && !thsExcluidos.has(th.dataset.col))

  if (ths.length === 0) { showToast('No hay columnas visibles para exportar', 'warning'); return }

  const filasDatos = Array.from(tabla.querySelectorAll('tbody tr'))
    .filter(tr => !tr.classList.contains('kardex-fila-totales') && tr.dataset.movId)

  const marcadas = filasDatos.filter(tr => tr.querySelector('.kardex-sel')?.checked)
  const filasAExportar = marcadas.length > 0 ? marcadas : filasDatos

  if (filasAExportar.length === 0) { showToast('No hay movimientos para exportar', 'warning'); return }

  // Columnas numericas del kardex: se declaran a mano, no se adivinan. Si se
  // adivinara por contenido, un lote «00123» perderia sus ceros y un
  // documento «20261229» se volveria una cifra. La FECHA si se detecta sola
  // (dd/mm/aaaa es inequivoco) y se exporta como fecha real, que es lo que
  // permite ordenarla asc/desc en Excel — antes viajaba como texto.
  // `costoorig` queda como texto a proposito: trae la moneda delante
  // («USD 4.8500») y volverlo un numero pelado mezclaria USD con PEN en la
  // misma columna sin que se note.
  const COLS_NUMERICAS = new Set([
    'entrada', 'salida', 'unidentrada', 'unidsalida', 'cantidad', 'unidades',
    'costounit', 'costototal', 'saldocant', 'saldovalor', 'tc', 'id'
  ])
  const { valorExcel, formatearFechasHoja } = await import('../shared/reporte-estilo.js?v=48')

  const filasJson = filasAExportar.map(tr => {
    const fila = {}
    for (const th of ths) {
      const key = th.dataset.col
      const label = th.textContent.trim().replace(/[▲▼]/g, '').trim()
      const celda = tr.querySelector(`[data-col="${key}"]`)
      const txt = celda ? celda.textContent.trim().replace(/\s+/g, ' ') : ''
      fila[label] = valorExcel(txt, { numerico: COLS_NUMERICAS.has(key) })
    }
    return fila
  })

  try {
    const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
    // cellDates: las fechas entran como celdas de tipo fecha, no como texto.
    const ws = XLSX.utils.json_to_sheet(filasJson, { cellDates: true })
    formatearFechasHoja(XLSX, ws)
    // Ancho de columna al texto más largo: cada celda en una sola línea (2026-10-06)
    const _cab = Object.keys(filasJson[0] || {})
    // Ancho: una fecha mide 10 caracteres (dd/mm/aaaa), no el largo del objeto
    // Date, que con toString() daría 60+ y dejaría la columna enorme.
    const _largo = v => v instanceof Date ? 10 : String(v ?? '').length
    ws['!cols'] = _cab.map(k => ({ wch: Math.min(90, Math.max(k.length, ...filasJson.map(f => _largo(f[k]))) + 2) }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Kardex')

    // El nombre del archivo sale del producto si la vista quedó filtrada a uno
    // solo; si no, es el kardex completo.
    const prodsVisibles = new Set((_kardexMovsCtx || []).map(m => m._producto).filter(Boolean))
    const nombreProducto = prodsVisibles.size === 1 ? [...prodsVisibles][0] : 'Completo'
    const fechaHoy = new Date().toISOString().slice(0, 10)
    await (await import('../shared/reporte-estilo.js?v=48')).escribirLibroXLSX(XLSX, wb, `Kardex_${nombreProducto.replace(/[^\w\-]+/g, '_')}_${fechaHoy}.xlsx`)

    showToast(`Excel exportado: ${filasAExportar.length} fila(s), ${ths.length} columna(s) ✅`, 'success')
  } catch (e) {
    console.error('exportarKardexExcel:', e)
    showToast('Error al generar el Excel: ' + e.message, 'danger')
  }
}

// ── Buscador estilo Odoo en Kardex (2026-12-24) ─────────────────────────────
// Reemplaza los 5 controles sueltos (lote, tipo, zona Desde, zona A y mes).
// El selector de PRODUCTO se queda aparte a propósito: no es un filtro, es el
// sujeto del kardex — el promedio ponderado es por producto, sin producto no
// hay kardex que mostrar.
let _kardexZonasCtx = []        // [{id, nombre}] ya resueltas a "Almacén/Zona"
let _kardexMovsCtx = []         // movimientos del producto, para valoresDe()

const KARDEX_FILTROS_FIJOS = [
  ...KARDEX_TIPOS_MOV.map((t, i) => ({ key: 't_' + t.value, label: t.label, grupo: 'tipo', ...(i === 0 ? {} : {}) })),
  { key: 'solo_entradas', label: 'Solo entradas', grupo: 'flujo', sep: true },
  { key: 'solo_salidas',  label: 'Solo salidas',  grupo: 'flujo' },
  { key: 'con_packing',   label: 'Con packing',   grupo: 'extra', sep: true },
  { key: 'sin_lote',      label: 'Sin lote asignado', grupo: 'extra' },
  { key: 'con_tc',        label: 'Con tipo de cambio', grupo: 'extra' }
]

const KARDEX_GRUPOS = [
  // Producto va primero: en la vista completa (sin producto elegido) es el
  // agrupador más útil, y en la vista por ítem simplemente da un solo grupo.
  { key: 'producto', label: 'Producto',        valor: m => m._producto || '(sin producto)' },
  { key: 'lote',     label: 'Lote',            valor: m => m._loteNum || '(sin lote)' },
  { key: 'tipo',     label: 'Tipo de movimiento', valor: m => (KARDEX_TIPOS_MOV.find(t => t.value === m.tipo_movimiento)?.label) || m.tipo_movimiento || '-' },
  { key: 'mes',      label: 'Mes',             valor: m => String(m.fecha || '').slice(0, 7) || '-' },
  { key: 'desde',    label: 'Zona de origen',  valor: m => m._zonaDesde || '-' },
  { key: 'a',        label: 'Zona de destino', valor: m => m._zonaA || '-' },
  { key: 'contacto', label: 'Contacto',        valor: m => m._contacto || '(sin contacto)' },
  { key: 'docref',   label: 'Documento de referencia', valor: m => m._docRef || '(sin documento)' }
]

const KARDEX_CAMPOS = [
  ...KARDEX_GRUPOS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'id',        label: 'ID del movimiento', valor: m => String(m.id ?? '') },
  { key: 'fecha',     label: 'Fecha',    valor: m => m.fecha || '' },
  { key: 'concepto',  label: 'Concepto', valor: m => m.concepto || '' },
  { key: 'packing',   label: 'Packing',  valor: m => m._packing || '' },
  { key: 'entrada',   label: 'Cantidad de entrada', valor: m => String(m.cantidad_entrada ?? '') },
  { key: 'salida',    label: 'Cantidad de salida',  valor: m => String(m.cantidad_salida ?? '') },
  { key: 'costounit', label: 'Costo unitario',      valor: m => String(m.costo_unitario ?? '') },
  { key: 'tc',        label: 'Tipo de cambio',      valor: m => String(m.tipo_cambio ?? '') },
  { key: 'numdoc',    label: 'N° de documento',      valor: m => m.numero_documento || '' },
  { key: 'moneda',    label: 'Moneda de origen',    valor: m => m.moneda || '' },
  { key: 'costoorig', label: 'Costo de origen',     valor: m => String(m.costo_unit_original ?? '') }
]

function _testFiltroKardex(m, key) {
  if (key.startsWith('t_')) return m.tipo_movimiento === key.slice(2)
  const ent = parseFloat(m.cantidad_entrada || 0), sal = parseFloat(m.cantidad_salida || 0)
  switch (key) {
    case 'solo_entradas': return ent > 0.0001
    case 'solo_salidas':  return sal > 0.0001
    case 'con_packing':   return !!String(m._packing || '').trim()
    case 'sin_lote':      return !m.lote_id
    case 'con_tc':        return parseFloat(m.tipo_cambio || 0) > 0
    default: return true
  }
}

function _montarBuscadorKardex(lotesDelItem) {
  // Los lotes se arman en cada carga: dependen del producto elegido. El estado
  // del buscador sobrevive al remontaje, así que los filtros activos no se
  // pierden al volver a pintar.
  const filtrosLote = (lotesDelItem || []).map((l, i) => ({
    key: 'l_' + l.id, label: '📦 ' + (l.numero_lote || `Lote ${l.id}`), grupo: 'lote', ...(i === 0 ? { sep: true } : {})
  }))
  montarBuscadorOdoo('kardexBuscadorHost', {
    id: 'kardex',
    placeholder: 'Buscar producto, lote, documento, concepto o contacto...',
    filtros: [...KARDEX_FILTROS_FIJOS, ...filtrosLote],
    grupos: KARDEX_GRUPOS,
    campos: KARDEX_CAMPOS,
    rango: { label: '📅 Movimientos entre', campo: m => m.fecha },
    valoresDe: (key) => {
      const def = KARDEX_CAMPOS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const m of (_kardexMovsCtx || [])) { const v = def.valor(m); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarKardex()
  })
}

const _kardexGruposAbiertos = new Set()

/**
 * Filas de grupo del kardex. Como la fila de totales, usa un <td data-col>
 * por columna SIN colspan: así cada columna se puede ocultar con el ⋮ sin
 * descuadrar la fila.
 * Saldo Cant. y Saldo Valor se dejan VACÍOS a propósito: son saldos
 * acumulados del producto, no magnitudes que se puedan sumar por grupo.
 */
function _kardexHtmlAgrupado(filas, claves, cols) {
  const defs = claves.map(k => KARDEX_GRUPOS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const st = k => _kardexColStyle(cols, k)
  const n2 = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const nodo = (lista, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return lista.map(f => f.html).join('')
    const mapa = new Map()
    for (const f of lista) {
      const k = String(def.valor(f.m) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(f)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _kardexGruposAbiertos.has(clave)
      const sEnt = hijas.reduce((t, f) => t + f.entrada, 0)
      const sSal = hijas.reduce((t, f) => t + f.salida, 0)
      const sUEnt = hijas.reduce((t, f) => t + f.unidEntrada, 0)
      const sUSal = hijas.reduce((t, f) => t + f.unidSalida, 0)
      // Valor: entradas y salidas NO se suman entre sí (mezclaría compras con
      // costo de venta), se muestran por separado — igual que el pie.
      const vEnt = hijas.reduce((t, f) => t + f.valorEntrada, 0)
      const vSal = hijas.reduce((t, f) => t + f.valorSalida, 0)
      const etq = String(etiqueta).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
      // Sangría del anidado (2026-12-29): antes eran 14px por nivel y los
      // subgrupos quedaban casi en la misma vertical que su padre — no se
      // veía que «- », «Partners/Customers» y «Zona A» colgaban de
      // «Zona B». Ahora cada nivel suma 24px Y dibuja una guía vertical, así
      // la jerarquía se lee de un vistazo aunque el texto sea parecido.
      const guias = `<span style="display:inline-block; width:22px; height:15px; margin-left:4px;
                       border-left:2px solid var(--border-color); vertical-align:-3px;"></span>`.repeat(nivel)
      // El fondo se aclara un poco con la profundidad, como refuerzo del
      // escalonado para quien mira la tabla de reojo.
      const tinte = nivel === 0 ? 'var(--bg-secondary)'
                  : `color-mix(in srgb, var(--bg-secondary) ${Math.max(100 - nivel * 14, 60)}%, var(--bg-primary))`
      const etqHtml = `${guias}<span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>${etq}`
      out += `<tr class="kardex-grupo" style="background:${tinte}; cursor:pointer; font-weight:600;"
                  onclick="window._kardexToggleGrupo('${encodeURIComponent(clave)}')">
        <td data-col="sel"${st('sel')}></td>
        <td data-col="empresa"${st('empresa')}></td>
        <td data-col="id"${st('id')}></td>
        <td data-col="fecha" style="white-space:nowrap; padding-left:8px;${cols.fecha ? '' : ' display:none;'}">${etqHtml}</td>
        <td data-col="tipo" style="white-space:nowrap;${cols.tipo ? '' : ' display:none;'}">${cols.fecha ? '' : etqHtml}</td>
        <td data-col="concepto" style="color:var(--text-secondary); font-weight:400;${cols.concepto ? '' : ' display:none;'}">${hijas.length} movimiento${hijas.length === 1 ? '' : 's'}</td>
        <td data-col="contacto"${st('contacto')}></td>
        <td data-col="producto"${st('producto')}></td>
        <td data-col="packing"${st('packing')}></td>
        <td data-col="numdoc"${st('numdoc')}></td>
        <td data-col="docref"${st('docref')}></td>
        <td data-col="lote"${st('lote')}></td>
        <td data-col="desde"${st('desde')}></td>
        <td data-col="a"${st('a')}></td>
        <td data-col="entrada" style="text-align:right; color:var(--color-success);${cols.entrada ? '' : ' display:none;'}">${sEnt ? n2(sEnt) : ''}</td>
        <td data-col="salida" style="text-align:right; color:var(--color-danger);${cols.salida ? '' : ' display:none;'}">${sSal ? n2(sSal) : ''}</td>
        <td data-col="unidentrada" style="text-align:right; color:var(--color-success);${cols.unidentrada ? '' : ' display:none;'}">${sUEnt ? sUEnt.toLocaleString('en-US', { maximumFractionDigits: 2 }) : ''}</td>
        <td data-col="unidsalida" style="text-align:right; color:var(--color-danger);${cols.unidsalida ? '' : ' display:none;'}">${sUSal ? sUSal.toLocaleString('en-US', { maximumFractionDigits: 2 }) : ''}</td>
        <td data-col="cantidad" style="text-align:right; font-size:0.82rem;${cols.cantidad ? '' : ' display:none;'}">
          ${sEnt > 0 ? `<div style="color:var(--color-success);">+${n2(sEnt)}</div>` : ''}
          ${sSal > 0 ? `<div style="color:var(--color-danger);">−${n2(sSal)}</div>` : ''}
        </td>
        <td data-col="unidades" style="text-align:right; font-size:0.82rem;${cols.unidades ? '' : ' display:none;'}">
          ${sUEnt > 0 ? `<div style="color:var(--color-success);">+${sUEnt.toLocaleString('en-US', { maximumFractionDigits: 2 })}</div>` : ''}
          ${sUSal > 0 ? `<div style="color:var(--color-danger);">−${sUSal.toLocaleString('en-US', { maximumFractionDigits: 2 })}</div>` : ''}
        </td>
        <td data-col="costounit"${st('costounit')}></td>
        <td data-col="costototal" style="text-align:right; font-size:0.82rem;${cols.costototal ? '' : ' display:none;'}">
          ${vEnt > 0 ? `<div style="color:var(--color-success);">+${n2(vEnt)}</div>` : ''}
          ${vSal > 0 ? `<div style="color:var(--color-danger);">-${n2(vSal)}</div>` : ''}
        </td>
        <td data-col="saldocant"${st('saldocant')}></td>
        <td data-col="saldovalor"${st('saldovalor')}></td>
        <td data-col="tc"${st('tc')}></td>
        <td data-col="costoorig"${st('costoorig')}></td>
        <td data-col="acciones"${st('acciones')}></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(filas, 0, '')
}

window._kardexToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _kardexGruposAbiertos.has(clave) ? _kardexGruposAbiertos.delete(clave) : _kardexGruposAbiertos.add(clave)
  window.cargarKardex()
}

window.cargarKardex = async function() {
  const body    = document.getElementById('kardex-body')

  if (body) body.innerHTML = '<p style="padding:20px;">Cargando...</p>'

  try {
    const [items, zonas, almacenes, lotes, ventas, compras, contacts] = await Promise.all([
      getItems(), getUbicaciones(), getAlmacenes(), getLotes(), getVentas(), getCompras(), getContacts()
    ])
    // Siempre el kardex completo: filtrar a un producto es trabajo del
    // buscador, no de un selector aparte.
    let movs    = await getKardex()
    const itemMap = {}
    for (const i of (items || [])) itemMap[i.id] = i
    const itemEtiqueta = (id) => {
      const it = itemMap[id]
      if (!it) return '-'
      const cod = it.codigo || it.sku
      return `${cod ? '(' + cod + ') ' : ''}${it.nombre || it.name || ''}`
    }
    // T.C. venta SUNAT por fecha, para marcar los movimientos cuyo T.C. no es
    // el que manda la norma para adquisiciones (ver _kardexTcHtml).
    const comprasMapK = {}
    for (const c of (compras || [])) comprasMapK[c.id] = c
    const tcPorFecha = {}
    try {
      for (const t of (await getTiposCambio() || [])) tcPorFecha[t.fecha] = t
    } catch { /* el caché de T.C. es opcional: sin él no se marca nada */ }

    movs = movs.sort((a, b) => (new Date(a.fecha) - new Date(b.fecha) || a.id - b.id) * (_kardexOrdenFecha === 'desc' ? -1 : 1))

    // "Desde" / "A": Almacén/Zona real, o Partners/Vendors — Partners/Customers
    // para el lado externo (proveedor/cliente), estilo Odoo.
    const almacenMap = {}
    for (const a of (almacenes || [])) almacenMap[a.id] = a
    // Texto plano para el title="" de una celda que puede venir cortada con
    // "…": varias etiquetas devuelven HTML (spans de color), y meter markup en
    // un title lo mostraría tal cual. Las entidades (&amp;) se dejan: el
    // navegador las resuelve sola al pintar el tooltip.
    const _tituloCelda = (html) => String(html ?? '').replace(/<[^>]*>/g, '').trim()

    const zonaNombre = (ubicacionId) => {
      if (!ubicacionId) return '-'
      const z = (zonas || []).find(x => x.id === ubicacionId)
      if (!z) return `Zona #${ubicacionId}`
      return `${almacenMap[z.almacen_id]?.nombre || '?'}/${z.nombre}`
    }

    // El kardex guarda lote_id, no el número. Con el costeo por
    // identificación específica el lote es la información más importante de
    // cada fila: es lo que explica por qué dos salidas del mismo producto
    // tienen costos unitarios distintos.
    const loteMap = {}
    for (const l of (lotes || [])) loteMap[l.id] = l
    const loteEtiqueta = (loteId) => {
      if (!loteId) return '<span style="color:var(--text-secondary);">—</span>'
      const l = loteMap[loteId]
      // Un lote borrado (guía eliminada) deja el movimiento huérfano: se
      // muestra el id para poder rastrearlo en vez de un guión mudo.
      if (!l) return `<span style="color:var(--color-warning);" title="El lote ya no existe">#${loteId}</span>`
      return `<span title="Lote ${l.numero_lote} · costo unit. ${(parseFloat(l.costo_unitario) || 0).toFixed(6)}">${_escInv(l.numero_lote || ('#' + loteId))}</span>`
    }

    // Contacto (cliente si el movimiento viene de una venta, proveedor si
    // viene de una compra) — un traslado interno o un ajuste de inventario
    // no tiene contraparte externa, se muestra un guión.
    const ventaMap = {}
    for (const v of (ventas || [])) ventaMap[v.id] = v
    const compraMap = {}
    for (const c of (compras || [])) compraMap[c.id] = c

    // Packing (2026-10-31): PK asociado a la venta de cada salida (ventas.packing_id).
    // Sin venta o sin PK → '-'.
    const pkIdsKardex = [...new Set(movs.map(m => ventaMap[m.venta_id]?.packing_id).filter(Boolean))]
    const pkNumMap = {}
    for (let i = 0; i < pkIdsKardex.length; i += 200) {
      const { data } = await supabase.from('packing').select('id, numero').in('id', pkIdsKardex.slice(i, i + 200))
      for (const p of (data || [])) pkNumMap[p.id] = p.numero
    }
    const packingDeMov = (m) => {
      const pkId = m.venta_id ? ventaMap[m.venta_id]?.packing_id : null
      return pkId ? _escInv(pkNumMap[pkId] || `PK #${pkId}`) : '-'
    }
    const contactMap = {}
    for (const c of (contacts || [])) contactMap[c.id] = c
    const contactoEtiqueta = (m) => {
      const guion = '<span style="color:var(--text-secondary);">—</span>'
      if (m.venta_id) {
        const v = ventaMap[m.venta_id]
        const nombre = v ? contactMap[v.contact_id]?.nombre : null
        return nombre ? _escInv(nombre) : (v ? guion : `<span style="color:var(--color-warning);" title="La venta ya no existe">#${m.venta_id}</span>`)
      }
      if (m.compra_id) {
        const c = compraMap[m.compra_id]
        const nombre = c ? (contactMap[c.contact_id]?.nombre || c.proveedor_nombre) : null
        return nombre ? _escInv(nombre) : (c ? guion : `<span style="color:var(--color-warning);" title="La compra ya no existe">#${m.compra_id}</span>`)
      }
      return guion
    }

    // Campos auxiliares en texto plano para que el buscador pueda filtrar y
    // agrupar por ellos (las funciones de arriba devuelven HTML con spans).
    const _plano = h => String(h ?? '').replace(/<[^>]*>/g, '').trim()
    for (const m of movs) {
      m._producto  = _plano(itemEtiqueta(m.item_id))
      m._loteNum   = loteMap[m.lote_id]?.numero_lote || (m.lote_id ? `#${m.lote_id}` : '')
      m._zonaDesde = zonaNombre(m.ubicacion_origen_id)
      m._zonaA     = zonaNombre(m.ubicacion_destino_id)
      m._contacto  = _plano(contactoEtiqueta(m))
      m._packing   = _plano(packingDeMov(m))
      m._docRef    = m.venta_id ? `Venta #${m.venta_id}` : m.compra_id ? `Compra #${m.compra_id}` : ''
    }
    _kardexMovsCtx = movs
    // Sin chips de lote: con 542 lotes serían cientos de chips inservibles.
    // El lote se busca por texto o se usa como «Agrupar por».
    _montarBuscadorKardex([])
    const estK = estadoBuscador('kardex')
    const qK = String(estK.texto || '').trim().toLowerCase()
    // Los lotes son filtros dinámicos (l_<id>): dependen del producto elegido.
    const lotesMarcados = estK.filtros.filter(k => k.startsWith('l_')).map(k => parseInt(k.slice(2)))
    if (lotesMarcados.length) movs = movs.filter(m => lotesMarcados.includes(m.lote_id))
    movs = aplicarFiltros('kardex', movs, (m, k) => k.startsWith('l_') ? true : _testFiltroKardex(m, k))
    // El PRODUCTO entra en la búsqueda por texto (2026-12-29): al eliminarse el
    // selector, escribir «denim» en la barra es ahora la forma de filtrar a un
    // producto. También el n° de documento, que ya existe en todas las filas.
    if (qK) movs = movs.filter(m => `${m.concepto || ''} ${m._producto || ''} ${m._loteNum} ${m._docRef} ${m._contacto} ${m._packing} ${m.documento_referencia || ''} ${m.numero_documento || ''}`.toLowerCase().includes(qK))

    const cols = _kardexColsVisibles()

    const totalEntradas = movs.filter(m => m.cantidad_entrada > 0).reduce((s, m) => s + parseFloat(m.cantidad_entrada || 0), 0)
    const totalSalidas  = movs.filter(m => m.cantidad_salida  > 0).reduce((s, m) => s + parseFloat(m.cantidad_salida  || 0), 0)

    // items NO tiene columnas stock_actual/costo_promedio (por eso estas
    // tarjetas siempre daban 0) — se calculan igual que en "Resumen de
    // Stock": stock físico real = suma de lotes.cantidad de este producto,
    // costo promedio = valor total / stock total.
    // Las tarjetas siguen al FILTRO, no a un selector: si el buscador dejó un
    // solo producto a la vista, muestran el stock de ese producto; si no, el
    // del conjunto filtrado. Antes dependían del selector que se eliminó.
    const itemsVisibles = new Set(movs.map(m => m.item_id).filter(Boolean))
    const lotesItem  = (lotes || []).filter(l => itemsVisibles.has(l.item_id))
    const stockActual = lotesItem.reduce((s, l) => s + (parseFloat(l.cantidad) || 0), 0)
    const valorTotal   = lotesItem.reduce((s, l) => s + (parseFloat(l.cantidad) || 0) * (parseFloat(l.costo_unitario) || 0), 0)
    const costoPromedio = stockActual > 0 ? valorTotal / stockActual : 0

    let html = `
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(160px,1fr)); gap:12px; margin-bottom:15px;">
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:0.8rem; color:var(--text-secondary);">Stock Actual</div>
          <div style="font-size:1.4rem; font-weight:bold;">${stockActual.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:0.8rem; color:var(--text-secondary);">Costo Promedio</div>
          <div style="font-size:1.4rem; font-weight:bold; color:var(--color-info);">S/ ${costoPromedio.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:0.8rem; color:var(--text-secondary);">Valor Total</div>
          <div style="font-size:1.4rem; font-weight:bold; color:var(--color-success);">S/ ${valorTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:0.8rem; color:var(--text-secondary);">Entradas (período)</div>
          <div style="font-size:1.2rem; font-weight:bold; color:var(--color-success);">+${totalEntradas.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        </div>
        <div class="card" style="padding:12px; text-align:center;">
          <div style="font-size:0.8rem; color:var(--text-secondary);">Salidas (período)</div>
          <div style="font-size:1.2rem; font-weight:bold; color:var(--color-danger);">-${totalSalidas.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        </div>
      </div>

      <div class="table-container">
        <table class="tabla-compacta">
          <thead>
            <tr>
              <th data-col="sel"${_kardexColStyle(cols, 'sel')}><input type="checkbox" id="kardexSelAll" title="Seleccionar todo" onchange="window._kardexToggleSelTodo(this.checked)"></th>
              <th data-col="empresa"${_kardexColStyle(cols, 'empresa')}>Empresa</th>
              <th data-col="id"${_kardexColStyle(cols, 'id')}>ID</th>
              <th data-col="fecha" style="cursor:pointer; user-select:none; white-space:nowrap; min-width:110px;${cols.fecha ? '' : ' display:none;'}" onclick="window.ordenarKardexPorFecha()" title="Ordenar por fecha">Fecha ${_kardexOrdenFecha === 'asc' ? '▲' : '▼'}</th><th data-col="tipo"${_kardexColStyle(cols, 'tipo')}>Tipo Movimiento</th><th data-col="concepto"${_kardexColStyle(cols, 'concepto')}>Concepto</th>
              <th data-col="contacto"${_kardexColStyle(cols, 'contacto')}>Contacto</th>
              <th data-col="producto"${_kardexColStyle(cols, 'producto')}>Producto</th>
              <th data-col="packing"${_kardexColStyle(cols, 'packing')}>Packing</th><th data-col="numdoc"${_kardexColStyle(cols, 'numdoc')}>N° Documento</th><th data-col="docref"${_kardexColStyle(cols, 'docref')}>Doc. Ref.</th><th data-col="lote"${_kardexColStyle(cols, 'lote')}>Lote</th><th data-col="desde"${_kardexColStyle(cols, 'desde')}>Desde</th><th data-col="a"${_kardexColStyle(cols, 'a')}>A</th>
              <th data-col="entrada" style="text-align:right;${cols.entrada ? '' : ' display:none;'}">Entrada</th>
              <th data-col="salida" style="text-align:right;${cols.salida ? '' : ' display:none;'}">Salida</th>
              <th data-col="unidentrada" style="text-align:right;${cols.unidentrada ? '' : ' display:none;'}">Unid. Entrada</th>
              <th data-col="unidsalida" style="text-align:right;${cols.unidsalida ? '' : ' display:none;'}">Unid. Salida</th>
              <th data-col="cantidad" style="text-align:right;${cols.cantidad ? '' : ' display:none;'}">Cantidad</th>
              <th data-col="unidades" style="text-align:right;${cols.unidades ? '' : ' display:none;'}">Unidades</th>
              <th data-col="costounit" style="text-align:right;${cols.costounit ? '' : ' display:none;'}">Costo Unit. S/</th>
              <th data-col="costototal" style="text-align:right;${cols.costototal ? '' : ' display:none;'}">Valorizado S/</th>
              <th data-col="saldocant" style="text-align:right;${cols.saldocant ? '' : ' display:none;'}">Saldo Cant.</th>
              <th data-col="saldovalor" style="text-align:right;${cols.saldovalor ? '' : ' display:none;'}">Saldo Valor</th>
              <th data-col="tc" style="text-align:right;${cols.tc ? '' : ' display:none;'}">T.C.</th>
              <th data-col="costoorig" style="text-align:right;${cols.costoorig ? '' : ' display:none;'}">Costo origen</th>
              <th data-col="acciones"${_kardexColStyle(cols, 'acciones')}>Acciones</th>
            </tr>
          </thead>
          <tbody>
    `

    if (movs.length === 0) {
      const colsVisibles = Object.values(cols).filter(Boolean).length
      html += `<tr><td colspan="${colsVisibles}" style="text-align:center;">Sin movimientos en este período.</td></tr>`
    } else {
      let totEntrada = 0, totSalida = 0, totValorEntrada = 0, totValorSalida = 0
      let totUnidEntrada = 0, totUnidSalida = 0
      const _filasK = movs.map(m => {
        const entrada      = parseFloat(m.cantidad_entrada || 0)
        const salida       = parseFloat(m.cantidad_salida  || 0)
        const unidEntrada  = parseFloat(m.cantidad_unidades_entrada || 0)
        const unidSalida   = parseFloat(m.cantidad_unidades_salida  || 0)
        const costoUnit    = parseFloat(m.costo_unitario   || 0)
        const valorEntradaMov = parseFloat(m.valor_entrada || 0)
        const valorSalidaMov  = parseFloat(m.valor_salida  || 0)
        // costo_total se reemplazó por valor_entrada/valor_salida (mismo
        // patrón que cantidad_entrada/cantidad_salida): solo uno de los dos
        // es distinto de 0 por fila, así que sumarlos da el valor de ESTE
        // movimiento puntual (para la columna). Para el TOTAL del período no
        // se suman entre sí — mezclaría compras con costo de venta — se
        // acumulan por separado (totValorEntrada / totValorSalida).
        // Traslado interno: valor_entrada = valor_salida (mismo costo entra y
        // sale), así que el valor del movimiento es uno solo, no la suma.
        const costoTotal   = m.tipo_movimiento === 'traslado_interno'
          ? Math.max(valorEntradaMov, valorSalidaMov)
          : valorEntradaMov + valorSalidaMov
        const saldoCant    = parseFloat(m.saldo_cantidad   || 0)
        const saldoValor   = parseFloat(m.saldo_valor      || 0)
        const tipoColor    = m.tipo_movimiento?.includes('entrada') || m.tipo_movimiento === 'entrada'
          ? 'color:var(--color-success)' : 'color:var(--color-danger)'
        const tipoCambioMov = parseFloat(m.tipo_cambio || 1)
        // Vista combinada: mismo criterio que tenía el Historial de
        // Movimientos. Un traslado interno NO lleva signo y va en gris — la
        // mercadería cambia de zona pero no entra ni sale del stock, así que
        // pintarlo como +/− haría creer que el total se movió.
        const combCant = _kardexComb(m, entrada, salida)
        const combUnid = _kardexComb(m, unidEntrada, unidSalida)

        totEntrada += entrada
        totSalida += salida
        totUnidEntrada += unidEntrada
        totUnidSalida  += unidSalida
        totValorEntrada += valorEntradaMov
        totValorSalida  += valorSalidaMov

        const _filaHtml = `<tr data-mov-id="${m.id}">
          <td data-col="sel"${_kardexColStyle(cols, 'sel')}><input type="checkbox" class="kardex-sel" value="${m.id}"></td>
          <td data-col="empresa"${_kardexColStyle(cols, 'empresa')}>${badgeEmpresa(m.empresa_id)}</td>
          <td data-col="id" style="font-size:0.82rem; color:var(--text-secondary);${cols.id ? '' : ' display:none;'}">${m.id}</td>
          <td data-col="fecha" style="white-space:nowrap;${cols.fecha ? '' : ' display:none;'}">${_fechaDDMMAAAA(m.fecha)}</td>
          <td data-col="tipo"${_kardexColStyle(cols, 'tipo')}><span style="${tipoColor}; font-weight:bold;">${m.tipo_movimiento || '-'}</span></td>
          <td data-col="concepto"${_kardexColStyle(cols, 'concepto')}>${m.concepto || '-'}</td>
          <td data-col="contacto" title="${_tituloCelda(contactoEtiqueta(m))}" style="font-size:0.82rem;${cols.contacto ? '' : ' display:none;'}">${contactoEtiqueta(m)}</td>
          <td data-col="producto" title="${_escInv(itemEtiqueta(m.item_id))}" style="font-size:0.82rem;${cols.producto ? '' : ' display:none;'}">${itemEtiqueta(m.item_id)}</td>
          <td data-col="packing" style="font-size:0.82rem; white-space:nowrap;${cols.packing ? '' : ' display:none;'}">${packingDeMov(m)}</td>
          <td data-col="numdoc" style="font-size:0.82rem; white-space:nowrap;${cols.numdoc ? '' : ' display:none;'}">${m.numero_documento || '—'}</td>
          <td data-col="docref" title="${_escInv(m.documento_referencia || '')}" style="font-size:0.82rem;${cols.docref ? '' : ' display:none;'}">${m.documento_referencia || '-'}</td>
          <td data-col="lote" style="font-size:0.82rem; font-weight:600;${cols.lote ? '' : ' display:none;'}">${loteEtiqueta(m.lote_id)}</td>
          <td data-col="desde" title="${_escInv(zonaNombre(m.ubicacion_origen_id))}" style="font-size:0.82rem;${cols.desde ? '' : ' display:none;'}">${zonaNombre(m.ubicacion_origen_id)}</td>
          <td data-col="a" title="${_escInv(zonaNombre(m.ubicacion_destino_id))}" style="font-size:0.82rem;${cols.a ? '' : ' display:none;'}">${zonaNombre(m.ubicacion_destino_id)}</td>
          <td data-col="entrada" style="text-align:right; color:var(--color-success);${cols.entrada ? '' : ' display:none;'}">${entrada > 0 ? entrada.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}</td>
          <td data-col="salida" style="text-align:right; color:var(--color-danger);${cols.salida ? '' : ' display:none;'}">${salida > 0 ? salida.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''}</td>
          <td data-col="unidentrada" style="text-align:right; color:var(--color-success);${cols.unidentrada ? '' : ' display:none;'}">${unidEntrada > 0 ? unidEntrada.toLocaleString('en-US', { maximumFractionDigits: 2 }) : ''}</td>
          <td data-col="unidsalida" style="text-align:right; color:var(--color-danger);${cols.unidsalida ? '' : ' display:none;'}">${unidSalida > 0 ? unidSalida.toLocaleString('en-US', { maximumFractionDigits: 2 }) : ''}</td>
          <td data-col="cantidad" style="text-align:right; font-weight:600; color:${combCant.color};${cols.cantidad ? '' : ' display:none;'}">${combCant.txt}</td>
          <td data-col="unidades" style="text-align:right; font-weight:600; color:${combUnid.color};${cols.unidades ? '' : ' display:none;'}">${combUnid.txt}</td>
          <td data-col="costounit" style="text-align:right;${cols.costounit ? '' : ' display:none;'}">${costoUnit.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}</td>
          <td data-col="costototal" style="text-align:right;${cols.costototal ? '' : ' display:none;'}">${costoTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col="saldocant" style="text-align:right; font-weight:bold;${cols.saldocant ? '' : ' display:none;'}">${saldoCant.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col="saldovalor" style="text-align:right; font-weight:bold;${cols.saldovalor ? '' : ' display:none;'}">${saldoValor.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col="tc" style="text-align:right; white-space:nowrap;${cols.tc ? '' : ' display:none;'}">${_kardexTcHtml(m, tipoCambioMov, comprasMapK, tcPorFecha)}</td>
          <td data-col="costoorig" style="text-align:right; white-space:nowrap;${cols.costoorig ? '' : ' display:none;'}">${m.costo_unit_original != null ? `<span style="color:var(--text-secondary); font-size:0.78rem;">${m.moneda || ''}</span> ${parseFloat(m.costo_unit_original).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}` : '—'}</td>
          <td data-col="acciones"${_kardexColStyle(cols, 'acciones')}>${m.tipo_movimiento === 'traslado_interno' ? `
            <button class="btn btn-small btn-secondary" onclick="window.editarTrasladoInterno(${m.id})">Editar</button>
            <button class="btn btn-small btn-danger" onclick="window.eliminarTrasladoInterno(${m.id})">Eliminar</button>
          ` : (m.tipo_movimiento === 'ajuste_entrada' || m.tipo_movimiento === 'ajuste_salida') ? `
            <button class="btn btn-small btn-secondary" onclick="window.editarFechaAjusteKardex(${m.id})" title="Cambiar la fecha de este ajuste. Se comprueba que ningún lote quede en negativo.">✎ Fecha</button>
            <button class="btn btn-small btn-danger" onclick="window.conCarga(this, () => window.eliminarAjusteKardex(${m.id}), 'Eliminando…')" title="Eliminar este ajuste. Solo se permite si el lote no tuvo otros movimientos después.">Eliminar</button>
          ` : ''}</td>
        </tr>`
        return { m, html: _filaHtml, entrada, salida, unidEntrada, unidSalida, valorEntrada: valorEntradaMov, valorSalida: valorSalidaMov }
      })

      // Agrupado (chips "Agrupar por") o filas planas.
      html += estK.grupos.length
        ? _kardexHtmlAgrupado(_filasK, estK.grupos, cols)
        : _filasK.map(f => f.html).join('')

      // Fila de totales: un <td data-col> por columna (sin colspan) para que
      // cada columna se pueda ocultar de forma independiente sin descuadrar
      // el resto — "Totales del período:" se ancla en la última columna de
      // texto ("A") en vez de un colspan fijo sobre las primeras N columnas.
      html += `<tr class="kardex-fila-totales" style="border-top:2px solid var(--border-color); font-weight:bold;">
        <td data-col="sel"${_kardexColStyle(cols, 'sel')}></td>
        <td data-col="empresa"${_kardexColStyle(cols, 'empresa')}></td>
        <td data-col="id"${_kardexColStyle(cols, 'id')}></td>
        <td data-col="fecha"${_kardexColStyle(cols, 'fecha')}></td>
        <td data-col="tipo"${_kardexColStyle(cols, 'tipo')}></td>
        <td data-col="concepto"${_kardexColStyle(cols, 'concepto')}></td>
        <td data-col="contacto"${_kardexColStyle(cols, 'contacto')}></td>
        <td data-col="producto"${_kardexColStyle(cols, 'producto')}></td>
        <td data-col="packing"${_kardexColStyle(cols, 'packing')}></td>
        <td data-col="numdoc"${_kardexColStyle(cols, 'numdoc')}></td>
        <td data-col="docref"${_kardexColStyle(cols, 'docref')}></td>
        <td data-col="lote"${_kardexColStyle(cols, 'lote')}></td>
        <td data-col="desde"${_kardexColStyle(cols, 'desde')}></td>
        <td data-col="a" style="text-align:right;${cols.a ? '' : ' display:none;'}">Totales del período:</td>
        <td data-col="entrada" style="text-align:right; color:var(--color-success);${cols.entrada ? '' : ' display:none;'}">${totEntrada.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td data-col="salida" style="text-align:right; color:var(--color-danger);${cols.salida ? '' : ' display:none;'}">${totSalida.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td data-col="unidentrada" style="text-align:right; color:var(--color-success);${cols.unidentrada ? '' : ' display:none;'}">${totUnidEntrada.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
        <td data-col="unidsalida" style="text-align:right; color:var(--color-danger);${cols.unidsalida ? '' : ' display:none;'}">${totUnidSalida.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
        <td data-col="cantidad" style="text-align:right; font-size:0.82rem;${cols.cantidad ? '' : ' display:none;'}">
          ${totEntrada > 0 ? `<div style="color:var(--color-success);">+${totEntrada.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>` : ''}
          ${totSalida > 0 ? `<div style="color:var(--color-danger);">−${totSalida.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>` : ''}
        </td>
        <td data-col="unidades" style="text-align:right; font-size:0.82rem;${cols.unidades ? '' : ' display:none;'}">
          ${totUnidEntrada > 0 ? `<div style="color:var(--color-success);">+${totUnidEntrada.toLocaleString('en-US', { maximumFractionDigits: 2 })}</div>` : ''}
          ${totUnidSalida > 0 ? `<div style="color:var(--color-danger);">−${totUnidSalida.toLocaleString('en-US', { maximumFractionDigits: 2 })}</div>` : ''}
        </td>
        <td data-col="costounit"${_kardexColStyle(cols, 'costounit')}></td>
        <td data-col="costototal" style="text-align:right; font-size:0.82rem;${cols.costototal ? '' : ' display:none;'}">
          ${totValorEntrada > 0 ? `<div style="color:var(--color-success);">+${totValorEntrada.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>` : ''}
          ${totValorSalida > 0 ? `<div style="color:var(--color-danger);">-${totValorSalida.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>` : ''}
        </td>
        <td data-col="saldocant"${_kardexColStyle(cols, 'saldocant')}></td>
        <td data-col="saldovalor"${_kardexColStyle(cols, 'saldovalor')}></td>
        <td data-col="tc"${_kardexColStyle(cols, 'tc')}></td>
        <td data-col="costoorig"${_kardexColStyle(cols, 'costoorig')}></td>
        <td data-col="acciones"${_kardexColStyle(cols, 'acciones')}></td>
      </tr>`
    }

    html += '</tbody></table></div>'
    // El aviso de saldos solo sobra cuando la vista quedó en UN solo lote: ahí
    // sí se leen de corrido. Con varios lotes mezclados, el saldo de cada fila
    // es correcto pero la columna no acumula hacia abajo.
    const lotesVisibles = new Set(movs.map(m => m.lote_id).filter(Boolean))
    html += _kardexAvisoSaldos(lotesVisibles.size <= 1, cols)
    body.innerHTML = html
  } catch (e) {
    console.error('cargarKardex:', e)
    body.innerHTML = `<p style="color:var(--color-danger); text-align:center; padding:20px;">Error al cargar el kardex: ${e.message}</p>`
  }
}
