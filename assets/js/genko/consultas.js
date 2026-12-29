// ============================================================================
// Genko · consultas de datos (costo, precio, stock) SIN IA
// ============================================================================
// Lee con la sesión del usuario (RLS): ningún dato del negocio viaja a la IA y
// no gasta tokens. Pregunta hasta identificar el producto y el tipo de costo.
import { supabase } from '../supabase-client.js?v=42'
import { getCurrentUser } from '../auth-supabase.js?v=42'
import { esc } from './formato.js?v=42'

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const SINONIMOS = [['rw', 'crudo'], ['black', 'negro'], ['white', 'blanco'], ['poliester', 'polyester'], ['algodon', 'cotton']]
const FIBRAS = /\b(spun|polyester|poliester|algodon|cotton|polycotton|nylon|spandex|hilado|hilo|tela)\b/
const PIDE = /(cuanto\s+(cuesta|esta|sale|vale|hay|queda|stock)|\bcostos?\b|\bprecio\b|\bstock\b)/
const VACIAS = new Set('cual cuales dame dime saber puedes podrias pasame ver hola genko favor hilo hilos hilado cuanto cuesta esta sale vale hay queda el la los las del de un una es su o y a en por para costo costos precio stock producto item actual me dime quiero saber original factura invoice contable comercial gestion lista kg kilo tiene tengo que como'.split(' '))
const TIPOS = [['original', 'De factura / invoice'], ['contable', 'Contable (NIC 2)'], ['comercial', 'Comercial'], ['lista', 'Precio de lista'], ['stock', 'Stock']]

const tipoEn = t => /factura|invoice|original|fob|compra/.test(t) ? 'original' : /contable|nic/.test(t) ? 'contable'
  : /comercial|gestion|gerencia/.test(t) ? 'comercial' : /precio|venta|lista/.test(t) ? 'lista' : /stock|hay|queda/.test(t) ? 'stock' : null
const palabrasProducto = t => norm(t).replace(/[^a-z0-9/#]+/g, ' ').split(' ').filter(w => w && !VACIAS.has(w))
const variantes = w => SINONIMOS.find(g => g.includes(w)) || [w]
const coincide = (item, ws) => { const n = ` ${norm(item.nombre)} ${norm(item.sku)} `.replace(/[^a-z0-9/#]+/g, ' '); return ws.every(w => variantes(w).some(v => w.length < 4 || /\d/.test(v) ? ` ${n} `.includes(` ${v} `) : n.includes(v))) }

const puede = () => { const u = getCurrentUser(); return !!(u && (u.es_desarrollador || u.es_superadmin || u.role === 'admin')) }
const url = (pagina, p) => `${pagina}.html?${new URLSearchParams(p)}`
const link = (href, txt) => `<a class="gk-enlace" href="${esc(href)}" target="_blank" rel="noopener"><em>${esc(txt)}</em> ↗</a>`
const num = (v, d = 2) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
let items = null, flujo = null

async function catalogo() {
  if (!items) {
    const { data, error } = await supabase.from('items').select('id, sku, nombre, unidad_medida').order('nombre').limit(3000)
    if (error) throw new Error(error.message)
    items = data || []
  }
  return items
}

const opciones = (html, chips) => ({ html, chips })

function pedirProducto(cands) {
  flujo.cands = cands
  return opciones(`<p>Encontré <b>${cands.length}</b> productos que coinciden. ¿A cuál te refieres?${cands.length > 8 ? ' Si no está, escribe el color o la marca.' : ''}</p>`,
    cands.slice(0, 8).map(i => ({ t: `(${i.sku}) ${i.nombre}`, ancho: true, fn: () => { flujo.item = i; return siguiente() } })))
}

async function siguiente() {
  const { item, tipo } = flujo
  if (!tipo) return opciones(`<p><b>${esc(item.nombre)}</b></p><p>¿Qué dato necesitas?</p>`, TIPOS.map(([k, t]) => ({ t, fn: () => { flujo.tipo = k; return siguiente() } })))
  const { data, error } = await supabase.from('lotes')
    .select('id, numero_lote, numero_factura, compra_id, carpeta_importacion_id, cantidad, moneda, tipo_cambio, costo_unit_original, costo_unitario, costo_real, costo_comercial, precio_lista, precio_lista_moneda, fecha_ingreso')
    .eq('item_id', item.id).order('fecha_ingreso', { ascending: false }).limit(60)
  if (error) throw new Error(error.message)
  const todos = data || []
  // El stock sale del kardex (vista stock_ubicaciones); lotes.cantidad puede estar desfasado
  if (todos.length) {
    const { data: su, error: e2 } = await supabase.from('stock_ubicaciones').select('lote_id, cantidad').in('lote_id', todos.map(l => l.id))
    if (e2) throw new Error(e2.message)
    for (const l of todos) l.cantidad = (su || []).filter(x => x.lote_id === l.id).reduce((a, x) => a + Number(x.cantidad || 0), 0)
  }
  const con = todos.filter(l => Number(l.cantidad) > 0)
  const um = item.unidad_medida || 'kg'
  const cab = `<p>Te refieres a este ítem: ${link(url('inventario', { gkTab: 'productos', gkQ: item.sku }), `(${item.sku}) ${item.nombre}`)}</p>`
  const base = item
  const otros = () => TIPOS.filter(([k]) => k !== tipo).map(([k, t]) => ({ t, fn: () => { flujo = { item: base, tipo: k }; return siguiente() } }))
  if (!todos.length) return opciones(cab + '<p>No tiene lotes registrados en la empresa activa.</p>', [])
  if (tipo === 'stock') {
    const total = con.reduce((s, l) => s + Number(l.cantidad), 0)
    return opciones(cab + `<p>Stock: <b>${num(total)} ${esc(um)}</b> en ${con.length} lote(s).</p>`, otros())
  }
  const campo = { original: 'costo_unit_original', contable: 'costo_real', comercial: 'costo_comercial', lista: 'precio_lista' }[tipo]
  const grupos = new Map()
  for (const l of (con.length ? con : todos)) {
    const k = `${l[campo] == null ? '-' : Number(l[campo]).toFixed(3)}|${l.numero_factura}|${l.carpeta_importacion_id}|${l.moneda}`
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k).push(l)
  }
  const filas = [...grupos.values()].slice(0, 3).map(g => {
    const l = g[0]
    let valor, nota = ''
    const usd = v => `<b>US$ ${num(v, 3)}</b> por ${esc(um)}`
    if (tipo === 'original') valor = l.costo_unit_original != null ? `<b>${l.moneda === 'USD' ? 'US$' : 'S/'} ${num(l.costo_unit_original, 3)}</b> por ${esc(um)}` : 'sin dato'
    else if (tipo === 'contable') { valor = l.costo_real != null ? usd(l.costo_real) : 'aún no aplicado'; if (l.costo_real == null) nota = `Costo vigente en almacén: S/ ${num(l.costo_unitario, 3)}` }
    else if (tipo === 'comercial') { valor = l.costo_comercial != null ? usd(l.costo_comercial) : 'aún no aplicado'; if (l.costo_comercial == null) nota = 'Se calcula en la hoja de costeo de la carpeta.' }
    else valor = l.precio_lista != null ? `<b>${l.precio_lista_moneda === 'PEN' ? 'S/' : 'US$'} ${num(l.precio_lista, 3)}</b> por ${esc(um)}` : 'sin precio de lista'
    // Importado: el documento es el invoice de la carpeta; local: la factura en Compras
    const carpeta = l.carpeta_importacion_id && url('costeo-importaciones', { carpeta: l.carpeta_importacion_id })
    const doc = !l.numero_factura ? '' : carpeta ? link(carpeta, `Invoice ${l.numero_factura}`) : link(url('compras', { gkTab: 'compras', gkQ: l.numero_factura }), `Factura ${l.numero_factura}`)
    const enlaces = [link(url('inventario', { gkTab: 'lotes', gkQ: l.numero_lote }), `Lote ${l.numero_lote}`), doc,
      carpeta ? link(carpeta, 'Hoja de costeo') : ''].join('')
    const mas = g.length > 1 ? ` <small>${g.length} lotes con este costo</small>` : ''
    return `<div class="gk-dato"><div>${valor}</div>${mas}${nota ? `<small>${nota}</small>` : ''}<div class="gk-enlaces">${enlaces}</div></div>`
  }).join('')
  const nombre = TIPOS.find(([k]) => k === tipo)[1].toLowerCase()
  return opciones(cab + `<p>${tipo === 'lista' ? 'Precio de lista' : 'Costo ' + nombre}, ${con.length ? 'lotes con stock' : 'últimos lotes (sin stock)'}:</p>${filas}`, otros())
}

// Devuelve null si la pregunta NO es de datos (entonces la atiende el manual / la IA)
export async function consultar(texto) {
  const t = norm(texto), tipo = tipoEn(t), ws = palabrasProducto(texto)
  const producto = /\b\d{1,3}\s*[/d]\s*\d*\b/.test(t) || FIBRAS.test(t) || /\b\d{4}-\d{6}\b/.test(t)
  if (/\b(como|por que|no me|no sale|error|registr\w*)\b/.test(t)) { flujo = null; return null }
  if (!(PIDE.test(t) && producto)) {
    if (!flujo || /\bque es\b/.test(t)) { flujo = null; return null }
    // Respuesta a una pregunta previa: elegir tipo o afinar el producto
    if (flujo.item && tipo) { flujo.tipo = tipo; return siguiente() }
    const afin = !flujo.item && ws.length ? flujo.cands.filter(i => coincide(i, ws)) : []
    if (!afin.length) { flujo = null; return null }
    if (afin.length > 1) return pedirProducto(afin)
    flujo.item = afin[0]; return siguiente()
  }
  if (!puede()) return opciones('<p>Los costos y precios solo los consulta <b>Gerencia o un administrador</b>.</p>', [])
  flujo = { tipo: /cuanto\s+(cuesta|sale|esta|vale)/.test(t) && !/precio|factura|invoice|original|contable|comercial|gestion/.test(t) ? null : tipo, item: null, cands: [] }
  const lista = await catalogo()
  const conocidas = ws.filter(w => lista.some(i => coincide(i, [w])))   // ignora muletillas
  let cands = conocidas.length ? lista.filter(i => coincide(i, conocidas)) : []
  if (!cands.length) cands = lista.filter(i => coincide(i, ws.filter(w => /\d/.test(w)).slice(0, 1).concat(ws.filter(w => FIBRAS.test(w)).slice(0, 1))))
  if (!cands.length) { flujo = null; return opciones('<p>No encontré ese producto en la empresa activa. Prueba con título, fibra y color (ejemplo: <b>30/1 spun RW</b>) o con el SKU.</p>', []) }
  if (cands.length === 1) { flujo.item = cands[0]; return siguiente() }
  return pedirProducto(cands)
}

export function olvidar() { flujo = null }

// Pantallas mencionadas en una respuesta → enlaces directos
const PANTALLAS = [['Cuentas bancarias', 'tesoreria', 'cuentas-banco'], ['Conciliación', 'tesoreria', 'conciliacion'], ['Cuentas por Cobrar', 'cobranzas'], ['Cobranza y pagos', 'cobranzas'],
  ['Cuentas por Pagar', 'cobranzas'], ['hoja de costeo', 'costeo-importaciones'], ['Costos y gastos', 'costeo-importaciones', 'costos'], ['Historial de Movimientos', 'inventario', 'kardex'],
  ['Resumen Stock', 'inventario', 'resumen'], ['Guía de Remisión', 'compras', 'guias'], ['Guías de Despacho', 'ventas'], ['Packing', 'ventas'], ['Tesorería', 'tesoreria'], ['Compras', 'compras', 'compras'], ['Soporte', 'soporte']]
export function enlacesDe(texto) {
  const t = norm(texto), vistos = new Set()
  return PANTALLAS.filter(([n, p, tab]) => t.includes(norm(n)) && !vistos.has(p + tab) && vistos.add(p + tab)).slice(0, 3)
    .map(([n, p, tab]) => link(tab ? url(p, { gkTab: tab }) : p + '.html', 'Abrir ' + n)).join('')
}

// Al abrir un enlace de Genko: activa la pestaña y deja puesto el filtro
export function aplicarEnlace() {
  const q = new URLSearchParams(location.search), tab = q.get('gkTab'), buscar = q.get('gkQ'), carpeta = q.get('carpeta')
  if (!tab && !buscar && !carpeta) return
  // Las páginas tardan en cargar: se reintenta hasta 40 s
  let n = 0
  const reloj = setInterval(() => {
    if (++n > 160) return clearInterval(reloj)
    if (carpeta) {
      const s = document.getElementById('costeoSelector')
      if (s?.querySelector(`option[value="${Number(carpeta)}"]`) && n > 8) { s.value = String(Number(carpeta)); s.dispatchEvent(new Event('change', { bubbles: true })); clearInterval(reloj) }
      return
    }
    const i = buscar && document.getElementById(`bo-input-${tab}`)
    if (i && i.offsetParent) { i.value = buscar; i.dispatchEvent(new Event('input', { bubbles: true })); return clearInterval(reloj) }
    if (tab && n % 8 === 6) document.querySelector(`[data-tab="${CSS.escape(tab)}"]`)?.click()
    if (!buscar && n >= 30) clearInterval(reloj)
  }, 250)
}
