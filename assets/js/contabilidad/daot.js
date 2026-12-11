// ============================================================================
// contabilidad/daot.js — Operaciones con terceros (DAOT, F.V. 3500)
// (C10, 2026-12-07)
// ----------------------------------------------------------------------------
// LO PRIMERO QUE HAY QUE SABER, Y POR QUÉ ESTE MÓDULO NO GENERA EL PDT:
//
// El artículo 6 del Reglamento del DAOT (RS 036-2016/SUNAT) dice que NO se
// declaran en el DAOT las operaciones que ya fueron informadas a SUNAT por
// registros electrónicos aceptados. Quien lleva su Registro de Ventas y su
// Registro de Compras electrónicos (PLE o SIRE) no detalla nada: presenta la
// "Constancia de no tener información a declarar" y listo.
//
// Por eso esto es un REPORTE DE ANÁLISIS, no un generador de PDT:
//   · dice con qué terceros se superó el límite de 2 UIT en el año,
//   · y con eso se decide si corresponde la Constancia o el detalle.
//
// Si algún año hiciera falta el detalle, el Excel que exporta tiene las
// columnas del 3500 y sirve de base.
//
// QUÉ NO ENTRA AL DAOT (RS 024-2002/SUNAT):
//   · exportaciones de bienes y servicios
//   · utilización en el país de servicios de no domiciliados
//   · importación de bienes
// Por eso se descartan los comprobantes 50, 52, 91, 97 y 98.
// ============================================================================
import { supabase, empresasActivasCtx, empresaTrabajoCtx } from '../supabase-client.js?v=25'
import { empresaById, empresasDisponibles } from '../empresa.js?v=25'
import { showToast } from '../helpers.js?v=25'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const n   = x => parseFloat(x) || 0
const r2  = x => Math.round((n(x) + Number.EPSILON) * 100) / 100
const nf  = x => n(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Valor de la UIT por año. Editable desde aquí cuando el MEF publique el nuevo.
export const UIT = { 2022: 4600, 2023: 4950, 2024: 5150, 2025: 5350, 2026: 5500 }
export const uitDe = anio => UIT[anio] || UIT[Math.max(...Object.keys(UIT).map(Number))]

/** Comprobantes que el DAOT deja fuera: importación y no domiciliados. */
const FUERA = new Set(['50', '52', '91', '97', '98'])
const esNota = t => ['07', '08'].includes(String(t || '').padStart(2, '0'))

let _ultimo = null

// ════════════════════════════════════════════════════════════════════════════
// Cálculo
// ════════════════════════════════════════════════════════════════════════════
async function _traer(vista, desde, hasta, empresas) {
  let q = supabase.from(vista).select('*').gte('fecha_emision', desde).lte('fecha_emision', hasta)
  if (empresas?.length) q = q.in('empresa_id', empresas)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return data || []
}

/**
 * Suma por tercero. Un mismo RUC puede ser cliente Y proveedor: el DAOT los
 * pide por separado (ingresos y adquisiciones), así que se acumulan aparte y
 * el límite de 2 UIT se evalúa sobre cada lado, no sobre la suma de ambos.
 */
export async function calcularDAOT({ anio, empresas = null, uit = null }) {
  const emps = empresas?.length ? empresas
    : (empresasActivasCtx()?.length ? empresasActivasCtx() : [empresaTrabajoCtx()].filter(Boolean))
  const desde = `${anio}-01-01`, hasta = `${anio}-12-31`
  const valorUit = uit || uitDe(anio)
  const limite = r2(valorUit * 2)

  const [ventas, compras] = await Promise.all([
    _traer('v_registro_ventas', desde, hasta, emps),
    _traer('v_registro_compras', desde, hasta, emps)
  ])

  const secciones = []
  for (const empId of emps) {
    const terceros = new Map()
    const acum = (lado, doc, nombre, importe, tipo, anulada) => {
      if (anulada) return
      const t = String(tipo || '').padStart(2, '0')
      if (FUERA.has(t)) return
      const ruc = String(doc || '').trim()
      if (!ruc) return
      const signo = esNota(t) ? -1 : 1
      if (!terceros.has(ruc)) terceros.set(ruc, { ruc, nombre: nombre || '', ventas: 0, compras: 0, nv: 0, nc: 0 })
      const x = terceros.get(ruc)
      x[lado] += signo * n(importe)
      x[lado === 'ventas' ? 'nv' : 'nc']++
      if (!x.nombre && nombre) x.nombre = nombre
    }

    for (const v of ventas.filter(x => x.empresa_id === empId)) {
      const anul = /anulad/i.test(String(v.estado || '')) || v.estado === '2'
      // El DAOT se declara SIN IGV: es el valor de la operación.
      acum('ventas', v.nro_doc_cliente, v.razon_social_cliente,
           n(v.base_imponible_gravada), v.tipo_comprobante, anul)
    }
    for (const c of compras.filter(x => x.empresa_id === empId)) {
      const anul = /anulad/i.test(String(c.estado || ''))
      acum('compras', c.ruc_proveedor, c.razon_social_proveedor,
           n(c.base_imponible_gravada) + n(c.base_no_gravada), c.tipo_comprobante, anul)
    }

    const filas = [...terceros.values()].map(t => ({
      ...t, ventas: r2(t.ventas), compras: r2(t.compras),
      superaVentas: r2(t.ventas) > limite,
      superaCompras: r2(t.compras) > limite
    }))
    filas.sort((a, b) => Math.max(b.ventas, b.compras) - Math.max(a.ventas, a.compras))

    const declarables = filas.filter(f => f.superaVentas || f.superaCompras)
    const e = empresaById(empId) || (empresasDisponibles() || []).find(x => x.id === empId)
    secciones.push({
      empresaId: empId, empresa: e?.nombre_comercial || `Empresa ${empId}`,
      filas, declarables,
      totVentas: r2(declarables.reduce((a, f) => a + (f.superaVentas ? f.ventas : 0), 0)),
      totCompras: r2(declarables.reduce((a, f) => a + (f.superaCompras ? f.compras : 0), 0))
    })
  }

  secciones.sort((a, b) => a.empresaId - b.empresaId)
  _ultimo = { anio, uit: valorUit, limite, secciones }
  return _ultimo
}

// ════════════════════════════════════════════════════════════════════════════
// Pantalla
// ════════════════════════════════════════════════════════════════════════════
function _seccion(sec, limite) {
  if (!sec.filas.length) return `
    <div class="lt-sec-cab"><strong>${esc(sec.empresa)}</strong></div>
    <p class="reporte-vacio">Sin operaciones en el período.</p>`

  const verdict = sec.declarables.length
    ? `<strong>${sec.declarables.length} tercero(s) superan el límite.</strong> Si los registros de ventas y compras
       se llevaron electrónicos (PLE o SIRE) y SUNAT los aceptó, igual corresponde solo la
       <strong>Constancia de no tener información a declarar</strong>.`
    : `<strong>Ningún tercero supera el límite.</strong> Corresponde presentar la
       <strong>Constancia de no tener información a declarar</strong>.`

  return `
    <div class="lt-sec-cab">
      <strong>${esc(sec.empresa)}</strong>
      <span class="lt-nom">${sec.filas.length} tercero(s) con operaciones · ${sec.declarables.length} sobre el límite</span>
    </div>
    <div class="lt-wrap"><table class="lt-t">
      <thead><tr>
        <th>RUC / Doc.</th><th>Tercero</th>
        <th class="lt-n">Ventas del año</th><th class="lt-n">Compras del año</th>
        <th class="lt-n">N° cpbtes.</th><th>¿Se declara?</th>
      </tr></thead>
      <tbody>${sec.filas.map(f => `
        <tr class="${(f.superaVentas || f.superaCompras) ? 'daot-si' : ''}">
          <td class="lt-doc">${esc(f.ruc)}</td>
          <td>${esc(f.nombre)}</td>
          <td class="lt-n ${f.superaVentas ? 'daot-sup' : ''}">${nf(f.ventas)}</td>
          <td class="lt-n ${f.superaCompras ? 'daot-sup' : ''}">${nf(f.compras)}</td>
          <td class="lt-n">${f.nv + f.nc}</td>
          <td>${f.superaVentas || f.superaCompras
              ? `<span class="daot-badge">Sí${f.superaVentas && f.superaCompras ? ' (ventas y compras)' : f.superaVentas ? ' (ventas)' : ' (compras)'}</span>`
              : '<span class="lt-nom">No</span>'}</td>
        </tr>`).join('')}</tbody>
      <tfoot><tr class="lt-total">
        <td colspan="2">TOTAL DECLARABLE ${esc(sec.empresa)}</td>
        <td class="lt-n">${nf(sec.totVentas)}</td>
        <td class="lt-n">${nf(sec.totCompras)}</td>
        <td colspan="2"></td>
      </tr></tfoot>
    </table></div>
    <p class="lt-nom" style="margin:6px 0 16px">${verdict}</p>`
}

const CSS_DAOT = `
.daot-si td{background:rgba(255,193,7,.06)}
.daot-sup{font-weight:700}
.daot-badge{display:inline-block; padding:1px 7px; border-radius:999px;
  background:rgba(232,163,61,.22); font-size:calc(10.5px * var(--font-scale-hint,1))}
.daot-aviso{padding:10px 12px; border-radius:6px; background:rgba(127,127,127,.08);
  border-left:3px solid var(--color-info,#4a6cf7); margin:0 0 12px;
  font-size:calc(12px * var(--font-scale,1)); line-height:1.5}
`

export async function renderDAOT(host) {
  if (!host) return
  if (!document.getElementById('daot-css')) {
    const st = document.createElement('style'); st.id = 'daot-css'; st.textContent = CSS_DAOT; document.head.appendChild(st)
  }
  const hoy = new Date()
  const anioDef = hoy.getMonth() < 3 ? hoy.getFullYear() - 1 : hoy.getFullYear()
  const anios = []
  for (let a = hoy.getFullYear(); a >= hoy.getFullYear() - 5; a--) anios.push(a)

  host.innerHTML = `
    <div class="daot-aviso">
      <strong>Antes de usar esto:</strong> quien lleva su Registro de Ventas y su Registro de Compras
      electrónicos (PLE o SIRE) y SUNAT se los aceptó, <strong>no detalla operaciones en el DAOT</strong>
      — presenta la Constancia de no tener información a declarar (art. 6 del Reglamento, RS 036-2016/SUNAT).
      Este reporte sirve para saber con quién se superó el límite y decidir con fundamento.
    </div>
    <div class="lt-filtros">
      <div><label>Ejercicio</label><br>
        <select id="daot-anio" data-filtro="datos">
          ${anios.map(a => `<option value="${a}" ${a === anioDef ? 'selected' : ''}>${a}</option>`).join('')}
        </select></div>
      <div><label>Valor de la UIT</label><br>
        <input type="number" id="daot-uit" step="50" style="max-width:110px" data-filtro="datos"></div>
      <div><label>Límite (2 UIT)</label><br>
        <input type="text" id="daot-lim" readonly style="max-width:120px; background:var(--bg-primary); color:var(--text-secondary)"></div>
      <div style="flex:1;min-width:160px"><label>Buscar tercero</label><br>
        <input type="text" id="daot-q" style="width:100%" placeholder="RUC o nombre" data-filtro="vista"></div>
      <label style="font-size:calc(12px * var(--font-scale,1))">
        <input type="checkbox" id="daot-solo" checked data-filtro="vista"> Solo los que superan el límite</label>
      <button class="btn btn-small" id="daot-excel">📊 Excel</button>
    </div>
    <div id="daot-salida"><p class="reporte-vacio">Calculando…</p></div>`

  const $ = id => host.querySelector('#' + id)
  const salida = $('daot-salida')
  let _crudo = null

  const sincUit = () => {
    const a = parseInt($('daot-anio').value)
    if (!$('daot-uit').dataset.tocado) $('daot-uit').value = uitDe(a)
    $('daot-lim').value = 'S/ ' + nf(n($('daot-uit').value) * 2)
  }
  $('daot-uit').addEventListener('input', () => { $('daot-uit').dataset.tocado = '1'; sincUit() })
  $('daot-anio').addEventListener('change', () => { delete $('daot-uit').dataset.tocado; sincUit() })
  sincUit()

  const pintar = () => {
    if (!_crudo) return
    const t = $('daot-q').value.trim().toLowerCase()
    const solo = $('daot-solo').checked
    const vista = _crudo.secciones.map(s => ({
      ...s,
      filas: s.filas.filter(f =>
        (!solo || f.superaVentas || f.superaCompras) &&
        (!t || `${f.ruc} ${f.nombre}`.toLowerCase().includes(t)))
    }))
    salida.innerHTML = vista.map(s => _seccion(s, _crudo.limite)).join('') ||
      '<p class="reporte-vacio">Sin datos.</p>'
  }

  const ver = async () => {
    salida.innerHTML = '<p class="reporte-vacio">Calculando…</p>'
    try {
      _crudo = await calcularDAOT({ anio: parseInt($('daot-anio').value), uit: n($('daot-uit').value) })
      pintar()
    } catch (e) {
      console.error('DAOT:', e)
      salida.innerHTML = `<p class="reporte-vacio">Error: ${esc(e.message)}</p>`
    }
  }

  const { filtrosVivos, cssFiltrosVivos } = await import('./filtros-vivos.js?v=25')
  cssFiltrosVivos()
  filtrosVivos(host.querySelector('.lt-filtros'), (motivo) => motivo === 'vista' ? pintar() : ver())
  $('daot-excel').addEventListener('click', exportarDAOTExcel)
  await ver()
}

export async function exportarDAOTExcel() {
  if (!_ultimo?.secciones?.length) { showToast('Primero genera el reporte', 'warning'); return }
  try {
    const { excelDesdeModelo } = await import('../shared/reporte-estilo.js?v=25')
    const columnas = [
      { h: 'RUC / Documento', w: 15 }, { h: 'Tercero', w: 44 },
      { h: 'Ventas del año', w: 16, fmt: 'money', align: 'right' },
      { h: 'Compras del año', w: 16, fmt: 'money', align: 'right' },
      { h: 'N° comprobantes', w: 15, align: 'right' },
      { h: '¿Se declara?', w: 22 }
    ]
    const hojas = _ultimo.secciones.map(sec => ({
      nombre: String(sec.empresa).slice(0, 28),
      titulo: 'OPERACIONES CON TERCEROS (DAOT)',
      subtitulo: `Ejercicio ${_ultimo.anio} — UIT S/ ${nf(_ultimo.uit)} · límite 2 UIT = S/ ${nf(_ultimo.limite)}`,
      empresaId: sec.empresaId, columnas,
      filas: [
        ...sec.filas.map(f => ({ tipo: 'dato', v: [
          f.ruc, f.nombre, f.ventas, f.compras, f.nv + f.nc,
          f.superaVentas && f.superaCompras ? 'Sí (ventas y compras)'
            : f.superaVentas ? 'Sí (ventas)' : f.superaCompras ? 'Sí (compras)' : 'No'] })),
        { tipo: 'total', v: ['TOTAL DECLARABLE', '', sec.totVentas, sec.totCompras, '', ''] }
      ]
    }))
    await excelDesdeModelo({ archivo: `DAOT_${_ultimo.anio}.xlsx`, hojas })
    showToast('Excel generado', 'success')
  } catch (e) {
    console.error('excel daot:', e)
    showToast('No se pudo generar el Excel: ' + e.message, 'danger')
  }
}
