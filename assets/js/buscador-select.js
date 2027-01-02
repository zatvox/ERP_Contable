// ============================================================================
// BUSCADOR-SELECT.JS — Convierte un <select> en un combo con búsqueda en vivo
// ============================================================================
// Problema que resuelve: los selects de Cliente/Proveedor llegan a tener
// cientos de opciones. Un <select> nativo solo permite saltar por la primera
// letra, así que encontrar "COCA CARPENA" obliga a hacer scroll por toda la
// lista.
//
// Cómo funciona:
//   * El <select> original NO se elimina: se oculta y sigue siendo la fuente
//     de la verdad. Así todo el código existente (`document.getElementById
//     ('ventaContactId').value`, los `onchange`, los `.innerHTML = opciones`)
//     sigue funcionando sin tocar nada.
//   * Encima se dibuja un <input> de texto que filtra las opciones en vivo y,
//     al elegir una, escribe el value en el select y dispara su evento
//     `change` — de modo que la lógica de negocio ya escrita se ejecuta igual.
//   * `refrescarBuscador(select)` se llama cuando el módulo repuebla el select
//     con opciones nuevas (ej. después de crear un cliente).
//
// Teclado: ↑ ↓ para moverse, Enter para elegir, Esc para cerrar.
// ============================================================================

const _instancias = new WeakMap()

/**
 * @param {string|HTMLSelectElement} selector  id o elemento del <select>
 * @param {object} opciones
 *   placeholder      texto del input vacío
 *   sinResultados    texto cuando el filtro no encuentra nada
 *   alCrearNuevo     { label, onClick } botón extra al final de la lista
 *   crearDesdeTexto  { label?(texto), onCrear(texto) → {value,label} } (2026-12-28)
 *                    Si lo escrito no coincide EXACTO con ninguna opción aparece
 *                    «＋ Crear "texto" y usar»: crea el registro sin salir del modal,
 *                    lo agrega al select y lo deja elegido. También con Enter
 *                    cuando no hay ninguna coincidencia.
 */
export function convertirEnBuscador(selector, opciones = {}) {
  const select = typeof selector === 'string' ? document.getElementById(selector) : selector
  if (!select || _instancias.has(select)) return _instancias.get(select)

  const placeholder = opciones.placeholder || 'Escribe para buscar...'
  const sinResultados = opciones.sinResultados || 'Sin coincidencias'
  // `contactos: true` → cada opción muestra y hace buscable a su contacto
  // asociado (contacts.contacto_asociado_id). Es opt-in porque este componente
  // también se usa para productos, lotes y zonas, donde un id que coincide por
  // casualidad con un contacto pintaría un subtítulo ajeno (2026-12-31).
  const esContactos = !!opciones.contactos

  // ── Estructura
  const caja = document.createElement('div')
  caja.className = 'bsq-caja'

  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'bsq-input'
  input.placeholder = placeholder
  input.autocomplete = 'off'
  input.setAttribute('role', 'combobox')

  const limpiar = document.createElement('button')
  limpiar.type = 'button'
  limpiar.className = 'bsq-limpiar'
  limpiar.textContent = '✕'
  limpiar.title = 'Limpiar selección'
  limpiar.style.display = 'none'

  const lista = document.createElement('div')
  lista.className = 'bsq-lista'

  select.parentNode.insertBefore(caja, select)
  caja.appendChild(input)
  caja.appendChild(limpiar)
  caja.appendChild(lista)
  caja.appendChild(select)
  select.classList.add('bsq-select-oculto')

  let indiceActivo = -1
  let visibles = []
  let creando = false

  // Crea el registro con lo escrito, lo agrega al <select> y lo elige.
  async function crearYUsar() {
    const cfg = opciones.crearDesdeTexto
    const texto = input.value.trim()
    if (!cfg || !texto || creando) return
    creando = true
    caja.classList.add('creando')
    try {
      const r = await cfg.onCrear(texto)
      if (r && r.value !== undefined && r.value !== null) {
        const v = String(r.value)
        if (![...select.options].some(o => o.value === v)) {
          const o = document.createElement('option')
          o.value = v; o.textContent = r.label || texto
          select.appendChild(o)
        }
        elegir(v)
      }
    } catch (err) {
      console.error('crearDesdeTexto:', err)
      window.showToast?.('No se pudo crear: ' + (err?.message || err), 'danger')
    } finally {
      creando = false
      caja.classList.remove('creando')
    }
  }

  // ── Sincronización select → input
  function sincronizarDesdeSelect() {
    const opt = select.selectedOptions[0]
    const texto = (opt && opt.value) ? opt.textContent.trim() : ''
    input.value = texto
    input.dataset.textoElegido = texto
    limpiar.style.display = texto ? '' : 'none'
  }

  // Nombre de la persona de contacto de ese cliente/proveedor, si la tiene.
  // El Map lo arma getContacts() en supabase-data.js (window.__asocContactos).
  function _asociado(valor) {
    if (!esContactos) return ''
    try { return window.__asocContactos?.get(String(valor)) || '' } catch (_) { return '' }
  }

  // ── Construir la lista filtrada
  function pintarLista(filtro = '') {
    const q = _normTxt(filtro)
    // Se ignoran las opciones "placeholder" (value vacío): ya está el
    // placeholder del input haciendo ese trabajo.
    const todas = Array.from(select.options).filter(o => o.value !== '')
    visibles = q
      ? todas.filter(o => _normTxt(`${o.textContent} ${o.dataset.buscar || ''} ${_asociado(o.value)}`).includes(q))
      : todas

    lista.innerHTML = ''
    if (visibles.length === 0) {
      const vacio = document.createElement('div')
      vacio.className = 'bsq-vacio'
      vacio.textContent = sinResultados
      lista.appendChild(vacio)
    } else {
      visibles.forEach((o, i) => {
        const item = document.createElement('div')
        item.className = 'bsq-item' + (o.value === select.value ? ' elegido' : '')
        item.dataset.valor = o.value
        // El asociado va en su propia línea y más chico: es un dato de apoyo,
        // no debe competir con la razón social.
        const asoc = _asociado(o.value)
        const subs = [o.dataset.sub || '', asoc ? `Contacto: ${_escHtml(asoc)}` : ''].filter(Boolean)
        item.innerHTML = _resaltar(o.textContent.trim(), q) +
          (subs.length ? `<div style="font-size:0.72rem; color:var(--text-secondary); line-height:1.25; margin-top:1px;">${subs.join(' · ')}</div>` : '')
        item.addEventListener('mousedown', (e) => { e.preventDefault(); elegir(o.value) })
        item.addEventListener('mouseenter', () => { indiceActivo = i; marcarActivo() })
        lista.appendChild(item)
      })
    }

    const textoCrear = filtro.trim()
    if (opciones.crearDesdeTexto && textoCrear && !_hayCoincidenciaExacta(todas, textoCrear)) {
      const c = document.createElement('div')
      c.className = 'bsq-item bsq-crear' + (creando ? ' ocupado' : '')
      const lbl = opciones.crearDesdeTexto.label ? opciones.crearDesdeTexto.label(textoCrear) : `Crear "${textoCrear}" y usar`
      c.innerHTML = `<span class="bsq-nuevo-icono">＋</span> ${_esc(lbl)}`
      c.addEventListener('mousedown', (e) => { e.preventDefault(); crearYUsar() })
      lista.appendChild(c)
    }

    if (opciones.alCrearNuevo) {
      const btn = document.createElement('div')
      btn.className = 'bsq-item bsq-nuevo'
      btn.innerHTML = `<span class="bsq-nuevo-icono">＋</span> ${opciones.alCrearNuevo.label}`
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        cerrar()
        opciones.alCrearNuevo.onClick(input.value.trim())
      })
      lista.appendChild(btn)
    }

    indiceActivo = visibles.length ? 0 : -1
    marcarActivo()
  }

  function marcarActivo() {
    lista.querySelectorAll('.bsq-item').forEach((el, i) => el.classList.toggle('activo', i === indiceActivo))
    lista.querySelector('.bsq-item.activo')?.scrollIntoView({ block: 'nearest' })
  }

  function abrir() {
    if (input.disabled || input.readOnly) return   // en modo «ver» no se abre la lista
    pintarLista(input.value === input.dataset.textoElegido ? '' : input.value)
    caja.classList.add('abierta')
    _posicionarLista()
  }

  function cerrar() {
    caja.classList.remove('abierta')
    // Si el usuario escribió sin elegir nada, se restaura el texto de la
    // opción realmente seleccionada: el input nunca puede quedar mostrando
    // algo que no corresponde al value del select.
    sincronizarDesdeSelect()
  }

  function elegir(valor) {
    select.value = valor
    sincronizarDesdeSelect()
    caja.classList.remove('abierta')
    // Dispara el onchange original del select (la lógica de negocio del módulo).
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }

  // La lista se posiciona con `fixed` porque estos selects viven dentro de
  // modales con overflow — igual que el menú ⋮ de las tablas.
  function _posicionarLista() {
    const r = input.getBoundingClientRect()
    const espacioAbajo = window.innerHeight - r.bottom
    const alto = Math.min(lista.scrollHeight + 2, 260)
    // La lista arranca en el ancho del campo, pero puede crecer con el texto:
    // antes copiaba el ancho exacto y nombres largos (lotes) se cortaban.
    lista.style.minWidth = `${r.width}px`
    lista.style.width = 'max-content'
    // Con el contacto asociado debajo, 460px apretaba el nombre de la empresa
    // y la persona en dos líneas cortadas (2026-12-31).
    const tope = esContactos ? 620 : 460
    lista.style.minWidth = `${Math.max(r.width, esContactos ? Math.min(r.width + 120, tope) : r.width)}px`
    lista.style.maxWidth = `${Math.min(window.innerWidth - r.left - 16, tope)}px`
    lista.style.left = `${r.left}px`
    lista.style.top = (espacioAbajo < alto + 10 && r.top > alto + 10)
      ? `${r.top - alto - 3}px`
      : `${r.bottom + 3}px`
  }

  // ── Eventos
  input.addEventListener('focus', abrir)
  input.addEventListener('input', () => { pintarLista(input.value); caja.classList.add('abierta'); _posicionarLista() })
  input.addEventListener('keydown', (e) => {
    if (!caja.classList.contains('abierta') && ['ArrowDown', 'ArrowUp'].includes(e.key)) { abrir(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); indiceActivo = Math.min(indiceActivo + 1, visibles.length - 1); marcarActivo() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); indiceActivo = Math.max(indiceActivo - 1, 0); marcarActivo() }
    else if (e.key === 'Enter') {
      if (caja.classList.contains('abierta') && visibles[indiceActivo]) { e.preventDefault(); elegir(visibles[indiceActivo].value) }
      else if (opciones.crearDesdeTexto && input.value.trim() && input.value !== input.dataset.textoElegido) { e.preventDefault(); crearYUsar() }
    }
    else if (e.key === 'Escape') { cerrar(); input.blur() }
  })
  input.addEventListener('blur', () => setTimeout(() => { if (!creando) cerrar() }, 120))

  limpiar.addEventListener('click', () => {
    select.value = ''
    sincronizarDesdeSelect()
    select.dispatchEvent(new Event('change', { bubbles: true }))
    input.focus()
  })

  window.addEventListener('scroll', () => { if (caja.classList.contains('abierta')) _posicionarLista() }, true)
  window.addEventListener('resize', () => { if (caja.classList.contains('abierta')) _posicionarLista() })

  // Si otro código cambia el select por su cuenta (ej. preseleccionar un
  // cliente al editar), el input debe reflejarlo.
  select.addEventListener('change', sincronizarDesdeSelect)

  sincronizarDesdeSelect()

  const api = { refrescar: sincronizarDesdeSelect, input, select, crearYUsar }
  _instancias.set(select, api)
  return api
}

/** Llamar tras repoblar el <select> con opciones nuevas. */
export function refrescarBuscador(selector) {
  const select = typeof selector === 'string' ? document.getElementById(selector) : selector
  _instancias.get(select)?.refrescar()
}

/**
 * Convierte varios selects de una vez. Ignora los que no existan en la página,
 * para poder usar una sola lista compartida entre módulos.
 */
export function convertirVarios(defs = []) {
  defs.forEach(d => {
    const el = document.getElementById(d.id)
    if (el) convertirEnBuscador(el, d)
  })
}

const _escHtml = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function _resaltar(texto, q) {
  const seguro = _esc(texto)
  if (!q) return seguro
  // Normalizar el texto entero cambiaría su longitud (NFD descompone las
  // tildes) y los índices dejarían de calzar. Se normaliza carácter por
  // carácter, que preserva posiciones (2026-12-31).
  const plano = [...texto].map(c => c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') || c).join('')
  const i = plano.length === texto.length ? plano.indexOf(q) : texto.toLowerCase().indexOf(q)
  if (i < 0) return seguro
  return _esc(texto.slice(0, i)) + '<mark>' + _esc(texto.slice(i, i + q.length)) + '</mark>' + _esc(texto.slice(i + q.length))
}

// «(SKU) Nombre» y «Nombre» cuentan como la misma opción: no se ofrece crear un duplicado.
function _normTxt(t) { return String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim() }
function _hayCoincidenciaExacta(opts, texto) {
  const q = _normTxt(texto)
  return opts.some(o => {
    const t = o.textContent.trim()
    return _normTxt(t) === q || _normTxt(t.replace(/^\([^)]*\)\s*/, '')) === q
  })
}

function _esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
