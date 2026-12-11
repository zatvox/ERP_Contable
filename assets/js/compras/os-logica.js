// ============================================================================
// compras/os-logica.js — ÓRDENES DE SERVICIO (transformación: estampado, futuro tejeduría) · 2026-11-26
// ----------------------------------------------------------------------------
// Capa de DATOS y REGLAS (sin DOM). La pantalla vive en ordenes-servicio.js.
// SQL: assets/sql/180_ordenes_servicio_transformacion.sql
//
// FLUJO
//   COT sin stock → OS (abierta) → GUÍA DE TRASLADO al taller (enviada): kardex 'salida' de tu zona hacia
//   Partners/ESTAMPADO (+ rollos 'en_servicio') → el taller factura el SERVICIO (compra tipo servicio con
//   detracción, compras.os_id) y entrega su guía → INGRESO (recibida_parcial): un lote por diseño en el ítem
//   estampado, kardex 'entrada' desde Partners/ESTAMPADO → CERRAR (recibida): la merma queda en el costo.
//
// COSTO por metro de cada lote = TELA + SERVICIO
//   · TELA  = valor de la tela enviada ÷ metros enviados (OS abierta) | ÷ metros RECIBIDOS (OS cerrada → la merma se
//             reparte en el costo).
//   · SERVICIO = (subtotal sin IGV de la factura en soles) ÷ metros facturados de la factura que cubre esa línea.
//   · Sin factura o sin cerrar → costo 'provisional' (se corrige solo al vincular la factura / cerrar: recostearOS).
//
// CANDADOS (cada etapa bloquea la anterior; "punto de no retorno" = el lote ya tuvo ventas/despachos/traslados):
//   · editar OS: con envío no se cambia ítem origen ni proveedor; con ingreso no se cambia ítem destino.
//   · anular envío: solo si la OS no tiene ingresos vigentes.
//   · anular ingreso: solo si la OS está abierta (no cerrada) y el lote destino NO tiene más movimientos que su entrada.
//   · eliminar OS: solo sin guías ni facturas; anular OS: solo sin guías vigentes.
//   · factura vinculada a líneas de ingreso: no se puede eliminar (FK RESTRICT + aviso en compras-lista).
// ============================================================================
import { supabase, insert, update, query, empresaTrabajoCtx, ultimoErrorInsert, ultimoErrorUpdate } from '../supabase-client.js?v=25'
import { getCurrentUser } from '../auth-supabase.js?v=25'
import { getLoteById, addLote, addLoteBulto, updateLoteBulto, recalcularLoteDesdeBultos, getUbicaciones, getAlmacenes, eliminarAdjuntosDe } from '../supabase-data.js?v=25'
import { nombreEmpresa } from '../empresa.js?v=25'
import { estaAnulado } from '../anulacion.js?v=25'
import { crearAviso, resolverAviso, urlConBusqueda } from '../shared/campanita.js?v=25'

export const ESTADOS_OS = {
  abierta:          ['Abierta', 'badge-secondary'],
  enviada:          ['En el taller', 'badge-warning'],
  recibida_parcial: ['Recibida parcial', 'badge-info'],
  recibida:         ['Cerrada', 'badge-success'],
  anulada:          ['Anulada', 'badge-danger']
}
export const MOTIVO_GUIA_TRANSFORMACION = '17'   // SUNAT Catálogo 20: traslado de bienes para transformación (validar con contador)
/** SUNAT Catálogo N° 20 — motivos de traslado (GRE remitente). */
export const MOTIVOS_GRE = [
  { c: '01', t: 'Venta' }, { c: '02', t: 'Compra' }, { c: '03', t: 'Venta con entrega a terceros' },
  { c: '04', t: 'Traslado entre establecimientos de la misma empresa' }, { c: '05', t: 'Consignación' }, { c: '06', t: 'Devolución' },
  { c: '07', t: 'Recojo de bienes transformados' }, { c: '08', t: 'Importación' }, { c: '09', t: 'Exportación' },
  { c: '13', t: 'Otros no comprendidos en ningún código del presente catálogo' }, { c: '14', t: 'Venta sujeta a confirmación del comprador' },
  { c: '17', t: 'Traslado de bienes para transformación' }, { c: '18', t: 'Traslado por emisor itinerante de comprobantes de pago' },
  { c: '19', t: 'Traslado a zona primaria (sin destinación aduanera)' }
]
export const motivoTxt = c => { const m = MOTIVOS_GRE.find(x => x.c === String(c)); return m ? `${m.c} - ${m.t}` : String(c || '—') }
const TOL = 0.0005
const r2 = n => Math.round((+n || 0) * 100) / 100
const r4 = n => Math.round((+n || 0) * 10000) / 10000
const r6 = n => Math.round((+n || 0) * 1000000) / 1000000
const RE_GUIA = /^[A-Za-z0-9]{1,4}-\d{1,8}$/
export const numeroOS = n => 'OS-' + String(n).padStart(4, '0')

// ─── Lecturas ───────────────────────────────────────────────────────────────
export async function getOSLista() {
  return (await query('ordenes_servicio')) || []
}

/** Detalle completo: { os, envios[{...,lineas}], recepciones[{...,lineas}], compras[] } */
export async function getOSDetalle(osId) {
  const os = ((await query('ordenes_servicio', { id: osId })) || [])[0]
  if (!os) return null
  const [envios, recepciones, lineasOS] = await Promise.all([query('os_envios', { os_id: osId }), query('os_recepciones', { os_id: osId }), query('os_lineas', { os_id: osId })])
  const idsEnv = envios.map(e => e.id), idsRec = recepciones.map(r => r.id)
  const [lEnv, lRec] = await Promise.all([
    idsEnv.length ? supabase.from('os_envio_lineas').select('*').in('envio_id', idsEnv).order('id') : { data: [] },
    idsRec.length ? supabase.from('os_recepcion_lineas').select('*').in('recepcion_id', idsRec).order('id') : { data: [] }
  ])
  for (const e of envios) e.lineas = (lEnv.data || []).filter(l => l.envio_id === e.id)
  for (const r of recepciones) r.lineas = (lRec.data || []).filter(l => l.recepcion_id === r.id)
  envios.sort((a, b) => a.id - b.id); recepciones.sort((a, b) => a.id - b.id)
  // Facturas del servicio: las vinculadas a la OS + las que ya usan las líneas de ingreso
  const idsLin = [...new Set((lRec.data || []).map(l => l.compra_id).filter(Boolean))]
  const COLS = 'id, referencia, serie, numero, tipo_comprobante, tipo_compra, fecha_emision, currency, tipo_cambio, subtotal, total, cantidad, precio_unitario, comprobante_anulado, estado_comprobante, estado_pago, detraccion_aplica, detraccion_monto, detraccion_estado, os_id, contact_id'
  const { data: c1 } = await supabase.from('compras').select(COLS).eq('os_id', osId)
  let compras = c1 || []
  const faltan = idsLin.filter(id => !compras.some(c => c.id === id))
  if (faltan.length) { const { data: c2 } = await supabase.from('compras').select(COLS).in('id', faltan); compras = compras.concat(c2 || []) }
  return { os, lineas: (lineasOS || []).sort((a, b) => a.id - b.id), envios, recepciones, compras }
}

const vig = x => x.estado === 'emitida'
export const enviosVigentes = d => d.envios.filter(vig)
export const recepcionesVigentes = d => d.recepciones.filter(vig)
export const lineasEnvioVig = d => enviosVigentes(d).flatMap(e => e.lineas)
export const lineasRecepcionVig = d => recepcionesVigentes(d).flatMap(r => r.lineas)
export const facturaVigente = c => !!c && !estaAnulado(c)

export function resumenOS(d) {
  const le = lineasEnvioVig(d), lr = lineasRecepcionVig(d)
  const enviado = r4(le.reduce((s, l) => s + (+l.cantidad || 0), 0))
  const valorEnviado = r2(le.reduce((s, l) => s + (+l.valor || 0), 0))
  const rollosEnv = le.reduce((s, l) => s + (+l.cantidad_unidades || 0), 0)
  const recibido = r4(lr.reduce((s, l) => s + (+l.cantidad || 0), 0))
  const rollosRec = lr.reduce((s, l) => s + (+l.cantidad_unidades || 0), 0)
  const merma = r4(enviado - recibido)
  const sinFactura = lr.filter(l => !l.compra_id || !facturaVigente(d.compras.find(c => c.id === l.compra_id))).length
  const facturas = d.compras.filter(c => c.os_id === d.os.id && facturaVigente(c))
  const metrosFacturados = r4(facturas.reduce((s, c) => s + (+c.cantidad > 1 ? +c.cantidad : 0), 0))
  const cerrada = d.os.estado === 'recibida'
  return { enviado, valorEnviado, rollosEnv, recibido, rollosRec, merma, mermaPct: enviado > 0 ? merma / enviado * 100 : 0,
    sinFactura, facturas, metrosFacturados, cerrada, pendiente: r4(enviado - recibido) }
}

/** Estado que corresponde según las guías vigentes (respeta 'recibida' = cerrada y 'anulada'). */
function _estadoCalculado(d) {
  if (d.os.estado === 'anulada') return 'anulada'
  if (d.os.estado === 'recibida') return 'recibida'
  if (recepcionesVigentes(d).length) return 'recibida_parcial'
  if (enviosVigentes(d).length) return 'enviada'
  return 'abierta'
}
export async function sincronizarEstadoOS(osId) {
  const d = await getOSDetalle(osId); if (!d) return null
  const est = _estadoCalculado(d)
  if (est !== d.os.estado) await update('ordenes_servicio', osId, { estado: est, updated_at: new Date().toISOString() })
  return est
}

// ─── Utilidades de empresa / zonas ───────────────────────────────────────────
function _exigirEmpresa(os) {
  const emp = empresaTrabajoCtx()
  if (emp == null) throw new Error('Aún no se resolvió la empresa de trabajo. Recarga la página e inténtalo de nuevo.')
  if (os && Number(os.empresa_id) !== Number(emp))
    throw new Error(`Esta orden es de ${nombreEmpresa(os.empresa_id)}. Cambia la empresa de trabajo en la cabecera para operarla.`)
  return Number(emp)
}

/** Zona virtual del proceso (Partners/ESTAMPADO) de la empresa. */
export async function zonaProceso(empresaId, proceso = 'estampado') {
  const [ubic, alm] = await Promise.all([getUbicaciones(true), getAlmacenes(true)])
  const cod = String(proceso || 'estampado').toUpperCase()
  const z = ubic.find(u => u.codigo === cod && Number(alm.find(a => a.id === u.almacen_id)?.empresa_id) === Number(empresaId))
  if (!z) throw new Error(`Falta la zona Partners/${cod} de ${nombreEmpresa(empresaId)}. Corre assets/sql/180_ordenes_servicio_transformacion.sql.`)
  return z
}

/** Zonas REALES (no virtuales) de la empresa, con etiqueta "Almacén / Zona". */
export async function zonasReales(empresaId) {
  const [ubic, alm] = await Promise.all([getUbicaciones(), getAlmacenes()])
  return ubic.filter(u => u.activo !== false).map(u => ({ u, a: alm.find(a => a.id === u.almacen_id) }))
    .filter(x => x.a && !x.a.es_virtual && x.a.activo !== false && Number(x.a.empresa_id) === Number(empresaId))
    .map(x => ({ id: x.u.id, label: `${x.a.nombre || x.a.codigo} / ${x.u.nombre || x.u.codigo}` }))
}

async function _borrarKardexEstricto(ids) {
  ids = ids.filter(Boolean); if (!ids.length) return
  const { data, error } = await supabase.from('kardex').delete().in('id', ids).select('id')
  if (error) throw new Error('No se pudo revertir el Kardex: ' + error.message)
  if ((data || []).length !== ids.length) throw new Error(`El Kardex no se revirtió completo (${(data || []).length} de ${ids.length}). Revisa Inventario → Kardex antes de seguir.`)
}

// ─── Orden de servicio: crear / editar / eliminar / anular ───────────────────
async function _maxNumeroOS(empresaId) {
  const { data } = await supabase.from('ordenes_servicio').select('numero').eq('empresa_id', empresaId)
  return (data || []).reduce((m, r) => Math.max(m, parseInt(String(r.numero).replace(/\D/g, ''), 10) || 0), 0)
}

function _validarCabecera(d) {
  if (!d.proveedor_id) throw new Error('Elige el proveedor (taller).')
  if (!d.item_origen_id) throw new Error('Elige la tela que se envía (ítem origen).')
  if (!d.item_destino_id) throw new Error('Elige el ítem que vuelve transformado (ítem destino).')
  if (Number(d.item_origen_id) === Number(d.item_destino_id)) throw new Error('El ítem origen y el destino deben ser distintos: la tela estampada es OTRO ítem.')
  const ls = d.lineas || []
  if (!ls.length) throw new Error('Agrega al menos un diseño (o créalo con «＋ Nuevo diseño»).')
  const vistos = new Set()
  ls.forEach((l, i) => {
    if (!l.diseno_id) throw new Error(`Línea ${i + 1}: elige el diseño.`)
    if (l.cantidad_pedida != null && l.cantidad_pedida !== '' && !(+l.cantidad_pedida > 0)) throw new Error(`Línea ${i + 1}: los metros pedidos deben ser mayores a 0.`)
    const k = `${l.diseno_id}|${l.packing_id || ''}`
    if (vistos.has(k)) throw new Error(`Línea ${i + 1}: ese diseño ya está para el mismo PK.`)
    vistos.add(k)
  })
}
/** Reescribe las líneas de la OS (diseño · PK/COT · metros pedidos) y sincroniza la cabecera (compatibilidad). */
async function _guardarLineasOS(osId, lineas) {
  const { error } = await supabase.from('os_lineas').delete().eq('os_id', osId)
  if (error) throw new Error('No se pudieron actualizar las líneas: ' + error.message)
  for (const l of lineas) {
    const r = await insert('os_lineas', { os_id: osId, diseno_id: +l.diseno_id, packing_id: l.packing_id ? +l.packing_id : null, cot_numero: l.cot_numero || null,
      cantidad_pedida: l.cantidad_pedida !== '' && l.cantidad_pedida != null ? +l.cantidad_pedida : null, observaciones: l.observaciones || null })
    if (!r) throw new Error('No se pudo guardar una línea de la orden: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
  }
  const tot = lineas.reduce((t, l) => t + (+l.cantidad_pedida || 0), 0)
  await update('ordenes_servicio', osId, { diseno_id: +lineas[0].diseno_id, packing_id: lineas[0].packing_id ? +lineas[0].packing_id : null,
    cot_numero: [...new Set(lineas.map(l => l.cot_numero).filter(Boolean))].join(', ') || null, cantidad_pedida: tot > 0 ? tot : null })
}
/** Pedido vs recibido por diseño (para el detalle y para precargar el ingreso). */
export function resumenPorDiseno(d) {
  const rec = lineasRecepcionVig(d), m = new Map()
  for (const l of d.lineas || []) { const x = m.get(+l.diseno_id) || { diseno_id: +l.diseno_id, pedido: 0, recibido: 0, cots: [] }; x.pedido += +l.cantidad_pedida || 0; if (l.cot_numero) x.cots.push(l.cot_numero); m.set(x.diseno_id, x) }
  for (const l of rec) { const x = m.get(+l.diseno_id) || { diseno_id: +l.diseno_id, pedido: 0, recibido: 0, cots: [] }; x.recibido += +l.cantidad || 0; m.set(x.diseno_id, x) }
  return [...m.values()]
}

export async function crearOS(d) {
  const emp = _exigirEmpresa(null)
  _validarCabecera(d)
  const user = await getCurrentUser()
  const base = (await _maxNumeroOS(emp)) + 1
  let os = null
  for (let i = 0; i < 5 && !os; i++) {
    os = await insert('ordenes_servicio', {
      empresa_id: emp, numero: numeroOS(base + i), proceso: d.proceso || 'estampado', fecha: d.fecha || new Date().toISOString().slice(0, 10),
      proveedor_id: +d.proveedor_id, item_origen_id: +d.item_origen_id, item_destino_id: +d.item_destino_id, diseno_id: +d.lineas[0].diseno_id,
      observaciones: d.observaciones || null, created_by: user?.db_id || null
    })
    if (!os) { const e = ultimoErrorInsert(); if (e?.codigo !== '23505') throw new Error('No se pudo crear la orden: ' + (e?.mensaje || 'error desconocido')) }
  }
  if (!os) throw new Error('No se pudo crear la orden (el número se repitió 5 veces). Inténtalo de nuevo.')
  try { await _guardarLineasOS(os.id, d.lineas) } catch (e) { await supabase.from('ordenes_servicio').delete().eq('id', os.id); throw e }
  return os
}

/** Qué se puede cambiar según la etapa. */
export function permisosEdicion(d) {
  const tieneEnvio = enviosVigentes(d).length > 0, tieneRec = recepcionesVigentes(d).length > 0
  const tieneFact = d.compras.some(c => c.os_id === d.os.id)
  const anulada = d.os.estado === 'anulada'
  return {
    editable: !anulada,
    proveedor: !anulada && !tieneEnvio && !tieneFact,
    itemOrigen: !anulada && !tieneEnvio,
    itemDestino: !anulada && !tieneRec,
    motivo: anulada ? 'La orden está anulada.' : null,
    tieneEnvio, tieneRec, tieneFact
  }
}

export async function actualizarOS(osId, cambios) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  _exigirEmpresa(d.os)
  const p = permisosEdicion(d)
  if (!p.editable) throw new Error(p.motivo)
  const nuevo = { ...d.os, ...cambios, lineas: cambios.lineas || d.lineas }
  _validarCabecera(nuevo)
  if (cambios.lineas) {
    const quedan = new Set(cambios.lineas.map(l => +l.diseno_id))
    const usados = [...new Set(lineasRecepcionVig(d).map(l => +l.diseno_id))].filter(x => !quedan.has(x))
    if (usados.length) throw new Error('No puedes quitar un diseño que ya tiene ingreso registrado. Anula ese ingreso primero.')
  }
  if (+cambios.proveedor_id && +cambios.proveedor_id !== +d.os.proveedor_id && !p.proveedor)
    throw new Error('No se puede cambiar el proveedor: la orden ya tiene guía de traslado o factura vinculada.')
  if (+cambios.item_origen_id && +cambios.item_origen_id !== +d.os.item_origen_id && !p.itemOrigen)
    throw new Error('No se puede cambiar la tela origen: ya se envió al taller. Anula la guía de traslado primero.')
  if (+cambios.item_destino_id && +cambios.item_destino_id !== +d.os.item_destino_id && !p.itemDestino)
    throw new Error('No se puede cambiar el ítem destino: ya hay ingreso(s) registrados. Anúlalos primero.')
  const patch = {
    proveedor_id: +nuevo.proveedor_id, item_origen_id: +nuevo.item_origen_id, item_destino_id: +nuevo.item_destino_id,
    observaciones: nuevo.observaciones || null, fecha: nuevo.fecha, updated_at: new Date().toISOString()
  }
  const r = await update('ordenes_servicio', osId, patch)
  if (!r) throw new Error('No se pudo guardar: ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  if (cambios.lineas) await _guardarLineasOS(osId, cambios.lineas)
  return r
}

export async function validarEliminarOS(d) {
  if (d.envios.length || d.recepciones.length) return 'Tiene guías de traslado/ingreso registradas (aunque estén anuladas): ya no se puede eliminar. Si no sigue, anúlala.'
  if (d.compras.some(c => c.os_id === d.os.id)) return 'Tiene factura(s) de servicio vinculadas. Desvincúlalas primero.'
  return null
}
export async function eliminarOS(osId) {
  const d = await getOSDetalle(osId); if (!d) return
  _exigirEmpresa(d.os)
  const err = await validarEliminarOS(d); if (err) throw new Error(err)
  const { data, error } = await supabase.from('ordenes_servicio').delete().eq('id', osId).select('id')
  if (error) throw new Error('No se pudo eliminar: ' + error.message)
  if (!(data || []).length) throw new Error('No se eliminó (sin permiso o ya no existe).')
  try { await eliminarAdjuntosDe('orden_servicio', osId) } catch (e) { console.warn('adjuntos OS', e) }
  await resolverAviso('os_merma', 'ordenes_servicio', osId)
}

export async function anularOS(osId, motivo) {
  const d = await getOSDetalle(osId); if (!d) return
  _exigirEmpresa(d.os)
  if (d.os.estado === 'anulada') throw new Error('Ya está anulada.')
  if (enviosVigentes(d).length || recepcionesVigentes(d).length) throw new Error('Tiene guías de traslado/ingreso vigentes: anúlalas primero (primero los ingresos y luego los envíos).')
  if (!String(motivo || '').trim()) throw new Error('Indica el motivo de la anulación.')
  const user = await getCurrentUser()
  const r = await update('ordenes_servicio', osId, { estado: 'anulada', motivo_anulacion: motivo.trim(), anulado_por: user?.db_id || null, updated_at: new Date().toISOString() })
  if (!r) throw new Error('No se pudo anular la orden.')
  await resolverAviso('os_merma', 'ordenes_servicio', osId)
}

// ─── Stock origen (para la guía de traslado) ─────────────────────────────────
/** Lotes del ítem con stock por zona real: [{ lote, zonas:[{ubicacion_id, cantidad, unidades, bultos?}] }] */
export async function lotesConStockItem(itemId, empresaId) {
  const { data: lotes } = await supabase.from('lotes').select('*').eq('item_id', itemId).eq('empresa_id', empresaId)
  const ids = (lotes || []).map(l => l.id); if (!ids.length) return []
  const { data: st } = await supabase.from('stock_ubicaciones').select('*').in('lote_id', ids)
  const reales = new Set((await zonasReales(empresaId)).map(z => z.id))
  const out = []
  for (const l of lotes) {
    const zonas = (st || []).filter(s => s.lote_id === l.id && reales.has(s.ubicacion_id) && +s.cantidad > TOL)
      .map(s => ({ ubicacion_id: s.ubicacion_id, cantidad: +s.cantidad, unidades: +s.cantidad_unidades || 0 }))
    if (zonas.length) out.push({ lote: l, zonas })
  }
  return out.sort((a, b) => String(a.lote.numero_lote).localeCompare(String(b.lote.numero_lote), 'es', { numeric: true }))
}
export async function bultosDisponiblesZona(loteId, ubicacionId) {
  const { data } = await supabase.from('lote_bultos').select('*').eq('lote_id', loteId).eq('ubicacion_id', ubicacionId).eq('estado', 'disponible').order('id')
  return data || []
}

// ─── Guía de traslado (envío al taller) ──────────────────────────────────────
async function _guiaDuplicada(tabla, empresaId, numero, excluirId = null) {
  if (!numero) return false
  const { data } = await supabase.from(tabla).select('id').eq('empresa_id', empresaId).eq('estado', 'emitida').ilike('numero_guia', numero)
  return (data || []).some(r => r.id !== excluirId)
}

async function _planEnvio(d, emp, lineas) {
  const usados = new Set(), plan = []
  for (const [i, l] of lineas.entries()) {
    const lote = await getLoteById(l.lote_id)
    if (!lote) throw new Error(`Línea ${i + 1}: el lote ya no existe.`)
    if (+lote.item_id !== +d.os.item_origen_id) throw new Error(`Línea ${i + 1}: el lote ${lote.numero_lote} no es de la tela origen de la orden.`)
    if (Number(lote.empresa_id) !== emp) throw new Error(`Línea ${i + 1}: el lote es de otra empresa.`)
    if (!l.ubicacion_id) throw new Error(`Línea ${i + 1}: elige la zona de donde sale.`)
    const { data: st } = await supabase.from('stock_ubicaciones').select('cantidad, cantidad_unidades').eq('lote_id', lote.id).eq('ubicacion_id', l.ubicacion_id)
    const stock = +(st?.[0]?.cantidad) || 0, stockUni = +(st?.[0]?.cantidad_unidades) || 0
    let cantidad = +l.cantidad || 0, unidades = +l.cantidad_unidades || 0, bultos = []
    if (lote.es_peso_variable) {
      const ids = (l.bulto_ids || []).map(Number)
      if (!ids.length) throw new Error(`Línea ${i + 1}: el lote ${lote.numero_lote} es de rollos variables — marca los rollos que salen.`)
      const disp = await bultosDisponiblesZona(lote.id, l.ubicacion_id)
      bultos = ids.map(id => disp.find(b => b.id === id))
      if (bultos.some(b => !b)) throw new Error(`Línea ${i + 1}: algún rollo ya no está disponible en esa zona. Vuelve a abrir la guía.`)
      if (ids.some(id => usados.has(id))) throw new Error(`Línea ${i + 1}: un rollo está repetido en otra línea.`)
      ids.forEach(id => usados.add(id))
      cantidad = r4(bultos.reduce((s, b) => s + (+b.peso || 0), 0)); unidades = bultos.length
    } else {
      if (!(cantidad > 0)) throw new Error(`Línea ${i + 1}: la cantidad debe ser mayor a 0.`)
      if (!(unidades > 0) && stockUni > 0) unidades = Math.min(stockUni, Math.max(1, Math.round(cantidad / stock * stockUni)))   // sin dato: prorrata
      if (unidades > stockUni + TOL) throw new Error(`Línea ${i + 1}: pides ${unidades} rollo(s) pero el lote ${lote.numero_lote} solo tiene ${stockUni} en esa zona.`)
    }
    if (cantidad > stock + TOL) throw new Error(`Línea ${i + 1}: pides ${cantidad} pero el lote ${lote.numero_lote} solo tiene ${r4(stock)} en esa zona.`)
    if (!l.diseno_id) throw new Error(`Línea ${i + 1}: asigna el diseño al que va el lote ${lote.numero_lote}.`)
    if (!(d.lineas || []).some(x => +x.diseno_id === +l.diseno_id)) throw new Error(`Línea ${i + 1}: ese diseño no está en la orden.`)
    plan.push({ lote, diseno_id: +l.diseno_id, ubicacion_id: +l.ubicacion_id, cantidad, unidades, bultos })
  }

  return plan
}

async function _escribirEnvio(envio, d, plan, fecha, numero) {
  const zona = await zonaProceso(envio.empresa_id, d.os.proceso)
  const user = await getCurrentUser()
  const kardexIds = [], bultosMarcados = []
  try {
    for (const p of plan) {
      const costo = +p.lote.costo_unitario || 0
      let saldoCant, saldoUni
      if (p.bultos.length) {
        for (const b of p.bultos) { const r = await updateLoteBulto(b.id, { estado: 'en_servicio' }); if (!r) throw new Error('No se pudo marcar un rollo como enviado.'); bultosMarcados.push(b.id) }
        const rc = await recalcularLoteDesdeBultos(p.lote.id); saldoCant = rc.cantidad; saldoUni = rc.cantidad_unidades
      } else {
        saldoCant = r4((+p.lote.cantidad || 0) - p.cantidad); saldoUni = Math.max(0, r4((+p.lote.cantidad_unidades || 0) - p.unidades))
      }
      const k = await insert('kardex', {
        item_id: p.lote.item_id, lote_id: p.lote.id, ubicacion_origen_id: p.ubicacion_id, ubicacion_destino_id: zona.id, fecha: fecha,
        tipo_movimiento: 'salida', concepto: `Servicio de ${d.os.proceso} - envío al taller (${d.os.numero})`, documento_referencia: numero,
        cantidad_entrada: 0, cantidad_salida: p.cantidad, cantidad_unidades_entrada: 0, cantidad_unidades_salida: p.unidades,
        costo_unitario: costo, valor_entrada: 0, valor_salida: r2(p.cantidad * costo),
        moneda: p.lote.moneda || 'PEN', tipo_cambio: +p.lote.tipo_cambio || 1, costo_unit_original: +(p.lote.costo_unit_original ?? costo),
        saldo_cantidad: saldoCant, saldo_valor: r2(saldoCant * costo), saldo_unidades: saldoUni, created_by: user?.db_id || null
      })
      if (!k?.id) throw new Error('No se pudo registrar el movimiento de Kardex: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
      kardexIds.push(k.id)
      const ln = await insert('os_envio_lineas', {
        envio_id: envio.id, diseno_id: p.diseno_id, item_id: p.lote.item_id, lote_id: p.lote.id, ubicacion_id: p.ubicacion_id, cantidad: p.cantidad, cantidad_unidades: p.unidades,
        costo_unitario: costo, valor: r2(p.cantidad * costo), bulto_ids: p.bultos.map(b => b.id), kardex_id: k.id
      })
      if (!ln?.id) throw new Error('No se pudo registrar la línea de la guía: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
    }
  } catch (e) {
    try { await _borrarKardexEstricto(kardexIds) } catch (e2) { console.error('reversa kardex', e2) }
    for (const id of bultosMarcados) { try { await updateLoteBulto(id, { estado: 'disponible' }) } catch { /* se reporta abajo */ } }
    for (const p of plan) if (p.bultos.length) { try { await recalcularLoteDesdeBultos(p.lote.id) } catch { /* idem */ } }
    await supabase.from('os_envio_lineas').delete().eq('envio_id', envio.id)
    throw e
  }
}

export async function registrarEnvio(osId, datos) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  const emp = _exigirEmpresa(d.os)
  if (['anulada'].includes(d.os.estado)) throw new Error('La orden está anulada.')
  if (d.os.estado === 'recibida') throw new Error('La orden está cerrada. Reábrela para registrar otra guía de traslado.')
  const numero = String(datos.numeroGuia || '').trim().toUpperCase()
  if (!RE_GUIA.test(numero)) throw new Error('N° de guía inválido. Usa serie-número, ej. T001-00001234.')
  if (!datos.fecha) throw new Error('Ingresa la fecha de la guía.')
  if (!String(datos.puntoLlegada || '').trim()) throw new Error('Ingresa el punto de llegada (dirección del taller según la guía).')
  if (!(datos.lineas || []).length) throw new Error('Agrega al menos un lote a enviar.')
  if (await _guiaDuplicada('os_envios', emp, numero)) throw new Error(`La guía ${numero} ya está registrada en otra orden.`)
  const zona = await zonaProceso(emp, d.os.proceso)
  const user = await getCurrentUser()

  const plan = await _planEnvio(d, emp, datos.lineas)
  // — Escribir (con reversa si algo falla) —
  const envio = await insert('os_envios', {
    os_id: osId, empresa_id: emp, numero_guia: numero, fecha: datos.fecha, motivo: datos.motivo || MOTIVO_GUIA_TRANSFORMACION,
    punto_partida: datos.puntoPartida || null, punto_llegada: String(datos.puntoLlegada).trim(), observaciones: datos.observaciones || null, created_by: user?.db_id || null
  })
  if (!envio?.id) throw new Error('No se pudo registrar la guía: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
  try { await _escribirEnvio(envio, d, plan, datos.fecha, numero) }
  catch (e) {
    await supabase.from('os_envios').delete().eq('id', envio.id)
    throw new Error(`La guía ${numero} NO se registró: ${e.message}. Se revirtió el stock.`)
  }
  await sincronizarEstadoOS(osId)
  await recostearOS(osId)
  return envio
}

/** Revierte stock/Kardex de las líneas de una guía y las borra (la cabecera queda). */
async function _revertirLineasEnvio(env) {
  await _borrarKardexEstricto(env.lineas.map(l => l.kardex_id))
  const lotes = new Set()
  for (const l of env.lineas) {
    for (const id of (l.bulto_ids || [])) await updateLoteBulto(id, { estado: 'disponible' })
    if ((l.bulto_ids || []).length) lotes.add(l.lote_id)
  }
  for (const id of lotes) await recalcularLoteDesdeBultos(id)
  const { error } = await supabase.from('os_envio_lineas').delete().eq('envio_id', env.id)
  if (error) throw new Error('No se pudieron limpiar las líneas de la guía: ' + error.message)
}

/** Cambia los lotes/rollos de una guía ya registrada (solo sin ingresos). Si lo nuevo falla, restaura lo original. */
export async function editarEnvioDetalle(envioId, lineas) {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single()
  if (!e) throw new Error('La guía ya no existe.')
  const d = await getOSDetalle(e.os_id); const emp = _exigirEmpresa(d.os)
  if (e.estado !== 'emitida') throw new Error('La guía está anulada.')
  if (d.os.estado === 'recibida') throw new Error('La orden está cerrada. Reábrela antes de editar la guía.')
  if (recepcionesVigentes(d).length) throw new Error('La orden ya tiene ingreso(s) de tela estampada. Anula primero los ingresos para cambiar los lotes de la guía.')
  if (!(lineas || []).length) throw new Error('La guía debe llevar al menos un lote.')
  const env = d.envios.find(x => x.id === envioId)
  const viejas = env.lineas.map(l => ({ lote_id: l.lote_id, ubicacion_id: l.ubicacion_id, cantidad: +l.cantidad, cantidad_unidades: +l.cantidad_unidades || 0, bulto_ids: l.bulto_ids || [], diseno_id: l.diseno_id }))
  await _revertirLineasEnvio(env)
  try {
    const plan = await _planEnvio(d, emp, lineas)
    await _escribirEnvio(e, d, plan, e.fecha, e.numero_guia)
  } catch (err) {
    try { await _escribirEnvio(e, d, await _planEnvio(d, emp, viejas), e.fecha, e.numero_guia) }
    catch (err2) { throw new Error(`${err.message} Además NO se pudo restaurar la guía original (${err2.message}). Revisa Kardex y la guía ${e.numero_guia}.`) }
    throw new Error(`${err.message} La guía quedó como estaba.`)
  }
  await sincronizarEstadoOS(d.os.id)
  await recostearOS(d.os.id)
  return true
}

/** Corrige los metros de rollos de un ingreso (en el sitio). cambios = [{ linea_id, rollos:[metros…] }]. Solo si el lote no tuvo otros movimientos. */
export async function editarRecepcionDetalle(recepId, cambios, { permitirExceso = false } = {}) {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single()
  if (!r) throw new Error('El ingreso ya no existe.')
  const d = await getOSDetalle(r.os_id); _exigirEmpresa(d.os)
  if (r.estado !== 'emitida') throw new Error('El ingreso está anulado.')
  if (d.os.estado === 'recibida') throw new Error('La orden está cerrada. Reábrela antes de editar un ingreso.')
  const rec = d.recepciones.find(x => x.id === recepId)
  const user = await getCurrentUser()
  const plan = []
  for (const c of cambios || []) {
    const l = rec.lineas.find(x => x.id === +c.linea_id); if (!l) continue
    const rollos = (c.rollos || []).map(Number).map(r2)
    if (!rollos.length || rollos.some(x => !(x > 0))) throw new Error(`Lote ${l.numero_lote}: cada rollo debe tener metros mayores a 0 (quita los vacíos).`)
    const cantidad = r4(rollos.reduce((a, x) => a + x, 0))
    const antes = (l.rollos || []).map(Number)
    const ubi = c.ubicacion_id ? +c.ubicacion_id : +l.ubicacion_id, zonaCambia = ubi !== +l.ubicacion_id
    if (zonaCambia && !(await zonasReales(d.os.empresa_id)).some(z => z.id === ubi)) throw new Error(`Lote ${l.numero_lote}: elige una zona de almacén válida.`)
    if (!zonaCambia && Math.abs(cantidad - (+l.cantidad || 0)) < TOL && antes.length === rollos.length && antes.every((x, i) => Math.abs(x - rollos[i]) < TOL)) continue
    const t = await loteDestinoIntacto(l)
    if (!t.ok) throw new Error(`No se puede editar el lote ${l.numero_lote}: ${t.motivo}.`)
    plan.push({ l, rollos, cantidad, ubi, zonaCambia })
  }
  if (!plan.length) return false
  const res = resumenOS(d), delta = plan.reduce((a, p) => a + p.cantidad - (+p.l.cantidad || 0), 0)
  if (!permitirExceso && res.recibido + delta > res.enviado + TOL)
    throw Object.assign(new Error(`Con este cambio se recibirían ${r4(res.recibido + delta)} m y solo se enviaron ${res.enviado} m.`), { codigo: 'EXCESO' })
  const notas = []
  for (const p of plan) {
    const l = p.l
    if (p.zonaCambia) {
      if (!(await update('lotes', l.lote_id, { ubicacion_id: p.ubi }))) throw new Error(`No se pudo cambiar la zona del lote ${l.numero_lote}.`)
      const { error: eb } = await supabase.from('lote_bultos').update({ ubicacion_id: p.ubi }).eq('lote_id', l.lote_id); if (eb) throw new Error('No se pudo mover los rollos de zona: ' + eb.message)
      if (l.kardex_id && !(await update('kardex', l.kardex_id, { ubicacion_destino_id: p.ubi }))) throw new Error('No se pudo actualizar la zona en el Kardex.')
      if (!(await update('os_recepcion_lineas', l.id, { ubicacion_id: p.ubi }))) throw new Error('No se pudo actualizar la zona de la línea.')
      l.ubicacion_id = p.ubi
    }
    const { data: bs } = await supabase.from('lote_bultos').select('*').eq('lote_id', l.lote_id).order('id')
    let unidades = +l.cantidad_unidades || 0
    if ((bs || []).length) {
      for (let j = 0; j < Math.min(bs.length, p.rollos.length); j++) if (Math.abs((+bs[j].peso || 0) - p.rollos[j]) > TOL) { if (!(await updateLoteBulto(bs[j].id, { peso: p.rollos[j] }))) throw new Error(`No se pudo corregir el rollo ${j + 1} del lote ${l.numero_lote}.`) }
      for (let j = p.rollos.length; j < bs.length; j++) { const { error } = await supabase.from('lote_bultos').delete().eq('id', bs[j].id); if (error) throw new Error(`No se pudo quitar un rollo del lote ${l.numero_lote}: ${error.message}`) }
      for (let j = bs.length; j < p.rollos.length; j++) { const b = await addLoteBulto({ lote_id: l.lote_id, codigo_bulto: `R-${String(j + 1).padStart(2, '0')}`, peso: p.rollos[j], unidad_medida: 'MTR', ubicacion_id: +l.ubicacion_id, estado: 'disponible', fecha_ingreso: r.fecha, created_by: user?.db_id || null }); if (!b?.id) throw new Error(`No se pudo agregar un rollo al lote ${l.numero_lote}.`) }
      const rc = await recalcularLoteDesdeBultos(l.lote_id); unidades = rc.cantidad_unidades
      await update('lotes', l.lote_id, { peso_por_unidad: unidades > 0 ? r4(p.cantidad / unidades) : null })
    } else {
      const x = await update('lotes', l.lote_id, { cantidad: p.cantidad }); if (!x) throw new Error(`No se pudo corregir el lote ${l.numero_lote}.`)
    }
    const unit = +l.costo_unitario || 0
    if (l.kardex_id) {
      const k = await update('kardex', l.kardex_id, { cantidad_entrada: p.cantidad, cantidad_unidades_entrada: unidades, valor_entrada: r2(p.cantidad * unit), saldo_cantidad: p.cantidad, saldo_valor: r2(p.cantidad * unit), saldo_unidades: unidades })
      if (!k) throw new Error('El lote se corrigió pero no se pudo actualizar el Kardex (' + (ultimoErrorUpdate()?.mensaje || 'error') + '). Revisa Inventario → Kardex.')
    }
    const ln = await update('os_recepcion_lineas', l.id, { cantidad: p.cantidad, cantidad_unidades: unidades, rollos: p.rollos })
    if (!ln) throw new Error('No se pudo actualizar la línea del ingreso: ' + (ultimoErrorUpdate()?.mensaje || 'error'))
    notas.push(`${l.numero_lote}: ${r4(+l.cantidad)}→${p.cantidad} m${p.zonaCambia ? ' (zona cambiada)' : ''}`)
  }
  const hoyS = new Date().toISOString().slice(0, 10)
  await update('os_recepciones', recepId, { observaciones: [r.observaciones, `[Edición ${hoyS}] ${notas.join('; ')}`].filter(Boolean).join('\n'), updated_at: new Date().toISOString() })
  await sincronizarEstadoOS(d.os.id)
  await recostearOS(d.os.id)
  return true
}

/** Edita solo datos de la guía (no stock): fecha, punto de llegada, observaciones, N° de guía. Para cambiar lotes: anular y registrar de nuevo. */
/** Vincula lotes de una guía con el diseño al que van. cambios = { lineaId: disenoId|null }. Requiere SQL 204. */
export async function asignarDisenoEnvio(envioId, cambios) {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single()
  if (!e) throw new Error('La guía ya no existe.')
  const os = ((await query('ordenes_servicio', { id: e.os_id })) || [])[0]; _exigirEmpresa(os)
  if (e.estado !== 'emitida') throw new Error('La guía está anulada.')
  const d = await getOSDetalle(e.os_id)
  const env = d.envios.find(x => x.id === envioId)
  const hayIngreso = recepcionesVigentes(d).length > 0
  for (const [lid, did] of Object.entries(cambios)) {
    const ln = env.lineas.find(x => x.id === +lid); if (!ln) continue
    if (did && !(d.lineas || []).some(x => +x.diseno_id === +did)) throw new Error('Ese diseño no está en la orden.')
    if (hayIngreso && ln.diseno_id) throw new Error('Ya hay ingresos: no se puede cambiar un diseño ya asignado.')
    const r = await update('os_envio_lineas', +lid, { diseno_id: did ? +did : null })
    if (!r) throw new Error('No se pudo guardar (¿corriste el SQL 204?): ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  }
  return true
}

export async function editarEnvio(envioId, cambios) {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single()
  if (!e) throw new Error('La guía ya no existe.')
  const os = ((await query('ordenes_servicio', { id: e.os_id })) || [])[0]; _exigirEmpresa(os)
  if (e.estado !== 'emitida') throw new Error('La guía está anulada.')
  const numero = String(cambios.numeroGuia ?? e.numero_guia).trim().toUpperCase()
  if (!RE_GUIA.test(numero)) throw new Error('N° de guía inválido. Usa serie-número, ej. T001-00001234.')
  if (!String(cambios.puntoLlegada ?? e.punto_llegada ?? '').trim()) throw new Error('Ingresa el punto de llegada.')
  if (await _guiaDuplicada('os_envios', e.empresa_id, numero, e.id)) throw new Error(`La guía ${numero} ya está registrada en otra orden.`)
  const r = await update('os_envios', envioId, { numero_guia: numero, fecha: cambios.fecha || e.fecha, punto_llegada: String(cambios.puntoLlegada ?? e.punto_llegada).trim(),
    punto_partida: cambios.puntoPartida ?? e.punto_partida, observaciones: cambios.observaciones ?? e.observaciones, updated_at: new Date().toISOString() })
  if (!r) throw new Error('No se pudo guardar: ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  if (numero !== e.numero_guia) {   // el N° de guía viaja en el Kardex
    const ids = (await supabase.from('os_envio_lineas').select('kardex_id').eq('envio_id', envioId)).data?.map(l => l.kardex_id).filter(Boolean) || []
    for (const id of ids) await update('kardex', id, { documento_referencia: numero })
  }
  return r
}

export async function anularEnvio(envioId, motivo) {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single()
  if (!e) throw new Error('La guía ya no existe.')
  const d = await getOSDetalle(e.os_id); _exigirEmpresa(d.os)
  if (e.estado !== 'emitida') throw new Error('La guía ya está anulada.')
  if (recepcionesVigentes(d).length) throw new Error('La orden ya tiene ingreso(s) de tela estampada. Anula primero los ingresos y luego la guía de traslado.')
  if (!String(motivo || '').trim()) throw new Error('Indica el motivo de la anulación.')
  const user = await getCurrentUser()
  const env = d.envios.find(x => x.id === envioId)
  await _borrarKardexEstricto(env.lineas.map(l => l.kardex_id))
  const lotes = new Set()
  for (const l of env.lineas) {
    for (const id of (l.bulto_ids || [])) await updateLoteBulto(id, { estado: 'disponible' })
    if ((l.bulto_ids || []).length) lotes.add(l.lote_id)
  }
  for (const id of lotes) await recalcularLoteDesdeBultos(id)
  const r = await update('os_envios', envioId, { estado: 'anulada', fecha_anulacion: new Date().toISOString().slice(0, 10), motivo_anulacion: motivo.trim(), anulado_por: user?.db_id || null, updated_at: new Date().toISOString() })
  if (!r) throw new Error('El stock se revirtió pero no se pudo marcar la guía como anulada. Avisa a soporte.')
  await sincronizarEstadoOS(d.os.id)
  await recostearOS(d.os.id)
}

// ─── Ingreso desde el taller ─────────────────────────────────────────────────
/** ¿El lote destino de esta línea sigue intacto (solo su entrada)? → {ok, motivo} */
export async function loteDestinoIntacto(linea) {
  if (!linea.lote_id) return { ok: true }
  const { data: ks } = await supabase.from('kardex').select('id, tipo_movimiento, fecha').eq('lote_id', linea.lote_id)
  const extras = (ks || []).filter(k => k.id !== linea.kardex_id)
  if (extras.length) return { ok: false, motivo: `el lote ${linea.numero_lote} ya tiene ${extras.length} movimiento(s) de inventario además de su ingreso (ventas, despachos o traslados)` }
  const { data: bs } = await supabase.from('lote_bultos').select('id, estado').eq('lote_id', linea.lote_id)
  const raros = (bs || []).filter(b => b.estado !== 'disponible')
  if (raros.length) return { ok: false, motivo: `${raros.length} rollo(s) del lote ${linea.numero_lote} ya no están disponibles` }
  return { ok: true }
}

async function _numeroLoteLibre(itemId, empresaId, base, reservados = new Set()) {
  const { data } = await supabase.from('lotes').select('numero_lote').eq('item_id', itemId).eq('empresa_id', empresaId)
  const existentes = new Set((data || []).map(l => String(l.numero_lote).toUpperCase()))
  const libre = n => !existentes.has(n.toUpperCase()) && !reservados.has(n.toUpperCase())
  if (libre(base)) return base
  for (let i = 2; i < 100; i++) { const n = `${base}-${i}`; if (libre(n)) return n }
  return `${base}-${Date.now()}`
}
export { _numeroLoteLibre as sugerirNumeroLote }

/** Costos por línea de ingreso (puro). extra = líneas hipotéticas aún sin guardar. Devuelve Map(id|'n'+i → {tela, serv, unit, estado}) */
export function calcularCostosOS(d, extra = []) {
  const valorEnv = lineasEnvioVig(d).reduce((s, l) => s + (+l.valor || 0), 0)
  const metrosEnv = lineasEnvioVig(d).reduce((s, l) => s + (+l.cantidad || 0), 0)
  const todas = [...lineasRecepcionVig(d), ...extra]
  const metrosRec = todas.reduce((s, l) => s + (+l.cantidad || 0), 0)
  const cerrada = d.os.estado === 'recibida'
  const tela = metrosEnv > 0 ? (cerrada && metrosRec > 0 ? valorEnv / metrosRec : valorEnv / metrosEnv) : 0
  const metrosPorCompra = new Map()
  for (const l of todas) if (l.compra_id) metrosPorCompra.set(l.compra_id, (metrosPorCompra.get(l.compra_id) || 0) + (+l.cantidad || 0))
  const out = new Map()
  todas.forEach((l, i) => {
    const c = l.compra_id ? d.compras.find(x => x.id === l.compra_id) : null
    const ok = facturaVigente(c)
    let serv = 0
    if (c && ok) {
      const tc = c.currency === 'USD' ? (+c.tipo_cambio || 1) : 1
      const metros = +c.cantidad > 1 ? +c.cantidad : (metrosPorCompra.get(c.id) || 0)
      serv = metros > 0 ? (+c.subtotal || 0) * tc / metros : 0
    }
    out.set(l.id ?? `n${i - lineasRecepcionVig(d).length}`, { tela: r6(tela), serv: r6(serv), unit: r6(tela + serv), estado: cerrada && ok ? 'definitivo' : 'provisional' })
  })
  return out
}

export async function registrarRecepcion(osId, datos, { permitirExceso = false } = {}) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  const emp = _exigirEmpresa(d.os)
  if (d.os.estado === 'anulada') throw new Error('La orden está anulada.')
  if (d.os.estado === 'recibida') throw new Error('La orden está cerrada. Reábrela para registrar otro ingreso.')
  if (!enviosVigentes(d).length) throw new Error('Primero registra la guía de traslado: no se puede recibir tela que no se envió.')
  const numeroGuia = String(datos.numeroGuia || '').trim().toUpperCase() || null
  if (numeroGuia && !RE_GUIA.test(numeroGuia)) throw new Error('N° de guía del proveedor inválido. Usa serie-número, ej. T001-00001234 (o déjalo vacío).')
  if (!datos.fecha) throw new Error('Ingresa la fecha de recepción.')
  if (!(datos.lineas || []).length) throw new Error('Agrega al menos un diseño recibido.')
  if (numeroGuia && await _guiaDuplicada('os_recepciones', emp, numeroGuia)) throw new Error(`La guía ${numeroGuia} ya está registrada en otro ingreso.`)
  const zona = await zonaProceso(emp, d.os.proceso)
  const reales = new Set((await zonasReales(emp)).map(z => z.id))
  const user = await getCurrentUser()
  const reserv = new Set(), plan = []
  for (const [i, l] of datos.lineas.entries()) {
    const n = i + 1
    if (!l.diseno_id) throw new Error(`Línea ${n}: elige el diseño.`)
    if (!reales.has(+l.ubicacion_id)) throw new Error(`Línea ${n}: elige la zona de almacén donde entra.`)
    const rollos = (l.rollos || []).map(Number)
    if (rollos.some(x => !(x > 0))) throw new Error(`Línea ${n}: cada rollo debe tener metros mayores a 0.`)
    const cantidad = rollos.length ? r4(rollos.reduce((s, x) => s + x, 0)) : (+l.cantidad || 0)
    if (!(cantidad > 0)) throw new Error(`Línea ${n}: ingresa los metros recibidos (o el detalle de rollos).`)
    const base = String(l.numero_lote || '').trim().toUpperCase()
    if (!base) throw new Error(`Línea ${n}: el N° de lote es obligatorio (por defecto, el código del diseño).`)
    if (reserv.has(base)) throw new Error(`Línea ${n}: el lote ${base} está repetido en este ingreso. Usa un diseño por línea o cambia el N° de lote.`)
    const { data: ex } = await supabase.from('lotes').select('id').eq('item_id', d.os.item_destino_id).eq('empresa_id', emp).ilike('numero_lote', base)
    if (ex?.length) throw new Error(`Línea ${n}: ya existe el lote ${base} de este ítem. Usa otro N° (ej. ${base}-2).`)
    reserv.add(base)
    if (l.compra_id) {
      const c = d.compras.find(x => x.id === +l.compra_id)
      if (!c || c.os_id !== osId) throw new Error(`Línea ${n}: esa factura no está vinculada a esta orden.`)
      if (!facturaVigente(c)) throw new Error(`Línea ${n}: esa factura está anulada.`)
    }
    plan.push({ ...l, numero_lote: base, rollos, cantidad, unidades: rollos.length || +l.cantidad_unidades || 0, compra_id: l.compra_id ? +l.compra_id : null })
  }
  const resumen = resumenOS(d)
  const totalNuevo = plan.reduce((s, p) => s + p.cantidad, 0)
  if (!permitirExceso && resumen.recibido + totalNuevo > resumen.enviado * 1.0 + TOL)
    throw Object.assign(new Error(`Con este ingreso se recibirían ${r4(resumen.recibido + totalNuevo)} m y solo se enviaron ${resumen.enviado} m.`), { codigo: 'EXCESO' })

  const costos = calcularCostosOS(d, plan.map(p => ({ cantidad: p.cantidad, compra_id: p.compra_id })))
  const nuevos = [...costos.entries()].filter(([k]) => String(k).startsWith('n')).map(([, v]) => v)
  const cab = await insert('os_recepciones', { os_id: osId, empresa_id: emp, numero_guia: numeroGuia, fecha: datos.fecha, observaciones: datos.observaciones || null, created_by: user?.db_id || null })
  if (!cab?.id) throw new Error('No se pudo registrar el ingreso: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
  const lotesCreados = [], kardexIds = []
  try {
    for (const [i, p] of plan.entries()) {
      const c = nuevos[i] || { tela: 0, serv: 0, unit: 0, estado: 'provisional' }
      const compra = p.compra_id ? d.compras.find(x => x.id === p.compra_id) : null
      const lote = await addLote({
        item_id: d.os.item_destino_id, proveedor_id: d.os.proveedor_id, numero_lote: p.numero_lote, numero_factura: compra?.numero || null,
        costo_unitario: c.unit, costo_unit_original: c.unit, moneda: 'PEN', tipo_cambio: 1, costo_estado: c.estado,
        costo_unitario_provisional: c.estado === 'provisional' ? c.unit : null,
        cantidad: p.cantidad, cantidad_unidades: p.unidades || 0, peso_por_unidad: p.unidades > 0 ? r4(p.cantidad / p.unidades) : null,
        es_peso_variable: p.rollos.length > 0, unidad_medida: p.unidad_medida || null, ubicacion_id: +p.ubicacion_id, fecha_ingreso: datos.fecha, created_by: user?.db_id || null
      })
      if (!lote?.id) throw new Error(`No se pudo crear el lote ${p.numero_lote}: ${ultimoErrorInsert()?.mensaje || 'error desconocido'}`)
      lotesCreados.push(lote.id)
      if (p.rollos.length) {
        for (const [j, m] of p.rollos.entries()) {
          const b = await addLoteBulto({ lote_id: lote.id, codigo_bulto: `R-${String(j + 1).padStart(2, '0')}`, peso: m, unidad_medida: p.unidad_medida || 'MTR', ubicacion_id: +p.ubicacion_id, estado: 'disponible', fecha_ingreso: datos.fecha, created_by: user?.db_id || null })
          if (!b?.id) throw new Error(`No se pudo registrar un rollo del lote ${p.numero_lote}.`)
        }
        await recalcularLoteDesdeBultos(lote.id)
      }
      const k = await insert('kardex', {
        item_id: d.os.item_destino_id, lote_id: lote.id, ubicacion_origen_id: zona.id, ubicacion_destino_id: +p.ubicacion_id, fecha: datos.fecha,
        tipo_movimiento: 'entrada', concepto: `Servicio de ${d.os.proceso} - ingreso de tela transformada (${d.os.numero})`, documento_referencia: numeroGuia || d.os.numero,
        cantidad_entrada: p.cantidad, cantidad_salida: 0, cantidad_unidades_entrada: p.unidades || 0, cantidad_unidades_salida: 0,
        costo_unitario: c.unit, valor_entrada: r2(p.cantidad * c.unit), valor_salida: 0, moneda: 'PEN', tipo_cambio: 1, costo_unit_original: c.unit,
        saldo_cantidad: p.cantidad, saldo_valor: r2(p.cantidad * c.unit), saldo_unidades: p.unidades || 0, created_by: user?.db_id || null
      })
      if (!k?.id) throw new Error('No se pudo registrar el Kardex: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
      kardexIds.push(k.id)
      const ln = await insert('os_recepcion_lineas', {
        recepcion_id: cab.id, diseno_id: +p.diseno_id, item_id: d.os.item_destino_id, lote_id: lote.id, numero_lote: p.numero_lote, ubicacion_id: +p.ubicacion_id,
        cantidad: p.cantidad, cantidad_unidades: p.unidades || 0, rollos: p.rollos, compra_id: p.compra_id,
        costo_tela_unit: c.tela, costo_servicio_unit: c.serv, costo_unitario: c.unit, costo_estado: c.estado, kardex_id: k.id
      })
      if (!ln?.id) throw new Error('No se pudo registrar la línea del ingreso: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
    }
  } catch (e) {
    try { await _borrarKardexEstricto(kardexIds) } catch (e2) { console.error('reversa kardex', e2) }
    for (const id of lotesCreados) { try { await supabase.from('lotes').delete().eq('id', id) } catch { /* idem */ } }
    await supabase.from('os_recepciones').delete().eq('id', cab.id)
    throw new Error(`El ingreso NO se registró: ${e.message}. Se revirtió lo avanzado.`)
  }
  await sincronizarEstadoOS(osId)
  await recostearOS(osId)
  return cab
}

export async function editarRecepcion(recepId, cambios) {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single()
  if (!r) throw new Error('El ingreso ya no existe.')
  const os = ((await query('ordenes_servicio', { id: r.os_id })) || [])[0]; _exigirEmpresa(os)
  if (r.estado !== 'emitida') throw new Error('El ingreso está anulado.')
  const numero = String(cambios.numeroGuia ?? r.numero_guia ?? '').trim().toUpperCase() || null
  if (numero && !RE_GUIA.test(numero)) throw new Error('N° de guía inválido. Usa serie-número, ej. T001-00001234 (o déjalo vacío).')
  if (numero && await _guiaDuplicada('os_recepciones', r.empresa_id, numero, r.id)) throw new Error(`La guía ${numero} ya está registrada en otro ingreso.`)
  const x = await update('os_recepciones', recepId, { numero_guia: numero, fecha: cambios.fecha || r.fecha, observaciones: cambios.observaciones ?? r.observaciones, updated_at: new Date().toISOString() })
  if (!x) throw new Error('No se pudo guardar: ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  return x
}

export async function anularRecepcion(recepId, motivo) {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single()
  if (!r) throw new Error('El ingreso ya no existe.')
  const d = await getOSDetalle(r.os_id); _exigirEmpresa(d.os)
  if (r.estado !== 'emitida') throw new Error('El ingreso ya está anulado.')
  if (d.os.estado === 'recibida') throw new Error('La orden está cerrada. Reábrela antes de anular un ingreso.')
  if (!String(motivo || '').trim()) throw new Error('Indica el motivo de la anulación.')
  const rec = d.recepciones.find(x => x.id === recepId)
  for (const l of rec.lineas) {
    const t = await loteDestinoIntacto(l)
    if (!t.ok) throw new Error(`Ya no se puede anular este ingreso: ${t.motivo}. Los lotes con ventas o movimientos no se eliminan.`)
  }
  const user = await getCurrentUser()
  await _borrarKardexEstricto(rec.lineas.map(l => l.kardex_id))
  for (const l of rec.lineas) {
    if (!l.lote_id) continue
    const { data, error } = await supabase.from('lotes').delete().eq('id', l.lote_id).select('id')
    if (error || !(data || []).length) throw new Error(`No se pudo eliminar el lote ${l.numero_lote}: ${error?.message || 'sin permiso'}. El Kardex ya se revirtió: revisa Inventario → Lotes.`)
  }
  const x = await update('os_recepciones', recepId, { estado: 'anulada', fecha_anulacion: new Date().toISOString().slice(0, 10), motivo_anulacion: motivo.trim(), anulado_por: user?.db_id || null, updated_at: new Date().toISOString() })
  if (!x) throw new Error('Los lotes se revirtieron pero no se pudo marcar el ingreso como anulado. Avisa a soporte.')
  await sincronizarEstadoOS(d.os.id)
  await recostearOS(d.os.id)
}

/** Elimina un ingreso. Si está vigente lo revierte primero (mismos candados que anular); si ya estaba anulado solo borra el registro. */
export async function eliminarRecepcion(recepId) {
  const { data: r } = await supabase.from('os_recepciones').select('*').eq('id', recepId).single()
  if (!r) throw new Error('El ingreso ya no existe.')
  if (r.estado === 'emitida') await anularRecepcion(recepId, 'Eliminado')
  else { const os = ((await query('ordenes_servicio', { id: r.os_id })) || [])[0]; _exigirEmpresa(os) }
  const e1 = await supabase.from('os_recepcion_lineas').delete().eq('recepcion_id', recepId); if (e1.error) throw new Error('No se pudo borrar el detalle: ' + e1.error.message)
  const e2 = await supabase.from('os_recepciones').delete().eq('id', recepId).select('id')
  if (e2.error || !(e2.data || []).length) throw new Error('El ingreso se revirtió pero no se pudo borrar el registro: ' + (e2.error?.message || 'sin permiso'))
  await sincronizarEstadoOS(r.os_id); await recostearOS(r.os_id)
}

/** Elimina una guía de traslado (vigente: la revierte antes, con los mismos candados que anular; anulada: solo borra el registro). */
export async function eliminarEnvio(envioId) {
  const { data: e } = await supabase.from('os_envios').select('*').eq('id', envioId).single()
  if (!e) throw new Error('La guía ya no existe.')
  if (e.estado === 'emitida') await anularEnvio(envioId, 'Eliminada')
  else { const os = ((await query('ordenes_servicio', { id: e.os_id })) || [])[0]; _exigirEmpresa(os) }
  const e1 = await supabase.from('os_envio_lineas').delete().eq('envio_id', envioId); if (e1.error) throw new Error('No se pudo borrar el detalle: ' + e1.error.message)
  const e2 = await supabase.from('os_envios').delete().eq('id', envioId).select('id')
  if (e2.error || !(e2.data || []).length) throw new Error('La guía se revirtió pero no se pudo borrar el registro: ' + (e2.error?.message || 'sin permiso'))
  await sincronizarEstadoOS(e.os_id); await recostearOS(e.os_id)
}

// ─── Costeo ──────────────────────────────────────────────────────────────────
export async function recostearOS(osId) {
  const d = await getOSDetalle(osId); if (!d) return { lineas: 0 }
  const costos = calcularCostosOS(d)
  let n = 0
  const lineas = lineasRecepcionVig(d)
  const { data: ks } = lineas.some(l => l.kardex_id) ? await supabase.from('kardex').select('id, saldo_cantidad').in('id', lineas.map(l => l.kardex_id).filter(Boolean)) : { data: [] }
  for (const l of lineas) {
    const c = costos.get(l.id); if (!c) continue
    const igual = Math.abs(c.unit - (+l.costo_unitario || 0)) < 1e-6 && Math.abs(c.tela - (+l.costo_tela_unit || 0)) < 1e-6 && c.estado === l.costo_estado
    if (igual) continue
    await update('os_recepcion_lineas', l.id, { costo_tela_unit: c.tela, costo_servicio_unit: c.serv, costo_unitario: c.unit, costo_estado: c.estado })
    if (l.lote_id) await update('lotes', l.lote_id, { costo_unitario: c.unit, costo_unit_original: c.unit, moneda: 'PEN', tipo_cambio: 1, costo_estado: c.estado, costo_unitario_provisional: c.estado === 'provisional' ? c.unit : null })
    if (l.kardex_id) {
      const k = (ks || []).find(x => x.id === l.kardex_id)
      await update('kardex', l.kardex_id, { costo_unitario: c.unit, costo_unit_original: c.unit, valor_entrada: r2(l.cantidad * c.unit), ...(k ? { saldo_valor: r2((+k.saldo_cantidad || 0) * c.unit) } : {}) })
    }
    n++
  }
  return { lineas: n }
}

/** Recostea la TELA CRUDA enviada: toma el costo vigente de la factura de compra de cada lote (precio × T.C. si es USD) y lo lleva a
 *  lote, Kardex (entrada + salida a servicio), líneas de la guía y, al final, al costo/m de la OS. Devuelve el detalle de cambios. */
export async function recostearTelaOS(osId) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  _exigirEmpresa(d.os)
  const cambios = []
  const lineas = lineasEnvioVig(d)
  const porLote = new Map()
  for (const l of lineas) { if (l.lote_id) (porLote.get(l.lote_id) || porLote.set(l.lote_id, []).get(l.lote_id)).push(l) }
  for (const [loteId, ls] of porLote) {
    const lote = await getLoteById(loteId); if (!lote) continue
    const { data: dg } = await supabase.from('detalle_guias_ingreso_compra').select('guia_id, detalle_compra_id').eq('lote_id', loteId)
    if (!(dg || []).length) continue
    const { data: gi } = await supabase.from('guias_ingreso_compra').select('id, compra_id').eq('id', dg[0].guia_id).single()
    const { data: dc } = await supabase.from('detalle_compras').select('precio_unitario').eq('id', dg[0].detalle_compra_id).single()
    const { data: c } = gi ? await supabase.from('compras').select('currency, tipo_cambio, comprobante_anulado').eq('id', gi.compra_id).single() : { data: null }
    if (!c || !dc || c.comprobante_anulado) continue
    const tc = c.currency === 'USD' ? (+c.tipo_cambio || 1) : 1
    const orig = +dc.precio_unitario || 0, nuevo = r6(orig * tc), viejo = +lote.costo_unitario || 0
    const kIds = [...new Set([...ls.map(l => l.kardex_id).filter(Boolean)])]
    const { data: kAll } = await supabase.from('kardex').select('id, tipo_movimiento, cantidad_entrada, cantidad_salida, saldo_cantidad, costo_unitario').eq('lote_id', loteId)
    const tocar = (kAll || []).filter(k => kIds.includes(k.id) || (k.tipo_movimiento === 'entrada' && Math.abs((+k.costo_unitario || 0) - viejo) < 1e-4 && !(+k.cantidad_salida)))
    const kdesfasado = tocar.some(k => Math.abs((+k.costo_unitario || 0) - nuevo) > 1e-6)
    if (Math.abs(viejo - nuevo) < 1e-6 && !kdesfasado && ls.every(l => Math.abs((+l.costo_unitario || 0) - nuevo) < 1e-6)) continue
    if (Math.abs(viejo - nuevo) > 1e-6) {
      if (!(await update('lotes', loteId, { costo_unitario: nuevo, costo_unit_original: orig, moneda: c.currency || 'PEN', tipo_cambio: tc }))) throw new Error(`No se pudo actualizar el costo del lote ${lote.numero_lote}.`)
    }
    for (const k of tocar) {
      const ent = +k.cantidad_entrada || 0, sal = +k.cantidad_salida || 0
      const r = await update('kardex', k.id, { costo_unitario: nuevo, costo_unit_original: orig, moneda: c.currency || 'PEN', tipo_cambio: tc, valor_entrada: r2(ent * nuevo), valor_salida: r2(sal * nuevo), saldo_valor: r2((+k.saldo_cantidad || 0) * nuevo) })
      if (!r) throw new Error(`No se pudo corregir el Kardex del lote ${lote.numero_lote}: ${ultimoErrorUpdate()?.mensaje || 'error'}`)
    }
    for (const l of ls) { if (!(await update('os_envio_lineas', l.id, { costo_unitario: nuevo, valor: r2((+l.cantidad || 0) * nuevo) }))) throw new Error('No se pudo actualizar la línea de la guía.') }
    cambios.push({ lote: lote.numero_lote, de: viejo, a: nuevo })
  }
  await recostearOS(osId)
  return cambios
}

/** Al registrar/vincular una factura de servicio: si es la ÚNICA de la orden, cubre todas las líneas de ingreso aún sin factura. */
export async function alVincularFactura(osId, compraId) {
  const d = await getOSDetalle(osId); if (!d) return
  const otras = d.compras.filter(c => c.os_id === osId && c.id !== compraId && facturaVigente(c))
  if (!otras.length) {
    for (const l of lineasRecepcionVig(d).filter(x => !x.compra_id)) await update('os_recepcion_lineas', l.id, { compra_id: compraId })
  }
  await recostearOS(osId)
}

/** Asigna (o quita) la factura que cubre una línea de ingreso y recostea. Devuelve {advertencia} si el lote ya tuvo movimientos. */
export async function asignarFacturaLinea(lineaId, compraId) {
  const { data: l } = await supabase.from('os_recepcion_lineas').select('*, os_recepciones!inner(os_id, estado)').eq('id', lineaId).single()
  if (!l) throw new Error('La línea ya no existe.')
  const osId = l.os_recepciones.os_id
  const d = await getOSDetalle(osId); _exigirEmpresa(d.os)
  if (l.os_recepciones.estado !== 'emitida') throw new Error('El ingreso está anulado.')
  if (compraId) {
    const c = d.compras.find(x => x.id === +compraId)
    if (!c || c.os_id !== osId) throw new Error('Esa factura no está vinculada a esta orden.')
    if (!facturaVigente(c)) throw new Error('Esa factura está anulada.')
  }
  const t = await loteDestinoIntacto(l)
  const r = await update('os_recepcion_lineas', lineaId, { compra_id: compraId ? +compraId : null })
  if (!r) throw new Error('No se pudo asignar la factura: ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  await recostearOS(osId)
  return { advertencia: t.ok ? null : `El lote ${l.numero_lote} ya tuvo movimientos: las ventas anteriores conservan el costo que tenían.` }
}

/** Facturas de servicio candidatas para vincular a la OS (mismo proveedor, vigentes, sin OS). */
export async function facturasVinculables(os) {
  const { data } = await supabase.from('compras').select('id, referencia, serie, numero, tipo_comprobante, fecha_emision, currency, tipo_cambio, subtotal, total, cantidad, comprobante_anulado, estado_comprobante, os_id, contact_id, tipo_compra')
    .eq('empresa_id', os.empresa_id).eq('tipo_compra', 'servicio').is('os_id', null).eq('contact_id', os.proveedor_id).order('fecha_emision', { ascending: false })
  return (data || []).filter(c => !estaAnulado(c))
}
export async function vincularFactura(osId, compraId) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  _exigirEmpresa(d.os)
  if (d.os.estado === 'anulada') throw new Error('La orden está anulada.')
  const { data: c } = await supabase.from('compras').select('id, os_id, tipo_compra, contact_id, comprobante_anulado, estado_comprobante').eq('id', compraId).single()
  if (!c) throw new Error('La factura ya no existe.')
  if (c.os_id && c.os_id !== osId) throw new Error('Esa factura ya está vinculada a otra orden de servicio.')
  if (c.tipo_compra !== 'servicio') throw new Error('Solo se vinculan facturas de tipo Servicio.')
  if (estaAnulado(c)) throw new Error('La factura está anulada.')
  if (+c.contact_id !== +d.os.proveedor_id) throw new Error('La factura es de otro proveedor distinto al taller de la orden.')
  const r = await update('compras', compraId, { os_id: osId })
  if (!r) throw new Error('No se pudo vincular: ' + (ultimoErrorUpdate()?.mensaje || 'error desconocido'))
  await alVincularFactura(osId, compraId)
}
export async function desvincularFactura(osId, compraId) {
  const d = await getOSDetalle(osId); if (!d) return
  _exigirEmpresa(d.os)
  if (lineasRecepcionVig(d).some(l => l.compra_id === compraId)) throw new Error('Esa factura cubre líneas de ingreso. Reasigna esas líneas a otra factura (o quítales la factura) primero.')
  const r = await update('compras', compraId, { os_id: null })
  if (!r) throw new Error('No se pudo desvincular.')
}

/** Para compras-lista: ¿esta compra está atada a una OS con líneas de ingreso? → texto de bloqueo o null */
export async function bloqueoEliminarCompra(compraId) {
  const { data } = await supabase.from('os_recepcion_lineas').select('id, numero_lote').eq('compra_id', compraId)
  if (data?.length) return `Esta factura cubre el costo de ${data.length} lote(s) de una Orden de Servicio (${data.map(x => x.numero_lote).join(', ')}). Reasigna o quita esas líneas en la orden antes de eliminarla.`
  return null
}

// ─── Cierre y merma ──────────────────────────────────────────────────────────
export async function cerrarOS(osId) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  _exigirEmpresa(d.os)
  if (d.os.estado === 'recibida') throw new Error('Ya está cerrada.')
  if (d.os.estado === 'anulada') throw new Error('La orden está anulada.')
  if (!enviosVigentes(d).length) throw new Error('No tiene guía de traslado.')
  if (!recepcionesVigentes(d).length) throw new Error('No tiene ingresos: no hay nada que cerrar.')
  const r = await update('ordenes_servicio', osId, { estado: 'recibida', cerrada_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  if (!r) throw new Error('No se pudo cerrar la orden.')
  await recostearOS(osId)
  const res = resumenOS({ ...d, os: { ...d.os, estado: 'recibida' } })
  if (res.merma > TOL) {
    await crearAviso({ tipo: 'os_merma', severidad: 'aviso', empresa_id: d.os.empresa_id, ref_tabla: 'ordenes_servicio', ref_id: osId,
      titulo: `Merma detectada en ${d.os.numero}: se enviaron ${res.enviado} m y se recibieron ${res.recibido} m`,
      detalle: `Faltan ${res.merma} m (${res.mermaPct.toFixed(1)} %). El costo de la merma quedó repartido en el costo del lote.`,
      url: urlConBusqueda('compras.html', 'os', d.os.numero) })
  } else await resolverAviso('os_merma', 'ordenes_servicio', osId)
  return res
}

export async function reabrirOS(osId) {
  const d = await getOSDetalle(osId); if (!d) throw new Error('La orden ya no existe.')
  _exigirEmpresa(d.os)
  if (d.os.estado !== 'recibida') throw new Error('La orden no está cerrada.')
  for (const l of lineasRecepcionVig(d)) {
    const t = await loteDestinoIntacto(l)
    if (!t.ok) throw new Error(`No se puede reabrir: ${t.motivo}. Al reabrir cambia el costo del lote y ya tuvo salidas.`)
  }
  const r = await update('ordenes_servicio', osId, { estado: 'abierta', cerrada_at: null, updated_at: new Date().toISOString() })
  if (!r) throw new Error('No se pudo reabrir.')
  await sincronizarEstadoOS(osId)
  await recostearOS(osId)
  await resolverAviso('os_merma', 'ordenes_servicio', osId)
}

// ─── Diseños ─────────────────────────────────────────────────────────────────
export async function getDisenos() {
  const { data } = await supabase.from('disenos_estampado').select('*').order('codigo')
  return data || []
}
export async function crearDiseno({ codigo, nombre, observaciones }) {
  const cod = String(codigo || '').trim().toUpperCase()
  if (!cod) throw new Error('El código del diseño es obligatorio.')
  if (/\s/.test(cod)) throw new Error('El código no debe llevar espacios (será el N° de lote). Ej. DIS-045.')
  const user = await getCurrentUser()
  const r = await insert('disenos_estampado', { codigo: cod, nombre: String(nombre || '').trim() || null, observaciones: observaciones || null, created_by: user?.db_id || null })
  if (!r) throw new Error('No se pudo crear el diseño: ' + (ultimoErrorInsert()?.mensaje || 'error desconocido'))
  return r
}

/** Facturas de servicio ya vinculadas a una OS (para «Ingreso de servicio» en Guía de Remisión). */
export async function facturasConOS(empresaId) {
  const { data } = await supabase.from('compras').select('id, referencia, serie, numero, fecha_emision, currency, subtotal, cantidad, contact_id, os_id, comprobante_anulado, estado_comprobante')
    .eq('empresa_id', empresaId).not('os_id', 'is', null).order('fecha_emision', { ascending: false })
  return (data || []).filter(c => !estaAnulado(c))
}
/** Metros y rollos enviados de una OS (para mostrar en el modal de la factura de servicio). */
export async function resumenEnviadoOS(osId) {
  const d = await getOSDetalle(osId); if (!d) return null
  const r = resumenOS(d)
  return { os: d.os, enviado: r.enviado, rollos: r.rollosEnv, recibido: r.recibido, valor: r.valorEnviado, guias: enviosVigentes(d).map(e => e.numero_guia) }
}
