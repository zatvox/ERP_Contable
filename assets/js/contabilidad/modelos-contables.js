// ============================================================================
// contabilidad/modelos-contables.js — "Así contabiliza el sistema" (2026-12-04)
// ----------------------------------------------------------------------------
// La pantalla donde la contadora valida TODAS las reglas del motor de una sola
// vez, sin tener que registrar un documento de prueba por cada caso.
//
// Para cada tipo de documento se arma un ejemplo con cifras redondas y se
// muestra el asiento que el sistema generaría HOY, con las cuentas reales de
// la empresa activa — en soles y en dólares, lado a lado. Debajo de cada caso
// se listan las cuentas de configuración que lo alimentan, con un enlace
// mental claro: si algo está mal aquí, se corrige en Configuración.
//
// ⚠ ACLARACIÓN IMPORTANTE (origen de confusión):
// Las "Plantillas de diarios" (tabla `diarios`) son el motor ANTERIOR y el
// motor actual NO las usa. Quedan abajo, plegadas, porque siguen sirviendo
// como modelos de asientos MANUALES recurrentes (depreciación, provisiones).
// Ningún documento automático pasa por ellas.
// ============================================================================
import { previsualizarAsiento, clavesDeModelo, TIPOS_SOPORTADOS, ETIQUETA_TIPO } from './motor-asientos.js?v=25'
import { cargarConfigCuentas, guardarCuentaConfig, invalidarCacheCuentas } from './cuentas-config.js?v=25'
import { getAccountsDeEmpresa } from '../supabase-data.js?v=25'
import { crearBuscador } from '../shared/buscador-vivo.js?v=25'
import { showToast } from '../helpers.js?v=25'
import { empresaTrabajoCtx } from '../supabase-client.js?v=25'
import { empresaById } from '../empresa.js?v=25'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const n   = x => parseFloat(x) || 0
const nf  = x => n(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const hoy = () => new Date().toISOString().slice(0, 10)

// Cifras de ejemplo: redondas a propósito, para que el contador verifique la
// aritmética de un vistazo (1,000 + 180 de IGV = 1,180).
const TC = 3.5
function _ejemplo(tipo, moneda) {
  const base = { fecha: hoy(), contact_id: -1, moneda, tipo_cambio: moneda === 'USD' ? TC : 1, serie: 'FFFI' }
  switch (tipo) {
    case 'venta':          return { ...base, tipo_documento: '01', numero_comprobante: '00000001',
                                    base_imponible: 1000, igv: 180, total: 1180 }
    case 'compra':         return { ...base, serie: 'F001', tipo_documento: '01', numero_comprobante: '00001234',
                                    base_imponible: 1000, igv: 180, total: 1180, tipo_compra: 'mercaderia' }
    case 'cobro':          return { ...base, serie: '', monto: 1180, medio_pago: 'transferencia' }
    case 'pago_proveedor': return { ...base, serie: '', monto: 1180, medio_pago: 'transferencia' }
    case 'guia_despacho':  return { ...base, serie: 'T001', costo_total: 800 }
    case 'guia_ingreso':   return { ...base, serie: 'G001', valor_total: 800 }
    case 'gasto':          return { ...base, serie: '', monto: 500, concepto: 'Gasto de ejemplo' }
    default:               return base
  }
}

const EMOJI = {
  venta: '🧾', compra: '📦', cobro: '💵', pago_proveedor: '💸',
  guia_despacho: '🚚', guia_ingreso: '📥', gasto: '🧰'
}

const EXPLICA = {
  venta: 'El cliente queda debiendo el total; el ingreso y el IGV se reconocen por separado. En una nota de crédito todo se invierte.',
  compra: 'El proveedor pasa a ser acreedor por el total; el IGV se separa porque es crédito fiscal, no costo.',
  cobro: 'Entra plata al banco y baja la deuda del cliente. Si hubo retención de IGV o diferencia de cambio, salen como líneas extra.',
  pago_proveedor: 'Baja la deuda con el proveedor y sale plata del banco.',
  guia_despacho: 'Al despachar, la mercadería deja de ser inventario y se vuelve costo de ventas. Es lo que permite medir el margen real.',
  guia_ingreso: 'Al recibir, la mercadería entra al inventario. La contrapartida es la variación de existencias.',
  gasto: 'El gasto se reconoce y sale la plata de la caja o el banco.'
}

const _CSS = `
.mc-intro{padding:0 14px 10px;font-size:calc(12.5px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#999);line-height:1.55}
.mc-barra{display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:0 14px 12px}
.mc-chip{padding:4px 12px;border-radius:999px;border:1px solid var(--border-color,#555);
  background:transparent;color:inherit;cursor:pointer;font-size:calc(12px * var(--font-scale, 1))}
.mc-chip.on{background:var(--color-primary,#4a6cf7);border-color:transparent;color:#fff}
.mc-doc{margin:0 14px 14px;border:1px solid rgba(127,127,127,.2);border-radius:10px;overflow:hidden}
.mc-doc-cab{display:flex;align-items:center;gap:10px;padding:9px 13px;background:rgba(127,127,127,.09)}
.mc-doc-cab h4{margin:0;font-size:calc(13.5px * var(--font-scale, 1))}
.mc-badge{margin-left:auto;font-size:calc(11px * var(--font-scale, 1));padding:2px 9px;border-radius:999px}
.mc-ok{background:rgba(30,142,78,.2);color:#6fcf97}
.mc-mal{background:rgba(192,57,43,.2);color:#e8897e}
.mc-expl{padding:8px 13px 0;font-size:calc(12px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#999);line-height:1.5}
.mc-par{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:10px 13px 13px}
@media (max-width:1100px){.mc-par{grid-template-columns:1fr}}
.mc-caja{border:1px solid rgba(127,127,127,.16);border-radius:8px;overflow:hidden}
.mc-caja h5{margin:0;padding:6px 10px;font-size:calc(11.5px * var(--font-scale, 1));text-transform:uppercase;letter-spacing:.04em;
  background:rgba(127,127,127,.07);color:var(--text-secondary,#999)}
.mc-t{width:100%;border-collapse:collapse;font-size:calc(12px * var(--font-scale, 1))}
.mc-t td{padding:4px 9px;border-bottom:1px solid rgba(127,127,127,.09)}
.mc-t .mc-n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.mc-cod{font-family:ui-monospace,monospace;font-weight:600}
.mc-nom{font-size:calc(11px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#888)}
.mc-tot td{border-top:2px solid var(--border-color,#555);font-weight:700}
.mc-claves{padding:0 13px 12px}
.mc-claves summary{cursor:pointer;font-size:calc(12px * var(--font-scale, 1));color:var(--text-secondary,#999)}
.mc-claves .bv{width:100%;max-width:360px}
.mc-claves .bv-btn{width:100%}
.mc-claves table{width:100%;border-collapse:collapse;font-size:calc(11.5px * var(--font-scale, 1));margin-top:6px}
.mc-claves td{padding:3px 8px;border-bottom:1px dashed rgba(127,127,127,.15)}
.mc-falta{color:#e8897e}
.mc-legacy{margin:18px 14px 14px;border:1px dashed rgba(127,127,127,.35);border-radius:10px;padding:10px 13px}
.mc-legacy summary{cursor:pointer;font-weight:600;font-size:calc(13px * var(--font-scale, 1))}
.mc-legacy .mc-aviso{font-size:calc(12px * (1 + (var(--font-scale, 1) - 1) * .5));color:var(--text-secondary,#999);line-height:1.55;margin:8px 0 4px}
`

function _tabla(prev, moneda) {
  if (!prev.lineas.length) {
    return `<p style="padding:10px;margin:0;color:var(--text-secondary);font-size:calc(12px * var(--font-scale, 1))">
      ${esc(prev.avisos?.[0] || 'Sin movimiento contable con la configuración actual.')}</p>`
  }
  const filas = prev.lineas.map(l => `<tr>
    <td><span class="mc-cod">${esc(l.cuenta_codigo)}</span><br><span class="mc-nom">${esc(l.descripcion || '')}</span></td>
    <td class="mc-n">${n(l.debe)  ? nf(l.debe)  : ''}</td>
    <td class="mc-n">${n(l.haber) ? nf(l.haber) : ''}</td></tr>`).join('')
  return `<table class="mc-t"><tbody>${filas}
    <tr class="mc-tot"><td>${prev.cuadra ? 'Cuadra' : '⚠ No cuadra'}</td>
      <td class="mc-n">${nf(prev.totalDebe)}</td><td class="mc-n">${nf(prev.totalHaber)}</td></tr>
    </tbody></table>`
}

export async function renderModelosContables(hostId = 'content-diarios') {
  const host = document.getElementById(hostId)
  if (!host) return
  if (!document.getElementById('mc-css')) {
    const st = document.createElement('style'); st.id = 'mc-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  host.innerHTML = '<p class="reporte-vacio">Calculando los modelos contables…</p>'

  try {
    const emp = empresaTrabajoCtx()
    const e = empresaById(emp)
    const cfg = await cargarConfigCuentas(emp, true)

    const bloques = []
    for (const tipo of TIPOS_SOPORTADOS) {
      const [pen, usd] = await Promise.all([
        previsualizarAsiento({ origenTipo: tipo, doc: _ejemplo(tipo, 'PEN'), empresaId: emp }),
        previsualizarAsiento({ origenTipo: tipo, doc: _ejemplo(tipo, 'USD'), empresaId: emp })
      ])
      const claves = clavesDeModelo(tipo).map(({ modulo, clave }) => {
        const f = cfg?.[modulo]?.[clave]
        return { modulo, clave, id: f?.id || null, pen: f?.cuenta_codigo || null,
                 usd: f?.cuenta_codigo_usd || null, etiqueta: f?.etiqueta || clave }
      })
      const sano = pen.cuadra && usd.cuadra && !pen.bloquea && !usd.bloquea
      bloques.push({ tipo, pen, usd, claves, sano })
    }

    const malos = bloques.filter(b => !b.sano).length

    host.innerHTML = `
      <div class="card-header">
        <h3 class="card-title">Modelos contables del sistema</h3>
        <span class="ap-estado ${malos ? 'ap-e-falta' : 'ap-e-real'}">
          ${malos ? `⚠ ${malos} caso(s) por revisar` : '✓ Los 7 casos cuadran'}</span>
      </div>
      <p class="mc-intro">
        Esto es <strong>cómo contabiliza el sistema cada documento</strong>, con las cuentas reales de
        <strong>${esc(e?.nombre_comercial || 'la empresa activa')}</strong>. Cada caso usa un ejemplo de
        <strong>1,000 + 180 de IGV = 1,180</strong> (en dólares, al T.C. ${TC}) para que se pueda verificar
        la aritmética de un vistazo. Si una cuenta está mal, se corrige en
        <strong>Configuración → Cuentas por defecto de cada módulo</strong>; la estructura del asiento
        (qué va al debe y qué al haber) es fija y no se configura, porque es contabilidad, no preferencia.
      </p>

      ${bloques.map(b => `
        <div class="mc-doc">
          <div class="mc-doc-cab">
            <h4>${EMOJI[b.tipo] || '📄'} ${esc(ETIQUETA_TIPO[b.tipo] || b.tipo)}</h4>
            <span class="mc-nom">${esc(b.tipo)}</span>
            <span class="mc-badge ${b.sano ? 'mc-ok' : 'mc-mal'}">${b.sano ? '✓ correcto' : '⚠ revisar'}</span>
          </div>
          <p class="mc-expl">${esc(EXPLICA[b.tipo] || '')}</p>
          <div class="mc-par">
            <div class="mc-caja"><h5>En soles (PEN)</h5>${_tabla(b.pen, 'PEN')}</div>
            <div class="mc-caja"><h5>En dólares (USD · T.C. ${TC})</h5>${_tabla(b.usd, 'USD')}</div>
          </div>
          <div class="mc-claves">
            <details><summary>Cuentas de configuración que alimentan este caso (${b.claves.length})</summary>
              <table><tbody>${b.claves.map(c => `<tr>
                <td style="width:40%">${esc(c.etiqueta)}<br><span class="mc-nom">${esc(c.modulo)}/${esc(c.clave)}</span></td>
                <td><div data-mc-bv data-id="${c.id || ''}" data-valor="${esc(c.pen || '')}"></div></td>
                <td class="mc-cod mc-nom" style="width:18%">${c.usd ? 'USD → ' + esc(c.usd) : ''}</td>
              </tr>`).join('')}</tbody></table>
              <p class="mc-nom" style="margin:6px 0 0">
                Se puede corregir aquí mismo: al elegir otra cuenta se guarda y los ejemplos de arriba
                se recalculan. Es la misma configuración de <strong>Configuración → Cuentas por defecto</strong>.</p>
            </details>
          </div>
        </div>`).join('')}

      <details class="mc-legacy">
        <summary>🗄 Plantillas de diarios (motor anterior)</summary>
        <p class="mc-aviso">
          Estas plantillas son del <strong>motor anterior</strong> y el sistema <strong>ya no las usa</strong>
          para contabilizar documentos. Se conservan como <strong>modelos de asientos manuales recurrentes</strong>
          — depreciación mensual, provisiones, planilla — donde una plantilla sí tiene sentido porque el
          asiento no nace de un documento.<br>
          No hace falta crear plantillas nuevas por moneda ni por tipo de comprobante: de eso se encarga el
          motor con las cuentas de Configuración, como se ve arriba.
        </p>
        <div id="content-diarios-legacy">Cargando…</div>
      </details>`

    // ── Edición en la misma pantalla ─────────────────────────────────
    // La contadora valida y corrige sin saltar a otra pestaña. Al guardar se
    // recalculan los ejemplos, así ve el efecto de su cambio al instante.
    const cuentas = await getAccountsDeEmpresa(emp)
    const ops = (cuentas || []).filter(c => c.activo !== false)
      .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)))
      .map(c => ({ v: String(c.codigo), l: `${c.codigo} — ${c.nombre}`,
                   sub: [c.tipo, c.grupo_reporte].filter(Boolean).join(' · ') }))

    host.querySelectorAll('[data-mc-bv]').forEach(celda => {
      const id = celda.dataset.id
      if (!id) { celda.innerHTML = '<span class="mc-falta">sin configurar</span>'; return }
      crearBuscador(celda, {
        opciones: ops, valor: celda.dataset.valor || '',
        placeholder: 'Sin configurar', flotante: true,
        onChange: async (v) => {
          try {
            await guardarCuentaConfig(Number(id), v)
            invalidarCacheCuentas()
            showToast('Cuenta actualizada — recalculando modelos…', 'success')
            await renderModelosContables(hostId)
          } catch (err) { showToast(err.message, 'error') }
        }
      })
    })

    // La tabla antigua se pinta dentro del bloque plegado, intacta.
    const det = host.querySelector('.mc-legacy')
    det?.addEventListener('toggle', async function una() {
      if (!det.open) return
      det.removeEventListener('toggle', una)
      try {
        const m = await import('../contabilidad.js?v=25')   // renderDiarios vive ahí
        if (typeof window.renderDiariosLegacy === 'function') await window.renderDiariosLegacy()
      } catch { /* la tabla antigua es opcional */ }
    })
  } catch (e) {
    console.error('modelos contables:', e)
    host.innerHTML = `<p class="reporte-vacio">Error: ${esc(e.message)}</p>`
  }
}
