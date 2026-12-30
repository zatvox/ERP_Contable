// ============================================================================
// shared/producto-rapido.js — Alta rápida de producto SIN salir del modal (2026-12-28)
// ----------------------------------------------------------------------------
// Pensado para negocios con pocas operaciones (taller, salón…): lo mínimo es
// el NOMBRE. Todo lo demás tiene un valor por defecto razonable y los campos
// avanzados (SKU, descripción, activo) quedan plegados tras «Más opciones».
//
//   · Categoría y Marca son buscadores con «＋ Crear "texto" y usar»
//     (categorias / marcas son catálogo compartido: nombre UNIQUE).
//   · SKU automático en la BD (SQL 239): categoría(3)+marca(2)-correlativo(4), ej. 00101-0001.
//   · Si ya existe un producto con ese nombre NO se duplica: se usa el existente.
//   · items.categoria_id es NOT NULL → si no eligen, va 'General' (o 'Servicios').
//
// Uso:
//   import { abrirProductoRapido, crearItemRapido } from '../shared/producto-rapido.js?v=48'
//   abrirProductoRapido({ nombre, unidad, onCreado: item => … })   // modal completo
//   const it = await crearItemRapido({ nombre, unidad_medida })     // 1 clic, sin modal
// ============================================================================
import { getItems, addItem, getCategorias, addCategoria, getMarcas, addMarca } from '../supabase-data.js?v=48'
import { convertirEnBuscador, refrescarBuscador } from '../buscador-select.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { supabase } from '../supabase-client.js?v=48'

const _esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export const normTxt = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()

// ── Categoría / Marca por nombre (buscar sin importar mayúsculas; si no existe, crear) ─────────────
export async function categoriaPorNombre(nombre) {
  const n = String(nombre || '').trim()
  if (!n) return null
  const cats = await getCategorias()
  const ya = (cats || []).find(c => normTxt(c.nombre) === normTxt(n))
  if (ya) return { value: ya.id, label: ya.nombre }
  const nueva = await addCategoria({ nombre: n })
  if (!nueva?.id) throw new Error('No se pudo crear la categoría (¿ya existe con otro nombre?)')
  return { value: nueva.id, label: nueva.nombre || n }
}

export async function marcaPorNombre(nombre) {
  const n = String(nombre || '').trim()
  if (!n) return null
  const marcas = await getMarcas(true)
  const ya = (marcas || []).find(m => normTxt(m.nombre) === normTxt(n))
  if (ya) return { value: ya.id, label: ya.nombre }
  const nueva = await addMarca({ nombre: n })
  if (!nueva?.id) throw new Error('No se pudo crear la marca (¿ya existe con otro nombre?)')
  return { value: nueva.id, label: nueva.nombre || n }
}

// ── SKU sugerido: MAYÚSCULAS sin tildes, guiones, único frente a los items cargados ──────────────────
export function skuSugerido(nombre, items = []) {
  const base = normTxt(nombre).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'ITEM'
  const usados = new Set((items || []).map(i => String(i.sku || '').toUpperCase()))
  if (!usados.has(base)) return base
  for (let n = 2; n < 1000; n++) { const c = `${base}-${n}`; if (!usados.has(c)) return c }
  return `${base}-${Date.now().toString(36).toUpperCase()}`
}

/** Texto del <option> de un item, igual que lo pintan los selects de Compras: «(SKU) Nombre». */
export const etiquetaItem = it => `${it.sku ? '(' + it.sku + ') ' : ''}${it.nombre || ''}`

/**
 * Crea el item sin pasar por ningún modal. Si ya existe uno con ese nombre devuelve ese
 * (marcado `_existente: true`) en vez de duplicar. Lanza Error si la BD rechaza el insert
 * (insert() devuelve null en silencio: aquí se convierte en excepción).
 */
export async function crearItemRapido({ nombre, tipo_item = 'mercaderia', unidad_medida = 'UNIDAD', categoria_id = null, marca_id = null, sku = '', descripcion = null, activo = true } = {}) {
  const n = String(nombre || '').trim()
  if (!n) throw new Error('Escribe el nombre')
  const items = (await getItems(true)) || []
  const igual = items.find(i => normTxt(i.nombre) === normTxt(n) && i.activo !== false)
  if (igual) return { ...igual, _existente: true }

  let catId = categoria_id
  if (!catId) {
    const r = await categoriaPorNombre(tipo_item === 'servicio' ? 'Servicios' : 'General')
    catId = r?.value || null
  }
  if (!catId) throw new Error('No se pudo determinar la categoría')

  let skuFinal = String(sku || '').trim().toUpperCase()
  if (skuFinal && items.some(i => String(i.sku || '').toUpperCase() === skuFinal)) throw new Error(`El SKU ${skuFinal} ya existe`)
  // Sin SKU escrito → null: el trigger de la BD (SQL 239) lo arma como CCCMM-NNNN. Un SKU manual se respeta.

  const it = await addItem({
    nombre: n, sku: skuFinal || null, descripcion: descripcion || null, tipo_item,
    categoria_id: catId, marca_id: marca_id || null, unidad_medida, activo
  })
  if (!it?.id) throw new Error('No se pudo crear el producto (revisa que el SKU no exista)')
  return it
}

// ── Modal ────────────────────────────────────────────────────────────────────────────────────────
const MODAL_ID = 'modal-producto-rapido'
let _cb = null

function _asegurarModal() {
  if (document.getElementById(MODAL_ID)) return
  const div = document.createElement('div')
  div.id = MODAL_ID; div.className = 'modal'
  div.innerHTML = `
    <div class="modal-content" style="width:min(96vw, 560px); max-width:min(96vw, 560px); max-height:calc(100vh - 48px); overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title">Nuevo producto</h3>
        <button class="modal-close" type="button" onclick="closeModal('${MODAL_ID}')">✕</button>
      </div>
      <form id="pqForm" onsubmit="return false" style="padding:20px;">
        <div class="form-group">
          <label>Nombre *</label>
          <input type="text" id="pqNombre" placeholder="Ej: Aceite 15W40 · Shampoo keratina" autocomplete="off">
        </div>
        <div class="grid grid-2">
          <div class="form-group">
            <label>Unidad *</label>
            <select id="pqUnidad"><option value="UNIDAD">Unidad</option><option value="KG">KG</option><option value="M">M</option></select>
          </div>
          <div class="form-group">
            <label>Categoría <small style="color:var(--text-secondary);">(opcional)</small></label>
            <select id="pqCategoria"><option value="">General</option></select>
          </div>
        </div>
        <div class="form-group">
          <label>Marca <small style="color:var(--text-secondary);">(opcional)</small></label>
          <select id="pqMarca"><option value="">— Sin marca —</option></select>
        </div>
        <label style="display:flex;align-items:center;gap:8px;margin:6px 0 10px;cursor:pointer;font-size:.88rem;">
          <input type="checkbox" id="pqMas" style="width:auto;"> Más opciones (SKU, descripción, activo)
        </label>
        <div id="pqMasBox" style="display:none;">
          <div class="form-group">
            <label>SKU <small style="color:var(--text-secondary);">automático (categoría+marca-correlativo); déjalo vacío o escribe uno propio</small></label>
            <input type="text" id="pqSku" autocomplete="off">
          </div>
          <div class="form-group">
            <label>Descripción</label>
            <textarea id="pqDesc" placeholder="Detalles del producto" style="min-height:64px;"></textarea>
          </div>
          <div class="form-group">
            <label>Activo</label>
            <select id="pqActivo"><option value="true" selected>Sí</option><option value="false">No</option></select>
          </div>
        </div>
      </form>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="closeModal('${MODAL_ID}')">Cancelar</button>
        <button type="button" class="btn btn-primary" id="pqGuardar">Guardar y usar</button>
      </div>
    </div>`
  document.body.appendChild(div)

  const $ = id => document.getElementById(id)
  $('pqMas').addEventListener('change', () => { $('pqMasBox').style.display = $('pqMas').checked ? '' : 'none' })
  // El SKU lo arma la BD. Aquí solo se muestra una vista previa en el placeholder (no consume el número).
  $('pqSku').addEventListener('input', () => { $('pqSku').dataset.manual = $('pqSku').value ? '1' : '' })
  const previa = async () => {
    const cat = parseInt($('pqCategoria').value || 0) || null
    const mar = parseInt($('pqMarca').value || 0) || null
    if (!cat) { $('pqSku').placeholder = 'Automático'; return }
    try {
      const { data, error } = await supabase.rpc('fn_preview_sku', { p_categoria_id: cat, p_marca_id: mar })
      $('pqSku').placeholder = (!error && data) ? `Automático: ${data}` : 'Automático'
    } catch { $('pqSku').placeholder = 'Automático' }
  }
  $('pqCategoria').addEventListener('change', previa)
  $('pqMarca').addEventListener('change', previa)
  $('pqNombre').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('pqGuardar').click() } })

  convertirEnBuscador('pqCategoria', {
    placeholder: 'General · escribe para buscar o crear…', sinResultados: 'Sin categorías',
    crearDesdeTexto: { label: t => `Crear categoría "${t}" y usar`, onCrear: categoriaPorNombre }
  })
  convertirEnBuscador('pqMarca', {
    placeholder: 'Sin marca · escribe para buscar o crear…', sinResultados: 'Sin marcas',
    crearDesdeTexto: { label: t => `Crear marca "${t}" y usar`, onCrear: marcaPorNombre }
  })

  $('pqGuardar').addEventListener('click', async () => {
    const btn = $('pqGuardar')
    if (btn.disabled) return
    btn.disabled = true
    try {
      const nombre = $('pqNombre').value.trim()
      if (!nombre) { showToast('Escribe el nombre del producto', 'warning'); $('pqNombre').focus(); return }
      const it = await crearItemRapido({
        nombre, tipo_item: 'mercaderia', unidad_medida: $('pqUnidad').value || 'UNIDAD',
        categoria_id: parseInt($('pqCategoria').value || 0) || null,
        marca_id: parseInt($('pqMarca').value || 0) || null,
        sku: $('pqSku').dataset.manual ? $('pqSku').value : '',
        descripcion: $('pqDesc').value.trim() || null,
        activo: $('pqActivo').value === 'true'
      })
      showToast(it._existente ? `Ya existía «${it.nombre}»: se usó ese` : 'Producto creado', it._existente ? 'info' : 'success')
      window.closeModal(MODAL_ID)
      const cb = _cb; _cb = null
      if (cb) await cb(it)
    } catch (e) {
      console.error('producto-rapido:', e)
      showToast('Error: ' + (e.message || e), 'danger')
    } finally { btn.disabled = false }
  })
}

async function _poblar() {
  const [cats, marcas, items] = await Promise.all([getCategorias(), getMarcas(true), getItems()])
  const opt = (arr, vacio) => `<option value="">${vacio}</option>` + (arr || []).filter(x => x.activo !== false)
    .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)))
    .map(x => `<option value="${x.id}">${_esc(x.nombre)}</option>`).join('')
  document.getElementById('pqCategoria').innerHTML = opt(cats, 'General')
  document.getElementById('pqMarca').innerHTML = opt(marcas, '— Sin marca —')
  refrescarBuscador('pqCategoria'); refrescarBuscador('pqMarca')
  return items
}

/** Abre el modal. `onCreado(item)` se llama al guardar (también si ya existía uno igual). */
export async function abrirProductoRapido({ nombre = '', unidad = 'UNIDAD', onCreado = null } = {}) {
  _asegurarModal()
  _cb = onCreado
  const $ = id => document.getElementById(id)
  const items = await _poblar()
  $('pqForm').reset()
  $('pqCategoria').value = ''; $('pqMarca').value = ''
  refrescarBuscador('pqCategoria'); refrescarBuscador('pqMarca')   // el input visible no se entera de form.reset()
  $('pqSku').dataset.manual = ''
  $('pqMasBox').style.display = 'none'
  $('pqUnidad').value = ['UNIDAD', 'KG', 'M'].includes(String(unidad).toUpperCase()) ? String(unidad).toUpperCase() : 'UNIDAD'
  $('pqNombre').value = nombre
  $('pqSku').value = ''; $('pqSku').placeholder = 'Automático'
  window.openModal(MODAL_ID)
  setTimeout(() => $('pqNombre').focus(), 50)
}
