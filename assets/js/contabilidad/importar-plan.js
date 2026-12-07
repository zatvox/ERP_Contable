// ============================================================================
// contabilidad/importar-plan.js — IMPORTADOR DEL PLAN DE CUENTAS
// (2026-12-07)
// ----------------------------------------------------------------------------
// Carga el plan de cuentas definitivo (el Excel de la contadora) sobre las
// empresas elegidas. Tres pasos: leer → SIMULAR → aplicar.
//
// REGLAS DURAS, en orden de importancia:
//
//  1. NUNCA BORRA. Una cuenta que ya no está en el archivo se DESACTIVA.
//     Borrarla rompería los asientos que la referencian y no hay vuelta atrás.
//
//  2. NUNCA DESACTIVA A CIEGAS. Antes de aplicar se avisa cuáles de las que
//     van a desaparecer tienen movimientos y cuáles están apuntadas por
//     config_cuentas (el motor de asientos). Esas dos listas bloquean hasta
//     que el usuario las acepte expresamente: si se desactiva una cuenta que
//     el motor usa, el siguiente documento no encuentra a dónde asentar.
//
//  3. ES POR EMPRESA. El plan de cuentas dejó de ser global en el SQL 195:
//     cada empresa tiene el suyo, así que el importador pregunta a cuáles
//     aplicar y las procesa una por una.
//
//  4. ES IDEMPOTENTE. Correrlo dos veces con el mismo archivo no duplica
//     nada: la segunda pasada no encuentra diferencias.
//
//  5. NO TOCA SALDOS. El archivo trae estructura, no importes. Los saldos y
//     los asientos quedan intactos.
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js?v=23'
import { empresasDisponibles, nombreEmpresa } from '../empresa.js?v=23'
import { showToast } from '../helpers.js?v=23'
import { mostrarCarga, actualizarCarga, ocultarCarga } from '../animaciones/index.js?v=23'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const norm = s => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

// ── Columnas que se reconocen, con sus alias ────────────────────────────────
// Cada campo con los encabezados que se aceptan. Si el archivo de un cliente
// usa otro nombre, el usuario lo empareja a mano en el paso 1: por eso el
// importador sirve para cualquier plan, no solo para el de esta empresa.
export const CAMPOS = [
  { campo: 'codigo',       etiqueta: 'Código',                 requerido: true,
    alias: ['codigo', 'código', 'cuenta', 'nro cuenta', 'n cuenta', 'code', 'cod', 'account'] },
  { campo: 'nombre',       etiqueta: 'Nombre de la cuenta',    requerido: true,
    alias: ['nombre de la cuenta', 'nombre', 'denominacion', 'denominación', 'descripcion', 'descripción', 'glosa', 'name'] },
  { campo: 'moneda',       etiqueta: 'Moneda',                 requerido: false,
    alias: ['moneda de la cuenta', 'moneda', 'currency', 'divisa'] },
  { campo: 'conciliacion', etiqueta: 'Permitir conciliación',  requerido: false,
    alias: ['permitir conciliacion', 'permitir conciliación', 'conciliacion', 'conciliación', 'conciliable'] },
  { campo: 'destino',      etiqueta: 'Aplica asiento de destino', requerido: false,
    alias: ['aplica asiento de destino', 'asiento de destino', 'aplica destino', 'destino'] },
  { campo: 'destinoDebe',  etiqueta: 'Cuenta de destino Debe', requerido: false,
    alias: ['cuenta de destino debe', 'cuentas de destino debe', 'destino debe', 'cuenta destino debe'] },
  { campo: 'destinoHaber', etiqueta: 'Cuenta de destino Haber', requerido: false,
    alias: ['cuenta de destino haber', 'cuentas de destino haber', 'destino haber', 'cuenta destino haber'] },
  { campo: 'tipo',         etiqueta: 'Tipo',                   requerido: false,
    alias: ['tipo', 'tipo de cuenta', 'clase', 'type'] },
  { campo: 'padre',        etiqueta: 'Código padre',           requerido: false,
    alias: ['codigo padre', 'código padre', 'cuenta padre', 'padre', 'parent'] },
  { campo: 'nivel',        etiqueta: 'Nivel',                  requerido: false,
    alias: ['nivel', 'level'] }
]
const COLUMNAS = Object.fromEntries(CAMPOS.map(c => [c.campo, c.alias]))

let _archivo = null   // { filas, observaciones, nombreArchivo }
let _sim = null       // resultado de la simulación

// ════════════════════════════════════════════════════════════════════════════
// 1 · LECTURA Y SANEAMIENTO DEL ARCHIVO
// ════════════════════════════════════════════════════════════════════════════

/** Mapea los encabezados reales del archivo a nuestros nombres internos. */
export function mapearColumnas(encabezados) {
  const mapa = {}
  encabezados.forEach((h, i) => {
    const k = String(h || '').trim().toLowerCase()
    for (const [campo, alias] of Object.entries(COLUMNAS)) {
      if (mapa[campo] == null && alias.includes(k)) mapa[campo] = i
    }
  })
  return mapa
}

const SI = v => ['true', 'si', 'sí', 'x', '1', 'verdadero'].includes(String(v ?? '').trim().toLowerCase())

/**
 * Deduce la moneda de la cuenta.
 *
 * Manda la COLUMNA cuando viene llena: es lo que el contador declaró. El
 * sufijo del nombre ("… MN" / "… ME") es el respaldo para las filas que la
 * dejen vacía, y además sirve para avisar cuando columna y nombre se
 * contradicen — ahí hay un error humano que conviene ver antes de importar.
 */
function _moneda(nombre, colMoneda) {
  const n = ' ' + norm(nombre) + ' '
  const porNombre = / ME $/.test(n) || / M E $/.test(n) ? 'USD'
                  : / MN $/.test(n) ? 'PEN' : null
  let col = String(colMoneda || '').trim().toUpperCase() || null
  if (col === 'SOLES' || col === 'S/' || col === 'PEN' || col === 'MN') col = 'PEN'
  else if (['USD', 'DOLARES', 'DÓLARES', 'US$', 'ME'].includes(col)) col = 'USD'
  else if (col && col !== 'PEN' && col !== 'USD') col = col.slice(0, 3)
  return { moneda: col || porNombre, porNombre, col }
}

/** Quita el sufijo MN/ME para poder emparejar las dos caras de un par. */
const baseBimoneda = nombre => norm(nombre).replace(/\s+(MN|ME|M E)$/, '').trim()

export async function leerArchivoPlan(file, mapaManual = null) {
  const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' })
  if (!aoa.length) throw new Error('La hoja está vacía.')

  const mapa = mapaManual || mapearColumnas(aoa[0])
  if (mapa.codigo == null || mapa.nombre == null) {
    const e = new Error('No reconozco las columnas del archivo. Empareja a mano cuál es cuál.')
    e.encabezados = aoa[0].map((h, i) => ({ i, texto: String(h || `(columna ${i + 1})`) }))
    e.mapa = mapa
    throw e
  }

  const obs = []
  const filas = []
  const vistos = new Map()

  aoa.slice(1).forEach((r, i) => {
    const linea = i + 2
    const codigo = String(r[mapa.codigo] ?? '').trim()
    const nombre = String(r[mapa.nombre] ?? '').trim()
    if (!codigo && !nombre) return                       // fila en blanco: se ignora en silencio

    if (!codigo)            { obs.push({ tipo: 'error', linea, msg: `Fila ${linea}: tiene nombre pero no código.` }); return }
    if (!/^\d+$/.test(codigo)) { obs.push({ tipo: 'error', linea, msg: `Fila ${linea}: el código "${codigo}" tiene caracteres que no son dígitos.` }); return }
    if (!nombre)            { obs.push({ tipo: 'error', linea, msg: `Fila ${linea}: la cuenta ${codigo} no tiene nombre.` }); return }
    if (codigo.length < 2 || codigo.length > 9) {
      obs.push({ tipo: 'aviso', linea, msg: `Fila ${linea}: el código ${codigo} tiene ${codigo.length} dígito(s); lo normal en el PCGE es entre 2 y 9.` })
    }

    if (vistos.has(codigo)) {
      const prev = vistos.get(codigo)
      obs.push({ tipo: 'error', linea,
        msg: `Código repetido ${codigo}: fila ${prev.linea} "${prev.nombre}" y fila ${linea} "${nombre}". Se queda la primera.` })
      return
    }

    const mon = _moneda(nombre, mapa.moneda != null ? r[mapa.moneda] : '')
    if (mon.col && mon.porNombre && mon.col !== mon.porNombre) {
      obs.push({ tipo: 'aviso', linea,
        msg: `${codigo} "${nombre}": el nombre dice ${mon.porNombre === 'USD' ? 'ME' : 'MN'} pero la columna Moneda dice ${mon.col}. Manda la columna — revisa cuál de los dos está mal.` })
    }
    if (/\(copia\)/i.test(nombre)) obs.push({ tipo: 'aviso', linea, msg: `${codigo} "${nombre}": el nombre quedó marcado como copia.` })

    const col = i => (i != null ? String(r[i] ?? '').trim() : '')
    const fila = {
      linea, codigo, nombre,
      moneda: mon.moneda,
      conciliacion: mapa.conciliacion != null ? SI(r[mapa.conciliacion]) : false,
      destino:      mapa.destino != null ? SI(r[mapa.destino]) : false,
      destinoDebe:  col(mapa.destinoDebe)  || null,
      destinoHaber: col(mapa.destinoHaber) || null,
      padre:        col(mapa.padre) || null,
      tipoArchivo:  col(mapa.tipo)
    }
    vistos.set(codigo, fila)
    filas.push(fila)
  })

  if (!filas.length) throw new Error('No quedó ninguna fila válida después de revisar el archivo.')

  // ── Asiento de destino: si una cuenta lo aplica, tiene que decir a dónde ──
  const todos = new Set(filas.map(f => f.codigo))
  const conDestino = filas.filter(f => f.destino)
  const sinPar = conDestino.filter(f => !f.destinoDebe || !f.destinoHaber)
  if (sinPar.length) {
    obs.push({ tipo: 'aviso',
      msg: `${sinPar.length} cuenta(s) marcan "aplica asiento de destino" pero no dicen a qué cuenta va el Debe y/o el Haber (ej. ${sinPar.slice(0, 3).map(f => f.codigo).join(', ')}). Sin eso el asiento de destino no se puede armar.` })
  }
  const destinoInexistente = []
  for (const f of conDestino) {
    for (const [lado, cod] of [['Debe', f.destinoDebe], ['Haber', f.destinoHaber]]) {
      if (cod && !todos.has(cod)) destinoInexistente.push(`${f.codigo} → ${lado} ${cod}`)
    }
  }
  if (destinoInexistente.length) {
    obs.push({ tipo: 'error',
      msg: `${destinoInexistente.length} cuenta(s) de destino no existen en el propio archivo: ${destinoInexistente.slice(0, 5).join(' · ')}${destinoInexistente.length > 5 ? ' …' : ''}` })
  }
  if (conDestino.length) {
    obs.push({ tipo: 'info', msg: `${conDestino.length} cuenta(s) con asiento de destino, ${conDestino.length - sinPar.length} con sus dos contrapartidas completas.` })
  }

  const sinMoneda = filas.filter(f => !f.moneda).length
  if (sinMoneda) obs.push({ tipo: 'aviso', msg: `${sinMoneda} cuenta(s) no declaran moneda ni en la columna ni en el nombre. Se asumen en soles.` })

  // ── Huérfanas: una cuenta de 7 dígitos debería colgar de la de 5 ──────────
  const codigos = new Set(filas.map(f => f.codigo))
  const huerfanas = filas.filter(f => f.codigo.length > 5 && !codigos.has(f.codigo.slice(0, 5)))
  if (huerfanas.length) {
    obs.push({ tipo: 'aviso',
      msg: `${huerfanas.length} cuenta(s) no tienen su cuenta de agrupación de 5 dígitos en el archivo (ej. ${huerfanas.slice(0, 3).map(f => f.codigo).join(', ')}). El importador las crea para que el árbol no quede colgando.` })
  }

  // ── Pares bimoneda ────────────────────────────────────────────────────────
  const mn = filas.filter(f => f.moneda === 'PEN'), me = filas.filter(f => f.moneda === 'USD')
  const bm = new Map(mn.map(f => [baseBimoneda(f.nombre), f]))
  const bme = new Map(me.map(f => [baseBimoneda(f.nombre), f]))
  let pares = 0
  for (const [k, f] of bm) if (bme.has(k)) { f.parUsd = bme.get(k).codigo; pares++ }
  const sueltas = mn.filter(f => !f.parUsd).length + me.filter(f => !bm.has(baseBimoneda(f.nombre))).length
  if (pares) obs.push({ tipo: 'info', msg: `${pares} par(es) MN/ME emparejados por nombre: el motor bimoneda los va a usar solo.` })
  if (sueltas) obs.push({ tipo: 'aviso', msg: `${sueltas} cuenta(s) en una moneda no tienen su gemela en la otra. Si llega un documento en la moneda que falta, el motor no tiene a dónde mandarlo.` })

  _archivo = { filas, observaciones: obs, huerfanas, nombreArchivo: file.name, pares }
  _sim = null
  return _archivo
}

// ════════════════════════════════════════════════════════════════════════════
// 2 · SIMULACIÓN — la comparativa contra lo que hay hoy
// ════════════════════════════════════════════════════════════════════════════

async function _cuentasDe(empresaId) {
  // Se piden primero las columnas de destino; si el SQL 209 todavía no corrió
  // la consulta falla y se reintenta sin ellas, para no bloquear el importador.
  let { data, error } = await supabase.from('plan_cuentas')
    .select('id, codigo, nombre, moneda, activo, empresa_id, aplica_destino, cuenta_destino_debe, cuenta_destino_haber')
    .eq('empresa_id', empresaId)
  if (error) {
    console.warn('plan_cuentas sin columnas de destino (falta el SQL 209):', error.message)
    const r = await supabase.from('plan_cuentas')
      .select('id, codigo, nombre, moneda, activo, empresa_id').eq('empresa_id', empresaId)
    if (r.error) throw new Error(r.error.message)
    data = r.data
  }
  return data || []
}

/** Cuentas con asientos: son las que NO se pueden perder de vista. */
async function _cuentasConMovimiento(ids) {
  const con = new Set()
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await supabase.from('journal_entry_lines')
      .select('account_id').in('account_id', ids.slice(i, i + 300))
    if (error) { console.warn('movimientos:', error.message); continue }
    for (const l of (data || [])) con.add(l.account_id)
  }
  return con
}

/** Cuentas que el motor de asientos tiene configuradas (config_cuentas). */
async function _cuentasDelMotor(empresaId) {
  try {
    const { data, error } = await supabase.from('config_cuentas')
      .select('modulo, clave, cuenta_codigo, cuenta_codigo_usd').eq('empresa_id', empresaId)
    if (error) throw new Error(error.message)
    const m = new Map()
    for (const c of (data || [])) {
      for (const cod of [c.cuenta_codigo, c.cuenta_codigo_usd]) {
        if (!cod) continue
        if (!m.has(cod)) m.set(cod, [])
        m.get(cod).push(`${c.modulo}/${c.clave}`)
      }
    }
    return m
  } catch (e) { console.warn('config_cuentas:', e.message); return new Map() }
}

export async function simularImportacion(empresaIds) {
  if (!_archivo) throw new Error('Primero carga el archivo.')
  const porEmpresa = []

  for (const empId of empresaIds) {
    const actuales = await _cuentasDe(empId)
    const porCodigo = new Map(actuales.map(c => [String(c.codigo).trim(), c]))
    const delArchivo = new Set(_archivo.filas.map(f => f.codigo))

    const nuevas = [], renombradas = [], iguales = [], reactivadas = []
    for (const f of _archivo.filas) {
      const act = porCodigo.get(f.codigo)
      if (!act) { nuevas.push(f); continue }
      if (act.activo === false) reactivadas.push({ ...f, actual: act })
      // Cuenta como cambio no solo el nombre: también que cambie el destino,
      // si no una corrección de "a qué cuenta va el Debe" nunca se aplicaría.
      const cambioNombre  = norm(act.nombre) !== norm(f.nombre)
      const cambioDestino = (act.aplica_destino !== undefined) && (
        !!act.aplica_destino !== !!f.destino ||
        (act.cuenta_destino_debe || null)  !== (f.destinoDebe  || null) ||
        (act.cuenta_destino_haber || null) !== (f.destinoHaber || null))
      if (cambioNombre || cambioDestino) renombradas.push({ ...f, antes: act.nombre, id: act.id, cambioNombre, cambioDestino })
      else iguales.push(f)
    }

    // Las que hoy existen y el archivo ya no trae
    const desaparecen = actuales.filter(c => c.activo !== false && !delArchivo.has(String(c.codigo).trim()))
    const conMov = desaparecen.length ? await _cuentasConMovimiento(desaparecen.map(c => c.id)) : new Set()
    const motor = await _cuentasDelMotor(empId)

    const bajasConMovimiento = desaparecen.filter(c => conMov.has(c.id))
    const bajasDelMotor = desaparecen
      .filter(c => motor.has(String(c.codigo).trim()))
      .map(c => ({ ...c, usos: motor.get(String(c.codigo).trim()) }))
    const bajasLimpias = desaparecen.filter(c => !conMov.has(c.id) && !motor.has(String(c.codigo).trim()))

    porEmpresa.push({
      empresaId: empId, empresa: nombreEmpresa(empId),
      totalActual: actuales.length,
      nuevas, renombradas, iguales, reactivadas,
      desaparecen, bajasConMovimiento, bajasDelMotor, bajasLimpias
    })
  }

  _sim = { empresas: porEmpresa, archivo: _archivo }
  return _sim
}

// ════════════════════════════════════════════════════════════════════════════
// 3 · APLICAR
// ════════════════════════════════════════════════════════════════════════════

/** Clasificación mínima derivada del código, al estilo del resto del ERP. */
function _clasificar(codigo, nombre) {
  const el = codigo[0]
  const porElemento = {
    '0': ['Orden', 'Orden', 'deudor'],
    '1': ['Activo', 'Balance', 'deudor'],
    '2': ['Activo', 'Balance', 'deudor'],
    '3': ['Activo', 'Balance', 'deudor'],
    '4': ['Pasivo', 'Balance', 'acreedor'],
    '5': ['Patrimonio', 'Balance', 'acreedor'],
    '6': ['Gastos', 'Resultado', 'deudor'],
    '7': ['Ingresos', 'Resultado', 'acreedor'],
    '8': ['Resultado', 'Resultado', 'acreedor'],
    '9': ['Orden', 'Orden', 'deudor']
  }
  const [tipo, categoria, naturaleza] = porElemento[el] || ['Otro', 'Balance', 'deudor']
  return {
    tipo, categoria_balance: categoria, naturaleza_saldo: naturaleza,
    nivel: Math.min(codigo.length, 9),
    codigo_padre: codigo.length > 2 ? codigo.slice(0, codigo.length > 5 ? 5 : 2) : null,
    grupo_reporte: tipo, subgrupo: codigo.slice(0, 2), subgrupo_fino: codigo.slice(0, Math.min(4, codigo.length))
  }
}

export async function aplicarImportacion({ desactivarAusentes = true, crearAgrupaciones = true } = {}) {
  if (!_sim) throw new Error('Primero corre la simulación.')
  const informe = []
  const total = _sim.empresas.reduce((a, e) => a + e.nuevas.length + e.renombradas.length + (desactivarAusentes ? e.desaparecen.length : 0), 1)
  await mostrarCarga({ titulo: 'Importando plan de cuentas', subtitulo: _archivo.nombreArchivo, total })
  let hechos = 0

  try {
    for (const emp of _sim.empresas) {
      actualizarCarga(hechos, emp.empresa)

      // ── a) Altas ────────────────────────────────────────────────────────
      let aCrear = emp.nuevas.slice()
      if (crearAgrupaciones) {
        const yaHay = new Set([...aCrear.map(f => f.codigo)])
        for (const h of _archivo.huerfanas) {
          const padre = h.codigo.slice(0, 5)
          if (!yaHay.has(padre)) {
            yaHay.add(padre)
            aCrear.push({ codigo: padre, nombre: `(agrupación) ${padre}`, moneda: null, _generada: true })
          }
        }
      }
      for (let i = 0; i < aCrear.length; i += 200) {
        const lote = aCrear.slice(i, i + 200).map(f => ({
          empresa_id: emp.empresaId, codigo: f.codigo, nombre: f.nombre,
          moneda: f.moneda || 'PEN', permite_conciliacion: !!f.conciliacion,
          aplica_destino: !!f.destino,
          cuenta_destino_debe: f.destinoDebe || null,
          cuenta_destino_haber: f.destinoHaber || null,
          saldo_debe: 0, saldo_haber: 0, activo: true, ..._clasificar(f.codigo, f.nombre)
        }))
        const { error } = await supabase.from('plan_cuentas').insert(lote)
        if (error) throw new Error(`Al crear cuentas de ${emp.empresa}: ${error.message}`)
        hechos += lote.length; actualizarCarga(hechos, emp.empresa)
      }
      informe.push(`${emp.empresa}: ${aCrear.length} cuenta(s) creada(s)`)

      // ── b) Renombres ────────────────────────────────────────────────────
      for (const r of emp.renombradas) {
        const { error } = await supabase.from('plan_cuentas')
          .update({
            nombre: r.nombre, moneda: r.moneda || 'PEN',
            aplica_destino: !!r.destino,
            cuenta_destino_debe: r.destinoDebe || null,
            cuenta_destino_haber: r.destinoHaber || null
          }).eq('id', r.id)
        if (error) throw new Error(`Al renombrar ${r.codigo}: ${error.message}`)
        hechos++; actualizarCarga(hechos, `${r.codigo} → ${r.nombre}`)
      }
      informe.push(`${emp.empresa}: ${emp.renombradas.length} renombrada(s)`)

      // ── c) Bajas: DESACTIVAR, jamás borrar ──────────────────────────────
      if (desactivarAusentes && emp.desaparecen.length) {
        const ids = emp.desaparecen.map(c => c.id)
        for (let i = 0; i < ids.length; i += 200) {
          const { error } = await supabase.from('plan_cuentas')
            .update({ activo: false }).in('id', ids.slice(i, i + 200))
          if (error) throw new Error(`Al desactivar cuentas de ${emp.empresa}: ${error.message}`)
          hechos += Math.min(200, ids.length - i); actualizarCarga(hechos, emp.empresa)
        }
        informe.push(`${emp.empresa}: ${ids.length} desactivada(s) (ninguna borrada)`)
      }

      // ── d) Reactivar las que el archivo vuelve a traer ───────────────────
      if (emp.reactivadas.length) {
        const ids = emp.reactivadas.map(r => r.actual.id)
        for (let i = 0; i < ids.length; i += 200) {
          await supabase.from('plan_cuentas').update({ activo: true }).in('id', ids.slice(i, i + 200))
        }
        informe.push(`${emp.empresa}: ${ids.length} reactivada(s)`)
      }
    }
  } finally { ocultarCarga() }

  _sim = null
  return informe
}


// ════════════════════════════════════════════════════════════════════════════
// PLANTILLA — lo que hace al importador servir para cualquier cliente
// ════════════════════════════════════════════════════════════════════════════
/**
 * Genera el archivo modelo. Un cliente nuevo llena esto con SU plan y el
 * importador lo entiende sin tocar una línea de código.
 */
export async function descargarPlantillaPlan() {
  const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
  const wb = XLSX.utils.book_new()

  const ejemplo = [
    { 'Código': '10',      'Nombre de la cuenta': 'EFECTIVO Y EQUIVALENTES DE EFECTIVO', 'Moneda': '', 'Permitir conciliación': 'No', 'Aplica asiento de destino': 'No', 'Cuenta de destino Debe': '', 'Cuenta de destino Haber': '' },
    { 'Código': '10111',   'Nombre de la cuenta': 'Caja',                                 'Moneda': '', 'Permitir conciliación': 'No', 'Aplica asiento de destino': 'No', 'Cuenta de destino Debe': '', 'Cuenta de destino Haber': '' },
    { 'Código': '1011101', 'Nombre de la cuenta': 'Caja Principal MN',                    'Moneda': 'PEN', 'Permitir conciliación': 'Sí', 'Aplica asiento de destino': 'No', 'Cuenta de destino Debe': '', 'Cuenta de destino Haber': '' },
    { 'Código': '1011102', 'Nombre de la cuenta': 'Caja Principal ME',                    'Moneda': 'USD', 'Permitir conciliación': 'Sí', 'Aplica asiento de destino': 'No', 'Cuenta de destino Debe': '', 'Cuenta de destino Haber': '' },
    { 'Código': '6361100', 'Nombre de la cuenta': 'Energía eléctrica',                    'Moneda': 'PEN', 'Permitir conciliación': 'No', 'Aplica asiento de destino': 'Sí', 'Cuenta de destino Debe': '9410000', 'Cuenta de destino Haber': '7911100' }
  ]
  const ws = XLSX.utils.json_to_sheet(ejemplo)
  ws['!cols'] = [{ wch: 12 }, { wch: 46 }, { wch: 9 }, { wch: 20 }, { wch: 24 }, { wch: 22 }, { wch: 22 }]
  XLSX.utils.book_append_sheet(wb, ws, 'PLAN')

  const ins = [
    ['PLANTILLA DEL PLAN DE CUENTAS'],
    [''],
    ['Llena la hoja PLAN con todas las cuentas. Una fila por cuenta.'],
    ['La primera fila son los encabezados: no la borres.'],
    [''],
    ['COLUMNA', 'OBLIGATORIA', 'QUÉ VA'],
    ['Código', 'Sí', 'Solo dígitos. Las de 5 dígitos son de agrupación; las más largas son las que reciben los asientos.'],
    ['Nombre de la cuenta', 'Sí', 'Cómo se llama. Si manejas la misma cuenta en dos monedas, termina el nombre en MN o ME.'],
    ['Moneda', 'No', 'PEN o USD. Déjala vacía en las cuentas de agrupación. Si la dejas vacía en una cuenta operativa, se asume PEN.'],
    ['Permitir conciliación', 'No', 'Sí / No. Marca Sí en bancos y en cuentas por cobrar y pagar.'],
    ['Aplica asiento de destino', 'No', 'Sí / No. Marca Sí en las cuentas de gasto que se espejan a la clase 9.'],
    ['Cuenta de destino Debe', 'No', 'Solo si la anterior dice Sí: el código de la cuenta de clase 9 que recibe el Debe.'],
    ['Cuenta de destino Haber', 'No', 'Solo si la anterior dice Sí: el código que recibe el Haber, normalmente una 79.'],
    ['Código padre', 'No', 'Si tu plan lo trae. Si no, se deduce del propio código.'],
    [''],
    ['SI TU ARCHIVO USA OTROS NOMBRES DE COLUMNA'],
    ['No hay problema: al cargarlo, el importador muestra qué columna entendió como qué,'],
    ['y puedes corregir el emparejado a mano antes de continuar.'],
    [''],
    ['LO QUE EL IMPORTADOR REVISA ANTES DE ESCRIBIR NADA'],
    ['· Códigos repetidos'],
    ['· Códigos con caracteres que no son dígitos'],
    ['· Cuentas sin su cuenta de agrupación'],
    ['· Cuentas de destino que no existen en el propio archivo'],
    ['· Moneda de la columna que contradice el sufijo del nombre'],
    ['· Pares MN/ME incompletos'],
    ['· Cuentas en uso que el archivo ya no trae']
  ]
  const wsi = XLSX.utils.aoa_to_sheet(ins)
  wsi['!cols'] = [{ wch: 30 }, { wch: 13 }, { wch: 95 }]
  XLSX.utils.book_append_sheet(wb, wsi, 'INSTRUCCIONES')

  XLSX.writeFile(wb, 'plantilla_plan_de_cuentas.xlsx')
}

// ════════════════════════════════════════════════════════════════════════════
// 4 · LA PANTALLA
// ════════════════════════════════════════════════════════════════════════════
const CSS = `
.ip-paso{border:1px solid var(--border-color); border-radius:8px; padding:12px 14px; margin-bottom:12px}
.ip-paso.off{opacity:.45; pointer-events:none}
.ip-paso h4{margin:0 0 8px; font-size:calc(13px * var(--font-scale,1)); text-transform:uppercase;
  letter-spacing:.03em; color:var(--text-secondary)}
.ip-emp{display:flex; gap:12px; flex-wrap:wrap; margin:6px 0}
.ip-emp label{display:flex; gap:6px; align-items:center; font-size:calc(13px * var(--font-scale,1))}
.ip-res{display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:8px; margin:10px 0}
.ip-kpi{padding:8px 10px; border-radius:6px; background:var(--bg-secondary); text-align:center}
.ip-kpi b{display:block; font-size:calc(20px * var(--font-scale,1))}
.ip-kpi span{font-size:calc(11px * var(--font-scale-hint,1)); color:var(--text-secondary)}
.ip-kpi.alerta{border-left:3px solid var(--color-danger,#c0392b)}
.ip-kpi.ojo{border-left:3px solid var(--color-warning,#e8a33d)}
.ip-obs{max-height:220px; overflow:auto; font-size:calc(12px * var(--font-scale,1)); margin-top:8px}
.ip-obs div{padding:3px 6px; border-bottom:1px solid rgba(127,127,127,.12)}
.ip-obs .e{color:#e8897e} .ip-obs .a{color:#e8c07e} .ip-obs .i{color:var(--text-secondary)}
.ip-tabla{width:100%; border-collapse:collapse; font-size:calc(12px * var(--font-scale,1))}
.ip-tabla th,.ip-tabla td{padding:4px 8px; text-align:left; border-bottom:1px solid rgba(127,127,127,.12)}
.ip-bloqueo{padding:10px 12px; border-radius:6px; background:rgba(192,57,43,.12);
  border-left:3px solid var(--color-danger,#c0392b); margin:10px 0; font-size:calc(12.5px * var(--font-scale,1))}
`

function _modal() {
  if (document.getElementById('modal-importar-plan')) return
  if (!document.getElementById('ip-css')) {
    const st = document.createElement('style'); st.id = 'ip-css'; st.textContent = CSS; document.head.appendChild(st)
  }
  const emps = (empresasDisponibles() || [])
  const trabajo = empresaTrabajoCtx()
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-importar-plan" class="modal" style="z-index:2400;">
    <div class="modal-content" style="width:min(96vw,1000px); max-width:min(96vw,1000px); max-height:calc(100vh - 48px); overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title">📥 Importar plan de cuentas</h3>
        <button class="modal-close" onclick="closeModal('modal-importar-plan')">&times;</button>
      </div>
      <div style="padding:14px 20px;">

        <div class="ip-paso" id="ip-p1">
          <h4>1 · El archivo</h4>
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            <input type="file" id="ip-file" accept=".xlsx,.xls,.csv">
            <button class="btn btn-secondary btn-small" id="ip-plantilla">📄 Descargar plantilla</button>
          </div>
          <div style="font-size:calc(11.5px * var(--font-scale-hint,1)); color:var(--text-secondary); margin-top:6px;">
            Necesita una fila de encabezados con <strong>Código</strong> y <strong>Nombre de la cuenta</strong>.
            También lee Moneda, Permitir conciliación, Aplica asiento de destino y sus
            Cuentas de destino Debe / Haber. Si tu archivo usa otros nombres de columna,
            abajo se empareja a mano: sirve para el plan de cualquier empresa.
          </div>
          <div id="ip-mapeo"></div>
          <div id="ip-lectura"></div>
        </div>

        <div class="ip-paso off" id="ip-p2">
          <h4>2 · A qué empresas</h4>
          <div class="ip-emp">${emps.map(e => `
            <label><input type="checkbox" class="ip-chk" value="${e.id}" ${e.id === trabajo ? 'checked' : ''}> ${esc(e.nombre_comercial || e.codigo)}</label>`).join('')}</div>
          <button class="btn btn-primary btn-small" id="ip-simular">🔍 Simular (no cambia nada)</button>
          <div id="ip-sim"></div>
        </div>

        <div class="ip-paso off" id="ip-p3">
          <h4>3 · Aplicar</h4>
          <div id="ip-confirm"></div>
        </div>

      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-importar-plan')">Cerrar</button>
      </div>
    </div>
  </div>`)

  document.getElementById('ip-plantilla').addEventListener('click', async () => {
    try { await descargarPlantillaPlan(); showToast('Plantilla descargada', 'success') }
    catch (e) { showToast('No se pudo generar la plantilla: ' + e.message, 'danger') }
  })

  document.getElementById('ip-file').addEventListener('change', (ev) => _leer(ev.target.files?.[0]))
  document.getElementById('ip-simular').addEventListener('click', _simular)
}

/** Lee el archivo; si no reconoce las columnas, pide emparejarlas a mano. */
async function _leer(f, mapaManual = null) {
    if (!f) return
    const caja = document.getElementById('ip-lectura')
    caja.innerHTML = '<p style="color:var(--text-secondary);">Leyendo…</p>'
    try {
      const r = await leerArchivoPlan(f, mapaManual)
      document.getElementById('ip-mapeo').innerHTML = ''
      const errores = r.observaciones.filter(o => o.tipo === 'error')
      caja.innerHTML = `
        <div class="ip-res">
          <div class="ip-kpi"><b>${r.filas.length}</b><span>cuentas válidas</span></div>
          <div class="ip-kpi"><b>${r.pares}</b><span>pares MN/ME</span></div>
          <div class="ip-kpi ${errores.length ? 'alerta' : ''}"><b>${errores.length}</b><span>filas descartadas</span></div>
          <div class="ip-kpi ${r.huerfanas.length ? 'ojo' : ''}"><b>${r.huerfanas.length}</b><span>sin cuenta padre</span></div>
        </div>
        <div class="ip-obs">${r.observaciones.map(o =>
          `<div class="${o.tipo[0]}">${o.tipo === 'error' ? '✕' : o.tipo === 'aviso' ? '⚠' : 'ℹ'} ${esc(o.msg)}</div>`).join('') ||
          '<div class="i">Sin observaciones: el archivo está limpio.</div>'}</div>`
      document.getElementById('ip-p2').classList.remove('off')
    } catch (e) {
      caja.innerHTML = ''
      document.getElementById('ip-p2').classList.add('off')
      if (e.encabezados) _pedirMapeo(f, e)
      else document.getElementById('ip-mapeo').innerHTML = `<p style="color:var(--color-danger);">${esc(e.message)}</p>`
    }
}

/**
 * Emparejado manual. Aparece solo cuando el archivo no usa encabezados
 * reconocibles — que es justo el caso de un cliente nuevo con su propio plan.
 */
function _pedirMapeo(file, err) {
  const sel = (campo, etiqueta, req) => `
    <div>
      <label style="font-size:calc(11.5px * var(--font-scale-hint,1)); color:var(--text-secondary);">
        ${esc(etiqueta)}${req ? ' *' : ''}</label>
      <select class="ip-map" data-campo="${campo}" style="width:100%;">
        <option value="">— ninguna —</option>
        ${err.encabezados.map(h => `<option value="${h.i}" ${err.mapa[campo] === h.i ? 'selected' : ''}>${esc(h.texto)}</option>`).join('')}
      </select>
    </div>`
  document.getElementById('ip-mapeo').innerHTML = `
    <div style="margin-top:10px; padding:10px 12px; border-radius:6px; background:var(--bg-secondary);
                border-left:3px solid var(--color-warning,#e8a33d);">
      <strong style="font-size:calc(12.5px * var(--font-scale,1));">No reconocí las columnas de este archivo.</strong>
      <div style="font-size:calc(11.5px * var(--font-scale-hint,1)); color:var(--text-secondary); margin-bottom:8px;">
        Dime cuál es cuál. Solo Código y Nombre son obligatorias.</div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:8px;">
        ${CAMPOS.map(c => sel(c.campo, c.etiqueta, c.requerido)).join('')}
      </div>
      <button class="btn btn-primary btn-small" id="ip-map-ok" style="margin-top:10px;">Leer con este emparejado</button>
    </div>`
  document.getElementById('ip-map-ok').addEventListener('click', () => {
    const mapa = {}
    document.querySelectorAll('.ip-map').forEach(s => { if (s.value !== '') mapa[s.dataset.campo] = parseInt(s.value) })
    if (mapa.codigo == null || mapa.nombre == null) { showToast('Código y Nombre son obligatorios', 'warning'); return }
    _leer(file, mapa)
  })
}

async function _simular() {
  const ids = [...document.querySelectorAll('.ip-chk:checked')].map(c => parseInt(c.value))
  if (!ids.length) { showToast('Marca al menos una empresa', 'warning'); return }
  const caja = document.getElementById('ip-sim')
  caja.innerHTML = '<p style="color:var(--text-secondary);">Comparando con lo que hay hoy…</p>'
  try {
    const sim = await simularImportacion(ids)
    const riesgo = sim.empresas.some(e => e.bajasDelMotor.length)
    caja.innerHTML = sim.empresas.map(e => `
      <div style="margin-top:12px;">
        <strong>${esc(e.empresa)}</strong>
        <span style="color:var(--text-secondary); font-size:calc(11.5px * var(--font-scale-hint,1));"> · hoy tiene ${e.totalActual} cuentas</span>
        <div class="ip-res">
          <div class="ip-kpi"><b>${e.nuevas.length}</b><span>se crean</span></div>
          <div class="ip-kpi"><b>${e.renombradas.length}</b><span>cambian de nombre</span></div>
          <div class="ip-kpi"><b>${e.iguales.length}</b><span>quedan igual</span></div>
          <div class="ip-kpi ${e.bajasConMovimiento.length ? 'ojo' : ''}"><b>${e.bajasConMovimiento.length}</b><span>se van CON movimientos</span></div>
          <div class="ip-kpi ${e.bajasDelMotor.length ? 'alerta' : ''}"><b>${e.bajasDelMotor.length}</b><span>las usa el motor</span></div>
          <div class="ip-kpi"><b>${e.bajasLimpias.length}</b><span>se van sin uso</span></div>
        </div>
        ${e.bajasDelMotor.length ? `
          <div class="ip-bloqueo">
            <strong>⛔ Estas cuentas están configuradas en el motor de asientos y el archivo no las trae.</strong>
            Si se desactivan, el próximo documento de esos módulos no va a encontrar a dónde asentar.
            Reapúntalas primero en Contabilidad → Configuración → Cuentas por defecto.
            <table class="ip-tabla" style="margin-top:8px;">
              <thead><tr><th>Código</th><th>Nombre</th><th>La usa</th></tr></thead>
              <tbody>${e.bajasDelMotor.slice(0, 40).map(c =>
                `<tr><td>${esc(c.codigo)}</td><td>${esc(c.nombre)}</td><td>${esc(c.usos.join(', '))}</td></tr>`).join('')}</tbody>
            </table>
          </div>` : ''}
        ${e.bajasConMovimiento.length ? `
          <details style="margin-top:6px;"><summary style="cursor:pointer; font-size:calc(12.5px * var(--font-scale,1));">
            ⚠ ${e.bajasConMovimiento.length} cuenta(s) con asientos que el archivo ya no trae — se desactivan, no se borran</summary>
            <table class="ip-tabla" style="margin-top:6px;">
              <thead><tr><th>Código</th><th>Nombre</th></tr></thead>
              <tbody>${e.bajasConMovimiento.slice(0, 60).map(c =>
                `<tr><td>${esc(c.codigo)}</td><td>${esc(c.nombre)}</td></tr>`).join('')}</tbody>
            </table>
          </details>` : ''}
      </div>`).join('')

    const p3 = document.getElementById('ip-p3')
    p3.classList.remove('off')
    document.getElementById('ip-confirm').innerHTML = `
      <label style="display:block; margin-bottom:6px; font-size:calc(12.5px * var(--font-scale,1));">
        <input type="checkbox" id="ip-desactivar" checked> Desactivar las cuentas que el archivo ya no trae
        <span style="color:var(--text-secondary);">(nunca se borran)</span></label>
      <label style="display:block; margin-bottom:10px; font-size:calc(12.5px * var(--font-scale,1));">
        <input type="checkbox" id="ip-agrupa" checked> Crear las cuentas de agrupación que falten</label>
      ${riesgo ? `<label style="display:block; margin-bottom:10px; color:#e8897e; font-size:calc(12.5px * var(--font-scale,1));">
        <input type="checkbox" id="ip-acepto"> Entiendo que hay cuentas del motor que van a quedar desactivadas y las voy a reapuntar</label>` : ''}
      <button class="btn btn-primary" id="ip-aplicar">💾 Aplicar al plan de cuentas</button>
      <div id="ip-informe" style="margin-top:10px;"></div>`
    document.getElementById('ip-aplicar').addEventListener('click', () => _aplicar(riesgo))
  } catch (e) {
    console.error('simular plan:', e)
    caja.innerHTML = `<p style="color:var(--color-danger);">${esc(e.message)}</p>`
  }
}

async function _aplicar(riesgo) {
  if (riesgo && !document.getElementById('ip-acepto')?.checked) {
    showToast('Marca la casilla de las cuentas del motor antes de aplicar', 'warning', 6000); return
  }
  if (!confirm('Se va a escribir en el plan de cuentas de las empresas marcadas.\n\nNinguna cuenta se borra: las que sobran quedan desactivadas.\n\n¿Aplicar?')) return
  const btn = document.getElementById('ip-aplicar'); btn.disabled = true
  try {
    const informe = await aplicarImportacion({
      desactivarAusentes: document.getElementById('ip-desactivar').checked,
      crearAgrupaciones: document.getElementById('ip-agrupa').checked
    })
    document.getElementById('ip-informe').innerHTML =
      `<div style="padding:10px 12px; border-radius:6px; background:rgba(46,160,67,.12); border-left:3px solid var(--color-success,#2ea043);">
         <strong>Listo.</strong><br>${informe.map(esc).join('<br>')}
         <br><br>Revisa el árbol del Plan de Cuentas y, si cambiaron códigos, reapunta las Cuentas por defecto.</div>`
    showToast('Plan de cuentas importado', 'success')
    const { invalidarCacheLibros } = await import('./libros-tributarios.js?v=23').catch(() => ({}))
    invalidarCacheLibros?.()
  } catch (e) {
    console.error('aplicar plan:', e)
    document.getElementById('ip-informe').innerHTML = `<p style="color:var(--color-danger);">${esc(e.message)}</p>`
    showToast('No se pudo completar: ' + e.message, 'danger', 8000)
  } finally { btn.disabled = false }
}

export function abrirImportadorPlanCuentas() {
  _modal()
  window.openModal('modal-importar-plan')
}
window.abrirImportadorPlanCuentas = abrirImportadorPlanCuentas
