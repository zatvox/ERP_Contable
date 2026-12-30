// ============================================================================
// shared/buscador-favoritos.js — Vistas guardadas del buscador, en Supabase
// ----------------------------------------------------------------------------
// Antes vivían en localStorage (`zv_buscador_fav_<id>`): se perdían al cambiar
// de navegador o limpiar caché, y nadie más del equipo las veía. Ahora están
// en `buscador_favoritos`, COMPARTIDAS por tenant (decisión de Luis, 25/12).
//
// Esta capa es deliberadamente tolerante a fallos: si Supabase no responde o
// RLS rechaza, el buscador NO debe romperse. Cae a localStorage y sigue.
// Un favorito perdido es una molestia; una tabla que no carga es un día parado.
// ============================================================================
import { supabase } from '../supabase-client.js?v=48'
import { getCurrentUser } from '../auth-supabase.js?v=48'

const TABLA = 'buscador_favoritos'
const LS  = id => `zv_buscador_fav_${id}`
const LSM = id => `zv_buscador_fav_migrado_${id}`

// Caché en memoria por buscador: el panel se repinta muy seguido y no puede
// esperar una consulta en cada repintado.
const _cache = new Map()      // buscador_id → [fav]
let   _hayTabla = null        // null = sin probar; false = no existe (SQL 220 sin correr)

const _norm = f => ({
  id: f.id,
  nombre: f.nombre,
  texto:   f.estado?.texto   || '',
  filtros: f.estado?.filtros || [],
  grupos:  f.estado?.grupos  || [],
  custF:   f.estado?.custF   || [],
  rango:   f.estado?.rango   || {},
  por_defecto: !!f.por_defecto,
  creado_nombre: f.creado_nombre || ''
})

const _estadoDe = f => ({
  texto: f.texto || '', filtros: f.filtros || [], grupos: f.grupos || [],
  custF: f.custF || [], rango: f.rango || {}
})

// ── localStorage: respaldo y origen de la migración ────────────────────────
function _favsLS(id) {
  try { return JSON.parse(localStorage.getItem(LS(id)) || '[]') } catch (_) { return [] }
}
function _guardarLS(id, lista) {
  try { localStorage.setItem(LS(id), JSON.stringify(lista)) } catch (_) {}
}

/** Lo que el panel pinta ahora mismo, sin esperar a la red. */
export function favoritosEnCache(id) {
  return _cache.get(id) || _favsLS(id)
}

/** ¿La tabla existe? false mientras no se haya corrido el SQL 220. */
export function favoritosEnBD() { return _hayTabla === true }

/**
 * Trae los favoritos del buscador y los deja en caché.
 * `onListo` se llama cuando terminan de llegar (para repintar el panel).
 */
export async function cargarFavoritos(id, onListo) {
  try {
    const { data, error } = await supabase.from(TABLA)
      .select('id, nombre, estado, por_defecto, creado_nombre')
      .eq('buscador_id', id)
      .order('por_defecto', { ascending: false })
      .order('nombre')

    if (error) {
      // 42P01 = la tabla no existe todavía: el SQL 220 no se ha corrido.
      _hayTabla = false
      _cache.set(id, _favsLS(id))
      if (!String(error.message || '').includes('does not exist')) {
        console.warn('[favoritos] no se pudieron leer de la BD, se usa localStorage:', error.message)
      }
      onListo?.(favoritosEnCache(id))
      return favoritosEnCache(id)
    }

    _hayTabla = true
    _cache.set(id, (data || []).map(_norm))
    await _migrarDesdeLS(id)
    onListo?.(favoritosEnCache(id))
    return favoritosEnCache(id)
  } catch (e) {
    _hayTabla = false
    _cache.set(id, _favsLS(id))
    console.warn('[favoritos] error de red, se usa localStorage:', e.message)
    onListo?.(favoritosEnCache(id))
    return favoritosEnCache(id)
  }
}

/**
 * Sube una sola vez los favoritos que el usuario ya tenía en este navegador.
 * No borra el localStorage: si algo sale mal, el respaldo sigue ahí.
 */
async function _migrarDesdeLS(id) {
  if (localStorage.getItem(LSM(id)) === '1') return
  const viejos = _favsLS(id)
  if (!viejos.length) { try { localStorage.setItem(LSM(id), '1') } catch (_) {} ; return }

  const yaHay = new Set((_cache.get(id) || []).map(f => f.nombre.toLowerCase()))
  const nuevos = viejos.filter(f => f.nombre && !yaHay.has(String(f.nombre).toLowerCase()))
  for (const f of nuevos) {
    await guardarFavorito(id, f.nombre, _estadoDe(f)).catch(() => {})
  }
  try { localStorage.setItem(LSM(id), '1') } catch (_) {}
  if (nuevos.length) console.info(`[favoritos] ${nuevos.length} vista(s) de este navegador subidas a la BD`)
}

/** Crea una vista. Devuelve la fila creada o lanza con un motivo legible. */
export async function guardarFavorito(id, nombre, estado) {
  if (!_hayTabla) {
    const lista = _favsLS(id)
    lista.push({ nombre, ..._estadoDe(estado) })
    _guardarLS(id, lista); _cache.set(id, lista)
    return lista[lista.length - 1]
  }
  const u = getCurrentUser()
  const { data, error } = await supabase.from(TABLA).insert({
    buscador_id: id, nombre: String(nombre).trim(), estado: _estadoDe(estado),
    creado_por: u?.db_id || null, creado_nombre: u?.nombre || u?.email || null
  }).select('id, nombre, estado, por_defecto, creado_nombre').single()

  if (error) {
    if (String(error.message || '').includes('ux_buscador_fav_nombre')) {
      throw new Error(`Ya existe una vista llamada "${nombre}" en esta tabla.`)
    }
    throw new Error(error.message)
  }
  const lista = [...(_cache.get(id) || []), _norm(data)].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  _cache.set(id, lista)
  return _norm(data)
}

/** Pisa el estado de una vista existente (la opción de "esto se parece a…"). */
export async function actualizarFavorito(id, favId, estado) {
  if (!_hayTabla) return
  const { error } = await supabase.from(TABLA).update({ estado: _estadoDe(estado) }).eq('id', favId)
  if (error) throw new Error(error.message)
  const lista = (_cache.get(id) || []).map(f => f.id === favId ? { ...f, ..._estadoDe(estado) } : f)
  _cache.set(id, lista)
}

export async function borrarFavorito(id, favId, indiceLS) {
  if (!_hayTabla) {
    const lista = _favsLS(id); lista.splice(indiceLS, 1)
    _guardarLS(id, lista); _cache.set(id, lista)
    return
  }
  const { error } = await supabase.from(TABLA).delete().eq('id', favId)
  if (error) throw new Error(error.message)
  _cache.set(id, (_cache.get(id) || []).filter(f => f.id !== favId))
}

/**
 * Marca/desmarca la vista por defecto. Va por RPC porque apagar la anterior y
 * encender la nueva tienen que pasar en la misma transacción: en dos llamadas
 * sueltas el índice único parcial revienta a mitad de camino.
 */
export async function marcarPorDefecto(id, favId) {
  if (!_hayTabla) return
  const { error } = await supabase.rpc('fn_buscador_fav_default', { p_id: favId })
  if (error) throw new Error(error.message)
  const lista = (_cache.get(id) || []).map(f => ({
    ...f, por_defecto: f.id === favId ? !f.por_defecto : false
  }))
  _cache.set(id, lista)
}

export function favoritoPorDefecto(id) {
  return (_cache.get(id) || []).find(f => f.por_defecto) || null
}

// ── "Esto se parece a una vista que ya existe" ─────────────────────────────
// Con favoritos compartidos, sin esto la lista se llena de "Vencidas",
// "Vencidas 2", "vencidas agama". Jaccard sobre el conjunto de condiciones:
// cuántas comparten entre las que tienen en total.
function _conjunto(f) {
  const s = new Set()
  for (const k of (f.filtros || [])) s.add('f:' + k)
  for (const k of (f.grupos  || [])) s.add('g:' + k)
  for (const c of (f.custF   || [])) s.add('c:' + (c.key || '') + '=' + (c.valor || ''))
  const r = f.rango || {}
  if (r.desde || r.hasta) s.add(`r:${r.desde || ''}..${r.hasta || ''}`)
  const t = String(f.texto || '').trim().toLowerCase()
  if (t) s.add('t:' + t)
  return s
}

/**
 * La vista guardada más parecida al estado actual, o null.
 * Devuelve { fav, pct }. Umbral 0.6: por debajo son vistas distintas.
 */
export function favoritoParecido(id, estado, umbral = 0.6) {
  const a = _conjunto(estado)
  if (!a.size) return null
  let mejor = null
  for (const f of (_cache.get(id) || [])) {
    const b = _conjunto(f)
    if (!b.size) continue
    let comunes = 0
    for (const x of a) if (b.has(x)) comunes++
    const pct = comunes / (a.size + b.size - comunes)   // Jaccard
    if (pct >= umbral && (!mejor || pct > mejor.pct)) mejor = { fav: f, pct }
  }
  return mejor
}
