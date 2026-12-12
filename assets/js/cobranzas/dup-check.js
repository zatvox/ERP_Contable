// ============================================================================
// cobranzas/dup-check.js — Aviso de N° de operación / N° de recibo repetidos
// ----------------------------------------------------------------------------
// (2026-12-12, pedido de Luis)
//
// POR QUÉ CROSS-EMPRESA: el error típico no es repetir el voucher dentro de la
// misma empresa, es registrarlo en la empresa equivocada — el mismo depósito
// cargado en JHIRO y en BENJI. Por eso las consultas usan fromSinFiltro(): el
// filtro de empresas activas es justo lo que escondería ese caso.
//
// NUNCA BLOQUEA. Solo avisa, y la advertencia se escribe en Observaciones
// (editable antes de guardar) para poder revisarla después en la tabla de
// Cobros Registrados.
//
// Semáforo del N° de operación (decisión de Luis):
//   🔴 ROJO  — mismo número + misma cuenta + mismo importe → casi seguro es el
//              mismo depósito cargado dos veces.
//   🟠 ÁMBAR — solo coincide el número (otro banco, otro importe u otra
//              empresa): puede ser legítimo, pero hay que mirarlo.
// ============================================================================
import { fromSinFiltro } from '../supabase-client.js?v=25'
import { formatNumber, fechaDMY } from '../helpers.js?v=25'

// ── Talonario de recibos ────────────────────────────────────────────────────
// HOY (2026-12) hay UN solo talonario físico compartido por JHIRO y BENJI, así
// que repetir un N° entre empresas también es error → rojo.
// CUANDO Luis mande a imprimir series por empresa, poner esto en true: el mismo
// N° en la otra empresa pasará a ser informativo y dejará de molestar.
export const RECIBO_SERIE_POR_EMPRESA = false

const _norm = v => String(v ?? '').trim().replace(/["*,()\s]/g, '').replace(/^0+(?=\d)/, '').toLowerCase()
const _n = v => parseFloat(v) || 0
const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

let _empresas = null
async function _nombresEmpresa() {
  if (_empresas) return _empresas
  _empresas = {}
  try {
    const { data } = await fromSinFiltro('empresa_config').select('id, codigo, nombre_comercial, razon_social')
    for (const e of (data || [])) _empresas[e.id] = e.codigo || e.nombre_comercial || e.razon_social || `Empresa ${e.id}`
  } catch (_) {}
  return _empresas
}
const _emp = (mapa, id) => mapa[id] || (id ? `empresa ${id}` : 'sin empresa')

/**
 * Busca repeticiones.
 * @param {object} p
 *   ops      [{ k, valor, bancoId, importe, moneda }]  k = identificador para pintar (ej. 'V1')
 *   recibos  [{ k, valor }]
 *   empresaId  empresa en la que se está registrando (para distinguir misma / otra)
 *   excluir  { cobroIds:[], loteIds:[] }  lo que se está editando, para no avisarse a sí mismo
 * @returns {Promise<Array>} hallazgos [{ campo, k, valor, nivel, mismaEmpresa, empresa, detalle }]
 */
export async function buscarDuplicados({ ops = [], recibos = [], empresaId = null, excluir = {} } = {}) {
  const opsV = ops.filter(o => _norm(o.valor))
  const recV = recibos.filter(r => _norm(r.valor))
  if (!opsV.length && !recV.length) return []

  const mapa = await _nombresEmpresa()
  const exC = new Set((excluir.cobroIds || []).map(Number))
  const exL = new Set((excluir.loteIds || []).map(Number))
  const hallazgos = []

  // ── N° de operación ──────────────────────────────────────────────────────
  for (const o of opsV) {
    const n = _norm(o.valor)
    let cobros = [], lotes = []
    try {
      const [a, b] = await Promise.all([
        fromSinFiltro('cobros').select('id, empresa_id, cxc_id, fecha, monto, moneda, banco_id, numero_operacion, referencia, lote_id')
          .or(`numero_operacion.ilike."*${n}*",referencia.ilike."*${n}*"`).limit(40),   // comillas: el valor puede traer comas
        fromSinFiltro('cobros_lote').select('id, empresa_id, fecha, monto_recibido, moneda, banco_id, numero_operacion, numero_recibo')
          .ilike('numero_operacion', `*${n}*`).limit(40)
      ])
      cobros = (a.data || []).filter(x => !exC.has(Number(x.id)) && _norm(x.numero_operacion || x.referencia) === n)
      lotes  = (b.data || []).filter(x => !exL.has(Number(x.id)) && _norm(x.numero_operacion) === n)
    } catch (e) { console.warn('dup-check ops:', e.message); continue }

    // Un cobro que pertenece a un lote ya listado no se cuenta dos veces.
    const idsLote = new Set(lotes.map(x => Number(x.id)))
    const filas = [
      ...lotes.map(x => ({ empresa_id: x.empresa_id, fecha: x.fecha, monto: _n(x.monto_recibido), moneda: x.moneda, banco_id: x.banco_id, ref: `cobro masivo L${x.id}` })),
      ...cobros.filter(x => !idsLote.has(Number(x.lote_id))).map(x => ({ empresa_id: x.empresa_id, fecha: x.fecha, monto: _n(x.monto), moneda: x.moneda, banco_id: x.banco_id, ref: `cobro #${x.id}` }))
    ]
    for (const f of filas) {
      const mismaCta  = o.bancoId && f.banco_id && Number(o.bancoId) === Number(f.banco_id)
      const mismoImp  = o.importe != null && Math.abs(_n(o.importe) - f.monto) < 0.01
      const mismaEmp  = empresaId != null && Number(f.empresa_id) === Number(empresaId)
      hallazgos.push({
        campo: 'op', k: o.k, valor: o.valor,
        nivel: (mismaCta && mismoImp) ? 'rojo' : 'ambar',
        mismaEmpresa: mismaEmp, empresa: _emp(mapa, f.empresa_id),
        detalle: `${f.ref} · ${fechaDMY(f.fecha, 's/f')} · ${f.moneda || 'PEN'} ${formatNumber(f.monto)}`
      })
    }
  }

  // ── N° de recibo ─────────────────────────────────────────────────────────
  for (const r of recV) {
    const n = _norm(r.valor)
    let cobros = [], lotes = []
    try {
      const [a, b] = await Promise.all([
        fromSinFiltro('cobros').select('id, empresa_id, fecha, monto, moneda, numero_recibo, lote_id')
          .ilike('numero_recibo', `*${n}*`).limit(40),
        fromSinFiltro('cobros_lote').select('id, empresa_id, fecha, monto_recibido, moneda, numero_recibo')
          .ilike('numero_recibo', `*${n}*`).limit(40)
      ])
      // El modo "varios recibos" guarda '01922 / 01923' en un solo campo: hay
      // que mirar cada parte, no la cadena entera.
      const coincide = v => String(v || '').split('/').some(p => _norm(p) === n)
      cobros = (a.data || []).filter(x => !exC.has(Number(x.id)) && coincide(x.numero_recibo))
      lotes  = (b.data || []).filter(x => !exL.has(Number(x.id)) && coincide(x.numero_recibo))
    } catch (e) { console.warn('dup-check recibos:', e.message); continue }

    const idsLote = new Set(lotes.map(x => Number(x.id)))
    const filas = [
      ...lotes.map(x => ({ empresa_id: x.empresa_id, fecha: x.fecha, monto: _n(x.monto_recibido), moneda: x.moneda, ref: `cobro masivo L${x.id}` })),
      ...cobros.filter(x => !idsLote.has(Number(x.lote_id))).map(x => ({ empresa_id: x.empresa_id, fecha: x.fecha, monto: _n(x.monto), moneda: x.moneda, ref: `cobro #${x.id}` }))
    ]
    for (const f of filas) {
      const mismaEmp = empresaId != null && Number(f.empresa_id) === Number(empresaId)
      hallazgos.push({
        campo: 'recibo', k: r.k, valor: r.valor,
        // Talonario compartido → repetir entre empresas también es error.
        nivel: (mismaEmp || !RECIBO_SERIE_POR_EMPRESA) ? 'rojo' : 'ambar',
        mismaEmpresa: mismaEmp, empresa: _emp(mapa, f.empresa_id),
        detalle: `${f.ref} · ${fechaDMY(f.fecha, 's/f')} · ${f.moneda || 'PEN'} ${formatNumber(f.monto)}`
      })
    }
  }
  return hallazgos
}

// ── Pintado ─────────────────────────────────────────────────────────────────
// Tarjetas en grid que llenan el ancho del modal (auto-fit): una por campo
// repetido, con sus coincidencias dentro. Mucho mejor que la lista de una
// columna del bloque de recibos, que desperdiciaba todo el ancho.
export function pintarDuplicados(el, hallazgos) {
  if (!el) return
  if (!hallazgos?.length) { el.style.display = 'none'; el.innerHTML = ''; return }

  // Agrupa por campo+valor: un mismo N° puede chocar con varios registros.
  const grupos = new Map()
  for (const h of hallazgos) {
    const clave = `${h.campo}|${h.k}|${_norm(h.valor)}`
    if (!grupos.has(clave)) grupos.set(clave, { ...h, items: [] })
    const g = grupos.get(clave)
    g.items.push(h)
    if (h.nivel === 'rojo') g.nivel = 'rojo'
  }

  const hayRojo = [...grupos.values()].some(g => g.nivel === 'rojo')
  const COL = { rojo: 'var(--color-danger)', ambar: 'var(--color-warning)' }

  el.style.display = 'block'
  el.innerHTML = `
    <div style="border:1px solid ${hayRojo ? 'rgba(239,68,68,.45)' : 'rgba(245,158,11,.4)'};
                border-radius:var(--radius-md); background:${hayRojo ? 'rgba(239,68,68,.07)' : 'rgba(245,158,11,.07)'};
                padding:10px 12px;">
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
        <strong style="color:${hayRojo ? COL.rojo : COL.ambar}; font-size:0.86rem;">
          ${hayRojo ? '⛔ Posible registro duplicado' : '⚠️ Número ya usado antes'}
        </strong>
        <small style="color:var(--text-secondary);">No bloquea el registro — la advertencia queda escrita en Observaciones (puedes editarla).</small>
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(290px, 1fr)); gap:8px;">
        ${[...grupos.values()].map(g => `
          <div style="border-left:3px solid ${COL[g.nivel]}; background:var(--bg-secondary); border-radius:var(--radius-sm); padding:7px 10px;">
            <div style="font-size:0.82rem; font-weight:700; margin-bottom:3px;">
              ${g.campo === 'op' ? 'N° operación' : 'N° recibo'} <code style="color:${COL[g.nivel]};">${_esc(g.valor)}</code>
              ${g.k ? `<span style="color:var(--text-secondary); font-weight:400;"> · ${_esc(g.k)}</span>` : ''}
            </div>
            ${g.items.slice(0, 4).map(i => `
              <div style="font-size:0.78rem; line-height:1.4; color:var(--text-secondary);">
                ${i.mismaEmpresa ? '' : `<strong style="color:${COL[i.nivel]};">en ${_esc(i.empresa)}</strong> · `}${_esc(i.detalle)}
              </div>`).join('')}
            ${g.items.length > 4 ? `<div style="font-size:0.76rem; color:var(--text-secondary);">+${g.items.length - 4} más</div>` : ''}
          </div>`).join('')}
      </div>
    </div>`
}

// ── Texto para Observaciones ────────────────────────────────────────────────
/** Una línea por campo repetido. Se escribe en el campo, editable antes de guardar. */
export function lineaObservacion(hallazgos) {
  if (!hallazgos?.length) return ''
  const grupos = new Map()
  for (const h of hallazgos) {
    const clave = `${h.campo}|${_norm(h.valor)}`
    if (!grupos.has(clave)) grupos.set(clave, { ...h, donde: new Set() })
    grupos.get(clave).donde.add(`${h.mismaEmpresa ? 'esta empresa' : h.empresa}: ${h.detalle}`)
  }
  return [...grupos.values()].map(g =>
    `[DUP] ${g.campo === 'op' ? 'N° op' : 'N° recibo'} ${g.valor} ya existe → ${[...g.donde].slice(0, 3).join(' | ')}`
  ).join(' · ')
}

/**
 * Escribe la línea en el campo de observaciones SIN pisar lo que el usuario
 * escribió, y la reemplaza si el aviso cambió (reintentos, correcciones).
 * Si ya no hay duplicados, la quita.
 */
export function sincronizarObservacion(input, hallazgos) {
  if (!input) return
  const linea = lineaObservacion(hallazgos)
  const propio = String(input.value || '').split(' ‖ ').filter(p => !p.trim().startsWith('[DUP]')).join(' ‖ ').trim()
  input.value = linea ? (propio ? `${propio} ‖ ${linea}` : linea) : propio
}

/** Debounce simple y compartido, para no consultar en cada tecla. */
export function conRetardo(fn, ms = 450) {
  let t = null
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) }
}
