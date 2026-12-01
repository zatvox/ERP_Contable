// ============================================================================
// importaciones/campos-obligatorios.js — Marca con « *» el título de los campos obligatorios
// Convención del ERP: «Título *» = el sistema no deja guardar sin él. Sin * = opcional.
// La lista sale de las validaciones reales de cada «Guardar». Los modales se arman al abrirse,
// por eso un observador marca cada etiqueta apenas aparece (idempotente).
// Condicionales (ej. T.C. solo si el pago/DAM va «pagado», N° notificación o N° liquidación del
// ajuste: uno de los dos) NO se marcan para no confundir; el guardado los avisa.
// ============================================================================
export const REQUERIDOS = [
  // Carpeta nueva
  'cnNumero', 'cnProveedor', 'cnFecha',
  // PI / CI / BL / DAM
  'piNumero', 'piFecha', 'rciNumero', 'rciFecha', 'blNro', 'dmNro', 'dmFecha',
  // Ajuste de valor
  'ajFecha',
  // Pagos de la carpeta
  'ppCuenta', 'ppFecha', 'ppMonto', 'ppTC',
  // Boletín químico · estadía · guía de la carpeta
  'bqNumero', 'bqFechaLiq', 'bqFechaPago', 'bqMonto', 'bqTC', 'esDescarga', 'gcNumero', 'gcFecha',
  // Factura de gasto
  'gfProveedor', 'gfSerie', 'gfNumero', 'gfFecha', 'gfGlosa', 'gfCuenta', 'gfBase', 'gfTC',
  // Costos y gastos (ledger) · contenedor
  'lcConcepto', 'lcFecha', 'lcMonto', 'lcTC', 'lcProveedor', 'newContenedorNumero'
]

function _marcar(id) {
  const el = document.getElementById(id); if (!el) return
  const grupo = el.closest('.form-group') || el.parentElement
  const lab = document.querySelector(`label[for="${id}"]`) || grupo?.querySelector('label')
  if (!lab || lab.dataset.req === '1') return
  lab.dataset.req = '1'
  // ya trae «*» en su texto propio (sin contar la nota en <span>)
  const propio = [...lab.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('')
  if (/\*/.test(propio)) return
  const t = [...lab.childNodes].find(n => n.nodeType === 3 && n.textContent.trim())
  if (t) t.textContent = t.textContent.replace(/\s*$/, '') + ' * '
  else lab.insertBefore(document.createTextNode('* '), lab.firstChild)
}
export function marcarRequeridos() { REQUERIDOS.forEach(_marcar) }

let _t = null
const _obs = new MutationObserver(() => { clearTimeout(_t); _t = setTimeout(marcarRequeridos, 60) })
function _iniciar() { marcarRequeridos(); _obs.observe(document.body, { childList: true, subtree: true }) }
if (document.body) _iniciar(); else document.addEventListener('DOMContentLoaded', _iniciar)
window.marcarRequeridos = marcarRequeridos
