// ============================================================================
// inventario/stock-zona.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { colStyle } from '../col-menu.js?v=25'
import { badgeEmpresa, textoEmpresa } from '../empresa.js?v=25'
import { getItems, getLotes, getMarcas, getAlmacenes, getUbicaciones, getStockUbicaciones, getCategorias, getFamilias, getFamiliaLotes, getCompras, getTiposCambio } from '../supabase-data.js?v=25'
import { empresasActivasCtx } from '../supabase-client.js?v=25'
import { showToast, pdfTablaUnaLinea } from '../helpers.js?v=25'
import { _fechaDDMMAAAA } from './kardex.js?v=25'
import { _aplicarOrdenFilas, _flechaOrden, _thOrden } from './resumen-stock.js?v=25'

// ============================================================================
// STOCK POR ZONA Y TRASLADOS INTERNOS (Etapa 2)
// ============================================================================
// stock_ubicaciones es la fuente de verdad de "cuánto de cada lote hay en
// cada zona". Un traslado interno mueve cantidad entre dos filas (mismo
// lote_id, distinto ubicacion_id) sin tocar lotes.cantidad ni el costeo, y
// deja rastro en kardex con tipo_movimiento='traslado_interno'.

// ============================================================================
// SUBTOTALES POR ZONA (2026-12-17) — cachés de apoyo
// ============================================================================
// renderStockZonas() se vuelve a ejecutar con CADA tecla del buscador, así que
// las tablas que no cambian entre teclazos se memorizan por 60 s. Sin esto,
// pedir compras + tipos_cambio en cada render haría 2 viajes de red por letra.
const _TTL_CACHE = 60_000
const _memo = (fn) => {
  let clave = null, promesa = null, t = 0
  return () => {
    const k = JSON.stringify(empresasActivasCtx?.() ?? null)
    if (clave !== k || !promesa || Date.now() - t > _TTL_CACHE) { clave = k; t = Date.now(); promesa = fn().catch(() => []) }
    return promesa
  }
}
// Compras completas: antes solo se bajaban en modo "comercial". Ahora también
// se usan para saber la FECHA DE LA FACTURA de cada lote (conversión a USD).
const _comprasCache = _memo(getCompras)

// Buscador de T.C. de VENTA por fecha. Regla de Luis (2026-12-17): el subtotal
// de "Costo Total Orig." va siempre en USD porque la mercadería se compra en
// USD; lo que se compró en soles se convierte con el T.C. de venta de la fecha
// de la factura (no el del día). SUNAT no publica T.C. los domingos ni
// feriados, así que se toma el último día publicado <= a esa fecha.
const _tcTablaCache = _memo(getTiposCambio)
async function _tcVentaBuscador() {
  const filas = await _tcTablaCache()
  const pares = (filas || [])
    .map(r => [String(r.fecha || '').slice(0, 10), parseFloat(r.venta) || 0])
    .filter(([f, v]) => f && v > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
  const fechas = pares.map(x => x[0]), ventas = pares.map(x => x[1])
  return (fecha) => {
    const f = String(fecha || '').slice(0, 10)
    if (!f || !fechas.length) return 0
    let lo = 0, hi = fechas.length - 1, r = -1
    while (lo <= hi) { const m = (lo + hi) >> 1; if (fechas[m] <= f) { r = m; lo = m + 1 } else hi = m - 1 }
    return r >= 0 ? ventas[r] : 0
  }
}

// Estado de plegado de las zonas. Vive en window (no en el DOM) porque el
// tbody se reconstruye entero en cada filtro y hay que recordar qué zonas
// dejó abiertas el usuario.
window._stockZonaPlegadas = window._stockZonaPlegadas instanceof Set ? window._stockZonaPlegadas : new Set()
window._stockZonaVistas   = window._stockZonaVistas   instanceof Set ? window._stockZonaVistas   : new Set()
window._stockZonaTocadas  = window._stockZonaTocadas  instanceof Set ? window._stockZonaTocadas  : new Set()

// Plegar/desplegar una zona SIN re-render: solo cambia el display de sus
// filas, así no se pierden los checkboxes ya marcados ni se vuelve a
// consultar nada.
window._stockZonaTogglePliegue = function (idx) {
  const z = (window._stockZonaZonas || [])[idx]
  if (z == null) return
  const plegadas = window._stockZonaPlegadas
  const ahoraPlegada = !plegadas.has(z)
  if (ahoraPlegada) plegadas.add(z); else plegadas.delete(z)
  window._stockZonaTocadas.add(z)
  document.querySelectorAll(`#tabla-resumen tr[data-zgrupo="${idx}"]`).forEach(tr => { tr.style.display = ahoraPlegada ? 'none' : '' })
  const caret = document.getElementById(`zcaret-${idx}`)
  if (caret) caret.textContent = ahoraPlegada ? '\u25b8' : '\u25be'
}

export async function renderStockZonas() {
  try {
    const container = document.getElementById('tabla-resumen')
    if (!container) return

    // Familias (SQL 66): si el checkbox "Agrupar por familia" está activo,
    // los lotes de una misma familia se suman en una sola fila por zona.
    const agruparFamilia = !!document.getElementById('chkAgruparFamilia')?.checked
    // Costo contable / comercial (2026-12-03): toggle de la vista; el export usa el mismo
    const modoCosto = document.getElementById('stockCostoModo')?.value || 'contable'
    const [stock, lotes, items, marcas, zonas, almacenes, categorias, familias, familiaLotes, compras] = await Promise.all([
      getStockUbicaciones(),
      getLotes(),
      getItems(),
      getMarcas(),
      getUbicaciones(),
      getAlmacenes(),
      getCategorias(),
      agruparFamilia ? getFamilias().catch(() => []) : [],
      agruparFamilia ? getFamiliaLotes().catch(() => []) : [],
      _comprasCache()
    ])
    const tcVenta = await _tcVentaBuscador()
    const compraMap = {}
    for (const c of (compras || [])) compraMap[c.id] = c
    // Comercial (definido con Luis 2026-11-30): importación con carpeta → lotes.costo_comercial (USD/kg × T.C.);
    // importación sin carpeta → contable (⚠); compra local → contable × (total factura ÷ base) = con IGV.
    const cuDe = (lote) => {
      const cont = parseFloat(lote.costo_unitario) || 0
      if (modoCosto !== 'comercial') return { cu: cont, origen: 'contable' }
      const compra = compraMap[lote.compra_id]
      const tc = parseFloat(lote.tipo_cambio) || parseFloat(compra?.tipo_cambio) || 1
      const esImp = !!lote.carpeta_importacion_id || !!lote.costo_carpeta_id || compra?.tipo_compra === 'importacion'
      if (esImp) { const com = parseFloat(lote.costo_comercial) || 0; return com > 0 ? { cu: com * tc, origen: 'carpeta' } : { cu: cont, origen: 'falta' } }
      const base = parseFloat(compra?.subtotal) || ((parseFloat(compra?.base_imponible_gravada) || 0) + (parseFloat(compra?.base_imponible_no_gravada) || 0))
      const f = base > 0 && parseFloat(compra?.total) > 0 ? parseFloat(compra.total) / base : 1
      return { cu: cont * f, origen: 'local' }
    }
    const familiaMap = {}
    for (const f of (familias || [])) familiaMap[f.id] = f
    // item_id|numero_lote(lower) -> familia_id
    const famDeLote = {}
    for (const fl of (familiaLotes || [])) {
      famDeLote[`${fl.item_id}|${String(fl.numero_lote || '').trim().toLowerCase()}`] = fl.familia_id
    }
    const catNombre = {}
    for (const c of (categorias || [])) catNombre[c.id] = c.nombre

    const almacenMap = {}
    for (const a of (almacenes || [])) almacenMap[a.id] = a
    const zonaMap = {}
    for (const z of (zonas || [])) zonaMap[z.id] = z
    const loteMap = {}
    for (const l of (lotes || [])) loteMap[l.id] = l
    const itemMap = {}
    for (const it of (items || [])) itemMap[it.id] = it
    const marcaMap = {}
    for (const m of (marcas || [])) marcaMap[m.id] = m

    // Poblar el filtro de zona (Almacén — Zona), preservando la selección
    // actual si sigue siendo válida — mismo patrón que filtroZonaAlmacen.
    const selFiltro = document.getElementById('filtroZonaStock')
    const valorPrevio = selFiltro?.value || ''
    if (selFiltro) {
      const opcionesZona = (zonas || [])
        .slice()
        .sort((a, b) => (almacenMap[a.almacen_id]?.nombre || '').localeCompare(almacenMap[b.almacen_id]?.nombre || '') || (a.nombre || '').localeCompare(b.nombre || ''))
        .map(z => `<option value="${z.id}">${almacenMap[z.almacen_id]?.nombre || '?'} — ${z.nombre}</option>`)
        .join('')
      selFiltro.innerHTML = '<option value="">-- Todas las zonas --</option>' + opcionesZona
      selFiltro.value = valorPrevio
    }
    const fZona = parseInt(selFiltro?.value || 0) || ''

    // Buscador global libre — actualiza en vivo con cada tecla (oninput,
    // mismo patrón que "buscarResumenStock" en el tab General), y busca en
    // producto, SKU, lote, marca y zona a la vez (antes solo dejaba elegir
    // un producto de una lista, uno por uno).
    const fBusqueda = (document.getElementById('buscarResumenStock')?.value || '').trim().toLowerCase()

    // Categoría (filtro compartido con la vista General) — 2026-10-16: antes
    // esta vista lo ignoraba y mostraba todas las categorías.
    const fCat = document.getElementById('filtroResumenCategoria')?.value || ''

    let stockConCantidad = (stock || []).filter(s => (parseFloat(s.cantidad) || 0) > 0)
    if (fZona) stockConCantidad = stockConCantidad.filter(s => s.ubicacion_id === fZona)
    if (fCat) stockConCantidad = stockConCantidad.filter(s => String(itemMap[loteMap[s.lote_id]?.item_id]?.categoria_id) === fCat)
    if (fBusqueda) {
      stockConCantidad = stockConCantidad.filter(s => {
        const lote = loteMap[s.lote_id]
        const item = lote ? itemMap[lote.item_id] : null
        const marca = lote?.marca_id ? marcaMap[lote.marca_id] : null
        const z = zonaMap[s.ubicacion_id]
        const almacen = z ? almacenMap[z.almacen_id] : null
        const texto = [
          item?.nombre, item?.sku, item?.codigo,
          lote?.numero_lote, marca?.nombre,
          z?.nombre, almacen?.nombre,
          lote ? familiaMap[famDeLote[`${lote.item_id}|${String(lote.numero_lote || '').trim().toLowerCase()}`]]?.nombre : null
        ].filter(Boolean).join(' ').toLowerCase()
        return texto.includes(fBusqueda)
      })
    }

    if (stockConCantidad.length === 0) {
      container.innerHTML = (fZona || fBusqueda || fCat)
        ? '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Sin stock con ese filtro.</p>'
        : '<p style="text-align:center; color:var(--text-secondary); padding:20px;">Sin stock registrado por zona todavía (se genera al recibir una Guía de Remisión).</p>'
      return
    }

    // Sin filtro de zona: se agrupa visualmente por Almacén—Zona (ordenando
    // por ahí primero) para que "agrupar" y "filtrar" sean la misma lista,
    // solo que sin filtro se ven todas las zonas juntas por bloques.
    const nombreZona = (g) => {
      const z = zonaMap[g.ubicacion_id]
      const a = z ? almacenMap[z.almacen_id] : null
      return `${a?.nombre || '?'} — ${z?.nombre || 'Zona #' + g.ubicacion_id}`
    }

    // Agrupa por Producto + N° de Lote (texto) + Zona: a nivel de BD cada
    // factura crea su propio `lotes.id` aunque comparta el mismo texto de
    // N° de Lote — es Identificación Específica por Adquisición a propósito
    // (ver _buscarLoteExistente en compras.js: LIR Art. 62°c / NIC 2 párr.
    // 24, costo distinto por tipo de cambio/factura, no se puede fusionar ni
    // promediar). Pero esta tabla solo responde "cuánto hay AHORA de este
    // lote en esta zona", así que se suman visualmente — el detalle por
    // factura sigue intacto en Kardex → Historial de Movimientos, y el
    // selector de Lote del modal de Traslado (ver
    // abrirModalTrasladoDesdeResumenZona) deja elegir de cuál factura
    // específica se descuenta. Reportado por Luis: lote SD60729 con 6 filas
    // idénticas en vez de 1 sumada (2026-09-21).
    const gruposMap = {}
    for (const s of stockConCantidad) {
      const lote = loteMap[s.lote_id]
      if (!lote) continue
      const claveLote = `${lote.item_id}|${String(lote.numero_lote || '').trim().toLowerCase()}`
      const famId = agruparFamilia ? famDeLote[claveLote] : null
      const key = famId ? `F${famId}|${s.ubicacion_id}` : `${claveLote}|${s.ubicacion_id}`
      if (!gruposMap[key]) {
        gruposMap[key] = {
          familiaId: famId || null,
          itemIds: new Set(),
          numerosLote: new Set(),
          marcaIds: new Set(),
          itemId: lote.item_id,
          numeroLote: lote.numero_lote || '-',
          marcaId: lote.marca_id,
          ubicacion_id: s.ubicacion_id,
          cantidad: 0,
          unidades: 0,
          valor: 0,
          costos: new Set(),
          valorOrig: 0,
          valorOrigUSD: 0,     // subtotal por zona: todo llevado a USD
          sinTCUSD: false,     // algún lote en soles sin T.C. publicado para su fecha
          valorTC: 0,
          costosOrig: new Set(),
          tcs: new Set(),
          monedas: new Set(),
          loteIds: [],
          empresaIds: new Set(),
          porEmp: {},            // empresa_id → { cantidad, unidades, valor, valorTC } (export por empresa)
          faltaCarpeta: false
        }
      }
      const g = gruposMap[key]
      g.cantidad += parseFloat(s.cantidad) || 0
      g.unidades += parseFloat(s.cantidad_unidades) || 0
      g.loteIds.push(s.lote_id)
      if (lote.empresa_id != null) g.empresaIds.add(lote.empresa_id)
      g.itemIds.add(lote.item_id)
      g.numerosLote.add(lote.numero_lote || '-')
      if (lote.marca_id) g.marcaIds.add(lote.marca_id)
      // Costo (2026-10-05): promedio ponderado por stock actual de todos los
      // ingresos (lotes.id) que comparten este N° de Lote en esta zona. Si
      // hubo >1 costo distinto se marca como "promedio" (celda sombreada).
      const { cu, origen } = cuDe(lote)
      if (origen === 'falta') g.faltaCarpeta = true
      g.valor += (parseFloat(s.cantidad) || 0) * cu
      {
        const pe = (g.porEmp[lote.empresa_id ?? 0] ||= { cantidad: 0, unidades: 0, valor: 0, valorTC: 0 })
        pe.cantidad += parseFloat(s.cantidad) || 0
        pe.unidades += parseFloat(s.cantidad_unidades) || 0
        pe.valor += (parseFloat(s.cantidad) || 0) * cu
        const tcL = parseFloat(lote.tipo_cambio) || 0
        pe.valorTC += (parseFloat(s.cantidad) || 0) * (tcL > 1.5 ? tcL : 0)   // lotes en soles (T.C. 1) → se completan con el T.C. del día al exportar
        pe.cantTC = (pe.cantTC || 0) + (tcL > 1.5 ? (parseFloat(s.cantidad) || 0) : 0)
      }
      g.costos.add(cu.toFixed(4))
      // Datos de la factura original (SQL 29: lotes.moneda / tipo_cambio /
      // costo_unit_original). Lotes antiguos sin esos campos = PEN, TC 1.
      const cantS = parseFloat(s.cantidad) || 0
      const mon = lote.moneda || 'PEN'
      const tc = parseFloat(lote.tipo_cambio) || 1
      const co = lote.costo_unit_original != null ? (parseFloat(lote.costo_unit_original) || 0) : (tc ? cu / tc : cu)
      g.monedas.add(mon)
      g.valorOrig += cantS * co
      g.valorTC += cantS * tc
      g.costosOrig.add(co.toFixed(4))
      g.tcs.add(tc.toFixed(4))
      // Importe original llevado a USD para el subtotal de zona: si el lote ya
      // está en USD se toma tal cual; si no, se divide el costo en soles entre
      // el T.C. de VENTA de la fecha de la factura (fecha_emision de la compra;
      // si el lote no tiene compra enlazada, su fecha_ingreso).
      if (mon === 'USD') {
        g.valorOrigUSD += cantS * co
      } else {
        const tcV = tcVenta(compraMap[lote.compra_id]?.fecha_emision || lote.fecha_ingreso)
        if (tcV > 0) g.valorOrigUSD += (cantS * cu) / tcV
        else g.sinTCUSD = true
      }
    }
    for (const g of Object.values(gruposMap)) {
      g.costo = g.cantidad > 0 ? g.valor / g.cantidad : 0
      g.esPromedio = g.costos.size > 1
      g.moneda = g.monedas.size > 1 ? 'Mixta' : [...g.monedas][0]
      // Costo original solo se promedia si todos los ingresos son de la
      // misma moneda — sumar USD con PEN no tiene sentido.
      g.costoOrig = g.monedas.size > 1 ? null : (g.cantidad > 0 ? g.valorOrig / g.cantidad : 0)
      g.costoOrigPromedio = g.monedas.size === 1 && g.costosOrig.size > 1
      g.tc = g.cantidad > 0 ? g.valorTC / g.cantidad : 1
      g.tcPromedio = g.tcs.size > 1
    }
    const filasAgrupadas = Object.values(gruposMap)

    // Textos por fila: una fila de familia junta varios productos/lotes/marcas.
    const _unicoOVarios = (set, fn) => set.size === 1 ? fn([...set][0]) : (set.size === 0 ? '-' : `Varios (${set.size})`)
    const txtSku = g => g.familiaId ? _unicoOVarios(g.itemIds, id => itemMap[id]?.sku || '-') : (itemMap[g.itemId]?.sku || '-')
    const txtProducto = g => g.familiaId ? (familiaMap[g.familiaId]?.nombre || 'Familia #' + g.familiaId) : (itemMap[g.itemId]?.nombre || 'Item #' + g.itemId)
    const txtCategoria = g => {
      const cats = new Set([...g.itemIds].map(id => itemMap[id]?.categoria_id))
      return _unicoOVarios(cats, c => catNombre[c] || '-')
    }
    const txtLote = g => g.familiaId ? `${g.numerosLote.size} lote${g.numerosLote.size === 1 ? '' : 's'}` : g.numeroLote
    const txtMarca = g => g.familiaId ? _unicoOVarios(g.marcaIds, id => marcaMap[id]?.nombre || '-') : (marcaMap[g.marcaId]?.nombre || '-')

    // Orden: por defecto se agrupa por zona (banners) igual que antes. Si el
    // usuario eligió una columna haciendo click en el encabezado, esa manda:
    // - con una sola zona filtrada (no hay banners) se ordena plano.
    // - con todas las zonas juntas, "Almacén — Zona" reordena los bloques;
    //   cualquier otra columna ordena DENTRO de cada bloque de zona, para no
    //   perder el agrupamiento visual que el banner promete.
    const stOrden = window._resumenStockOrden.zona
    const extractoresZona = {
      empresa:   g => [...g.empresaIds].map(textoEmpresa).join(' '),
      codigo:    g => txtSku(g),
      producto:  g => txtProducto(g),
      categoria: g => txtCategoria(g),
      lote:      g => txtLote(g),
      marca:     g => txtMarca(g),
      zona:      g => nombreZona(g),
      cantidad:  g => g.cantidad,
      unidades:  g => g.unidades,
      peso_unidad: g => g.unidades > 0 ? g.cantidad / g.unidades : 0,
      moneda:    g => g.moneda || '',
      tc:        g => g.tc,
      costo_orig: g => g.costoOrig ?? -1,
      costo:     g => g.costo,
      total_orig: g => g.costoOrig == null ? -1 : g.valorOrig,
      total_soles: g => g.valor
    }
    if (!fZona && stOrden.col && stOrden.col !== 'zona') {
      const getCol = extractoresZona[stOrden.col]
      const factor = stOrden.dir === 'desc' ? -1 : 1
      filasAgrupadas.sort((a, b) => {
        const z = nombreZona(a).localeCompare(nombreZona(b))
        if (z !== 0) return z
        const va = getCol(a), vb = getCol(b)
        const cmp = (typeof va === 'string' || typeof vb === 'string')
          ? String(va ?? '').localeCompare(String(vb ?? ''), 'es', { numeric: true, sensitivity: 'base' })
          : (va || 0) - (vb || 0)
        return cmp * factor
      })
    } else if (stOrden.col) {
      _aplicarOrdenFilas(filasAgrupadas, stOrden, extractoresZona)
    } else {
      filasAgrupadas.sort((a, b) => nombreZona(a).localeCompare(nombreZona(b)) || (a.numeroLote || '').localeCompare(b.numeroLote || ''))
    }

    // Para el reporte exportable (Excel/PDF con formato de almacén)
    window._stockZonaUltimo = { filas: filasAgrupadas, txtSku, txtProducto, txtLote, nombreZona, itemMap, modoCosto, fZona }

    // ── Subtotales por zona + TOTAL GENERAL (2026-12-17) ───────────────────
    // Se calculan sobre `filasAgrupadas`, que YA pasó por todos los filtros de
    // arriba (Buscar, Categoría, Zona, Agrupar por familia) — por eso cambiar
    // cualquier filtro recalcula los subtotales solo, sin lógica duplicada.
    // El orden ya deja las zonas contiguas en los 3 caminos de ordenamiento.
    const _nuevoAcc = () => ({ cantidad: 0, unidades: 0, valor: 0, valorOrigUSD: 0, lotes: 0, sinTCUSD: false })
    const _acumular = (acc, g) => {
      acc.cantidad += g.cantidad; acc.unidades += g.unidades
      acc.valor += g.valor; acc.valorOrigUSD += g.valorOrigUSD
      acc.lotes += 1
      if (g.sinTCUSD) acc.sinTCUSD = true
    }
    const totalesZona = new Map()
    const totalGeneral = _nuevoAcc()
    for (const g of filasAgrupadas) {
      const z = nombreZona(g)
      if (!totalesZona.has(z)) totalesZona.set(z, _nuevoAcc())
      _acumular(totalesZona.get(z), g)
      _acumular(totalGeneral, g)
    }
    const zonasLista = [...totalesZona.keys()]
    window._stockZonaZonas = zonasLista
    const zIdxDe = new Map(zonasLista.map((z, i) => [z, i]))
    // Al entrar, las zonas arrancan PLEGADAS (pedido de Luis): primero el
    // resumen, el detalle se abre a pedido. Excepción: si el filtro dejó una
    // sola zona y el usuario nunca la plegó a mano, se muestra abierta — si no
    // la tabla se vería vacía justo después de filtrar.
    for (const z of zonasLista) {
      if (!window._stockZonaVistas.has(z)) {
        window._stockZonaVistas.add(z)
        if (zonasLista.length > 1) window._stockZonaPlegadas.add(z)
      }
    }
    if (zonasLista.length === 1 && !window._stockZonaTocadas.has(zonasLista[0])) window._stockZonaPlegadas.delete(zonasLista[0])

    // UNA celda por columna (sin colspan): el menú "⋮" oculta columnas en vivo
    // cambiando el display de cada [data-col], así que un colspan quedaría
    // descuadrado al ocultar una columna. Mismo criterio que `pieAlineado`
    // (docs/DISENO_ESTANDAR.md §1.4).
    const _cel = (col, contenido = '', estilo = '') => {
      const st = `${estilo}${colStyle('stock-zonas', col) !== '' ? 'display:none;' : ''}`
      return `<td data-col-tabla="stock-zonas" data-col="${col}"${st ? ` style="${st}"` : ''}>${contenido}</td>`
    }
    const _n = (v, d = 2) => (v || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
    const _filaTotales = (acc, etiqueta, zIdx) => {
      const esTotal = zIdx == null
      const plegada = !esTotal && window._stockZonaPlegadas.has(etiqueta)
      const base = `background:var(--bg-secondary); font-weight:${esTotal ? '800' : '700'}; padding:6px 10px;${esTotal ? ' border-top:2px solid var(--border-color, #444);' : ''}`
      const der = base + 'text-align:right;'
      const caret = esTotal ? '' : `<span id="zcaret-${zIdx}" style="display:inline-block; width:14px;">${plegada ? '\u25b8' : '\u25be'}</span>`
      const pesoU = acc.unidades > 0 ? acc.cantidad / acc.unidades : 0
      const tipUSD = acc.sinTCUSD
        ? 'Suma en USD. \u26a0 Algún lote en soles no tiene T.C. publicado para la fecha de su factura: ese importe no está sumado.'
        : 'Suma en USD: los lotes en soles se convierten con el T.C. de venta de la fecha de su factura'
      const attrs = esTotal
        ? ' class="stock-zona-total"'
        : ` class="stock-zona-subtotal" onclick="window._stockZonaTogglePliegue(${zIdx})" style="cursor:pointer;" title="Click para mostrar u ocultar el detalle de esta zona"`
      return `<tr${attrs}>` +
        _cel('sel', '', base) +
        _cel('empresa', '', base) +
        _cel('codigo', '', base) +
        _cel('producto', `${caret} ${esTotal ? 'TOTAL GENERAL' : etiqueta}`, base) +
        _cel('categoria', '', base) +
        _cel('lote', `${acc.lotes} lote${acc.lotes === 1 ? '' : 's'}`, base + 'color:var(--text-secondary); font-weight:600;') +
        _cel('marca', '', base) +
        _cel('zona', esTotal ? `${zonasLista.length} zona${zonasLista.length === 1 ? '' : 's'}` : etiqueta, base) +
        _cel('cantidad', _n(acc.cantidad), der) +
        _cel('unidades', acc.unidades > 0 ? _n(acc.unidades, 0) : '-', der) +
        _cel('peso_unidad', pesoU > 0 ? _n(pesoU, 2) : '-', der) +
        _cel('moneda', '', base) +
        _cel('tc', '', base) +
        _cel('costo_orig', '', base) +
        _cel('costo', '', base) +
        `<td data-col-tabla="stock-zonas" data-col="total_orig" title="${tipUSD}" style="${der}${colStyle('stock-zonas', 'total_orig') !== '' ? 'display:none;' : ''}">${acc.sinTCUSD ? '\u26a0 ' : ''}$ ${_n(acc.valorOrigUSD)}</td>` +
        _cel('total_soles', `S/. ${_n(acc.valor)}`, der) +
        _cel('acciones', '', base) +
        '</tr>'
    }

    let html = `
      <table>
        <thead>
          <tr>
            <th data-col-tabla="stock-zonas" data-col="sel"${colStyle('stock-zonas','sel')}><input type="checkbox" id="stockZonasSelAll" title="Seleccionar todo" onchange="window._stockZonasToggleSelTodo(this.checked)"></th>
            ${_thOrden('zona', 'stock-zonas', 'empresa', 'Empresa')}
            ${_thOrden('zona', 'stock-zonas', 'codigo', 'Código')}
            ${_thOrden('zona', 'stock-zonas', 'producto', 'Producto')}
            ${_thOrden('zona', 'stock-zonas', 'categoria', 'Categoría')}
            ${_thOrden('zona', 'stock-zonas', 'lote', 'N° Lote')}
            ${_thOrden('zona', 'stock-zonas', 'marca', 'Marca')}
            ${_thOrden('zona', 'stock-zonas', 'zona', 'Almacén — Zona')}
            <th data-col-tabla="stock-zonas" data-col="cantidad" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','cantidad') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('cantidad')">Cantidad${_flechaOrden('zona', 'cantidad')}</th>
            <th data-col-tabla="stock-zonas" data-col="unidades" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','unidades') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('unidades')">Unidades${_flechaOrden('zona', 'unidades')}</th>
            <th data-col-tabla="stock-zonas" data-col="peso_unidad" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','peso_unidad') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('peso_unidad')" title="Cantidad ÷ Unidades de esta fila — no es el campo guardado en cada lote, ver nota en el código">Peso/Unidad${_flechaOrden('zona', 'peso_unidad')}</th>
            ${_thOrden('zona', 'stock-zonas', 'moneda', 'Moneda')}
            <th data-col-tabla="stock-zonas" data-col="tc" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','tc') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('tc')" title="Tipo de cambio de la factura original. Sombreado = promedio ponderado de varios ingresos">T.C.${_flechaOrden('zona', 'tc')}</th>
            <th data-col-tabla="stock-zonas" data-col="costo_orig" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','costo_orig') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('costo_orig')" title="Costo unitario en la moneda de la factura original">Costo Orig.${_flechaOrden('zona', 'costo_orig')}</th>
            <th data-col-tabla="stock-zonas" data-col="costo" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','costo') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('costo')" title="Costo unitario en soles. Sombreado = promedio ponderado de varios ingresos con distinto costo">Costo S/.${_flechaOrden('zona', 'costo')}</th>
            <th data-col-tabla="stock-zonas" data-col="total_orig" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','total_orig') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('total_orig')" title="Cantidad × costo unitario original, en la moneda de la factura">Costo Total Orig.${_flechaOrden('zona', 'total_orig')}</th>
            <th data-col-tabla="stock-zonas" data-col="total_soles" class="th-ordenable" style="text-align:right;${colStyle('stock-zonas','total_soles') ? ' display:none;' : ''}" onclick="window.ordenarResumenStock('total_soles')" title="Cantidad × costo unitario en soles (T.C. de la factura de compra)">Costo Total S/.${_flechaOrden('zona', 'total_soles')}</th>
            <th data-col-tabla="stock-zonas" data-col="acciones"${colStyle('stock-zonas','acciones')}>Acciones</th>
          </tr>
        </thead>
        <tbody>
    `
    let zonaAnterior = null
    for (const g of filasAgrupadas) {
      const etiquetaZona = nombreZona(g)
      const esFam = !!g.familiaId
      const tipLotes = esFam
        ? ' title="' + [...g.numerosLote].join(', ').replace(/"/g, '&quot;') + '"'
        : ''

      // Cabecera de zona: ahora trae los SUBTOTALES del grupo y pliega/despliega
      // su detalle al hacer click. Se muestra siempre (también con el filtro de
      // zona puesto), porque es la fila que lleva el subtotal.
      if (etiquetaZona !== zonaAnterior) {
        html += _filaTotales(totalesZona.get(etiquetaZona), etiquetaZona, zIdxDe.get(etiquetaZona))
        zonaAnterior = etiquetaZona
      }

      const _zi = zIdxDe.get(etiquetaZona)
      html += `
        <tr data-zgrupo="${_zi}"${window._stockZonaPlegadas.has(etiquetaZona) ? ' style="display:none;"' : ''}>
          <td data-col-tabla="stock-zonas" data-col="sel"${colStyle('stock-zonas','sel')}><input type="checkbox" class="stock-zona-sel" data-gidx="${filasAgrupadas.indexOf(g)}"></td>
          <td data-col-tabla="stock-zonas" data-col="empresa"${colStyle('stock-zonas','empresa')}>${[...g.empresaIds].map(badgeEmpresa).join(' ') || badgeEmpresa(null)}</td>
          <td data-col-tabla="stock-zonas" data-col="codigo"${colStyle('stock-zonas','codigo')}>${txtSku(g)}</td>
          <td data-col-tabla="stock-zonas" data-col="producto"${colStyle('stock-zonas','producto')}>${esFam ? '<span class="badge badge-info solo-pantalla" style="margin-right:6px;">Familia</span><strong>' + txtProducto(g) + '</strong>' : txtProducto(g)}</td>
          <td data-col-tabla="stock-zonas" data-col="categoria"${colStyle('stock-zonas','categoria')}>${txtCategoria(g)}</td>
          <td data-col-tabla="stock-zonas" data-col="lote"${colStyle('stock-zonas','lote')}${tipLotes}>${txtLote(g)}</td>
          <td data-col-tabla="stock-zonas" data-col="marca"${colStyle('stock-zonas','marca')}>${txtMarca(g)}</td>
          <td data-col-tabla="stock-zonas" data-col="zona"${colStyle('stock-zonas','zona')}>${etiquetaZona}</td>
          <td data-col-tabla="stock-zonas" data-col="cantidad" data-valor="${g.cantidad}" style="text-align:right; font-weight:bold;${colStyle('stock-zonas','cantidad') ? ' display:none;' : ''}">${g.cantidad.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="stock-zonas" data-col="unidades" data-valor="${g.unidades > 0 ? g.unidades : ''}" style="text-align:right;${colStyle('stock-zonas','unidades') ? ' display:none;' : ''}">${g.unidades > 0 ? g.unidades.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-'}</td>
          <td data-col-tabla="stock-zonas" data-col="peso_unidad" data-valor="${g.unidades > 0 ? g.cantidad / g.unidades : ''}" style="text-align:right;${colStyle('stock-zonas','peso_unidad') ? ' display:none;' : ''}" title="Cantidad ÷ Unidades de esta fila (suma de todas las facturas agrupadas)">${g.unidades > 0 ? (g.cantidad / g.unidades).toLocaleString('en-US', { maximumFractionDigits: 4 }) : '-'}</td>
          <td data-col-tabla="stock-zonas" data-col="moneda" class="${g.monedas.size > 1 ? 'costo-promedio' : ''}"${colStyle('stock-zonas','moneda')} title="${g.monedas.size > 1 ? 'Ingresos en distintas monedas: ' + [...g.monedas].join(' · ') : 'Moneda de la factura original'}">${g.moneda}</td>
          <td data-col-tabla="stock-zonas" data-col="tc" data-valor="${g.tc}" class="${g.tcPromedio ? 'costo-promedio' : ''}" style="text-align:right;${colStyle('stock-zonas','tc') ? ' display:none;' : ''}" title="${g.tcPromedio ? `Promedio ponderado de ${g.tcs.size} T.C.: ` + [...g.tcs].map(t => parseFloat(t).toFixed(3)).join(' · ') : 'T.C. de la factura original'}">${g.tc.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4 })}</td>
          <td data-col-tabla="stock-zonas" data-col="costo_orig" data-valor="${g.costoOrig == null ? '' : g.costoOrig}" class="${g.costoOrigPromedio ? 'costo-promedio' : ''}" style="text-align:right;${colStyle('stock-zonas','costo_orig') ? ' display:none;' : ''}" title="${g.costoOrig == null ? 'Monedas distintas: ver Costo S/.' : g.costoOrigPromedio ? `Promedio ponderado de ${g.costosOrig.size} ingresos: ` + [...g.costosOrig].map(c => parseFloat(c).toFixed(2)).join(' · ') : 'Costo único de la factura original'}">${g.costoOrig == null ? '—' : ({ USD: '$ ', EUR: '€ ' }[g.moneda] || 'S/. ') + g.costoOrig.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}</td>
          <td data-col-tabla="stock-zonas" data-col="costo" data-valor="${g.costo}" class="${g.esPromedio ? 'costo-promedio' : ''}" style="text-align:right;${colStyle('stock-zonas','costo') ? ' display:none;' : ''}" title="${modoCosto === 'comercial' ? (g.faltaCarpeta ? '⚠ Importación sin carpeta aplicada: se usa el costo contable. ' : 'Costo COMERCIAL. ') : ''}${g.esPromedio ? `Promedio ponderado de ${g.costos.size} ingresos: ` + [...g.costos].map(c => 'S/. ' + parseFloat(c).toFixed(2)).join(' · ') : 'Costo único del lote'}">${modoCosto === 'comercial' && g.faltaCarpeta ? '⚠ ' : ''}S/. ${g.costo.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })}</td>
          <td data-col-tabla="stock-zonas" data-col="total_orig" data-valor="${g.costoOrig == null ? '' : g.valorOrig}" style="text-align:right;${colStyle('stock-zonas','total_orig') ? ' display:none;' : ''}" title="${g.costoOrig == null ? 'Monedas distintas: ver Costo Total S/.' : 'Cantidad × costo original'}">${g.costoOrig == null ? '—' : ({ USD: '$ ', EUR: '€ ' }[g.moneda] || 'S/. ') + g.valorOrig.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="stock-zonas" data-col="total_soles" data-valor="${g.valor}" style="text-align:right; font-weight:600;${colStyle('stock-zonas','total_soles') ? ' display:none;' : ''}" title="Cantidad × costo S/.">S/. ${g.valor.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td data-col-tabla="stock-zonas" data-col="acciones"${colStyle('stock-zonas','acciones')}>${esFam ? '<span style="color:var(--text-secondary); font-size:0.8rem;" title="Desactiva Agrupar por familia para trasladar lote por lote">—</span>' : `<button class="btn btn-small btn-secondary" onclick="window.abrirModalTrasladoDesdeResumenZona(${g.itemId}, ${g.ubicacion_id})">Trasladar</button>`}</td>
        </tr>
      `
    }
    html += _filaTotales(totalGeneral, null, null)
    html += '</tbody></table>'
    container.innerHTML = html
  } catch (error) {
    console.error('Error en renderStockZonas:', error)
    showToast('Error al cargar el stock por zona', 'danger')
  }
}
window.renderStockZonas = renderStockZonas

// Checkbox "seleccionar todo" del header de "Por Ubicación" — mismo patrón
// que _kardexToggleSelTodo.
window._stockZonasToggleSelTodo = function (checked) {
  document.querySelectorAll('#tabla-resumen .stock-zona-sel').forEach(chk => { chk.checked = checked })
}

// ============================================================================
// RESUMEN DE STOCK "POR UBICACIÓN" — Exportar a Excel / PDF
// ============================================================================
// Mismo patrón que exportarKardexExcel: lee directamente del DOM ya
// renderizado (mismas columnas visibles del menú ⚙️, mismo filtro/orden
// aplicado), exporta solo las filas marcadas con checkbox o todas si no se
// marcó ninguna. Solo aplica al modo "Por Ubicación" (filasAgrupadas, una
// fila por N° de Lote + Zona) — en modo "General" no hay checkboxes.
// Texto de una celda para Excel/PDF, sin los elementos marcados
// .solo-pantalla (ej. la etiqueta "Familia" de las filas agrupadas).
function _textoCeldaExport(celda) {
  if (!celda) return ''
  const copia = celda.cloneNode(true)
  copia.querySelectorAll('.solo-pantalla').forEach(el => el.remove())
  return copia.textContent.trim().replace(/\s+/g, ' ')
}

function _filasVisiblesStockZonas() {
  const tabla = document.querySelector('#tabla-resumen table')
  if (!tabla) return null

  const thsExcluidos = new Set(['sel', 'acciones'])
  const ths = Array.from(tabla.querySelectorAll('thead th'))
    .filter(th => th.style.display !== 'none' && !thsExcluidos.has(th.dataset.col))

  const filasDatos = Array.from(tabla.querySelectorAll('tbody tr'))
    .filter(tr => tr.querySelector('.stock-zona-sel')) // descarta los banners de zona (sin checkbox)

  const marcadas = filasDatos.filter(tr => tr.querySelector('.stock-zona-sel')?.checked)
  const filasAExportar = marcadas.length > 0 ? marcadas : filasDatos

  return { ths, filasAExportar }
}

window.exportarStockZonasExcel = async function () {
  if (window._resumenStockModo !== 'zona') { showToast('Cambia a "Por Ubicación" para exportar esta tabla', 'warning'); return }
  const datos = _filasVisiblesStockZonas()
  if (!datos || datos.ths.length === 0) { showToast('No hay columnas visibles para exportar', 'warning'); return }
  const { ths, filasAExportar } = datos
  if (filasAExportar.length === 0) { showToast('No hay filas para exportar', 'warning'); return }

  // Encabezados en MAYÚSCULAS (xlsx community no soporta color/negrita real
  // de celda al escribir — ver decisión 2026-09-22) + fila de título y fecha
  // arriba, igual que el PDF (doc.text('Resumen de Stock...') + fecha),
  // para que ambos exportables se lean como el mismo reporte.
  const encabezados = ths.map(th => th.textContent.trim().replace(/[▲▼]/g, '').trim().toUpperCase())
  // Columnas numéricas (2026-10-05): se exportan como NÚMERO real (desde
  // data-valor, sin redondeo de pantalla) para poder aplicar fórmulas en
  // Excel. Costo S/. además con formato moneda soles; Costo Orig. sin
  // formato (puede ser USD o PEN según la fila — la moneda va en su columna).
  const FORMATO_NUM = {
    cantidad:    '#,##0.00',
    unidades:    '#,##0',
    peso_unidad: '#,##0.0000',
    tc:          '0.000',
    costo_orig:  '#,##0.0000',
    costo:       '"S/." #,##0.0000',
    total_orig:  '#,##0.00',
    total_soles: '"S/." #,##0.00'
  }
  const filasArray = filasAExportar.map(tr =>
    ths.map(th => {
      const col = th.dataset.col
      const celda = tr.querySelector(`[data-col="${col}"]`)
      if (FORMATO_NUM[col] && celda?.dataset.valor !== undefined) {
        const n = parseFloat(celda.dataset.valor)
        return Number.isFinite(n) ? n : ''
      }
      return _textoCeldaExport(celda)
    })
  )

  try {
    const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
    const fechaHoy = new Date().toISOString().slice(0, 10)
    const aoa = [
      ['RESUMEN DE STOCK — POR UBICACIÓN'],
      [`Generado: ${_fechaDDMMAAAA(fechaHoy)}`],
      [],
      encabezados,
      ...filasArray
    ]
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    // Formato numérico por columna (fila de datos empieza en la 5ta: título,
    // fecha, vacía, encabezados).
    ths.forEach((th, c) => {
      const fmt = FORMATO_NUM[th.dataset.col]
      if (!fmt || fmt === 'General') return
      for (let r = 0; r < filasArray.length; r++) {
        const cell = ws[XLSX.utils.encode_cell({ r: r + 4, c })]
        if (cell && cell.t === 'n') cell.z = fmt
      }
    })
    // Título ocupando todo el ancho de la tabla (misma idea que el PDF, que
    // pone el título como texto suelto arriba de la tabla).
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(0, encabezados.length - 1) } }]
    // Ancho de columna autoajustado al contenido más largo (encabezado o
    // dato) — lo más cerca que xlsx community permite de "se ve prolijo".
    ws['!cols'] = encabezados.map((h, i) => {
      const maxLen = Math.max(h.length, ...filasArray.map(f => String(f[i] ?? '').length))
      return { wch: Math.min(Math.max(maxLen + 2, 8), 90) }   // sin cortar: texto en una sola línea
    })
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Stock por Ubicación')
    await (await import('../shared/reporte-estilo.js?v=25')).escribirLibroXLSX(XLSX, wb, `Resumen_Stock_Por_Ubicacion_${fechaHoy}.xlsx`)
    showToast(`Excel exportado: ${filasAExportar.length} fila(s), ${ths.length} columna(s) ✅`, 'success')
  } catch (e) {
    console.error('exportarStockZonasExcel:', e)
    showToast('Error al generar el Excel: ' + e.message, 'danger')
  }
}

window.exportarStockZonasPDF = async function () {
  if (window._resumenStockModo !== 'zona') { showToast('Cambia a "Por Ubicación" para exportar esta tabla', 'warning'); return }
  const datos = _filasVisiblesStockZonas()
  if (!datos || datos.ths.length === 0) { showToast('No hay columnas visibles para exportar', 'warning'); return }
  const { ths, filasAExportar } = datos
  if (filasAExportar.length === 0) { showToast('No hay filas para exportar', 'warning'); return }

  const encabezados = ths.map(th => th.textContent.trim().replace(/[▲▼]/g, '').trim())
  const filasTexto = filasAExportar.map(tr =>
    ths.map(th => {
      const celda = tr.querySelector(`[data-col="${th.dataset.col}"]`)
      return _textoCeldaExport(celda)
    })
  )

  try {
    const { jsPDF } = await import('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm')
    // 2do intento (2026-09-21): el build "+esm" de jsdelivr de jspdf-autotable
    // NO exporta una función callable `autoTable(doc, opts)` como default —
    // eso era para el paquete instalado vía bundler/npm, que internamente
    // comparte la misma instancia de `jspdf`. Este build empaqueta su propia
    // copia de jsPDF aparte, así que su export por defecto es en realidad
    // `applyPlugin(jsPDFClass)`: una función que PARCHA la clase que le pases,
    // agregándole `.autoTable()` al prototipo (confirmado inspeccionando el
    // bundle: exporta `applyPlugin` junto con `default` como alias del mismo).
    // Por eso el 1er intento tiró "autoTable is not a function" al llamarlo
    // como `autoTable(doc, opts)` en vez de como `applyPlugin(jsPDF)`.
    const { applyPlugin } = await import('https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/+esm')
    applyPlugin(jsPDF)
    const fechaHoy = new Date().toISOString().slice(0, 10)
    // Cada celda en UNA sola línea: la letra se ajusta sola para que entre
    // en la hoja (pdfTablaUnaLinea, helpers.js — 2026-10-06).
    const NUM = new Set(['cantidad', 'unidades', 'peso_unidad', 'tc', 'costo_orig', 'costo', 'total_orig', 'total_soles'])
    const derecha = new Set(ths.map((th, i) => NUM.has(th.dataset.col) ? i : -1).filter(i => i >= 0))
    pdfTablaUnaLinea({
      jsPDF, titulo: 'Resumen de Stock — Por Ubicación', subtitulo: `Generado: ${_fechaDDMMAAAA(fechaHoy)}`,
      head: encabezados, body: filasTexto, derecha, archivo: `Resumen_Stock_Por_Ubicacion_${fechaHoy}.pdf`
    })
    showToast(`PDF exportado: ${filasAExportar.length} fila(s), ${ths.length} columna(s) ✅`, 'success')
  } catch (e) {
    console.error('exportarStockZonasPDF:', e)
    showToast('Error al generar el PDF: ' + e.message, 'danger')
  }
}


// ============================================================================
// REPORTE DE STOCK con formato de almacén (2026-12-03) — Excel con tema + PDF
// Columnas: Ítem · Artículo [código] · Lote · Caja/Bolsa · Peso por pqte · Cantidad
// disponible · U.M. · Costo S/ · Costo USD · Valor total S/ · Valor total USD.
// Cabecera y subtotal por zona; una HOJA por empresa (multiempresa); total general.
// Costo = el del toggle Contable/Comercial de la vista. Filas marcadas o todas.
// ============================================================================
async function _modeloStockReporte() {
  if (window._resumenStockModo !== 'zona') { showToast('Cambia a "Por Ubicación" para exportar el reporte de stock', 'warning'); return null }
  const U = window._stockZonaUltimo
  if (!U?.filas?.length) { showToast('No hay stock para exportar', 'warning'); return null }
  const marcadas = [...document.querySelectorAll('.stock-zona-sel:checked')].map(c => parseInt(c.dataset.gidx)).filter(n => !isNaN(n))
  const grupos = marcadas.length ? marcadas.map(i => U.filas[i]).filter(Boolean) : U.filas
  const { empresaById, nombreEmpresa } = await import('../empresa.js?v=25')
  const hoy = new Date(), dmy = `${String(hoy.getDate()).padStart(2, '0')}/${String(hoy.getMonth() + 1).padStart(2, '0')}/${hoy.getFullYear()}`
  const empIds = [...new Set(grupos.flatMap(g => Object.keys(g.porEmp).map(Number)))].sort((a, b) => a - b)
  let tcHoy = 0
  try { tcHoy = parseFloat(await (await import('../shared/tc-fecha.js?v=25')).tcDelDia(hoy.toISOString().slice(0, 10), 'venta')) || 0 } catch (_) {}
  const zonaTxt = U.fZona ? U.nombreZona(grupos[0]) : (new Set(grupos.map(U.nombreZona)).size === 1 ? U.nombreZona(grupos[0]) : 'TODAS LAS ZONAS')
  const hojas = empIds.map(emp => {
    const corto = (empresaById?.(emp)?.nombre_comercial || empresaById?.(emp)?.codigo || nombreEmpresa?.(emp) || 'EMPRESA').toString().toUpperCase()
    const filasEmp = grupos.filter(g => g.porEmp[emp]).map(g => {
      const pe = g.porEmp[emp], it = U.itemMap[g.itemId] || {}
      // T.C.: el de la factura de compra; lotes comprados en soles usan el T.C. del día
      const tcFact = pe.cantTC > 0 ? pe.valorTC / pe.cantTC : 0
      const tc = tcFact || tcHoy || 0
      const costoS = pe.cantidad > 0 ? pe.valor / pe.cantidad : 0
      return {
        zona: U.nombreZona(g), prod: U.txtProducto(g),
        art: `[${U.txtSku(g)}] ${U.txtProducto(g)}`, lote: U.txtLote(g), unid: pe.unidades,
        peso: pe.unidades > 0 ? pe.cantidad / pe.unidades : null, cant: pe.cantidad,
        um: (it.unidad_medida || 'kg').toLowerCase(), costoS, costoU: tc ? costoS / tc : 0,
        valS: pe.valor, valU: tc ? pe.valor / tc : 0, falta: g.faltaCarpeta
      }
    }).sort((a, b) => a.zona.localeCompare(b.zona) || a.prod.localeCompare(b.prod) || String(a.lote).localeCompare(String(b.lote), 'es', { numeric: true }))
    const filas = [], zonas = [...new Set(filasEmp.map(f => f.zona))]
    const suma = (arr, k) => arr.reduce((s, x) => s + (x[k] || 0), 0)
    let item = 0, prodPrev = null
    for (const z of zonas) {
      const fz = filasEmp.filter(f => f.zona === z)
      if (zonas.length > 1 || !U.fZona) filas.push({ tipo: 'grupo', texto: z.toUpperCase() })
      for (const f of fz) {
        if (f.prod !== prodPrev) { item++; prodPrev = f.prod }
        filas.push({ tipo: 'dato', v: [item, f.art + (f.falta && U.modoCosto === 'comercial' ? '  ⚠ sin carpeta' : ''), f.lote, f.unid || null, f.peso, f.cant, f.um, f.costoS, f.costoU, f.valS, f.valU] })
      }
      if (zonas.length > 1) filas.push({ tipo: 'subtotal', v: ['', `Subtotal ${z}`, '', suma(fz, 'unid'), null, suma(fz, 'cant'), '', null, null, suma(fz, 'valS'), suma(fz, 'valU')] })
    }
    filas.push({ tipo: 'total', v: ['', 'TOTALES', '', suma(filasEmp, 'unid'), null, suma(filasEmp, 'cant'), '', null, null, suma(filasEmp, 'valS'), suma(filasEmp, 'valU')] })
    return {
      nombre: corto, empresaId: emp || null,
      titulo: `STOCK ${corto} — ${zonaTxt} AL ${dmy}`,
      subtitulo: `Costo ${U.modoCosto === 'comercial' ? 'COMERCIAL (⚠ = importación sin carpeta, usa el contable)' : 'CONTABLE'} · ${filasEmp.length} lote(s)${marcadas.length ? ' · solo filas seleccionadas' : ''} · USD al T.C. de la compra${tcHoy ? ` (compras en soles: T.C. del día ${tcHoy.toFixed(3)})` : ''}`,
      columnas: [
        { h: 'Ítem', w: 6, fmt: 'int', align: 'center' }, { h: 'Artículo', w: 46, fmt: 'text' }, { h: 'Lote', w: 17, fmt: 'text', align: 'center' },
        { h: 'Caja/Bolsa', w: 11, fmt: 'qty' }, { h: 'Peso por pqte', w: 11, fmt: 'qty' }, { h: 'Cantidad disponible', w: 14, fmt: 'qty' },
        { h: 'U.M.', w: 6, fmt: 'text', align: 'center' }, { h: 'Costo soles', w: 11, fmt: 'money' }, { h: 'Costo USD', w: 11, fmt: 'money' },
        { h: 'Valor total soles', w: 15, fmt: 'soles' }, { h: 'Valor total USD', w: 15, fmt: 'usd' }
      ],
      filas
    }
  })
  return { hojas, archivo: `Stock_${zonaTxt.replace(/[^\w]+/g, '_')}_${hoy.toISOString().slice(0, 10)}`, dmy }
}

window.exportarStockReporteExcel = async function () {
  try {
    const m = await _modeloStockReporte(); if (!m) return
    const { excelDesdeModelo } = await import('../shared/reporte-estilo.js?v=25')
    await excelDesdeModelo({ archivo: m.archivo + '.xlsx', hojas: m.hojas, empresaId: m.hojas[0]?.empresaId })
    showToast(`Excel de stock exportado (${m.hojas.length} empresa${m.hojas.length > 1 ? 's' : ''}) ✅`, 'success')
  } catch (e) { console.error('exportarStockReporteExcel:', e); showToast('Error al generar el Excel: ' + e.message, 'danger') }
}

window.exportarStockReportePDF = async function () {
  try {
    const m = await _modeloStockReporte(); if (!m) return
    const [{ temaPDF }, PD] = await Promise.all([import('../shared/reporte-estilo.js?v=25'), import('../shared/pdf-documento.js?v=25')])
    const n = (v, d = 2) => v == null || v === '' ? '' : (typeof v === 'number' ? v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : String(v))
    const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    for (const h of m.hojas) {
      const { est, P } = await temaPDF(h.empresaId)
      const E = await PD.emisorPDF({ empresa_id: h.empresaId })
      const b = est.bordes ? `border:0.6px solid ${P.borde};` : `border-bottom:0.6px solid ${P.borde};`
      const dec = [0, null, null, 2, 2, 2, null, 2, 2, 2, 2]
      let zebra = 0
      const filasHtml = h.filas.map(f => {
        if (f.tipo === 'grupo') { zebra = 0; return `<tr><td colspan="11" style="background:${P.grupoBg}; color:${P.grupoTx}; font-weight:700; padding:5px 6px; ${b}">${esc(f.texto)}</td></tr>` }
        const bg = f.tipo === 'total' ? `background:${P.totBg}; color:${P.totTx}; font-weight:800;` : f.tipo === 'subtotal' ? `background:${P.subBg}; font-weight:700;` : (est.cebra && (zebra++ % 2) ? `background:${P.cebra};` : '')
        return `<tr style="${bg}">${f.v.map((v, i) => `<td style="${b} padding:4px 5px; ${i >= 3 && i !== 6 ? 'text-align:right;' : (i === 0 || i === 2 || i === 6 ? 'text-align:center;' : '')}">${esc(dec[i] == null ? (v ?? '') : (i === 0 ? (v || '') : n(v, i === 7 || i === 8 ? 2 : dec[i])))}</td>`).join('')}</tr>`
      }).join('')
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        body{font-family:${est.fuente}, Arial, sans-serif; color:#111827;} ${PD.cssCabeceraPDF(E.color, PD.textoSobre(E.color))}
        table{width:100%; border-collapse:collapse; font-size:${Math.max(7.5, est.tamano - 2)}px;}
        th{background:${P.cabBg}; color:${P.cabTx}; padding:6px 5px; font-size:${Math.max(7, est.tamano - 2.5)}px; text-transform:uppercase; ${P.lineaCab ? `border-bottom:2px solid ${P.lineaCab};` : b}}
        .tit{font-size:18px; font-weight:800; color:${P.titulo}; margin:14px 0 2px; ${P.subrayado ? 'text-decoration:underline;' : ''}} .sub{color:#6b7280; font-size:10px; margin-bottom:10px; font-style:italic;}
      </style></head><body>
        ${est.emisor ? PD.htmlCabeceraPDF(E, { colorTitulo: P.titulo, titulo: 'Reporte de stock', numero: m.dmy }) : ''}
        <div class="tit">${esc(h.titulo)}</div><div class="sub">${esc(h.subtitulo)}</div>
        <table><thead><tr>${h.columnas.map((c, i) => `<th style="text-align:${i >= 3 && i !== 6 ? 'right' : (i === 1 ? 'left' : 'center')};">${esc(c.h)}</th>`).join('')}</tr></thead><tbody>${filasHtml}</tbody></table>
      </body></html>`
      await PD.descargarPDFDesdeHTML(html, `${m.archivo}${m.hojas.length > 1 ? '_' + h.nombre.replace(/[^\w]+/g, '_') : ''}.pdf`, { numerar: h.titulo })
    }
    showToast('PDF de stock exportado ✅', 'success')
  } catch (e) { console.error('exportarStockReportePDF:', e); showToast('Error al generar el PDF: ' + e.message, 'danger') }
}
