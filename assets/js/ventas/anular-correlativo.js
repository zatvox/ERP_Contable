// ============================================================================
// ventas/anular-correlativo.js — Dar de baja un correlativo de venta (2026-12-19)
// ----------------------------------------------------------------------------
// Caso: un formato físico (factura o boleta) se rompe, se moja o se imprime
// mal ANTES de registrarse. Ese N° ya no se puede usar, pero tampoco puede
// quedar como hueco en el correlativo: SUNAT exige declararlo anulado en cero.
// Mismo patrón que "Anular correlativo sin emitir" de Packing.
//
// CLIENTE (decisión de Luis, 2026-12-19): ventas.contact_id es NOT NULL, así
// que la venta anulada va con la PROPIA EMPRESA como cliente, para no tocar el
// esquema ni meter un contacto falso en el padrón. A cambio, estas ventas se
// filtran en TODOS los reportes — ver _esAnulada()/filtrarAnuladas() abajo,
// que es lo que usa ventas/reportes.js.
// ============================================================================
import { S } from './state.js?v=67'
import { supabase, insert, empresaTrabajoCtx } from '../supabase-client.js?v=67'
import { getCurrentUser } from '../auth-supabase.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { seriesDeTipo, siguienteCorrelativo, formatearNumero, registrarUsoSerie, getSerie } from '../series.js?v=67'
import { empresaById } from '../empresa.js?v=67'
import { subirAdjuntos, validarArchivoAdjunto } from '../supabase-data.js?v=67'

const _TIT = 'display:block; font-size:0.78rem; text-transform:uppercase; letter-spacing:.5px; color:var(--text-secondary); margin:0 0 8px;'
const _hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// ── Filtro reutilizable: una venta dada de baja no es data de negocio ───────
/** true si la venta no debe sumar en ningún reporte. */
export const esVentaAnulada = v => String(v?.estado || '') === 'anulada'
/** Quita de una lista de ventas las anuladas. Úsalo en TODO reporte. */
export const filtrarAnuladas = lista => (lista || []).filter(v => !esVentaAnulada(v))

// ── Contacto que representa a la empresa emisora ────────────────────────────
// Se busca por RUC en contacts. Si la empresa no está como contacto, se avisa
// en vez de fallar con un error de base de datos.
async function _contactoDeEmpresa(empresaId) {
  const emp = empresaById(empresaId)
  if (!emp?.ruc) return { error: 'La empresa activa no tiene RUC configurado.' }
  const { data } = await supabase.from('contacts').select('id, nombre').eq('nro_documento', emp.ruc).limit(1)
  if (!data?.length) {
    return { error: `${emp.razon_social || emp.codigo} (RUC ${emp.ruc}) no existe como contacto. Créalo una vez en Clientes para poder dar de baja correlativos.` }
  }
  return { id: data[0].id, nombre: data[0].nombre }
}

/** Mayor correlativo ya usado en esa serie (incluye los dados de baja). */
async function _maxCorrelativoVenta(serie) {
  const { data } = await supabase.from('ventas').select('correlativo').eq('serie', serie)
  return (data || []).reduce((m, r) => Math.max(m, parseInt(r.correlativo) || 0), 0)
}

// ── Modal ───────────────────────────────────────────────────────────────────
function _asegurarModal() {
  if (document.getElementById('modal-venta-anular-corr')) return
  const div = document.createElement('div')
  div.id = 'modal-venta-anular-corr'
  div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(94vw, 600px); max-width:min(94vw, 600px);">
      <div class="modal-header">
        <h3>🚫 Dar de baja correlativo</h3>
        <button class="modal-close" onclick="closeModal('modal-venta-anular-corr')">&times;</button>
      </div>
      <div class="modal-body" style="padding:16px 20px;">
        <div style="padding:12px 14px; margin-bottom:14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-warning); font-size:0.88rem; line-height:1.6;">
          <div style="font-size:0.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">Se registrará como anulado</div>
          <div style="font-weight:600; font-size:1.05rem; margin-top:2px;" id="vacNumeroPrev">—</div>
          <div style="font-size:0.85rem; color:var(--text-secondary); margin-top:2px;">
            Sin productos y en cero. El número queda consumido, no se vuelve a usar y no suma en ningún reporte.
          </div>
        </div>
        <strong style="${_TIT}">Datos</strong>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
          <div class="form-group"><label>Tipo de comprobante *</label>
            <select id="vacTipo" onchange="window._vacCargarSeries()">
              <option value="01">Factura</option>
              <option value="03">Boleta</option>
              <option value="07">Nota de Crédito</option>
              <option value="08">Nota de Débito</option>
            </select></div>
          <div class="form-group"><label>Serie *</label>
            <select id="vacSerie" onchange="window._vacSerieCambio()"></select></div>
          <div class="form-group"><label>N° correlativo *</label>
            <input type="number" id="vacCorrelativo" min="1" step="1" oninput="window._vacPreview()"></div>
          <div class="form-group"><label>Fecha *</label><input type="date" id="vacFecha"></div>
          <div class="form-group" style="grid-column:1/-1;"><label>Motivo *</label>
            <input type="text" id="vacMotivo" maxlength="200" placeholder="Ej. Formato impreso con datos errados"></div>
          <div class="form-group" style="grid-column:1/-1;">
            <label>Foto del formato <small style="font-weight:400; color:var(--text-secondary);">(opcional)</small></label>
            <input type="file" id="vacFoto" accept="image/jpeg,image/png,image/webp,application/pdf">
            <small style="color:var(--text-secondary);">JPG, PNG, WEBP o PDF · máx. 10 MB. Queda como evidencia.</small></div>
          <div class="form-group" style="grid-column:1/-1;">
            <small style="color:var(--text-secondary);">Cliente del registro: <b id="vacCliente">—</b> <span style="opacity:.75;">— la propia empresa, porque el documento nunca llegó a emitirse.</span></small></div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn" onclick="closeModal('modal-venta-anular-corr')">Cancelar</button>
        <button class="btn btn-danger" id="vacBtn" onclick="window.conCarga(this, window.guardarBajaCorrelativoVenta)">🚫 Dar de baja</button>
      </div>
    </div>`
  document.body.appendChild(div)
}

let _vacSeries = []      // series del tipo elegido
let _vacSerieRow = null  // serie seleccionada
let _vacContacto = null  // { id, nombre } de la empresa

window._vacPreview = function () {
  const n = parseInt(document.getElementById('vacCorrelativo')?.value) || 0
  const el = document.getElementById('vacNumeroPrev')
  if (el) el.textContent = n && _vacSerieRow ? formatearNumero(_vacSerieRow, n) : '—'
}

window._vacCargarSeries = async function () {
  const tipo = document.getElementById('vacTipo')?.value || '01'
  const sel = document.getElementById('vacSerie')
  _vacSeries = await seriesDeTipo(tipo).catch(() => [])
  if (!sel) return
  sel.innerHTML = _vacSeries.length
    ? _vacSeries.map(s => `<option value="${_esc(s.serie)}">${_esc(s.serie)}</option>`).join('')
    : '<option value="">— Sin series configuradas —</option>'
  // NC y ND suelen no tener serie propia dada de alta: decirlo aquí evita que
  // el usuario crea que el modal está roto (2026-12-31).
  if (!_vacSeries.length) {
    showToast(`No hay series activas de ${TIPO_NOMBRE[tipo] || tipo} en esta empresa. Créala en Configuración → Series.`, 'warning', 8000)
  }
  await window._vacSerieCambio()
}

window._vacSerieCambio = async function () {
  const serie = document.getElementById('vacSerie')?.value || ''
  _vacSerieRow = _vacSeries.find(s => s.serie === serie) || (serie ? await getSerie(document.getElementById('vacTipo').value, serie) : null)
  const inp = document.getElementById('vacCorrelativo')
  if (inp && _vacSerieRow) inp.value = siguienteCorrelativo(_vacSerieRow, await _maxCorrelativoVenta(serie))
  window._vacPreview()
}

/**
 * Abre el modal de baja de correlativo.
 * `pre` (opcional) = { tipo, serie, correlativo, empresa_id } — lo manda el
 * aviso de correlativos faltantes al hacer clic en un número (2026-12-25).
 */
window.abrirBajaCorrelativoVenta = async function (pre = null) {
  try {
    _asegurarModal()
    const empId = empresaTrabajoCtx()

    // El registro se emite con el RUC de la empresa en la que estás trabajando.
    // Si el hueco es de la OTRA empresa, dar de baja aquí lo registraría con el
    // emisor equivocado: mejor no abrir y decir qué hacer.
    if (pre?.empresa_id != null && empId != null && String(pre.empresa_id) !== String(empId)) {
      let nom = `empresa #${pre.empresa_id}`
      try { nom = (await import('../empresa.js?v=67')).nombreEmpresa(pre.empresa_id) || nom } catch (_) {}
      showToast(`${pre.serie}-${pre.correlativo} es de ${nom}. Cambia a esa empresa arriba y vuelve a intentarlo.`, 'warning', 9000)
      return
    }

    const c = await _contactoDeEmpresa(empId)
    if (c.error) { showToast('⛔ ' + c.error, 'danger', 10000); return }
    _vacContacto = c
    document.getElementById('vacCliente').textContent = c.nombre
    document.getElementById('vacTipo').value = pre?.tipo || '01'
    document.getElementById('vacFecha').value = _hoy()
    document.getElementById('vacMotivo').value = ''
    document.getElementById('vacFoto').value = ''
    document.getElementById('vacCorrelativo').value = ''
    await window._vacCargarSeries()

    if (pre?.serie) {
      const sel = document.getElementById('vacSerie')
      // La serie del hueco puede no estar en el select si se desactivó en
      // Configuración; en ese caso no inventamos nada, se avisa y el usuario elige.
      if ([...sel.options].some(o => o.value === pre.serie)) {
        sel.value = pre.serie
        // IMPORTANTE: _vacSerieCambio es async y al terminar escribe en
        // vacCorrelativo el SIGUIENTE correlativo libre de la serie. Hay que
        // esperarlo antes de poner el número del hueco, o lo pisa (2026-12-25).
        await window._vacSerieCambio?.()
      } else {
        showToast(`La serie ${pre.serie} ya no está activa en Configuración — elige la serie a mano.`, 'warning', 8000)
      }
    }
    if (pre?.correlativo != null) {
      document.getElementById('vacCorrelativo').value = String(pre.correlativo)
      window._vacPreview?.()
    }

    window.openModal('modal-venta-anular-corr')
    // El motivo es lo único que queda por escribir: que el cursor caiga ahí.
    if (pre) setTimeout(() => document.getElementById('vacMotivo')?.focus(), 150)
  } catch (e) { showToast('Error: ' + e.message, 'danger') }
}

/** Puente para el onclick de los chips del aviso (2026-12-25). */
window._vacDesdeAviso = function (tipo, serie, correlativo, empresaId) {
  window.abrirBajaCorrelativoVenta({
    tipo, serie, correlativo,
    empresa_id: empresaId === '' ? null : empresaId
  })
}

window.guardarBajaCorrelativoVenta = async function () {
  const btn = document.getElementById('vacBtn')
  try {
    const tipo = document.getElementById('vacTipo').value
    const serie = document.getElementById('vacSerie').value
    const n = parseInt(document.getElementById('vacCorrelativo').value) || 0
    const fecha = document.getElementById('vacFecha').value
    const motivo = document.getElementById('vacMotivo').value.trim()

    if (!serie || !_vacSerieRow) { showToast('Elige la serie', 'warning'); return }
    if (n < 1)    { showToast('Ingresa el N° correlativo', 'warning'); return }
    if (!fecha)   { showToast('Ingresa la fecha', 'warning'); return }
    if (!motivo)  { showToast('Indica el motivo (queda registrado)', 'warning'); return }
    if (!_vacContacto?.id) { showToast('No se pudo resolver la empresa emisora', 'danger'); return }

    const foto = document.getElementById('vacFoto').files?.[0] || null
    if (foto) { const err = validarArchivoAdjunto(foto); if (err) { showToast(err, 'warning'); return } }

    const numero = formatearNumero(_vacSerieRow, n)
    const { data: existe } = await supabase.from('ventas').select('id, estado').eq('serie', serie).eq('correlativo', String(n)).limit(1)
    if (existe?.length) { showToast(`${numero} ya existe (${existe[0].estado}). Si es un comprobante registrado, anúlalo desde su fila.`, 'warning', 8000); return }

    if (!confirm(`¿Dar de baja ${numero}?\n\nMotivo: ${motivo}\n\nEl número queda consumido y no se podrá usar.`)) return
    btn.disabled = true

    const user = getCurrentUser()
    const r = await insert('ventas', {
      numero, tipo_comprobante: tipo, serie, correlativo: String(n),
      contact_id: _vacContacto.id,
      fecha_emision: fecha, periodo_contable: String(fecha).slice(0, 7),
      moneda: 'PEN', tipo_cambio: 1,
      base_imponible: 0, igv: 0, total: 0,
      estado: 'anulada', estado_pago: 'pendiente',
      descripcion: 'CORRELATIVO DADO DE BAJA',
      observaciones: `DADO DE BAJA SIN EMITIR: ${motivo}`,
      created_by: user?.db_id || null
    })
    if (!r) throw new Error('No se pudo registrar (¿número repetido?)')

    await registrarUsoSerie(tipo, serie, n)
    if (foto) {
      const { errores } = await subirAdjuntos('venta', r.id, [{ file: foto, concepto: 'otro' }], user?.db_id || null)
      if (errores?.length) showToast(`${numero} dado de baja, pero la foto no se subió: ${errores.join(' · ')}`, 'warning', 8000)
    }
    window.closeModal('modal-venta-anular-corr')
    showToast(`🚫 ${numero} dado de baja`, 'success', 5000)
    S._ventasCache = null
    await window.renderVentas?.(true)
  } catch (e) {
    showToast('Error al dar de baja: ' + e.message, 'danger', 9000)
  } finally {
    if (btn) btn.disabled = false
  }
}

// ============================================================================
// AVISO DE CORRELATIVOS FALTANTES (2026-12-19)
// ----------------------------------------------------------------------------
// Un hueco en la numeración significa que un formato físico se usó o se perdió
// y nunca se registró. Aviso leve arriba de la lista: no bloquea nada, solo
// señala qué números revisar para darlos de baja con el botón de arriba.
//
// Desde cuándo revisar sale de Configuración → Ventas (correlativosDesde),
// porque la data migrada de antes de agosto-2026 tiene saltos que no se van a
// regularizar y avisar por ellos sería ruido permanente.
// ============================================================================
const TIPO_NOMBRE = { '01': 'Factura', '03': 'Boleta', '07': 'N. Crédito', '08': 'N. Débito' }

/**
 * Huecos por serie y empresa. Devuelve [{ serie, tipo, empresa_id, faltantes, desde, hasta }].
 *
 * OJO: el periodo decide QUÉ TRAMO se revisa, no qué números existen. Si se
 * filtrara la existencia por periodo, un comprobante viejo que sigue en la
 * misma serie aparecería como hueco — eso daba cientos de falsos positivos.
 */
export async function buscarCorrelativosFaltantes(desdePeriodo) {
  const { data, error } = await supabase
    .from('ventas')
    .select('serie, correlativo, tipo_comprobante, periodo_contable, empresa_id')
  if (error) throw error

  const porSerie = new Map()
  for (const v of (data || [])) {
    if (!v.serie || v.correlativo == null) continue
    const n = parseInt(v.correlativo)
    if (!Number.isFinite(n) || n < 1) continue
    const k = `${v.empresa_id ?? '-'}|${v.serie}`
    if (!porSerie.has(k)) porSerie.set(k, { serie: v.serie, tipo: v.tipo_comprobante, empresa_id: v.empresa_id, periodoDe: new Map() })
    // Si el mismo N° apareciera dos veces, se queda el periodo más antiguo.
    const m = porSerie.get(k).periodoDe
    const per = String(v.periodo_contable || '')
    if (!m.has(n) || per < m.get(n)) m.set(n, per)
  }

  const out = []
  for (const g of porSerie.values()) {
    const nums = [...g.periodoDe.keys()].sort((a, b) => a - b)
    if (nums.length < 2) continue
    const faltantes = []
    // Un hueco se mira entre dos comprobantes que SÍ existen. Pertenece al
    // periodo configurado cuando el comprobante que lo CIERRA es de ese
    // periodo — ese es el momento en que el salto se produjo.
    // (Antes se tomaba el menor correlativo del periodo como inicio del rango,
    //  y bastaba una venta con N° bajo para arrastrar huecos de meses viejos.)
    for (let i = 1; i < nums.length; i++) {
      const prev = nums[i - 1], act = nums[i]
      if (act <= prev + 1) continue
      if (desdePeriodo && (g.periodoDe.get(act) || '') < desdePeriodo) continue
      for (let k = prev + 1; k < act; k++) faltantes.push(k)
    }
    if (faltantes.length) {
      out.push({ serie: g.serie, tipo: g.tipo, empresa_id: g.empresa_id, faltantes,
        desde: faltantes[0], hasta: faltantes[faltantes.length - 1] })
    }
  }
  return out.sort((a, b) => b.faltantes.length - a.faltantes.length)
}

/** Pinta el aviso en #ventasAvisoCorrelativos. Silencioso si no hay huecos. */
export async function avisarCorrelativosFaltantes() {
  const cont = document.getElementById('ventasAvisoCorrelativos')
  if (!cont) return
  let cfg = {}
  try { cfg = (await import('../config-modulo.js?v=67')).getModuloConfig('ventas') || {} } catch (_) {}
  if (cfg.avisarCorrelativos === false) { cont.style.display = 'none'; return }
  const desde = String(cfg.correlativosDesde || '2026-08').trim()

  let huecos = []
  try { huecos = await buscarCorrelativosFaltantes(desde) } catch (e) { console.warn('correlativos:', e.message); return }
  if (!huecos.length) { cont.style.display = 'none'; cont.innerHTML = ''; return }

  const total = huecos.reduce((t, h) => t + h.faltantes.length, 0)
  // Con varias empresas activas, cada serie se nombra con la suya: JHIRO y
  // BENJI pueden usar la misma serie con correlativos distintos.
  let nombreEmp = () => ''
  try {
    const { nombreEmpresa } = await import('../empresa.js?v=67')
    const varias = new Set(huecos.map(h => h.empresa_id)).size > 1
    if (varias) nombreEmp = id => id == null ? '' : ` · ${nombreEmpresa(id)}`
  } catch (_) {}

  const VER = 3   // solo las series con más huecos: el aviso debe caber de un vistazo
  // Cada número es un chip que abre el modal de baja ya prellenado con su
  // tipo, serie y correlativo: solo queda escribir el motivo (2026-12-25).
  const chip = (h, n) => `<span class="av-correl-chip" role="button" tabindex="0"
      data-tipo="${_esc(h.tipo || '01')}" data-serie="${_esc(h.serie)}"
      data-n="${_esc(n)}" data-emp="${h.empresa_id == null ? '' : _esc(h.empresa_id)}"
      title="Dar de baja ${_esc(h.serie)}-${_esc(n)}"
      style="display:inline-block; padding:0 6px; margin:1px 2px; border-radius:4px; cursor:pointer;
             background:rgba(245,158,11,.16); color:var(--text-primary);
             border:1px solid rgba(245,158,11,.35); font-variant-numeric:tabular-nums;"
    >${_esc(n)}</span>`
  const lista = huecos.slice(0, VER).map(h => {
    const muestra = h.faltantes.slice(0, 8).map(n => chip(h, n)).join('')
    const resto = h.faltantes.length > 8 ? ` <span style="opacity:.75;">+${h.faltantes.length - 8} más</span>` : ''
    return `<div style="margin-top:3px;">
      <b>${_esc(h.serie)}</b> <span style="opacity:.75;">(${_esc(TIPO_NOMBRE[h.tipo] || h.tipo || '')}${_esc(nombreEmp(h.empresa_id))})</span>:
      falta${h.faltantes.length > 1 ? 'n' : ''} ${muestra}${resto}
    </div>`
  }).join('') + (huecos.length > VER
    ? `<div style="margin-top:3px; opacity:.75;">y ${huecos.length - VER} serie(s) más con huecos.</div>` : '')

  // Colapsable: el detalle ocupa varias líneas y no hace falta verlo siempre.
  // El estado se recuerda en el navegador para no reabrirlo en cada render.
  const abierto = localStorage.getItem('zv_aviso_correl_abierto') !== '0'
  cont.style.display = 'block'
  cont.innerHTML = `
    <div style="margin:0 0 2px; padding:9px 14px; background:rgba(245,158,11,.09);
                border-left:3px solid var(--color-warning); font-size:0.84rem; line-height:1.5;">
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; cursor:pointer;" id="avCorrelHead">
        <span id="avCorrelFlecha" style="color:var(--color-warning); width:12px; display:inline-block;">${abierto ? '▾' : '▸'}</span>
        <b style="color:var(--color-warning);">⚠️ ${total} correlativo${total > 1 ? 's' : ''} sin registrar</b>
        <small style="color:var(--text-secondary);">desde ${_esc(desde)} · si el formato se dañó, dale de baja con ⚙️ → Dar de baja correlativo</small>
      </div>
      <div id="avCorrelDet" style="color:var(--text-secondary); margin-top:4px; display:${abierto ? 'block' : 'none'};">${lista}</div>
    </div>`
  // Delegado en el contenedor, que sí sobrevive al re-render del aviso.
  cont.querySelectorAll('.av-correl-chip').forEach(el => {
    const abrir = (ev) => {
      ev.stopPropagation()   // no colapsar el aviso al tocar un chip
      window._vacDesdeAviso(el.dataset.tipo, el.dataset.serie, el.dataset.n, el.dataset.emp)
    }
    el.addEventListener('click', abrir)
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') abrir(e) })
  })

  document.getElementById('avCorrelHead')?.addEventListener('click', () => {
    const det = document.getElementById('avCorrelDet'), fl = document.getElementById('avCorrelFlecha')
    const ver = det.style.display === 'none'
    det.style.display = ver ? 'block' : 'none'
    fl.textContent = ver ? '▾' : '▸'
    try { localStorage.setItem('zv_aviso_correl_abierto', ver ? '1' : '0') } catch (_) {}
  })
}
