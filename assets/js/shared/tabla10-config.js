// ============================================================================
// shared/tabla10-config.js — editor del Catálogo 10 (Configuración → Compras)
// (SQL 208, 2026-12-07)
// ----------------------------------------------------------------------------
// Guarda contra `tipos_comprobante` con su propio botón, igual que el editor
// de Cuentas de gasto: no entra en el "Guardar" general del módulo porque no
// vive en la config de localStorage sino en la base.
// ============================================================================
import { supabase } from '../supabase-client.js?v=25'
import { showToast } from '../helpers.js?v=25'
import { cargarTiposComprobante, invalidarTiposComprobante } from './tipos-comprobante.js?v=25'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))

const COLS = [
  ['aplica_compra',      'Compra',     'Aparece en los registros de compra'],
  ['aplica_venta',       'Venta',      'Aparece en los registros de venta'],
  ['credito_fiscal',     'Cré. fiscal','Sustenta crédito fiscal de IGV'],
  ['requiere_referencia','Ref.',       'Necesita apuntar al comprobante que corrige'],
  ['registro_directo',   'Modal',      'Se puede elegir en el modal de nuevo registro'],
  ['solo_servicio',      'Servicio',   'Solo para compras de servicio/gasto'],
  ['activo',             'Activo',     'Desactivar lo saca de todas las listas, sin borrarlo']
]

let _filas = []

function _fila(t) {
  const chk = (k) => `<td style="text-align:center;"><input type="checkbox" class="t10-${k}" ${t[k] ? 'checked' : ''}></td>`
  return `<tr data-id="${t.id ?? ''}" data-codigo="${esc(t.codigo)}">
    <td><input type="text" class="t10-cod" value="${esc(t.codigo)}" maxlength="2" style="width:50px; font-family:ui-monospace,monospace; text-align:center;"></td>
    <td><input type="text" class="t10-nom" value="${esc(t.nombre)}" style="width:100%; min-width:200px;"></td>
    ${COLS.map(([k]) => chk(k)).join('')}
    <td><input type="text" class="t10-nota" value="${esc(t.nota || '')}" placeholder="Opcional: qué conviene saber de este tipo" style="width:100%; min-width:220px;"></td>
  </tr>`
}

export async function montarTabla10Config(hostId) {
  const host = document.getElementById(hostId)
  if (!host) return
  host.innerHTML = '<p style="color:var(--text-secondary);">Cargando catálogo…</p>'
  try {
    _filas = (await cargarTiposComprobante(true)).map(t => ({ ...t }))
    host.innerHTML = `
      <div style="overflow-x:auto;">
        <table id="${hostId}-t" style="width:100%;">
          <thead><tr>
            <th>Cód.</th><th>Nombre</th>
            ${COLS.map(([, lab, tit]) => `<th title="${esc(tit)}" style="text-align:center; white-space:nowrap;">${lab}</th>`).join('')}
            <th>Nota</th>
          </tr></thead>
          <tbody>${_filas.map(_fila).join('')}</tbody>
        </table>
      </div>
      <div style="display:flex; gap:8px; margin-top:10px; align-items:center; flex-wrap:wrap;">
        <button type="button" class="btn btn-secondary btn-small" id="${hostId}-add">+ Agregar tipo</button>
        <button type="button" class="btn btn-primary btn-small" id="${hostId}-save">💾 Guardar catálogo</button>
        <small style="color:var(--text-secondary);">Los documentos ya registrados no cambian de tipo.</small>
      </div>`
    host.querySelector(`#${hostId}-add`).addEventListener('click', () => {
      host.querySelector('tbody').insertAdjacentHTML('beforeend',
        _fila({ codigo: '', nombre: '', aplica_compra: true, registro_directo: true, activo: true }))
    })
    host.querySelector(`#${hostId}-save`).addEventListener('click', () => _guardar(host, hostId))
  } catch (e) {
    console.error('tabla 10 config:', e)
    host.innerHTML = `<p style="color:var(--color-danger);">No se pudo cargar el catálogo: ${esc(e.message)}</p>`
  }
}

function _leer(host) {
  return [...host.querySelectorAll('tbody tr')].map(tr => {
    const o = {
      id: tr.dataset.id ? parseInt(tr.dataset.id) : null,
      codigo: tr.querySelector('.t10-cod').value.trim().padStart(2, '0'),
      nombre: tr.querySelector('.t10-nom').value.trim(),
      nota: tr.querySelector('.t10-nota').value.trim() || null
    }
    COLS.forEach(([k]) => { o[k] = tr.querySelector(`.t10-${k}`).checked })
    return o
  })
}

async function _guardar(host, hostId) {
  const lista = _leer(host)
  // Validaciones antes de tocar la base: un catálogo roto deja sin poder
  // registrar comprobantes a todo el mundo.
  if (lista.some(t => !/^\d{2}$/.test(t.codigo))) { showToast('Cada tipo necesita un código de 2 dígitos.', 'warning'); return }
  if (lista.some(t => !t.nombre))                 { showToast('Cada tipo necesita un nombre.', 'warning'); return }
  const cods = lista.map(t => t.codigo)
  if (new Set(cods).size !== cods.length)         { showToast('Hay dos tipos con el mismo código.', 'warning'); return }
  if (!lista.some(t => t.activo && t.aplica_compra && t.registro_directo)) {
    showToast('Debe quedar al menos un tipo activo que se pueda elegir en el modal de compra.', 'warning'); return
  }
  const btn = host.querySelector(`#${hostId}-save`); btn.disabled = true
  try {
    const nuevos  = lista.filter(t => !t.id)
    const previos = lista.filter(t => t.id)
    if (previos.length) {
      for (const t of previos) {
        const { id, ...campos } = t
        const { error } = await supabase.from('tipos_comprobante')
          .update({ ...campos, updated_at: new Date().toISOString() }).eq('id', id)
        if (error) throw new Error(error.message)
      }
    }
    if (nuevos.length) {
      const { error } = await supabase.from('tipos_comprobante')
        .insert(nuevos.map(({ id, ...c }) => c))
      if (error) throw new Error(error.message)
    }
    invalidarTiposComprobante()
    window.dispatchEvent(new CustomEvent('zv-tipos-comprobante-cambiado'))
    showToast('Catálogo de comprobantes guardado', 'success')
    await montarTabla10Config(hostId)
  } catch (e) {
    console.error('guardar tabla 10:', e)
    showToast('No se pudo guardar: ' + e.message, 'danger', 7000)
  } finally { btn.disabled = false }
}
