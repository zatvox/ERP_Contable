// ============================================================================
// contabilidad/libros-tributarios.js — Registro de Ventas y de Compras
// (C8, 2026-12-04)
// ----------------------------------------------------------------------------
// Los dos libros que tu contadora usa TODOS los meses para declarar. Formato
// de los Formatos 14.1 (ventas) y 8.1 (compras) de SUNAT.
//
// No dependen del plan de cuentas ni del motor de asientos: leen directo los
// comprobantes registrados. Por eso sirven desde hoy, sin encender nada.
//
// · Una sección por empresa marcada en el switch (son reportes).
// · Totales por período y gran total, con el detalle de bases e IGV separado,
//   que es lo que se traslada a la casilla del formulario 621.
// · Las anuladas salen listadas con importes en cero y marcadas: SUNAT exige
//   que el correlativo no tenga huecos, aunque el documento no valga.
// · Columna Packing (solo Ventas): el PK que originó la factura. El Registro
//   de Compras no la lleva porque el packing es un documento del lado venta.
// · Export a Excel con una hoja por empresa.
// ============================================================================
import { supabase, empresasActivasCtx, empresaTrabajoCtx } from '../supabase-client.js?v=23'
import { empresaById, empresasDisponibles } from '../empresa.js?v=23'
import { showToast } from '../helpers.js?v=23'
import { filtrosVivos, cssFiltrosVivos } from './filtros-vivos.js?v=23'
import { cargarTiposComprobante, tipoComprobante } from '../shared/tipos-comprobante.js?v=23'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const n   = x => parseFloat(x) || 0
const r2  = x => Math.round((n(x) + Number.EPSILON) * 100) / 100
const nf  = x => n(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = f => { const s = String(f || ''); return s.length >= 10 ? `${s.slice(8,10)}/${s.slice(5,7)}/${s.slice(0,4)}` : s }

// Catálogo 10 de SUNAT (tipos de comprobante), los que usa el ERP.
export const TIPO_CP = {
  '01': 'Factura', '02': 'Recibo por honorarios', '03': 'Boleta de venta',
  '07': 'Nota de crédito', '08': 'Nota de débito', '09': 'Guía de remisión',
  '12': 'Ticket', '14': 'Recibo de servicios públicos', '18': 'Documento de IFI',
  '20': 'Comprobante de retención', '40': 'Comprobante de percepción',
  '50': 'DAM importación', '91': 'Comprobante no domiciliado', '97': 'Nota de crédito no domiciliado',
  '98': 'Nota de débito no domiciliado'
}
// El nombre sale del catálogo editable (SQL 208) y, si todavía no está
// cargado, del mapa de respaldo de arriba. Nunca deja la celda sin texto.
const nomCP = t => tipoComprobante(t)?.nombre || TIPO_CP[String(t || '').padStart(2, '0')] || `Tipo ${t || '—'}`
const esNota = t => ['07', '97'].includes(String(t || '').padStart(2, '0'))

let _ultimo = null

// ════════════════════════════════════════════════════════════════════════════
// Datos
// ════════════════════════════════════════════════════════════════════════════
let _crudo = null
export function invalidarCacheLibros() { _crudo = null }

async function _traer({ libro, desde, hasta, empresas, forzar = false }) {
  const clave = `${libro}|${desde}|${hasta}|${(empresas || []).join(',')}`
  if (!forzar && _crudo?.clave === clave) return _crudo.filas
  const vista = libro === 'ventas' ? 'v_registro_ventas' : 'v_registro_compras'
  let q = supabase.from(vista).select('*').gte('fecha_emision', desde).lte('fecha_emision', hasta)
  if (empresas?.length) q = q.in('empresa_id', empresas)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  const filas = data || []
  if (libro === 'ventas') await _adjuntarPacking(filas)
  _crudo = { clave, filas }
  return filas
}

/**
 * Cuelga en cada venta el N° de PK que la originó (`ventas.packing_id`).
 * Una venta apunta a un solo packing, así que no hay ambigüedad; un packing sí
 * puede tener varias facturas (facturación parcial) y cada una muestra el mismo
 * PK, que es justo lo que se quiere para agrupar.
 *
 * Va aparte y no dentro de la vista para que el libro no deje de funcionar si
 * alguien toca `v_registro_ventas`: si esta consulta falla, la columna sale en
 * "—" y el libro se pinta igual. Nunca puede tumbar la declaración.
 */
async function _adjuntarPacking(filas) {
  for (const f of filas) f._packing = ''
  const ids = filas.map(f => f.id).filter(Boolean)
  if (!ids.length) return filas
  try {
    const pkDeVenta = new Map()
    for (let i = 0; i < ids.length; i += 400) {
      const { data } = await supabase.from('ventas').select('id, packing_id').in('id', ids.slice(i, i + 400))
      for (const v of (data || [])) if (v.packing_id) pkDeVenta.set(v.id, v.packing_id)
    }
    const pkIds = [...new Set(pkDeVenta.values())]
    const nombrePk = new Map()
    for (let i = 0; i < pkIds.length; i += 400) {
      const { data } = await supabase.from('packing').select('id, numero, cot_numero').in('id', pkIds.slice(i, i + 400))
      for (const p of (data || [])) nombrePk.set(p.id, p.numero || p.cot_numero || '')
    }
    for (const f of filas) f._packing = nombrePk.get(pkDeVenta.get(f.id)) || ''
  } catch (e) {
    console.warn('libros tributarios: no se pudo leer el packing asociado', e)
  }
  return filas
}

/** Agrupa por empresa y calcula totales. Las notas de crédito restan. */
export async function calcularLibro({ libro, desde, hasta, texto = '', soloAnuladas = false, forzar = false }) {
  const empresas = empresasActivasCtx()?.length ? empresasActivasCtx() : [empresaTrabajoCtx()].filter(Boolean)
  const filas = await _traer({ libro, desde, hasta, empresas, forzar })
  const t = texto.trim().toLowerCase()

  const porEmpresa = new Map()
  for (const f of filas) {
    const anulada = /anulad/i.test(String(f.estado || '')) || f.estado === '2'
    if (soloAnuladas && !anulada) continue
    if (t) {
      const heno = [f.serie, f.numero, f.correlativo, f._packing,
                    f.razon_social_cliente, f.razon_social_proveedor,
                    f.nro_doc_cliente, f.ruc_proveedor].filter(Boolean).join(' ').toLowerCase()
      if (!heno.includes(t)) continue
    }
    if (!porEmpresa.has(f.empresa_id)) porEmpresa.set(f.empresa_id, [])
    porEmpresa.get(f.empresa_id).push({ ...f, _anulada: anulada })
  }

  const secciones = []
  for (const [empId, lista] of porEmpresa) {
    lista.sort((a, b) => String(a.fecha_emision).localeCompare(String(b.fecha_emision)) ||
                         String(a.serie || '').localeCompare(String(b.serie || '')) ||
                         String(a.correlativo || a.numero || '').localeCompare(String(b.correlativo || b.numero || '')))
    const tot = { gravada: 0, nogravada: 0, igv: 0, total: 0, docs: 0, anuladas: 0 }
    for (const f of lista) {
      // El signo lo pone el tipo de documento: una NC resta del total del mes.
      const s = esNota(f.tipo_comprobante) ? -1 : 1
      if (f._anulada) { tot.anuladas++; continue }
      tot.gravada   += s * n(f.base_imponible_gravada)
      tot.nogravada += s * n(f.base_no_gravada)
      tot.igv       += s * n(f.igv)
      tot.total     += s * n(f.total)
      tot.docs++
    }
    for (const k of ['gravada', 'nogravada', 'igv', 'total']) tot[k] = r2(tot[k])
    const e = empresaById(empId) || (empresasDisponibles() || []).find(x => x.id === empId)
    secciones.push({ empresaId: empId, empresa: e?.nombre_comercial || `Empresa ${empId}`, filas: lista, tot })
  }
  secciones.sort((a, b) => a.empresaId - b.empresaId)
  _ultimo = { libro, desde, hasta, secciones }
  return _ultimo
}

// ════════════════════════════════════════════════════════════════════════════
// Pintado
// ════════════════════════════════════════════════════════════════════════════
function _fila(f, libro) {
  const esC = libro === 'compras'
  const doc = esC ? f.ruc_proveedor : f.nro_doc_cliente
  const nom = esC ? f.razon_social_proveedor : f.razon_social_cliente
  const cero = f._anulada
  const v = x => cero ? '0.00' : nf(x)
  return `<tr class="${cero ? 'lt-anul' : ''} ${esNota(f.tipo_comprobante) ? 'lt-nc' : ''}">
    <td>${dmy(f.fecha_emision)}</td>
    ${esC ? `<td>${dmy(f.fecha_recepcion)}</td>` : ''}
    <td><span class="lt-tipo" title="${esc(nomCP(f.tipo_comprobante))}">${esc(String(f.tipo_comprobante || '').padStart(2,'0'))}</span></td>
    ${esC ? '' : `<td class="lt-pk">${f._packing ? esc(f._packing) : '<span class="lt-sinpk">—</span>'}</td>`}
    <td class="lt-doc">${esc(f.serie || '')}${f.serie ? '-' : ''}${esc(f.correlativo || f.numero || '')}</td>
    <td>${esc(doc || '')}</td>
    <td>${esc(nom || '')}${cero ? ' <span class="lt-badge">ANULADO</span>' : ''}</td>
    <td class="lt-n">${v(f.base_imponible_gravada)}</td>
    ${esC ? `<td class="lt-n">${v(f.base_no_gravada)}</td>` : ''}
    <td class="lt-n">${v(f.igv)}</td>
    <td class="lt-n lt-tot">${v(f.total)}</td>
    <td class="lt-mon">${esc(f.moneda || 'PEN')}${String(f.moneda) !== 'PEN' ? ` <span class="lt-tc">${n(f.tipo_cambio).toFixed(3)}</span>` : ''}</td>
  </tr>`
}

function _seccion(sec, libro, desde, hasta) {
  const esC = libro === 'compras'
  return `
    <div class="lt-sec-cab">
      <strong>${esc(sec.empresa)}</strong>
      <span class="lt-nom">${dmy(desde)} → ${dmy(hasta)} · ${sec.tot.docs} comprobante(s)${
        sec.tot.anuladas ? ` · ${sec.tot.anuladas} anulado(s)` : ''}</span>
    </div>
    <div class="lt-wrap"><table class="lt-t">
      <thead><tr>
        <th>Fecha</th>${esC ? '<th>F. recepción</th>' : ''}
        <th>Tipo</th>${esC ? '' : '<th>Packing</th>'}<th>Serie-Número</th>
        <th>${esC ? 'RUC' : 'N° doc.'}</th><th>${esC ? 'Proveedor' : 'Cliente'}</th>
        <th class="lt-n">B. gravada</th>${esC ? '<th class="lt-n">No gravada</th>' : ''}
        <th class="lt-n">IGV</th><th class="lt-n">Total</th><th>Moneda</th>
      </tr></thead>
      <tbody>${sec.filas.map(f => _fila(f, libro)).join('')}</tbody>
      <tfoot><tr class="lt-total">
        <td colspan="6">TOTAL ${esc(sec.empresa)}</td>
        <td class="lt-n">${nf(sec.tot.gravada)}</td>
        ${esC ? `<td class="lt-n">${nf(sec.tot.nogravada)}</td>` : ''}
        <td class="lt-n">${nf(sec.tot.igv)}</td>
        <td class="lt-n">${nf(sec.tot.total)}</td><td></td>
      </tr></tfoot>
    </table></div>
    <p class="lt-nom" style="margin:6px 0 16px">
      Estos totales son los que van al Formulario 621: base imponible
      <strong>${nf(sec.tot.gravada)}</strong> e IGV <strong>${nf(sec.tot.igv)}</strong>.
      Las notas de crédito ya están restadas; los anulados figuran en cero para no dejar huecos en el correlativo.</p>`
}

const _CSS = `
.lt-filtros{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:0 14px 12px}
.lt-filtros label{font-size:calc(11px * var(--font-scale-hint,1));color:var(--text-secondary,#888);display:block}
.lt-filtros input,.lt-filtros select{padding:5px;border-radius:6px;border:1px solid var(--border-color,#ccc);background:transparent;color:inherit}
.lt-tabs{display:flex;gap:8px;padding:0 14px 10px}
.lt-tab{padding:6px 16px;border-radius:999px;border:1px solid var(--border-color,#555);
  background:transparent;color:inherit;cursor:pointer;font-size:calc(13px * var(--font-scale,1))}
.lt-tab.on{background:var(--color-primary,#4a6cf7);border-color:transparent;color:#fff;font-weight:600}
.lt-sec-cab{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;
  padding:6px 10px;border-radius:8px;background:rgba(127,127,127,.08);margin:12px 0 4px;
  font-size:calc(13px * var(--font-scale,1))}
.lt-wrap{overflow-x:auto}
.lt-t{width:100%;border-collapse:collapse;font-size:calc(12.5px * var(--font-scale,1));min-width:900px}
.lt-t th{padding:6px 8px;text-align:left;font-size:calc(10.5px * var(--font-scale-hint,1));
  text-transform:uppercase;letter-spacing:.03em;color:var(--text-secondary,#888);
  border-bottom:1px solid var(--border-color,#444);white-space:nowrap}
.lt-t td{padding:4px 8px;border-bottom:1px solid rgba(127,127,127,.1)}
.lt-n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.lt-tot{font-weight:600}
.lt-doc{font-family:ui-monospace,monospace}
.lt-pk{font-family:ui-monospace,monospace;white-space:nowrap}
.lt-sinpk{color:var(--text-secondary,#888);opacity:.6}
.lt-tipo{display:inline-block;min-width:22px;text-align:center;padding:0 5px;border-radius:4px;
  background:rgba(127,127,127,.18);font-family:ui-monospace,monospace;font-size:calc(11px * var(--font-scale-hint,1))}
.lt-mon{font-size:calc(11.5px * var(--font-scale-hint,1));color:var(--text-secondary,#999)}
.lt-tc{opacity:.7}
.lt-nom{font-size:calc(11.5px * var(--font-scale-hint,1));color:var(--text-secondary,#888)}
.lt-anul td{opacity:.5;text-decoration:line-through}
.lt-anul .lt-badge{text-decoration:none;font-size:calc(10px * var(--font-scale-hint,1));
  padding:1px 6px;border-radius:999px;background:rgba(192,57,43,.25);color:#e8897e}
.lt-nc td{background:rgba(255,193,7,.05)}
.lt-total td{border-top:2px solid var(--border-color,#777);font-weight:700;padding-top:7px}
`

export async function renderLibrosTributarios(hostId = 'content-libros-trib') {
  const host = document.getElementById(hostId)
  if (!host) return
  if (!document.getElementById('lt-css')) {
    const st = document.createElement('style'); st.id = 'lt-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  const hoy = new Date().toISOString().slice(0, 10)
  const ini = hoy.slice(0, 8) + '01'
  let libro = 'ventas'

  host.innerHTML = `
    <div class="card-header"><h3 class="card-title">Libros tributarios</h3>
      <div style="display:flex;gap:8px">
        <button class="btn btn-small" id="lt-excel">📊 Excel</button>
        <button class="btn btn-small" id="lt-pdf">🖨 PDF</button>
      </div>
    </div>
    <p class="lt-nom" style="padding:0 14px 8px">
      Registro de Ventas (Formato 14.1) y Registro de Compras (Formato 8.1) de SUNAT.
      Salen de los comprobantes registrados, así que no dependen del plan de cuentas ni de los asientos.
    </p>
    <div class="lt-tabs">
      <button class="lt-tab on" data-libro="ventas">🧾 Registro de Ventas</button>
      <button class="lt-tab" data-libro="compras">📦 Registro de Compras</button>
      <button class="lt-tab" data-libro="daot">🧮 Operaciones con terceros (DAOT)</button>
    </div>
    <div class="lt-filtros">
      <div><label>Desde</label><br><input type="date" id="lt-desde" value="${ini}"></div>
      <div><label>Hasta</label><br><input type="date" id="lt-hasta" value="${hoy}"></div>
      <div style="flex:1;min-width:200px"><label>Buscar (serie, número, PK, RUC o nombre)</label><br>
        <input type="text" id="lt-q" style="width:100%" placeholder="Todos"></div>
      <label style="font-size:calc(12px * var(--font-scale,1))"><input type="checkbox" id="lt-anul"> Solo anulados</label>
    </div>
    <div id="lt-salida" style="padding:0 14px 14px"><p class="reporte-vacio">Calculando…</p></div>`

  const salida = host.querySelector('#lt-salida')

  const ver = async (motivo = 'datos') => {
    const desde = host.querySelector('#lt-desde').value
    const hasta = host.querySelector('#lt-hasta').value
    if (!desde || !hasta) return
    if (salida.children.length) salida.classList.add('fv-vista-cargando')
    try {
      const r = await calcularLibro({
        libro, desde, hasta,
        texto: host.querySelector('#lt-q').value,
        soloAnuladas: host.querySelector('#lt-anul').checked,
        forzar: motivo === 'recargar'
      })
      salida.innerHTML = r.secciones.length
        ? r.secciones.map(s => _seccion(s, libro, desde, hasta)).join('')
        : '<p class="reporte-vacio">No hay comprobantes en ese período.</p>'
    } catch (e) {
      console.error('libros tributarios:', e)
      salida.innerHTML = `<p class="reporte-vacio">Error: ${esc(e.message)}</p>`
    } finally { salida.classList.remove('fv-vista-cargando') }
  }

  const filtrosLibro = host.querySelector('.lt-filtros')
  const btnExcel = host.querySelector('#lt-excel')

  host.querySelectorAll('.lt-tab').forEach(b => b.addEventListener('click', async () => {
    host.querySelectorAll('.lt-tab').forEach(x => x.classList.toggle('on', x === b))
    libro = b.dataset.libro
    const esDaot = libro === 'daot'
    // El DAOT trae sus propios filtros (ejercicio y UIT, no un rango de fechas)
    // y su propio Excel, así que se ocultan los del libro en vez de dejar dos
    // juegos de controles que no se corresponden.
    filtrosLibro.style.display = esDaot ? 'none' : ''
    if (btnExcel) btnExcel.style.display = esDaot ? 'none' : ''
    if (esDaot) {
      salida.innerHTML = '<p class="reporte-vacio">Cargando…</p>'
      const { renderDAOT } = await import('./daot.js?v=23')
      await renderDAOT(salida)
    } else {
      invalidarCacheLibros()
      ver('datos')
    }
  }))

  cssFiltrosVivos()
  cargarTiposComprobante().catch(() => {})   // nombres del Catálogo 10
  filtrosVivos(host.querySelector('.lt-filtros'), ver)
  host.querySelector('#lt-pdf')?.addEventListener('click', () => window.print())
  host.querySelector('#lt-excel')?.addEventListener('click', exportarLibroExcel)
  await ver()
}

export async function exportarLibroExcel() {
  if (!_ultimo?.secciones?.length) { showToast('Primero genera el libro', 'warning'); return }
  const { libro, desde, hasta, secciones } = _ultimo
  const esC = libro === 'compras'
  try {
    const { excelDesdeModelo } = await import('../shared/reporte-estilo.js?v=23')
    const columnas = [
      { h: 'Fecha', w: 11 },
      ...(esC ? [{ h: 'F. recepción', w: 12 }] : []),
      { h: 'Tipo', w: 7 },
      ...(esC ? [] : [{ h: 'Packing', w: 14 }]),
      { h: 'Serie-Número', w: 18 },
      { h: esC ? 'RUC' : 'N° documento', w: 14 },
      { h: esC ? 'Proveedor' : 'Cliente', w: 38 },
      { h: 'Base gravada', w: 14, fmt: 'money', align: 'right' },
      ...(esC ? [{ h: 'No gravada', w: 13, fmt: 'money', align: 'right' }] : []),
      { h: 'IGV', w: 13, fmt: 'money', align: 'right' },
      { h: 'Total', w: 14, fmt: 'money', align: 'right' },
      { h: 'Moneda', w: 9 }, { h: 'T.C.', w: 8, fmt: 'tc', align: 'right' }
    ]
    const hojas = secciones.map(sec => {
      const filas = sec.filas.map(f => {
        const cero = f._anulada
        const v = x => cero ? 0 : n(x)
        return { tipo: 'dato', v: [
          dmy(f.fecha_emision), ...(esC ? [dmy(f.fecha_recepcion)] : []),
          String(f.tipo_comprobante || '').padStart(2, '0'),
          ...(esC ? [] : [f._packing || '—']),
          `${f.serie || ''}${f.serie ? '-' : ''}${f.correlativo || f.numero || ''}`,
          esC ? f.ruc_proveedor : f.nro_doc_cliente,
          (esC ? f.razon_social_proveedor : f.razon_social_cliente) + (cero ? ' (ANULADO)' : ''),
          v(f.base_imponible_gravada), ...(esC ? [v(f.base_no_gravada)] : []),
          v(f.igv), v(f.total), f.moneda || 'PEN', n(f.tipo_cambio)] }
      })
      filas.push({ tipo: 'total', v: ['TOTAL', ...(esC ? [''] : ['']), '', '', '', '',
        sec.tot.gravada, ...(esC ? [sec.tot.nogravada] : []), sec.tot.igv, sec.tot.total, '', ''] })
      return {
        nombre: String(sec.empresa).slice(0, 28),
        titulo: esC ? 'REGISTRO DE COMPRAS' : 'REGISTRO DE VENTAS',
        subtitulo: `Del ${dmy(desde)} al ${dmy(hasta)} — Formato ${esC ? '8.1' : '14.1'} SUNAT`,
        empresaId: sec.empresaId, columnas, filas
      }
    })
    await excelDesdeModelo({
      archivo: `REGISTRO_${esC ? 'COMPRAS' : 'VENTAS'}_${desde.slice(0,7).replace('-','')}.xlsx`, hojas })
    showToast('Excel generado', 'success')
  } catch (e) {
    console.error('excel libro:', e)
    showToast('No se pudo generar el Excel: ' + e.message, 'error')
  }
}
