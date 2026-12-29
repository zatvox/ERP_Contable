// Búsqueda en el manual (sin IA y sin servidor). Funciona igual en web y demo.
const VACIAS = new Set('a al algo como con cual de del el ella en es esta este esto hay la las le lo los me mi no o para pero por que qué se si sin su sus un una uno y ya yo puedo quiero hago hacer donde cuando porque'.split(' '))
export const limpiar = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const raiz = w => w.length > 4 ? w.replace(/(es|s)$/, '') : w
export const palabras = s => limpiar(s).split(/[^a-z0-9]+/).filter(w => w.length > 1 && !VACIAS.has(w)).map(raiz)

export function buscar(articulos, texto, modulo, n = 5) {
  const q = [...new Set(palabras(texto))]
  if (!q.length) return []
  return articulos.map(a => {
    const tit = new Set(palabras(a.titulo)), cla = new Set(palabras((a.claves || []).join(' '))), cue = new Set(palabras(a.resumen + ' ' + a.texto))
    let p = 0
    for (const w of q) p += tit.has(w) ? 5 : cla.has(w) ? 4 : cue.has(w) ? 1 : 0
    if (p && a.modulo === modulo) p += 2
    return { a, p }
  }).filter(x => x.p >= 3).sort((x, y) => y.p - x.p).slice(0, n).map(x => x.a)
}
