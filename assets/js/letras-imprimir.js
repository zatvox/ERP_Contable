// ============================================================================
// LETRAS-IMPRIMIR.JS — Vista previa e impresión (PDF) de LETRAS DE CAMBIO con el
// formato físico de JHIRO (2026-11-30). 3 letras por hoja A4, una tras otra, con
// margen entre ellas. Se abre desde "Canjear en letras" (botón 🖨 Letras, después
// de ⚡ Generar).
//
// Datos de cada letra:
//   N° · Ref. del girador (PK.18695 si la factura viene de un packing; si no, la
//   factura FFFI-xxx) · Fecha de giro (= fecha de emisión) · Lugar de giro (LIMA)
//   · Vencimiento · Moneda e importe · importe en letras ("… CON 51/100 DÓLARES AMERICANOS")
//   · Girador = empresa dueña de la CxC · Aceptante = cliente (nombre, domicilio,
//   localidad, RUC, teléfono) · Aval permanente = contacts.aval_* (SQL 189).
// Todo lo de la cabecera de la vista previa es editable antes de descargar.
// ============================================================================

import { hoyLima } from './shared/fecha-lima.js?v=48'
import { supabase } from './supabase-client.js?v=48'
import { showToast, formatNumber, fechaDMY } from './helpers.js?v=48'
import { emisorPDF, numeroALetras, descargarPDFDesdeHTML } from './shared/pdf-documento.js?v=48'
import './shared/contacto-modal.js?v=48'   // registra window.abrirModalContacto (ficha del cliente → Aval)

const $ = id => document.getElementById(id)
const _e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// Cláusulas especiales impresas al costado (las 6 y 7 se completan con el texto que envíe Luis).
export const CLAUSULAS_LETRA = [
  'Esta LETRA DE CAMBIO debe ser pagada en la misma moneda que expresa este título valor.',
  'A su vencimiento podrá ser prorrogado a su tenedor, por el plazo que este señale, sin que sea necesaria intervención alguna del obligado principal ni de los obligados solidarios, sin que las prórrogas superen en total (1) año.',
  'Desde su último vencimiento. Su importe total generará los intereses compensatorios más moratorios a las tasas máximas autorizadas o permitidas a su último tenedor.',
  'La presente LETRA DE CAMBIO no requiere ser protestada por falta de pago procediendo su ejecución por el solo mérito de haber vencido su plazo y no haber sido prorrogado.',
  'En caso de ejecución de prenda alguna en favor del tenedor se hará en forma directa sin intervención de autoridad Judicial al mejor postor.',
  'Los Datos aquí consignados serán tomados como declaración jurada y se podrán utilizar como prueba en los casos que se requieran.',
  'Para las diferencias relativas a la relación causal entre Tenedor y Girado/Aval, estos se someten en la jurisdicción arbitral de ……………………………………'
]

let _st = null   // { letras, moneda, contactId, empresaId, doc, cli, emisor, ref, lugar, fecha, localidad, aval }

/** "3,726.51" → "TRES MIL SETECIENTOS VEINTISEIS CON 51/100 DÓLARES AMERICANOS" */
export function importeEnLetrasLetra(monto, moneda = 'PEN') {
  const r = Math.round((+monto || 0) * 100), ent = Math.floor(r / 100), cen = r % 100
  const palabras = numeroALetras(ent, moneda).replace(/ (DÓLARES|SOLES) Y CERO CENTAVOS$/, '')
  return `${palabras} CON ${String(cen).padStart(2, '0')}/100 ${moneda === 'USD' ? 'DÓLARES AMERICANOS' : 'SOLES'}`
}

/** PK.18695 si la factura nace de un packing; si no, la factura (FFFI-376). */
async function _refGirador(doc) {
  try {
    if (doc?.venta_id) {
      const { data: v } = await supabase.from('ventas').select('packing_id').eq('id', doc.venta_id).maybeSingle()
      if (v?.packing_id) {
        const { data: pk } = await supabase.from('packing').select('numero').eq('id', v.packing_id).maybeSingle()
        const dig = String(pk?.numero || '').replace(/\D/g, '')
        if (dig) return `PK.${parseInt(dig, 10)}`
      }
    }
  } catch (_) { /* sin packing */ }
  return doc ? `${doc.serie || ''}-${String(doc.numero_comprobante || '').replace(/^0+(?=\d)/, '')}`.replace(/^-/, '') : ''
}

async function _cliente(id) {
  const { data } = await supabase.from('contacts').select('*').eq('id', id).maybeSingle()
  const c = data || {}
  // Aval elegido de contactos (SQL 190): sus datos salen EN VIVO de su propia ficha
  if (c.aval_contacto_id) {
    const { data: a } = await supabase.from('contacts').select('nombre, nro_documento, direccion, distrito').eq('id', c.aval_contacto_id).maybeSingle()
    if (a) { c.aval_nombre = a.nombre; c.aval_doc = a.nro_documento; c.aval_domicilio = [a.direccion, a.distrito].filter(Boolean).join(' - ') }
  }
  return c
}

// ── Modal de vista previa ────────────────────────────────────────────────────
function _inyectarModal() {
  if ($('modal-letras-imprimir')) return
  const g = (lbl, inner, span = '') => `<div class="form-group" style="margin:0;${span}"><label>${lbl}</label>${inner}</div>`
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-letras-imprimir" class="modal">
    <div class="modal-content" style="width:min(96vw, 1060px); max-width:min(96vw, 1060px); max-height:calc(100vh - 40px); overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title" id="limTitulo">🖨 Letras a imprimir</h3>
        <button class="modal-close" onclick="window.closeModal('modal-letras-imprimir')">&times;</button>
      </div>
      <div style="padding:16px 20px; display:flex; flex-direction:column; gap:14px;">
        <div>
          <strong style="display:block; margin:4px 0 8px; color:var(--text-secondary); font-size:0.85rem; text-transform:uppercase; letter-spacing:0.03em;">Datos de impresión <span style="text-transform:none; letter-spacing:0; font-weight:400;">(editables, valen para todas las letras)</span></strong>
          <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:12px;">
            ${g('Ref. del girador', '<input type="text" id="limRef" oninput="window._limSet()">')}
            ${g('Fecha de giro', '<input type="date" id="limFecha" onchange="window._limSet()">')}
            ${g('Lugar de giro', '<input type="text" id="limLugar" oninput="window._limSet()">')}
            ${g('Localidad (aceptante y aval)', '<input type="text" id="limLocalidad" oninput="window._limSet()">')}
          </div>
        </div>
        <div style="padding-top:12px; border-top:1px solid var(--border-color);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
            <strong style="display:block; margin:4px 0 8px; color:var(--text-secondary); font-size:0.85rem; text-transform:uppercase; letter-spacing:0.03em;">Aval permanente</strong>
            <button type="button" class="btn btn-small btn-secondary" id="limBtnAval" onclick="window._limAvalContacto()"></button>
          </div>
          <div id="limAvalAviso" style="display:none; margin-bottom:8px; padding:8px 12px; border-radius:var(--radius-md); border:1px solid var(--color-warning); background:rgba(245,158,11,.08); font-size:0.84rem;"></div>
          <div style="display:grid; grid-template-columns:1.4fr 0.8fr 2fr; gap:12px;">
            ${g('Nombre', '<input type="text" id="limAvalNombre" oninput="window._limSet()">')}
            ${g('D.O.I.', '<input type="text" id="limAvalDoc" data-sin-miles oninput="window._limSet()">')}
            ${g('Domicilio', '<input type="text" id="limAvalDom" oninput="window._limSet()">')}
          </div>
        </div>
        <div style="padding-top:12px; border-top:1px solid var(--border-color);">
          <strong style="display:block; margin:4px 0 8px; color:var(--text-secondary); font-size:0.85rem; text-transform:uppercase; letter-spacing:0.03em;">Vista previa <span id="limCuenta" style="text-transform:none; letter-spacing:0; font-weight:400;"></span></strong>
          <div id="limPrevia" style="background:#e5e7eb; padding:16px; border-radius:var(--radius-md); overflow:auto; max-height:60vh;"></div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn" onclick="window.closeModal('modal-letras-imprimir')">Cerrar</button>
        <button class="btn btn-primary" id="limBtnPdf" onclick="window.conCarga ? window.conCarga(this, window.descargarLetrasPDF) : window.descargarLetrasPDF()">📄 Descargar PDF</button>
      </div>
    </div>
  </div>`)
  // Al guardar el contacto desde aquí, se recargan sus datos (aval, domicilio…)
  window.addEventListener('contacto-guardado', async e => {
    const idG = Number(e.detail?.contacto?.id)
    if (!_st || (idG !== Number(_st.contactId) && idG !== Number(_st.cli?.aval_contacto_id))) return
    _st.cli = await _cliente(_st.contactId)
    _llenarAval(true)
    _pintar()
  })
}

/**
 * Abre la vista previa.
 * opc: { letras:[{numero, monto, venc}], moneda, contactId, empresaId, doc (CxC), fechaGiro }
 */
export async function abrirPrevisualizarLetras(opc) {
  _inyectarModal()
  if (!opc?.letras?.length) { showToast('Primero genera las letras', 'warning'); return }
  const [cli, emisor, ref] = await Promise.all([_cliente(opc.contactId), emisorPDF({ empresa_id: opc.empresaId }), _refGirador(opc.doc)])
  _st = { ...opc, cli, emisor, ref }
  $('limRef').value = ref
  $('limFecha').value = opc.fechaGiro || hoyLima()
  $('limLugar').value = 'LIMA'
  $('limLocalidad').value = 'LIMA'
  _llenarAval(true)
  $('limTitulo').textContent = `🖨 Letras a imprimir — ${cli.nombre || ''}`
  _pintar()
  window.openModal('modal-letras-imprimir')
}

function _llenarAval(desdeContacto) {
  const c = _st.cli || {}
  if (desdeContacto) {
    $('limAvalNombre').value = c.aval_nombre || ''
    $('limAvalDoc').value = c.aval_doc || ''
    $('limAvalDom').value = c.aval_domicilio || ''
  }
  const tiene = !!(c.aval_nombre || c.aval_doc)
  const btn = $('limBtnAval')
  btn.textContent = tiene ? '✏️ Editar en la ficha del cliente' : '➕ Agregar aval al cliente'
  const av = $('limAvalAviso')
  av.style.display = tiene ? 'none' : ''
  av.innerHTML = tiene ? '' : `⚠ <b>${_e(c.nombre || 'Este cliente')}</b> no tiene aval permanente registrado. Agrégalo a su ficha (se guarda para todas sus letras) o escríbelo aquí solo para esta impresión.`
}

window._limAvalContacto = function () {
  if (!_st?.contactId) return
  if (!window.abrirModalContacto) { showToast('No se pudo abrir la ficha del contacto', 'warning'); return }
  window.abrirModalContacto({ id: _st.contactId, tab: 2, foco: 'ctAvalNombre' })   // Fiscal → Aval permanente
}

window._limSet = function () { _pintar() }

function _datos() {
  return {
    ref: $('limRef').value.trim(), fecha: $('limFecha').value, lugar: $('limLugar').value.trim(), localidad: $('limLocalidad').value.trim(),
    aval: { nombre: $('limAvalNombre').value.trim(), doc: $('limAvalDoc').value.trim(), dom: $('limAvalDom').value.trim() }
  }
}

// ── Una letra (HTML para el lienzo de 714 px del PDF) ─────────────────────────
const _CSS = `
  body{margin:0; font-family:Arial,Helvetica,sans-serif;}
  /* 746 px: aprovecha 16 px de cada margen lateral de la hoja (margen final ≈ 6 mm por lado) */
  .lt{position:relative; width:746px; height:330px; box-sizing:border-box; margin:0 0 14px -16px; color:#111; background:#fff; border:1px dashed #b8bcc4; overflow:hidden;}
  .lt *{box-sizing:border-box;}
  /* Costado: cláusulas (columna izq.) + 2 firmas de aceptante (columna der.), todo girado como en el formato físico */
  .lt-lado{position:absolute; left:0; top:0; width:184px; height:312px;}
  .lt-rot{position:absolute; left:48px; top:157px; width:302px; height:88px; margin-left:-151px; margin-top:-44px; transform:rotate(-90deg); font-size:5.05px; line-height:1.24; padding:3px 5px; text-align:justify; border:1px solid #333;}
  .lt-rot b{font-size:5.8px;}
  /* Firma del aceptante (girada): espacio para firma y sello → raya → rótulos */
  .lt-fac{position:absolute; width:146px; height:84px; margin-left:-73px; margin-top:-42px; transform:rotate(-90deg); display:flex; flex-direction:column; padding:0 4px;}
  .lt-fac .sp{flex:1;}
  .lt-fac .ln{border-top:1.2px solid #111; margin:0 0 2px;}
  .lt-fac .t{font-size:9.5px; font-weight:700; text-align:center; letter-spacing:.4px; margin-bottom:2px;}
  .lt-fac .s{font-size:7px; line-height:1.5; font-weight:600;}
  .lt-main{position:absolute; left:190px; top:7px; right:7px; bottom:20px; display:flex; flex-direction:column;}
  .lt table{border-collapse:collapse; width:100%;}
  .lt-cab td,.lt-cab th{border:1px solid #333; text-align:center; font-size:7.5px; padding:2px 3px; color:#111; background:#fff; font-weight:400;}
  .lt-cab .val{font-size:12px; height:22px;}
  .lt-cab .imp{font-size:13px; font-weight:700;}
  .lt-txt{font-size:9px; margin:4px 0 2px; text-align:center;}
  .lt-son{border:1.5px solid #333; border-radius:6px; padding:4px 10px; font-size:10.5px; font-weight:700;}
  .lt-pago{font-size:9px; margin:3px 0;}
  .lt-gr{flex:1; display:grid; grid-template-columns:1fr 1fr; gap:6px; min-height:0;}
  .lt-col{display:flex; flex-direction:column; gap:4px; min-height:0;}
  /* Cajas Aceptante / Aval: plantilla FIJA de 6 renglones (como el formato físico).
     Cada dato tiene su renglón y columna; si el texto es largo se achica la letra,
     nunca se mueve el formato. */
  .lt-box{flex:1; border:1.5px solid #333; border-radius:7px; padding:3px 8px 2px; font-size:9.5px; line-height:1; display:grid;
          grid-template-columns:62px minmax(0,1fr) 54px 64px; grid-template-rows:repeat(6,minmax(0,1fr)); align-items:center; min-height:0; overflow:hidden;}
  .lt-box .k{color:#222; white-space:nowrap; font-size:9.5px;}
  .lt-box .v{font-size:11px; white-space:nowrap; overflow:hidden;}
  /* Renglón 1: rótulo + nombre (en la misma línea, como el formato físico) */
  .lt-box .n{grid-column:1 / 5; grid-row:1; display:flex; gap:6px; align-items:baseline; white-space:nowrap; overflow:hidden;}
  /* Domicilio: siempre 2 renglones fijos (3 y 4), valor desde la columna 2 */
  .lt-box .dv{grid-column:2 / 5; grid-row:3 / 5; height:100%; display:flex; flex-direction:column; justify-content:space-around; overflow:hidden; line-height:1.15;}
  .lt-box .dv > span{white-space:nowrap; overflow:hidden; display:block;}
  .lt-box .n .v{flex:1; min-width:0;}
  .lt-banco th,.lt-banco td{border:1px solid #333; font-size:7px; padding:2px; text-align:center; color:#111; background:#fff;}
  .lt-banco th{font-weight:700;}
  .lt-firmas{flex:1; border:1.5px solid #333; border-radius:7px; margin-top:-1px; position:relative; font-size:8.2px;}
  .lt-firmas .l{position:absolute; left:10px; right:10px; bottom:42px; border-top:1px solid #333;}
  .lt-firmas .f1{position:absolute; left:12px; bottom:29px;} .lt-firmas .f2{position:absolute; left:58%; bottom:29px;}
  .lt-firmas .f3{position:absolute; left:12px; bottom:16px;} .lt-firmas .f4{position:absolute; left:12px; bottom:3px;}
  .lt-pie{position:absolute; left:8px; right:7px; bottom:2px; border-top:2px solid #333; font-size:7.2px; font-weight:700; font-style:italic; padding:2px 0 0 4px;}
  .hoja{width:794px; min-height:1123px; background:#fff; margin:0 auto 18px; padding:38px 40px; box-sizing:border-box; box-shadow:0 4px 18px rgba(0,0,0,.18);}
`

// Tamaño de letra que cabe en un espacio FIJO: si el texto pasa de 'max' caracteres
// se reduce proporcionalmente (mínimo 7 px). Así el formato nunca se desplaza.
function _fit(txt, max, base, min = 7) {
  const n = String(txt || '').length
  return n <= max ? base : Math.max(min, Math.round(base * max / n * 10) / 10)
}

// Domicilio partido en 2 renglones FIJOS (3 y 4 de la caja). Corta por palabras a ~34
// caracteres por renglón; si aun así sobra, se achica la letra. 'abajo' (Aceptante):
// con 1 sola línea, va en el renglón del rótulo (4); 'arriba' (Aval): va en el renglón 3.
function _domHTML(txt, modo) {
  const t = String(txt || '').trim().replace(/\s+/g, ' ')
  // Si entra en 1 renglón (≤ 32 car.) va en uno; si no, se parte por palabras en el punto
  // más PAREJO (el renglón más largo queda lo más corto posible → letra más grande).
  const MAX = 32, ws = t.split(' ').filter(Boolean)
  let l1 = t, l2 = ''
  if (t.length > MAX) {
    let mejor = Infinity
    for (let i = 1; i < ws.length; i++) {
      const a = ws.slice(0, i).join(' '), b = ws.slice(i).join(' '), m = Math.max(a.length, b.length)
      if (m < mejor || (m === mejor && a.length >= b.length)) { mejor = m; l1 = a; l2 = b }
    }
  }
  if (!l2 && modo === 'abajo') { l2 = l1; l1 = '' }
  // data-fit-grupo: el ajustador (_FIT_JS) achica ambos renglones al mismo tamaño si alguno no entra
  return `<span class="dv" data-fit-grupo style="font-size:11px;"><span>${_e(l1) || '&nbsp;'}</span><span>${_e(l2) || '&nbsp;'}</span></span>`
}

function _letraHTML(l, d) {
  const e = _st.emisor, c = _st.cli, mon = _st.moneda
  const simb = mon === 'USD' ? '$' : 'S/'
  const dom = [c.direccion, c.distrito].filter(Boolean).join(' - ')
  // Firma del aceptante girada (2 en el costado: arriba y abajo, como el formato físico)
  const firma = top => `<div class="lt-fac" style="left:139px; top:${top}px;"><div class="sp"></div><div class="ln"></div><div class="t">Aceptante</div><div class="s">Nombre del Representante:</div><div class="s">D.O.I./RUC:</div></div>`
  return `<div class="lt">
    <div class="lt-lado">
      <div class="lt-rot"><b>CLÁUSULAS ESPECIALES:</b><br>${CLAUSULAS_LETRA.map((t, i) => `(${i + 1}) ${_e(t)}`).join('<br>')}</div>
      ${firma(80)}${firma(234)}
    </div>
    <div class="lt-main">
      <table class="lt-cab">
        <tr><th>NUMERO</th><th>REF. DEL GIRADOR</th><th>FECHA DE GIRO</th><th>LUGAR DE GIRO</th><th>VENCIMIENTO</th><th>MONEDA E IMPORTE</th></tr>
        <tr><td rowspan="2" class="val">${_e(l.numero)}</td><td rowspan="2" class="val">${_e(d.ref)}</td><th>DIA / MES / AÑO</th><td rowspan="2" class="val">${_e(d.lugar)}</td><th>DIA / MES / AÑO</th><td rowspan="2" class="val imp">${simb} ${formatNumber(l.monto)}</td></tr>
        <tr><td class="val">${fechaDMY(d.fecha)}</td><td class="val">${fechaDMY(l.venc)}</td></tr>
      </table>
      <div class="lt-txt">Por esta LETRA DE CAMBIO se servirá (n), pagar incondicionalmente a la Orden de <b>${_e(e.nombre)}</b> La cantidad de:</div>
      <div class="lt-son">${_e(importeEnLetrasLetra(l.monto, mon))}</div>
      <div class="lt-pago">En el siguiente lugar de pago, o con cargo en la cuenta corriente del Banco:</div>
      <div class="lt-gr">
        <div class="lt-col">
          <div class="lt-box">
            <div class="n"><span class="k">Aceptante:</span><span class="v" data-fit>${_e(c.nombre)}</span></div>
            <span class="k" style="grid-row:4; grid-column:1;">Domicilio:</span>${_domHTML(dom, 'abajo')}
            <span class="k" style="grid-row:5; grid-column:3;">Localidad:</span><span class="v" style="grid-row:5; grid-column:4;">${_e(d.localidad)}</span>
            <span class="k" style="grid-row:6; grid-column:1;">D.O.I./RUC:</span><span class="v" style="grid-row:6; grid-column:2;">${_e(c.nro_documento)}</span>
            <span class="k" style="grid-row:6; grid-column:3;">Teléfono:</span><span class="v" data-fit style="grid-row:6; grid-column:4;">${_e(c.telefono || '')}</span>
          </div>
          <div class="lt-box">
            <div class="n"><span class="k">Aval Permanente:</span><span class="v" data-fit>${_e(d.aval.nombre)}</span></div>
            <span class="k" style="grid-row:3; grid-column:1;">Domicilio:</span>${_domHTML(d.aval.dom, 'arriba')}
            <span class="k" style="grid-row:5; grid-column:1;">Localidad:</span><span class="v" style="grid-row:5; grid-column:2;">${d.aval.nombre ? _e(d.localidad) : ''}</span>
            <span class="k" style="grid-row:5; grid-column:3;">Teléfono:</span>
            <span class="k" style="grid-row:6; grid-column:1;">D.O.I./RUC:</span><span class="v" style="grid-row:6; grid-column:2;">${_e(d.aval.doc)}</span>
            <span class="k" style="grid-row:6; grid-column:3;">Firma:</span>
          </div>
        </div>
        <div class="lt-col" style="gap:0;">
          <table class="lt-banco">
            <tr><td colspan="4">Importe a debitar en la siguiente cuenta del banco que se indica</td></tr>
            <tr><th>BANCO</th><th>OFICINA</th><th>NUMERO DE CUENTA</th><th>D.C</th></tr>
            <tr><td style="height:20px;"></td><td></td><td></td><td></td></tr>
          </table>
          <div class="lt-firmas"><div class="l"></div><span class="f1">Firma:</span><span class="f2">Firma:</span>
            <span class="f3">Nombre del Representante legal:</span><span class="f4">D.O.I.</span></div>
        </div>
      </div>
    </div>
    <div class="lt-pie">NO ESCRIBIR NI FIRMAR DEBAJO DE ESTA LINEA</div>
  </div>`
}

// Ajustador: el formato de la letra es FIJO; si un dato no entra en su espacio se
// achica su letra (mín. 6 px) en vez de desbordar o empujar otros campos.
// Corre dentro del iframe (vista previa y PDF) porque mide el texto real.
const _FIT_JS = `<script>(function(){
  function cabe(el){ return el.scrollWidth <= el.clientWidth + 0.5 }
  function achicar(els, box){ var fs = parseFloat(getComputedStyle(els[0]).fontSize);
    while (fs > 6 && els.some(function(e){ return !cabe(e) })) { fs -= 0.25; box.style.fontSize = fs + 'px' } }
  document.querySelectorAll('[data-fit]').forEach(function(el){ achicar([el], el) });
  document.querySelectorAll('[data-fit-grupo]').forEach(function(g){ achicar([].slice.call(g.children), g) });
})()<\/script>`

function _htmlDoc() {
  const d = _datos()
  return `<!doctype html><html><head><meta charset="utf-8"><style>${_CSS}</style></head><body>${_st.letras.map(l => _letraHTML(l, d)).join('')}${_FIT_JS}</body></html>`
}

function _pintar() {
  if (!_st) return
  const d = _datos()
  const n = _st.letras.length
  $('limCuenta').textContent = `— ${n} letra(s) · ${Math.ceil(n / 3)} hoja(s) A4 (3 por hoja)`
  // Vista previa en un iframe aislado: los estilos de tablas del ERP no la deforman (igual que el PDF)
  const hojas = []
  for (let i = 0; i < n; i += 3) hojas.push(_st.letras.slice(i, i + 3))
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${_CSS} body{background:#e5e7eb; padding:12px 0;}</style></head><body>${hojas.map((h, k) =>
    `<div class="hoja">${h.map(l => _letraHTML(l, d)).join('')}<div style="text-align:right; font:10px Arial; color:#9ca3af;">Hoja ${k + 1} de ${hojas.length}</div></div>`).join('')}${_FIT_JS}</body></html>`
  const box = $('limPrevia')
  box.style.padding = '0'
  const esc = Math.min(1, (box.clientWidth - 24) / 820) || 0.8
  box.innerHTML = `<div style="width:${Math.round(820 * esc)}px; height:${Math.round(hojas.length * 1141 * esc + 24)}px; margin:0 auto; overflow:hidden;">
    <iframe id="limIfr" style="width:820px; height:${hojas.length * 1141 + 24}px; border:0; transform:scale(${esc}); transform-origin:0 0; background:#e5e7eb;"></iframe></div>`
  const d2 = $('limIfr').contentDocument; d2.open(); d2.write(html); d2.close()
}

window.descargarLetrasPDF = async function () {
  if (!_st) return
  const d = _datos()
  if (!d.aval.nombre && !confirm('Las letras saldrán SIN aval permanente. ¿Descargar igual?')) return
  try {
    const nombre = `Letras_${(_st.cli.nombre || 'cliente').replace(/[^\w]+/g, '_').slice(0, 30)}_${_st.letras[0]?.numero || ''}.pdf`
    await descargarPDFDesdeHTML(_htmlDoc(), nombre)
    showToast('PDF de letras descargado ✅', 'success')
  } catch (e) { console.error('descargarLetrasPDF:', e); showToast('No se pudo generar el PDF: ' + e.message, 'danger') }
}

window.abrirPrevisualizarLetras = abrirPrevisualizarLetras
