// ============================================================================
// contabilidad/plan-cuentas-arbol.js — Plan de Cuentas estructurado (2026-12-04)
// ----------------------------------------------------------------------------
// La tabla plana de 243 cuentas no sirve para analizar. Esta vista agrupa según
// la clasificación del PCGE y suma a cada nivel:
//
//   ELEMENTO 1 · Efectivo y equivalentes de efectivo        ← subtotal
//     └ 10 Efectivo y equivalentes al efectivo              ← subtotal
//         └ 101 Caja                                        ← subtotal
//             └ 10111 Caja General PEN      debe/haber/saldo
//
// Filtros: intervalo de fechas (los saldos se calculan en ese rango), elemento,
// y "solo con movimiento". Los importes son los que el contador y el gerente
// miran: saldo inicial, movimiento del período, saldo final — y el peso de cada
// cuenta dentro de su grupo, que es lo que revela dónde está el dinero.
// ============================================================================
import { supabase, empresasActivasCtx, empresaTrabajoCtx } from '../supabase-client.js?v=67'
import { empresaById, empresasDisponibles } from '../empresa.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { filtrosVivos, cssFiltrosVivos } from './filtros-vivos.js?v=67'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const n   = x => parseFloat(x) || 0
const r2  = x => Math.round((n(x) + Number.EPSILON) * 100) / 100
const nf  = x => n(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Clasificación oficial del PCGE (Elemento 1 al 9)
export const ELEMENTOS = {
  '1': 'Activo disponible y exigible',
  '2': 'Activo realizable',
  '3': 'Activo inmovilizado',
  '4': 'Pasivo',
  '5': 'Patrimonio',
  '6': 'Gastos por naturaleza',
  '7': 'Ingresos',
  '8': 'Saldos intermediarios de gestión',
  '9': 'Contabilidad analítica de explotación'
}
// Nombre de cada cuenta de 2 dígitos (el "grupo" del PCGE)
const GRUPOS = {
  '10':'Efectivo y equivalentes de efectivo','11':'Inversiones financieras','12':'Cuentas por cobrar comerciales – Terceros',
  '13':'Cuentas por cobrar comerciales – Relacionadas','14':'Ctas. por cobrar al personal, accionistas y directores',
  '15':'Activos del contrato con clientes','16':'Cuentas por cobrar diversas – Terceros','17':'Ctas. por cobrar diversas – Relacionadas',
  '18':'Servicios y otros contratados por anticipado','19':'Deterioro por pérdida crediticia',
  '20':'Mercaderías','21':'Productos terminados','22':'Subproductos, desechos y desperdicios','23':'Productos en proceso',
  '24':'Materias primas','25':'Materiales auxiliares, suministros y repuestos','26':'Envases y embalajes',
  '27':'Activos no corrientes mantenidos para la venta','28':'Inventarios por recibir','29':'Desvalorización de inventarios',
  '30':'Inversiones en subsidiarias y asociadas','31':'Propiedades de inversión','32':'Activos por derecho de uso',
  '33':'Propiedades, planta y equipo','34':'Activos intangibles','35':'Activos biológicos','36':'Deterioro de activo inmovilizado',
  '37':'Activo por impuesto a las ganancias diferido','38':'Otros activos','39':'Depreciación y amortización acumuladas',
  '40':'Tributos y aportes al sistema de pensiones por pagar','41':'Remuneraciones y participaciones por pagar',
  '42':'Cuentas por pagar comerciales – Terceros','43':'Cuentas por pagar comerciales – Relacionadas',
  '44':'Ctas. por pagar a accionistas y directores','45':'Obligaciones financieras','46':'Cuentas por pagar diversas – Terceros',
  '47':'Cuentas por pagar diversas – Relacionadas','48':'Provisiones','49':'Pasivo diferido',
  '50':'Capital','51':'Acciones de inversión','52':'Capital adicional','56':'Resultados no realizados',
  '57':'Excedente de revaluación','58':'Reservas','59':'Resultados acumulados',
  '60':'Compras','61':'Variación de inventarios','62':'Gastos de personal y directores','63':'Gastos de servicios prestados por terceros',
  '64':'Gastos por tributos','65':'Otros gastos de gestión','66':'Pérdida por medición de activos al valor razonable',
  '67':'Gastos financieros','68':'Valuación y deterioro de activos y provisiones','69':'Costo de ventas',
  '70':'Ventas','71':'Variación de la producción almacenada','72':'Producción de activo inmovilizado',
  '73':'Descuentos, rebajas y bonificaciones obtenidos','74':'Descuentos, rebajas y bonificaciones concedidos',
  '75':'Otros ingresos de gestión','76':'Ganancia por medición de activos al valor razonable','77':'Ingresos financieros',
  '78':'Cargas cubiertas por provisiones','79':'Cargas imputables a cuentas de costos y gastos',
  '80':'Margen comercial','81':'Producción del ejercicio','82':'Valor agregado','83':'Excedente bruto de explotación',
  '84':'Resultado de operación','85':'Resultado antes de impuestos y financiamiento','88':'Impuesto a las ganancias',
  '89':'Determinación del resultado del ejercicio',
  '91':'Gastos de operación','92':'Gastos de inversión','93':'Gastos de financiamiento','94':'Gastos administrativos',
  '95':'Gastos de ventas','97':'Gastos financieros'
}

let _ultimo = null

// ════════════════════════════════════════════════════════════════════════════
// Datos
// ════════════════════════════════════════════════════════════════════════════
// Caché del crudo: la consulta solo depende de la fecha FINAL y de las
// empresas. Cambiar chips, casillas o la fecha inicial NO vuelve al servidor:
// el balance inicial se recalcula en memoria partiendo de los mismos
// movimientos. Es lo que permite que los filtros se sientan instantáneos.
let _crudo = null   // { clave, cuentas, movs }

async function _cargar({ desde, hasta, empresas, forzar = false }) {
  const clave = `${hasta}|${(empresas || []).join(',')}`
  if (!forzar && _crudo?.clave === clave) return _crudo
  const r = await _cargarRemoto({ hasta, empresas })
  _crudo = { clave, ...r }
  return _crudo
}

export function invalidarCachePlan() { _crudo = null }

async function _cargarRemoto({ hasta, empresas }) {
  let qc = supabase.from('plan_cuentas')
    .select('id,codigo,nombre,tipo,grupo_reporte,naturaleza_saldo,activo,empresa_id')
  if (empresas?.length) qc = qc.in('empresa_id', empresas)
  const { data: cuentas, error: e1 } = await qc
  if (e1) throw new Error(e1.message)

  let qm = supabase.from('v_libro_mayor')
    .select('empresa_id,cuenta_codigo,fecha,debe,haber,status')
    .lte('fecha', hasta).eq('status', 'confirmado')
  if (empresas?.length) qm = qm.in('empresa_id', empresas)
  const { data: movs, error: e2 } = await qm
  if (e2) throw new Error(e2.message)

  return { cuentas: cuentas || [], movs: movs || [] }
}

/**
 * Árbol Elemento → Grupo (2 dígitos) → cuenta, con el formato contable clásico:
 *   Balance inicial (debe/haber) · Movimiento del período (debe/haber) · Balance final (debe/haber)
 * El balance final se presenta del lado del signo: si la cuenta queda deudora va
 * en Debe; si queda acreedora, en Haber. Los grupos suman las columnas de sus hijos.
 */
export async function calcularPlanArbol({ desde, hasta, elementos = [], soloConMovimiento = false, soloActivas = true, forzar = false }) {
  const empresas = empresasActivasCtx()?.length ? empresasActivasCtx() : [empresaTrabajoCtx()].filter(Boolean)
  const { cuentas, movs } = await _cargar({ desde, hasta, empresas, forzar })

  const acc = new Map()
  const key = (e, c) => `${e}|${c}`
  for (const m of movs) {
    const k = key(m.empresa_id, m.cuenta_codigo)
    if (!acc.has(k)) acc.set(k, { iniD: 0, iniH: 0, debe: 0, haber: 0, movs: 0 })
    const a = acc.get(k)
    if (m.fecha < desde) { a.iniD += n(m.debe); a.iniH += n(m.haber) }
    else { a.debe += n(m.debe); a.haber += n(m.haber); a.movs++ }
  }

  const vacio = () => ({ iniD: 0, iniH: 0, debe: 0, haber: 0, finD: 0, finH: 0, movs: 0 })
  const sumar = (a, b) => { a.iniD += b.iniD; a.iniH += b.iniH; a.debe += b.debe; a.haber += b.haber; a.finD += b.finD; a.finH += b.finH; a.movs += b.movs }

  const secciones = []
  for (const empId of (empresas.length ? empresas : [null])) {
    const propias = cuentas.filter(c => c.empresa_id === empId && (!soloActivas || c.activo !== false))
    const elems = new Map()

    for (const c of propias) {
      const cod = String(c.codigo)
      const el = cod.slice(0, 1), gr = cod.slice(0, 2)
      if (elementos.length && !elementos.includes(el)) continue
      const a = acc.get(key(empId, cod)) || { iniD: 0, iniH: 0, debe: 0, haber: 0, movs: 0 }
      if (soloConMovimiento && a.movs === 0 && r2(a.iniD - a.iniH) === 0) continue

      const neto = r2(a.iniD + a.debe - a.iniH - a.haber)
      const fila = { ...c, ...a,
        finD: neto > 0 ? neto : 0,
        finH: neto < 0 ? -neto : 0,
        saldoFinal: neto }

      if (!elems.has(el)) elems.set(el, { path: el, nivel: 1, etiqueta: `${el} ${ELEMENTOS[el] || ''}`, hijos: new Map(), cuentas: [], ...vacio() })
      const E = elems.get(el)
      if (!E.hijos.has(gr)) E.hijos.set(gr, { path: gr, nivel: 2, etiqueta: `${gr} ${(GRUPOS[gr] || '').toUpperCase()}`, hijos: new Map(), cuentas: [], ...vacio() })
      const G = E.hijos.get(gr)
      G.cuentas.push(fila)
      sumar(G, fila); sumar(E, fila)
    }

    const raices = [...elems.values()].sort((a, b) => a.path.localeCompare(b.path))
    for (const E of raices) {
      E.hijos = new Map([...E.hijos.entries()].sort((a, b) => a[0].localeCompare(b[0])))
      for (const G of E.hijos.values())
        G.cuentas.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }))
    }
    if (!raices.length) continue

    const e = empresaById(empId) || (empresasDisponibles() || []).find(x => x.id === empId)
    const total = vacio()
    raices.forEach(x => sumar(total, x))
    secciones.push({
      empresaId: empId,
      empresa: e?.nombre_comercial || e?.razon_social || `Empresa ${empId}`,
      raices, total
    })
  }

  _ultimo = { desde, hasta, secciones }
  return _ultimo
}

// ════════════════════════════════════════════════════════════════════════════
// Pintado
// ════════════════════════════════════════════════════════════════════════════
const _c = v => n(v) ? nf(v) : '0.00'

function _cols(x) {
  return `<td class="pc-num">${_c(x.iniD)}</td><td class="pc-num pc-sep">${_c(x.iniH)}</td>
          <td class="pc-num">${_c(x.debe)}</td><td class="pc-num pc-sep">${_c(x.haber)}</td>
          <td class="pc-num pc-saldo">${_c(x.finD)}</td><td class="pc-num pc-saldo">${_c(x.finH)}</td>`
}

// ⚠ NADA DE <tbody> ANIDADOS: el HTML no los permite y el navegador los aplana,
// con lo que el árbol pierde la jerarquía y colapsar un elemento solo escondía
// su primer grupo. Se usa UNA sola tabla de filas planas; cada fila declara su
// cadena de ancestros y la visibilidad se recalcula a partir del conjunto de
// nodos colapsados. Así el colapso funciona a cualquier profundidad.
function _filaCuenta(c, ancestros) {
  return `<tr class="pc-cta" data-anc="${esc(ancestros.join('>'))}">
    <td class="pc-ind-3"><span class="pc-cod">${esc(c.codigo)}</span> ${esc(c.nombre)}
      ${c.movs ? `<span class="pc-movs" title="movimientos del período">${c.movs}</span>` : ''}</td>
    ${_cols(c)}</tr>`
}

function _filaNodo(nodo, ancestros) {
  return `<tr class="pc-n pc-n${nodo.nivel}" data-path="${esc(nodo.path)}" data-anc="${esc(ancestros.join('>'))}">
    <td class="pc-ind-${nodo.nivel}">
      <button type="button" class="pc-tg" data-path="${esc(nodo.path)}" aria-expanded="true">▾</button>
      <strong>${esc(nodo.etiqueta)}</strong></td>
    ${_cols(nodo)}</tr>`
}

/** Devuelve las filas en orden, cada una con su cadena de ancestros. */
function _filas(nodo, ancestros = []) {
  let html = _filaNodo(nodo, ancestros)
  const dentro = [...ancestros, nodo.path]
  for (const h of nodo.hijos.values()) html += _filas(h, dentro)
  for (const c of nodo.cuentas)        html += _filaCuenta(c, dentro)
  return html
}

/**
 * Recalcula qué filas se ven. Una fila es visible si NINGUNO de sus ancestros
 * está colapsado — por eso abrir un elemento no reabre los grupos que el
 * usuario había cerrado dentro de él.
 */
function _aplicarVisibilidad(cont, colapsados) {
  cont.querySelectorAll('tr[data-anc]').forEach(tr => {
    const anc = tr.dataset.anc ? tr.dataset.anc.split('>') : []
    tr.hidden = anc.some(a => colapsados.has(a))
  })
  cont.querySelectorAll('.pc-tg').forEach(b => {
    const cerrado = colapsados.has(b.dataset.path)
    b.textContent = cerrado ? '▸' : '▾'
    b.setAttribute('aria-expanded', String(!cerrado))
  })
}

const _CSS = `
.pc-filtros{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:0 14px 12px}
.pc-filtros label{font-size:calc(11px * var(--font-scale, 1));color:var(--text-secondary,#777);display:block}
.pc-filtros input,.pc-filtros select{padding:5px;border-radius:6px;border:1px solid var(--border-color,#ccc);background:transparent;color:inherit}
.pc-elems{display:flex;gap:6px;flex-wrap:wrap}
.pc-elems button{padding:3px 9px;border-radius:999px;border:1px solid var(--border-color,#ccc);
  background:transparent;color:inherit;cursor:pointer;font-size:calc(12px * var(--font-scale, 1))}
.pc-elems button.on{background:var(--color-primary,#4a6cf7);border-color:transparent;color:#fff}
.pc-wrap{overflow-x:auto}
.pc-tabla{width:100%;border-collapse:collapse;font-size:calc(12.5px * var(--font-scale, 1));min-width:980px}
.pc-tabla th{padding:5px 8px;font-size:calc(11px * var(--font-scale, 1));text-transform:uppercase;letter-spacing:.03em;
  color:var(--text-secondary,#777);border-bottom:1px solid var(--border-color,#ddd);text-align:right;white-space:nowrap}
.pc-tabla th.pc-th-cta{text-align:left}
.pc-tabla th.pc-bloque{text-align:center;border-bottom:1px solid var(--border-color,#999);
  font-weight:600;color:var(--text-primary,#ddd);letter-spacing:.06em}
.pc-tabla td{padding:3px 8px;border-bottom:1px solid rgba(127,127,127,.1)}
.pc-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.pc-sep{border-right:1px solid rgba(127,127,127,.25)}
.pc-saldo{font-weight:600}
.pc-n1 td{background:rgba(127,127,127,.15);font-size:calc(13px * var(--font-scale, 1))}
.pc-n2 td{background:rgba(127,127,127,.07)}
.pc-cta td{color:var(--text-secondary,#bbb)}
.pc-cod{font-family:ui-monospace,monospace;opacity:.85;margin-right:6px}
.pc-movs{display:inline-block;margin-left:8px;padding:0 6px;border-radius:999px;font-size:calc(10.5px * var(--font-scale, 1));
  background:rgba(127,127,127,.2)}
.pc-ind-1{padding-left:6px}.pc-ind-2{padding-left:26px}.pc-ind-3{padding-left:52px}
.pc-tg{background:none;border:0;color:inherit;cursor:pointer;font-size:calc(11px * var(--font-scale, 1));padding:0 4px}
.pc-sec-cab{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;
  padding:6px 10px;border-radius:8px;background:rgba(127,127,127,.08);margin:14px 0 4px;font-size:calc(13px * var(--font-scale, 1))}
.pc-total td{border-top:2px solid var(--border-color,#999);font-weight:700}
@media print{.pc-filtros,.pc-acciones{display:none}tr[hidden]{display:table-row}}
`

export async function renderPlanCuentasArbol(hostId = 'content-cuentas') {
  const host = document.getElementById(hostId)
  if (!host) return
  if (!document.getElementById('pc-css')) {
    const st = document.createElement('style'); st.id = 'pc-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  const hoy = new Date().toISOString().slice(0, 10)
  const ini = hoy.slice(0, 4) + '-01-01'
  const sel = new Set()

  host.innerHTML = `
    <div class="card-header"><h3 class="card-title">Plan de Cuentas</h3>
      <div class="pc-acciones" style="display:flex;gap:8px">
        <button class="btn btn-small" id="pc-modo" title="Editar el plan: corregir códigos, padres y cuentas de destino. Mientras tenga observaciones no se puede aplicar.">✎ Editar plan</button>
        <button class="btn btn-small" id="pc-importar" title="Cargar el plan definitivo desde un Excel, comparándolo antes contra lo que hay hoy">📥 Importar plan</button>
      </div>
    </div>
    
    <div class="pc-filtros">
      <div><label>Desde</label><br><input type="date" id="pc-desde" value="${ini}"></div>
      <div><label>Hasta</label><br><input type="date" id="pc-hasta" value="${hoy}"></div>
      <div style="flex:1;min-width:280px"><label>Elementos</label>
        <div class="pc-elems" id="pc-elems">
          ${Object.entries(ELEMENTOS).map(([k, v]) => `<button type="button" data-el="${k}" title="${esc(v)}">${k}</button>`).join('')}
        </div>
      </div>
      <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="pc-conmov"> Solo con movimiento</label>
      <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="pc-inactivas"> Incluir inactivas</label>
    </div>
    <div id="pc-salida" style="padding:0 14px 14px"><p class="reporte-vacio">Calculando…</p></div>`

  host.querySelectorAll('#pc-elems button').forEach(b => {
    b.setAttribute('data-chip', 'vista')
    b.addEventListener('click', () => {
      const k = b.dataset.el
      if (sel.has(k)) { sel.delete(k); b.classList.remove('on') } else { sel.add(k); b.classList.add('on') }
    })
  })

  const salida = host.querySelector('#pc-salida')
  const colapsados = new Set()
  let primeraVez = true

  // El plan oficial se dibuja con el MISMO árbol del modo revisión, en solo
  // lectura. Antes eran dos tablas distintas y la buena se quedaba en revisión.
  const montarArbol = async (ro) => {
    const cab = host.querySelector('.card-header')
    let slot = cab?.querySelector('#pr-head')
    if (cab && !slot) { slot = document.createElement('div'); slot.id = 'pr-head'; cab.insertBefore(slot, cab.firstChild) }
    salida.classList.remove('fv-vista-cargando')
    salida.innerHTML = '<p class="reporte-vacio">Cargando el plan…</p>'
    try {
      const m = await import('./plan-revision.js?v=67')
      await m.renderRevisionPlan(salida, slot, { soloLectura: ro, extras: [
        { id: 'saldos', label: '📊 Excel con saldos', accion: () => exportarPlanExcel() },
        { id: 'imprimir', label: '🖨 Imprimir', accion: () => window.print() }
      ] })
    } catch (e) {
      salida.innerHTML = `<p class="reporte-vacio">No se pudo abrir el plan: ${esc(e.message)}</p>`
    }
  }

  // ── Modo revisión ────────────────────────────────────────────────────────
  // El mismo visor, dos modos. En revisión se trabaja sobre
  // plan_cuentas_revision (SQL 236) y NO se toca el plan oficial.
  let enRevision = false
  const filtros = host.querySelector('.pc-filtros')
  const btnModo = host.querySelector('#pc-modo')

  btnModo.addEventListener('click', async () => {
    enRevision = !enRevision
    btnModo.classList.toggle('on', enRevision)
    btnModo.textContent = enRevision ? '✓ Terminar edición' : '✎ Editar plan'
    // En revisión el encabezado es la barra de trabajo: el título y los filtros
    // del reporte se van, y los controles del editor ocupan su lugar. Así la
    // tabla se queda con todo el alto y el ancho de la card.
    // Las dos vistas son el mismo árbol: lo único que cambia es si se puede
    // editar. Por eso acá solo se vuelve a montar con el flag al revés.
    const cab = host.querySelector('.card-header')
    const titulo = cab?.querySelector('.card-title')
    if (titulo) titulo.style.display = 'none'
    if (filtros) filtros.style.display = 'none'
    // Importar solo tiene sentido sobre el plan oficial; en edición el camino
    // es conciliar, que ya encadena la importación con sus validaciones.
    const imp = host.querySelector('#pc-importar')
    if (imp) imp.style.display = enRevision ? 'none' : ''
    btnModo.classList.toggle('btn-primary', enRevision)
    host.classList.add('pc-revision')
    await montarArbol(!enRevision)
  })

  const ver = async (motivo = 'datos') => {
    const desde = host.querySelector('#pc-desde').value
    const hasta = host.querySelector('#pc-hasta').value
    if (!desde || !hasta) return
    // Se atenúa en vez de vaciarse: parpadear la tabla entera en cada tecla
    // marea más que esperar 100 ms con el contenido anterior a la vista.
    if (salida.children.length) salida.classList.add('fv-vista-cargando')
    else salida.innerHTML = '<p class="reporte-vacio">Calculando…</p>'
    try {
      const r = await calcularPlanArbol({
        desde, hasta, elementos: [...sel], forzar: motivo === 'recargar',
        soloConMovimiento: host.querySelector('#pc-conmov').checked,
        soloActivas: !host.querySelector('#pc-inactivas').checked
      })
      salida.innerHTML = r.secciones.length ? r.secciones.map(sec => `
        <div class="pc-sec-cab"><strong>${esc(sec.empresa)}</strong>
          <span class="ap-nom">${esc(desde)} → ${esc(hasta)} ·
            ${Math.abs(sec.total.debe + sec.total.iniD - sec.total.haber - sec.total.iniH) < 0.01
              ? '✓ el libro cuadra' : '⚠ descuadre ' + nf(sec.total.iniD + sec.total.debe - sec.total.iniH - sec.total.haber)}</span>
        </div>
        <div class="pc-wrap"><table class="pc-tabla">
          <thead>
            <tr><th class="pc-th-cta" rowspan="2">Cuenta</th>
                <th class="pc-bloque" colspan="2">Balance inicial</th>
                <th class="pc-bloque" colspan="2">${esc(desde.slice(0, 7))} → ${esc(hasta.slice(0, 7))}</th>
                <th class="pc-bloque" colspan="2">Balance final</th></tr>
            <tr><th>Debe</th><th class="pc-sep">Haber</th>
                <th>Debe</th><th class="pc-sep">Haber</th>
                <th>Debe</th><th>Haber</th></tr>
          </thead>
          <tbody>${sec.raices.map(r => _filas(r)).join('')}</tbody>
          <tfoot><tr class="pc-total"><td>TOTAL ${esc(sec.empresa)}</td>${_cols(sec.total)}</tr></tfoot>
        </table></div>`).join('')
        : '<p class="reporte-vacio">No hay cuentas que mostrar con esos filtros.</p>'

      // Solo la PRIMERA vez se decide el estado inicial (elementos abiertos,
      // grupos plegados). Después se respeta lo que el usuario haya abierto:
      // un filtro no debería volver a cerrarle el grupo que estaba mirando.
      if (primeraVez) {
        salida.querySelectorAll('tr.pc-n2[data-path]').forEach(tr => colapsados.add(tr.dataset.path))
        primeraVez = false
      }
      _aplicarVisibilidad(salida, colapsados)

      salida.querySelectorAll('.pc-tg').forEach(b => b.addEventListener('click', () => {
        const path = b.dataset.path
        if (colapsados.has(path)) colapsados.delete(path); else colapsados.add(path)
        _aplicarVisibilidad(salida, colapsados)
      }))
    } catch (e) {
      console.error('plan de cuentas:', e)
      salida.innerHTML = `<p class="reporte-vacio">Error: ${esc(e.message)}</p>`
    } finally {
      salida.classList.remove('fv-vista-cargando')
    }
  }

  // Los filtros se aplican solos: fechas con respiro, chips y casillas al toque.
  cssFiltrosVivos()
  filtrosVivos(host.querySelector('.pc-filtros'), ver)
  host.querySelector('#pc-pdf')?.addEventListener('click', () => window.print())
  host.querySelector('#pc-expandir')?.addEventListener('click', e => {
    const abrir = e.currentTarget.textContent.includes('Expandir')
    colapsados.clear()
    if (!abrir) salida.querySelectorAll('tr[data-path]').forEach(tr => colapsados.add(tr.dataset.path))
    _aplicarVisibilidad(salida, colapsados)
    e.currentTarget.textContent = abrir ? 'Colapsar todo' : 'Expandir todo'
  })
  host.querySelector('#pc-excel')?.addEventListener('click', exportarPlanExcel)
  host.querySelector('#pc-importar')?.addEventListener('click', async () => {
    const m = await import('./importar-plan.js?v=67')
    m.abrirImportadorPlanCuentas()
  })

  // Arranca directo en el árbol, solo lectura. La tabla de saldos sigue viva en
  // calcularPlanArbol() y la usan el Excel y el PDF de esta misma pantalla.
  const titulo0 = host.querySelector('.card-title'); if (titulo0) titulo0.style.display = 'none'
  const filtros0 = host.querySelector('.pc-filtros'); if (filtros0) filtros0.style.display = 'none'
  host.classList.add('pc-revision')
  await montarArbol(true)
}

export async function exportarPlanExcel() {
  if (!_ultimo?.secciones?.length) { showToast('Primero genera la vista', 'warning'); return }
  try {
    const { excelDesdeModelo } = await import('../shared/reporte-estilo.js?v=67')
    const columnas = [
      { h: 'Cuenta', w: 52 },
      { h: 'Inicial Debe',  w: 14, fmt: 'money', align: 'right' },
      { h: 'Inicial Haber', w: 14, fmt: 'money', align: 'right' },
      { h: 'Debe',          w: 14, fmt: 'money', align: 'right' },
      { h: 'Haber',         w: 14, fmt: 'money', align: 'right' },
      { h: 'Final Debe',    w: 14, fmt: 'money', align: 'right' },
      { h: 'Final Haber',   w: 14, fmt: 'money', align: 'right' }
    ]
    const hojas = _ultimo.secciones.map(sec => {
      const filas = []
      const v = (etq, x) => [etq, x.iniD, x.iniH, x.debe, x.haber, x.finD, x.finH]
      for (const E of sec.raices) {
        filas.push({ tipo: 'grupo', v: v(E.etiqueta, E) })
        for (const G of E.hijos.values()) {
          filas.push({ tipo: 'subtotal', v: v('   ' + G.etiqueta, G) })
          for (const c of G.cuentas) filas.push({ tipo: 'dato', v: v(`      ${c.codigo} ${c.nombre}`, c) })
        }
      }
      filas.push({ tipo: 'total', v: v('TOTAL', sec.total) })
      return { nombre: String(sec.empresa).slice(0, 28), titulo: 'PLAN DE CUENTAS',
               subtitulo: `Del ${_ultimo.desde} al ${_ultimo.hasta}`, empresaId: sec.empresaId, columnas, filas }
    })
    await excelDesdeModelo({ archivo: `PLAN_DE_CUENTAS_${_ultimo.hasta.replace(/-/g, '')}.xlsx`, hojas })
    showToast('Excel generado', 'success')
  } catch (e) { showToast('No se pudo generar el Excel: ' + e.message, 'error') }
}
