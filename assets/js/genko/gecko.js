// Genko, el geco mascota del soporte. SVG propio (el glifo de marca no cambia).
const P = '#35b597', O = '#1f7d69', L = '#f2d9a0', N = '#10202b'

const cabeza = `
  <ellipse cx="32" cy="34" rx="24" ry="19" fill="${P}"/>
  <circle cx="17" cy="22" r="11" fill="${P}"/><circle cx="47" cy="22" r="11" fill="${P}"/>
  <g class="gk-ojos">
    <circle cx="17" cy="22" r="7.5" fill="#fff"/><circle cx="47" cy="22" r="7.5" fill="#fff"/>
    <circle cx="18.5" cy="23" r="4" fill="${N}"/><circle cx="45.5" cy="23" r="4" fill="${N}"/>
    <circle cx="20" cy="21" r="1.4" fill="#fff"/><circle cx="47" cy="21" r="1.4" fill="#fff"/>
  </g>
  <path d="M22 40q10 8 20 0" fill="none" stroke="${N}" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="29" cy="33" r="1.1" fill="${O}"/><circle cx="35" cy="33" r="1.1" fill="${O}"/>`

/** Solo la cabeza y las manitos: se asoma por el borde del botón. */
export const geckoAsomado = () => `<svg viewBox="0 0 64 56" aria-hidden="true">${cabeza}
  <g fill="${O}"><circle cx="10" cy="50" r="4"/><circle cx="17" cy="52" r="4"/><circle cx="47" cy="52" r="4"/><circle cx="54" cy="50" r="4"/></g></svg>`

/** Cuerpo entero para la cabecera del chat. */
export const geckoEntero = () => `<svg viewBox="0 0 64 96" aria-hidden="true">
  <path d="M32 62q2 22 16 24t9-10q-5-5-8 1" fill="none" stroke="${P}" stroke-width="7" stroke-linecap="round"/>
  <g stroke="${O}" stroke-width="6" stroke-linecap="round" fill="none"><path d="M22 54 10 50 7 56"/><path d="M42 54 54 50 57 56"/><path d="M22 70 11 76 8 71"/><path d="M42 70 52 76 56 71"/></g>
  <ellipse cx="32" cy="60" rx="14" ry="21" fill="${P}"/><ellipse cx="32" cy="62" rx="7" ry="15" fill="${L}"/>
  ${cabeza}</svg>`
