// ============================================================================
// Genko · Ayuda y soporte — botón, chat, manual y «mis tickets»
// ============================================================================
// No habla con Supabase directamente: recibe un `api` (conexion.js en el ERP,
// datos falsos en demo-genko/). Así se prueba sin login ni base de datos.
import { geckoAsomado, geckoEntero } from './gecko.js?v=67'
import { buscar, limpiar } from './buscar.js?v=67'
import { formato, articulo } from './formato.js?v=67'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const ESTADOS = { nueva: 'Recibido', analisis: 'En análisis', desarrollo: 'En desarrollo', resuelta: 'Resuelto: confirma', verificada: 'Cerrado', descartada: 'Descartado' }

let api, manual = [], historial = [], ocupado = false, $p, $fab
const nuevoCaso = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
let caso = nuevoCaso()
const CORTESIA = /^(hola|buen[oa]s( d[ií]as| tardes| noches)?|gracias|ok|listo|chau|adi[oó]s)[\s!.]*$/i

export async function montarGenko(adaptador, { pagina = 'otro' } = {}) {
  if (document.getElementById('gkFab')) return
  api = adaptador; api.pagina = pagina
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = new URL('../../css/genko.css?v=67', import.meta.url).href
  document.head.appendChild(css)
  manual = await fetch(new URL('../../data/genko-manual.json' + new URL(import.meta.url).search, import.meta.url)).then(r => r.json()).catch(() => [])

  $fab = document.createElement('button')
  $fab.id = 'gkFab'; $fab.type = 'button'; $fab.title = 'Ayuda y soporte'; $fab.setAttribute('aria-label', 'Abrir ayuda y soporte')
  $fab.innerHTML = `<span class="gk-peek">${geckoAsomado()}</span><span class="gk-bola">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/><path d="M19 19q-1 3-6 3"/></svg><b>Ayuda</b></span>`
  $fab.onclick = () => alternar()
  document.body.appendChild($fab)

  $p = document.createElement('section')
  $p.id = 'gkPanel'; $p.setAttribute('role', 'dialog'); $p.setAttribute('aria-label', 'Genko, ayuda y soporte'); $p.hidden = true
  $p.innerHTML = `
    <header><span class="gk-avatar">${geckoEntero()}</span>
      <div><b>Genko</b><small><i class="gk-punto-on"></i><span id="gkEstado">Tu soporte del ERP</span></small></div>
      <button type="button" class="gk-hbtn gk-limpiar" title="Nueva conversación" aria-label="Nueva conversación">⟲</button>
      <button type="button" class="gk-hbtn gk-grande" title="Ampliar" aria-label="Ampliar o reducir">⤢</button>
      <button type="button" class="gk-hbtn gk-x" title="Cerrar" aria-label="Cerrar">✕</button></header>
    <nav role="tablist"><button data-t="chat" class="on">💬 Chat</button><button data-t="manual">📘 Manual</button><button data-t="tickets">🎫 Mis tickets</button></nav>
    <div class="gk-vista" id="gkChat"><div class="gk-msgs" aria-live="polite"></div>
      <form class="gk-form"><textarea rows="1" maxlength="400" placeholder="Escribe tu duda…" aria-label="Tu pregunta"></textarea><button type="submit" aria-label="Enviar">➤</button></form></div>
    <div class="gk-vista" id="gkManual" hidden><input type="search" placeholder="Buscar en el manual…" aria-label="Buscar en el manual"><div class="gk-lista"></div></div>
    <div class="gk-vista" id="gkTickets" hidden><button type="button" class="gk-btn gk-nuevo">＋ Reportar un problema</button><div class="gk-lista"></div></div>`
  document.body.appendChild($p)

  $p.querySelector('.gk-x').onclick = () => alternar(false)
  $p.querySelector('.gk-grande').onclick = () => $p.classList.toggle('grande')
  $p.querySelector('.gk-limpiar').onclick = () => { $p.querySelector('.gk-msgs').innerHTML = ''; historial = []; caso = nuevoCaso(); api.consultas?.olvidar(); saludar(); pestana('chat') }
  $p.querySelectorAll('nav button').forEach(b => b.onclick = () => pestana(b.dataset.t))
  const ta = $p.querySelector('textarea')
  $p.querySelector('form').onsubmit = e => { e.preventDefault(); preguntar(ta.value); ta.value = '' }
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $p.querySelector('form').requestSubmit() } }
  $p.querySelector('#gkManual input').oninput = e => pintarManual(e.target.value)
  $p.querySelector('.gk-nuevo').onclick = () => reportar()
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$p.hidden) alternar(false) })

  saludar()
  window.abrirGenko = t => { alternar(true); if (t) pestana(t) }
}

function alternar(abrir = $p.hidden) {
  $p.hidden = !abrir
  $fab.classList.toggle('abierto', abrir)
  if (abrir) $p.querySelector('textarea').focus()
}

function pestana(t) {
  $p.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.t === t))
  for (const [id, k] of [['gkChat', 'chat'], ['gkManual', 'manual'], ['gkTickets', 'tickets']]) $p.querySelector('#' + id).hidden = k !== t
  if (t === 'manual') pintarManual($p.querySelector('#gkManual input').value)
  if (t === 'tickets') pintarTickets()
}

function burbuja(quien, html) {
  const box = $p.querySelector('.gk-msgs'), d = document.createElement('div')
  d.className = 'gk-msg ' + quien; d.innerHTML = html
  box.appendChild(d); box.scrollTop = box.scrollHeight
  return d
}

function saludar() {
  const nombre = (api.usuario?.() || '').split(' ')[0]
  burbuja('hero', `<b>¡Hola${nombre ? ' ' + esc(nombre) : ''}! 👋</b><span>Pregúntame cómo se hace algo, cuánto cuesta un producto o cuéntame qué falló.</span>`)
  const sug = [...manual.filter(a => a.modulo === api.pagina && !a.id.startsWith('campos-')), ...manual.filter(a => a.modulo === 'general')].slice(0, 3)
  const filas = sug.map(a => ({ t: a.titulo, fn: () => verArticulo(a) }))
  if (api.consultas) filas.unshift(...['Resumen de hoy', '¿Cuánto me deben?', 'Stock valorizado', '¿Cuánto cuesta el 30/1 spun RW?'].map(t => ({ t, fn: () => preguntar(t === 'Resumen de hoy' ? 'resumen del día' : t) })))
  if (!filas.length) return
  const d = burbuja('sug', filas.map(f => `<button type="button"><span>${esc(f.t)}</span><i>›</i></button>`).join(''))
  d.querySelectorAll('button').forEach((b, i) => b.onclick = filas[i].fn)
}

function verArticulo(a) {
  pestana('chat')
  burbuja('yo', esc(a.titulo))
  burbuja('bot doc', `<h3>${esc(a.titulo)}</h3>${articulo(a)}`)
}

// Respuesta de datos (sin IA): texto, tarjetas y opciones para afinar
function pintarDatos(nodo, r) {
  nodo.innerHTML = r.html
  nodo.classList.add('datos')
  if (r.chips?.length) {
    const d = burbuja('acc', r.chips.map(c => `<button type="button" class="${c.ancho ? 'ancho' : ''}">${esc(c.t)}</button>`).join(''))
    d.querySelectorAll('button').forEach((b, i) => b.onclick = async () => {
      if (ocupado) return
      ocupado = true; d.remove(); burbuja('yo', esc(r.chips[i].t))
      const n = burbuja('bot', PUNTOS)
      try { pintarDatos(n, await r.chips[i].fn()) } catch (e) { n.textContent = 'No pude leer ese dato: ' + e.message }
      ocupado = false
    })
  }
  const box = $p.querySelector('.gk-msgs'); box.scrollTop = nodo.offsetTop - box.offsetTop - 40
}
const PUNTOS = '<span class="gk-puntos"><i></i><i></i><i></i></span>'

async function preguntar(texto) {
  texto = texto.trim()
  if (!texto || ocupado) return
  ocupado = true
  burbuja('yo', esc(texto))
  // Cortesías: se contestan aquí, sin gastar tokens
  if (CORTESIA.test(texto)) { burbuja('bot', '¡Aquí estoy! Dime la pantalla y qué necesitas, en una sola frase.'); ocupado = false; return }
  const espera = burbuja('bot', PUNTOS)
  // Datos del negocio (costo, precio, stock): se resuelven aquí, sin IA ni tokens
  if (api.consultas) {
    try {
      const d = await api.consultas.consultar(texto)
      if (d) { pintarDatos(espera, d); ocupado = false; return }
    } catch (e) { espera.textContent = 'No pude leer ese dato: ' + e.message; ocupado = false; return }
  }
  const hits = buscar(manual, texto, api.pagina)
  const fragmentos = hits.map(a => ({ id: a.id, titulo: a.titulo, texto: `${a.resumen}\n${a.texto}`.slice(0, 1200) }))
  let r = null
  try { r = await api.preguntar({ pregunta: texto, historial: historial.slice(-4), fragmentos, pagina: api.pagina, conversacion: caso }) } catch { r = null }

  // La IA solo dijo QUÉ consultar: el dato se confirma y se lee aquí, con tu sesión
  if (r?.plan) {
    let d = null
    try { d = await api.consultas?.ejecutar(r.plan) } catch (e) { espera.textContent = 'No pude leer ese dato: ' + e.message; ocupado = false; return }
    if (d) { pintarDatos(espera, d); caso = nuevoCaso(); historial = [] }
    else espera.textContent = 'Entendí que pides un dato, pero todavía no tengo esa consulta. Crea un ticket y la agregamos.'
    ocupado = false; return
  }
  if (r?.bloqueado) {
    espera.innerHTML = esc(r.mensaje)
    if (['turnos', 'dia', 'presupuesto', 'larga'].includes(r.motivo)) accion([['Crear ticket', () => reportar({ titulo: texto.slice(0, 150), descripcion: transcripcion(), tipo: 'consulta' })]])
    if (r.motivo === 'turnos') caso = nuevoCaso()
    ocupado = false; return
  }
  let html, plano
  if (r?.respuesta) { plano = r.respuesta; html = formato(r.respuesta) + `<div class="gk-enlaces">${api.consultas?.enlacesDe(r.respuesta) || ''}</div>` }
  else if (hits.length) {
    const a = hits[0]; plano = a.resumen
    html = `<h3>${esc(a.titulo)}</h3>${articulo(a)}`
  } else { plano = 'Sin respuesta'; html = 'No encontré eso en el manual. Si quieres, lo convierto en un ticket para que lo revisen.' }
  espera.innerHTML = html
  $p.querySelector('#gkEstado').textContent = r?.respuesta ? 'Respondiendo con IA' : 'Modo manual (IA no disponible)'
  historial.push({ rol: 'user', texto }, { rol: 'assistant', texto: plano.slice(0, 800) })

  // La categoría decide el siguiente paso: menos vueltas
  const cat = r?.categoria || 'consulta'
  if (cat !== 'fuera') {
    const tipo = cat === 'desarrollo' ? 'mejora' : cat === 'incidencia' ? 'bug' : 'consulta'
    const boton = cat === 'desarrollo' ? 'Registrar como mejora' : 'Crear ticket'
    accion([
      ['👍 Me sirvió', acc => { if (r?.id) api.valorar?.(r.id, true); acc.innerHTML = '<small>¡Genial!</small>'; caso = nuevoCaso(); historial = [] }],
      [boton, () => { if (r?.id && cat === 'consulta') api.valorar?.(r.id, false); reportar({ titulo: texto.slice(0, 150), descripcion: transcripcion(), tipo }); caso = nuevoCaso(); historial = [] }]
    ])
  }
  ocupado = false
}

const transcripcion = () => historial.slice(-6).map(m => `${m.rol === 'user' ? 'Pregunté' : 'Genko'}: ${m.texto.slice(0, 300)}`).join('\n')

function accion(botones) {
  const acc = burbuja('acc', botones.map(([t]) => `<button type="button">${t}</button>`).join(''))
  acc.querySelectorAll('button').forEach((b, i) => b.onclick = () => botones[i][1](acc))
}

function reportar(pre = {}) { alternar(false); api.reportar(pre) }

const MODULOS = { general: 'General', ventas: 'Ventas', compras: 'Compras', cobranzas: 'Cobranza y pagos', inventario: 'Inventario', costeo: 'Importaciones', tesoreria: 'Tesorería', contabilidad: 'Contabilidad', crm: 'CRM', rrhh: 'RR. HH.', soporte: 'Soporte', bancos: 'Bancos' }
function pintarManual(q) {
  const filtro = limpiar(q).trim()
  const lista = filtro ? manual.filter(a => limpiar(`${a.titulo} ${a.resumen} ${a.texto}`).includes(filtro)) : manual
  const grupos = {}
  for (const a of lista) (grupos[a.modulo] ||= []).push(a)
  const orden = Object.keys(grupos).sort((a, b) => (b === api.pagina) - (a === api.pagina) || (MODULOS[a] || a).localeCompare(MODULOS[b] || b))
  const fila = a => `<details><summary>${esc(a.titulo)}</summary><div class="gk-doc">${articulo(a)}</div></details>`
  $p.querySelector('#gkManual .gk-lista').innerHTML = lista.length ? orden.map(m => {
    const temas = grupos[m].filter(a => !a.id.startsWith('campos-')), campos = grupos[m].filter(a => a.id.startsWith('campos-'))
    return `<details class="gk-grupo" ${filtro || m === api.pagina ? 'open' : ''}><summary>${esc(MODULOS[m] || m)}<small>${grupos[m].length}</small></summary>
      ${temas.length ? '<h6>Guías y procesos</h6>' + temas.map(fila).join('') : ''}${campos.length ? '<h6>Glosario de campos</h6>' + campos.map(fila).join('') : ''}</details>`
  }).join('') : '<p class="gk-vacio">Sin resultados. Pregúntalo en el chat.</p>'
}

async function pintarTickets() {
  const box = $p.querySelector('#gkTickets .gk-lista')
  box.innerHTML = '<p class="gk-vacio">Cargando…</p>'
  const { data, error } = await api.misTickets()
  if (error) return void (box.innerHTML = `<p class="gk-vacio">No se pudieron cargar: ${esc(error)}</p>`)
  if (!data.length) return void (box.innerHTML = '<p class="gk-vacio">Aún no has reportado nada.</p>')
  box.innerHTML = data.map(t => `<article class="gk-ticket e-${esc(t.estado)}"><div><b>${esc(t.codigo)}</b><span>${esc(ESTADOS[t.estado] || t.estado)}</span></div>
    <p>${esc(t.titulo)}</p>${t.solucion ? `<small>${esc(t.solucion)}</small>` : ''}
    ${t.estado === 'resuelta' ? `<button type="button" class="gk-btn" data-id="${Number(t.id)}">✔ Confirmar que quedó resuelto</button>` : ''}</article>`).join('')
  box.querySelectorAll('[data-id]').forEach(b => b.onclick = async () => {
    b.disabled = true
    const r = await api.verificar(Number(b.dataset.id))
    if (r?.error) { b.disabled = false; b.textContent = 'No se pudo: ' + r.error } else pintarTickets()
  })
}
