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
import { cargarDatosCarpeta, calcularCarpeta, limpiarCacheHistorial, detalleDeLinea } from '../compras/historial-carpeta.js?v=25'
import { query, supabase, esperarContextoEmpresa } from '../supabase-client.js?v=25'
import { showToast, formatNumber, fechaDMY } from '../helpers.js?v=25'
import { colMenuHtml, columnasAuto } from '../col-menu.js?v=25'
import { emisorPDF, _esc as esc, cssCabeceraPDF, htmlCabeceraPDF } from '../shared/pdf-documento.js?v=25'
import { temaPDF, excelDesdeModelo } from '../shared/reporte-estilo.js?v=25'
import { empresaTrabajo } from '../empresa.js?v=25'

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
  .aud-tbl tfoot td{font-weight:700;border-top:2px solid var(--border-color);background:rgba(59,130,246,.12);padding:6px 8px !important}
  .aud-w{display:inline-block;white-space:normal;max-width:320px;vertical-align:top}
  .aud-tbl tr.grp2 td{background:rgba(59,130,246,.08);font-weight:600}.aud-tbl tr.grp2 td:first-child{padding-left:22px !important}
  .aud-tbl tr.det td:first-child{padding-left:42px !important}
  .aud-arr{display:inline-block;width:16px;height:16px;line-height:14px;padding:0;margin:0 6px 0 0;border:0;background:none;color:var(--text-secondary);cursor:pointer;font-size:.8rem;vertical-align:middle;transition:transform .15s}
  .aud-arr.open{transform:rotate(90deg);color:var(--color-primary,#3b82f6)}
  .aud-todo{margin-left:auto;font-size:.72rem;padding:2px 8px}.aud-h .aud-todo+.col-menu{margin-left:0}
  .aud-ms{position:relative;margin-left:auto}.aud-ms+.aud-todo{margin-left:0}
  .aud-ms-pan{position:absolute;right:0;top:100%;z-index:50;width:280px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:10px;padding:8px;box-shadow:0 8px 24px rgba(0,0,0,.35)}
  .aud-ms-act{display:flex;justify-content:space-between;margin:6px 2px;font-size:.75rem}
  .aud-ms-lst{max-height:260px;overflow:auto;display:flex;flex-direction:column;gap:2px}
  .aud-ms-lst label{display:flex;align-items:center;justify-content:flex-start;text-align:left;width:100%;margin:0;gap:6px;font-size:.78rem;font-weight:400;padding:3px 4px;border-radius:6px;cursor:pointer;white-space:nowrap}.aud-ms-lst label:hover{background:rgba(127,127,127,.15)}
  .aud-ms-lst small{margin-left:auto;color:var(--text-secondary)}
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
  _css(); limpiarCacheHistorial()   // cada vez que se abre el tab se leen datos frescos
  await esperarContextoEmpresa()
  host.innerHTML = '<p style="text-align:center;padding:24px;color:var(--text-secondary);">Calculando auditoría…</p>'
  try {
    _carpetas = ((await query('carpetas_importacion', {})) || []).sort((a, b) => (parseFloat(b.numero_carpeta) || 0) - (parseFloat(a.numero_carpeta) || 0) || b.id - a.id)
    if (!_carpetas.length) { host.innerHTML = '<p style="padding:20px;text-align:center;color:var(--text-secondary);">No hay carpetas de importación en la(s) empresa(s) activa(s).</p>'; return }
    const act = window.carpetaActual?.id
    _sel = _sel && _carpetas.some(c => c.id === _sel) ? _sel : (act && _carpetas.some(c => c.id === act) ? act : _carpetas[0].id)
    await _pintar(host)
  } catch (e) { console.error('auditoría', e); host.innerHTML = '<p style="padding:20px;text-align:center;color:var(--color-danger,#ef4444);">No se pudo calcular la auditoría. Revisa la consola.</p>' }
}

const pl = (n, u, p) => `${n} ${n === 1 ? u : p}`
const tx = (s, min = 110) => `<span class="aud-w" style="min-width:${min}px">${esc(s)}</span>`
const arr = id => `<button type="button" class="aud-arr" data-g="${id}" title="Ver / ocultar el detalle">▸</button>`
let _gid = 0, _G = null
let _pkSel = new Set(), _pkCarpeta = null   // filtro multiselect de Packing (vacío = todos)
// Agrupa para pantalla (y exportación): cada grupo = fila resumen con flecha + detalle oculto
function _gruposPantalla(M) {
  const ing = agrupar(M.lotes, l => l.ci).map(([ci, xs]) => ({ id: 'i' + (++_gid), ci, xs, kg: sumar(xs, 'kgIni'), u: sumar(xs, 'uIni'), costo: sumar(xs, 'costo'), conts: [...new Set(xs.map(l => l.cont))] }))
  const sm = xs => ({ kg: sumar(xs, 'kg'), u: sumar(xs, 'u'), imp: sumar(xs, 'imp'), costo: sumar(xs, 'costo'), margen: sumar(xs, 'margen'), prods: new Set(xs.map(v => v.prod)).size, lotes: new Set(xs.map(v => v.lote)).size })
  const ven = agrupar(M.vts, v => v.pk).map(([pk, xs]) => ({
    id: 'v' + (++_gid), pk, xs, ...sm(xs), fecha: xs[0].fecha, clientes: [...new Set(xs.map(v => v.cliente))],
    docs: agrupar(xs, v => v.doc).map(([doc, ys]) => ({ id: 'd' + (++_gid), doc, xs: ys, ...sm(ys), fecha: ys[0].fecha, cliente: ys[0].cliente }))
  }))
  const sal = agrupar(M.lotes, l => l.fam).sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([fam, xs]) => ({ id: 's' + (++_gid), fam, xs, kg: sumar(xs, 'kgIni'), kv: sumar(xs, 'kgV'), ks: sumar(xs, 'kgSaldo'), ui: sumar(xs, 'uIni'), uv: sumar(xs, 'uV'), us: sumar(xs, 'uSaldo'), val: xs.reduce((a, l) => a + l.kgSaldo * l.cu, 0) }))
  return { ing, ven, sal }
}
const docsTxt = g => g.docs.length === 1 ? g.docs[0].doc : pl(g.docs.length, 'documento', 'documentos')

async function _pintar(host) {
  const carpeta = _carpetas.find(c => c.id === _sel)
  const M = _M = await modeloAuditoria(carpeta)
  const G = _G = _gruposPantalla(M), T = M.T
  if (_pkCarpeta !== _sel) { _pkSel = new Set(); _pkCarpeta = _sel }   // el filtro es por carpeta
  G.venTodos = G.ven
  if (_pkSel.size) G.ven = G.ven.filter(g => _pkSel.has(g.pk))
  const TV = { kg: sumar(G.ven, 'kg'), u: sumar(G.ven, 'u'), imp: sumar(G.ven, 'imp'), costo: sumar(G.ven, 'costo'), margen: sumar(G.ven, 'margen') }   // totales de la sección 2 (según filtro)
  const kpi = (t, v, s) => `<div class="aud-kpi"><small>${t}</small><b>${v}</b>${s ? `<i>${s}</i>` : ''}</div>`
  const N = (v, d = 2) => `<td class="n">${formatNumber(num(v), d)}</td>`
  const MG = v => `<td class="n ${v >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(v)}</td>`
  // 1 · Ingreso (por CI)
  const filasIng = G.ing.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.ci)}</b></td><td>${g.conts.length === 1 ? tx(g.conts[0], 90) : pl(g.conts.length, 'contenedor', 'contenedores')}</td><td>${pl(new Set(g.xs.map(l => l.prod)).size, 'producto', 'productos')}</td><td>${pl(g.xs.length, 'lote', 'lotes')}</td><td></td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.costo / g.kg : 0, 4)}${N(g.costo)}</tr>`
    + g.xs.map(l => `<tr class="det" data-p="${g.id}" hidden><td></td><td>${tx(l.cont, 90)}</td><td>${tx(l.prod, 250)}</td><td>${tx(l.lote, 110)}</td><td>${fechaDMY(l.fecha)}</td>${N(l.kgIni)}${N(l.uIni, 0)}${N(l.cu, 4)}${N(l.costo)}</tr>`).join('')).join('')
  // 2 · Ventas (Packing → Nro de factura → lote)
  const lineaV = (v, p) => `<tr class="det" data-p="${p}" hidden><td>${fechaDMY(v.fecha)}</td><td>${esc(v.doc)}${v.dev ? ' <small class="aud-neg">(NC)</small>' : ''}</td><td>${esc(v.pk)}</td><td>${tx(v.cliente, 200)}</td><td>${tx(v.prod, 250)}</td><td>${tx(v.lote, 110)}</td>${N(v.kg)}${N(v.u, 0)}${N(v.pu, 4)}${N(v.imp)}${N(v.costo)}${MG(v.margen)}<td class="n">${pct(v.margen, v.imp)}</td></tr>`
  const filasVen = G.ven.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}${fechaDMY(g.fecha)}</td><td>${esc(docsTxt(g))}</td><td><b>${esc(g.pk)}</b></td><td>${g.clientes.length === 1 ? tx(g.clientes[0], 200) : pl(g.clientes.length, 'cliente', 'clientes')}</td><td>${pl(g.prods, 'producto', 'productos')}</td><td>${pl(g.lotes, 'lote', 'lotes')}</td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.imp / g.kg : 0, 4)}${N(g.imp)}${N(g.costo)}${MG(g.margen)}<td class="n">${pct(g.margen, g.imp)}</td></tr>`
    + g.docs.map(d => `<tr class="grp2" data-p="${g.id}" data-g="${d.id}" hidden><td>${arr(d.id)}${fechaDMY(d.fecha)}</td><td><b>${esc(d.doc)}</b></td><td>${esc(g.pk)}</td><td>${tx(d.cliente, 200)}</td><td>${pl(d.prods, 'producto', 'productos')}</td><td>${pl(d.lotes, 'lote', 'lotes')}</td>${N(d.kg)}${N(d.u, 0)}${N(d.kg ? d.imp / d.kg : 0, 4)}${N(d.imp)}${N(d.costo)}${MG(d.margen)}<td class="n">${pct(d.margen, d.imp)}</td></tr>`
      + d.xs.map(v => lineaV(v, d.id)).join('')).join('')).join('')
  // 3 · Saldos (por familia, o plano)
  const filaLote = (l, p) => { const dif = Math.abs(l.kgSaldo - l.stockSis) > 0.01
    return `<tr class="${p ? 'det' : ''}" ${p ? `data-p="${p}" hidden` : ''}><td>${tx(l.prod, 250)}</td><td>${tx(l.lote, 110)}</td>${N(l.kgIni)}${N(l.kgV)}<td class="n"><b>${n2(l.kgSaldo)}</b></td>${N(l.uIni, 0)}${N(l.uV, 0)}<td class="n"><b>${n0(l.uSaldo)}</b></td>${N(l.kgSaldo * l.cu)}<td class="n ${dif ? 'aud-warn' : ''}" title="Stock que marca el sistema (kardex)">${n2(l.stockSis)}${dif ? ' ⚠' : ''}</td></tr>` }
  const filasSal = _agrFam
    ? G.sal.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.fam)}</b></td><td>${pl(g.xs.length, 'lote', 'lotes')}</td>${N(g.kg)}${N(g.kv)}<td class="n"><b>${n2(g.ks)}</b></td>${N(g.ui, 0)}${N(g.uv, 0)}<td class="n"><b>${n0(g.us)}</b></td>${N(g.val)}<td></td></tr>` + g.xs.map(l => filaLote(l, g.id)).join('')).join('')
    : M.lotes.map(l => filaLote(l, null)).join('')
  const empty = '<p style="padding:14px;color:var(--text-secondary);">Sin registros.</p>'
  const filtroPk = todos => `<div class="aud-ms" id="audPkMs"><button type="button" class="btn btn-secondary btn-small" id="audPkBtn">Packing: ${_pkSel.size ? pl(_pkSel.size, 'seleccionado', 'seleccionados') : 'Todos'} ▾</button>
      <div class="aud-ms-pan" id="audPkPan" hidden><input type="search" id="audPkQ" class="form-control" placeholder="Buscar packing…" autocomplete="off">
        <div class="aud-ms-act"><a href="#" id="audPkAll">Marcar todos</a><a href="#" id="audPkNone">Quitar todos</a></div>
        <div class="aud-ms-lst">${todos.map(g => `<label data-n="${esc(g.pk.toLowerCase())}"><input type="checkbox" value="${esc(g.pk)}" ${_pkSel.has(g.pk) ? 'checked' : ''}> <b>${esc(g.pk)}</b> <small>${pl(g.docs.length, 'doc', 'docs')} · ${n2(g.kg)} kg</small></label>`).join('')}</div></div></div>`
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
    <div class="aud-wrap">${G.ing.length ? `<table class="aud-tbl" id="aud-tbl-ing">${th('CI', 'Contenedor', 'Producto', 'Lote', 'Fecha ingreso', '+Kg', '+Unid.', '+Costo US$/kg', '+Costo total US$')}<tbody>${filasIng}</tbody><tfoot><tr><td>TOTAL INGRESADO</td><td>${G.ing.reduce((a, g) => a + g.conts.length, 0)} cont.</td><td></td><td>${pl(M.lotes.length, 'lote', 'lotes')}</td><td></td>${N(T.kgIni)}${N(T.uIni, 0)}${N(T.kgIni ? T.costoIni / T.kgIni : 0, 4)}${N(T.costoIni)}</tr></tfoot></table>` : empty}</div>
    <h4 class="aud-h">⬆ 2. Ventas · por Packing y Nro de factura ${filtroPk(G.venTodos)} ${todo('aud-tbl-ven')}${menu('aud_ven', 'audMV')}</h4>
    <div class="aud-wrap">${G.ven.length ? `<table class="aud-tbl" id="aud-tbl-ven">${th('Fecha', 'Nro doc.', 'Packing', 'Cliente', 'Producto', 'Lote', '+Kg', '+Unid.', '+P.U. US$/kg', '+Importe US$', '+Costo US$', '+Margen US$', '+Margen %')}<tbody>${filasVen}</tbody><tfoot><tr><td>TOTAL VENTAS</td><td></td><td>${G.ven.length} packing</td><td></td><td></td><td></td>${N(TV.kg)}${N(TV.u, 0)}${N(TV.kg ? TV.imp / TV.kg : 0, 4)}${N(TV.imp)}${N(TV.costo)}${MG(TV.margen)}<td class="n">${pct(TV.margen, TV.imp)}</td></tr></tfoot></table>` : empty}</div>
    <h4 class="aud-h">▣ 3. Saldos · por familia
      <label style="font-weight:400;font-size:.8rem;display:inline-flex;gap:6px;align-items:center;cursor:pointer;white-space:nowrap;"><input type="checkbox" id="audFam" ${_agrFam ? 'checked' : ''}> Agrupar por familia</label>${_agrFam ? todo('aud-tbl-sal') : ''}${menu('aud_sal', 'audMS')}</h4>
    <div class="aud-wrap">${M.lotes.length ? `<table class="aud-tbl" id="aud-tbl-sal">${th('Producto', 'Lote', '+Ingresado kg', '+Vendido kg', '+Saldo kg', '+Ingresado unid.', '+Vendido unid.', '+Saldo unid.', '+Valor saldo US$', '+Stock sistema kg')}<tbody>${filasSal}</tbody><tfoot><tr><td>SALDO FINAL</td><td>${pl(M.lotes.length, 'lote', 'lotes')}</td>${N(T.kgIni)}${N(T.kgV)}${N(T.kgSaldo)}${N(T.uIni, 0)}${N(T.uV, 0)}${N(T.uSaldo, 0)}${N(T.valSaldo)}<td></td></tr></tfoot></table>` : empty}</div>
    <div class="aud-kpis" style="margin-top:16px">
      ${kpi('Saldo final', `${n2(T.kgSaldo)} kg · ${n0(T.uSaldo)} unid.`, `Valorizado ${usd(T.valSaldo)}`)}
      ${kpi('Margen de la carpeta', mg(T.margen), `Ingresos ${usd(T.imp)} − costo ${usd(T.costoV)}`)}
      ${kpi('Margen %', pct(T.margen, T.imp), `Rentabilidad s/costo ${pct(T.margen, T.costoV)}`)}
    </div>`
  for (const [id, n] of [['aud-tbl-ing', 'aud_ing'], ['aud-tbl-ven', 'aud_ven'], ['aud-tbl-sal', 'aud_sal']]) {
    try { columnasAuto(document.getElementById(id), n, { card: document.createElement('div'), pieAlineado: true }) } catch (_) {}
  }
  // Flechas (viven dentro de la 1ra celda: no agregan altura). Al cerrar un grupo se cierran también sus subgrupos.
  const abrir = (tbl, id, on) => {
    tbl.querySelectorAll(`tr[data-p="${id}"]`).forEach(r => { r.hidden = !on; if (!on && r.dataset.g) abrir(tbl, r.dataset.g, false) })
    tbl.querySelector(`tr[data-g="${id}"] .aud-arr`)?.classList.toggle('open', on)
  }
  host.querySelectorAll('.aud-arr').forEach(b => b.onclick = () => abrir(b.closest('table'), b.dataset.g, !b.classList.contains('open')))
  host.querySelectorAll('.aud-todo').forEach(b => b.onclick = () => {
    const tbl = document.getElementById(b.dataset.t), on = b.dataset.on !== '1'
    tbl.querySelectorAll('tr[data-p]').forEach(r => { r.hidden = !on })
    tbl.querySelectorAll('.aud-arr').forEach(a => a.classList.toggle('open', on))
    b.dataset.on = on ? '1' : '0'; b.textContent = on ? 'Contraer todo' : 'Expandir todo'
  })
  { const pan = document.getElementById('audPkPan'), q = document.getElementById('audPkQ')
    const aplicar = async () => { _pkSel = new Set([...pan.querySelectorAll('input[type=checkbox]:checked')].map(i => i.value)); await _pintar(host); document.getElementById('audPkPan').hidden = false }
    document.getElementById('audPkBtn').onclick = e => { e.stopPropagation(); pan.hidden = !pan.hidden; if (!pan.hidden) q.focus() }
    pan.onclick = e => e.stopPropagation()
    pan.querySelectorAll('input[type=checkbox]').forEach(i => i.onchange = aplicar)
    q.oninput = () => { const t = q.value.trim().toLowerCase(); pan.querySelectorAll('.aud-ms-lst label').forEach(l => { l.hidden = !!t && !l.dataset.n.includes(t) }) }
    document.getElementById('audPkAll').onclick = e => { e.preventDefault(); pan.querySelectorAll('.aud-ms-lst label:not([hidden]) input').forEach(i => { i.checked = true }); aplicar() }
    document.getElementById('audPkNone').onclick = e => { e.preventDefault(); pan.querySelectorAll('input[type=checkbox]').forEach(i => { i.checked = false }); aplicar() }
    if (!window._audPkCierre) { window._audPkCierre = true; document.addEventListener('click', () => { const p = document.getElementById('audPkPan'); if (p) p.hidden = true }) } }
  document.getElementById('audCarpeta').onchange = async e => { _sel = +e.target.value; limpiarCacheHistorial(); await _pintar(host) }   // al elegir carpeta se recalcula solo, con datos frescos
  const top = document.querySelector('.costeo-header-controls'); if (top) top.style.display = 'none'   // el selector de esta pantalla reemplaza al grande de arriba
  document.getElementById('audRec').onclick = async () => { limpiarCacheHistorial(); await _pintar(host) }
  document.getElementById('audFam').onchange = async e => { _agrFam = e.target.checked; try { localStorage.setItem(LS_FAM, _agrFam ? '1' : '0') } catch (_) {}; await _pintar(host) }
  document.getElementById('audPdf').onclick = () => imprimir('pdf').catch(er => { console.error(er); showToast('No se pudo generar el PDF', 'danger') })
  document.getElementById('audXls').onclick = () => imprimir('xls').catch(er => { console.error(er); showToast('No se pudo generar el Excel', 'danger') })
}

// ─── Exportación: respeta la agrupación y lo que está desplegado en pantalla ───
// Cada fila = { k:'g1'|'g2'|'d'|'t', c:[celdas] }; f = formato por columna.
const COLS_ING = [['CI', 't', 16], ['Contenedor', 't', 18], ['Producto', 't', 38], ['Lote', 't', 16], ['Fecha ingreso', 't', 13], ['Kg', 'qty', 12], ['Unid.', 'int', 10], ['Costo US$/kg', 'money4', 13], ['Costo total US$', 'money', 15]]
const COLS_VEN = [['Fecha', 't', 12], ['Nro doc.', 't', 18], ['Packing', 't', 14], ['Cliente', 't', 30], ['Producto', 't', 36], ['Lote', 't', 16], ['Kg', 'qty', 11], ['Unid.', 'int', 9], ['P.U. US$/kg', 'money4', 12], ['Importe US$', 'money', 13], ['Costo US$', 'money', 13], ['Margen US$', 'money', 13], ['Margen %', 'pct', 10]]
const COLS_SAL = [['Producto', 't', 38], ['Lote', 't', 16], ['Ingresado kg', 'qty', 13], ['Vendido kg', 'qty', 13], ['Saldo kg', 'qty', 13], ['Ingresado unid.', 'int', 12], ['Vendido unid.', 'int', 12], ['Saldo unid.', 'int', 12], ['Valor saldo US$', 'money', 14]]
function filasExport(M, abiertos) {
  const G = _G, T = M.T, ab = id => abiertos.has(id), ratio = (m, i) => i ? m / i : 0
  const ing = [], ven = [], sal = []
  for (const g of G.ing) {
    ing.push({ k: 'g1', c: [g.ci, g.conts.length === 1 ? g.conts[0] : pl(g.conts.length, 'contenedor', 'contenedores'), pl(new Set(g.xs.map(l => l.prod)).size, 'producto', 'productos'), pl(g.xs.length, 'lote', 'lotes'), '', g.kg, g.u, g.kg ? g.costo / g.kg : 0, g.costo] })
    if (ab(g.id)) g.xs.forEach(l => ing.push({ k: 'd', c: ['', l.cont, l.prod, l.lote, fechaDMY(l.fecha), l.kgIni, l.uIni, l.cu, l.costo] }))
  }
  ing.push({ k: 't', c: ['TOTAL INGRESADO', '', '', M.lotes.length + ' lotes', '', T.kgIni, T.uIni, T.kgIni ? T.costoIni / T.kgIni : 0, T.costoIni] })
  const lineaV = v => ({ k: 'd', c: [fechaDMY(v.fecha), v.doc + (v.dev ? ' (NC)' : ''), v.pk, v.cliente, v.prod, v.lote, v.kg, v.u, v.pu, v.imp, v.costo, v.margen, ratio(v.margen, v.imp)] })
  for (const g of G.ven) {
    ven.push({ k: 'g1', c: [fechaDMY(g.fecha), docsTxt(g), g.pk, g.clientes.length === 1 ? g.clientes[0] : pl(g.clientes.length, 'cliente', 'clientes'), pl(g.prods, 'producto', 'productos'), pl(g.lotes, 'lote', 'lotes'), g.kg, g.u, g.kg ? g.imp / g.kg : 0, g.imp, g.costo, g.margen, ratio(g.margen, g.imp)] })
    if (!ab(g.id)) continue
    for (const d of g.docs) {
      ven.push({ k: 'g2', c: [fechaDMY(d.fecha), d.doc, g.pk, d.cliente, pl(d.prods, 'producto', 'productos'), pl(d.lotes, 'lote', 'lotes'), d.kg, d.u, d.kg ? d.imp / d.kg : 0, d.imp, d.costo, d.margen, ratio(d.margen, d.imp)] })
      if (ab(d.id)) d.xs.forEach(v => ven.push(lineaV(v)))
    }
  }
  const tv = { kg: sumar(G.ven, 'kg'), u: sumar(G.ven, 'u'), imp: sumar(G.ven, 'imp'), costo: sumar(G.ven, 'costo'), margen: sumar(G.ven, 'margen') }
  ven.push({ k: 't', c: ['TOTAL VENTAS' + (_pkSel.size ? ' (packing filtrados)' : ''), '', G.ven.length + ' packing', '', '', '', tv.kg, tv.u, tv.kg ? tv.imp / tv.kg : 0, tv.imp, tv.costo, tv.margen, ratio(tv.margen, tv.imp)] })
  const lineaS = l => ({ k: 'd', c: [l.prod, l.lote, l.kgIni, l.kgV, l.kgSaldo, l.uIni, l.uV, l.uSaldo, l.kgSaldo * l.cu] })
  if (_agrFam) for (const g of G.sal) {
    sal.push({ k: 'g1', c: [g.fam, pl(g.xs.length, 'lote', 'lotes'), g.kg, g.kv, g.ks, g.ui, g.uv, g.us, g.val] })
    if (ab(g.id)) g.xs.forEach(l => sal.push(lineaS(l)))
  } else M.lotes.forEach(l => sal.push(lineaS(l)))
  sal.push({ k: 't', c: ['SALDO FINAL', M.lotes.length + ' lotes', T.kgIni, T.kgV, T.kgSaldo, T.uIni, T.uV, T.uSaldo, T.valSaldo] })
  return { ing, ven, sal }
}

// ─── Impresión (sin info extra de la carpeta: solo empresa + título + tablas + cierre) ───
async function imprimir(fmt) {
  const M = _M; if (!M || !_G) return
  const empId = M.carpeta.empresa_id ?? empresaTrabajo()?.id
  const nCar = M.carpeta.numero_carpeta ?? M.carpeta.id
  const T = M.T, hoy = new Date().toLocaleDateString('es-PE')
  const abiertos = new Set([...document.querySelectorAll('#contenido-auditoria .aud-arr.open')].map(b => b.dataset.g))
  const F = filasExport(M, abiertos)
  if (fmt === 'xls') {
    const hoja = (nombre, sub, cols, filas, extra = []) => ({ nombre, titulo: `Auditoría de ventas — Carpeta ${nCar}`, subtitulo: sub, empresaId: empId,
      columnas: cols.map(([h, f, w]) => ({ h, w, fmt: f === 't' ? undefined : f })),
      filas: [...filas.map(r => ({ tipo: r.k === 'd' ? 'dato' : r.k === 't' ? 'total' : 'subtotal', v: r.k === 'g2' ? ['   ' + r.c[0], ...r.c.slice(1)] : r.c })), ...extra] })
    await excelDesdeModelo({
      archivo: `Auditoria_ventas_carpeta_${nCar}.xlsx`, empresaId: empId,
      hojas: [
        hoja('Ingresos', '1. Ingreso de mercadería · por CI', COLS_ING, F.ing),
        hoja('Ventas por packing', '2. Ventas · por Packing y Nro de factura (facturas, boletas y notas de venta; NC restan)', COLS_VEN, F.ven),
        hoja('Saldos', `3. Saldos${_agrFam ? ' · por familia' : ' por lote'}`, COLS_SAL, F.sal, [{ tipo: 'total', v: ['MARGEN / UTILIDAD DE LA CARPETA (US$)', '', '', '', '', '', '', '', T.margen] }])
      ]
    })
    showToast('Excel descargado ✅', 'success'); return
  }
  const { P } = await temaPDF(empId)
  const E = await emisorPDF({ empresa_id: empId })
  const C = P.cabBg, CT = P.cabTx
  const fm = { qty: v => formatNumber(num(v), 2), int: v => formatNumber(num(v), 0), money: v => formatNumber(num(v), 2), money4: v => formatNumber(num(v), 4), pct: v => formatNumber(num(v) * 100, 1) + '%' }
  const tabla = (cols, filas) => `<table class="t"><thead><tr>${cols.map(([h, f]) => `<th class="${f === 't' ? '' : 'n'}">${h}</th>`).join('')}</tr></thead><tbody>${filas.map(r => `<tr class="${r.k === 'g1' ? 'sub' : r.k === 'g2' ? 'sub2' : r.k === 't' ? 'tot' : ''}">${r.c.map((v, i) => cols[i][1] === 't' ? `<td>${esc(v)}</td>` : `<td class="n">${v === '' ? '' : fm[cols[i][1]](v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  const html = `<html><head><meta charset="utf-8"><style>
    body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:9.5px;margin:0}
    ${cssCabeceraPDF(C, CT)}
    h2{font-size:12px;margin:14px 0 4px;color:${P.titulo}}
    table.t{width:100%;border-collapse:collapse;margin-bottom:6px}
    .t th{background:${P.cabBg};color:${P.cabTx};padding:4px 5px;font-size:8.5px;text-align:left;text-transform:uppercase}
    .t td{padding:3px 5px;border-bottom:1px solid #e5e7eb}.t .n,.t th.n{text-align:right;white-space:nowrap}
    .t tr.sub td{background:${P.grupoBg};font-weight:bold}.t tr.sub2 td{background:${P.subBg};font-weight:600}.t tr.tot td{background:${P.totBg};color:${P.totTx};font-weight:bold}
    .cierre{display:flex;gap:10px;margin-top:10px}.cierre div{flex:1;border:1.5px solid ${P.cabBg};border-radius:8px;padding:8px 12px}.cierre small{display:block;color:#6b7280;font-size:8px;text-transform:uppercase}.cierre b{font-size:13px}
    .neg{color:#dc2626}.pos{color:#059669}
  </style></head><body>
    ${htmlCabeceraPDF(E, { colorTitulo: P.titulo, titulo: 'AUDITORÍA DE VENTAS', numero: `Carpeta ${nCar}` })}
    <div style="margin:8px 0 0;color:#6b7280;font-size:9px;">Emitido el ${hoy} · cifras en US$ · facturas, boletas y notas de venta (NC restan)</div>
    <h2>1. Ingreso de mercadería · por CI</h2>${tabla(COLS_ING, F.ing)}
    <h2>2. Ventas · por Packing y Nro de factura</h2>${tabla(COLS_VEN, F.ven)}
    <h2>3. Saldos${_agrFam ? ' · por familia' : ' por lote'}</h2>${tabla(COLS_SAL, F.sal)}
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
