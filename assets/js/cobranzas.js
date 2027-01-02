// ============================================================================
// COBRANZAS.JS — Cuentas por Cobrar / por Pagar, Cobros, Pagos, Retenciones
// ============================================================================
// Fase 2: menú por grupos, filtros avanzados en los listados, tab de Reportes
// con tablas dinámicas, tab de Configuración e integración con Bancos
// (cada cobro/pago genera opcionalmente su movimiento bancario y actualiza el
// saldo de la cuenta).
// ============================================================================

import { textoAsociado } from './shared/contacto-asociado.js?v=67'
import { hoyLima } from './shared/fecha-lima.js?v=67'
import { getCurrentUser } from './auth-supabase.js?v=67'
import { supabase, empresaTrabajoCtx } from './supabase-client.js?v=67'
import { miniaturaArchivoHTML, pintarMiniaturaArchivo } from './shared/adj-preview.js?v=67'
import { tabularDetalle, dtInsignia } from './shared/detalle-tabs.js?v=67'
import { montarConexiones } from './shared/detalle-conectado.js?v=67'
import { vincularTCaFecha, marcarTC } from './shared/tc-fecha.js?v=67'
import { getTipoCambioDia } from './sunat-api.js?v=67'
import { badgeDetraccion, abrirModalDetraccion } from './shared/detraccion.js?v=67'
import {
  getCuentasCobrar, updateCuentaCobrar,
  getCuotasCobrar, updateCuotaCobrar, getAntiguedadCxC,
  getCuotasPagar, updateCuotaPagar, deleteCuotaCobrar, deleteCuotaPagar,
  addTerminoPago, updateTerminoPago, deleteTerminoPago,
  addTerminoPagoCuota, deleteTerminoPagoCuota, getTerminosPagoCuotas,
  getCuentasPagar, updateCuentaPagar, updateCompra,
  getCobros, addCobro, updateCobro, deleteCobro, getCobroById,
  getPagosProveedores, addPagoProveedor, updatePagoProveedor, deletePagoProveedor, getPagoProveedorById,
  getCuentaCobrarById, getCuentaPagarById, getBancoById, deleteCuentaCobrar, deleteCuentaPagar,
  getMovimientosBanco, deleteMovimientoBanco, updateMovimientoBanco, crearAsientoContable,
  getJournalEntryByReferencia, getJournalEntryLinesByEntry, eliminarAsientoContable, getAccounts,
  getContacts,
  getBancos, updateBanco, addMovimientoBanco,
  getLetrasCambio, addLetraCambio, updateLetraCambio, deleteLetraCambio,
  getSuppliers, getCuentasGasto, addCompra, addCompraDetalle, addCuentaPagar,
  generarAsientoCobroCliente, generarAsientoPagoProveedor, crearAsientoCancelacionME, crearAsientoMultiME, ctaCob,
  subirAdjuntos, getAdjuntos, getConteoAdjuntos, getUrlAdjunto, eliminarAdjunto, eliminarAdjuntosDe, ADJ_CONCEPTOS
} from './supabase-data.js?v=67'
import { cuentasParaCobroPago } from './shared/cuentas-cobro-pago.js?v=67'
import { showToast, formatNumber, fechaDMY, hacerTablaOrdenable, numComp } from './helpers.js?v=67'
import { initModuleNavDropdowns, initSubtabs, menuAccionesFila } from './main.js?v=67'
import { getModuloConfig, renderConfiguracionTab, aplicarPreferenciasVista } from './config-modulo.js?v=67'
import { cacheado, invalidarVarios } from './data-cache.js?v=67'
import { renderEstadoCuentaCliente } from './estado-cuenta.js?v=67'
import { initCobroMasivo, htmlSeccionLote } from './cobro-masivo.js?v=67'
import { pintarBotonVouchers, avisoVouchersEnCobro } from './vouchers-app.js?v=67'
import { abrirPrevisualizarLetras } from './letras-imprimir.js?v=67'
// ND ↔ refinanciación y NC → letras (SQL 192): que la misma deuda no quede en la CxC y en las letras
import { ndsLibres, vincularNDaRefin, desvincularND, marcarNoRequiereND } from './shared/notas-letras.js?v=67'
import { initRetencionCRE } from './retencion-cre.js?v=67'
import { columnasAuto } from './col-menu.js?v=67'
import { badgeEmpresa, nombreEmpresa } from './empresa.js?v=67'
import { montarBuscadorOdoo, estadoBuscador, aplicarFiltros, fijarFiltro } from './shared/buscador-odoo.js?v=67'
import { crearReporte, diasVencidos, tramoAntiguedad, nombreMes, mesActual, descargarCSV } from './reportes.js?v=67'
import { convertirVarios, refrescarBuscador } from './buscador-select.js?v=67'
import { saldoCuota, estadoCuota, repartirEntreCuotas, getTerminosConCuotas, invalidarCacheTerminos } from './cronograma.js?v=67'

const MODULO = 'cobranzas'

let _cfg          = getModuloConfig(MODULO)
let _contactsMap  = {}
let _bancosMap    = {}
let _bancos       = []
let _cxcList      = []
let _cxpList      = []
let _cobrosList   = []
let _pagosList    = []
let _letrasCache  = []
let _cobroRetencionPendiente = 0
let _reportesListos = {}

/** Tasa de retención configurable (Configuración → Retención de IGV %). */
function tasaRetencion() { return (parseFloat(_cfg.retencionIgvPct) || 3) / 100 }

// ============================================================================
// INIT
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  try {
    aplicarPreferenciasVista(MODULO)
    _cfg = getModuloConfig(MODULO)

    const user = getCurrentUser()
    const userDisplay = document.getElementById('userDisplay')
    if (userDisplay && user) userDisplay.textContent = user.nombre || user.email

    initTabs()
    initModuleNavDropdowns('#cobTabs')
    initSubtabs('#cob-subtabs-reportes', (panel) => construirReporte(panel))

    // Los selects de CxC/CxP listan un documento por línea y crecen rápido.
    document.getElementById('cobroBanco')?.addEventListener('change', () => window._cpRecalc('cobro', 'banco'))
    document.getElementById('pagoBanco')?.addEventListener('change', () => window._cpRecalc('pago', 'banco'))
    convertirVarios([
      { id: 'cobroSelectCxC',   contactos: true, placeholder: 'Escribe el cliente o el N° de comprobante...',   sinResultados: 'Sin cuentas por cobrar pendientes' },
      { id: 'pagoSelectCompra', contactos: true, placeholder: 'Escribe el proveedor o el N° de comprobante...', sinResultados: 'Sin cuentas por pagar pendientes' },
      { id: 'cobroBanco',       placeholder: 'Escribe el banco o N° de cuenta...',             sinResultados: 'Sin cuentas bancarias' },
      { id: 'pagoBanco',        placeholder: 'Escribe el banco o N° de cuenta...',             sinResultados: 'Sin cuentas bancarias' },
      // Canje en letras: buscador en vivo por cliente/proveedor, comprobante o monto (2026-12-01)
      { id: 'letCuota',         contactos: true, placeholder: 'Escribe el cliente, el N° de comprobante o el monto...', sinResultados: 'Sin documentos con saldo pendiente' }
    ])

    const [contactos, bancos] = await Promise.all([
      cacheado('contactos', getContacts),
      cacheado('bancos', getBancos)
    ])
    contactos.forEach(c => { _contactsMap[c.id] = c })
    _bancos = bancos
    bancos.forEach(b => { _bancosMap[b.id] = b })

    // La caja efectivo no entra en cobros ni pagos (INC-0003): va por Tesorería.
    const optBancos = cuentasParaCobroPago(bancos).map(b =>
      `<option value="${b.id}">${b.nombre} — ${b.numero_cuenta} (${b.moneda})</option>`
    ).join('')
    const selCobro = document.getElementById('cobroBanco')
    const selPago  = document.getElementById('pagoBanco')
    if (selCobro) selCobro.innerHTML = '<option value="">-- Seleccione banco --</option>' + optBancos
    if (selPago)  selPago.innerHTML  = '<option value="">-- Seleccione banco --</option>' + optBancos

    const avisoBanco = _cfg.autoMovBanco
      ? 'Se registrará el movimiento bancario automáticamente.'
      : 'El movimiento bancario NO se registra automáticamente (ver Configuración).'
    const ab1 = document.getElementById('cobro-banco-aviso'); if (ab1) ab1.textContent = avisoBanco
    const ab2 = document.getElementById('pago-banco-aviso');  if (ab2) ab2.textContent = avisoBanco

    const periodoEl = document.getElementById('retencionesPeriodo')
    if (periodoEl) periodoEl.value = mesActual()

    renderConfiguracionTab(MODULO, 'cob-config-container', {
      onGuardar: () => { _cfg = getModuloConfig(MODULO); showToast('Configuración guardada. Algunos cambios requieren recargar.', 'success') }
    })

    await Promise.all([
      cargarCxC(), cargarCxP(), cargarCobrosRecientes(), cargarPagosRecientes(), cargarRetenciones(),
      precargarRefacturables()   // Sets para el ⋮ 'Refacturar' (2026-12-12)
    ])
    // Columnas ordenables asc/desc en todos los listados del módulo
    document.querySelectorAll('.tab-content:not(#tab-reportes) table').forEach(hacerTablaOrdenable)
    calcularKPIs()
    _initCobroMasivo()
    _initRetencionCRE()
    // Menú ⋮ (mostrar/ocultar columnas) en todas las tablas de trabajo del módulo
    document.querySelectorAll('.tab-content:not(#tab-reportes):not(#tab-configuracion) table').forEach(t => {
      const tab = t.closest('.tab-content')?.id?.replace('tab-', '') || 'x'
      columnasAuto(t, `cob_${tab}`, { ocultas: tab === 'cobros' ? ['Asiento'] : [] })
    })
  } catch (e) {
    console.error('cobranzas DOMContentLoaded:', e)
    showToast('Error al cargar el módulo: ' + e.message, 'danger')
  }
})

function initTabs() {
  const btns     = document.querySelectorAll('#cobTabs .tab-btn')
  const contents = document.querySelectorAll('.tab-content')
  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      btns.forEach(b => b.classList.remove('active'))
      contents.forEach(c => c.classList.remove('active'))
      btn.classList.add('active')
      const nombre = btn.getAttribute('data-tab')
      document.getElementById(`tab-${nombre}`)?.classList.add('active')
      if (nombre === 'terminos' || nombre === 'configuracion') renderTerminosPago()
      if (nombre === 'letras') {
        // "Letras por Cobrar" / "Letras por Pagar" comparten la vista; el botón
        // fija el chip de tipo en el buscador (2026-12-24).
        const t = btn.dataset.letraTipo
        if (t !== undefined) {
          const key = t ? `t_${t}` : ''
          // Si aún no está montado, cargarLetras lo monta y luego reintentamos.
          if (!fijarFiltro('letras', key, ['t_emitida', 't_recibida'])) {
            window.cargarLetras().then(() => fijarFiltro('letras', key, ['t_emitida', 't_recibida']))
              .then(() => window.cargarLetras())
            return
          }
        }
        window.cargarLetras()
      }
      if (nombre === 'recibos') window.cargarRecibos()
      if (nombre === 'reportes') {
        const activo = document.querySelector('#cob-subtabs-reportes .subtab.active')?.getAttribute('data-sub') || 'rep-estado-cuenta'
        construirReporte(activo)
      }
    })
  })
  const hoy = hoyLima()
  const f1 = document.getElementById('cobroFecha'); if (f1) f1.value = hoy
  const f2 = document.getElementById('pagoFecha');  if (f2) f2.value = hoy
}

window.irATab = function(nombre) {
  document.querySelector(`#cobTabs .tab-btn[data-tab="${nombre}"]`)?.click()
}

window._cobRefrescar = () => _refrescarTodo()   // ↺ Actualizar: fuerza lectura real de la BD
function _refrescarTodo() {
  invalidarVarios(['cuentas_cobrar', 'cuentas_pagar', 'cobros', 'pagos_proveedores', 'bancos', 'cuotas_cobrar', 'cuotas_pagar', 'letras_cambio', 'letras_abonos'])
  _cuotasCache = []
  _cuotasPagarCache = []
  _reportesListos = {}
}

function _nombreContacto(id) {
  const c = _contactsMap[id]
  return c?.razon_social || c?.nombre || `ID ${id}`
}

// ============================================================================
// KPIs
// ============================================================================

function calcularKPIs() {
  try {
    const hoy = hoyLima()
    let cxcPend = 0, cxcVenc = 0, cxcVencDocs = 0, cxpPend = 0, cxpVenc = 0

    _cxcList.forEach(c => {
      if (c.estado === 'cobrado' || c.estado === 'anulado') return
      const saldo = _saldoCxC(c)
      if (saldo <= 0.01) return
      cxcPend += saldo
      if (c.fecha_vencimiento && c.fecha_vencimiento < hoy) { cxcVenc += saldo; cxcVencDocs++ }
    })

    _cxpList.forEach(c => {
      if (c.estado === 'pagado' || c.estado === 'anulado') return
      const saldo = _saldoCxP(c)
      if (saldo <= 0.01) return
      cxpPend += saldo
      if (c.fecha_vencimiento && c.fecha_vencimiento < hoy) cxpVenc += saldo
    })

    _set('kpi-cxc-pendiente', `S/ ${formatNumber(cxcPend)}`)
    _set('kpi-cxc-vencida',   `S/ ${formatNumber(cxcVenc)}`)
    _set('kpi-cxp-pendiente', `S/ ${formatNumber(cxpPend)}`)

    const neta = cxcPend - cxpPend
    const elNeta = document.getElementById('kpi-posicion-neta')
    if (elNeta) {
      elNeta.textContent = `S/ ${formatNumber(neta)}`
      elNeta.style.color = neta >= 0 ? 'var(--color-success)' : 'var(--color-danger)'
    }

    _set('kpi-cxc-pendiente-sub', `${_cxcList.filter(c => c.estado !== 'cobrado').length} documentos`)
    _set('kpi-cxc-vencida-sub',   cxcVencDocs ? `${cxcVencDocs} documento(s) vencido(s)` : 'Sin vencidos ✅')
    _set('kpi-cxp-pendiente-sub', cxpVenc > 0 ? `S/ ${formatNumber(cxpVenc)} vencido` : 'Sin vencidos ✅')
  } catch (e) { console.error('calcularKPIs:', e) }
}

function _set(id, texto) { const el = document.getElementById(id); if (el) el.textContent = texto }

// Saldo exigible real. Fórmula completa:
//   total + notas de débito − notas de crédito − cobrado − retenido
// Las notas ajustan el importe del comprobante sin que haya movido dinero,
// así que tienen que entrar aquí o el saldo mostraría una deuda que ya no
// existe (NC) o se quedaría corta (ND).
// ── Moneda junto al importe (estándar 2026-10-22) ────────────────────────────
// Criterio: tabla con varias monedas → columna "Moneda" (+ totales por moneda);
// tabla de UN documento → la moneda va en el encabezado "Monto (USD)";
// fichas / filas sueltas → la moneda pegada al importe con _fm().
const _monCod = m => (m || 'PEN').toUpperCase() === 'USD' ? 'USD' : 'PEN'
const _mon = m => `<span class="mon mon-${_monCod(m).toLowerCase()}">${_monCod(m)}</span>`
const _fm = (v, m) => `${_mon(m)}${formatNumber(v)}`
/** Totales por moneda: { PEN: n, USD: n } → "PEN 1.00<br>USD 2.00" (solo las que tengan movimiento). */
const _fmTotales = t => ['PEN', 'USD'].filter(k => Math.abs(t[k] || 0) > 0.004).map(k => _fm(t[k], k)).join('<br>') || _fm(0, 'PEN')
const _sumaMon = (t, m, v) => { const k = _monCod(m); t[k] = (t[k] || 0) + (parseFloat(v) || 0) }

function _saldoCxC(c) {
  return parseFloat(c.monto_total || 0)
       + parseFloat(c.monto_notas_debito || 0)
       - parseFloat(c.monto_notas_credito || 0)
       - parseFloat(c.monto_cobrado || 0)
       - parseFloat(c.monto_retenido || 0)
       - parseFloat(c.monto_canjeado || 0)
       - parseFloat(c.monto_anticipo_aplicado || 0)
}
// ── Validación contra BD (2026-10-13) ───────────────────────────────────────
// Las listas en memoria (_cxcList/_cxpList) pueden estar viejas si otro usuario
// cobró/pagó desde otra PC. Antes de registrar se relee el documento de la BD.
async function _docFrescoCP(esCobro, id) {
  const d = esCobro ? await getCuentaCobrarById(id) : await getCuentaPagarById(id)
  if (d) {   // actualiza la caché para que la tabla muestre lo real
    const lista = esCobro ? _cxcList : _cxpList
    const i = lista.findIndex(x => x.id === id)
    if (i >= 0) lista[i] = { ...lista[i], ...d }
  }
  return d
}
/** Mismo documento + misma fecha + mismo importe ya registrado → posible duplicado. */
async function _posibleDuplicadoCP(esCobro, docId, fecha, monto) {
  try {
    const { data } = await supabase.from(esCobro ? 'cobros' : 'pagos_proveedores').select('id, fecha, monto, created_at')
      .eq(esCobro ? 'cxc_id' : 'cxp_id', docId).eq('fecha', fecha)
    return (data || []).find(x => Math.abs(parseFloat(x.monto) - monto) < 0.01) || null
  } catch { return null }
}

/**
 * Validación de duplicados por N° de OPERACIÓN (2026-10-23). Devuelve true si
 * se puede grabar. Reglas:
 *  1. Mismo N° de operación + mismo banco en ESTE documento → BLOQUEA: es el
 *     mismo depósito registrado dos veces.
 *  2. Mismo N° de operación + mismo banco en OTRO documento → confirma: un
 *     depósito puede pagar varias facturas (mejor usar Cobro masivo).
 *  3. Mismo documento + fecha + importe con OTRO N° de operación → confirma
 *     mostrando los N° de operación; si confirmas se graba como operación aparte.
 *  4. Mismo documento + fecha + importe SIN N° de operación → confirma y
 *     recomienda escribirlo.
 */
async function _validarDuplicadoOperacion(esCobro, { docId, fecha, monto, bancoId, numOp }) {
  const tabla = esCobro ? 'cobros' : 'pagos_proveedores'
  const campoDoc = esCobro ? 'cxc_id' : 'cxp_id'
  const que = esCobro ? 'cobro' : 'pago'
  const op = (numOp || '').trim()
  const norm = v => String(v || '').trim().replace(/^0+(?=\d)/, '').toLowerCase()
  const opDe = x => x.numero_operacion || x.referencia || ''
  try {
    if (op) {
      let q = supabase.from(tabla).select(`id, ${campoDoc}, fecha, monto, banco_id, referencia, numero_operacion`)
        .or(`numero_operacion.ilike."*${norm(op).replace(/["*,()]/g, '')}",referencia.ilike."*${norm(op).replace(/["*,()]/g, '')}"`)
      const { data } = await q
      const mismos = (data || []).filter(x => norm(opDe(x)) === norm(op) && (!bancoId || !x.banco_id || Number(x.banco_id) === Number(bancoId)))
      const enEste = mismos.find(x => Number(x[campoDoc]) === Number(docId))
      if (enEste) {
        showToast(`⛔ La operación N° ${op} ya está registrada en este documento (${que} del ${fechaDMY(enEste.fecha)} por ${formatNumber(enEste.monto)}). No se graba dos veces el mismo depósito.`, 'danger', 10000)
        return false
      }
      if (mismos.length && !esCobro) {
        const otros = mismos.map(x => {
          const d = _cxpList.find(c => c.id === x[campoDoc])
          return `• ${d ? _descDocCP(d) : 'doc #' + x[campoDoc]} — ${fechaDMY(x.fecha)} — ${formatNumber(x.monto)}`
        }).join('\n')
        if (!confirm(`⚠️ La operación N° ${op} (misma cuenta) ya se usó en otro(s) documento(s):\n${otros}\n\nSi es UN depósito que paga varias facturas está bien.\n¿Registrar igual?`)) return false
      }
      if (mismos.length && esCobro) {
        // 2026-11-09: muestra lo ya registrado y sugiere el flujo correcto (Cobro masivo → 🧾 Varios recibos)
        const r = await _dialogoOpEnOtroDoc(op, mismos)
        if (r === 'masivo') {
          const cid = _cxcList.find(c => c.id === Number(docId))?.contact_id || null
          window.closeModal?.('modal-registrar-cobro')
          window.abrirCobroMasivo?.(cid, { modo: 'recibos' })
          return false
        }
        if (r !== 'seguir') return false
      }
    }
    const { data: mismoDia } = await supabase.from(tabla).select('id, fecha, monto, referencia, numero_operacion')
      .eq(campoDoc, docId).eq('fecha', fecha)
    const iguales = (mismoDia || []).filter(x => Math.abs(parseFloat(x.monto) - monto) < 0.01)
    if (iguales.length) {
      const lista = iguales.map(x => `• ${fechaDMY(x.fecha)} — ${formatNumber(x.monto)} — Op. ${opDe(x) || 'sin N°'}`).join('\n')
      const msg = op
        ? `⚠️ Este documento ya tiene ${iguales.length} ${que}(s) por el mismo importe y fecha:\n${lista}\n\nEl nuevo tiene la operación N° ${op} (distinta).\n¿Es otro depósito? Se grabará como una operación aparte.`
        : `⚠️ Este documento ya tiene ${iguales.length} ${que}(s) por el mismo importe y fecha:\n${lista}\n\nEl nuevo NO tiene N° de operación: escríbelo para distinguirlo.\n¿Registrar igual?`
      if (!confirm(msg)) return false
    }
  } catch (e) { console.warn('_validarDuplicadoOperacion:', e.message) }
  return true
}
/**
 * Aviso del Registrar Cobro individual (2026-11-09): el N° de operación ya está en
 * OTRO documento. No bloquea: muestra lo registrado y ofrece el flujo correcto.
 * Devuelve 'seguir' | 'masivo' | 'cancelar'.
 */
async function _dialogoOpEnOtroDoc(op, mismos) {
  let full = mismos
  try {
    const { data } = await supabase.from('cobros').select('id, cxc_id, fecha, monto, moneda, numero_recibo, lote_id, banco_id').in('id', mismos.map(x => x.id))
    if (data?.length) full = data
  } catch (_) {}
  const enLote = full.some(x => x.lote_id)
  const filas = full.map(x => {
    const d = _cxcList.find(c => c.id === x.cxc_id)
    return `<tr><td>${_esc(d ? _descDocCP(d) : 'doc #' + x.cxc_id)}</td><td>${fechaDMY(x.fecha)}</td><td style="text-align:right;">${_esc(x.moneda || '')} ${formatNumber(x.monto)}</td><td>${_esc(x.numero_recibo || '—')}</td><td>${x.lote_id ? `L${x.lote_id}` : 'individual'}</td></tr>`
  }).join('')
  return new Promise(resolve => {
    const m = document.createElement('div')
    m.className = 'modal show'; m.style.zIndex = 3000
    m.innerHTML = `<div class="modal-content" style="max-width:640px; width:min(94vw,640px); padding:20px;">
      <h3 style="margin:0 0 8px;">⚠️ La operación N° ${_esc(op)} ya está registrada</h3>
      <p style="margin:0 0 10px; color:var(--text-secondary); font-size:0.9rem;">Misma cuenta, en otro(s) documento(s):</p>
      <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow-x:auto; margin-bottom:10px;">
        <table style="width:100%; border-collapse:collapse; margin:0; font-size:0.85rem;"><thead><tr style="background:var(--bg-secondary);"><th>Documento</th><th>Fecha</th><th style="text-align:right;">Importe</th><th>Recibo</th><th>Registro</th></tr></thead><tbody>${filas}</tbody></table></div>
      <p style="margin:0 0 14px; font-size:0.88rem; line-height:1.45;">Si es <b>un solo voucher</b> que paga varias facturas, lo correcto es ${enLote
        ? 'agregar este documento a ese cobro masivo: <b>deshazlo</b> (Ver detalle → Deshacer) y vuelve a registrarlo con todos los documentos.'
        : '<b>eliminar el cobro anterior</b> y registrar todo junto en <b>Cobro masivo</b> (con <b>🧾 Varios recibos</b> si la oficina emitió un recibo por factura). Así el banco recibe un solo ingreso.'}
        <br><small style="color:var(--text-secondary);">Registrarlo aparte aquí crea un segundo ingreso en el banco por el mismo voucher.</small></p>
      <div style="display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap;">
        <button class="btn btn-secondary btn-small" data-r="cancelar">Cancelar</button>
        <button class="btn btn-secondary btn-small" data-r="seguir">Registrar igual</button>
        <button class="btn btn-primary btn-small" data-r="masivo">🧾 Abrir Cobro masivo</button>
      </div></div>`
    document.body.appendChild(m)
    const cerrar = r => { m.remove(); resolve(r) }
    m.querySelectorAll('[data-r]').forEach(b => { b.onclick = () => cerrar(b.dataset.r) })
    m.addEventListener('click', e => { if (e.target === m) cerrar('cancelar') })
  })
}

/** Suma de lo cobrado/pagado por los OTROS registros del documento (para revertir sin descuadrar). */
async function _sumaOtrosCP(esCobro, docId, excluirId) {
  try {
    const { data, error } = await supabase.from(esCobro ? 'cobros' : 'pagos_proveedores')
      .select(esCobro ? 'id, monto, monto_retencion' : 'id, monto').eq(esCobro ? 'cxc_id' : 'cxp_id', docId).neq('id', excluirId)
    if (error) throw error
    return { monto: _r2((data || []).reduce((s, x) => s + (parseFloat(x.monto) || 0), 0)),
             ret:   _r2((data || []).reduce((s, x) => s + (parseFloat(x.monto_retencion) || 0), 0)) }
  } catch (e) { console.warn('_sumaOtrosCP:', e.message); return { monto: 0, ret: 0 } }
}

function _saldoCxP(c) {
  return parseFloat(c.monto_total || 0)
       + parseFloat(c.monto_notas_debito || 0)
       - parseFloat(c.monto_notas_credito || 0)
       - parseFloat(c.monto_pagado || 0)
       - parseFloat(c.monto_canjeado || 0)
       - parseFloat(c.monto_anticipo_aplicado || 0)
}

// ============================================================================
// CxC — LISTADO
// ============================================================================

let _porConfirmarCxC = {}   // cxc_id → { monto, vouchers, ultima_fecha, subido_por } (vouchers de la app por confirmar)
// ── Buscador estilo Odoo de Cuentas por Cobrar (2026-12-24) ────────────────
// Reemplaza los 6 filtros sueltos. Por defecto, sin filtros marcados, se ven
// SOLO las pendientes y parciales: es lo que la oficina mira a diario.
const FILTROS_CXC = [
  { key: 'pendiente', label: 'Pendiente',  grupo: 'estado' },
  { key: 'parcial',   label: 'Parcial',    grupo: 'estado' },
  { key: 'cobrado',   label: 'Cobrado',    grupo: 'estado' },
  { key: 'anulado',   label: 'Anulado',    grupo: 'estado' },
  { key: 'por_confirmar', label: '⏳ Por confirmar (voucher de la app)', grupo: 'estado' },
  { key: 'vencido',     label: 'Vencidas',     grupo: 'venc', sep: true },
  { key: 'porvencer',   label: 'Por vencer',   grupo: 'venc' },
  { key: 'alcorriente', label: 'Al corriente', grupo: 'venc' },
  { key: 'PEN', label: 'Soles (PEN)',  grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'con_letras',  label: 'Canjeadas en letras', grupo: 'otros', sep: true },
  { key: 'con_retencion', label: 'Con retención',     grupo: 'otros' }
]

const GRUPOS_CXC = [
  { key: 'cliente', label: 'Cliente',  valor: c => _nombreContacto(c.contact_id) || '(sin cliente)' },
  { key: 'estado',  label: 'Estado',   valor: c => c.estado || '-' },
  { key: 'moneda',  label: 'Moneda',   valor: c => c.moneda || 'PEN' },
  { key: 'empresa', label: 'Empresa',  valor: c => nombreEmpresa(c.empresa_id) || '-' },
  { key: 'mes_em',  label: 'Mes de emisión',     valor: c => String(c.fecha_emision || '').slice(0, 7) || '-' },
  { key: 'mes_ven', label: 'Mes de vencimiento', valor: c => String(c.fecha_vencimiento || '').slice(0, 7) || '-' },
  { key: 'serie',   label: 'Serie',    valor: c => c.serie || '-' }
]

// Campos para filtro/grupo personalizado: también los que no son columnas.
const CAMPOS_CXC = [
  ...GRUPOS_CXC.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'comprobante', label: 'N° de comprobante', valor: c => `${c.serie || ''}-${numComp(c.numero_comprobante)}` },
  { key: 'packing',     label: 'Packing (PK)',   valor: c => _pkDeCxc(c) || '' },
  { key: 'fecha_em',    label: 'Fecha de emisión',     valor: c => c.fecha_emision || '' },
  { key: 'fecha_ven',   label: 'Fecha de vencimiento', valor: c => c.fecha_vencimiento || '' },
  { key: 'total',       label: 'Monto total',    valor: c => String(c.monto_total ?? '') },
  { key: 'cobrado',     label: 'Monto cobrado',  valor: c => String(c.monto_cobrado ?? '') },
  { key: 'canjeado',    label: 'Monto canjeado en letras', valor: c => String(c.monto_canjeado ?? '') },
  { key: 'retenido',    label: 'Monto retenido', valor: c => String(c.monto_retenido ?? '') },
  { key: 'nc',          label: 'Notas de crédito', valor: c => String(c.monto_notas_credito ?? '') },
  { key: 'nd',          label: 'Notas de débito',  valor: c => String(c.monto_notas_debito ?? '') },
  { key: 'anticipo',    label: 'Anticipo aplicado', valor: c => String(c.monto_anticipo_aplicado ?? '') },
  { key: 'tipo_comp',   label: 'Tipo de comprobante', valor: c => c.tipo_comprobante || '' },
  { key: 'observaciones', label: 'Observaciones', valor: c => c.observaciones || '' }
]

function _testFiltroCxC(c, key) {
  const hoy = hoyLima()
  const fv = c.fecha_vencimiento
  switch (key) {
    case 'pendiente': case 'parcial': case 'cobrado': case 'anulado': return c.estado === key
    case 'por_confirmar': return !!_porConfirmarCxC[c.id] && c.estado !== 'anulado'
    case 'vencido':   return !!(fv && fv < hoy && c.estado !== 'cobrado')
    case 'porvencer': {
      const dias = fv ? diasVencidos(fv) : -9999
      const aviso = parseInt(_cfg.diasAlertaVenc) || 7
      return !!(fv && dias <= 0 && dias > -aviso - 1 && c.estado !== 'cobrado')
    }
    case 'alcorriente': return !(fv && fv < hoy && c.estado !== 'cobrado')
    case 'PEN': case 'USD': return (c.moneda || 'PEN') === key
    case 'con_letras':    return parseFloat(c.monto_canjeado || 0) > 0.009
    case 'con_retencion': return parseFloat(c.monto_retenido || 0) > 0.009
    default: return true
  }
}

function _textoBusquedaCxC(c) {
  return `${_nombreContacto(c.contact_id)}${textoAsociado(c.contact_id)} ${c.tipo_comprobante || ''} ${c.serie || ''} ${numComp(c.numero_comprobante)} ${_pkDeCxc(c) || ''}`.toLowerCase()
}

/** Una fila <tr> de CxC. Separada para reusarla al agrupar (2026-12-24). */
function _cxcFilaHTML(cxc, ctx) {
  const { hoy, porConfirmar, retencionPendientePorCxc, acum } = ctx
  return (cxc => {
      const total     = parseFloat(cxc.monto_total || 0)
      const cobrado   = parseFloat(cxc.monto_cobrado || 0)
      const retenido  = parseFloat(cxc.monto_retenido || 0)
      const notasCr   = parseFloat(cxc.monto_notas_credito || 0)
      const notasDb   = parseFloat(cxc.monto_notas_debito || 0)
      const anticipoAp = parseFloat(cxc.monto_anticipo_aplicado || 0)
      // Anulado: la deuda deja de existir (pendiente 0, fuera de los totales)
      const anulado   = cxc.estado === 'anulado'
      const pendiente = anulado ? 0 : _saldoCxC(cxc)
      const vencida   = !anulado && cxc.estado !== 'cobrado' && pendiente > 0.01 && cxc.fecha_vencimiento && cxc.fecha_vencimiento < hoy
      const dias      = anulado || cxc.estado === 'cobrado' ? null : (cxc.fecha_vencimiento ? diasVencidos(cxc.fecha_vencimiento) : null)
      const retPendienteSustentar = retencionPendientePorCxc[cxc.id] || 0
      if (!anulado) acum?.add(total, cobrado + retenido, pendiente, cxc.moneda)

      const badge = anulado ? 'badge-danger'
                  : cxc.estado === 'cobrado' ? 'badge-success'
                  : cxc.estado === 'parcial' ? 'badge-warning'
                  : vencida ? 'badge-danger' : 'badge-secondary'

      return `<tr ${anulado ? 'style="opacity:.55; text-decoration:line-through;" title="Comprobante anulado: no genera deuda"' : (vencida ? 'style="background:rgba(239,68,68,.06);"' : '')}>
        <td>${badgeEmpresa(cxc.empresa_id)}</td>
        <td>${_esc(_nombreContacto(cxc.contact_id))}</td>
        <td>${_esc(`${cxc.tipo_comprobante || ''} ${cxc.serie || ''}-${numComp(cxc.numero_comprobante)}`)}${_htmlCuotas(cxc.id)}</td>
        <td style="white-space:nowrap;">${_esc(_pkDeCxc(cxc) || '—')}</td>
        <td>${fechaDMY(cxc.fecha_emision, '-')}</td>
        <td>${fechaDMY(cxc.fecha_vencimiento, '—')}</td>
        <td>${dias === null ? '—' : (dias > 0 ? `<span class="badge badge-vencido">+${dias}</span>` : `<span class="badge badge-alcorriente">${dias}</span>`)}</td>
        <td>${cxc.moneda || 'PEN'}</td>
        <td style="text-align:right;">${formatNumber(total)}</td>
        <td style="text-align:right;">${formatNumber(cobrado)}${retenido > 0 ? `<br><small style="color:var(--color-warning);">+ret. ${formatNumber(retenido)}</small>` : ''}${notasCr > 0 ? `<br><small style="color:var(--color-danger);">−NC ${formatNumber(notasCr)}</small>` : ''}${notasDb > 0 ? `<br><small style="color:var(--color-success);">+ND ${formatNumber(notasDb)}</small>` : ''}${parseFloat(cxc.monto_canjeado || 0) > 0 ? `<br><small style="color:var(--color-info);" title="Canjeado en letras: la deuda sigue en las letras">⇄ letras ${formatNumber(cxc.monto_canjeado)}</small>` : ''}${retPendienteSustentar > 0 ? `<br><span class="badge badge-warning" title="Retención de ${formatNumber(retPendienteSustentar)} aplicada al cobrar, sin N° de comprobante de retención del cliente todavía">⚠ pendiente sustentar ret.</span>` : ''}</td>
        <td style="text-align:right; font-weight:bold;">${formatNumber(pendiente)}</td>
        <td><span class="badge ${badge}">${cxc.estado}</span>${!anulado && porConfirmar[cxc.id] ? `<br><span class="badge badge-info" style="margin-top:3px; white-space:nowrap;" title="${_esc(`${porConfirmar[cxc.id].vouchers} voucher(s) subidos desde la app por ${porConfirmar[cxc.id].subido_por || '?'} · último ${fechaDMY(porConfirmar[cxc.id].ultima_fecha)}. Aún no descuenta la deuda: se confirma en Cobranza.`)}">⏳ Por confirmar ${_esc(cxc.moneda === 'USD' ? 'US$' : 'S/')} ${formatNumber(porConfirmar[cxc.id].monto)}</span>` : ''}</td>
        <td style="white-space:nowrap;">${_menuDocCP('cxc', cxc)}</td>
      </tr>`
})(cxc)
}

// ── Agrupación de CxC con subtotal de Pendiente (2026-12-24) ───────────────
const _cxcGruposAbiertos = new Set()

function _cxcHtmlAgrupado(lista, claves, ctx) {
  const defs = claves.map(k => GRUPOS_CXC.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(c => _cxcFilaHTML(c, { ...ctx, acum: null })).join('')
    const mapa = new Map()
    for (const c of filas) {
      const k = String(def.valor(c) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(c)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _cxcGruposAbiertos.has(clave)
      // Subtotales por moneda: una CxC en USD y otra en PEN no se suman.
      const porMon = {}
      for (const c of hijas) {
        if (c.estado === 'anulado') continue
        const m = c.moneda || 'PEN'
        porMon[m] = (porMon[m] || 0) + _saldoCxC(c)
      }
      const txtPend = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._cxcToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="10" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right;">${txtPend}</td>
        <td></td><td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._cxcToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _cxcGruposAbiertos.has(clave) ? _cxcGruposAbiertos.delete(clave) : _cxcGruposAbiertos.add(clave)
  window.cargarCxC()
}

function _montarBuscadorCxC() {
  montarBuscadorOdoo('cxcBuscadorHost', {
    id: 'cxc',
    placeholder: 'Buscar por cliente, comprobante o PK...',
    filtros: FILTROS_CXC,
    grupos: GRUPOS_CXC,
    campos: CAMPOS_CXC,
    valoresDe: (key) => {
      const def = CAMPOS_CXC.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const c of (_cxcList || [])) { const v = def.valor(c); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarCxC()
  })
}

function _filtrarCxC() {
  const est = estadoBuscador('cxc')
  const buscar = String(est.texto || '').toLowerCase().trim()
  // Sin filtro de estado elegido: solo lo que sigue por cobrar (el default de
  // siempre era "Pendiente", pero dejaba fuera las parciales).
  const tocaEstado = est.filtros.some(k => ['pendiente', 'parcial', 'cobrado', 'anulado', 'por_confirmar'].includes(k))
  let lista = _cxcList.filter(c => tocaEstado || ['pendiente', 'parcial'].includes(c.estado))
  lista = aplicarFiltros('cxc', lista, (c, k) => _testFiltroCxC(c, k))
  if (buscar) lista = lista.filter(c => _textoBusquedaCxC(c).includes(buscar))
  return lista
}

window.cargarCxC = async function() {
  try {
    _cxcList = await cacheado('cuentas_cobrar', getCuentasCobrar)
    _cobrosList = await cacheado('cobros', getCobros)   // para los botones 👁 ✏️ ✕ de cada fila
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    await _cargarCuotas()
    await _cargarPackings(_cxcList.map(c => c.venta_id))
    // Vouchers subidos desde la app que oficina aún no confirma (SQL 193). Sin la vista, no se muestra nada.
    _porConfirmarCxC = {}
    try {
      const { data: pc, error: ePc } = await supabase.from('v_cxc_por_confirmar').select('cxc_id,monto,vouchers,ultima_fecha,subido_por')
      if (!ePc) for (const x of (pc || [])) _porConfirmarCxC[x.cxc_id] = x
    } catch (_) { /* sin SQL 193 */ }
    pintarBotonVouchers().catch(e => console.warn('vouchers app:', e.message))   // 📱 bandeja (con o sin facturas indicadas)
    _montarBuscadorCxC()
    const lista = _filtrarCxC().sort((a, b) => (a.fecha_vencimiento || 'zzzz').localeCompare(b.fecha_vencimiento || 'zzzz'))
    const hoy = hoyLima()

    // Retención pendiente de sustentar: mismo criterio que el reporte
    // "Retenciones IGV" (monto_retencion > 0 y sin numero_comprobante_retencion
    // todavía) — acá se agrupa por CxC para poder avisarlo también en el
    // listado principal, no solo en el reporte aparte. Contablemente esa
    // porción retenida ya "salda" la CxC en el sistema (ver monto_retenido),
    // pero hasta que el cliente entregue su comprobante de retención, no hay
    // sustento documentario formal ante SUNAT — de ahí el aviso.
    const cobrosTodos = await cacheado('cobros', getCobros)
    const retencionPendientePorCxc = {}
    for (const co of (cobrosTodos || [])) {
      const montoRet = parseFloat(co.monto_retencion) || 0
      if (montoRet > 0 && !co.numero_comprobante_retencion) {
        retencionPendientePorCxc[co.cxc_id] = (retencionPendientePorCxc[co.cxc_id] || 0) + montoRet
      }
    }

    const porConfirmar = _porConfirmarCxC
    const tbody = document.getElementById('tbody-cxc')
    const tfoot = document.getElementById('tfoot-cxc')
    if (!tbody) return

    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="13" style="text-align:center;">Sin registros para los filtros seleccionados</td></tr>'
      if (tfoot) tfoot.innerHTML = ''
      _poblarSelectCxC([])
      calcularKPIs()
      return
    }

    let tTotal = 0, tCobrado = 0, tPend = 0
    const mT = {}, mC = {}, mP = {}
    const _estCxC = estadoBuscador('cxc')
    // Las sumas del pie se calculan SIEMPRE sobre la lista completa, agrupada
    // o no, así que primero se recorre todo y después se arma el HTML.
    const _filasHtml = lista.map(cxc => _cxcFilaHTML(cxc, { hoy, porConfirmar, retencionPendientePorCxc, acum: { add: (t, c, p, mon) => { tTotal += t; tCobrado += c; tPend += p; _sumaMon(mT, mon, t); _sumaMon(mC, mon, c); _sumaMon(mP, mon, p) } } }))
    tbody.innerHTML = _estCxC.grupos.length
      ? _cxcHtmlAgrupado(lista, _estCxC.grupos, { hoy, porConfirmar, retencionPendientePorCxc })
      : _filasHtml.join('')

    if (tfoot) tfoot.innerHTML = `
      <td></td><td colspan="7"><strong>TOTAL (${lista.filter(c => c.estado !== 'anulado').length} documentos${lista.some(c => c.estado === 'anulado') ? ` · ${lista.filter(c => c.estado === 'anulado').length} anulado(s) sin sumar` : ''})</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mT)}</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mC)}</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mP)}</strong></td>
      <td colspan="2"></td>`

    _poblarSelectCxC(_cxcList.filter(c => c.estado !== 'cobrado' && c.estado !== 'anulado'))
    calcularKPIs()
  } catch (e) {
    console.error('cargarCxC:', e)
    showToast('Error al cargar CxC: ' + e.message, 'danger')
  }
}

window.exportarCxC = function() {
  const lista = _filtrarCxC()
  descargarCSV(`cuentas_por_cobrar_${hoyLima()}.csv`, [
    ['Cliente', 'Comprobante', 'F. Emisión', 'F. Vencimiento', 'Días', 'Moneda', 'Total', 'Cobrado', 'Retenido', 'Pendiente', 'Estado'],
    ...lista.map(c => [
      _nombreContacto(c.contact_id),
      `${c.tipo_comprobante || ''} ${c.serie || ''}-${numComp(c.numero_comprobante)}`,
      c.fecha_emision || '', c.fecha_vencimiento || '',
      c.fecha_vencimiento ? diasVencidos(c.fecha_vencimiento) : '',
      c.moneda || 'PEN',
      parseFloat(c.monto_total || 0).toFixed(2),
      parseFloat(c.monto_cobrado || 0).toFixed(2),
      parseFloat(c.monto_retenido || 0).toFixed(2),
      _saldoCxC(c).toFixed(2), c.estado || ''
    ])
  ])
}

function _poblarSelectCxC(lista) {
  const sel = document.getElementById('cobroSelectCxC')
  if (!sel) return
  sel.innerHTML = '<option value="">-- Seleccione CxC --</option>' + lista.map(cxc => {
    const pend = _saldoCxC(cxc).toFixed(2)
    return `<option value="${cxc.id}">${_esc(_nombreContacto(cxc.contact_id))} — ${_esc(`${cxc.tipo_comprobante || ''} ${cxc.serie || ''}-${numComp(cxc.numero_comprobante)}`)} (Pend: ${formatNumber(pend)} ${cxc.moneda || 'PEN'})</option>`
  }).join('')
  refrescarBuscador(sel)
}

// Registrar Cobro es un MODAL que flota sobre la tabla (patrón Nueva Venta).
window.abrirRegistrarCobro = function(cxcId = null) {
  const sel = document.getElementById('cobroSelectCxC')
  if (sel) { sel.value = cxcId || ''; refrescarBuscador('cobroSelectCxC'); window.onSelectCxC() }
  const f = document.getElementById('cobroFecha'); if (f && !f.value) f.value = hoyLima()
  _adjPendientes.cobro = []; _pintarAdjPendientes('cobro')
  pintarDuplicados(document.getElementById('cobroDupAviso'), [])
  _tecladoRegistrarCobro()
  window.openModal('modal-registrar-cobro')
  // Foco inicial: con factura elegida → al importe (ya lleno y seleccionado); si no → al buscador
  setTimeout(() => cxcId ? _focoImporteCobro() : _inputBuscador('cobroSelectCxC')?.focus(), 120)
}
window.irARegistrarCobro = function(cxcId) { window.abrirRegistrarCobro(cxcId) }

// ── TECLEO RÁPIDO en Registrar Cobro (2026-11-27) ─────────────────────────────
// Enter = siguiente campo útil · Ctrl+Enter = registrar · Ctrl+V = pegar voucher.
// Orden pensado para el uso real: importe → fecha → medio → banco → N° op → recibo.
const _ORDEN_TECLADO_COBRO = ['cobroMontoRecibido', 'cobroMonto', 'cobroFecha', 'cobroMedioPago', 'cobroBanco', 'cobroReferencia', 'cobroNumeroRecibo']
const _inputBuscador = id => document.getElementById(id)?.parentElement?.querySelector?.('.bsq-input') || null
function _focoImporteCobro() {
  const el = document.getElementById('cobroMontoRecibido')
  if (el && el.offsetParent) { el.focus(); el.select?.() }
}
function _tecladoRegistrarCobro() {
  const modal = document.getElementById('modal-registrar-cobro')
  if (!modal || modal.dataset.teclado) return
  modal.dataset.teclado = '1'
  // Al elegir la factura en el buscador, el cursor salta al importe
  document.getElementById('cobroSelectCxC')?.addEventListener('change', () => setTimeout(_focoImporteCobro, 60))
  modal.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return
    const t = e.target
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); document.getElementById('modal-registrar-cobro-ok')?.click(); return }
    if (t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON' || t.classList?.contains('bsq-input')) return
    const i = _ORDEN_TECLADO_COBRO.indexOf(t.id)
    if (i < 0) return
    e.preventDefault()
    if (t.id === 'cobroReferencia') window._cobroAvisoOp()
    const sig = _ORDEN_TECLADO_COBRO.slice(i + 1).map(id => document.getElementById(id))
      .find(el => el && !el.disabled && !el.readOnly && el.offsetParent)
    if (sig) { sig.focus(); sig.select?.() }
  })
  // Pegar la captura del voucher (Ctrl+V) → queda como adjunto "voucher"
  modal.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => /^image\/|pdf$/.test(f.type))
    if (!files.length) return
    e.preventDefault()
    const libres = _ADJ_MAX_VEZ - _adjPendientes.cobro.length
    if (libres <= 0) { showToast(`Máximo ${_ADJ_MAX_VEZ} archivos por vez`, 'warning'); return }
    files.slice(0, libres).forEach((f, k) => {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')
      const nombre = f.name && f.name !== 'image.png' ? f.name : `voucher_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}${k ? '_' + k : ''}.${ext}`
      _adjPendientes.cobro.push({ file: new File([f], nombre, { type: f.type }), concepto: 'voucher' })
    })
    _pintarAdjPendientes('cobro')
    showToast('📎 Voucher pegado como adjunto', 'success', 2500)
  })
}

/**
 * Aviso EN VIVO de N° de operación / N° de recibo ya registrados (2026-12-12).
 * Mira TODAS las empresas a propósito: el error que más cuesta encontrar es el
 * mismo depósito cargado en JHIRO y en BENJI. No bloquea; la advertencia se
 * escribe sola en Observaciones y queda editable antes de registrar.
 * Al grabar sigue corriendo _validarDuplicadoOperacion (esa sí puede frenar).
 */
window._cobroDup = conRetardo(async function () {
  const $ = id => document.getElementById(id)
  const cont = $('cobroDupAviso'); if (!cont) return
  const cxc = _cxcList.find(x => x.id === parseInt($('cobroSelectCxC')?.value || 0))
  let hallazgos = []
  try {
    hallazgos = await buscarDuplicados({
      ops: [{ k: '', valor: $('cobroReferencia')?.value, bancoId: parseInt($('cobroBanco')?.value || 0) || null,
              importe: parseFloat($('cobroMontoRecibido')?.value || $('cobroMonto')?.value || 0) || null,
              moneda: cxc?.moneda || 'PEN' }],
      recibos: [{ k: '', valor: $('cobroNumeroRecibo')?.value }],
      empresaId: cxc ? _empDoc(cxc) : null
    })
  } catch (e) { console.warn('_cobroDup:', e.message) }
  pintarDuplicados(cont, hallazgos)
  sincronizarObservacion($('cobroObservaciones'), hallazgos)
}, 500)

// Compatibilidad: el teclado del modal todavía llama a este nombre.
window._cobroAvisoOp = () => window._cobroDup()

// ============================================================================
// RETENCIÓN EN EL COBRO
// ============================================================================

/**
 * Retención de ESTE cobro (R.S. 037-2002: el 3 % se aplica sobre cada pago).
 * Si el cobro cancela la factura → toda la retención pendiente; si es parcial →
 * 3 % del pago bruto (neto × t / (1 − t)), sin pasar la pendiente.
 */
function _retParaCobro(neto, saldo) {
  const pend = _cobroRetencionPendiente
  if (!(pend > 0)) return 0
  if (neto + pend >= saldo - 0.01) return pend
  const t = tasaRetencion()
  return Math.min(pend, _r2(neto * t / (1 - t)))
}

function _calcularRetencionPendiente(cxc) {
  const total    = parseFloat(cxc.monto_total || 0)
  const retenido = parseFloat(cxc.monto_retenido || 0)
  const saldoTotal = Math.max(0, _saldoCxC(cxc))
  const teorica = parseFloat((total * tasaRetencion()).toFixed(2))
  return Math.max(0, Math.min(teorica - retenido, saldoTotal))
}

window.onSelectCxC = function() {
  const cxcId = parseInt(document.getElementById('cobroSelectCxC')?.value || 0)
  const info      = document.getElementById('cobro-cxc-info')
  const bloqueRet = document.getElementById('cobro-retencion-block')
  const infoRet   = document.getElementById('cobro-retencion-info')
  const chkRet    = document.getElementById('cobroAplicarRetencion')

  if (!cxcId) {
    if (info) { info.innerHTML = ''; info.style.display = 'none' }
    if (bloqueRet) bloqueRet.style.display = 'none'
    _cobroRetencionPendiente = 0
    window._cpRecalc('cobro', 'doc')
    return
  }

  const cxc = _cxcList.find(c => c.id === cxcId)
  if (!cxc) return
  const contacto  = _contactsMap[cxc.contact_id]
  const total     = parseFloat(cxc.monto_total || 0)
  const saldoTotal = Math.max(0, _saldoCxC(cxc))
  const moneda    = cxc.moneda || 'PEN'

  if (info) { info.innerHTML = _cardDocCP(cxc, true, saldoTotal); info.style.display = 'block' }
  _avisoSaldoFavor(cxc.contact_id, info)
  avisoVouchersEnCobro(cxc.contact_id, info, () => parseInt(document.getElementById('cobroSelectCxC')?.value || 0) === cxcId)

  _cobroRetencionPendiente = contacto?.sujeto_retencion ? _calcularRetencionPendiente(cxc) : 0

  if (contacto?.sujeto_retencion && _cobroRetencionPendiente > 0) {
    if (bloqueRet) bloqueRet.style.display = 'block'
    if (infoRet) infoRet.textContent = `Retención ${(tasaRetencion() * 100).toFixed(0)}% sobre ${moneda} ${formatNumber(total)} = ${moneda} ${formatNumber(_cobroRetencionPendiente)}`
    if (chkRet) chkRet.checked = true
  } else {
    if (bloqueRet) bloqueRet.style.display = 'none'
    _cobroRetencionPendiente = 0
  }

  _actualizarMontoCobroConRetencion(saldoTotal)
  window._tcDefaultCP('cobro')
}

/**
 * Saldo a favor del cliente (SQL 151): si tiene, se avisa en el cobro individual
 * y se ofrece netearlo en "Cobro por recibo" (que es donde se aplica).
 */
async function _avisoSaldoFavor(contactId, cont) {
  if (!cont || !contactId) return
  try {
    const { data } = await supabase.from('saldos_favor_cliente').select('id, moneda, monto, monto_aplicado').eq('contact_id', contactId).eq('estado', 'disponible')
    const disp = {}
    for (const x of data || []) { const d = _r2(parseFloat(x.monto) - parseFloat(x.monto_aplicado || 0)); if (d > 0.009) disp[x.moneda] = _r2((disp[x.moneda] || 0) + d) }
    if (!Object.keys(disp).length) return
    cont.insertAdjacentHTML('beforeend', `<div style="margin-top:8px; padding:8px 10px; border-radius:var(--radius-sm); background:rgba(16,185,129,.12); border:1px solid rgba(16,185,129,.4); font-size:0.85rem; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
      <span>💚 Este cliente tiene <b>saldo a favor ${Object.entries(disp).map(([m, v]) => `${m} ${formatNumber(v)}`).join(' · ')}</b>: netéalo en este cobro.</span>
      <button type="button" class="btn btn-small btn-primary" onclick="window.closeModal('modal-registrar-cobro'); window.abrirCobroMasivo(${contactId})">Usar saldo a favor →</button></div>`)
  } catch (_) { /* sin SQL 151 todavía: no se avisa */ }
}

function _actualizarMontoCobroConRetencion(saldoTotal) {
  const montoInput = document.getElementById('cobroMonto')
  if (!montoInput) return
  const chkRet = document.getElementById('cobroAplicarRetencion')
  const aplica = chkRet && chkRet.checked && _cobroRetencionPendiente > 0
  montoInput.value = Math.max(0, aplica ? saldoTotal - _cobroRetencionPendiente : saldoTotal).toFixed(2)
  window._cpRecalc('cobro', 'doc')
}

window.onToggleRetencionCobro = function() {
  const cxcId = parseInt(document.getElementById('cobroSelectCxC')?.value || 0)
  const cxc = _cxcList.find(c => c.id === cxcId)
  if (!cxc) return
  _actualizarMontoCobroConRetencion(Math.max(0, _saldoCxC(cxc)))
}

// ============================================================================
// INTEGRACIÓN CON BANCOS
// ============================================================================
// Antes, elegir un banco al cobrar/pagar solo servía para el asiento contable:
// el saldo de la cuenta bancaria y sus movimientos quedaban desincronizados y
// había que digitarlos otra vez en el módulo Bancos. Ahora, si la opción está
// activa en Configuración, cada cobro/pago crea su movimiento y ajusta el
// saldo. Si el registro del movimiento falla, el cobro NO se revierte (el
// documento contable es lo crítico): solo se avisa.

async function _registrarMovimientoBancario({ bancoId, tipo, fecha, concepto, referencia, monto, categoria, cobroId = null, pagoId = null, asientoId = null, numeroOperacion = null, monedaMonto = null, tc = 1 }) {
  if (!_cfg.autoMovBanco || !bancoId || !(monto > 0)) return null
  try {
    // Saldo fresco desde BD: el mapa en memoria puede estar desactualizado
    // si otro cobro/pago o el módulo Bancos movió la cuenta.
    const banco = (await getBancoById(bancoId)) || _bancosMap[bancoId]
    // El movimiento va SIEMPRE en la moneda de la cuenta bancaria: una factura
    // en USD cobrada en la cuenta de soles entra como soles (monto × T.C.).
    if (monedaMonto && banco?.moneda && monedaMonto !== banco.moneda) {
      const original = monto
      monto = _r2(_convMoneda(monto, monedaMonto, banco.moneda, tc))
      concepto = `${concepto} (${monedaMonto} ${formatNumber(original)} × T.C. ${tc})`
    }
    const saldoPrevio = parseFloat(banco?.saldo_actual ?? banco?.saldo_inicial ?? 0)
    const saldoNuevo  = tipo === 'ingreso' ? saldoPrevio + monto : saldoPrevio - monto

    const mov = await addMovimientoBanco({
      // Tesorería (SQL 123): el movimiento hereda ámbito y empresa de la CUENTA
      // (CHECK: 'empresa' ⇒ empresa_id NOT NULL; 'familiar' ⇒ empresa_id NULL).
      ambito: banco?.ambito || (banco?.empresa_id != null ? 'empresa' : 'familiar'),
      empresa_id: banco?.ambito === 'familiar' ? null : (banco?.empresa_id ?? null),
      banco_id: bancoId, fecha, tipo, concepto,
      categoria: categoria || (tipo === 'ingreso' ? 'Cobranza clientes' : 'Pago proveedores'),
      referencia: referencia || null,
      monto,
      saldo_posterior: parseFloat(saldoNuevo.toFixed(2)),
      reconciliado: !!_cfg.autoConciliar,
      cobro_id: cobroId,
      pago_proveedor_id: pagoId,
      asiento_id: asientoId,
      numero_operacion: numeroOperacion || referencia || null
    })
    // insert() devuelve null en error sin lanzar: no tocar el saldo si no se grabó.
    if (!mov?.id) throw new Error('no se pudo insertar el movimiento')
    // El saldo lo actualiza el TRIGGER trg_actualizar_saldo_banco (02_functions.sql)
    // al insertar/borrar el movimiento. NO tocar saldo_actual aquí: se duplicaba.
    const bFresco = await getBancoById(bancoId)
    if (bFresco && _bancosMap[bancoId]) _bancosMap[bancoId].saldo_actual = bFresco.saldo_actual
    invalidarVarios(['bancos', 'movimientos_banco'])
    return mov
  } catch (e) {
    console.warn('Movimiento bancario no registrado:', e.message)
    showToast('⚠️ El movimiento bancario no se registró: ' + e.message, 'warning')
    return null
  }
}

/** N° único de registro del movimiento bancario (enlace Bancos ↔ Contabilidad). */
const _numMB = id => `MB-${String(id).padStart(6, '0')}`

// ============================================================================
// REGISTRAR COBRO
// ============================================================================

window.registrarCobro = async function() {
  const btnTexto = '✅ Registrar Cobro'
  try {
    const cxcId      = parseInt(document.getElementById('cobroSelectCxC')?.value || 0)
    const fecha      = document.getElementById('cobroFecha')?.value
    const monto      = parseFloat(document.getElementById('cobroMonto')?.value || 0)
    const medioPago  = document.getElementById('cobroMedioPago')?.value
    const bancoId    = document.getElementById('cobroBanco')?.value
    const referencia = document.getElementById('cobroReferencia')?.value?.trim()
    const numeroRecibo = document.getElementById('cobroNumeroRecibo')?.value?.trim() || null
    const tipoCambio = _tcEfectivoCP('cobro')   // 8 decimales: reproduce exacto el importe recibido

    if (!cxcId)     { showToast('Selecciona una Cuenta por Cobrar', 'warning'); return }
    if (!fecha)     { showToast('Ingresa la fecha del cobro', 'warning'); return }
    if (monto <= 0) { showToast('El importe debe ser mayor a 0', 'warning'); return }

    const cxcCache = _cxcList.find(c => c.id === cxcId)
    if (!cxcCache) { showToast('Cuenta por Cobrar no encontrada', 'danger'); return }
    const cxc = await _docFrescoCP(true, cxcId)   // saldo REAL de la BD, no el de la pantalla
    if (!cxc) { showToast('No se pudo leer la Cuenta por Cobrar de la base de datos. Reintenta.', 'danger'); return }
    if (Math.abs(_saldoCxC(cxc) - _saldoCxC(cxcCache)) > 0.01) {
      showToast(`⚠️ Esta factura cambió desde que abriste la pantalla (alguien más registró un cobro). Saldo real: ${formatNumber(Math.max(0, _saldoCxC(cxc)))}`, 'warning', 9000)
      if (_saldoCxC(cxc) <= 0.01) { window.onSelectCxC?.(); _refrescarTodo(); cargarCxC(); cargarCobrosRecientes(); return }
    }

    const contacto = _contactsMap[cxc.contact_id]
    const chkRet   = document.getElementById('cobroAplicarRetencion')
    const aplicaRet = !!(contacto?.sujeto_retencion && chkRet?.checked && _cobroRetencionPendiente > 0)
    // Validación de sobre-cobro: no permitir cobrar más de lo pendiente.
    const saldo = _saldoCxC(cxc)
    const montoRetencion = aplicaRet ? _retParaCobro(monto, saldo) : 0
    if (monto + montoRetencion > saldo + 0.01) {
      showToast(`El cobro (${formatNumber(monto + montoRetencion)}) supera el saldo pendiente (${formatNumber(saldo)})`, 'warning')
      return
    }

    if (!_reciboValidoParaCliente(numeroRecibo, cxc.contact_id, null)) return
    if (!(await _validarDuplicadoOperacion(true, { docId: cxcId, fecha, monto, bancoId, numOp: referencia }))) return

    if (!_validarBancoEmpresa(bancoId, _empDoc(cxc), 'la factura')) return
    const cobro = await addCobro({
      empresa_id: _empDoc(cxc),
      numero_recibo: numeroRecibo,
      cxc_id: cxcId, contact_id: cxc.contact_id, fecha, monto,
      moneda: cxc.moneda || 'PEN', tipo_cambio: tipoCambio,
      medio_pago: medioPago, referencia: referencia || null,
      banco_id: bancoId ? parseInt(bancoId) : null,
      numero_operacion: referencia || null,
      monto_retencion: montoRetencion,
      // Residuo al liquidar + su cuenta destino (SQL 248). 0 cuando no hay
      // conversión de moneda o cuando el T.C. reproduce el importe exacto.
      diferencia_cambio: _difCP('cobro').monto,
      cuenta_ajuste: _difCP('cobro').cuenta,
      // Incluye la advertencia de duplicado si la hubo (editable antes de guardar)
      observaciones: document.getElementById('cobroObservaciones')?.value.trim() || null
    })

    // INC-0007: correlativo interno aparte del N° de operación (columna del SQL 233)
    const corr = document.getElementById('cobroCorrelativo')?.value.trim()
    if (cobro?.id && corr) cobro.correlativo_interno = corr

    if (cobro?.id) {
      // Asiento + movimiento bancario + CxC + cuotas (misma rutina que usa Editar)
      var _imputacion = await _aplicarEfectosCobro(cobro, cxc)
      await _subirAdjuntosPendientes('cobro', 'cobro', cobro.id)
      if (corr) {
        const r1 = await supabase.from('cobros').update({ correlativo_interno: corr }).eq('id', cobro.id)
        await supabase.from('movimientos_banco').update({ correlativo_interno: corr }).eq('cobro_id', cobro.id)
        if (r1.error) showToast('El correlativo interno no se guardó: falta correr el SQL 233', 'warning', 6000)
        const i = document.getElementById('cobroCorrelativo'); if (i) i.value = ''
      }
    }

    const detalleCuotas = _describirImputacion(typeof _imputacion !== 'undefined' ? _imputacion.aplicaciones : [])
    showToast(montoRetencion > 0
      ? `Cobro registrado ✅${detalleCuotas} — incluye S/ ${formatNumber(montoRetencion)} de retención IGV`
      : `Cobro registrado ✅${detalleCuotas}`, 'success')

    window.closeModal('modal-registrar-cobro')
    document.getElementById('cobroSelectCxC').value  = ''
    document.getElementById('cobroMonto').value      = ''
    document.getElementById('cobroMontoRecibido').value = ''
    document.getElementById('cobroReferencia').value = ''
    document.getElementById('cobroNumeroRecibo').value = ''
    const _obs = document.getElementById('cobroObservaciones'); if (_obs) _obs.value = ''
    pintarDuplicados(document.getElementById('cobroDupAviso'), [])
    document.getElementById('cobro-cxc-info').textContent = ''
    document.getElementById('cobro-retencion-block').style.display = 'none'
    _cobroRetencionPendiente = 0

    _refrescarTodo()
    await Promise.all([cargarCxC(), cargarCobrosRecientes(), cargarRetenciones(), precargarRefacturables()])
  } catch (e) {
    console.error('registrarCobro:', e)
    showToast('Error al registrar cobro: ' + e.message, 'danger')
  }
  void btnTexto
}

// ============================================================================
// COBROS RECIENTES
// ============================================================================

// N° de packing por venta (ventas.packing_id → packing.numero), con caché
const _pkPorVenta = {}
async function _cargarPackings(ventaIds) {
  const faltan = [...new Set(ventaIds.filter(id => id && !(id in _pkPorVenta)))]
  for (let i = 0; i < faltan.length; i += 200) {
    const lote = faltan.slice(i, i + 200)
    lote.forEach(id => { _pkPorVenta[id] = null })
    try {
      const { data: vs } = await supabase.from('ventas').select('id, packing_id').in('id', lote).not('packing_id', 'is', null)
      const pkIds = [...new Set((vs || []).map(v => v.packing_id))]
      const { data: pks } = pkIds.length ? await supabase.from('packing').select('id, numero').in('id', pkIds) : { data: [] }
      const num = Object.fromEntries((pks || []).map(p => [p.id, p.numero]))
      ;(vs || []).forEach(v => { _pkPorVenta[v.id] = num[v.packing_id] || null })
    } catch (e) { console.warn('packings:', e.message) }
  }
}
const _pkDeCxc = cxc => (cxc?.venta_id && _pkPorVenta[cxc.venta_id]) || ''

// Vouchers (cobros_lote) que NO tienen ningún cobro ni abono de letra: un
// cobro masivo que se cortó a medias. Su depósito existe y su movimiento
// bancario también, pero no aplicó nada — y como esta tabla lee `cobros`, el
// voucher quedaba invisible: no se podía deshacer ni volver a registrar
// (la validación de N° de operación sí lo encontraba y decía "ya registrado").
// Se listan arriba, marcados, con su botón para deshacerlos. 2026-12-11
let _lotesHuerfanos = []
async function _cargarLotesHuerfanos() {
  try {
    const cols = 'id, empresa_id, contact_id, fecha, banco_id, moneda, monto_recibido, numero_operacion, numero_recibo, medio_pago, movimiento_banco_id, grupo_recibo'
    const lotes = []
    for (let desde = 0; ; desde += 1000) {   // todos, no solo los últimos
      const { data, error } = await supabase.from('cobros_lote').select(cols).order('id', { ascending: false }).range(desde, desde + 999)
      if (error) throw error
      lotes.push(...(data || []))
      if ((data || []).length < 1000) break
    }
    const ids = lotes.map(l => l.id)
    if (!ids.length) { _lotesHuerfanos = []; return }
    // En bloques: un .in() con miles de ids pasa de largo el tope de la URL.
    const conMovimiento = new Set()
    for (let i = 0; i < ids.length; i += 200) {
      const bloque = ids.slice(i, i + 200)
      const [{ data: cob }, { data: ab }] = await Promise.all([
        supabase.from('cobros').select('lote_id').in('lote_id', bloque),
        supabase.from('letras_abonos').select('lote_id').in('lote_id', bloque)
      ])
      for (const x of [...(cob || []), ...(ab || [])]) conMovimiento.add(x.lote_id)
    }
    _lotesHuerfanos = lotes.filter(l => !conMovimiento.has(l.id))
  } catch (e) { console.warn('_cargarLotesHuerfanos:', e.message); _lotesHuerfanos = [] }
}

async function cargarCobrosRecientes() {
  try {
    invalidarVarios(['cobros'])   // siempre fresco: otro usuario/pestaña pudo registrar (2026-10-23)
    _cobrosList = await cacheado('cobros', getCobros)
    _adjConteo.cobro = await getConteoAdjuntos('cobro')
    if (!_cxcList.length) _cxcList = await cacheado('cuentas_cobrar', getCuentasCobrar)
    await _cargarPackings(_cobrosList.map(c => _cxcList.find(x => x.id === c.cxc_id)?.venta_id))
    await _cargarLotesHuerfanos()
    window.filtrarCobrosRecientes()
  } catch (e) { console.error('cargarCobrosRecientes:', e) }
}

// ── Buscador estilo Odoo de Cobros Registrados (2026-12-24) ────────────────
const FILTROS_COBROS = [
  { key: 'm_transferencia', label: 'Transferencia', grupo: 'medio' },
  { key: 'm_deposito',      label: 'Depósito',      grupo: 'medio' },
  { key: 'm_efectivo',      label: 'Efectivo',      grupo: 'medio' },
  { key: 'm_cheque',        label: 'Cheque',        grupo: 'medio' },
  { key: 'masivo',     label: 'De un cobro masivo', grupo: 'origen', sep: true },
  { key: 'individual', label: 'Cobro individual',   grupo: 'origen' },
  { key: 'con_ret',    label: 'Con retención',      grupo: 'extra', sep: true },
  { key: 'con_obs',    label: 'Con observaciones',  grupo: 'extra' },
  { key: 'dup',        label: '⚠ Con aviso de duplicado', grupo: 'extra' },
  { key: 'sin_recibo', label: 'Sin N° de recibo',   grupo: 'extra' },
  { key: 'sin_asiento', label: 'Sin asiento contable', grupo: 'extra' }
]

const GRUPOS_COBROS = [
  { key: 'cliente', label: 'Cliente',  valor: c => _nombreContacto(c.contact_id) || '(sin cliente)' },
  { key: 'medio',   label: 'Medio de pago', valor: c => c.medio_pago || '-' },
  { key: 'banco',   label: 'Banco / cuenta', valor: c => _bancosMap[c.banco_id]?.nombre || '(sin banco)' },
  { key: 'moneda',  label: 'Moneda',   valor: c => c.moneda || 'PEN' },
  { key: 'empresa', label: 'Empresa',  valor: c => nombreEmpresa(c.empresa_id) || '-' },
  { key: 'mes',     label: 'Mes de cobro', valor: c => String(c.fecha || '').slice(0, 7) || '-' },
  { key: 'recibo',  label: 'N° de recibo',  valor: c => c.numero_recibo || '(sin recibo)' }
]

// Campos para filtro/grupo personalizado: también los que no son columnas.
const CAMPOS_COBROS = [
  ...GRUPOS_COBROS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'documento',  label: 'Documento cobrado', valor: c => { const d = _cxcList.find(x => x.id === c.cxc_id); return d ? _descDocCP(d) : '' } },
  { key: 'packing',    label: 'Packing (PK)',   valor: c => _pkDeCxc(_cxcList.find(x => x.id === c.cxc_id)) || '' },
  { key: 'operacion',  label: 'N° de operación', valor: c => c.numero_operacion || c.referencia || '' },
  { key: 'fecha',      label: 'Fecha de cobro',  valor: c => c.fecha || '' },
  { key: 'monto',      label: 'Monto',           valor: c => String(c.monto ?? '') },
  { key: 'retencion',  label: 'Monto de retención', valor: c => String(c.monto_retencion ?? '') },
  { key: 'comp_ret',   label: 'N° comprobante de retención', valor: c => c.numero_comprobante_retencion || '' },
  { key: 'observaciones', label: 'Observaciones', valor: c => c.observaciones || '' },
  { key: 'lote',       label: 'Lote de cobro masivo', valor: c => c.lote_id ? `L${c.lote_id}` : '' },
  { key: 'tipo_cambio', label: 'Tipo de cambio', valor: c => String(c.tipo_cambio ?? '') },
  { key: 'asiento',    label: 'Asiento contable', valor: c => c.asiento_id ? `AS-${String(c.asiento_id).padStart(6, '0')}` : '' }
]

function _testFiltroCobro(c, key) {
  if (key.startsWith('m_')) return String(c.medio_pago || '').toLowerCase() === key.slice(2)
  switch (key) {
    case 'masivo':      return !!c.lote_id
    case 'individual':  return !c.lote_id
    case 'con_ret':     return parseFloat(c.monto_retencion || 0) > 0.009
    case 'con_obs':     return !!String(c.observaciones || '').trim()
    case 'dup':         return String(c.observaciones || '').includes('[DUP]')
    case 'sin_recibo':  return !String(c.numero_recibo || '').trim()
    case 'sin_asiento': return !c.asiento_id
    default: return true
  }
}

function _textoBusquedaCobro(c) {
  const d = _cxcList.find(x => x.id === c.cxc_id)
  return `${c.numero_recibo || ''} ${_nombreContacto(c.contact_id)}${textoAsociado(c.contact_id)} ${c.referencia || ''} ${c.medio_pago || ''} ${d ? _descDocCP(d) : ''} ${_pkDeCxc(d)} ${c.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorCobros() {
  montarBuscadorOdoo('cobrosBuscadorHost', {
    id: 'cobros',
    placeholder: 'Buscar N° recibo, cliente, referencia, documento o PK...',
    filtros: FILTROS_COBROS,
    grupos: GRUPOS_COBROS,
    campos: CAMPOS_COBROS,
    valoresDe: (key) => {
      const def = CAMPOS_COBROS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const c of (_cobrosList || [])) { const v = def.valor(c); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.filtrarCobrosRecientes()
  })
}

// Celda de Observaciones de cobros. Vivía dentro de filtrarCobrosRecientes;
// subió a nivel de módulo al separarse _cobroFilaHTML (2026-12-24).
const celdaObs = txt => {
  const t = String(txt || '').trim()
  if (!t) return '<td style="color:var(--text-secondary);">—</td>'
  const dup = t.includes('[DUP]')
  return `<td style="max-width:200px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;${dup ? ' color:var(--color-warning); font-weight:600;' : ''}" title="${_esc(t)}">${dup ? '⚠ ' : ''}${_esc(t)}</td>`
}

/** Una fila <tr> de cobro. Separada para reusarla al agrupar (2026-12-24). */
function _cobroFilaHTML(c) {
  return `<tr>
    <td style="text-align:center;"><input type="checkbox" class="chk-cobro" data-tipo="cobro" data-id="${c.id}" onchange="window.actualizarSelCobros()"></td>
    <td>${badgeEmpresa(c.empresa_id)}</td>
    <td data-sort="${_esc(c.numero_recibo || '')}"><input type="text" class="input-recibo" value="${_esc(c.numero_recibo || '')}" placeholder="—"
        title="N° del recibo de cobranza físico — escribe y presiona Enter"
        onkeydown="if(event.key==='Enter'){this.blur()} else if(event.key==='Escape'){this.value=this.defaultValue; this.blur()}"
        onchange="window.guardarNumeroRecibo(${c.id}, this)"></td>
    <td>${fechaDMY(c.fecha, '-')}</td>
    <td>${_esc(_nombreContacto(c.contact_id))}</td>
    ${(() => { const d = _cxcList.find(x => x.id === c.cxc_id); return `<td style="white-space:nowrap;">${_esc(d ? _descDocCP(d) : '—')}</td><td>${fechaDMY(d?.fecha_emision, '—')}</td><td style="white-space:nowrap;">${_esc(_pkDeCxc(d) || '—')}</td>` })()}
    <td><span class="badge ${(c.moneda || 'PEN') === 'USD' ? 'badge-info' : 'badge-secondary'}">${c.moneda || 'PEN'}</span></td>
    <td style="text-align:right; font-weight:bold;">${formatNumber(c.monto)}</td>
    <td style="text-align:right; color:var(--color-warning);">${parseFloat(c.monto_retencion || 0) > 0 ? formatNumber(c.monto_retencion) : '—'}</td>
    <td>${c.medio_pago || '-'}</td>
    <td>${_esc(_bancosMap[c.banco_id]?.nombre || '—')}</td>
    <td>${_esc(c.referencia || '-')}${_clipAdjunto('cobro', c.id)}${c.lote_id ? ` <span class="badge badge-info" title="Cobro masivo: un depósito aplicado a varios documentos" style="font-size:0.65rem;">📦 L${c.lote_id}</span>` : ''}</td>
    ${celdaObs(c.observaciones)}
    <td>${c.asiento_id ? `AS-${String(c.asiento_id).padStart(6, '0')}` : '—'}</td>
    <td style="white-space:nowrap;">${_botonesCP('cobro', c.id)}</td>
  </tr>`
}

const _cobrosGruposAbiertos = new Set()

function _cobrosHtmlAgrupado(lista, claves) {
  const defs = claves.map(k => GRUPOS_COBROS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(c => _cobroFilaHTML(c)).join('')
    const mapa = new Map()
    for (const c of filas) {
      const k = String(def.valor(c) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(c)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _cobrosGruposAbiertos.has(clave)
      const porMon = {}
      for (const c of hijas) { const m = c.moneda || 'PEN'; porMon[m] = (porMon[m] || 0) + (parseFloat(c.monto) || 0) }
      const txt = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._cobrosToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="9" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right;">${txt}</td>
        <td colspan="7"></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._cobrosToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _cobrosGruposAbiertos.has(clave) ? _cobrosGruposAbiertos.delete(clave) : _cobrosGruposAbiertos.add(clave)
  window.filtrarCobrosRecientes()
}

window.filtrarCobrosRecientes = function() {
  const tbody = document.getElementById('tbody-cobros-recientes')
  if (!tbody) return
  _montarBuscadorCobros()
  const estC = estadoBuscador('cobros')
  const q = String(estC.texto || '').toLowerCase().trim()

  let lista = [..._cobrosList].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || b.id - a.id)
  lista = aplicarFiltros('cobros', lista, (c, k) => _testFiltroCobro(c, k))
  if (q) lista = lista.filter(c => _textoBusquedaCobro(c).includes(q))
  // 2026-12-11: se muestran TODOS los cobros de la(s) empresa(s) activas, no
  // los 50 últimos. Antes el tope escondía cobros reales y obligaba a buscar
  // a ciegas; el filtro por empresa ya lo aplica el wrapper de supabase.from.

  // Vouchers huérfanos (depósito sin ningún cobro aplicado): van arriba de
  // todo y en rojo, porque hay plata en el banco que no bajó ninguna factura.
  let huerf = _lotesHuerfanos || []
  if (q) huerf = huerf.filter(l => `${l.numero_recibo || ''} ${_nombreContacto(l.contact_id)} ${l.numero_operacion || ''} ${l.medio_pago || ''} L${l.id}`.toLowerCase().includes(q))

  // Observaciones: se recorta en la celda y el texto completo va en el title.
  // Si trae un [DUP] (aviso de N° repetido guardado al registrar) se marca en
  // ámbar, que es justo lo que hay que poder encontrar después.
  // Una celda por columna (sin colspan): así la fila calza exacto con el
  // thead y el botón cae siempre en la columna Acciones.
  const filasHuerfanas = huerf.map(l => `<tr style="background:rgba(239,68,68,.08);">
    <td style="text-align:center;"><input type="checkbox" class="chk-cobro" data-tipo="lote" data-id="${l.id}" onchange="window.actualizarSelCobros()"></td>
    <td>${badgeEmpresa(l.empresa_id)}</td>
    <td>${_esc(l.numero_recibo || '—')}</td>
    <td>${fechaDMY(l.fecha, '-')}</td>
    <td>${_esc(_nombreContacto(l.contact_id))}</td>
    <td style="color:var(--color-danger); font-weight:600; white-space:nowrap;" title="El depósito se registró pero ningún cobro llegó a aplicarse: el movimiento bancario existe y las facturas siguen pendientes. Elimínalo y vuelve a registrar el cobro.">⚠ Sin cobros aplicados</td>
    <td>—</td>
    <td>—</td>
    <td><span class="badge ${(l.moneda || 'PEN') === 'USD' ? 'badge-info' : 'badge-secondary'}">${l.moneda || 'PEN'}</span></td>
    <td style="text-align:right; font-weight:bold;">${formatNumber(l.monto_recibido)}</td>
    <td style="text-align:right;">—</td>
    <td>${l.medio_pago || '-'}</td>
    <td>${_esc(_bancosMap[l.banco_id]?.nombre || '—')}</td>
    <td>${_esc(l.numero_operacion || '-')} <span class="badge badge-danger" style="font-size:0.65rem;">📦 L${l.id} huérfano</span></td>
    ${celdaObs(l.observaciones)}
    <td>—</td>
    <td style="white-space:nowrap;"><button class="btn btn-small btn-danger" title="Borra este voucher y su movimiento bancario para que puedas volver a registrar el cobro" onclick="window.deshacerCobroMasivo(${l.id})">✕ Eliminar</button></td>
  </tr>`).join('')

  if (lista.length === 0 && !filasHuerfanas) {
    tbody.innerHTML = '<tr><td colspan="17" style="text-align:center;">Sin cobros registrados</td></tr>'
    return
  }

  // 2026-12-24: los grupos estaban declarados en GRUPOS_COBROS pero nunca se
  // pintaban — elegir "Agrupar por" ponía el chip y la tabla no cambiaba.
  tbody.innerHTML = filasHuerfanas + (estC.grupos.length
    ? _cobrosHtmlAgrupado(lista, estC.grupos)
    : lista.map(c => _cobroFilaHTML(c)).join(''))

  window.actualizarSelCobros()   // el re-render borra las marcas: resetea el contador y el botón
}

import { buscarDuplicados, pintarDuplicados, sincronizarObservacion, conRetardo } from './cobranzas/dup-check.js?v=67'
import { esRefacturableSync, precargarRefacturables } from './cobranzas/refacturar.js?v=67'
import { construirCarteraCxC } from './cobranzas/cartera-cxc.js?v=67'
import { mostrarCarga, actualizarCarga, ocultarCarga } from './animaciones/cargador.js?v=67'

// ── Selección y borrado masivo de cobros (2026-12-11) ───────────────────────
// "Eliminar" y "Deshacer" son lo MISMO: un cobro suelto se revierte y se
// borra; un voucher de cobro masivo se deshace entero (su lote, sus cobros y
// su movimiento bancario). Solo cambia la palabra en el botón.
const _selCobros = () => [...document.querySelectorAll('#tbody-cobros-recientes .chk-cobro:checked')]
  .map(el => ({ tipo: el.dataset.tipo, id: parseInt(el.dataset.id) }))

window.actualizarSelCobros = function () {
  const n = _selCobros().length
  const btn = document.getElementById('btnEliminarCobrosSel')
  const span = document.getElementById('nCobrosSel')
  if (span) span.textContent = n
  if (btn) btn.style.display = n ? '' : 'none'
  const todos = document.getElementById('chkCobrosTodos')
  const cajas = document.querySelectorAll('#tbody-cobros-recientes .chk-cobro')
  if (todos) {
    todos.checked = cajas.length > 0 && n === cajas.length
    todos.indeterminate = n > 0 && n < cajas.length
  }
}

window.marcarTodosCobros = function (el) {
  document.querySelectorAll('#tbody-cobros-recientes .chk-cobro').forEach(c => { c.checked = el.checked })
  window.actualizarSelCobros()
}

window.eliminarCobrosSeleccionados = async function () {
  const sel = _selCobros()
  if (!sel.length) return
  const lotes = sel.filter(x => x.tipo === 'lote').map(x => x.id)
  const cobros = sel.filter(x => x.tipo === 'cobro').map(x => x.id)

  const detalle = [
    lotes.length ? `• ${lotes.length} voucher(s) de cobro masivo: L${lotes.join(', L')}\n  (se deshace el recibo completo de cada uno: sus cobros y su movimiento bancario)` : '',
    cobros.length ? `• ${cobros.length} cobro(s) suelto(s): se revierte la CxC, las cuotas, el movimiento bancario y el asiento` : ''
  ].filter(Boolean).join('\n')
  if (!confirm(`¿Eliminar ${sel.length} registro(s)?\n\n${detalle}\n\nEsta acción no se puede deshacer.`)) return

  const btn = document.getElementById('btnEliminarCobrosSel')
  if (btn) { btn.disabled = true; btn.textContent = 'Eliminando...' }
  const hechos = [], fallos = [], avisos = []
  const yaHechos = new Set()   // deshacer un lote se lleva a todo su grupo_recibo
  let n = 0
  // Overlay de carga con el total conocido: el aro avanza de verdad y se ve
  // qué registro va cayendo (cada uno revierte CxC, cuotas y banco: tarda).
  await mostrarCarga({ titulo: 'Eliminando cobros', subtitulo: `${sel.length} registro(s)`, total: sel.length })
  try {
    for (const id of lotes) {
      if (yaHechos.has(id)) { actualizarCarga(++n, `L${id} (ya incluido en su recibo)`); continue }
      actualizarCarga(n, `Voucher L${id}`)
      const r = await window.deshacerCobroMasivo(id, { sinConfirm: true, silencioso: true })
      if (r?.ok) { hechos.push(`L${id}`); (r.lotes || []).forEach(x => yaHechos.add(x)); avisos.push(...(r.avisos || [])) }
      else fallos.push(`L${id}: ${r?.error || 'error'}`)
      actualizarCarga(++n)
    }
    for (const id of cobros) {
      actualizarCarga(n, `Cobro #${id}`)
      const r = await window.eliminarCP('cobro', id, { sinConfirm: true, silencioso: true })
      if (r?.ok) { hechos.push(`#${id}`); avisos.push(...(r.avisos || [])) }
      else fallos.push(`#${id}: ${r?.error || 'error'}`)
      actualizarCarga(++n)
    }
  } finally {
    ocultarCarga()
    if (btn) { btn.disabled = false; btn.innerHTML = '🗑 Eliminar seleccionados (<span id="nCobrosSel">0</span>)' }
  }

  const resumen = `${hechos.length} eliminado(s)${fallos.length ? ` · ${fallos.length} con error: ${fallos.join(' · ')}` : ''}`
  showToast(fallos.length ? `⚠️ ${resumen}` : `${resumen} ✅`, fallos.length ? 'warning' : 'success', fallos.length ? 14000 : 7000)
  if (avisos.length) showToast('⚠️ ' + [...new Set(avisos)].join('; '), 'warning', 12000)
  await _recargarTrasCambioCP()
  window.actualizarSelCobros()
}

// Un N° de recibo puede repetirse en vouchers del MISMO cliente (un recibo,
// varios vouchers). Si ya está en un cobro de OTRO cliente → confirmar.
function _reciboValidoParaCliente(numero, contactId, excluirId) {
  const n = (numero || '').trim().toLowerCase()
  if (!n) return true
  const otro = _cobrosList.find(x => x.id !== excluirId && (x.numero_recibo || '').trim().toLowerCase() === n && x.contact_id !== contactId)
  if (!otro) return true
  return confirm(`El recibo N° ${numero} ya está en un cobro de OTRO cliente (${fechaDMY(otro.fecha)} — ${_nombreContacto(otro.contact_id)}, ${formatNumber(otro.monto)}).\n\n¿Guardar igual?`)
}

// Cobros (vouchers) que comparten el N° de recibo de `reg` — desde BD para
// que funcione aunque el tab Cobros no se haya cargado. 2026-10-07
async function _cobrosDelRecibo(reg) {
  const n = (reg?.numero_recibo || '').trim()
  if (!n) return []
  try {
    const { data, error } = await supabase.from('cobros').select('*').ilike('numero_recibo', n)
    if (error) throw error
    return (data || []).sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '') || a.id - b.id)
  } catch (e) {
    console.warn('_cobrosDelRecibo:', e.message)
    return _cobrosList.filter(x => (x.numero_recibo || '').trim().toLowerCase() === n.toLowerCase())
  }
}

function _htmlSeccionRecibo(reg, lista) {
  if (!reg?.numero_recibo || !lista?.length) return ''
  const total = lista.reduce((s, x) => s + (parseFloat(x.monto) || 0), 0)
  const mTot = {}; lista.forEach(x => _sumaMon(mTot, x.moneda, x.monto))
  const otroCli = lista.some(x => x.contact_id !== reg.contact_id)
  return `<h4 style="margin:16px 0 6px;">🧾 Recibo N° ${_esc(reg.numero_recibo)} — ${lista.length} voucher(s)</h4>
    ${otroCli ? '<div style="padding:6px 10px; border-left:3px solid var(--color-danger); background:var(--bg-secondary); font-size:0.82rem; margin-bottom:6px;">⚠ Este N° de recibo también está en cobros de otro cliente: revisa si es un error de tipeo.</div>' : ''}
    <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; margin:0;">
        <thead><tr style="background:var(--bg-secondary);"><th>Fecha</th><th>Cliente</th><th>Documento</th><th>Banco</th><th>Referencia</th><th style="text-align:right;">Monto</th><th></th></tr></thead>
        <tbody>${lista.map(x => {
          const cxc = _cxcList.find(d => d.id === x.cxc_id)
          const docTxt = cxc ? `${cxc.serie ? cxc.serie + '-' : ''}${numComp(cxc.numero_comprobante)}` : '—'
          const actual = x.id === reg.id
          return `<tr style="border-top:1px solid var(--border-color);${actual ? ' background:rgba(59,130,246,0.08); font-weight:600;' : ''}${x.contact_id !== reg.contact_id ? ' color:var(--color-danger);' : ''}">
            <td>${fechaDMY(x.fecha)}</td><td>${_esc(_nombreContacto(x.contact_id))}</td><td>${_esc(docTxt)}</td>
            <td>${_esc(_bancosMap[x.banco_id]?.nombre || '—')}</td><td>${_esc(x.referencia || '—')}${_clipAdjunto('cobro', x.id)}</td>
            <td style="text-align:right; white-space:nowrap;">${_fm(x.monto, x.moneda)}</td>
            <td style="white-space:nowrap;">${actual ? '<small style="color:var(--text-secondary);">este</small>' : _botonesCP('cobro', x.id)}</td></tr>`
        }).join('')}</tbody>
        <tfoot><tr style="border-top:2px solid var(--border-color); font-weight:bold;"><td colspan="5">Total del recibo</td><td style="text-align:right; white-space:nowrap;">${_fmTotales(mTot)}</td><td></td></tr></tfoot>
      </table>
    </div>`
}

// N° de recibo de cobranza físico, editable en la celda (2026-10-07, SQL 74).
// Se guarda al salir del campo / Enter; avisa si ese N° ya está en otro cobro.
window.guardarNumeroRecibo = async function (cobroId, input) {
  const nuevo = (input.value || '').trim()
  const c = _cobrosList.find(x => x.id === cobroId)
  if (!c) return
  const anterior = c.numero_recibo || ''
  if (nuevo === anterior) return
  // Un recibo puede agrupar VARIOS vouchers (cobros) del MISMO cliente: eso
  // es válido y no pregunta. Solo avisa si el N° ya está en un cobro de OTRO
  // cliente (casi seguro un error de tipeo). 2026-10-07
  let mismos = []
  if (nuevo) {
    const conN = _cobrosList.filter(x => x.id !== cobroId && (x.numero_recibo || '').trim().toLowerCase() === nuevo.toLowerCase())
    const otroCli = conN.find(x => x.contact_id !== c.contact_id)
    if (otroCli && !confirm(`El recibo N° ${nuevo} ya está en un cobro de OTRO cliente (${fechaDMY(otroCli.fecha)} — ${_nombreContacto(otroCli.contact_id)}, ${formatNumber(otroCli.monto)}).\n\n¿Guardar igual?`)) {
      input.value = anterior; return
    }
    mismos = conN.filter(x => x.contact_id === c.contact_id)
  }
  input.disabled = true
  try {
    const r = await updateCobro(cobroId, { numero_recibo: nuevo || null })
    if (!r) throw new Error('¿ya corriste el SQL 74?')
    c.numero_recibo = nuevo || null
    input.defaultValue = nuevo
    input.closest('td')?.setAttribute('data-sort', nuevo)
    input.style.borderColor = 'var(--color-success)'
    setTimeout(() => { input.style.borderColor = '' }, 1200)
    if (!nuevo) showToast('N° de recibo borrado', 'success')
    else if (mismos.length) {
      const total = [c, ...mismos].reduce((s, x) => s + (parseFloat(x.monto) || 0), 0)
      showToast(`Recibo ${nuevo}: ${mismos.length + 1} vouchers, total ${formatNumber(total)}`, 'success', 4500)
    } else showToast(`Recibo N° ${nuevo} guardado`, 'success')
  } catch (e) {
    input.value = anterior
    showToast('No se pudo guardar el N° de recibo: ' + e.message, 'danger')
  } finally {
    input.disabled = false
  }
}

// ============================================================================
// CxP — LISTADO
// ============================================================================

// ── Buscador estilo Odoo para CxP (2026-12-24) ──────────────────────────────
// Espejo de CxC. Reemplaza los 6 controles sueltos (buscar, estado, moneda,
// detracción, desde, hasta): el rango de fechas ahora vive DENTRO del panel,
// por eso se le declara `rango` al componente.
const FILTROS_CXP = [
  { key: 'pendiente', label: 'Pendiente', grupo: 'estado' },
  { key: 'parcial',   label: 'Parcial',   grupo: 'estado' },
  { key: 'pagado',    label: 'Pagado',    grupo: 'estado' },
  { key: 'anulado',   label: 'Anulado',   grupo: 'estado' },
  { key: 'vencido',     label: 'Vencidas',     grupo: 'venc', sep: true },
  { key: 'porvencer',   label: 'Por vencer',   grupo: 'venc' },
  { key: 'alcorriente', label: 'Al corriente', grupo: 'venc' },
  { key: 'PEN', label: 'Soles (PEN)',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'detr_pend', label: '🧾 Detracción por depositar', grupo: 'detr', sep: true },
  { key: 'detr_dep',  label: '🧾 Detracción depositada',    grupo: 'detr' },
  { key: 'detr_sin',  label: 'Sin detracción',              grupo: 'detr' },
  { key: 'con_letras', label: 'Canjeadas en letras', grupo: 'otros', sep: true },
  { key: 'con_nc',     label: 'Con nota de crédito', grupo: 'otros' },
  { key: 'sin_compra', label: 'Sin compra vinculada', grupo: 'otros' }
]

const GRUPOS_CXP = [
  { key: 'proveedor', label: 'Proveedor', valor: c => _nombreContacto(c.contact_id) || '(sin proveedor)' },
  { key: 'estado',    label: 'Estado',    valor: c => c.estado || '-' },
  { key: 'moneda',    label: 'Moneda',    valor: c => c.moneda || 'PEN' },
  { key: 'empresa',   label: 'Empresa',   valor: c => nombreEmpresa(c.empresa_id) || '-' },
  { key: 'mes_em',    label: 'Mes de emisión',     valor: c => String(c.fecha_emision || '').slice(0, 7) || '-' },
  { key: 'mes_ven',   label: 'Mes de vencimiento', valor: c => String(c.fecha_vencimiento || '').slice(0, 7) || '-' },
  { key: 'tipo_comp', label: 'Tipo de comprobante', valor: c => c.tipo_comprobante || '-' },
  { key: 'detr',      label: 'Detracción', valor: c => !c.detraccion_aplica ? 'Sin detracción' : (c.detraccion_estado === 'depositada' ? 'Depositada' : 'Por depositar') }
]

const CAMPOS_CXP = [
  ...GRUPOS_CXP.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'comprobante',  label: 'N° de comprobante', valor: c => `${c.serie || ''}-${numComp(c.numero_comprobante)}` },
  { key: 'serie',        label: 'Serie',            valor: c => c.serie || '' },
  { key: 'fecha_em',     label: 'Fecha de emisión',     valor: c => c.fecha_emision || '' },
  { key: 'fecha_ven',    label: 'Fecha de vencimiento', valor: c => c.fecha_vencimiento || '' },
  { key: 'total',        label: 'Monto total',   valor: c => String(c.monto_total ?? '') },
  { key: 'pagado',       label: 'Monto pagado',  valor: c => String(c.monto_pagado ?? '') },
  { key: 'canjeado',     label: 'Monto canjeado en letras', valor: c => String(c.monto_canjeado ?? '') },
  { key: 'nc',           label: 'Notas de crédito', valor: c => String(c.monto_notas_credito ?? '') },
  { key: 'nd',           label: 'Notas de débito',  valor: c => String(c.monto_notas_debito ?? '') },
  { key: 'anticipo',     label: 'Anticipo aplicado', valor: c => String(c.monto_anticipo_aplicado ?? '') },
  { key: 'tc',           label: 'Tipo de cambio',  valor: c => String(c.tipo_cambio ?? '') },
  { key: 'detr_pct',     label: 'Detracción %',    valor: c => String(c.detraccion_pct ?? '') },
  { key: 'detr_op',      label: 'N° operación de detracción', valor: c => c.detraccion_operacion || '' },
  { key: 'asiento',      label: 'Asiento Odoo',    valor: c => c.asiento_odoo || '' },
  { key: 'ref_cuenta',   label: 'Cuenta contable de origen', valor: c => c.referencia_cuenta || '' },
  { key: 'observaciones', label: 'Observaciones',  valor: c => c.observaciones || '' }
]

function _testFiltroCxP(c, key) {
  const hoy = hoyLima()
  const fv = c.fecha_vencimiento
  switch (key) {
    case 'pendiente': case 'parcial': case 'pagado': case 'anulado': return c.estado === key
    case 'vencido':   return !!(fv && fv < hoy && c.estado !== 'pagado' && c.estado !== 'anulado')
    case 'porvencer': {
      const dias = fv ? diasVencidos(fv) : -9999
      const aviso = parseInt(_cfg.diasAlertaVenc) || 7
      return !!(fv && dias <= 0 && dias > -aviso - 1 && c.estado !== 'pagado')
    }
    case 'alcorriente': return !(fv && fv < hoy && c.estado !== 'pagado')
    case 'PEN': case 'USD': return (c.moneda || 'PEN') === key
    case 'detr_pend': return !!(c.detraccion_aplica && c.detraccion_estado === 'pendiente')
    case 'detr_dep':  return !!(c.detraccion_aplica && c.detraccion_estado === 'depositada')
    case 'detr_sin':  return !c.detraccion_aplica
    case 'con_letras': return parseFloat(c.monto_canjeado || 0) > 0.009
    case 'con_nc':     return parseFloat(c.monto_notas_credito || 0) > 0.009
    case 'sin_compra': return !c.compra_id
    default: return true
  }
}

function _textoBusquedaCxP(c) {
  return `${_nombreContacto(c.contact_id)}${textoAsociado(c.contact_id)} ${c.tipo_comprobante || ''} ${c.serie || ''} ${numComp(c.numero_comprobante)} ${c.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorCxP() {
  montarBuscadorOdoo('cxpBuscadorHost', {
    id: 'cxp',
    placeholder: 'Buscar por proveedor, comprobante u observaciones...',
    filtros: FILTROS_CXP,
    grupos: GRUPOS_CXP,
    campos: CAMPOS_CXP,
    rango: { label: '📅 Emitidas entre', campo: c => c.fecha_emision },
    valoresDe: (key) => {
      const def = CAMPOS_CXP.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const c of (_cxpList || [])) { const v = def.valor(c); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarCxP()
  })
}

function _filtrarCxP() {
  const est = estadoBuscador('cxp')
  const buscar = String(est.texto || '').toLowerCase().trim()
  // Sin filtro de estado elegido: solo lo que sigue por pagar (mismo default
  // que tenía el <select> "Todos menos pagados").
  const tocaEstado = est.filtros.some(k => ['pendiente', 'parcial', 'pagado', 'anulado'].includes(k))
  let lista = _cxpList.filter(c => tocaEstado || (c.estado !== 'pagado' && c.estado !== 'anulado'))
  lista = aplicarFiltros('cxp', lista, (c, k) => _testFiltroCxP(c, k))
  if (buscar) lista = lista.filter(c => _textoBusquedaCxP(c).includes(buscar))
  return lista
}

/** Una fila <tr> de CxP. Separada para reusarla al agrupar (2026-12-24). */
function _cxpFilaHTML(cxp, ctx) {
  const { acum } = ctx || {}
  const total  = parseFloat(cxp.monto_total || 0)
  const pagado = parseFloat(cxp.monto_pagado || 0)
  const nCr    = parseFloat(cxp.monto_notas_credito || 0)
  const nDb    = parseFloat(cxp.monto_notas_debito || 0)
  const anulado = cxp.estado === 'anulado'
  const pend   = anulado ? 0 : _saldoCxP(cxp)
  const dias   = anulado || cxp.estado === 'pagado' ? null : (cxp.fecha_vencimiento ? diasVencidos(cxp.fecha_vencimiento) : null)
  if (!anulado && acum) acum.add(total, pagado, pend, cxp.moneda)

  const badge = anulado ? 'badge-danger'
              : cxp.estado === 'pagado' ? 'badge-success'
              : cxp.estado === 'parcial' ? 'badge-warning' : 'badge-secondary'

  return `<tr ${anulado ? 'style="opacity:.55; text-decoration:line-through;" title="Comprobante anulado: no genera deuda"' : ''}>
    <td>${badgeEmpresa(cxp.empresa_id)}</td>
    <td>${_esc(_nombreContacto(cxp.contact_id))}</td>
    <td>${_esc(`${cxp.tipo_comprobante || ''} ${cxp.serie || ''}-${numComp(cxp.numero_comprobante)}`)}</td>
    <td>${fechaDMY(cxp.fecha_emision, '-')}</td>
    <td>${fechaDMY(cxp.fecha_vencimiento, '—')}</td>
    <td>${dias === null ? '—' : (dias > 0 ? `<span class="badge badge-vencido">+${dias}</span>` : `<span class="badge badge-alcorriente">${dias}</span>`)}</td>
    <td>${cxp.moneda || 'PEN'}</td>
    <td style="text-align:right;">${formatNumber(total)}</td>
    <td style="text-align:right;">${formatNumber(pagado)}${nCr > 0 ? `<br><small style="color:var(--color-danger);">−NC ${formatNumber(nCr)}</small>` : ''}${nDb > 0 ? `<br><small style="color:var(--color-success);">+ND ${formatNumber(nDb)}</small>` : ''}</td>
    <td style="text-align:right; font-weight:bold;">${formatNumber(pend)}</td>
    <td><span class="badge ${badge}">${cxp.estado || 'pendiente'}</span>${badgeDetraccion(cxp) ? '<br>' + badgeDetraccion(cxp) : ''}</td>
    <td style="white-space:nowrap;">${_menuDocCP('cxp', cxp)}</td>
  </tr>`
}

const _cxpGruposAbiertos = new Set()

function _cxpHtmlAgrupado(lista, claves, ctx) {
  const defs = claves.map(k => GRUPOS_CXP.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(c => _cxpFilaHTML(c, { acum: null })).join('')
    const mapa = new Map()
    for (const c of filas) {
      const k = String(def.valor(c) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(c)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _cxpGruposAbiertos.has(clave)
      // Subtotal por moneda: una CxP en USD y otra en PEN no se suman.
      const porMon = {}
      for (const c of hijas) {
        if (c.estado === 'anulado') continue
        const m = c.moneda || 'PEN'
        porMon[m] = (porMon[m] || 0) + _saldoCxP(c)
      }
      const txtPend = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._cxpToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="9" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right;">${txtPend}</td>
        <td></td><td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._cxpToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _cxpGruposAbiertos.has(clave) ? _cxpGruposAbiertos.delete(clave) : _cxpGruposAbiertos.add(clave)
  window.cargarCxP()
}

window.cargarCxP = async function() {
  try {
    _cxpList = await cacheado('cuentas_pagar', getCuentasPagar)
    _pagosList = await cacheado('pagos_proveedores', getPagosProveedores)
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    _montarBuscadorCxP()
    const lista = _filtrarCxP().sort((a, b) => (a.fecha_emision || '').localeCompare(b.fecha_emision || ''))

    const tbody = document.getElementById('tbody-cxp')
    const tfoot = document.getElementById('tfoot-cxp')
    if (!tbody) return

    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="12" style="text-align:center;">Sin cuentas por pagar para los filtros seleccionados</td></tr>'
      if (tfoot) tfoot.innerHTML = ''
      _poblarSelectCxP([])
      calcularKPIs()
      return
    }

    let tTotal = 0, tPagado = 0, tPend = 0
    const mT = {}, mPg = {}, mP = {}
    const _estCxP = estadoBuscador('cxp')
    // El pie suma SIEMPRE sobre la lista completa, agrupada o no: primero se
    // recorre todo y recién después se decide qué HTML va al tbody.
    const _filasHtml = lista.map(cxp => _cxpFilaHTML(cxp, {
      acum: { add: (t, pg, p, mon) => { tTotal += t; tPagado += pg; tPend += p; _sumaMon(mT, mon, t); _sumaMon(mPg, mon, pg); _sumaMon(mP, mon, p) } }
    }))
    tbody.innerHTML = _estCxP.grupos.length
      ? _cxpHtmlAgrupado(lista, _estCxP.grupos, {})
      : _filasHtml.join('')

    if (tfoot) tfoot.innerHTML = `
      <td></td><td colspan="6"><strong>TOTAL (${lista.filter(c => c.estado !== 'anulado').length} documentos${lista.some(c => c.estado === 'anulado') ? ` · ${lista.filter(c => c.estado === 'anulado').length} anulado(s) sin sumar` : ''})</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mT)}</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mPg)}</strong></td>
      <td style="text-align:right; white-space:nowrap;"><strong>${_fmTotales(mP)}</strong></td>
      <td colspan="2"></td>`

    _poblarSelectCxP(_cxpList.filter(c => c.estado !== 'pagado' && c.estado !== 'anulado'))
    _avisoDetraccionesCxP()
    calcularKPIs()
  } catch (e) {
    console.error('cargarCxP:', e)
    showToast('Error al cargar CxP: ' + e.message, 'danger')
  }
}

window.exportarCxP = function() {
  const lista = _filtrarCxP()
  descargarCSV(`cuentas_por_pagar_${hoyLima()}.csv`, [
    ['Proveedor', 'Comprobante', 'F. Emisión', 'F. Vencimiento', 'Moneda', 'Total', 'Pagado', 'Pendiente', 'Estado'],
    ...lista.map(c => [
      _nombreContacto(c.contact_id),
      `${c.tipo_comprobante || ''} ${c.serie || ''}-${numComp(c.numero_comprobante)}`,
      c.fecha_emision || '', c.fecha_vencimiento || '', c.moneda || 'PEN',
      parseFloat(c.monto_total || 0).toFixed(2),
      parseFloat(c.monto_pagado || 0).toFixed(2),
      _saldoCxP(c).toFixed(2), c.estado || ''
    ])
  ])
}

function _poblarSelectCxP(lista) {
  const sel = document.getElementById('pagoSelectCompra')
  if (!sel) return
  sel.innerHTML = '<option value="">-- Seleccione Compra --</option>' + lista.map(cxp => {
    const pend = _saldoCxP(cxp).toFixed(2)
    return `<option value="${cxp.id}" data-pendiente="${pend}" data-moneda="${cxp.moneda || 'PEN'}">${_esc(_nombreContacto(cxp.contact_id))} — ${_esc(`${cxp.tipo_comprobante || ''} ${cxp.serie || ''}-${numComp(cxp.numero_comprobante)}`)} (Pend: ${formatNumber(pend)} ${cxp.moneda || 'PEN'})</option>`
  }).join('')
  refrescarBuscador(sel)
}

window.abrirRegistrarPago = function(cxpId = null) {
  const sel = document.getElementById('pagoSelectCompra')
  if (sel) { sel.value = cxpId || ''; refrescarBuscador('pagoSelectCompra'); window.onSelectCompra() }
  const f = document.getElementById('pagoFecha'); if (f && !f.value) f.value = hoyLima()
  _adjPendientes.pago = []; _pintarAdjPendientes('pago')
  window.openModal('modal-registrar-pago')
}
window.irARegistrarPago = function(cxpId) { window.abrirRegistrarPago(cxpId) }

window.onSelectCompra = function() {
  const cxpId = parseInt(document.getElementById('pagoSelectCompra')?.value || 0)
  const info  = document.getElementById('pago-compra-info')
  const cxp   = _cxpList.find(c => c.id === cxpId)
  if (!cxp) {
    if (info) { info.innerHTML = ''; info.style.display = 'none' }
    _pintarDetraccionPago(null)
    window._cpRecalc('pago', 'doc')
    return
  }
  const pendiente = Math.max(0, _saldoCxP(cxp))
  if (info) { info.innerHTML = _cardDocCP(cxp, false, pendiente); info.style.display = 'block' }
  _pintarDetraccionPago(cxp)
  document.getElementById('pagoMonto').value = pendiente.toFixed(2)
  window._cpRecalc('pago', 'doc')
  window._tcDefaultCP('pago')
}

// ============================================================================
// REGISTRAR PAGO A PROVEEDOR
// ============================================================================

// ============================================================================
// DETRACCIÓN (SPOT) EN EL PAGO A PROVEEDOR — SQL 157 (2026-11-11)
// La CxP está por el TOTAL. Dos caminos: (A) pagamos el total y el proveedor deposita → se registra SU constancia (botón del panel o Compras → ⋮ → Detracción);
// (B) depositamos nosotros: pago medio 'detraccion' (egreso de nuestro banco, en soles) + pago del neto al proveedor.
// CONTABILIDAD (pendiente): el pago B es un pago a proveedor más (Debe 42xx / Haber banco); el depósito va a la cuenta de detracciones DEL PROVEEDOR.
// ============================================================================
function _detrDe(cxp) {
  const pct = parseFloat(cxp.detraccion_pct) || 0
  const total = parseFloat(cxp.monto_total) || 0
  const pen = parseFloat(cxp.detraccion_monto) || Math.round(total * pct / 100)
  // En soles el depósito es el entero de SUNAT; en dólares la parte aplicada es total × % (el depósito en S/ sale del T.C. venta del voucher)
  return { pct, montoPen: pen, montoDoc: (cxp.moneda || 'PEN') === 'USD' ? _r2(total * pct / 100) : pen, dep: cxp.detraccion_estado === 'depositada' }
}

function _pintarDetraccionPago(cxp) {
  const box = document.getElementById('pago-detr-panel'); if (!box) return
  if (!cxp?.detraccion_aplica) { box.style.display = 'none'; box.innerHTML = ''; return }
  const d = _detrDe(cxp), m = cxp.moneda || 'PEN', saldo = Math.max(0, _saldoCxP(cxp))
  const neto = _r2((parseFloat(cxp.monto_total) || 0) - d.montoDoc)
  const estado = d.dep
    ? `<span class="badge badge-success">✔ depositada por ${cxp.detraccion_pagada_por === 'nosotros' ? 'nosotros' : 'el proveedor'}${cxp.detraccion_fecha ? ' · ' + fechaDMY(cxp.detraccion_fecha) : ''}${cxp.detraccion_operacion ? ' · op. ' + _esc(cxp.detraccion_operacion) : ''}</span>`
    : '<span class="badge badge-warning">🧾 por depositar</span>'
  const btn = (modo, txt, ayuda) => `<button type="button" class="btn btn-secondary btn-small" title="${ayuda}" onclick="window._detrModoPago('${modo}')">${txt}</button>`
  box.innerHTML = `<div style="padding:10px 14px; border:1px solid var(--border-color); border-left:3px solid var(--color-warning); border-radius:var(--radius-md); background:var(--bg-secondary); font-size:0.86rem;">
    <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; align-items:center;"><strong>🧾 Esta factura tiene detracción</strong>${estado}</div>
    <div style="margin:4px 0 8px; color:var(--text-secondary);">Detracción ${d.pct}% = <b>S/ ${formatNumber(d.montoPen)}</b> · Neto al proveedor <b>${m} ${formatNumber(neto)}</b> · Saldo de la CxP ${m} ${formatNumber(saldo)}</div>
    <div style="display:flex; gap:6px; flex-wrap:wrap;">${d.dep
      ? btn('saldo', 'Pagar el saldo', 'Llena el importe con el saldo pendiente')
      : btn('neto', 'Pagar el neto', 'Total menos la detracción: lo que se le paga al proveedor') +
        btn('detraccion', 'Pagar la detracción (nosotros)', 'Depósito en la cuenta de detracciones del proveedor, saliendo de nuestro banco') +
        btn('total', 'Pagar el total (deposita el proveedor)', 'Le pagamos todo y él deposita; luego registra su constancia') +
        btn('constancia', 'Registrar constancia del proveedor', 'El proveedor ya depositó: guarda fecha, operación y archivo')}</div></div>`
  box.style.display = ''
}

window._detrModoPago = async function (modo) {
  const $ = id => document.getElementById(id)
  const cxp = _cxpList.find(c => c.id === parseInt($('pagoSelectCompra')?.value || 0)); if (!cxp) return
  const d = _detrDe(cxp), saldo = Math.max(0, _saldoCxP(cxp)), m = cxp.moneda || 'PEN'
  if (modo === 'constancia') {
    abrirModalDetraccion(cxp.compra_id, { alGuardar: async () => { invalidarVarios(['cuentas_pagar', 'compras']); await cargarCxP(); window.onSelectCompra() } })
    return
  }
  const med = $('pagoMedioPago')
  if (modo === 'detraccion') {
    if (d.dep) { showToast('La detracción de esta factura ya figura depositada', 'warning'); return }
    med.value = 'detraccion'
    // Sugerir una cuenta del Banco de la Nación de la misma empresa (PEN, libre disposición) si aún no hay banco elegido
    if (!$('pagoBanco').value) {
      const bn = Object.values(_bancosMap).find(b => b.moneda === 'PEN' && b.tipo_cuenta !== 'detracciones' && /naci[oó]n|^bn$/i.test(b.banco || '') && (b.empresa_id == null || Number(b.empresa_id) === Number(_empDoc(cxp))))
      if (bn) { $('pagoBanco').value = bn.id; refrescarBuscador('pagoBanco') }
    }
    window._cpRecalc('pago', 'banco')
    $('pagoMoneda').value = 'PEN'
    let tc = 1
    if (m === 'USD') {
      const r = await getTipoCambioDia($('pagoFecha').value, { permitirApi: false }).catch(() => null)   // T.C. VENTA de la fecha del voucher
      tc = r?.venta || parseFloat(cxp.tipo_cambio) || 1
      $('pagoTipoCambio').value = tc
    }
    $('pagoMonto').value = d.montoDoc.toFixed(2)
    window._cpRecalc('pago', 'aplicado')
    $('pagoMontoMoneda').value = String(m === 'USD' ? Math.round((parseFloat(cxp.monto_total) || 0) * tc * d.pct / 100) : d.montoPen)
    window._cpRecalc('pago', 'recibido')
    $('pagoReferencia').placeholder = 'N° de operación del depósito (constancia BN)'
    return
  }
  if (med.value === 'detraccion') med.value = 'transferencia'
  $('pagoMonto').value = (modo === 'neto' ? Math.max(0, saldo - (d.dep ? 0 : d.montoDoc)) : saldo).toFixed(2)
  window._cpRecalc('pago', 'aplicado')
  if (modo === 'total') showToast('Cuando el proveedor te pase la constancia del depósito, regístrala en este mismo panel (Registrar constancia).', 'info', 8000)
}

/** Tras guardar un pago medio «detracción»: la compra y la CxP quedan con la detracción DEPOSITADA por nosotros. */
async function _marcarDetraccionPagada(pago, cxp, fecha, referencia) {
  const montoPen = _r2(parseFloat(document.getElementById('pagoMontoMoneda')?.value) || pago.monto)
  let cuenta = null
  if (cxp.compra_id) { const { data } = await supabase.from('compras').select('detraccion_cuenta_bn').eq('id', cxp.compra_id).maybeSingle(); cuenta = data?.detraccion_cuenta_bn || null }
  await updatePagoProveedor(pago.id, { monto_pen: montoPen, detraccion_cuenta_bn: cuenta })
  const patch = { detraccion_estado: 'depositada', detraccion_pagada_por: 'nosotros', detraccion_fecha: fecha, detraccion_operacion: referencia || null, detraccion_monto: montoPen }
  if (cxp.compra_id) await updateCompra(cxp.compra_id, { ...patch, detraccion_pago_id: pago.id })
  await updateCuentaPagar(cxp.id, patch)
}
/** Al eliminar un pago medio «detracción»: la detracción vuelve a «por depositar». */
async function _desmarcarDetraccion(reg) {
  try {
    const patch = { detraccion_estado: 'pendiente', detraccion_fecha: null, detraccion_operacion: null }
    if (reg.compra_id) await updateCompra(reg.compra_id, { ...patch, detraccion_pago_id: null })
    if (reg.cxp_id) await updateCuentaPagar(reg.cxp_id, patch)
  } catch (e) { console.warn('_desmarcarDetraccion', e) }
}
/** Aviso bajo el filtro: cuántas facturas esperan depósito de detracción y por cuánto (reporte «Detracciones por depositar»). */
function _avisoDetraccionesCxP() {
  const el = document.getElementById('cxp-detr-aviso'); if (!el) return
  const pend = _cxpList.filter(c => c.detraccion_aplica && c.detraccion_estado === 'pendiente' && c.estado !== 'anulado')
  el.innerHTML = pend.length ? `<b style="color:var(--color-warning);">${pend.length} por depositar · S/ ${formatNumber(pend.reduce((a, c) => a + (parseFloat(c.detraccion_monto) || 0), 0))}</b>` : ''
}

window.registrarPagoProveedor = async function() {
  try {
    const cxpId      = parseInt(document.getElementById('pagoSelectCompra')?.value || 0)
    const fecha      = document.getElementById('pagoFecha')?.value
    const monto      = parseFloat(document.getElementById('pagoMonto')?.value || 0)
    const tipoCambio = _tcEfectivoCP('pago')
    const medioPago  = document.getElementById('pagoMedioPago')?.value
    const bancoId    = document.getElementById('pagoBanco')?.value
    const referencia = document.getElementById('pagoReferencia')?.value?.trim()

    if (!cxpId)     { showToast('Selecciona una Cuenta por Pagar', 'warning'); return }
    if (!fecha)     { showToast('Ingresa la fecha del pago', 'warning'); return }
    if (monto <= 0) { showToast('El monto debe ser mayor a 0', 'warning'); return }

    const cxpCache = _cxpList.find(c => c.id === cxpId)
    if (!cxpCache) { showToast('Cuenta por Pagar no encontrada', 'danger'); return }
    const cxp = await _docFrescoCP(false, cxpId)   // saldo REAL de la BD
    if (!cxp) { showToast('No se pudo leer la Cuenta por Pagar de la base de datos. Reintenta.', 'danger'); return }
    if (Math.abs(_saldoCxP(cxp) - _saldoCxP(cxpCache)) > 0.01) {
      showToast(`⚠️ Esta compra cambió desde que abriste la pantalla (alguien más registró un pago). Saldo real: ${formatNumber(Math.max(0, _saldoCxP(cxp)))}`, 'warning', 9000)
      if (_saldoCxP(cxp) <= 0.01) { _refrescarTodo(); cargarCxP(); cargarPagosRecientes(); return }
    }
    const moneda = cxp.moneda || 'PEN'   // monto = importe aplicado en la moneda de la factura

    const saldo = _saldoCxP(cxp)
    if (monto > saldo + 0.01) {
      showToast(`El pago (${formatNumber(monto)}) supera el saldo pendiente (${formatNumber(saldo)})`, 'warning')
      return
    }
    if (!(await _validarDuplicadoOperacion(false, { docId: cxpId, fecha, monto, bancoId, numOp: referencia }))) return

    if (!_validarBancoEmpresa(bancoId, _empDoc(cxp), 'la compra')) return
    if (medioPago === 'detraccion') {
      if (!cxp.detraccion_aplica) { showToast('Esta CxP no tiene detracción registrada. Regístrala primero (Compras → ⋮ → Detracción).', 'warning', 8000); return }
      if (cxp.detraccion_estado === 'depositada') { showToast('La detracción de esta factura ya figura depositada.', 'warning'); return }
      const bo = _bancosMap[parseInt(bancoId)]
      if (!bo) { showToast('Elige la cuenta de origen: la detracción se paga desde un banco.', 'warning'); return }
      if (bo.moneda && bo.moneda !== 'PEN') { showToast('La detracción se deposita en soles: elige una cuenta en PEN.', 'warning'); return }
      if (bo.tipo_cuenta === 'detracciones') showToast('Ojo: la cuenta de detracciones propia solo paga tributos SUNAT; para pagar a un proveedor usa una cuenta de libre disposición.', 'warning', 9000)
    }
    const pago = await addPagoProveedor({
      empresa_id: _empDoc(cxp),
      cxp_id: cxpId, compra_id: cxp.compra_id, contact_id: cxp.contact_id,
      fecha, monto, moneda, tipo_cambio: tipoCambio,
      medio_pago: medioPago, referencia: referencia || null,
      banco_id: bancoId ? parseInt(bancoId) : null,
      // Residuo al liquidar + cuenta destino (SQL 248), igual que en cobros.
      diferencia_cambio: _difCP('pago').monto,
      cuenta_ajuste: _difCP('pago').cuenta
    })

    if (pago?.id) {
      // Asiento + movimiento bancario + CxP + cuotas (misma rutina que usa Editar)
      await _aplicarEfectosPago(pago, cxp)
      if (medioPago === 'detraccion') await _marcarDetraccionPagada(pago, cxp, fecha, referencia)
      await _subirAdjuntosPendientes('pago', 'pago', pago.id)
    }

    showToast(medioPago === 'detraccion' ? 'Detracción pagada y registrada ✅ (compra y CxP actualizadas)' : 'Pago a proveedor registrado ✅', 'success')

    window.closeModal('modal-registrar-pago')
    document.getElementById('pagoSelectCompra').value = ''
    document.getElementById('pagoMonto').value        = ''
    document.getElementById('pagoMontoMoneda').value  = ''
    document.getElementById('pagoReferencia').value   = ''
    document.getElementById('pago-compra-info').textContent = ''

    _refrescarTodo()
    await Promise.all([cargarCxP(), cargarPagosRecientes()])
  } catch (e) {
    console.error('registrarPagoProveedor:', e)
    showToast('Error al registrar pago: ' + e.message, 'danger')
  }
}

async function cargarPagosRecientes() {
  try {
    _pagosList = await cacheado('pagos_proveedores', getPagosProveedores)
    _adjConteo.pago = await getConteoAdjuntos('pago')
    if (!_cxpList.length) _cxpList = await cacheado('cuentas_pagar', getCuentasPagar)
    window.filtrarPagosRecientes()
  } catch (e) { console.error('cargarPagosRecientes:', e) }
}

// ── Buscador estilo Odoo para Pagos a proveedores (2026-12-24) ──────────────
// Espejo de Cobros Registrados. Los grupos sí agrupan (en Cobros quedaron
// declarados pero sin pintar: elegir un grupo ponía el chip y no pasaba nada).
const FILTROS_PAGOS = [
  { key: 'm_transferencia', label: 'Transferencia', grupo: 'medio' },
  { key: 'm_efectivo',      label: 'Efectivo',      grupo: 'medio' },
  { key: 'm_cheque',        label: 'Cheque',        grupo: 'medio' },
  { key: 'm_deposito',      label: 'Depósito',      grupo: 'medio' },
  { key: 'PEN', label: 'Soles (PEN)',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'con_adj',    label: '📎 Con voucher adjunto', grupo: 'extra', sep: true },
  { key: 'sin_adj',    label: 'Sin voucher adjunto',    grupo: 'extra' },
  { key: 'sin_doc',    label: 'Sin documento vinculado', grupo: 'extra' },
  { key: 'sin_asiento', label: 'Sin asiento contable',  grupo: 'extra' },
  { key: 'sin_ref',    label: 'Sin N° de operación',    grupo: 'extra' }
]

const GRUPOS_PAGOS = [
  { key: 'proveedor', label: 'Proveedor', valor: p => _nombreContacto(p.contact_id) || '(sin proveedor)' },
  { key: 'medio',     label: 'Medio de pago',  valor: p => p.medio_pago || '-' },
  { key: 'banco',     label: 'Banco / cuenta', valor: p => _bancosMap[p.banco_id]?.nombre || '(sin banco)' },
  { key: 'moneda',    label: 'Moneda',  valor: p => p.moneda || 'PEN' },
  { key: 'empresa',   label: 'Empresa', valor: p => nombreEmpresa(p.empresa_id) || '-' },
  { key: 'mes',       label: 'Mes de pago', valor: p => String(p.fecha || '').slice(0, 7) || '-' }
]

const CAMPOS_PAGOS = [
  ...GRUPOS_PAGOS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'documento', label: 'Documento pagado', valor: p => { const d = _cxpList.find(x => x.id === p.cxp_id); return d ? _descDocCP(d) : '' } },
  { key: 'fecha',     label: 'Fecha de pago', valor: p => p.fecha || '' },
  { key: 'monto',     label: 'Monto',         valor: p => String(p.monto ?? '') },
  { key: 'referencia', label: 'N° de operación / referencia', valor: p => p.referencia || p.numero_operacion || '' },
  { key: 'tipo_cambio', label: 'Tipo de cambio', valor: p => String(p.tipo_cambio ?? '') },
  { key: 'observaciones', label: 'Observaciones', valor: p => p.observaciones || '' },
  { key: 'asiento',   label: 'Asiento contable', valor: p => p.asiento_id ? `AS-${String(p.asiento_id).padStart(6, '0')}` : '' }
]

function _testFiltroPago(p, key) {
  if (key.startsWith('m_')) return String(p.medio_pago || '').toLowerCase() === key.slice(2)
  switch (key) {
    case 'PEN': case 'USD': return (p.moneda || 'PEN') === key
    case 'con_adj':     return (_adjConteo.pago?.[p.id] || 0) > 0
    case 'sin_adj':     return !(_adjConteo.pago?.[p.id] || 0)
    case 'sin_doc':     return !p.cxp_id
    case 'sin_asiento': return !p.asiento_id
    case 'sin_ref':     return !String(p.referencia || '').trim()
    default: return true
  }
}

function _textoBusquedaPago(p) {
  const d = _cxpList.find(x => x.id === p.cxp_id)
  return `${_nombreContacto(p.contact_id)}${textoAsociado(p.contact_id)} ${p.referencia || ''} ${p.medio_pago || ''} ${d ? _descDocCP(d) : ''} ${p.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorPagos() {
  montarBuscadorOdoo('pagosBuscadorHost', {
    id: 'pagos',
    placeholder: 'Buscar proveedor, referencia, documento o medio...',
    filtros: FILTROS_PAGOS,
    grupos: GRUPOS_PAGOS,
    campos: CAMPOS_PAGOS,
    rango: { label: '📅 Pagados entre', campo: p => p.fecha },
    valoresDe: (key) => {
      const def = CAMPOS_PAGOS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const p of (_pagosList || [])) { const v = def.valor(p); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.filtrarPagosRecientes()
  })
}

/** Una fila <tr> de pago. Separada para reusarla al agrupar. */
function _pagoFilaHTML(p) {
  const d = _cxpList.find(x => x.id === p.cxp_id)
  return `<tr>
    <td>${badgeEmpresa(p.empresa_id)}</td>
    <td>${fechaDMY(p.fecha, '-')}</td>
    <td>${_esc(_nombreContacto(p.contact_id))}</td>
    <td style="white-space:nowrap;">${_esc(d ? _descDocCP(d) : '—')}</td>
    <td>${fechaDMY(d?.fecha_emision, '—')}</td>
    <td><span class="badge ${(p.moneda || 'PEN') === 'USD' ? 'badge-info' : 'badge-secondary'}">${p.moneda || 'PEN'}</span></td>
    <td style="text-align:right; font-weight:bold;">${formatNumber(p.monto)}</td>
    <td>${p.medio_pago || '-'}</td>
    <td>${_esc(_bancosMap[p.banco_id]?.nombre || '—')}</td>
    <td>${_esc(p.referencia || '-')}${_clipAdjunto('pago', p.id)}</td>
    <td>${p.asiento_id ? `AS-${String(p.asiento_id).padStart(6, '0')}` : '—'}</td>
    <td style="white-space:nowrap;">${_botonesCP('pago', p.id)}</td>
  </tr>`
}

const _pagosGruposAbiertos = new Set()

function _pagosHtmlAgrupado(lista, claves) {
  const defs = claves.map(k => GRUPOS_PAGOS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(p => _pagoFilaHTML(p)).join('')
    const mapa = new Map()
    for (const p of filas) {
      const k = String(def.valor(p) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(p)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _pagosGruposAbiertos.has(clave)
      // Subtotal por moneda: pagar US$ y S/ no se suma en una sola cifra.
      const porMon = {}
      for (const p of hijas) { const m = p.moneda || 'PEN'; porMon[m] = (porMon[m] || 0) + (parseFloat(p.monto) || 0) }
      const txt = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._pagosToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="6" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right;">${txt}</td>
        <td colspan="5"></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._pagosToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _pagosGruposAbiertos.has(clave) ? _pagosGruposAbiertos.delete(clave) : _pagosGruposAbiertos.add(clave)
  window.filtrarPagosRecientes()
}

window.filtrarPagosRecientes = function() {
  const tbody = document.getElementById('tbody-pagos-recientes')
  if (!tbody) return
  _montarBuscadorPagos()
  const est = estadoBuscador('pagos')
  const q = String(est.texto || '').toLowerCase().trim()

  let lista = [..._pagosList].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || b.id - a.id)
  lista = aplicarFiltros('pagos', lista, (p, k) => _testFiltroPago(p, k))
  if (q) lista = lista.filter(p => _textoBusquedaPago(p).includes(q))
  // 2026-12-11: todos los pagos de la(s) empresa(s) activas (antes, 50).

  if (lista.length === 0) {
    tbody.innerHTML = '<tr><td colspan="12" style="text-align:center;">Sin pagos para los filtros seleccionados</td></tr>'
    return
  }

  tbody.innerHTML = est.grupos.length
    ? _pagosHtmlAgrupado(lista, est.grupos)
    : lista.map(p => _pagoFilaHTML(p)).join('')
}

// ============================================================================
// RETENCIONES IGV
// ============================================================================

/**
 * Retenciones IGV (2026-11-11, SQL 156). Une dos fuentes:
 *   • cobros con monto_retencion > 0 (la retención registrada al cobrar)
 *   • comprobantes_retencion (el CRE del cliente: serie-número, T.C., S/ y PDF)
 * Lo DEDUCIBLE en el PDT 621 es la retención S/ de los CRE registrados, en el
 * periodo de la FECHA DEL CRE. Lo que no tiene CRE es "pendiente de sustento":
 * se muestra estimado en S/ (retención × T.C. del cobro) solo como referencia.
 */
async function _datosRetenciones() {
  const periodo = document.getElementById('retencionesPeriodo')?.value || ''
  const [cobros, cxcList] = await Promise.all([cacheado('cobros', getCobros), cacheado('cuentas_cobrar', getCuentasCobrar)])
  const cxcMap = {}; for (const c of (cxcList || [])) cxcMap[c.id] = c
  let cres = [], adjCnt = {}
  try {
    const { data } = await supabase.from('comprobantes_retencion').select('*').eq('estado', 'registrado')
    cres = data || []
    if (cres.length) {
      const { data: adj } = await supabase.from('adjuntos').select('entidad_id').eq('entidad', 'comprobante_retencion').in('entidad_id', cres.map(c => c.id))
      for (const a of adj || []) adjCnt[a.entidad_id] = (adjCnt[a.entidad_id] || 0) + 1
    }
  } catch (_) { /* sin SQL 156 todavía */ }
  const crePorCobro = {}; for (const r of cres) if (r.cobro_id) (crePorCobro[r.cobro_id] ||= []).push(r)
  const filas = []
  for (const c of (cobros || []).filter(x => (parseFloat(x.monto_retencion) || 0) > 0)) {
    const lista = crePorCobro[c.id] || []
    if (lista.length) for (const r of lista) filas.push({ cobro: c, cre: r, cxc: cxcMap[c.cxc_id] })
    else filas.push({ cobro: c, cre: null, cxc: cxcMap[c.cxc_id] })
  }
  // CRE cuyo cobro ya no existe (no debería pasar, pero se muestra para corregirlo)
  const usados = new Set(filas.filter(f => f.cre).map(f => f.cre.id))
  for (const r of cres) if (!usados.has(r.id)) filas.push({ cobro: null, cre: r, cxc: cxcMap[r.cxc_id] })
  const fechaFila = f => f.cre?.fecha_emision || f.cobro?.fecha || ''
  const out = (periodo ? filas.filter(f => fechaFila(f).startsWith(periodo)) : filas)
    .sort((a, b) => fechaFila(b).localeCompare(fechaFila(a)))
  return { filas: out, adjCnt, fechaFila }
}

// ── Buscador estilo Odoo en Retenciones IGV (2026-12-24) ────────────────────
// El selector de PERIODO se queda aparte a propósito: es el periodo tributario
// del PDT 621, el sujeto del reporte, no un filtro más (mismo criterio que el
// selector de producto en Kardex).
let _retFilasCtx = []

const FILTROS_RET = [
  { key: 'con_cre',  label: 'Con CRE registrado',   grupo: 'cre' },
  { key: 'pend_cre', label: '⚠ Pendientes de CRE',  grupo: 'cre' },
  { key: 'sin_pdf',  label: '📎 CRE sin archivo',   grupo: 'cre' },
  { key: 'PEN', label: 'Documento en soles',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Documento en dólares', grupo: 'moneda' },
  { key: 'sin_cobro', label: 'Retención sin cobro (solo CRE)', grupo: 'extra', sep: true }
]

const _retMon = f => f.cobro?.moneda || f.cre?.doc_moneda || 'PEN'

const GRUPOS_RET = [
  { key: 'cliente', label: 'Cliente', valor: f => _nombreContacto(f.cobro?.contact_id ?? f.cre?.contact_id) || '(sin cliente)' },
  { key: 'estado',  label: 'Estado del CRE', valor: f => f.cre ? 'Con CRE' : 'Pendiente de CRE' },
  { key: 'moneda',  label: 'Moneda del documento', valor: f => _retMon(f) },
  { key: 'empresa', label: 'Empresa', valor: f => nombreEmpresa(f.cobro?.empresa_id ?? f.cre?.empresa_id) || '-' }
]

const CAMPOS_RET = [
  ...GRUPOS_RET.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'cre_num', label: 'N° del CRE', valor: f => f.cre ? `${f.cre.serie || ''}-${f.cre.numero || ''}` : '' },
  { key: 'factura', label: 'Factura',    valor: f => f.cxc ? _descDocCP(f.cxc) : '' },
  { key: 'retenido', label: 'Monto retenido', valor: f => String(f.cre ? f.cre.retencion_doc : (f.cobro?.monto_retencion ?? '')) },
  { key: 'deducible', label: 'S/ deducible', valor: f => String(f.cre?.retencion_pen ?? '') },
  { key: 'tc',       label: 'Tipo de cambio', valor: f => String(f.cre?.tipo_cambio ?? f.cobro?.tipo_cambio ?? '') }
]

function _testFiltroRet(f, key, adjCnt) {
  switch (key) {
    case 'con_cre':   return !!f.cre
    case 'pend_cre':  return !f.cre
    case 'sin_pdf':   return !!f.cre && !adjCnt[f.cre.id]
    case 'PEN': case 'USD': return _retMon(f) === key
    case 'sin_cobro': return f.cre?.origen === 'sin_cobro'
    default: return true
  }
}

function _montarBuscadorRet() {
  montarBuscadorOdoo('retencionesBuscadorHost', {
    id: 'retenciones',
    placeholder: 'Buscar por cliente, factura o N° de CRE...',
    filtros: FILTROS_RET,
    grupos: GRUPOS_RET,
    campos: CAMPOS_RET,
    valoresDe: (key) => {
      const def = CAMPOS_RET.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const f of (_retFilasCtx || [])) { const v = def.valor(f); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarRetenciones()
  })
}

const _retGruposAbiertos = new Set()

function _retHtmlAgrupado(filas, claves, filaHTML) {
  const defs = claves.map(k => GRUPOS_RET.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (lista, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return lista.map(f => filaHTML(f)).join('')
    const mapa = new Map()
    for (const f of lista) {
      const k = String(def.valor(f) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(f)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _retGruposAbiertos.has(clave)
      // Retenido va POR MONEDA (el documento puede ser USD). El deducible
      // siempre es S/: es lo que se descuenta en el PDT 621.
      const porMon = {}
      let ded = 0
      for (const f of hijas) {
        const m = _retMon(f)
        const retDoc = f.cre ? parseFloat(f.cre.retencion_doc) || 0 : parseFloat(f.cobro?.monto_retencion) || 0
        porMon[m] = (porMon[m] || 0) + retDoc
        if (f.cre) ded += parseFloat(f.cre.retencion_pen) || 0
      }
      const txtRet = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._retToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="4" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right; white-space:nowrap;">${txtRet}</td>
        <td></td>
        <td style="text-align:right; white-space:nowrap;" title="Deducible en el PDT 621 (solo lo que tiene CRE)">${ded ? '<b>S/ ' + formatNumber(ded) + '</b>' : '—'}</td>
        <td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(filas, 0, '')
}

window._retToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _retGruposAbiertos.has(clave) ? _retGruposAbiertos.delete(clave) : _retGruposAbiertos.add(clave)
  window.cargarRetenciones()
}

window.cargarRetenciones = async function() {
  try {
    const tbody   = document.getElementById('tbody-retenciones')
    const totalEl = document.getElementById('retenciones-total')
    if (!tbody) return
    let { filas, adjCnt, fechaFila } = await _datosRetenciones()
    _retFilasCtx = filas
    _montarBuscadorRet()
    const estRet = estadoBuscador('retenciones')
    const qRet = String(estRet.texto || '').toLowerCase().trim()
    filas = aplicarFiltros('retenciones', filas, (f, k) => _testFiltroRet(f, k, adjCnt))
    if (qRet) filas = filas.filter(f => `${_nombreContacto(f.cobro?.contact_id ?? f.cre?.contact_id)} ${f.cxc ? _descDocCP(f.cxc) : ''} ${f.cre ? `${f.cre.serie || ''}-${f.cre.numero || ''}` : ''}`.toLowerCase().includes(qRet))
    if (!filas.length) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;">Sin retenciones en el periodo</td></tr>'
      if (totalEl) totalEl.textContent = 'S/ 0.00'
      return
    }
    let deducible = 0, pendienteEst = 0, sinPdf = 0
    // Una fila <tr>. Separada para reusarla al agrupar (2026-12-24).
    const _retFilaHTML = (f) => {
      const c = f.cobro, r = f.cre, cxc = f.cxc
      const mon = c?.moneda || r?.doc_moneda || 'PEN'
      const retDoc = r ? parseFloat(r.retencion_doc) : parseFloat(c.monto_retencion) || 0
      const doc = cxc ? _descDocCP(cxc) : (r ? `${r.doc_serie || ''}-${r.doc_numero || ''}` : '-')
      let creHtml, penHtml, acciones
      if (r) {
        deducible += parseFloat(r.retencion_pen) || 0
        const tienePdf = !!adjCnt[r.id]; if (!tienePdf) sinPdf++
        creHtml = `<b>${_esc(r.serie)}-${r.numero}</b> · ${fechaDMY(r.fecha_emision)}${r.origen === 'sin_cobro' ? ' <span class="badge badge-info" style="font-size:0.65rem;" title="Retención registrada con el CRE (cobro sin banco)">sin cobro</span>' : ''}
          ${tienePdf ? '' : ' <span class="badge badge-warning" style="font-size:0.65rem;">⚠ sin archivo</span>'}${r.doc_moneda !== 'PEN' ? `<br><small style="color:var(--text-secondary);">T.C. ${r.tipo_cambio}</small>` : ''}`
        penHtml = `<b>S/ ${formatNumber(r.retencion_pen)}</b>`
        acciones = menuAccionesFila([
          tienePdf ? { icono: '📄', label: 'Ver PDF del CRE', onclick: `window.verPdfCRE(${r.id})` } : { icono: '📎', label: 'Subir PDF del CRE', onclick: `window.subirPdfCRE(${r.id})` },
          c && { icono: '👁', label: 'Ver cobro', onclick: `window.verDetalleCP('cobro', ${c.id})` },
          { separador: true },
          { icono: '✕', label: 'Anular CRE', peligro: true, onclick: `window.anularCRE(${r.id})` }
        ].filter(Boolean))
      } else {
        const est = _r2(retDoc * (mon === 'PEN' ? 1 : (parseFloat(c.tipo_cambio) || 1)))
        pendienteEst += est
        creHtml = `<span class="badge badge-warning" title="Registra el comprobante de retención cuando el cliente lo entregue">⚠ pendiente de CRE</span>`
        penHtml = `<span style="color:var(--text-secondary);" title="Estimado con el T.C. del cobro">≈ S/ ${formatNumber(est)}</span>`
        acciones = `<button class="btn btn-small btn-primary" onclick="window.abrirRegistrarCRE({ cobroId: ${c.id} })">🧾 Registrar CRE</button>`
          + menuAccionesFila([{ icono: '👁', label: 'Ver cobro', onclick: `window.verDetalleCP('cobro', ${c.id})` }, { icono: '✏️', label: 'Editar cobro', onclick: `window.abrirEditarCP('cobro', ${c.id})` }])
      }
      return `<tr>
        <td>${badgeEmpresa(c?.empresa_id ?? r?.empresa_id)}</td>
        <td>${fechaDMY(fechaFila(f), '-')}</td>
        <td>${_esc(_nombreContacto(c?.contact_id ?? r?.contact_id))}</td>
        <td>${_esc(doc)}</td>
        <td style="text-align:right; font-weight:bold; white-space:nowrap;">${_fm(retDoc, mon)}</td>
        <td>${creHtml}</td>
        <td style="text-align:right; white-space:nowrap;">${penHtml}</td>
        <td style="white-space:nowrap;">${acciones}</td>
      </tr>`
    }
    // Los totales del pie se acumulan SIEMPRE sobre la lista completa: se
    // recorre todo primero y después se decide qué HTML va al tbody.
    // _retFilaHTML acumula deducible/pendienteEst/sinPdf como efecto
    // secundario, así que se ejecuta UNA sola vez por fila y el agrupado reusa
    // el HTML ya generado. Llamarla de nuevo dentro del agrupado duplicaría
    // los totales del pie.
    const _htmlPorFila = new Map()
    for (const f of filas) _htmlPorFila.set(f, _retFilaHTML(f))
    tbody.innerHTML = estRet.grupos.length
      ? _retHtmlAgrupado(filas, estRet.grupos, f => _htmlPorFila.get(f) || '')
      : [..._htmlPorFila.values()].join('')
    if (totalEl) totalEl.innerHTML = `Deducible (con CRE): <b>S/ ${formatNumber(deducible)}</b>`
      + (pendienteEst ? ` · <span style="color:var(--color-warning);">Pendiente de CRE ≈ S/ ${formatNumber(pendienteEst)}</span>` : '')
      + (sinPdf ? ` · <span style="color:var(--color-warning);">${sinPdf} CRE sin archivo</span>` : '')
  } catch (e) {
    console.error('cargarRetenciones:', e)
    showToast('Error al cargar retenciones: ' + e.message, 'danger')
  }
}

window.guardarComprobanteRetencion = async function(cobroId) {
  try {
    const valor = document.getElementById(`ret-comp-${cobroId}`)?.value?.trim() || null
    await updateCobro(cobroId, { numero_comprobante_retencion: valor })
    invalidarVarios(['cobros'])
    showToast('N° de comprobante de retención guardado ✅', 'success')
  } catch (e) {
    showToast('Error al guardar: ' + e.message, 'danger')
  }
}

window.exportarRetenciones = async function() {
  const periodo = document.getElementById('retencionesPeriodo')?.value
  const { filas, adjCnt, fechaFila } = await _datosRetenciones()
  descargarCSV(`retenciones_igv_${periodo || 'todas'}.csv`, [
    ['Fecha', 'Cliente', 'Factura', 'Moneda', 'Retención (moneda factura)', 'CRE', 'Fecha CRE', 'T.C.', 'Base del pago', 'Retención S/', 'Neto S/', 'Estado', 'PDF'],
    ...filas.map(f => {
      const c = f.cobro, r = f.cre
      return [fechaFila(f), _nombreContacto(c?.contact_id ?? r?.contact_id), f.cxc ? _descDocCP(f.cxc) : '',
        c?.moneda || r?.doc_moneda || '', (r ? parseFloat(r.retencion_doc) : parseFloat(c.monto_retencion || 0)).toFixed(2),
        r ? `${r.serie}-${r.numero}` : '', r?.fecha_emision || '', r?.tipo_cambio ?? '', r?.importe_pago ?? '',
        r ? parseFloat(r.retencion_pen).toFixed(2) : '', r ? parseFloat(r.neto_pen).toFixed(2) : '',
        r ? 'con CRE' : 'pendiente de CRE', r ? (adjCnt[r.id] ? 'sí' : 'no') : '']
    })
  ])
}

// Pendiente por diseño: el cruce contra el IGV por pagar del periodo depende
// de cómo se cierre el Registro de Ventas en Contabilidad (etapa siguiente).
window.aplicarDeduccionRetenciones = function() {
  showToast('Función en desarrollo: por ahora usa esta lista y el CSV para tu control del IGV del periodo.', 'info')
}

// ============================================================================
// REPORTES (tablas dinámicas) — se construyen al abrir cada sub-tab
// ============================================================================

/** Todos los abonos de letras (cacheado). Vacío si aún no se corre el SQL 77. */
async function _abonosTodosCache() {
  try {
    return await cacheado('letras_abonos', async () => {
      const { data, error } = await supabase.from('letras_abonos').select('*').order('fecha')
      if (error) throw error
      return data || []
    })
  } catch (e) { console.warn('letras_abonos:', e.message); return [] }
}

/** Fila de reporte de cobranza/pagos a partir de un abono de letra. */
function _filaReporteAbono(a, campoContacto) {
  const l = _letrasCache.find(x => x.id === a.letra_id)
  const neto = Math.abs(parseFloat(a.monto_neto || 0))
  return {
    origen: 'Letra',
    documento: l ? `Letra ${l.numero_letra}` : (a.refinanciacion_id ? `Refinanciación #${a.refinanciacion_id}` : 'Letra'),
    recibo: a.numero_recibo || '(sin recibo)',
    [campoContacto]: _nombreContacto(a.contact_id ?? l?.contact_id),
    mes: nombreMes((a.fecha || '').slice(0, 7)),
    medio: a.medio || '(sin medio)',
    banco: _bancosMap[a.banco_id]?.nombre || '(sin banco)',
    moneda: a.moneda || l?.moneda || 'PEN',
    fecha: a.fecha || '',
    monto: neto,
    retencion: 0,
    interes: parseFloat(a.interes || 0),
    gastos: _r2((parseFloat(a.gasto_portes) || 0) + (parseFloat(a.gasto_comision) || 0) + (parseFloat(a.gasto_otros) || 0)),
    total_aplicado: parseFloat(a.monto_amortizado || 0)
  }
}

window._volverEstadoCuenta = () => construirReporte('rep-estado-cuenta')

function construirReporte(panelId) {
  if (_reportesListos[panelId]) return
  _reportesListos[panelId] = true

  const hoy = hoyLima()

  if (panelId === 'rep-estado-cuenta') {
    // Vista principal: estado de cuenta del cliente (PDF/PNG). "📊 Movimientos" abre la tabla dinámica anterior.
    const cont = document.getElementById('rep-estado-cuenta')
    renderEstadoCuentaCliente(cont, {
      onMovimientos: async () => {
        await construirEstadoCuenta()
        cont.insertAdjacentHTML('afterbegin', `<button class="btn btn-secondary btn-small" style="margin-bottom:10px;" onclick="window._volverEstadoCuenta()">← Estado de cuenta del cliente (PDF / PNG)</button>`)
      }
    })
    return
  }
  // 2026-12-11: el tab «Cuentas x Cobrar Saldos» abre directo en el formato de
  // cartera (dos secciones, incobrables, PKs y observaciones). La vista pivote
  // de antigüedad sigue en construirAntiguedadCxC() por si hace falta volver.
  if (panelId === 'rep-antiguedad-cxc') { construirCarteraCxC('rep-antiguedad-cxc'); return }
  if (panelId === '__rep-antiguedad-cxc-viejo') {
    const datos = _cxcList
      .filter(c => c.estado !== 'anulado')
      .map(c => {
        const saldo = _saldoCxC(c)
        const dias  = c.fecha_vencimiento ? diasVencidos(c.fecha_vencimiento) : 0
        return {
          cliente: _nombreContacto(c.contact_id),
          tramo: c.estado === 'cobrado' ? '5 · Cobrado' : tramoAntiguedad(dias),
          estado: c.estado, moneda: c.moneda || 'PEN',
          mes: nombreMes((c.fecha_emision || '').slice(0, 7)),
          comprobante: `${c.tipo_comprobante || ''} ${c.serie || ''}-${numComp(c.numero_comprobante)}`,
          fecha_emision: c.fecha_emision || '', fecha_vencimiento: c.fecha_vencimiento || '',
          total: parseFloat(c.monto_total || 0),
          cobrado: parseFloat(c.monto_cobrado || 0),
          retenido: parseFloat(c.monto_retenido || 0),
          notas: parseFloat(c.monto_notas_debito || 0) - parseFloat(c.monto_notas_credito || 0),
          pendiente: saldo,
          vencido: (c.estado !== 'cobrado' && c.fecha_vencimiento && c.fecha_vencimiento < hoy) ? saldo : 0
        }
      })

    crearReporte('rep-antiguedad-cxc', {
      id: 'rep-antiguedad-cxc',
      titulo: 'Antigüedad de saldos — Cuentas por Cobrar',
      descripcion: 'Cuánto te deben y hace cuánto. Agrupa por cliente, tramo de mora o mes para ver dónde está atorada la cobranza.',
      datos,
      dimensiones: [
        { key: 'tramo', label: 'Tramo de mora' }, { key: 'cliente', label: 'Cliente' },
        { key: 'estado', label: 'Estado' }, { key: 'moneda', label: 'Moneda' },
        { key: 'mes', label: 'Fecha emisión', tipo: 'fecha', campo: 'fecha_emision' }
      ],
      medidas: [
        { key: 'total', label: 'Facturado', agg: 'sum', formato: 'money' },
        { key: 'cobrado', label: 'Cobrado', agg: 'sum', formato: 'money' },
        { key: 'retenido', label: 'Retenido', agg: 'sum', formato: 'money' },
        { key: 'notas', label: 'Notas (ND−NC)', agg: 'sum', formato: 'money', semaforo: true },
        { key: 'pendiente', label: 'Pendiente', agg: 'sum', formato: 'money' },
        { key: 'vencido', label: 'Vencido', agg: 'sum', formato: 'money' }
      ],
      filtros: [
        { key: 'cliente', label: 'Cliente', tipo: 'texto', campos: ['cliente', 'comprobante'], placeholder: 'Buscar...' },
        { key: 'estado', label: 'Estado', tipo: 'select', opciones: ['pendiente', 'parcial', 'cobrado'] },
        { key: 'moneda', label: 'Moneda', tipo: 'select', opciones: ['PEN', 'USD'] },
        { key: 'rango', label: 'Emisión', tipo: 'rango', campo: 'fecha_emision' }
      ],
      agruparPorDefecto: ['tramo'],
      medidasPorDefecto: ['total', 'cobrado', 'pendiente', 'vencido'],
      kpis: (filas) => {
        const pend = filas.reduce((s, f) => s + f.pendiente, 0)
        const venc = filas.reduce((s, f) => s + f.vencido, 0)
        return [
          { label: 'Facturado', valor: filas.reduce((s, f) => s + f.total, 0), formato: 'money' },
          { label: 'Pendiente', valor: pend, formato: 'money', color: 'var(--color-warning)' },
          { label: 'Vencido', valor: venc, formato: 'money', color: 'var(--color-danger)' },
          { label: '% vencido', valor: pend ? (venc / pend * 100) : 0, formato: 'pct' },
          { label: 'Documentos', valor: filas.length, formato: 'int' }
        ]
      }
    })
  }

  if (panelId === 'rep-antiguedad-cxp') {
    const datos = _cxpList
      .filter(c => c.estado !== 'anulado')
      .map(c => {
        const saldo = _saldoCxP(c)
        const dias  = c.fecha_vencimiento ? diasVencidos(c.fecha_vencimiento) : 0
        return {
          proveedor: _nombreContacto(c.contact_id),
          tramo: c.estado === 'pagado' ? '5 · Pagado' : tramoAntiguedad(dias),
          estado: c.estado, moneda: c.moneda || 'PEN',
          mes: nombreMes((c.fecha_emision || '').slice(0, 7)),
          comprobante: `${c.tipo_comprobante || ''} ${c.serie || ''}-${numComp(c.numero_comprobante)}`,
          fecha_emision: c.fecha_emision || '',
          total: parseFloat(c.monto_total || 0),
          pagado: parseFloat(c.monto_pagado || 0),
          notas: parseFloat(c.monto_notas_debito || 0) - parseFloat(c.monto_notas_credito || 0),
          pendiente: saldo
        }
      })

    crearReporte('rep-antiguedad-cxp', {
      id: 'rep-antiguedad-cxp',
      titulo: 'Antigüedad de saldos — Cuentas por Pagar',
      descripcion: 'Cuánto debes y a quién. Útil para priorizar pagos y proyectar salidas de caja.',
      datos,
      dimensiones: [
        { key: 'tramo', label: 'Tramo' }, { key: 'proveedor', label: 'Proveedor' },
        { key: 'estado', label: 'Estado' }, { key: 'moneda', label: 'Moneda' },
        { key: 'mes', label: 'Fecha emisión', tipo: 'fecha', campo: 'fecha_emision' }
      ],
      medidas: [
        { key: 'total', label: 'Comprado', agg: 'sum', formato: 'money' },
        { key: 'pagado', label: 'Pagado', agg: 'sum', formato: 'money' },
        { key: 'notas', label: 'Notas (ND−NC)', agg: 'sum', formato: 'money', semaforo: true },
        { key: 'pendiente', label: 'Pendiente', agg: 'sum', formato: 'money' }
      ],
      filtros: [
        { key: 'proveedor', label: 'Proveedor', tipo: 'texto', campos: ['proveedor', 'comprobante'], placeholder: 'Buscar...' },
        { key: 'estado', label: 'Estado', tipo: 'select', opciones: ['pendiente', 'parcial', 'pagado'] },
        { key: 'moneda', label: 'Moneda', tipo: 'select', opciones: ['PEN', 'USD'] },
        { key: 'rango', label: 'Emisión', tipo: 'rango', campo: 'fecha_emision' }
      ],
      agruparPorDefecto: ['proveedor'],
      kpis: (filas) => [
        { label: 'Comprado', valor: filas.reduce((s, f) => s + f.total, 0), formato: 'money' },
        { label: 'Pagado', valor: filas.reduce((s, f) => s + f.pagado, 0), formato: 'money', color: 'var(--color-success)' },
        { label: 'Por pagar', valor: filas.reduce((s, f) => s + f.pendiente, 0), formato: 'money', color: 'var(--color-danger)' },
        { label: 'Documentos', valor: filas.length, formato: 'int' }
      ]
    })
  }

  if (panelId === 'rep-cobros') { (async () => {
    // Cobros de facturas + abonos de letras emitidas (cobro total, parcial, en banco, renovación…)
    const abonos = (await _abonosTodosCache()).filter(a => a.tipo === 'emitida')
    if (!_letrasCache.length) _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    const datos = [
      ..._cobrosList.map(c => {
        const cxc = _cxcList.find(d => d.id === c.cxc_id)
        return {
          origen: 'Factura', documento: cxc ? _descDocCP(cxc) : '—', recibo: c.numero_recibo || '(sin recibo)',
          cliente: _nombreContacto(c.contact_id),
          mes: nombreMes((c.fecha || '').slice(0, 7)),
          medio: c.medio_pago || '(sin medio)',
          banco: _bancosMap[c.banco_id]?.nombre || '(sin banco)',
          moneda: c.moneda || 'PEN',
          fecha: c.fecha || '',
          monto: parseFloat(c.monto || 0),
          retencion: parseFloat(c.monto_retencion || 0),
          interes: 0, gastos: 0,
          total_aplicado: parseFloat(c.monto || 0) + parseFloat(c.monto_retencion || 0)
        }
      }),
      ...abonos.map(a => _filaReporteAbono(a, 'cliente'))
    ]

    crearReporte('rep-cobros', {
      id: 'rep-cobros',
      titulo: 'Cobranza recibida',
      descripcion: 'Todo lo cobrado (facturas y letras), cruzable por mes, cliente, medio de pago, banco o recibo. En letras: efectivo = neto que entró al banco; total aplicado = capital de la letra cancelado.',
      datos,
      dimensiones: [
        { key: 'mes', label: 'Fecha', tipo: 'fecha', campo: 'fecha' }, { key: 'cliente', label: 'Cliente' },
        { key: 'origen', label: 'Origen' }, { key: 'documento', label: 'Documento' }, { key: 'recibo', label: 'N° Recibo' },
        { key: 'medio', label: 'Medio de pago' }, { key: 'banco', label: 'Banco' },
        { key: 'moneda', label: 'Moneda' }
      ],
      medidas: [
        { key: 'monto', label: 'Cobrado en efectivo', agg: 'sum', formato: 'money' },
        { key: 'retencion', label: 'Retención IGV', agg: 'sum', formato: 'money' },
        { key: 'interes', label: 'Intereses', agg: 'sum', formato: 'money' },
        { key: 'gastos', label: 'Gastos bancarios', agg: 'sum', formato: 'money' },
        { key: 'total_aplicado', label: 'Total aplicado', agg: 'sum', formato: 'money' }
      ],
      filtros: [
        { key: 'cliente', label: 'Cliente', tipo: 'texto', campos: ['cliente', 'documento', 'recibo'], placeholder: 'Cliente, documento o recibo...' },
        { key: 'origen', label: 'Origen', tipo: 'select', opciones: ['Factura', 'Letra'] },
        { key: 'medio', label: 'Medio', tipo: 'select', opciones: ['transferencia', 'deposito', 'efectivo', 'cheque', 'detraccion', 'banco_letra', 'yape_plin', 'saldo_favor', 'ajuste_redondeo', 'retencion', 'otro'] },
        { key: 'rango', label: 'Fecha', tipo: 'rango', campo: 'fecha' }
      ],
      agruparPorDefecto: ['mes'],
      kpis: (filas) => [
        { label: 'Total cobrado', valor: filas.reduce((s, f) => s + f.monto, 0), formato: 'money', color: 'var(--color-success)' },
        { label: 'Retenciones', valor: filas.reduce((s, f) => s + f.retencion, 0), formato: 'money', color: 'var(--color-warning)' },
        { label: 'N° de cobros', valor: filas.length, formato: 'int' },
        { label: 'Cobro promedio', valor: filas.length ? filas.reduce((s, f) => s + f.monto, 0) / filas.length : 0, formato: 'money' }
      ]
    })
  })().catch(e => { console.error('rep-cobros:', e); showToast('Error en reporte de cobranza: ' + e.message, 'danger') }) }

  if (panelId === 'rep-pagos') { (async () => {
    const abonosP = (await _abonosTodosCache()).filter(a => a.tipo === 'recibida')
    if (!_letrasCache.length) _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    const datos = [..._pagosList.map(p => ({ origen: 'Factura',
      proveedor: _nombreContacto(p.contact_id),
      mes: nombreMes((p.fecha || '').slice(0, 7)),
      medio: p.medio_pago || '(sin medio)',
      banco: _bancosMap[p.banco_id]?.nombre || '(sin banco)',
      moneda: p.moneda || 'PEN',
      fecha: p.fecha || '',
      monto: parseFloat(p.monto || 0)
    })), ...abonosP.map(a => _filaReporteAbono(a, 'proveedor'))]

    crearReporte('rep-pagos', {
      id: 'rep-pagos',
      titulo: 'Pagos a proveedores',
      descripcion: 'Salidas de caja hacia proveedores, por mes, proveedor, medio o banco.',
      datos,
      dimensiones: [
        { key: 'mes', label: 'Fecha', tipo: 'fecha', campo: 'fecha' }, { key: 'proveedor', label: 'Proveedor' }, { key: 'origen', label: 'Origen' },
        { key: 'medio', label: 'Medio de pago' }, { key: 'banco', label: 'Banco' },
        { key: 'moneda', label: 'Moneda' }
      ],
      medidas: [{ key: 'monto', label: 'Pagado', agg: 'sum', formato: 'money' }],
      filtros: [
        { key: 'proveedor', label: 'Proveedor', tipo: 'texto', campos: ['proveedor'], placeholder: 'Buscar...' },
        { key: 'medio', label: 'Medio', tipo: 'select', opciones: ['transferencia', 'cheque', 'efectivo', 'deposito', 'detraccion', 'banco_letra', 'otro'] },
        { key: 'rango', label: 'Fecha', tipo: 'rango', campo: 'fecha' }
      ],
      agruparPorDefecto: ['mes'],
      kpis: (filas) => [
        { label: 'Total pagado', valor: filas.reduce((s, f) => s + f.monto, 0), formato: 'money', color: 'var(--color-danger)' },
        { label: 'N° de pagos', valor: filas.length, formato: 'int' },
        { label: 'Pago promedio', valor: filas.length ? filas.reduce((s, f) => s + f.monto, 0) / filas.length : 0, formato: 'money' }
      ]
    })
  })().catch(e => { console.error('rep-pagos:', e); showToast('Error en reporte de pagos: ' + e.message, 'danger') }) }


  if (panelId === 'rep-retenciones') {
    const datos = _cobrosList
      .filter(c => (parseFloat(c.monto_retencion) || 0) > 0)
      .map(c => ({
        cliente: _nombreContacto(c.contact_id),
        mes: nombreMes((c.fecha || '').slice(0, 7)),
        fecha: c.fecha || '',
        estado_comprobante: c.numero_comprobante_retencion ? 'Con comprobante' : 'Falta comprobante',
        retencion: parseFloat(c.monto_retencion || 0),
        base: parseFloat(c.monto || 0) + parseFloat(c.monto_retencion || 0)
      }))

    crearReporte('rep-retenciones', {
      id: 'rep-retenciones',
      titulo: 'Retenciones de IGV aplicadas',
      descripcion: 'Base para deducir del IGV por pagar. Revisa el tramo "Falta comprobante": son retenciones que aún no puedes sustentar.',
      datos,
      dimensiones: [
        { key: 'mes', label: 'Fecha', tipo: 'fecha', campo: 'fecha' }, { key: 'cliente', label: 'Cliente' },
        { key: 'estado_comprobante', label: 'Sustento' }
      ],
      medidas: [
        { key: 'retencion', label: 'Retenido', agg: 'sum', formato: 'money' },
        { key: 'base', label: 'Base aplicada', agg: 'sum', formato: 'money' }
      ],
      filtros: [
        { key: 'cliente', label: 'Cliente', tipo: 'texto', campos: ['cliente'], placeholder: 'Buscar...' },
        { key: 'estado_comprobante', label: 'Sustento', tipo: 'select', opciones: ['Con comprobante', 'Falta comprobante'] },
        { key: 'rango', label: 'Fecha', tipo: 'rango', campo: 'fecha' }
      ],
      agruparPorDefecto: ['mes'],
      kpis: (filas) => {
        const sin = filas.filter(f => f.estado_comprobante === 'Falta comprobante')
        return [
          { label: 'Total retenido', valor: filas.reduce((s, f) => s + f.retencion, 0), formato: 'money' },
          { label: 'Sin comprobante', valor: sin.reduce((s, f) => s + f.retencion, 0), formato: 'money', color: 'var(--color-danger)', sub: `${sin.length} cobro(s)` },
          { label: 'N° retenciones', valor: filas.length, formato: 'int' }
        ]
      }
    })
  }

  if (panelId === 'rep-flujo') {
    // Proyección simple: agrupa los saldos abiertos por semana de vencimiento.
    const filas = []
    _cxcList.filter(c => c.estado !== 'cobrado' && c.estado !== 'anulado').forEach(c => {
      const saldo = _saldoCxC(c); if (saldo <= 0.01) return
      filas.push({
        origen: 'Entrada (cobros)', contraparte: _nombreContacto(c.contact_id),
        periodo: _periodoProyeccion(c.fecha_vencimiento),
        fecha: c.fecha_vencimiento || '', moneda: c.moneda || 'PEN',
        entrada: saldo, salida: 0, neto: saldo
      })
    })
    _cxpList.filter(c => c.estado !== 'pagado' && c.estado !== 'anulado').forEach(c => {
      const saldo = _saldoCxP(c); if (saldo <= 0.01) return
      filas.push({
        origen: 'Salida (pagos)', contraparte: _nombreContacto(c.contact_id),
        periodo: _periodoProyeccion(c.fecha_vencimiento),
        fecha: c.fecha_vencimiento || '', moneda: c.moneda || 'PEN',
        entrada: 0, salida: saldo, neto: -saldo
      })
    })

    crearReporte('rep-flujo', {
      id: 'rep-flujo',
      titulo: 'Flujo de caja proyectado (CxC vs CxP)',
      descripcion: 'Qué entra y qué sale según fechas de vencimiento. Los documentos sin fecha de vencimiento caen en "Sin fecha" — conviene completarlos.',
      datos: filas,
      dimensiones: [
        { key: 'periodo', label: 'Período' }, { key: 'origen', label: 'Tipo' },
        { key: 'contraparte', label: 'Cliente / Proveedor' }, { key: 'moneda', label: 'Moneda' }
      ],
      medidas: [
        { key: 'entrada', label: 'Entradas', agg: 'sum', formato: 'money' },
        { key: 'salida', label: 'Salidas', agg: 'sum', formato: 'money' },
        { key: 'neto', label: 'Neto', agg: 'sum', formato: 'money', semaforo: true }
      ],
      filtros: [
        { key: 'origen', label: 'Tipo', tipo: 'select', opciones: ['Entrada (cobros)', 'Salida (pagos)'] },
        { key: 'contraparte', label: 'Buscar', tipo: 'texto', campos: ['contraparte'], placeholder: 'Cliente o proveedor...' },
        { key: 'rango', label: 'Vencimiento', tipo: 'rango', campo: 'fecha' }
      ],
      agruparPorDefecto: ['periodo'],
      orden: { key: '_etiqueta', dir: 'asc' },
      kpis: (f) => {
        const ent = f.reduce((s, x) => s + x.entrada, 0)
        const sal = f.reduce((s, x) => s + x.salida, 0)
        return [
          { label: 'Entradas esperadas', valor: ent, formato: 'money', color: 'var(--color-success)' },
          { label: 'Salidas esperadas', valor: sal, formato: 'money', color: 'var(--color-danger)' },
          { label: 'Flujo neto', valor: ent - sal, formato: 'money', color: (ent - sal) >= 0 ? 'var(--color-success)' : 'var(--color-danger)' }
        ]
      }
    })
  }
}

function _periodoProyeccion(fechaVenc) {
  if (!fechaVenc) return '9 · Sin fecha de vencimiento'
  const dias = diasVencidos(fechaVenc)
  if (dias > 0)   return '0 · Ya vencido'
  const faltan = -dias
  if (faltan <= 7)  return '1 · Esta semana'
  if (faltan <= 15) return '2 · En 8-15 días'
  if (faltan <= 30) return '3 · En 16-30 días'
  if (faltan <= 60) return '4 · En 31-60 días'
  if (faltan <= 90) return '5 · En 61-90 días'
  return '6 · Más de 90 días'
}

function _esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// ============================================================================
// IMPUTACIÓN DE COBROS A CUOTAS
// ============================================================================
// Un cobro ya no solo baja el total de la CxC: también se imputa a sus cuotas,
// de la más antigua a la más reciente. Es la práctica estándar de cobranza —
// si el cliente paga sin decir a qué cuota, se salda primero lo más vencido.
//
// Sin esto, un 30/70 con la primera cuota pagada seguiría mostrando ambas
// cuotas como pendientes y la antigüedad seguiría mintiendo.

let _cuotasCache = []

async function _cargarCuotas(forzar = false) {
  if (_cuotasCache.length && !forzar) return _cuotasCache
  _cuotasCache = await cacheado('cuotas_cobrar', getCuotasCobrar)
  return _cuotasCache
}

/**
 * Refresca en caché SOLO las cuotas de un documento (1 consulta chica) en vez
 * de descargar toda la tabla de cuotas en cada cobro/pago/letra.
 */
async function _refrescarCuotasDoc(esCobrar, docId) {
  if (!docId) return
  const tabla = esCobrar ? 'cuotas_cobrar' : 'cuotas_pagar'
  const campo = esCobrar ? 'cxc_id' : 'cxp_id'
  const { data, error } = await supabase.from(tabla).select('*').eq(campo, docId)
  if (error) { console.warn('_refrescarCuotasDoc:', error.message); return }
  const cache = esCobrar ? _cuotasCache : _cuotasPagarCache
  const resto = cache.filter(q => Number(q[campo]) !== Number(docId))
  const nuevo = resto.concat(data || [])
  if (esCobrar) _cuotasCache = nuevo; else _cuotasPagarCache = nuevo
  invalidarVarios([tabla])   // la próxima carga general trae la tabla actualizada
}

/** Cuotas de una CxC, ordenadas por vencimiento. */
function _cuotasDe(cxcId) {
  return _cuotasCache
    .filter(q => q.cxc_id === cxcId)
    .sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)) || a.numero_cuota - b.numero_cuota)
}

// Espejo de _cuotasCache/_cuotasDe pero del lado CxP — lo necesita el tab de
// Letras para armar el selector de "letras recibidas" (a proveedores).
let _cuotasPagarCache = []

async function _cargarCuotasPagar(forzar = false) {
  if (_cuotasPagarCache.length && !forzar) return _cuotasPagarCache
  _cuotasPagarCache = await cacheado('cuotas_pagar', getCuotasPagar)
  return _cuotasPagarCache
}

function _cuotasPagarDe(cxpId) {
  return _cuotasPagarCache
    .filter(q => q.cxp_id === cxpId)
    .sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)) || a.numero_cuota - b.numero_cuota)
}

/**
 * Aplica un cobro (efectivo + retención) sobre las cuotas de una CxC.
 * Devuelve el detalle de lo imputado, para poder mostrarlo al usuario.
 */
async function _imputarACuotas(cxcId, montoEfectivo, montoRetencion) {
  const cuotas = _cuotasDe(cxcId)
  if (cuotas.length === 0) return { aplicaciones: [], sobrante: montoEfectivo + montoRetencion }

  const total = parseFloat(montoEfectivo || 0) + parseFloat(montoRetencion || 0)
  const { aplicaciones, sobrante } = repartirEntreCuotas(cuotas, total)

  // La retención se imputa primero (es lo que legalmente ya está aplicado),
  // y el resto se cubre con el efectivo.
  let retenPorAplicar = parseFloat(montoRetencion || 0)

  for (const { cuota, aplicado } of aplicaciones) {
    const aRetencion = Math.min(retenPorAplicar, aplicado)
    const aEfectivo  = parseFloat((aplicado - aRetencion).toFixed(2))
    retenPorAplicar  = parseFloat((retenPorAplicar - aRetencion).toFixed(2))

    const nuevaCuota = {
      ...cuota,
      monto_cobrado:  parseFloat(((parseFloat(cuota.monto_cobrado) || 0) + aEfectivo).toFixed(2)),
      monto_retenido: parseFloat(((parseFloat(cuota.monto_retenido) || 0) + aRetencion).toFixed(2))
    }

    try {
      await updateCuotaCobrar(cuota.id, {
        monto_cobrado: nuevaCuota.monto_cobrado,
        monto_retenido: nuevaCuota.monto_retenido,
        estado: estadoCuota(nuevaCuota, true)
      })
    } catch (e) {
      console.warn(`Cuota ${cuota.numero_cuota} no actualizada:`, e.message)
    }
  }

  return { aplicaciones, sobrante }
}

/** Texto legible de a qué cuotas se imputó el cobro (para el toast). */
function _describirImputacion(aplicaciones) {
  if (!aplicaciones?.length) return ''
  if (aplicaciones.length === 1) return ` (cuota ${aplicaciones[0].cuota.numero_cuota})`
  return ` (cuotas ${aplicaciones.map(a => a.cuota.numero_cuota).join(', ')})`
}

/** Cuotas de una CxC formateadas para mostrar bajo la fila del listado. */
function _htmlCuotas(cxcId) {
  const cuotas = _cuotasDe(cxcId)
  if (cuotas.length <= 1) return ''   // una sola cuota no aporta información
  const hoy = hoyLima()
  return `<div style="margin-top:4px;">` + cuotas.map(q => {
    const saldo = saldoCuota(q)
    const vencida = saldo > 0.01 && q.fecha_vencimiento < hoy
    const color = saldo <= 0.01 ? 'var(--color-success)' : (vencida ? 'var(--color-danger)' : 'var(--text-secondary)')
    return `<span class="badge badge-cuota" style="color:${color};" title="${q.hito ? _esc(q.hito) + ' — ' : ''}vence ${fechaDMY(q.fecha_vencimiento)}">
      ${q.numero_cuota}/${cuotas.length}: ${formatNumber(saldo)} ${saldo <= 0.01 ? '✓' : ''}
    </span>`
  }).join(' ') + `</div>`
}

// ============================================================================
// ANTIGÜEDAD DE SALDOS — POR CUOTA
// ============================================================================
// Lee la vista `v_antiguedad_cxc` en vez de recalcular sobre la cabecera. Es
// el cambio que hace que el reporte por fin diga la verdad: una factura 30/70
// con la primera cuota vencida y la segunda por vencer aparece PARTIDA en dos
// tramos, no como un bloque en uno solo.
//
// El cálculo pesado (tramo, días de mora) lo hace Postgres, que además tiene
// los índices por fecha de vencimiento — con miles de cuotas eso importa.

async function construirAntiguedadCxC() {
  const cont = document.getElementById('rep-antiguedad-cxc')
  if (cont) cont.innerHTML = '<div class="card"><p class="reporte-vacio">Calculando antigüedad…</p></div>'

  try {
    const filas = await cacheado('antiguedad_cxc', getAntiguedadCxC)

    if (!filas?.length) {
      if (cont) {
        cont.innerHTML = `<div class="card"><p class="reporte-vacio">
          Sin datos de antigüedad.<br>
          <small>Si acabas de correr el script 36, recarga la página. Si el error persiste, la vista <code>v_antiguedad_cxc</code> puede no existir todavía.</small>
        </p></div>`
      }
      return
    }

    const datos = filas.map(f => ({
      cliente: f.cliente || `ID ${f.contact_id}`,
      tramo: f.tramo,
      comprobante: `${f.tipo_comprobante || ''} ${f.serie || ''}-${numComp(f.numero_comprobante)}`.trim(),
      cuota: f.numero_cuota,
      // Etiqueta legible del hito: "2/2 · Llegada del contenedor"
      cuota_etiqueta: f.hito ? `Cuota ${f.numero_cuota} · ${f.hito}` : `Cuota ${f.numero_cuota}`,
      estado: f.estado,
      moneda: f.moneda || 'PEN',
      fecha_emision: f.fecha_emision || '',
      fecha_vencimiento: f.fecha_vencimiento || '',
      mes_venc: nombreMes(String(f.fecha_vencimiento || '').slice(0, 7)),
      dias_vencido: parseInt(f.dias_vencido) || 0,
      monto: parseFloat(f.monto_cuota) || 0,
      cobrado: parseFloat(f.monto_cobrado) || 0,
      retenido: parseFloat(f.monto_retenido) || 0,
      canjeado: parseFloat(f.monto_canjeado) || 0,
      saldo: parseFloat(f.saldo) || 0,
      vencido: (parseFloat(f.saldo) || 0) > 0.01 && (parseInt(f.dias_vencido) || 0) > 0 ? (parseFloat(f.saldo) || 0) : 0
    }))

    crearReporte('rep-antiguedad-cxc', {
      id: 'rep-antiguedad-cxc',
      titulo: 'Antigüedad de saldos — Cuentas por Cobrar (por cuota)',
      descripcion: 'Cada fila es una CUOTA, no un documento: una factura 30/70 aparece en dos tramos distintos según el vencimiento de cada parte. Es la vista real de la cartera.',
      datos,
      dimensiones: [
        { key: 'tramo', label: 'Tramo de mora' },
        { key: 'cliente', label: 'Cliente' },
        { key: 'moneda', label: 'Moneda' },
        { key: 'mes_venc', label: 'Fecha vencimiento', tipo: 'fecha', campo: 'fecha_vencimiento' },
        { key: 'cuota_etiqueta', label: 'Cuota / hito' },
        { key: 'estado', label: 'Estado' }
      ],
      medidas: [
        { key: 'monto', label: 'Importe cuota', agg: 'sum', formato: 'money' },
        { key: 'cobrado', label: 'Cobrado', agg: 'sum', formato: 'money' },
        { key: 'retenido', label: 'Retenido', agg: 'sum', formato: 'money' },
        { key: 'canjeado', label: 'Canjeado (letras)', agg: 'sum', formato: 'money' },
        { key: 'saldo', label: 'Saldo', agg: 'sum', formato: 'money' },
        { key: 'vencido', label: 'Vencido', agg: 'sum', formato: 'money' },
        { key: 'dias_vencido', label: 'Días mora (prom.)', agg: 'avg', formato: 'int' }
      ],
      filtros: [
        { key: 'buscar', label: 'Cliente o comprobante', tipo: 'texto', campos: ['cliente', 'comprobante'], placeholder: 'Buscar...' },
        { key: 'tramo', label: 'Tramo', tipo: 'select', opciones: ['0 · Por vencer', '1 · 1-30 días', '2 · 31-60 días', '3 · 61-90 días', '4 · Más de 90 días', '5 · Sin saldo'] },
        { key: 'moneda', label: 'Moneda', tipo: 'select', opciones: ['PEN', 'USD'] },
        { key: 'rango', label: 'Vencimiento', tipo: 'rango', campo: 'fecha_vencimiento' }
      ],
      agruparPorDefecto: ['tramo'],
      medidasPorDefecto: ['monto', 'cobrado', 'saldo', 'vencido'],
      orden: { key: '_etiqueta', dir: 'asc' },
      kpis: (f) => {
        const saldo = f.reduce((s, x) => s + x.saldo, 0)
        const venc  = f.reduce((s, x) => s + x.vencido, 0)
        const conSaldo = f.filter(x => x.saldo > 0.01)
        // Mora promedio ponderada por importe: un atraso de 200 días sobre
        // S/ 50 no debe pesar lo mismo que uno de 5 días sobre S/ 100,000.
        const moraPonderada = saldo > 0
          ? conSaldo.reduce((s, x) => s + (x.dias_vencido > 0 ? x.dias_vencido * x.saldo : 0), 0) / saldo
          : 0
        return [
          { label: 'Saldo total', valor: saldo, formato: 'money', color: 'var(--color-warning)' },
          { label: 'Vencido', valor: venc, formato: 'money', color: 'var(--color-danger)', sub: saldo ? `${(venc / saldo * 100).toFixed(1)}% de la cartera` : '' },
          { label: 'Mora promedio', valor: moraPonderada, formato: 'int', sub: 'días, ponderada por importe' },
          { label: 'Cuotas con saldo', valor: conSaldo.length, formato: 'int', sub: `${new Set(conSaldo.map(x => x.cliente)).size} cliente(s)` }
        ]
      }
    })
  } catch (e) {
    console.error('construirAntiguedadCxC:', e)
    _reportesListos['rep-antiguedad-cxc'] = false
    if (cont) {
      cont.innerHTML = `<div class="card"><p class="reporte-vacio">
        No se pudo construir la antigüedad: ${_esc(e.message)}<br>
        <small>Verifica que el script <code>36_terminos_pago_y_cuotas.sql</code> se haya ejecutado.</small>
      </p></div>`
    }
  }
}

// ============================================================================
// TÉRMINOS DE PAGO — catálogo editable
// ============================================================================
// Un término define porcentajes y días, no fechas: por eso "Crédito 30/45/60"
// sirve para cualquier factura de cualquier mes. Las condiciones negociadas
// una sola vez NO van aquí: para eso está la opción "Personalizado" en el
// cronograma del documento.

let _tpCuotas = []   // cuotas del término en edición

async function renderTerminosPago() {
  const cont = document.getElementById('tabla-terminos')
  if (!cont) return
  try {
    const terminos = await getTerminosConCuotas(true)
    if (!terminos.length) {
      cont.innerHTML = '<p class="reporte-vacio">No hay términos definidos. Corre el script 36 o crea uno nuevo.</p>'
      return
    }

    cont.innerHTML = `
      <table>
        <thead>
          <tr><th>Nombre</th><th>Tipo</th><th>Aplica a</th><th>Cronograma</th><th style="text-align:center;">Cuotas</th><th></th></tr>
        </thead>
        <tbody>
          ${terminos.map(t => {
            const suma = t.cuotas.reduce((s, c) => s + (parseFloat(c.porcentaje) || 0), 0)
            const cuadra = Math.abs(suma - 100) < 0.02
            return `<tr>
              <td><strong>${_esc(t.nombre)}</strong>${t.descripcion ? `<div style="font-size:0.78rem; color:var(--text-secondary);">${_esc(t.descripcion)}</div>` : ''}</td>
              <td><span class="badge ${t.tipo === 'contado' ? 'badge-success' : t.tipo === 'hito' ? 'badge-warning' : 'badge-info'}">${t.tipo}</span></td>
              <td>${t.aplica_a === 'ambos' ? 'Ventas y compras' : t.aplica_a === 'venta' ? 'Solo ventas' : 'Solo compras'}</td>
              <td>${t.cuotas.map(c =>
                `<span class="badge badge-cuota" title="${c.hito ? _esc(c.hito) : `a ${c.dias} días`}">${parseFloat(c.porcentaje)}% · ${c.dias}d</span>`
              ).join(' ') || '<span style="color:var(--color-danger);">sin cuotas</span>'}
              ${!cuadra ? `<div style="font-size:0.75rem; color:var(--color-danger);">⚠ suma ${suma}% en vez de 100%</div>` : ''}</td>
              <td style="text-align:center;">${t.cuotas.length}</td>
              <td style="white-space:nowrap;">
                <button class="btn btn-small btn-secondary" title="Ver detalle" onclick="window.verDetalleTerminoPago(${t.id})">👁</button>
                <button class="btn btn-small btn-secondary" title="Editar" onclick="window.abrirModalTerminoPago(${t.id})">✏️</button>
                <button class="btn btn-small btn-danger" title="Eliminar" onclick="window.eliminarTerminoPago(${t.id})">✕</button>
              </td>
            </tr>`
          }).join('')}
        </tbody>
      </table>`
    hacerTablaOrdenable(cont.querySelector('table'))
  } catch (e) {
    cont.innerHTML = `<p class="reporte-vacio">No se pudieron cargar los términos: ${_esc(e.message)}<br><small>¿Corriste el script 36?</small></p>`
  }
}

window.abrirModalTerminoPago = async function (id) {
  const terminos = await getTerminosConCuotas()
  const t = id ? terminos.find(x => x.id === id) : null

  document.getElementById('tp-titulo').textContent = t ? `Editar: ${t.nombre}` : 'Nuevo Término de Pago'
  document.getElementById('tpId').value = t?.id || ''
  document.getElementById('tpNombre').value = t?.nombre || ''
  document.getElementById('tpTipo').value = t?.tipo || 'credito'
  document.getElementById('tpAplicaA').value = t?.aplica_a || 'ambos'
  document.getElementById('tpDescripcion').value = t?.descripcion || ''

  _tpCuotas = t?.cuotas?.length
    ? t.cuotas.map(c => ({ porcentaje: parseFloat(c.porcentaje), dias: parseInt(c.dias) || 0, hito: c.hito || '' }))
    : [{ porcentaje: 100, dias: 30, hito: '' }]

  _pintarCuotasTermino()
  window.openModal('modal-termino-pago')
}

function _pintarCuotasTermino() {
  const body = document.getElementById('tp-cuotas-body')
  if (!body) return
  body.innerHTML = _tpCuotas.map((c, i) => `
    <tr>
      <td style="text-align:center;">${i + 1}</td>
      <td><input type="number" step="0.01" min="0.01" max="100" value="${c.porcentaje}" data-tp="pct" data-i="${i}"></td>
      <td><input type="number" step="1" min="0" value="${c.dias}" data-tp="dias" data-i="${i}"></td>
      <td><input type="text" value="${_esc(c.hito || '')}" placeholder="Ej: Llegada a puerto Callao" data-tp="hito" data-i="${i}"></td>
      <td>${_tpCuotas.length > 1 ? `<button type="button" class="btn btn-small btn-danger" data-tp="quitar" data-i="${i}">✕</button>` : ''}</td>
    </tr>`).join('')

  const suma = _tpCuotas.reduce((s, c) => s + (parseFloat(c.porcentaje) || 0), 0)
  const cuadra = Math.abs(suma - 100) < 0.02
  document.getElementById('tp-suma-pct').textContent = suma.toFixed(2)
  const aviso = document.getElementById('tp-aviso-pct')
  if (aviso) {
    aviso.textContent = cuadra ? '✓ Los porcentajes suman 100%' : `Debe sumar 100% (faltan ${(100 - suma).toFixed(2)}%)`
    aviso.style.color = cuadra ? 'var(--color-success)' : 'var(--color-danger)'
  }

  body.querySelectorAll('[data-tp]').forEach(el => {
    const i = parseInt(el.getAttribute('data-i'))
    const campo = el.getAttribute('data-tp')
    if (campo === 'quitar') {
      el.addEventListener('click', () => { _tpCuotas.splice(i, 1); _pintarCuotasTermino() })
    } else {
      el.addEventListener('change', () => {
        if (campo === 'pct') _tpCuotas[i].porcentaje = parseFloat(el.value) || 0
        else if (campo === 'dias') _tpCuotas[i].dias = parseInt(el.value) || 0
        else _tpCuotas[i].hito = el.value.trim()
        _pintarCuotasTermino()
      })
    }
  })
}

window.agregarCuotaTermino = function () {
  const ultima = _tpCuotas[_tpCuotas.length - 1]
  _tpCuotas.push({ porcentaje: 0, dias: (ultima?.dias || 0) + 30, hito: '' })
  _pintarCuotasTermino()
}

window.guardarTerminoPago = async function () {
  try {
    const id = parseInt(document.getElementById('tpId')?.value || 0) || null
    const nombre = document.getElementById('tpNombre')?.value?.trim()
    const tipo = document.getElementById('tpTipo')?.value
    const aplicaA = document.getElementById('tpAplicaA')?.value
    const descripcion = document.getElementById('tpDescripcion')?.value?.trim() || null

    if (!nombre) { showToast('El nombre es obligatorio', 'warning'); return }
    if (_tpCuotas.length === 0) { showToast('Agrega al menos una cuota', 'warning'); return }

    const suma = _tpCuotas.reduce((s, c) => s + (parseFloat(c.porcentaje) || 0), 0)
    if (Math.abs(suma - 100) > 0.02) {
      showToast(`Los porcentajes deben sumar 100% (suman ${suma.toFixed(2)}%)`, 'warning')
      return
    }
    if (_tpCuotas.some(c => (parseFloat(c.porcentaje) || 0) <= 0)) {
      showToast('Ninguna cuota puede ser 0%', 'warning'); return
    }

    let terminoId = id
    if (id) {
      await updateTerminoPago(id, { nombre, tipo, aplica_a: aplicaA, descripcion })
      // Las cuotas se reemplazan enteras: es más simple y seguro que
      // reconciliar altas, bajas y cambios de orden una por una.
      const previas = await getTerminosPagoCuotas(id)
      for (const c of (previas || [])) await deleteTerminoPagoCuota(c.id)
    } else {
      const nuevo = await addTerminoPago({ nombre, tipo, aplica_a: aplicaA, descripcion, activo: true, orden: 99 })
      if (!nuevo?.id) throw new Error('no se pudo crear el término (¿nombre duplicado?)')
      terminoId = nuevo.id
    }

    for (let i = 0; i < _tpCuotas.length; i++) {
      const c = _tpCuotas[i]
      await addTerminoPagoCuota({
        termino_id: terminoId, orden: i + 1,
        porcentaje: parseFloat(c.porcentaje), dias: parseInt(c.dias) || 0,
        hito: c.hito || null
      })
    }

    invalidarCacheTerminos()
    showToast(`Término "${nombre}" guardado ✅`, 'success')
    window.closeModal('modal-termino-pago')
    await renderTerminosPago()
  } catch (e) {
    console.error('guardarTerminoPago:', e)
    showToast('Error: ' + e.message, 'danger')
  }
}

window.eliminarTerminoPago = async function (id) {
  const terminos = await getTerminosConCuotas()
  const t = terminos.find(x => x.id === id)
  if (!t) return
  // No se borra físicamente si ya se usó: los documentos que lo referencian
  // perderían el dato de qué se pactó. Se desactiva y deja de aparecer en los
  // selectores, pero el histórico sigue leyéndose.
  if (!confirm(`¿Desactivar el término "${t.nombre}"?\n\nDejará de aparecer al crear ventas y compras, pero los documentos que ya lo usan lo conservan.`)) return
  try {
    await updateTerminoPago(id, { activo: false })
    invalidarCacheTerminos()
    showToast('Término desactivado', 'success')
    await renderTerminosPago()
  } catch (e) {
    showToast('Error: ' + e.message, 'danger')
  }
}

void deleteTerminoPago

// ============================================================================
// LETRAS DE CAMBIO — Etapa B
// ============================================================================
// Una letra canjea el saldo de UNA cuota (nunca varias, nunca de facturas
// distintas) por un documento de crédito físico. Emitida = de un cliente
// (nace de una cuota de cuotas_cobrar). Recibida = a un proveedor (nace de
// una cuota de cuotas_pagar). El canje consume saldo igual que un cobro:
// sube `monto_canjeado` en la cuota y su estado se recalcula con el mismo
// estadoCuota() que usan los cobros — así "canjeado" es un estado más,
// coherente con "cobrado"/"pagado"/"parcial".
//
// Flujo de estados (PCGE): cartera (en poder de la empresa) → banco
// (en descuento o custodia bancaria) → cobrada, o protestada si no paga.
// "cobranza" es un estado intermedio (banco la tiene en gestión de cobro,
// sin descontarla) — mismas acciones que "banco" desde la UI.

// ── Buscador estilo Odoo de Letras de Cambio (2026-12-24) ──────────────────
// Antes la búsqueda ocultaba filas en el DOM (tr[data-bsq] + display:none) y
// tipo/estado se filtraban al cargar: dos mecanismos distintos para lo mismo.
// Ahora todo pasa por el buscador y la tabla se re-renderiza.
const FILTROS_LETRAS = [
  { key: 't_emitida',  label: 'Emitidas (CxC)',  grupo: 'tipo' },
  { key: 't_recibida', label: 'Recibidas (CxP)', grupo: 'tipo' },
  { key: 'abiertas',   label: 'Con saldo (abiertas)', grupo: 'estado', sep: true },
  { key: 'e_cartera',  label: 'Cartera',      grupo: 'estado' },
  { key: 'e_banco',    label: 'En banco',     grupo: 'estado' },
  { key: 'e_cobranza', label: 'En cobranza',  grupo: 'estado' },
  { key: 'e_parcial',  label: 'Parcial (con abonos)', grupo: 'estado' },
  { key: 'e_cobrada',  label: 'Cobrada',      grupo: 'estado' },
  { key: 'e_protestada',   label: 'Protestada',   grupo: 'estado' },
  { key: 'e_refinanciada', label: 'Refinanciada', grupo: 'estado' },
  { key: 'e_refacturada',  label: 'Refacturada',  grupo: 'estado' },
  { key: 'e_anulada',      label: 'Anulada',      grupo: 'estado' },
  { key: 'vencidas',  label: 'Vencidas',       grupo: 'venc', sep: true },
  { key: 'por_vencer', label: 'Por vencer',    grupo: 'venc' },
  { key: 'PEN', label: 'Soles (PEN)',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'de_refin', label: 'Nacidas de refinanciación', grupo: 'otros', sep: true },
  { key: 'sin_banco', label: 'Sin banco asignado',       grupo: 'otros' }
]

const GRUPOS_LETRAS = [
  { key: 'contacto', label: 'Cliente / Proveedor', valor: l => _nombreContacto(l.contact_id) || '(sin contacto)' },
  { key: 'estado',   label: 'Estado',  valor: l => l.estado || '-' },
  { key: 'tipo',     label: 'Tipo',    valor: l => l.tipo === 'emitida' ? 'Por Cobrar' : 'Por Pagar' },
  { key: 'banco',    label: 'Banco',   valor: l => l.banco_id ? (_bancosMap[l.banco_id]?.nombre || `Banco #${l.banco_id}`) : '(sin banco)' },
  { key: 'moneda',   label: 'Moneda',  valor: l => l.moneda || 'PEN' },
  { key: 'empresa',  label: 'Empresa', valor: l => nombreEmpresa(l.empresa_id) || '-' },
  { key: 'mes_ven',  label: 'Mes de vencimiento', valor: l => String(l.fecha_vencimiento || '').slice(0, 7) || '-' },
  { key: 'mes_em',   label: 'Mes de emisión',     valor: l => String(l.fecha_emision || '').slice(0, 7) || '-' }
]

// Campos para filtro/grupo personalizado: también los que no son columnas.
const CAMPOS_LETRAS = [
  ...GRUPOS_LETRAS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'numero',     label: 'N° de letra',   valor: l => l.numero_letra || '' },
  { key: 'comprobante', label: 'Comprobante de origen', valor: l => _letComprobante(l) },
  { key: 'fecha_em',   label: 'Fecha de emisión',     valor: l => l.fecha_emision || '' },
  { key: 'fecha_ven',  label: 'Fecha de vencimiento', valor: l => l.fecha_vencimiento || '' },
  { key: 'monto',      label: 'Monto',          valor: l => String(l.monto ?? '') },
  { key: 'pagado',     label: 'Monto pagado',   valor: l => String(l.monto_pagado ?? '') },
  { key: 'saldo',      label: 'Saldo',          valor: l => String(_saldoLetra(l)) },
  { key: 'operacion',  label: 'N° de operación / único', valor: l => l.numero_operacion || '' },
  { key: 'observaciones', label: 'Observaciones', valor: l => l.observaciones || '' },
  { key: 'refin',      label: 'Refinanciación', valor: l => l.refinanciacion_id ? `#${l.refinanciacion_id}` : '' }
]

/** Comprobante del que nació la letra (CxC o CxP). */
function _letComprobante(l) {
  const cab = l.tipo === 'emitida' ? _cxcList.find(c => c.id === l.cxc_id) : _cxpList.find(c => c.id === l.cxp_id)
  return cab ? `${cab.tipo_comprobante || ''} ${cab.serie || ''}-${numComp(cab.numero_comprobante)}` : ''
}

function _testFiltroLetra(l, key) {
  if (key.startsWith('t_')) return l.tipo === key.slice(2)
  if (key.startsWith('e_')) return l.estado === key.slice(2)
  const hoy = hoyLima()
  switch (key) {
    case 'abiertas':   return _letraAbierta(l)
    case 'vencidas':   return !!(l.fecha_vencimiento && l.fecha_vencimiento < hoy && _saldoLetra(l) > 0.009)
    case 'por_vencer': return !!(l.fecha_vencimiento && l.fecha_vencimiento >= hoy && _saldoLetra(l) > 0.009)
    case 'PEN': case 'USD': return (l.moneda || 'PEN') === key
    case 'de_refin':  return !!l.refinanciacion_id
    case 'sin_banco': return !l.banco_id
    default: return true
  }
}

function _textoBusquedaLetra(l) {
  return `${l.numero_letra || ''} ${_nombreContacto(l.contact_id)}${textoAsociado(l.contact_id)} ${_letComprobante(l)} ${l.banco_id ? (_bancosMap[l.banco_id]?.nombre || '') : ''} ${l.estado || ''} ${l.moneda || ''} ${l.monto ?? ''} ${l.numero_operacion || ''} ${l.observaciones || ''}`.toLowerCase()
}

function _montarBuscadorLetras() {
  montarBuscadorOdoo('letrasBuscadorHost', {
    id: 'letras',
    placeholder: 'N° letra, cliente, comprobante, banco, estado, monto…',
    filtros: FILTROS_LETRAS,
    grupos: GRUPOS_LETRAS,
    campos: CAMPOS_LETRAS,
    valoresDe: (key) => {
      const def = CAMPOS_LETRAS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const l of (_letrasCache || [])) { const v = def.valor(l); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarLetras()
  })
}

window.cargarLetras = async function () {
  try {
    // precargarRefacturables: el ⋮ necesita saber, sin await, qué letras
    // nacieron de una NV01 (2026-12-12).
    await Promise.all([_cargarCuotas(), _cargarCuotasPagar(), precargarRefacturables()])
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)

    _montarBuscadorLetras()
    const estL = estadoBuscador('letras')
    const qL = String(estL.texto || '').toLowerCase().trim()
    const soloEmit = estL.filtros.includes('t_emitida'), soloRecib = estL.filtros.includes('t_recibida')
    const tit = document.getElementById('letras-titulo')
    if (tit) tit.textContent = soloEmit ? 'Letras por Cobrar' : soloRecib ? 'Letras por Pagar' : 'Letras de Cambio'

    let lista = aplicarFiltros('letras', [..._letrasCache], (l, k) => _testFiltroLetra(l, k))
    if (qL) {
      // Varias palabras = deben aparecer todas (ej: cotton usd cartera).
      const pal = qL.split(/\s+/).filter(Boolean)
      lista = lista.filter(l => { const t = _textoBusquedaLetra(l); return pal.every(x => t.includes(x)) })
    }
    lista.sort((a, b) => String(a.fecha_vencimiento || '').localeCompare(String(b.fecha_vencimiento || '')))
    _letrasVista = lista   // lo que el resumen debe contar (no el DOM: al agrupar, las hijas pueden estar colapsadas)

    const tbody = document.getElementById('tbody-letras')
    if (!tbody) return

    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="15" style="text-align:center;">Sin letras registradas</td></tr>'
      _letPintarBotonUnificar()
      return
    }

    const badgeEstado = {
      cartera: 'badge-secondary', banco: 'badge-info', cobranza: 'badge-warning',
      parcial: 'badge-warning', cobrada: 'badge-success', protestada: 'badge-danger',
      refinanciada: 'badge-info', refacturada: 'badge-info', anulada: 'badge-secondary'
    }
    // Quita de la selección las que ya no están abiertas
    for (const id of [..._letSel]) { const x = _letrasCache.find(z => z.id === id); if (!x || !_letraAbierta(x)) _letSel.delete(id) }

    tbody.innerHTML = estL.grupos.length
      ? _letrasHtmlAgrupado(lista, estL.grupos, badgeEstado)
      : lista.map(l => _letraFilaHTML(l, badgeEstado)).join('')
    _letPintarResumen()
    _letPintarSelTodas()
    _letPintarBotonUnificar()
  } catch (e) {
    console.error('cargarLetras:', e)
    showToast('Error al cargar letras: ' + e.message, 'danger')
  }
}

/** Una fila <tr> de letra. Separada para reusarla al agrupar (2026-12-24). */
function _letraFilaHTML(l, badgeEstado) {
  return (l => {
      const _fila = (() => {
      const cuota = l.tipo === 'emitida'
        ? _cuotasCache.find(q => q.id === l.cuota_cobrar_id)
        : _cuotasPagarCache.find(q => q.id === l.cuota_pagar_id)
      const cabecera = l.tipo === 'emitida'
        ? _cxcList.find(c => c.id === l.cxc_id)
        : _cxpList.find(c => c.id === l.cxp_id)
      const comprobante = cabecera
        ? `${cabecera.tipo_comprobante || ''} ${cabecera.serie || ''}-${numComp(cabecera.numero_comprobante)}`
        : '—'
      const banco = l.banco_id ? (_bancosMap[l.banco_id]?.nombre || `Banco #${l.banco_id}`) : '—'

      const saldo = _saldoLetra(l)
      const puedeSel = _letraAbierta(l) && saldo > 0.005
      return `<tr>
        <td style="text-align:center;">${puedeSel ? `<input type="checkbox" class="let-chk" data-id="${l.id}" style="width:auto; margin:0;" ${_letSel.has(l.id) ? 'checked' : ''} title="Marcar para unificar" onchange="window._letToggleSel(${l.id}, this.checked, this)">` : ''}</td>
        <td>${badgeEmpresa(l.empresa_id)}</td>
        <td>${_esc(l.numero_letra)}${l.refinanciacion_id ? ' <span title="Nace de una refinanciación">🔗</span>' : ''}</td>
        <td>${l.tipo === 'emitida' ? 'Por Cobrar' : 'Por Pagar'}</td>
        <td>${_esc(_nombreContacto(l.contact_id))}</td>
        <td>${_esc(comprobante)}${cuota ? ` <small style="color:var(--text-secondary);">(cuota ${cuota.numero_cuota})</small>` : ''}</td>
        <td>${fechaDMY(l.fecha_emision, '-')}</td>
        <td>${fechaDMY(l.fecha_vencimiento, '-')}</td>
        <td><span class="badge ${_monedaLetra(l) === 'USD' ? 'badge-info' : 'badge-secondary'}">${_monedaLetra(l)}</span></td>
        <td style="text-align:right;">${formatNumber(parseFloat(l.monto || 0))}</td>
        <td style="text-align:right;">${_n(l.monto_pagado) ? formatNumber(l.monto_pagado) : '—'}</td>
        <td style="text-align:right; font-weight:600;${saldo > 0 ? '' : ' color:var(--text-secondary);'}">${formatNumber(saldo)}</td>
        <td>${banco}</td>
        <td><span class="badge ${badgeEstado[l.estado] || 'badge-secondary'}">${l.estado}</span></td>
        <td style="white-space:nowrap;">${_accionesLetra(l)}</td>
      </tr>`
      })()
      // Texto buscable: todas las columnas visibles (sin HTML) + montos sin separador de miles
      const txt = (_fila.replace(/<[^>]+>/g, ' ') + ' ' + [l.monto, l.monto_pagado, _saldoLetra(l)].join(' ')).toLowerCase().replace(/\s+/g, ' ')
      return _fila.replace('<tr>', `<tr data-bsq="${_esc(txt)}" data-id="${l.id}">`)
  })(l)
}

// ── Agrupación de letras con subtotal de saldo por moneda (2026-12-24) ─────
const _letrasGruposAbiertos = new Set()
let _letrasVista = []   // letras que pasaron el buscador en el último render

function _letrasHtmlAgrupado(lista, claves, badgeEstado) {
  const defs = claves.map(k => GRUPOS_LETRAS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (filas, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return filas.map(l => _letraFilaHTML(l, badgeEstado)).join('')
    const mapa = new Map()
    for (const l of filas) {
      const k = String(def.valor(l) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(l)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _letrasGruposAbiertos.has(clave)
      const porMon = {}
      for (const l of hijas) { const m = l.moneda || 'PEN'; porMon[m] = (porMon[m] || 0) + _saldoLetra(l) }
      const txtSaldo = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="letg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._letrasToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="11" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length})</span>
        </td>
        <td style="text-align:right; white-space:nowrap;">${txtSaldo}</td>
        <td></td><td></td><td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(lista, 0, '')
}

window._letrasToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _letrasGruposAbiertos.has(clave) ? _letrasGruposAbiertos.delete(clave) : _letrasGruposAbiertos.add(clave)
  window.cargarLetras()
}

/** Buscador general de la tabla de letras (AND de palabras, todas las columnas). */
/**
 * Compatibilidad: el filtrado ya no oculta filas en el DOM, lo hace el
 * buscador al re-renderizar (2026-12-24). Se conserva el nombre porque lo
 * llaman otros puntos del módulo.
 */
window.filtrarLetras = function () { window.cargarLetras() }

/** Resumen a la derecha de los filtros: N letras visibles y saldo por moneda. */
function _letPintarResumen() {
  const box = document.getElementById('let-resumen'); if (!box) return
  const porMon = {}
  for (const l of (_letrasVista || [])) {
    const s = _saldoLetra(l); if (s > 0.005) _sumaMon(porMon, _monedaLetra(l), s)
  }
  const n = (_letrasVista || []).length
  box.innerHTML = `<b>${n}</b> letra(s)${Object.keys(porMon).length ? `<br>Saldo: ${Object.entries(porMon).map(([m, v]) => _fm(v, m)).join(' · ')}` : ''}`
}

/** ☑ de la cabecera (simple): marca/desmarca TODO lo que se ve en la tabla (respeta el filtro). */
window._letSelTodas = function (on) {
  document.querySelectorAll('#tbody-letras .let-chk').forEach(c => {
    if (c.closest('tr')?.style.display === 'none') return
    c.checked = on
    if (on) _letSel.add(Number(c.dataset.id)); else _letSel.delete(Number(c.dataset.id))
  })
  _letPintarBotonUnificar(); _letPintarSelTodas()
}
function _letPintarSelTodas() {
  const h = document.getElementById('let-sel-todas'); if (!h) return
  const chks = [...document.querySelectorAll('#tbody-letras .let-chk')].filter(c => c.closest('tr')?.style.display !== 'none')
  const marcadas = chks.filter(c => c.checked).length
  h.disabled = !chks.length
  h.checked = chks.length > 0 && marcadas === chks.length
  h.indeterminate = marcadas > 0 && marcadas < chks.length
}

function _accionesLetra(l) {
  // Acción principal (Cobrar/Pagar) + menú ⋮ (estándar CxC/CxP).
  const abierta = _letraAbierta(l)
  const verbo = l.tipo === 'recibida' ? 'Pagar' : 'Cobrar'
  const principal = abierta
    ? `<button class="btn btn-small btn-primary" onclick="window.abrirCancelarLetra(${l.id})">${verbo}</button> `
    : ''
  const items = [
    abierta && { icono: '💵', label: `${verbo} / abonar`, onclick: `window.abrirCancelarLetra(${l.id})` },
    abierta && { icono: '🔄', label: 'Renovar (pago parcial + nueva letra)', onclick: `window.abrirRenovarLetra(${l.id})` },
    abierta && { icono: '🔗', label: 'Unificar con otras letras…', onclick: `window.abrirRefinanciar([${l.id}], 'unificacion')` },
    // Solo letras nacidas de una NV01 (2026-12-12)
    abierta && esRefacturableSync({ letraId: l.id }) && { icono: '🔄', label: 'Refacturar (emitir factura que la cancela)', onclick: `window.refacturarDocumento('letra', ${l.id})` },
    { icono: '👁', label: 'Ver detalle / abonos', onclick: `window.verDetalleLetra(${l.id})` },
    l.estado !== 'refinanciada' && { icono: '✏️', label: 'Editar', onclick: `window.abrirEditarLetra(${l.id})` },
    { separador: true },
    (l.refinanciacion_id || l.estado === 'refinanciada')
      ? { icono: '↩', label: 'Deshacer refinanciación', peligro: true, onclick: `window.eliminarLetra(${l.id})` }
      : { icono: '✕', label: 'Eliminar', peligro: true, onclick: `window.eliminarLetra(${l.id})` }
  ].filter(Boolean)
  return principal + menuAccionesFila(items)
}

function _botonesLetra(id) {
  return `<button class="btn btn-small btn-secondary" title="Ver detalle" onclick="window.verDetalleLetra(${id})">👁</button>
    <button class="btn btn-small btn-secondary" title="Editar" onclick="window.abrirEditarLetra(${id})">✏️</button>
    <button class="btn btn-small btn-danger" title="Eliminar" onclick="window.eliminarLetra(${id})">✕</button>`
}

// ── Nueva letra (canje de una cuota) ──

window.abrirModalNuevaLetra = async function () {
  await Promise.all([_cargarCuotas(), _cargarCuotasPagar()])
  const hoy = hoyLima()
  document.getElementById('letTipo').value = 'emitida'
  document.getElementById('letObservaciones').value = ''
  document.getElementById('letFechaEmision').value = hoy
  document.getElementById('letPrimerVenc').value = ''
  document.getElementById('letCantidad').value = 1
  document.getElementById('letIntervalo').value = 30
  document.getElementById('letPrefijo').value = ''
  _letFilas = []
  window.onCambiarTipoLetra()
  window.openModal('modal-nueva-letra')
}

window.onCambiarTipoLetra = function () {
  const tipo = document.getElementById('letTipo')?.value || 'emitida'
  const sel = document.getElementById('letCuota')
  if (!sel) return

  const fuente = tipo === 'emitida' ? _cuotasCache : _cuotasPagarCache
  const totalDoc = !!document.getElementById('letTotalDoc')?.checked
  const lbl = document.getElementById('letCuotaLbl')
  if (lbl) lbl.textContent = totalDoc ? 'Documento a canjear (saldo total) *' : 'Cuota pendiente a canjear *'
  if (totalDoc) {
    // Un documento por opción: saldo = suma de sus cuotas con saldo (value "doc:<id>")
    const porDoc = new Map()
    for (const q of fuente) {
      if (q.estado === 'anulado' || saldoCuota(q) <= 0.01) continue
      const docId = tipo === 'emitida' ? q.cxc_id : q.cxp_id
      const e = porDoc.get(docId) || { saldo: 0, n: 0 }
      e.saldo = _r2(e.saldo + saldoCuota(q)); e.n++
      e.tope = _saldoDocDeCuota(tipo, q)
      porDoc.set(docId, e)
    }
    for (const e of porDoc.values()) e.saldo = Math.min(e.saldo, e.tope)
    const docs = [...porDoc.entries()].map(([docId, e]) => {
      const cab = tipo === 'emitida' ? _cxcList.find(c => c.id === docId) : _cxpList.find(c => c.id === docId)
      if (!cab || cab.estado === 'anulado') return null
      const titulo = _nombreContacto(cab.contact_id)
      const sub = `${_descDocCP(cab)} · ${e.n} cuota(s) · Saldo ${formatNumber(e.saldo)} ${cab.moneda || 'PEN'}`
      return { id: `doc:${docId}`, titulo, sub, label: `${titulo} — ${sub}`, saldo: e.saldo, n: e.n,
               contactId: cab.contact_id || '', moneda: cab.moneda || 'PEN', tipoCambio: cab.tipo_cambio || 1 }
    }).filter(Boolean).sort((a, b) => a.label.localeCompare(b.label))
    sel.innerHTML = '<option value="">-- Selecciona --</option>' + docs.map(o =>
      `<option value="${o.id}" data-saldo="${o.saldo}" data-ncuotas="${o.n}" data-contact="${o.contactId}" data-moneda="${o.moneda}" data-tc="${o.tipoCambio}" data-titulo="${_esc(o.titulo)}" data-sub="${_esc(o.sub)}">${_esc(o.label)}</option>`
    ).join('')
    refrescarBuscador('letCuota')
    _letFilas = []; _letPintar()
    const info0 = document.getElementById('letCuotaInfo'); if (info0) info0.style.display = 'none'
    document.getElementById('letCuotaAviso').textContent = docs.length ? '' : 'No hay documentos con saldo pendiente para este tipo.'
    return
  }
  // Una cuota sin su cabecera es de OTRA empresa: cuotas_cobrar y cuotas_pagar
  // no tienen empresa_id, así que el wrapper de `from` no las filtra y llegan
  // las de todo el tenant; las cabeceras sí se filtran. Sin este descarte
  // salían como "ID undefined — - — Cuota 1".
  const _cabDe = q => tipo === 'emitida'
    ? _cxcList.find(c => c.id === q.cxc_id)
    : _cxpList.find(c => c.id === q.cxp_id)

  const opciones = fuente
    .filter(q => saldoCuota(q) > 0.01 && q.estado !== 'anulado'
              && _saldoDocDeCuota(tipo, q) > 0.01 && !!_cabDe(q))
    .map(q => {
      const cabecera = _cabDe(q)
      const saldo = Math.min(saldoCuota(q), _saldoDocDeCuota(tipo, q))
      const mon = cabecera?.moneda || 'PEN'
      // Dos líneas: el cliente manda, el resto es detalle. En una sola línea
      // el saldo quedaba cortado por los puntos suspensivos.
      const titulo = _nombreContacto(cabecera?.contact_id)
      const sub = [
        `${cabecera?.tipo_comprobante || ''} ${cabecera?.serie || ''}-${numComp(cabecera?.numero_comprobante)}`.trim(),
        `Cuota ${q.numero_cuota}`,
        q.fecha_vencimiento ? `vence ${fechaDMY(q.fecha_vencimiento)}` : '',
        `Saldo ${formatNumber(saldo)} ${mon}`
      ].filter(Boolean).join(' · ')
      return { id: q.id, titulo, sub, label: `${titulo} — ${sub}`, saldo,
               contactId: cabecera?.contact_id || '', moneda: mon, tipoCambio: cabecera?.tipo_cambio || 1 }
    })
    .sort((a, b) => a.label.localeCompare(b.label))

  sel.innerHTML = '<option value="">-- Selecciona --</option>' + opciones.map(o =>
    `<option value="${o.id}" data-saldo="${o.saldo}" data-contact="${o.contactId}" data-moneda="${o.moneda}" data-tc="${o.tipoCambio}" data-titulo="${_esc(o.titulo)}" data-sub="${_esc(o.sub)}">${_esc(o.label)}</option>`
  ).join('')
  refrescarBuscador('letCuota')

  _letFilas = []; _letPintar()
  const info = document.getElementById('letCuotaInfo'); if (info) info.style.display = 'none'
  document.getElementById('letCuotaAviso').textContent = opciones.length === 0
    ? 'No hay cuotas con saldo pendiente para este tipo.'
    : ''
}

// Tope del saldo de cuota(s) por el saldo del DOCUMENTO (2026-10-22): una NC
// baja el documento; si las cuotas aún no reflejan la NC (SQL 97), nunca se
// canjea más de lo que el documento realmente debe.
const _saldoDocDeCuota = (tipo, q) => {
  const doc = tipo === 'emitida' ? _cxcList.find(c => c.id === q.cxc_id) : _cxpList.find(c => c.id === q.cxp_id)
  return doc ? Math.max(0, _r2(tipo === 'emitida' ? _saldoCxC(doc) : _saldoCxP(doc))) : Infinity
}

// ── Canje en VARIAS letras (2026-10-07) ─────────────────────────────────────
// _letFilas = [{ numero, monto, venc }] — una fila por letra a crear.
let _letFilas = []
const _letCuotaSel = () => {
  const opt = document.getElementById('letCuota')?.selectedOptions[0]
  if (!opt || !opt.value) return null
  const esDoc = opt.value.startsWith('doc:')
  return { id: esDoc ? null : parseInt(opt.value), esDoc, docId: esDoc ? parseInt(opt.value.slice(4)) : null,
    saldo: parseFloat(opt.getAttribute('data-saldo') || 0), moneda: opt.getAttribute('data-moneda') || 'PEN', opt }
}
const _sumarDias = (f, d) => { if (!f) return ''; const x = new Date(f + 'T00:00:00'); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10) }
const _diasEntre = (a, b) => (a && b) ? Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000) : null

window.onCambiarCuotaLetra = function () {
  const c = _letCuotaSel()
  const info = document.getElementById('letCuotaInfo')
  if (!c) { if (info) info.style.display = 'none'; _letFilas = []; _letPintar(); return }
  const tipo = document.getElementById('letTipo')?.value || 'emitida'
  if (c.esDoc) {
    const cab = tipo === 'emitida' ? _cxcList.find(d => d.id === c.docId) : _cxpList.find(d => d.id === c.docId)
    const pend = (tipo === 'emitida' ? _cuotasCache : _cuotasPagarCache)
      .filter(q => Number(tipo === 'emitida' ? q.cxc_id : q.cxp_id) === c.docId && q.estado !== 'anulado' && saldoCuota(q) > 0.01)
      .sort((a, b) => a.numero_cuota - b.numero_cuota)
    if (info) {
      info.style.display = ''
      info.innerHTML = `<div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${tipo === 'emitida' ? 'Cliente' : 'Proveedor'} · canje del saldo total</div>
        <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(_nombreContacto(cab?.contact_id))}</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_descDocCP(cab))} · Total ${_fm(cab?.monto_total || 0, c.moneda)} · <b style="color:var(--text-primary);">Saldo a canjear ${_fm(c.saldo, c.moneda)}</b></div>
        <div style="font-size:0.82rem; margin-top:6px;">${pend.length > 1
          ? `⚠ Se unirán <b>${pend.length} cuotas</b> (${pend.map(q => `${q.numero_cuota}: ${formatNumber(saldoCuota(q))} vence ${fechaDMY(q.fecha_vencimiento)}`).join(' · ')}) en <b>una sola</b> con vencimiento ${fechaDMY(pend[0]?.fecha_vencimiento)}. El cronograma original se reemplaza por las letras.`
          : 'Tiene una sola cuota con saldo: se canjea tal cual.'}</div>`
    }
    document.getElementById('letCuotaAviso').textContent = ''
    const pref0 = document.getElementById('letPrefijo')
    if (pref0 && !pref0.value) pref0.value = `LT.${String(cab?.numero_comprobante || '').replace(/^0+/, '')}-`
    const pv0 = document.getElementById('letPrimerVenc')
    if (pv0 && !pv0.value) pv0.value = _sumarDias(document.getElementById('letFechaEmision')?.value, parseInt(document.getElementById('letIntervalo')?.value || 30) || 30)
    window._letGenerar()
    return
  }
  const q = (tipo === 'emitida' ? _cuotasCache : _cuotasPagarCache).find(x => x.id === c.id)
  const cab = q ? (tipo === 'emitida' ? _cxcList.find(d => d.id === q.cxc_id) : _cxpList.find(d => d.id === q.cxp_id)) : null
  if (info) {
    info.style.display = ''
    info.innerHTML = `<div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${tipo === 'emitida' ? 'Cliente' : 'Proveedor'}</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(_nombreContacto(cab?.contact_id))}</div>
      <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_descDocCP(cab))} · Cuota ${q?.numero_cuota ?? '—'} · vence ${fechaDMY(q?.fecha_vencimiento, '—')} · <b style="color:var(--text-primary);">Saldo ${c.moneda} ${formatNumber(c.saldo)}</b></div>`
  }
  document.getElementById('letCuotaAviso').textContent = ''
  const pref = document.getElementById('letPrefijo')
  if (pref && !pref.value) pref.value = `LT.${String(cab?.numero_comprobante || '').replace(/^0+/, '')}-`
  const pv = document.getElementById('letPrimerVenc')
  if (pv && !pv.value) pv.value = _sumarDias(document.getElementById('letFechaEmision')?.value, parseInt(document.getElementById('letIntervalo')?.value || 30) || 30)
  window._letGenerar()
}

// Reparte el saldo en N letras iguales (la última absorbe los centavos).
window._letGenerar = function () {
  const c = _letCuotaSel()
  if (!c) { showToast('Primero elige la cuota a canjear', 'warning'); return }
  const n = Math.min(60, Math.max(1, parseInt(document.getElementById('letCantidad')?.value || 1) || 1))
  const pref = document.getElementById('letPrefijo')?.value?.trim() || 'LT-'
  const intervalo = Math.max(1, parseInt(document.getElementById('letIntervalo')?.value || 30) || 30)
  const emi = document.getElementById('letFechaEmision')?.value
  const primer = document.getElementById('letPrimerVenc')?.value || _sumarDias(emi, intervalo)
  const base = Math.floor((c.saldo / n) * 100) / 100
  _letFilas = Array.from({ length: n }, (_, i) => ({
    numero: `${pref}${String(i + 1).padStart(2, '0')}`,
    monto: i === n - 1 ? _r2(c.saldo - base * (n - 1)) : base,
    venc: _sumarDias(primer, i * intervalo)
  }))
  _letPintar()
}

window._letAgregarFila = function () {
  const c = _letCuotaSel()
  if (!c) { showToast('Primero elige la cuota a canjear', 'warning'); return }
  const usado = _letFilas.reduce((s, f) => s + (parseFloat(f.monto) || 0), 0)
  const ult = _letFilas[_letFilas.length - 1]
  const pref = document.getElementById('letPrefijo')?.value?.trim() || 'LT-'
  const intervalo = Math.max(1, parseInt(document.getElementById('letIntervalo')?.value || 30) || 30)
  _letFilas.push({
    numero: `${pref}${String(_letFilas.length + 1).padStart(2, '0')}`,
    monto: Math.max(0, _r2(c.saldo - usado)),
    venc: ult?.venc ? _sumarDias(ult.venc, intervalo) : (document.getElementById('letPrimerVenc')?.value || '')
  })
  _letPintar()
}
window._letPintarExt = () => _letPintar()
window._letQuitarFila = function (i) { _letFilas.splice(i, 1); _letPintar() }
window._letSet = function (i, campo, valor) {
  if (!_letFilas[i]) return
  _letFilas[i][campo] = campo === 'monto' ? parseFloat(valor) || 0 : valor
  if (campo === 'venc') {
    const td = document.getElementById(`letPlazo${i}`)
    if (td) td.textContent = (_diasEntre(document.getElementById('letFechaEmision')?.value, valor) ?? '—') + ' d'
  }
  _letResumen()
}

/** 🖨 Letras: vista previa / PDF con el formato físico (solo letras emitidas a clientes). */
function _letBotonImprimir() {
  const b = document.getElementById('letBtnImprimir'); if (!b) return
  const tipo = document.getElementById('letTipo')?.value || 'emitida'
  b.style.display = (_letFilas.length && tipo === 'emitida') ? '' : 'none'
}
window._letImprimir = async function () {
  const c = _letCuotaSel()
  if (!c || !_letFilas.length) { showToast('Primero genera las letras', 'warning'); return }
  const q = c.esDoc ? null : _cuotasCache.find(x => x.id === c.id)
  const doc = _cxcList.find(d => d.id === (c.esDoc ? c.docId : q?.cxc_id))
  if (!doc) { showToast('No se encontró la factura de la cuota', 'warning'); return }
  const sinNum = _letFilas.find(f => !String(f.numero || '').trim() || !(parseFloat(f.monto) > 0) || !f.venc)
  if (sinNum) { showToast('Completa N°, monto y vencimiento de todas las letras', 'warning'); return }
  await abrirPrevisualizarLetras({
    letras: _letFilas.map(f => ({ numero: String(f.numero).trim(), monto: _r2(f.monto), venc: f.venc })),
    moneda: c.moneda || doc.moneda || 'PEN', contactId: doc.contact_id, empresaId: doc.empresa_id, doc,
    fechaGiro: document.getElementById('letFechaEmision')?.value
  })
}

function _letPintar() {
  _letBotonImprimir()
  const tb = document.getElementById('letFilasBody')
  if (!tb) return
  const emi = document.getElementById('letFechaEmision')?.value
  const inp = 'style="width:100%; padding:6px 8px;"'
  tb.innerHTML = _letFilas.length ? _letFilas.map((f, i) => `<tr style="border-top:1px solid var(--border-color);">
      <td style="text-align:center; padding:6px 10px; color:var(--text-secondary);">${i + 1}</td>
      <td style="padding:6px 10px;"><input type="text" ${inp} value="${_esc(f.numero)}" oninput="window._letSet(${i}, 'numero', this.value)"></td>
      <td style="padding:6px 10px;"><input type="number" step="0.01" min="0.01" ${inp.replace('padding:6px 8px;', 'padding:6px 8px; text-align:right;')} value="${(parseFloat(f.monto) || 0).toFixed(2)}" oninput="window._letSet(${i}, 'monto', this.value)"></td>
      <td style="padding:6px 10px;"><input type="date" ${inp} value="${f.venc || ''}" onchange="window._letSet(${i}, 'venc', this.value)"></td>
      <td id="letPlazo${i}" style="text-align:right; padding:6px 10px; color:var(--text-secondary); font-size:0.85rem;">${_diasEntre(emi, f.venc) ?? '—'} d</td>
      <td style="text-align:center; padding:6px 6px;"><button type="button" class="btn btn-small btn-danger" title="Quitar letra" onclick="window._letQuitarFila(${i})">✕</button></td>
    </tr>`).join('')
    : '<tr><td colspan="6" style="text-align:center; padding:14px; color:var(--text-secondary);">Elige la cuota y pulsa ⚡ Generar (o + Agregar letra).</td></tr>'
  _letResumen()
}

function _letResumen() {
  const box = document.getElementById('letResumen')
  if (!box) return
  const c = _letCuotaSel()
  const mon = c?.moneda || ''
  const saldo = c?.saldo || 0
  const total = _r2(_letFilas.reduce((s, f) => s + (parseFloat(f.monto) || 0), 0))
  const queda = _r2(saldo - total)
  const color = queda < -0.009 ? 'var(--color-danger)' : (Math.abs(queda) < 0.01 ? 'var(--color-success)' : 'var(--color-warning)')
  const card = (lbl, val, st = '') => `<div><div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${lbl}</div><div style="font-weight:700; font-size:1.1rem;${st}">${val}</div></div>`
  box.innerHTML = card(c?.esDoc ? 'Saldo del documento' : 'Saldo de la cuota', `${mon} ${formatNumber(saldo)}`) +
    card(`Total en ${_letFilas.length} letra(s)`, `${mon} ${formatNumber(total)}`) +
    card(queda < -0.009 ? 'Excede el saldo' : 'Queda sin canjear', `${mon} ${formatNumber(queda)}`, ` color:${color};`)
  const btn = document.getElementById('letBtnGuardar')
  if (btn && !btn.classList.contains('btn-cargando')) btn.textContent = `💾 Guardar ${_letFilas.length || ''} letra${_letFilas.length === 1 ? '' : 's'}`
}

/**
 * Canje del saldo total (2026-10-22): une las cuotas con saldo del documento en
 * la PRIMERA (suma monto, cobrado/pagado, retenido y canjeado), re-apunta sus
 * letras y cobros/pagos a esa cuota, borra las demás y renumera. Devuelve la
 * cuota unida (fresca) o null si algo falló (avisa).
 */
async function _unificarCuotasPendientes(tipoDoc, docId, pendientes, cuotasDoc) {
  const esC = _esCxcDoc(tipoDoc)
  if (!pendientes.length) return null
  const destino = pendientes[0]
  if (pendientes.length === 1) return destino
  try {
    const campoAp = esC ? 'monto_cobrado' : 'monto_pagado'
    const suma = k => _r2(pendientes.reduce((t, q) => t + (parseFloat(q[k]) || 0), 0))
    const nueva = { ...destino, monto: suma('monto'), [campoAp]: suma(campoAp), monto_canjeado: suma('monto_canjeado') }
    if (esC) nueva.monto_retenido = suma('monto_retenido')
    const datos = { monto: nueva.monto, [campoAp]: nueva[campoAp], monto_canjeado: nueva.monto_canjeado, estado: estadoCuota(nueva, esC) }
    if (esC) datos.monto_retenido = nueva.monto_retenido
    const ok1 = await _updCuota(tipoDoc, destino.id, datos)
    if (!ok1) throw new Error('no se pudo actualizar la cuota ' + destino.numero_cuota)
    const otras = pendientes.slice(1).map(q => q.id)
    // Letras y cobros/pagos que apuntaban a las cuotas que se van → a la unida
    const campoLetra = esC ? 'cuota_cobrar_id' : 'cuota_pagar_id'
    const r1 = await supabase.from('letras_cambio').update({ [campoLetra]: destino.id }).in(campoLetra, otras)
    if (r1.error) throw new Error('letras: ' + r1.error.message)
    const r2 = await supabase.from(esC ? 'cobros' : 'pagos_proveedores').update({ cuota_id: destino.id }).in('cuota_id', otras)
    if (r2.error) throw new Error((esC ? 'cobros' : 'pagos') + ': ' + r2.error.message)
    for (const id of otras) {
      const ok = esC ? await deleteCuotaCobrar(id) : await deleteCuotaPagar(id)
      if (ok === false) throw new Error('no se pudo borrar la cuota #' + id)
    }
    // Renumerar (ascendente: los números solo bajan → no chocan con el UNIQUE)
    const quedan = cuotasDoc.filter(q => !otras.includes(q.id)).sort((a, b) => a.numero_cuota - b.numero_cuota)
    let n = 1
    for (const x of quedan) { if (x.numero_cuota !== n) await _updCuota(tipoDoc, x.id, { numero_cuota: n }); n++ }
    await _refrescarCuotasDoc(esC, docId)
    await _sincronizarVencimientoDoc(tipoDoc, docId)
    invalidarVarios(['letras_cambio', 'cobros', 'pagos_proveedores'])
    try { _letrasCache = await getLetrasCambio() } catch (_) {}
    return (esC ? _cuotasCache : _cuotasPagarCache).find(q => q.id === destino.id) || null
  } catch (e) {
    console.error('_unificarCuotasPendientes:', e)
    showToast('No se pudieron unir las cuotas: ' + e.message + '. No se creó ninguna letra; revisa las cuotas del documento.', 'danger', 10000)
    await _refrescarCuotasDoc(esC, docId)
    return null
  }
}

window.guardarLetra = async function () {
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const tipo = document.getElementById('letTipo')?.value || 'emitida'
    const sel = document.getElementById('letCuota')
    const opt = sel?.selectedOptions[0]
    const selC = _letCuotaSel()
    let cuotaId = selC?.esDoc ? null : parseInt(sel?.value || 0)
    if (!selC || (!selC.esDoc && !cuotaId)) { showToast(`Selecciona ${document.getElementById('letTotalDoc')?.checked ? 'el documento' : 'la cuota'} a canjear`, 'warning'); return }
    if (!_letFilas.length) { showToast('Agrega al menos una letra (⚡ Generar o + Agregar letra)', 'warning'); return }

    const fechaEmision = document.getElementById('letFechaEmision')?.value
    if (!fechaEmision) { showToast('Ingresa la fecha de emisión', 'warning'); return }

    // Validación de TODAS las filas antes de crear nada
    const vistos = new Set()
    for (const [i, f] of _letFilas.entries()) {
      const n = (f.numero || '').trim()
      if (!n) { showToast(`Letra ${i + 1}: falta el N°`, 'warning'); return }
      if (vistos.has(n.toLowerCase())) { showToast(`N° de letra repetido: ${n}`, 'warning'); return }
      vistos.add(n.toLowerCase())
      if (_letrasCache?.some?.(l => (l.numero_letra || '').trim().toLowerCase() === n.toLowerCase())) { showToast(`Ya existe una letra con el N° ${n}`, 'warning'); return }
      if (!(parseFloat(f.monto) > 0)) { showToast(`Letra ${n}: monto inválido`, 'warning'); return }
      if (!f.venc) { showToast(`Letra ${n}: falta el vencimiento`, 'warning'); return }
      if (f.venc < fechaEmision) { showToast(`Letra ${n}: vence antes de la fecha de emisión`, 'warning'); return }
    }
    // Saldo REAL desde la BD (otro usuario pudo cobrar/canjear mientras tanto)
    const esC = tipo === 'emitida'
    const monSel = opt.getAttribute('data-moneda') || 'PEN'
    let docIdSel = selC.esDoc ? selC.docId : null
    if (!docIdSel) { const qc = (esC ? _cuotasCache : _cuotasPagarCache).find(q => q.id === cuotaId); docIdSel = qc ? (esC ? qc.cxc_id : qc.cxp_id) : null }
    if (docIdSel) await _refrescarCuotasDoc(esC, docIdSel)
    const cuotasDoc = (esC ? _cuotasCache : _cuotasPagarCache).filter(q => Number(esC ? q.cxc_id : q.cxp_id) === Number(docIdSel) && q.estado !== 'anulado')
    const pendientes = cuotasDoc.filter(q => saldoCuota(q) > 0.01).sort((a, b) => a.numero_cuota - b.numero_cuota)
    let saldo = selC.esDoc
      ? _r2(pendientes.reduce((t, q) => t + saldoCuota(q), 0))
      : _r2(saldoCuota(cuotasDoc.find(q => q.id === cuotaId) || {}))
    const docFresco = docIdSel ? await _docFrescoCP(esC, docIdSel) : null
    const topeDoc = docFresco ? Math.max(0, _r2(esC ? _saldoCxC(docFresco) : _saldoCxP(docFresco))) : Infinity
    if (saldo > topeDoc + 0.01) { saldo = topeDoc; showToast(`ℹ️ El documento tiene nota(s) de crédito: se canjea su saldo real ${monSel} ${formatNumber(topeDoc)}`, 'info', 7000) }
    const queQue = selC.esDoc ? 'el saldo del documento' : 'el saldo de la cuota'
    if (saldo <= 0.01) { showToast(`Ya no hay saldo por canjear (alguien más lo cobró o canjeó). Recarga la pantalla.`, 'warning', 8000); return }
    if (Math.abs(saldo - parseFloat(opt.getAttribute('data-saldo') || 0)) > 0.01) showToast(`⚠️ El saldo cambió desde que abriste la pantalla: ahora es ${monSel} ${formatNumber(saldo)}`, 'warning', 8000)
    const totalLetras = _r2(_letFilas.reduce((s, f) => s + (parseFloat(f.monto) || 0), 0))
    if (totalLetras > saldo + 0.01) {
      showToast(`El total de las letras (${monSel} ${formatNumber(totalLetras)}) supera ${queQue} (${monSel} ${formatNumber(saldo)})`, 'warning'); return
    }
    const resumenUnion = selC.esDoc && pendientes.length > 1
      ? `Se unirán ${pendientes.length} cuotas (${pendientes.map(q => formatNumber(saldoCuota(q))).join(' + ')}) en UNA cuota de ${monSel} ${formatNumber(saldo)} con vencimiento ${fechaDMY(pendientes[0].fecha_vencimiento)}.\nEl cronograma original se reemplaza.\n\n`
      : ''
    const parcial = saldo - totalLetras > 0.01 ? `\n⚠ Quedarán ${monSel} ${formatNumber(saldo - totalLetras)} sin canjear (canje parcial).` : ''
    if ((resumenUnion || parcial) && !confirm(`${resumenUnion}Canje en ${_letFilas.length} letra(s) por ${monSel} ${formatNumber(totalLetras)}.${parcial}\n\n¿Continuar?`)) return

    // Canje del saldo total: une las cuotas pendientes en la primera
    if (selC.esDoc) {
      const unida = await _unificarCuotasPendientes(esC ? 'cxc' : 'cxp', docIdSel, pendientes, cuotasDoc)
      if (!unida) return
      cuotaId = unida.id
    }

    const contactId = parseInt(opt.getAttribute('data-contact') || 0) || null
    const moneda = opt.getAttribute('data-moneda') || 'PEN'
    const tipoCambio = parseFloat(opt.getAttribute('data-tc') || 1) || 1
    const observaciones = document.getElementById('letObservaciones')?.value?.trim() || null

    const cuota = tipo === 'emitida'
      ? _cuotasCache.find(q => q.id === cuotaId)
      : _cuotasPagarCache.find(q => q.id === cuotaId)
    if (!cuota) { showToast('No se encontró la cuota seleccionada', 'danger'); return }
    if (document.getElementById('letTotalDoc')) document.getElementById('letTotalDoc').checked = false
    const cabecera = tipo === 'emitida'
      ? _cxcList.find(c => c.id === cuota.cxc_id)
      : _cxpList.find(c => c.id === cuota.cxp_id)

    // Se crean una por una: si alguna falla, las anteriores quedan bien
    // registradas (cada una con su canje y asiento) y se avisa cuál falló.
    let canjeadoCuota = parseFloat(cuota.monto_canjeado) || 0
    const creadas = []
    for (const f of _letFilas) {
      const monto = _r2(f.monto)
      const numero = f.numero.trim()
      const letra = await addLetraCambio({
        empresa_id: _empDoc(cabecera),
        numero_letra: numero,
        tipo,
        contact_id: contactId,
        venta_id:  tipo === 'emitida'  ? (cabecera?.venta_id  || null) : null,
        compra_id: tipo === 'recibida' ? (cabecera?.compra_id || null) : null,
        cxc_id: tipo === 'emitida'  ? cuota.cxc_id : null,
        cxp_id: tipo === 'recibida' ? cuota.cxp_id : null,
        cuota_cobrar_id: tipo === 'emitida'  ? cuota.id : null,
        cuota_pagar_id:  tipo === 'recibida' ? cuota.id : null,
        moneda,
        tipo_cambio: tipoCambio,
        monto,
        fecha_emision: fechaEmision,
        fecha_vencimiento: f.venc,
        estado: 'cartera',
        observaciones,
        created_by: user.db_id
      })
      if (!letra?.id) {
        showToast(`No se pudo registrar la letra ${numero} (¿N° duplicado?).${creadas.length ? ` Se registraron ${creadas.length}: ${creadas.join(', ')}` : ''}`, 'danger')
        break
      }
      // La cuota y el DOCUMENTO bajan su saldo con cada letra
      canjeadoCuota = _r2(canjeadoCuota + monto)
      const cuotaAct = { ...cuota, monto_canjeado: canjeadoCuota }
      if (tipo === 'emitida') await updateCuotaCobrar(cuota.id, { monto_canjeado: canjeadoCuota, estado: estadoCuota(cuotaAct, true) })
      else                    await updateCuotaPagar(cuota.id,  { monto_canjeado: canjeadoCuota, estado: estadoCuota(cuotaAct, false) })
      await _aplicarCanjeDoc(tipo, tipo === 'emitida' ? cuota.cxc_id : cuota.cxp_id, monto)
      const asCanje = await _asientoLetra('canje', letra, null)
      if (asCanje?.id) await updateLetraCambio(letra.id, { asiento_emision_id: asCanje.id })
      creadas.push(numero)
    }

    if (creadas.length === _letFilas.length) {
      showToast(`${creadas.length} letra(s) registrada(s) ✅ — ${creadas.join(', ')}`, 'success', 5000)
      window.closeModal('modal-nueva-letra')
    }
    _refrescarTodo()
    await window.cargarLetras()
  } catch (e) {
    console.error('guardarLetra:', e)
    showToast('Error: ' + e.message, 'danger')
  }
}

// ── Cambios de estado ──

window.abrirModalLetraBanco = async function (id) {
  const lx = _letrasCache.find(x => x.id === id)
  if (lx && (lx.estado !== 'cartera' || _n(lx.monto_pagado) > 0)) {
    showToast(lx.estado === 'parcial' || _n(lx.monto_pagado) > 0
      ? 'Una letra con abonos se gestiona en cartera: para llevarla al banco, primero renuévala o unifícala en una letra nueva por el saldo.'
      : `Solo se envían al banco letras en cartera (esta está ${lx.estado}).`, 'warning', 8000)
    return
  }
  document.getElementById('letBancoLetraId').value = id
  const li = document.getElementById('letBancoInfo')
  if (li) li.innerHTML = lx ? `<div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">Letra en cartera</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">Letra ${_esc(lx.numero_letra)} · ${_fm(lx.monto, _monedaLetra(lx))}</div>
      <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_nombreContacto(lx.contact_id))} · Vence ${fechaDMY(lx.fecha_vencimiento)}</div>` : ''
  const sel = document.getElementById('letBancoSelect')
  const bancos = await cacheado('bancos', getBancos)
  sel.innerHTML = '<option value="">-- Selecciona --</option>' +
    cuentasParaCobroPago(bancos).map(b => `<option value="${b.id}">${_esc(b.nombre)} (${_esc(b.banco)})</option>`).join('')
  document.getElementById('letBancoNumOp').value = ''
  document.getElementById('letBancoComision').value = ''

  const selProv = document.getElementById('letBancoComisionProv')
  const proveedores = await cacheado('suppliers', getSuppliers)
  selProv.innerHTML = '<option value="">-- Selecciona --</option>' +
    proveedores.map(p => `<option value="${p.id}">${_esc(p.razon_social || p.nombre)}</option>`).join('')
  window.onCambiarComisionLetra()

  window.openModal('modal-letra-banco')
}

/** Muestra/oculta el selector de proveedor(banco) según si se ingresó comisión. */
window.onCambiarComisionLetra = function () {
  const monto = parseFloat(document.getElementById('letBancoComision')?.value || 0)
  const grupo = document.getElementById('letBancoComisionProvGroup')
  if (grupo) grupo.style.display = monto > 0 ? '' : 'none'
}

window.confirmarLetraABanco = async function () {
  const id = parseInt(document.getElementById('letBancoLetraId')?.value || 0)
  const bancoId = parseInt(document.getElementById('letBancoSelect')?.value || 0)
  if (!bancoId) { showToast('Selecciona el banco', 'warning'); return }
  const numOp = document.getElementById('letBancoNumOp')?.value?.trim() || null
  const comision = parseFloat(document.getElementById('letBancoComision')?.value || 0)
  const proveedorId = parseInt(document.getElementById('letBancoComisionProv')?.value || 0)

  if (comision > 0 && !proveedorId) {
    showToast('Selecciona el proveedor (banco) para registrar la comisión', 'warning')
    return
  }

  try {
    const letra = _letrasCache.find(l => l.id === id)
    let comisionCompraId = null

    if (comision > 0) {
      comisionCompraId = await _registrarComisionBancariaLetra(letra, proveedorId, comision)
    }

    await updateLetraCambio(id, {
      estado: 'banco', banco_id: bancoId, numero_operacion: numOp,
      ...(comisionCompraId ? { comision_compra_id: comisionCompraId } : {})
    })
    showToast(`Letra enviada a banco ✅${comisionCompraId ? ' — comisión registrada como compra de servicio' : ''}`, 'success')
    window.closeModal('modal-letra-banco')
    _refrescarTodo()
    await window.cargarLetras()
  } catch (e) {
    showToast('Error: ' + e.message, 'danger')
  }
}

/**
 * Registra la comisión que cobra el banco por descontar/custodiar una letra
 * como una Compra de Servicio normal — mismo camino que cualquier otro
 * gasto (Compras → Registro → Cuenta por Pagar), para que aparezca en el
 * registro de compras y en la CxP del proveedor (el banco), no como un
 * número suelto.
 */
async function _registrarComisionBancariaLetra(letra, proveedorId, monto) {
  const user = await getCurrentUser()
  const prov = (await cacheado('suppliers', getSuppliers)).find(p => p.id === proveedorId)
  const hoy = hoyLima()

  // Cuenta 679218 "COMISIONES BANCARIAS" ya existe en el plan de cuentas
  // (con movimiento en la apertura) — se usa si está, si no queda sin
  // cuenta asignada (igual que cualquier compra de servicio sin cuenta).
  const cuentas = await getCuentasGasto()
  const cuenta = cuentas.find(c => c.codigo === '679218')

  const referencia = `COMBANC-${letra?.numero_letra || Date.now()}`
  const compra = await addCompra({
    referencia,
    tipo_referencia: 'compra_directa',
    tipo_comprobante: '01',
    serie: null,
    numero: referencia,
    ...(_empDoc(letra) != null ? { empresa_id: _empDoc(letra) } : {}),
    periodo_mes: parseInt(hoy.slice(5, 7)),
    periodo_ano: parseInt(hoy.slice(0, 4)),
    fecha_emision: hoy,
    fecha_recepcion: hoy,
    contact_id: proveedorId,
    proveedor_ruc: prov?.nro_documento || '-',
    proveedor_nombre: prov?.nombre || prov?.razon_social || '-',
    tipo_compra: 'servicio',
    descripcion: `Comisión bancaria — letra ${letra?.numero_letra || ''} [Cuenta: ${cuenta ? `${cuenta.codigo} ${cuenta.nombre}` : 'sin asignar'}]`,
    unidad_medida: 'UND',
    cantidad: 1,
    precio_unitario: monto,
    // Los servicios financieros están exonerados de IGV (Ley del IGV) — la
    // comisión bancaria no lleva IGV.
    base_imponible_gravada: 0,
    monto_exonerado: monto,
    igv_gravado: 0,
    subtotal: monto,
    total: monto,
    currency: 'PEN',
    tipo_cambio: 1,
    estado_pago: 'pendiente',
    asiento_id: null,
    created_by: user?.db_id
  })

  if (!compra?.id) throw new Error('No se pudo registrar la compra de la comisión bancaria')

  await addCompraDetalle({
    compra_id: compra.id, item_id: null,
    descripcion: `Comisión bancaria — letra ${letra?.numero_letra || ''}`,
    unidad_medida: 'UND', cantidad: 1, precio_unitario: monto,
    subtotal: monto, tipo_base: 'exonerada', igv_porcentaje: 0, igv_monto: 0, total_linea: monto
  })

  try {
    await addCuentaPagar({
      empresa_id: _empDoc(compra),
      contact_id: proveedorId, compra_id: compra.id,
      tipo_comprobante: '01', serie: null, numero_comprobante: referencia,
      fecha_emision: hoy, fecha_vencimiento: null,
      moneda: 'PEN', tipo_cambio: 1,
      monto_total: monto, monto_pagado: 0, estado: 'pendiente',
      created_by: user?.db_id
    })
  } catch (e) {
    console.warn('Comisión registrada pero la Cuenta por Pagar falló:', e.message)
  }

  return compra.id
}

window.cambiarEstadoLetra = async function (id, nuevoEstado) {
  const letra = _letrasCache.find(l => l.id === id)
  if (!letra) return
  const etiquetas = { cartera: 'Cartera', banco: 'En banco', cobranza: 'En cobranza', parcial: 'Parcial', cobrada: 'Cobrada', protestada: 'Protestada', refinanciada: 'Refinanciada', refacturada: 'Refacturada', anulada: 'Anulada' }
  if (!confirm(`¿Cambiar la letra ${letra.numero_letra} a "${etiquetas[nuevoEstado] || nuevoEstado}"?`)) return

  try {
    await updateLetraCambio(id, { estado: nuevoEstado })
    showToast(`Letra ${letra.numero_letra} → ${etiquetas[nuevoEstado] || nuevoEstado}`, 'success')
    _refrescarTodo()
    await window.cargarLetras()
  } catch (e) {
    showToast('Error: ' + e.message, 'danger')
  }
}

window.eliminarLetra = async function (id) {
  const letra = _letrasCache.find(l => l.id === id)
  if (!letra) return
  // Refinanciación: se deshace completa (no letra por letra)
  if (letra.estado === 'refinanciada') {
    let refId = null
    try { refId = await _refinQueCerro(id) } catch (e) { showToast(e.message, 'danger'); return }
    if (!refId) { showToast('Letra refinanciada sin registro de refinanciación (flujo anterior): revísala en Supabase.', 'warning', 7000); return }
    return window.deshacerRefinanciacion(refId)
  }
  if (letra.refinanciacion_id) return window.deshacerRefinanciacion(letra.refinanciacion_id)
  // Con abonos (pagos totales o parciales): se revierten todos antes de eliminar
  let abonos = []
  try { abonos = await _abonosDeLetra(id) } catch (_) { abonos = [] }
  if (abonos.some(a => a.refinanciacion_id)) { showToast('La letra tiene un abono de renovación: deshaz la refinanciación.', 'warning'); return }
  if (abonos.length) {
    if (!confirm(`¿Eliminar la letra ${letra.numero_letra}?\n\nTiene ${abonos.length} abono(s) por ${formatNumber(abonos.reduce((t, a) => t + _n(a.monto_amortizado), 0))}: primero se revierten (movimientos bancarios + asientos) y luego se libera el canje de la cuota/documento y se borra el asiento de canje.`)) return
    try {
      for (const ab of abonos) {
        const av = await _revertirContableAbono(ab, letra)
        if (av.length) showToast('⚠️ ' + av.join('; '), 'warning')
        await _delAbono(ab.id)
      }
      await _updLetra(id, { estado: 'cartera', monto_pagado: 0, banco_id: null, asiento_cobro_id: null })
      letra.estado = 'cartera'; letra.monto_pagado = 0; letra.asiento_cobro_id = null
    } catch (e) { showToast('Error al revertir abonos: ' + e.message, 'danger'); return }
    return _eliminarLetraSinCobro(letra, true)
  }
  return _eliminarLetraSinCobro(letra, false)
}

async function _eliminarLetraSinCobro(letra, yaConfirmado) {
  const id = letra.id
  const cobrada = letra.estado === 'cobrada'
  if (!yaConfirmado && !confirm(`¿Eliminar la letra ${letra.numero_letra}?\n\n${cobrada ? 'Primero se revierte su cobro/pago (movimiento bancario + asiento) y luego ' : ''}se libera el monto canjeado al saldo de la cuota y del documento, y se borra el asiento de canje.`)) return

  try {
    if (cobrada) {
      const avisosRev = await _revertirCancelacionLetraCore(letra)
      if (avisosRev.length) showToast('⚠️ ' + avisosRev.join('; '), 'warning')
    }
    // Primero el asiento de canje (la letra lo referencia por FK)
    if (letra.asiento_emision_id) {
      await updateLetraCambio(id, { asiento_emision_id: null })
      try { await eliminarAsientoContable(letra.asiento_emision_id) } catch (e) { console.warn('Asiento de canje no eliminado:', e.message) }
    }
    const okDel = await deleteLetraCambio(id)
    if (okDel === false) throw new Error('No se pudo eliminar la letra')

    // Revertir el canje: la cuota recupera el saldo que esta letra consumía.
    const cuota = letra.tipo === 'emitida'
      ? _cuotasCache.find(q => q.id === letra.cuota_cobrar_id)
      : _cuotasPagarCache.find(q => q.id === letra.cuota_pagar_id)
    if (cuota) {
      const nuevoCanjeado = Math.max(0, parseFloat(((parseFloat(cuota.monto_canjeado) || 0) - parseFloat(letra.monto || 0)).toFixed(2)))
      const cuotaActualizada = { ...cuota, monto_canjeado: nuevoCanjeado }
      if (letra.tipo === 'emitida') {
        await updateCuotaCobrar(cuota.id, { monto_canjeado: nuevoCanjeado, estado: estadoCuota(cuotaActualizada, true) })
      } else {
        await updateCuotaPagar(cuota.id, { monto_canjeado: nuevoCanjeado, estado: estadoCuota(cuotaActualizada, false) })
      }
    }

    await _aplicarCanjeDoc(letra.tipo, letra.tipo === 'emitida' ? letra.cxc_id : letra.cxp_id, -parseFloat(letra.monto || 0))

    window.closeModal?.('modal-detalle-cp')
    showToast(`Letra ${letra.numero_letra} eliminada ✅`, 'success')
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) {
    showToast('Error: ' + e.message, 'danger')
  }
}

// ============================================================================
// VER DETALLE / EDITAR / ELIMINAR — COBROS Y PAGOS
// ============================================================================
// Un cobro/pago deja 5 huellas: (1) su fila, (2) el asiento contable
// (COBRO-{id} / PAGO-{id}), (3) el movimiento bancario + saldo de la cuenta,
// (4) importe y estado de la CxC/CxP y (5) la imputación a cuotas.
// Eliminar revierte las 5. Editar = revertir + volver a aplicar sobre la MISMA
// fila (el id no cambia, así la referencia del asiento sigue siendo válida).
// Analogía: es como anular un voucher y volver a emitirlo con el mismo número.

const _r2 = n => parseFloat((parseFloat(n) || 0).toFixed(2))
const _r6 = n => parseFloat((parseFloat(n) || 0).toFixed(6))   // % y bases intermedias (estándar: hasta 6 decimales)

const _MEDIOS_CP = {
  cobro: [['transferencia', 'Transferencia'], ['deposito', 'Depósito'], ['efectivo', 'Efectivo'], ['cheque', 'Cheque'], ['detraccion', 'Detracción'], ['otro', 'Otro']],
  pago:  [['transferencia', 'Transferencia'], ['cheque', 'Cheque'], ['efectivo', 'Efectivo'], ['deposito', 'Depósito'], ['detraccion', 'Detracción'], ['otro', 'Otro']]
}

function _botonesCP(tipo, id) {
  return `<button class="btn btn-small btn-secondary" title="Ver detalle" onclick="window.verDetalleCP('${tipo}', ${id})">👁</button>
    <button class="btn btn-small btn-secondary" title="Editar" onclick="window.abrirEditarCP('${tipo}', ${id})">✏️</button>
    <button class="btn btn-small btn-danger" title="Eliminar" onclick="window.eliminarCP('${tipo}', ${id})">✕</button>`
}

function _estadoCxCCalc(cxc, cobrado, retenido) {
  const total = parseFloat(cxc.monto_total || 0) + parseFloat(cxc.monto_notas_debito || 0) - parseFloat(cxc.monto_notas_credito || 0)
  const aplicado = cobrado + retenido + parseFloat(cxc.monto_canjeado || 0) + parseFloat(cxc.monto_anticipo_aplicado || 0)
  return aplicado >= total - 0.01 ? 'cobrado' : (aplicado > 0.01 ? 'parcial' : 'pendiente')
}

function _estadoCxPCalc(cxp, pagado) {
  const total = parseFloat(cxp.monto_total || 0) + parseFloat(cxp.monto_notas_debito || 0) - parseFloat(cxp.monto_notas_credito || 0)
  const aplicado = pagado + parseFloat(cxp.monto_canjeado || 0) + parseFloat(cxp.monto_anticipo_aplicado || 0)
  return aplicado >= total - 0.01 ? 'pagado' : (aplicado > 0.01 ? 'parcial' : 'pendiente')
}

const _descDocCP = d => `${d?.tipo_comprobante || ''} ${d?.serie || ''}-${numComp(d?.numero_comprobante)}`.trim()

// ── Aplicar efectos ─────────────────────────────────────────────────────────

// ============================================================================
// ⏸ ASIENTOS CONTABLES DE COBRANZAS — DESACTIVADOS (2026-11-03, pedido de Luis)
// Cobros, pagos a proveedor, canje/abono/renovación de letras y cobro masivo
// ya NO generan asiento (ni avisos de "Asiento no generado"). Todo lo demás
// sigue igual: CxC/CxP, cuotas, movimiento bancario, adjuntos.
// Revertir/eliminar sigue borrando asientos que ya existían.
// Para reactivar: poner true.
// ============================================================================
// El interruptor vive en config-asientos-auto.js junto con los demás.
import { ASIENTOS_AUTO_COBRANZAS_ACTIVO } from './config-asientos-auto.js?v=67'
const ASIENTOS_COBRANZAS = ASIENTOS_AUTO_COBRANZAS_ACTIVO

// ============================================================================
// MULTIEMPRESA (2026-11-09): todo lo que nace de un documento lleva la empresa
// DEL DOCUMENTO, no la "empresa de trabajo" del switch (insert() sella con la de
// trabajo; si hay 2+ empresas marcadas un cobro de Benji quedaba como Jhiro y el
// trigger trg_mx_linea_coherente lo rechazaba). Los inserts directos
// (supabase.from().insert) NO se sellan solos → empresa explícita siempre.
// ============================================================================
const _empDoc = d => (d && d.empresa_id != null) ? d.empresa_id : null
/** La cuenta bancaria debe ser de la misma empresa que el documento (las cuentas familiares no). */
function _validarBancoEmpresa(bancoId, empresaId, que = 'el documento') {
  if (!bancoId || empresaId == null) return true
  const b = _bancosMap[bancoId]
  if (!b || b.empresa_id == null) return true
  if (Number(b.empresa_id) === Number(empresaId)) return true
  showToast(`⛔ La cuenta "${b.nombre}" es de otra empresa que ${que}. Elige una cuenta de la misma empresa.`, 'danger', 9000)
  return false
}

async function _aplicarEfectosCobro(cobro, cxc, opts = {}) {
  const user     = getCurrentUser()
  const monto    = _r2(cobro.monto)
  const ret      = _r2(cobro.monto_retencion)
  const bancoId  = cobro.banco_id ? parseInt(cobro.banco_id) : null
  const descripcion = `Cobro ${_descDocCP(cxc)}`

  let asientoId = null
  // Motor C1 (reemplaza a generarAsientoCobroCliente, del motor de plantillas).
  {
    const { contabilizarDocumento } = await import('./contabilidad/motor-asientos.js?v=67')
    const r = await contabilizarDocumento({
      origenTipo: 'cobro', origenId: cobro.id,
      doc: { ...cobro, moneda: cxc.moneda || cobro.moneda || 'PEN', contact_id: cxc.contact_id },
      userId: user?.db_id, activo: ASIENTOS_COBRANZAS
    })
    if (r.ok && r.asiento?.id) { asientoId = r.asiento.id; await updateCobro(cobro.id, { asiento_id: asientoId }) }
    else if (ASIENTOS_COBRANZAS && !r.ok && r.motivo !== 'sin_lineas') showToast('⚠️ Asiento no generado: ' + (r.detalle || ''), 'warning')
  }

  // Cobro masivo: el movimiento bancario es UNO solo por el depósito (lo crea el lote)
  if (!opts.sinMov) await _registrarMovimientoBancario({
    bancoId, tipo: 'ingreso', fecha: cobro.fecha,
    concepto: `${descripcion} — ${_nombreContacto(cxc.contact_id)}`,
    referencia: cobro.referencia, monto, cobroId: cobro.id, asientoId,
    monedaMonto: cxc.moneda || 'PEN', tc: parseFloat(cobro.tipo_cambio) || 1
  })

  // OJO: el trigger trg_actualizar_estado_cxc (02_functions.sql) YA recalcula
  // cuentas_cobrar.monto_cobrado = SUM(cobros.monto) al insertar/borrar un cobro.
  // Sumar 'monto' encima lo duplicaba (bug 2026-10-13 → 15). Fuente de verdad:
  // la suma de cobros de la BD. La retención no la toca el trigger → se acumula.
  const cxcBD = (await getCuentaCobrarById(cxc.id)) || cxc
  const { data: _cbs, error: _eCbs } = await supabase.from('cobros').select('monto').eq('cxc_id', cxc.id)
  if (_eCbs) throw new Error('No se pudo leer los cobros de la factura: ' + _eCbs.message)
  const cobrado  = _r2((_cbs || []).reduce((s, x) => s + (parseFloat(x.monto) || 0), 0))
  const retenido = _r2(parseFloat(cxcBD.monto_retenido || 0) + ret)
  cxc = cxcBD
  await updateCuentaCobrar(cxc.id, { monto_cobrado: cobrado, monto_retenido: retenido, estado: _estadoCxCCalc(cxc, cobrado, retenido) })

  await _refrescarCuotasDoc(true, cxc.id)
  return await _imputarACuotas(cxc.id, monto, ret)
}

async function _aplicarEfectosPago(pago, cxp) {
  const user     = getCurrentUser()
  const monto    = _r2(pago.monto)
  const bancoId  = pago.banco_id ? parseInt(pago.banco_id) : null
  const descripcion = `Pago proveedor ${_descDocCP(cxp)}`

  let asientoId = null
  // Motor C1 (reemplaza a generarAsientoPagoProveedor).
  {
    const { contabilizarDocumento } = await import('./contabilidad/motor-asientos.js?v=67')
    const r = await contabilizarDocumento({
      origenTipo: 'pago_proveedor', origenId: pago.id,
      doc: { ...pago, moneda: cxp.moneda || pago.moneda || 'PEN', contact_id: cxp.contact_id },
      userId: user?.db_id, activo: ASIENTOS_COBRANZAS
    })
    if (r.ok && r.asiento?.id) { asientoId = r.asiento.id; await updatePagoProveedor(pago.id, { asiento_id: asientoId }) }
    else if (ASIENTOS_COBRANZAS && !r.ok && r.motivo !== 'sin_lineas') showToast('⚠️ Asiento no generado: ' + (r.detalle || ''), 'warning')
  }

  await _registrarMovimientoBancario({
    bancoId, tipo: 'egreso', fecha: pago.fecha,
    concepto: `${descripcion} — ${_nombreContacto(cxp.contact_id)}`,
    referencia: pago.referencia, monto, pagoId: pago.id, asientoId,
    monedaMonto: cxp.moneda || 'PEN', tc: parseFloat(pago.tipo_cambio) || 1
  })

  const cxpBD = (await getCuentaPagarById(cxp.id)) || cxp   // acumula sobre lo real, no sobre la caché
  const pagado = _r2(parseFloat(cxpBD.monto_pagado || 0) + monto)
  cxp = cxpBD
  await updateCuentaPagar(cxp.id, { monto_pagado: pagado, estado: _estadoCxPCalc(cxp, pagado) })

  return await _imputarACuotasPagar(cxp.id, monto)
}

/** Espejo de _imputarACuotas del lado CxP (antes los pagos no tocaban cuotas_pagar). */
async function _imputarACuotasPagar(cxpId, monto) {
  await _refrescarCuotasDoc(false, cxpId)
  const cuotas = _cuotasPagarDe(cxpId)
  if (!cuotas.length) return { aplicaciones: [], sobrante: monto }
  const { aplicaciones, sobrante } = repartirEntreCuotas(cuotas, monto)
  for (const { cuota, aplicado } of aplicaciones) {
    const nueva = { ...cuota, monto_pagado: _r2(parseFloat(cuota.monto_pagado || 0) + aplicado) }
    try { await updateCuotaPagar(cuota.id, { monto_pagado: nueva.monto_pagado, estado: estadoCuota(nueva, false) }) }
    catch (e) { console.warn(`Cuota pagar ${cuota.numero_cuota} no actualizada:`, e.message) }
  }
  return { aplicaciones, sobrante }
}

// ── Buscar huellas ──────────────────────────────────────────────────────────

/** Asiento del cobro/pago: por asiento_id o por referencia COBRO-{id}/PAGO-{id}. */
async function _buscarAsientoCP(tipo, reg) {
  const a = await getJournalEntryByReferencia(tipo === 'cobro' ? 'Cobro' : 'Pago Proveedor', `${tipo === 'cobro' ? 'COBRO' : 'PAGO'}-${reg.id}`)
  if (a) return a
  return reg.asiento_id ? { id: reg.asiento_id, numero_asiento: `AS-${String(reg.asiento_id).padStart(6, '0')}` } : null
}

/**
 * Movimiento bancario del cobro/pago. Primero por vínculo (cobro_id /
 * pago_proveedor_id); para registros antiguos sin vínculo, por coincidencia
 * única de banco + fecha + tipo + monto + concepto.
 */
async function _buscarMovimientoCP(tipo, reg) {
  if (!reg.banco_id) return { mov: null, modo: null }
  const campo = tipo === 'cobro' ? 'cobro_id' : 'pago_proveedor_id'
  // Consulta puntual por el vínculo (antes descargaba todos los movimientos del banco)
  const { data: vincs } = await supabase.from('movimientos_banco').select('*').eq(campo, reg.id).limit(1)
  if (vincs?.[0]) return { mov: vincs[0], modo: 'vinculado' }
  // Registros antiguos sin vínculo: candidatos del mismo banco/fecha/monto
  const { data: movs0 } = await supabase.from('movimientos_banco').select('*')
    .eq('banco_id', reg.banco_id).eq('fecha', reg.fecha).eq('monto', reg.monto)
  const movs = movs0 || []

  const tipoMov = tipo === 'cobro' ? 'ingreso' : 'egreso'
  const prefijo = tipo === 'cobro' ? 'Cobro' : 'Pago proveedor'
  const cand = movs.filter(m => !m.cobro_id && !m.pago_proveedor_id
    && m.tipo === tipoMov && String(m.fecha) === String(reg.fecha)
    && Math.abs(parseFloat(m.monto) - parseFloat(reg.monto)) < 0.01
    && String(m.concepto || '').startsWith(prefijo))
  if (cand.length === 1) return { mov: cand[0], modo: 'coincidencia' }
  return { mov: null, modo: cand.length > 1 ? 'ambiguo' : null }
}

// ── Revertir efectos ────────────────────────────────────────────────────────

async function _eliminarMovimientoYSaldo(mov) {
  const ok = await deleteMovimientoBanco(mov.id)
  if (!ok) throw new Error('No se pudo eliminar el movimiento bancario')
  // El saldo lo actualiza el TRIGGER trg_actualizar_saldo_banco (02_functions.sql)
  // al insertar/borrar el movimiento. NO tocar saldo_actual aquí: se duplicaba.
  const banco = await getBancoById(mov.banco_id)
  if (banco && _bancosMap[mov.banco_id]) _bancosMap[mov.banco_id].saldo_actual = banco.saldo_actual
  invalidarVarios(['bancos', 'movimientos_banco'])
}

/** Quita lo imputado a cuotas, de la cuota más reciente a la más antigua. */
async function _desimputarCuotas(cuotas, efectivo, retencion, esCobrar) {
  const campoEf = esCobrar ? 'monto_cobrado' : 'monto_pagado'
  let restEf = _r2(efectivo), restRet = _r2(retencion)
  const orden = [...cuotas].filter(c => c.estado !== 'anulado')
    .sort((a, b) => String(b.fecha_vencimiento).localeCompare(String(a.fecha_vencimiento)) || b.numero_cuota - a.numero_cuota)

  for (const c of orden) {
    if (restEf <= 0.01 && restRet <= 0.01) break
    const quitaEf  = Math.min(parseFloat(c[campoEf] || 0), restEf)
    const quitaRet = esCobrar ? Math.min(parseFloat(c.monto_retenido || 0), restRet) : 0
    if (quitaEf <= 0 && quitaRet <= 0) continue
    restEf  = _r2(restEf - quitaEf)
    restRet = _r2(restRet - quitaRet)

    const nueva = { ...c, [campoEf]: _r2(parseFloat(c[campoEf] || 0) - quitaEf) }
    if (esCobrar) nueva.monto_retenido = _r2(parseFloat(c.monto_retenido || 0) - quitaRet)
    const datos = { [campoEf]: nueva[campoEf], estado: estadoCuota(nueva, esCobrar) }
    if (esCobrar) datos.monto_retenido = nueva.monto_retenido
    try { esCobrar ? await updateCuotaCobrar(c.id, datos) : await updateCuotaPagar(c.id, datos) }
    catch (e) { console.warn(`Cuota ${c.numero_cuota} no revertida:`, e.message) }
  }
}

/**
 * Revierte movimiento bancario, cuotas y CxC/CxP. El asiento se devuelve
 * (no se borra aquí) porque la fila lo referencia por FK: quien llama decide
 * si primero borra la fila (Eliminar) o la desvincula (Editar).
 */
async function _revertirEfectosCP(tipo, reg) {
  const avisos = []
  const esCobro = tipo === 'cobro'
  const monto = _r2(reg.monto)
  const ret   = esCobro ? _r2(reg.monto_retencion) : 0

  const { mov, modo } = reg.lote_id ? { mov: null, modo: 'lote' } : await _buscarMovimientoCP(tipo, reg)   // lote: el mov. es del depósito
  if (mov) await _eliminarMovimientoYSaldo(mov)
  else if (reg.banco_id && _cfg.autoMovBanco && !reg.lote_id) avisos.push(modo === 'ambiguo'
    ? 'hay varios movimientos bancarios parecidos: revisa el módulo Bancos'
    : 'no se encontró movimiento bancario')

  // 2026-10-13: lo que se descuenta del documento nunca lo deja por debajo de lo
  // que suman los OTROS cobros/pagos (caso duplicado que no llegó a sumar en la
  // CxC). Las cuotas se desimputan solo por lo que realmente bajó el documento.
  if (esCobro && reg.cxc_id) {
    const cxc = await getCuentaCobrarById(reg.cxc_id)
    if (cxc) {
      const otros = await _sumaOtrosCP(true, reg.cxc_id, reg.id)
      const actC = parseFloat(cxc.monto_cobrado || 0), actR = parseFloat(cxc.monto_retenido || 0)
      const cobrado  = Math.max(0, otros.monto, _r2(actC - monto))
      const retenido = Math.max(0, otros.ret,   _r2(actR - ret))
      const bajaC = Math.max(0, _r2(actC - cobrado)), bajaR = Math.max(0, _r2(actR - retenido))
      if (bajaC < monto - 0.01) avisos.push(`la CxC solo bajó ${formatNumber(bajaC)} (el resto ya no estaba sumado: registro duplicado)`)
      await _refrescarCuotasDoc(true, reg.cxc_id)
      await _desimputarCuotas(_cuotasDe(reg.cxc_id), bajaC, bajaR, true)
      await updateCuentaCobrar(cxc.id, { monto_cobrado: cobrado, monto_retenido: retenido, estado: _estadoCxCCalc(cxc, cobrado, retenido) })
    }
  } else if (!esCobro && reg.cxp_id) {
    const cxp = await getCuentaPagarById(reg.cxp_id)
    if (cxp) {
      const otros = await _sumaOtrosCP(false, reg.cxp_id, reg.id)
      const act = parseFloat(cxp.monto_pagado || 0)
      const pagado = Math.max(0, otros.monto, _r2(act - monto))
      const baja = Math.max(0, _r2(act - pagado))
      if (baja < monto - 0.01) avisos.push(`la CxP solo bajó ${formatNumber(baja)} (el resto ya no estaba sumado: registro duplicado)`)
      await _refrescarCuotasDoc(false, reg.cxp_id)
      await _desimputarCuotas(_cuotasPagarDe(reg.cxp_id), baja, 0, false)
      await updateCuentaPagar(cxp.id, { monto_pagado: pagado, estado: _estadoCxPCalc(cxp, pagado) })
    }
  }

  const asiento = await _buscarAsientoCP(tipo, reg)
  return { avisos, asiento }
}

async function _recargarTrasCambioCP() {
  _refrescarTodo()
  invalidarVarios(['movimientos_banco', 'journal_entries'])
  await Promise.all([cargarCxC(), cargarCxP(), cargarCobrosRecientes(), cargarPagosRecientes(), cargarRetenciones(), precargarRefacturables()])
  calcularKPIs()
}

async function _getRegCP(tipo, id) {
  return tipo === 'cobro' ? await getCobroById(id) : await getPagoProveedorById(id)
}

// ── ELIMINAR ────────────────────────────────────────────────────────────────

// opts.sinConfirm / opts.silencioso: para el borrado masivo de la tabla, que
// ya confirmó una sola vez por todo lo seleccionado y resume al final.
window.eliminarCP = async function(tipo, id, opts = {}) {
  const { sinConfirm = false, silencioso = false } = opts
  try {
    const esCobro = tipo === 'cobro'
    const reg = await _getRegCP(tipo, id)
    if (!reg) { if (silencioso) return { ok: false, error: 'registro no encontrado' }; showToast('Registro no encontrado', 'danger'); return }
    if (reg.lote_id) {
      if (sinConfirm) return await window.deshacerCobroMasivo(reg.lote_id, { sinConfirm: true, silencioso })
      if (confirm(`Este cobro es parte del cobro masivo L${reg.lote_id} (un depósito aplicado a varios documentos).\nSolo se puede deshacer el lote completo.\n\n¿Deshacer el cobro masivo?`)) window.deshacerCobroMasivo(reg.lote_id)
      return
    }

    if (esCobro && reg.medio_pago === 'retencion') {
      if (silencioso) return { ok: false, error: 'es un cobro de retención (CRE): anúlalo desde Retenciones IGV' }
      showToast('Este es un cobro de retención creado por un CRE: anúlalo desde la pestaña "Retenciones IGV" (🧾 Anular CRE).', 'warning', 9000)
      return
    }
    const { mov } = await _buscarMovimientoCP(tipo, reg)
    const extras = []
    if (esCobro && reg.numero_comprobante_retencion) extras.push(`⚠️ Tiene comprobante de retención N° ${reg.numero_comprobante_retencion}.`)
    if (mov?.reconciliado) extras.push('⚠️ El movimiento bancario ya está CONCILIADO.')

    const msg = `¿Eliminar el ${esCobro ? 'cobro' : 'pago'} de ${formatNumber(reg.monto)} del ${fechaDMY(reg.fecha)} (${_nombreContacto(reg.contact_id)})?\n\n`
      + `Se revertirá:\n• ${esCobro ? 'CxC' : 'CxP'}: importe ${esCobro ? 'cobrado' : 'pagado'} y estado\n• Imputación a cuotas`
      + (esCobro && parseFloat(reg.monto_retencion || 0) > 0 ? `\n• Retención IGV de ${formatNumber(reg.monto_retencion)}` : '')
      + `\n• Movimiento bancario y saldo del banco\n• Asiento contable\n\n${extras.join('\n')}\nEsta acción no se puede deshacer.`
    if (!sinConfirm && !confirm(msg)) return

    const { avisos, asiento } = await _revertirEfectosCP(tipo, reg)
    if (!esCobro && reg.medio_pago === 'detraccion') await _desmarcarDetraccion(reg)
    // El CRE vinculado a este cobro queda ANULADO (su PDF se conserva para el rastro)
    if (esCobro) { try { await supabase.from('comprobantes_retencion').update({ estado: 'anulado', anulado_at: new Date().toISOString() }).eq('cobro_id', id).eq('estado', 'registrado') } catch (_) {} }
    const ok = esCobro ? await deleteCobro(id) : await deletePagoProveedor(id)
    if (!ok) throw new Error('Efectos revertidos, pero la fila no se pudo eliminar. NO reintentes: avisa para corregirlo por SQL.')
    await eliminarAdjuntosDe(tipo, id)
    if (asiento?.id) {
      try { await eliminarAsientoContable(asiento.id) }
      catch (e) { avisos.push('asiento no eliminado: ' + e.message) }
    }

    if (silencioso) return { ok: true, avisos }
    window.closeModal?.('modal-detalle-cp')
    showToast(`${esCobro ? 'Cobro' : 'Pago'} eliminado ✅${avisos.length ? ' — ⚠️ ' + avisos.join('; ') : ''}`, avisos.length ? 'warning' : 'success')
    await _recargarTrasCambioCP()
    return { ok: true, avisos }
  } catch (e) {
    console.error('eliminarCP:', e)
    if (silencioso) return { ok: false, error: e.message }
    showToast('Error al eliminar: ' + e.message, 'danger')
    return { ok: false, error: e.message }
  }
}

// ── VER DETALLE ─────────────────────────────────────────────────────────────

let _planCuentasMap = null

window.verDetalleCP = async function(tipo, id) {
  const body = document.getElementById('detalle-cp-body')
  if (!body) return
  const esCobro = tipo === 'cobro'
  document.getElementById('detalle-cp-titulo').textContent = esCobro ? `Detalle del Cobro #${id}` : `Detalle del Pago #${id}`
  document.getElementById('detalle-cp-acciones').innerHTML = `
    <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp')">Cerrar</button>
    <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp'); window.abrirEditarCP('${tipo}', ${id})">✏️ Editar</button>
    <button class="btn btn-danger" onclick="window.eliminarCP('${tipo}', ${id})">✕ Eliminar</button>`
  body.innerHTML = '<p style="text-align:center;">Cargando...</p>'
  window.openModal('modal-detalle-cp')

  try {
    const reg = await _getRegCP(tipo, id)
    if (!reg) { body.innerHTML = '<p>Registro no encontrado.</p>'; return }
    const doc = esCobro
      ? (reg.cxc_id ? await getCuentaCobrarById(reg.cxc_id) : null)
      : (reg.cxp_id ? await getCuentaPagarById(reg.cxp_id) : null)

    if (doc) await _refrescarCuotasDoc(esCobro, doc.id)
    const cuotas = doc ? (esCobro ? _cuotasDe(doc.id) : _cuotasPagarDe(doc.id)) : []

    const [asiento, movRes, adjuntos, delRecibo] = await Promise.all([_buscarAsientoCP(tipo, reg), _buscarMovimientoCP(tipo, reg), getAdjuntos(tipo, reg.id), esCobro ? _cobrosDelRecibo(reg) : []])
    let lineas = []
    if (asiento?.id) {
      lineas = (await getJournalEntryLinesByEntry(asiento.id)) || []
      if (!_planCuentasMap) {
        _planCuentasMap = {}
        ;((await cacheado('plan_cuentas', getAccounts)) || []).forEach(a => { _planCuentasMap[a.id] = a })
      }
    }

    const fila = (k, v) => `<tr><td style="color:var(--text-secondary); width:40%;">${k}</td><td>${v}</td></tr>`
    const saldoDoc = doc ? (esCobro ? _saldoCxC(doc) : _saldoCxP(doc)) : 0
    const mov = movRes.mov

    body.innerHTML = `
      <h4 style="margin:0 0 6px;">Datos del ${esCobro ? 'cobro' : 'pago'}</h4>
      <table class="table-compact" style="width:100%;">
        ${esCobro ? fila('N° Recibo', _esc(reg.numero_recibo || '—')) : ''}
        ${fila('Fecha', fechaDMY(reg.fecha))}
        ${fila(esCobro ? 'Cliente' : 'Proveedor', _esc(_nombreContacto(reg.contact_id)))}
        ${fila('Monto', `<b>${_fm(reg.monto, reg.moneda)}</b>${mov && _monCod(_bancosMap[mov.banco_id]?.moneda) !== _monCod(reg.moneda) ? `<span class="mon-sub">Entró a la cuenta: ${_fm(mov.monto, _bancosMap[mov.banco_id]?.moneda)} (T.C. ${reg.tipo_cambio ?? '—'})</span>` : ''}`)}
        ${esCobro ? fila('Retención IGV', parseFloat(reg.monto_retencion || 0) > 0 ? _fm(reg.monto_retencion, reg.moneda) : '—') : ''}
        ${esCobro && reg.numero_comprobante_retencion ? fila('Comprobante retención', _esc(reg.numero_comprobante_retencion)) : ''}
        ${fila('Tipo de cambio', reg.tipo_cambio ?? '—')}
        ${fila('Medio de pago', reg.medio_pago || '—')}
        ${fila('Banco', _esc(_bancosMap[reg.banco_id]?.nombre || '—'))}
        ${fila('Referencia / N° operación', _esc(reg.referencia || reg.numero_operacion || '—'))}
        ${fila('Observaciones', _esc(reg.observaciones || '—'))}
        ${fila('Registrado', reg.created_at ? new Date(reg.created_at).toLocaleString('es-PE') : '—')}
      </table>

      ${esCobro ? _htmlSeccionRecibo(reg, delRecibo) : ''}
      ${esCobro && reg.lote_id ? `<div id="cp-lote-sec" data-lote="${reg.lote_id}"></div>` : ''}

      <h4 style="margin:16px 0 6px;">Documento ${esCobro ? 'CxC' : 'CxP'}</h4>
      ${doc ? `<table class="table-compact" style="width:100%;">
        ${fila('Comprobante', _esc(_descDocCP(doc)))}
        ${fila('Total', _fm(doc.monto_total, doc.moneda))}
        ${fila(esCobro ? 'Cobrado' : 'Pagado', _fm(esCobro ? doc.monto_cobrado : doc.monto_pagado, doc.moneda))}
        ${esCobro ? fila('Retenido', _fm(doc.monto_retenido || 0, doc.moneda)) : ''}
        ${fila('Saldo', `<b>${_fm(saldoDoc, doc.moneda)}</b>`)}
        ${fila('Estado', doc.estado || '—')}
      </table>` : '<p style="color:var(--text-secondary);">Sin documento vinculado.</p>'}

      ${cuotas.length ? `<h4 style="margin:16px 0 6px;">Cuotas del documento</h4>
      <table class="table-compact" style="width:100%;">
        <thead><tr><th>N°</th><th>Vence</th><th style="text-align:right;">Monto (${_monCod(doc?.moneda)})</th><th style="text-align:right;">${esCobro ? 'Cobrado' : 'Pagado'} (${_monCod(doc?.moneda)})</th>${esCobro ? `<th style="text-align:right;">Retenido (${_monCod(doc?.moneda)})</th>` : ''}<th style="text-align:right;">Saldo (${_monCod(doc?.moneda)})</th><th>Estado</th></tr></thead>
        <tbody>${cuotas.map(q => `<tr><td>${q.numero_cuota}</td><td>${fechaDMY(q.fecha_vencimiento)}</td>
          <td style="text-align:right;">${formatNumber(q.monto)}</td>
          <td style="text-align:right;">${formatNumber(esCobro ? q.monto_cobrado : q.monto_pagado)}</td>
          ${esCobro ? `<td style="text-align:right;">${formatNumber(q.monto_retenido || 0)}</td>` : ''}
          <td style="text-align:right;">${formatNumber(saldoCuota(q))}</td><td>${q.estado}</td></tr>`).join('')}</tbody>
      </table>` : ''}

      <h4 style="margin:16px 0 6px;">Asiento contable</h4>
      ${asiento?.id ? `<p style="margin:0 0 6px;"><b>${_esc(asiento.numero_asiento || '')}</b> — ${_esc(asiento.descripcion || '')}</p>
      <table class="table-compact" style="width:100%;">
        <thead><tr><th>Cuenta</th><th style="text-align:right;">Debe (PEN)</th><th style="text-align:right;">Haber (PEN)</th></tr></thead>
        <tbody>${lineas.map(l => { const a = _planCuentasMap?.[l.account_id]; return `<tr>
          <td>${_esc(a ? `${a.codigo} ${a.nombre}` : (l.descripcion || l.account_id))}</td>
          <td style="text-align:right;">${parseFloat(l.debe || 0) ? formatNumber(l.debe) : ''}</td>
          <td style="text-align:right;">${parseFloat(l.haber || 0) ? formatNumber(l.haber) : ''}</td></tr>` }).join('')}</tbody>
      </table>` : '<p style="color:var(--text-secondary);">Sin asiento generado.</p>'}

      <h4 style="margin:16px 0 6px;">Movimiento bancario</h4>
      ${mov ? `<table class="table-compact" style="width:100%;">
        ${fila('N° Registro', `<b>${_numMB(mov.id)}</b>`)}
        ${fila('Cuenta', _esc(_bancosMap[mov.banco_id]?.nombre || mov.banco_id))}
        ${fila('Concepto', _esc(mov.concepto))}
        ${fila('Monto', `${mov.tipo} ${_fm(mov.monto, _bancosMap[mov.banco_id]?.moneda)}`)}
        ${fila('Saldo posterior', mov.saldo_posterior != null ? _fm(mov.saldo_posterior, _bancosMap[mov.banco_id]?.moneda) : '—')}
        ${fila('Conciliado', mov.reconciliado ? 'Sí' : 'No')}
        ${fila('Vínculo', movRes.modo === 'vinculado' ? 'Directo' : 'Por coincidencia (registro antiguo)')}
      </table>` : `<p style="color:var(--text-secondary);">${movRes.modo === 'ambiguo' ? 'Varios movimientos coinciden: revisa Bancos.' : 'Sin movimiento bancario.'}</p>`}`

    // ── Vista por pestañas (2026-10-27) ──
    const monB = _bancosMap[mov?.banco_id || reg.banco_id]?.moneda
    const otraMon = mov && _monCod(monB) !== _monCod(reg.moneda)
    const cab = `<div class="dt-res dt-res-adj">
        <div class="dt-res-info">
          <div class="dt-res-monto">
            <div class="dt-k" style="text-align:right;">Monto</div>
            <div class="dt-big">${_fm(reg.monto, reg.moneda)}</div>
            ${otraMon ? `<div class="dt-sub" style="text-align:right;">Entró: ${_fm(mov.monto, monB)} · T.C. ${reg.tipo_cambio ?? '—'}</div>` : ''}
            ${esCobro && parseFloat(reg.monto_retencion || 0) > 0 ? `<div class="dt-sub" style="text-align:right;">+ Ret. ${_fm(reg.monto_retencion, reg.moneda)}</div>` : ''}
          </div>
          <div class="dt-k">${esCobro ? 'Cliente' : 'Proveedor'}${doc ? ` · ${_esc(_descDocCP(doc))}` : ''}${esCobro && reg.numero_recibo ? ` · Recibo ${_esc(reg.numero_recibo)}` : ''}</div>
          <div class="dt-nom">${_esc(_nombreContacto(reg.contact_id))}</div>
          <div class="dt-sub">${fechaDMY(reg.fecha)} · ${_esc(reg.medio_pago || '—')} · ${_esc(_bancosMap[reg.banco_id]?.nombre || 'sin cuenta')}${reg.referencia || reg.numero_operacion ? ` · Op. ${_esc(reg.referencia || reg.numero_operacion)}` : ''}</div>
          <div class="dt-ins-fila">
            ${asiento?.id ? dtInsignia(`Asiento ${_esc(asiento.numero_asiento || '')}`, true, 'Asiento') : (ASIENTOS_COBRANZAS ? dtInsignia('Sin asiento', false, 'Asiento') : '')}
            ${dtInsignia(mov ? `Banco ${_numMB(mov.id)}` : 'Sin mov. bancario', !!mov || !reg.banco_id, 'Banco')}
            ${adjuntos.length ? '' : dtInsignia('Sin archivos', false)}
            ${doc ? dtInsignia(`Saldo doc. ${_monCod(doc.moneda)} ${formatNumber(Math.max(0, saldoDoc))}`, saldoDoc <= 0.01, 'Documento') : ''}
          </div>
        </div>
        ${_htmlAdjCabecera(adjuntos)}
      </div>`
    tabularDetalle(body, {
      cabecera: cab, primerTab: [esCobro ? '💵' : '💸', esCobro ? 'Cobro' : 'Pago'],
      mapa: { 'Recibo': ['🧾', 'Recibo'], 'Documento': ['📄', 'Documento'], 'Asiento': ['📒', 'Asiento'], 'Movimiento': ['🏦', 'Banco'] },
      unir: ['Cuotas'],
    })
    body.insertAdjacentHTML('afterbegin', '<div class="dc-host"></div>')
    montarConexiones(body.firstElementChild, tipo, id)
  } catch (e) {
    console.error('verDetalleCP:', e)
    body.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>`
  }
}

// ── EDITAR ──────────────────────────────────────────────────────────────────

let _edicionCP = null   // { tipo, reg, doc }

window.abrirEditarCP = async function(tipo, id) {
  try {
    const esCobro = tipo === 'cobro'
    const reg = await _getRegCP(tipo, id)
    if (!reg) { showToast('Registro no encontrado', 'danger'); return }
    if (reg.lote_id) { showToast(`Cobro del lote masivo L${reg.lote_id}: para cambiarlo, deshaz el lote (Ver detalle) y regístralo de nuevo.`, 'warning', 7000); return }
    if (esCobro && reg.medio_pago === 'retencion') { showToast('Es un cobro de retención creado por un CRE: se corrige anulando el CRE en "Retenciones IGV" y registrándolo de nuevo.', 'warning', 8000); return }
    const doc = esCobro
      ? (reg.cxc_id ? await getCuentaCobrarById(reg.cxc_id) : null)
      : (reg.cxp_id ? await getCuentaPagarById(reg.cxp_id) : null)
    _edicionCP = { tipo, reg, doc }

    const $ = i => document.getElementById(i)
    $('ecp-titulo').textContent = esCobro ? `Editar Cobro #${id}` : `Editar Pago #${id}`
    $('ecpFecha').value      = reg.fecha || ''
    $('ecpMonto').value      = reg.monto
    $('ecpRetencion').value  = reg.monto_retencion || 0
    $('ecpTC').value         = reg.tipo_cambio ?? 1
    // Ley T.C. ↔ fecha: al cambiar la fecha del cobro/pago se trae el T.C. del día
    vincularTCaFecha({ fecha: 'ecpFecha', tc: 'ecpTC', lado: () => _edicionCP?.tipo === 'pago' ? 'compra' : 'venta' })
    $('ecpReferencia').value = reg.referencia || ''
    $('ecpNumeroRecibo').value = reg.numero_recibo || ''
    $('ecpObs').value        = reg.observaciones || ''
    $('ecpMedio').innerHTML  = _MEDIOS_CP[tipo].map(([v, t]) => `<option value="${v}">${t}</option>`).join('')
    $('ecpMedio').value      = reg.medio_pago || 'transferencia'
    // Se conserva la cuenta ya guardada aunque sea caja: si desapareciera, el
    // select caería en otra opción y al guardar movería el registro de cuenta.
    $('ecpBanco').innerHTML  = '<option value="">-- Sin banco --</option>' + cuentasParaCobroPago(_bancos, reg.banco_id).map(b =>
      `<option value="${b.id}">${_esc(b.nombre)} — ${_esc(b.numero_cuenta || '')} (${b.moneda || ''})</option>`).join('')
    $('ecpBanco').value      = reg.banco_id || ''
    document.querySelectorAll('.ecp-solo-cobro').forEach(el => { el.style.display = esCobro ? '' : 'none' })
    $('ecp-sec-datos').textContent = esCobro ? 'Datos del cobro' : 'Datos del pago'
    $('ecp-lbl-banco').textContent = esCobro ? 'Banco destino' : 'Banco origen'
    const monDoc = doc?.moneda || reg.moneda || 'PEN'
    $('ecpMonDoc').textContent = monDoc; $('ecpMonDoc').className = `mon mon-${monDoc.toLowerCase()}`
    $('ecpMonRet').textContent = monDoc; $('ecpMonRet').className = `mon mon-${monDoc.toLowerCase()}`
    // Divulgación progresiva: la retención solo si el cliente es agente o el cobro ya la tiene
    const conRet = esCobro && (!!_contactsMap[reg.contact_id]?.sujeto_retencion || _r2(reg.monto_retencion) > 0)
    $('ecp-ret-group').style.display = conRet ? '' : 'none'
    $('ecp-cre').style.display = 'none'
    if (conRet) _pintarCREdeCobro(reg)
    $('ecpArchivo').value = ''
    _adjPendientes.ecp = []; _pintarAdjPendientes('ecp')
    $('ecp-adjunto').innerHTML = _htmlAdjuntos(tipo, reg.id, await getAdjuntos(tipo, reg.id), true)

    const disponible = doc ? _r2((esCobro ? _saldoCxC(doc) : _saldoCxP(doc)) + _r2(reg.monto) + (esCobro ? _r2(reg.monto_retencion) : 0)) : null
    _edicionCP.disponible = disponible
    $('ecp-info').innerHTML = doc
      ? _cardDocCP(doc, esCobro, _r2(esCobro ? _saldoCxC(doc) : _saldoCxP(doc)))
        + `<div style="font-size:0.82rem; margin-top:4px;">Máximo aplicable (saldo + este ${esCobro ? 'cobro' : 'pago'}): <b>${_fm(disponible, doc.moneda || 'PEN')}</b></div>`
      : '<span style="color:var(--text-secondary);">Sin documento vinculado.</span>'
    window._ecpResumen()
    window.openModal('modal-editar-cp')
  } catch (e) {
    console.error('abrirEditarCP:', e)
    showToast('Error: ' + e.message, 'danger')
  }
}

/** CRE del cobro (solo lectura): el N° se registra con su PDF en "🧾 Registrar CRE", no a mano. */
async function _pintarCREdeCobro(reg) {
  const box = document.getElementById('ecp-cre'); if (!box) return
  let cre = null
  try { const { data } = await supabase.from('comprobantes_retencion').select('*').eq('cobro_id', reg.id).eq('estado', 'registrado').maybeSingle(); cre = data } catch (_) {}
  const est = 'display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 12px; border-radius:var(--radius-md); font-size:0.85rem;'
  if (cre) box.innerHTML = `<div style="${est} background:rgba(16,185,129,.10); border:1px solid rgba(16,185,129,.4);">🧾 <b>CRE ${_esc(cre.serie)}-${cre.numero}</b> · ${fechaDMY(cre.fecha_emision)} · S/ ${formatNumber(cre.retencion_pen)}
      <button type="button" class="btn btn-small btn-secondary" onclick="window.verPdfCRE(${cre.id})">📄 Ver PDF</button></div>`
  else if (_r2(reg.monto_retencion) > 0) box.innerHTML = `<div style="${est} background:rgba(245,158,11,.08); border:1px solid var(--color-warning);">⚠ Retención sin comprobante (CRE)${reg.numero_comprobante_retencion ? ` · N° anotado: ${_esc(reg.numero_comprobante_retencion)}` : ''}
      <button type="button" class="btn btn-small btn-primary" onclick="window.closeModal('modal-editar-cp'); window.abrirRegistrarCRE({ cobroId: ${reg.id} })">🧾 Registrar CRE</button></div>`
  else box.innerHTML = ''
  box.style.display = box.innerHTML ? '' : 'none'
}

/** Resumen en vivo del Editar: entra/sale del banco · se aplica al documento · saldo después. */
window._ecpResumen = function () {
  const e = _edicionCP, box = document.getElementById('ecp-resumen')
  if (!e || !box) return
  const $ = i => document.getElementById(i)
  const esCobro = e.tipo === 'cobro'
  const monDoc = e.doc?.moneda || e.reg.moneda || 'PEN'
  const monto = _r2($('ecpMonto').value), ret = esCobro ? _r2($('ecpRetencion').value) : 0
  const bancoId = parseInt($('ecpBanco').value || 0) || null
  const monBanco = (bancoId && _monedaBanco(bancoId)) || monDoc
  const banco = _r2(_convMoneda(monto, monDoc, monBanco, $('ecpTC').value))
  const queda = e.disponible == null ? null : _r2(e.disponible - monto - ret)
  const celda = (lbl, val, color = 'var(--text-primary)') => `<div><div style="font-size:11px; color:var(--text-secondary);">${lbl}</div><div style="font-size:16px; font-weight:600; color:${color};">${val}</div></div>`
  box.innerHTML = celda(bancoId ? (esCobro ? 'Entra al banco' : 'Sale del banco') : 'Sin banco', bancoId ? _fm(banco, monBanco) : '—')
    + celda(esCobro ? 'Se aplica a la factura' : 'Se aplica al documento', `${_fm(monto + ret, monDoc)}${ret ? ` <small style="font-size:11px;">(incl. ret. ${formatNumber(ret)})</small>` : ''}`)
    + celda('Saldo después', queda == null ? '—' : _fm(queda, monDoc), queda == null ? undefined : (queda < -0.01 ? 'var(--color-danger)' : (queda <= 0.01 ? 'var(--color-success)' : 'var(--color-warning)')))
}

/** ⟳ Del día: T.C. de la fecha del cobro (venta) o del pago (compra). */
window._ecpTCDia = async function (btn) {
  const $ = i => document.getElementById(i)
  const f = $('ecpFecha').value; if (!f) { showToast('Ingresa la fecha', 'warning'); return }
  const lado = _edicionCP?.tipo === 'pago' ? 'compra' : 'venta'
  const txt = btn?.textContent; if (btn) { btn.disabled = true; btn.textContent = '…' }
  const v = await window.tcDelDia?.(f, lado)
  if (btn) { btn.disabled = false; btn.textContent = txt }
  if (v) { $('ecpTC').value = v; marcarTC($('ecpTC'), true, `T.C. ${lado} SUNAT del ${fechaDMY(f)}`) }
  else { marcarTC($('ecpTC'), false, `No hay T.C. registrado para el ${fechaDMY(f)}`); showToast(`No hay T.C. registrado para el ${fechaDMY(f)}`, 'warning') }
  window._ecpResumen()
}

window.guardarEdicionCP = async function() {
  if (!_edicionCP) return
  const { tipo } = _edicionCP
  const esCobro = tipo === 'cobro'
  const $ = i => document.getElementById(i)
  try {
    // Releer: el registro pudo cambiar desde que se abrió el modal.
    const reg = await _getRegCP(tipo, _edicionCP.reg.id)
    if (!reg) { showToast('El registro ya no existe', 'danger'); return }

    const nuevo = {
      fecha:        $('ecpFecha').value,
      monto:        _r2($('ecpMonto').value),
      medio_pago:   $('ecpMedio').value,
      banco_id:     $('ecpBanco').value ? parseInt($('ecpBanco').value) : null,
      tipo_cambio:  parseFloat($('ecpTC').value || 1),
      referencia:   $('ecpReferencia').value.trim() || null,
      numero_operacion: $('ecpReferencia').value.trim() || null,
      observaciones: $('ecpObs').value.trim() || null
    }
    if (esCobro) {
      nuevo.monto_retencion = _r2($('ecpRetencion').value)
      nuevo.numero_recibo = $('ecpNumeroRecibo').value.trim() || null
      if (!_reciboValidoParaCliente(nuevo.numero_recibo, reg.contact_id, reg.id)) return
    }
    if (!nuevo.fecha)      { showToast('Ingresa la fecha', 'warning'); return }
    if (nuevo.monto <= 0)  { showToast('El monto debe ser mayor a 0', 'warning'); return }
    if (esCobro && nuevo.monto_retencion < 0) { showToast('La retención no puede ser negativa', 'warning'); return }

    // ¿Cambió algo que afecta dinero/contabilidad? → revertir + re-aplicar.
    nuevo.tipo_cambio = Math.round((parseFloat(nuevo.tipo_cambio) || 1) * 1e8) / 1e8
    // Asiento generado antes del 2026-10-03 (documento en USD sin importe en
    // moneda extranjera) → se regenera aunque no cambies nada, para pasarlo a soles.
    const asientoViejo = await _asientoSinME(reg)
    const cambioMonetario = nuevo.fecha !== reg.fecha
      || nuevo.monto !== _r2(reg.monto)
      || (nuevo.banco_id || null) !== (reg.banco_id || null)
      || nuevo.medio_pago !== reg.medio_pago
      || Math.abs(nuevo.tipo_cambio - (parseFloat(reg.tipo_cambio) || 1)) > 1e-9
      || (esCobro && nuevo.monto_retencion !== _r2(reg.monto_retencion))
      || asientoViejo

    await _subirAdjuntosPendientes('ecp', tipo, reg.id)

    if (!cambioMonetario) {
      const r = esCobro ? await updateCobro(reg.id, nuevo) : await updatePagoProveedor(reg.id, nuevo)
      if (!r) throw new Error('No se pudo actualizar')
      window.closeModal('modal-editar-cp')
      showToast('Datos actualizados ✅', 'success')
      await _recargarTrasCambioCP()
      return
    }

    // Validación contra el saldo del documento (sumando lo que este registro ya aplicaba).
    const docId = esCobro ? reg.cxc_id : reg.cxp_id
    if (docId) {
      const doc = esCobro ? await getCuentaCobrarById(docId) : await getCuentaPagarById(docId)
      const disponible = _r2((esCobro ? _saldoCxC(doc) : _saldoCxP(doc)) + _r2(reg.monto) + (esCobro ? _r2(reg.monto_retencion) : 0))
      const aplica = nuevo.monto + (esCobro ? nuevo.monto_retencion : 0)
      if (aplica > disponible + 0.01) {
        showToast(`El nuevo importe (${formatNumber(aplica)}) supera lo disponible (${formatNumber(disponible)})`, 'warning')
        return
      }
    }

    if (!confirm('Este cambio afecta importes/banco/fecha.\n\nSe revertirán el asiento, el movimiento bancario, la CxC/CxP y las cuotas, y se volverán a generar con los nuevos datos.\n\n¿Continuar?')) return

    // 1) Revertir efectos (mov. banco, cuotas, CxC/CxP)
    const { avisos, asiento } = await _revertirEfectosCP(tipo, reg)
    // 2) Desvincular y borrar el asiento anterior
    const desvinc = esCobro ? await updateCobro(reg.id, { asiento_id: null }) : await updatePagoProveedor(reg.id, { asiento_id: null })
    if (!desvinc) avisos.push('no se pudo desvincular el asiento anterior')
    if (asiento?.id) {
      try { await eliminarAsientoContable(asiento.id) }
      catch (e) { avisos.push('asiento anterior no eliminado: ' + e.message) }
    }
    // 3) Guardar nuevos datos en la misma fila
    const actualizado = esCobro ? await updateCobro(reg.id, nuevo) : await updatePagoProveedor(reg.id, nuevo)
    if (!actualizado) throw new Error('Efectos revertidos pero la fila no se actualizó. Revisa el registro antes de reintentar.')
    const regNuevo = { ...reg, ...nuevo }

    // 4) Re-aplicar con el documento fresco
    if (docId) {
      const docFresco = esCobro ? await getCuentaCobrarById(docId) : await getCuentaPagarById(docId)
      if (esCobro) await _aplicarEfectosCobro(regNuevo, docFresco)
      else         await _aplicarEfectosPago(regNuevo, docFresco)
    }

    window.closeModal('modal-editar-cp')
    showToast(`${esCobro ? 'Cobro' : 'Pago'} actualizado ✅${avisos.length ? ' — ⚠️ ' + avisos.join('; ') : ''}`, avisos.length ? 'warning' : 'success')
    await _recargarTrasCambioCP()
  } catch (e) {
    console.error('guardarEdicionCP:', e)
    showToast('Error al editar: ' + e.message, 'danger')
  }
}

// ============================================================================
// ACCIONES EN LAS TABLAS CxC / CxP (2026-09-30)
// ============================================================================
// Cada fila es un DOCUMENTO que puede tener 0, 1 o varios cobros/pagos:
//  👁 Ver detalle → documento + lista de sus cobros/pagos (cada uno con 👁 ✏️ ✕).
//  ✏️ / ✕ → si hay 1 solo cobro/pago actúa directo; si hay varios abre el
//           detalle para elegir cuál; si no hay ninguno, avisa.

function _movsDeDoc(tipoDoc, docId) {
  return tipoDoc === 'cxc'
    ? _cobrosList.filter(c => Number(c.cxc_id) === Number(docId))
    : _pagosList.filter(p => Number(p.cxp_id) === Number(docId))
}

function _letrasDeDoc(tipoDoc, docId) {
  return (_letrasCache || []).filter(l => tipoDoc === 'cxc'
    ? l.tipo === 'emitida' && Number(l.cxc_id) === Number(docId)
    : l.tipo === 'recibida' && Number(l.cxp_id) === Number(docId))
}

function _botonesDocCP(tipoDoc, docId) {
  const n = _movsDeDoc(tipoDoc, docId).length + _letrasDeDoc(tipoDoc, docId).length
  const nombre = tipoDoc === 'cxc' ? 'cobro' : 'pago'
  const dis = n ? '' : `disabled title="Sin ${nombre}s ni letras registrados"`
  return `<button class="btn btn-small btn-secondary" title="Ver detalle" onclick="window.accionDocCP('${tipoDoc}', ${docId}, 'ver')">👁</button>
    <button class="btn btn-small btn-secondary" ${dis || `title="Editar ${nombre}"`} onclick="window.accionDocCP('${tipoDoc}', ${docId}, 'editar')">✏️</button>
    <button class="btn btn-small btn-danger" ${dis || `title="Eliminar ${nombre}"`} onclick="window.accionDocCP('${tipoDoc}', ${docId}, 'eliminar')">✕</button>`
}

// ── Menú ⋮ por fila de CxC / CxP (2026-10-07) ─────────────────────────────
// Agrupa en un solo menú: Cobrar/Pagar · Ver detalle · Editar/Eliminar el
// cobro o pago · Canjear en letras · Eliminar el documento. Esta última solo
// para documentos SIN venta/compra vinculada (apertura o manuales) y sin
// cobros/pagos/letras — p. ej. la CxC de apertura duplicada de una factura
// que luego se importó como venta.
function _menuDocCP(tipoDoc, doc) {
  const esCxC = tipoDoc === 'cxc'
  const nMov = _movsDeDoc(tipoDoc, doc.id).length, nLet = _letrasDeDoc(tipoDoc, doc.id).length
  const pendiente = esCxC ? doc.estado !== 'cobrado' && doc.estado !== 'anulado' : doc.estado !== 'pagado' && doc.estado !== 'anulado'
  const nombre = esCxC ? 'cobro' : 'pago'
  const vinculado = esCxC ? doc.venta_id : doc.compra_id
  return menuAccionesFila([
    pendiente && { label: esCxC ? 'Cobrar' : 'Pagar', icono: '💵', onclick: `window.${esCxC ? 'irARegistrarCobro' : 'irARegistrarPago'}(${doc.id})` },
    { label: 'Ver detalle', icono: '👁', onclick: `window.accionDocCP('${tipoDoc}', ${doc.id}, 'ver')` },
    pendiente && { label: 'Canjear en letras', icono: '🔁', onclick: `window.canjearDocEnLetras('${tipoDoc}', ${doc.id})` },
    // Solo notas de venta (serie NV01) con saldo (2026-12-12)
    pendiente && esCxC && esRefacturableSync({ cxcId: doc.id }) && { label: 'Refacturar (emitir factura que la cancela)', icono: '🔄', onclick: `window.refacturarDocumento('nv', ${doc.id})` },
    esCxC && _contactsMap[doc.contact_id]?.sujeto_retencion && { label: 'Registrar comprobante de retención', icono: '🧾', onclick: `window.abrirRegistrarCRE({ cxcId: ${doc.id} })` },
    (nMov + nLet) > 0 && { separador: true },
    (nMov + nLet) > 0 && { label: `Editar ${nombre}${nLet ? '/letra' : ''}`, icono: '✏️', onclick: `window.accionDocCP('${tipoDoc}', ${doc.id}, 'editar')` },
    (nMov + nLet) > 0 && { label: `Eliminar ${nombre}${nLet ? '/letra' : ''}`, icono: '✕', peligro: true, onclick: `window.accionDocCP('${tipoDoc}', ${doc.id}, 'eliminar')` },
    !vinculado && { separador: true },
    !vinculado && { label: `Eliminar ${esCxC ? 'cuenta por cobrar' : 'cuenta por pagar'}`, icono: '🗑', peligro: true, onclick: `window.eliminarDocCP('${tipoDoc}', ${doc.id})` }
  ])
}

window.eliminarDocCP = async function (tipoDoc, docId) {
  const esCxC = tipoDoc === 'cxc'
  const doc = (esCxC ? _cxcList : _cxpList).find(d => d.id === docId)
  if (!doc) { showToast('Documento no encontrado', 'danger'); return }
  if (esCxC ? doc.venta_id : doc.compra_id) {
    showToast(`Esta ${esCxC ? 'CxC está vinculada a una venta' : 'CxP está vinculada a una compra'}: se elimina desde ${esCxC ? 'Ventas' : 'Compras'}`, 'warning'); return
  }
  const nMov = _movsDeDoc(tipoDoc, docId).length, nLet = _letrasDeDoc(tipoDoc, docId).length
  if (nMov || nLet) {
    showToast(`Tiene ${nMov} ${esCxC ? 'cobro' : 'pago'}(s) y ${nLet} letra(s): elimínalos primero desde 👁 Ver detalle`, 'warning'); return
  }
  if (doc.asiento_id) { showToast('Tiene asiento contable vinculado: revísalo en Contabilidad antes de eliminar', 'warning'); return }
  await (esCxC ? _cargarCuotas() : _cargarCuotasPagar())
  const cuotas = esCxC ? _cuotasDe(docId) : _cuotasPagarDe(docId)
  if (cuotas.some(q => parseFloat(q.monto_canjeado || 0) > 0 || parseFloat((esCxC ? q.monto_cobrado : q.monto_pagado) || 0) > 0)) {
    showToast('Alguna cuota ya tiene cobros/pagos o canjes aplicados: no se puede eliminar', 'warning'); return
  }
  if (!confirm(`¿Eliminar la ${esCxC ? 'cuenta por cobrar' : 'cuenta por pagar'} ${_descDocCP(doc)}?\n\n${_nombreContacto(doc.contact_id)} — ${doc.moneda || 'PEN'} ${formatNumber(doc.monto_total)}\n(sin venta/compra vinculada, sin ${esCxC ? 'cobros' : 'pagos'} ni letras${cuotas.length ? `; se borran sus ${cuotas.length} cuota(s)` : ''})\n\nEsta acción no se puede deshacer.`)) return
  try {
    for (const q of cuotas) {
      const ok = await (esCxC ? deleteCuotaCobrar(q.id) : deleteCuotaPagar(q.id))
      if (!ok) throw new Error(`no se pudo borrar la cuota ${q.numero_cuota}`)
    }
    const ok = await (esCxC ? deleteCuentaCobrar(docId) : deleteCuentaPagar(docId))
    if (!ok) throw new Error('no se pudo eliminar el documento (¿permisos/RLS o referencias?)')
    invalidarVarios([esCxC ? 'cuentas_cobrar' : 'cuentas_pagar', esCxC ? 'cuotas_cobrar' : 'cuotas_pagar'])
    showToast(`${esCxC ? 'CxC' : 'CxP'} ${_descDocCP(doc)} eliminada ✅`, 'success')
    if (esCxC) { _cuotasCache = _cuotasCache.filter(q => q.cxc_id !== docId); await cargarCxC() }
    else { _cuotasPagarCache = _cuotasPagarCache.filter(q => q.cxp_id !== docId); await cargarCxP() }
  } catch (e) {
    console.error('eliminarDocCP:', e)
    showToast('Error al eliminar: ' + e.message, 'danger')
  }
}

// Canjear en letras desde la fila: abre "Nueva Letra" con el tipo correcto y
// el selector de cuota filtrado a ESTE documento (primera cuota con saldo).
window.canjearDocEnLetras = async function (tipoDoc, docId) {
  const esCxC = tipoDoc === 'cxc'
  await window.abrirModalNuevaLetra()
  const tipoSel = document.getElementById('letTipo')
  tipoSel.value = esCxC ? 'emitida' : 'recibida'
  window.onCambiarTipoLetra()
  await _refrescarCuotasDoc(esCxC, docId)
  window.onCambiarTipoLetra()
  const sel = document.getElementById('letCuota')
  const cuotasDoc = new Set((esCxC ? _cuotasDe(docId) : _cuotasPagarDe(docId)).filter(q => saldoCuota(q) > 0.01).map(q => String(q.id)))
  ;[...sel.options].forEach(o => { if (o.value && !cuotasDoc.has(o.value)) o.remove() })
  if (!cuotasDoc.size) {
    document.getElementById('letCuotaAviso').textContent = '⚠ Este documento no tiene cuotas con saldo: revisa su cronograma (👁 Ver detalle) antes de canjear.'
    return
  }
  sel.value = [...cuotasDoc][0]
  try { refrescarBuscador('letCuota') } catch (_) {}
  window.onCambiarCuotaLetra()
}

window.accionDocCP = async function(tipoDoc, docId, accion) {
  const lista = _movsDeDoc(tipoDoc, docId)
  const letras = _letrasDeDoc(tipoDoc, docId)
  const tipo = tipoDoc === 'cxc' ? 'cobro' : 'pago'
  const total = lista.length + letras.length
  if (accion !== 'ver' && total === 0) { showToast(`Este documento no tiene ${tipo}s ni letras registrados`, 'info'); return }
  if (total === 1 && accion === 'editar')   return lista.length ? window.abrirEditarCP(tipo, lista[0].id) : window.abrirEditarLetra(letras[0].id)
  if (total === 1 && accion === 'eliminar') return lista.length ? window.eliminarCP(tipo, lista[0].id) : window.eliminarLetra(letras[0].id)
  if (accion !== 'ver') showToast(`Tiene ${total} registros (${tipo}s/letras): elige cuál en el detalle`, 'info')
  await _verDetalleDocCP(tipoDoc, docId)
}

async function _verDetalleDocCP(tipoDoc, docId) {
  const esCxC = tipoDoc === 'cxc'
  const tipo  = esCxC ? 'cobro' : 'pago'
  const body  = document.getElementById('detalle-cp-body')
  if (!body) return
  body.innerHTML = '<p style="text-align:center;">Cargando...</p>'
  window.openModal('modal-detalle-cp')
  try {
    const doc = esCxC ? await getCuentaCobrarById(docId) : await getCuentaPagarById(docId)
    if (!doc) { body.innerHTML = '<p>Documento no encontrado.</p>'; return }
    const pendiente = esCxC ? _saldoCxC(doc) : _saldoCxP(doc)
    document.getElementById('detalle-cp-titulo').textContent = `${esCxC ? 'CxC' : 'CxP'} ${_descDocCP(doc)}`
    document.getElementById('detalle-cp-acciones').innerHTML = `
      <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp')">Cerrar</button>
      ${pendiente > 0.01 ? `<button class="btn btn-primary" onclick="window.closeModal('modal-detalle-cp'); window.${esCxC ? 'irARegistrarCobro' : 'irARegistrarPago'}(${docId})">${esCxC ? 'Cobrar' : 'Pagar'}</button>` : ''}`

    await _refrescarCuotasDoc(esCxC, docId)
    const cuotas = esCxC ? _cuotasDe(docId) : _cuotasPagarDe(docId)
    const movs = _movsDeDoc(tipoDoc, docId).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.id - b.id)
    const letrasDoc = _letrasDeDoc(tipoDoc, docId).sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)))
    const fila = (k, v) => `<tr><td style="color:var(--text-secondary); width:40%;">${k}</td><td>${v}</td></tr>`
    const aplicadoSinMov = (esCxC ? parseFloat(doc.monto_canjeado || 0) + parseFloat(doc.monto_anticipo_aplicado || 0)
                                  : parseFloat(doc.monto_canjeado || 0) + parseFloat(doc.monto_anticipo_aplicado || 0))

    body.innerHTML = `
      <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.88rem; line-height:1.6;">
        <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${esCxC ? 'Cuenta por cobrar' : 'Cuenta por pagar'}</div>
        <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(_descDocCP(doc))}</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_nombreContacto(doc.contact_id))} · Emisión ${fechaDMY(doc.fecha_emision, '—')} · Vence ${fechaDMY(doc.fecha_vencimiento, '—')}</div>
      </div>
      <table class="table-compact" style="width:100%; margin-top:10px;">
        ${fila('Total', _fm(doc.monto_total, doc.moneda))}
        ${fila(esCxC ? 'Cobrado' : 'Pagado', _fm(esCxC ? doc.monto_cobrado : doc.monto_pagado, doc.moneda))}
        ${esCxC ? fila('Retenido', _fm(doc.monto_retenido || 0, doc.moneda)) : ''}
        ${aplicadoSinMov > 0 ? fila('Anticipo / canje aplicado', _fm(aplicadoSinMov, doc.moneda)) : ''}
        ${fila('Pendiente', `<b>${_fm(pendiente, doc.moneda)}</b>`)}
        ${fila('Estado', doc.estado || '—')}
      </table>

      <h4 style="margin:16px 0 6px;">${esCxC ? 'Cobros' : 'Pagos'} registrados (${movs.length})</h4>
      ${movs.length ? `<div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; margin:0;">
          <thead><tr style="background:var(--bg-secondary);">${esCxC ? '<th>N° Recibo</th>' : ''}<th>Fecha</th><th style="text-align:right;">Monto (${_monCod(doc.moneda)})</th>${esCxC ? `<th style="text-align:right;">Retención (${_monCod(doc.moneda)})</th>` : ''}<th>Medio</th><th>Banco</th><th>Referencia</th><th></th></tr></thead>
          <tbody>${movs.map(m => `<tr style="border-top:1px solid var(--border-color);">
            ${esCxC ? `<td>${_esc(m.numero_recibo || '—')}</td>` : ''}<td>${fechaDMY(m.fecha)}</td><td style="text-align:right;">${formatNumber(m.monto)}</td>
            ${esCxC ? `<td style="text-align:right;">${parseFloat(m.monto_retencion || 0) > 0 ? formatNumber(m.monto_retencion) : '—'}</td>` : ''}
            <td>${m.medio_pago || '—'}</td><td>${_esc(_bancosMap[m.banco_id]?.nombre || '—')}</td><td>${_esc(m.referencia || '—')}</td>
            <td style="white-space:nowrap;">${_botonesCP(tipo, m.id)}</td></tr>`).join('')}</tbody>
        </table></div>`
      : `<p style="color:var(--text-secondary);">Sin ${tipo}s registrados.${(esCxC ? doc.estado === 'cobrado' : doc.estado === 'pagado') && aplicadoSinMov < 0.01 ? ` ⚠️ Figura como ${doc.estado} sin ${tipo}s: revisar el origen del estado.` : ''}</p>`}

      ${letrasDoc.length ? `<h4 style="margin:16px 0 6px;">Letras (canje) (${letrasDoc.length})</h4>
      <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; margin:0;">
          <thead><tr style="background:var(--bg-secondary);"><th>N° Letra</th><th>Vence</th><th style="text-align:right;">Monto (${_monCod(doc.moneda)})</th><th>Estado</th><th></th></tr></thead>
          <tbody>${letrasDoc.map(l => `<tr style="border-top:1px solid var(--border-color);">
            <td>${_esc(l.numero_letra)}</td><td>${fechaDMY(l.fecha_vencimiento)}</td><td style="text-align:right;">${formatNumber(l.monto)}</td><td>${l.estado}</td>
            <td style="white-space:nowrap;">${_botonesLetra(l.id)}</td></tr>`).join('')}</tbody>
        </table></div>` : ''}

      ${cuotas.length ? `<h4 style="margin:16px 0 6px;">Cuotas</h4>
      <table class="table-compact" style="width:100%;">
        <thead><tr><th>N°</th><th>Vence</th><th style="text-align:right;">Monto (${_monCod(doc.moneda)})</th><th style="text-align:right;">Saldo (${_monCod(doc.moneda)})</th><th>Estado</th><th></th></tr></thead>
        <tbody>${cuotas.map(q => `<tr><td>${q.numero_cuota}</td><td>${fechaDMY(q.fecha_vencimiento)}</td><td style="text-align:right;">${formatNumber(q.monto)}</td><td style="text-align:right;">${formatNumber(saldoCuota(q))}</td><td>${q.estado}</td>
          <td style="white-space:nowrap;">${_botonesCuota(tipoDoc, q.id)}</td></tr>`).join('')}</tbody>
      </table>` : ''}`

    // ── Vista por pestañas (2026-10-27): la info-card queda fija arriba ──
    const cardDoc = body.firstElementChild
    if (cardDoc) cardDoc.insertAdjacentHTML('beforeend', `<div class="dt-ins-fila">
        ${dtInsignia(`Pendiente ${_monCod(doc.moneda)} ${formatNumber(Math.max(0, pendiente))}`, pendiente <= 0.01, 'Resumen')}
        ${dtInsignia(`${movs.length} ${esCxC ? 'cobro' : 'pago'}(s)`, true, esCxC ? 'Cobros' : 'Pagos')}
        ${letrasDoc.length ? dtInsignia(`${letrasDoc.length} letra(s)`, true, 'Letras') : ''}
        ${dtInsignia(doc.estado || '—', ['cobrado', 'pagado'].includes(doc.estado))}
      </div>`)
    tabularDetalle(body, {
      usarPrimerBloqueComoCabecera: true, primerTab: ['📊', 'Resumen'],
      mapa: { 'Cobros': ['💵', 'Cobros'], 'Pagos': ['💸', 'Pagos'], 'Letras': ['⇄', 'Letras'], 'Cuotas': ['📅', 'Cuotas'] }
    })
  } catch (e) {
    console.error('_verDetalleDocCP:', e)
    body.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>`
  }
}

// ============================================================================
// LETRAS — CANJE Y CANCELACIÓN CON EFECTO EN DOCUMENTO, BANCO Y CONTABILIDAD
// ============================================================================
// Canje   : la letra reemplaza a la factura → baja el saldo de la CxC/CxP
//           (monto_canjeado) + asiento 12131↔1211x (emitida) / 4211x↔42131
//           (recibida). No mueve banco: no entra ni sale dinero.
// Cancelar: el cliente paga la letra (o le pagamos al proveedor) → movimiento
//           bancario con N° de registro MB-xxxxxx + asiento banco↔letra.
//           Referencia del movimiento = "LETRA <n°>" (n° de letra es UNIQUE)
//           para poder revertirlo exacto.

async function _aplicarCanjeDoc(tipoLetra, docId, delta) {
  if (!docId) return
  const esCxC = tipoLetra === 'emitida'
  const doc = esCxC ? await getCuentaCobrarById(docId) : await getCuentaPagarById(docId)
  if (!doc) return
  const canjeado = Math.max(0, _r2(parseFloat(doc.monto_canjeado || 0) + parseFloat(delta || 0)))
  const d2 = { ...doc, monto_canjeado: canjeado }
  if (esCxC) await updateCuentaCobrar(docId, { monto_canjeado: canjeado, estado: _estadoCxCCalc(d2, parseFloat(doc.monto_cobrado || 0), parseFloat(doc.monto_retenido || 0)) })
  else       await updateCuentaPagar(docId,  { monto_canjeado: canjeado, estado: _estadoCxPCalc(d2, parseFloat(doc.monto_pagado || 0)) })
}

/** Asiento de una letra. etapa: 'canje' | 'cancelacion'. Nunca lanza: avisa y devuelve null. */
// (desactivado junto con el resto de asientos de Cobranzas: ver ASIENTOS_COBRANZAS)
async function _asientoLetra(etapa, letra, bancoId, fecha = null, tcCancel = null) {
  if (!ASIENTOS_COBRANZAS) return null
  try {
    const user = getCurrentUser()
    const m = _r2(letra.monto)
    const moneda = letra.moneda || 'PEN'
    const usd = moneda === 'USD'
    const emitida = letra.tipo === 'emitida'
    const tcDoc = parseFloat(letra.tipo_cambio) || 1
    const base = {
      fecha: fecha || letra.fecha_emision, contactId: letra.contact_id, userId: user?.db_id || null,
      monto: m, moneda
    }
    if (etapa === 'canje') {
      // Canje: ambos lados al T.C. de la factura (no hay diferencia de cambio)
      return await crearAsientoCancelacionME({
        ...base, descripcion: `Canje ${emitida ? 'factura por letra' : 'letra aceptada'} ${letra.numero_letra}`,
        documentoReferencia: `LETRA-${letra.id}`, tipoMovimiento: 'Canje Letra',
        cuentaDebe: emitida ? ctaCob('ctaLetrasCobrar', '12131') : (usd ? ctaCob('ctaCxpME', '42122') : ctaCob('ctaCxpMN', '42111')),
        cuentaHaber: emitida ? (usd ? ctaCob('ctaCxcME', '12112') : ctaCob('ctaCxcMN', '12111')) : ctaCob('ctaLetrasPagar', '42131'),
        tcDebe: tcDoc, tcHaber: tcDoc,
        descDebe: emitida ? 'Letras por cobrar' : 'Canje de factura', descHaber: emitida ? 'Canje de factura' : 'Letras por pagar'
      })
    }
    // Cobro/pago de la letra: banco al T.C. del día, letra al T.C. de la factura → 776/676
    const banco = bancoId ? await getBancoById(bancoId) : null
    const ctaBanco = banco?.cuenta_contable_codigo || ctaCob('ctaBancoDefault', '10411')
    const tcC = parseFloat(tcCancel) || tcDoc
    return await crearAsientoCancelacionME({
      ...base, descripcion: `${emitida ? 'Cobro' : 'Pago'} letra ${letra.numero_letra}`,
      documentoReferencia: `LETRA-CANC-${letra.id}`, tipoMovimiento: emitida ? 'Cobro Letra' : 'Pago Letra',
      cuentaDebe: emitida ? ctaBanco : ctaCob('ctaLetrasPagar', '42131'), cuentaHaber: emitida ? ctaCob('ctaLetrasCobrar', '12131') : ctaBanco,
      tcDebe: emitida ? tcC : tcDoc, tcHaber: emitida ? tcDoc : tcC,
      descDebe: emitida ? 'Cobro de letra' : 'Cancelación letra por pagar', descHaber: emitida ? 'Cancelación letra por cobrar' : 'Pago de letra'
    })
  } catch (e) {
    console.warn(`Asiento de letra (${etapa}) no generado:`, e.message)
    showToast(`⚠️ Asiento de ${etapa} no generado: ${e.message}`, 'warning', 6000)
    return null
  }
}

/** Cuenta sugerida para letras: misma moneda y que sea banco (no caja/efectivo). */
const _bancoSugeridoLetra = mon => _bancos.find(b => b.moneda === mon && !/caja|efectivo/i.test(`${b.nombre} ${b.numero_cuenta || ''}`))
  || _bancos.find(b => b.moneda === mon)

// ============================================================================
// LETRAS — ABONOS (cobro total / parcial) Y REFINANCIACIÓN (renovar / unificar)
// ============================================================================
// Todo pago de una letra es un ABONO (tabla letras_abonos, SQL 77):
//   saldo de la letra = monto − monto_pagado
//   saldo 0 → 'cobrada' · saldo > 0 con abonos → 'parcial' (solo en cartera)
// Refinanciar = cerrar 1..N letras con saldo ('refinanciada') y crear 1..N
// letras nuevas por: saldos − abono en el acto + interés de refinanciación.
//   1 origen  → "renovación" (típico del banco: paga 50% + comisión)
//   N orígenes → "unificación" (varias letras chicas → una sola)
// Analogía: la letra es una alcancía al revés; cada abono le saca una parte
// y refinanciar es vaciar varias alcancías en una nueva.

const _n = v => _r2(parseFloat(v) || 0)
const _ESTADOS_ABIERTOS = ['cartera', 'banco', 'cobranza', 'parcial', 'protestada']
const _letraAbierta = l => _ESTADOS_ABIERTOS.includes(l?.estado)
const _saldoLetra = l => _letraAbierta(l) ? Math.max(0, _r2(_n(l.monto) - _n(l.monto_pagado))) : 0
const _hoyISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })   // Lima, no UTC (2026-12-24): con toISOString, un registro hecho después de las 19:00 quedaba fechado al día siguiente.
const _addDias = (iso, d) => { const f = new Date((iso || _hoyISO()) + 'T00:00:00'); f.setDate(f.getDate() + d); return f.toISOString().split('T')[0] }
const _diasAtraso = (venc, fecha) => { const d = _diasEntre(venc, fecha || _hoyISO()); return d && d > 0 ? d : 0 }
/** Moneda de la letra (y si faltara, la de su factura). Empresa bimoneda PEN/USD. */
const _monedaLetra = l => l?.moneda || (l?.tipo === 'recibida' ? _cxpList.find(c => c.id === l?.cxp_id) : _cxcList.find(c => c.id === l?.cxc_id))?.moneda || 'PEN'
const _monedaBanco = id => _bancosMap[id]?.moneda || _bancos.find(b => Number(b.id) === Number(id))?.moneda || null
const _SIMB = m => (m === 'USD' ? 'US$' : 'S/')
/** Badges "USD → PEN" en el modal; devuelve { monLetra, monCuenta, distinta }. */
function _pintarMonedas(contId, monLetra, bancoId) {
  const monCuenta = _monedaBanco(bancoId)
  const distinta = !!monCuenta && monCuenta !== monLetra
  const b = (m, t) => `<span class="badge ${m === 'USD' ? 'badge-info' : 'badge-secondary'}" title="${t}">${m}</span>`
  const c = document.getElementById(contId)
  if (c) c.innerHTML = b(monLetra, 'Moneda de la letra (de la factura original)') +
    (monCuenta ? ` → ${b(monCuenta, 'Moneda de la cuenta bancaria')}` : ' → <small style="color:var(--text-secondary);">elige cuenta</small>') +
    (distinta ? ` <small style="color:var(--color-warning);">⚠ se convierte al T.C.</small>` : '')
  return { monLetra, monCuenta, distinta }
}
const _ubicacionDeLetra = l => ['banco', 'cobranza'].includes(l?.estado) ? 'banco' : 'cartera'
const _MEDIOS_LETRA = {
  transferencia: 'Transferencia', deposito: 'Depósito en cuenta', efectivo: 'Efectivo', cheque: 'Cheque',
  yape_plin: 'Yape / Plin', banco_letra: 'Cobro de letra en banco', nota_credito: 'Nota de crédito (sin banco)', otro: 'Otro'
}
const _TIPOS_ABONO = { total: 'Cobro total', parcial: 'Abono parcial', renovacion: 'Renovación', unificacion: 'Unificación', nota_credito: 'Nota de crédito' }

function _errSQL77(e) {
  const m = e?.message || String(e)
  return /letras_abonos|letras_refinanciacion|monto_pagado|refinanciacion_id|schema cache|does not exist/i.test(m)
    ? new Error('Falta ejecutar el script SQL 77 (letras_abonos / refinanciación). Detalle: ' + m) : (e instanceof Error ? e : new Error(m))
}
async function _sb(q) { const { data, error } = await q; if (error) throw _errSQL77(error); return data }
const _abonosDeLetra = id => _sb(supabase.from('letras_abonos').select('*').eq('letra_id', id).order('fecha').order('id'))
const _insAbono = row => _sb(supabase.from('letras_abonos').insert(row).select().single())
const _updAbono = (id, d) => _sb(supabase.from('letras_abonos').update({ ...d, updated_at: new Date().toISOString() }).eq('id', id).select().single())
const _delAbono = id => _sb(supabase.from('letras_abonos').delete().eq('id', id))
async function _updLetra(id, d) {
  const r = await updateLetraCambio(id, { ...d, updated_at: new Date().toISOString() })
  if (!r) throw new Error('No se pudo actualizar la letra (¿ejecutaste el SQL 77?)')
  return r
}

// ── Recibos de cobranza: correlativo común a cobros y abonos de letras ──

/** Todos los recibos usados (cobros + abonos de letras emitidas). */
async function _todosLosRecibos() {
  const [cob, ab] = await Promise.all([
    supabase.from('cobros').select('id, empresa_id, numero_recibo, contact_id, fecha, monto, moneda, cxc_id, banco_id, medio_pago').not('numero_recibo', 'is', null),
    supabase.from('letras_abonos').select('id, numero_recibo, contact_id, fecha, monto_neto, monto_amortizado, interes, moneda, letra_id, refinanciacion_id, banco_id, medio, tipo_abono, tipo').not('numero_recibo', 'is', null)
  ])
  const out = (cob.data || []).filter(x => String(x.numero_recibo).trim()).map(x => ({ origen: 'cobro', ...x, importe: _n(x.monto) }))
  for (const a of (ab.data || [])) {
    if (a.tipo !== 'emitida' || !String(a.numero_recibo).trim()) continue
    out.push({ origen: 'abono', ...a, importe: _r2(_n(a.monto_amortizado) + _n(a.interes)) })
  }
  return out
}

/** Separa "001-000123" en { pref:'001-', num:123, ancho:6 }. */
function _partesRecibo(s) {
  const m = String(s || '').trim().match(/^(.*?)(\d+)$/)
  return m ? { pref: m[1], num: parseInt(m[2], 10), ancho: m[2].length } : null
}

/** Siguiente N° de recibo: el mayor usado + 1 (mismo prefijo y ancho). */
window._sugerirRecibo = async function (inputId) {
  const inp = document.getElementById(inputId)
  if (!inp) return
  try {
    const usados = (await _todosLosRecibos()).map(r => _partesRecibo(r.numero_recibo)).filter(Boolean)
    if (!usados.length) { showToast('Aún no hay recibos registrados: escribe el primero', 'info'); return }
    const mayor = usados.reduce((a, b) => (b.num > a.num ? b : a))
    inp.value = `${mayor.pref}${String(mayor.num + 1).padStart(mayor.ancho, '0')}`
    inp.dispatchEvent(new Event('input'))
  } catch (e) { showToast('No se pudo sugerir: ' + e.message, 'warning') }
}

/** Avisa si el N° de recibo ya está en un cobro/abono de OTRO cliente. */
async function _reciboLibreGlobal(numero, contactId, excluir = {}) {
  const n = (numero || '').trim().toLowerCase()
  if (!n) return true
  const todos = await _todosLosRecibos()
  const otro = todos.find(r => String(r.numero_recibo).trim().toLowerCase() === n
    && Number(r.contact_id) !== Number(contactId)
    && !(r.origen === excluir.origen && r.id === excluir.id))
  if (!otro) return true
  return confirm(`El recibo N° ${numero} ya está en un ${otro.origen === 'cobro' ? 'cobro' : 'abono de letra'} de OTRO cliente (${fechaDMY(otro.fecha)} — ${_nombreContacto(otro.contact_id)}).\n\n¿Guardar igual?`)
}

// ── Asiento genérico de letras ──
/**
 * origenes: [{ letra, monto }] → salen de 12131/42131 a su T.C. de origen.
 * nuevas:   [{ numero, monto }] → entran a 12131/42131 al tcNueva.
 * intRef:   interés de refinanciación (se suma a las nuevas).
 * abono:    { bancoId, amort, interes, portes, comision, otros, ubicacion, tcDia } | null
 * El banco va por el NETO; la diferencia de T.C. la cuadra 776/676.
 */
// intConND (SQL 192): el interés de refinanciación está (o estará) sustentado por una
// NOTA DE DÉBITO. El ingreso (772110) y el IGV (40111) los reconoce el asiento de la ND
// en Ventas (D 1212 / H 40111 / H 772110). Aquí ese tramo solo se MUDA de la factura a la
// letra nueva: H 1212 (facturas por cobrar) en lugar de H 772110 → sin ingreso duplicado.
// Si la ND aún no se emite (caso A), 1212 queda transitoriamente con ese haber hasta que
// la ND se registre. Sin ND (interés sin IGV) sigue yendo a ctaInteresRefin (772110).
async function _asientoLetras({ ref, tipoMov, descripcion, fecha, l, origenes = [], nuevas = [], tcNueva = null, intRef = 0, intConND = false, abono = null, renov = false }) {
  if (!ASIENTOS_COBRANZAS) return null
  try {
    const user = getCurrentUser()
    const emitida = l.tipo === 'emitida'
    const moneda = l.moneda || 'PEN'
    const ctaLetra = emitida ? ctaCob('ctaLetrasCobrar', '12131') : ctaCob('ctaLetrasPagar', '42131')
    const ladoOrig = emitida ? 'haber' : 'debe'
    const ladoNueva = emitida ? 'debe' : 'haber'
    const lineas = []
    for (const o of origenes) lineas.push({ cuenta: ctaLetra, lado: ladoOrig, monto: o.monto, tc: parseFloat(o.letra.tipo_cambio) || 1, desc: `Letra ${o.letra.numero_letra}` })
    for (const nv of nuevas) lineas.push({ cuenta: ctaLetra, lado: ladoNueva, monto: nv.monto, tc: tcNueva || 1, desc: `Nueva letra ${nv.numero}` })
    if (_n(intRef) > 0) lineas.push(emitida && intConND
      ? { cuenta: moneda === 'USD' ? ctaCob('ctaCxcME', '12112') : ctaCob('ctaCxcMN', '12111'), lado: 'haber', monto: intRef, tc: tcNueva || 1, desc: 'Interés de refinanciación (sustentado con ND)' }
      : {
          cuenta: emitida ? ctaCob('ctaInteresRefin', ctaCob('ctaInteresCobrado', '772110')) : ctaCob('ctaInteresPagado', '679220'),
          lado: emitida ? 'haber' : 'debe', monto: intRef, tc: tcNueva || 1, desc: 'Interés de refinanciación'
        })
    let neto = 0
    if (abono) {
      const tcD = parseFloat(abono.tcDia) || parseFloat(l.tipo_cambio) || 1
      const banco = abono.bancoId ? await getBancoById(abono.bancoId) : null
      const ctaBanco = banco?.cuenta_contable_codigo || ctaCob('ctaBancoDefault', '10411')
      const ctaGastos = ctaCob('ctaGastosBancarios', '679218')
      const ctaComis = renov ? ctaCob('ctaComisionRenov', '679214') : ctaGastos
      neto = _calcLetraBanco(l, { base: abono.amort, intereses: abono.interes, portes: abono.portes, comision: abono.comision, otros: abono.otros }).neto
      lineas.push(
        { cuenta: emitida ? ctaCob('ctaInteresCobrado', '772110') : ctaCob('ctaInteresPagado', '679220'), lado: emitida ? 'haber' : 'debe', monto: abono.interes, tc: tcD, desc: emitida ? 'Interés moratorio cobrado' : 'Interés moratorio pagado' },
        { cuenta: ctaGastos, lado: 'debe', monto: _n(abono.portes) + _n(abono.otros), tc: tcD, desc: 'Portes y gastos bancarios' },
        { cuenta: ctaComis, lado: 'debe', monto: abono.comision, tc: tcD, desc: renov ? 'Comisión de renovación' : 'Comisión bancaria' },
        {
          cuenta: ctaBanco, lado: emitida ? (neto >= 0 ? 'debe' : 'haber') : (neto >= 0 ? 'haber' : 'debe'),
          // Cuenta en soles y letra en dólares: la línea de banco va en soles (sin importe ME)
          ...(banco?.moneda === 'PEN' && moneda === 'USD'
            ? { monto: _r2(Math.abs(neto) * tcD), tc: 1, moneda: 'PEN' }
            : { monto: Math.abs(neto), tc: tcD }),
          desc: (emitida ? 'Abono neto en cuenta' : 'Cargo neto en cuenta') + (banco?.moneda && banco.moneda !== moneda ? ` (${moneda}→${banco.moneda} T.C. ${tcD})` : '')
        }
      )
    }
    const tcRef = abono?.tcDia || tcNueva || parseFloat(l.tipo_cambio) || 1
    return await crearAsientoMultiME({ fecha, descripcion, documentoReferencia: ref, tipoMovimiento: tipoMov, contactId: l.contact_id, userId: user?.db_id || null, moneda, tcRef, lineas })
  } catch (e) {
    console.warn('Asiento de letras no generado:', e.message)
    showToast(`⚠️ Asiento no generado: ${e.message}`, 'warning', 7000)
    return null
  }
}

/** Neto que entra (emitida) o sale (recibida) del banco. */
function _calcLetraBanco(l, { base, intereses = 0, portes = 0, comision = 0, otros = 0 }) {
  const gastos = _r2(_n(portes) + _n(comision) + _n(otros))
  const neto = l.tipo === 'emitida' ? _r2(_n(base) + _n(intereses) - gastos) : _r2(_n(base) + _n(intereses) + gastos)
  return { gastos, neto }
}

async function _movPorId(id) {
  if (!id) return null
  const { data } = await supabase.from('movimientos_banco').select('*').eq('id', id).maybeSingle()
  return data || null
}

/** Revierte mov. bancario + asiento de un abono (no toca la letra ni borra la fila). */
async function _revertirContableAbono(ab, l) {
  const avisos = []
  let mov = await _movPorId(ab.movimiento_banco_id)
  if (!mov && ab.banco_id && l) {   // abonos migrados (SQL 77) sin vínculo directo
    const { data } = await supabase.from('movimientos_banco').select('*').eq('banco_id', ab.banco_id).eq('referencia', `LETRA ${l.numero_letra}`).limit(1)
    mov = data?.[0] || null
  }
  if (mov) await _eliminarMovimientoYSaldo(mov)
  else if (ab.banco_id) avisos.push('no se encontró el movimiento bancario del abono')
  const asId = ab.asiento_id
  if (asId) {
    await _updAbono(ab.id, { asiento_id: null, movimiento_banco_id: null })
    if (l && Number(l.asiento_cobro_id) === Number(asId)) await _updLetra(l.id, { asiento_cobro_id: null })
    try { await eliminarAsientoContable(asId) } catch (e) { avisos.push('asiento no eliminado: ' + e.message) }
  }
  return avisos
}

/** Recalcula monto_pagado y estado de la letra a partir de sus abonos. */
async function _recalcularLetra(l, estadoSiSinAbonos = null) {
  const abonos = await _abonosDeLetra(l.id)
  const pagado = _r2(abonos.reduce((s, a) => s + _n(a.monto_amortizado), 0))
  let estado
  if (pagado >= _n(l.monto) - 0.005) estado = 'cobrada'
  else if (pagado > 0.005) estado = 'parcial'
  else {
    const prev = estadoSiSinAbonos || abonos[0]?.estado_previo
    estado = prev && prev !== 'parcial' && prev !== 'cobrada' ? prev : 'cartera'
  }
  const ult = abonos[abonos.length - 1]
  const cambios = { monto_pagado: pagado, estado }
  if (estado === 'cobrada' && ult?.banco_id) cambios.banco_id = ult.banco_id
  if (estado === 'cartera' && l.estado === 'cobrada') cambios.banco_id = null
  await _updLetra(l.id, cambios)
  Object.assign(l, cambios)
  return { pagado, estado }
}

/**
 * Registra (o re-registra, si abonoId) un abono simple sobre UNA letra.
 * d = { ubicacion, medio, bancoId, fecha, numOp, recibo, tcDia, amort, interes, portes, comision, otros, obs }
 */
async function _registrarAbonoLetra(l, d, abonoId = null) {
  if (!abonoId) {   // 2026-10-13: saldo real desde la BD (otro usuario pudo cobrarla)
    const abs = await _abonosDeLetra(l.id)
    const pagadoBD = _r2(abs.reduce((s, a) => s + _n(a.monto_amortizado), 0))
    const saldoBD = _r2(_n(l.monto) - pagadoBD)
    if (_n(d.amort) > saldoBD + 0.005) throw new Error(`la letra ${l.numero_letra} ya tiene abonos registrados; saldo real ${formatNumber(Math.max(0, saldoBD))}. Recarga la pantalla.`)
    l.monto_pagado = pagadoBD
  }
  const emitida = l.tipo === 'emitida'
  const saldoAntes = _r2(_n(l.monto) - _n(l.monto_pagado))
  const tipoAbono = Math.abs(_n(d.amort) - saldoAntes) < 0.005 ? 'total' : 'parcial'
  const imp = { base: _n(d.amort), intereses: _n(d.interes), portes: _n(d.portes), comision: _n(d.comision), otros: _n(d.otros) }
  const { neto } = _calcLetraBanco(l, imp)
  const fila = {
    letra_id: l.id, tipo: l.tipo, contact_id: l.contact_id, tipo_abono: tipoAbono, ubicacion: d.ubicacion,
    medio: d.medio || null, fecha: d.fecha, banco_id: d.bancoId || null, moneda: l.moneda || 'PEN',
    tipo_cambio: d.tcDia || null, monto_amortizado: imp.base, interes: imp.intereses,
    gasto_portes: imp.portes, gasto_comision: imp.comision, gasto_otros: imp.otros, monto_neto: neto,
    numero_operacion: d.numOp || null, numero_recibo: d.recibo || null, observaciones: d.obs || null,
    ...(d.loteId ? { lote_id: d.loteId } : {})
  }
  const user = getCurrentUser()
  const ab = abonoId
    ? await _updAbono(abonoId, fila)
    : await _insAbono({ ...fila, estado_previo: l.estado, created_by: user?.db_id || null })
  const verbo = emitida ? 'Cobro' : 'Pago'
  const asiento = await _asientoLetras({
    ref: `LETRA-ABONO-${ab.id}`, tipoMov: emitida ? 'Cobro Letra' : 'Pago Letra', fecha: d.fecha, l,
    descripcion: `${tipoAbono === 'total' ? verbo : 'Abono'} letra ${l.numero_letra}`,
    origenes: [{ letra: l, monto: imp.base }],
    abono: { bancoId: d.bancoId, amort: imp.base, interes: imp.intereses, portes: imp.portes, comision: imp.comision, otros: imp.otros, tcDia: d.tcDia }
  })
  const mov = d.sinMov ? null : await _registrarMovimientoBancario({
    bancoId: d.bancoId, tipo: (emitida ? neto >= 0 : neto < 0) ? 'ingreso' : 'egreso', fecha: d.fecha,
    concepto: `${tipoAbono === 'total' ? verbo : 'Abono'} letra ${l.numero_letra} — ${_nombreContacto(l.contact_id)}${d.recibo ? ` (Rec. ${d.recibo})` : ''}`,
    categoria: emitida ? 'Cobranza letras' : 'Pago letras',
    referencia: `LETRA ${l.numero_letra}`, numeroOperacion: d.numOp,
    monto: Math.abs(neto), asientoId: asiento?.id || null, monedaMonto: l.moneda || 'PEN', tc: d.tcDia || 1
  })
  await _updAbono(ab.id, { asiento_id: asiento?.id || null, movimiento_banco_id: mov?.id || null })
  if (d.numOp) await _updLetra(l.id, { numero_operacion: d.numOp })
  const r = await _recalcularLetra(l)
  return { ab, asiento, mov, neto, ...r }
}

// ── Modal Cobrar / Abonar letra ──
let _clet = null   // { letra, abono (edición), ubicacion, modo }

function _segmento(contId, opciones, valor, onclick) {
  const c = document.getElementById(contId)
  if (!c) return
  const est = on => on
    ? 'background:var(--color-info, #3b82f6); color:#fff; border:1px solid var(--color-info, #3b82f6); font-weight:600; box-shadow:0 0 0 2px rgba(59,130,246,.25);'
    : 'background:var(--bg-secondary); color:var(--text-primary); border:1px solid var(--border-color);'
  c.innerHTML = opciones.map(o => `<button type="button" class="btn btn-small" ${o.disabled ? 'disabled' : ''}
    title="${_esc(o.title || '')}" onclick="${onclick}('${o.v}')" style="flex:1; min-width:120px; ${est(o.v === valor)}${o.disabled ? ' opacity:.45; cursor:not-allowed;' : ''}">${o.t}</button>`).join('')
}

function _optsBancos(sel, valor) {
  sel.innerHTML = '<option value="">-- Selecciona --</option>' + _bancos
    .map(b => `<option value="${b.id}">${_esc(b.nombre)} — ${_esc(b.numero_cuenta || '')} (${b.moneda || ''})</option>`).join('')
  sel.value = valor || ''
}

function _optsMedios(sel, valor) {
  sel.innerHTML = Object.entries(_MEDIOS_LETRA).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')
  sel.value = valor || 'transferencia'
}

window.abrirCancelarLetra = async function (id, abonoId = null) {
  const l = _letrasCache.find(x => x.id === id) || await _getLetra(id)
  if (!l) return
  let abono = null
  if (abonoId) {
    try { abono = (await _abonosDeLetra(id)).find(a => a.id === abonoId) } catch (e) { showToast(e.message, 'danger'); return }
    if (!abono) { showToast('Abono no encontrado', 'danger'); return }
    if (abono.refinanciacion_id) { showToast('Este abono es parte de una renovación/unificación: se deshace eliminando la refinanciación.', 'warning', 6000); return }
    if (abono.lote_id) { showToast(`Abono del cobro masivo L${abono.lote_id}: para cambiarlo, deshaz el lote.`, 'warning', 6000); return }
  } else if (!_letraAbierta(l)) { showToast(`La letra está ${l.estado}: no tiene saldo por ${l.tipo === 'emitida' ? 'cobrar' : 'pagar'}`, 'warning'); return }

  const $ = i => document.getElementById(i)
  const emitida = l.tipo === 'emitida'
  const mon = _monedaLetra(l)
  if (!l.moneda) l.moneda = mon
  const saldoDisp = _r2(_n(l.monto) - _n(l.monto_pagado) + (abono ? _n(abono.monto_amortizado) : 0))
  _clet = { letra: l, abono, saldoDisp, ubicacion: abono?.ubicacion || _ubicacionDeLetra(l), modo: abono ? (abono.tipo_abono === 'total' ? 'total' : 'parcial') : 'total' }

  $('clet-titulo').textContent = abono ? `Editar abono — letra ${l.numero_letra}` : `${emitida ? 'Cobrar / abonar' : 'Pagar / abonar'} letra ${l.numero_letra}`
  const atraso = _diasAtraso(l.fecha_vencimiento)
  $('clet-info').innerHTML = `
    <div style="display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap;">
      <div>
        <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${emitida ? 'Letra por cobrar' : 'Letra por pagar'} · ${_esc(l.estado)}</div>
        <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(l.numero_letra)} — ${_esc(_nombreContacto(l.contact_id))}</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">Vence ${fechaDMY(l.fecha_vencimiento)}${atraso ? ` · <b style="color:var(--color-danger);">${atraso} día(s) de atraso</b>` : ''}</div>
      </div>
      <div style="display:grid; grid-template-columns:repeat(3, auto); gap:4px 18px; text-align:right; font-size:0.85rem;">
        <span style="color:var(--text-secondary);">Monto</span><span style="color:var(--text-secondary);">Pagado</span><span style="color:var(--text-secondary);">Saldo</span>
        <b>${mon} ${formatNumber(l.monto)}</b><b>${mon} ${formatNumber(l.monto_pagado || 0)}</b><b style="color:var(--color-warning);">${mon} ${formatNumber(_saldoLetra(l))}</b>
      </div>
    </div>`
  $('cletId').value = id
  $('cletFecha').value = abono?.fecha || _hoyISO()
  $('cletNumOp').value = abono?.numero_operacion || ''
  $('cletRecibo').value = abono?.numero_recibo || ''
  $('cletObs').value = abono?.observaciones || ''
  $('cletTC').value = abono?.tipo_cambio || l.tipo_cambio || 1
  _optsBancos($('cletBanco'), abono?.banco_id || (_clet.ubicacion === 'banco' && l.banco_id) || _bancoSugeridoLetra(mon)?.id)
  _optsMedios($('cletMedio'), abono?.medio || (_clet.ubicacion === 'banco' ? 'banco_letra' : 'transferencia'))
  _pintarMonedas('cletMonedas', mon, $('cletBanco').value)
  $('cletMonto').value = (abono ? _n(abono.monto_amortizado) : saldoDisp).toFixed(2)
  const intAb = abono ? _n(abono.interes) : 0
  $('cletChkInteres').checked = intAb > 0
  $('cletInteres').value = intAb.toFixed(2)
  $('cletInteresBox').style.display = intAb > 0 ? '' : 'none'
  for (const [k, c] of [['cletPortes', 'gasto_portes'], ['cletComision', 'gasto_comision'], ['cletOtros', 'gasto_otros']]) $(k).value = _n(abono?.[c]).toFixed(2)
  $('cletChkGastos').checked = abono ? (_n(abono.gasto_portes) + _n(abono.gasto_comision) + _n(abono.gasto_otros)) > 0 : false
  $('cletMon').textContent = `(${mon})`
  $('cletLblRecibo').textContent = emitida ? 'N° Recibo de cobranza' : 'N° Recibo / constancia'
  $('cletLblInteres').textContent = emitida ? 'Cobrar interés moratorio' : 'Pagar interés moratorio'
  $('cletBtnOk').textContent = abono ? '💾 Guardar cambios' : '💾 Confirmar'
  _adjPendientes.clet = []; _pintarAdjPendientes('clet')
  _pintarAdjLetra(l.id)
  window._cletUbicacion(_clet.ubicacion, true)
  if (!abono) window._tcDefaultLetra(l).then(() => window._cletRecalc())
  window.openModal('modal-cancelar-letra')
}

window._cletCambioCuenta = function () {
  if (!_clet) return
  const m = _pintarMonedas('cletMonedas', _monedaLetra(_clet.letra), document.getElementById('cletBanco').value)
  // Letra en soles cobrada en cuenta en dólares (o al revés): hace falta el T.C. del día
  if (m.distinta && !(parseFloat(document.getElementById('cletTC').value) > 1)) window._tcDefaultLetra(_clet.letra, true).then(() => window._cletRecalc())
  else window._cletRecalc()
}

window._cletUbicacion = function (v, inicial = false) {
  if (!_clet) return
  _clet.ubicacion = v
  const l = _clet.letra
  const emitida = l.tipo === 'emitida'
  _segmento('cletUbicSeg', [
    { v: 'cartera', t: '📁 En cartera', title: 'El cliente paga directo (transferencia, depósito, efectivo…)' },
    { v: 'banco', t: '🏦 En banco', title: 'El banco cobró la letra (dietario): puede haber portes y comisión' }
  ], v, 'window._cletUbicacion')
  if (v === 'banco' && _clet.modo === 'parcial' && !_clet.abono) _clet.modo = 'total'
  if (!inicial) {
    const medio = document.getElementById('cletMedio')
    if (v === 'banco') medio.value = 'banco_letra'
    else if (medio.value === 'banco_letra') medio.value = 'transferencia'
    if (v === 'banco' && l.banco_id) document.getElementById('cletBanco').value = l.banco_id
    _pintarMonedas('cletMonedas', _monedaLetra(l), document.getElementById('cletBanco').value)
  }
  window._cletModo(_clet.modo, true)
}

window._cletModo = function (m, interno = false) {
  if (!_clet) return
  if (m === 'renovar') {
    const id = _clet.letra.id
    window.closeModal('modal-cancelar-letra')
    window.abrirRefinanciar([id], 'renovacion', _clet.ubicacion)
    return
  }
  _clet.modo = m
  const enBanco = _clet.ubicacion === 'banco'
  const emitida = _clet.letra.tipo === 'emitida'
  _segmento('cletModoSeg', [
    { v: 'total', t: emitida ? '✅ Cobro total' : '✅ Pago total' },
    { v: 'parcial', t: '➗ Abono parcial', disabled: enBanco && !_clet.abono, title: enBanco ? 'El banco no recibe pagos parciales: usa Renovar' : 'Paga una parte; la letra queda Parcial en cartera' },
    ...(_clet.abono ? [] : [{ v: 'renovar', t: '🔄 Renovar con nueva letra', title: 'Paga una parte y el saldo pasa a una letra nueva' }])
  ], m, 'window._cletModo')
  const inp = document.getElementById('cletMonto')
  if (m === 'total') { inp.value = _clet.saldoDisp.toFixed(2); inp.readOnly = true }
  else {
    inp.readOnly = false
    if (!interno && _n(inp.value) >= _clet.saldoDisp) inp.value = _r2(_clet.saldoDisp / 2).toFixed(2)
  }
  document.getElementById('cletHintModo').textContent = m === 'total'
    ? `Cancela el saldo completo (${formatNumber(_clet.saldoDisp)}). La letra queda ${emitida ? 'Cobrada' : 'Pagada'}.`
    : `Paga una parte (menos de ${formatNumber(_clet.saldoDisp)}). La letra sigue en cartera como Parcial hasta completar.`
  // Gastos: visibles en banco; en cartera solo si marcas "hubo gastos"
  document.getElementById('cletChkGastosWrap').style.display = enBanco ? 'none' : 'flex'
  const verGastos = enBanco || document.getElementById('cletChkGastos').checked
  document.getElementById('cletGastosBox').style.display = verGastos ? '' : 'none'
  window._cletRecalc()
}

window._cletToggleGastos = function () {
  document.getElementById('cletGastosBox').style.display = document.getElementById('cletChkGastos').checked ? '' : 'none'
  window._cletRecalc()
}

/** Interés moratorio sugerido: saldo × tasa/360 × días de atraso (⚙️ tasa anual). */
function _interesSugerido(saldo, venc, fecha) {
  const tasa = parseFloat(_cfgModuloLetras().tasaMoratoriaAnual) || 0
  const dias = _diasAtraso(venc, fecha)
  return { dias, tasa, monto: tasa > 0 && dias > 0 ? _r2(saldo * tasa / 100 / 360 * dias) : 0 }
}
const _cfgModuloLetras = () => { try { return getModuloConfig(MODULO) || {} } catch (_) { return {} } }

window._cletToggleInteres = function (forzarSugerido = false) {
  const chk = document.getElementById('cletChkInteres')
  const box = document.getElementById('cletInteresBox')
  box.style.display = chk.checked ? '' : 'none'
  if (chk.checked && (forzarSugerido || !_n(document.getElementById('cletInteres').value)) && _clet) {
    const s = _interesSugerido(_n(document.getElementById('cletMonto').value), _clet.letra.fecha_vencimiento, document.getElementById('cletFecha').value)
    document.getElementById('cletInteres').value = s.monto.toFixed(2)
  }
  window._cletRecalc()
}

function _impClet() {
  const v = id => _n(document.getElementById(id)?.value)
  const verGastos = _clet?.ubicacion === 'banco' || document.getElementById('cletChkGastos')?.checked
  return {
    base: v('cletMonto'),
    intereses: document.getElementById('cletChkInteres')?.checked ? v('cletInteres') : 0,
    portes: verGastos ? v('cletPortes') : 0, comision: verGastos ? v('cletComision') : 0, otros: verGastos ? v('cletOtros') : 0
  }
}

window._cletRecalc = function () {
  if (!_clet) return
  const l = _clet.letra
  const imp = _impClet()
  const s = _interesSugerido(imp.base, l.fecha_vencimiento, document.getElementById('cletFecha')?.value)
  const hint = document.getElementById('cletInteresHint')
  if (hint) hint.innerHTML = s.dias
    ? (s.tasa > 0 ? `${s.dias} día(s) de atraso × ${s.tasa}% anual = <b>${formatNumber(s.monto)}</b> sugerido · <a href="#" onclick="window._cletToggleInteres(true); return false;">usar sugerido</a>` : `${s.dias} día(s) de atraso. Configura la tasa moratoria en ⚙️ para sugerir el monto.`)
    : 'La letra no está vencida a esta fecha.'
  const queda = _r2(_clet.saldoDisp - imp.base)
  const neto = _pintarResumenLetra('cletResumen', l, imp, _clet.modo === 'total' ? 'Letra' : 'Amortiza', queda)
  _pintarConversion('cletResumen', _monedaLetra(l), document.getElementById('cletBanco')?.value, neto, parseFloat(document.getElementById('cletTC')?.value))
}

/** Agrega al resumen la caja "Entra/sale de la cuenta" cuando la cuenta es de otra moneda. */
function _pintarConversion(contId, monLetra, bancoId, neto, tc) {
  const cont = document.getElementById(contId)
  const monCuenta = _monedaBanco(bancoId)
  if (!cont || !monCuenta || monCuenta === monLetra) return
  const conv = _r2(_convMoneda(Math.abs(neto), monLetra, monCuenta, tc))
  cont.style.gridTemplateColumns = `repeat(${cont.children.length + 1}, 1fr)`
  cont.insertAdjacentHTML('beforeend', `<div title="${monLetra} ${formatNumber(Math.abs(neto))} ${monLetra === 'USD' ? '×' : '÷'} T.C. ${tc || '—'}"><div style="font-size:0.7rem; color:var(--text-secondary); text-transform:uppercase;">En la cuenta (${monCuenta})</div>
    <div style="font-weight:700; font-size:1.05rem; color:var(--color-info, #3b82f6);">${monCuenta} ${formatNumber(conv)}</div>
    <small style="color:var(--text-secondary); font-size:0.7rem;">T.C. ${tc || '—'}</small></div>`)
}

/** Resumen en cajas: capital, +intereses, ±gastos, neto (y saldo que queda). */
function _pintarResumenLetra(contId, l, imp, etiqueta = 'Letra', queda = null) {
  const { gastos, neto } = _calcLetraBanco(l, imp)
  const mon = l.moneda || 'PEN'
  const emitida = l.tipo === 'emitida'
  const caja = (t, v, fuerte, color) => `<div><div style="font-size:0.7rem; color:var(--text-secondary); text-transform:uppercase;">${t}</div>
    <div style="font-weight:${fuerte ? 700 : 500}; font-size:${fuerte ? '1.05rem' : '0.95rem'};${color ? ` color:${color};` : ''}">${mon} ${formatNumber(v)}</div></div>`
  const cont = document.getElementById(contId)
  if (!cont) return neto
  cont.style.gridTemplateColumns = `repeat(${queda == null ? 4 : 5}, 1fr)`
  cont.innerHTML = caja(etiqueta, imp.base) + caja('+ Intereses', imp.intereses) +
    caja(emitida ? '− Gastos' : '+ Gastos', gastos) +
    caja(emitida ? (neto >= 0 ? 'Neto que entra' : 'Neto que sale') : 'Neto que sale', Math.abs(neto), true, 'var(--color-success)') +
    (queda == null ? '' : caja('Saldo que queda', queda, false, queda < -0.009 ? 'var(--color-danger)' : (queda > 0.009 ? 'var(--color-warning)' : '')))
  return neto
}

window._tcDefaultLetraCanc = function () {
  if (_clet?.letra) window._tcDefaultLetra(_clet.letra).then(() => window._cletRecalc())
}

window.confirmarCancelarLetra = async function () {
  if (!_clet) return
  const $ = i => document.getElementById(i)
  const l = _clet.letra
  const editando = !!_clet.abono
  const d = {
    ubicacion: _clet.ubicacion, medio: $('cletMedio').value, bancoId: parseInt($('cletBanco').value || 0),
    fecha: $('cletFecha').value, numOp: $('cletNumOp').value.trim() || null, recibo: $('cletRecibo').value.trim() || null,
    tcDia: parseFloat($('cletTC').value) || parseFloat(l.tipo_cambio) || 1, obs: $('cletObs').value.trim() || null
  }
  const imp = _impClet()
  Object.assign(d, { amort: imp.base, interes: imp.intereses, portes: imp.portes, comision: imp.comision, otros: imp.otros })
  if (!d.bancoId) { showToast('Selecciona la cuenta (banco o caja)', 'warning'); return }
  if (!d.fecha) { showToast('Ingresa la fecha', 'warning'); return }
  if (!(d.amort > 0)) { showToast('El monto a amortizar debe ser mayor a 0', 'warning'); return }
  if (d.amort > _clet.saldoDisp + 0.005) { showToast(`El monto supera el saldo de la letra (${formatNumber(_clet.saldoDisp)})`, 'warning'); return }
  if (_clet.modo === 'parcial' && d.amort >= _clet.saldoDisp - 0.005) { showToast('Para pagar todo el saldo elige "Cobro total"', 'warning'); return }
  if (_clet.modo === 'parcial' && _clet.ubicacion === 'banco' && !editando) { showToast('En banco no hay abonos parciales: usa Renovar', 'warning'); return }
  const monCta = _monedaBanco(d.bancoId)
  const conv = monCta && monCta !== _monedaLetra(l)
  if (((l.moneda || 'PEN') === 'USD' || conv) && !(d.tcDia > 0)) { showToast('Ingresa el T.C. del día', 'warning'); return }
  if (conv && d.tcDia <= 1 && !confirm(`La letra está en ${_monedaLetra(l)} y la cuenta en ${monCta}, pero el T.C. es ${d.tcDia}.\n\n¿Seguro? (normalmente ~3.4)`)) return
  if (l.tipo === 'emitida' && !(await _reciboLibreGlobal(d.recibo, l.contact_id, editando ? { origen: 'abono', id: _clet.abono.id } : {}))) return
  if (editando && !confirm('Editar el abono regenera su asiento y su movimiento bancario.\n\n¿Continuar?')) return

  try {
    if (editando) {
      const av = await _revertirContableAbono(_clet.abono, l)
      if (av.length) showToast('⚠️ ' + av.join('; '), 'warning')
      // Quita temporalmente lo amortizado para validar contra el saldo correcto
      l.monto_pagado = _r2(_n(l.monto_pagado) - _n(_clet.abono.monto_amortizado))
    }
    const r = await _registrarAbonoLetra(l, d, editando ? _clet.abono.id : null)
    await _subirAdjuntosPendientes('clet', 'letra', l.id)
    window.closeModal('modal-cancelar-letra')
    const estadoTxt = r.estado === 'cobrada' ? (l.tipo === 'emitida' ? 'cobrada' : 'pagada') : `parcial — saldo ${formatNumber(_r2(_n(l.monto) - r.pagado))}`
    showToast(`Letra ${l.numero_letra} ${estadoTxt} ✅${r.mov?.id ? ` — ${_numMB(r.mov.id)}` : ''}${r.asiento?.id ? ` / ${r.asiento.numero_asiento}` : ''}`, 'success', 7000)
    _clet = null
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) {
    console.error('confirmarCancelarLetra:', e)
    showToast('Error: ' + e.message, 'danger', 8000)
  }
}

/** Elimina un abono simple: revierte banco + asiento y recalcula la letra. */
window.eliminarAbonoLetra = async function (letraId, abonoId) {
  try {
    const l = await _getLetra(letraId)
    const ab = (await _abonosDeLetra(letraId)).find(a => a.id === abonoId)
    if (!l || !ab) { showToast('Abono no encontrado', 'danger'); return }
    if (ab.refinanciacion_id) { showToast('Este abono es parte de una renovación/unificación: elimina la refinanciación.', 'warning', 6000); return }
    if (ab.lote_id) { if (confirm(`Este abono es parte del cobro masivo L${ab.lote_id}. ¿Deshacer el lote completo?`)) window.deshacerCobroMasivo(ab.lote_id); return }
    if (!confirm(`¿Eliminar el abono del ${fechaDMY(ab.fecha)} por ${formatNumber(ab.monto_amortizado)}${ab.numero_recibo ? ` (recibo ${ab.numero_recibo})` : ''}?\n\nSe borra su movimiento bancario y su asiento, y el saldo vuelve a la letra.`)) return
    const av = await _revertirContableAbono(ab, l)
    await _delAbono(ab.id)
    await _recalcularLetra(l, ab.estado_previo)
    if (av.length) showToast('⚠️ ' + av.join('; '), 'warning')
    showToast('Abono eliminado ✅', 'success')
    window.closeModal?.('modal-detalle-cp')
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) { showToast('Error: ' + e.message, 'danger', 8000) }
}

// ── Refinanciación: renovar (1 letra) o unificar (varias) ──
let _rfin = null   // { tipo, contactId, moneda, sel:Set, cand:[], ubicacion, filas:[] }

window.abrirRenovarLetra = id => window.abrirRefinanciar([id], 'renovacion')

window.abrirRefinanciar = async function (ids, modalidad = 'unificacion', ubicacion = null) {
  try {
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    const base = _letrasCache.find(x => x.id === ids[0])
    if (!base) return
    const cand = _letrasCache.filter(x => x.tipo === base.tipo && Number(x.contact_id) === Number(base.contact_id)
      && (x.moneda || 'PEN') === (base.moneda || 'PEN') && _letraAbierta(x) && _saldoLetra(x) > 0.005)
      .sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)))
    const sel = new Set(ids.filter(id => cand.some(c => c.id === id)))
    if (!sel.size) { showToast('La letra no tiene saldo pendiente', 'warning'); return }
    const renov = modalidad === 'renovacion'
    _rfin = { tipo: base.tipo, contactId: base.contact_id, moneda: _monedaLetra(base), sel, cand, modalidad, ubicacion: ubicacion || _ubicacionDeLetra(base), filas: [], tcEditado: false }
    const $ = i => document.getElementById(i)
    const emitida = base.tipo === 'emitida'
    $('rfin-titulo').textContent = renov ? `Renovar letra ${base.numero_letra}` : `Unificar letras — ${_nombreContacto(base.contact_id)}`
    $('rfin-info').innerHTML = `<div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${emitida ? 'Letras por cobrar' : 'Letras por pagar'} · ${_rfin.moneda}</div>
      <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(_nombreContacto(base.contact_id))}</div>
      <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">Marca las letras a refinanciar: sus saldos se cierran y nacen las letras nuevas de abajo.</div>`
    $('rfinFecha').value = _hoyISO()
    $('rfinChkAbono').checked = renov
    $('rfinChkIntRef').checked = false
    $('rfinIntRef').value = '0.00'
    for (const k of ['rfinInteres', 'rfinPortes', 'rfinComision', 'rfinOtros']) $(k).value = '0.00'
    $('rfinChkInteres').checked = false
    $('rfinChkGastos').checked = false
    $('rfinNumOp').value = ''; $('rfinRecibo').value = ''; $('rfinObs').value = ''
    $('rfinTCDia').value = base.tipo_cambio || 1
    _optsBancos($('rfinBanco'), (_rfin.ubicacion === 'banco' && base.banco_id) || _bancoSugeridoLetra(_rfin.moneda)?.id)
    _optsMedios($('rfinMedio'), _rfin.ubicacion === 'banco' ? 'banco_letra' : 'transferencia')
    _pintarMonedas('rfinMonedas', _rfin.moneda, $('rfinBanco').value)
    $('rfinPct').value = renov ? 50 : 0
    $('rfinCantidad').value = 1
    $('rfinIntervalo').value = 30
    $('rfinPrefijo').value = renov ? '' : `${String(base.numero_letra).replace(/-R\d*$/, '').replace(/-\d+$/, '')}-U`
    $('rfinPrimerVenc').value = _addDias(renov ? base.fecha_vencimiento : _hoyISO(), 30)
    $('rfinLblRecibo').textContent = emitida ? 'N° Recibo de cobranza' : 'N° Recibo / constancia'
    $('rfinMon').textContent = `(${_rfin.moneda})`
    $('rfinBtnOk').textContent = renov ? '💾 Renovar letra' : '💾 Unificar letras'
    _adjPendientes.rfin = []; _pintarAdjPendientes('rfin')
    _rfinPintarOrigenes()
    window._rfinUbicacion(_rfin.ubicacion, true)
    window._rfinToggleAbono()
    window._rfinTCSugerido()
    window._rfinGenerar()
    if (_rfin.moneda === 'USD') getTipoCambioDia($('rfinFecha').value, { permitirApi: false }).then(r => {
      const v = emitida ? r?.venta : r?.compra
      if (v > 0) { $('rfinTCDia').value = v; window._rfinRecalc() }
    }).catch(() => {})
    window.openModal('modal-refinanciar-letras')
    // Caso B (SQL 192): NDs del cliente ya emitidas y sin vincular → se ofrece usarlas como interés
    _rfin.nd = null; _rfin.ndsLibres = []; window._rfinPintarND()
    if (emitida) ndsLibres(base.contact_id, _rfin.moneda).then(l => { if (_rfin) { _rfin.ndsLibres = l; window._rfinPintarND() } }).catch(() => {})
  } catch (e) { console.error('abrirRefinanciar:', e); showToast('Error: ' + e.message, 'danger') }
}

const _rfinOrigenes = () => _rfin ? _rfin.cand.filter(c => _rfin.sel.has(c.id)) : []
const _rfinTotalSaldos = () => _r2(_rfinOrigenes().reduce((s, x) => s + _saldoLetra(x), 0))

function _rfinPintarOrigenes() {
  const tb = document.getElementById('rfinOrigenesBody')
  if (!tb || !_rfin) return
  const mon = _rfin.moneda
  tb.innerHTML = _rfin.cand.map(x => {
    const on = _rfin.sel.has(x.id)
    const atraso = _diasAtraso(x.fecha_vencimiento)
    return `<tr style="border-top:1px solid var(--border-color);${on ? ' background:rgba(59,130,246,0.07);' : ' opacity:.65;'}">
      <td style="text-align:center; padding:6px;"><input type="checkbox" style="width:auto; margin:0;" ${on ? 'checked' : ''} onchange="window._rfinToggleOrigen(${x.id}, this.checked)"></td>
      <td style="padding:6px 10px; font-weight:600;">${_esc(x.numero_letra)}</td>
      <td style="padding:6px 10px;">${fechaDMY(x.fecha_vencimiento)}${atraso ? ` <small style="color:var(--color-danger);">(${atraso} d)</small>` : ''}</td>
      <td style="padding:6px 10px;"><span class="badge ${x.estado === 'parcial' ? 'badge-warning' : (x.estado === 'banco' ? 'badge-info' : 'badge-secondary')}">${x.estado}</span></td>
      <td style="padding:6px 10px; text-align:right; white-space:nowrap;">${_fm(x.monto, mon)}</td>
      <td style="padding:6px 10px; text-align:right; white-space:nowrap;">${_fm(x.monto_pagado || 0, mon)}</td>
      <td style="padding:6px 10px; text-align:right; font-weight:600; white-space:nowrap;">${_fm(_saldoLetra(x), mon)}</td>
      <td style="padding:6px 10px; text-align:right; color:var(--text-secondary);">${mon === 'USD' ? (parseFloat(x.tipo_cambio) || 1).toFixed(3) : '—'}</td>
    </tr>`
  }).join('')
  const n = _rfin.sel.size
  document.getElementById('rfinOrigenesFoot').innerHTML = `<td></td><td colspan="5" style="padding:8px 10px;">${n} letra(s) seleccionada(s)</td>
    <td style="padding:8px 10px; text-align:right; font-weight:700; white-space:nowrap;">${_fm(_rfinTotalSaldos(), mon)}</td><td></td>`
}

window._rfinToggleOrigen = function (id, on) {
  if (!_rfin) return
  if (on) _rfin.sel.add(id); else _rfin.sel.delete(id)
  if (!_rfin.sel.size) { _rfin.sel.add(id); showToast('Debe quedar al menos una letra', 'warning') }
  _rfin.modalidad = _rfin.sel.size > 1 ? 'unificacion' : 'renovacion'
  document.getElementById('rfinBtnOk').textContent = _rfin.modalidad === 'renovacion' ? '💾 Renovar letra' : '💾 Unificar letras'
  _rfinPintarOrigenes()
  if (!_rfin.tcEditado) window._rfinTCSugerido()
  window._rfinGenerar()
}

/** T.C. de las letras nuevas = promedio ponderado (por saldo) de las originales. */
window._rfinTCSugerido = function () {
  if (!_rfin) return
  const o = _rfinOrigenes()
  const tot = o.reduce((s, x) => s + _saldoLetra(x), 0)
  const tc = tot > 0 ? o.reduce((s, x) => s + _saldoLetra(x) * (parseFloat(x.tipo_cambio) || 1), 0) / tot : 1
  const inp = document.getElementById('rfinTCNueva')
  inp.value = _rfin.moneda === 'USD' ? tc.toFixed(4) : '1'
  inp.dataset.sugerido = inp.value
  _rfin.tcEditado = false
  window._rfinRecalc()
}

/** Fecha de pago (sección 2): define la fecha del abono, del movimiento bancario,
 *  del asiento y la emisión de las letras nuevas. Trae el T.C. de ese día. */
window._rfinCambioFecha = function () {
  if (!_rfin) return
  const f = document.getElementById('rfinFecha').value
  const necesitaTC = _rfin.moneda === 'USD' || (_monedaBanco(document.getElementById('rfinBanco').value) || _rfin.moneda) !== _rfin.moneda
  if (f && necesitaTC) getTipoCambioDia(f, { permitirApi: false }).then(r => {
    const v = _rfin.tipo === 'emitida' ? r?.venta : r?.compra
    if (v > 0) document.getElementById('rfinTCDia').value = v
    window._rfinGenerar()
  }).catch(() => window._rfinGenerar())
  else window._rfinGenerar()
}

window._rfinCambioCuenta = function () {
  if (!_rfin) return
  const m = _pintarMonedas('rfinMonedas', _rfin.moneda, document.getElementById('rfinBanco').value)
  if (m.distinta && !(parseFloat(document.getElementById('rfinTCDia').value) > 1)) {
    getTipoCambioDia(document.getElementById('rfinFecha').value, { permitirApi: false }).then(r => {
      const v = _rfin.tipo === 'emitida' ? r?.venta : r?.compra
      if (v > 0) document.getElementById('rfinTCDia').value = v
      window._rfinRecalc()
    }).catch(() => window._rfinRecalc())
  } else window._rfinRecalc()
}

window._rfinUbicacion = function (v, inicial = false) {
  if (!_rfin) return
  _rfin.ubicacion = v
  _segmento('rfinUbicSeg', [
    { v: 'cartera', t: '📁 En cartera', title: 'Paga directo al negocio' },
    { v: 'banco', t: '🏦 En banco', title: 'Operación en el banco: portes y comisión de renovación' }
  ], v, 'window._rfinUbicacion')
  if (!inicial) {
    const medio = document.getElementById('rfinMedio')
    if (v === 'banco') medio.value = 'banco_letra'
    else if (medio.value === 'banco_letra') medio.value = 'transferencia'
  }
  document.getElementById('rfinChkGastosWrap').style.display = v === 'banco' ? 'none' : 'flex'
  document.getElementById('rfinGastosBox').style.display = v === 'banco' || document.getElementById('rfinChkGastos').checked ? '' : 'none'
  window._rfinRecalc()
}

window._rfinTC_edit = function () { if (_rfin) _rfin.tcEditado = true; window._rfinRecalc() }

window._rfinToggleAbono = function () {
  const on = document.getElementById('rfinChkAbono').checked
  document.getElementById('rfinAbonoBox').style.display = on ? '' : 'none'
  if (on && !_n(document.getElementById('rfinAmort').value)) window._rfinDesdePct()
  else window._rfinGenerar()
}
window._rfinToggleGastos = function () {
  document.getElementById('rfinGastosBox').style.display = _rfin?.ubicacion === 'banco' || document.getElementById('rfinChkGastos').checked ? '' : 'none'
  window._rfinRecalc()
}
window._rfinToggleInteres = function () {
  const on = document.getElementById('rfinChkInteres').checked
  document.getElementById('rfinInteresBox').style.display = on ? '' : 'none'
  if (on && !_n(document.getElementById('rfinInteres').value)) {
    const fecha = document.getElementById('rfinFecha').value
    const s = _rfinOrigenes().reduce((t, x) => t + _interesSugerido(_saldoLetra(x), x.fecha_vencimiento, fecha).monto, 0)
    document.getElementById('rfinInteres').value = _r2(s).toFixed(2)
  }
  window._rfinRecalc()
}
window._rfinToggleIntRef = function () {
  document.getElementById('rfinIntRefBox').style.display = document.getElementById('rfinChkIntRef').checked ? '' : 'none'
  window._rfinGenerar()
}
// ── ND ↔ refinanciación, caso B (SQL 192) ──────────────────────────────────
// Si el cliente ya tiene una NOTA DE DÉBITO emitida y sin vincular (ej. FNDI-17 por el
// interés), se muestra aquí: «Usar como interés» llena el interés con su importe y, al
// guardar, la ND queda vinculada → su importe pasa a CANJEADO en la CxC de su factura.
window._rfinPintarND = function () {
  const box = document.getElementById('rfinNDBox')
  if (!box || !_rfin) return
  const mon = _rfin.moneda
  if (_rfin.nd) {
    box.innerHTML = `<div style="padding:8px 10px; border-radius:8px; background:rgba(34,197,94,.12); font-size:0.82rem;">🔗 Interés sustentado por la <b>${_esc(_rfin.nd.numero)}</b> (${mon} ${formatNumber(_rfin.nd.total)}${_rfin.nd.origen ? ` · ref. ${_esc(_rfin.nd.origen)}` : ''}). Al guardar, su importe queda canjeado en letras (no se cobra dos veces).
      <button type="button" class="btn btn-sm btn-secondary" style="margin-left:6px;" onclick="window._rfinQuitarND()">Quitar</button></div>`
    return
  }
  const l = _rfin.ndsLibres || []
  box.innerHTML = l.length ? `<div style="padding:8px 10px; border-radius:8px; background:rgba(245,158,11,.14); font-size:0.82rem;">
      ⚠ Este cliente tiene ${l.length === 1 ? 'una Nota de Débito emitida' : `${l.length} Notas de Débito emitidas`} sin vincular. Si el interés es el mismo, úsala para <b>no cobrarlo dos veces</b>:
      ${l.map(v => `<div style="display:flex; gap:8px; align-items:center; margin-top:6px; flex-wrap:wrap;">
        <b>${_esc(v.numero)}</b> ${mon} ${formatNumber(v.total)} <small style="color:var(--text-secondary);">${fechaDMY(v.fecha_emision)}${v.origen ? ` · ref. ${_esc(v.origen)}` : ''} · saldo en CxC ${formatNumber(v.saldoCxC)}</small>
        <button type="button" class="btn btn-sm btn-primary" onclick="window._rfinUsarND(${v.id})">Usar como interés</button></div>`).join('')}</div>` : ''
}
window._rfinUsarND = function (id) {
  const v = (_rfin?.ndsLibres || []).find(x => x.id === id)
  if (!v) return
  _rfin.nd = v
  const $ = i => document.getElementById(i)
  if (!$('rfinChkIntRef').checked) { $('rfinChkIntRef').checked = true; $('rfinIntRefBox').style.display = '' }
  $('rfinIntRefIgv').checked = _n(v.igv) > 0
  $('rfinIntRef').value = _n(v.total).toFixed(2)
  window._rfinIntRefDesdeMonto()
  window._rfinPintarND()
}
window._rfinQuitarND = function () { if (_rfin) { _rfin.nd = null; window._rfinPintarND(); window._rfinGenerar() } }

// IGV del interés de refinanciación (2026-11-28). En oficina se cobra el interés + IGV 18 %:
// ese interés es financiamiento de la venta → gravado con IGV y se sustenta con NOTA DE DÉBITO.
const IGV_INT_REF = 0.18
const _rfinIgvOn = () => !!document.getElementById('rfinIntRefIgv')?.checked
window._rfinIntRefDesdePct = function (soloIgv = false) {
  if (_rfinPorLetraActivo()) {
    // Modo "una por letra": el % se aplica a CADA fila (base sin IGV); luego cada una se puede corregir
    const p = _n(document.getElementById('rfinIntRefPct').value)
    if (!soloIgv) for (const f of _rfin.filas) f.int = _r6(f.saldo * p / 100)   // sin redondear: el % manda (hasta 6 decimales)
    return window._rfinRecalcPorLetra()
  }
  const pct = _n(document.getElementById('rfinIntRefPct').value)
  if (soloIgv && !pct) { window._rfinGenerar(); return }
  const base = _r2(_rfinTotalSaldos() - _rfinAmort())
  document.getElementById('rfinIntRef').value = _r2(base * pct / 100 * (_rfinIgvOn() ? 1 + IGV_INT_REF : 1)).toFixed(2)
  window._rfinGenerar()
}
window._rfinDesdePct = function () {
  const pct = Math.min(99.99, Math.max(0, _n(document.getElementById('rfinPct').value)))
  document.getElementById('rfinAmort').value = _r2(_rfinTotalSaldos() * pct / 100).toFixed(2)
  window._rfinGenerar()
}
window._rfinDesdeMonto = function () {
  const tot = _rfinTotalSaldos()
  const a = _n(document.getElementById('rfinAmort').value)
  document.getElementById('rfinPct').value = tot > 0 ? +(a / tot * 100).toFixed(2) : 0
  window._rfinGenerar()
}

const _rfinAmort = () => document.getElementById('rfinChkAbono')?.checked ? _n(document.getElementById('rfinAmort').value) : 0
const _rfinIntRef = () => document.getElementById('rfinChkIntRef')?.checked ? _n(document.getElementById('rfinIntRef').value) : 0
const _rfinADocumentar = () => _r2(_rfinTotalSaldos() - _rfinAmort() + _rfinIntRef())

function _impRfin() {
  const v = id => _n(document.getElementById(id)?.value)
  const conAbono = document.getElementById('rfinChkAbono')?.checked
  const verGastos = _rfin?.ubicacion === 'banco' || document.getElementById('rfinChkGastos')?.checked
  if (!conAbono) return { base: 0, intereses: 0, portes: 0, comision: 0, otros: 0 }
  return {
    base: v('rfinAmort'),
    intereses: document.getElementById('rfinChkInteres')?.checked ? v('rfinInteres') : 0,
    portes: verGastos ? v('rfinPortes') : 0, comision: verGastos ? v('rfinComision') : 0, otros: verGastos ? v('rfinOtros') : 0
  }
}

/** Reparte el total a documentar en N letras (la última absorbe los centavos). */
window._rfinGenerar = function (forzar = false) {
  if (!_rfin) return
  // En modo "una por letra" los cambios (amortización, IGV…) se re-reparten conservando el interés de cada fila;
  // el botón ⚡ Generar (forzar) vuelve al reparto en N letras iguales.
  if (!forzar && _rfinPorLetraActivo()) return window._rfinPorLetra(true)   // en modo "una por letra" el interés manda en cada fila
  const $ = i => document.getElementById(i)
  const total = _rfinADocumentar()
  const n = Math.min(60, Math.max(1, parseInt($('rfinCantidad').value || 1) || 1))
  const intervalo = Math.max(1, parseInt($('rfinIntervalo').value || 30) || 30)
  const primer = $('rfinPrimerVenc').value || _addDias($('rfinFecha').value, intervalo)
  const pref = $('rfinPrefijo').value.trim()
  const unica = _rfinOrigenes()[0]
  const base = Math.floor((total / n) * 100) / 100
  _rfin.filas = Array.from({ length: n }, (_, i) => ({
    numero: (n === 1 && _rfin.modalidad === 'renovacion' && !pref) ? _siguienteNumeroRenov(unica.numero_letra) : `${pref || 'LT-'}${String(i + 1).padStart(2, '0')}`,
    monto: i === n - 1 ? _r2(total - base * (n - 1)) : base,
    venc: _addDias(primer, i * intervalo)
  }))
  _rfinPintarFilas()
}
/**
 * ⇄ UNA POR CADA LETRA (2026-11-28) — práctica de oficina al unificar/renovar:
 * cada letra de origen da UNA letra nueva = su saldo + su interés (+ IGV), con el
 * N° de origen + "RF1" (376-11 → 376-11RF1 · 376-09-R → 376-09R1RF1 · …RF1 → …RF2).
 * Vencimientos: 1er vencimiento + "cada (días)", en orden de ANTIGÜEDAD DE LA DEUDA
 * (fecha de emisión de la letra origen; empate → vencimiento): las letras renovadas
 * después (09-R, 10-R) quedan al final, como hizo oficina con Cotton Lu (FFFI-376).
 * Interés por fila editable (base sin IGV). Por defecto: % del bloque 3 × saldo.
 * Caso real Cotton Lu: 80 por letra entera y 40 por media + IGV = USD 472.00.
 * Si hay amortización en el acto, se descuenta proporcional al saldo de cada letra.
 */
const _rfinPorLetraActivo = () => !!_rfin?.filas?.length && _rfin.filas.every(f => f.origenId)
function _numeroRefin(num) {
  const s = String(num || '').trim()
  const m = s.match(/^(.*)RF(\d+)$/)
  if (m) return `${m[1]}RF${parseInt(m[2]) + 1}`
  return s.replace(/-R(\d*)$/, (_, d) => `R${d || '1'}`) + 'RF1'
}
window._rfinPorLetra = function (conservar = false) {
  if (!_rfin) return
  const intPrev = conservar ? Object.fromEntries((_rfin.filas || []).filter(f => f.origenId).map(f => [f.origenId, f])) : {}
  const $ = i => document.getElementById(i)
  const orig = [..._rfinOrigenes()].sort((a, b) => String(a.fecha_emision).localeCompare(String(b.fecha_emision)) || String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)))
  if (!orig.length) { showToast('Marca las letras a refinanciar', 'warning'); return }
  const intervalo = Math.max(1, parseInt($('rfinIntervalo').value || 30) || 30)
  const primer = $('rfinPrimerVenc').value || _addDias($('rfinFecha').value, intervalo)
  const pct = _n($('rfinIntRefPct').value)
  const saldos = _rfinTotalSaldos(), amort = _rfinAmort()
  let amortResto = amort
  _rfin.filas = orig.map((l, i) => {
    const saldo = _saldoLetra(l)
    const am = i === orig.length - 1 ? _r2(amortResto) : _r2(saldos > 0 ? amort * saldo / saldos : 0)
    amortResto = _r2(amortResto - am)
    const neto = _r2(saldo - am)
    const p = intPrev[l.id]
    return { origenId: l.id, saldo: neto, int: p ? _n(p.int) : (pct ? _r2(neto * pct / 100) : 0), numero: p?.numero || _numeroRefin(l.numero_letra), monto: neto, venc: p?.venc || _addDias(primer, i * intervalo) }
  })
  $('rfinCantidad').value = orig.length
  if (!$('rfinChkIntRef').checked) { $('rfinChkIntRef').checked = true; $('rfinIntRefBox').style.display = '' }
  window._rfinRecalcPorLetra()
}
/** Monto de cada fila = saldo + interés × (1 + IGV); el total del interés va al bloque 3. */
window._rfinRecalcPorLetra = function (noPisarTotal = false) {
  if (!_rfinPorLetraActivo()) return
  const k = _rfinIgvOn() ? 1 + IGV_INT_REF : 1
  for (const f of _rfin.filas) f.monto = _r2(f.saldo + _r2(_n(f.int) * k))
  const total = _r2(_rfin.filas.reduce((s, f) => s + _r2(_n(f.int) * k), 0))
  if (!noPisarTotal) document.getElementById('rfinIntRef').value = total.toFixed(2)
  _rfinPintarFilas()
}

/**
 * Interés escrito como MONTO TOTAL (2026-11-28): es la forma exacta (ej. 472.00).
 * · Una por letra: el total (incl. IGV si está marcado) se reparte proporcional al saldo de
 *   cada letra; la última absorbe los céntimos → la suma da EXACTO el total escrito.
 * · Reparto normal: se regeneran las N letras.
 * En ambos casos el % se recalcula solo con 6 decimales (solo informativo).
 */
window._rfinIntRefDesdeMonto = function () {
  if (!_rfin) return
  const total = _n(document.getElementById('rfinIntRef').value)
  const k = _rfinIgvOn() ? 1 + IGV_INT_REF : 1
  const baseSaldo = _rfinPorLetraActivo() ? _r2(_rfin.filas.reduce((s, f) => s + _n(f.saldo), 0)) : _r2(_rfinTotalSaldos() - _rfinAmort())
  const pctEl = document.getElementById('rfinIntRefPct')
  if (pctEl) pctEl.value = baseSaldo > 0 ? String(+(total / k / baseSaldo * 100).toFixed(6)) : 0
  if (!_rfinPorLetraActivo()) { window._rfinGenerar(); return }
  let resto = total
  _rfin.filas.forEach((f, i) => {
    const cargo = i === _rfin.filas.length - 1 ? _r2(resto) : _r2(baseSaldo > 0 ? total * _n(f.saldo) / baseSaldo : 0)
    resto = _r2(resto - cargo)
    f.int = _r6(cargo / k)          // base sin IGV con 6 decimales → saldo + base×(1+IGV) = saldo + cargo exacto
  })
  window._rfinRecalcPorLetra(true)
}
window._rfinSetInt = function (i, v) {
  if (!_rfin?.filas[i]) return
  _rfin.filas[i].int = _n(v)
  const k = _rfinIgvOn() ? 1 + IGV_INT_REF : 1
  _rfin.filas[i].monto = _r2(_rfin.filas[i].saldo + _r2(_n(v) * k))
  const total = _r2(_rfin.filas.reduce((s, f) => s + _r2(_n(f.int) * k), 0))
  document.getElementById('rfinIntRef').value = total.toFixed(2)
  const m = document.getElementById(`rfinMonto${i}`); if (m) m.value = _rfin.filas[i].monto.toFixed(2)
  window._rfinRecalc()
}

window._rfinAgregarFila = function () {
  if (!_rfin) return
  const usado = _rfin.filas.reduce((s, f) => s + _n(f.monto), 0)
  const ult = _rfin.filas[_rfin.filas.length - 1]
  const pref = document.getElementById('rfinPrefijo').value.trim() || 'LT-'
  _rfin.filas.push({ numero: `${pref}${String(_rfin.filas.length + 1).padStart(2, '0')}`, monto: Math.max(0, _r2(_rfinADocumentar() - usado)), venc: ult?.venc ? _addDias(ult.venc, 30) : document.getElementById('rfinPrimerVenc').value })
  _rfinPintarFilas()
}
window._rfinQuitarFila = function (i) { if (_rfin.filas.length > 1) { _rfin.filas.splice(i, 1); _rfinPintarFilas() } else showToast('Debe quedar al menos una letra nueva', 'warning') }
window._rfinSet = function (i, campo, valor) {
  if (!_rfin?.filas[i]) return
  _rfin.filas[i][campo] = campo === 'monto' ? _n(valor) : valor
  if (campo === 'venc') { const td = document.getElementById(`rfinPlazo${i}`); if (td) td.textContent = (_diasEntre(document.getElementById('rfinFecha').value, valor) ?? '—') + ' d' }
  window._rfinRecalc()
}

function _rfinPintarFilas() {
  const tb = document.getElementById('rfinFilasBody')
  if (!tb) return
  const fecha = document.getElementById('rfinFecha').value
  const inp = 'style="width:100%; padding:6px 8px;"'
  const porLetra = _rfinPorLetraActivo()
  document.querySelectorAll('.rfin-col-porletra').forEach(th => { th.style.display = porLetra ? '' : 'none' })
  tb.innerHTML = _rfin.filas.map((f, i) => `<tr style="border-top:1px solid var(--border-color);">
      <td style="text-align:center; padding:6px 10px; color:var(--text-secondary);">${i + 1}</td>
      <td style="padding:6px 10px;"><input type="text" ${inp} value="${_esc(f.numero)}" oninput="window._rfinSet(${i}, 'numero', this.value)"></td>
      ${porLetra ? `<td style="text-align:right; padding:6px 10px; white-space:nowrap;" title="Saldo de la letra de origen${_n(f.saldo) ? '' : ''}">${formatNumber(f.saldo)}</td>
      <td style="padding:6px 10px;"><input type="number" step="0.01" min="0" style="width:100%; padding:6px 8px; text-align:right;" value="${_n(f.int).toFixed(2)}" oninput="window._rfinSetInt(${i}, this.value)"></td>` : ''}
      <td style="padding:6px 10px;"><input type="number" id="rfinMonto${i}" step="0.01" min="0.01" style="width:100%; padding:6px 8px; text-align:right;" value="${_n(f.monto).toFixed(2)}" oninput="window._rfinSet(${i}, 'monto', this.value)"></td>
      <td style="padding:6px 10px;"><input type="date" ${inp} value="${f.venc || ''}" onchange="window._rfinSet(${i}, 'venc', this.value)"></td>
      <td id="rfinPlazo${i}" style="text-align:right; padding:6px 10px; color:var(--text-secondary); font-size:0.85rem;">${_diasEntre(fecha, f.venc) ?? '—'} d</td>
      <td style="text-align:center; padding:6px;"><button type="button" class="btn btn-small btn-danger" title="Quitar" onclick="window._rfinQuitarFila(${i})">✕</button></td>
    </tr>`).join('')
  window._rfinRecalc()
}

window._rfinRecalc = function () {
  if (!_rfin) return
  const $ = i => document.getElementById(i)
  const mon = _rfin.moneda
  const saldos = _rfinTotalSaldos()
  const imp = _impRfin()
  const intRef = _rfinIntRef()
  const aDoc = _r2(saldos - imp.base + intRef)
  const enLetras = _r2(_rfin.filas.reduce((s, f) => s + _n(f.monto), 0))
  const dif = _r2(aDoc - enLetras)
  const lTipo = { tipo: _rfin.tipo }
  const { neto } = _calcLetraBanco(lTipo, imp)
  const tcN = $('rfinTCNueva')
  const tcAviso = $('rfinTCAviso')
  if (tcAviso) tcAviso.textContent = mon !== 'USD' ? '' : (Math.abs(_n(tcN.value) - _n(tcN.dataset.sugerido)) > 0.00005
    ? `⚠ Distinto del promedio ponderado (${tcN.dataset.sugerido}): generará diferencia de cambio.` : 'Promedio ponderado de las letras originales: sin diferencia de cambio.')
  const caja = (t, v, st = '') => `<div><div style="font-size:0.7rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${t}</div><div style="font-weight:700; font-size:1.02rem;${st}">${mon} ${formatNumber(v)}</div></div>`
  const colorDif = Math.abs(dif) < 0.01 ? 'var(--color-success)' : 'var(--color-danger)'
  // Interés: base + IGV y recordatorio de la Nota de Débito
  const det = $('rfinIntRefDet')
  if (det) {
    const igv = _rfinIgvOn() && intRef > 0 ? _r2(intRef - intRef / (1 + IGV_INT_REF)) : 0
    det.innerHTML = intRef > 0 ? `Interés ${mon} ${formatNumber(intRef)} = base ${formatNumber(_r2(intRef - igv))}${igv ? ` + IGV ${formatNumber(igv)}` : ''}.`
      + (_rfin?.nd ? ` <b style="color:var(--color-success);">🔗 Sustentado por la ${_esc(_rfin.nd.numero)}.</b>`
        : igv ? ' <b style="color:var(--color-warning);">⚠ Queda pendiente emitir la Nota de Débito por este interés: al emitirla en Ventas se vincula sola (y la campanita lo recuerda).</b>' : '') : ''
  }
  $('rfinResumen').innerHTML =
    caja('Saldos de origen', saldos) +
    caja('− Amortización', imp.base) +
    caja('+ Interés refinanc.', intRef) +
    caja('= A documentar', aDoc) +
    caja(`En ${_rfin.filas.length} letra(s) nueva(s)`, enLetras) +
    caja(Math.abs(dif) < 0.01 ? 'Cuadra ✔' : 'Diferencia', dif, ` color:${colorDif};`)
  // Detalle del pago en el acto: amortiza + intereses − gastos = neto (igual que en Cobrar letra)
  const conAb = document.getElementById('rfinChkAbono').checked
  document.getElementById('rfinResumenBancoWrap').style.display = conAb ? '' : 'none'
  if (conAb) {
    _pintarResumenLetra('rfinResumenBanco', { tipo: _rfin.tipo, moneda: mon }, imp, 'Amortiza')
    const g = []
    if (imp.portes) g.push(`Portes ${formatNumber(imp.portes)}`)
    if (imp.comision) g.push(`Comisión ${formatNumber(imp.comision)}`)
    if (imp.otros) g.push(`Otros ${formatNumber(imp.otros)}`)
    const cajaG = document.getElementById('rfinResumenBanco')?.children[2]
    if (cajaG && g.length) cajaG.insertAdjacentHTML('beforeend', `<small style="color:var(--text-secondary); font-size:0.7rem;">${g.join(' · ')}</small>`)
  }
  if (conAb) _pintarConversion('rfinResumenBanco', mon, $('rfinBanco').value, neto, parseFloat($('rfinTCDia').value))
  const btn = $('rfinBtnOk')
  if (btn && !btn.classList.contains('btn-cargando')) btn.disabled = Math.abs(dif) >= 0.01
}

window.confirmarRefinanciar = async function () {
  if (!_rfin) return
  const $ = i => document.getElementById(i)
  const origenes = _rfinOrigenes()
  const l0 = origenes[0]
  const emitida = _rfin.tipo === 'emitida'
  const fecha = $('rfinFecha').value
  const conAbono = $('rfinChkAbono').checked
  const imp = _impRfin()
  const intRef = _rfinIntRef()
  const saldos = _rfinTotalSaldos()
  const tcNueva = _rfin.moneda === 'USD' ? (parseFloat($('rfinTCNueva').value) || 0) : 1
  const filas = _rfin.filas.map(f => ({ ...f, numero: String(f.numero || '').trim(), monto: _n(f.monto) }))
  const ab = conAbono ? {
    ubicacion: _rfin.ubicacion, medio: $('rfinMedio').value, bancoId: parseInt($('rfinBanco').value || 0),
    numOp: $('rfinNumOp').value.trim() || null, recibo: $('rfinRecibo').value.trim() || null,
    tcDia: parseFloat($('rfinTCDia').value) || tcNueva || 1,
    amort: imp.base, interes: imp.intereses, portes: imp.portes, comision: imp.comision, otros: imp.otros
  } : null

  // ── Validaciones (de lo general a lo específico) ──
  if (!origenes.length) { showToast('Marca al menos una letra a refinanciar', 'warning'); return }
  if (!fecha) { showToast('Ingresa la fecha de pago (sección 2)', 'warning'); return }
  if (conAbono && fecha > _hoyISO() && !confirm(`La fecha de pago (${fechaDMY(fecha)}) es futura. ¿Continuar?`)) return
  if (_rfin.moneda === 'USD' && !(tcNueva > 0)) { showToast('Ingresa el T.C. de las letras nuevas', 'warning'); return }
  if (ab) {
    if (!ab.bancoId) { showToast('Selecciona la cuenta donde entra/sale el abono', 'warning'); return }
    const monCtaR = _monedaBanco(ab.bancoId)
    if (monCtaR && monCtaR !== _rfin.moneda && !(ab.tcDia > 1) && !confirm(`Letras en ${_rfin.moneda} y cuenta en ${monCtaR} con T.C. ${ab.tcDia}. ¿Seguro?`)) return
    if (ab.amort < 0) { showToast('La amortización no puede ser negativa', 'warning'); return }
    if (ab.amort >= saldos - 0.005) { showToast('Si paga todo el saldo no hay refinanciación: usa Cobrar/Pagar', 'warning'); return }
    if (!(ab.amort > 0 || ab.interes > 0 || ab.portes + ab.comision + ab.otros > 0)) { showToast('El abono está en 0: desmarca "Paga en el acto" o ingresa importes', 'warning'); return }
  }
  if (intRef < 0) { showToast('El interés de refinanciación no puede ser negativo', 'warning'); return }
  const ndVinc = emitida && intRef > 0 ? _rfin.nd : null
  if (ndVinc && Math.abs(intRef - _n(ndVinc.total)) >= 0.01 && !confirm(`El interés (${formatNumber(intRef)}) no es igual a la ${ndVinc.numero} (${formatNumber(ndVinc.total)}).\nSe vinculará igual: la ND sustenta el interés y su importe se canjea en letras.\n\n¿Continuar?`)) return
  if (!ndVinc && emitida && intRef > 0 && (_rfin.ndsLibres || []).some(v => Math.abs(_n(v.total) - intRef) < 0.01)
    && !confirm(`⚠ El cliente ya tiene una Nota de Débito por ${formatNumber(intRef)} sin vincular (${_rfin.ndsLibres.filter(v => Math.abs(_n(v.total) - intRef) < 0.01).map(v => v.numero).join(', ')}).\nSi es el mismo interés, Cancela y usa «Usar como interés» para no cobrarlo dos veces.\n\n¿Guardar SIN vincular?`)) return
  const aDoc = _r2(saldos - (ab?.amort || 0) + intRef)
  if (!filas.length) { showToast('Agrega al menos una letra nueva', 'warning'); return }
  const vistos = new Set()
  for (const [i, f] of filas.entries()) {
    if (!f.numero) { showToast(`Letra nueva ${i + 1}: falta el N°`, 'warning'); return }
    if (vistos.has(f.numero.toLowerCase())) { showToast(`N° repetido: ${f.numero}`, 'warning'); return }
    vistos.add(f.numero.toLowerCase())
    if (_letrasCache.some(x => String(x.numero_letra).toLowerCase() === f.numero.toLowerCase())) { showToast(`El N° ${f.numero} ya existe`, 'warning'); return }
    if (!(f.monto > 0)) { showToast(`Letra ${f.numero}: el monto debe ser mayor a 0`, 'warning'); return }
    if (!f.venc) { showToast(`Letra ${f.numero}: falta el vencimiento`, 'warning'); return }
    if (f.venc < fecha) { showToast(`Letra ${f.numero}: vence antes de la fecha de pago`, 'warning'); return }
  }
  const enLetras = _r2(filas.reduce((s, f) => s + f.monto, 0))
  if (Math.abs(enLetras - aDoc) >= 0.01) { showToast(`Las letras nuevas suman ${formatNumber(enLetras)} y deben sumar ${formatNumber(aDoc)}`, 'warning'); return }
  if (ab && emitida && !(await _reciboLibreGlobal(ab.recibo, _rfin.contactId))) return
  const modalidad = origenes.length > 1 ? 'unificacion' : 'renovacion'
  const neto = ab ? _calcLetraBanco({ tipo: _rfin.tipo }, { base: ab.amort, intereses: ab.interes, portes: ab.portes, comision: ab.comision, otros: ab.otros }).neto : 0
  if (!confirm(`${modalidad === 'renovacion' ? 'Renovar' : 'Unificar'} ${origenes.length} letra(s) (${origenes.map(x => x.numero_letra).join(', ')}):\n` +
    `• Saldos: ${formatNumber(saldos)}${ab ? `  • Amortiza: ${formatNumber(ab.amort)}` : ''}${intRef ? `  • Interés refinanc.: ${formatNumber(intRef)}` : ''}\n` +
    `• Nuevas: ${filas.map(f => `${f.numero} ${formatNumber(f.monto)} (${fechaDMY(f.venc)})`).join(', ')}\n` +
    (ab ? `• Banco: ${formatNumber(Math.abs(neto))} ${(emitida ? neto >= 0 : neto < 0) ? 'ingreso' : 'egreso'}\n` : '') + '\n¿Continuar?')) return

  const user = getCurrentUser()
  const creadas = []
  let refin = null
  let conAsiento = false
  try {
    // 1) Cabecera + orígenes
    const cabRefin = {
      empresa_id: _empDoc(l0) ?? empresaTrabajoCtx(),
      tipo: _rfin.tipo, modalidad, contact_id: _rfin.contactId, fecha, moneda: _rfin.moneda, tipo_cambio: tcNueva,
      total_saldos: saldos, monto_abono: ab?.amort || 0, interes_refin: intRef, total_nuevas: enLetras,
      observaciones: $('rfinObs').value.trim() || null, created_by: user?.db_id || null
    }
    // SQL 192: base/IGV del interés y si requiere ND (interés con IGV en letras por cobrar)
    const igvInt = intRef > 0 && (_rfinIgvOn() || (ndVinc && _n(ndVinc.igv) > 0)) ? _r2(intRef - intRef / (1 + IGV_INT_REF)) : 0
    const ndRequerida = emitida && intRef > 0 && (igvInt > 0 || !!ndVinc)
    try {
      refin = await _sb(supabase.from('letras_refinanciacion').insert({ ...cabRefin, interes_base: _r2(intRef - igvInt), interes_igv: igvInt, nd_requerida: ndRequerida }).select().single())
    } catch (eCol) {
      if (!/column|nd_requerida|interes_base/i.test(eCol.message)) throw eCol
      console.warn('SQL 192 pendiente: refinanciación sin datos de ND', eCol.message)
      refin = await _sb(supabase.from('letras_refinanciacion').insert(cabRefin).select().single())
    }
    await _sb(supabase.from('letras_refinanciacion_origen').insert(origenes.map(x => ({
      refinanciacion_id: refin.id, letra_id: x.id, saldo: _saldoLetra(x), estado_previo: x.estado, monto_pagado_previo: _n(x.monto_pagado)
    }))))
    // 2) Letras nuevas (heredan documento/cuota si todas las de origen son del mismo)
    const comun = campo => { const v = origenes.map(x => x[campo] || null); return v.every(z => z === v[0]) ? v[0] : null }
    for (const f of filas) {
      const nueva = await addLetraCambio({
        empresa_id: _empDoc(l0),
        numero_letra: f.numero, tipo: _rfin.tipo, contact_id: _rfin.contactId,
        venta_id: comun('venta_id'), compra_id: comun('compra_id'), cxc_id: comun('cxc_id'), cxp_id: comun('cxp_id'),
        cuota_cobrar_id: comun('cuota_cobrar_id'), cuota_pagar_id: comun('cuota_pagar_id'),
        moneda: _rfin.moneda, tipo_cambio: tcNueva, monto: f.monto, fecha_emision: fecha, fecha_vencimiento: f.venc,
        estado: 'cartera', refinanciacion_id: refin.id, letra_origen_id: origenes.length === 1 ? l0.id : null,
        observaciones: `${modalidad === 'renovacion' ? 'Renovación' : 'Unificación'} de ${origenes.map(x => x.numero_letra).join(', ')}`,
        created_by: user?.db_id || null
      })
      if (!nueva?.id) throw new Error(`No se pudo crear la letra ${f.numero} (¿N° duplicado o falta el SQL 77?)`)
      creadas.push(nueva)
    }
    // 3) Asiento único
    const asiento = await _asientoLetras({
      ref: `LETRA-REFIN-${refin.id}`, tipoMov: modalidad === 'renovacion' ? 'Renovación Letra' : 'Unificación Letras', fecha, l: l0,
      descripcion: `${modalidad === 'renovacion' ? 'Renovación' : 'Unificación'} ${origenes.map(x => x.numero_letra).join(', ')} → ${filas.map(f => f.numero).join(', ')}`,
      origenes: origenes.map(x => ({ letra: x, monto: _saldoLetra(x) })), nuevas: filas, tcNueva, intRef, intConND: ndRequerida,
      abono: ab ? { ...ab } : null, renov: !!ab && ab.ubicacion === 'banco'
    })
    conAsiento = true
    await _sb(supabase.from('letras_refinanciacion').update({ asiento_id: asiento?.id || null }).eq('id', refin.id))
    // 4) Abono en el acto (banco + recibo)
    if (ab) {
      const fila = await _insAbono({
        letra_id: origenes.length === 1 ? l0.id : null, refinanciacion_id: refin.id, tipo: _rfin.tipo, contact_id: _rfin.contactId,
        tipo_abono: modalidad, ubicacion: ab.ubicacion, medio: ab.medio, fecha, banco_id: ab.bancoId, moneda: _rfin.moneda,
        tipo_cambio: ab.tcDia, monto_amortizado: ab.amort, interes: ab.interes, gasto_portes: ab.portes,
        gasto_comision: ab.comision, gasto_otros: ab.otros, monto_neto: neto, numero_operacion: ab.numOp,
        numero_recibo: ab.recibo, estado_previo: l0.estado, asiento_id: asiento?.id || null, created_by: user?.db_id || null
      })
      const mov = await _registrarMovimientoBancario({
        bancoId: ab.bancoId, tipo: (emitida ? neto >= 0 : neto < 0) ? 'ingreso' : 'egreso', fecha,
        concepto: `${modalidad === 'renovacion' ? 'Renovación' : 'Unificación'} letra(s) ${origenes.map(x => x.numero_letra).join(', ')} — ${_nombreContacto(_rfin.contactId)}${ab.recibo ? ` (Rec. ${ab.recibo})` : ''}`,
        categoria: emitida ? 'Cobranza letras' : 'Pago letras', referencia: `LETRA-REFIN ${refin.id}`, numeroOperacion: ab.numOp,
        monto: Math.abs(neto), asientoId: asiento?.id || null, monedaMonto: _rfin.moneda, tc: ab.tcDia
      })
      if (mov?.id) await _updAbono(fila.id, { movimiento_banco_id: mov.id })
    }
    // 5) Orígenes → refinanciada
    for (const x of origenes) await _updLetra(x.id, { estado: 'refinanciada' })
    await _subirAdjuntosPendientes('rfin', 'letra', creadas[0].id)
    // 6) Caso B: la ND ya emitida queda vinculada y su importe canjeado (no se cobra en CxC y en letras)
    if (ndVinc) {
      try { const r = await vincularNDaRefin(ndVinc.id, refin.id); showToast(`🔗 ${ndVinc.numero} vinculada: ${formatNumber(r.canjeado)} canjeados en letras`, 'info', 7000) }
      catch (eNd) { showToast(`Refinanciación guardada, pero no se pudo vincular la ${ndVinc.numero}: ${eNd.message}. Vincúlala desde el detalle de una letra nueva.`, 'warning', 12000) }
    }
    window.closeModal('modal-refinanciar-letras')
    showToast(`${modalidad === 'renovacion' ? 'Renovación' : 'Unificación'} registrada ✅ — nuevas: ${creadas.map(c => c.numero_letra).join(', ')}${asiento?.numero_asiento ? ` / ${asiento.numero_asiento}` : ''}`, 'success', 8000)
    _rfin = null
    _letSel.clear()
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) {
    console.error('confirmarRefinanciar:', e)
    if (!conAsiento) {
      // Falló antes del asiento: se revierte todo lo creado (letras nuevas + cabecera)
      for (const c of creadas) { try { await deleteLetraCambio(c.id) } catch (_) {} }
      if (refin?.id) { try { await supabase.from('letras_refinanciacion').delete().eq('id', refin.id) } catch (_) {} }
      showToast('Error: ' + e.message + ' — no se guardó nada.', 'danger', 10000)
    } else {
      showToast(`Error a mitad de la refinanciación #${refin.id}: ${e.message}. Ábrela desde una letra nueva y usa "Deshacer refinanciación".`, 'danger', 12000)
      _refrescarTodo(); await _recargarTrasLetra()
    }
  }
}

function _siguienteNumeroRenov(numero) {
  const base = String(numero).replace(/-R\d*$/, '')
  const usados = new Set((_letrasCache || []).map(x => x.numero_letra))
  if (!usados.has(`${base}-R`)) return `${base}-R`
  let i = 2
  while (usados.has(`${base}-R${i}`)) i++
  return `${base}-R${i}`
}

// ── Detalle de letra: estado de la ND del interés (SQL 192) ─────────────────
function _htmlNDRefin(ro) {
  const r = ro?.ref
  if (!r || r.tipo !== 'emitida' || !(_n(r.interes_refin) > 0)) return ''
  if (ro.nd) return `<div style="margin-top:4px;">🔗 Interés sustentado por la <b>${_esc(ro.nd.numero)}</b>${_n(r.nd_monto_canjeado) ? ` · ${_fm(r.nd_monto_canjeado, r.moneda)} canjeados en letras` : ''}
    <button class="btn btn-sm btn-secondary" style="margin-left:6px;" onclick="window._refinDesvincularND(${r.id})">Desvincular</button></div>`
  if (r.nd_requerida === false) return `<div style="margin-top:4px; color:var(--text-secondary);">Interés marcado como «no requiere ND». <a href="#" onclick="event.preventDefault(); window._refinRequiereND(${r.id}, true)">Volver a exigir ND</a></div>`
  const libres = ro.ndsLibres || []
  return `<div style="margin-top:6px; padding:8px 10px; border-radius:8px; background:rgba(245,158,11,.14);">⚠ Interés <b>sin Nota de Débito</b>. Emítela en Ventas (sobre la factura) y se vinculará sola${libres.length ? ', o vincula una ya emitida:' : '.'}
    ${libres.length ? `<div style="display:flex; gap:6px; align-items:center; margin-top:6px; flex-wrap:wrap;"><select id="refinNDSel-${r.id}" style="width:auto; min-width:220px;">${libres.map(v => `<option value="${v.id}">${_esc(v.numero)} · ${v.moneda} ${formatNumber(v.total)}${v.origen ? ` · ref. ${_esc(v.origen)}` : ''}</option>`).join('')}</select>
      <button class="btn btn-sm btn-primary" onclick="window._refinVincularND(${r.id})">🔗 Vincular</button></div>` : ''}
    <div style="margin-top:6px;"><a href="#" onclick="event.preventDefault(); window._refinRequiereND(${r.id}, false)">No requiere ND</a></div></div>`
}
window._refinVincularND = async function (refId) {
  const ndId = parseInt(document.getElementById(`refinNDSel-${refId}`)?.value || 0)
  if (!ndId) return
  if (!confirm('Vincular esta Nota de Débito al interés de la refinanciación:\n• La ND queda como sustento del interés.\n• Su importe pasa a CANJEADO en la CxC de su factura (ya está dentro de las letras).\n\n¿Continuar?')) return
  try { const r = await vincularNDaRefin(ndId, refId); showToast(`ND vinculada ✅ — ${formatNumber(r.canjeado)} canjeados en letras`, 'success'); window.closeModal('modal-detalle-cp'); _refrescarTodo(); await _recargarTrasLetra() }
  catch (e) { showToast('No se pudo vincular: ' + e.message, 'danger', 9000) }
}
window._refinDesvincularND = async function (refId) {
  if (!confirm('Desvincular la Nota de Débito: su importe vuelve a quedar como saldo pendiente de su factura (y el interés seguirá dentro de las letras).\n\n¿Continuar?')) return
  try { await desvincularND({ refinId: refId }); showToast('ND desvinculada', 'info'); window.closeModal('modal-detalle-cp'); _refrescarTodo(); await _recargarTrasLetra() }
  catch (e) { showToast('Error: ' + e.message, 'danger') }
}
window._refinRequiereND = async function (refId, requiere) {
  try { await marcarNoRequiereND(refId, requiere); showToast(requiere ? 'El interés vuelve a exigir ND' : 'Marcado: no requiere ND', 'info'); window.closeModal('modal-detalle-cp') }
  catch (e) { showToast('Error: ' + e.message, 'danger') }
}

/** Deshace una refinanciación completa (desde cualquiera de sus letras nuevas o de origen). */
async function _deshacerRefinanciacion(refId) {
  const refin = await _sb(supabase.from('letras_refinanciacion').select('*').eq('id', refId).single())
  const origen = await _sb(supabase.from('letras_refinanciacion_origen').select('*').eq('refinanciacion_id', refId))
  const nuevas = await _sb(supabase.from('letras_cambio').select('*').eq('refinanciacion_id', refId))
  const bloqueo = nuevas.find(x => x.estado !== 'cartera' || _n(x.monto_pagado) > 0)
  if (bloqueo) throw new Error(`La letra nueva ${bloqueo.numero_letra} ya tiene movimientos (${bloqueo.estado}${_n(bloqueo.monto_pagado) ? ', con abonos' : ''}). Revierte eso primero.`)
  const abonos = await _sb(supabase.from('letras_abonos').select('*').eq('refinanciacion_id', refId))
  const avisos = []
  for (const ab of abonos) {
    const mov = await _movPorId(ab.movimiento_banco_id)
    if (mov) await _eliminarMovimientoYSaldo(mov)
    else if (ab.banco_id) avisos.push('no se encontró el movimiento del abono')
    await _delAbono(ab.id)
  }
  for (const x of nuevas) {
    try { await eliminarAdjuntosDe('letra', x.id) } catch (_) {}
    const ok = await deleteLetraCambio(x.id)
    if (ok === false) throw new Error(`No se pudo eliminar la letra ${x.numero_letra}`)
  }
  for (const o of origen) await _updLetra(o.letra_id, { estado: o.estado_previo, monto_pagado: _n(o.monto_pagado_previo) })
  // SQL 192: si tenía ND vinculada, su importe vuelve a quedar pendiente en la CxC de su factura
  if (refin.nd_venta_id) { try { await desvincularND({ refinId: refId }); avisos.push('la Nota de Débito vinculada volvió a quedar como saldo de su factura') } catch (e) { avisos.push('ND no desvinculada: ' + e.message) } }
  await _sb(supabase.from('letras_refinanciacion').delete().eq('id', refId))
  if (refin.asiento_id) { try { await eliminarAsientoContable(refin.asiento_id) } catch (e) { avisos.push('asiento no eliminado: ' + e.message) } }
  return { avisos, nuevas, origen }
}

window.deshacerRefinanciacion = async function (refId) {
  try {
    const origen = await _sb(supabase.from('letras_refinanciacion_origen').select('letra_id').eq('refinanciacion_id', refId))
    const nuevas = await _sb(supabase.from('letras_cambio').select('numero_letra').eq('refinanciacion_id', refId))
    const nom = id => _letrasCache.find(x => x.id === id)?.numero_letra || `#${id}`
    if (!confirm(`Deshacer la refinanciación #${refId}:\n• Se eliminan las letras nuevas: ${nuevas.map(x => x.numero_letra).join(', ')}\n• Se borran su asiento, el abono y el movimiento bancario (si hubo)\n• Vuelven a su estado anterior: ${origen.map(o => nom(o.letra_id)).join(', ')}\n\n¿Continuar?`)) return
    const r = await _deshacerRefinanciacion(refId)
    if (r.avisos.length) showToast('⚠️ ' + r.avisos.join('; '), 'warning')
    showToast('Refinanciación deshecha ✅', 'success')
    window.closeModal?.('modal-detalle-cp')
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) { showToast('Error: ' + e.message, 'danger', 9000) }
}

/** Id de la refinanciación que cerró una letra 'refinanciada'. */
async function _refinQueCerro(letraId) {
  const r = await _sb(supabase.from('letras_refinanciacion_origen').select('refinanciacion_id').eq('letra_id', letraId).order('id', { ascending: false }).limit(1))
  return r?.[0]?.refinanciacion_id || null
}

// ── Selección múltiple en la tabla de letras (para Unificar) ──
const _letSel = new Set()
window._letToggleSel = function (id, on, chk) {
  if (on) _letSel.add(id); else _letSel.delete(id)
  _letPintarBotonUnificar()
  _letPintarSelTodas()
}
function _letPintarBotonUnificar() {
  const b = document.getElementById('btnUnificarLetras')
  if (!b) return
  b.disabled = _letSel.size < 2
  b.textContent = `🔗 Unificar letras${_letSel.size ? ` (${_letSel.size})` : ''}`
  b.title = _letSel.size < 2 ? 'Marca 2 o más letras con saldo del mismo cliente y moneda' : ''
}
window.unificarSeleccionadas = function () {
  if (_letSel.size < 2) { showToast('Marca al menos 2 letras', 'warning'); return }
  // Solo se unifican letras del mismo tipo, cliente/proveedor y moneda
  const sel = _letrasCache.filter(x => _letSel.has(x.id))
  const grupos = new Set(sel.map(l => `${l.tipo}|${l.contact_id}|${_monedaLetra(l)}`))
  if (grupos.size > 1) { showToast('Las letras marcadas son de distintos clientes, tipos o monedas: filtra por un cliente y vuelve a marcar.', 'warning', 8000); return }
  window.abrirRefinanciar([..._letSel], 'unificacion')
}

/** Deshace el cobro/pago de una letra del flujo ANTERIOR (sin abonos, previo al SQL 77). */

async function _revertirCancelacionLetraCore(l) {
    const avisos = []
    if (l.banco_id) {
      const mov = await _movDeLetra(l)
      if (mov) await _eliminarMovimientoYSaldo(mov)
      else avisos.push('no se encontró el movimiento bancario')
    }
    const asId = l.asiento_cobro_id
    const upd = await updateLetraCambio(l.id, { estado: 'cartera', banco_id: null, numero_operacion: null, asiento_cobro_id: null, updated_at: new Date().toISOString() })
    if (!upd) throw new Error('No se pudo actualizar la letra')
    if (asId) { try { await eliminarAsientoContable(asId) } catch (e) { avisos.push('asiento no eliminado: ' + e.message) } }
    l.estado = 'cartera'; l.banco_id = null; l.asiento_cobro_id = null
    return avisos
}

// ============================================================================
// LETRAS — VER DETALLE / EDITAR (estándar 👁 ✏️ ✕)
// ============================================================================

async function _recargarTrasLetra() {
  invalidarVarios(['letras_cambio', 'letras_abonos', 'cuentas_cobrar', 'cuentas_pagar', 'cuotas_cobrar', 'cuotas_pagar', 'movimientos_banco', 'bancos'])
  await window.cargarLetras()
  await Promise.all([cargarCxC(), cargarCxP()])
  calcularKPIs()
}

async function _getLetra(id) {
  _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
  return _letrasCache.find(x => Number(x.id) === Number(id))
}

async function _movDeLetra(l) {
  if (!l.banco_id) return null
  const { data } = await supabase.from('movimientos_banco').select('*')
    .eq('banco_id', l.banco_id).eq('referencia', `LETRA ${l.numero_letra}`).limit(1)
  return data?.[0] || null
}

async function _numeroAsiento(asId) {
  if (!asId) return '—'
  const { supabase } = await import('./supabase-client.js?v=67')
  const { data } = await supabase.from('journal_entries').select('numero_asiento').eq('id', asId).maybeSingle()
  return data?.numero_asiento || `#${asId}`
}

window.verDetalleLetra = async function (id) {
  const body = document.getElementById('detalle-cp-body')
  body.innerHTML = '<p style="text-align:center;">Cargando...</p>'
  window.openModal('modal-detalle-cp')
  try {
    const l = await _getLetra(id)
    if (!l) { body.innerHTML = '<p>Letra no encontrada.</p>'; return }
    const emitida = l.tipo === 'emitida'
    const abierta = _letraAbierta(l)
    const mon = l.moneda || 'PEN'
    const sinAbonos = _n(l.monto_pagado) <= 0
    let abonos = [], refinOrigen = null, refinCierre = null, refact = null
    try { abonos = await _abonosDeLetra(id) } catch (_) {}
    // Refacturación (SQL 214): la letra se canjeó por una factura nueva. El
    // monto canjeado vive dentro de monto_pagado, así que sin este bloque el
    // modal dice "PAGADO 3,723" sin explicar de dónde salió (2026-12-31).
    try {
      const ori = await _sb(supabase.from('refacturacion_origen').select('*').eq('letra_id', id))
      if (ori?.length) {
        const cab = await _sb(supabase.from('refacturaciones').select('*').in('id', ori.map(o => o.refacturacion_id)))
        const vtas = cab.length ? await _sb(supabase.from('ventas').select('id, numero, serie, correlativo, total, moneda, fecha_emision, estado').in('id', cab.map(c => c.venta_id).filter(Boolean))) : []
        refact = { ori, cab, vtaPorId: new Map(vtas.map(v => [v.id, v])) }
      }
    } catch (e) { console.warn('detalle refacturación:', e.message) }
    try {
      if (l.refinanciacion_id) {
        const [ref, ori, hermanas] = await Promise.all([
          _sb(supabase.from('letras_refinanciacion').select('*').eq('id', l.refinanciacion_id).single()),
          _sb(supabase.from('letras_refinanciacion_origen').select('*').eq('refinanciacion_id', l.refinanciacion_id)),
          _sb(supabase.from('letras_cambio').select('id, numero_letra, monto, fecha_vencimiento, estado').eq('refinanciacion_id', l.refinanciacion_id))
        ])
        refinOrigen = { ref, ori, hermanas }
        // SQL 192: ND que sustenta el interés (o NDs libres del cliente para vincular)
        if (ref.tipo === 'emitida' && _n(ref.interes_refin) > 0) {
          if (ref.nd_venta_id) refinOrigen.nd = (await _sb(supabase.from('ventas').select('id, numero, total').eq('id', ref.nd_venta_id)))[0] || { numero: '#' + ref.nd_venta_id }
          else refinOrigen.ndsLibres = await ndsLibres(ref.contact_id, ref.moneda)
        }
      }
      if (l.estado === 'refinanciada') {
        const rid = await _refinQueCerro(id)
        if (rid) {
          const [ref, nuevas] = await Promise.all([
            _sb(supabase.from('letras_refinanciacion').select('*').eq('id', rid).single()),
            _sb(supabase.from('letras_cambio').select('id, numero_letra, monto, fecha_vencimiento, estado').eq('refinanciacion_id', rid))
          ])
          refinCierre = { ref, nuevas }
        }
      }
    } catch (e) { console.warn('detalle refinanciación:', e.message) }

    document.getElementById('detalle-cp-titulo').textContent = `Letra ${l.numero_letra}`
    const btn = (txt, js, cls = 'btn-secondary') => `<button class="btn ${cls}" onclick="window.closeModal('modal-detalle-cp'); ${js}">${txt}</button>`
    document.getElementById('detalle-cp-acciones').innerHTML = `
      <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp')">Cerrar</button>
      ${l.estado === 'cartera' && sinAbonos ? btn('A banco', `window.abrirModalLetraBanco(${id})`) : ''}
      ${(l.estado === 'banco' || l.estado === 'cobranza') ? btn('Protestar', `window.cambiarEstadoLetra(${id},'protestada')`) : ''}
      ${abierta ? btn('🔄 Renovar', `window.abrirRenovarLetra(${id})`) : ''}
      ${abierta ? btn(emitida ? '💵 Cobrar / abonar' : '💵 Pagar / abonar', `window.abrirCancelarLetra(${id})`, 'btn-primary') : ''}
      ${l.estado !== 'refinanciada' ? btn('✏️ Editar', `window.abrirEditarLetra(${id})`) : ''}
      ${refinCierre ? btn('↩ Deshacer refinanciación', `window.deshacerRefinanciacion(${refinCierre.ref.id})`, 'btn-danger')
        : l.refinanciacion_id ? btn('↩ Deshacer refinanciación', `window.deshacerRefinanciacion(${l.refinanciacion_id})`, 'btn-danger')
        : `<button class="btn btn-danger" onclick="window.eliminarLetra(${id})">✕ Eliminar</button>`}`

    const doc = emitida ? (l.cxc_id ? await getCuentaCobrarById(l.cxc_id) : null) : (l.cxp_id ? await getCuentaPagarById(l.cxp_id) : null)
    const asCanje = await _numeroAsiento(l.asiento_emision_id || refinOrigen?.ref?.asiento_id)
    const fila = (k, v) => `<tr><td style="color:var(--text-secondary); width:40%;">${k}</td><td>${v}</td></tr>`
    const saldo = _saldoLetra(l)
    const asNums = await Promise.all(abonos.map(a => _numeroAsiento(a.asiento_id)))
    let adjLetra = []
    try { adjLetra = await getAdjuntos('letra', id) } catch (_) {}
    const tabla = (cab, filas, pie = '') => `<div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; margin:0; font-size:0.85rem;"><thead><tr style="background:var(--bg-secondary);">${cab}</tr></thead><tbody>${filas}</tbody>${pie}</table></div>`
    const listaLetras = arr => arr.map(x => `<a href="#" onclick="window.verDetalleLetra(${x.id}); return false;">${_esc(x.numero_letra)}</a> <small style="color:var(--text-secondary);">${_fm(x.monto, mon)} · ${x.estado}</small>`).join(' · ')

    body.innerHTML = `
      <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.88rem; line-height:1.6; display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap;">
        <div>
          <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${emitida ? 'Letra por cobrar' : 'Letra por pagar'} · ${l.estado}</div>
          <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(l.numero_letra)} — ${_esc(_nombreContacto(l.contact_id))}</div>
          <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">Canjea ${_esc(doc ? _descDocCP(doc) : (l.refinanciacion_id ? 'refinanciación de letras' : '—'))}</div>
        </div>
        <div style="display:grid; grid-template-columns:repeat(3, auto); gap:2px 18px; text-align:right;">
          <span style="color:var(--text-secondary); font-size:0.75rem;">MONTO</span><span style="color:var(--text-secondary); font-size:0.75rem;">PAGADO</span><span style="color:var(--text-secondary); font-size:0.75rem;">SALDO</span>
          <b>${_fm(l.monto, mon)}</b><b>${_fm(l.monto_pagado || 0, mon)}</b><b style="color:${saldo > 0 ? 'var(--color-warning)' : 'var(--color-success)'};">${_fm(saldo, mon)}</b>
        </div>
      </div>
      <table class="table-compact" style="width:100%; margin-top:10px;">
        ${fila('F. Emisión / Vencimiento', `${fechaDMY(l.fecha_emision)} → ${fechaDMY(l.fecha_vencimiento)}${abierta && _diasAtraso(l.fecha_vencimiento) ? ` <b style="color:var(--color-danger);">(${_diasAtraso(l.fecha_vencimiento)} d de atraso)</b>` : ''}`)}
        ${fila('Banco', _esc(l.banco_id ? (_bancosMap[l.banco_id]?.nombre || l.banco_id) : '—'))}
        ${mon === 'USD' ? fila('T.C. de la letra', parseFloat(l.tipo_cambio || 1).toFixed(4)) : ''}
        ${fila(l.refinanciacion_id ? 'Asiento de refinanciación' : 'Asiento de canje', asCanje)}
        ${refact ? fila('Desglose de «Pagado»', (() => {
          // "PAGADO" incluye el saldo canjeado, que NO es plata que entró.
          // Separarlo evita que alguien lea 3,723 cobrados cuando solo
          // ingresaron 2,881.84 (2026-12-31).
          const canje = refact.ori.reduce((t, o) => t + _n(o.monto_refacturado), 0)
          const real = _n(_n(l.monto_pagado) - canje)
          return `Cobrado en efectivo/banco: <b>${_fm(real, mon)}</b><br>
                  <span style="color:var(--text-secondary);">Canjeado por refacturación: ${_fm(canje, mon)} — no ingresó dinero</span>`
        })()) : ''}
        ${fila('Observaciones', _esc(l.observaciones || '—'))}
        ${fila('📎 Archivos adjuntos', _htmlAdjuntos('letra', id, adjLetra, false))}
      </table>

      ${refinOrigen ? `<h4 style="margin:16px 0 6px;">🔗 Nace de la ${refinOrigen.ref.modalidad === 'renovacion' ? 'renovación' : 'unificación'} #${refinOrigen.ref.id} (${fechaDMY(refinOrigen.ref.fecha)})</h4>
        <div style="font-size:0.85rem; line-height:1.8;">
          <div><span style="color:var(--text-secondary);">Letras de origen:</span> ${listaLetras(refinOrigen.ori.map(o => ({ id: o.letra_id, numero_letra: _letrasCache.find(x => x.id === o.letra_id)?.numero_letra || '#' + o.letra_id, monto: o.saldo, estado: 'saldo' })))}</div>
          <div><span style="color:var(--text-secondary);">Letras nuevas:</span> ${listaLetras(refinOrigen.hermanas)}</div>
          <div><span style="color:var(--text-secondary);">Saldos ${_fm(refinOrigen.ref.total_saldos, mon)} − abono ${_fm(refinOrigen.ref.monto_abono, mon)} + interés ${_fm(refinOrigen.ref.interes_refin, mon)} = </span><b>${_fm(refinOrigen.ref.total_nuevas, mon)}</b>${mon === 'USD' ? ` · T.C. ${parseFloat(refinOrigen.ref.tipo_cambio || 1).toFixed(4)}` : ''}</div>
          ${_htmlNDRefin(refinOrigen)}
        </div>` : ''}
      ${refinCierre ? `<h4 style="margin:16px 0 6px;">🔗 ${refinCierre.ref.modalidad === 'renovacion' ? 'Renovada' : 'Unificada'} en #${refinCierre.ref.id} (${fechaDMY(refinCierre.ref.fecha)})</h4>
        <div style="font-size:0.85rem;">Letras nuevas: ${listaLetras(refinCierre.nuevas)}</div>` : ''}

      ${refact ? refact.ori.map(o => {
        const c = refact.cab.find(x => x.id === o.refacturacion_id) || {}
        const v = refact.vtaPorId.get(c.venta_id)
        const doc = v ? (v.numero || `${v.serie}-${v.correlativo}`) : (c.venta_id ? `venta #${c.venta_id}` : '—')
        return `<h4 style="margin:16px 0 6px;">🔄 Refacturada en ${_esc(doc)} (${fechaDMY(c.fecha)})</h4>
        <div style="padding:10px 12px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.85rem; line-height:1.7;">
          <div>Saldo canjeado: <b>${_fm(o.monto_refacturado, mon)}</b> — no es un cobro: la deuda pasó a ${_esc(doc)}${v ? ` por ${_fm(v.total, v.moneda || mon)}` : ''}.</div>
          <div style="color:var(--text-secondary);">Antes del canje: saldo ${_fm(o.saldo_previo, mon)} · cobrado ${_fm(o.canjeado_previo, mon)} · estado «${_esc(o.estado_previo || '—')}»</div>
          ${v ? `<div style="margin-top:4px;">
            <a href="ventas.html?buscar=${encodeURIComponent(doc)}" target="_blank" rel="noopener">Ver ${_esc(doc)} en Ventas ↗</a>
            <small style="color:var(--text-secondary);">· ${_esc(v.estado || '')} · ${fechaDMY(v.fecha_emision)}</small></div>` : ''}
          <div style="margin-top:7px;">
            <button class="btn btn-small btn-danger" onclick="window.deshacerRefacturacion(${c.id})"
                    title="Restaura este documento al estado que tenía antes del canje">↩ Deshacer refacturación</button>
            ${v && v.estado !== 'anulada' ? `<small style="margin-left:7px; color:var(--text-secondary);">Requiere anular ${_esc(doc)} primero.</small>` : ''}
          </div>
        </div>` }).join('') : ''}

      <h4 style="margin:16px 0 6px;">💵 Abonos ${emitida ? '/ cobros' : '/ pagos'} (${abonos.length})</h4>
      ${abonos.length ? tabla(
        `<th>Fecha</th><th>Tipo</th><th>Medio / cuenta</th><th>Recibo</th><th>N° Op.</th><th style="text-align:right;">Amortiza (${mon})</th><th style="text-align:right;">Interés (${mon})</th><th style="text-align:right;">Gastos (${mon})</th><th style="text-align:right;">Neto (${mon})</th><th>Mov. / Asiento</th><th></th>`,
        abonos.map((a, i) => `<tr style="border-top:1px solid var(--border-color);">
          <td>${fechaDMY(a.fecha)}</td>
          <td><span class="badge ${a.tipo_abono === 'total' ? 'badge-success' : (a.tipo_abono === 'parcial' ? 'badge-warning' : 'badge-info')}">${_TIPOS_ABONO[a.tipo_abono] || a.tipo_abono}</span><br><small style="color:var(--text-secondary);">${a.ubicacion === 'banco' ? '🏦 banco' : '📁 cartera'}</small></td>
          <td>${_esc(_MEDIOS_LETRA[a.medio] || a.medio || '—')}<br><small style="color:var(--text-secondary);">${_esc(_bancosMap[a.banco_id]?.nombre || '—')}</small></td>
          <td><b>${_esc(a.numero_recibo || '—')}</b></td>
          <td>${_esc(a.numero_operacion || '—')}</td>
          <td style="text-align:right;">${formatNumber(a.monto_amortizado)}</td>
          <td style="text-align:right;">${formatNumber(a.interes || 0)}</td>
          <td style="text-align:right;">${formatNumber(_n(a.gasto_portes) + _n(a.gasto_comision) + _n(a.gasto_otros))}</td>
          <td style="text-align:right; font-weight:600;">${formatNumber(Math.abs(_n(a.monto_neto)))}</td>
          <td style="white-space:nowrap;">${a.movimiento_banco_id ? _numMB(a.movimiento_banco_id) : '—'}<br><small style="color:var(--text-secondary);">${asNums[i]}</small></td>
          <td>${a.tipo_abono === 'nota_credito' ? '<small style="color:var(--text-secondary);" title="Se revierte anulando o eliminando la Nota de Crédito en Ventas">por NC</small>' : a.refinanciacion_id ? '<small style="color:var(--text-secondary);">refinanc.</small>' : menuAccionesFila([
            { icono: '✏️', label: 'Editar abono', onclick: `window.closeModal('modal-detalle-cp'); window.abrirCancelarLetra(${id}, ${a.id})` },
            { separador: true },
            { icono: '✕', label: 'Eliminar abono', peligro: true, onclick: `window.eliminarAbonoLetra(${id}, ${a.id})` }
          ])}</td></tr>`).join(''),
        `<tfoot><tr style="border-top:2px solid var(--border-color); font-weight:bold;"><td colspan="5">Total</td>
          <td style="text-align:right;">${formatNumber(abonos.reduce((t, a) => t + _n(a.monto_amortizado), 0))}</td>
          <td style="text-align:right;">${formatNumber(abonos.reduce((t, a) => t + _n(a.interes), 0))}</td>
          <td style="text-align:right;">${formatNumber(abonos.reduce((t, a) => t + _n(a.gasto_portes) + _n(a.gasto_comision) + _n(a.gasto_otros), 0))}</td>
          <td style="text-align:right;">${formatNumber(abonos.reduce((t, a) => t + Math.abs(_n(a.monto_neto)), 0))}</td><td colspan="2"></td></tr></tfoot>`)
      : `<p style="color:var(--text-secondary);">${l.estado === 'refinanciada' ? 'Sin abonos directos: su saldo pasó a la refinanciación.' : 'Aún sin abonos.'}</p>`}`

    // ── Vista por pestañas (2026-10-27) ──
    const cardL = body.firstElementChild
    if (cardL) cardL.insertAdjacentHTML('beforeend', `<div class="dt-ins-fila" style="flex-basis:100%;">
        ${dtInsignia(l.estado, ['cobrada', 'pagada'].includes(l.estado) || !abierta)}
        ${dtInsignia(`${abonos.length} abono(s)`, true, 'Abonos')}
        ${abierta && _diasAtraso(l.fecha_vencimiento) ? dtInsignia(`${_diasAtraso(l.fecha_vencimiento)} d de atraso`, false) : ''}
      </div>`)
    tabularDetalle(body, {
      usarPrimerBloqueComoCabecera: true, primerTab: ['📋', 'Datos'],
      mapa: { 'Abonos': ['💵', 'Abonos'], 'Nace de': ['🔗', 'Origen'], 'Renovada': ['🔗', 'Refinanciación'], 'Unificada': ['🔗', 'Refinanciación'] }
    })
  } catch (e) {
    console.error('verDetalleLetra:', e)
    body.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>`
  }
}

let _edicionLetra = null   // { letra, maxMonto }

window.abrirEditarLetra = async function (id) {
  try {
    const l = await _getLetra(id)
    if (!l) { showToast('Letra no encontrada', 'danger'); return }
    if (l.estado === 'refinanciada') { showToast('Una letra refinanciada no se edita: deshaz la refinanciación desde Ver detalle.', 'warning', 6000); return }
    const emitida = l.tipo === 'emitida'
    await _refrescarCuotasDoc(emitida, emitida ? l.cxc_id : l.cxp_id)
    const cuota = emitida ? _cuotasCache.find(q => q.id === l.cuota_cobrar_id) : _cuotasPagarCache.find(q => q.id === l.cuota_pagar_id)
    const maxMonto = _r2((cuota ? saldoCuota(cuota) : 0) + parseFloat(l.monto || 0))
    _edicionLetra = { letra: l, maxMonto }

    const $ = i => document.getElementById(i)
    $('elet-titulo').textContent = `Editar letra ${l.numero_letra}`
    $('eletNumero').value = l.numero_letra
    $('eletFechaEmision').value = l.fecha_emision || ''
    $('eletFechaVenc').value = l.fecha_vencimiento || ''
    $('eletMonto').value = l.monto
    $('eletObs').value = l.observaciones || ''
    const pagado = _n(l.monto_pagado)
    const bloqueaMonto = pagado > 0 || !!l.refinanciacion_id
    $('eletMonto').readOnly = bloqueaMonto
    $('elet-info').textContent = l.refinanciacion_id
      ? `Letra de refinanciación #${l.refinanciacion_id}: el monto no se edita (deshaz la refinanciación para cambiarlo).`
      : pagado > 0
        ? `Tiene abonos por ${formatNumber(pagado)}: el monto no se edita. Los cobros/abonos se editan desde 👁 Ver detalle.`
        : `Canjea la cuota ${cuota?.numero_cuota ?? '—'} — monto máximo: ${l.moneda || 'PEN'} ${formatNumber(maxMonto)}`
    // Los cobros/abonos ya no se editan aquí (cada abono tiene su ⋮ en Ver detalle)
    $('elet-cobro').style.display = 'none'
    $('eletTCGroup').style.display = 'none'
    window.openModal('modal-editar-letra')
  } catch (e) {
    console.error('abrirEditarLetra:', e)
    showToast('Error: ' + e.message, 'danger')
  }
}

window.guardarEdicionLetra = async function () {
  if (!_edicionLetra) return
  const $ = i => document.getElementById(i)
  const btn = $('eletBtnOk')
  if (btn.disabled) return
  btn.disabled = true
  try {
    const l = await _getLetra(_edicionLetra.letra.id)
    if (!l) throw new Error('La letra ya no existe')
    const emitida = l.tipo === 'emitida'
    const nuevo = {
      numero_letra: $('eletNumero').value.trim(),
      fecha_emision: $('eletFechaEmision').value,
      fecha_vencimiento: $('eletFechaVenc').value,
      monto: _r2($('eletMonto').value),
      observaciones: $('eletObs').value.trim() || null
    }
    if (!nuevo.numero_letra) { showToast('Ingresa el N° de letra', 'warning'); return }
    if (!nuevo.fecha_emision || !nuevo.fecha_vencimiento) { showToast('Ingresa ambas fechas', 'warning'); return }
    if (!(nuevo.monto > 0)) { showToast('El monto debe ser mayor a 0', 'warning'); return }
    const delta = _r2(nuevo.monto - parseFloat(l.monto || 0))
    if (delta && (_n(l.monto_pagado) > 0 || l.refinanciacion_id)) { showToast('El monto no se edita en letras con abonos o de refinanciación', 'warning', 6000); return }
    if (!l.refinanciacion_id && nuevo.monto > _edicionLetra.maxMonto + 0.01) { showToast(`El monto supera el máximo de la cuota (${formatNumber(_edicionLetra.maxMonto)})`, 'warning'); return }

    // Letras de refinanciación: su asiento es el de la refinanciación (no se regenera)
    const cambioCanje = !l.refinanciacion_id && (delta !== 0 || nuevo.numero_letra !== l.numero_letra || nuevo.fecha_emision !== l.fecha_emision)
    if (cambioCanje && !confirm('Este cambio regenera el asiento de canje' + (delta ? ' y ajusta el canje de la cuota y del documento' : '') + '.\n\n¿Continuar?')) return

    if (cambioCanje) {
      if (l.asiento_emision_id) {
        await updateLetraCambio(l.id, { asiento_emision_id: null })
        try { await eliminarAsientoContable(l.asiento_emision_id) } catch (e) { console.warn('Asiento de canje no eliminado:', e.message) }
      }
      if (delta) {
        const cuota = emitida ? _cuotasCache.find(q => q.id === l.cuota_cobrar_id) : _cuotasPagarCache.find(q => q.id === l.cuota_pagar_id)
        if (cuota) {
          const canj = Math.max(0, _r2(parseFloat(cuota.monto_canjeado || 0) + delta))
          const qa = { ...cuota, monto_canjeado: canj }
          if (emitida) await updateCuotaCobrar(cuota.id, { monto_canjeado: canj, estado: estadoCuota(qa, true) })
          else         await updateCuotaPagar(cuota.id,  { monto_canjeado: canj, estado: estadoCuota(qa, false) })
        }
        await _aplicarCanjeDoc(l.tipo, emitida ? l.cxc_id : l.cxp_id, delta)
      }
    }
    const upd = await updateLetraCambio(l.id, { ...nuevo, updated_at: new Date().toISOString() })
    if (!upd) throw new Error('No se pudo actualizar la letra (¿N° de letra duplicado?)')
    if (cambioCanje) {
      const as = await _asientoLetra('canje', { ...l, ...nuevo }, null)
      if (as?.id) await updateLetraCambio(l.id, { asiento_emision_id: as.id })
    }
    window.closeModal('modal-editar-letra')
    showToast(`Letra ${nuevo.numero_letra} actualizada ✅`, 'success')
    _refrescarTodo()
    await _recargarTrasLetra()
  } catch (e) {
    console.error('guardarEdicionLetra:', e)
    showToast('Error al editar: ' + e.message, 'danger')
  } finally { btn.disabled = false }
}

// ============================================================================
// CUOTAS — VER DETALLE / EDITAR / ELIMINAR (estándar 👁 ✏️ ✕)
// ============================================================================
// Una cuota es una parte del cronograma del documento: la suma de cuotas debe
// seguir igual al total. Por eso:
//  ✏️ cambiar el monto compensa la diferencia en OTRA cuota (la última con
//     saldo suficiente); nunca por debajo de lo ya aplicado (cobrado/canjeado).
//  ✕ solo si la cuota no tiene nada aplicado ni letras; su monto pasa a la cuota
//     anterior (o a la siguiente si era la primera) y se renumeran.

const _esCxcDoc = t => t === 'cxc'

function _botonesCuota(tipoDoc, id) {
  return `<button class="btn btn-small btn-secondary" title="Ver detalle" onclick="window.verDetalleCuota('${tipoDoc}', ${id})">👁</button>
    <button class="btn btn-small btn-secondary" title="Editar" onclick="window.abrirEditarCuota('${tipoDoc}', ${id})">✏️</button>
    <button class="btn btn-small btn-danger" title="Eliminar" onclick="window.eliminarCuota('${tipoDoc}', ${id})">✕</button>`
}

/** Refresca SOLO las cuotas del documento de esa cuota (no toda la tabla). */
async function _cuotasFrescas(tipoDoc, cuotaId) {
  const esC = _esCxcDoc(tipoDoc)
  const { data } = await supabase.from(esC ? 'cuotas_cobrar' : 'cuotas_pagar').select(esC ? 'cxc_id' : 'cxp_id').eq('id', cuotaId).maybeSingle()
  const docId = data ? (esC ? data.cxc_id : data.cxp_id) : null
  if (docId) await _refrescarCuotasDoc(esC, docId)
  return esC ? _cuotasCache : _cuotasPagarCache
}
const _docIdDeCuota = (tipoDoc, q) => _esCxcDoc(tipoDoc) ? q.cxc_id : q.cxp_id
const _aplicadoCuota = (tipoDoc, q) => _r2(parseFloat(_esCxcDoc(tipoDoc) ? q.monto_cobrado : q.monto_pagado) + parseFloat(q.monto_retenido || 0) + parseFloat(q.monto_canjeado || 0))
const _updCuota = (tipoDoc, id, d) => _esCxcDoc(tipoDoc) ? updateCuotaCobrar(id, d) : updateCuotaPagar(id, d)
const _letrasDeCuota = (tipoDoc, qid) => (_letrasCache || []).filter(l => Number(_esCxcDoc(tipoDoc) ? l.cuota_cobrar_id : l.cuota_pagar_id) === Number(qid))

/** Vencimiento del documento = el de su última cuota (igual que al crear la venta/compra). */
async function _sincronizarVencimientoDoc(tipoDoc, docId) {
  const cuotas = (_esCxcDoc(tipoDoc) ? _cuotasCache : _cuotasPagarCache).filter(q => Number(_docIdDeCuota(tipoDoc, q)) === Number(docId) && q.estado !== 'anulado')
  if (!cuotas.length) return
  const ult = cuotas.map(q => String(q.fecha_vencimiento)).sort().pop()
  if (_esCxcDoc(tipoDoc)) await updateCuentaCobrar(docId, { fecha_vencimiento: ult })
  else                    await updateCuentaPagar(docId,  { fecha_vencimiento: ult })
}

window.verDetalleCuota = async function (tipoDoc, id) {
  const body = document.getElementById('detalle-cp-body')
  body.innerHTML = '<p style="text-align:center;">Cargando...</p>'
  window.openModal('modal-detalle-cp')
  try {
    const cuotas = await _cuotasFrescas(tipoDoc, id)
    const q = cuotas.find(x => Number(x.id) === Number(id))
    if (!q) { body.innerHTML = '<p>Cuota no encontrada.</p>'; return }
    const docId = _docIdDeCuota(tipoDoc, q)
    const doc = _esCxcDoc(tipoDoc) ? await getCuentaCobrarById(docId) : await getCuentaPagarById(docId)
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    const letras = _letrasDeCuota(tipoDoc, id)
    document.getElementById('detalle-cp-titulo').textContent = `Cuota ${q.numero_cuota} — ${_descDocCP(doc)}`
    document.getElementById('detalle-cp-acciones').innerHTML = `
      <button class="btn btn-secondary" onclick="window.accionDocCP('${tipoDoc}', ${docId}, 'ver')">← Documento</button>
      <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp'); window.abrirEditarCuota('${tipoDoc}', ${id})">✏️ Editar</button>
      <button class="btn btn-danger" onclick="window.eliminarCuota('${tipoDoc}', ${id})">✕ Eliminar</button>`
    const fila = (k, v) => `<tr><td style="color:var(--text-secondary); width:40%;">${k}</td><td>${v}</td></tr>`
    body.innerHTML = `
      <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.88rem; line-height:1.6;">
        <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">Cuota del cronograma · ${q.estado}</div>
        <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">Cuota ${q.numero_cuota} — ${_fm(q.monto, doc?.moneda)}</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_descDocCP(doc))} · ${_esc(_nombreContacto(doc?.contact_id))}</div>
      </div>
      <table class="table-compact" style="width:100%; margin-top:10px;">
        ${fila('Vencimiento', fechaDMY(q.fecha_vencimiento))}
        ${fila(_esCxcDoc(tipoDoc) ? 'Cobrado' : 'Pagado', _fm(_esCxcDoc(tipoDoc) ? q.monto_cobrado : q.monto_pagado, doc?.moneda))}
        ${_esCxcDoc(tipoDoc) ? fila('Retenido', _fm(q.monto_retenido || 0, doc?.moneda)) : ''}
        ${fila('Canjeado en letras', _fm(q.monto_canjeado || 0, doc?.moneda))}
        ${fila('Saldo', `<b>${_fm(saldoCuota(q), doc?.moneda)}</b>`)}
        ${q.hito ? fila('Hito', _esc(q.hito)) : ''}
        ${fila('Observaciones', _esc(q.observaciones || '—'))}
      </table>
      ${letras.length ? `<h4 style="margin:16px 0 6px;">Letras que canjean esta cuota</h4>
      <table class="table-compact" style="width:100%;"><tbody>${letras.map(l => `<tr><td>${_esc(l.numero_letra)}</td><td>${fechaDMY(l.fecha_vencimiento)}</td><td style="text-align:right; white-space:nowrap;">${_fm(l.monto, doc?.moneda)}</td><td>${l.estado}</td><td style="white-space:nowrap;">${_botonesLetra(l.id)}</td></tr>`).join('')}</tbody></table>` : ''}`
  } catch (e) {
    console.error('verDetalleCuota:', e)
    body.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>`
  }
}

let _edicionCuota = null   // { tipoDoc, id }

window.abrirEditarCuota = async function (tipoDoc, id) {
  try {
    const cuotas = await _cuotasFrescas(tipoDoc, id)
    const q = cuotas.find(x => Number(x.id) === Number(id))
    if (!q) { showToast('Cuota no encontrada', 'danger'); return }
    const hermanas = cuotas.filter(x => Number(_docIdDeCuota(tipoDoc, x)) === Number(_docIdDeCuota(tipoDoc, q)) && x.id !== q.id && x.estado !== 'anulado')
    _edicionCuota = { tipoDoc, id }
    document.getElementById('ecu-titulo').textContent = `Editar cuota ${q.numero_cuota}`
    document.getElementById('ecuFecha').value = q.fecha_vencimiento || ''
    document.getElementById('ecuMonto').value = q.monto
    document.getElementById('ecuMonto').readOnly = hermanas.length === 0
    document.getElementById('ecuObs').value = q.observaciones || ''
    document.getElementById('ecu-info').textContent = hermanas.length
      ? `Ya aplicado: ${formatNumber(_aplicadoCuota(tipoDoc, q))} (mínimo). Si cambias el monto, la diferencia se compensa en otra cuota para que el total no cambie.`
      : 'Es la única cuota: su monto es el total del documento y no se puede cambiar aquí.'
    window.openModal('modal-editar-cuota')
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
}

window.guardarEdicionCuota = async function () {
  if (!_edicionCuota) return
  const { tipoDoc, id } = _edicionCuota
  const btn = document.getElementById('ecuBtnOk')
  if (btn.disabled) return
  btn.disabled = true
  try {
    const cuotas = await _cuotasFrescas(tipoDoc, id)
    const q = cuotas.find(x => Number(x.id) === Number(id))
    if (!q) throw new Error('La cuota ya no existe')
    const docId = _docIdDeCuota(tipoDoc, q)
    const fecha = document.getElementById('ecuFecha').value
    const monto = _r2(document.getElementById('ecuMonto').value)
    const obs = document.getElementById('ecuObs').value.trim() || null
    if (!fecha) { showToast('Ingresa el vencimiento', 'warning'); return }
    if (!(monto > 0)) { showToast('El monto debe ser mayor a 0', 'warning'); return }
    const aplicado = _aplicadoCuota(tipoDoc, q)
    if (monto < aplicado - 0.01) { showToast(`El monto no puede ser menor a lo ya aplicado (${formatNumber(aplicado)})`, 'warning'); return }

    const delta = _r2(monto - parseFloat(q.monto))
    let compensa = null
    if (delta !== 0) {
      // La otra cuota que absorbe la diferencia: la de vencimiento más lejano que lo soporte.
      const hermanas = cuotas.filter(x => Number(_docIdDeCuota(tipoDoc, x)) === Number(docId) && x.id !== q.id && x.estado !== 'anulado')
        .sort((a, b) => String(b.fecha_vencimiento).localeCompare(String(a.fecha_vencimiento)) || b.numero_cuota - a.numero_cuota)
      compensa = hermanas.find(x => _r2(parseFloat(x.monto) - delta) >= _aplicadoCuota(tipoDoc, x) && _r2(parseFloat(x.monto) - delta) > 0)
      if (!compensa) { showToast('No hay otra cuota con saldo suficiente para compensar la diferencia', 'warning'); return }
      if (!confirm(`La cuota ${compensa.numero_cuota} pasará de ${formatNumber(compensa.monto)} a ${formatNumber(_r2(parseFloat(compensa.monto) - delta))} para que el total no cambie.\n\n¿Continuar?`)) return
    }

    const qNueva = { ...q, monto }
    const r = await _updCuota(tipoDoc, q.id, { fecha_vencimiento: fecha, monto, observaciones: obs, estado: estadoCuota(qNueva, _esCxcDoc(tipoDoc)) })
    if (!r) throw new Error('No se pudo actualizar la cuota')
    if (compensa) {
      const cNueva = { ...compensa, monto: _r2(parseFloat(compensa.monto) - delta) }
      await _updCuota(tipoDoc, compensa.id, { monto: cNueva.monto, estado: estadoCuota(cNueva, _esCxcDoc(tipoDoc)) })
    }
    await _refrescarCuotasDoc(_esCxcDoc(tipoDoc), docId)
    await _sincronizarVencimientoDoc(tipoDoc, docId)
    window.closeModal('modal-editar-cuota')
    showToast(`Cuota ${q.numero_cuota} actualizada ✅`, 'success')
    _refrescarTodo()
    await Promise.all([cargarCxC(), cargarCxP()])
  } catch (e) {
    console.error('guardarEdicionCuota:', e)
    showToast('Error: ' + e.message, 'danger')
  } finally { btn.disabled = false }
}

window.eliminarCuota = async function (tipoDoc, id) {
  try {
    const cuotas = await _cuotasFrescas(tipoDoc, id)
    const q = cuotas.find(x => Number(x.id) === Number(id))
    if (!q) return
    const docId = _docIdDeCuota(tipoDoc, q)
    const hermanas = cuotas.filter(x => Number(_docIdDeCuota(tipoDoc, x)) === Number(docId) && x.id !== q.id && x.estado !== 'anulado')
      .sort((a, b) => a.numero_cuota - b.numero_cuota)
    _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    if (!hermanas.length) { showToast('Es la única cuota del documento: no se puede eliminar.', 'warning'); return }
    if (_aplicadoCuota(tipoDoc, q) > 0.01 || _letrasDeCuota(tipoDoc, id).length) {
      showToast('La cuota tiene cobros/pagos o letras aplicados: elimínalos primero (o edita el monto).', 'warning', 6000); return
    }
    const destino = [...hermanas].reverse().find(x => x.numero_cuota < q.numero_cuota) || hermanas[0]
    if (!confirm(`¿Eliminar la cuota ${q.numero_cuota} (${formatNumber(q.monto)})?\n\nSu monto pasa a la cuota ${destino.numero_cuota} para que el total del documento no cambie, y las cuotas se renumeran.`)) return

    const dNueva = { ...destino, monto: _r2(parseFloat(destino.monto) + parseFloat(q.monto)) }
    await _updCuota(tipoDoc, destino.id, { monto: dNueva.monto, estado: estadoCuota(dNueva, _esCxcDoc(tipoDoc)) })
    const ok = _esCxcDoc(tipoDoc) ? await deleteCuotaCobrar(q.id) : await deleteCuotaPagar(q.id)
    if (ok === false) throw new Error('No se pudo eliminar la cuota')
    // Renumerar en orden ascendente (los números solo bajan: no chocan con el UNIQUE)
    let n = 1
    for (const x of hermanas) { if (x.numero_cuota !== n) await _updCuota(tipoDoc, x.id, { numero_cuota: n }); n++ }
    await _refrescarCuotasDoc(_esCxcDoc(tipoDoc), docId)
    await _sincronizarVencimientoDoc(tipoDoc, docId)
    window.closeModal?.('modal-detalle-cp')
    showToast(`Cuota eliminada ✅ — monto sumado a la cuota ${destino.numero_cuota < q.numero_cuota ? destino.numero_cuota : destino.numero_cuota - 1}`, 'success')
    _refrescarTodo()
    await Promise.all([cargarCxC(), cargarCxP()])
  } catch (e) {
    console.error('eliminarCuota:', e)
    showToast('Error: ' + e.message, 'danger')
  }
}

// ============================================================================
// TÉRMINOS DE PAGO — VER DETALLE (✏️ y ✕ ya existían)
// ============================================================================
window.verDetalleTerminoPago = async function (id) {
  const body = document.getElementById('detalle-cp-body')
  body.innerHTML = '<p style="text-align:center;">Cargando...</p>'
  window.openModal('modal-detalle-cp')
  try {
    const t = (await getTerminosConCuotas(true)).find(x => Number(x.id) === Number(id))
    if (!t) { body.innerHTML = '<p>Término no encontrado.</p>'; return }
    document.getElementById('detalle-cp-titulo').textContent = `Término: ${t.nombre}`
    document.getElementById('detalle-cp-acciones').innerHTML = `
      <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp')">Cerrar</button>
      <button class="btn btn-secondary" onclick="window.closeModal('modal-detalle-cp'); window.abrirModalTerminoPago(${id})">✏️ Editar</button>
      <button class="btn btn-danger" onclick="window.closeModal('modal-detalle-cp'); window.eliminarTerminoPago(${id})">✕ Eliminar</button>`
    const suma = t.cuotas.reduce((s, c) => s + (parseFloat(c.porcentaje) || 0), 0)
    body.innerHTML = `
      <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:0.88rem; line-height:1.6;">
        <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${t.tipo} · ${t.aplica_a === 'ambos' ? 'Ventas y compras' : t.aplica_a === 'venta' ? 'Solo ventas' : 'Solo compras'}</div>
        <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(t.nombre)}</div>
        <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(t.descripcion || '')}</div>
      </div>
      <h4 style="margin:16px 0 6px;">Cronograma (${t.cuotas.length} cuota(s) · suma ${suma}%)</h4>
      <table class="table-compact" style="width:100%;">
        <thead><tr><th>Orden</th><th style="text-align:right;">%</th><th style="text-align:right;">Días</th><th>Hito</th></tr></thead>
        <tbody>${t.cuotas.map(c => `<tr><td>${c.orden}</td><td style="text-align:right;">${parseFloat(c.porcentaje)}%</td><td style="text-align:right;">${c.dias}</td><td>${_esc(c.hito || '—')}</td></tr>`).join('')}</tbody>
      </table>`
  } catch (e) { body.innerHTML = `<p style="color:var(--color-danger);">Error: ${_esc(e.message)}</p>` }
}

// ============================================================================
// REPORTE — ESTADO DE CUENTA POR CLIENTE / PROVEEDOR (motor crearReporte)
// ============================================================================
// Cada fila es un movimiento del documento: cargo (lo que aumenta la deuda) o
// abono (lo que la baja). Saldo = cargo − abono → agrupado por contacto da lo
// que te debe cada cliente (o lo que debes a cada proveedor).
//   Cargos : factura/boleta, ND, letra (al canjear, reemplaza a la factura)
//   Abonos : NC, cobro/pago, retención IGV, anticipo aplicado, canje a letra,
//            cobro/pago de letra.
// Canje = abono en la factura + cargo en la letra (neto 0): la deuda sigue
// hasta que la letra se cobra.
async function construirEstadoCuenta() {
  try {
    // Asegura datos frescos de las 5 fuentes (usa la caché compartida)
    ;[_cxcList, _cxpList, _cobrosList, _pagosList, _letrasCache] = await Promise.all([
      cacheado('cuentas_cobrar', getCuentasCobrar), cacheado('cuentas_pagar', getCuentasPagar),
      cacheado('cobros', getCobros), cacheado('pagos_proveedores', getPagosProveedores),
      cacheado('letras_cambio', getLetrasCambio)
    ])
    const filas = []
    const push = (lado, contactId, moneda, fecha, tipo, documento, referencia, cargo, abono) => {
      if (!(cargo > 0.004) && !(abono > 0.004)) return
      filas.push({
        lado, contacto: _nombreContacto(contactId), moneda: moneda || 'PEN',
        fecha: fecha || '', mes: nombreMes(String(fecha || '').slice(0, 7)),
        tipo, documento, referencia: referencia || '',
        cargo: _r2(cargo), abono: _r2(abono), saldo: _r2(cargo - abono)
      })
    }
    const cxcMap = {}, cxpMap = {}
    for (const c of _cxcList) {
      if (c.estado === 'anulado') continue
      cxcMap[c.id] = c
      const doc = _descDocCP(c)
      push('Por cobrar', c.contact_id, c.moneda, c.fecha_emision, '1 · Comprobante', doc, c.fecha_vencimiento ? `Vence ${fechaDMY(c.fecha_vencimiento)}` : '', parseFloat(c.monto_total || 0), 0)
      push('Por cobrar', c.contact_id, c.moneda, c.fecha_emision, '2 · Nota de débito', doc, '', parseFloat(c.monto_notas_debito || 0), 0)
      push('Por cobrar', c.contact_id, c.moneda, c.fecha_emision, '3 · Nota de crédito', doc, '', 0, parseFloat(c.monto_notas_credito || 0))
      push('Por cobrar', c.contact_id, c.moneda, c.fecha_emision, '6 · Anticipo aplicado', doc, '', 0, parseFloat(c.monto_anticipo_aplicado || 0))
    }
    for (const c of _cxpList) {
      if (c.estado === 'anulado') continue
      cxpMap[c.id] = c
      const doc = _descDocCP(c)
      push('Por pagar', c.contact_id, c.moneda, c.fecha_emision, '1 · Comprobante', doc, c.fecha_vencimiento ? `Vence ${fechaDMY(c.fecha_vencimiento)}` : '', parseFloat(c.monto_total || 0), 0)
      push('Por pagar', c.contact_id, c.moneda, c.fecha_emision, '2 · Nota de débito', doc, '', parseFloat(c.monto_notas_debito || 0), 0)
      push('Por pagar', c.contact_id, c.moneda, c.fecha_emision, '3 · Nota de crédito', doc, '', 0, parseFloat(c.monto_notas_credito || 0))
      push('Por pagar', c.contact_id, c.moneda, c.fecha_emision, '6 · Anticipo aplicado', doc, '', 0, parseFloat(c.monto_anticipo_aplicado || 0))
    }
    for (const k of _cobrosList) {
      const c = cxcMap[k.cxc_id]; if (!c) continue
      push('Por cobrar', k.contact_id, c.moneda, k.fecha, '4 · Cobro', _descDocCP(c), k.referencia, 0, parseFloat(k.monto || 0))
      push('Por cobrar', k.contact_id, c.moneda, k.fecha, '5 · Retención IGV', _descDocCP(c), k.numero_comprobante_retencion || 'sin comprobante', 0, parseFloat(k.monto_retencion || 0))
    }
    for (const p of _pagosList) {
      const c = cxpMap[p.cxp_id]; if (!c) continue
      push('Por pagar', p.contact_id, c.moneda, p.fecha, '4 · Pago', _descDocCP(c), p.referencia, 0, parseFloat(p.monto || 0))
    }
    // Letras: canje (factura → letra), cargo de la letra y sus abonos reales
    // (fecha y monto de cada abono). Las letras de refinanciación no tienen
    // factura: su cargo nace del saldo refinanciado de las letras de origen.
    const abonosLetra = await _abonosTodosCache()
    const abonosPorLetra = {}
    for (const a of abonosLetra) if (a.letra_id) (abonosPorLetra[a.letra_id] ||= []).push(a)
    // Lo que pasa a letras nuevas = saldo de cada origen − su parte del abono en el acto
    // (el abono ya figura como "Cobro de letra"; el interés de refinanciación va dentro del cargo de la letra nueva).
    let origRefin = []
    try {
      const [{ data: ori }, { data: refs }] = await Promise.all([
        supabase.from('letras_refinanciacion_origen').select('letra_id, saldo, refinanciacion_id'),
        supabase.from('letras_refinanciacion').select('id, total_saldos, monto_abono')
      ])
      const rmap = Object.fromEntries((refs || []).map(r => [r.id, r]))
      origRefin = (ori || []).map(o => {
        const r = rmap[o.refinanciacion_id]
        const parte = r && parseFloat(r.total_saldos) > 0 ? parseFloat(o.saldo) / parseFloat(r.total_saldos) * parseFloat(r.monto_abono || 0) : 0
        return { ...o, traspaso: _r2(parseFloat(o.saldo || 0) - parte) }
      })
    } catch (_) {}
    for (const l of (_letrasCache || [])) {
      if (l.estado === 'anulada') continue
      const emitida = l.tipo === 'emitida'
      const c = emitida ? cxcMap[l.cxc_id] : cxpMap[l.cxp_id]
      if (!c && !l.refinanciacion_id) continue
      const lado = emitida ? 'Por cobrar' : 'Por pagar'
      const mon = l.moneda || c?.moneda
      const m = parseFloat(l.monto || 0)
      if (!l.refinanciacion_id) push(lado, l.contact_id, mon, l.fecha_emision, '7 · Canje a letra', _descDocCP(c), l.numero_letra, 0, m)
      push(lado, l.contact_id, mon, l.fecha_emision, '8 · Letra', `Letra ${l.numero_letra}`, `Vence ${fechaDMY(l.fecha_vencimiento)} · ${l.estado}${l.refinanciacion_id ? ` · refinanc. #${l.refinanciacion_id}` : ''}`, m, 0)
      const abs = abonosPorLetra[l.id] || []
      for (const a of abs) {
        const ref = [a.numero_recibo ? `Rec. ${a.numero_recibo}` : '', a.numero_operacion ? `Op. ${a.numero_operacion}` : ''].filter(Boolean).join(' · ')
        push(lado, l.contact_id, mon, a.fecha, emitida ? '9 · Cobro de letra' : '9 · Pago de letra', `Letra ${l.numero_letra}`, ref, 0, parseFloat(a.monto_amortizado || 0))
      }
      // Sin abonos registrados (flujo anterior al SQL 77): usa el estado de la letra
      if (!abs.length && l.estado === 'cobrada') push(lado, l.contact_id, mon, l.fecha_cobro || String(l.updated_at || l.fecha_vencimiento).slice(0, 10),
        emitida ? '9 · Cobro de letra' : '9 · Pago de letra', `Letra ${l.numero_letra}`, l.numero_operacion, 0, m)
      // Saldo que pasó a letras nuevas (renovación / unificación)
      for (const o of origRefin.filter(o => Number(o.letra_id) === Number(l.id))) {
        push(lado, l.contact_id, mon, l.updated_at ? String(l.updated_at).slice(0, 10) : l.fecha_vencimiento, '10 · Pasa a letra nueva', `Letra ${l.numero_letra}`, `Refinanc. #${o.refinanciacion_id}`, 0, o.traspaso)
      }
    }
    // Abonos en el acto de una unificación (no pertenecen a una sola letra)
    for (const a of abonosLetra.filter(a => !a.letra_id && a.refinanciacion_id)) {
      push(a.tipo === 'emitida' ? 'Por cobrar' : 'Por pagar', a.contact_id, a.moneda, a.fecha, a.tipo === 'emitida' ? '9 · Cobro de letra' : '9 · Pago de letra',
        `Refinanciación #${a.refinanciacion_id}`, a.numero_recibo ? `Rec. ${a.numero_recibo}` : '', 0, parseFloat(a.monto_amortizado || 0))
    }
    filas.sort((a, b) => a.contacto.localeCompare(b.contacto) || a.fecha.localeCompare(b.fecha))

    crearReporte('rep-estado-cuenta', {
      id: 'rep-estado-cuenta',
      titulo: 'Estado de cuenta por cliente / proveedor',
      descripcion: 'Todos los movimientos de cada contacto: comprobantes, notas, cobros/pagos, retenciones y letras. Saldo = cargos − abonos. Filtra una moneda para que los totales no mezclen PEN y USD.',
      datos: filas,
      dimensiones: [
        { key: 'contacto', label: 'Cliente / Proveedor' }, { key: 'lado', label: 'Por cobrar / pagar' },
        { key: 'moneda', label: 'Moneda' }, { key: 'documento', label: 'Documento' },
        { key: 'tipo', label: 'Tipo de movimiento' }, { key: 'mes', label: 'Fecha', tipo: 'fecha', campo: 'fecha' }
      ],
      medidas: [
        { key: 'cargo', label: 'Cargos', agg: 'sum', formato: 'money' },
        { key: 'abono', label: 'Abonos', agg: 'sum', formato: 'money' },
        { key: 'saldo', label: 'Saldo', agg: 'sum', formato: 'money', semaforo: true }
      ],
      filtros: [
        { key: 'contacto', label: 'Cliente / Proveedor', tipo: 'texto', campos: ['contacto', 'documento', 'referencia'], placeholder: 'Nombre, comprobante o referencia...' },
        { key: 'lado', label: 'Lado', tipo: 'select', opciones: ['Por cobrar', 'Por pagar'] },
        { key: 'moneda', label: 'Moneda', tipo: 'select', opciones: ['PEN', 'USD'] },
        { key: 'tipo', label: 'Tipo', tipo: 'select', opciones: [...new Set(filas.map(f => f.tipo))].sort() },
        { key: 'rango', label: 'Fecha', tipo: 'rango', campo: 'fecha' }
      ],
      agruparPorDefecto: ['contacto', 'documento'],
      medidasPorDefecto: ['cargo', 'abono', 'saldo'],
      kpis: (fs) => {
        const cargo = fs.reduce((s, f) => s + f.cargo, 0)
        const abono = fs.reduce((s, f) => s + f.abono, 0)
        const monedas = new Set(fs.map(f => f.moneda))
        return [
          { label: 'Cargos', valor: cargo, formato: 'money' },
          { label: 'Abonos', valor: abono, formato: 'money', color: 'var(--color-success)' },
          { label: monedas.size > 1 ? 'Saldo (⚠ mezcla PEN+USD)' : 'Saldo', valor: cargo - abono, formato: 'money', color: 'var(--color-warning)' },
          { label: 'Contactos', valor: new Set(fs.map(f => f.contacto)).size, formato: 'int' },
          { label: 'Movimientos', valor: fs.length, formato: 'int' }
        ]
      }
    })
  } catch (e) {
    console.error('construirEstadoCuenta:', e)
    const el = document.getElementById('rep-estado-cuenta')
    if (el) el.innerHTML = `<p class="reporte-vacio">No se pudo armar el estado de cuenta: ${_esc(e.message)}</p>`
  }
}

// ============================================================================
// REGISTRAR COBRO / PAGO — MONEDAS (factura en una moneda, dinero en otra)
// ============================================================================
// "Se aplica a la factura" (cobroMonto / pagoMonto) es SIEMPRE la moneda del
// documento: es lo que baja el saldo de la CxC/CxP y de sus cuotas.
// "Importe recibido/pagado" es la moneda en que se movió el dinero (la de la
// cuenta bancaria). T.C. = soles por 1 dólar. Se puede digitar cualquiera de
// los dos importes y el otro se recalcula.

/** USD→PEN multiplica por T.C.; PEN→USD divide. Misma moneda: igual. */
function _convMoneda(monto, de, a, tc) {
  monto = parseFloat(monto) || 0
  if (!de || !a || de === a) return monto
  const t = parseFloat(tc) || 1
  return de === 'USD' ? monto * t : monto / t
}

// ── DIFERENCIA AL LIQUIDAR: redondeo vs. diferencia de cambio ───────────────
// Criterio contable (no cosmético), documentado en assets/sql/248:
//  • Documento en PEN cobrado/pagado en otra moneda → la partida monetaria está
//    en la moneda funcional: NO hay exposición cambiaria. El residuo es
//    REDONDEO DE CONVERSIÓN → 759911 (ingreso) / 659311 (gasto).
//  • Documento en moneda extranjera → partida monetaria en ME. Si el T.C. de
//    liquidación difiere del de emisión hay DIFERENCIA DE CAMBIO real
//    (NIC 21 p.28 / art. 61 LIR) → 776111 (ganancia) / 676111 (pérdida).
// Devuelve { monto, cuenta, etiqueta } con monto > 0 = ganancia.
window._difAlLiquidar = function (monDoc, montoRecibido, monedaMov, tc, montoAplicado, tipo = 'cobro') {
  const movEnDoc = _r2(_convMoneda(montoRecibido, monedaMov, monDoc, tc))
  // Convención única: + = GANANCIA.
  //   COBRO: entra más de lo que cancela  → ganancia → (movimiento - aplicado)
  //   PAGO:  sale menos de lo que cancela → ganancia → (aplicado - movimiento)
  // Sin este giro, pagar de más se registraría como ingreso.
  const dif = tipo === 'pago'
    ? _r2(_r2(montoAplicado) - movEnDoc)
    : _r2(movEnDoc - _r2(montoAplicado))
  if (!dif) return { monto: 0, cuenta: null, etiqueta: '' }
  const esME = String(monDoc || 'PEN').toUpperCase() !== 'PEN'
  const cuenta = esME
    ? (dif > 0 ? '776111' : '676111')
    : (dif > 0 ? '759911' : '659311')
  return {
    monto: dif,
    cuenta,
    etiqueta: esME
      ? (dif > 0 ? 'Ganancia por diferencia de cambio' : 'Pérdida por diferencia de cambio')
      : (dif > 0 ? 'Redondeo de conversión (ingreso)' : 'Redondeo de conversión (gasto)')
  }
}

const _CP_IDS = {
  cobro: { sel: 'cobroSelectCxC', banco: 'cobroBanco', moneda: 'cobroMonedaCobro', tc: 'cobroTipoCambio', tcGroup: 'cobroTCGroup',
           mov: 'cobroMontoRecibido', apl: 'cobroMonto', aplGroup: 'cobroAplicadoGroup', lblMov: 'cobroLblRecibido', lblApl: 'cobroLblAplicado',
           resumen: 'cobro-resumen', verbo: 'recibido', doc: () => _cxcList.find(c => c.id === parseInt(document.getElementById('cobroSelectCxC')?.value || 0)), saldo: d => _saldoCxC(d) },
  pago:  { sel: 'pagoSelectCompra', banco: 'pagoBanco', moneda: 'pagoMoneda', tc: 'pagoTipoCambio', tcGroup: 'pagoTCGroup',
           mov: 'pagoMontoMoneda', apl: 'pagoMonto', aplGroup: 'pagoAplicadoGroup', lblMov: 'pagoLblRecibido', lblApl: 'pagoLblAplicado',
           resumen: 'pago-resumen', verbo: 'pagado', doc: () => _cxpList.find(c => c.id === parseInt(document.getElementById('pagoSelectCompra')?.value || 0)), saldo: d => _saldoCxP(d) }
}

/** Tarjeta del documento (estándar info-card). */
function _cardDocCP(doc, esCxC, pendiente) {
  const m = doc.moneda || 'PEN'
  return `<div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">${esCxC ? 'Cliente' : 'Proveedor'} · Factura en ${m}</div>
    <div style="font-weight:600; font-size:1.05rem; margin-top:2px;">${_esc(_nombreContacto(doc.contact_id))}</div>
    <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">${_esc(_descDocCP(doc))} · Total ${m} ${formatNumber(doc.monto_total)} · <b style="color:var(--color-warning);">Pendiente ${m} ${formatNumber(pendiente)}</b>${doc.fecha_vencimiento ? ` · Vence ${fechaDMY(doc.fecha_vencimiento)}` : ''}</div>`
}

window._cpRecalc = function (tipo, origen) {
  const k = _CP_IDS[tipo]
  const $ = id => document.getElementById(id)
  const doc = k.doc()
  const monDoc = doc?.moneda || 'PEN'

  // La moneda del dinero la define la cuenta bancaria (si hay una elegida)
  const banco = _bancosMap[parseInt($(k.banco)?.value || 0)]
  if (banco?.moneda) { $(k.moneda).value = banco.moneda; $(k.moneda).disabled = true }
  else $(k.moneda).disabled = false
  if (origen === 'doc' && !banco) $(k.moneda).value = monDoc
  const monMov = $(k.moneda).value || monDoc
  const distinta = monMov !== monDoc

  // 2027-01-01 — EL T.C. MANDA (antes se despejaba para que cuadrara exacto).
  // Despejarlo guardaba un T.C. inventado (3.50299625 en vez de 3.503) y hacía
  // desaparecer el residuo. El art. 61 de la LIR exige el T.C. publicado por
  // SBS/SUNAT y la NIC 21 (p.28) exige reconocer ese residuo en resultados.
  // Ahora: T.C. fijo + importe recibido real → la diferencia se muestra y se
  // contabiliza. El importe aplicado queda anclado al saldo del documento.
  const tc = parseFloat($(k.tc).value) || 0

  $(k.tcGroup).style.visibility = (distinta || monDoc === 'USD' || monMov === 'USD') ? 'visible' : 'hidden'
  $(k.aplGroup).style.display = distinta ? 'grid' : 'none'
  $(k.lblMov).textContent = `Importe ${k.verbo} (${monMov}) *`
  $(k.lblApl).textContent = `Se aplica a la factura (${monDoc})`

  if (distinta && !(tc > 0)) { $(k.resumen).innerHTML = '<span style="grid-column:1/-1; color:var(--color-warning);">Ingresa el tipo de cambio</span>'; return }

  // Recalcular el importe que NO se está digitando.
  // 'recibido' ya NO toca el aplicado cuando las monedas difieren: el aplicado
  // es lo que cancela la factura y el recibido es el dato real del voucher.
  // La brecha entre ambos es justamente la diferencia que hay que contabilizar.
  if (origen === 'recibido' && distinta) {
    // no se toca el aplicado: el residuo se calcula más abajo
  } else if (origen === 'recibido') {
    $(k.apl).value = $(k.mov).value === '' ? '' : _r2(_convMoneda($(k.mov).value, monMov, monDoc, tc)).toFixed(2)
  } else {
    $(k.mov).value = $(k.apl).value === '' ? '' : _r2(_convMoneda($(k.apl).value, monDoc, monMov, tc)).toFixed(2)
  }

  // Resumen: lo que entra/sale del banco, lo que se aplica y el saldo que queda
  const apl = parseFloat($(k.apl).value) || 0
  const mov = parseFloat($(k.mov).value) || 0
  const pend = doc ? Math.max(0, k.saldo(doc)) : 0
  const ret = tipo === 'cobro' && $('cobroAplicarRetencion')?.checked && _cobroRetencionPendiente > 0 ? _retParaCobro(apl, pend) : 0
  const queda = _r2(pend - apl - ret)
  const celda = (lbl, val, color = 'var(--text-primary)') => `<div><div style="font-size:11px; color:var(--text-secondary);">${lbl}</div><div style="font-size:16px; font-weight:600; color:${color};">${val}</div></div>`
  // Residuo al liquidar: se muestra con su cuenta destino para que se vea
  // adónde va antes de guardar.
  const d = distinta && mov > 0 && tc > 0
    ? window._difAlLiquidar(monDoc, mov, monMov, tc, apl, tipo)
    : { monto: 0, cuenta: null, etiqueta: '' }
  $(k.resumen).dataset.dif = d.monto || 0
  $(k.resumen).dataset.difCuenta = d.cuenta || ''

  $(k.resumen).innerHTML = doc
    ? celda(tipo === 'cobro' ? 'Entra al banco' : 'Sale del banco', `${monMov} ${formatNumber(mov)}`)
      + celda('Se aplica a la factura', `${monDoc} ${formatNumber(apl + ret)}${ret ? ` <small style="font-size:11px;">(incl. ret. ${formatNumber(ret)})</small>` : ''}`)
      + celda('Saldo después', `${monDoc} ${formatNumber(queda)}`, queda < -0.01 ? 'var(--color-danger)' : (queda <= 0.01 ? 'var(--color-success)' : 'var(--color-warning)'))
      + (d.monto
          ? `<div style="grid-column:1/-1; margin-top:6px; padding:7px 10px; border-radius:var(--radius-md); background:${d.monto > 0 ? 'rgba(16,185,129,.10)' : 'rgba(245,158,11,.10)'}; font-size:0.82rem;">
               ${d.monto > 0 ? '▲' : '▼'} ${_esc(d.etiqueta)}: <b>${monDoc} ${formatNumber(Math.abs(d.monto))}</b>
               <span style="color:var(--text-secondary);">→ cuenta ${d.cuenta}</span>
             </div>`
          : '')
    : '<span style="grid-column:1/-1; color:var(--text-secondary);">Selecciona el documento</span>'
}

// ============================================================================
// ARCHIVOS ADJUNTOS (voucher / recibo / otro) — tabla `adjuntos` (script 60)
// ============================================================================
// Hasta 7 archivos por vez, cada uno con su concepto. Se eligen en el modal
// (quedan "pendientes" en memoria) y se suben al guardar el cobro/pago.
const _adjPendientes = { cobro: [], pago: [], ecp: [], clet: [], rlet: [], rfin: [], cmas: [], cre: [] }
const _adjConteo = { cobro: {}, pago: {} }
const _ADJ_MAX_VEZ = 7   // 2026-12-17: era 3; cubre todo CxC (cobro simple, masivo, letras, CRE)

window._adjSeleccionar = function (pref) {
  const input = document.getElementById(`${pref}Archivo`)
  const nuevos = [...(input?.files || [])]
  const libres = _ADJ_MAX_VEZ - _adjPendientes[pref].length
  if (nuevos.length > libres) showToast(`Máximo ${_ADJ_MAX_VEZ} archivos por vez: se tomaron los primeros ${Math.max(0, libres)}`, 'warning')
  for (const f of nuevos.slice(0, Math.max(0, libres))) {
    // Sugerencia de concepto por el nombre del archivo
    const n = f.name.toLowerCase()
    // Letras cobradas en banco (o nombre con "dietario") → Dietario del banco
    const enBanco = (pref === 'clet' && _clet?.ubicacion === 'banco') || (pref === 'rfin' && _rfin?.ubicacion === 'banco')
    _adjPendientes[pref].push({ file: f, concepto: /dietar/.test(n) ? 'dietario' : (/recib/.test(n) ? 'recibo' : (/vouch|constan|transf|deposit/.test(n) ? 'voucher' : (enBanco ? 'dietario' : 'voucher'))) })
  }
  input.value = ''   // permite volver a elegir el mismo archivo
  _pintarAdjPendientes(pref)
}

window._adjConcepto = function (pref, i, valor) { if (_adjPendientes[pref][i]) _adjPendientes[pref][i].concepto = valor }
window._adjQuitarPendiente = function (pref, i) { _adjPendientes[pref].splice(i, 1); _pintarAdjPendientes(pref) }

function _pintarAdjPendientes(pref) {
  const cont = document.getElementById(`${pref}-adj-lista`)
  if (!cont) return
  const opts = v => Object.entries(ADJ_CONCEPTOS).map(([k, t]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${t}</option>`).join('')
  cont.innerHTML = _adjPendientes[pref].map((a, i) => `
    <div style="display:grid; grid-template-columns:56px 130px 1fr auto; gap:8px; align-items:center; padding:6px 8px; background:var(--bg-secondary); border-radius:var(--radius-sm);">
      ${miniaturaArchivoHTML(`adjth-${pref}-${i}`)}
      <select onchange="window._adjConcepto('${pref}', ${i}, this.value)" style="padding:4px 6px;">${opts(a.concepto)}</select>
      <span style="font-size:0.82rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${_esc(a.file.name)}">📄 ${_esc(a.file.name)} <small style="color:var(--text-secondary);">(${(a.file.size / 1024).toFixed(0)} KB)</small></span>
      <button type="button" class="btn btn-small btn-danger" onclick="window._adjQuitarPendiente('${pref}', ${i})" title="Quitar">✕</button>
    </div>`).join('')
  _adjPendientes[pref].forEach((a, i) => pintarMiniaturaArchivo(document.getElementById(`adjth-${pref}-${i}`), a.file))
  const input = document.getElementById(`${pref}Archivo`)
  if (input) input.disabled = _adjPendientes[pref].length >= _ADJ_MAX_VEZ
}

/** Sube los pendientes del modal. Nunca rompe el registro: solo avisa si algo falla. */
async function _subirAdjuntosPendientes(pref, entidad, id) {
  const items = _adjPendientes[pref]
  if (!items.length) return
  try {
    const { ok, errores } = await subirAdjuntos(entidad, id, items, getCurrentUser()?.db_id || null)
    if (errores.length) showToast(`⚠️ ${ok} archivo(s) subido(s). No se subieron: ${errores.join(' · ')}`, 'warning', 8000)
  } catch (e) {
    showToast('⚠️ Registro guardado, pero los archivos no se subieron: ' + e.message, 'warning', 7000)
  } finally {
    _adjPendientes[pref] = []
    _pintarAdjPendientes(pref)
  }
}

function _htmlAdjuntos(entidad, id, adjuntos, conQuitar) {
  if (!adjuntos?.length) return '<span style="color:var(--text-secondary);">Sin archivos adjuntos.</span>'
  return adjuntos.map(a => `<div style="display:flex; align-items:center; gap:8px; margin:4px 0;">
      <span class="adj-thumb" data-adj-path="${_esc(a.path)}" data-adj-nombre="${_esc(a.nombre)}">…</span>
      <span class="badge badge-info" style="font-size:0.7rem;">${ADJ_CONCEPTOS[a.concepto] || a.concepto}</span>
      <a href="#" onclick="window.verAdjunto(${a.id}, '${a.path}'); return false;">${_esc(a.nombre)}</a>
      ${conQuitar ? `· <a href="#" style="color:var(--color-danger);" onclick="window.quitarAdjunto('${entidad}', ${id}, ${a.id}); return false;">Quitar</a>` : ''}
    </div>`).join('')
}

/** Adjuntos en la cabecera del detalle: el 1ro mediano, los demás chicos a su derecha. */
function _htmlAdjCabecera(adjuntos) {
  if (!adjuntos?.length) return ''
  const th = (a, cls) => `<div class="dt-cab-adj-item ${cls}" title="${_esc(ADJ_CONCEPTOS[a.concepto] || a.concepto)} · ${_esc(a.nombre)} — clic para ver en grande">
      <span class="adj-thumb" data-adj-path="${_esc(a.path)}" data-adj-nombre="${_esc(a.nombre)}">…</span>
      <span class="dt-cab-adj-tag">${_esc(ADJ_CONCEPTOS[a.concepto] || a.concepto)}</span></div>`
  const [p, ...resto] = adjuntos
  return `<div class="dt-cab-adj">
      <div class="dt-cab-adj-main">${th(p, 'grande')}
        <a href="#" class="dt-cab-adj-link" title="Abrir en otra pestaña" onclick="window.verAdjunto(${p.id}, '${p.path}'); return false;">↗ ${_esc(p.nombre)}</a></div>
      ${resto.length ? `<div class="dt-cab-adj-mini">${resto.map(a => th(a, 'chico')).join('')}</div>` : ''}
    </div>`
}

/** Galería de adjuntos (pestaña 📎 de los detalles). */
function _htmlGaleriaAdjuntos(adjuntos) {
  if (!adjuntos?.length) return '<p style="color:var(--text-secondary);">Sin archivos adjuntos.</p>'
  return `<div class="dt-galeria">${adjuntos.map(a => `<div class="dt-adj">
      <span class="adj-thumb" data-adj-path="${_esc(a.path)}" data-adj-nombre="${_esc(a.nombre)}">…</span>
      <span class="badge badge-info" style="font-size:0.68rem; align-self:flex-start;">${ADJ_CONCEPTOS[a.concepto] || a.concepto}</span>
      <a href="#" style="word-break:break-all;" onclick="window.verAdjunto(${a.id}, '${a.path}'); return false;">${_esc(a.nombre)}</a></div>`).join('')}</div>`
}

function _clipAdjunto(entidad, id) {
  const n = _adjConteo[entidad]?.[id] || 0
  return n ? ` <a href="#" title="${n} archivo(s) adjunto(s)" onclick="window.verDetalleCP('${entidad}', ${id}); return false;" style="text-decoration:none;">📎${n > 1 ? n : ''}</a>` : ''
}

window.verAdjunto = async function (adjId, path) {
  const w = window.open('', '_blank')   // antes del await: si no, el navegador lo bloquea
  try {
    const url = await getUrlAdjunto(path)
    if (!url) throw new Error('Archivo no encontrado')
    if (w) w.location.href = url; else window.open(url, '_blank')
  } catch (e) { if (w) w.close(); showToast('Error: ' + e.message, 'danger') }
}

/** Archivos ya guardados de la letra (en el modal Cobrar/abonar). */
async function _pintarAdjLetra(letraId) {
  const c = document.getElementById('clet-adjunto')
  if (!c) return
  c.innerHTML = '<span style="color:var(--text-secondary);">Cargando archivos…</span>'
  try {
    const adj = await getAdjuntos('letra', letraId)
    c.innerHTML = adj?.length
      ? `<div style="color:var(--text-secondary); font-size:0.75rem;">Ya guardados en la letra:</div>${_htmlAdjuntos('letra', letraId, adj, true)}`
      : ''
  } catch (e) { c.innerHTML = '' }
}

window.quitarAdjunto = async function (entidad, id, adjId) {
  if (!confirm('¿Quitar este archivo adjunto?')) return
  try {
    await eliminarAdjunto(adjId)
    if (entidad === 'letra') { await _pintarAdjLetra(id); showToast('Archivo eliminado', 'success'); return }
    document.getElementById('ecp-adjunto').innerHTML = _htmlAdjuntos(entidad, id, await getAdjuntos(entidad, id), true)
    showToast('Archivo eliminado', 'success')
    await Promise.all([cargarCobrosRecientes(), cargarPagosRecientes()])
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
}

// ============================================================================
// TIPO DE CAMBIO — 8 decimales + valor por defecto (2026-10-03)
// ============================================================================
/**
 * T.C. que se GUARDA en el cobro/pago. Si el dinero entró en otra moneda, se
 * deriva de los dos importes (recibido ÷ aplicado) con 8 decimales, para que
 * el movimiento bancario reproduzca exacto el importe del voucher.
 */
/** Lee el residuo que _cpRecalc dejó calculado en el resumen del modal. */
function _difCP(tipo) {
  const el = document.getElementById(_CP_IDS[tipo].resumen)
  const monto = parseFloat(el?.dataset?.dif || 0) || 0
  const cuenta = el?.dataset?.difCuenta || null
  return { monto, cuenta: monto ? cuenta : null }
}

function _tcEfectivoCP(tipo) {
  const k = _CP_IDS[tipo]
  const $ = id => document.getElementById(id)
  const doc = k.doc()
  const monDoc = doc?.moneda || 'PEN'
  const monMov = $(k.moneda).value || monDoc
  const apl = parseFloat($(k.apl).value) || 0
  const mov = parseFloat($(k.mov).value) || 0
  // 2027-01-01 — Ya NO se despeja el T.C. a partir de los dos importes.
  // Despejarlo producía valores como 3.50299625 en vez del 3.503 publicado,
  // y así el residuo nunca se reconocía. Se guarda el T.C. tal cual se digitó
  // (el oficial de SBS/SUNAT) y el residuo va a diferencia_cambio.
  const tc = parseFloat($(k.tc).value) || parseFloat(doc?.tipo_cambio) || 1
  return Math.round(tc * 1e8) / 1e8
}

/**
 * T.C. por defecto al elegir documento o cambiar la fecha: el de SUNAT del día
 * guardado en caché (sin gastar crédito de Decolecta).
 *
 * CRITERIO — T.C. VENTA por defecto en cobros y pagos (2027-01-02).
 *
 * Son tres momentos distintos y conviene no confundirlos:
 *   1. EMISIÓN de la factura (nace el IGV) → T.C. VENTA
 *      (num. 17 art. 5 del Reglamento de la Ley del IGV).
 *   2. SALDOS AL CIERRE del balance → activo COMPRA, pasivo VENTA
 *      (art. 34 del Reglamento de la LIR). Esto es para el cierre anual,
 *      no para cada cobro del día.
 *   3. CANCELACIÓN (este caso) → se usa el MISMO lado que la emisión.
 *
 * Por qué el mismo lado: si se emite al T.C. venta y se cobra al T.C. compra,
 * aparece una diferencia artificial por el spread (~0.3%) aunque el mercado no
 * se haya movido — una factura emitida y cobrada el mismo día mostraría
 * "pérdida". La diferencia de cambio debe nacer del movimiento del mercado
 * entre dos fechas, no de cruzar los dos lados del spread.
 *
 * Configurable en ⚙ Configuración → Cobranzas: `ladoTCCobranza` ('venta' por
 * defecto, 'normativo' para activo=compra / pasivo=venta).
 * Si no hay T.C. del día, se usa el de la factura → mismo T.C. = sin diferencia.
 */
/** Lado del T.C. a usar según el criterio configurado. */
function _ladoTC(tipo) {
  let modo = 'venta'
  try { modo = String(getModuloConfig('cobranzas')?.ladoTCCobranza || 'venta').toLowerCase() } catch (_) {}
  if (modo === 'normativo') return tipo === 'cobro' ? 'compra' : 'venta'
  return 'venta'
}

/** Botón "⟳ T.C. del día": consulta la tabla de tipo de cambio con la fecha del
 *  cobro/pago y lo aplica, con el lado que manda _ladoTC(). */
window._consultarTCCP = async function (tipo, btn) {
  const $ = id => document.getElementById(id)
  const fecha = $(tipo === 'cobro' ? 'cobroFecha' : 'pagoFecha')?.value
  if (!fecha) { showToast('Primero ingresa la fecha', 'warning'); return }
  const txt = btn?.textContent
  if (btn) { btn.disabled = true; btn.textContent = '⟳ …' }
  try {
    const r = await getTipoCambioDia(fecha, { permitirApi: false })
    const lado = _ladoTC(tipo)
    const v = lado === 'compra' ? r?.compra : r?.venta
    if (!(v > 0)) { showToast(`No hay T.C. registrado para el ${fechaDMY(fecha)}`, 'warning'); return }
    const inp = $(_CP_IDS[tipo].tc)
    inp.value = v
    inp.title = `SUNAT ${lado} del ${fechaDMY(fecha)} — mismo lado que la emisión`
    window._cpRecalc(tipo, 'tc')
    inp.style.borderColor = 'var(--color-success)'; setTimeout(() => { inp.style.borderColor = '' }, 1200)
    showToast(`T.C. ${lado} ${fechaDMY(fecha)}: ${v}`, 'success', 2500)
  } catch (e) { showToast('No se pudo consultar el T.C.: ' + e.message, 'danger') }
  finally { if (btn) { btn.disabled = false; btn.textContent = txt } }
}

window._tcDefaultCP = async function (tipo) {
  const k = _CP_IDS[tipo]
  const $ = id => document.getElementById(id)
  const doc = k.doc()
  if (!doc) return
  const fecha = $(tipo === 'cobro' ? 'cobroFecha' : 'pagoFecha')?.value
  let tc = parseFloat(doc.tipo_cambio) || 0
  let fuente = 'T.C. de la factura'
  try {
    const r = await getTipoCambioDia(fecha, { permitirApi: false })
    const usaVenta = tipo === 'cobro' || $('pagoMedioPago')?.value === 'detraccion'   // la detracción usa T.C. VENTA de la fecha del voucher
    const v = usaVenta ? r?.venta : r?.compra
    if (v > 0) { tc = v; fuente = `SUNAT ${usaVenta ? 'venta' : 'compra'} del ${fechaDMY(fecha)}` }
  } catch (e) { /* sin caché: queda el de la factura */ }
  if (tc > 0) {
    $(k.tc).value = tc
    marcarTC($(k.tc), fuente.startsWith('SUNAT'), fuente.startsWith('SUNAT') ? fuente : `No hay T.C. del ${fechaDMY(fecha)}: se usa el de la factura`)
    window._cpRecalc(tipo, 'tc')
  }
}

/** T.C. con que se cobró/pagó una letra (lo guarda la línea de banco de su asiento). */
async function _tcCancelLetra(l) {
  if (!l.asiento_cobro_id) return l.tipo_cambio || ''
  const { data } = await supabase.from('journal_entry_lines').select('tipo_cambio, importe_original')
    .eq('journal_entry_id', l.asiento_cobro_id)
  const tcs = (data || []).map(x => parseFloat(x.tipo_cambio)).filter(v => v > 0)
  const distinto = tcs.find(v => Math.abs(v - parseFloat(l.tipo_cambio || 0)) > 1e-9)
  return distinto || tcs[0] || l.tipo_cambio || ''
}

window._tcDefaultLetra = async function (l, forzar = false) {
  const monCta = _monedaBanco(document.getElementById('cletBanco')?.value)
  if (!forzar && (l.moneda || 'PEN') !== 'USD' && !(monCta && monCta !== (l.moneda || 'PEN'))) return
  try {
    const fecha = document.getElementById('cletFecha')?.value
    const r = await getTipoCambioDia(fecha, { permitirApi: false })
    const v = l.tipo === 'emitida' ? r?.venta : r?.compra
    if (v > 0) document.getElementById('cletTC').value = v
  } catch (e) { /* queda el de la letra */ }
}

/** true si el registro es de un documento en USD y su asiento aún está en formato viejo (sin importe ME). */
async function _asientoSinME(reg) {
  if ((reg.moneda || 'PEN') !== 'USD' || !reg.asiento_id) return false
  const { data } = await supabase.from('journal_entry_lines').select('importe_original').eq('journal_entry_id', reg.asiento_id)
  return !(data || []).some(l => parseFloat(l.importe_original) > 0)
}


// ============================================================================
// RECIBOS DE COBRANZA — correlativo único (cobros de facturas + abonos de letras)
// ============================================================================
// Un recibo puede agrupar varios vouchers del MISMO cliente. La vista agrupa
// por N°, detecta HUECOS del correlativo (por prefijo) y N° repetidos en
// clientes distintos (casi siempre error de tipeo).
// ── Buscador estilo Odoo en Recibos de Cobranza (2026-12-24) ────────────────
// La tabla YA viene agrupada por N° de recibo (un recibo puede pagar varias
// facturas o letras, y cada una es un <tr>). Por eso los grupos del buscador
// operan sobre el RECIBO, no sobre la línea: agrupar líneas sueltas rompería
// la lectura del correlativo.
let _recibosFilasCtx = []

const FILTROS_RECIBOS = [
  { key: 'o_cobro', label: 'De factura (cobro)', grupo: 'origen' },
  { key: 'o_letra', label: 'De letra',           grupo: 'origen' },
  { key: 'PEN', label: 'Soles (PEN)',   grupo: 'moneda', sep: true },
  { key: 'USD', label: 'Dólares (USD)', grupo: 'moneda' },
  { key: 'multi',     label: 'Recibos con varias líneas', grupo: 'extra', sep: true },
  { key: 'dup_cliente', label: '⛔ N° usado en clientes distintos', grupo: 'extra' },
  { key: 'sin_banco', label: 'Sin banco registrado', grupo: 'extra' }
]

const GRUPOS_RECIBOS = [
  { key: 'cliente', label: 'Cliente', valor: f => f.clientes.map(c => _nombreContacto(c)).join(' / ') || '(sin cliente)' },
  { key: 'mes',     label: 'Mes',     valor: f => String(f.fecha || '').slice(0, 7) || '-' },
  { key: 'moneda',  label: 'Moneda',  valor: f => f.monedas.join(' / ') || 'PEN' },
  { key: 'prefijo', label: 'Prefijo del correlativo', valor: f => f.partes?.pref || '(sin prefijo)' },
  { key: 'origen',  label: 'Origen',  valor: f => { const o = [...new Set(f.items.map(i => i.origen))]; return o.length > 1 ? 'Mixto' : (o[0] === 'cobro' ? 'Factura' : 'Letra') } }
]

const CAMPOS_RECIBOS = [
  ...GRUPOS_RECIBOS.map(g => ({ key: g.key, label: g.label, valor: g.valor })),
  { key: 'numero', label: 'N° de recibo', valor: f => f.num || '' },
  { key: 'fecha',  label: 'Fecha',        valor: f => f.fecha || '' },
  { key: 'total',  label: 'Total del recibo', valor: f => String(f.total ?? '') },
  { key: 'medio',  label: 'Medio de pago', valor: f => [...new Set(f.items.map(i => i.origen === 'cobro' ? (i.medio_pago || '') : (_MEDIOS_LETRA[i.medio] || i.medio || '')))].filter(Boolean).join(' / ') },
  { key: 'banco',  label: 'Banco',         valor: f => [...new Set(f.items.map(i => _bancosMap[i.banco_id]?.nombre || ''))].filter(Boolean).join(' / ') }
]

function _testFiltroRecibo(f, key) {
  if (key.startsWith('o_')) return f.items.some(i => i.origen === key.slice(2))
  switch (key) {
    case 'PEN': case 'USD': return f.monedas.includes(key)
    case 'multi':       return f.items.length > 1
    case 'dup_cliente': return f.clientes.length > 1
    case 'sin_banco':   return f.items.some(i => !i.banco_id)
    default: return true
  }
}

function _montarBuscadorRecibos() {
  montarBuscadorOdoo('recibosBuscadorHost', {
    id: 'recibos',
    placeholder: 'Buscar por N° de recibo, cliente, factura o letra...',
    filtros: FILTROS_RECIBOS,
    grupos: GRUPOS_RECIBOS,
    campos: CAMPOS_RECIBOS,
    rango: { label: '📅 Recibos entre', campo: f => f.fecha },
    valoresDe: (key) => {
      const def = CAMPOS_RECIBOS.find(x => x.key === key)
      if (!def) return []
      const set = new Set()
      for (const f of (_recibosFilasCtx || [])) { const v = def.valor(f); if (v != null && String(v).trim()) set.add(String(v)) }
      return [...set].sort((a, b) => a.localeCompare(b, 'es'))
    },
    onCambiar: () => window.cargarRecibos()
  })
}

const _recibosGruposAbiertos = new Set()

function _recibosHtmlAgrupado(filas, claves, filaHTML) {
  const defs = claves.map(k => GRUPOS_RECIBOS.find(g => g.key === k)).filter(Boolean)
  if (!defs.length) return ''
  const nodo = (lista, nivel, prefijo) => {
    const def = defs[nivel]
    if (!def) return lista.map(f => filaHTML(f)).join('')
    const mapa = new Map()
    for (const f of lista) {
      const k = String(def.valor(f) ?? '-')
      if (!mapa.has(k)) mapa.set(k, [])
      mapa.get(k).push(f)
    }
    let out = ''
    for (const [etiqueta, hijas] of [...mapa.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es'))) {
      const clave = `${prefijo}/${def.key}=${etiqueta}`
      const abierto = _recibosGruposAbiertos.has(clave)
      // Subtotal por moneda: un recibo en USD y otro en PEN no se suman.
      const porMon = {}
      for (const f of hijas) for (const i of f.items) {
        const m = i.moneda || 'PEN'
        porMon[m] = (porMon[m] || 0) + (parseFloat(i.importe) || 0)
      }
      const txt = Object.entries(porMon).filter(([, v]) => Math.abs(v) > 0.009)
        .map(([m, v]) => `${m === 'USD' ? 'US$' : 'S/'} ${formatNumber(v)}`).join('<br>') || '—'
      out += `<tr class="cxcg-grupo" style="background:var(--bg-secondary); cursor:pointer; font-weight:600;"
                  onclick="window._recibosToggleGrupo('${encodeURIComponent(clave)}')">
        <td colspan="8" style="padding-left:${8 + nivel * 16}px;">
          <span style="display:inline-block; width:14px;">${abierto ? '▾' : '▸'}</span>
          ${_esc(etiqueta)} <span style="font-weight:400; color:var(--text-secondary);">(${hijas.length} recibo${hijas.length === 1 ? '' : 's'})</span>
        </td>
        <td style="text-align:right; white-space:nowrap;">${txt}</td>
        <td></td>
      </tr>`
      if (abierto) out += nodo(hijas, nivel + 1, clave)
    }
    return out
  }
  return nodo(filas, 0, '')
}

window._recibosToggleGrupo = function (claveEnc) {
  const clave = decodeURIComponent(claveEnc)
  _recibosGruposAbiertos.has(clave) ? _recibosGruposAbiertos.delete(clave) : _recibosGruposAbiertos.add(clave)
  window.cargarRecibos()
}

window.cargarRecibos = async function () {
  const tbody = document.getElementById('tbody-recibos')
  const avisos = document.getElementById('recibos-avisos')
  if (!tbody) return
  tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;">Cargando...</td></tr>'
  try {
    if (!_letrasCache.length) _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    if (!_cxcList.length) _cxcList = await cacheado('cuentas_cobrar', getCuentasCobrar)
    const todos = await _todosLosRecibos()
    // Agrupar por N°
    const grupos = new Map()
    for (const r of todos) {
      const k = String(r.numero_recibo).trim().toUpperCase()
      if (!grupos.has(k)) grupos.set(k, [])
      grupos.get(k).push(r)
    }
    const desc = r => {
      if (r.origen === 'cobro') {
        const cxc = _cxcList.find(d => d.id === r.cxc_id)
        return { txt: `Cobro ${cxc ? `${cxc.serie ? cxc.serie + '-' : ''}${numComp(cxc.numero_comprobante)}` : 'factura'}`, ver: `window.verDetalleCP('cobro', ${r.id})` }
      }
      const l = _letrasCache.find(x => x.id === r.letra_id)
      return { txt: `${_TIPOS_ABONO[r.tipo_abono] || 'Abono'} letra ${l?.numero_letra || (r.refinanciacion_id ? `(refinanc. #${r.refinanciacion_id})` : '')}`, ver: r.letra_id ? `window.verDetalleLetra(${r.letra_id})` : '' }
    }
    let filas = [...grupos.entries()].map(([num, items]) => {
      const clientes = [...new Set(items.map(i => Number(i.contact_id)))]
      const fecha = items.map(i => i.fecha).sort()[0]
      const monedas = [...new Set(items.map(i => i.moneda || 'PEN'))]
      return { num, items, clientes, fecha, monedas, total: _r2(items.reduce((t, i) => t + _n(i.importe), 0)), partes: _partesRecibo(num) }
    })
    // Huecos por prefijo (sobre TODOS, antes de filtrar)
    const porPref = {}
    for (const f of filas) if (f.partes) (porPref[f.partes.pref] ||= []).push(f.partes)
    const huecos = []
    for (const [pref, arr] of Object.entries(porPref)) {
      const nums = [...new Set(arr.map(a => a.num))].sort((a, b) => a - b)
      const ancho = arr[0].ancho
      for (let i = 1; i < nums.length; i++) {
        const salto = nums[i] - nums[i - 1]
        if (salto > 1 && salto <= 50) for (let n = nums[i - 1] + 1; n < nums[i]; n++) huecos.push(`${pref}${String(n).padStart(ancho, '0')}`)
        else if (salto > 50) huecos.push(`${pref}${String(nums[i - 1] + 1).padStart(ancho, '0')} … ${pref}${String(nums[i] - 1).padStart(ancho, '0')}`)
      }
    }
    const dup = filas.filter(f => f.clientes.length > 1)
    if (avisos) avisos.innerHTML = [
      huecos.length ? `<div style="padding:8px 12px; border-left:3px solid var(--color-warning); background:var(--bg-secondary); border-radius:var(--radius-sm);">⚠ <b>${huecos.length} N° faltante(s)</b> en el correlativo: ${huecos.slice(0, 30).map(_esc).join(', ')}${huecos.length > 30 ? '…' : ''}<br><small style="color:var(--text-secondary);">Pueden ser recibos anulados o aún no registrados en el ERP.</small></div>` : '',
      dup.length ? `<div style="padding:8px 12px; border-left:3px solid var(--color-danger); background:var(--bg-secondary); border-radius:var(--radius-sm);">⛔ <b>${dup.length} N° usado(s) en clientes distintos</b>: ${dup.map(d => _esc(d.num)).join(', ')}</div>` : '',
      !huecos.length && !dup.length && filas.length ? '<div style="padding:8px 12px; border-left:3px solid var(--color-success); background:var(--bg-secondary); border-radius:var(--radius-sm);">✅ Correlativo sin huecos ni duplicados.</div>' : ''
    ].join('')
    // El buscador se monta con TODOS los recibos (los avisos de huecos y
    // duplicados de arriba ya se calcularon sobre el total, sin filtrar).
    _recibosFilasCtx = filas
    _montarBuscadorRecibos()
    const estR = estadoBuscador('recibos')
    const q = String(estR.texto || '').toLowerCase().trim()
    filas = aplicarFiltros('recibos', filas, (f, k) => _testFiltroRecibo(f, k))
    if (q) filas = filas.filter(f => `${f.num} ${f.clientes.map(c => _nombreContacto(c)).join(' ')} ${f.items.map(i => desc(i).txt).join(' ')}`.toLowerCase().includes(q))
    filas = filas.sort((a, b) => (b.partes?.pref || '').localeCompare(a.partes?.pref || '') || (b.partes?.num ?? 0) - (a.partes?.num ?? 0) || b.num.localeCompare(a.num))
    document.getElementById('recibos-total').textContent = `${filas.length} recibo(s)`
    if (!filas.length) { tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;">Sin recibos para los filtros</td></tr>'; return }
    // Las líneas de UN recibo. Separado para reusarlo al agrupar (2026-12-24).
    const _reciboFilaHTML = (f) => {
      const malo = f.clientes.length > 1
      return f.items.map((i, k) => {
        const d = desc(i)
        return `<tr style="${k ? '' : 'border-top:2px solid var(--border-color);'}${malo ? ' color:var(--color-danger);' : ''}">
          <td>${badgeEmpresa(i.empresa_id ?? _letrasCache.find(x => x.id === i.letra_id)?.empresa_id)}</td>
          ${k ? '<td></td>' : `<td rowspan="1" style="font-weight:700;">${_esc(f.num)}${f.items.length > 1 ? ` <small class="badge badge-info">${f.items.length}</small>` : ''}</td>`}
          <td>${fechaDMY(i.fecha)}</td>
          <td>${_esc(_nombreContacto(i.contact_id))}</td>
          <td>${d.ver ? `<a href="#" onclick="${d.ver}; return false;">${_esc(d.txt)}</a>` : _esc(d.txt)}</td>
          <td>${_esc(i.origen === 'cobro' ? (i.medio_pago || '—') : (_MEDIOS_LETRA[i.medio] || i.medio || '—'))}<br><small style="color:var(--text-secondary);">${_esc(_bancosMap[i.banco_id]?.nombre || '')}</small></td>
          <td>${i.moneda || 'PEN'}</td>
          <td style="text-align:right;">${formatNumber(i.importe)}</td>
          <td style="text-align:right; font-weight:600;">${k === f.items.length - 1 && f.items.length > 1 ? formatNumber(f.total) : (f.items.length === 1 ? formatNumber(f.total) : '')}</td>
          <td><span class="badge ${i.origen === 'cobro' ? 'badge-secondary' : 'badge-warning'}">${i.origen === 'cobro' ? 'Factura' : 'Letra'}</span></td>
        </tr>`
      }).join('')
    }
    tbody.innerHTML = estR.grupos.length
      ? _recibosHtmlAgrupado(filas, estR.grupos, _reciboFilaHTML)
      : filas.map(_reciboFilaHTML).join('')
  } catch (e) {
    console.error('cargarRecibos:', e)
    tbody.innerHTML = `<tr><td colspan="9" style="color:var(--color-danger);">Error: ${_esc(e.message)}</td></tr>`
  }
}

window.exportarRecibosCSV = async function () {
  try {
    const todos = await _todosLosRecibos()
    const filas = todos.sort((a, b) => String(a.numero_recibo).localeCompare(String(b.numero_recibo), undefined, { numeric: true }))
      .map(r => [r.numero_recibo, r.fecha, _nombreContacto(r.contact_id), r.origen === 'cobro' ? 'Cobro factura' : (_TIPOS_ABONO[r.tipo_abono] || 'Abono letra'), r.moneda || 'PEN', _n(r.importe)])
    descargarCSV(`recibos_cobranza_${_hoyISO()}.csv`, [['N° Recibo', 'Fecha', 'Cliente', 'Concepto', 'Moneda', 'Importe'], ...filas])
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
}


// ============================================================================
// COBRO MASIVO — contexto para cobro-masivo.js (2026-10-10)
// ============================================================================
function _initCobroMasivo() {
  initCobroMasivo({
    cargar: async () => {
      _cxcList = await cacheado('cuentas_cobrar', getCuentasCobrar)
      _letrasCache = await cacheado('letras_cambio', getLetrasCambio)
    },
    cxc: () => _cxcList, letras: () => _letrasCache, bancos: () => _bancos,
    contacto: id => _contactsMap[id], nombre: id => _nombreContacto(id), descDoc: d => _descDocCP(d),
    saldoCxC: c => _saldoCxC(c), saldoLetra: l => _saldoLetra(l), letraAbierta: l => _letraAbierta(l), monedaLetra: l => _monedaLetra(l),
    monedaBanco: id => _monedaBanco(id), conv: (m, de, a, tc) => _convMoneda(m, de, a, tc), calcRetencion: c => _calcularRetencionPendiente(c),
    reciboLibre: (n, cid) => _reciboLibreGlobal(n, cid), refrescarBuscador: id => refrescarBuscador(id),
    aplicarEfectosCobro: (cobro, cxc, o) => _aplicarEfectosCobro(cobro, cxc, o),
    registrarAbonoLetra: (l, d) => _registrarAbonoLetra(l, d),
    registrarMov: o => _registrarMovimientoBancario(o), numMB: id => _numMB(id),
    limpiarAdjuntos: pref => { _adjPendientes[pref] = []; _pintarAdjPendientes(pref) },
    subirAdjuntos: (pref, ent, id) => _subirAdjuntosPendientes(pref, ent, id),
    revertirEfectosCP: (t, r) => _revertirEfectosCP(t, r), revertirContableAbono: (a, l) => _revertirContableAbono(a, l),
    recalcularLetra: (l, e) => _recalcularLetra(l, e), getLetra: id => _getLetra(id),
    movPorId: id => _movPorId(id), eliminarMovYSaldo: m => _eliminarMovimientoYSaldo(m),
    refrescar: async () => {
      invalidarVarios(['letras_abonos', 'journal_entries'])
      await _recargarTrasCambioCP()
      if (document.getElementById('tab-letras')?.classList.contains('active')) await window.cargarLetras()
    }
  })
  convertirVarios([{ id: 'cmCliente', contactos: true, placeholder: 'Escribe el cliente...', sinResultados: 'Sin clientes con deuda pendiente' }])
}

// Comprobante de Retención Electrónico (CRE) — retencion-cre.js (SQL 156)
function _initRetencionCRE() {
  initRetencionCRE({
    cargar: async () => { _cxcList = await cacheado('cuentas_cobrar', getCuentasCobrar) },
    cxc: () => _cxcList, contacto: id => _contactsMap[id], nombre: id => _nombreContacto(id), descDoc: d => _descDocCP(d),
    saldoCxC: c => _saldoCxC(c), tasa: () => tasaRetencion(), refrescarBuscador: id => refrescarBuscador(id),
    aplicarEfectosCobro: (cobro, cxc, o) => _aplicarEfectosCobro(cobro, cxc, o),
    revertirEfectosCP: (t, r) => _revertirEfectosCP(t, r),
    limpiarAdjuntos: pref => { _adjPendientes[pref] = []; _pintarAdjPendientes(pref) },
    subirAdjuntos: (pref, ent, id) => _subirAdjuntosPendientes(pref, ent, id),
    refrescar: async () => {
      _refrescarTodo()
      await _recargarTrasCambioCP()
      if (document.getElementById('tab-retenciones')?.classList.contains('active')) await window.cargarRetenciones()
    }
  })
  convertirVarios([{ id: 'creCliente', contactos: true, placeholder: 'Escribe el cliente...', sinResultados: 'Sin clientes agentes de retención' }])
}

// Ver detalle de un cobro de lote: pinta la sección del lote cuando aparece el contenedor
const _detCP = document.getElementById('detalle-cp-body')
if (_detCP) new MutationObserver(() => {
  const el = document.getElementById('cp-lote-sec')
  if (el && !el.dataset.pintado) { el.dataset.pintado = '1'; htmlSeccionLote(parseInt(el.dataset.lote)).then(h => { el.innerHTML = h }) }
}).observe(_detCP, { childList: true })
