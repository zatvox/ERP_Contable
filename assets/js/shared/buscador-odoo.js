// ============================================================================
// shared/buscador-odoo.js — Barra de búsqueda con Filtros / Agrupar / Favoritos
// ----------------------------------------------------------------------------
// (2026-12-21) Un solo campo que, al enfocarse, despliega tres columnas al
// estilo Odoo. Reemplaza las filas de <select> sueltos: los filtros activos
// quedan como chips debajo del campo y se quitan con un clic.
//
// El componente NO sabe nada de los datos. Solo administra el ESTADO
// { texto, filtros:[key], grupos:[key] } y avisa con onCambiar(); quien lo usa
// decide qué significa cada key. Así sirve igual para ventas, compras o
// cualquier tabla operativa.
//
// Reglas de combinación (las mismas de Odoo):
//   · Filtros del MISMO grupo  → O   (Facturas o Boletas)
//   · Filtros de grupos distintos → Y (Facturas Y pendientes de cobro)
//   · Agrupar: el orden de clic es el orden de anidamiento.
// ============================================================================
import {
  cargarFavoritos, favoritosEnCache, favoritosEnBD, guardarFavorito,
  actualizarFavorito, borrarFavorito, marcarPorDefecto, favoritoPorDefecto,
  favoritoParecido
} from './buscador-favoritos.js?v=39'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const _reg = new Map()   // id → { cfg, estado, host }

/** Estado actual: { texto, filtros:[key], grupos:[key] }. */
export function estadoBuscador(id) {
  const r = _reg.get(id)
  return r ? { ...r.estado, filtros: [...r.estado.filtros], grupos: [...r.estado.grupos], custF: [...(r.estado.custF || [])], rango: { ...(r.estado.rango || {}) } }
            : { texto: '', filtros: [], grupos: [], custF: [], rango: {} }
}

/**
 * Fija (o quita) un filtro desde fuera del componente, sin disparar onCambiar.
 * Lo usan los tabs que son "la misma tabla con un filtro fijo" — p.ej. Letras
 * por Cobrar vs. por Pagar (2026-12-24).
 * `excluyentes` son las keys que se quitan antes de poner la nueva.
 */
export function fijarFiltro(id, key, excluyentes = []) {
  const r = _reg.get(id)
  if (!r) return false
  r.estado.filtros = r.estado.filtros.filter(k => !excluyentes.includes(k) && k !== key)
  if (key) r.estado.filtros.push(key)
  _pintarChips(id)
  return true
}

/** Aplica los filtros marcados a una lista. `test(fila, key)` → bool. */
export function aplicarFiltros(id, lista, test) {
  const r = _reg.get(id)
  if (!r) return lista
  // Rango de fechas (cfg.rango). Va primero porque es el filtro que más
  // recorta: antes vivía como dos <input type=date> sueltos fuera del
  // buscador en CxP y Compras (2026-12-24).
  const rg = r.estado.rango || {}
  if (r.cfg.rango?.campo && (rg.desde || rg.hasta)) {
    lista = lista.filter(fila => {
      const f = String(r.cfg.rango.campo(fila) || '')
      if (!f) return false
      if (rg.desde && f < rg.desde) return false
      if (rg.hasta && f > rg.hasta) return false
      return true
    })
  }
  // Filtros personalizados (campo = valor): se evalúan con el `valor` que
  // declaró el campo, comparando como texto que contiene.
  const cust = r.estado.custF || []
  if (cust.length) {
    const campos = r.cfg.campos || []
    lista = lista.filter(fila => cust.every(c => {
      const def = campos.find(x => x.key === c.key)
      if (!def?.valor) return true
      return String(def.valor(fila) ?? '').toLowerCase().includes(String(c.valor).toLowerCase())
    }))
  }
  if (!r.estado.filtros.length) return lista
  // Agrupa las keys activas por su grupo lógico para el O / Y.
  const porGrupo = new Map()
  for (const k of r.estado.filtros) {
    const f = r.cfg.filtros.find(x => x.key === k)
    const g = f?.grupo || k
    if (!porGrupo.has(g)) porGrupo.set(g, [])
    porGrupo.get(g).push(k)
  }
  return lista.filter(fila => {
    for (const keys of porGrupo.values()) {
      if (!keys.some(k => test(fila, k))) return false   // Y entre grupos, O dentro
    }
    return true
  })
}

// ── Favoritos ───────────────────────────────────────────────────────────────
// Viven en Supabase (shared/buscador-favoritos.js), compartidos por tenant.
// Aquí solo se lee el caché: el panel se repinta demasiado seguido como para
// consultar la BD en cada repintado.
const _favs = id => favoritosEnCache(id)

// ── Montaje ─────────────────────────────────────────────────────────────────
/**
 * @param {string} hostId  id del contenedor donde se dibuja
 * @param {object} cfg
 *   id          clave para los favoritos
 *   placeholder texto del campo
 *   filtros     [{ key, label, grupo?, sep? }]   sep: separador antes
 *   grupos      [{ key, label }]                 dimensiones agrupables
 *   acciones    [{ label, icono, onclick }]      botones a la derecha (Excel/PDF)
 *   onCambiar   (estado) => void
 */
export function montarBuscadorOdoo(hostId, cfg) {
  const host = document.getElementById(hostId)
  if (!host) return
  const id = cfg.id || hostId
  const prev = _reg.get(id)
  const estado = prev?.estado || { texto: '', filtros: [], grupos: [], custF: [], rango: {} }
  _reg.set(id, { cfg, estado, host, docClick: prev?.docClick, timer: prev?.timer })

  // ── REMONTAJE (2026-12-29) ───────────────────────────────────────────────
  // Las tablas vuelven a llamar aquí cada vez que se repintan, y este
  // `host.innerHTML` destruía el <input> a media escritura: el foco se
  // perdía y había que volver a hacer clic en la barra tras cada letra.
  // Si el buscador ya está montado en este mismo host, NO se reconstruye:
  // solo se refresca lo que depende del estado. El <input> sobrevive, y con
  // él el foco y el cursor.
  if (prev && prev.host === host && host.querySelector(`#bo-input-${id}`)) {
    const inp = document.getElementById(`bo-input-${id}`)
    if (inp && document.activeElement !== inp && inp.value !== estado.texto) inp.value = estado.texto
    _pintarChips(id)
    _sincronizarRango(id)
    const p = document.getElementById(`bo-panel-${id}`)
    if (p && p.style.display === 'block') _pintarPanel(id)
    return
  }

  host.innerHTML = `
    <div class="bo-wrap" id="bo-${id}" style="position:relative;">
      <div style="display:flex; gap:10px; align-items:flex-start; flex-wrap:wrap; padding:12px 16px;">
        <div style="flex:1; min-width:280px; position:relative;">
          <div style="display:flex; align-items:center; gap:6px; border:1px solid var(--border-color); border-radius:var(--radius-md);
                      background:var(--bg-primary); padding:2px 0 2px 10px; overflow:hidden;" id="bo-box-${id}">
            <span style="opacity:.6;">🔍</span>
            <div id="bo-chips-${id}" style="display:flex; gap:4px; flex-wrap:wrap; align-items:center;"></div>
            <input type="text" id="bo-input-${id}" placeholder="${_esc(cfg.placeholder || 'Buscar...')}"
                   autocomplete="off"
                   style="flex:1; min-width:120px; border:0; background:transparent; padding:7px 2px; outline:none;">
            <!-- El panel SOLO se abre desde esta flecha: escribir en la barra
                 no debe taparte la tabla con el desplegable (2026-12-22). -->
            <button type="button" id="bo-toggle-${id}" title="Filtros, agrupaciones y favoritos"
                    style="border:0; border-left:1px solid var(--border-color); background:var(--bg-secondary);
                           cursor:pointer; color:var(--text-primary); padding:6px 11px; margin-left:4px;
                           border-radius:0 var(--radius-md) var(--radius-md) 0; font-size:0.9rem; line-height:1;
                           align-self:stretch; display:flex; align-items:center;">▼</button>
          </div>
          <!-- Ancho al contenido (no al campo): con left/right:0 el panel se
               estiraba a todo el ancho de la tabla y se veía enorme. -->
          <div id="bo-panel-${id}" style="display:none; position:absolute; z-index:60; left:0; margin-top:4px;
               width:max-content; max-width:min(96vw, 820px);
               background:var(--bg-secondary); border:1px solid var(--border-color); border-radius:var(--radius-md);
               box-shadow:0 8px 28px rgba(0,0,0,.35); max-height:70vh; overflow:auto;"></div>
        </div>
        ${cfg.rango ? `
        <!-- El rango vive FUERA del panel (2026-12-29): es el filtro que más
             se usa y abrir el desplegable para cada fecha era lento. -->
        <div style="display:flex; gap:5px; align-items:center;" id="bo-rangobar-${id}">
          <span style="font-size:0.78rem; color:var(--text-secondary); white-space:nowrap;">${_esc(cfg.rango.label || 'Entre')}</span>
          <input type="date" id="bo-rgd-${id}" title="Desde"
                 style="padding:6px 8px; border:1px solid var(--border-color); border-radius:var(--radius-md); background:var(--bg-primary); color:var(--text-primary); font-size:0.82rem;">
          <span style="font-size:0.78rem; color:var(--text-secondary);">a</span>
          <input type="date" id="bo-rgh-${id}" title="Hasta"
                 style="padding:6px 8px; border:1px solid var(--border-color); border-radius:var(--radius-md); background:var(--bg-primary); color:var(--text-primary); font-size:0.82rem;">
          <button type="button" data-bo-crg title="Quitar el rango de fechas"
                  style="border:0; background:transparent; color:var(--text-secondary); cursor:pointer; padding:4px 6px; font-size:0.9rem;">✕</button>
        </div>` : ''}
        <div style="display:flex; gap:8px; align-items:center;" id="bo-acciones-${id}">
          ${(cfg.acciones || []).map((a, i) => `<button type="button" class="btn btn-secondary btn-small" data-bo-acc="${i}">${_esc(a.icono || '')} ${_esc(a.label)}</button>`).join('')}
        </div>
      </div>
    </div>`

  const $ = s => document.getElementById(s)
  const input = $(`bo-input-${id}`), panel = $(`bo-panel-${id}`)

  const cerrar = () => {
    panel.style.display = 'none'
    const b = document.getElementById(`bo-toggle-${id}`); if (b) b.textContent = '▼'
  }
  const abrir = () => { _pintarPanel(id); panel.style.display = 'block' }

  const btn = $(`bo-toggle-${id}`)
  btn.onclick = (e) => {
    e.stopPropagation()
    const abierta = panel.style.display === 'block'
    abierta ? cerrar() : abrir()
    btn.textContent = abierta ? '▼' : '▲'
  }
  // Enfocar la barra es solo para escribir: no abre el panel.
  // Se filtra EN VIVO pero con un respiro de 280 ms desde la última tecla:
  // antes cada letra repintaba la tabla entera, y ese repintado remontaba el
  // buscador y te sacaba del campo. Con el montaje idempotente de arriba el
  // foco ya no se pierde; el retardo evita además recalcular miles de filas
  // en cada pulsación.
  input.oninput = () => {
    estado.texto = input.value
    _pintarChips(id)
    const r = _reg.get(id)
    clearTimeout(r?.timer)
    const t = setTimeout(() => {
      const rr = _reg.get(id)
      rr?.cfg.onCambiar?.(estadoBuscador(id))
    }, 280)
    if (r) r.timer = t
  }
  input.onkeydown = (e) => { if (e.key === 'Escape') { cerrar(); input.blur() } }
  // Un clic fuera cierra el panel (pero no si fue dentro del propio panel).
  // Se guarda la referencia y se quita la anterior: cada montaje añadía un
  // listener nuevo sin soltar el viejo, y con decenas de repintados eso se
  // acumulaba en cientos de listeners sobre `document`.
  const regPrev = _reg.get(id)
  if (regPrev?.docClick) document.removeEventListener('click', regPrev.docClick)
  const docClick = (e) => { if (!$(`bo-${id}`)?.contains(e.target)) cerrar() }
  document.addEventListener('click', docClick)
  const regAhora = _reg.get(id); if (regAhora) regAhora.docClick = docClick
  ;(cfg.acciones || []).forEach((a, i) => {
    host.querySelector(`[data-bo-acc="${i}"]`)?.addEventListener('click', () => a.onclick?.(estadoBuscador(id)))
  })

  // Rango de la barra: `onchange` (no `oninput`) para que no dispare a media
  // fecha, y sin repintar el panel — repintarlo robaría el foco del campo.
  ;['rgd', 'rgh'].forEach(cual => {
    const el = $(`bo-${cual}-${id}`)
    if (!el) return
    el.onchange = () => {
      estado.rango = estado.rango || {}
      estado.rango[cual === 'rgd' ? 'desde' : 'hasta'] = el.value || ''
      _pintarChips(id)
      _reg.get(id)?.cfg.onCambiar?.(estadoBuscador(id))
    }
  })
  host.querySelector('[data-bo-crg]')?.addEventListener('click', () => {
    estado.rango = {}
    _sincronizarRango(id)
    _cambio(id)
  })

  input.value = estado.texto
  _sincronizarRango(id)
  _pintarChips(id)

  // Favoritos: se traen una sola vez por buscador, en segundo plano. El
  // montaje NO espera a la red — la tabla se pinta igual si Supabase tarda.
  if (!prev) {
    cargarFavoritos(id, () => {
      _pintarPanel(id)
      // Vista por defecto: se aplica solo en el primer montaje y solo si el
      // usuario no trae ya filtros puestos (p. ej. el tab que fija un chip).
      const def = favoritoPorDefecto(id)
      const limpio = !estado.filtros.length && !estado.grupos.length &&
                     !estado.texto && !(estado.custF || []).length
      if (def && limpio && !_defAplicado.has(id)) {
        _defAplicado.add(id)
        _aplicarFav(id, estado, def)
      }
    })
  }
}

// Deja los dos <input type=date> de la barra mostrando lo que dice el estado
// (al aplicar un favorito, al limpiar, o tras un remontaje). Nunca toca el
// campo que el usuario tiene enfocado en ese momento.
function _sincronizarRango(id) {
  const r = _reg.get(id); if (!r?.cfg?.rango) return
  const rg = r.estado.rango || {}
  const d = document.getElementById(`bo-rgd-${id}`)
  const h = document.getElementById(`bo-rgh-${id}`)
  if (d && document.activeElement !== d) d.value = rg.desde || ''
  if (h && document.activeElement !== h) h.value = rg.hasta || ''
}

// Una vista por defecto se aplica una vez por sesión y buscador: si se
// reaplicara en cada montaje, pisaría los filtros que el usuario acaba de
// quitar a mano y daría la sensación de que la tabla "no obedece".
const _defAplicado = new Set()

// ── Panel de tres columnas ──────────────────────────────────────────────────
function _pintarPanel(id) {
  const r = _reg.get(id); if (!r) return
  const { cfg, estado } = r
  const panel = document.getElementById(`bo-panel-${id}`)

  // Columnas angostas y con scroll propio: antes cada filtro era una fila
  // ancha y el panel crecía hasta tapar la tabla.
  const col = (titulo, icono, cuerpo, pie = '') => `
    <div style="flex:1 1 180px; min-width:170px; max-width:260px; display:flex; flex-direction:column;">
      <div style="font-size:0.68rem; text-transform:uppercase; letter-spacing:.5px; color:var(--text-secondary);
                  font-weight:700; padding:8px 12px 4px;">${icono} ${_esc(titulo)}</div>
      <div style="overflow:auto; max-height:46vh; padding:0 8px 6px;">${cuerpo}</div>
      ${pie ? `<div style="border-top:1px solid var(--border-color); padding:6px 10px;">${pie}</div>` : ''}
    </div>`

  const item = (activo, label, attrs, extra = '') => `
    <div ${attrs} class="bo-it" style="padding:3px 7px; border-radius:var(--radius-sm); cursor:pointer; font-size:0.82rem;
         display:flex; align-items:center; gap:6px; line-height:1.3;
         ${activo ? 'background:rgba(59,130,246,.16); color:var(--color-info); font-weight:600;' : ''}">
      <span style="width:10px; flex-shrink:0;">${activo ? '✓' : ''}</span>
      <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${_esc(label)}">${_esc(label)}</span>${extra}
    </div>`

  const filtros = (cfg.filtros || []).map(f =>
    (f.sep ? '<div style="height:1px; background:var(--border-color); margin:5px 2px;"></div>' : '') +
    item(estado.filtros.includes(f.key), f.label, `data-bo-f="${_esc(f.key)}"`)
  ).join('')
  // Filtros personalizados añadidos por el usuario (campo = valor)
  const custF = (estado.custF || []).map((c, i) =>
    item(true, `${c.label}: ${c.valor}`, `data-bo-cfx="${i}"`, '<span style="opacity:.6;">✕</span>')).join('')

  const grupos = (cfg.grupos || []).map(g => {
    const i = estado.grupos.indexOf(g.key)
    const orden = i >= 0 ? `<span style="font-size:0.68rem; background:var(--color-info); color:#fff; border-radius:9px; padding:0 5px;">${i + 1}</span>` : ''
    return item(i >= 0, g.label, `data-bo-g="${_esc(g.key)}"`, orden)
  }).join('')

  const favs = _favs(id)
  const favsHtml = (favs.length
    ? favs.map((f, i) => `
        <div style="padding:3px 7px; border-radius:var(--radius-sm); font-size:0.82rem; display:flex; align-items:center; gap:6px;">
          <span data-bo-favdef="${i}" title="${f.por_defecto ? 'Es la vista por defecto de esta tabla — clic para quitarla' : 'Aplicar sola al abrir esta tabla (para todo el equipo)'}"
                style="cursor:pointer; ${f.por_defecto ? 'color:var(--color-warning);' : 'opacity:.35;'}">${f.por_defecto ? '📌' : '📍'}</span>
          <span data-bo-fav="${i}" style="flex:1; cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"
                title="Aplicar esta vista${f.creado_nombre ? ' · la guardó ' + f.creado_nombre : ''}">⭐ ${_esc(f.nombre)}</span>
          <span data-bo-favdel="${i}" style="cursor:pointer; color:var(--color-danger); opacity:.7;" title="Quitar">✕</span>
        </div>`).join('')
    : '<div style="font-size:0.8rem; color:var(--text-secondary); padding:3px 7px;">Aún no hay vistas guardadas.</div>')

  // Rango de fechas: dos <input type=date> dentro del panel, no sueltos arriba.
  const rgEst = estado.rango || {}
  // El rango de fechas se mudo a la BARRA (2026-12-29): aqui ya no se pinta,
  // para no duplicar los ids bo-rgd-/bo-rgh- ni obligar a abrir el panel para
  // cambiar una fecha.
  const rangoHtml = ''

  const enlacePie = (attr, txt) =>
    `<span ${attr} style="cursor:pointer; font-size:0.8rem; color:var(--color-info); display:inline-flex; align-items:center; gap:4px;">＋ ${txt}</span>`

  panel.innerHTML = `
    <div style="display:flex; flex-wrap:wrap; align-items:stretch; gap:0;">
      ${col('Filtros', '🔻', (filtros || '') + (custF ? `<div style="height:1px; background:var(--border-color); margin:5px 2px;"></div>${custF}` : '') + (rangoHtml ? `<div style="height:1px; background:var(--border-color); margin:5px 2px;"></div>${rangoHtml}` : ''),
            enlacePie('data-bo-addf', 'Agregar filtro personalizado'))}
      <div style="width:1px; background:var(--border-color);"></div>
      ${col('Agrupar por', '📚', grupos, enlacePie('data-bo-addg', 'Agregar grupo personalizado'))}
      <div style="width:1px; background:var(--border-color);"></div>
      ${col('Favoritos', '⭐', favsHtml, enlacePie('data-bo-favadd', 'Guardar búsqueda actual'))}
    </div>
    <div id="bo-custom-${id}"></div>
    ${(estado.filtros.length || estado.grupos.length || (estado.custF || []).length || rgEst.desde || rgEst.hasta) ? `
      <div style="border-top:1px solid var(--border-color); padding:6px 12px; text-align:right;">
        <span data-bo-limpiar style="cursor:pointer; font-size:0.8rem; color:var(--color-danger);">✕ Quitar todo</span>
      </div>` : ''}`

  panel.querySelectorAll('.bo-it').forEach(el => {
    el.onmouseover = () => { if (!el.style.background) el.style.background = 'var(--bg-primary)' }
    el.onmouseout = () => { if (el.style.background === 'var(--bg-primary)') el.style.background = '' }
  })

  // ── Interacción ──
  panel.querySelectorAll('[data-bo-f]').forEach(el => el.onclick = () => {
    const k = el.getAttribute('data-bo-f')
    const i = estado.filtros.indexOf(k)
    i >= 0 ? estado.filtros.splice(i, 1) : estado.filtros.push(k)
    _cambio(id)
  })
  panel.querySelectorAll('[data-bo-g]').forEach(el => el.onclick = () => {
    const k = el.getAttribute('data-bo-g')
    const i = estado.grupos.indexOf(k)
    i >= 0 ? estado.grupos.splice(i, 1) : estado.grupos.push(k)
    _cambio(id)
  })
  panel.querySelectorAll('[data-bo-cfx]').forEach(el => el.onclick = () => {
    estado.custF.splice(parseInt(el.getAttribute('data-bo-cfx')), 1); _cambio(id)
  })
  panel.querySelector('[data-bo-limpiar]')?.addEventListener('click', () => {
    estado.filtros = []; estado.grupos = []; estado.custF = []; estado.rango = {}; _cambio(id)
  })
  panel.querySelector('[data-bo-addg]')?.addEventListener('click', () => _abrirSelectorCampo(id, 'grupo'))
  panel.querySelector('[data-bo-addf]')?.addEventListener('click', () => _abrirSelectorCampo(id, 'filtro'))
  panel.querySelector('[data-bo-favadd]')?.addEventListener('click', async () => {
    if (!estado.filtros.length && !estado.grupos.length && !estado.texto && !(estado.custF || []).length) {
      alert('No hay nada que guardar: elige un filtro, una agrupación o escribe una búsqueda.'); return
    }

    // Las vistas son compartidas: sin este aviso la lista termina con
    // "Vencidas", "Vencidas 2" y "vencidas agama" haciendo lo mismo.
    const parecido = favoritoParecido(id, estado)
    if (parecido) {
      const pct = Math.round(parecido.pct * 100)
      const r = confirm(
        `Esto se parece ${pct}% a la vista guardada «${parecido.fav.nombre}»` +
        (parecido.fav.creado_nombre ? ` (la guardó ${parecido.fav.creado_nombre})` : '') + '.\n\n' +
        'Aceptar = actualizar esa vista con los filtros de ahora.\n' +
        'Cancelar = guardar una vista nueva aparte.')
      if (r) {
        try {
          await actualizarFavorito(id, parecido.fav.id, estado)
          _pintarPanel(id)
        } catch (e) { alert('No se pudo actualizar: ' + e.message) }
        return
      }
    }

    const nombre = prompt('Nombre de la vista guardada (la verá todo el equipo):')
    if (!nombre?.trim()) return
    try {
      await guardarFavorito(id, nombre.trim(), estado)
      _pintarPanel(id)
    } catch (e) { alert('No se pudo guardar: ' + e.message) }
  })

  panel.querySelectorAll('[data-bo-fav]').forEach(el => el.onclick = () => {
    const f = _favs(id)[parseInt(el.getAttribute('data-bo-fav'))]
    if (!f) return
    _aplicarFav(id, estado, f)
  })

  panel.querySelectorAll('[data-bo-favdef]').forEach(el => el.onclick = async (e) => {
    e.stopPropagation()
    const f = _favs(id)[parseInt(el.getAttribute('data-bo-favdef'))]
    if (!f) return
    if (!favoritosEnBD()) { alert('Para marcar una vista por defecto hay que correr el SQL 220.'); return }
    try { await marcarPorDefecto(id, f.id); _pintarPanel(id) }
    catch (err) { alert('No se pudo marcar: ' + err.message) }
  })

  panel.querySelectorAll('[data-bo-favdel]').forEach(el => el.onclick = async (e) => {
    e.stopPropagation()
    const i = parseInt(el.getAttribute('data-bo-favdel'))
    const f = _favs(id)[i]
    if (!f) return
    // Compartida: borrarla se la quita a todos, así que se pregunta.
    if (!confirm(`¿Quitar la vista «${f.nombre}»? Dejará de verla todo el equipo.`)) return
    try { await borrarFavorito(id, f.id, i); _pintarPanel(id) }
    catch (err) { alert('No se pudo quitar: ' + err.message) }
  })
}

/** Aplica una vista guardada al estado del buscador y repinta la tabla. */
function _aplicarFav(id, estado, f) {
  estado.texto = f.texto || ''
  estado.filtros = [...(f.filtros || [])]
  estado.grupos = [...(f.grupos || [])]
  estado.custF = [...(f.custF || [])]
  estado.rango = { ...(f.rango || {}) }
  _sincronizarRango(id)
  const inp = document.getElementById(`bo-input-${id}`); if (inp) inp.value = estado.texto
  _cambio(id)
}

// ── Selector de campo con búsqueda en vivo ─────────────────────────────────
// Lo abren "Agregar grupo/filtro personalizado": lista TODOS los campos que
// declaró quien monta el buscador (cfg.campos) y filtra mientras se escribe.
function _abrirSelectorCampo(id, modo) {
  const r = _reg.get(id); if (!r) return
  const campos = r.cfg.campos || []
  const cont = document.getElementById(`bo-custom-${id}`)
  if (!cont) return
  if (!campos.length) { cont.innerHTML = '<div style="padding:10px 14px; font-size:0.82rem; color:var(--text-secondary);">Esta tabla no declaró campos personalizables.</div>'; return }

  const titulo = modo === 'grupo' ? 'Agrupar por un campo' : 'Filtrar por un campo'
  cont.innerHTML = `
    <div style="border-top:1px solid var(--border-color); padding:10px 14px; background:var(--bg-primary);">
      <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary); font-weight:700; margin-bottom:6px;">${titulo}</div>
      <input type="text" id="bo-cs-${id}" placeholder="Escribe para buscar el campo..." autocomplete="off"
             style="width:100%; padding:6px 9px; font-size:0.85rem;">
      <div id="bo-cslist-${id}" style="max-height:34vh; overflow:auto; margin-top:6px;"></div>
      <div id="bo-csval-${id}" style="margin-top:6px;"></div>
    </div>`

  const inp = document.getElementById(`bo-cs-${id}`)
  const lista = document.getElementById(`bo-cslist-${id}`)

  const pintar = () => {
    const q = (inp.value || '').trim().toLowerCase()
    const vis = campos.filter(c => !q || c.label.toLowerCase().includes(q)).slice(0, 60)
    lista.innerHTML = vis.length
      ? vis.map(c => `<div data-bo-cs="${_esc(c.key)}" style="padding:4px 8px; border-radius:var(--radius-sm); cursor:pointer; font-size:0.84rem;"
             onmouseover="this.style.background='var(--bg-secondary)'" onmouseout="this.style.background=''">${_esc(c.label)}</div>`).join('')
      : '<div style="padding:4px 8px; font-size:0.82rem; color:var(--text-secondary);">Sin coincidencias.</div>'
    lista.querySelectorAll('[data-bo-cs]').forEach(el => el.onclick = () => _elegirCampo(id, modo, el.getAttribute('data-bo-cs')))
  }
  inp.oninput = pintar
  pintar()
  inp.focus()
}

function _elegirCampo(id, modo, key) {
  const r = _reg.get(id); if (!r) return
  const campo = (r.cfg.campos || []).find(c => c.key === key)
  if (!campo) return

  if (modo === 'grupo') {
    // Se suma como dimensión agrupable y queda disponible de ahí en adelante.
    if (!(r.cfg.grupos || []).some(g => g.key === key)) r.cfg.grupos.push({ key, label: campo.label, valor: campo.valor })
    if (!r.estado.grupos.includes(key)) r.estado.grupos.push(key)
    document.getElementById(`bo-custom-${id}`).innerHTML = ''
    _cambio(id)
    return
  }

  // Filtro: hay que pedir el valor. Se ofrecen los valores presentes en los
  // datos (los calcula quien monta el buscador) para no escribir a ciegas.
  const cont = document.getElementById(`bo-csval-${id}`)
  const valores = typeof r.cfg.valoresDe === 'function' ? (r.cfg.valoresDe(key) || []) : []
  cont.innerHTML = `
    <div style="font-size:0.8rem; color:var(--text-secondary); margin:4px 0;">Valor de <b>${_esc(campo.label)}</b>:</div>
    ${valores.length
      ? `<select id="bo-csv-${id}" style="width:100%; padding:6px 9px; font-size:0.85rem;">
           ${valores.slice(0, 300).map(v => `<option value="${_esc(v)}">${_esc(v)}</option>`).join('')}
         </select>`
      : `<input type="text" id="bo-csv-${id}" placeholder="Contiene..." style="width:100%; padding:6px 9px; font-size:0.85rem;">`}
    <button type="button" class="btn btn-primary btn-small" id="bo-csok-${id}" style="margin-top:6px;">Aplicar filtro</button>`
  document.getElementById(`bo-csok-${id}`).onclick = () => {
    const valor = document.getElementById(`bo-csv-${id}`).value
    if (!String(valor || '').trim()) return
    r.estado.custF = r.estado.custF || []
    r.estado.custF.push({ key, label: campo.label, valor: String(valor).trim() })
    document.getElementById(`bo-custom-${id}`).innerHTML = ''
    _cambio(id)
  }
}

function _cambio(id) {
  const r = _reg.get(id); if (!r) return
  _pintarChips(id)
  _sincronizarRango(id)
  _pintarPanel(id)
  r.cfg.onCambiar?.(estadoBuscador(id))
}

/** Chips de lo activo, dentro del propio campo (como Odoo). */
function _pintarChips(id) {
  const r = _reg.get(id); if (!r) return
  const cont = document.getElementById(`bo-chips-${id}`)
  if (!cont) return
  const { cfg, estado } = r
  const chip = (txt, color, attrs) => `
    <span ${attrs} style="display:inline-flex; align-items:center; gap:5px; background:${color}; color:#fff;
          border-radius:11px; padding:1px 8px; font-size:0.76rem; white-space:nowrap;">
      ${_esc(txt)} <span style="cursor:pointer; opacity:.8;">✕</span></span>`
  cont.innerHTML =
    estado.filtros.map(k => chip((cfg.filtros || []).find(f => f.key === k)?.label || k, 'var(--color-info)', `data-bo-cf="${_esc(k)}"`)).join('') +
    (estado.custF || []).map((c, i) => chip(`${c.label}: ${c.valor}`, 'var(--color-info)', `data-bo-cx="${i}"`)).join('') +
    estado.grupos.map(k => chip('📚 ' + ((cfg.grupos || []).find(g => g.key === k)?.label || k), 'var(--color-warning)', `data-bo-cg="${_esc(k)}"`)).join('') +
    (() => {
      const rg = estado.rango || {}
      if (!rg.desde && !rg.hasta) return ''
      const txt = rg.desde && rg.hasta ? `${rg.desde} a ${rg.hasta}` : rg.desde ? `desde ${rg.desde}` : `hasta ${rg.hasta}`
      return chip('📅 ' + txt, 'var(--color-info)', 'data-bo-crg="1"')
    })()
  cont.querySelectorAll('[data-bo-cx]').forEach(el => el.onclick = () => {
    estado.custF.splice(parseInt(el.getAttribute('data-bo-cx')), 1); _cambio(id)
  })
  cont.querySelectorAll('[data-bo-crg]').forEach(el => el.onclick = () => { estado.rango = {}; _cambio(id) })
  cont.querySelectorAll('[data-bo-cf]').forEach(el => el.onclick = () => {
    const i = estado.filtros.indexOf(el.getAttribute('data-bo-cf'))
    if (i >= 0) { estado.filtros.splice(i, 1); _cambio(id) }
  })
  cont.querySelectorAll('[data-bo-cg]').forEach(el => el.onclick = () => {
    const i = estado.grupos.indexOf(el.getAttribute('data-bo-cg'))
    if (i >= 0) { estado.grupos.splice(i, 1); _cambio(id) }
  })
}
