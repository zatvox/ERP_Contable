// ============================================================================
// shared/importar-maestros.js — Importador masivo de MAESTROS (2026-12-27)
// Productos (items) y Contactos (clientes / proveedores) desde Excel o CSV.
//
// Por qué existe: todos los demás importadores (compras, ventas, guías) buscan
// al proveedor por RUC y al producto por SKU, y fallan si el maestro no está
// cargado. Sin este archivo, cargar un cliente nuevo con 500 productos es
// trabajo a mano. Este es el primer paso de cualquier alta.
//
// Mismo patrón que compras/importar-compras.js: lee .xlsx/.csv, valida todo el
// archivo, modo "sólo simular" por defecto, y nunca pisa un registro que ya
// existe (lo omite y lo dice).
//
// El modal se inyecta desde JS: así funciona en inventario.html, ventas.html,
// compras.html o donde se llame, sin repetir el HTML en cada página.
// ============================================================================
import { getItems, addItem, getCategorias, addCategoria, getMarcas, addMarca,
         getContacts, addContact } from '../supabase-data.js?v=67'
import { showToast } from '../helpers.js?v=67'

const CDN_XLSX = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm'

// Columnas de cada plantilla. 'req' = obligatoria.
const COLS_ITEMS = [
  { k: 'sku',           req: false, ej: '',               ayuda: 'Opcional. Vacío = automático (categoría+marca-correlativo). Si lo escribes y ya existe, la fila se omite.' },
  { k: 'nombre',        req: true,  ej: 'Hilo poliéster 40/2', ayuda: 'Nombre comercial.' },
  { k: 'tipo_item',     req: false, ej: 'mercaderia',     ayuda: 'mercaderia | servicio | otro. Por defecto mercaderia.' },
  { k: 'categoria',     req: true,  ej: 'Hilos',          ayuda: 'Si no existe, se crea.' },
  { k: 'marca',         req: false, ej: 'Genérica',       ayuda: 'Si no existe, se crea. Vacío = sin marca.' },
  { k: 'unidad_medida', req: false, ej: 'KG',             ayuda: 'KG, UND, M, LT... Por defecto KG.' },
  { k: 'precio_venta',  req: false, ej: 25.5,             ayuda: 'Número. Vacío = 0.' },
  { k: 'descripcion',   req: false, ej: '',               ayuda: 'Texto libre.' },
  { k: 'rubros',        req: false, ej: 'textil,ferreteria', ayuda: 'Códigos separados por coma. VACÍO = visible en todas las empresas.' }
]

const COLS_CONTACTOS = [
  { k: 'nombre',         req: true,  ej: 'TEXTILES DEL SUR S.A.C.', ayuda: 'Razón social o nombre.' },
  { k: 'nro_documento',  req: true,  ej: '20512345678',  ayuda: 'Único. Si ya existe, la fila se omite.' },
  { k: 'tipo_documento', req: false, ej: 'RUC',          ayuda: 'RUC | DNI | CE | pasaporte | VAT (extranjero) | NN. Vacío: se deduce (11 dígitos = RUC, 8 = DNI).' },
  { k: 'roles',          req: true,  ej: 'cliente',      ayuda: 'cliente, proveedor, empleado... Separados por coma si es más de uno.' },
  { k: 'direccion',      req: false, ej: 'Av. Aviación 2345', ayuda: '' },
  { k: 'distrito',       req: false, ej: 'La Victoria',  ayuda: '' },
  { k: 'pais',           req: false, ej: 'Perú',         ayuda: 'Por defecto Perú.' },
  { k: 'telefono',       req: false, ej: '987654321',    ayuda: '' },
  { k: 'email',          req: false, ej: 'ventas@ejemplo.com', ayuda: '' }
]

const ROLES_VALIDOS = ['cliente', 'proveedor', 'ambos', 'empleado', 'vendedor', 'otro']
const TIPOS_ITEM    = ['mercaderia', 'servicio', 'otro']
// Lista real que acepta el ERP hoy (ver SQL 22 y errorDocumentoContacto):
// 'otro' quedó prohibido; los proveedores del exterior van con VAT.
const TIPOS_DOC     = ['RUC', 'DNI', 'CE', 'pasaporte', 'VAT', 'NN']

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const txt = (v) => String(v ?? '').trim()
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : 0 }

// Normaliza el nombre de la columna: "Precio Venta" → "precio_venta".
const norm = (s) => String(s ?? '').trim().toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\s.-]+/g, '_')

// ----------------------------------------------------------------------------
// MODAL (se inyecta una sola vez)
// ----------------------------------------------------------------------------
function asegurarModal () {
  if (document.getElementById('modal-importar-maestros')) return
  const div = document.createElement('div')
  div.id = 'modal-importar-maestros'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(96vw, 760px); max-width:min(96vw, 760px); max-height:calc(100vh - 48px); overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title">Importar Maestros (masivo)</h3>
        <button class="modal-close" onclick="window.closeModal('modal-importar-maestros')">&#10005;</button>
      </div>
      <div style="padding:20px;">
        <div style="display:flex; gap:8px; margin-bottom:16px;">
          <button type="button" class="btn btn-secondary btn-small" id="imTabItems"     onclick="window._imTipo('items')">&#128230; Productos</button>
          <button type="button" class="btn btn-secondary btn-small" id="imTabContactos" onclick="window._imTipo('contactos')">&#128100; Contactos</button>
        </div>
        <p class="imp-resumen" id="imResumenTipo"></p>
        <details class="imp-detalle">
          <summary>Columnas y reglas</summary>
          <div id="imColumnas"></div>
        </details>
        <p class="imp-plantilla"><a href="#" onclick="event.preventDefault(); window.descargarPlantillaMaestros()">&#128196; Descargar plantilla de ejemplo</a></p>
        <div class="form-group">
          <label>Archivo (.xlsx / .csv) *</label>
          <input type="file" id="fileImportarMaestros" accept=".xlsx,.xls,.csv">
        </div>
        <label class="imp-check">
          <input type="checkbox" id="chkSimularMaestros" checked>
          <span>S&oacute;lo simular: valida todo el archivo sin grabar nada.</span>
        </label>
        <div id="importar-maestros-resumen" style="margin-top:16px;"></div>
        <div id="importar-maestros-log" style="margin-top:12px; max-height:300px; overflow-y:auto; font-size:13px;"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.closeModal('modal-importar-maestros')">Cerrar</button>
        <button class="btn btn-primary" id="btnProcesarImportarMaestros" onclick="window.procesarImportacionMaestros()">Procesar Importaci&oacute;n</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

let _tipo = 'items'

const RESUMENES = {
  items: 'Crea <strong>productos</strong> en el cat&aacute;logo. La categor&iacute;a y la marca se crean solas si no existen. <strong>No</strong> carga stock: eso entra por guía de ingreso o ajuste.',
  contactos: 'Crea <strong>clientes y proveedores</strong>. Es el <strong>primer paso</strong>: los importadores de compras y ventas buscan al contacto por su n&uacute;mero de documento y fallan si no est&aacute;.'
}

window._imTipo = function (t) {
  _tipo = t === 'contactos' ? 'contactos' : 'items'
  const cols = _tipo === 'items' ? COLS_ITEMS : COLS_CONTACTOS
  const ti = document.getElementById('imTabItems')
  const tc = document.getElementById('imTabContactos')
  if (ti) ti.className = 'btn btn-small ' + (_tipo === 'items' ? 'btn-primary' : 'btn-secondary')
  if (tc) tc.className = 'btn btn-small ' + (_tipo === 'contactos' ? 'btn-primary' : 'btn-secondary')
  const r = document.getElementById('imResumenTipo')
  if (r) r.innerHTML = RESUMENES[_tipo]
  const c = document.getElementById('imColumnas')
  if (c) {
    c.innerHTML = '<ul style="margin:0; padding-left:18px;">' + cols.map(x =>
      `<li><code>${x.k}</code>${x.req ? ' <strong>*</strong>' : ''}${x.ayuda ? ' — ' + x.ayuda : ''}</li>`
    ).join('') + '</ul><p style="margin:8px 0 0;"><strong>*</strong> obligatoria. Las dem&aacute;s pueden ir vac&iacute;as o no venir en el archivo. El orden de las columnas no importa, el nombre s&iacute;.</p>'
  }
  const res = document.getElementById('importar-maestros-resumen')
  const log = document.getElementById('importar-maestros-log')
  if (res) res.innerHTML = ''
  if (log) log.innerHTML = ''
}

window.abrirModalImportarMaestros = function (tipo) {
  asegurarModal()
  const input = document.getElementById('fileImportarMaestros')
  if (input) input.value = ''
  const chk = document.getElementById('chkSimularMaestros')
  if (chk) chk.checked = true
  window._imTipo(tipo || 'items')
  window.openModal('modal-importar-maestros')
}

// ----------------------------------------------------------------------------
// PLANTILLA
// ----------------------------------------------------------------------------
window.descargarPlantillaMaestros = async function () {
  try {
    const XLSX = await import(CDN_XLSX)
    const cols = _tipo === 'items' ? COLS_ITEMS : COLS_CONTACTOS
    const cab = cols.map(c => c.k)
    const ejemplo = {}
    cols.forEach(c => { ejemplo[c.k] = c.ej })
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.json_to_sheet([ejemplo], { header: cab })
    ws['!cols'] = cab.map(k => ({ wch: Math.max(14, k.length + 4) }))
    XLSX.utils.book_append_sheet(wb, ws, 'DATOS')
    // Hoja de ayuda: qué significa cada columna, para no adivinar.
    const guia = cols.map(c => ({ columna: c.k, obligatoria: c.req ? 'SÍ' : 'no', detalle: c.ayuda }))
    const ws2 = XLSX.utils.json_to_sheet(guia)
    ws2['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 80 }]
    XLSX.utils.book_append_sheet(wb, ws2, 'GUIA')
    XLSX.writeFile(wb, `plantilla_importar_${_tipo}.xlsx`)
  } catch (e) {
    console.error('plantilla maestros:', e)
    showToast('No se pudo generar la plantilla', 'danger')
  }
}

// ----------------------------------------------------------------------------
// LECTURA
// ----------------------------------------------------------------------------
async function leerArchivo (file) {
  const XLSX = await import(CDN_XLSX)
  const buffer = await file.arrayBuffer()
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true })
  const hoja = wb.SheetNames.find(n => String(n).trim().toUpperCase() === 'DATOS') || wb.SheetNames[0]
  const filas = XLSX.utils.sheet_to_json(wb.Sheets[hoja], { defval: null, raw: true })
  // Normaliza las claves: así "Nro Documento" y "nro_documento" son lo mismo.
  return filas.map(f => {
    const o = {}
    Object.keys(f).forEach(k => { o[norm(k)] = f[k] })
    return o
  })
}

function faltanObligatorias (filas, cols) {
  if (!filas.length) return []
  const presentes = new Set(Object.keys(filas[0]))
  return cols.filter(c => c.req && !presentes.has(c.k)).map(c => c.k)
}

// ----------------------------------------------------------------------------
// PROCESO
// ----------------------------------------------------------------------------
window.procesarImportacionMaestros = async function () {
  const btn = document.getElementById('btnProcesarImportarMaestros')
  const input = document.getElementById('fileImportarMaestros')
  const resumenEl = document.getElementById('importar-maestros-resumen')
  const logEl = document.getElementById('importar-maestros-log')
  if (btn?.disabled) return

  const file = input?.files?.[0]
  if (!file) { showToast('Selecciona un archivo primero', 'warning'); return }

  const simular = !!document.getElementById('chkSimularMaestros')?.checked
  const cols = _tipo === 'items' ? COLS_ITEMS : COLS_CONTACTOS

  try {
    if (btn) { btn.disabled = true; btn.textContent = simular ? 'Simulando...' : 'Procesando...' }
    if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--text-secondary);">Leyendo archivo...</p>'
    if (logEl) logEl.innerHTML = ''

    let filas
    try {
      filas = await leerArchivo(file)
    } catch (e) {
      console.error('Error leyendo archivo de maestros:', e)
      if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--color-danger);">No se pudo leer el archivo. Verifica que sea un .xlsx o .csv v&aacute;lido.</p>'
      return
    }
    if (!filas.length) {
      if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--color-danger);">El archivo no tiene filas de datos.</p>'
      return
    }

    const faltan = faltanObligatorias(filas, cols)
    if (faltan.length) {
      if (resumenEl) resumenEl.innerHTML = `<p style="color:var(--color-danger);">Al archivo le faltan columnas obligatorias: <code>${faltan.join('</code>, <code>')}</code>. Descarga la plantilla y copia tus datos ah&iacute;.</p>`
      return
    }

    const r = _tipo === 'items'
      ? await procesarItems(filas, simular, logEl)
      : await procesarContactos(filas, simular, logEl)

    pintarResumen(resumenEl, r, simular)
    if (!simular && r.ok > 0) {
      showToast(`${r.ok} registro(s) creado(s)`, 'success')
      // Refresca lo que esté montado en la página, sin asumir cuál es.
      try { if (_tipo === 'items' && window.renderProductos) await window.renderProductos() } catch (_) {}
      try { if (_tipo === 'contactos' && window.refrescarTodasTablasContactos) await window.refrescarTodasTablasContactos() } catch (_) {}
    }
  } catch (e) {
    console.error('Importación de maestros:', e)
    if (resumenEl) resumenEl.innerHTML = `<p style="color:var(--color-danger);">Error inesperado: ${esc(e.message || e)}</p>`
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Procesar Importación' }
  }
}

function pintarResumen (el, r, simular) {
  if (!el) return
  const cab = simular
    ? '<strong>Simulación.</strong> No se grabó nada.'
    : '<strong>Importación terminada.</strong>'
  el.innerHTML = `
    <p class="imp-resumen">${cab}</p>
    <ul style="margin:0; padding-left:18px;">
      <li><strong>${r.ok}</strong> ${simular ? 'se crearían' : 'creados'}</li>
      <li><strong>${r.omitidos}</strong> omitidos (ya estaban en la base o venían repetidos en el archivo)</li>
      <li><strong>${r.errores}</strong> con error</li>
      ${r.extras.length ? `<li>${r.extras.join('<br>')}</li>` : ''}
    </ul>
    ${simular && r.errores === 0 && r.ok > 0 ? '<p style="margin:10px 0 0; color:var(--color-success,#16a34a);">Sin errores. Desmarca <em>Sólo simular</em> y vuelve a procesar para grabar.</p>' : ''}`
}

function linea (logEl, nro, estado, msg) {
  if (!logEl) return
  const color = estado === 'ok' ? 'var(--color-success,#16a34a)'
    : estado === 'omitido' ? 'var(--text-secondary)'
    : 'var(--color-danger,#dc2626)'
  const ic = estado === 'ok' ? '&#10003;' : estado === 'omitido' ? '&#8212;' : '&#10005;'
  logEl.insertAdjacentHTML('beforeend',
    `<div style="color:${color}; padding:2px 0;">${ic} Fila ${nro}: ${msg}</div>`)
}

// ---------------------------------- ITEMS -----------------------------------
async function procesarItems (filas, simular, logEl) {
  const [items, categorias, marcas] = await Promise.all([getItems(true), getCategorias(), getMarcas(true)])
  const porSku = new Map(items.filter(i => i.sku).map(i => [txt(i.sku).toUpperCase(), i]))
  const porNombre = new Set(items.map(i => 'n:' + txt(i.nombre).toLowerCase()))
  const catPorNombre = new Map(categorias.map(c => [txt(c.nombre).toLowerCase(), c]))
  const marPorNombre = new Map(marcas.map(m => [txt(m.nombre).toLowerCase(), m]))

  // Códigos de rubro válidos. Si la migración 231 no corrió, se avisa una vez
  // en lugar de rechazar fila por fila.
  const { rubrosValidos, hayRubros } = await cargarRubros()

  const r = { ok: 0, omitidos: 0, errores: 0, extras: [] }
  const nuevasCat = new Set(), nuevasMar = new Set()
  const vistos = new Set()
  let avisoRubros = false

  for (let i = 0; i < filas.length; i++) {
    const f = filas[i], nro = i + 2   // +2: fila 1 es la cabecera
    const sku = txt(f.sku).toUpperCase()
    const nombre = txt(f.nombre)

    if (!sku && !nombre) continue                        // fila en blanco al final
    const etq = sku || nombre                              // cómo se nombra la fila en el log
    if (!nombre) { r.errores++; linea(logEl, nro, 'error', `${esc(etq)}: sin nombre`); continue }
    const claveNom = 'n:' + nombre.toLowerCase()
    if (!sku && (porNombre.has(claveNom) || vistos.has(claveNom))) { r.omitidos++; linea(logEl, nro, 'omitido', `${esc(nombre)}: ya existe un producto con ese nombre (sin SKU se evita duplicar)`); continue }
    if (sku && porSku.has(sku)) { r.omitidos++; linea(logEl, nro, 'omitido', `${esc(etq)} ya existe en el catálogo`); continue }
    if (sku && vistos.has(sku)) { r.omitidos++; linea(logEl, nro, 'omitido', `${esc(etq)} repetido dentro del mismo archivo`); continue }

    const tipo = txt(f.tipo_item).toLowerCase() || 'mercaderia'
    if (!TIPOS_ITEM.includes(tipo)) {
      r.errores++; linea(logEl, nro, 'error', `${esc(etq)}: tipo_item "${esc(f.tipo_item)}" no válido (${TIPOS_ITEM.join(' | ')})`); continue
    }

    const nomCat = txt(f.categoria)
    if (!nomCat) { r.errores++; linea(logEl, nro, 'error', `${esc(etq)}: sin categoría`); continue }

    // Rubros: vacío = visible en todas las empresas, que es lo correcto para
    // fletes y servicios. Sólo se valida lo que sí viene escrito.
    let rubros = txt(f.rubros).split(',').map(x => txt(x).toLowerCase()).filter(Boolean)
    if (rubros.length && hayRubros) {
      const malos = rubros.filter(x => !rubrosValidos.has(x))
      if (malos.length) {
        r.errores++; linea(logEl, nro, 'error', `${esc(etq)}: rubro(s) inexistente(s): ${esc(malos.join(', '))}`); continue
      }
    } else if (rubros.length && !hayRubros) {
      rubros = []
      if (!avisoRubros) { avisoRubros = true; r.extras.push('La columna <code>rubros</code> se ignoró: la tabla de rubros no está creada en esta base.') }
    }

    if (simular) {
      if (!catPorNombre.has(nomCat.toLowerCase())) nuevasCat.add(nomCat)
      const nm = txt(f.marca); if (nm && !marPorNombre.has(nm.toLowerCase())) nuevasMar.add(nm)
      vistos.add(sku || claveNom); r.ok++
      linea(logEl, nro, 'ok', `${sku ? esc(sku) : '(SKU automático)'} — ${esc(nombre)}`)
      continue
    }

    try {
      // Categoría y marca: se crean si no existen, para que el archivo del
      // cliente no haya que prepararlo en dos pasos.
      let cat = catPorNombre.get(nomCat.toLowerCase())
      if (!cat) {
        cat = await addCategoria({ nombre: nomCat, activo: true })
        if (!cat?.id) throw new Error(`no se pudo crear la categoría "${nomCat}"`)
        catPorNombre.set(nomCat.toLowerCase(), cat); nuevasCat.add(nomCat)
      }
      let marcaId = null
      const nomMar = txt(f.marca)
      if (nomMar) {
        let m = marPorNombre.get(nomMar.toLowerCase())
        if (!m) {
          m = await addMarca({ nombre: nomMar, activo: true })
          if (!m?.id) throw new Error(`no se pudo crear la marca "${nomMar}"`)
          marPorNombre.set(nomMar.toLowerCase(), m); nuevasMar.add(nomMar)
        }
        marcaId = m.id
      }

      const payload = {
        sku: sku || null, nombre,   // vacío → SKU automático por trigger (SQL 239)
        descripcion: txt(f.descripcion) || null,
        tipo_item: tipo,
        categoria_id: cat.id,
        marca_id: marcaId,
        unidad_medida: txt(f.unidad_medida).toUpperCase() || 'KG',
        precio_venta: num(f.precio_venta),
        activo: true
      }
      if (rubros.length) payload.rubros = rubros

      const creado = await addItem(payload)
      if (!creado?.id) throw new Error('la base no devolvió el registro creado')
      const skuFinal = txt(creado.sku).toUpperCase() || sku
      if (skuFinal) porSku.set(skuFinal, creado)
      vistos.add(sku || claveNom); r.ok++
      linea(logEl, nro, 'ok', `${esc(skuFinal || '(automático)')} — ${esc(nombre)}`)
    } catch (e) {
      r.errores++
      linea(logEl, nro, 'error', `${esc(etq)}: ${esc(e.message || e)}`)
    }
  }

  if (nuevasCat.size) r.extras.push(`Categorías ${simular ? 'a crear' : 'creadas'}: ${esc([...nuevasCat].join(', '))}`)
  if (nuevasMar.size) r.extras.push(`Marcas ${simular ? 'a crear' : 'creadas'}: ${esc([...nuevasMar].join(', '))}`)
  return r
}

async function cargarRubros () {
  try {
    const { supabase } = await import('../supabase-client.js?v=67')
    const { data, error } = await supabase.from('rubros').select('codigo').eq('activo', true)
    if (error) return { rubrosValidos: new Set(), hayRubros: false }
    return { rubrosValidos: new Set((data || []).map(x => txt(x.codigo).toLowerCase())), hayRubros: true }
  } catch (_) {
    return { rubrosValidos: new Set(), hayRubros: false }
  }
}

// -------------------------------- CONTACTOS ---------------------------------
async function procesarContactos (filas, simular, logEl) {
  const contactos = await getContacts(true)
  const porDoc = new Map(contactos.filter(c => c.nro_documento).map(c => [txt(c.nro_documento), c]))

  const r = { ok: 0, omitidos: 0, errores: 0, extras: [] }
  const vistos = new Set()

  for (let i = 0; i < filas.length; i++) {
    const f = filas[i], nro = i + 2
    const nombre = txt(f.nombre)
    const doc = txt(f.nro_documento).replace(/\s+/g, '')

    if (!nombre && !doc) continue
    if (!nombre) { r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: sin nombre`); continue }
    if (!doc)    { r.errores++; linea(logEl, nro, 'error', `${esc(nombre)}: sin número de documento`); continue }
    if (porDoc.has(doc)) { r.omitidos++; linea(logEl, nro, 'omitido', `${esc(doc)} ya existe (${esc(porDoc.get(doc).nombre)})`); continue }
    if (vistos.has(doc)) { r.omitidos++; linea(logEl, nro, 'omitido', `${esc(doc)} repetido dentro del mismo archivo`); continue }

    // Tipo de documento: si no viene, se deduce del largo. 11 dígitos es RUC
    // en Perú y 8 es DNI; cualquier otra cosa hay que declararla.
    // La base distingue mayúsculas: RUC/DNI/CE/NN van en mayúscula y
    // 'pasaporte'/'otro' en minúscula. Se acepta como lo escriba el cliente
    // y se traduce a la forma exacta que espera el CHECK.
    const CANON = { RUC:'RUC', DNI:'DNI', CE:'CE', NN:'NN', VAT:'VAT', PASAPORTE:'pasaporte' }
    const tipoCrudo = txt(f.tipo_documento)
    if (tipoCrudo.toLowerCase() === 'otro') {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: el tipo "otro" ya no se permite. Para un proveedor del exterior usa VAT.`); continue
    }
    let tipoDoc = CANON[tipoCrudo.toUpperCase()] || tipoCrudo
    if (!tipoDoc) {
      if (/^\d{11}$/.test(doc)) tipoDoc = 'RUC'
      else if (/^\d{8}$/.test(doc)) tipoDoc = 'DNI'
      else { r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: no se puede deducir el tipo de documento, decláralo en la columna tipo_documento`); continue }
    }
    if (!TIPOS_DOC.includes(tipoDoc)) {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: tipo_documento "${esc(f.tipo_documento)}" no reconocido. Usa uno de: ${TIPOS_DOC.join(', ')}`); continue
    }
    if (tipoDoc === 'RUC' && !/^\d{11}$/.test(doc)) {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: un RUC debe tener 11 dígitos`); continue
    }
    if (tipoDoc === 'DNI' && !/^\d{8}$/.test(doc)) {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: un DNI debe tener 8 dígitos`); continue
    }
    if (/^(0+|9+)$/.test(doc)) {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: el ERP no acepta números de relleno (000... / 999...). Pon el documento real.`); continue
    }

    const roles = txt(f.roles).split(',').map(x => txt(x).toLowerCase()).filter(Boolean)
    if (!roles.length) { r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: sin rol (${ROLES_VALIDOS.join(' | ')})`); continue }
    const rolesMalos = roles.filter(x => !ROLES_VALIDOS.includes(x))
    if (rolesMalos.length) {
      r.errores++; linea(logEl, nro, 'error', `${esc(doc)}: rol(es) no válido(s): ${esc(rolesMalos.join(', '))}`); continue
    }

    if (simular) {
      vistos.add(doc); r.ok++
      linea(logEl, nro, 'ok', `${esc(doc)} — ${esc(nombre)} (${esc(roles.join(', '))})`)
      continue
    }

    try {
      const tel = txt(f.telefono)
      const creado = await addContact({
        nombre,
        tipo_documento: tipoDoc,
        nro_documento: doc,
        tipo_contacto: roles,
        direccion: txt(f.direccion),
        distrito: txt(f.distrito),
        pais: txt(f.pais) || 'Perú',
        telefono: tel || null,
        numero: tel || '0',
        email: txt(f.email) || null,
        activo: true
      })
      if (!creado?.id) throw new Error('la base no devolvió el registro creado')
      porDoc.set(doc, creado); vistos.add(doc); r.ok++
      linea(logEl, nro, 'ok', `${esc(doc)} — ${esc(nombre)} (${esc(roles.join(', '))})`)
    } catch (e) {
      r.errores++
      linea(logEl, nro, 'error', `${esc(doc)}: ${esc(e.message || e)}`)
    }
  }
  return r
}
