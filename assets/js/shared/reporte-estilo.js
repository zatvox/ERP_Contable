// ============================================================================
// shared/reporte-estilo.js — ESTÁNDAR de formato de reportes exportados (2026-12-03)
// ----------------------------------------------------------------------------
// · Temas de estilo (Moderno, Clásico, Minimal, Alto contraste) + opciones
//   (color, cebra, emisor/logo, fuente, filtros, bordes) guardados POR EMPRESA
//   en empresa_config.reporte_estilo (SQL 194). Respaldo: localStorage.
// · Se configura en Configuración (tab) de TODOS los módulos: tarjeta
//   «🎨 Formato de reportes» que se monta sola donde exista #tab-configuracion.
// · Excel con estilos reales vía ExcelJS (CDN):
//     - excelDesdeModelo(modelo): reportes armados (p.ej. Stock por zona).
//     - escribirLibroXLSX(XLSX, wb, archivo): reemplazo de XLSX.writeFile para
//       los exports existentes: toma el libro de SheetJS y lo re-escribe con el
//       tema (título, encabezado, totales y grupos se detectan solos).
//       Si ExcelJS no carga → XLSX.writeFile de siempre (nunca se pierde el archivo).
// · temaPDF(): colores del tema para reportes PDF hechos en HTML.
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js?v=48'
import { emisorPDF, textoSobre, tinte } from './pdf-documento.js?v=48'

export const TEMAS = {
  moderno:   { nombre: 'Moderno',        desc: 'Encabezado de color, filas cebra suaves, totales destacados.' },
  clasico:   { nombre: 'Clásico',        desc: 'Como el formato de almacén: celeste, bordes en todo, título rojo.' },
  minimal:   { nombre: 'Minimal',        desc: 'Blanco, líneas finas y tipografía limpia. Ideal para imprimir.' },
  contraste: { nombre: 'Alto contraste', desc: 'Encabezado oscuro y totales en amarillo. Lectura rápida.' }
}
export const ESTILO_DEF = { tema: 'moderno', color: '', cebra: true, emisor: true, logo: true, fuente: 'Calibri', tamano: 10, filtros: true, bordes: true }

const _LS = 'zv_reporte_estilo'
let _cache = {}

/** Estilo de reportes de la empresa (de trabajo por defecto). */
export async function getEstiloReporte(empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx?.() ?? null
  const k = String(emp ?? 'x')
  if (_cache[k]) return _cache[k]
  let est = null
  if (emp) {
    try {
      const { data, error } = await supabase.from('empresa_config').select('reporte_estilo').eq('id', emp).maybeSingle()
      if (!error && data?.reporte_estilo) est = data.reporte_estilo
    } catch (_) { /* SQL 194 sin correr */ }
  }
  if (!est) { try { est = JSON.parse(localStorage.getItem(_LS + '_' + k) || 'null') } catch (_) { est = null } }
  _cache[k] = { ...ESTILO_DEF, ...(est || {}) }
  return _cache[k]
}

export async function guardarEstiloReporte(est, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx?.() ?? null
  const limpio = { ...ESTILO_DEF, ...est }
  _cache[String(emp ?? 'x')] = limpio
  try { localStorage.setItem(_LS + '_' + String(emp ?? 'x'), JSON.stringify(limpio)) } catch (_) {}
  if (!emp) return { ok: true, local: true }
  const { error } = await supabase.from('empresa_config').update({ reporte_estilo: limpio }).eq('id', emp)
  return error ? { ok: false, local: true, error: error.message } : { ok: true }
}

// ── Paleta del tema ───────────────────────────────────────────────────────────
function _paleta(est, colorEmpresa) {
  const C = /^#[0-9a-f]{6}$/i.test(est.color || '') ? est.color : (/^#[0-9a-f]{6}$/i.test(colorEmpresa || '') ? colorEmpresa : '#1f4e79')
  switch (est.tema) {
    case 'clasico':   return { titulo: '#C00000', cabBg: '#B4C6E7', cabTx: '#000000', grupoBg: '#D9E1F2', grupoTx: '#1F3864', subBg: '#EDF2FA', totBg: '#B4C6E7', totTx: '#000000', cebra: '#F7F9FC', borde: '#000000', subrayado: true }
    case 'minimal':   return { titulo: '#111827', cabBg: '#FFFFFF', cabTx: '#111827', grupoBg: '#FFFFFF', grupoTx: C, subBg: '#FFFFFF', totBg: '#FFFFFF', totTx: '#111827', cebra: '#FAFAFA', borde: '#D1D5DB', lineaCab: C }
    case 'contraste': return { titulo: '#111827', cabBg: '#111827', cabTx: '#FFFFFF', grupoBg: '#E5E7EB', grupoTx: '#111827', subBg: '#F3F4F6', totBg: '#FDE68A', totTx: '#111827', cebra: '#F9FAFB', borde: '#9CA3AF' }
    default:          return { titulo: C, cabBg: C, cabTx: textoSobre(C), grupoBg: tinte(C, 0.14), grupoTx: C, subBg: tinte(C, 0.07), totBg: C, totTx: textoSobre(C), cebra: tinte(C, 0.04), borde: '#D0D7E2' }
  }
}

/** Colores del tema para reportes PDF hechos en HTML. */
export async function temaPDF(empresaId = null) {
  const est = await getEstiloReporte(empresaId)
  let colorEmp = null
  try { colorEmp = (await emisorPDF({ empresa_id: empresaId ?? empresaTrabajoCtx?.() })).color } catch (_) {}
  return { est, P: _paleta(est, colorEmp) }
}

// ── ExcelJS ──────────────────────────────────────────────────────────────────
let _excelPromesa = null
export function cargarExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS)
  if (!_excelPromesa) {
    _excelPromesa = new Promise((res, rej) => {
      const s = document.createElement('script')
      s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'
      s.onload = () => window.ExcelJS ? res(window.ExcelJS) : rej(new Error('ExcelJS no disponible'))
      s.onerror = () => { _excelPromesa = null; rej(new Error('No cargó ExcelJS (CDN)')) }
      document.head.appendChild(s)
    })
  }
  return _excelPromesa
}

const _argb = hex => 'FF' + String(hex || '#000000').replace('#', '').toUpperCase()
const _fill = hex => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: _argb(hex) } })
const FMT = {
  text: null, int: '#,##0', qty: '#,##0.00', qty3: '#,##0.000', money: '#,##0.00', money4: '#,##0.00##',
  soles: '"S/" #,##0.00', usd: '"$" #,##0.00', tc: '0.000', pct: '0.0%',
  // Las columnas de fecha necesitan su formato o Excel muestra el numero de
  // serie (46021) en vez de 29/12/2026 (2026-12-29).
  // `date` es el nombre que ya usaban modelos como el de Ventas: existia en
  // sus columnas pero NO en este catalogo, asi que no se aplicaba ningun
  // formato y la fecha terminaba exportada como texto, sin poder ordenarse.
  fecha: 'dd/mm/yyyy', date: 'dd/mm/yyyy'
}

// Convierte a Date lo que viene como texto en una columna declarada de fecha.
// Los modelos pasan la fecha como string ISO ('2026-12-29') o ya formateada
// ('29/12/2026'); cualquiera de las dos debe llegar a Excel como fecha real.
function _aFechaExcel(v) {
  if (v instanceof Date) return v
  const t = String(v ?? '').trim()
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]))
  return null
}

async function _logoBase64(url) {
  try {
    const r = await fetch(url); if (!r.ok) return null
    const b = await r.blob()
    const ext = /png/i.test(b.type) ? 'png' : (/jpe?g/i.test(b.type) ? 'jpeg' : null)
    if (!ext) return null
    const b64 = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(b) })
    return { b64, ext }
  } catch (_) { return null }
}

function _descargarBuffer(buf, archivo) {
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = archivo.endsWith('.xlsx') ? archivo : archivo + '.xlsx'
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

/**
 * Escribe UNA hoja con el tema.
 * hoja = { nombre, titulo, subtitulo, empresaId, columnas:[{h, w, fmt, align}],
 *          filas:[{tipo:'dato'|'grupo'|'subtotal'|'total', v:[...], texto}] }
 */
async function _hojaConTema(wb, hoja, est) {
  const E = await emisorPDF({ empresa_id: hoja.empresaId ?? empresaTrabajoCtx?.() }).catch(() => null)
  const P = _paleta(est, E?.color)
  const nCol = hoja.columnas.length
  const ws = wb.addWorksheet(String(hoja.nombre || 'Reporte').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), {
    views: [{ showGridLines: est.tema === 'minimal' ? false : true }],
    // hoja.orientacion manda; si no viene, se decide por el nº de columnas.
    pageSetup: { orientation: hoja.orientacion || (nCol > 9 ? 'landscape' : 'portrait'), fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 }
  })
  const fuente = { name: est.fuente || 'Calibri', size: parseInt(est.tamano) || 10 }
  ws.columns = hoja.columnas.map(c => ({ width: c.w || Math.min(60, Math.max(10, (c.h || '').length + 4)) }))
  const ultima = ws.getColumn(nCol).letter
  const borde = est.bordes ? { style: 'thin', color: { argb: _argb(P.borde) } } : null
  const bordes = borde ? { top: borde, left: borde, bottom: borde, right: borde } : {}
  let r = 1

  // Emisor (+ logo)
  let colTxt = 1
  if (est.emisor && E) {
    if (est.logo && E.logo) {
      const img = await _logoBase64(E.logo)
      if (img) {
        const id = wb.addImage({ base64: img.b64, extension: img.ext })
        ws.addImage(id, { tl: { col: 0, row: 0 }, ext: { width: 120, height: 48 } })
        colTxt = Math.min(nCol, 3)
      }
    }
    const l1 = ws.getRow(1), l2 = ws.getRow(2)
    l1.getCell(colTxt).value = E.nombre || ''
    l1.getCell(colTxt).font = { ...fuente, bold: true, size: fuente.size + 2 }
    l2.getCell(colTxt).value = [E.ruc ? 'RUC ' + E.ruc : '', E.direccion || ''].filter(Boolean).join(' · ')
    l2.getCell(colTxt).font = { ...fuente, color: { argb: 'FF6B7280' } }
    l1.height = 20; ws.getRow(3).height = 6
    r = 4
  }
  // Título y subtítulo
  ws.mergeCells(`A${r}:${ultima}${r}`)
  const t = ws.getCell(`A${r}`)
  t.value = hoja.titulo || ''
  t.font = { ...fuente, bold: true, size: fuente.size + 8, color: { argb: _argb(P.titulo) }, underline: !!P.subrayado }
  ws.getRow(r).height = 28; r++
  if (hoja.subtitulo) {
    ws.mergeCells(`A${r}:${ultima}${r}`)
    const s = ws.getCell(`A${r}`)
    s.value = hoja.subtitulo; s.font = { ...fuente, italic: true, color: { argb: 'FF6B7280' } }; r++
  }
  r++
  // Encabezado
  const filaCab = r
  const cab = ws.getRow(r)
  hoja.columnas.forEach((c, i) => {
    const cel = cab.getCell(i + 1)
    cel.value = String(c.h || '').toUpperCase()
    cel.font = { ...fuente, bold: true, color: { argb: _argb(P.cabTx) } }
    cel.fill = _fill(P.cabBg)
    cel.alignment = { vertical: 'middle', horizontal: c.align || (c.fmt && c.fmt !== 'text' ? 'right' : 'left'), wrapText: true }
    cel.border = P.lineaCab ? { bottom: { style: 'medium', color: { argb: _argb(P.lineaCab) } } } : bordes
  })
  cab.height = 30; r++
  // Cuerpo
  let nDato = 0
  for (const f of hoja.filas) {
    const row = ws.getRow(r)
    if (f.tipo === 'grupo') {
      ws.mergeCells(`A${r}:${ultima}${r}`)
      const c = row.getCell(1)
      c.value = f.texto || ''
      c.font = { ...fuente, bold: true, color: { argb: _argb(P.grupoTx) } }
      c.fill = _fill(P.grupoBg); c.border = bordes
      row.height = 20; r++; nDato = 0; continue
    }
    const vals = f.v || []
    hoja.columnas.forEach((col, i) => {
      const c = row.getCell(i + 1)
      let v = vals[i]
      if (i === 0 && f.texto && (v == null || v === '')) v = f.texto
      c.value = (v === undefined || v === '') ? null : v
      // Columna declarada de fecha: el texto se convierte a Date para que la
      // celda sea una fecha de verdad y se pueda ordenar asc/desc.
      if ((col.fmt === 'fecha' || col.fmt === 'date') && v != null && v !== '') {
        const d = _aFechaExcel(v)
        if (d) { v = d; c.value = d }
      }
      // Un Date tambien lleva numFmt: ExcelJS escribe la celda como fecha real
      // (ordenable asc/desc), pero sin formato se veria el numero de serie.
      if ((typeof v === 'number' || v instanceof Date) && FMT[col.fmt]) c.numFmt = FMT[col.fmt]
      c.alignment = { vertical: 'middle', horizontal: col.align || (col.fmt && col.fmt !== 'text' ? 'right' : 'left'), wrapText: col.wrap !== false && col.fmt === 'text' }
      c.font = { ...fuente }
      c.border = bordes
      if (f.tipo === 'total') { c.font = { ...fuente, bold: true, color: { argb: _argb(P.totTx) } }; c.fill = _fill(P.totBg) }
      else if (f.tipo === 'subtotal') { c.font = { ...fuente, bold: true }; c.fill = _fill(P.subBg); if (est.tema === 'minimal') c.border = { top: { style: 'thin', color: { argb: 'FF111827' } } } }
      else if (est.cebra && nDato % 2 === 1) c.fill = _fill(P.cebra)
      if (f.rojo?.includes(i)) c.font = { ...c.font, color: { argb: 'FFC00000' }, bold: true }
    })
    if (f.tipo === 'total' && est.tema === 'minimal') row.eachCell(c => { c.border = { top: { style: 'double', color: { argb: 'FF111827' } } } })
    if (f.tipo === 'dato') nDato++
    r++
  }
  ws.views = [{ state: 'frozen', ySplit: filaCab, showGridLines: est.tema !== 'minimal' }]
  if (est.filtros) ws.autoFilter = { from: { row: filaCab, column: 1 }, to: { row: filaCab, column: nCol } }
  ws.headerFooter.oddFooter = `&L${(hoja.titulo || '').replace(/&/g, '&&')}&RPágina &P de &N`
  return ws
}

/** modelo = { archivo, hojas:[hoja…], empresaId } → descarga el .xlsx con el tema. */
export async function excelDesdeModelo(modelo) {
  const ExcelJS = await cargarExcelJS()
  const est = await getEstiloReporte(modelo.empresaId)
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Genko ERP · ZatVox'; wb.created = new Date()
  for (const h of modelo.hojas) await _hojaConTema(wb, h, est)
  _descargarBuffer(await wb.xlsx.writeBuffer(), modelo.archivo)
}

/**
 * Reemplazo de XLSX.writeFile(wb, archivo) para TODOS los exports del sistema:
 * convierte el libro de SheetJS a una hoja con el tema (títulos arriba del
 * encabezado, filas TOTAL/SUBTOTAL, filas de grupo = una sola celda con texto).
 */
// ============================================================================
// Celdas tipadas para Excel (2026-12-29)
// ----------------------------------------------------------------------------
// Los exportadores que leen la tabla del DOM sacan `textContent`, así que TODO
// viajaba como texto: la columna Fecha no se podía ordenar asc/desc y los
// importes no se podían sumar — Excel los veía como palabras.
//
// `valorExcel` devuelve un Date o un Number cuando corresponde, y el texto tal
// cual cuando no. La fecha se detecta sola (dd/mm/aaaa es inequívoco); el
// número NO se adivina: lo declara quien exporta, porque hay códigos que
// parecen números (un lote «00123» convertido perdería sus ceros, y un
// documento «20261229» se volvería una cifra sin sentido).
// ============================================================================

/**
 * @param {string} texto    el contenido de la celda, ya recortado
 * @param {object} opts     { numerico: true } si esa columna es numérica
 * @returns {Date|number|string}
 */
export function valorExcel(texto, opts = {}) {
  const t = String(texto ?? '').trim()
  if (!t || t === '\u2014' || t === '-') return ''

  // dd/mm/aaaa -> Date real (lo que permite ordenar por fecha en Excel)
  const f = t.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (f) {
    const [, d, m, a] = f
    const fecha = new Date(Number(a), Number(m) - 1, Number(d))
    if (!isNaN(fecha)) return fecha
  }

  if (opts.numerico) {
    // Se limpian separadores de miles, el signo menos tipográfico (−, que no
    // es el guion ASCII) y cualquier prefijo de moneda tipo "USD 4.85".
    const limpio = t.replace(/\u2212/g, '-').replace(/[^\d.,+-]/g, '').replace(/,/g, '')
    if (limpio && limpio !== '-' && limpio !== '+') {
      const n = Number(limpio)
      if (!isNaN(n)) return n
    }
  }
  return t
}

/**
 * Aplica el formato dd/mm/aaaa a toda celda de fecha de la hoja. Sin esto
 * Excel muestra el número de serie (46021) en vez de la fecha.
 */
export function formatearFechasHoja(XLSX, ws) {
  const rango = XLSX.utils.decode_range(ws['!ref'] || 'A1')
  for (let R = rango.s.r; R <= rango.e.r; R++) {
    for (let C = rango.s.c; C <= rango.e.c; C++) {
      const cel = ws[XLSX.utils.encode_cell({ r: R, c: C })]
      if (cel && cel.t === 'd') cel.z = 'dd/mm/yyyy'
    }
  }
  return ws
}

export async function escribirLibroXLSX(XLSX, wbSheet, archivo, opts = {}) {
  try {
    const ExcelJS = await cargarExcelJS()
    const est = await getEstiloReporte()
    const wb = new ExcelJS.Workbook()
    wb.creator = 'Genko ERP · ZatVox'; wb.created = new Date()
    for (const nombre of wbSheet.SheetNames) {
      const ws = wbSheet.Sheets[nombre]
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
      if (!aoa.length) continue
      const ref = XLSX.utils.decode_range(ws['!ref'] || 'A1')
      const nCol = Math.max(...aoa.map(f => f.length), 1)
      const noVacias = f => f.filter(v => v !== '' && v != null)
      // Encabezado: 1ra fila con ≥2 textos (sin números) seguida de otra fila con datos
      let h = aoa.findIndex((f, i) => {
        const nv = noVacias(f)
        return nv.length >= Math.min(2, nCol) && nv.every(v => typeof v === 'string') && nv.length >= Math.ceil(nCol * 0.5) && aoa[i + 1] && noVacias(aoa[i + 1]).length
      })
      if (h < 0) h = 0
      const titulos = aoa.slice(0, h).map(f => noVacias(f).join(' ')).filter(Boolean)
      // Formato numérico de cada columna = el de la 1ra celda numérica con formato
      const fmtCol = []
      for (let c = 0; c <= ref.e.c; c++) {
        for (let rr = h + 1; rr <= ref.e.r; rr++) {
          const cel = ws[XLSX.utils.encode_cell({ r: rr, c })]
          if (cel && cel.t === 'n') { fmtCol[c] = cel.z && cel.z !== 'General' ? cel.z : null; break }
        }
      }
      const anchos = (ws['!cols'] || []).map(c => c?.wch)
      const columnas = (aoa[h] || []).concat(Array(Math.max(0, nCol - (aoa[h] || []).length)).fill('')).map((txt, c) => {
        const esFecha = aoa.slice(h + 1).some(f => f[c] instanceof Date)
        const esNum = aoa.slice(h + 1).some(f => typeof f[c] === 'number')
        // La fecha manda sobre el numero: una columna de fechas no debe caer
        // en el formato numerico generico, o se exporta como texto y deja de
        // poder ordenarse, que es justo lo que se vino a arreglar.
        return { h: String(txt ?? ''), w: anchos[c] ? Math.min(70, anchos[c] + 2) : undefined,
                 fmt: esFecha ? 'fecha' : (esNum ? '__z' + c : 'text') }
      })
      columnas.forEach((col, c) => { if (col.fmt.startsWith('__z')) { FMT[col.fmt] = fmtCol[c] || (aoa.slice(h + 1).every(f => typeof f[c] !== 'number' || Number.isInteger(f[c])) ? '#,##0' : '#,##0.00') } })
      const filas = aoa.slice(h + 1).filter(f => noVacias(f).length).map(f => {
        const nv = noVacias(f), primero = String(nv[0] ?? '')
        if (/^(sub\s*-?\s*)?total/i.test(String(f[0] ?? '')) || /^total/i.test(primero) && typeof nv[0] === 'string' && nv.length > 1) return { tipo: /^sub/i.test(primero) ? 'subtotal' : 'total', v: f }
        if (nv.length === 1 && typeof nv[0] === 'string' && f[0] !== '' && nCol > 2) return { tipo: 'grupo', texto: nv[0] }
        return { tipo: 'dato', v: f }
      })
      await _hojaConTema(wb, { nombre, titulo: titulos[0] || opts.titulo || archivo.replace(/\.xlsx$/i, '').replace(/_/g, ' '), subtitulo: titulos.slice(1).join(' · '), columnas, filas }, est)
    }
    _descargarBuffer(await wb.xlsx.writeBuffer(), archivo)
  } catch (e) {
    console.warn('Excel con estilo no disponible, se usa el básico:', e)
    XLSX.writeFile(wbSheet, archivo)
  }
}

// ── Tarjeta «Formato de reportes» en Configuración de cada módulo ─────────────
function _htmlTarjeta(est) {
  const op = (v, t, sel) => `<option value="${v}" ${sel === v ? 'selected' : ''}>${t}</option>`
  return `
  <div class="card" id="cfgReporteEstilo" style="margin-bottom:16px;">
    <div class="card-header" style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
      <h3 class="card-title" style="margin:0;">🎨 Formato de reportes (Excel y PDF)</h3>
      <small style="color:var(--text-secondary);">Se aplica a todas las exportaciones del sistema · por empresa</small>
    </div>
    <div style="padding:14px 16px; display:grid; grid-template-columns:minmax(280px,1fr) minmax(280px,1.1fr); gap:18px;">
      <div>
        <div class="cre-temas">${Object.entries(TEMAS).map(([k, t]) => `
          <label class="cre-tema ${est.tema === k ? 'on' : ''}"><input type="radio" name="creTema" value="${k}" ${est.tema === k ? 'checked' : ''}>
            <b>${t.nombre}</b><small>${t.desc}</small></label>`).join('')}</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:12px;">
          <div class="form-group" style="margin:0;"><label>Color principal</label>
            <div style="display:flex; gap:6px; align-items:center;"><input type="color" id="creColor" value="${est.color || '#1f4e79'}" style="width:44px; height:34px; padding:2px;">
            <label style="display:flex; gap:4px; align-items:center; font-size:.8rem; text-transform:none;"><input type="checkbox" id="creColorEmp" ${est.color ? '' : 'checked'}> el de la empresa</label></div></div>
          <div class="form-group" style="margin:0;"><label>Fuente</label>
            <select id="creFuente">${op('Calibri', 'Calibri', est.fuente)}${op('Arial', 'Arial', est.fuente)}${op('Segoe UI', 'Segoe UI', est.fuente)}${op('Aptos', 'Aptos', est.fuente)}</select></div>
          <div class="form-group" style="margin:0;"><label>Tamaño</label>
            <select id="creTamano">${op('9', '9 · compacto', String(est.tamano))}${op('10', '10 · normal', String(est.tamano))}${op('11', '11 · grande', String(est.tamano))}</select></div>
        </div>
        <div class="cre-chks">
          ${[['creCebra', 'cebra', 'Filas cebra'], ['creBordes', 'bordes', 'Bordes en celdas'], ['creFiltros', 'filtros', 'Filtros y encabezado fijo'], ['creEmisor', 'emisor', 'Datos de la empresa arriba'], ['creLogo', 'logo', 'Logo de la empresa']]
            .map(([id, k, t]) => `<label><input type="checkbox" id="${id}" ${est[k] ? 'checked' : ''}> ${t}</label>`).join('')}
        </div>
        <div style="display:flex; gap:8px; margin-top:12px; flex-wrap:wrap;">
          <button class="btn btn-primary btn-small" onclick="window._creGuardar()">💾 Guardar formato</button>
          <button class="btn btn-secondary btn-small" onclick="window._creEjemplo()">⬇ Descargar ejemplo Excel</button>
        </div>
        <small id="creMsg" style="display:block; margin-top:6px; color:var(--text-secondary);"></small>
      </div>
      <div><small style="color:var(--text-secondary);">Vista previa</small><div id="crePrevia" style="margin-top:6px; overflow:auto; border-radius:8px;"></div></div>
    </div>
  </div>`
}

function _leerForm() {
  const g = id => document.getElementById(id)
  return {
    tema: document.querySelector('input[name="creTema"]:checked')?.value || 'moderno',
    color: g('creColorEmp')?.checked ? '' : (g('creColor')?.value || ''),
    fuente: g('creFuente')?.value || 'Calibri', tamano: parseInt(g('creTamano')?.value) || 10,
    cebra: !!g('creCebra')?.checked, bordes: !!g('creBordes')?.checked, filtros: !!g('creFiltros')?.checked,
    emisor: !!g('creEmisor')?.checked, logo: !!g('creLogo')?.checked
  }
}

async function _pintarPrevia() {
  const box = document.getElementById('crePrevia'); if (!box) return
  const est = _leerForm()
  let colorEmp = null; try { colorEmp = (await emisorPDF({ empresa_id: empresaTrabajoCtx?.() })).color } catch (_) {}
  const P = _paleta(est, colorEmp)
  const b = est.bordes ? `border:1px solid ${P.borde};` : ''
  const td = (v, x = '') => `<td style="padding:4px 8px; color:inherit; background:transparent; ${b} ${x}">${v}</td>`
  const fila = (i, a, c, n, z) => `<tr style="color:#111827; background:${est.cebra && z ? P.cebra : '#fff'};">${td(i)}${td(a)}${td(c, 'text-align:right;')}${td(n, 'text-align:right;')}</tr>`
  box.innerHTML = `
    <div style="background:#fff; color:#111; padding:12px; font-family:${est.fuente}, Arial, sans-serif; font-size:${est.tamano + 1}px; min-width:330px;">
      <div style="font-weight:800; font-size:${est.tamano + 7}px; color:${P.titulo}; ${P.subrayado ? 'text-decoration:underline;' : ''}">STOCK ZONA (A) AL 03/12</div>
      <div style="color:#6b7280; font-style:italic; margin-bottom:8px;">Costo contable · generado hoy</div>
      <table style="border-collapse:collapse; width:100%;">
        <tr style="background:${P.cabBg}; color:${P.cabTx}; font-weight:700; ${P.lineaCab ? `border-bottom:2px solid ${P.lineaCab};` : ''}">${td('ITEM')}${td('ARTÍCULO')}${td('CANTIDAD', 'text-align:right;')}${td('VALOR S/', 'text-align:right;')}</tr>
        <tr style="background:${P.grupoBg}; color:${P.grupoTx}; font-weight:700;"><td colspan="4" style="padding:4px 8px; color:${P.grupoTx}; ${b}">ALMACÉN SJL — ZONA A</td></tr>
        ${fila(1, 'HILADO SPUN 30/1', '41.30', '230.23', 0)}${fila(2, 'HILADO SPUN 20/1', '50.00', '367.27', 1)}${fila(3, 'POLYESTER 150D', '5,635.00', '35,003.74', 0)}
        <tr style="background:${P.subBg}; color:#111827; font-weight:700;">${td('')}${td('Subtotal zona')}${td('5,726.30', 'text-align:right;')}${td('35,601.24', 'text-align:right;')}</tr>
        <tr style="background:${P.totBg}; color:${P.totTx}; font-weight:800;">${td('')}${td('TOTALES')}${td('5,726.30', 'text-align:right;')}${td('35,601.24', 'text-align:right;')}</tr>
      </table>
    </div>`
  document.querySelectorAll('.cre-tema').forEach(l => l.classList.toggle('on', l.querySelector('input').checked))
}

window._creGuardar = async function () {
  const msg = document.getElementById('creMsg')
  const r = await guardarEstiloReporte(_leerForm())
  if (msg) msg.textContent = r.ok ? '✅ Formato guardado para esta empresa. Se aplica en todos los módulos.' : `⚠ Guardado solo en este equipo (${r.error || 'falta el SQL 194'}).`
}
window._creEjemplo = async function () {
  await guardarEstiloReporte(_leerForm())
  await excelDesdeModelo({
    archivo: 'Ejemplo_formato_reporte.xlsx',
    hojas: [{ nombre: 'Ejemplo', titulo: 'STOCK ZONA (A) — EJEMPLO', subtitulo: 'Así salen tus reportes en Excel',
      columnas: [{ h: 'Ítem', w: 7, fmt: 'int', align: 'center' }, { h: 'Artículo', w: 38, fmt: 'text' }, { h: 'Lote', w: 16, fmt: 'text' }, { h: 'Cantidad', w: 14, fmt: 'qty' }, { h: 'Valor S/', w: 16, fmt: 'soles' }],
      filas: [{ tipo: 'grupo', texto: 'ALMACÉN SJL — ZONA A' },
        { tipo: 'dato', v: [1, '[0100-010010] HILADO SPUN 30/1 BLACK', 'JWHY2510-T30', 41.3, 230.23] },
        { tipo: 'dato', v: [2, '[0700-070002] HILADO SPUN 20/1 RW AAAA', 'JWBS2605-T20', 50, 367.27] },
        { tipo: 'subtotal', v: ['', 'Subtotal ZONA A', '', 91.3, 597.5] },
        { tipo: 'total', v: ['', 'TOTALES', '', 91.3, 597.5] }] }]
  })
}

export async function montarConfigReportes() {
  const tab = document.getElementById('tab-configuracion')
  if (!tab || document.getElementById('cfgReporteEstilo')) return
  if (!document.getElementById('cre-css')) {
    const st = document.createElement('style'); st.id = 'cre-css'
    st.textContent = `.cre-temas{display:grid;grid-template-columns:1fr 1fr;gap:8px}
      .cre-tema{display:flex;flex-direction:column;gap:2px;padding:9px 11px;border:1px solid var(--border-color);border-radius:10px;cursor:pointer;text-transform:none;letter-spacing:normal}
      .cre-tema input{display:none}.cre-tema small{color:var(--text-secondary);font-size:.74rem;font-weight:400}
      .cre-tema.on{border-color:var(--color-primary);background:color-mix(in srgb,var(--color-primary) 16%,transparent);box-shadow:0 0 0 1px var(--color-primary) inset}
      .cre-chks{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:12px}.cre-chks label{display:flex;gap:6px;align-items:center;font-size:.84rem;text-transform:none;letter-spacing:normal;font-weight:500}
      .cre-chks input,.cre-tema input,#creColorEmp{width:auto!important}
      @media (max-width:900px){#cfgReporteEstilo>div:nth-child(2){grid-template-columns:1fr!important}}`
    document.head.appendChild(st)
  }
  const est = await getEstiloReporte()
  const cont = tab.querySelector('[id$="config-container"], #inv-subtabs-config') ? tab : tab
  cont.insertAdjacentHTML('afterbegin', _htmlTarjeta(est))
  const card = document.getElementById('cfgReporteEstilo')
  card.addEventListener('input', _pintarPrevia)
  card.addEventListener('change', _pintarPrevia)
  _pintarPrevia()
}

if (!window.__reporteEstilo) {
  window.__reporteEstilo = true
  const go = () => setTimeout(() => montarConfigReportes().catch(e => console.warn('Formato de reportes:', e)), 600)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go()
}
window.escribirLibroXLSX = escribirLibroXLSX
window.excelDesdeModelo = excelDesdeModelo
