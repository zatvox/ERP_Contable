// ============================================================================
// shared/filtro-multi.js — Filtro desplegable de selección MÚLTIPLE (2026-12-17)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
// Estándar del ERP para filtrar una columna por varios valores a la vez, al
// costado de los filtros simples de la barra (<select>). Mismo lenguaje visual
// que el "⋮" de columnas: botón chico + panel con checkboxes.
//
//   registrarFiltroMulti('stockCompras', { etiqueta: 'Stock', opciones: [...], onCambio })
//   htmlFiltroMulti('stockCompras')   → HTML para pegar en la barra de filtros
//   selFiltroMulti('stockCompras')    → Set con las claves marcadas (vacío = todas)
//
// Vacío = TODAS (no "ninguna"): así el filtro arranca sin esconder nada y el
// usuario solo marca cuando quiere acotar — mismo criterio que el multiselect
// de Packing en la auditoría de ventas.
const _multi = {}

const _esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function _css() {
  if (document.getElementById('filtro-multi-css')) return
  const st = document.createElement('style')
  st.id = 'filtro-multi-css'
  st.textContent = `
  .fms{position:relative;display:inline-block}
  .fms-pan{position:absolute;left:0;top:100%;z-index:60;min-width:230px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:10px;padding:8px;box-shadow:0 8px 24px rgba(0,0,0,.35);margin-top:4px}
  .fms-act{display:flex;justify-content:space-between;margin:2px 2px 6px;font-size:.75rem}
  .fms-act a{cursor:pointer}
  .fms-lst{max-height:260px;overflow:auto;display:flex;flex-direction:column;gap:2px}
  .fms-lst label{display:flex;align-items:center;justify-content:flex-start;text-align:left;width:100%;margin:0;gap:6px;font-size:.8rem;font-weight:400;padding:4px;border-radius:6px;cursor:pointer;white-space:nowrap}
  .fms-lst label:hover{background:rgba(127,127,127,.15)}
  .fms-lst small{margin-left:auto;color:var(--text-secondary)}`
  document.head.appendChild(st)
}

/** opciones: [{ k, label, conteo? }] — `k` es la clave que devuelve selFiltroMulti. */
export function registrarFiltroMulti(id, { etiqueta, opciones = [], onCambio = null } = {}) {
  _css()
  const previo = _multi[id]
  _multi[id] = { etiqueta, opciones, onCambio, sel: previo?.sel || new Set() }
  // Si una opción desapareció de los datos, su marca se descarta sola.
  const validas = new Set(opciones.map(o => o.k))
  for (const k of [..._multi[id].sel]) if (!validas.has(k)) _multi[id].sel.delete(k)
}

/** Set con las claves marcadas. Vacío —o con TODAS marcadas— significa "sin
 *  filtro": ambas cosas muestran lo mismo, así que `aplicaFiltroMulti` las
 *  trata igual y quien consume no tiene que preguntarse por el caso borde. */
export function selFiltroMulti(id) { return _multi[id]?.sel || new Set() }

/** true si la fila pasa el filtro (sin filtro activo → siempre true). */
export function aplicaFiltroMulti(id, clave) {
  const e = _multi[id]
  if (!e || e.sel.size === 0 || e.sel.size === e.opciones.length) return true
  return e.sel.has(clave)
}

export function htmlFiltroMulti(id) {
  const e = _multi[id]
  if (!e) return ''
  const n = e.sel.size
  const txt = n === 0 ? 'Todos' : (n === 1 ? (e.opciones.find(o => o.k === [...e.sel][0])?.label || '1') : `${n} seleccionados`)
  return `<span class="fms" id="fms-${id}">
    <button type="button" class="btn btn-secondary btn-small" onclick="window._fmsToggle('${id}')" title="Filtrar ${_esc(e.etiqueta)} por uno o varios valores">${_esc(e.etiqueta)}: ${_esc(txt)} ▾</button>
    <div class="fms-pan" id="fms-pan-${id}" hidden>
      <div class="fms-act"><a onclick="window._fmsTodos('${id}', true)">Marcar todos</a><a onclick="window._fmsTodos('${id}', false)">Quitar todos</a></div>
      <div class="fms-lst">${e.opciones.map(o => `<label><input type="checkbox" value="${_esc(o.k)}" ${e.sel.has(o.k) ? 'checked' : ''} onchange="window._fmsSet('${id}', this.value, this.checked)"> ${_esc(o.label)}${o.conteo != null ? ` <small>${o.conteo}</small>` : ''}</label>`).join('')}</div>
    </div>
  </span>`
}

window._fmsToggle = function (id) {
  const pan = document.getElementById(`fms-pan-${id}`)
  if (!pan) return
  const abriendo = pan.hidden
  document.querySelectorAll('.fms-pan').forEach(p => { p.hidden = true })
  pan.hidden = !abriendo
}

window._fmsSet = function (id, k, marcado) {
  const e = _multi[id]; if (!e) return
  if (marcado) e.sel.add(k); else e.sel.delete(k)
  _repintar(id)
  e.onCambio?.()
}

window._fmsTodos = function (id, marcar) {
  const e = _multi[id]; if (!e) return
  e.sel.clear()
  if (marcar) for (const o of e.opciones) e.sel.add(o.k)
  _repintar(id)
  e.onCambio?.()
}

// La barra de filtros es HTML estático de la página (no se re-renderiza con la
// tabla), así que el botón y los checkboxes se repintan a mano. Se conserva el
// panel abierto para poder marcar varias opciones seguidas.
function _repintar(id) {
  const span = document.getElementById(`fms-${id}`)
  if (!span) return
  const abierto = !document.getElementById(`fms-pan-${id}`)?.hidden
  span.outerHTML = htmlFiltroMulti(id)
  if (abierto) { const pan = document.getElementById(`fms-pan-${id}`); if (pan) pan.hidden = false }
}

// Cierra cualquier panel abierto al hacer clic fuera — un solo listener global.
if (!window._fmsOutsideListener) {
  window._fmsOutsideListener = true
  document.addEventListener('click', (ev) => {
    document.querySelectorAll('.fms').forEach(w => {
      if (!w.contains(ev.target)) { const p = w.querySelector('.fms-pan'); if (p) p.hidden = true }
    })
  })
}
