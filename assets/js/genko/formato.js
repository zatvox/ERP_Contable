// Formato de textos de Genko y del manual: títulos, subtítulos, listas y negritas.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const enLinea = s => esc(s)
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  .replace(/«([^»]+)»/g, '<b>«$1»</b>')

export function formato(texto) {
  let html = '', lista = ''
  const cerrar = () => { if (lista) { html += `</${lista}>`; lista = '' } }
  const abrir = t => { if (lista !== t) { cerrar(); lista = t; html += `<${t}>` } }
  for (const cruda of String(texto ?? '').split('\n')) {
    const l = cruda.trim()
    if (!l) { cerrar(); continue }
    let m
    if ((m = l.match(/^#{1,4}\s+(.*)$/))) { cerrar(); html += `<h5>${enLinea(m[1])}</h5>` }
    else if ((m = l.match(/^[•\-]\s+(.*)$/))) { abrir('ul'); html += `<li>${etiqueta(m[1])}</li>` }
    else if ((m = l.match(/^\d+[.)]\s+(.*)$/))) { abrir('ol'); html += `<li>${etiqueta(m[1])}</li>` }
    else if (l.length < 46 && l.endsWith(':')) { cerrar(); html += `<h5>${enLinea(l.slice(0, -1))}</h5>` }
    else { cerrar(); html += `<p>${etiqueta(l)}</p>` }
  }
  cerrar()
  return html
}

// «Nombre: explicación» → nombre en negrita; las opciones «a | b» salen como etiquetas
function etiqueta(l) {
  const m = l.match(/^([^:—]{2,48}?)\s*(:|—)\s+(.+)$/)
  if (!m) return enLinea(l)
  const resto = m[3].includes(' | ') ? m[3].split(' | ').map(o => `<span class="gk-tag">${esc(o)}</span>`).join('') : enLinea(m[3])
  return `<b>${enLinea(m[1])}</b>${m[2] === ':' ? ':' : ' —'} ${resto}`
}

export function articulo(a) {
  const t = a.texto || ''
  const sub = a.id.startsWith('campos-') ? 'Campos' : /^\d+[.)]\s/m.test(t) ? 'Paso a paso' : 'Ten en cuenta'
  return `<p class="gk-lead">${enLinea(a.resumen)}</p>${t ? `<h4>${sub}</h4>${formato(t)}` : ''}${a.verificar ? '<p class="gk-aviso">⚠ Regla por verificar.</p>' : ''}`
}
