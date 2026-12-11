// ============================================================================
// shared/apuntes-previo.js — Apuntes contables en los modales de REGISTRO
// (2026-12-04)
// ----------------------------------------------------------------------------
// El tab de apuntes del detalle (apuntes-contables.js) lee el documento ya
// guardado. Esto es lo contrario: lee el FORMULARIO mientras lo llenas y
// muestra el asiento que se generaría. Es una radiografía en vivo.
//
// ── GARANTÍA DE SEGURIDAD ───────────────────────────────────────────────────
// Este módulo NO ESCRIBE NADA. Ni en la base, ni en el formulario. Solo lee
// campos del DOM y llama a previsualizarAsiento(), que es una función pura.
// Por eso se puede enchufar en los modales de producción sin ningún riesgo:
// si fallara, lo peor que pasa es que el bloque no se pinte.
//
// Cada modal declara un ADAPTADOR: de qué campo sale cada dato del documento.
// Así el módulo de contabilidad no necesita saber nada de ventas ni compras.
// ============================================================================
import { previsualizarAsiento, ETIQUETA_TIPO } from '../contabilidad/motor-asientos.js?v=25'
import { empresaTrabajoCtx } from '../supabase-client.js?v=25'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const num = x => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return isNaN(v) ? 0 : v }
const nf  = x => num(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const val = id => document.getElementById(id)?.value ?? ''
const txt = id => document.getElementById(id)?.textContent ?? ''

// ── Adaptadores: modal → cómo leer el documento del formulario ──────────────
export const ADAPTADORES = {
  'modal-nueva-venta': {
    origenTipo: 'venta',
    // OJO: este modal sirve para DOS tipos de venta, Mercadería y Anticipo de
    // Cliente, y cada uno tiene su propio juego de campos de importes. Antes
    // se leían siempre los de Mercadería (ventaTotalBase/IGV/Final), que en
    // modo Anticipo están vacíos: por eso la vista previa decía "completa los
    // datos" con el formulario entero lleno.
    leer: () => {
      const esAnticipo = document.getElementById('tvBodyAnticipo')?.style.display !== 'none'
      const comun = {
        fecha:            val('ventaFechaEmision'),
        serie:            val('ventaSerie'),
        numero_comprobante: val('ventaCorrelativo'),
        tipo_documento:   val('ventaTipoComp'),
        contact_id:       val('ventaContactId') || null,
        moneda:           val('ventaMoneda') || 'PEN',
        tipo_cambio:      num(val('ventaTipoCambio')) || 1
      }
      if (esAnticipo) {
        const sub = num(val('atvSubtotal'))
        return { ...comun,
          tipo_venta:     'anticipo',
          base_imponible: sub,
          igv:            num(val('atvIGVMonto')),
          total:          num(val('atvTotal')) || sub,
          concepto:       val('atvDescripcion') || 'Anticipo de cliente' }
      }
      return { ...comun,
        tipo_venta:     'mercaderia',
        base_imponible: num(txt('ventaTotalBase')),
        igv:            num(txt('ventaTotalIGV')),
        total:          num(txt('ventaTotalFinal')),
        // Anticipos tildados en el modal: el asiento tiene que mostrar la
        // cancelación antes de guardar, no después.
        _anticipos_aplicados: window.__anticiposMarcadosVenta?.() || [] }
    },
    // Campos que, al cambiar, obligan a recalcular la vista previa.
    observar: ['ventaFechaEmision', 'ventaSerie', 'ventaTipoComp', 'ventaContactId',
               'ventaMoneda', 'ventaTipoCambio',
               'atvSubtotal', 'atvIGV', 'atvIGVMonto', 'atvTotal', 'atvDescripcion'],
    // Los totales los pinta el JS de la venta, no el usuario: se vigilan con
    // un observador del DOM en vez de con eventos de teclado.
    vigilar: ['ventaTotalBase', 'ventaTotalIGV', 'ventaTotalFinal'],
    // El cambio de chip Mercadería/Anticipo y los importes del anticipo se
    // avisan por evento, porque los escribe el propio JS.
    eventos: ['zv-anticipo-venta-montos', 'zv-tipo-venta-cambiado', 'zv-anticipos-venta-aplicados']
  },

  'modal-nueva-compra-mercaderia': {
    origenTipo: 'compra',
    leer: () => ({
      fecha:            val('nqFecha'),
      numero_comprobante: val('nqNumeroComprobante'),
      tipo_documento:   val('nqTipoComprobante'),
      contact_id:       val('nqProveedor') || null,
      moneda:           val('nqMoneda') || 'PEN',
      tipo_cambio:      num(val('nqTipoCambio')) || 1,
      base_imponible:   num(val('totalSubtotalCompra')),
      igv:              num(val('totalIGVCompra')),
      total:            num(txt('totalMontoCompra')),
      es_servicio:      false
    }),
    observar: ['nqFecha', 'nqNumeroComprobante', 'nqTipoComprobante', 'nqProveedor',
               'nqMoneda', 'nqTipoCambio', 'totalSubtotalCompra', 'totalIGVCompra'],
    vigilar: ['totalMontoCompra']
  }
}

// ════════════════════════════════════════════════════════════════════════════
const _CSS = `
.apv{margin:14px 20px 4px;border:1px solid rgba(127,127,127,.22);border-radius:10px;overflow:hidden}
.apv > summary{cursor:pointer;padding:9px 14px;font-size:calc(13px * var(--font-scale, 1));font-weight:600;
  background:rgba(127,127,127,.09);list-style:none;display:flex;align-items:center;gap:10px}
.apv > summary::-webkit-details-marker{display:none}
.apv > summary::before{content:'▸';font-size:calc(11px * var(--font-scale, 1));opacity:.7}
.apv[open] > summary::before{content:'▾'}
.apv-badge{margin-left:auto;font-size:calc(11px * var(--font-scale, 1));padding:2px 9px;border-radius:999px;font-weight:600}
.apv-ok{background:rgba(30,142,78,.2);color:#6fcf97}
.apv-mal{background:rgba(192,57,43,.2);color:#e8897e}
.apv-esp{background:rgba(127,127,127,.2);color:var(--text-secondary,#aaa)}
.apv-cuerpo{padding:10px 14px 14px;font-size:calc(12.5px * var(--font-scale, 1))}
.apv-t{width:100%;border-collapse:collapse}
.apv-t th{font-size:calc(10.5px * var(--font-scale, 1));text-transform:uppercase;letter-spacing:.03em;text-align:left;
  color:var(--text-secondary,#888);padding:4px 6px;border-bottom:1px solid var(--border-color,#333)}
.apv-t td{padding:4px 6px;border-bottom:1px solid rgba(127,127,127,.1)}
.apv-n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.apv-cod{font-family:ui-monospace,monospace;font-weight:600}
.apv-me{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#888)}
.apv-tot td{border-top:2px solid var(--border-color,#555);font-weight:700}
.apv-msg{margin-top:9px;padding:7px 10px;border-radius:7px;font-size:calc(12px * (1 + (var(--font-scale, 1) - 1) * .5));line-height:1.5}
.apv-msg.err{background:rgba(192,57,43,.1);border:1px solid rgba(192,57,43,.35)}
.apv-msg.avi{background:rgba(255,193,7,.1);border:1px solid rgba(255,193,7,.35)}
.apv-c{font-family:ui-monospace,monospace;font-size:calc(10.5px * var(--font-scale, 1));opacity:.7;border:1px solid currentColor;border-radius:4px;padding:0 3px}
`

function _css() {
  if (document.getElementById('apv-css')) return
  const st = document.createElement('style'); st.id = 'apv-css'; st.textContent = _CSS
  document.head.appendChild(st)
}

function _pintar(cuerpo, prev, origenTipo) {
  if (!prev.lineas.length) {
    cuerpo.innerHTML = `<p style="color:var(--text-secondary);margin:0">
      Completa cliente, fecha e importes para ver el asiento que se generará.</p>`
    return 'esp'
  }
  const filas = prev.lineas.map(l => `<tr>
    <td class="apv-cod">${esc(l.cuenta_codigo)}</td>
    <td>${esc(l.descripcion || '')}${l.moneda_original === 'USD'
      ? ` <span class="apv-me">US$ ${nf(l.importe_original)} × ${l.tipo_cambio}</span>` : ''}</td>
    <td class="apv-n">${num(l.debe)  ? nf(l.debe)  : ''}</td>
    <td class="apv-n">${num(l.haber) ? nf(l.haber) : ''}</td></tr>`).join('')

  const msg = (lista, cls, titulo) => !lista?.length ? '' :
    `<div class="apv-msg ${cls}"><strong>${titulo}</strong><br>${lista.map(h =>
      `<span class="apv-c">${esc(h.codigo)}</span> ${esc(h.mensaje)}${h.veces > 1 ? ` (×${h.veces})` : ''}`).join('<br>')}</div>`

  cuerpo.innerHTML = `
    <table class="apv-t">
      <thead><tr><th style="width:15%">Cuenta</th><th>Glosa</th>
        <th class="apv-n" style="width:16%">Debe</th><th class="apv-n" style="width:16%">Haber</th></tr></thead>
      <tbody>${filas}</tbody>
      <tfoot><tr class="apv-tot"><td colspan="2">${prev.cuadra ? 'Totales (cuadra)' : '⚠ No cuadra'}</td>
        <td class="apv-n">${nf(prev.totalDebe)}</td><td class="apv-n">${nf(prev.totalHaber)}</td></tr></tfoot>
    </table>
    ${msg(prev.errores, 'err', `⛔ ${prev.totalErrores} problema(s) que impiden contabilizar`)}
    ${msg((prev.hallazgos || []).filter(h => h.nivel === 'aviso')
        .reduce((a, h) => { const y = a.find(x => x.codigo === h.codigo); y ? y.veces++ : a.push({ ...h, veces: 1 }); return a }, []),
        'avi', '⚠ Puntos a revisar')}
    <p class="apv-me" style="margin:9px 0 0">
      Vista previa: no se guarda nada hasta que grabes el documento. El asiento se genera después,
      desde ${esc(ETIQUETA_TIPO[origenTipo] || 'el documento')} → 📒 Apuntes contables.</p>`

  return prev.bloquea ? 'mal' : (prev.cuadra ? 'ok' : 'mal')
}

/**
 * Engancha el bloque de vista previa a un modal de registro.
 * Seguro de llamar varias veces: si ya está montado, no duplica.
 */
export function montarApuntesPrevios(modalId) {
  const adap = ADAPTADORES[modalId]
  const modal = document.getElementById(modalId)
  if (!adap || !modal) return
  const cont = modal.querySelector('.modal-content') || modal
  if (cont.querySelector(':scope > .apv')) return
  _css()

  const det = document.createElement('details')
  det.className = 'apv'
  det.innerHTML = `<summary>📒 Apuntes contables <span class="apv-badge apv-esp">vista previa</span></summary>
                   <div class="apv-cuerpo"><p style="color:var(--text-secondary);margin:0">Calculando…</p></div>`
  const pie = cont.querySelector('.modal-footer')
  pie ? pie.before(det) : cont.appendChild(det)

  const cuerpo = det.querySelector('.apv-cuerpo')
  const badge  = det.querySelector('.apv-badge')
  let timer = null, corriendo = false

  const recalcular = async () => {
    if (!det.open || corriendo) return
    corriendo = true
    try {
      const doc = adap.leer()
      const prev = await previsualizarAsiento({ origenTipo: adap.origenTipo, doc, empresaId: empresaTrabajoCtx() })
      const estado = _pintar(cuerpo, prev, adap.origenTipo)
      badge.className = `apv-badge apv-${estado}`
      badge.textContent = estado === 'ok' ? '✓ cuadra' : estado === 'mal' ? '⚠ revisar' : 'vista previa'
    } catch (e) {
      console.warn('apuntes previos:', e)
      cuerpo.innerHTML = `<p style="color:var(--text-secondary);margin:0">No se pudo calcular la vista previa.</p>`
    } finally { corriendo = false }
  }
  const programar = () => { clearTimeout(timer); timer = setTimeout(recalcular, 250) }

  // Solo calcula cuando el usuario abre el bloque: no gasta nada si no lo mira.
  det.addEventListener('toggle', () => { if (det.open) recalcular() })

  for (const id of adap.observar || []) {
    const el = document.getElementById(id)
    if (!el) continue
    el.addEventListener('change', programar)
    el.addEventListener('input', programar)
  }
  // Los totales los escribe el propio módulo: se vigilan por mutación del DOM.
  for (const id of adap.vigilar || []) {
    const el = document.getElementById(id)
    if (!el) continue
    new MutationObserver(programar).observe(el, { childList: true, characterData: true, subtree: true })
  }
  // Avisos explícitos del módulo. Hacen falta cuando lo que cambia no es un
  // campo que el usuario teclea ni un nodo de texto que se pueda vigilar:
  // por ejemplo el chip Mercadería/Anticipo, que cambia TODO el juego de
  // importes a leer sin tocar ninguno de los <input> observados.
  for (const ev of adap.eventos || []) window.addEventListener(ev, programar)
}

/** Monta la vista previa en todos los modales de esta página que la tengan. */
export function montarApuntesPreviosDeLaPagina() {
  for (const id of Object.keys(ADAPTADORES)) montarApuntesPrevios(id)
}
