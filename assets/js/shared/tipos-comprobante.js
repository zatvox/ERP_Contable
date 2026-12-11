// ============================================================================
// shared/tipos-comprobante.js — Catálogo 10 de SUNAT (tipos de comprobante)
// (SQL 208, 2026-12-07)
// ----------------------------------------------------------------------------
// Antes los tipos de comprobante estaban escritos a mano dentro del HTML de
// cada modal y repetidos como mapa en libros-tributarios.js. Ahora salen de
// la tabla `tipos_comprobante`, que es POR TENANT (el Catálogo 10 es de
// SUNAT: el mismo para JHIRO que para BENJI) y se edita en Configuración.
//
// REGLA DE ORO: esto NO puede tumbar un registro. Si la tabla todavía no
// existe (el SQL 208 no se corrió) o la consulta falla, se usa la lista de
// respaldo de abajo — los mismos códigos que estaban escritos en el HTML.
// Nadie se queda sin poder registrar una compra por un catálogo.
// ============================================================================
import { supabase } from '../supabase-client.js?v=25'

/** Respaldo mínimo: lo que el ERP ya ofrecía antes del catálogo. */
const RESPALDO = [
  { codigo: '01', nombre: 'Factura',                       aplica_compra: true,  aplica_venta: true,  credito_fiscal: true,  requiere_referencia: false, registro_directo: true,  solo_servicio: false, orden: 10 },
  { codigo: '03', nombre: 'Boleta de venta',               aplica_compra: true,  aplica_venta: true,  credito_fiscal: false, requiere_referencia: false, registro_directo: true,  solo_servicio: false, orden: 20 },
  { codigo: '02', nombre: 'Recibo por honorarios',         aplica_compra: true,  aplica_venta: false, credito_fiscal: false, requiere_referencia: false, registro_directo: true,  solo_servicio: true,  orden: 30 },
  { codigo: '91', nombre: 'Comprobante de no domiciliado', aplica_compra: true,  aplica_venta: false, credito_fiscal: false, requiere_referencia: false, registro_directo: true,  solo_servicio: false, orden: 80 },
  { codigo: '07', nombre: 'Nota de crédito',               aplica_compra: true,  aplica_venta: true,  credito_fiscal: false, requiere_referencia: true,  registro_directo: false, solo_servicio: false, orden: 130 },
  { codigo: '08', nombre: 'Nota de débito',                aplica_compra: true,  aplica_venta: true,  credito_fiscal: false, requiere_referencia: true,  registro_directo: false, solo_servicio: false, orden: 140 }
]

let _cache = null
let _enVuelo = null

export function invalidarTiposComprobante() { _cache = null }

/** Lee el catálogo una vez por sesión. Nunca lanza: devuelve el respaldo. */
export async function cargarTiposComprobante(forzar = false) {
  if (!forzar && _cache) return _cache
  if (_enVuelo) return _enVuelo
  _enVuelo = (async () => {
    try {
      const { data, error } = await supabase
        .from('tipos_comprobante').select('*').order('orden', { ascending: true })
      if (error) throw new Error(error.message)
      _cache = (data || []).length ? data : RESPALDO
    } catch (e) {
      console.warn('tipos de comprobante: se usa la lista de respaldo —', e.message)
      _cache = RESPALDO
    } finally { _enVuelo = null }
    return _cache
  })()
  return _enVuelo
}

/** Fila del catálogo por código ('1' y '01' son el mismo). */
export function tipoComprobante(codigo) {
  const c = String(codigo || '').trim().padStart(2, '0')
  return (_cache || RESPALDO).find(t => String(t.codigo).padStart(2, '0') === c) || null
}

export function nombreComprobante(codigo) {
  return tipoComprobante(codigo)?.nombre || `Tipo ${codigo || '—'}`
}

export function daCreditoFiscal(codigo) { return !!tipoComprobante(codigo)?.credito_fiscal }
export function requiereReferencia(codigo) { return !!tipoComprobante(codigo)?.requiere_referencia }
export function esSoloServicio(codigo) { return !!tipoComprobante(codigo)?.solo_servicio }

/**
 * Llena un <select> con los tipos que correspondan.
 *
 * @param idSelect      id del <select>
 * @param ambito        'compra' | 'venta'
 * @param soloDirecto   true = solo los que pueden nacer desde el modal de
 *                      nuevo registro. Deja fuera NC/ND, que nacen desde el
 *                      documento que corrigen.
 * @param incluir       códigos a mostrar aunque no cumplan lo anterior. Sirve
 *                      al ABRIR un documento viejo cuyo tipo ya no está en la
 *                      lista: sin esto el select se quedaría en blanco y al
 *                      guardar le cambiaría el tipo al documento.
 */
export async function poblarSelectComprobante(idSelect, { ambito = 'compra', soloDirecto = true, incluir = [] } = {}) {
  const sel = document.getElementById(idSelect)
  if (!sel) return
  const lista = await cargarTiposComprobante()
  const extra = incluir.map(c => String(c || '').trim().padStart(2, '0')).filter(Boolean)
  const campo = ambito === 'venta' ? 'aplica_venta' : 'aplica_compra'

  const visibles = lista.filter(t => {
    const cod = String(t.codigo).padStart(2, '0')
    if (extra.includes(cod)) return true
    if (t.activo === false) return false
    if (!t[campo]) return false
    return soloDirecto ? t.registro_directo !== false : true
  })

  const previo = sel.value
  sel.innerHTML = visibles.map(t => {
    const cod = String(t.codigo).padStart(2, '0')
    const sufijo = t.solo_servicio ? ' — solo Servicio' : ''
    const tit = (t.nota || '').replace(/"/g, '&quot;')
    return `<option value="${cod}" title="${tit}">${t.nombre} (${cod})${sufijo}</option>`
  }).join('')

  // Conserva lo que ya estaba elegido; si no, el primero de la lista.
  if (previo && visibles.some(t => String(t.codigo).padStart(2, '0') === previo)) sel.value = previo
  else if (sel.options.length) sel.selectedIndex = 0
}

/** Aviso corto para mostrar debajo del select según el tipo elegido. */
export function avisoComprobante(codigo) {
  const t = tipoComprobante(codigo)
  if (!t) return ''
  if (t.nota) return t.nota
  return t.credito_fiscal
    ? 'Sustenta crédito fiscal de IGV.'
    : 'No da derecho a crédito fiscal de IGV.'
}

window.addEventListener('zv-tipos-comprobante-cambiado', () => invalidarTiposComprobante())
