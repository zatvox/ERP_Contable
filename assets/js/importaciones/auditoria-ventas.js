// ============================================================================
// auditoria-ventas.js — Tab 4 «Resumen final» › Auditoría de ventas por carpeta (2026-12-10)
//  1) INGRESOS: qué llegó (CI → contenedor → lote): kg, unidades, costo.
//  2) VENTAS: todo lo vendido de esos lotes, agrupado por N° de PACKING y desglosado por lote
//     (facturas/boletas + notas de venta juntas; NC restan). P.U., cantidad, importe, costo, margen.
//  3) SALDOS: ingresado − vendido por lote (kg y unidades), con opción de agrupar por familia.
//  Cierre: saldo + margen/utilidad de la carpeta. Imprimible (PDF A4 horizontal y Excel) sin info extra.
// Datos: los mismos del reporte de Compras «Historial por carpeta» (kardex + detalle de ventas del lote, US$).
// Vínculo lote → CI/contenedor: el lote no lo guarda, se deduce por producto (detalle del CI) → líneas del contenedor.
// ============================================================================
import { cargarDatosCarpeta, calcularCarpeta, limpiarCacheHistorial, detalleDeLinea } from '../compras/historial-carpeta.js?v=23'
import { query, supabase, esperarContextoEmpresa } from '../supabase-client.js?v=23'
import { showToast, formatNumber, fechaDMY } from '../helpers.js?v=23'
import { colMenuHtml, columnasAuto } from '../col-menu.js?v=23'
import { emisorPDF, _esc as esc, cssCabeceraPDF, htmlCabeceraPDF } from '../shared/pdf-documento.js?v=23'
import { temaPDF, excelDesdeModelo } from '../shared/reporte-estilo.js?v=23'
import { empresaTrabajo } from '../empresa.js?v=23'

const num = v => parseFloat(v) || 0
const n0 = v => formatNumber(num(v), 0)
const n2 = v => formatNumber(num(v), 2)
const n4 = v => formatNumber(num(v), 4)
const usd = v => 'US$ ' + n2(v)
const pct = (m, i) => i ? formatNumber(m / i * 100, 1) + '%' : '—'
const LS_FAM = 'audAgrFam'

let _carpetas = [], _sel = null, _M = null, _agrFam = false
_agrFam = true   // por defecto agrupado por familia
try { if (localStorage.getItem(LS_FAM) === '0') _agrFam = false } catch (_) {}

// ─── Columnas ocultables (⋮) ─────────────────────────────────────────────

// ─── Datos ───────────────────────────────────────────────────────────────
const nomItem = it => it ? ((it.sku || it.codigo) ? `(${it.sku || it.codigo}) ${it.nombre}` : it.nombre) : '—'
async function _enIds(tabla, col, ids, sel = '*') {
  const out = []
  for (let i = 0; i < ids.length; i += 80) {
    const { data, error } = await supabase.from(tabla).select(sel).in(col, ids.slice(i, i + 80)).range(0, 4999)
    if (error) { console.warn(tabla, error.message); continue }
    out.push(...(data || []))
  }
  return out
}

export async function modeloAuditoria(carpeta) {
  const D = await cargarDatosCarpeta(carpeta.id)
  const { salidas, ents } = calcularCarpeta(D, carpeta)
  // CI → contenedores (por producto)
  const cis = (await query('comercial_invoices', { carpeta_importacion_id: carpeta.id })) || []
  const ciIds = cis.map(c => c.id)
  const dets = await _enIds('detalle_comercial_invoice', 'comercial_invoice_id', ciIds, 'id,product_id,comercial_invoice_id')
  const bls = await _enIds('bill_of_ladings', 'importacion_id', ciIds, 'id,importacion_id')
  const conts = await _enIds('bl_contenedores', 'bl_id', bls.map(b => b.id), 'id,numero,bl_id')
  const lins = await _enIds('bl_contenedor_lineas', 'detalle_ci_id', dets.map(d => d.id), 'contenedor_id,detalle_ci_id')
  const ciNom = {}; cis.forEach(c => { ciNom[c.id] = c.invoice_number || ('CI ' + c.id) })
  const contNum = {}; conts.forEach(c => { contNum[c.id] = c.numero })
  const ubic = {}   // item_id → {ci, cont}
  for (const d of dets) {
    if (ubic[d.product_id]) { ubic[d.product_id].amb = true; continue }
    const cs = [...new Set(lins.filter(l => l.detalle_ci_id === d.id).map(l => contNum[l.contenedor_id]).filter(Boolean))]
    ubic[d.product_id] = { ci: ciNom[d.comercial_invoice_id], cont: cs.length ? cs.join(' / ') : 'Sin contenedor', amb: false }
  }
  // Packing (número) de cada venta
  const pkIds = [...new Set(Object.values(D.ventaMap).map(v => v.packing_id).filter(Boolean))]
  const pks = await _enIds('packing', 'id', pkIds, 'id,numero')
  const pkNum = {}; pks.forEach(p => { pkNum[p.id] = p.numero })
  // Familias
  const [familias, famLotes] = await Promise.all([query('familias', {}).catch(() => []), query('familia_lotes', {}).catch(() => [])])
  const famNom = {}; (familias || []).forEach(f => { famNom[f.id] = f.nombre })
  const famDe = {}; (famLotes || []).forEach(fl => { famDe[fl.item_id + '|' + fl.numero_lote] = famNom[fl.familia_id] })
  // Líneas de ingreso
  const lotes = ents.map(e => {
    const l = e.l, u = ubic[l.item_id] || { ci: 'Sin CI', cont: 'Sin contenedor' }
    const ventas = salidas.filter(s => s.loteId === l.id)
    const kgV = ventas.reduce((a, s) => a + s.kg, 0)
    const uV = ventas.reduce((a, s) => a + _unid(D, s), 0)
    const uSt = num(l.cantidad_unidades)
    return { id: l.id, itemId: l.item_id, prod: nomItem(D.itemMap[l.item_id]), lote: l.numero_lote || 'Lote ' + l.id, fecha: l.fecha_ingreso, ci: u.ci, cont: u.cont,
      fam: famDe[l.item_id + '|' + l.numero_lote] || 'Sin familia',
      kgIni: e.kgIni, uIni: uSt + uV, cu: e.cu, costo: e.costo, kgV, uV, kgSaldo: e.kgIni - kgV, uSaldo: uSt + uV - uV, stockSis: e.stockReal }
  }).sort((a, b) => a.ci.localeCompare(b.ci, 'es', { numeric: true }) || a.cont.localeCompare(b.cont, 'es', { numeric: true }) || a.prod.localeCompare(b.prod, 'es') || a.lote.localeCompare(b.lote, 'es', { numeric: true }))
  // Ventas
  const loteDe = {}; lotes.forEach(l => { loteDe[l.id] = l })
  const vts = salidas.map(s => {
    const v = D.ventaMap[s.ventaId] || {}
    const pk = v.packing_id ? (pkNum[v.packing_id] || 'PK ' + v.packing_id) : (v.packing_ref || '')
    return { fecha: s.fecha, doc: s.doc, pk: pk || 'Sin packing', cliente: s.cliente, prod: loteDe[s.loteId]?.prod || '—', lote: loteDe[s.loteId]?.lote || '—', nv: s.nv, dev: s.devolucion,
      kg: s.kg, u: _unid(D, s), pu: s.puUsd, imp: s.ingUsd, costo: s.costoUsd, margen: s.ingUsd - s.costoUsd }
  }).sort((a, b) => a.pk.localeCompare(b.pk, 'es', { numeric: true }) || String(a.fecha).localeCompare(String(b.fecha)) || a.doc.localeCompare(b.doc))
  const sum = (arr, k) => arr.reduce((a, x) => a + num(x[k]), 0)
  const T = { kgIni: sum(lotes, 'kgIni'), uIni: sum(lotes, 'uIni'), costoIni: sum(lotes, 'costo'), kgV: sum(vts, 'kg'), uV: sum(vts, 'u'), imp: sum(vts, 'imp'), costoV: sum(vts, 'costo') }
  T.margen = T.imp - T.costoV; T.kgSaldo = T.kgIni - T.kgV; T.uSaldo = T.uIni - T.uV
  T.valSaldo = lotes.reduce((a, l) => a + l.kgSaldo * l.cu, 0)
  return { carpeta, lotes, vts, T, ambiguo: Object.values(ubic).some(u => u.amb), proveedor: D.provMap[carpeta.proveedor_id] || '' }
}
function _unid(D, s) {   // unidades de la línea de venta, proporcional a los kg (devolución → negativa)
  const det = detalleDeLinea(D, s.ventaId, s.lote)
  if (!det || !num(det.cantidad)) return 0
  return num(det.cantidad_unidades) * (s.kg / num(det.cantidad))
}
const agrupar = (arr, kf) => { const m = new Map(); arr.forEach(x => { const k = kf(x); (m.get(k) || m.set(k, []).get(k)).push(x) }); return [...m.entries()] }
const sumar = (arr, k) => arr.reduce((a, x) => a + num(x[k]), 0)

// Estructuras comunes (pantalla, PDF y Excel salen de aquí)
export function estructuras(M) {
  const ing = []   // {tipo:'ci'|'cont'|'lote'|'sub'|'tot', ...}
  for (const [ci, xs] of agrupar(M.lotes, l => l.ci)) {
    for (const [ct, ys] of agrupar(xs, l => l.cont)) {
      ys.forEach(l => ing.push({ t: 'lote', ci, cont: ct, l }))
      ing.push({ t: 'sub', txt: `Contenedor ${ct}`, ci, kg: sumar(ys, 'kgIni'), u: sumar(ys, 'uIni'), costo: sumar(ys, 'costo') })
    }
    ing.push({ t: 'subci', txt: `Total ${ci}`, kg: sumar(xs, 'kgIni'), u: sumar(xs, 'uIni'), costo: sumar(xs, 'costo') })
  }
  const ven = []
  for (const [pk, xs] of agrupar(M.vts, v => v.pk)) {
    xs.forEach(v => ven.push({ t: 'v', v }))
    ven.push({ t: 'sub', txt: `Total ${pk}`, kg: sumar(xs, 'kg'), u: sumar(xs, 'u'), imp: sumar(xs, 'imp'), costo: sumar(xs, 'costo'), margen: sumar(xs, 'margen') })
  }
  const sal = []
  const lotesOrd = _agrFam ? [...M.lotes].sort((a, b) => a.fam.localeCompare(b.fam, 'es') || a.prod.localeCompare(b.prod, 'es')) : M.lotes
  if (_agrFam) {
    for (const [fam, xs] of agrupar(lotesOrd, l => l.fam)) {
      xs.forEach(l => sal.push({ t: 'l', l }))
      sal.push({ t: 'sub', txt: `Familia ${fam}`, kg: sumar(xs, 'kgIni'), kv: sumar(xs, 'kgV'), ks: sumar(xs, 'kgSaldo'), ui: sumar(xs, 'uIni'), uv: sumar(xs, 'uV'), us: sumar(xs, 'uSaldo'), val: xs.reduce((a, l) => a + l.kgSaldo * l.cu, 0) })
    }
  } else lotesOrd.forEach(l => sal.push({ t: 'l', l }))
  return { ing, ven, sal }
}

// ─── Pantalla ────────────────────────────────────────────────────────────
function _css() {
  if (document.getElementById('audCss')) return
  const s = document.createElement('style'); s.id = 'audCss'
  s.textContent = `
  .aud-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:10px 0 14px}
  .aud-kpi{border:1px solid var(--border-color);border-radius:10px;padding:10px 12px;background:var(--bg-secondary)}
  .aud-kpi small{display:block;color:var(--text-secondary);font-size:.72rem;text-transform:uppercase;letter-spacing:.05em}
  .aud-kpi b{font-size:1.15rem}.aud-kpi i{display:block;font-style:normal;font-size:.75rem;color:var(--text-secondary)}
  .aud-h{display:flex;align-items:center;gap:10px;margin:18px 0 6px;font-size:1rem}.aud-h .col-menu{margin-left:auto}
  .aud-wrap{overflow-x:auto}.aud-tbl{width:100%;border-collapse:collapse;font-size:.78rem;line-height:1.2}
  .aud-tbl th{text-align:left;padding:4px 8px;border-bottom:2px solid var(--border-color);white-space:nowrap;color:var(--text-secondary);font-size:.68rem;text-transform:uppercase}
  .aud-tbl td{padding:4px 8px !important;border-bottom:1px solid var(--border-color);white-space:nowrap;height:auto !important;line-height:1.2}.aud-tbl .n{text-align:right}
  .aud-tbl tr.grp td{background:var(--bg-tertiary,rgba(127,127,127,.12));font-weight:600}
  .aud-tbl tr.det td{font-size:.75rem}
  .aud-tbl tfoot td{font-weight:700;border-top:2px solid var(--border-color);background:rgba(59,130,246,.12);padding:6px 8px !important}.aud-tbl tr.det td:first-child{padding-left:26px}
  .aud-t{display:inline-block;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;white-space:nowrap}
  .aud-arr{display:inline-block;width:16px;height:16px;line-height:14px;padding:0;margin:0 6px 0 0;border:0;background:none;color:var(--text-secondary);cursor:pointer;font-size:.8rem;vertical-align:middle;transition:transform .15s}
  .aud-arr.open{transform:rotate(90deg);color:var(--color-primary,#3b82f6)}
  .aud-todo{margin-left:auto;font-size:.72rem;padding:2px 8px}.aud-h .aud-todo+.col-menu{margin-left:0}
  .aud-pos{color:#10b981}.aud-neg{color:#ef4444}.aud-warn{color:#f59e0b}
  .aud-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}`
  document.head.appendChild(s)
}
const menu = (n, id) => colMenuHtml(n, id, id + 'Dd').replace('col-menu card-corner-menu', 'col-menu card-corner-menu hc-inline-menu')
const th = (...h) => `<thead><tr>${h.map(x => `<th${/^\+/.test(x) ? ' class="n"' : ''}>${x.replace(/^\+/, '')}</th>`).join('')}</tr></thead>`
// Mismo texto del selector grande de la página («Carpeta 13 - CI … - producto - DAM …»)
const _etiq = c => { const o = [...document.querySelectorAll('#costeoSelector option')].find(x => +x.value === c.id); return (o && o.textContent.trim()) || `Carpeta ${c.numero_carpeta ?? c.id}` }
const mg = v => `<span class="${v >= 0 ? 'aud-pos' : 'aud-neg'}">${usd(v)}</span>`

export async function renderAuditoria() {
  const host = document.getElementById('contenido-auditoria'); if (!host) return
  _css()
  await esperarContextoEmpresa()
  host.innerHTML = '<p style="text-align:center;padding:24px;color:var(--text-secondary);">Calculando auditoría…</p>'
  try {
    _carpetas = ((await query('carpetas_importacion', {})) || []).sort((a, b) => b.id - a.id)
    if (!_carpetas.length) { host.innerHTML = '<p style="padding:20px;text-align:center;color:var(--text-secondary);">No hay carpetas de importación en la(s) empresa(s) activa(s).</p>'; return }
    const act = window.carpetaActual?.id
    _sel = _sel && _carpetas.some(c => c.id === _sel) ? _sel : (act && _carpetas.some(c => c.id === act) ? act : _carpetas[0].id)
    await _pintar(host)
  } catch (e) { console.error('auditoría', e); host.innerHTML = '<p style="padding:20px;text-align:center;color:var(--color-danger,#ef4444);">No se pudo calcular la auditoría. Revisa la consola.</p>' }
}

const pl = (n, u, p) => `${n} ${n === 1 ? u : p}`
const tx = (s, w = 220) => `<span class="aud-t" style="max-width:${w}px" title="${esc(s)}">${esc(s)}</span>`
const arr = id => `<button type="button" class="aud-arr" data-g="${id}" title="Ver / ocultar el detalle">▸</button>`
let _gid = 0
// Agrupa para pantalla: cada grupo = fila resumen (con flecha) + filas de detalle ocultas
function _gruposPantalla(M) {
  const ing = agrupar(M.lotes, l => l.ci).map(([ci, xs]) => ({ id: 'i' + (++_gid), ci, xs, kg: sumar(xs, 'kgIni'), u: sumar(xs, 'uIni'), costo: sumar(xs, 'costo'), conts: [...new Set(xs.map(l => l.cont))] }))
  const ven = agrupar(M.vts, v => v.pk).map(([pk, xs]) => ({ id: 'v' + (++_gid), pk, xs, kg: sumar(xs, 'kg'), u: sumar(xs, 'u'), imp: sumar(xs, 'imp'), costo: sumar(xs, 'costo'), margen: sumar(xs, 'margen'),
    docs: [...new Set(xs.map(v => v.doc))], clientes: [...new Set(xs.map(v => v.cliente))], prods: new Set(xs.map(v => v.prod)).size, lotes: new Set(xs.map(v => v.lote)).size, fecha: xs[0].fecha }))
  const sal = agrupar(M.lotes, l => l.fam).sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([fam, xs]) => ({ id: 's' + (++_gid), fam, xs, kg: sumar(xs, 'kgIni'), kv: sumar(xs, 'kgV'), ks: sumar(xs, 'kgSaldo'), ui: sumar(xs, 'uIni'), uv: sumar(xs, 'uV'), us: sumar(xs, 'uSaldo'), val: xs.reduce((a, l) => a + l.kgSaldo * l.cu, 0) }))
  return { ing, ven, sal }
}

async function _pintar(host) {
  const carpeta = _carpetas.find(c => c.id === _sel)
  const M = _M = await modeloAuditoria(carpeta)
  const G = _gruposPantalla(M), T = M.T
  const kpi = (t, v, s) => `<div class="aud-kpi"><small>${t}</small><b>${v}</b>${s ? `<i>${s}</i>` : ''}</div>`
  const N = (v, d = 2) => `<td class="n">${formatNumber(num(v), d)}</td>`
  // 1 · Ingreso (por CI)
  const filasIng = G.ing.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.ci)}</b></td><td>${g.conts.length === 1 ? tx(g.conts[0], 150) : g.conts.length + ' contenedores'}</td><td>${pl(new Set(g.xs.map(l => l.prod)).size, 'producto', 'productos')}</td><td>${pl(g.xs.length, 'lote', 'lotes')}</td><td></td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.costo / g.kg : 0, 4)}${N(g.costo)}</tr>`
    + g.xs.map(l => `<tr class="det" data-p="${g.id}" hidden><td></td><td>${tx(l.cont, 150)}</td><td>${tx(l.prod)}</td><td>${tx(l.lote, 200)}</td><td>${fechaDMY(l.fecha)}</td>${N(l.kgIni)}${N(l.uIni, 0)}${N(l.cu, 4)}${N(l.costo)}</tr>`).join('')).join('')
  // 2 · Ventas (por Packing)
  const filasVen = G.ven.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}${fechaDMY(g.fecha)}</td><td>${tx(g.docs[0] + (g.docs.length > 1 ? ` +${g.docs.length - 1}` : ''), 170)}</td><td><b>${esc(g.pk)}</b></td><td>${g.clientes.length === 1 ? tx(g.clientes[0], 170) : g.clientes.length + ' clientes'}</td><td>${pl(g.prods, 'producto', 'productos')}</td><td>${pl(g.lotes, 'lote', 'lotes')}</td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.imp / g.kg : 0, 4)}${N(g.imp)}${N(g.costo)}<td class="n ${g.margen >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(g.margen)}</td><td class="n">${pct(g.margen, g.imp)}</td></tr>`
    + g.xs.map(v => `<tr class="det" data-p="${g.id}" hidden><td>${fechaDMY(v.fecha)}</td><td>${esc(v.doc)}${v.dev ? ' <small class="aud-neg">(NC)</small>' : ''}</td><td>${esc(v.pk)}</td><td>${tx(v.cliente, 170)}</td><td>${tx(v.prod)}</td><td>${tx(v.lote, 200)}</td>${N(v.kg)}${N(v.u, 0)}${N(v.pu, 4)}${N(v.imp)}${N(v.costo)}<td class="n ${v.margen >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(v.margen)}</td><td class="n">${pct(v.margen, v.imp)}</td></tr>`).join('')).join('')
  // 3 · Saldos (por familia, o plano)
  const filaLote = (l, p) => { const dif = Math.abs(l.kgSaldo - l.stockSis) > 0.01
    return `<tr class="${p ? 'det' : ''}" ${p ? `data-p="${p}" hidden` : ''}><td>${tx(l.prod)}</td><td>${tx(l.lote, 200)}</td>${N(l.kgIni)}${N(l.kgV)}<td class="n"><b>${n2(l.kgSaldo)}</b></td>${N(l.uIni, 0)}${N(l.uV, 0)}<td class="n"><b>${n0(l.uSaldo)}</b></td>${N(l.kgSaldo * l.cu)}<td class="n ${dif ? 'aud-warn' : ''}" title="Stock que marca el sistema (kardex)">${n2(l.stockSis)}${dif ? ' ⚠' : ''}</td></tr>` }
  const filasSal = _agrFam
    ? G.sal.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.fam)}</b></td><td>${pl(g.xs.length, 'lote', 'lotes')}</td>${N(g.kg)}${N(g.kv)}<td class="n"><b>${n2(g.ks)}</b></td>${N(g.ui, 0)}${N(g.uv, 0)}<td class="n"><b>${n0(g.us)}</b></td>${N(g.val)}<td></td></tr>` + g.xs.map(l => filaLote(l, g.id)).join('')).join('')
    : M.lotes.map(l => filaLote(l, null)).join('')
  const empty = '<p style="padding:14px;color:var(--text-secondary);">Sin registros.</p>'
  const todo = id => `<button type="button" class="btn btn-secondary btn-small aud-todo" data-t="${id}">Expandir todo</button>`
  host.innerHTML = `
    <div class="aud-bar">
      <select id="audCarpeta" class="form-control" style="max-width:min(100%,760px);">${_carpetas.map(c => `<option value="${c.id}" ${c.id === _sel ? 'selected' : ''}>${esc(_etiq(c))}</option>`).join('')}</select>
      <button class="btn btn-secondary btn-small" id="audPdf">⬇ PDF</button><button class="btn btn-secondary btn-small" id="audXls">⬇ Excel</button>
      <button class="btn btn-primary btn-small" id="audRec">↻ Recalcular</button>
    </div>
    <div class="aud-kpis">
      ${kpi('Ingresado', `${n2(T.kgIni)} kg`, `${n0(T.uIni)} unid. · costo ${usd(T.costoIni)}`)}
      ${kpi('Vendido', `${n2(T.kgV)} kg`, `${n0(T.uV)} unid. · ${pct(T.kgV, T.kgIni)} de lo ingresado`)}
      ${kpi('Ingresos', usd(T.imp), `${M.vts.length} líneas`)}
      ${kpi('Margen / utilidad', mg(T.margen), `${pct(T.margen, T.imp)} sobre ventas`)}
      ${kpi('Saldo', `${n2(T.kgSaldo)} kg`, `${n0(T.uSaldo)} unid. · valorizado ${usd(T.valSaldo)}`)}
    </div>
    ${M.ambiguo ? '<div class="dm-nota">Hay productos repetidos en más de un CI/contenedor: se asignaron al primero (el lote no guarda su contenedor).</div>' : ''}
    <h4 class="aud-h">⬇ 1. Ingreso de mercadería · por CI ${todo('aud-tbl-ing')}${menu('aud_ing', 'audMI')}</h4>
    <div class="aud-wrap">${G.ing.length ? `<table class="aud-tbl" id="aud-tbl-ing">${th('CI', 'Contenedor', 'Producto', 'Lote', 'Fecha ingreso', '+Kg', '+Unid.', '+Costo US$/kg', '+Costo total US$')}<tbody>${filasIng}</tbody><tfoot><tr><td>TOTAL INGRESADO</td><td>${G.ing.reduce((a, g) => a + g.conts.length, 0)} cont.</td><td></td><td>${M.lotes.length} lotes</td><td></td>${N(T.kgIni)}${N(T.uIni, 0)}${N(T.kgIni ? T.costoIni / T.kgIni : 0, 4)}${N(T.costoIni)}</tr></tfoot></table>` : empty}</div>
    <h4 class="aud-h">⬆ 2. Ventas · por Packing ${todo('aud-tbl-ven')}${menu('aud_ven', 'audMV')}</h4>
    <div class="aud-wrap">${G.ven.length ? `<table class="aud-tbl" id="aud-tbl-ven">${th('Fecha', 'Nro doc.', 'Packing', 'Cliente', 'Producto', 'Lote', '+Kg', '+Unid.', '+P.U. US$/kg', '+Importe US$', '+Costo US$', '+Margen US$', '+Margen %')}<tbody>${filasVen}</tbody><tfoot><tr><td>TOTAL VENTAS</td><td></td><td>${G.ven.length} packing</td><td></td><td></td><td></td>${N(T.kgV)}${N(T.uV, 0)}${N(T.kgV ? T.imp / T.kgV : 0, 4)}${N(T.imp)}${N(T.costoV)}<td class="n ${T.margen >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(T.margen)}</td><td class="n">${pct(T.margen, T.imp)}</td></tr></tfoot></table>` : empty}</div>
    <h4 class="aud-h">▣ 3. Saldos · por familia
      <label style="font-weight:400;font-size:.8rem;display:inline-flex;gap:6px;align-items:center;cursor:pointer;white-space:nowrap;"><input type="checkbox" id="audFam" ${_agrFam ? 'checked' : ''}> Agrupar por familia</label>${_agrFam ? todo('aud-tbl-sal') : ''}${menu('aud_sal', 'audMS')}</h4>
    <div class="aud-wrap">${M.lotes.length ? `<table class="aud-tbl" id="aud-tbl-sal">${th('Producto', 'Lote', '+Ingresado kg', '+Vendido kg', '+Saldo kg', '+Ingresado unid.', '+Vendido unid.', '+Saldo unid.', '+Valor saldo US$', '+Stock sistema kg')}<tbody>${filasSal}</tbody><tfoot><tr><td>SALDO FINAL</td><td>${M.lotes.length} lotes</td>${N(T.kgIni)}${N(T.kgV)}${N(T.kgSaldo)}${N(T.uIni, 0)}${N(T.uV, 0)}${N(T.uSaldo, 0)}${N(T.valSaldo)}<td></td></tr></tfoot></table>` : empty}</div>
    <div class="aud-kpis" style="margin-top:16px">
      ${kpi('Saldo final', `${n2(T.kgSaldo)} kg · ${n0(T.uSaldo)} unid.`, `Valorizado ${usd(T.valSaldo)}`)}
      ${kpi('Margen de la carpeta', mg(T.margen), `Ingresos ${usd(T.imp)} − costo ${usd(T.costoV)}`)}
      ${kpi('Margen %', pct(T.margen, T.imp), `Rentabilidad s/costo ${pct(T.margen, T.costoV)}`)}
    </div>`
  for (const [id, n] of [['aud-tbl-ing', 'aud_ing'], ['aud-tbl-ven', 'aud_ven'], ['aud-tbl-sal', 'aud_sal']]) {
    try { columnasAuto(document.getElementById(id), n, { card: document.createElement('div'), pieAlineado: true }) } catch (_) {}
  }
  // Flechas: abren/cierran el detalle del grupo (la flecha vive dentro de la 1ra celda: no agrega altura)
  const abrir = (tbl, id, on) => { tbl.querySelectorAll(`tr[data-p="${id}"]`).forEach(r => { r.hidden = !on }); tbl.querySelector(`tr[data-g="${id}"] .aud-arr`)?.classList.toggle('open', on) }
  host.querySelectorAll('.aud-arr').forEach(b => b.onclick = () => abrir(b.closest('table'), b.dataset.g, b.classList.contains('open') ? false : true))
  host.querySelectorAll('.aud-todo').forEach(b => b.onclick = () => {
    const tbl = document.getElementById(b.dataset.t), abrirTodo = b.dataset.on !== '1'
    tbl.querySelectorAll('tr.grp').forEach(r => abrir(tbl, r.dataset.g, abrirTodo))
    b.dataset.on = abrirTodo ? '1' : '0'; b.textContent = abrirTodo ? 'Contraer todo' : 'Expandir todo'
  })
  document.getElementById('audCarpeta').onchange = async e => { _sel = +e.target.value; await _pintar(host) }
  const top = document.querySelector('.costeo-header-controls'); if (top) top.style.display = 'none'   // el selector de esta pantalla reemplaza al grande de arriba
  document.getElementById('audRec').onclick = async () => { limpiarCacheHistorial(); await _pintar(host) }
  document.getElementById('audFam').onchange = async e => { _agrFam = e.target.checked; try { localStorage.setItem(LS_FAM, _agrFam ? '1' : '0') } catch (_) {}; await _pintar(host) }
  document.getElementById('audPdf').onclick = () => imprimir('pdf').catch(er => { console.error(er); showToast('No se pudo generar el PDF', 'danger') })
  document.getElementById('audXls').onclick = () => imprimir('xls').catch(er => { console.error(er); showToast('No se pudo generar el Excel', 'danger') })
}

// ─── Impresión (sin info extra de la carpeta: solo empresa + título + tablas + cierre) ───
async function imprimir(fmt) {
  const M = _M; if (!M) return
  const empId = M.carpeta.empresa_id ?? empresaTrabajo()?.id
  const nCar = M.carpeta.numero_carpeta ?? M.carpeta.id
  const { ing, ven, sal } = estructuras(M), T = M.T
  const hoy = new Date().toLocaleDateString('es-PE')
  if (fmt === 'xls') {
    const s = (txt, ...v) => ({ tipo: 'subtotal', texto: txt, v: [txt, ...v] })
    await excelDesdeModelo({
      archivo: `Auditoria_ventas_carpeta_${nCar}.xlsx`, empresaId: empId,
      hojas: [
        { nombre: 'Ingresos', titulo: `Auditoría de ventas — Carpeta ${nCar}`, subtitulo: '1. Ingreso de mercadería (CI → contenedor → lote)', empresaId: empId,
          columnas: [{ h: 'CI', w: 16 }, { h: 'Contenedor', w: 18 }, { h: 'Producto', w: 36 }, { h: 'Lote', w: 16 }, { h: 'Fecha ingreso', w: 13 }, { h: 'Kg', w: 12, fmt: 'qty' }, { h: 'Unid.', w: 10, fmt: 'int' }, { h: 'Costo US$/kg', w: 13, fmt: 'money4' }, { h: 'Costo total US$', w: 15, fmt: 'money' }],
          filas: [...ing.map(x => x.t === 'lote' ? { tipo: 'dato', v: [x.ci, x.cont, x.l.prod, x.l.lote, fechaDMY(x.l.fecha), x.l.kgIni, x.l.uIni, x.l.cu, x.l.costo] } : { tipo: x.t === 'subci' ? 'total' : 'subtotal', v: [x.txt, '', '', '', '', x.kg, x.u, x.kg ? x.costo / x.kg : 0, x.costo] }),
            { tipo: 'total', v: ['TOTAL CARPETA', '', '', '', '', T.kgIni, T.uIni, T.kgIni ? T.costoIni / T.kgIni : 0, T.costoIni] }] },
        { nombre: 'Ventas por packing', titulo: `Auditoría de ventas — Carpeta ${nCar}`, subtitulo: '2. Ventas por Packing, desglosadas por lote (facturas, boletas y notas de venta; NC restan)', empresaId: empId,
          columnas: [{ h: 'Fecha', w: 12 }, { h: 'Nro doc.', w: 18 }, { h: 'Packing', w: 14 }, { h: 'Cliente', w: 30 }, { h: 'Producto', w: 34 }, { h: 'Lote', w: 16 }, { h: 'Kg', w: 11, fmt: 'qty' }, { h: 'Unid.', w: 9, fmt: 'int' }, { h: 'P.U. US$/kg', w: 12, fmt: 'money4' }, { h: 'Importe US$', w: 13, fmt: 'money' }, { h: 'Costo US$', w: 13, fmt: 'money' }, { h: 'Margen US$', w: 13, fmt: 'money' }, { h: 'Margen %', w: 10, fmt: 'pct' }],
          filas: [...ven.map(x => x.t === 'v' ? { tipo: 'dato', v: [fechaDMY(x.v.fecha), x.v.doc, x.v.pk, x.v.cliente, x.v.prod, x.v.lote, x.v.kg, x.v.u, x.v.pu, x.v.imp, x.v.costo, x.v.margen, x.v.imp ? x.v.margen / x.v.imp : 0] } : { tipo: 'subtotal', v: [x.txt, '', '', '', '', '', x.kg, x.u, x.kg ? x.imp / x.kg : 0, x.imp, x.costo, x.margen, x.imp ? x.margen / x.imp : 0] }),
            { tipo: 'total', v: ['TOTAL VENTAS', '', '', '', '', '', T.kgV, T.uV, T.kgV ? T.imp / T.kgV : 0, T.imp, T.costoV, T.margen, T.imp ? T.margen / T.imp : 0] }] },
        { nombre: 'Saldos', titulo: `Auditoría de ventas — Carpeta ${nCar}`, subtitulo: `3. Saldos por lote${_agrFam ? ' (agrupado por familia)' : ''}`, empresaId: empId,
          columnas: [{ h: 'Producto', w: 38 }, { h: 'Lote', w: 16 }, { h: 'Ingresado kg', w: 13, fmt: 'qty' }, { h: 'Vendido kg', w: 13, fmt: 'qty' }, { h: 'Saldo kg', w: 13, fmt: 'qty' }, { h: 'Ingresado unid.', w: 12, fmt: 'int' }, { h: 'Vendido unid.', w: 12, fmt: 'int' }, { h: 'Saldo unid.', w: 12, fmt: 'int' }, { h: 'Valor saldo US$', w: 14, fmt: 'money' }],
          filas: [...sal.map(x => x.t === 'l' ? { tipo: 'dato', v: [x.l.prod, x.l.lote, x.l.kgIni, x.l.kgV, x.l.kgSaldo, x.l.uIni, x.l.uV, x.l.uSaldo, x.l.kgSaldo * x.l.cu] } : { tipo: 'subtotal', v: [x.txt, '', x.kg, x.kv, x.ks, x.ui, x.uv, x.us, x.val] }),
            { tipo: 'total', v: ['SALDO FINAL', '', T.kgIni, T.kgV, T.kgSaldo, T.uIni, T.uV, T.uSaldo, T.valSaldo] },
            { tipo: 'total', v: ['MARGEN / UTILIDAD DE LA CARPETA (US$)', '', '', '', '', '', '', '', T.margen] }] }
      ]
    })
    showToast('Excel descargado ✅', 'success'); return
  }
  const { P } = await temaPDF(empId)
  const E = await emisorPDF({ empresa_id: empId })
  const C = P.cabBg, CT = P.cabTx
  const tabla = (cab, filas, ancho) => `<table class="t"><thead><tr>${cab.map((c, i) => `<th class="${ancho[i] || ''}">${c}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table>`
  const R = (v, d = 2) => `<td class="n">${formatNumber(num(v), d)}</td>`
  const html = `<html><head><meta charset="utf-8"><style>
    body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:9.5px;margin:0}
    ${cssCabeceraPDF(C, CT)}
    h2{font-size:12px;margin:14px 0 4px;color:${P.titulo}}
    table.t{width:100%;border-collapse:collapse;margin-bottom:6px}
    .t th{background:${P.cabBg};color:${P.cabTx};padding:4px 5px;font-size:8.5px;text-align:left;text-transform:uppercase}
    .t td{padding:3px 5px;border-bottom:1px solid #e5e7eb}.t .n,.t th.n{text-align:right;white-space:nowrap}
    .t tr.sub td{background:${P.subBg};font-weight:bold}.t tr.subci td{background:${P.grupoBg};font-weight:bold}.t tr.tot td{background:${P.totBg};color:${P.totTx};font-weight:bold}
    .cierre{display:flex;gap:10px;margin-top:10px}.cierre div{flex:1;border:1.5px solid ${P.cabBg};border-radius:8px;padding:8px 12px}.cierre small{display:block;color:#6b7280;font-size:8px;text-transform:uppercase}.cierre b{font-size:13px}
    .neg{color:#dc2626}.pos{color:#059669}
  </style></head><body>
    ${htmlCabeceraPDF(E, { colorTitulo: P.titulo, titulo: 'AUDITORÍA DE VENTAS', numero: `Carpeta ${nCar}` })}
    <div style="margin:8px 0 0;color:#6b7280;font-size:9px;">Emitido el ${hoy} · cifras en US$ · facturas, boletas y notas de venta (NC restan)</div>
    <h2>1. Ingreso de mercadería</h2>
    ${tabla(['CI', 'Contenedor', 'Producto', 'Lote', 'Fecha ing.', 'Kg', 'Unid.', 'Costo US$/kg', 'Costo total'], ing.map(x => x.t === 'lote'
      ? `<tr><td>${esc(x.ci)}</td><td>${esc(x.cont)}</td><td>${esc(x.l.prod)}</td><td>${esc(x.l.lote)}</td><td>${fechaDMY(x.l.fecha)}</td>${R(x.l.kgIni)}${R(x.l.uIni, 0)}${R(x.l.cu, 4)}${R(x.l.costo)}</tr>`
      : `<tr class="${x.t}"><td colspan="5">${esc(x.txt)}</td>${R(x.kg)}${R(x.u, 0)}${R(x.kg ? x.costo / x.kg : 0, 4)}${R(x.costo)}</tr>`).concat(`<tr class="tot"><td colspan="5">TOTAL INGRESADO</td>${R(T.kgIni)}${R(T.uIni, 0)}${R(T.kgIni ? T.costoIni / T.kgIni : 0, 4)}${R(T.costoIni)}</tr>`), ['', '', '', '', '', 'n', 'n', 'n', 'n'])}
    <h2>2. Ventas por Packing (desglose por lote)</h2>
    ${tabla(['Fecha', 'Nro doc.', 'Packing', 'Cliente', 'Producto', 'Lote', 'Kg', 'Unid.', 'P.U.', 'Importe', 'Costo', 'Margen', '%'], ven.map(x => x.t === 'v'
      ? `<tr><td>${fechaDMY(x.v.fecha)}</td><td>${esc(x.v.doc)}${x.v.dev ? ' (NC)' : ''}</td><td>${esc(x.v.pk)}</td><td>${esc(x.v.cliente)}</td><td>${esc(x.v.prod)}</td><td>${esc(x.v.lote)}</td>${R(x.v.kg)}${R(x.v.u, 0)}${R(x.v.pu, 4)}${R(x.v.imp)}${R(x.v.costo)}${R(x.v.margen)}<td class="n">${pct(x.v.margen, x.v.imp)}</td></tr>`
      : `<tr class="sub"><td colspan="6">${esc(x.txt)}</td>${R(x.kg)}${R(x.u, 0)}${R(x.kg ? x.imp / x.kg : 0, 4)}${R(x.imp)}${R(x.costo)}${R(x.margen)}<td class="n">${pct(x.margen, x.imp)}</td></tr>`).concat(`<tr class="tot"><td colspan="6">TOTAL VENTAS</td>${R(T.kgV)}${R(T.uV, 0)}${R(T.kgV ? T.imp / T.kgV : 0, 4)}${R(T.imp)}${R(T.costoV)}${R(T.margen)}<td class="n">${pct(T.margen, T.imp)}</td></tr>`), ['', '', '', '', '', '', 'n', 'n', 'n', 'n', 'n', 'n', 'n'])}
    <h2>3. Saldos por lote${_agrFam ? ' (por familia)' : ''}</h2>
    ${tabla(['Producto', 'Lote', 'Ingresado kg', 'Vendido kg', 'Saldo kg', 'Ingr. unid.', 'Vend. unid.', 'Saldo unid.', 'Valor saldo'], sal.map(x => x.t === 'l'
      ? `<tr><td>${esc(x.l.prod)}</td><td>${esc(x.l.lote)}</td>${R(x.l.kgIni)}${R(x.l.kgV)}${R(x.l.kgSaldo)}${R(x.l.uIni, 0)}${R(x.l.uV, 0)}${R(x.l.uSaldo, 0)}${R(x.l.kgSaldo * x.l.cu)}</tr>`
      : `<tr class="sub"><td colspan="2">${esc(x.txt)}</td>${R(x.kg)}${R(x.kv)}${R(x.ks)}${R(x.ui, 0)}${R(x.uv, 0)}${R(x.us, 0)}${R(x.val)}</tr>`).concat(`<tr class="tot"><td colspan="2">SALDO FINAL</td>${R(T.kgIni)}${R(T.kgV)}${R(T.kgSaldo)}${R(T.uIni, 0)}${R(T.uV, 0)}${R(T.uSaldo, 0)}${R(T.valSaldo)}</tr>`), ['', '', 'n', 'n', 'n', 'n', 'n', 'n', 'n'])}
    <div class="cierre">
      <div><small>Saldo final</small><b>${n2(T.kgSaldo)} kg · ${n0(T.uSaldo)} unid.</b></div>
      <div><small>Margen / utilidad de la carpeta</small><b class="${T.margen >= 0 ? 'pos' : 'neg'}">${usd(T.margen)}</b></div>
      <div><small>Margen sobre ventas</small><b>${pct(T.margen, T.imp)}</b></div>
    </div></body></html>`
  await pdfHorizontal(html, `Auditoria_ventas_carpeta_${nCar}.pdf`, `${E.nombre} · Auditoría de ventas · Carpeta ${nCar}`)
}

// PDF A4 horizontal: html2canvas + jsPDF; cortes de página solo entre filas, encabezado de tabla repetido.
async function pdfHorizontal(html, archivo, pie) {
  const W = 1123, Hpx = 794
  const ifr = document.createElement('iframe')
  ifr.style.cssText = `position:fixed;left:-10000px;top:0;width:${W}px;height:${Hpx}px;border:0;visibility:hidden;`
  document.body.appendChild(ifr)
  try {
    const doc = ifr.contentDocument; doc.open(); doc.write(html); doc.close()
    doc.body.style.cssText += ';margin:0;padding:30px 36px;background:#fff'
    await new Promise(r => setTimeout(r, 150))
    await Promise.all([...doc.images].map(i => i.complete ? null : new Promise(r => { i.onload = i.onerror = r })))
    const [{ jsPDF }, h2c] = await Promise.all([import('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm'), import('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm')])
    const html2canvas = h2c.default || h2c
    const zv = doc.querySelector('.zv'); if (zv) zv.style.position = 'absolute'
    const alto = Math.ceil(Math.max(...[...doc.body.children].map(el => el.getBoundingClientRect().bottom))) + 30
    const canvas = await html2canvas(doc.body, { scale: 2, backgroundColor: '#fff', useCORS: true, windowWidth: W, height: alto, windowHeight: alto })
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
    const PW = 297, PH = 210, mm = canvas.width / PW, hPag = Math.floor(PH * mm), mTop = Math.round(10 * mm), mBot = Math.round(10 * mm)
    const S = canvas.width / W, pos = el => { const r = el.getBoundingClientRect(); return { t: Math.round(r.top * S), b: Math.round(r.bottom * S) } }
    const cortes = new Set(); doc.querySelectorAll('tr').forEach(tr => cortes.add(pos(tr).b)); doc.querySelectorAll('h2,.cierre').forEach(el => cortes.add(pos(el).t))
    const thds = [...doc.querySelectorAll('thead')].map(t => ({ ...pos(t), fin: pos(t.closest('table')).b }))
    let y = 0, pag = 0
    while (canvas.height - y > 24) {
      const cab = pag > 0 ? thds.find(t => y > t.b && y < t.fin) : null
      const offTop = pag === 0 ? 0 : mTop + (cab ? cab.b - cab.t : 0), util = hPag - offTop - mBot
      let fin = y + util
      if (fin >= canvas.height) fin = canvas.height
      else { const cand = [...cortes].filter(c => c > y + util * 0.3 && c <= fin); if (cand.length) fin = Math.max(...cand) }
      const tr = document.createElement('canvas'); tr.width = canvas.width; tr.height = hPag
      const cx = tr.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, tr.width, tr.height)
      if (cab) cx.drawImage(canvas, 0, cab.t, canvas.width, cab.b - cab.t, 0, mTop, canvas.width, cab.b - cab.t)
      cx.drawImage(canvas, 0, y, canvas.width, fin - y, 0, offTop, canvas.width, fin - y)
      if (pag > 0) pdf.addPage()
      pdf.addImage(tr.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, PW, PH)
      y = fin; pag++
    }
    const n = pdf.getNumberOfPages()
    for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(107, 114, 128); pdf.text(pie, 10, PH - 4.5); pdf.text(`Página ${i} de ${n}`, PW - 10, PH - 4.5, { align: 'right' }) }
    pdf.save(archivo); showToast('PDF descargado ✅', 'success')
  } finally { ifr.remove() }
}
