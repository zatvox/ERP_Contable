// ============================================================================
// inventario/ajuste-inventario.js — parte de inventario.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=48'
import { getItems, getLotes, getLoteById, getAlmacenes, getUbicaciones, getStockUbicacionesByLote, addKardexMovimiento, addLote, deleteLote, getMarcas, getPartidas, getSuppliers, ultimoErrorInsert, getKardexById, getKardexByLote, deleteKardexMovimiento, ultimoErrorDelete, obtenerSiguienteNumeroSecuencia, getKardex } from '../supabase-data.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { renderKardex, _fechaDDMMAAAA } from './kardex.js?v=48'
// Saldos del kardex: simular antes de tocar, y reescribir las fotos despues.
import { lineaDeTiempo, recalcularSaldosLote } from './saldos-kardex.js?v=48'
import { supabase as supabaseCli } from '../supabase-client.js?v=48'
import { _repInvListos } from './reportes.js?v=48'
import { registrarAuditoria } from '../auditoria-log.js?v=48'

// ============================================================================
// AJUSTE DE INVENTARIO (KARDEX) — botón que estaba sin implementar
// ============================================================================
// El modal `modal-ajuste-kardex` existía en el HTML pero sus dos funciones
// nunca se escribieron, así que ambos botones lanzaban TypeError.
//
// Un ajuste corrige una diferencia entre el stock del sistema y el conteo
// físico. Como el costeo es por identificación específica, el ajuste se aplica
// SIEMPRE contra un lote concreto: sin lote no se sabría a qué costo entra o
// sale la mercadería.
//
// 2026-12-19: el selector listaba SOLO lotes, así que un ítem que todavía no
// tenía ningún lote era invisible y no había forma de darle su primer stock
// (Luis: "faltan ítems"). Ahora lista TODOS los ítems:
//   · value "L<id>"  → lote existente (comportamiento de siempre)
//   · value "I<id>"  → ítem sin lotes: el ajuste CREA el lote junto con su
//                      fila de kardex, solo en Ajuste Entrada (+).
// Esto no contradice el bloqueo de `guardarLote` (lotes.js, 2026-09-25): ahí
// se prohibió crear lotes SUELTOS, sin kardex — "el stock solo entra por Guía
// de Remisión o Ajuste de Inventario". Acá el lote nunca nace sin su kardex.

// ── Estado del ajuste multi-línea (2026-12-21) ─────────────────────────────
// Tipo, fecha, zona y motivo son COMUNES a todo el ajuste (decisión de Luis):
// un ajuste se lee en el kardex como "de entrada" o "de salida" completo. Lo
// que cambia por línea es el ítem/lote y sus cantidades.
let _ajusteLineas = []
let _ajusteLineaEditIdx = null   // null = agregando, número = editando esa línea

// Sugiere N° de Unidades a partir del peso_por_unidad del lote elegido y la
// Cantidad ya tecleada — mismo criterio que Despacho (Ventas) y Traslados.
// El campo se queda editable: esto solo rellena un valor de partida, el
// usuario lo puede corregir a mano (ej. una caja abierta a la mitad).
window._sugerirUnidadesAjusteKardex = function () {
  const sel = document.getElementById('ajusteKardexLote')
  const inpCant = document.getElementById('ajusteKardexCant')
  const inpUnid = document.getElementById('ajusteKardexUnidades')
  if (!sel || !inpCant || !inpUnid) return

  const pesoPorUnidad = parseFloat(sel.selectedOptions[0]?.getAttribute('data-peso-por-unidad') || '')
  const cantidad = parseFloat(inpCant.value || 0)
  if (pesoPorUnidad > 0 && cantidad > 0) {
    inpUnid.value = parseFloat((cantidad / pesoPorUnidad).toFixed(2))
  }
}

window.abrirModalAjusteKardex = async function () {
  try {
    _ajusteLineas = []
    _ajusteLineaEditIdx = null
    await _cargarCatalogosAjuste()

    const fecha = document.getElementById('ajusteKardexFecha')
    if (fecha) fecha.value = new Date().toISOString().split('T')[0]
    const concepto = document.getElementById('ajusteKardexConcepto')
    if (concepto) concepto.value = ''
    const selZona = document.getElementById('ajusteKardexZona')
    if (selZona) selZona.value = ''
    const selTipo = document.getElementById('ajusteKardexTipo')
    if (selTipo) selTipo.value = 'ajuste_entrada'

    _pintarLineasAjuste()
    window.openModal('modal-ajuste-kardex')
  } catch (e) {
    console.error('abrirModalAjusteKardex:', e)
    showToast('Error al abrir el ajuste: ' + e.message, 'danger')
  }
}

// Cambiar de Entrada a Salida con líneas de ítems sin lote cargadas no tiene
// sentido: no se puede dar salida a lo que todavía no existe.
window._ajusteKardexCambioTipo = function () {
  const tipo = document.getElementById('ajusteKardexTipo')?.value
  if (tipo !== 'ajuste_salida') return
  const nuevas = _ajusteLineas.filter(l => l.nuevoLote)
  if (!nuevas.length) return
  showToast(`Se quitaron ${nuevas.length} línea(s) de ítems sin lote: en un Ajuste Salida no se puede crear stock nuevo.`, 'warning')
  _ajusteLineas = _ajusteLineas.filter(l => !l.nuevoLote)
  _pintarLineasAjuste()
  window._ajusteKardexCambioItem()   // la opción "crear lote nuevo" depende del tipo
}

// Catálogos del sub-modal. Se cargan una vez por apertura del ajuste, no por
// cada línea: con 10 líneas serían 7 viajes de red repetidos.
async function _cargarCatalogosAjuste() {
  const [lotes, items, zonas, almacenes, marcas, partidas, proveedores] = await Promise.all([
    getLotes(), getItems(), getUbicaciones(), getAlmacenes(),
    getMarcas().catch(() => []), getPartidas().catch(() => []), getSuppliers().catch(() => [])
  ])
  const itemMap = {}; items.forEach(i => { itemMap[i.id] = i })
  const almacenMap = {}; (almacenes || []).forEach(a => { almacenMap[a.id] = a })
  const marcaMap = {}; (marcas || []).forEach(m => { marcaMap[m.id] = m })
  const loteMap = {}; (lotes || []).forEach(l => { loteMap[l.id] = l })
  window._ajusteCat = { lotes, items, zonas, almacenes, marcas, partidas, proveedores, itemMap, almacenMap, marcaMap, loteMap }

  // Paso 1 · ÍTEMS. Qué ítem aparece:
  //  · con lotes → SIEMPRE, sea cual sea su tipo_item: el lote ya existe y hay
  //    que poder ajustarlo (puede ser data vieja o un ítem ya inactivo).
  //  · sin lotes → solo `tipo_item = 'mercaderia'` y activo. El esquema es
  //    explícito (01_schema.sql): "servicio: sin lotes ni kardex; otro: gastos
  //    genéricos". Si entraran, se podría crear un lote de ALQUILERES.
  const lotesPorItem = {}
  for (const l of (lotes || [])) {
    if (!l.item_id) continue
    ;(lotesPorItem[l.item_id] ||= []).push(l)
  }
  for (const arr of Object.values(lotesPorItem)) {
    // Con stock primero: un Ajuste Entrada sobre un lote agotado es legítimo,
    // pero no es lo que se busca el 99% de las veces.
    arr.sort((a, b) => (parseFloat(b.cantidad || 0) > 0) - (parseFloat(a.cantidad || 0) > 0)
      || String(a.numero_lote || '').localeCompare(String(b.numero_lote || ''), 'es', { numeric: true }))
  }
  window._ajusteCat.lotesPorItem = lotesPorItem

  const selItem = document.getElementById('ajusteKardexItem')
  if (selItem) {
    selItem.innerHTML = '<option value="">-- Selecciona ítem --</option>' + (items || [])
      .filter(it => (lotesPorItem[it.id]?.length > 0) || (it.tipo_item === 'mercaderia' && it.activo !== false))
      .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'))
      .map(it => {
        const sku = it.sku || it.codigo || ''
        const n = (lotesPorItem[it.id] || []).length
        return `<option value="${it.id}">${_escInv(`${it.nombre || 'Item ' + it.id}${sku ? ` [${sku}]` : ''}`)} · ${n ? `${n} lote${n === 1 ? '' : 's'}` : 'sin lotes'}</option>`
      }).join('')
    selItem.onchange = () => window._ajusteKardexCambioItem()
  }

  const llenar = (id, filas, etiqueta, textoVacio) => {
    const e = document.getElementById(id)
    if (!e) return
    e.innerHTML = `<option value="">${textoVacio}</option>` + (filas || []).slice()
      .sort((a, b) => String(etiqueta(a)).localeCompare(String(etiqueta(b)), 'es'))
      .map(f => `<option value="${f.id}">${_escInv(etiqueta(f))}</option>`).join('')
  }
  llenar('ajusteKardexNLMarca', marcas, m => m.nombre || '', '-- Sin marca --')
  llenar('ajusteKardexNLProveedor', proveedores, p => p.nombre_razon_social || p.nombre || p.razon_social || ('Contacto ' + p.id), '-- Sin proveedor --')
  llenar('ajusteKardexNLPartida', partidas, p => `${p.codigo || p.partida || ''} ${p.descripcion || ''}`.trim(), '-- Sin partida --')

  // Zona real (almacén no virtual). Desde 50_stock_ubicaciones_vista_kardex.sql
  // "Por Zona" es una VISTA calculada desde kardex.ubicacion_*_id: sin zona el
  // ajuste movería el lote pero no aparecería en ninguna zona
  // (ver memoria project_desincronizacion_lotes_stock_kardex).
  const selZona = document.getElementById('ajusteKardexZona')
  if (selZona) {
    selZona.innerHTML = '<option value="">-- Selecciona zona --</option>' +
      (zonas || []).filter(z => !almacenMap[z.almacen_id]?.es_virtual)
        .sort((a, b) => (almacenMap[a.almacen_id]?.nombre || '').localeCompare(almacenMap[b.almacen_id]?.nombre || '') || (a.nombre || '').localeCompare(b.nombre || ''))
        .map(z => `<option value="${z.id}">${almacenMap[z.almacen_id]?.nombre || '?'} — ${z.nombre}</option>`).join('')
  }
}

// ── Tabla de líneas del ajuste ─────────────────────────────────────────────
function _pintarLineasAjuste() {
  const cont = document.getElementById('ajusteKardexTablaLineas')
  if (!cont) return
  if (!_ajusteLineas.length) {
    cont.innerHTML = '<p style="text-align:center; color:var(--text-secondary); padding:18px;">Sin productos todavía. Usa «+ Agregar producto».</p>'
    return
  }
  const n = (v, d = 2) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  const totalCant = _ajusteLineas.reduce((a, l) => a + l.cantidad, 0)
  const totalUnid = _ajusteLineas.reduce((a, l) => a + l.unidades, 0)
  const totalVal  = _ajusteLineas.reduce((a, l) => a + l.cantidad * l.costo, 0)
  cont.innerHTML = `
    <table>
      <thead><tr>
        <th style="width:34px;">#</th>
        <th>Producto</th>
        <th>Lote</th>
        <th style="text-align:right; width:110px;">Cantidad</th>
        <th style="text-align:right; width:90px;">Unidades</th>
        <th style="text-align:right; width:120px;">Costo Unit.</th>
        <th style="text-align:right; width:120px;">Total</th>
        <th style="width:160px;">Acciones</th>
      </tr></thead>
      <tbody>
        ${_ajusteLineas.map((l, i) => `<tr>
          <td>${i + 1}</td>
          <td>${_escInv(l.nombreItem)}</td>
          <td>${_escInv(l.numeroLote)}${l.nuevoLote ? ' <span class="badge badge-info">nuevo</span>' : ''}</td>
          <td style="text-align:right;">${n(l.cantidad, 3)}</td>
          <td style="text-align:right;">${l.unidades > 0 ? n(l.unidades, 0) : '-'}</td>
          <td style="text-align:right;">${n(l.costo, 6)}</td>
          <td style="text-align:right; font-weight:600;">${n(l.cantidad * l.costo)}</td>
          <td style="white-space:nowrap;">
            <button class="btn btn-small btn-secondary" onclick="window.editarLineaAjuste(${i})">Editar</button>
            <button class="btn btn-small btn-danger" onclick="window.quitarLineaAjuste(${i})">Quitar</button>
          </td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr style="background:var(--bg-secondary); font-weight:700;">
        <td colspan="3" style="text-align:right;">Totales</td>
        <td style="text-align:right;">${n(totalCant, 3)}</td>
        <td style="text-align:right;">${totalUnid > 0 ? n(totalUnid, 0) : '-'}</td>
        <td></td>
        <td style="text-align:right;">${n(totalVal)}</td>
        <td></td>
      </tr></tfoot>
    </table>`
}

window.quitarLineaAjuste = function (idx) {
  _ajusteLineas.splice(idx, 1)
  _pintarLineasAjuste()
}

window.editarLineaAjuste = function (idx) {
  _ajusteLineaEditIdx = idx
  window.abrirSubmodalLineaAjuste(_ajusteLineas[idx])
}

// ── Sub-modal de línea ─────────────────────────────────────────────────────
window.abrirSubmodalLineaAjuste = function (linea = null) {
  if (linea == null) _ajusteLineaEditIdx = null
  const t = document.getElementById('tituloLineaAjuste')
  if (t) t.textContent = linea ? 'Editar producto' : 'Agregar producto'

  const set = (id, v) => { const e = document.getElementById(id); if (e) e.value = v }
  set('ajusteKardexItem', linea ? linea.itemId : '')
  window._ajusteKardexCambioItem()                    // llena los lotes de ese ítem
  set('ajusteKardexLote', linea ? (linea.nuevoLote ? '__nuevo__' : linea.loteId) : '')
  set('ajusteKardexCant', linea ? linea.cantidad : '')
  set('ajusteKardexUnidades', linea && linea.unidades ? linea.unidades : '')
  set('ajusteKardexCosto', linea ? linea.costo : '')
  const nl = linea?.nuevoLote || {}
  set('ajusteKardexNLNumero', nl.numeroLote || '')
  set('ajusteKardexNLMarca', nl.marcaId || '')
  set('ajusteKardexNLMoneda', nl.moneda || 'PEN')
  set('ajusteKardexNLTC', nl.tipoCambio || '1.0000')
  set('ajusteKardexNLPesoUnidad', nl.pesoPorUnidad || '')
  set('ajusteKardexNLProveedor', nl.proveedorId || '')
  set('ajusteKardexNLFactura', nl.numeroFactura || '')
  set('ajusteKardexNLPartida', nl.partidaId || '')
  // Al editar una línea siempre es UN lote: generar varios desde "editar"
  // crearía lotes de la nada.
  set('ajusteKardexNLCantidadLotes', '1')
  set('ajusteKardexNLDesde', '')
  window._ajusteKardexPreviewLotes()

  window._ajusteKardexCambioLote()
  _vincularTCLineaAjuste()
  window.openModal('modal-linea-ajuste')
}

// Ley del sistema (2026-11-09): todo T.C. que depende de una fecha se
// actualiza solo al cambiar esa fecha. Lado "compra": el lote ENTRA al
// inventario, igual criterio que una compra (Art. 61° LIR).
function _vincularTCLineaAjuste() {
  const tcNL = document.getElementById('ajusteKardexNLTC')
  if (!tcNL) return
  import('../shared/tc-fecha.js?v=48').then(({ vincularTCaFecha, tcDelDia }) => {
    vincularTCaFecha({
      fecha: 'ajusteKardexFecha', tc: 'ajusteKardexNLTC', lado: 'compra',
      cuando: () => (document.getElementById('ajusteKardexNLMoneda')?.value || 'PEN') !== 'PEN'
    })
    const selMon = document.getElementById('ajusteKardexNLMoneda')
    if (selMon) selMon.onchange = async () => {
      if (selMon.value === 'PEN') { tcNL.value = '1.0000'; return }
      const v = await tcDelDia(document.getElementById('ajusteKardexFecha')?.value, 'compra')
      if (v) tcNL.value = v
    }
  }).catch(() => {})
}

// Muestra u oculta el bloque de "crear lote" según lo elegido. Se usa
// style.display y NO el atributo `hidden`: el bloque trae estilos inline
// (flex-direction, gap) y cualquier `display` inline pisa al `hidden` del
// user-agent, así que con `hidden` el bloque se quedaba visible.
// Paso 1 → Paso 2: al elegir el ítem se recarga su lista de lotes, siempre con
// la opción de crear uno nuevo al final. Antes la creación de lote solo se
// ofrecía en ítems SIN lotes, así que no había forma de agregarle un lote
// nuevo a un ítem que ya tenía (p. ej. el índigo) — ese era el hueco.
// En Ajuste Salida la opción no aparece: no se saca stock de lo que no existe.
window._ajusteKardexCambioItem = function () {
  const itemId = parseInt(document.getElementById('ajusteKardexItem')?.value || 0) || 0
  const selLote = document.getElementById('ajusteKardexLote')
  const hint = document.getElementById('ajusteKardexLoteHint')
  const cat = window._ajusteCat || {}
  const esEntrada = (document.getElementById('ajusteKardexTipo')?.value || 'ajuste_entrada') === 'ajuste_entrada'
  if (!selLote) return

  if (!itemId) {
    selLote.innerHTML = '<option value="">-- Elige primero el ítem --</option>'
    if (hint) hint.textContent = 'Elige un lote existente o crea uno nuevo.'
    window._ajusteKardexCambioLote()
    return
  }

  const propios = cat.lotesPorItem?.[itemId] || []
  const opts = propios.map(l => {
    const marca = l.marca_id ? (cat.marcaMap?.[l.marca_id]?.nombre || '') : ''
    return `<option value="${l.id}" data-costo="${l.costo_unitario || 0}" data-peso-por-unidad="${l.peso_por_unidad || ''}">` +
           `${_escInv(l.numero_lote || String(l.id))}${marca ? ' · ' + _escInv(marca) : ''} (stock ${parseFloat(l.cantidad || 0)})</option>`
  })
  if (esEntrada) opts.push('<option value="__nuevo__">➕ Crear lote nuevo…</option>')

  selLote.innerHTML = (propios.length ? '<option value="">-- Selecciona lote --</option>' : '') + opts.join('')
  // Un ítem sin lotes solo puede ir por "crear nuevo": se preselecciona para
  // ahorrar el clic obvio.
  selLote.value = propios.length ? '' : (esEntrada ? '__nuevo__' : '')

  if (hint) {
    hint.textContent = !propios.length
      ? (esEntrada ? 'Este ítem no tiene lotes: se creará uno.' : 'Este ítem no tiene lotes, no se le puede dar salida.')
      : `${propios.length} lote(s) disponible(s)${esEntrada ? ' · o crea uno nuevo' : ''}.`
  }
  window._ajusteKardexCambioLote()
}

// Paso 2: el bloque de creación aparece solo con "crear lote nuevo", y el
// costo/unidades se prellenan desde el lote elegido.
// Se usa style.display y NO el atributo `hidden`: el bloque trae estilos
// inline (flex-direction, gap) y cualquier `display` inline pisa al `hidden`
// del user-agent, así que con `hidden` el bloque se quedaba visible.
window._ajusteKardexCambioLote = function () {
  const selLote = document.getElementById('ajusteKardexLote')
  const bloque = document.getElementById('ajusteKardexNuevoLote')
  const esNuevo = (selLote?.value || '') === '__nuevo__'
  if (bloque) bloque.style.display = esNuevo ? 'flex' : 'none'

  // El título del bloque dice la verdad en los dos casos: un ítem con 28 lotes
  // al que le agregas uno más NO es "un ítem sin lotes".
  const titulo = document.getElementById('ajusteKardexNLTitulo')
  if (titulo && esNuevo) {
    const itemId = parseInt(document.getElementById('ajusteKardexItem')?.value || 0) || 0
    const n = (window._ajusteCat?.lotesPorItem?.[itemId] || []).length
    titulo.textContent = n
      ? `Se creará un lote NUEVO para este ítem (ya tiene ${n})`
      : 'Este ítem todavía no tiene lotes — se creará el primero'
  }

  const inpCosto = document.getElementById('ajusteKardexCosto')
  const costo = selLote?.selectedOptions[0]?.getAttribute('data-costo')
  if (inpCosto && !esNuevo && costo && !inpCosto.value) inpCosto.value = parseFloat(costo).toFixed(6)
  window._sugerirUnidadesAjusteKardex()
}

// ── Numeración correlativa de lotes (2026-12-22) ───────────────────────────
// Luis carga tandas de rollos que comparten raíz y solo cambian el sufijo
// (LT.1824-01 … -26). Escribe la BASE y el sistema numera.
//
// Si la base YA termina en un sufijo numérico ("LT-25035-03"), ese número se
// toma como inicio y se quita de la raíz: pedir 3 lotes da -03, -04, -05 y no
// el absurdo "LT-25035-03-01". El ancho del sufijo se respeta, así que -03
// sigue con -04 (dos dígitos) y -003 con -004.
function _numerosLote(base, cantidad, desdeManual) {
  const txt = String(base || '').trim()
  if (!txt) return []
  const n = Math.max(1, parseInt(cantidad) || 1)

  // ¿El número final es un CORRELATIVO que hay que continuar, o parte del
  // nombre? Se decide por longitud: un correlativo de tanda es corto (1-3
  // dígitos), un código de producto no. Sin esta regla "LT-25035" x3 daba
  // LT-25035, LT-25036, LT-25037 — incrementaba el nombre en vez de numerar.
  const m = txt.match(/^(.*?)([-._])(\d{1,3})$/)
  let raiz = txt, sep = '-', ancho = 2, desde = 1
  if (m) { raiz = m[1]; sep = m[2]; ancho = m[3].length; desde = parseInt(m[3]) }

  // Un solo lote y sin "empezar en": se respeta exactamente lo que escribió.
  if (n === 1 && (desdeManual === '' || desdeManual == null)) return [txt]

  if (desdeManual !== '' && desdeManual != null) desde = parseInt(desdeManual) || 0
  else if (!m) desde = 1

  const out = []
  for (let i = 0; i < n; i++) out.push(`${raiz}${sep}${String(desde + i).padStart(ancho, '0')}`)
  return out
}

window._ajusteKardexPreviewLotes = function () {
  const prev = document.getElementById('ajusteKardexNLPreview')
  const hint = document.getElementById('ajusteKardexCantHint')
  if (!prev) return
  const base = document.getElementById('ajusteKardexNLNumero')?.value || ''
  const n = parseInt(document.getElementById('ajusteKardexNLCantidadLotes')?.value || 1) || 1
  const desde = document.getElementById('ajusteKardexNLDesde')?.value ?? ''
  const nums = _numerosLote(base, n, desde)

  if (hint) {
    hint.textContent = n > 1
      ? `Cantidad y costo son POR LOTE: cada uno de los ${n} nace igual y después editas los que difieran.`
      : 'Déjala en 0 si solo corriges N° de Unidades.'
  }

  if (!base.trim()) { prev.textContent = ''; return }

  const existentes = _lotesEnChoque(nums)
  const aviso = existentes.length
    ? `<br><span style="color:var(--color-danger);">⚠ Ya existe(n): ${existentes.slice(0, 5).map(_escInv).join(', ')}${existentes.length > 5 ? ` y ${existentes.length - 5} más` : ''}</span>`
    : ''

  if (nums.length === 1) { prev.innerHTML = `Se creará: <strong>${_escInv(nums[0])}</strong>` + aviso; return }

  const muestra = nums.length <= 4 ? nums : [nums[0], nums[1], '…', nums[nums.length - 1]]
  prev.innerHTML = `Se crearán <strong>${nums.length}</strong>: ${muestra.map(x => x === '…' ? '…' : `<strong>${_escInv(x)}</strong>`).join(', ')}` + aviso
}

// Choque de N° de lote: `lotes.numero_lote` es único POR TENANT (SQL 164), y
// además no puede repetirse dentro del mismo ajuste. Se usa igual en el
// preview y al guardar, para que el aviso y el bloqueo nunca discrepen.
function _lotesEnChoque(nums) {
  const cat = window._ajusteCat || {}
  return nums.filter(x =>
    (cat.lotes || []).some(l => String(l.numero_lote || '').trim().toLowerCase() === x.toLowerCase()) ||
    _ajusteLineas.some((l, i) => i !== _ajusteLineaEditIdx && l.nuevoLote && l.nuevoLote.numeroLote.toLowerCase() === x.toLowerCase()))
}

window.guardarLineaAjuste = async function () {
  const itemId = parseInt(document.getElementById('ajusteKardexItem')?.value || 0) || 0
  const valLote = document.getElementById('ajusteKardexLote')?.value || ''
  if (!itemId)  { _marcarFalta('ajusteKardexItem'); showToast('Selecciona el ítem', 'warning'); return }
  if (!valLote) { _marcarFalta('ajusteKardexLote'); showToast('Selecciona el lote o crea uno nuevo', 'warning'); return }

  const esNuevo = valLote === '__nuevo__'
  const tipo = document.getElementById('ajusteKardexTipo')?.value
  if (esNuevo && tipo !== 'ajuste_entrada') {
    showToast('Crear un lote solo se puede en un Ajuste Entrada (+)', 'warning'); return
  }

  const cantidad = parseFloat(document.getElementById('ajusteKardexCant')?.value || 0) || 0
  const unidades = parseFloat(document.getElementById('ajusteKardexUnidades')?.value || 0) || 0
  const costo    = parseFloat(document.getElementById('ajusteKardexCosto')?.value || 0) || 0
  if (cantidad < 0) { _marcarFalta('ajusteKardexCant'); showToast('La cantidad no puede ser negativa', 'warning'); return }
  // Cantidad en 0 SÍ se permite: es el caso de una corrección que solo toca
  // N° de Unidades sin mover peso. Lo único sin sentido es no mover nada.
  if (cantidad <= 0 && unidades <= 0) { _marcarFalta('ajusteKardexCant'); showToast('Ingresa una Cantidad o un N° de Unidades mayor a 0', 'warning'); return }

  const cat = window._ajusteCat || {}
  let nombreItem = '', numeroLote = '', nuevoLote = null

  if (esNuevo) {
    const numLote = document.getElementById('ajusteKardexNLNumero')?.value?.trim() || ''
    const tcNuevo = parseFloat(document.getElementById('ajusteKardexNLTC')?.value || 0) || 0
    if (!numLote) { _marcarFalta('ajusteKardexNLNumero'); showToast('Ingresa el N° de Lote', 'warning'); return }
    if (!(tcNuevo > 0)) { _marcarFalta('ajusteKardexNLTC'); showToast('Ingresa el T.C. del lote', 'warning'); return }
    if (!(cantidad > 0)) { _marcarFalta('ajusteKardexCant'); showToast('Un lote nuevo necesita una Cantidad mayor a 0', 'warning'); return }
    if (!(costo > 0))    { _marcarFalta('ajusteKardexCosto'); showToast('Un lote nuevo necesita su Costo Unitario', 'warning'); return }

    // Numeración correlativa: la base + cuántos. Con 1 lote y sin "empezar en"
    // se respeta exactamente lo tecleado.
    const cuantos = parseInt(document.getElementById('ajusteKardexNLCantidadLotes')?.value || 1) || 1
    const desde = document.getElementById('ajusteKardexNLDesde')?.value ?? ''
    const numeros = _numerosLote(numLote, cuantos, desde)
    if (!numeros.length) { _marcarFalta('ajusteKardexNLNumero'); showToast('Ingresa el N° de Lote', 'warning'); return }
    // Editar una línea existente no multiplica: sería crear lotes de la nada.
    if (_ajusteLineaEditIdx != null && numeros.length > 1) {
      showToast('Al editar una línea no se pueden generar varios lotes. Quítala y agrégala de nuevo.', 'warning'); return
    }

    // `lotes.numero_lote` es único POR TENANT desde el SQL 164: se valida el
    // lote COMPLETO antes de agregar ninguno, para no dejar media tanda.
    const choques = _lotesEnChoque(numeros)
    if (choques.length) {
      _marcarFalta('ajusteKardexNLNumero')
      showToast(`Ya existe(n): ${choques.slice(0, 4).join(', ')}${choques.length > 4 ? ` y ${choques.length - 4} más` : ''}. Cambia la base o el número inicial.`, 'warning')
      return
    }

    const comun = {
      itemId,   // viene del paso 1 del sub-modal
      moneda: document.getElementById('ajusteKardexNLMoneda')?.value || 'PEN',
      tipoCambio: tcNuevo,
      marcaId: parseInt(document.getElementById('ajusteKardexNLMarca')?.value || 0) || null,
      proveedorId: parseInt(document.getElementById('ajusteKardexNLProveedor')?.value || 0) || null,
      partidaId: parseInt(document.getElementById('ajusteKardexNLPartida')?.value || 0) || null,
      numeroFactura: document.getElementById('ajusteKardexNLFactura')?.value?.trim() || null,
      pesoPorUnidad: parseFloat(document.getElementById('ajusteKardexNLPesoUnidad')?.value || 0) || null
    }
    nombreItem = cat.itemMap?.[itemId]?.nombre || ('Item ' + itemId)

    // Varios lotes → varias LÍNEAS, cada una editable por separado. Cantidad y
    // costo son POR LOTE (decisión de Luis): nacen iguales y después se
    // corrige cada rollo, que es como funciona el peso variable.
    if (numeros.length > 1) {
      for (const num of numeros) {
        _ajusteLineas.push({
          loteId: null, itemId, nombreItem, numeroLote: num,
          nuevoLote: { ...comun, numeroLote: num },
          cantidad, unidades, costo
        })
      }
      _ajusteLineaEditIdx = null
      _pintarLineasAjuste()
      window.closeModal('modal-linea-ajuste')
      showToast(`${numeros.length} lotes agregados: ${numeros[0]} … ${numeros[numeros.length - 1]}`, 'success')
      return
    }

    numeroLote = numeros[0]
    nuevoLote = { ...comun, numeroLote: numeros[0] }
  } else {
    const loteId = parseInt(valLote) || 0
    const lote = cat.loteMap?.[loteId]
    if (!lote) { showToast('Lote no encontrado', 'danger'); return }
    // Un mismo lote dos veces en el mismo ajuste descuadraría el saldo corrido.
    if (_ajusteLineas.some((l, i) => i !== _ajusteLineaEditIdx && l.loteId === loteId)) {
      showToast('Ese lote ya está en la lista. Edita esa línea en vez de agregarlo dos veces.', 'warning'); return
    }
    nombreItem = cat.itemMap?.[lote.item_id]?.nombre || ('Item ' + lote.item_id)
    numeroLote = lote.numero_lote || String(lote.id)
    var loteIdFinal = loteId
  }

  const linea = {
    loteId: esNuevo ? null : loteIdFinal,
    itemId,
    nombreItem, numeroLote, nuevoLote,
    cantidad, unidades,
    costo: costo > 0 ? costo : (esNuevo ? 0 : parseFloat(cat.loteMap[loteIdFinal]?.costo_unitario) || 0)
  }

  if (_ajusteLineaEditIdx != null) _ajusteLineas[_ajusteLineaEditIdx] = linea
  else _ajusteLineas.push(linea)
  _ajusteLineaEditIdx = null

  _pintarLineasAjuste()
  window.closeModal('modal-linea-ajuste')
}

// ── Guardar el ajuste completo ─────────────────────────────────────────────
// Todas las líneas comparten un N° de documento (mismo criterio que el
// traslado interno): así el ajuste se puede ver y deshacer como una unidad.
window.guardarAjusteKardex = async function () {
  try {
    const zonaId   = parseInt(document.getElementById('ajusteKardexZona')?.value || 0)
    const tipo     = document.getElementById('ajusteKardexTipo')?.value
    const fecha    = document.getElementById('ajusteKardexFecha')?.value
    const concepto = document.getElementById('ajusteKardexConcepto')?.value?.trim()

    if (!_ajusteLineas.length) { showToast('Agrega al menos un producto', 'warning'); return }
    if (!zonaId)   { _marcarFalta('ajusteKardexZona'); showToast('Selecciona el almacén/zona del ajuste', 'warning'); return }
    if (!fecha)    { _marcarFalta('ajusteKardexFecha'); showToast('Ingresa la fecha del ajuste', 'warning'); return }
    if (!concepto) { _marcarFalta('ajusteKardexConcepto'); showToast('Indica el motivo del ajuste (queda en el kardex)', 'warning'); return }

    const esEntrada = tipo === 'ajuste_entrada'
    const cat = window._ajusteCat || {}
    const zona = (cat.zonas || []).find(z => z.id === zonaId)
    const almacen = cat.almacenMap?.[zona?.almacen_id] || null

    // Validación de stock ANTES de escribir nada: una salida que deja una zona
    // en negativo se detiene con el ajuste entero sin tocar la BD.
    if (!esEntrada) {
      for (const l of _ajusteLineas) {
        const lote = await getLoteById(l.loteId)
        const stockActual = parseFloat(lote?.cantidad || 0)
        if (l.cantidad > stockActual + 0.0001) {
          showToast(`${l.numeroLote}: no puedes retirar ${l.cantidad}, el lote solo tiene ${stockActual}`, 'warning'); return
        }
        const filas = await getStockUbicacionesByLote(l.loteId)
        const dispZona = parseFloat((filas || []).find(f => f.ubicacion_id === zonaId)?.cantidad || 0)
        if (l.cantidad > dispZona + 0.0001) {
          showToast(`${l.numeroLote}: esa zona solo tiene ${dispZona} (el lote en total tiene ${stockActual}). Elige la zona correcta o haz un traslado.`, 'warning'); return
        }
      }
    }

    // N° de documento del ajuste. Si la migración 56 no corrió, se sigue sin
    // número (mismo criterio que el traslado) en vez de bloquear la operación.
    let numeroDoc = `AJUSTE-${fecha}`
    try {
      if (almacen?.id) {
        const n = await obtenerSiguienteNumeroSecuencia(almacen.id, 'AJU')
        numeroDoc = `${(almacen.codigo || 'ALM').toString().trim()}/AJU/${String(n).padStart(5, '0')}`
      }
    } catch (e) { console.warn('Sin correlativo de ajuste (¿falta el SQL 56?):', e) }

    const user = await getCurrentUser()
    let ok = 0
    const creados = []

    for (const l of _ajusteLineas) {
      let loteId = l.loteId
      if (l.nuevoLote) {
        // cantidad/cantidad_unidades nacen en 0 A PROPÓSITO: el trigger
        // lotes_cantidad_desde_kardex (migración 57) los recalcula del kardex.
        const nl = l.nuevoLote
        const creado = await addLote({
          item_id: nl.itemId, numero_lote: nl.numeroLote,
          cantidad: 0, cantidad_unidades: 0,
          costo_unitario: l.costo,
          costo_unit_original: nl.moneda === 'PEN' ? l.costo : parseFloat((l.costo / nl.tipoCambio).toFixed(6)),
          moneda: nl.moneda, tipo_cambio: nl.tipoCambio, costo_estado: 'definitivo',
          almacen_id: zona?.almacen_id || null, ubicacion_id: zonaId,
          fecha_ingreso: fecha, marca_id: nl.marcaId, proveedor_id: nl.proveedorId,
          partida_id: nl.partidaId, numero_factura: nl.numeroFactura, peso_por_unidad: nl.pesoPorUnidad
        })
        // insert() devuelve null en error SIN lanzar excepción (ver
        // feedback_insert_silencioso_supabase_client): hay que chequearlo.
        if (!creado?.id) {
          showToast(`No se pudo crear el lote ${nl.numeroLote}: ${ultimoErrorInsert?.mensaje || 'revisa los datos'}`, 'danger')
          break
        }
        loteId = creado.id
      }

      const lote = await getLoteById(loteId)
      if (!lote) { showToast(`Lote ${l.numeroLote} no encontrado`, 'danger'); break }

      const stockActual = parseFloat(lote.cantidad || 0)
      const unidActuales = parseFloat(lote.cantidad_unidades || 0)
      const nuevaCantidad = parseFloat((esEntrada ? stockActual + l.cantidad : stockActual - l.cantidad).toFixed(4))
      const nuevasUnid = parseFloat(Math.max(0, esEntrada ? unidActuales + l.unidades : unidActuales - l.unidades).toFixed(4))
      const valor = parseFloat((l.cantidad * l.costo).toFixed(2))

      const mov = await addKardexMovimiento({
        item_id: lote.item_id, lote_id: lote.id,
        ubicacion_origen_id:  esEntrada ? null : zonaId,
        ubicacion_destino_id: esEntrada ? zonaId : null,
        fecha, tipo_movimiento: tipo, concepto,
        descripcion: `Ajuste de inventario — lote ${lote.numero_lote || lote.id}`,
        documento_referencia: numeroDoc,
        cantidad_entrada: esEntrada ? l.cantidad : 0,
        cantidad_salida:  esEntrada ? 0 : l.cantidad,
        cantidad_unidades_entrada: esEntrada ? l.unidades : 0,
        cantidad_unidades_salida:  esEntrada ? 0 : l.unidades,
        costo_unitario: l.costo,
        valor_entrada: esEntrada ? valor : 0,
        valor_salida:  esEntrada ? 0 : valor,
        saldo_cantidad: nuevaCantidad,
        saldo_valor: parseFloat((nuevaCantidad * l.costo).toFixed(2)),
        saldo_unidades: nuevasUnid,
        created_by: user?.db_id || null
      })
      if (!mov?.id) { showToast(`No se pudo registrar el kardex de ${l.numeroLote}`, 'danger'); break }
      creados.push(mov.id)
      ok++
    }

    if (!ok) { showToast('No se guardó ninguna línea del ajuste', 'danger'); return }

    await registrarAuditoria({
      tabla: 'kardex', accion: 'INSERT',
      despues: { documento: numeroDoc, tipo, fecha, zona: zonaId, concepto, kardex_ids: creados },
      origen: 'inventario:ajuste-multilinea'
    }).catch(() => {})

    showToast(`Ajuste ${numeroDoc} registrado ✅ — ${ok} línea(s)` + (ok < _ajusteLineas.length ? `, ${_ajusteLineas.length - ok} con error` : ''), ok < _ajusteLineas.length ? 'warning' : 'success')
    window.closeModal('modal-ajuste-kardex')
    _ajusteLineas = []

    _invalidarCacheInventario()
    await renderKardex()
  } catch (e) {
    console.error('guardarAjusteKardex:', e)
    showToast('Error al guardar el ajuste: ' + e.message, 'danger')
  }
}

function _invalidarCacheInventario() {
  import('../data-cache.js?v=48').then(({ invalidarVarios }) => {
    invalidarVarios(['lotes', 'kardex', 'stock_ubicaciones', 'items'])
  }).catch(() => {})
  Object.keys(_repInvListos).forEach(k => { _repInvListos[k] = false })
}

// Estándar de formularios del ERP: el campo obligatorio vacío se resalta en
// rojo al intentar guardar, además del toast.
function _marcarFalta(id) {
  const el = document.getElementById(id)
  if (!el) return
  el.style.borderColor = 'var(--color-danger)'
  el.focus()
  const limpiar = () => { el.style.borderColor = ''; el.removeEventListener('input', limpiar); el.removeEventListener('change', limpiar) }
  el.addEventListener('input', limpiar)
  el.addEventListener('change', limpiar)
}

export function _escInv(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}


// ============================================================================
// ELIMINAR UN AJUSTE (2026-12-21)
// ============================================================================
// Caso que lo originó: Luis registró un ajuste en BENJI que correspondía a
// JHIRO. NO se puede "cambiar de empresa" el registro: `almacenes` y
// `ubicaciones` son tablas POR EMPRESA (ver TABLAS_EMPRESA en
// supabase-client.js), así que la zona del ajuste (SJL2/Zona B) pertenece a
// BENJI. Cambiar solo `empresa_id` del lote y del kardex dejaría un lote de
// JHIRO apuntando a una zona de BENJI: el Resumen de Stock por zona y los
// reportes quedarían incoherentes. La ruta correcta es eliminar y rehacer.
//
// Solo se permite si el ajuste es el ÚNICO movimiento de ese lote: si ya hubo
// ventas, traslados o más ajustes, borrarlo descuadraría los saldos corridos
// de todo lo posterior.
window.eliminarAjusteKardex = async function (kardexId) {
  try {
    const mov = await getKardexById(kardexId)
    if (!mov) { showToast('No se encontró el movimiento', 'danger'); return }
    if (mov.tipo_movimiento !== 'ajuste_entrada' && mov.tipo_movimiento !== 'ajuste_salida') {
      showToast('Desde aquí solo se eliminan ajustes de inventario', 'warning'); return
    }

    // Un ajuste multi-línea comparte `documento_referencia` entre sus filas
    // (igual que el traslado interno): se borra COMPLETO, no fila por fila,
    // para no dejar documentos a medias. Decisión de Luis, 2026-12-21.
    const doc = mov.documento_referencia || ''
    const todos = (await getKardex()) || []
    const delDoc = doc
      ? todos.filter(k => k.documento_referencia === doc &&
          (k.tipo_movimiento === 'ajuste_entrada' || k.tipo_movimiento === 'ajuste_salida'))
      : [mov]

    // Cada lote tocado debe tener SOLO movimientos de este ajuste: si ya hubo
    // ventas o traslados, borrarlo descuadraría los saldos posteriores.
    const bloqueados = []
    const lotes = []
    for (const k of delDoc) {
      const movsLote = (await getKardexByLote(k.lote_id)) || []
      const ajenos = movsLote.filter(m => !delDoc.some(d => d.id === m.id))
      const lote = await getLoteById(k.lote_id)
      const nombre = lote?.numero_lote || ('lote ' + k.lote_id)
      if (ajenos.length) bloqueados.push(`${nombre} (${ajenos.length} mov.)`)
      else lotes.push({ lote, nombre })
    }
    if (bloqueados.length) {
      showToast(`No se puede eliminar: ${bloqueados.join(', ')} ya tiene(n) otros movimientos. Eliminarlo descuadraría los saldos posteriores.`, 'warning')
      return
    }

    const etiqueta = doc ? `el ajuste ${doc}` : 'este ajuste'
    if (!confirm(`¿Eliminar ${etiqueta}?\n\n${delDoc.length} línea(s). Son los únicos movimientos de sus lotes, así que también se eliminarán esos lotes.\n\nEsta acción no se puede deshacer.`)) return

    let ok = 0
    for (const k of delDoc) {
      if (await deleteKardexMovimiento(k.id)) ok++
      else showToast(`No se pudo eliminar el kardex #${k.id}: ${ultimoErrorDelete()?.mensaje || 'motivo desconocido'}`, 'danger')
    }

    // Sin kardex el lote queda en 0 (lo recalcula el trigger de la migración
    // 57) y es un lote fantasma: se borra también.
    const noBorrados = []
    for (const { lote, nombre } of lotes) {
      if (lote && !(await deleteLote(lote.id))) noBorrados.push(nombre)
    }

    await registrarAuditoria({
      tabla: 'kardex', registroId: mov.id, accion: 'DELETE',
      antes: { documento: doc, kardex: delDoc, lotes: lotes.map(x => x.lote) },
      origen: 'inventario:eliminar-ajuste'
    }).catch(() => {})

    showToast(noBorrados.length
      ? `Ajuste eliminado (${ok} línea(s)) ⚠ — no se pudieron borrar los lotes: ${noBorrados.join(', ')}`
      : `Ajuste eliminado ✅ — ${ok} línea(s) y sus lotes`,
      noBorrados.length ? 'warning' : 'success')

    _invalidarCacheInventario()
    await renderKardex()
  } catch (e) {
    console.error('eliminarAjusteKardex:', e)
    showToast('Error al eliminar el ajuste: ' + e.message, 'danger')
  }
}

// ════════════════════════════════════════════════════════════════════════════
// EDITAR LA FECHA DE UN AJUSTE DE INVENTARIO (2026-12-30)
// ----------------------------------------------------------------------------
// Pedido de Luis: una venta del 28/09 despachaba un lote cuyo ajuste de entrada
// estaba fechado el 21/12 — casi tres meses después. La mercadería sí había
// llegado antes; lo que estaba mal era la fecha del ajuste.
//
// LA VALIDACIÓN ES UNA SOLA, y cubre la regla que pidió:
//   el lote no puede quedar en NEGATIVO en ningún punto de su historia.
// Eso ya obliga a que la fecha sea anterior o igual a la de la venta que
// consume ese stock: moverla después dejaría la venta sin de dónde salir, el
// saldo intermedio caería bajo cero y el cambio se bloquea solo. No hace falta
// una regla aparte que compare contra la venta.
//
// CONTINGENCIAS QUE ARRASTRA
//   · `saldo_cantidad` / `saldo_valor` / `saldo_unidades` del kardex son una
//     FOTO por movimiento y dependen del orden. Al mover la fecha el orden
//     cambia, así que se recalculan todas las fotas del lote (saldos-kardex.js).
//   · Un ajuste multi-línea comparte `documento_referencia`: la fecha se mueve
//     en TODAS sus líneas a la vez, nunca en una sola, para no partir el
//     documento en dos fechas.
//   · El trigger del SQL 238 revisa el movimiento al actualizarlo. Adelantar
//     una entrada solo puede DESBLOQUEAR salidas que estaban fechadas antes de
//     que el lote existiera, nunca al revés.
// ════════════════════════════════════════════════════════════════════════════
window.editarFechaAjusteKardex = async function (kardexId) {
  try {
    const mov = await getKardexById(kardexId)
    if (!mov) { showToast('No se encontró el movimiento', 'danger'); return }
    if (mov.tipo_movimiento !== 'ajuste_entrada' && mov.tipo_movimiento !== 'ajuste_salida') {
      showToast('Desde aquí solo se cambia la fecha de ajustes de inventario', 'warning'); return
    }

    const doc = mov.documento_referencia || ''
    const todos = (await getKardex()) || []
    const lineas = doc
      ? todos.filter(k => k.documento_referencia === doc &&
          (k.tipo_movimiento === 'ajuste_entrada' || k.tipo_movimiento === 'ajuste_salida'))
      : [mov]

    const nueva = await _pedirFechaAjuste(mov, lineas, doc)
    if (!nueva) return

    // ── Simulación por lote, ANTES de escribir nada ───────────────────────
    const cambio = {}
    for (const l of lineas) cambio[l.id] = nueva
    const lotesTocados = [...new Set(lineas.map(l => l.lote_id).filter(Boolean))]
    const problemas = []
    const resumen = []
    for (const loteId of lotesTocados) {
      const movsLote = (await getKardexByLote(loteId)) || []
      const lote = await getLoteById(loteId)
      const nombre = lote?.numero_lote || ('lote ' + loteId)
      const antes = lineaDeTiempo(movsLote)
      const despues = lineaDeTiempo(movsLote, cambio)
      // Se juzga por el saldo al CIERRE del día (ver saldos-kardex.js): dentro
      // de un mismo día el orden entre una entrada y una salida lo decide el
      // id de registro, que no dice nada de lo que pasó en el almacén.
      if (despues.negativosPorDia.length) {
        const p = despues.negativosPorDia[0]
        problemas.push(`${nombre}: el ${_fechaDDMMAAAA(p.fecha)} el saldo quedaría en ${p.saldo.toLocaleString('en-US', { maximumFractionDigits: 2 })}. ` +
          `Hay una salida anterior a esa fecha que se quedaría sin stock de dónde salir.`)
      }
      resumen.push({
        nombre,
        movimientos: movsLote.length,
        saldoAntes: antes.linea.at(-1)?.saldo ?? 0,
        saldoDespues: despues.linea.at(-1)?.saldo ?? 0,
        yaNegativo: antes.negativosPorDia.length
      })
    }

    if (problemas.length) {
      showToast('No se puede mover la fecha:\n\n' + problemas.join('\n\n') +
        '\n\nElige una fecha anterior, o corrige primero esa salida.', 'danger', 15000)
      return
    }

    // ── Confirmación con el detalle de lo que se toca ─────────────────────
    const txt = [
      `Se cambia la fecha de ${lineas.length} línea(s) de ${doc ? `el ajuste ${doc}` : 'este ajuste'}`,
      `de ${_fechaDDMMAAAA(mov.fecha)} a ${_fechaDDMMAAAA(nueva)}.`,
      '',
      ...resumen.map(r => `· ${r.nombre}: ${r.movimientos} movimiento(s), saldo final ${r.saldoDespues.toLocaleString('en-US', { maximumFractionDigits: 2 })}` +
        (Math.abs(r.saldoAntes - r.saldoDespues) > 0.0001 ? ` (antes ${r.saldoAntes.toLocaleString('en-US', { maximumFractionDigits: 2 })})` : ' (no cambia)')),
      '',
      'Ningún lote queda en negativo en ningún momento.',
      'Se recalcularán los saldos del kardex de esos lotes, porque dependen del orden.',
      '',
      '¿Continuar?'
    ].join('\n')
    if (!confirm(txt)) return
    if (!confirm('Última confirmación: se reescriben las fechas y los saldos. ¿Seguro?')) return

    // ── Aplicar ───────────────────────────────────────────────────────────
    let ok = 0
    for (const l of lineas) {
      const { error } = await supabaseCli.from('kardex').update({ fecha: nueva }).eq('id', l.id)
      if (error) throw new Error(`Al cambiar la fecha del kardex #${l.id}: ${error.message}`)
      ok++
    }
    let saldos = 0
    for (const loteId of lotesTocados) saldos += await recalcularSaldosLote(loteId)

    showToast(`Fecha cambiada en ${ok} línea(s). ${saldos} saldo(s) recalculado(s).`, 'success', 7000)
    if (typeof window.cargarKardex === 'function') await window.cargarKardex()
  } catch (e) {
    console.error('editarFechaAjusteKardex:', e)
    showToast('No se pudo cambiar la fecha: ' + (e?.message || e), 'danger', 10000)
  }
}

/** Pide la fecha nueva en un panel, mostrando qué líneas se van a mover. */
function _pedirFechaAjuste(mov, lineas, doc) {
  return new Promise(resolve => {
    const fondo = document.createElement('div')
    fondo.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,.55); z-index:9999; display:flex; align-items:center; justify-content:center; padding:20px;'
    fondo.innerHTML = `
      <div style="background:var(--bg-secondary); border:1px solid var(--border-color); border-radius:var(--radius-md);
                  box-shadow:0 12px 40px rgba(0,0,0,.5); max-width:520px; width:100%; padding:18px;">
        <h3 style="margin:0 0 4px; font-size:1.05rem;">Cambiar la fecha ${doc ? `del ajuste ${_escInv(doc)}` : 'de este ajuste'}</h3>
        <p style="margin:0 0 12px; font-size:0.84rem; color:var(--text-secondary);">
          Se mueven las ${lineas.length} línea(s) del documento a la vez. Antes de guardar se
          comprueba que ningún lote quede en negativo en ningún momento.
        </p>
        <div style="display:flex; gap:14px; align-items:center; margin-bottom:14px;">
          <label style="font-size:0.84rem;">Fecha actual<br>
            <strong style="font-size:0.95rem;">${_fechaDDMMAAAA(mov.fecha)}</strong></label>
          <span style="color:var(--text-secondary);">→</span>
          <label style="font-size:0.84rem;">Fecha nueva<br>
            <input type="date" id="zv-fa-fecha" value="${mov.fecha || ''}"
                   style="padding:7px 9px; border:1px solid var(--border-color); border-radius:var(--radius-md);
                          background:var(--bg-primary); color:var(--text-primary); font-size:0.9rem;"></label>
        </div>
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button class="btn btn-small" data-no>Cancelar</button>
          <button class="btn btn-small btn-primary" data-ok>Revisar el cambio</button>
        </div>
      </div>`
    document.body.appendChild(fondo)
    const cerrar = v => { fondo.remove(); resolve(v) }
    fondo.querySelector('[data-no]').onclick = () => cerrar(null)
    fondo.querySelector('[data-ok]').onclick = () => {
      const v = fondo.querySelector('#zv-fa-fecha').value
      if (!v) { showToast('Elige una fecha', 'warning'); return }
      if (v === mov.fecha) { showToast('Es la misma fecha que ya tiene', 'info'); return }
      cerrar(v)
    }
    fondo.onclick = e => { if (e.target === fondo) cerrar(null) }
    setTimeout(() => fondo.querySelector('#zv-fa-fecha')?.focus(), 50)
  })
}
