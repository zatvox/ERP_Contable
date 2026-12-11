// ============================================================================
// shared/apuntes-contables.js — C2 (2026-12-03)
// TAB "APUNTES CONTABLES" dentro de cualquier modal de documento (estilo Odoo).
// ----------------------------------------------------------------------------
// Para qué sirve: que el usuario VEA a qué cuentas va a parar el documento
// ANTES de guardarlo, y qué asiento quedó DESPUÉS. Es una radiografía, no un
// quirófano.
//
// ── LAS 8 REGLAS DE ESTE TAB (lo que evita bugs y casuísticas) ──────────────
//  1. SOLO LECTURA sobre el asiento. Desde aquí NUNCA se edita una línea, ni
//     una cuenta, ni un importe. ¿Está mal? Se corrige el DOCUMENTO (o se hace
//     un asiento manual en Contabilidad). Un asiento editable a mano desde la
//     factura es la forma más rápida de descuadrar un libro.
//  2. Lo único editable es la GLOSA del documento: texto libre que se copia a
//     la descripción del asiento. Se guarda en `glosas_contables`, ligada al
//     DOCUMENTO y no al asiento, para que sobreviva a cada regeneración.
//  3. La vista PREVIA no escribe nada: no crea período, no toca saldos, no
//     reserva numeración. Es cálculo en memoria con los datos del formulario.
//  4. Si el asiento no cuadra (debe ≠ haber) se pinta en rojo y NO se puede
//     generar. Preferimos un documento sin asiento que un libro descuadrado.
//  5. Si falta una cuenta por configurar, se dice cuál y se enlaza a
//     Contabilidad → Configuración. Nunca se inventa una cuenta por defecto.
//  6. Período cerrado = todo bloqueado, con la instrucción de cómo reabrirlo.
//  7. Si el asiento guardado YA NO coincide con el documento actual (porque
//     alguien editó la factura), sale el aviso "desactualizado" y el botón
//     Regenerar. Así nadie descubre el descuadre tres meses después.
//  8. Un documento = un asiento vivo. Regenerar reversa el anterior (queda en
//     el historial, nunca se borra) y crea el nuevo.
//
// Uso en un modal de registro (aún sin guardar):
//     montarApuntes(host, { origenTipo:'venta', leerDoc: () => datosDelForm() })
//     ... al guardar el documento:  await persistirGlosa('venta', nuevoId)
//
// Uso en un modal de detalle (ya guardado):
//     montarApuntes(host, { origenTipo:'venta', origenId: v.id, leerDoc: () => v })
// ============================================================================
import { previsualizarAsiento, asientoDeDocumento, historialAsientos, leerDocumento,
         aplicarAsiento, glosaDe, guardarGlosa, ETIQUETA_TIPO } from '../contabilidad/motor-asientos.js?v=25'
import { empresaTrabajoCtx } from '../supabase-client.js?v=25'
import { showToast } from '../helpers.js?v=25'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const nf  = x => (parseFloat(x) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const r2  = x => Math.round(((parseFloat(x) || 0) + Number.EPSILON) * 100) / 100

// Glosas escritas antes de que el documento exista (se persisten al guardarlo).
const _glosasPendientes = new Map()   // origenTipo → texto

export function glosaPendiente(origenTipo) { return _glosasPendientes.get(origenTipo) || '' }
export function limpiarGlosaPendiente(origenTipo) { _glosasPendientes.delete(origenTipo) }

/** Llamar DESPUÉS de guardar el documento, con el id recién creado. */
export async function persistirGlosa(origenTipo, origenId, empresaId = null, userId = null) {
  const txt = _glosasPendientes.get(origenTipo)
  if (!txt || !origenId) return false
  const ok = await guardarGlosa(origenTipo, origenId, txt, empresaId, userId)
  _glosasPendientes.delete(origenTipo)
  return ok
}

// ════════════════════════════════════════════════════════════════════════════
// Render
// ════════════════════════════════════════════════════════════════════════════
function _tablaLineas(lineas, { real = false } = {}) {
  if (!lineas?.length) return '<p class="reporte-vacio">Este documento no genera movimiento contable.</p>'
  let td = 0, th = 0
  const filas = lineas.map(l => {
    const codigo = real ? (l.plan_cuentas?.codigo || '—') : l.cuenta_codigo
    const nombre = real ? (l.plan_cuentas?.nombre || '') : ''
    const debe = parseFloat(l.debe) || 0, haber = parseFloat(l.haber) || 0
    td += debe; th += haber
    const me = l.moneda_original === 'USD'
      ? `<span class="ap-me" title="Importe original y T.C. aplicado">US$ ${nf(l.importe_original)} × ${l.tipo_cambio}</span>` : ''
    return `<tr>
      <td class="ap-cta"><strong>${esc(codigo)}</strong>${nombre ? `<br><span class="ap-nom">${esc(nombre)}</span>` : ''}</td>
      <td>${esc(l.descripcion || '')} ${me}</td>
      <td class="ap-num">${debe  > 0 ? nf(debe)  : ''}</td>
      <td class="ap-num">${haber > 0 ? nf(haber) : ''}</td>
    </tr>`
  }).join('')

  const cuadra = Math.abs(r2(td) - r2(th)) < 0.01
  return `
    <table class="ap-tabla">
      <thead><tr><th style="width:26%">Cuenta</th><th>Glosa de la línea</th>
        <th class="ap-num" style="width:14%">Debe</th><th class="ap-num" style="width:14%">Haber</th></tr></thead>
      <tbody>${filas}</tbody>
      <tfoot><tr class="${cuadra ? 'ap-ok' : 'ap-mal'}">
        <td colspan="2"><strong>${cuadra ? 'Totales (cuadra)' : '⚠ NO CUADRA — diferencia ' + nf(r2(td) - r2(th))}</strong></td>
        <td class="ap-num"><strong>${nf(td)}</strong></td>
        <td class="ap-num"><strong>${nf(th)}</strong></td>
      </tr></tfoot>
    </table>`
}

function _avisos(lista, { bloqueante = false } = {}) {
  if (!lista?.length) return ''
  return `<div class="ap-avisos ${bloqueante ? 'ap-avisos-rojo' : ''}">
    ${lista.map(a => `<div>• ${esc(a)}</div>`).join('')}
  </div>`
}

/** Hallazgos del validador: errores arriba (bloquean), avisos abajo. */
function _hallazgos(prev) {
  const bloque = (titulo, lista, rojo) => !lista?.length ? '' : `
    <div class="ap-avisos ${rojo ? 'ap-avisos-rojo' : ''}">
      <div style="font-weight:600;margin-bottom:4px">${titulo}</div>
      ${lista.map(h => `<div>• <span class="ap-cod">${esc(h.codigo)}</span> ${esc(h.mensaje)}${
        h.veces > 1 ? ` <span class="ap-nom">(×${h.veces})</span>` : ''}</div>`).join('')}
    </div>`
  return bloque(`⛔ ${prev.totalErrores} problema(s) que impiden contabilizar`, prev.errores, true) +
         bloque(`⚠ ${prev.totalAvisos} punto(s) a revisar`, prev.avisos_h || prev.avisos, false)
}

const _CSS = `
.ap-wrap{font-size:calc(13px * var(--font-scale, 1))}
.ap-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.ap-estado{font-weight:600;padding:3px 10px;border-radius:999px;font-size:calc(12px * var(--font-scale, 1))}
.ap-e-previo{background:#e8f0fe;color:#1a4d8f}
.ap-e-real{background:#e7f6ec;color:#17683a}
.ap-e-falta{background:#fff3cd;color:#8a6100}
.ap-e-bloq{background:#f3e3e3;color:#9b2c2c}
.ap-tabla{width:100%;border-collapse:collapse;margin-top:6px}
.ap-tabla th,.ap-tabla td{padding:6px 8px;border-bottom:1px solid var(--border-color,#e3e3e3);vertical-align:top}
.ap-tabla thead th{font-size:calc(11px * var(--font-scale, 1));text-transform:uppercase;letter-spacing:.03em;color:var(--text-secondary,#666)}
.ap-num{text-align:right;font-variant-numeric:tabular-nums}
.ap-nom{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#777)}
.ap-me{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#777);white-space:nowrap}
.ap-ok td{border-top:2px solid var(--border-color,#ccc)}
.ap-mal td{border-top:2px solid #c0392b;color:#c0392b}
.ap-avisos{margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(255,193,7,.12);
  border:1px solid rgba(255,193,7,.45);color:var(--text-primary,#333);font-size:calc(12px * var(--font-scale, 1));line-height:1.5}
.ap-avisos-rojo{background:rgba(192,57,43,.1);border-color:rgba(192,57,43,.4)}
.ap-glosa{margin-top:12px}
.ap-glosa label{display:block;font-size:calc(12px * var(--font-scale, 1));font-weight:600;margin-bottom:4px}
.ap-glosa textarea{width:100%;min-height:54px;padding:8px;border-radius:8px;
  border:1px solid var(--border-color,#ccc);background:var(--bg-input,transparent);color:inherit;font:inherit;resize:vertical}
.ap-cod{font-family:ui-monospace,monospace;font-size:calc(11px * var(--font-scale, 1));opacity:.75;border:1px solid currentColor;border-radius:4px;padding:0 3px}
.ap-hint{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#777);margin-top:4px}
.ap-hist{margin-top:12px;font-size:calc(12px * var(--font-scale, 1))}
.ap-hist summary{cursor:pointer;color:var(--text-secondary,#777)}
.ap-hist table{width:100%;border-collapse:collapse;margin-top:6px}
.ap-hist td{padding:4px 6px;border-bottom:1px dashed var(--border-color,#e3e3e3)}
.ap-rev{opacity:.6;text-decoration:line-through}
.ap-acciones{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
`

function _inyectarCSS() {
  if (document.getElementById('ap-contables-css')) return
  const st = document.createElement('style')
  st.id = 'ap-contables-css'; st.textContent = _CSS
  document.head.appendChild(st)
}

/**
 * Monta el tab. `ctx`:
 *   origenTipo   'venta' | 'compra' | 'cobro' | 'pago_proveedor' | 'guia_despacho' | 'guia_ingreso' | 'gasto'
 *   origenId     id del documento, o null/undefined si todavía no se guardó
 *   leerDoc()    función que devuelve el documento (del formulario o del registro)
 *   empresaId    opcional (por defecto, la empresa de trabajo del switch)
 *   soloLectura  true → oculta glosa y botones (roles sin permiso contable)
 *   userId       para la auditoría
 */
export async function montarApuntes(host, ctx = {}) {
  if (!host) return
  _inyectarCSS()
  const { origenTipo, leerDoc, soloLectura = false, userId = null } = ctx
  const empresaId = ctx.empresaId ?? empresaTrabajoCtx()
  const origenId  = ctx.origenId || null
  host.innerHTML = '<p class="reporte-vacio">Calculando apuntes…</p>'

  try {
    const doc  = (typeof leerDoc === 'function' ? leerDoc() : ctx.doc) || {}
    const prev = await previsualizarAsiento({ origenTipo, doc, empresaId })
    const real = origenId ? await asientoDeDocumento(origenTipo, origenId, empresaId) : null
    const hist = origenId ? await historialAsientos(origenTipo, origenId, empresaId) : []
    const glosa = origenId ? (await glosaDe(origenTipo, origenId, empresaId) || '') : glosaPendiente(origenTipo)

    const cerrado = prev.estadoPeriodo === 'cerrado'
    const faltanCuentas = (prev.avisos || []).some(a => String(a).toLowerCase().startsWith('falta configurar'))
    // El validador ya devolvió errores/avisos compactados; se separan del
    // listado plano de avisos del constructor para no duplicar mensajes.
    prev.avisos_h = prev.avisos_h || prev.avisosValidador || (prev.hallazgos || []).filter(h => h.nivel === 'aviso')
      .reduce((acc, h) => { if (!acc.find(x => x.codigo === h.codigo)) acc.push({ ...h, veces: 1 }); else acc.find(x => x.codigo === h.codigo).veces++; return acc }, [])

    // ¿El asiento guardado sigue reflejando el documento? (regla 7)
    let desactualizado = false
    if (real) {
      const tReal = r2(real.total_debe), tPrev = r2(prev.totalDebe)
      desactualizado = Math.abs(tReal - tPrev) >= 0.01 || real.lineas.length !== prev.lineas.length
    }

    const estado = cerrado ? ['ap-e-bloq', '🔒 Período cerrado']
                 : real    ? (desactualizado ? ['ap-e-falta', '⚠ Asiento desactualizado'] : ['ap-e-real', '✓ Asiento generado'])
                 : origenId ? ['ap-e-falta', '○ Sin asiento todavía']
                 : ['ap-e-previo', '👁 Vista previa (aún no se guarda)']

    const puedeGenerar = !soloLectura && !cerrado && prev.cuadra && !prev.bloquea && !faltanCuentas && !!origenId
    const lineas = real && !desactualizado ? _tablaLineas(real.lineas, { real: true }) : _tablaLineas(prev.lineas)

    host.innerHTML = `
      <div class="ap-wrap">
        <div class="ap-head">
          <div><strong>${esc(ETIQUETA_TIPO[origenTipo] || origenTipo)}</strong>
            ${real ? `<span class="ap-nom"> · Asiento <strong>${esc(real.numero_asiento)}</strong> · ${esc(real.fecha)}</span>` : ''}
            ${prev.periodo ? `<span class="ap-nom"> · Período ${esc(prev.periodo)}</span>` : ''}
          </div>
          <span class="ap-estado ${estado[0]}">${estado[1]}</span>
        </div>

        ${desactualizado ? _avisos(['El documento cambió después de generar el asiento. Regenéralo para que el libro refleje la realidad.'], { bloqueante: true }) : ''}
        ${lineas}
        ${_hallazgos(prev)}
        ${faltanCuentas ? `<div class="ap-hint">Configúralas en <strong>Contabilidad → Configuración → Cuentas por módulo</strong>.</div>` : ''}

        ${soloLectura ? '' : `
          <div class="ap-glosa">
            <label for="ap-glosa-txt">Glosa contable de este documento (opcional)</label>
            <textarea id="ap-glosa-txt" placeholder="Ej.: Venta de hilo 20/1 — pedido de campaña navideña">${esc(glosa)}</textarea>
            <div class="ap-hint">Se copia a la descripción del asiento. Se guarda junto al documento, así que no se pierde al regenerar.
              ${origenId ? '' : ' Se grabará cuando guardes el documento.'}</div>
          </div>`}

        ${hist.length > 1 ? `
          <details class="ap-hist"><summary>Historial contable (${hist.length} asientos)</summary>
            <table>${hist.map(h => `<tr class="${h.status === 'reversado' ? 'ap-rev' : ''}">
              <td>${esc(h.numero_asiento)}</td><td>${esc(h.fecha)}</td>
              <td>${esc(h.status)}</td><td class="ap-num">${nf(h.total_debe)}</td></tr>`).join('')}
            </table></details>` : ''}

        ${soloLectura ? '' : `
          <div class="ap-acciones">
            ${puedeGenerar ? `<button type="button" class="btn btn-primary btn-small" id="ap-btn-generar">
              ${real ? '🔄 Regenerar asiento' : '⚙ Generar asiento'}</button>` : ''}
            ${origenId ? `<button type="button" class="btn btn-small" id="ap-btn-glosa">💾 Guardar glosa</button>` : ''}
          </div>`}
      </div>`

    // ── Eventos ──────────────────────────────────────────────────────────
    const txt = host.querySelector('#ap-glosa-txt')
    if (txt && !origenId) txt.addEventListener('input', () => _glosasPendientes.set(origenTipo, txt.value))

    host.querySelector('#ap-btn-glosa')?.addEventListener('click', async () => {
      await guardarGlosa(origenTipo, origenId, txt?.value || '', empresaId, userId)
      showToast('Glosa guardada', 'success')
    })

    host.querySelector('#ap-btn-generar')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget
      btn.disabled = true; btn.textContent = 'Generando…'
      try {
        if (txt) await guardarGlosa(origenTipo, origenId, txt.value || '', empresaId, userId)
        const r = await aplicarAsiento({ origenTipo, origenId, doc: (typeof leerDoc === 'function' ? leerDoc() : ctx.doc) || {}, empresaId, userId })
        if (!r.ok) { showToast(r.detalle || 'No se pudo generar el asiento', 'warning'); btn.disabled = false; return }
        showToast(r.regenerado ? 'Asiento regenerado' : 'Asiento generado', 'success')
        await montarApuntes(host, ctx)
      } catch (err) {
        console.error('apuntes/generar:', err)
        showToast(err.message || 'Error al generar el asiento', 'error')
        btn.disabled = false
      }
    })
  } catch (e) {
    console.error('montarApuntes:', e)
    host.innerHTML = `<p class="reporte-vacio">No se pudieron calcular los apuntes: ${esc(e.message)}</p>`
  }
}

/**
 * Atajo para los modales de DETALLE que usan shared/detalle-tabs.js:
 * devuelve la pestaña lista para el array `extra` y la monta sola.
 */
export function pestanaApuntes(ctx) {
  const id = `ap-host-${ctx.origenTipo}-${ctx.origenId || 'nuevo'}-${Math.random().toString(36).slice(2, 7)}`
  setTimeout(() => { const h = document.getElementById(id); if (h) montarApuntes(h, ctx) }, 0)
  return { icono: '📒', titulo: 'Apuntes contables', html: `<div id="${id}"><p class="reporte-vacio">Calculando apuntes…</p></div>` }
}

/**
 * Monta el tab leyendo el documento de su tabla (para modales de detalle
 * donde solo se tiene tipo + id). Devuelve false si el tipo no se contabiliza.
 */
export async function montarApuntesDesdeBD(host, { origenTipo, origenId, empresaId = null, soloLectura = false, userId = null }) {
  if (!host || !origenId) return false
  const doc = await leerDocumento(origenTipo, origenId, empresaId)
  if (!doc) return false
  await montarApuntes(host, { origenTipo, origenId, doc, leerDoc: () => doc, empresaId, soloLectura, userId })
  return true
}
