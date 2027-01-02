// ============================================================================
// shared/modulos-plan.js — Filtro de módulos por paquete del cliente (2026-12-29)
// ----------------------------------------------------------------------------
// Fuente: RPC mis_modulos() (SQL 240) → módulos del tenant ACTIVO:
//   siempre + básico (+ premium si paquete='premium') + sueltos contratados.
// Hace dos cosas, en TODAS las páginas (se importa desde main.js):
//   1) oculta del menú lateral los módulos no contratados;
//   2) si alguien abre una página de un módulo no contratado (enlace guardado, URL
//      escrita), lo devuelve al Dashboard con un aviso.
// A prueba de fallos: si la RPC no existe todavía (SQL 240 sin correr) o falla, NO oculta
// nada — nunca debe dejar a un cliente sin acceso por un error de configuración.
// OJO: esto es filtro de interfaz. El aislamiento de datos sigue siendo RLS por tenant.
// Expone window.zvTieneModulo(codigo) y el evento 'zv-modulos' para filtros dentro de pantallas.
// ============================================================================
import { supabase } from '../supabase-client.js?v=67'

// data-page del menú → código en modulos_catalogo. Lo que no figure aquí (perfil, soporte) siempre se ve.
const PAGINA_MODULO = {
  dashboard: 'dashboard', inventario: 'inventario', compras: 'compras', ventas: 'ventas',
  crm: 'crm', cobranzas: 'cobranzas', tesoreria: 'tesoreria', bancos: 'tesoreria',
  rrhh: 'rrhh', costeo: 'costeo', contabilidad: 'contabilidad', tareas: 'tareas'
}
// archivo .html → módulo (para el guardia de página)
const ARCHIVO_MODULO = {
  'inventario.html': 'inventario', 'compras.html': 'compras', 'ventas.html': 'ventas', 'crm.html': 'crm',
  'cobranzas.html': 'cobranzas', 'tesoreria.html': 'tesoreria', 'bancos.html': 'tesoreria', 'rrhh.html': 'rrhh',
  'costeo-importaciones.html': 'costeo', 'contabilidad.html': 'contabilidad', 'tareas.html': 'tareas'
}
const NOMBRE = {
  inventario: 'Inventario y Kardex', compras: 'Compras', ventas: 'Ventas', crm: 'CRM y catálogo web', cobranzas: 'Cobranzas y pagos',
  tesoreria: 'Bancos y Tesorería', rrhh: 'RRHH', costeo: 'Costeo de importaciones', contabilidad: 'Contabilidad', tareas: 'Tareas y proyectos'
}
const CLAVE = 'zv_modulos'

let _info = null   // { tenant_id, paquete, modulos:[...] } | null (= sin filtro)

const _leerCache = () => { try { return JSON.parse(sessionStorage.getItem(CLAVE) || 'null') } catch { return null } }
const _guardarCache = i => { try { i ? sessionStorage.setItem(CLAVE, JSON.stringify(i)) : sessionStorage.removeItem(CLAVE) } catch { /* sin storage */ } }

export function tieneModulo(codigo) {
  if (!_info || !codigo) return true          // sin información = sin filtro
  return _info.modulos.includes(codigo)
}
window.zvTieneModulo = tieneModulo

function _aplicarMenu() {
  if (!_info) return
  document.querySelectorAll('[data-page]').forEach(a => {
    const mod = PAGINA_MODULO[a.getAttribute('data-page')]
    if (!mod) return
    const caja = a.closest('li') || a
    if (tieneModulo(mod)) { if (caja.dataset.zvPlan === '1') { caja.style.display = ''; delete caja.dataset.zvPlan } }
    else { caja.style.display = 'none'; caja.dataset.zvPlan = '1' }
  })
}

function _guardia() {
  if (!_info) return
  const archivo = (location.pathname.split('/').pop() || '').toLowerCase()
  const mod = ARCHIVO_MODULO[archivo]
  if (!mod || tieneModulo(mod)) return
  try { sessionStorage.setItem('zv_sin_modulo', NOMBRE[mod] || mod) } catch { /* sin storage */ }
  location.replace('dashboard.html')
}

function _avisoPendiente() {
  let m = null
  try { m = sessionStorage.getItem('zv_sin_modulo'); sessionStorage.removeItem('zv_sin_modulo') } catch { /* sin storage */ }
  if (m) setTimeout(() => window.showToast?.(`«${m}» no está incluido en tu paquete. Escríbenos para activarlo.`, 'warning', 6000), 800)
}

function _aplicar() {
  _aplicarMenu(); _guardia()
  window.dispatchEvent(new CustomEvent('zv-modulos', { detail: _info }))
}

async function _cargar(intento = 0) {
  try {
    const { data, error } = await supabase.rpc('mis_modulos')
    if (error) throw error
    if (!data || !Array.isArray(data.modulos)) throw new Error('sin datos')
    _info = data; _guardarCache(data); _aplicar()
  } catch (e) {
    // La sesión puede no estar lista aún → reintenta unos segundos. Si no hay RPC/sin sesión: sin filtro.
    if (e?.code !== 'PGRST202' && intento < 6) setTimeout(() => _cargar(intento + 1), 500)
    else { _info = null; _guardarCache(null) }
  }
}

function _iniciar() {
  const c = _leerCache()
  if (c && Array.isArray(c.modulos)) { _info = c; _aplicar() }   // pinta sin parpadeo con lo último conocido
  _avisoPendiente()
  _cargar()
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _iniciar)
else _iniciar()
