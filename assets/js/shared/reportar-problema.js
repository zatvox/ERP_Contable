// ============================================================================
// Reportar un problema — botón flotante presente en todo el ERP
// ============================================================================
// Por qué existe: hasta ahora los bugs llegaban por WhatsApp sin contexto y se
// perdían. Lo que diferencia esto de un Excel es que captura SOLO lo que hace
// falta para reproducir: módulo, empresa, URL y los últimos errores de consola.
// Quien reporta no tiene que saber nada de eso.
//
// Lo ve cualquier usuario. El panel de triaje (soporte.html) sólo el
// desarrollador (users.es_desarrollador, SQL 221).
import { supabase } from '../supabase-client.js?v=34'
import { getCurrentUser } from '../auth-supabase.js?v=34'
import { subirAdjuntos } from '../supabase-data.js?v=34'

const MODULOS = {
  dashboard: 'Dashboard', inventario: 'Inventario', compras: 'Compras', ventas: 'Ventas',
  crm: 'CRM', cobranzas: 'Cobranza y pagos', tesoreria: 'Tesorería', tareas: 'Tareas',
  rrhh: 'RRHH', costeo: 'Carpetas de Importación', contabilidad: 'Contabilidad',
  perfil: 'Configuración', soporte: 'Soporte', otro: 'Otro'
}

// Anillo de los últimos errores de consola. Se engancha una sola vez, al
// cargar: si se enganchara al abrir el modal ya se habría perdido el error que
// el usuario quiere reportar.
const _consola = []
function _engancharConsola() {
  const orig = console.error
  console.error = function (...args) {
    try {
      _consola.push({
        t: new Date().toISOString(),
        msg: args.map(a => (a instanceof Error ? a.message + ' | ' + (a.stack || '').split('\n')[1] : String(a?.message || a)).slice(0, 300)).join(' · ')
      })
      if (_consola.length > 15) _consola.shift()
    } catch { /* nunca romper el console.error original */ }
    return orig.apply(this, args)
  }
  window.addEventListener('error', e => {
    _consola.push({ t: new Date().toISOString(), msg: `${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`.slice(0, 300) })
    if (_consola.length > 15) _consola.shift()
  })
  window.addEventListener('unhandledrejection', e => {
    _consola.push({ t: new Date().toISOString(), msg: ('Promesa sin capturar: ' + (e.reason?.message || e.reason)).slice(0, 300) })
    if (_consola.length > 15) _consola.shift()
  })
}

function _moduloActual() {
  const p = (location.pathname.split('/').pop() || '').replace('.html', '')
  return MODULOS[p] ? p : 'otro'
}

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

let _archivos = []

function _inyectarUI() {
  if (document.getElementById('rpBtn')) return

  const css = document.createElement('style')
  css.textContent = `
    /* La mariquita del emoji es roja: sobre un círculo rojo desaparecía. El
       círculo pasa a oscuro con aro rojo — el aro mantiene la señal de
       «reportar algo» y el bicho queda legible. El halo blanco le da contorno
       contra cualquier tema. */
    #rpBtn { position:fixed; right:18px; bottom:18px; z-index:9000; width:46px; height:46px; border-radius:50%;
      cursor:pointer; background:#1e293b; border:2px solid var(--color-danger,#dc2626);
      color:#fff; font-size:21px; line-height:1; padding:0;
      display:flex; align-items:center; justify-content:center;
      text-shadow:0 0 3px rgba(255,255,255,.95), 0 0 6px rgba(255,255,255,.6);
      box-shadow:0 4px 14px rgba(0,0,0,.45); transition:transform .15s, box-shadow .15s, background .15s; }
    #rpBtn:hover { transform:translateY(-2px); background:var(--color-danger,#dc2626);
      box-shadow:0 6px 18px rgba(220,38,38,.45); }
    #rpBtn:focus-visible { outline:3px solid #fff; outline-offset:2px; }
    /* En tema claro el círculo oscuro sigue contrastando, pero se suaviza. */
    body:not(.dark) #rpBtn, body.light #rpBtn { background:#334155; }
    #rpOverlay { position:fixed; inset:0; z-index:9001; background:rgba(0,0,0,.55); display:none; align-items:center; justify-content:center; padding:16px; }
    #rpOverlay.abierto { display:flex; }
    #rpCaja { background:var(--bg-card,#1e293b); color:var(--text-primary,#e2e8f0); border-radius:12px; width:100%; max-width:560px;
      max-height:92vh; overflow:auto; box-shadow:0 20px 50px rgba(0,0,0,.5); }
    #rpCaja header { padding:16px 20px; border-bottom:1px solid var(--border-color,#334155); display:flex; justify-content:space-between; align-items:center; }
    #rpCaja header h3 { margin:0; font-size:1.05rem; }
    #rpCaja .cuerpo { padding:18px 20px; display:grid; gap:14px; }
    #rpCaja footer { padding:14px 20px; border-top:1px solid var(--border-color,#334155); display:flex; justify-content:flex-end; gap:10px; }
    #rpCaja label { display:block; font-size:.78rem; text-transform:uppercase; letter-spacing:.3px; color:var(--text-secondary,#94a3b8); margin-bottom:5px; }
    #rpCaja input[type=text], #rpCaja textarea, #rpCaja select {
      width:100%; padding:9px 11px; border-radius:7px; border:1px solid var(--border-color,#334155);
      background:var(--bg-input,#0f172a); color:inherit; font:inherit; }
    #rpCaja textarea { min-height:92px; resize:vertical; }
    #rpCtx { font-size:.76rem; color:var(--text-secondary,#94a3b8); background:rgba(148,163,184,.08);
      border-radius:7px; padding:9px 11px; line-height:1.5; }
    #rpFiles { font-size:.8rem; }
    .rp-chip { display:inline-block; background:rgba(148,163,184,.15); border-radius:5px; padding:2px 7px; margin:3px 4px 0 0; font-size:.75rem; }
  `
  document.head.appendChild(css)

  const btn = document.createElement('button')
  btn.id = 'rpBtn'
  btn.type = 'button'
  btn.title = 'Reportar un problema'
  btn.innerHTML = '🐞'
  btn.onclick = () => window.abrirReportarProblema()
  document.body.appendChild(btn)

  const ov = document.createElement('div')
  ov.id = 'rpOverlay'
  ov.innerHTML = `
    <div id="rpCaja" role="dialog" aria-modal="true" aria-labelledby="rpTitulo">
      <header>
        <h3 id="rpTitulo">🐞 Reportar un problema</h3>
        <button type="button" class="btn btn-small" onclick="window.cerrarReportarProblema()">✕</button>
      </header>
      <div class="cuerpo">
        <div>
          <label for="rpTitulo2">¿Qué pasó? *</label>
          <input type="text" id="rpTitulo2" maxlength="160" placeholder="Ej: la Comisión de Aduanas se duplicó al guardar">
        </div>
        <div>
          <label for="rpDesc">Cuéntalo con tus palabras</label>
          <textarea id="rpDesc" placeholder="Qué estabas haciendo, qué esperabas que pasara y qué pasó. Si puedes, los pasos para repetirlo."></textarea>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
          <div>
            <label for="rpTipo">Tipo</label>
            <select id="rpTipo">
              <option value="bug">Algo está fallando</option>
              <option value="mejora">Sugerencia de mejora</option>
              <option value="consulta">Duda / consulta</option>
            </select>
          </div>
          <div>
            <label for="rpSev">¿Te bloquea?</label>
            <select id="rpSev">
              <option value="bloqueante">Sí, no puedo seguir</option>
              <option value="alta">Me estorba bastante</option>
              <option value="media" selected>Puedo seguir trabajando</option>
              <option value="baja">Es un detalle</option>
            </select>
          </div>
        </div>
        <div>
          <label for="rpRef">Referencia (opcional)</label>
          <input type="text" id="rpRef" maxlength="80" placeholder="Carpeta 6, factura F001-123, lote LT-25035...">
        </div>
        <div>
          <label for="rpAdj">Capturas (opcional)</label>
          <input type="file" id="rpAdj" accept="image/*,application/pdf" multiple style="font-size:.82rem;">
          <div id="rpFiles"></div>
        </div>
        <div id="rpCtx"></div>
      </div>
      <footer>
        <button type="button" class="btn" onclick="window.cerrarReportarProblema()">Cancelar</button>
        <button type="button" class="btn btn-primary" id="rpEnviar"
          onclick="window.conCarga(this, window.enviarReporteProblema, 'Enviando…')">Enviar reporte</button>
      </footer>
    </div>`
  document.body.appendChild(ov)

  ov.addEventListener('click', e => { if (e.target === ov) window.cerrarReportarProblema() })
  document.getElementById('rpAdj').addEventListener('change', e => {
    _archivos = Array.from(e.target.files || []).slice(0, 5)
    document.getElementById('rpFiles').innerHTML = _archivos.map(f => `<span class="rp-chip">📎 ${_esc(f.name)}</span>`).join('')
  })
}

window.abrirReportarProblema = function (prellenado = {}) {
  _inyectarUI()
  const u = getCurrentUser()
  const emp = window.empresaActual?.()?.razon_social || window.empresaActual?.()?.nombre || ''
  document.getElementById('rpTitulo2').value = prellenado.titulo || ''
  document.getElementById('rpDesc').value = prellenado.descripcion || ''
  document.getElementById('rpRef').value = prellenado.referencia || ''
  document.getElementById('rpAdj').value = ''
  document.getElementById('rpFiles').innerHTML = ''
  _archivos = []
  // Se muestra lo que se va a enviar: nadie debería mandar datos sin saberlo.
  document.getElementById('rpCtx').innerHTML =
    `Se enviará junto a tu reporte: <b>${_esc(MODULOS[_moduloActual()])}</b>` +
    (emp ? ` · empresa <b>${_esc(emp)}</b>` : '') +
    (u?.nombre ? ` · como <b>${_esc(u.nombre)}</b>` : '') +
    (_consola.length ? ` · <b>${_consola.length}</b> error(es) técnicos de esta pantalla` : '')
  document.getElementById('rpOverlay').classList.add('abierto')
  document.getElementById('rpTitulo2').focus()
}

window.cerrarReportarProblema = function () {
  document.getElementById('rpOverlay')?.classList.remove('abierto')
}

window.enviarReporteProblema = async function () {
  const titulo = document.getElementById('rpTitulo2').value.trim()
  if (!titulo) {
    document.getElementById('rpTitulo2').focus()
    window.showToast?.('Escribe en una línea qué pasó', 'warning')
    return
  }
  const u = getCurrentUser()
  const empObj = window.empresaActual?.() || null

  const fila = {
    titulo,
    descripcion: document.getElementById('rpDesc').value.trim() || null,
    modulo: _moduloActual(),
    tipo: document.getElementById('rpTipo').value,
    severidad: document.getElementById('rpSev').value,
    referencia: document.getElementById('rpRef').value.trim() || null,
    origen: 'erp',
    reportado_por: u?.db_id || null,
    reportado_por_nombre: u?.nombre || u?.email || 'Desconocido',
    tenant_id: u?.tenant_id ?? null,
    empresa_id: empObj?.id ?? null,
    contexto: {
      url: location.pathname + location.search,
      empresa_nombre: empObj?.razon_social || empObj?.nombre || null,
      navegador: navigator.userAgent.slice(0, 200),
      pantalla: `${screen.width}x${screen.height}`,
      consola: _consola.slice(-10)
    }
  }

  // insert() de supabase-client devuelve null en error SIN lanzar excepción
  // (ver feedback_insert_silencioso_supabase_client.md): hay que chequearlo
  // antes de dar por bueno el reporte o de subir los adjuntos.
  const { data, error } = await supabase.from('soporte_incidencias').insert(fila).select('id, codigo').single()
  if (error || !data) {
    console.error('enviarReporteProblema:', error)
    window.showToast?.(/relation .* does not exist/i.test(error?.message || '')
      ? 'Falta correr assets/sql/221_soporte_incidencias.sql'
      : 'No se pudo enviar el reporte: ' + (error?.message || 'error desconocido'), 'danger')
    return
  }

  let avisoAdj = ''
  if (_archivos.length) {
    const r = await subirAdjuntos('incidencia', data.id, _archivos.map(f => ({ file: f, concepto: 'captura' })), u?.db_id)
    if (r?.errores?.length) avisoAdj = ` (${r.errores.length} captura(s) no se pudieron subir)`
  }

  window.cerrarReportarProblema()
  window.showToast?.(`Reporte ${data.codigo} enviado. Gracias${avisoAdj}`, 'success')
}

_engancharConsola()
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _inyectarUI)
else _inyectarUI()
