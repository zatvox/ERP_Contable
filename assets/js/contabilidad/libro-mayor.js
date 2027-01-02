// ============================================================================
// contabilidad/libro-mayor.js — Libro Mayor formato contable (2026-12-03)
// ----------------------------------------------------------------------------
// Reemplaza al visor de "una cuenta a la vez". Ahora es el libro completo, con
// el mismo formato que el contador ya conoce (el export de Odoo que usa hoy):
//
//   Código · Nombre de la cuenta · Fecha · Comunicación · Contacto · Moneda · Debe · Haber · Balance
//   ├─ Balance inicial            (lo acumulado ANTES del período)
//   ├─ movimiento, movimiento…    (con saldo corrido)
//   └─ subtotal de la cuenta
//   TOTAL (debe = haber)
//
// · RESPETA EL SWITCH: una sección por empresa marcada (y una hoja por empresa
//   en el Excel). Es un reporte, así que aquí sí se pueden ver varias juntas.
// · Balance inicial = desde el inicio del ejercicio por defecto; con la casilla
//   "acumulado histórico" arranca desde el primer movimiento de la empresa.
// · Solo asientos confirmados (los reversados y sus reversiones se ocultan);
//   hay casilla para incluirlos cuando se está auditando.
// ============================================================================
import { supabase, empresasActivasCtx, empresaTrabajoCtx } from '../supabase-client.js?v=67'
import { empresaById, empresasDisponibles } from '../empresa.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { filtrosVivos, cssFiltrosVivos } from './filtros-vivos.js?v=67'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const n   = x => parseFloat(x) || 0
const r2  = x => Math.round((n(x) + Number.EPSILON) * 100) / 100
const nf  = x => n(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = f => { const s = String(f || ''); return s.length >= 10 ? `${s.slice(8,10)}/${s.slice(5,7)}/${s.slice(0,4)}` : s }
const MES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']
const nombreMes = p => `${MES[parseInt(p.slice(5,7),10)-1]} de ${p.slice(0,4)}`

let _ultimo = null   // último resultado calculado (lo usan los exports)

// ════════════════════════════════════════════════════════════════════════════
// Datos
// ════════════════════════════════════════════════════════════════════════════
// Caché del crudo: la consulta depende de la fecha FINAL, las empresas y si
// se incluyen reversados. Rango de cuentas, contacto y la fecha inicial se
// resuelven en memoria, así escribir en el filtro no golpea el servidor.
let _crudo = null

export function invalidarCacheMayor() { _crudo = null }

async function _traerMovimientos({ hasta, empresas, incluirReversados, forzar = false }) {
  const clave = `${hasta}|${(empresas || []).join(',')}|${incluirReversados ? 1 : 0}`
  if (!forzar && _crudo?.clave === clave) return _crudo.filas
  const filas = await _traerRemoto({ hasta, empresas, incluirReversados })
  _crudo = { clave, filas }
  return filas
}

async function _traerRemoto({ hasta, empresas, incluirReversados }) {
  // Se trae TODO hasta la fecha final: lo anterior al período arma el balance
  // inicial y lo del período arma el detalle. Una sola consulta, no dos.
  let q = supabase.from('v_libro_mayor')
    .select('empresa_id,fecha,numero_asiento,descripcion,glosa_linea,cuenta_codigo,cuenta_nombre,contacto,debe,haber,moneda,importe_original,status,referencia_doc,asiento_origen_id,subdiario')
    .lte('fecha', hasta)
    .order('cuenta_codigo').order('fecha').order('numero_asiento')
  if (empresas?.length) q = q.in('empresa_id', empresas)
  // Una reversión solo tiene sentido al lado de su original: o entran las dos,
  // o ninguna. El original queda fuera por su status ('reversado'), así que la
  // reversión tiene que quedar fuera también — si no, resta sin que nada la
  // compense y un documento regenerado da saldo CERO. Ver SQL 245.
  if (!incluirReversados) q = q.eq('status', 'confirmado').is('asiento_origen_id', null)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return data || []
}

/** Arma la estructura del libro: empresas → cuentas → (inicial, movimientos, subtotal). */
export async function calcularLibroMayor({ desde, hasta, ctaDesde = '', ctaHasta = '', contacto = '', incluirReversados = false, soloConMovimiento = true, forzar = false }) {
  const empresas = empresasActivasCtx()?.length ? empresasActivasCtx() : [empresaTrabajoCtx()].filter(Boolean)
  const filas = await _traerMovimientos({ hasta, empresas, incluirReversados, forzar })

  const dentroRango = c => (!ctaDesde || String(c) >= ctaDesde) && (!ctaHasta || String(c) <= ctaHasta + '￿')
  const porEmpresa = new Map()

  for (const f of filas) {
    if (!dentroRango(f.cuenta_codigo)) continue
    if (contacto && !String(f.contacto || '').toLowerCase().includes(contacto.toLowerCase())) continue

    const emp = f.empresa_id
    if (!porEmpresa.has(emp)) porEmpresa.set(emp, new Map())
    const cuentas = porEmpresa.get(emp)
    const k = f.cuenta_codigo
    if (!cuentas.has(k)) cuentas.set(k, {
      codigo: k, nombre: f.cuenta_nombre,
      iniDebe: 0, iniHaber: 0, movs: [], debe: 0, haber: 0
    })
    const c = cuentas.get(k)
    if (f.fecha < desde) { c.iniDebe += n(f.debe); c.iniHaber += n(f.haber) }
    else { c.movs.push(f); c.debe += n(f.debe); c.haber += n(f.haber) }
  }

  const resultado = []
  for (const [empId, cuentas] of porEmpresa) {
    const lista = [...cuentas.values()]
      .filter(c => !soloConMovimiento || c.movs.length || r2(c.iniDebe - c.iniHaber) !== 0)
      .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }))

    let td = 0, th = 0
    for (const c of lista) {
      let saldo = r2(c.iniDebe - c.iniHaber)
      c.saldoInicial = saldo
      for (const m of c.movs) { saldo = r2(saldo + n(m.debe) - n(m.haber)); m._saldo = saldo }
      c.saldoFinal   = saldo
      c.totalDebe    = r2(c.iniDebe + c.debe)
      c.totalHaber   = r2(c.iniHaber + c.haber)
      td += c.totalDebe; th += c.totalHaber
    }
    const e = empresaById(empId) || (empresasDisponibles() || []).find(x => x.id === empId)
    resultado.push({
      empresaId: empId,
      empresa: e?.nombre_comercial || e?.razon_social || `Empresa ${empId}`,
      cuentas: lista, totalDebe: r2(td), totalHaber: r2(th)
    })
  }
  resultado.sort((a, b) => a.empresaId - b.empresaId)
  _ultimo = { desde, hasta, secciones: resultado, incluirReversados }
  return _ultimo
}

// ════════════════════════════════════════════════════════════════════════════
// Pintado
// ════════════════════════════════════════════════════════════════════════════
function _htmlCuenta(c) {
  const filaMov = m => {
    const me = m.moneda === 'USD' && m.importe_original
      ? `<span class="lm-me">${nf(m.importe_original)}</span>` : ''
    return `<tr class="lm-mov">
      <td></td>
      <td class="lm-ref">${esc(m.numero_asiento || '')}</td>
      <td>${dmy(m.fecha)}</td>
      <td>${esc(m.glosa_linea || m.descripcion || '')}</td>
      <td>${esc(m.contacto || '')}</td>
      <td class="lm-num">${me}</td>
      <td class="lm-num">${n(m.debe)  ? nf(m.debe)  : ''}</td>
      <td class="lm-num">${n(m.haber) ? nf(m.haber) : ''}</td>
      <td class="lm-num">${nf(m._saldo)}</td>
    </tr>`
  }
  return `
    <tbody class="lm-cuenta" data-cta="${esc(c.codigo)}">
      <tr class="lm-cab">
        <td class="lm-cod"><button type="button" class="lm-toggle" aria-expanded="true">▾</button> <strong>${esc(c.codigo)}</strong></td>
        <td colspan="4"><strong>${esc(c.nombre)}</strong></td>
        <td></td>
        <td class="lm-num"><strong>${nf(c.totalDebe)}</strong></td>
        <td class="lm-num"><strong>${nf(c.totalHaber)}</strong></td>
        <td class="lm-num"><strong>${nf(c.saldoFinal)}</strong></td>
      </tr>
      <tr class="lm-ini"><td></td><td colspan="4"><em>Balance inicial</em></td><td></td>
        <td class="lm-num">${nf(c.iniDebe)}</td><td class="lm-num">${nf(c.iniHaber)}</td>
        <td class="lm-num">${nf(c.saldoInicial)}</td></tr>
      ${c.movs.map(filaMov).join('')}
    </tbody>`
}

function _htmlSeccion(sec, { desde, hasta }) {
  const cuadra = Math.abs(sec.totalDebe - sec.totalHaber) < 0.01
  return `
    <div class="lm-sec">
      <div class="lm-sec-cab">
        <div><strong>${esc(sec.empresa)}</strong>
          <span class="lm-nom"> · ${desde.slice(0,7) === hasta.slice(0,7) ? nombreMes(desde) : `${dmy(desde)} a ${dmy(hasta)}`}
          · ${sec.cuentas.length} cuentas</span></div>
        <div class="lm-nom">${cuadra ? '✓ cuadra' : '⚠ el libro no cuadra'}</div>
      </div>
      <table class="lm-tabla">
        <thead><tr>
          <th style="width:9%">Código</th><th style="width:11%">Asiento</th><th style="width:8%">Fecha</th>
          <th>Comunicación</th><th style="width:16%">Contacto</th>
          <th class="lm-num" style="width:8%">Moneda</th>
          <th class="lm-num" style="width:9%">Debe</th><th class="lm-num" style="width:9%">Haber</th>
          <th class="lm-num" style="width:10%">Balance</th>
        </tr></thead>
        ${sec.cuentas.map(_htmlCuenta).join('')}
        <tfoot><tr class="${cuadra ? 'lm-total' : 'lm-total lm-mal'}">
          <td colspan="6"><strong>TOTAL ${esc(sec.empresa)}</strong></td>
          <td class="lm-num"><strong>${nf(sec.totalDebe)}</strong></td>
          <td class="lm-num"><strong>${nf(sec.totalHaber)}</strong></td>
          <td class="lm-num"><strong>${nf(r2(sec.totalDebe - sec.totalHaber))}</strong></td>
        </tr></tfoot>
      </table>
    </div>`
}

const _CSS = `
.lm-filtros{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:0 14px 12px}
.lm-filtros label{font-size:calc(11px * var(--font-scale, 1));color:var(--text-secondary,#777);display:block}
.lm-filtros input{padding:5px;border-radius:6px;border:1px solid var(--border-color,#ccc);background:transparent;color:inherit}
.lm-sec{margin:14px 0}
.lm-sec-cab{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;
  padding:6px 10px;border-radius:8px;background:rgba(127,127,127,.08);margin-bottom:4px;font-size:calc(13px * var(--font-scale, 1))}
.lm-tabla{width:100%;border-collapse:collapse;font-size:calc(12.5px * var(--font-scale, 1))}
.lm-tabla th{padding:6px 8px;text-align:left;font-size:calc(11px * var(--font-scale, 1));text-transform:uppercase;
  letter-spacing:.03em;color:var(--text-secondary,#777);border-bottom:1px solid var(--border-color,#ddd)}
.lm-tabla td{padding:4px 8px;border-bottom:1px solid rgba(127,127,127,.12)}
.lm-num{text-align:right;font-variant-numeric:tabular-nums}
.lm-cab td{background:rgba(127,127,127,.07);border-top:1px solid var(--border-color,#ccc)}
.lm-ini td{font-style:italic;color:var(--text-secondary,#888)}
.lm-ref{color:var(--text-secondary,#888);font-size:calc(11.5px * var(--font-scale, 1))}
.lm-me{font-size:calc(11.5px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#888)}
.lm-nom{font-size:calc(11.5px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#888)}
.lm-toggle{background:none;border:0;color:inherit;cursor:pointer;font-size:calc(11px * var(--font-scale, 1));padding:0 2px}
.lm-cuenta.cerrada .lm-mov,.lm-cuenta.cerrada .lm-ini{display:none}
.lm-total td{border-top:2px solid var(--border-color,#999);padding-top:7px}
.lm-mal td{color:#c0392b}
@media print{.lm-filtros,.lm-acciones{display:none}.lm-cuenta.cerrada .lm-mov{display:table-row}}
`

export async function renderLibroMayorContable(hostId = 'content-mayor') {
  const host = document.getElementById(hostId)
  if (!host) return
  if (!document.getElementById('lm-css')) {
    const st = document.createElement('style'); st.id = 'lm-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  const hoy = new Date().toISOString().slice(0, 10)
  const ini = hoy.slice(0, 8) + '01'

  host.innerHTML = `
    <div class="card-header"><h3 class="card-title">Libro Mayor</h3>
      <div class="lm-acciones" style="display:flex;gap:8px">
        <button class="btn btn-small" id="lm-expandir">Colapsar todo</button>
        <button class="btn btn-small" id="lm-excel">📊 Excel</button>
        <button class="btn btn-small" id="lm-pdf">🖨 PDF</button>
      </div>
    </div>
    <p class="lm-nom" style="padding:0 14px">
      Un renglón por movimiento, con su balance inicial y el saldo corrido, igual que el formato que usa tu contadora.
      Muestra una sección por cada empresa marcada en el switch.
    </p>
    <div class="lm-filtros">
      <div><label>Desde</label><input type="date" id="lm-desde" value="${ini}"></div>
      <div><label>Hasta</label><input type="date" id="lm-hasta" value="${hoy}"></div>
      <div><label>Cuenta desde</label><input type="text" id="lm-cta1" placeholder="10" size="8"></div>
      <div><label>Cuenta hasta</label><input type="text" id="lm-cta2" placeholder="99" size="8"></div>
      <div><label>Contacto contiene</label><input type="text" id="lm-contacto" placeholder="(todos)"></div>
      <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="lm-todas"> Mostrar cuentas sin movimiento</label>
      <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="lm-rev" data-filtro="datos"> Incluir reversados (auditoría)</label>
    </div>
    <div id="lm-salida" style="padding:0 14px 14px"><p class="reporte-vacio">Elige el período y pulsa «Ver libro».</p></div>`

  const salida = host.querySelector('#lm-salida')
  const cerradas = new Set()   // cuentas que el usuario plegó: se respetan entre filtros

  const ver = async (motivo = 'datos') => {
    const desde = host.querySelector('#lm-desde').value
    const hasta = host.querySelector('#lm-hasta').value
    if (!desde || !hasta) return
    if (salida.children.length) salida.classList.add('fv-vista-cargando')
    else salida.innerHTML = '<p class="reporte-vacio">Calculando el libro…</p>'
    try {
      const r = await calcularLibroMayor({
        desde, hasta, forzar: motivo === 'recargar',
        ctaDesde: host.querySelector('#lm-cta1').value.trim(),
        ctaHasta: host.querySelector('#lm-cta2').value.trim(),
        contacto: host.querySelector('#lm-contacto').value.trim(),
        incluirReversados: host.querySelector('#lm-rev').checked,
        soloConMovimiento: !host.querySelector('#lm-todas').checked
      })
      salida.innerHTML = r.secciones.length
        ? r.secciones.map(s => _htmlSeccion(s, { desde, hasta })).join('')
        : '<p class="reporte-vacio">No hay movimientos en ese período.</p>'

      // Se restaura lo que el usuario tenía plegado antes de filtrar.
      salida.querySelectorAll('.lm-cuenta').forEach(tb => {
        if (cerradas.has(tb.dataset.cta)) {
          tb.classList.add('cerrada')
          const b = tb.querySelector('.lm-toggle')
          if (b) { b.textContent = '▸'; b.setAttribute('aria-expanded', 'false') }
        }
      })

      salida.querySelectorAll('.lm-toggle').forEach(b => b.addEventListener('click', () => {
        const tb = b.closest('.lm-cuenta')
        tb.classList.toggle('cerrada')
        const cerrada = tb.classList.contains('cerrada')
        if (cerrada) cerradas.add(tb.dataset.cta); else cerradas.delete(tb.dataset.cta)
        b.textContent = cerrada ? '▸' : '▾'
        b.setAttribute('aria-expanded', String(!cerrada))
      }))
    } catch (e) {
      console.error('libro mayor:', e)
      salida.innerHTML = `<p class="reporte-vacio">Error: ${esc(e.message)}</p>`
    } finally {
      salida.classList.remove('fv-vista-cargando')
    }
  }

  cssFiltrosVivos()
  filtrosVivos(host.querySelector('.lm-filtros'), ver)
  await ver()
  host.querySelector('#lm-expandir')?.addEventListener('click', (e) => {
    const cerrar = e.currentTarget.textContent.includes('Colapsar')
    cerradas.clear()
    salida.querySelectorAll('.lm-cuenta').forEach(tb => {
      tb.classList.toggle('cerrada', cerrar)
      if (cerrar) cerradas.add(tb.dataset.cta)
      const b = tb.querySelector('.lm-toggle'); if (b) b.textContent = cerrar ? '▸' : '▾'
    })
    e.currentTarget.textContent = cerrar ? 'Expandir todo' : 'Colapsar todo'
  })
  host.querySelector('#lm-excel')?.addEventListener('click', exportarLibroMayorExcel)
  host.querySelector('#lm-pdf')?.addEventListener('click', () => window.print())
}

// ════════════════════════════════════════════════════════════════════════════
// Excel — una hoja por empresa, con el estilo de reportes del ERP
// ════════════════════════════════════════════════════════════════════════════
export async function exportarLibroMayorExcel() {
  if (!_ultimo?.secciones?.length) { showToast('Primero genera el libro', 'warning'); return }
  const { desde, hasta, secciones } = _ultimo
  try {
    const { excelDesdeModelo } = await import('../shared/reporte-estilo.js?v=67')
    const columnas = [
      { h: 'Código', w: 12 }, { h: 'Nombre de la cuenta', w: 34 }, { h: 'Asiento', w: 14 },
      { h: 'Fecha', w: 11 }, { h: 'Comunicación', w: 42 }, { h: 'Contacto', w: 28 },
      { h: 'Moneda', w: 12, fmt: 'money', align: 'right' },
      { h: 'Debe', w: 14, fmt: 'money', align: 'right' },
      { h: 'Haber', w: 14, fmt: 'money', align: 'right' },
      { h: 'Balance', w: 14, fmt: 'money', align: 'right' }
    ]
    const hojas = secciones.map(sec => {
      const filas = []
      for (const c of sec.cuentas) {
        filas.push({ tipo: 'grupo', v: [c.codigo, c.nombre, '', '', '', '', '', c.totalDebe, c.totalHaber, c.saldoFinal] })
        filas.push({ tipo: 'dato',  v: ['', 'Balance inicial', '', '', '', '', '', c.iniDebe, c.iniHaber, c.saldoInicial] })
        for (const m of c.movs) filas.push({ tipo: 'dato', v: [
          '', '', m.numero_asiento || '', dmy(m.fecha), m.glosa_linea || m.descripcion || '', m.contacto || '',
          m.moneda === 'USD' ? n(m.importe_original) : '', n(m.debe), n(m.haber), n(m._saldo)] })
      }
      filas.push({ tipo: 'total', v: ['', 'TOTAL', '', '', '', '', '', sec.totalDebe, sec.totalHaber, r2(sec.totalDebe - sec.totalHaber)] })
      return {
        nombre: String(sec.empresa).slice(0, 28),
        titulo: 'LIBRO MAYOR',
        subtitulo: desde.slice(0, 7) === hasta.slice(0, 7) ? nombreMes(desde) : `Del ${dmy(desde)} al ${dmy(hasta)}`,
        empresaId: sec.empresaId, columnas, filas
      }
    })
    await excelDesdeModelo({ archivo: `LIBRO_MAYOR_${desde.slice(0,7).replace('-','')}.xlsx`, hojas })
    showToast('Excel generado', 'success')
  } catch (e) {
    console.error('excel libro mayor:', e)
    showToast('No se pudo generar el Excel: ' + e.message, 'error')
  }
}
