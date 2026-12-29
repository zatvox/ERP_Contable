// ============================================================================
// costeo-imprimir.js — Imprimir la HOJA DE COSTEO de una carpeta (PDF y/o Excel), para gerencia.
//  · 1 hoja de costeo A4 vertical POR CADA CI (datos del proveedor + secciones 1–6 + costo contable y comercial lado a lado).
//  · Luego, hojas de seguimiento: observaciones/alertas, cronograma de pagos, documentos y firmas.
//  · Empresa = la de la CARPETA (carpeta.empresa_id) → logo, razón social, RUC y colores de esa empresa;
//    el tema (Moderno/Clásico/…) es el de «Formato de reportes» de esa empresa.
// Datos: datosImpresionCosteo() (hoja-costeo.js) = exactamente lo que muestra la hoja en pantalla.
// ============================================================================
import { datosImpresionCosteo } from './hoja-costeo.js?v=37'
import { observacionesDatos } from './observaciones-carpeta.js?v=37'
import { emisorPDF, _esc as esc } from '../shared/pdf-documento.js?v=37'
import { temaPDF, cargarExcelJS } from '../shared/reporte-estilo.js?v=37'
import { empresaTrabajo } from '../empresa.js?v=37'
import { getCurrentUser } from '../auth-supabase.js?v=37'
import { fechaDMY, formatNumber, showToast } from '../helpers.js?v=37'

const num = v => parseFloat(v) || 0
const n2 = v => formatNumber(num(v), 2)
const n3 = v => formatNumber(num(v), 3)
const dash = '—'
const usd = v => '$ ' + n2(v)
const sol = v => 'S/ ' + n2(v)
const hoy = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` }
const PREF = 'zv_imprimir_costeo'
const SEV = { critica: ['🔴', 'Crítica', '#dc2626'], alerta: ['🟠', 'Revisar', '#d97706'], info: ['🔵', 'Aviso', '#2563eb'], ok: ['🟢', 'Registrado', '#059669'] }
const plano = h => { const t = document.createElement('textarea'); t.innerHTML = String(h ?? '').replace(/<[^>]+>/g, ''); return t.value.replace(/\s+/g, ' ').trim() }

// ─── Modal ───────────────────────────────────────────────────────────────────
function css() {
  if (document.getElementById('cpCss')) return
  const s = document.createElement('style'); s.id = 'cpCss'
  s.textContent = `
  .cp-ov{position:fixed;inset:0;z-index:4000;background:rgba(2,6,23,.62);display:flex;align-items:center;justify-content:center;padding:18px;backdrop-filter:blur(2px)}
  .cp-m{background:var(--bg-secondary,#1e293b);color:var(--text-primary,#e5e7eb);border:1px solid var(--border-color,#334155);border-radius:16px;width:min(640px,100%);max-height:92vh;display:flex;flex-direction:column;box-shadow:0 24px 70px rgba(0,0,0,.5)}
  .cp-h{display:flex;justify-content:space-between;gap:12px;padding:18px 22px 12px;border-bottom:1px solid var(--border-color,#334155)}
  .cp-h h3{margin:0;font-size:1.15rem}.cp-h p{margin:2px 0 0;color:var(--text-secondary,#94a3b8);font-size:.85rem}
  .cp-x{background:none;border:0;color:var(--text-secondary,#94a3b8);font-size:1.5rem;cursor:pointer;line-height:1}
  .cp-b{padding:14px 22px;overflow:auto;flex:1}
  .cp-g{margin:12px 0 6px;font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--text-secondary,#94a3b8);font-weight:700}
  .cp-emp{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border-color,#334155);border-radius:12px;background:var(--bg-tertiary,rgba(15,23,42,.35))}
  .cp-emp i{width:12px;height:12px;border-radius:50%;flex:none}
  .cp-seg{display:inline-flex;border:1px solid var(--border-color,#334155);border-radius:999px;overflow:hidden}
  .cp-seg button{border:0;background:transparent;color:var(--text-secondary,#94a3b8);padding:7px 16px;cursor:pointer;font-weight:600;font-size:.86rem}
  .cp-seg button.on{background:#2563eb;color:#fff}
  .cp-i{display:flex;gap:10px;align-items:flex-start;padding:9px 12px;border:1px solid var(--border-color,#334155);border-radius:12px;margin-bottom:7px;cursor:pointer;background:var(--bg-tertiary,rgba(15,23,42,.35))}
  .cp-i.on{border-color:#3b82f6;background:color-mix(in srgb,#3b82f6 11%,transparent)}
  .cp-i input{margin-top:3px;width:17px;height:17px;accent-color:#3b82f6;flex:none}
  .cp-t{font-weight:700;font-size:.92rem}.cp-d{font-size:.8rem;color:var(--text-secondary,#94a3b8);margin-top:1px;line-height:1.35}
  .cp-f{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 22px;border-top:1px solid var(--border-color,#334155)}
  .cp-f small{color:var(--text-secondary,#94a3b8)}
  .cp-btn{border:1px solid var(--border-color,#334155);background:var(--bg-tertiary,#0f172a);color:inherit;border-radius:10px;padding:9px 16px;cursor:pointer;font-weight:600}
  .cp-btn.p{background:#2563eb;border-color:#2563eb;color:#fff}.cp-btn:disabled{opacity:.6;cursor:wait}`
  document.head.appendChild(s)
}

export async function abrirImprimirCosteo() {
  const carpeta = window.carpetaActual
  if (!carpeta) return showToast('Primero elige una carpeta', 'warning')
  css(); document.getElementById('cpOv')?.remove()
  let pref = {}; try { pref = JSON.parse(localStorage.getItem(PREF) || '{}') } catch { pref = {} }
  const empId = carpeta.empresa_id ?? empresaTrabajo()?.id ?? null
  const E = await emisorPDF({ empresa_id: empId }).catch(() => null)
  const cis = (window.hcUltimo?.d?.cis || []).slice()
  const sel = new Set(pref.sel || ['costeo', 'obs', 'cron', 'docs', 'firmas'])
  let fmt = pref.fmt || 'pdf'
  const ciSel = new Set(cis.map(c => c.id))
  const ITEMS = [
    ['costeo', '📊', 'Hoja de costeo (datos del proveedor + secciones 1–6 + costo contable y comercial)', 'Una hoja A4 por cada CI, ajustada a una sola página.'],
    ['obs', '🔎', 'Observaciones y alertas', 'Críticas, a revisar y avisos de la carpeta (2da hoja).'],
    ['cron', '🗓️', 'Cronograma de pagos al proveedor', 'Anticipo → CI → Embarque → Saldo, más los pagos realizados.'],
    ['docs', '📎', 'Documentos de la carpeta', 'Qué documentos están registrados y cuáles faltan.'],
    ['firmas', '✍️', 'Firmas: Elaborado / Revisado / Aprobado', 'Bloque de firmas para gerencia al final.']
  ]
  const ov = document.createElement('div'); ov.className = 'cp-ov'; ov.id = 'cpOv'
  ov.innerHTML = `<div class="cp-m" role="dialog" aria-label="Imprimir hoja de costeo">
    <div class="cp-h"><div><h3>🖨️ Imprimir hoja de costeo</h3><p>Carpeta ${esc(carpeta.numero_carpeta)} · A4 vertical</p></div><button class="cp-x" type="button" aria-label="Cerrar">×</button></div>
    <div class="cp-b">
      <div class="cp-g">Empresa del documento</div>
      <div class="cp-emp"><i style="background:${esc(E?.color || '#2f6db5')}"></i><div><b>${esc(E?.nombre || '—')}</b><div class="cp-d">${E?.ruc ? 'RUC ' + esc(E.ruc) + ' · ' : ''}la de la carpeta (logo, datos y colores)</div></div></div>
      <div class="cp-g">Formato</div>
      <div class="cp-seg" id="cpFmt">${[['pdf', '📄 PDF'], ['xlsx', '📗 Excel'], ['ambos', 'PDF + Excel']].map(([k, t]) => `<button type="button" data-f="${k}" class="${fmt === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="cp-g">Qué incluir</div>
      ${ITEMS.map(([k, ico, t, d]) => `<label class="cp-i ${sel.has(k) ? 'on' : ''}" data-k="${k}"><input type="checkbox" ${sel.has(k) ? 'checked' : ''}><span style="font-size:1.2rem">${ico}</span><span style="flex:1"><div class="cp-t">${t}</div><div class="cp-d">${d}</div></span></label>`).join('')}
      ${cis.length > 1 ? `<div class="cp-g">Commercial Invoice a imprimir (${cis.length} CI en esta carpeta)</div>${cis.map((c, i) => `<label class="cp-i on" data-ci="${c.id}"><input type="checkbox" checked><span style="flex:1"><div class="cp-t">CI ${i + 1} · ${esc(c.invoice_number)}</div><div class="cp-d">${esc(carpeta.numero_carpeta ? 'Carpeta ' + carpeta.numero_carpeta : '')}</div></span></label>`).join('')}` : ''}
      <label class="cp-i ${pref.info ? 'on' : ''}" data-info style="margin-top:10px"><input type="checkbox" ${pref.info ? 'checked' : ''}><span style="flex:1"><div class="cp-t">Incluir avisos informativos 🔵 y conclusiones 🟢</div><div class="cp-d">Por defecto solo salen las alertas críticas y a revisar.</div></span></label>
    </div>
    <div class="cp-f"><small id="cpCuenta"></small><div style="display:flex;gap:8px"><button class="cp-btn" type="button" data-c>Cancelar</button><button class="cp-btn p" type="button" id="cpGo">🖨️ Generar</button></div></div></div>`
  document.body.appendChild(ov)
  const $ = s => ov.querySelector(s)
  const cerrar = () => ov.remove()
  const upd = () => { $('#cpGo').disabled = sel.size === 0 || !ciSel.size; $('#cpCuenta').textContent = `${sel.size} sección(es)` }
  ov.querySelectorAll('.cp-i[data-k]').forEach(l => l.addEventListener('click', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); const k = l.dataset.k; sel.has(k) ? sel.delete(k) : sel.add(k); l.classList.toggle('on', sel.has(k)); l.querySelector('input').checked = sel.has(k); upd() }))
  ov.querySelectorAll('.cp-i[data-ci]').forEach(l => l.addEventListener('click', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); const k = Number(l.dataset.ci); ciSel.has(k) ? ciSel.delete(k) : ciSel.add(k); l.classList.toggle('on', ciSel.has(k)); l.querySelector('input').checked = ciSel.has(k); upd() }))
  const li = $('.cp-i[data-info]'); li.addEventListener('click', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); const on = !li.classList.contains('on'); li.classList.toggle('on', on); li.querySelector('input').checked = on })
  ov.querySelectorAll('#cpFmt button').forEach(b => b.addEventListener('click', () => { fmt = b.dataset.f; ov.querySelectorAll('#cpFmt button').forEach(x => x.classList.toggle('on', x === b)) }))
  $('.cp-x').addEventListener('click', cerrar); $('[data-c]').addEventListener('click', cerrar)
  ov.addEventListener('mousedown', e => { if (e.target === ov) cerrar() })
  upd()
  $('#cpGo').addEventListener('click', async () => {
    const opc = { sel: [...sel], fmt, info: li.classList.contains('on'), ci: [...ciSel] }
    try { localStorage.setItem(PREF, JSON.stringify({ sel: opc.sel, fmt, info: opc.info })) } catch { /* sin almacenamiento */ }
    const b = $('#cpGo'); b.disabled = true; b.textContent = '⏳ Generando…'
    try { await generarCosteo(carpeta, empId, opc); cerrar() } catch (e) { console.error('imprimir costeo', e); showToast('No se pudo generar: ' + (e.message || e), 'danger'); b.disabled = false; b.textContent = '🖨️ Generar' }
  })
}
window.abrirImprimirCosteo = abrirImprimirCosteo

// ─── Modelo ──────────────────────────────────────────────────────────────────
async function generarCosteo(carpeta, empId, opc) {
  const todas = await datosImpresionCosteo(carpeta)
  const hojas = todas.filter(h => !h.ci || opc.ci.includes(h.ci.id) || opc.ci.length === 0)
  if (!hojas.length) throw new Error('No hay datos de costeo para imprimir')
  const [E, T, u] = await Promise.all([emisorPDF({ empresa_id: empId }), temaPDF(empId), Promise.resolve(getCurrentUser?.())])
  const ctx = { carpeta, E, est: T.est, P: T.P, hojas, opc, sel: new Set(opc.sel), usuario: u?.nombre || u?.email || '', multi: todas.length > 1 }
  ctx.obs = new Map(hojas.map(h => [h, observacionesDatos(h.d).filter(f => !f.resuelta && (opc.info || f.sev === 'critica' || f.sev === 'alerta') && (f.sev !== 'ok' || opc.info))]))
  const base = `Costeo_Carpeta_${String(carpeta.numero_carpeta).replace(/[^\w-]+/g, '_')}`
  if (opc.fmt === 'pdf' || opc.fmt === 'ambos') await descargarPDF(ctx, base + '.pdf')
  if (opc.fmt === 'xlsx' || opc.fmt === 'ambos') await descargarExcel(ctx, base + '.xlsx')
}

const etiquetaCI = (h, ctx) => h.ci ? `CI ${ctx.hojas.length > 1 || ctx.multi ? (ctx.hojas.indexOf(h) + 1) + ' · ' : ''}${h.ci.invoice_number}` : 'Sin CI (estimado según la Proforma)'

/** Todos los datos de la cabecera «Datos del proveedor y embarque», ya en texto. */
function datosProveedor(h) {
  const { d, r } = h, ci = d.ci, pi = d.pi, dam = d.dam, bls = d.bls || [], mon = pi?.currency || 'USD'
  const arts = r.art.slice(0, 4).map(a => a.nombre + (a.partida ? ` · ${a.partida}` : ''))
  if (r.art.length > 4) arts.push(`… y ${r.art.length - 4} más`)
  const bl = bls[0]
  return [
    ['Proveedor', d.proveedor?.nombre || dash],
    ['Producto y subpartida', arts.length ? arts : [dash]],
    ['Proforma (PI)', pi ? `${pi.numero_proforma_proveedor || pi.numero || ''} · ${fechaDMY(pi.fecha)} · ${mon} ${n2(pi.total_oc)}${pi.incoterm ? ' · ' + pi.incoterm : ''}` : dash],
    ['Commercial Invoice', ci ? `${ci.invoice_number} · ${fechaDMY(ci.fecha)} · ${mon} ${n2(ci.valor_total_final_ci)}` : dash],
    ['Términos', [ci?.terminos_delivery || pi?.incoterm, ci?.terminos_payment].filter(Boolean).join(' · ') || dash],
    ['Embarque y origen', [ci?.puerto_embarque || pi?.puerto_embarque, ci?.pais_origen || pi?.pais_origen].filter(Boolean).join(' → ') || dash],
    ['DAM', dam ? `${dam.numero_dam} · ${fechaDMY(dam.fecha_dam)}${dam.modalidad_despacho ? ' · ' + dam.modalidad_despacho : ''}` : dash],
    ['Canal aduanero', dam?.canal_aduanero ? String(dam.canal_aduanero).toUpperCase() : dash],
    ['Bill of Lading', bls.length ? [...new Set(bls.map(b => b.nro_bill_lading))].join(' · ') + ((d.contenedores || []).length ? ` · ${d.contenedores.length} cont.` : '') : dash],
    ['Naviera / embarque / ETA', bl ? [bl.naviera, bl.fecha ? 'emb. ' + fechaDMY(bl.fecha) : '', bl.fecha_eta ? 'ETA ' + fechaDMY(bl.fecha_eta) : ''].filter(Boolean).join(' · ') || dash : dash],
    ['Agente aduanero', d.liq?.agente_nombre || dash],
    ['T.C. (venta SUNAT, DAM)', h.tc ? n3(h.tc) : 'sin DAM']
  ]
}

/** Las tablas del costeo como DATOS (las usan el PDF y el Excel): una sola fuente. */
function modeloCosteo(h) {
  const { d, r, tc } = h
  const totKg = r.art.reduce((t, a) => t + a.kg, 0)
  const artV = h.fam || r.art   // con «Agrupar por familia» activo en la hoja: una fila por familia (sus productos van dentro)
  const nomA = a => a.esFam ? `Familia · ${a.nombre} (${a.hijos.length} productos)` : a.nombre
  const s1 = { filas: artV.map(a => ({ nombre: nomA(a), partida: a.esFam ? '' : a.partida, esFam: !!a.esFam, unit: a.unit, kg: a.kg, fob: a.fobUsd, fobPenUnit: a.fobPenUnit })), totKg, totFob: r.fobUsd }
  const s2 = [['Fob', r.fobUsd, r.fobPen], ['Flete', r.fleteUsd || null, r.fleteUsd && tc ? r.fleteUsd * tc : null], ['Seguro', r.seguroUsd || null, r.seguroUsd && tc ? r.seguroUsd * tc : null], ['CIF (base imponible)', r.cifUsd, r.cifPen]]
  const tr = h.trib
  const totOrig = tr.filas.reduce((t, x) => t + x.original, 0), totAdj = tr.filas.reduce((t, x) => t + x.ajuste, 0) + tr.intUsd, totPen = tr.filas.reduce((t, x) => t + x.pen, 0) + tr.intPen
  const s3 = { filas: tr.filas, intUsd: tr.intUsd, intPen: tr.intPen, totOrig, totAdj, totTot: totOrig + totAdj, totPen, percep: tr.percep }
  const sum = (arr, f) => arr.reduce((t, c) => t + f(c), 0)
  const s4 = { filas: h.locales, tUsd: sum(h.locales, c => c.usd), tIgvU: sum(h.locales, c => c.igvUsd), tPen: sum(h.locales, c => c.pen), tIgvP: sum(h.locales, c => c.igvPen) }
  const s5 = { filas: h.financ, tUsd: sum(h.financ, c => c.usd), tPen: sum(h.financ, c => c.pen) }
  const hayFactor = r.fdUsd != null && r.art.length && !r.estimado && (r.locales.length || r.financ.length || r.trib.length)
  const fd = hayFactor ? [
    ['Contable (NIC 2)', 'S/', r.numPenC, r.fobPen, r.fdPenC], ['Contable (NIC 2)', '$', r.numUsdC, r.fobUsd, r.fdUsdC],
    ['Comercial (gerencia)', 'S/', r.numPen, r.fobPen, r.fdPen], ['Comercial (gerencia)', '$', r.numUsd, r.fobUsd, r.fdUsd]] : null
  const s6 = hayFactor ? artV.map(a => ({ nombre: nomA(a), esFam: !!a.esFam, unit: a.unit, fobPenUnit: a.fobPenUnit, cPen: a.fobPenUnit != null && r.fdPenC != null ? a.fobPenUnit * r.fdPenC : null, cUsd: a.unit * r.fdUsdC, mPen: a.fobPenUnit != null && r.fdPen != null ? a.fobPenUnit * r.fdPen : null, mUsd: a.unit * r.fdUsd })) : null
  const kpis = [
    ['FOB', usd(r.fobUsd), r.fobPen != null ? sol(r.fobPen) : ''],
    ['CIF (base imponible)', usd(r.cifUsd), r.cifPen != null ? sol(r.cifPen) : ''],
    ['Costo comercial', hayFactor ? usd(r.numUsd) : dash, hayFactor && r.numPen != null ? sol(r.numPen) : ''],
    ['Costo contable', hayFactor ? usd(r.numUsdC) : dash, hayFactor && r.numPenC != null ? sol(r.numPenC) : ''],
    ['Factor comercial / contable', hayFactor ? `${n3(r.fdUsd)} / ${n3(r.fdUsdC)}` : dash, hayFactor ? 'F.D. en US$' : 'aún sin costos']
  ]
  return { s1, s2, s3, s4, s5, fd, s6, kpis, hayFactor, pagos: h.pagosProv }
}

// ─── PDF ─────────────────────────────────────────────────────────────────────
const cel = (v, cls = '') => `<td${cls ? ` class="${cls}"` : ''}>${v}</td>`
function tbl(cols, rows, { foot = [], head2 = '' } = {}) {
  const th = cols.map(c => `<th class="${c.l ? 'l' : ''}" ${c.w ? `style="width:${c.w}"` : ''}>${c.h}</th>`).join('')
  const tr = (r, cls = '') => `<tr class="${cls}">${r.map((v, i) => `<td class="${cols[i]?.l ? 'l' : ''}">${v}</td>`).join('')}</tr>`
  return `<table><thead>${head2}<tr>${th}</tr></thead><tbody>${rows.map(r => tr(r)).join('')}${foot.map(r => tr(r, 'tot')).join('')}</tbody></table>`
}
const sec = (t, cuerpo, ex = '') => `<div class="sec"><h4>${t}</h4>${cuerpo}${ex}</div>`

function htmlCabecera(ctx, titulo, sub) {
  const E = ctx.E
  const logo = E.logo ? `<img src="${esc(E.logo)}" crossorigin="anonymous" style="height:${Math.min(E.logoAlto || 46, 54)}px; max-width:150px; object-fit:contain;" onerror="this.outerHTML='<span class=&quot;lgt&quot;>${esc(E.corto || '')}</span>'">` : `<span class="lgt">${esc(E.corto || E.nombre)}</span>`
  return `<div class="hd"><div class="lg">${logo}</div>
    <div class="em"><b>${esc(E.nombre)}</b>${E.ruc ? `<br>RUC ${esc(E.ruc)}` : ''}${E.direccion ? `<br>${esc(E.direccion)}` : ''}</div>
    <div class="tt"><div class="t1">${esc(titulo)}</div><div class="t2">${esc(sub)}</div><div class="t3">Emitido el ${hoy()}${ctx.usuario ? ' · ' + esc(ctx.usuario) : ''}</div></div></div>`
}

function paginaCosteo(h, ctx) {
  const m = modeloCosteo(h), { r, d } = h
  const kv = datosProveedor(h)
  const estCol = h.estado.cod === 'completo' ? '#059669' : h.estado.cod === 'estimado' ? '#2563eb' : '#d97706'
  const datos = `<div class="kv">${kv.map(([k, v]) => `<div class="k${k === 'Producto y subpartida' || k === 'Proveedor' ? ' w' : ''}"><span>${esc(k)}</span><b>${Array.isArray(v) ? v.map(esc).join('<br>') : esc(v)}</b></div>`).join('')}</div>`
  const kp = `<div class="kp">${m.kpis.map(([t, a, b]) => `<div><span>${esc(t)}</span><b>${esc(a)}</b><i>${esc(b)}</i></div>`).join('')}</div>`
  const s1 = sec('1.- Descripción', tbl(
    [{ h: 'Descripción', l: 1 }, { h: 'FOB unit. US$' }, { h: 'Cantidad kg' }, { h: 'FOB US$' }, { h: 'FOB unit. S/' }],
    m.s1.filas.map(a => [(a.esFam ? '<b>' + esc(a.nombre) + '</b>' : esc(a.nombre)) + (a.partida ? ` <small>· ${esc(a.partida)}</small>` : ''), n3(a.unit), n2(a.kg), usd(a.fob), a.fobPenUnit != null ? n3(a.fobPenUnit) : dash]),
    { foot: [['TOTAL', '', n2(m.s1.totKg), usd(m.s1.totFob), '']] }))
  const pagosF = m.pagos.map(p => [`${esc(p.lbl)} <small>${fechaDMY(p.fecha)} · T.C. ${n3(p.tc)}</small>`, usd(p.usd), sol(p.pen)])
  const s2 = sec('2.- Valor de aduana (OMC)', tbl([{ h: 'Concepto', l: 1 }, { h: 'Dólares' }, { h: 'Soles' + (h.tc ? ` (T.C. ${n3(h.tc)})` : '') }],
    [...m.s2.slice(0, 3).map(([t, u, p]) => [t, u != null ? usd(u) : dash, p != null ? sol(p) : dash]), ...pagosF], { foot: [[m.s2[3][0], usd(m.s2[3][1]), m.s2[3][2] != null ? sol(m.s2[3][2]) : dash]] }))
  const t3 = m.s3
  const s3 = sec('3.- Tributos de despacho', !(t3.filas.length || t3.intUsd || t3.percep) ? '<div class="vacio">Sin registros (aún no hay DAM / tributos)</div>' : tbl([{ h: 'Derechos e impuestos', l: 1 }, { h: 'DAM original $' }, { h: 'Ajuste $' }, { h: 'Total $' }, { h: 'Soles' }],
    [...t3.filas.map(t => [esc(t.nombre), usd(t.original), t.ajuste ? '+ ' + usd(t.ajuste) : dash, usd(t.total), t.pen ? sol(t.pen) : dash]),
      ...(t3.intUsd ? [['Intereses de la liquidación', dash, '+ ' + usd(t3.intUsd), usd(t3.intUsd), sol(t3.intPen)]] : []),
      ...(t3.percep ? [[`Percepción IGV <small>(anticipo, se recupera)</small>`, t3.percep.original ? usd(t3.percep.original) : dash, t3.percep.ajuste ? usd(t3.percep.ajuste) : dash, usd(t3.percep.usd), t3.percep.pen ? sol(t3.percep.pen) : dash]] : [])],
    { foot: t3.filas.length ? [['Total pagado a Aduanas', usd(t3.totOrig), t3.totAdj ? '+ ' + usd(t3.totAdj) : dash, usd(t3.totTot), sol(t3.totPen)]] : [] }))
  const g = m.s4
  const gl = g.filas.map(c => [esc(c.concepto) + (c.enSoles ? ' <small>(S/)</small>' : '') + (c.porRevisar ? ' ⚠' : ''), esc(c.doc) || dash, c.fecha ? fechaDMY(c.fecha) : dash, n3(c.tc), usd(c.usd), usd(c.igvUsd), sol(c.pen), sol(c.igvPen), usd(c.usd + c.igvUsd), sol(c.pen + c.igvPen)])
  const s4 = sec('4.- Gastos de cadena local', g.filas.length ? tbl([{ h: 'Concepto', l: 1 }, { h: 'N° doc.' }, { h: 'Fecha' }, { h: 'T.C.' }, { h: 'Costo $' }, { h: 'IGV $' }, { h: 'Costo S/' }, { h: 'IGV S/' }, { h: 'Total $' }, { h: 'Total S/' }], gl,
    { foot: [['TOTAL', '', '', '', usd(g.tUsd), usd(g.tIgvU), sol(g.tPen), sol(g.tIgvP), usd(g.tUsd + g.tIgvU), sol(g.tPen + g.tIgvP)]] }) : '<div class="vacio">Sin registros</div>')
  const f = m.s5
  const s5 = sec('5.- Gastos financieros', f.filas.length ? tbl([{ h: 'Concepto', l: 1 }, { h: 'N° doc.' }, { h: 'Fecha' }, { h: 'T.C.' }, { h: 'Costo $' }, { h: 'Costo S/' }],
    f.filas.map(c => [esc(c.concepto) + (c.porRevisar ? ' ⚠' : ''), esc(c.doc) || dash, c.fecha ? fechaDMY(c.fecha) : dash, n3(c.tc), usd(c.usd), sol(c.pen)]),
    { foot: [['TOTAL', '', '', '', usd(f.tUsd), sol(f.tPen)]] }) : '<div class="vacio">Sin registros</div>')
  const fdT = m.fd ? sec('6.- Factor de distribución', tbl([{ h: 'Costo', l: 1 }, { h: 'Mon.' }, { h: 'Numerador' }, { h: 'FOB' }, { h: 'F.D.' }],
    m.fd.map(([t, mo, nu, fob, fdv]) => [t, mo, nu != null ? (mo === '$' ? usd(nu) : sol(nu)) : dash, fob != null ? (mo === '$' ? usd(fob) : sol(fob)) : dash, fdv != null ? `<b>${n3(fdv)}</b>` : dash])))
    : sec('6.- Factor de distribución', '<div class="vacio">Aún no hay costos suficientes para calcular el factor.</div>')
  const head2 = `<tr class="g2"><th class="l"></th><th colspan="2">FOB unitario</th><th colspan="2" class="c">Costo contable (NIC 2)</th><th colspan="2" class="m">Costo comercial (gerencia)</th></tr>`
  const s6 = m.s6 ? sec('Costo Perú por artículo (por kg)', tbl([{ h: 'Artículo', l: 1 }, { h: 'US$' }, { h: 'S/' }, { h: 'S/' }, { h: 'US$' }, { h: 'S/' }, { h: 'US$' }],
    m.s6.map(a => [a.esFam ? '<b>' + esc(a.nombre) + '</b>' : esc(a.nombre), n3(a.unit), a.fobPenUnit != null ? n3(a.fobPenUnit) : dash, a.cPen != null ? `<b>${sol(a.cPen)}</b>` : dash, `<b>${usd(a.cUsd)}</b>`, a.mPen != null ? `<b>${sol(a.mPen)}</b>` : dash, `<b>${usd(a.mUsd)}</b>`]), { head2 })
    + `<div class="nota">Contable (NIC 2): CIF + lo que forma parte del costo del inventario; sin IGV, IPM, percepción ni gastos financieros. Comercial: CIF + todo lo pagado que se considera costo.</div>`) : ''
  const nota = ctx.multi ? `<div class="nota">Carpeta con ${ctx.hojas.length > 1 || ctx.multi ? 'varios CI' : ''}: los gastos de la carpeta se toman tal como están registrados en la carpeta (igual que en la hoja en pantalla).</div>` : ''
  return `<div class="pg" data-fit="1"><div class="in">
    ${htmlCabecera(ctx, 'COSTEO DE IMPORTACIÓN', `Carpeta ${ctx.carpeta.numero_carpeta} · ${etiquetaCI(h, ctx)}`)}
    <div class="est" style="--c:${estCol}"><i></i>${esc(h.estado.txt)}</div>
    ${kp}${datos}
    ${s1}
    <div class="row"><div style="flex:4">${s2}</div><div style="flex:6">${s3}</div></div>
    ${s4}
    <div class="row"><div style="flex:5.4">${s5}</div><div style="flex:4.6">${fdT}</div></div>
    ${s6}${nota}
  </div></div>`
}

function paginaSeguimiento(ctx) {
  const { sel, hojas } = ctx
  const h0 = hojas[0]
  let cuerpo = ''
  if (sel.has('obs')) {
    // fusiona las observaciones de todos los CI (las iguales se muestran una sola vez)
    const visto = new Map()
    for (const h of hojas) for (const f of ctx.obs.get(h) || []) { const k = f.sev + '|' + f.tit + '|' + f.det; if (!visto.has(k)) visto.set(k, { ...f, cis: [] }); visto.get(k).cis.push(h.ci ? h.ci.invoice_number : '') }
    const orden = ['critica', 'alerta', 'info', 'ok']
    const lista = [...visto.values()].sort((a, b) => orden.indexOf(a.sev) - orden.indexOf(b.sev))
    const filas = lista.map(f => `<tr><td class="c"><span class="sv" style="--c:${(SEV[f.sev] || SEV.info)[2]}">${(SEV[f.sev] || SEV.info)[0]} ${(SEV[f.sev] || SEV.info)[1]}</span></td><td class="l"><b>${esc(f.tit)}</b>${f.cat ? ` <small>${esc(f.cat)}</small>` : ''}${f.det ? `<div class="det">${esc(f.det)}</div>` : ''}${hojas.length > 1 && f.cis.length < hojas.length ? `<div class="det">Aplica a: CI ${esc(f.cis.join(', '))}</div>` : ''}</td></tr>`)
    const cuenta = ['critica', 'alerta', 'info'].map(s => [s, lista.filter(f => f.sev === s).length]).filter(x => x[1]).map(([s, n]) => `<span class="sv" style="--c:${SEV[s][2]}">${SEV[s][0]} ${n} ${SEV[s][1]}</span>`).join(' ')
    cuerpo += sec('Observaciones y alertas', filas.length ? `<div class="cnt">${cuenta}</div><table class="obs"><tbody>${filas.join('')}</tbody></table>` : '<div class="vacio ok">Sin alertas: los datos registrados no muestran incongruencias.</div>')
  }
  if (sel.has('cron')) {
    for (const h of hojas) {
      const c = h.cr; if (!c) continue
      const est = { pagado: ['Pagado', '#059669'], parcial: ['Parcial', '#d97706'], vencido: ['Vencido', '#dc2626'], pendiente: ['Pendiente', '#6b7280'], hecho: ['Embarcado', '#059669'], estimado: ['Estimado', '#2563eb'] }
      const chip = k => `<span class="sv" style="--c:${est[k][1]}">${est[k][0]}</span>`
      const mo = (v) => `${c.mon} ${n2(v)}`
      const pasos = [
        ['💳 Anticipo ' + n2(c.pct) + '%', mo(c.antEsp), c.antFecha ? `Pagado ${fechaDMY(c.antFecha)}${c.antPag ? ' · ' + mo(c.antPag) : ''}` : (c.antLimite ? `Límite ${fechaDMY(c.antLimite)}` : 'Sin plazo en la PI'), chip(c.antEstado)],
        ['🧾 Commercial Invoice', c.tieneCI ? mo(c.ciTotal) : 'Por registrar', c.tieneCI ? `${c.ciNum} · ${fechaDMY(c.ciFecha)}` : '', chip(c.tieneCI ? 'pagado' : 'pendiente')],
        ['🚢 Embarque', c.embFecha ? fechaDMY(c.embFecha) : '—', c.embReal ? 'Fecha real del B/L' : (c.embEst ? `Estimada: ${c.base} + ${c.diasEmb} días` : ''), chip(c.embReal ? 'hecho' : 'estimado')],
        ['🏁 Saldo ' + n2(c.salPct) + '%', mo(c.salEsp), c.salPag ? `Pagado ${mo(c.salPag)}` : (c.salLimite ? `${c.salProyectado ? 'Vence aprox.' : 'Vence'} ${fechaDMY(c.salLimite)}` : 'Sin plazo en la PI'), chip(c.salEstado)]]
      const pg = h.pagosProv.length ? tbl([{ h: 'Pago', l: 1 }, { h: 'Fecha' }, { h: 'T.C.' }, { h: 'US$' }, { h: 'S/' }, { h: 'Operación' }], h.pagosProv.map(p => [esc(p.lbl), fechaDMY(p.fecha), n3(p.tc), usd(p.usd), sol(p.pen), esc(p.operacion) || dash])) : ''
      cuerpo += sec(`Cronograma de pagos al proveedor${hojas.length > 1 && h.ci ? ' · CI ' + esc(h.ci.invoice_number) : ''}`, `<div class="pasos">${pasos.map(p => `<div><span>${p[0]}</span><b>${esc(p[1])}</b><i>${esc(p[2])}</i>${p[3]}</div>`).join('')}</div>${pg}`)
    }
  }
  if (sel.has('docs')) {
    for (const h of hojas) {
      const ok = h.slots.filter(s => s.hecho).length
      cuerpo += sec(`Documentos de la carpeta${hojas.length > 1 && h.ci ? ' · CI ' + esc(h.ci.invoice_number) : ''} <small>· ${ok} de ${h.slots.length} tipos registrados</small>`,
        `<div class="docs">${h.slots.map(s => `<div class="dc ${s.hecho ? 'ok' : s.opcional ? 'op' : 'no'}"><span>${s.hecho ? '✔' : s.opcional ? '○' : '✖'}</span><div><b>${esc(s.tit)}</b>${s.sub || s.pago ? `<i>${esc([plano(s.sub), s.pago].filter(Boolean).join(' · '))}</i>` : ''}</div></div>`).join('')}</div>`)
    }
  }
  if (sel.has('firmas')) {
    cuerpo += `<div class="sec"><div class="firmas">${['Elaborado por', 'Revisado por', 'Aprobado por (Gerencia)'].map((t, i) => `<div><div class="ln"></div><b>${t}</b><i>${i === 0 && ctx.usuario ? esc(ctx.usuario) : 'Nombre y fecha'}</i></div>`).join('')}</div></div>`
  }
  if (!cuerpo) return ''
  return `<div class="pg libre"><div class="in">${htmlCabecera(ctx, 'SEGUIMIENTO DE LA CARPETA', `Carpeta ${ctx.carpeta.numero_carpeta} · observaciones y control`)}${cuerpo}</div></div>`
}

function cssPDF(ctx) {
  const P = ctx.P, fu = ctx.est.fuente || 'Calibri'
  return `*{box-sizing:border-box}body{margin:0;font-family:'${fu}',Calibri,Arial,sans-serif;color:#111827;background:#fff}
  .pg{width:794px;height:1123px;position:relative;background:#fff;overflow:hidden;padding:24px 30px 0;font-size:10px}.pg.libre{height:auto;min-height:1123px;padding-bottom:44px}
  .in{width:100%}small{font-weight:400;color:#6b7280;font-size:.9em}
  .hd{display:flex;align-items:center;gap:14px;border-bottom:3px solid ${P.titulo};padding-bottom:.6em}
  .lg{flex:none;display:flex;align-items:center}.lgt{display:inline-flex;align-items:center;padding:.4em 1em;border-radius:8px;background:${P.titulo};color:#fff;font-weight:800;letter-spacing:2px;font-size:1.6em}
  .em{flex:1;font-size:.95em;line-height:1.4;color:#374151}.em b{font-size:1.25em;color:#111827}
  .tt{flex:none;text-align:right}.t1{font-size:1.75em;font-weight:800;color:${P.titulo};letter-spacing:.3px;line-height:1.1}.t2{font-size:1.1em;font-weight:700;margin-top:.15em}.t3{font-size:.85em;color:#6b7280;margin-top:.15em}
  .est{margin:.6em 0 .5em;font-size:.95em;font-weight:700;color:var(--c);display:flex;align-items:center;gap:.5em}.est i{width:.7em;height:.7em;border-radius:50%;background:var(--c);display:inline-block}
  .kp{display:flex;gap:.6em;margin-bottom:.6em}.kp>div{flex:1;border:1px solid ${P.borde};border-top:3px solid ${P.titulo};border-radius:6px;padding:.4em .7em;background:${P.subBg}}
  .kp span{display:block;font-size:.8em;text-transform:uppercase;letter-spacing:.04em;color:#4b5563;font-weight:700}.kp b{display:block;font-size:1.35em;line-height:1.25}.kp i{display:block;font-size:.95em;color:#374151;font-style:normal;min-height:1.1em}
  .kv{display:grid;grid-template-columns:repeat(3,1fr);gap:0;border:1px solid ${P.borde};border-radius:6px;overflow:hidden}
  .kv .k{padding:.3em .7em;border-bottom:1px solid ${P.borde};border-right:1px solid ${P.borde};line-height:1.3;min-width:0}.kv .k.w{grid-column:span 3}
  .kv span{display:block;font-size:.78em;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:700}.kv b{font-weight:600;font-size:1em;word-break:break-word}
  .sec{margin-top:.65em}.sec h4{margin:0 0 .2em;font-size:1.02em;color:${P.grupoTx};background:${P.grupoBg};padding:.28em .6em;border-left:4px solid ${P.titulo};border-radius:2px}
  .row{display:flex;gap:.9em}.row>div{min-width:0}
  table{width:100%;border-collapse:collapse}th{background:${P.cabBg};color:${P.cabTx};font-size:.85em;text-transform:uppercase;padding:.28em .45em;text-align:right;border:1px solid ${P.borde};line-height:1.15}
  td{padding:.24em .45em;border:1px solid ${P.borde};text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}td.l,th.l{text-align:left;white-space:normal}
  tbody tr:nth-child(even) td{background:${P.cebra}}tr.tot td{background:${P.totBg};color:${P.totTx};font-weight:800}
  tr.g2 th{background:${P.grupoBg};color:${P.grupoTx};text-align:center}tr.g2 th.c{background:#dbeafe;color:#1e3a8a}tr.g2 th.m{background:#dcfce7;color:#14532d}
  .vacio{padding:.7em;text-align:center;color:#6b7280;border:1px dashed ${P.borde};border-radius:6px}.vacio.ok{color:#047857;border-color:#6ee7b7;background:#ecfdf5}
  .nota{margin-top:.35em;font-size:.82em;color:#6b7280;line-height:1.35}
  .sv{display:inline-block;font-size:.85em;font-weight:700;color:var(--c);border:1px solid var(--c);border-radius:999px;padding:.05em .6em;white-space:nowrap}
  .cnt{display:flex;gap:.5em;margin:.2em 0 .4em}table.obs td{text-align:left;white-space:normal;vertical-align:top;border-color:#e5e7eb}table.obs td.c{width:1%;white-space:nowrap}.det{color:#4b5563;font-size:.92em;margin-top:.1em}
  .pasos{display:grid;grid-template-columns:repeat(4,1fr);gap:.5em;margin-bottom:.5em}.pasos>div{border:1px solid ${P.borde};border-radius:6px;padding:.4em .6em;background:${P.subBg}}.pasos span{display:block;font-weight:700;font-size:.92em}.pasos b{display:block;font-size:1.25em;margin:.1em 0}.pasos i{display:block;font-style:normal;font-size:.85em;color:#4b5563;margin-bottom:.25em}
  .docs{display:grid;grid-template-columns:repeat(3,1fr);gap:.35em .6em}.dc{display:flex;gap:.5em;align-items:flex-start;border:1px solid #e5e7eb;border-radius:6px;padding:.3em .5em}.dc>span{font-weight:800;width:1.2em;flex:none}.dc.ok>span{color:#059669}.dc.no>span{color:#dc2626}.dc.op>span{color:#9ca3af}.dc.no{border-color:#fca5a5;background:#fef2f2}
  .dc b{display:block;font-size:.95em}.dc i{display:block;font-style:normal;font-size:.8em;color:#6b7280;line-height:1.25}
  .firmas{display:grid;grid-template-columns:repeat(3,1fr);gap:2.5em;margin-top:5em}.firmas .ln{border-top:1.5px solid #111827;margin-bottom:.35em}.firmas b{display:block;text-align:center}.firmas i{display:block;text-align:center;color:#6b7280;font-style:normal;font-size:.9em}`
}

async function descargarPDF(ctx, nombre) {
  const paginas = ctx.sel.has('costeo') ? ctx.hojas.map(h => paginaCosteo(h, ctx)) : []
  const seg = paginaSeguimiento(ctx); if (seg) paginas.push(seg)
  if (!paginas.length) throw new Error('Nada que imprimir')
  const ifr = document.createElement('iframe')
  ifr.style.cssText = 'position:fixed; left:-10000px; top:0; width:794px; height:1123px; border:0; visibility:hidden;'
  document.body.appendChild(ifr)
  try {
    const doc = ifr.contentDocument
    doc.open(); doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>${cssPDF(ctx)}</style></head><body>${paginas.join('')}</body></html>`); doc.close()
    await new Promise(r => setTimeout(r, 150))
    await Promise.all([...doc.images].map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r })))
    // Ajuste a UNA hoja: la letra baja hasta que todo entra (mínimo legible 6.6 px)
    for (const pg of doc.querySelectorAll('.pg[data-fit]')) {
      const inn = pg.querySelector('.in'); let fs = 12.4
      pg.style.fontSize = fs + 'px'
      while (inn.getBoundingClientRect().height > 1123 - 24 - 42 && fs > 6.6) { fs -= 0.2; pg.style.fontSize = fs + 'px' }
      if (inn.getBoundingClientRect().height > 1123 - 24 - 42) { pg.classList.add('libre'); pg.style.fontSize = '7.4px' }   // carpeta enorme: sigue en una 2da hoja (nunca se recorta)
    }
    const [{ jsPDF }, h2c] = await Promise.all([import('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm'), import('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/+esm')])
    const html2canvas = h2c.default || h2c
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
    const W = 210, H = 297
    let nPag = 0
    for (const pg of doc.querySelectorAll('.pg')) {
      const alto = Math.ceil(pg.classList.contains('libre') ? Math.max(1123, pg.querySelector('.in').getBoundingClientRect().height + 24 + 44) : 1123)
      const canvas = await html2canvas(pg, { scale: 2, backgroundColor: '#ffffff', useCORS: true, windowWidth: 794, width: 794, height: alto, windowHeight: alto })
      const hPag = Math.round(canvas.width * H / W)   // alto de una A4 en px de canvas
      for (let y = 0; y < canvas.height - 8; y += hPag) {
        const trozo = document.createElement('canvas'); trozo.width = canvas.width; trozo.height = hPag
        const c2 = trozo.getContext('2d'); c2.fillStyle = '#fff'; c2.fillRect(0, 0, trozo.width, trozo.height)
        c2.drawImage(canvas, 0, y, canvas.width, Math.min(hPag, canvas.height - y), 0, 0, canvas.width, Math.min(hPag, canvas.height - y))
        if (nPag > 0) pdf.addPage()
        pdf.addImage(trozo.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, W, H); nPag++
      }
    }
    const n = pdf.getNumberOfPages()
    for (let i = 1; i <= n; i++) {
      pdf.setPage(i); pdf.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(107, 114, 128)
      pdf.text(`${ctx.E.nombre} · Carpeta ${ctx.carpeta.numero_carpeta}`, 10.6, H - 4.5)
      pdf.text(`Página ${i} de ${n}`, W - 10.6, H - 4.5, { align: 'right' })
      pdf.setFont('helvetica', 'italic').setFontSize(7).setTextColor(17, 24, 39); pdf.text('by: ZV', W - 10.6, 6, { align: 'right' })
    }
    pdf.save(nombre)
    showToast('PDF descargado ✅', 'success')
  } finally { ifr.remove() }
}

// ─── Excel ───────────────────────────────────────────────────────────────────
const argb = hex => 'FF' + String(hex || '#000000').replace('#', '').toUpperCase()
const fill = hex => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) } })
const NCOL = 14
async function logoB64(url) {
  try { const r = await fetch(url); if (!r.ok) return null; const b = await r.blob(); const ext = /png/i.test(b.type) ? 'png' : /jpe?g/i.test(b.type) ? 'jpeg' : null; if (!ext) return null
    return { b64: await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(b) }), ext } } catch { return null }
}
class Hoja {
  constructor(wb, ctx, nombre, fit1) {
    this.ctx = ctx; this.P = ctx.P; this.est = ctx.est; this.r = 1
    this.ws = wb.addWorksheet(String(nombre).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), { views: [{ showGridLines: false }], pageSetup: { orientation: 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: fit1 ? 1 : 0, margins: { left: .35, right: .35, top: .4, bottom: .5, header: .2, footer: .25 } } })
    this.ws.columns = Array.from({ length: NCOL }, () => ({ width: 9.6 }))
    this.f = { name: ctx.est.fuente || 'Calibri', size: Math.min(10, parseInt(ctx.est.tamano) || 10) }
    const b = { style: 'thin', color: { argb: argb(this.P.borde) } }; this.bd = { top: b, left: b, bottom: b, right: b }
  }
  /** celdas = [{v, span, fmt, al, b, bg, fg, wrap}] */
  fila(celdas, { alto = null, tipo = '' } = {}) {
    const ws = this.ws, row = ws.getRow(this.r); let c = 1
    for (const k of celdas) {
      const span = k.span || 1
      if (span > 1) ws.mergeCells(this.r, c, this.r, c + span - 1)
      const cell = row.getCell(c)
      cell.value = k.v === '' || k.v === undefined ? null : k.v
      if (typeof k.v === 'number' && k.fmt) cell.numFmt = k.fmt
      cell.font = { ...this.f, bold: !!k.b || tipo === 'tot' || tipo === 'cab', color: { argb: argb(k.fg || (tipo === 'cab' ? this.P.cabTx : tipo === 'tot' ? this.P.totTx : '#111827')) } }
      cell.alignment = { vertical: 'middle', horizontal: k.al || (typeof k.v === 'number' ? 'right' : 'left'), wrapText: k.wrap !== false }
      const bg = k.bg || (tipo === 'cab' ? this.P.cabBg : tipo === 'tot' ? this.P.totBg : tipo === 'sub' ? this.P.subBg : null)
      for (let j = c; j < c + span; j++) { const x = row.getCell(j); x.border = this.bd; if (bg) x.fill = fill(bg) }
      c += span
    }
    if (alto) row.height = alto
    this.r++
  }
  titulo(txt) { const ws = this.ws; ws.mergeCells(this.r, 1, this.r, NCOL); const c = ws.getCell(this.r, 1); c.value = txt; c.font = { ...this.f, bold: true, color: { argb: argb(this.P.grupoTx) } }; c.fill = fill(this.P.grupoBg); c.border = { left: { style: 'thick', color: { argb: argb(this.P.titulo) } } }; c.alignment = { vertical: 'middle' }; ws.getRow(this.r).height = 17; this.r++ }
  gap(h = 6) { this.ws.getRow(this.r).height = h; this.r++ }
  async cabecera(wb, titulo, sub) {
    const { ws, ctx } = this, E = ctx.E
    let col = 1
    if (this.est.logo !== false && E.logo) { const img = await logoB64(E.logo); if (img) { ws.addImage(wb.addImage({ base64: img.b64, extension: img.ext }), { tl: { col: 0, row: 0 }, ext: { width: 110, height: 46 } }); col = 3 } }
    ws.mergeCells(1, col, 1, 8); ws.mergeCells(2, col, 2, 8); ws.mergeCells(3, col, 3, 8)
    ws.getCell(1, col).value = E.nombre; ws.getCell(1, col).font = { ...this.f, bold: true, size: this.f.size + 3 }
    ws.getCell(2, col).value = [E.ruc ? 'RUC ' + E.ruc : '', E.direccion || ''].filter(Boolean).join(' · '); ws.getCell(2, col).font = { ...this.f, color: { argb: 'FF6B7280' } }
    ws.mergeCells(1, 9, 1, NCOL); ws.mergeCells(2, 9, 2, NCOL); ws.mergeCells(3, 9, 3, NCOL)
    const t = ws.getCell(1, 9); t.value = titulo; t.font = { ...this.f, bold: true, size: this.f.size + 6, color: { argb: argb(this.P.titulo) } }; t.alignment = { horizontal: 'right', vertical: 'middle' }
    const s = ws.getCell(2, 9); s.value = sub; s.font = { ...this.f, bold: true }; s.alignment = { horizontal: 'right' }
    const e = ws.getCell(3, 9); e.value = `Emitido el ${hoy()}${ctx.usuario ? ' · ' + ctx.usuario : ''}`; e.font = { ...this.f, color: { argb: 'FF6B7280' } }; e.alignment = { horizontal: 'right' }
    ws.getRow(1).height = 24; ws.getRow(2).height = 16; ws.getRow(3).height = 16
    for (let j = 1; j <= NCOL; j++) ws.getCell(4, j).border = { top: { style: 'thick', color: { argb: argb(this.P.titulo) } } }
    ws.getRow(4).height = 4; this.r = 5
  }
}
const M = '#,##0.00', M3 = '#,##0.000', USD = '"$" #,##0.00', SOL = '"S/" #,##0.00'

async function hojaCosteoExcel(wb, h, ctx) {
  const H = new Hoja(wb, ctx, `Costeo ${h.ci ? 'CI ' + (ctx.hojas.indexOf(h) + 1) : ''}`.trim(), true)
  await H.cabecera(wb, 'COSTEO DE IMPORTACIÓN', `Carpeta ${ctx.carpeta.numero_carpeta} · ${etiquetaCI(h, ctx)}`)
  const m = modeloCosteo(h)
  H.fila([{ v: h.estado.txt, span: NCOL, b: true, fg: h.estado.cod === 'completo' ? '#047857' : h.estado.cod === 'estimado' ? '#1d4ed8' : '#b45309', wrap: false }]); H.gap(4)
  // KPIs: 5 tarjetas (títulos / valores / soles)
  const sp = [3, 3, 3, 3, 2]
  H.fila(m.kpis.map((k, i) => ({ v: k[0].toUpperCase(), span: sp[i], b: true, bg: ctx.P.subBg, al: 'center' })))
  H.fila(m.kpis.map((k, i) => ({ v: k[1], span: sp[i], b: true, al: 'center' })), { alto: 20 })
  H.fila(m.kpis.map((k, i) => ({ v: k[2], span: sp[i], al: 'center' })))
  H.gap()
  H.titulo('Datos del proveedor y embarque')
  const kv = datosProveedor(h)
  for (let i = 0; i < kv.length; i += 2) {
    const a = kv[i], b = kv[i + 1]
    const va = Array.isArray(a[1]) ? a[1].join('\n') : a[1], vb = b ? (Array.isArray(b[1]) ? b[1].join('\n') : b[1]) : ''
    const lin = Math.max(String(va).split('\n').length, String(vb).split('\n').length, Math.ceil(String(va).length / 38), Math.ceil(String(vb).length / 38))
    H.fila([{ v: a[0], span: 2, b: true, bg: ctx.P.subBg }, { v: va, span: 5 }, { v: b ? b[0] : '', span: 2, b: true, bg: ctx.P.subBg }, { v: vb, span: 5 }], { alto: Math.max(15, lin * 13) })
  }
  H.gap()
  H.titulo('1.- Descripción')
  H.fila([{ v: 'Descripción', span: 6 }, { v: 'FOB unit. US$', span: 2, al: 'right' }, { v: 'Cantidad kg', span: 2, al: 'right' }, { v: 'FOB US$', span: 2, al: 'right' }, { v: 'FOB unit. S/', span: 2, al: 'right' }], { tipo: 'cab', alto: 18 })
  for (const a of m.s1.filas) H.fila([{ v: a.nombre + (a.partida ? ' · ' + a.partida : ''), span: 6 }, { v: a.unit, span: 2, fmt: M3 }, { v: a.kg, span: 2, fmt: M }, { v: a.fob, span: 2, fmt: USD }, { v: a.fobPenUnit != null ? a.fobPenUnit : '', span: 2, fmt: M3 }])
  H.fila([{ v: 'TOTAL', span: 6 }, { v: '', span: 2 }, { v: m.s1.totKg, span: 2, fmt: M }, { v: m.s1.totFob, span: 2, fmt: USD }, { v: '', span: 2 }], { tipo: 'tot' })
  H.gap()
  H.titulo('2.- Valor de aduana (OMC)')
  H.fila([{ v: 'Concepto', span: 8 }, { v: 'Dólares', span: 3, al: 'right' }, { v: 'Soles' + (h.tc ? ` (T.C. ${n3(h.tc)})` : ''), span: 3, al: 'right' }], { tipo: 'cab' })
  m.s2.forEach(([t, u, p], i) => H.fila([{ v: t, span: 8 }, { v: u != null ? u : '', span: 3, fmt: USD }, { v: p != null ? p : '', span: 3, fmt: SOL }], { tipo: i === 3 ? 'tot' : '' }))
  for (const p of m.pagos) H.fila([{ v: `${p.lbl} · ${fechaDMY(p.fecha)} · T.C. ${n3(p.tc)}`, span: 8 }, { v: p.usd, span: 3, fmt: USD }, { v: p.pen, span: 3, fmt: SOL }])
  H.gap()
  H.titulo('3.- Tributos de despacho')
  H.fila([{ v: 'Derechos e impuestos', span: 5 }, { v: 'DAM original $', span: 2, al: 'right' }, { v: 'Ajuste $', span: 2, al: 'right' }, { v: 'Total $', span: 2, al: 'right' }, { v: 'Soles', span: 3, al: 'right' }], { tipo: 'cab' })
  const t3 = m.s3
  for (const t of t3.filas) H.fila([{ v: t.nombre, span: 5 }, { v: t.original, span: 2, fmt: USD }, { v: t.ajuste || '', span: 2, fmt: USD }, { v: t.total, span: 2, fmt: USD }, { v: t.pen || '', span: 3, fmt: SOL }])
  if (t3.intUsd) H.fila([{ v: 'Intereses de la liquidación', span: 5 }, { v: '', span: 2 }, { v: t3.intUsd, span: 2, fmt: USD }, { v: t3.intUsd, span: 2, fmt: USD }, { v: t3.intPen, span: 3, fmt: SOL }])
  if (t3.filas.length) H.fila([{ v: 'Total pagado a Aduanas', span: 5 }, { v: t3.totOrig, span: 2, fmt: USD }, { v: t3.totAdj || '', span: 2, fmt: USD }, { v: t3.totTot, span: 2, fmt: USD }, { v: t3.totPen, span: 3, fmt: SOL }], { tipo: 'tot' })
  if (t3.percep) H.fila([{ v: 'Percepción IGV (anticipo, se recupera)', span: 5 }, { v: t3.percep.original || '', span: 2, fmt: USD }, { v: t3.percep.ajuste || '', span: 2, fmt: USD }, { v: t3.percep.usd, span: 2, fmt: USD }, { v: t3.percep.pen || '', span: 3, fmt: SOL }])
  H.gap()
  H.titulo('4.- Gastos de cadena local')
  if (m.s4.filas.length) {
    H.fila([{ v: 'Concepto', span: 3 }, { v: 'N° doc.', span: 2 }, { v: 'Fecha', al: 'center' }, { v: 'T.C.', al: 'right' }, { v: 'Costo $', al: 'right' }, { v: 'IGV $', al: 'right' }, { v: 'Costo S/', al: 'right' }, { v: 'IGV S/', al: 'right' }, { v: 'Total $', al: 'right' }, { v: 'Total S/', al: 'right' }], { tipo: 'cab' })
    for (const c of m.s4.filas) H.fila([{ v: c.concepto + (c.enSoles ? ' (S/)' : '') + (c.porRevisar ? ' ⚠' : ''), span: 3 }, { v: c.doc, span: 2 }, { v: c.fecha ? fechaDMY(c.fecha) : '', al: 'center' }, { v: c.tc, fmt: M3 }, { v: c.usd, fmt: M }, { v: c.igvUsd, fmt: M }, { v: c.pen, fmt: M }, { v: c.igvPen, fmt: M }, { v: c.usd + c.igvUsd, fmt: M }, { v: c.pen + c.igvPen, fmt: M }], { alto: 15 })
    H.fila([{ v: 'TOTAL', span: 7 }, { v: m.s4.tUsd, fmt: M }, { v: m.s4.tIgvU, fmt: M }, { v: m.s4.tPen, fmt: M }, { v: m.s4.tIgvP, fmt: M }, { v: m.s4.tUsd + m.s4.tIgvU, fmt: M }, { v: m.s4.tPen + m.s4.tIgvP, fmt: M }], { tipo: 'tot' })
  } else H.fila([{ v: 'Sin registros', span: NCOL, al: 'center' }])
  H.gap()
  H.titulo('5.- Gastos financieros')
  if (m.s5.filas.length) {
    H.fila([{ v: 'Concepto', span: 6 }, { v: 'N° doc.', span: 2 }, { v: 'Fecha', al: 'center' }, { v: 'T.C.', al: 'right' }, { v: 'Costo $', span: 2, al: 'right' }, { v: 'Costo S/', span: 2, al: 'right' }], { tipo: 'cab' })
    for (const c of m.s5.filas) H.fila([{ v: c.concepto + (c.porRevisar ? ' ⚠' : ''), span: 6 }, { v: c.doc, span: 2 }, { v: c.fecha ? fechaDMY(c.fecha) : '', al: 'center' }, { v: c.tc, fmt: M3 }, { v: c.usd, span: 2, fmt: USD }, { v: c.pen, span: 2, fmt: SOL }])
    H.fila([{ v: 'TOTAL', span: 10 }, { v: m.s5.tUsd, span: 2, fmt: USD }, { v: m.s5.tPen, span: 2, fmt: SOL }], { tipo: 'tot' })
  } else H.fila([{ v: 'Sin registros', span: NCOL, al: 'center' }])
  H.gap()
  H.titulo('6.- Factor de distribución y costo Perú (contable y comercial)')
  if (m.fd) {
    H.fila([{ v: 'Costo', span: 6 }, { v: 'Moneda', span: 2, al: 'center' }, { v: 'Numerador', span: 2, al: 'right' }, { v: 'FOB', span: 2, al: 'right' }, { v: 'F.D.', span: 2, al: 'right' }], { tipo: 'cab' })
    for (const [t, mo, nu, fob, fdv] of m.fd) H.fila([{ v: t, span: 6 }, { v: mo, span: 2, al: 'center' }, { v: nu != null ? nu : '', span: 2, fmt: mo === '$' ? USD : SOL }, { v: fob != null ? fob : '', span: 2, fmt: mo === '$' ? USD : SOL }, { v: fdv != null ? fdv : '', span: 2, fmt: M3, b: true }])
    H.gap(4)
    H.fila([{ v: '', span: 4 }, { v: 'FOB unitario', span: 2, al: 'center', bg: ctx.P.grupoBg, b: true }, { v: 'Costo contable (NIC 2)', span: 4, al: 'center', bg: '#DBEAFE', fg: '#1E3A8A', b: true }, { v: 'Costo comercial (gerencia)', span: 4, al: 'center', bg: '#DCFCE7', fg: '#14532D', b: true }])
    H.fila([{ v: 'Artículo (por kg)', span: 4 }, { v: 'US$', al: 'right' }, { v: 'S/', al: 'right' }, { v: 'S/', span: 2, al: 'right' }, { v: 'US$', span: 2, al: 'right' }, { v: 'S/', span: 2, al: 'right' }, { v: 'US$', span: 2, al: 'right' }], { tipo: 'cab' })
    for (const a of m.s6) H.fila([{ v: a.nombre, span: 4 }, { v: a.unit, fmt: M3 }, { v: a.fobPenUnit != null ? a.fobPenUnit : '', fmt: M3 }, { v: a.cPen != null ? a.cPen : '', span: 2, fmt: SOL, b: true }, { v: a.cUsd, span: 2, fmt: USD, b: true }, { v: a.mPen != null ? a.mPen : '', span: 2, fmt: SOL, b: true }, { v: a.mUsd, span: 2, fmt: USD, b: true }], { alto: 15 })
  } else H.fila([{ v: 'Aún no hay costos suficientes para calcular el factor.', span: NCOL, al: 'center' }])
  H.ws.headerFooter.oddFooter = `&L${(ctx.E.nombre || '').replace(/&/g, '&&')} · Carpeta ${ctx.carpeta.numero_carpeta}&RPágina &P de &N`
}

async function hojaSeguimientoExcel(wb, ctx) {
  const { sel, hojas } = ctx
  const H = new Hoja(wb, ctx, 'Seguimiento', false)
  await H.cabecera(wb, 'SEGUIMIENTO DE LA CARPETA', `Carpeta ${ctx.carpeta.numero_carpeta} · observaciones y control`)
  let hay = false
  if (sel.has('obs')) {
    hay = true; H.titulo('Observaciones y alertas')
    const visto = new Map()
    for (const h of hojas) for (const f of ctx.obs.get(h) || []) { const k = f.sev + '|' + f.tit + '|' + f.det; if (!visto.has(k)) visto.set(k, { ...f, cis: [] }); visto.get(k).cis.push(h.ci ? h.ci.invoice_number : '') }
    const orden = ['critica', 'alerta', 'info', 'ok']
    const lista = [...visto.values()].sort((a, b) => orden.indexOf(a.sev) - orden.indexOf(b.sev))
    H.fila([{ v: 'Gravedad', span: 2 }, { v: 'Hallazgo', span: 5 }, { v: 'Detalle', span: 7 }], { tipo: 'cab' })
    if (!lista.length) H.fila([{ v: 'Sin alertas: los datos registrados no muestran incongruencias.', span: NCOL, fg: '#047857' }])
    for (const f of lista) { const s = SEV[f.sev] || SEV.info; const det = f.det + (hojas.length > 1 && f.cis.length < hojas.length ? ` (aplica a CI ${f.cis.join(', ')})` : ''); H.fila([{ v: `${s[0]} ${s[1]}`, span: 2, b: true, fg: s[2] }, { v: f.tit + (f.cat ? ` [${f.cat}]` : ''), span: 5, b: true }, { v: det, span: 7 }], { alto: Math.max(16, Math.ceil(det.length / 62) * 13, Math.ceil(f.tit.length / 40) * 13) }) }
    H.gap(10)
  }
  if (sel.has('cron')) for (const h of hojas) {
    const c = h.cr; if (!c) continue
    hay = true; H.titulo(`Cronograma de pagos al proveedor${hojas.length > 1 && h.ci ? ' · CI ' + h.ci.invoice_number : ''}`)
    const E = { pagado: 'Pagado', parcial: 'Parcial', vencido: 'Vencido', pendiente: 'Pendiente', hecho: 'Embarcado', estimado: 'Estimado' }
    H.fila([{ v: 'Paso', span: 4 }, { v: 'Monto / fecha', span: 3, al: 'right' }, { v: 'Detalle', span: 5 }, { v: 'Estado', span: 2, al: 'center' }], { tipo: 'cab' })
    const mo = v => `${c.mon} ${n2(v)}`
    const filas = [
      [`Anticipo ${n2(c.pct)}%`, mo(c.antEsp), c.antFecha ? `Pagado ${fechaDMY(c.antFecha)}${c.antPag ? ' · ' + mo(c.antPag) : ''}` : (c.antLimite ? `Límite ${fechaDMY(c.antLimite)}` : 'Sin plazo en la PI'), E[c.antEstado]],
      ['Commercial Invoice', c.tieneCI ? mo(c.ciTotal) : 'Por registrar', c.tieneCI ? `${c.ciNum} · ${fechaDMY(c.ciFecha)}` : '', c.tieneCI ? 'Pagado' : 'Pendiente'],
      ['Embarque', c.embFecha ? fechaDMY(c.embFecha) : '—', c.embReal ? 'Fecha real del B/L' : (c.embEst ? `Estimada: ${c.base} + ${c.diasEmb} días` : ''), c.embReal ? 'Embarcado' : 'Estimado'],
      [`Saldo ${n2(c.salPct)}%`, mo(c.salEsp), c.salPag ? `Pagado ${mo(c.salPag)}` : (c.salLimite ? `${c.salProyectado ? 'Vence aprox.' : 'Vence'} ${fechaDMY(c.salLimite)}` : 'Sin plazo en la PI'), E[c.salEstado]]]
    for (const f of filas) H.fila([{ v: f[0], span: 4, b: true }, { v: f[1], span: 3, al: 'right' }, { v: f[2], span: 5 }, { v: f[3], span: 2, al: 'center', b: true }])
    if (h.pagosProv.length) {
      H.gap(4); H.fila([{ v: 'Pago realizado', span: 4 }, { v: 'Fecha', span: 2, al: 'center' }, { v: 'T.C.', span: 1, al: 'right' }, { v: 'US$', span: 2, al: 'right' }, { v: 'S/', span: 2, al: 'right' }, { v: 'Operación', span: 3 }], { tipo: 'cab' })
      for (const p of h.pagosProv) H.fila([{ v: p.lbl, span: 4 }, { v: fechaDMY(p.fecha), span: 2, al: 'center' }, { v: p.tc, span: 1, fmt: M3 }, { v: p.usd, span: 2, fmt: USD }, { v: p.pen, span: 2, fmt: SOL }, { v: p.operacion, span: 3 }])
    }
    H.gap(10)
  }
  if (sel.has('docs')) for (const h of hojas) {
    hay = true; const ok = h.slots.filter(s => s.hecho).length
    H.titulo(`Documentos de la carpeta${hojas.length > 1 && h.ci ? ' · CI ' + h.ci.invoice_number : ''} · ${ok} de ${h.slots.length} tipos registrados`)
    H.fila([{ v: 'Documento', span: 5 }, { v: 'Estado', span: 2, al: 'center' }, { v: 'Detalle', span: 7 }], { tipo: 'cab' })
    for (const s of h.slots) H.fila([{ v: s.tit, span: 5 }, { v: s.hecho ? '✔ Registrado' : s.opcional ? '○ Opcional' : '✖ Falta', span: 2, al: 'center', b: true, fg: s.hecho ? '#047857' : s.opcional ? '#6b7280' : '#b91c1c' }, { v: [plano(s.sub), s.pago].filter(Boolean).join(' · '), span: 7 }])
    H.gap(10)
  }
  if (sel.has('firmas')) {
    hay = true; H.gap(40)
    const ws = H.ws, r0 = H.r
    for (const [i, t] of ['Elaborado por', 'Revisado por', 'Aprobado por (Gerencia)'].entries()) {
      const c0 = 1 + i * 5, c1 = c0 + 3
      ws.mergeCells(r0, c0, r0, c1); ws.mergeCells(r0 + 1, c0, r0 + 1, c1)
      ws.getCell(r0, c0).border = { top: { style: 'medium', color: { argb: 'FF111827' } } }
      for (let j = c0; j <= c1; j++) ws.getCell(r0, j).border = { top: { style: 'medium', color: { argb: 'FF111827' } } }
      ws.getCell(r0, c0).value = t; ws.getCell(r0, c0).font = { ...H.f, bold: true }; ws.getCell(r0, c0).alignment = { horizontal: 'center' }
      ws.getCell(r0 + 1, c0).value = i === 0 && ctx.usuario ? ctx.usuario : 'Nombre y fecha'; ws.getCell(r0 + 1, c0).font = { ...H.f, color: { argb: 'FF6B7280' } }; ws.getCell(r0 + 1, c0).alignment = { horizontal: 'center' }
    }
    H.r += 2
  }
  if (!hay) wb.removeWorksheet(H.ws.id)
  else H.ws.headerFooter.oddFooter = `&L${(ctx.E.nombre || '').replace(/&/g, '&&')} · Carpeta ${ctx.carpeta.numero_carpeta}&RPágina &P de &N`
}

async function descargarExcel(ctx, nombre) {
  const ExcelJS = await cargarExcelJS()
  const wb = new ExcelJS.Workbook(); wb.creator = 'Genko ERP · ZatVox'; wb.created = new Date()
  if (ctx.sel.has('costeo')) for (const h of ctx.hojas) await hojaCosteoExcel(wb, h, ctx)
  await hojaSeguimientoExcel(wb, ctx)
  if (!wb.worksheets.length) throw new Error('Nada que exportar')
  const buf = await wb.xlsx.writeBuffer()
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = nombre
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  showToast('Excel descargado ✅', 'success')
}
