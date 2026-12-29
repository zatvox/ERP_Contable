// ============================================================================
// ERP · IT TEAM — oficina isométrica para monitorear el soporte
// ============================================================================
// Cada puesto es una etapa real del ticket. Solo «Genko» y «Dora» usan IA; los
// demás representan etapas que hoy atiende una persona. El `api` entrega datos.
const AGENTES = [
  { id: 'genko', nom: 'Genko', rol: 'Mesa de ayuda', ia: true, col: '#35b597', x: 1, y: 1, que: 'Preguntas al chat hoy' },
  { id: 'tina', nom: 'Tina', rol: 'Triaje', col: '#e0793f', pelo: '#3b2418', x: 4, y: 1, estado: 'nueva', que: 'Tickets recién llegados' },
  { id: 'ari', nom: 'Ari', rol: 'Análisis', col: '#3b82f6', pelo: '#1d1d22', x: 7, y: 1, estado: 'analisis', que: 'Buscando la causa' },
  { id: 'luis', nom: 'Luis', rol: 'Desarrollo', col: '#8b5cf6', pelo: '#22160f', x: 7, y: 5, estado: 'desarrollo', que: 'Programando la solución' },
  { id: 'quique', nom: 'Quique', rol: 'Calidad', col: '#d5a021', pelo: '#6b4a2b', x: 4, y: 5, estado: 'resuelta', que: 'Esperando que el usuario confirme' },
  { id: 'dora', nom: 'Dora', rol: 'Manual', ia: true, col: '#d6568a', pelo: '#512b16', x: 1, y: 5, que: 'Dudas sin respuesta: faltan en el manual' },
]
const COLS = 10, FILAS = 8, TW = 72, TH = 36
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function montarOficina(raiz, api) {
  raiz.innerHTML = `
    <div class="of-top"><div id="ofKpis"></div><button type="button" class="of-btn" id="ofRec">↻ Actualizar</button></div>
    <div class="of-cuerpo"><div class="of-lienzo"><canvas aria-label="Oficina virtual del equipo de soporte"></canvas></div>
      <aside><div id="ofEquipo"></div><div id="ofDetalle"></div></aside></div>
    <p id="ofAviso" role="status"></p>`
  const cv = raiz.querySelector('canvas'), ctx = cv.getContext('2d')
  const W = (COLS + FILAS) * TW / 2 + 40, H = (COLS + FILAS) * TH / 2 + 132
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr)
  const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches
  let datos = { incidencias: [], preguntas: [] }, colas = {}, sobres = [], sel = 'genko', t = 0

  const iso = (x, y) => ({ x: (x - y) * TW / 2 + FILAS * TW / 2 + 20, y: (x + y) * TH / 2 + 112 })

  const poligono = (pts, color) => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fillStyle = color; ctx.fill() }
  const caja = (x, y, w, d, h, top, izq, der, z = 0) => {
    const a = iso(x, y), b = iso(x + w, y), c = iso(x + w, y + d), e = iso(x, y + d)
    const up = p => [p.x, p.y - h - z], lo = p => [p.x, p.y - z]
    poligono([lo(e), lo(c), up(c), up(e)], izq); poligono([lo(c), lo(b), up(b), up(c)], der); poligono([up(a), up(b), up(c), up(e)], top)
  }
  const oval = (x, y, rx, ry, color) => { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, 7); ctx.fillStyle = color; ctx.fill() }

  function fondo() {
    ctx.clearRect(0, 0, W, H)
    const o = iso(0, 0), r = iso(COLS, 0), l = iso(0, FILAS)
    poligono([[o.x, o.y], [r.x, r.y], [r.x, r.y - 70], [o.x, o.y - 70]], '#2b3a5e')
    poligono([[o.x, o.y], [l.x, l.y], [l.x, l.y - 70], [o.x, o.y - 70]], '#223052')
    for (let x = 0; x < COLS; x++) for (let y = 0; y < FILAS; y++) {
      const p = iso(x, y)
      poligono([[p.x, p.y], [p.x + TW / 2, p.y + TH / 2], [p.x, p.y + TH], [p.x - TW / 2, p.y + TH / 2]], (x + y) % 2 ? '#c9b59a' : '#d4c2a8')
    }
    ctx.fillStyle = '#fff'; ctx.font = '700 15px system-ui'; ctx.textAlign = 'center'
    ctx.fillText('ERP · IT TEAM', o.x, o.y - 76)
    caja(9.2, .4, .6, .6, 24, '#8a6a4a', '#6d5238', '#7a5c40')
    const m = iso(9.5, .7); oval(m.x, m.y - 40, 16, 18, '#3f9b62'); oval(m.x - 8, m.y - 32, 10, 11, '#4fb474')
  }

  function personaje(a, x, y, activo) {
    const paso = quieto ? 0 : Math.sin(t / (activo ? 90 : 500) + a.x) * (activo ? 1.6 : 1)
    oval(x, y, 15, 6, 'rgba(0,0,0,.22)')
    if (a.id === 'genko') {
      ctx.strokeStyle = a.col; ctx.lineWidth = 7; ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(x + 6, y - 8); ctx.quadraticCurveTo(x + 30, y - 2, x + 22, y - 20); ctx.stroke()
      oval(x, y - 17 + paso, 11, 15, a.col); oval(x, y - 15 + paso, 5, 10, '#f2d9a0')
      oval(x, y - 36 + paso, 15, 11, a.col)
      for (const s of [-1, 1]) { oval(x + s * 9, y - 44 + paso, 7, 7, a.col); oval(x + s * 9, y - 44 + paso, 4.5, 4.5, '#fff'); oval(x + s * 9, y - 43 + paso, 2.4, 2.4, '#10202b') }
      return
    }
    ctx.fillStyle = '#2d3142'; ctx.fillRect(x - 8, y - 13, 6, 13); ctx.fillRect(x + 2, y - 13, 6, 13)
    ctx.fillStyle = a.col; ctx.beginPath(); ctx.roundRect(x - 11, y - 32 + paso, 22, 21, 7); ctx.fill()
    oval(x, y - 42 + paso, 10, 11, '#d9a57b'); oval(x, y - 49 + paso, 11, 6.5, a.pelo)
    oval(x - 4, y - 41 + paso, 1.4, 1.8, '#1c1410'); oval(x + 4, y - 41 + paso, 1.4, 1.8, '#1c1410')
  }

  function puesto(a) {
    const n = (colas[a.id] || []).length, activo = n > 0
    const fase = quieto || activo ? 0 : Math.max(0, Math.sin(t / 2600 + a.x * 1.7 + a.y))
    const p = iso(a.x + .5 + fase * .7, a.y + .4)
    if (sel === a.id) { const c = iso(a.x + .7, a.y + .9); oval(c.x, c.y, 52, 26, 'rgba(53,181,151,.35)') }
    personaje(a, p.x, p.y, activo)
    caja(a.x, a.y + .9, 1.6, .7, 18, '#b08358', '#855f3d', '#976d47')
    caja(a.x + .9, a.y + 1.05, .45, .12, 17, '#1f2937', '#111827', '#374151', 18)
    const m = iso(a.x + .35, a.y + 1.25)
    for (let i = 0; i < Math.min(n, 9); i++) { ctx.fillStyle = i % 2 ? '#e8e4da' : '#fff'; ctx.fillRect(m.x - 7, m.y - 22 - i * 3, 14, 3) }
    const h = p.y - 70
    ctx.font = '600 11px system-ui'; ctx.textAlign = 'center'
    const txt = `${a.nom} · ${a.rol}${a.ia ? ' · IA' : ''}`, w = ctx.measureText(txt).width + 12
    ctx.fillStyle = 'rgba(17,24,39,.85)'; ctx.beginPath(); ctx.roundRect(p.x - w / 2, h - 12, w, 17, 8); ctx.fill()
    ctx.fillStyle = '#fff'; ctx.fillText(txt, p.x, h)
    if (n) { oval(p.x + w / 2, h - 11, 9, 9, '#ef4444'); ctx.fillStyle = '#fff'; ctx.fillText(n > 99 ? '99+' : n, p.x + w / 2, h - 7) }
  }

  function dibujar() {
    fondo()
    ;[...AGENTES].sort((a, b) => (a.x + a.y) - (b.x + b.y)).forEach(puesto)
    sobres = sobres.filter(s => s.k < 1)
    for (const s of sobres) {
      s.k += .012
      const a = iso(s.de.x + .8, s.de.y + 1), b = iso(s.a.x + .8, s.a.y + 1)
      const x = a.x + (b.x - a.x) * s.k, y = a.y + (b.y - a.y) * s.k - 30 - Math.sin(s.k * Math.PI) * 60
      ctx.fillStyle = '#fff'; ctx.fillRect(x - 9, y - 6, 18, 12); ctx.strokeStyle = '#b4802b'; ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(x - 9, y - 6); ctx.lineTo(x, y + 1); ctx.lineTo(x + 9, y - 6); ctx.stroke()
    }
  }
  function bucle(ms) { if (!cv.isConnected) return; t = ms; dibujar(); if (!quieto) requestAnimationFrame(bucle) }

  function armarColas() {
    const inc = datos.incidencias
    for (const a of AGENTES) if (a.estado) colas[a.id] = inc.filter(i => i.estado === a.estado)
    colas.genko = datos.preguntas.filter(p => p.hoy)
    colas.dora = datos.preguntas.filter(p => p.sin_respuesta || p.util === false)
  }

  function panel() {
    raiz.querySelector('#ofKpis').innerHTML = [
      ['Abiertos', datos.incidencias.filter(i => !['verificada', 'descartada'].includes(i.estado)).length],
      ['Bloqueantes', datos.incidencias.filter(i => i.severidad === 'bloqueante' && !['verificada', 'descartada'].includes(i.estado)).length],
      ['Cerrados', datos.incidencias.filter(i => i.estado === 'verificada').length],
      ['Preguntas hoy', colas.genko.length],
      ...(datos.kpi ? [['Resuelto al 1er contacto', datos.kpi.pct_resuelto_al_primer_contacto + '%'], ['Interacciones por caso', datos.kpi.interacciones_promedio]] : []),
    ].map(([k, v]) => `<span><b>${v}</b>${k}</span>`).join('')
    raiz.querySelector('#ofEquipo').innerHTML = AGENTES.map(a => `<button type="button" data-a="${a.id}" class="${a.id === sel ? 'on' : ''}"><i style="background:${a.col}"></i>${a.nom}<small>${a.rol}</small><b>${colas[a.id].length}</b></button>`).join('')
    raiz.querySelectorAll('[data-a]').forEach(b => b.onclick = () => elegir(b.dataset.a))
    const a = AGENTES.find(x => x.id === sel), cola = colas[sel]
    const det = raiz.querySelector('#ofDetalle')
    det.innerHTML = `<h3>${a.nom} · ${a.rol}</h3><p>${a.que}${a.ia ? ' (IA)' : ' (lo atiende una persona)'}</p>` +
      (cola.length ? '<ul>' + cola.slice(0, 15).map(c => `<li><b>${esc(c.codigo || '')}</b> ${esc(c.titulo || c.pregunta)}</li>`).join('') + '</ul>' : '<p class="of-libre">☕ Sin pendientes</p>') +
      (a.estado ? '<a class="of-btn" href="soporte.html">Atender en Soporte</a>' : '') +
      (sel === 'dora' ? borradorUI() : '')
    det.querySelector('#ofBorr')?.addEventListener('click', async e => {
      const id = Number(det.querySelector('#ofSel').value), out = det.querySelector('#ofOut')
      if (!id) return
      e.target.disabled = true; out.hidden = false; out.value = 'Redactando…'
      const r = await api.borrador(id).catch(() => null)
      out.value = r?.respuesta || 'No disponible: revisa que la función genko-soporte esté desplegada.'
      e.target.disabled = false
    })
  }
  function borradorUI() {
    const res = datos.incidencias.filter(i => ['resuelta', 'verificada'].includes(i.estado))
    if (!res.length) return '<p>Cuando haya tickets resueltos podrás convertirlos en artículos.</p>'
    return `<label>Convertir un ticket resuelto en artículo<select id="ofSel">${res.map(i => `<option value="${Number(i.id)}">${esc(i.codigo)} · ${esc(i.titulo)}</option>`).join('')}</select></label>
      <button type="button" class="of-btn" id="ofBorr">✍ Redactar borrador</button><textarea id="ofOut" rows="10" hidden></textarea>`
  }
  function elegir(id) { sel = id; panel(); if (quieto) dibujar() }

  cv.onclick = e => {
    const r = cv.getBoundingClientRect(), mx = (e.clientX - r.left) * W / r.width, my = (e.clientY - r.top) * H / r.height
    const cerca = AGENTES.map(a => { const p = iso(a.x + .7, a.y + .9); return { a, d: Math.hypot(mx - p.x, my - (p.y - 28)) } }).sort((x, y) => x.d - y.d)[0]
    if (cerca.d < 70) elegir(cerca.a.id)
  }

  async function cargar() {
    const antes = new Map(datos.incidencias.map(i => [i.id, i.estado]))
    const r = await api.datos()
    raiz.querySelector('#ofAviso').textContent = r.aviso || ''
    datos = r; armarColas()
    for (const i of datos.incidencias) {
      const prev = antes.get(i.id)
      if (!prev || prev === i.estado) continue
      const de = AGENTES.find(a => a.estado === prev), a = AGENTES.find(a => a.estado === i.estado)
      if (de && a) sobres.push({ de, a, k: 0 })
    }
    panel(); if (quieto) dibujar()
  }
  raiz.querySelector('#ofRec').onclick = cargar
  armarColas()
  cargar().then(() => requestAnimationFrame(bucle))
  const reloj = setInterval(() => { if (!cv.isConnected) return clearInterval(reloj); if (!document.hidden) cargar() }, 30000)
  return { cargar }
}
