const tx = (s, w = 260) => `<span class="aud-t" style="max-width:${w}px" title="${esc(s)}">${esc(s)}</span>`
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
  const filasIng = G.ing.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.ci)}</b></td><td>${g.conts.length === 1 ? tx(g.conts[0], 150) : g.conts.length + ' contenedores'}</td><td>${new Set(g.xs.map(l => l.prod)).size} productos</td><td>${g.xs.length} lotes</td><td></td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.costo / g.kg : 0, 4)}${N(g.costo)}</tr>`
    + g.xs.map(l => `<tr class="det" data-p="${g.id}" hidden><td></td><td>${tx(l.cont, 150)}</td><td>${tx(l.prod)}</td><td>${tx(l.lote, 200)}</td><td>${fechaDMY(l.fecha)}</td>${N(l.kgIni)}${N(l.uIni, 0)}${N(l.cu, 4)}${N(l.costo)}</tr>`).join('')).join('')
  // 2 · Ventas (por Packing)
  const filasVen = G.ven.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}${fechaDMY(g.fecha)}</td><td>${tx(g.docs[0] + (g.docs.length > 1 ? ` +${g.docs.length - 1}` : ''), 170)}</td><td><b>${esc(g.pk)}</b></td><td>${g.clientes.length === 1 ? tx(g.clientes[0], 200) : g.clientes.length + ' clientes'}</td><td>${g.prods} productos</td><td>${g.lotes} lotes</td>${N(g.kg)}${N(g.u, 0)}${N(g.kg ? g.imp / g.kg : 0, 4)}${N(g.imp)}${N(g.costo)}<td class="n ${g.margen >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(g.margen)}</td><td class="n">${pct(g.margen, g.imp)}</td></tr>`
    + g.xs.map(v => `<tr class="det" data-p="${g.id}" hidden><td>${fechaDMY(v.fecha)}</td><td>${esc(v.doc)}${v.dev ? ' <small class="aud-neg">(NC)</small>' : ''}</td><td>${esc(v.pk)}</td><td>${tx(v.cliente, 200)}</td><td>${tx(v.prod)}</td><td>${tx(v.lote, 200)}</td>${N(v.kg)}${N(v.u, 0)}${N(v.pu, 4)}${N(v.imp)}${N(v.costo)}<td class="n ${v.margen >= 0 ? 'aud-pos' : 'aud-neg'}">${n2(v.margen)}</td><td class="n">${pct(v.margen, v.imp)}</td></tr>`).join('')).join('')
  // 3 · Saldos (por familia, o plano)
  const filaLote = (l, p) => { const dif = Math.abs(l.kgSaldo - l.stockSis) > 0.01
    return `<tr class="${p ? 'det' : ''}" ${p ? `data-p="${p}" hidden` : ''}><td>${tx(l.prod)}</td><td>${tx(l.lote, 200)}</td>${N(l.kgIni)}${N(l.kgV)}<td class="n"><b>${n2(l.kgSaldo)}</b></td>${N(l.uIni, 0)}${N(l.uV, 0)}<td class="n"><b>${n0(l.uSaldo)}</b></td>${N(l.kgSaldo * l.cu)}<td class="n ${dif ? 'aud-warn' : ''}" title="Stock que marca el sistema (kardex)">${n2(l.stockSis)}${dif ? ' ⚠' : ''}</td></tr>` }
  const filasSal = _agrFam
    ? G.sal.map(g => `<tr class="grp" data-g="${g.id}"><td>${arr(g.id)}<b>${esc(g.fam)}</b></td><td>${g.xs.length} lotes</td>${N(g.kg)}${N(g.kv)}<td class="n"><b>${n2(g.ks)}</b></td>${N(g.ui, 0)}${N(g.uv, 0)}<td class="n"><b>${n0(g.us)}</b></td>${N(g.val)}<td></td></tr>` + g.xs.map(l => filaLote(l, g.id)).join('')).join('')
    : M.lotes.map(l => filaLote(l, null)).join('')
  const empty = '<p style="padding:14px;color:var(--text-secondary);">Sin registros.</p>'
  const todo = id => `<button type="button" class="btn btn-secondary btn-small aud-todo" data-t="${id}">Expandir todo</button>`
  host.innerHTML = `
    <div class="aud-bar">
      <select id="audCarpeta" class="form-control" style="max-width:360px;">${_carpetas.map(c => `<option value="${c.id}" ${c.id === _sel ? 'selected' : ''}>Carpeta ${esc(c.numero_carpeta ?? c.id)}</option>`).join('')}</select>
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
    <div class="aud-wrap">${G.ing.length ? `<table class="aud-tbl" id="aud-tbl-ing">${th('CI', 'Contenedor', 'Producto', 'Lote', 'Fecha ingreso', '+Kg', '+Unid.', '+Costo US$/kg', '+Costo total US$')}<tbody>${filasIng}</tbody></table>` : empty}</div>
    <h4 class="aud-h">⬆ 2. Ventas · por Packing ${todo('aud-tbl-ven')}${menu('aud_ven', 'audMV')}</h4>
    <div class="aud-wrap">${G.ven.length ? `<table class="aud-tbl" id="aud-tbl-ven">${th('Fecha', 'Nro doc.', 'Packing', 'Cliente', 'Producto', 'Lote', '+Kg', '+Unid.', '+P.U. US$/kg', '+Importe US$', '+Costo US$', '+Margen US$', '+Margen %')}<tbody>${filasVen}</tbody></table>` : empty}</div>
    <h4 class="aud-h">▣ 3. Saldos · por familia
      <label style="font-weight:400;font-size:.8rem;display:inline-flex;gap:6px;align-items:center;cursor:pointer;"><input type="checkbox" id="audFam" ${_agrFam ? 'checked' : ''}> Agrupar por familia</label>${_agrFam ? todo('aud-tbl-sal') : ''}${menu('aud_sal', 'audMS')}</h4>
    <div class="aud-wrap">${M.lotes.length ? `<table class="aud-tbl" id="aud-tbl-sal">${th('Producto', 'Lote', '+Ingresado kg', '+Vendido kg', '+Saldo kg', '+Ingresado unid.', '+Vendido unid.', '+Saldo unid.', '+Valor saldo US$', '+Stock sistema kg')}<tbody>${filasSal}</tbody></table>` : empty}</div>
    <div class="aud-kpis" style="margin-top:16px">
      ${kpi('Saldo final', `${n2(T.kgSaldo)} kg · ${n0(T.uSaldo)} unid.`, `Valorizado ${usd(T.valSaldo)}`)}
      ${kpi('Margen de la carpeta', mg(T.margen), `Ingresos ${usd(T.imp)} − costo ${usd(T.costoV)}`)}
      ${kpi('Margen %', pct(T.margen, T.imp), `Rentabilidad s/costo ${pct(T.margen, T.costoV)}`)}
    </div>`
  for (const [id, n] of [['aud-tbl-ing', 'aud_ing'], ['aud-tbl-ven', 'aud_ven'], ['aud-tbl-sal', 'aud_sal']]) {
    try { columnasAuto(document.getElementById(id), n, { card: document.createElement('div') }) } catch (_) {}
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
  document.getElementById('audRec').onclick = async () => { limpiarCacheHistorial(); await _pintar(host) }
  document.getElementById('audFam').onchange = async e => { _agrFam = e.target.checked; try { localStorage.setItem(LS_FAM, _agrFam ? '1' : '0') } catch (_) {}; await _pintar(host) }
  document.getElementById('audPdf').onclick = () => imprimir('pdf').catch(er => { console.error(er); showToast('No se pudo generar el PDF', 'danger') })
  document.getElementById('audXls').onclick = () => imprimir('xls').catch(er => { console.error(er); showToast('No se pudo generar el Excel', 'danger') })
}

