// ============================================================================
// contabilidad/filtros-vivos.js — Filtros que se aplican solos (2026-12-04)
// ----------------------------------------------------------------------------
// Nadie debería tener que apretar «Ver». Pero aplicar el filtro en cada tecla
// tampoco sirve: si cada cambio dispara una consulta a Supabase, la pantalla
// se arrastra y el servidor se llena de pedidos que ya nadie va a mirar.
//
// La solución son dos capas:
//
//   · PRESENTACIÓN (chips de elemento, casillas, texto de búsqueda) → se
//     recalcula en memoria con los datos que ya están cargados. Instantáneo.
//   · DATOS (cambiar el rango de fechas) → eso sí va al servidor, con un
//     respiro de medio segundo para no consultar mientras el usuario escribe
//     "01/11/2026" dígito por dígito.
//
// Cada control declara a qué capa pertenece con data-filtro="datos" o
// data-filtro="vista". Por defecto, los date/number son "datos" y el resto
// "vista" — que es lo que uno espera.
// ============================================================================

const DEMORA_DATOS = 500   // ms: el usuario sigue tecleando la fecha
const DEMORA_VISTA = 120   // ms: solo para agrupar ráfagas de clics

/**
 * Engancha todos los controles de un contenedor para que apliquen solos.
 * @param host       elemento que contiene los filtros
 * @param onCambio   (motivo) => Promise   motivo: 'datos' | 'vista'
 * @param opciones   { selector, indicador }
 */
export function filtrosVivos(host, onCambio, opciones = {}) {
  if (!host) return () => {}
  const selector = opciones.selector ||
    'input[type=date], input[type=month], input[type=text], input[type=number], input[type=checkbox], select, [data-chip]'

  let temporizador = null
  let corriendo = false
  let pendiente = null

  const lanzar = async (motivo) => {
    // Si ya hay un cálculo en curso, se guarda el último motivo y se encadena
    // al terminar: así nunca se pisan dos renders ni se pierde el último clic.
    if (corriendo) { pendiente = _mayor(pendiente, motivo); return }
    corriendo = true
    _indicar(host, true)
    try { await onCambio(motivo) }
    catch (e) { console.error('filtrosVivos:', e) }
    finally {
      corriendo = false
      _indicar(host, false)
      if (pendiente) { const m = pendiente; pendiente = null; lanzar(m) }
    }
  }

  const programar = (motivo) => {
    clearTimeout(temporizador)
    temporizador = setTimeout(() => lanzar(motivo), motivo === 'datos' ? DEMORA_DATOS : DEMORA_VISTA)
  }

  const motivoDe = (el) => el.dataset.filtro ||
    (['date', 'month', 'number'].includes(el.type) ? 'datos' : 'vista')

  host.querySelectorAll(selector).forEach(el => {
    const motivo = motivoDe(el)
    if (el.type === 'checkbox' || el.tagName === 'SELECT' || el.hasAttribute('data-chip')) {
      el.addEventListener('change', () => programar(motivo))
      if (el.hasAttribute('data-chip')) el.addEventListener('click', () => programar(motivo))
    } else {
      // 'input' para que reaccione al escribir; 'change' para el selector de
      // calendario, que en algunos navegadores no dispara 'input'.
      el.addEventListener('input',  () => programar(motivo))
      el.addEventListener('change', () => programar(motivo))
    }
  })

  // Enter aplica de inmediato, sin esperar el respiro.
  host.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(temporizador); lanzar('datos') }
  })

  return () => lanzar('datos')   // disparo manual (primera carga)
}

const _mayor = (a, b) => (a === 'datos' || b === 'datos') ? 'datos' : 'vista'

function _indicar(host, activo) {
  let el = host.querySelector(':scope > .fv-indicador')
  if (!el) {
    el = document.createElement('span')
    el.className = 'fv-indicador'
    el.textContent = 'actualizando…'
    host.appendChild(el)
  }
  el.classList.toggle('on', !!activo)
}

export function cssFiltrosVivos() {
  if (document.getElementById('fv-css')) return
  const st = document.createElement('style')
  st.id = 'fv-css'
  st.textContent = `
.fv-indicador{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#888);opacity:0;transition:opacity .15s;
  align-self:center;white-space:nowrap}
.fv-indicador.on{opacity:1}
.fv-vista-cargando{opacity:.55;transition:opacity .12s}
`
  document.head.appendChild(st)
}
