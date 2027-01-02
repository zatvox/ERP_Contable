// ============================================================================
// inventario/lotes.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { colStyle } from '../col-menu.js?v=67'
import { badgeEmpresa, textoEmpresa } from '../empresa.js?v=67'
import { getItems, getLotes, getLoteById, addLote, updateLote, deleteLote, getCategorias, getMarcas } from '../supabase-data.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros } from '../shared/buscador-odoo.js?v=67'

// ============================================================================
// LOTES
// ============================================================================

let _loteLista = null // caché: se trae una vez y la búsqueda filtra en memoria

// ── Buscador estilo Odoo en Lotes (2026-12-24) ──────────────────────────────
// OJO: lotes.cantidad es el stock QUE QUEDA, no lo que ingresó. Los subtotales
// de abajo se leen como "stock actual", no como cantidad recibida.
let _prodMapLotes = {}
// items solo guarda categoria_id y marca_id: sin estos mapas, agrupar por
// categoría mandaba TODO a "(sin categoría)" (2026-12-24).
let _catMapLotes = {}, _marMapLotes = {}

const FILTROS_LOTES = [
  { key: 'con_stock', label: 'Con stock', grupo: 'stock' },
  { key: 'sin_stock', label: 'Agotados (stock 0)', grupo: 'stock' },
  { key: 'vencidos',   label: 'Vencidos',             grupo: 'venc', sep: true },
  { key: 'por_vencer', label: 'Vencen en 30 días',    grupo: 'venc' },
  { key: 'sin_venc',   label: 'Sin fecha de vencimiento', grupo: 'venc' },
  { key: 'USD', label: 'Costo en dólares', grupo: 'moneda', sep: true },
  { key: 'PEN', label: 'Costo en soles',   grupo: 'moneda' },
  { key: 'de_importacion', label: 'De carpeta de importación', grupo: 'imp', sep: true },
  { key: 'costo_pendiente', label: 'Costo final pendiente de aplicar', grupo: 'imp' },
  { key: 'con_costo_real',  label: 'Con costo real aplicado',          grupo: 'imp' },
  { key: 'sin_pv',     label: 'Sin precio de lista', grupo: 'otros', sep: true },
  { key: 'con_partida', label: 'Con código de partida', grupo: 'otros' }
]

const GRUPOS_LOTES = [
  { key: 'categoria', label: 'Categoría',  valor: l => _catMapLotes[_prodMapLotes[l.item_id]?.categoria_id] || '(sin categoría)' },
  { key: 'producto',  label: 'Producto',   valor: l => _prodMapLotes[l.item_id]?.nombre || '(sin producto)' },
  { key: 'marca',     label: 'Marca',      valor: l => _marMapLotes[_prodMapLotes[l.item_id]?.marca_id] || '(sin marca)' },
  { key: 'empresa',   label: 'Empresa',    valor: l => textoEmpresa(l.empresa_id) || '-' },
  { key: 'partida',   label: 'Partida',    valor: l => l.codigo_partida || '(sin partida)' },
  { key: 'unidad',    label: 'Unidad de medida', valor: l => l.unidad_medida || '-' },
  { key: 'moneda',    label: 'Moneda del costo', valor: l => l.moneda || 'PEN' },
  { key: 'carpeta',   label: 'Carpeta de importación', valor: l => l.carpeta_importacion_id ? `Carpeta ${l.carpeta_importacion_id}` : '(sin carpeta)' }
]

const CAMPOS_LOTES = [
  ...GRUPOS_LOTES.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'numero_lote', label: 'N° de lote', valor: l => l.numero_lote || '' },
  { key: 'sku',         label: 'Código / SKU', valor: l => _prodMapLotes[l.item_id]?.sku || '' },
  { key: 'cantidad',    label: 'Stock actual', valor: l => String(l.cantidad ?? '') },
  { key: 'unidades',    label: 'N° de unidades', valor: l => String(l.cantidad_unidades ?? '') },
  { key: 'peso_unidad', label: 'Peso por unidad', valor: l => String(l.peso_por_unidad ?? '') },
  { key: 'costo_unit',  label: 'Costo unitario',  valor: l => String(l.costo_unitario ?? '') },
  { key: 'costo_real',  label: 'Costo real',      valor: l => String(l.costo_real ?? '') },
  { key: 'costo_comercial', label: 'Costo comercial', valor: l => String(l.costo_comercial ?? '') },
  { key: 'pv_lista',    label: 'PV de lista',     valor: l => String(l.precio_lista ?? '') },
  { key: 'vencimiento', label: 'Fecha de vencimiento', valor: l => l.fecha_vencimiento || '' }
]

function _testFiltroLote(l, key) {
  const cant = parseFloat(l.cantidad) || 0
  const fv = l.fecha_vencimiento
  const dias = fv ? Math.ceil((new Date(fv) - new Date()) / 86400000) : null
  switch (key) {
    case 'con_stock': return cant > 0.0001
    case 'sin_stock': return cant <= 0.0001
    case 'vencidos':   return dias != null && dias < 0
    case 'por_vencer': return dias != null && dias >= 0 && dias <= 30
    case 'sin_venc':   return !fv
    case 'USD': case 'PEN': return (l.moneda || 'PEN') === key
    case 'de_importacion':  return !!l.carpeta_importacion_id
    case 'costo_pendiente': return !!l.carpeta_importacion_id && l.costo_real == null
    case 'con_costo_real':  return l.costo_real != null
    case 'sin_pv':       return !(parseFloat(l.precio_lista) > 0)
    case 'con_partida':  return !!String(l.codigo_partida || '').trim()
    default: return true
  }
}

function _textoBusquedaLote(l) {
  const p = _prodMapLotes[l.item_id]
  return `${l.numero_lote || ''} ${textoEmpresa(l.empresa_id)} ${l.codigo_partida || ''} ${p?.nombre || ''} ${p?.sku || ''}`.toLowerCase()
}

function _montarBuscadorLotes() {
  montarBuscadorOdoo('lotesBuscadorHost', {
    id: 'lotes',
    placeholder: 'Buscar por N° de lote, partida, producto o SKU...',
    filtros: FILTROS_LOTES,
    grupos: GRUPOS_LOTES,
    campos: CAMPOS_LOTES,
    rango: { label: '📅 Vencen entre', campo: l => l.fecha_vencimiento },
    valoresDe: (key) => {
      const def = CAMPOS_LOTES.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const l of (_loteLista || [])) { const v = def.valor(l); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.filtrarLotes()
  })
}

const _LOTES_ANTES = ['empresa', 'numero_lote', 'partida', 'codigo', 'producto']
const _LOTES_RESTO = ['peso_unidad', 'costo_unit', 'costo_total', 'costo_cif', 'costo_real', 'costo_comercial', 'pv_lista', 'vencimiento', 'dias_restantes']
const _lotesGruposAbiertos = new Set()

function _lotesHtmlAgrupado(lista, claves, filaHTML) {
  const defs = claves.map(k => GRUPOS_LOTES.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const vis = cols => cols.filter(c => !colStyle('lotes', c)).length
  const antes = vis(_LOTES_ANTES), resto = vis(_LOTES_RESTO)
  const n2 = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(l => filaHTML(l)).join('')
    const mapa = new Map()
    for (const l of filas) {
      const k = String(def.valor(l) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(l)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _lotesGruposAbiertos.has(clave)
      // Stock que QUEDA, no lo recibido. Se suma POR UNIDAD DE MEDIDA: los
      // lotes mezclan KG y UND, y una sola cifra juntándolos no significa
      // nada — mismo criterio que los subtotales por moneda (2026-12-24).
      const porUni = {}
      for (const l of hijas) {
        // Se usa la unidad del PRODUCTO, no la del lote: hay lotes marcados
        // 'UND' cuya cantidad está en KG, y el stock por producto (y todo el
        // resto del ERP) los suma como una sola unidad. Tomar la del lote
        // partía el subtotal en dos cifras que no cuadraban con Productos.
        const u = _prodMapLotes[l.item_id]?.unidad_medida || l.unidad_medida || '—'
        porUni[u] = (porUni[u] || 0) + (parseFloat(l.cantidad) || 0)
      }
      const unids = hijas.reduce((t, l) => t + (parseFloat(l.cantidad_unidades) || 0), 0)
      // Se descartan las unidades cuyo subtotal es 0 (lotes agotados): si no,
      // un grupo con todo su stock en KG mostraba igual un "0.00 UND" al lado.
      const todas = Object.entries(porUni).sort((a, b) => b[1] - a[1])
      const conSaldo = todas.filter(([, v]) => Math.abs(v) > 0.0001)
      const entradas = conSaldo.length ? conSaldo : todas.slice(0, 1)
      const mezcla = entradas.length > 1
      out += `<tr class="vg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._lotesToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="${antes}" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_escLote(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length} lote${hijas.length === 1 ? '' : 's'})</span>
          ${mezcla ? `<span style="font-weight:400; color:var(--text-secondary); margin-left:10px; font-size:0.78rem;" title="El stock se desglosa por unidad de medida porque sumarlas juntas no significa nada">${entradas.map(([u]) => _escLote(u)).join(' + ')}</span>` : ''}
        </td>
        <td data-col-tabla="lotes" data-col="stock" style="text-align:center; white-space:nowrap;${colStyle('lotes','stock') ? ' display:none;' : ''}"
            title="Stock actual del grupo (lo que queda, no lo que ingresó)">${entradas.map(([, v]) => n2(v)).join('<br>')}</td>
        <td data-col-tabla="lotes" data-col="unidad" style="text-align:center; white-space:nowrap;${colStyle('lotes','unidad') ? ' display:none;' : ''}">${entradas.map(([u]) => _escLote(u)).join('<br>')}</td>
        <td data-col-tabla="lotes" data-col="unidades" style="text-align:center;${colStyle('lotes','unidades') ? ' display:none;' : ''}">${unids ? n2(unids) : ''}</td>
        ${'<td></td>'.repeat(resto)}
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

const _escLote = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

window._lotesToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _lotesGruposAbiertos.has(clave) ? _lotesGruposAbiertos.delete(clave) : _lotesGruposAbiertos.add(clave)
  window.filtrarLotes()
}

export async function renderLotes(forzar = false) {
  try {
    const container = document.getElementById('tabla-lotes')
    if (!container) return

    if (!_loteLista || forzar) {
      _loteLista = await getLotes()
    }

    if (!_loteLista || _loteLista.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin lotes</p>'
      return
    }

    // Mapa de productos para no golpear la BD por cada lote (N+1)
    const [productos, _cats, _marcas] = await Promise.all([getItems(), getCategorias(), getMarcas()])
    const prodMap = {}
    productos.forEach(p => { prodMap[p.id] = p })
    _catMapLotes = {}; for (const c of (_cats || [])) _catMapLotes[c.id] = c.nombre
    _marMapLotes = {}; for (const m of (_marcas || [])) _marMapLotes[m.id] = m.nombre

    // Búsqueda en vivo (contiene, sobre la lista ya cacheada) por N° de
    // lote, código de partida o nombre del producto — igual que en
    // Productos/Proveedores.
    _prodMapLotes = prodMap
    _montarBuscadorLotes()
    const est = estadoBuscador('lotes')
    const busqueda = String(est.texto || '').trim().toLowerCase()
    let lotes = aplicarFiltros('lotes', _loteLista, (l, k) => _testFiltroLote(l, k))
    if (busqueda) lotes = lotes.filter(l => _textoBusquedaLote(l).includes(busqueda))

    if (lotes.length === 0) {
      container.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 20px;">Sin resultados para la búsqueda</p>'
      return
    }

    let html = `
      <table>
        <thead>
          <tr>
            <th data-col-tabla="lotes" data-col="empresa"${colStyle('lotes','empresa')}>Empresa</th>
            <th data-col-tabla="lotes" data-col="numero_lote"${colStyle('lotes','numero_lote')}>Lote</th>
            <th data-col-tabla="lotes" data-col="partida"${colStyle('lotes','partida')}>Partida</th>
            <th data-col-tabla="lotes" data-col="codigo"${colStyle('lotes','codigo')}>Código</th>
            <th data-col-tabla="lotes" data-col="producto"${colStyle('lotes','producto')}>Producto</th>
            <th data-col-tabla="lotes" data-col="stock"${colStyle('lotes','stock')}>Stock</th>
            <th data-col-tabla="lotes" data-col="unidad"${colStyle('lotes','unidad')}>Unidad</th>
            <th data-col-tabla="lotes" data-col="unidades"${colStyle('lotes','unidades')}>N° Unidades</th>
            <th data-col-tabla="lotes" data-col="peso_unidad"${colStyle('lotes','peso_unidad')}>Peso/Unidad</th>
            <th data-col-tabla="lotes" data-col="costo_unit"${colStyle('lotes','costo_unit')}>Costo Unit.</th>
            <th data-col-tabla="lotes" data-col="costo_total"${colStyle('lotes','costo_total')}>Costo Total Lote</th>
            <th data-col-tabla="lotes" data-col="costo_cif"${colStyle('lotes','costo_cif')} title="Costo de la factura de compra (sin IGV), en la moneda del lote">Costo CIF</th>
            <th data-col-tabla="lotes" data-col="costo_real"${colStyle('lotes','costo_real')} title="Costo CONTABLE final (NIC 2) por kg, en USD. Solo lectura: lo calcula la carpeta de importación y se aplica desde Importaciones → «Aplicar al lote».">Costo real 🔒</th>
            <th data-col-tabla="lotes" data-col="costo_comercial"${colStyle('lotes','costo_comercial')} title="Costo COMERCIAL (gestión) final por kg, en USD, desde la carpeta de importación.">Costo comercial</th>
            <th data-col-tabla="lotes" data-col="pv_lista"${colStyle('lotes','pv_lista')} title="Precio de venta de lista por kg, con IGV. Lo calcula y aplica CRM → Precios. Sirve de referencia en el PK/cotización.">PV lista inc. IGV</th>
            <th data-col-tabla="lotes" data-col="vencimiento"${colStyle('lotes','vencimiento')}>Vencimiento</th>
            <th data-col-tabla="lotes" data-col="dias_restantes"${colStyle('lotes','dias_restantes')}>Días Restantes</th>
          </tr>
        </thead>
        <tbody>
    `

    const hoy = new Date()

    // Una fila <tr>. Separada para reusarla al agrupar (2026-12-24).
    const _loteFilaHTML = (lote) => {
      const prod = prodMap[lote.item_id]
      const cantidad = parseFloat(lote.cantidad) || 0
      const costoUnit = parseFloat(lote.costo_unitario) || 0
      const costoTotalLote = cantidad * costoUnit

      let vencCell = '<span style="color:var(--text-secondary);">Sin vencimiento</span>'
      let diasCell = '-'
      if (lote.fecha_vencimiento) {
        const vencimiento = new Date(lote.fecha_vencimiento)
        const diasRestantes = Math.ceil((vencimiento - hoy) / (1000 * 60 * 60 * 24))
        let colorDias = 'color: var(--color-success);'
        if (diasRestantes < 0) colorDias = 'color: var(--color-danger); font-weight: bold;'
        else if (diasRestantes < 30) colorDias = 'color: var(--color-warning); font-weight: bold;'
        vencCell = window.formatDate(lote.fecha_vencimiento)
        diasCell = `<span style="${colorDias}">${diasRestantes} días</span>`
      }

      const pesoPorUnidad = lote.peso_por_unidad != null ? parseFloat(lote.peso_por_unidad) : null

      return `
        <tr>
          <td data-col-tabla="lotes" data-col="empresa"${colStyle('lotes','empresa')}>${badgeEmpresa(lote.empresa_id)}</td>
          <td data-col-tabla="lotes" data-col="numero_lote"${colStyle('lotes','numero_lote')}><strong>${lote.numero_lote || '-'}</strong></td>
          <td data-col-tabla="lotes" data-col="partida"${colStyle('lotes','partida')}>${lote.codigo_partida || '-'}</td>
          <td data-col-tabla="lotes" data-col="codigo"${colStyle('lotes','codigo')}>${prod?.sku || '-'}</td>
          <td data-col-tabla="lotes" data-col="producto"${colStyle('lotes','producto')}>${prod?.nombre || '-'}</td>
          <td data-col-tabla="lotes" data-col="stock" style="text-align: center; font-weight: bold;${colStyle('lotes','stock') ? ' display:none;' : ''}">${cantidad.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="lotes" data-col="unidad" style="text-align: center;${colStyle('lotes','unidad') ? ' display:none;' : ''}">${lote.unidad_medida || '-'}</td>
          <td data-col-tabla="lotes" data-col="unidades" style="text-align: center;${colStyle('lotes','unidades') ? ' display:none;' : ''}">${lote.cantidad_unidades != null ? parseFloat(lote.cantidad_unidades).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-'}</td>
          <td data-col-tabla="lotes" data-col="peso_unidad" style="text-align: center;${colStyle('lotes','peso_unidad') ? ' display:none;' : ''}">${pesoPorUnidad != null ? pesoPorUnidad.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '-'}</td>
          <td data-col-tabla="lotes" data-col="costo_unit"${colStyle('lotes','costo_unit')}>S/. ${costoUnit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="lotes" data-col="costo_total"${colStyle('lotes','costo_total')}>S/. ${costoTotalLote.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="lotes" data-col="costo_cif" style="white-space:nowrap;${colStyle('lotes','costo_cif') ? ' display:none;' : ''}">${_celdaCostoCIF(lote)}</td>
          <td data-col-tabla="lotes" data-col="costo_real" style="white-space:nowrap;${colStyle('lotes','costo_real') ? ' display:none;' : ''}">${_celdaCostoReal(lote)}</td>
          <td data-col-tabla="lotes" data-col="costo_comercial" style="white-space:nowrap;${colStyle('lotes','costo_comercial') ? ' display:none;' : ''}">${_celdaCostoComercial(lote)}</td>
          <td data-col-tabla="lotes" data-col="pv_lista" style="white-space:nowrap;${colStyle('lotes','pv_lista') ? ' display:none;' : ''}">${_celdaPVLista(lote)}</td>
          <td data-col-tabla="lotes" data-col="vencimiento"${colStyle('lotes','vencimiento')}>${vencCell}</td>
          <td data-col-tabla="lotes" data-col="dias_restantes"${colStyle('lotes','dias_restantes')}>${diasCell}</td>
        </tr>
      `
    }

    html += est.grupos.length
      ? _lotesHtmlAgrupado(lotes, est.grupos, _loteFilaHTML)
      : lotes.map(_loteFilaHTML).join('')

    html += '</tbody></table>'
    container.innerHTML = html
  } catch (error) {
    console.error('Error en renderLotes:', error)
    showToast('Error al cargar lotes', 'danger')
  }
}

// ─── Costo CIF / Costo real (2026-10-09, SQL 81) ────────────────────────────
// costo_real = CIF + costos de destino, por unidad, en la moneda ORIGINAL del
// lote. SOLO LECTURA (2026-10-27): lo escribe Importaciones → «Aplicar costo final al lote».
function _simMoneda(m) { return m === 'USD' ? '$' : 'S/' }
function _cifDe(lote) { return parseFloat(lote.costo_unit_original ?? lote.costo_unitario) || 0 }
function _celdaCostoCIF(lote) {
  const cif = _cifDe(lote)
  return cif ? `${_simMoneda(lote.moneda)} ${cif.toFixed(4)}` : '<span style="color:var(--text-secondary);">—</span>'
}
function _pctDestino(lote) {
  const cif = _cifDe(lote), real = parseFloat(lote.costo_real) || 0
  if (!cif || !real) return ''
  const pct = (real / cif - 1) * 100
  const color = pct < 0 ? 'var(--color-danger)' : 'var(--text-secondary)'
  return `<small id="lotePctReal-${lote.id}" style="display:block; color:${color}; font-size:0.72rem;">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% sobre CIF</small>`
}
function _celdaCostoReal(lote) {
  const v = lote.costo_real != null ? parseFloat(lote.costo_real) : null
  if (v == null) return `<span style="color:var(--text-secondary);" title="Aún no se aplicó el costo final de la carpeta">${lote.carpeta_importacion_id ? 'Pendiente' : '—'}</span>`
  return `<span title="Costo contable final (NIC 2). Solo lectura.">${_simMoneda(lote.moneda)} ${v.toFixed(4)}</span>${_pctDestino(lote)}`
}
function _celdaCostoComercial(lote) {
  const v = lote.costo_comercial != null ? parseFloat(lote.costo_comercial) : null
  if (v == null) return `<span style="color:var(--text-secondary);">${lote.carpeta_importacion_id ? 'Pendiente' : '—'}</span>`
  const cif = _cifDe(lote), pct = cif ? (v / cif - 1) * 100 : null
  return `${_simMoneda(lote.moneda)} ${v.toFixed(4)}${pct != null ? `<small style="display:block; color:var(--text-secondary); font-size:0.72rem;">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% sobre CIF</small>` : ''}`
}

// PV de lista (SQL 133): precio sugerido por kg con IGV, aplicado desde CRM → Precios
function _celdaPVLista(lote) {
  const v = lote.precio_lista != null ? parseFloat(lote.precio_lista) : null
  if (!(v > 0)) return '<span style="color:var(--text-secondary);" title="Se define en CRM → Precios">—</span>'
  const fecha = lote.precio_lista_at ? new Date(lote.precio_lista_at).toLocaleDateString('es-PE') : ''
  const mg = lote.margen_lista_pct != null ? `margen ${parseFloat(lote.margen_lista_pct).toFixed(1)}%` : ''
  return `<span title="${[mg, fecha && 'aplicado ' + fecha].filter(Boolean).join(' · ')}">${_simMoneda(lote.precio_lista_moneda || 'PEN')} ${v.toFixed(2)}</span>${mg ? `<small style="display:block; color:var(--text-secondary); font-size:0.72rem;">${mg}</small>` : ''}`
}

window.filtrarLotes = async function () {
  await renderLotes()
}

window.guardarLote = async function () {
  // 2026-09-25 (migración 57): lotes.cantidad/cantidad_unidades los calcula
  // la BD desde el Kardex. Este modal creaba/editaba lotes con stock SIN
  // fila de kardex (lote fantasma) → bloqueado por decisión de Luis. Se
  // deja la función para no romper el onclick del HTML.
  showToast('Crear o editar lotes sueltos está deshabilitado: el stock solo entra por Guía de Remisión (Compras) o Ajuste de Inventario (Inventario → Kardex). Desde 2026-09-25 lotes.cantidad se calcula del Kardex.', 'warning')
  return
  // eslint-disable-next-line no-unreachable
  try {
    const user = await getCurrentUser()
    if (!user) {
      showToast('Usuario no autenticado', 'danger')
      return
    }

    const productId = parseInt(document.getElementById('loteProducto')?.value || 0)
    const partidaId = parseInt(document.getElementById('lotePartida')?.value || 0) || null
    const numeroLote = document.getElementById('loteNumero')?.value?.trim() || ''
    const cantidad = parseFloat(document.getElementById('loteStock')?.value || 0)
    const unidadMedida = document.getElementById('loteUnidadMedida')?.value || 'KG'
    // cantidad_unidades = N° de bultos/cajas (dimensión distinta de cantidad,
    // que es el peso/medida total). Opcional: si no se indica, queda null
    // (nunca igual a "cantidad" — eran dos cosas distintas y antes se
    // confundían).
    const cantUnidades = parseInt(document.getElementById('loteUnidades')?.value || 0) || null
    const costoUnitario = parseFloat(document.getElementById('loteCosto')?.value || 0)
    const fechaVencimiento = document.getElementById('loteVencimiento')?.value || null

    if (!productId || !numeroLote || !cantidad || !costoUnitario) {
      showToast('Complete todos los campos requeridos (Producto, N° Lote, Stock, Costo)', 'warning')
      return
    }

    // Peso por unidad = cantidad total / N° de unidades (ej: 500kg en 25
    // bultos = 20kg por bulto). Solo se puede calcular si se indicó cuántas
    // unidades hay.
    const pesoPorUnidad = cantUnidades && cantUnidades > 0
      ? parseFloat((cantidad / cantUnidades).toFixed(4))
      : null

    // Columnas reales de lotes: item_id, cantidad (no product_id/stock/costo_destino)
    const lote = {
      item_id: productId,
      partida_id: partidaId,
      numero_lote: numeroLote,
      cantidad: cantidad,
      unidad_medida: unidadMedida,
      cantidad_unidades: cantUnidades,
      peso_por_unidad: pesoPorUnidad,
      costo_unitario: costoUnitario,
      fecha_vencimiento: fechaVencimiento,
      fecha_ingreso: new Date().toISOString().split('T')[0],
      created_by: user.db_id
    }

    await addLote(lote)
    showToast('Lote creado exitosamente', 'success')
    window.closeModal('modal-nuevo-lote')
    await renderLotes(true)
    const form = document.getElementById('formNewLote')
    if (form) form.reset()
  } catch (error) {
    console.error('Error en guardarLote:', error)
    showToast('Error al crear lote', 'danger')
  }
}

// ⚠️ 2026-09-05: los botones "Editar"/"Eliminar" de la tabla de Lotes se
// quitaron de la UI a propósito (ver memoria
// project_desincronizacion_lotes_stock_kardex). Esta pantalla escribía
// lotes.cantidad/cantidad_unidades directo con updateLote(), sin crear fila
// de kardex ni tocar stock_ubicaciones — eso dejaba "lotes fantasma" con
// stock sin ningún rastro auditable. Las funciones se dejan aquí por si
// algo interno todavía las referencia, pero NO deben volver a exponerse
// desde un botón sin antes hacerlas pasar por kardex + stock_ubicaciones
// (ver manual project_manual_integridad_crud_stock).
window.editarLote = async function (loteId) {
  try {
    const lote = await getLoteById(loteId)
    if (!lote) return

    document.getElementById('editLoteNumero').value = lote.numero_lote
    document.getElementById('editLoteStock').value = lote.cantidad
    document.getElementById('editLoteUnidadMedida').value = lote.unidad_medida || 'KG'
    document.getElementById('editLoteUnidades').value = lote.cantidad_unidades || ''
    document.getElementById('editLoteCosto').value = lote.costo_unitario
    if (document.getElementById('editLoteDestino')) document.getElementById('editLoteDestino').value = 0
    document.getElementById('editLoteVencimiento').value = lote.fecha_vencimiento || ''

    window.editingLoteId = loteId
    window.openModal('modal-editar-lote')
  } catch (error) {
    console.error('Error en editarLote:', error)
    showToast('Error al editar lote', 'danger')
  }
}

window.actualizarLote = async function () {
  // 2026-09-25 (migración 57): lotes.cantidad/cantidad_unidades los calcula
  // la BD desde el Kardex. Este modal creaba/editaba lotes con stock SIN
  // fila de kardex (lote fantasma) → bloqueado por decisión de Luis. Se
  // deja la función para no romper el onclick del HTML.
  showToast('Crear o editar lotes sueltos está deshabilitado: el stock solo entra por Guía de Remisión (Compras) o Ajuste de Inventario (Inventario → Kardex). Desde 2026-09-25 lotes.cantidad se calcula del Kardex.', 'warning')
  return
  // eslint-disable-next-line no-unreachable
  try {
    if (!window.editingLoteId) {
      showToast('Error: No se identificó el lote', 'danger')
      return
    }

    const loteId = window.editingLoteId
    const cantidad = parseFloat(document.getElementById('editLoteStock').value)
    const unidadMedida = document.getElementById('editLoteUnidadMedida')?.value || 'KG'
    const cantUnidades = parseInt(document.getElementById('editLoteUnidades')?.value || 0) || null
    // Recalcular peso por unidad si cambió el stock o el N° de unidades.
    const pesoPorUnidad = cantUnidades && cantUnidades > 0
      ? parseFloat((cantidad / cantUnidades).toFixed(4))
      : null

    const lote = {
      cantidad,
      unidad_medida: unidadMedida,
      cantidad_unidades: cantUnidades,
      peso_por_unidad: pesoPorUnidad,
      costo_unitario: parseFloat(document.getElementById('editLoteCosto').value),
      fecha_vencimiento: document.getElementById('editLoteVencimiento').value || null
    }

    await updateLote(loteId, lote)
    showToast('Lote actualizado', 'success')
    window.closeModal('modal-editar-lote')
    await renderLotes(true)
    window.editingLoteId = null
  } catch (error) {
    console.error('Error en actualizarLote:', error)
    showToast('Error al actualizar lote', 'danger')
  }
}

window.eliminarLote = async function (loteId) {
  try {
    const lote = await getLoteById(loteId)
    if (!lote) return

    if (!confirm(`¿Eliminar lote "${lote.numero_lote}"?`)) return

    const ok = await deleteLote(loteId)
    if (!ok) {
      showToast('No se pudo eliminar el lote (puede tener ventas asociadas)', 'danger')
      return
    }
    showToast('Lote eliminado', 'success')
    await renderLotes(true)
  } catch (error) {
    console.error('Error en eliminarLote:', error)
    showToast('Error al eliminar lote', 'danger')
  }
}
