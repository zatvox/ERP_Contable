// ============================================================================
// contabilidad/cuentas-config.js — C0 (2026-12-03)
// "¿A qué cuenta manda cada módulo?" — una sola fuente de verdad, por empresa.
// ----------------------------------------------------------------------------
// Antes: las cuentas estaban escritas a mano dentro del código (y algunas en
// localStorage, que es del navegador, no de la empresa). Ahora viven en la
// tabla `config_cuentas` (SQL 195): el usuario las ve y las edita desde
// Contabilidad → Configuración, y cada empresa tiene las suyas.
//
// Analogía: es el tablero de enchufes. El módulo dice "necesito el enchufe
// ventas/igv_ventas" y aquí se decide a qué cuenta está conectado hoy.
//
// REGLA: ningún módulo vuelve a escribir un código de cuenta "a pelo".
//        Siempre cuentaDe('modulo','clave').
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js?v=23'

const _cache = new Map()   // empresaId → { modulo: { clave: fila } }
let _series  = new Map()   // empresaId → { serie: cuenta_contable }

export function invalidarCacheCuentas() { _cache.clear(); _series.clear() }

function _emp(empresaId) { return empresaId ?? empresaTrabajoCtx() ?? null }

/** Todas las cuentas configuradas de una empresa, agrupadas por módulo. */
export async function cargarConfigCuentas(empresaId = null, forzar = false) {
  const emp = _emp(empresaId)
  if (!emp) return {}
  if (!forzar && _cache.has(emp)) return _cache.get(emp)

  const { data, error } = await supabase
    .from('config_cuentas').select('*')
    .eq('empresa_id', emp).eq('activo', true)
  if (error) { console.error('cargarConfigCuentas:', error); return {} }

  const porModulo = {}
  for (const f of data || []) {
    (porModulo[f.modulo] ||= {})[f.clave] = f
  }
  _cache.set(emp, porModulo)
  return porModulo
}

/**
 * Código de cuenta configurado, o null si falta. Nunca inventa una cuenta.
 * BIMONEDA (SQL 198): si el documento es en dólares y el concepto tiene su
 * cuenta en ME configurada, se devuelve ESA. Si no la tiene, se devuelve la de
 * soles y el validador avisa — nunca se adivina.
 */
export async function cuentaDe(modulo, clave, empresaId = null, moneda = 'PEN') {
  const cfg = await cargarConfigCuentas(empresaId)
  return _elegir(cfg?.[modulo]?.[clave], moneda)
}

function _elegir(fila, moneda) {
  if (!fila) return null
  const esME = String(moneda || 'PEN').toUpperCase() !== 'PEN'
  const usd = (fila.cuenta_codigo_usd || '').trim()
  const pen = (fila.cuenta_codigo || '').trim()
  if (esME && usd) return usd
  return pen || null
}

/** Varias claves de un módulo de una sola vez: { clave: codigo|null }. */
export async function cuentasDe(modulo, claves, empresaId = null, moneda = 'PEN') {
  const cfg = await cargarConfigCuentas(empresaId)
  const out = {}
  for (const k of claves) out[k] = _elegir(cfg?.[modulo]?.[k], moneda)
  return out
}

/** ¿Este concepto tiene cuenta propia en dólares? (lo usa el validador) */
export async function tieneCuentaUSD(modulo, clave, empresaId = null) {
  const cfg = await cargarConfigCuentas(empresaId)
  return !!(cfg?.[modulo]?.[clave]?.cuenta_codigo_usd || '').trim()
}

// ── Cuenta por SERIE de venta ───────────────────────────────────────────────
// FFFI → 1212..01, NV01 → 1212..02. Así el contador agrupa el reporte por
// serie con un filtro simple de cuenta, sin cruzar tablas.
export async function cuentaDeSerieVenta(serie, empresaId = null, moneda = 'PEN') {
  const emp = _emp(empresaId)
  if (!emp) return await cuentaDe('ventas', 'cxc_cliente', empresaId, moneda)

  if (!_series.has(emp)) {
    const { data, error } = await supabase
      .from('series_documentos').select('serie, cuenta_contable').eq('empresa_id', emp)
    const mapa = {}
    if (!error) for (const s of data || []) if (s.cuenta_contable) mapa[String(s.serie).trim().toUpperCase()] = String(s.cuenta_contable).trim()
    _series.set(emp, mapa)
  }
  const propia = _series.get(emp)?.[String(serie || '').trim().toUpperCase()]
  // La cuenta de la serie manda sobre la general, pero NO sobre la moneda: si
  // el documento es en dólares y la serie apunta a una cuenta en soles, se usa
  // la general en ME y el validador lo deja anotado.
  if (propia && String(moneda || 'PEN').toUpperCase() === 'PEN') return propia
  return (await cuentaDe('ventas', 'cxc_cliente', empresaId, moneda)) || propia || null
}

/** Guarda la cuenta de una serie (pantalla de Configuración). */
export async function guardarCuentaSerie(serieId, cuentaCodigo) {
  const { error } = await supabase.from('series_documentos')
    .update({ cuenta_contable: (cuentaCodigo || '').trim() || null }).eq('id', serieId)
  if (error) throw new Error(error.message)
  _series.clear()
}

/** Guarda una cuenta por defecto de un módulo. */
export async function guardarCuentaConfig(configId, cuentaCodigo) {
  const { error } = await supabase.from('config_cuentas')
    .update({ cuenta_codigo: (cuentaCodigo || '').trim() || null, updated_at: new Date().toISOString() })
    .eq('id', configId)
  if (error) throw new Error(error.message)
  _cache.clear()
}

/**
 * Semáforo de la configuración: qué cuentas están sin configurar, no existen
 * en el plan de la empresa o están inactivas. Es lo que impide que el motor
 * genere un asiento contra una cuenta fantasma.
 */
export async function estadoConfigCuentas(empresaId = null) {
  const emp = _emp(empresaId)
  if (!emp) return []
  const { data, error } = await supabase
    .from('v_config_cuentas_estado').select('*').eq('empresa_id', emp)
  if (error) { console.error('estadoConfigCuentas:', error); return [] }
  return data || []
}

/** true si la empresa puede generar asientos (no falta ninguna obligatoria). */
export async function configContableLista(empresaId = null) {
  const filas = await estadoConfigCuentas(empresaId)
  const faltan = filas.filter(f => f.obligatoria && f.estado !== 'ok')
  return { lista: faltan.length === 0, faltan }
}
