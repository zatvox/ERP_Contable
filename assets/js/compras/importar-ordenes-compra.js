// ============================================================================
// compras/importar-ordenes-compra.js — IMPORTACIÓN MASIVA DE ÓRDENES DE COMPRA
// (2026-12-28)
// ============================================================================
// Varias filas con el mismo `numero` forman UNA OC con varias líneas: la
// cabecera se lee de la PRIMERA fila del grupo y debe venir IGUAL en todas
// (si difiere, el documento se rechaza en vez de grabarse con los datos de la
// primera, que es la forma silenciosa de corromper una carga).
//
// La OC NO es bloqueante: no crea compra, no mueve stock, no genera CxP. Es el
// pedido al proveedor. Una compra puede registrarse con OC o sin ella
// (compras.orden_compra_id es opcional), así que una empresa que no trabaja
// con órdenes de compra simplemente no usa este importador.
//
// Todo o nada por documento: si una línea falla, se revierte la cabecera. Una
// OC con la mitad de sus líneas miente sobre lo que se pidió.
//
// MULTIEMPRESA: se importa SIEMPRE en la empresa de TRABAJO del switch, nunca
// en una empresa escrita en el Excel.
// ============================================================================
import { getCurrentUser } from '../auth-supabase.js?v=42'
import { getSuppliers, getItems, getOrderCompras } from '../supabase-data.js?v=42'
import { supabase, insert, empresaTrabajoCtx } from '../supabase-client.js?v=42'
import { showToast } from '../helpers.js?v=42'
import { mostrarCarga, actualizarCarga, ocultarCarga } from '../animaciones/index.js?v=42'
import { nombreEmpresa } from '../empresa.js?v=42'
import { _leerArchivoImportGenerico, _parseFechaImportGenerico } from './importar-compras.js?v=42'
import { renderOrdenes } from './ordenes-compra.js?v=42'

const COLUMNAS = [
  { k: 'numero',          req: false, ej: 'OC-1001',     ayuda: 'N° de la OC. Repetir el mismo número agrupa las líneas de una misma OC. Vacío: se numera solo.' },
  { k: 'proveedor_ruc',   req: true,  ej: '20512345671', ayuda: 'Debe existir como proveedor. Carga antes los maestros.' },
  { k: 'fecha',           req: true,  ej: '2026-01-15',  ayuda: 'Fecha del pedido.' },
  { k: 'moneda',          req: false, ej: 'PEN',         ayuda: 'PEN o USD. Por defecto PEN.' },
  { k: 'tipo_pago',       req: false, ej: 'CONTADO',     ayuda: 'Texto libre (CONTADO, 30 DIAS...).' },
  { k: 'status',          req: false, ej: 'borrador',    ayuda: 'borrador o confirmado. Por defecto borrador.' },
  { k: 'sku',             req: true,  ej: 'HIL-4002',    ayuda: 'Producto. Debe existir en el catálogo.' },
  { k: 'cantidad',        req: true,  ej: 100,           ayuda: 'Mayor a 0.' },
  { k: 'precio_unitario', req: true,  ej: 20.5,          ayuda: 'Sin IGV.' },
  { k: 'igv_porcentaje',  req: false, ej: 18,            ayuda: 'Por defecto 18. Usa 0 para no gravado.' },
  { k: 'descripcion',     req: false, ej: '',            ayuda: 'Si va vacía, se usa el nombre del producto.' },
  { k: 'observaciones',   req: false, ej: '',            ayuda: 'Nota de la línea.' },
  // Opcionales de importación: una OC al exterior
  { k: 'es_importacion',  req: false, ej: '',            ayuda: 'SI / NO. Por defecto NO.' },
  { k: 'incoterm',        req: false, ej: '',            ayuda: 'CIF, FOB... Sólo si es importación.' },
  { k: 'numero_proforma', req: false, ej: '',            ayuda: 'N° de proforma del proveedor. Sólo si es importación.' }
]

const STATUS_OK = ['borrador', 'confirmado']

const _esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const _txt = (v) => String(v ?? '').trim()
const _num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : NaN }
const _norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s.-]+/g, '_')
const _si = (v) => /^(si|sí|s|1|true|x)$/i.test(_txt(v))

// ----------------------------------------------------------------------------
// MODAL (inyectado: así no hay que repetir el HTML en compras.html)
// ----------------------------------------------------------------------------
function _asegurarModal () {
  if (document.getElementById('modal-importar-oc')) return
  const div = document.createElement('div')
  div.id = 'modal-importar-oc'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(96vw, 780px); max-width:min(96vw, 780px); max-height:calc(100vh - 48px); overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title">Importar Órdenes de Compra (masivo)</h3>
        <button class="modal-close" onclick="window.closeModal('modal-importar-oc')">&#10005;</button>
      </div>
      <div style="padding:20px;">
        <p class="imp-resumen">Crea <strong>OC + su detalle</strong>. <strong>No</strong> crea compra, <strong>no</strong> mueve stock y <strong>no</strong> genera cuenta por pagar: es el pedido al proveedor. La compra se registra después, con esta OC o sin ella.</p>
        <details class="imp-detalle">
          <summary>Columnas y reglas</summary>
          <div id="impOcColumnas"></div>
        </details>
        <p class="imp-plantilla"><a href="#" onclick="event.preventDefault(); window.descargarPlantillaOC()">&#128196; Descargar plantilla de ejemplo</a></p>
        <div class="form-group">
          <label>Archivo (.xlsx / .csv) *</label>
          <input type="file" id="fileImportarOC" accept=".xlsx,.xls,.csv">
        </div>
        <label class="imp-check">
          <input type="checkbox" id="chkSimularOC" checked>
          <span>S&oacute;lo simular: valida todo el archivo sin grabar nada.</span>
        </label>
        <div id="importar-oc-resumen" style="margin-top:16px;"></div>
        <div id="importar-oc-log" style="margin-top:12px; max-height:300px; overflow-y:auto; font-size:13px;"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.closeModal('modal-importar-oc')">Cerrar</button>
        <button class="btn btn-primary" id="btnProcesarImportarOC" onclick="window.procesarImportacionOC()">Procesar Importaci&oacute;n</button>
      </div>
    </div>`
  document.body.appendChild(div)
  const c = document.getElementById('impOcColumnas')
  if (c) {
    c.innerHTML = '<ul style="margin:0; padding-left:18px;">' + COLUMNAS.map(x =>
      `<li><code>${x.k}</code>${x.req ? ' <strong>*</strong>' : ''}${x.ayuda ? ' — ' + x.ayuda : ''}</li>`).join('') +
      '</ul><p style="margin:8px 0 0;"><strong>*</strong> obligatoria. El orden de las columnas no importa, el nombre s&iacute;. La cabecera (proveedor, fecha, moneda, tipo de pago) debe venir <strong>igual en todas</strong> las filas de una misma OC.</p>'
  }
}

window.abrirModalImportarOC = function () {
  _asegurarModal()
  const input = document.getElementById('fileImportarOC')
  if (input) input.value = ''
  const chk = document.getElementById('chkSimularOC'); if (chk) chk.checked = true
  const res = document.getElementById('importar-oc-resumen'); if (res) res.innerHTML = ''
  const log = document.getElementById('importar-oc-log'); if (log) log.innerHTML = ''
  window.openModal('modal-importar-oc')
}

window.descargarPlantillaOC = async function () {
  try {
    const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
    const cab = COLUMNAS.map(c => c.k)
    // Dos filas con el MISMO número: así se ve que repetir el número agrupa.
    const f1 = {}; COLUMNAS.forEach(c => { f1[c.k] = c.ej })
    const f2 = { ...f1, sku: 'HIL-6003', cantidad: 50, precio_unitario: 24.8, descripcion: '' }
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.json_to_sheet([f1, f2], { header: cab })
    ws['!cols'] = cab.map(k => ({ wch: Math.max(14, k.length + 4) }))
    XLSX.utils.book_append_sheet(wb, ws, 'DATOS')
    const guia = COLUMNAS.map(c => ({ columna: c.k, obligatoria: c.req ? 'SÍ' : 'no', detalle: c.ayuda }))
    const ws2 = XLSX.utils.json_to_sheet(guia)
    ws2['!cols'] = [{ wch: 18 }, { wch: 12 }, { wch: 85 }]
    XLSX.utils.book_append_sheet(wb, ws2, 'GUIA')
    XLSX.writeFile(wb, 'plantilla_importar_ordenes_compra.xlsx')
  } catch (e) {
    console.error('plantilla OC:', e)
    showToast('No se pudo generar la plantilla', 'danger')
  }
}

// ----------------------------------------------------------------------------
// PROCESO
// ----------------------------------------------------------------------------
window.procesarImportacionOC = async function () {
  const btn = document.getElementById('btnProcesarImportarOC')
  const input = document.getElementById('fileImportarOC')
  const resumenEl = document.getElementById('importar-oc-resumen')
  const logEl = document.getElementById('importar-oc-log')
  if (btn?.disabled) return

  const file = input?.files?.[0]
  if (!file) { showToast('Selecciona un archivo primero', 'warning'); return }

  const simular = !!document.getElementById('chkSimularOC')?.checked
  const log = []
  let docsOk = 0, lineasOk = 0, docsOmitidos = 0, docsFallidos = 0

  try {
    if (btn) { btn.disabled = true; btn.textContent = simular ? 'Simulando...' : 'Procesando...' }
    if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--text-secondary);">Leyendo archivo...</p>'
    if (logEl) logEl.innerHTML = ''

    const empresaId = empresaTrabajoCtx()
    if (!empresaId) {
      if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--color-danger);">No hay empresa de trabajo seleccionada. Elige una en el switch de empresas antes de importar.</p>'
      return
    }

    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    let filasCrudas
    try { filasCrudas = await _leerArchivoImportGenerico(file) }
    catch (e) {
      console.error('Error leyendo archivo de OC:', e)
      if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--color-danger);">No se pudo leer el archivo. Verifica que sea un .xlsx o .csv v&aacute;lido.</p>'
      return
    }
    if (!filasCrudas?.length) {
      if (resumenEl) resumenEl.innerHTML = '<p style="color:var(--color-danger);">El archivo no tiene filas de datos.</p>'
      return
    }

    // Normaliza nombres de columna: "Proveedor RUC" = "proveedor_ruc"
    const filas = filasCrudas.map(f => {
      const o = {}; Object.keys(f).forEach(k => { o[_norm(k)] = f[k] }); return o
    })
    const presentes = new Set(Object.keys(filas[0]))
    const faltan = COLUMNAS.filter(c => c.req && !presentes.has(c.k)).map(c => c.k)
    if (faltan.length) {
      if (resumenEl) resumenEl.innerHTML = `<p style="color:var(--color-danger);">Faltan columnas obligatorias: <code>${faltan.join('</code>, <code>')}</code>. Descarga la plantilla y copia tus datos ah&iacute;.</p>`
      return
    }

    mostrarCarga('Importando órdenes de compra...')

    const [proveedores, items, ocsExistentes] = await Promise.all([
      getSuppliers(), getItems(), getOrderCompras()
    ])
    const provPorRuc = new Map(proveedores.filter(p => p.nro_documento).map(p => [_txt(p.nro_documento), p]))
    const itemsBySku = new Map(items.filter(i => i.sku).map(i => [_txt(i.sku).toUpperCase(), i]))
    const numerosExistentes = new Set((ocsExistentes || []).map(o => _txt(o.numero).toUpperCase()).filter(Boolean))
    let proxId = (ocsExistentes || []).length ? Math.max(...ocsExistentes.map(o => o.id)) + 1 : 1

    // ── Agrupar por número. Sin número, cada fila es su propia OC de una
    //    línea: es lo que espera quien trae un listado plano. ──────────────
    const grupos = new Map()
    let sinNumero = 0
    filas.forEach((f, i) => {
      const n = _txt(f.numero).toUpperCase()
      const clave = n || `__SIN_NUMERO_${sinNumero++}__`
      if (!grupos.has(clave)) grupos.set(clave, [])
      grupos.get(clave).push({ f, nro: i + 2 })   // +2: la fila 1 es la cabecera
    })

    let hechos = 0
    for (const [clave, grupo] of grupos) {
      hechos++
      actualizarCarga(`Procesando ${hechos} de ${grupos.size}...`)
      const primera = grupo[0].f
      const tieneNumero = !clave.startsWith('__SIN_NUMERO_')
      const numeroDoc = tieneNumero ? _txt(primera.numero) : null
      const etiqueta = numeroDoc || `(fila ${grupo[0].nro}, sin número)`

      if (tieneNumero && numerosExistentes.has(clave)) {
        docsOmitidos++
        log.push(`— OC "${etiqueta}": ya está registrada, se omite.`)
        continue
      }

      // ── Cabecera coherente en todo el grupo ──────────────────────────────
      const CAB = ['proveedor_ruc', 'fecha', 'moneda', 'tipo_pago', 'status']
      let incoherente = null
      for (const campo of CAB) {
        const vals = new Set(grupo.map(g => _txt(g.f[campo]).toUpperCase()))
        if (vals.size > 1) { incoherente = campo; break }
      }
      if (incoherente) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": la columna <code>${incoherente}</code> no es igual en todas sus filas. Corrígela: no se graba con el dato de la primera.`)
        continue
      }

      const ruc = _txt(primera.proveedor_ruc)
      const prov = provPorRuc.get(ruc)
      if (!prov) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": el proveedor con RUC ${_esc(ruc)} no existe. Cárgalo primero en Importar Maestros → Contactos.`)
        continue
      }

      const fecha = _parseFechaImportGenerico(primera.fecha)
      if (!fecha) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": la fecha "${_esc(primera.fecha)}" no se entiende. Usa 2026-01-15 o 15/01/2026.`)
        continue
      }

      const moneda = (_txt(primera.moneda).toUpperCase() || 'PEN')
      if (!['PEN', 'USD'].includes(moneda)) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": moneda "${_esc(primera.moneda)}" no válida (PEN o USD).`)
        continue
      }

      const status = (_txt(primera.status).toLowerCase() || 'borrador')
      if (!STATUS_OK.includes(status)) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": status "${_esc(primera.status)}" no válido (${STATUS_OK.join(' o ')}).`)
        continue
      }

      // ── Líneas ───────────────────────────────────────────────────────────
      const lineas = []
      let errLinea = null
      for (const { f, nro } of grupo) {
        const sku = _txt(f.sku).toUpperCase()
        const item = itemsBySku.get(sku)
        if (!item) { errLinea = `fila ${nro}: el producto con SKU ${_esc(sku) || '(vacío)'} no existe en el catálogo`; break }

        const cant = _num(f.cantidad)
        if (!(cant > 0)) { errLinea = `fila ${nro}: cantidad "${_esc(f.cantidad)}" debe ser un número mayor a 0`; break }

        const precio = _num(f.precio_unitario)
        if (!(precio >= 0)) { errLinea = `fila ${nro}: precio_unitario "${_esc(f.precio_unitario)}" debe ser 0 o más`; break }

        const igvPct = _txt(f.igv_porcentaje) === '' ? 18 : _num(f.igv_porcentaje)
        if (!(igvPct >= 0)) { errLinea = `fila ${nro}: igv_porcentaje "${_esc(f.igv_porcentaje)}" no válido`; break }

        const subtotal = +(cant * precio).toFixed(2)
        const igvMonto = +(subtotal * igvPct / 100).toFixed(2)
        lineas.push({
          item_id: item.id,
          descripcion: _txt(f.descripcion) || item.nombre,
          cantidad: cant,
          precio_unitario: precio,
          unidad_medida: item.unidad_medida || null,
          igv_porcentaje: igvPct,
          subtotal,
          igv_monto: igvMonto,
          total: +(subtotal + igvMonto).toFixed(2),
          observaciones: _txt(f.observaciones) || null
        })
      }
      if (errLinea) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": NO se importó — ${errLinea}. (Todo o nada por documento.)`)
        continue
      }

      const tot = lineas.reduce((a, l) => ({
        c: a.c + l.cantidad, b: a.b + l.subtotal, i: a.i + l.igv_monto, t: a.t + l.total
      }), { c: 0, b: 0, i: 0, t: 0 })

      if (simular) {
        docsOk++; lineasOk += lineas.length
        if (tieneNumero) numerosExistentes.add(clave)
        log.push(`✓ OC "${etiqueta}": ${prov.nombre} · ${lineas.length} línea(s) · ${moneda} ${tot.t.toFixed(2)}`)
        continue
      }

      // ── Escritura. empresa_id explícito: una carga masiva no depende del
      //    sello automático. ───────────────────────────────────────────────
      const numeroFinal = numeroDoc || `OC-${proxId++}`
      const esImp = _si(primera.es_importacion)
      const cab = {
        empresa_id: empresaId,
        numero: numeroFinal,
        contact_id: prov.id,
        fecha,
        currency: moneda,
        tipo_pago: _txt(primera.tipo_pago) || null,
        status,
        cantidad_total: +tot.c.toFixed(4),
        total_subtotal: +tot.b.toFixed(2),
        total_igv: +tot.i.toFixed(2),
        total_oc: +tot.t.toFixed(2),
        created_by: user?.db_id || null
      }
      if (esImp) {
        cab.es_importacion = true
        const inc = _txt(primera.incoterm).toUpperCase(); if (inc) cab.incoterm = inc
        const pi = _txt(primera.numero_proforma); if (pi) cab.numero_proforma_proveedor = pi
      }

      let oc = await insert('orden_compra', cab)
      if (!oc?.id && esImp) {
        // Los campos de importación pueden no existir en esta base: se
        // reintenta sin ellos y se avisa, en vez de perder la OC entera.
        const reducido = { ...cab }
        delete reducido.es_importacion; delete reducido.incoterm; delete reducido.numero_proforma_proveedor
        oc = await insert('orden_compra', reducido)
        if (oc?.id) log.push(`⚠ OC "${etiqueta}": creada SIN los datos de importación (incoterm / proforma). Corre assets/sql/93 y 94, y complétala a mano.`)
      }
      if (!oc?.id) {
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": no se pudo crear la cabecera (¿número repetido?).`)
        continue
      }

      let escritas = 0
      for (const l of lineas) {
        const r = await insert('detalle_orden_compra', { orden_compra_id: oc.id, ...l })
        if (!r) { log.push(`✕ OC "${etiqueta}": falló la línea "${_esc(l.descripcion)}".`); break }
        escritas++
      }
      if (escritas !== lineas.length) {
        // Cabecera sin todas sus líneas = documento que miente sobre lo pedido.
        await supabase.from('detalle_orden_compra').delete().eq('orden_compra_id', oc.id)
        await supabase.from('orden_compra').delete().eq('id', oc.id)
        docsFallidos++
        log.push(`✕ OC "${etiqueta}": revertida por completo (la cabecera no puede quedar sin todas sus líneas).`)
        continue
      }

      if (tieneNumero) numerosExistentes.add(clave)
      docsOk++; lineasOk += lineas.length
      log.push(`✓ OC ${_esc(numeroFinal)}: ${_esc(prov.nombre)} · ${lineas.length} línea(s) · ${moneda} ${tot.t.toFixed(2)}`)
    }

    ocultarCarga()

    const cabTxt = simular ? '<strong>Simulación.</strong> No se grabó nada.' : '<strong>Importación terminada.</strong>'
    if (resumenEl) {
      resumenEl.innerHTML = `
        <p class="imp-resumen">${cabTxt} Empresa: <strong>${_esc(nombreEmpresa(empresaId) || empresaId)}</strong></p>
        <ul style="margin:0; padding-left:18px;">
          <li><strong>${docsOk}</strong> OC ${simular ? 'se crearían' : 'creadas'} · ${lineasOk} línea(s)</li>
          <li><strong>${docsOmitidos}</strong> omitidas (ya registradas)</li>
          <li><strong>${docsFallidos}</strong> con error</li>
        </ul>
        ${simular && docsFallidos === 0 && docsOk > 0 ? '<p style="margin:10px 0 0; color:var(--color-success,#16a34a);">Sin errores. Desmarca <em>Sólo simular</em> y vuelve a procesar para grabar.</p>' : ''}`
    }
    if (logEl) {
      logEl.innerHTML = log.map(l => {
        const color = l.startsWith('✓') ? 'var(--color-success,#16a34a)'
          : l.startsWith('—') ? 'var(--text-secondary)'
          : l.startsWith('⚠') ? 'var(--color-warning,#d97706)'
          : 'var(--color-danger,#dc2626)'
        return `<div style="color:${color}; padding:2px 0;">${l}</div>`
      }).join('')
    }

    if (!simular && docsOk > 0) {
      showToast(`${docsOk} orden(es) de compra creada(s)`, 'success')
      try { await renderOrdenes() } catch (_) {}
    }
  } catch (e) {
    ocultarCarga()
    console.error('Importación de OC:', e)
    if (resumenEl) resumenEl.innerHTML = `<p style="color:var(--color-danger);">Error inesperado: ${_esc(e.message || e)}</p>`
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Procesar Importación' }
  }
}
