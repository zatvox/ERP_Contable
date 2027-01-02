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
import { supabase, empresaTrabajoCtx, fromSinFiltro } from '../supabase-client.js?v=67'
import { empresasDisponibles, nombreEmpresa } from '../empresa.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { mostrarCarga, actualizarCarga, ocultarCarga } from '../animaciones/index.js?v=67'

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
    alias: ['aplica asiento de destino', 'asiento de destino', 'aplica destino', 'destino',
            'diario para destinos', 'diario de destinos'] },
  { campo: 'destinoDebe',  etiqueta: 'Cuenta de destino Debe', requerido: false,
    alias: ['cuenta de destino debe', 'cuentas de destino debe', 'destino debe', 'cuenta destino debe',
            'codigo al debe', 'código al debe', 'cod al debe'] },
  { campo: 'destinoHaber', etiqueta: 'Cuenta de destino Haber', requerido: false,
    alias: ['cuenta de destino haber', 'cuentas de destino haber', 'destino haber', 'cuenta destino haber',
            'codigo al haber', 'código al haber', 'cod al haber'] },
  // Las denominaciones de destino no se guardan: sirven para CONTRASTAR que el
  // código de destino apunta de verdad a la cuenta que el contador nombró. Sin
  // esto, un código mal tecleado apunta a otra cuenta real y nadie se entera.
  { campo: 'destinoDebeNom',  etiqueta: 'Denominación al Debe',  requerido: false,
    alias: ['denominacion al debe', 'denominación al debe', 'nombre al debe'] },
  { campo: 'destinoHaberNom', etiqueta: 'Denominación al Haber', requerido: false,
    alias: ['denominacion al haber', 'denominación al haber', 'nombre al haber'] },
  { campo: 'tipo',         etiqueta: 'Tipo',                   requerido: false,
    alias: ['tipo', 'tipo de cuenta', 'clase', 'type'] },
  { campo: 'categoria',    etiqueta: 'Categoría de elemento',  requerido: false,
    alias: ['categoria de elemento', 'categoría de elemento', 'categoria', 'categoría',
            'categoria de balance', 'categoría de balance'] },
  { campo: 'naturaleza',   etiqueta: 'Naturaleza',             requerido: false,
    alias: ['naturaleza', 'naturaleza de saldo', 'naturaleza del saldo', 'saldo'] },
  { campo: 'tercero',      etiqueta: 'Requiere tercero',       requerido: false,
    alias: ['requiere tercero', 'requiere terceros', 'exige tercero', 'tercero'] },
  { campo: 'imputable',    etiqueta: 'Imputable',              requerido: false,
    alias: ['imputable', 'es imputable', 'recibe asientos', 'movimiento'] },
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

/** ¿El archivo trae denominaciones de destino en alguna fila? */
const _tieneNomDestino = filas => filas.some(f => f.destinoDebeNom || f.destinoHaberNom)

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
                  : / MN $/.test(n) || / M N $/.test(n) ? 'PEN' : null
  let col = String(colMoneda || '').trim().toUpperCase() || null
  if (col === 'SOLES' || col === 'S/' || col === 'PEN' || col === 'MN') col = 'PEN'
  else if (['USD', 'DOLARES', 'DÓLARES', 'US$', 'ME'].includes(col)) col = 'USD'
  else if (col && col !== 'PEN' && col !== 'USD') col = col.slice(0, 3)
  return { moneda: col || porNombre, porNombre, col }
}

/** Quita el sufijo MN/ME para poder emparejar las dos caras de un par. */
const baseBimoneda = nombre => norm(nombre).replace(/\s+(MN|ME|M E|M N)$/, '').trim()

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
    const dDebe  = col(mapa.destinoDebe)  || null
    const dHaber = col(mapa.destinoHaber) || null

    // "Aplica destino" puede venir como Sí/No o como el NOMBRE DEL DIARIO
    // ("Destinos de cuentas de gasto"). Cualquier texto que no sea un "no"
    // cuenta como sí; y si no hay columna pero sí hay cuenta de destino, la
    // propia cuenta es la declaración.
    const crudoDestino = col(mapa.destino)
    const porColumna = mapa.destino != null
      ? (SI(crudoDestino) || !!(crudoDestino && !['no', 'n', 'false', '0'].includes(crudoDestino.toLowerCase())))
      : false
    // Tener cuenta de destino ES declararlo: si la columna quedó vacía pero la
    // fila dice a qué cuenta va, se respeta la cuenta y se avisa de la
    // contradicción, en vez de perder el destino en silencio.
    const destino = porColumna || !!(dDebe || dHaber)
    const destinoSoloPorCuenta = !porColumna && !!(dDebe || dHaber)

    const fila = {
      linea, codigo, nombre,
      moneda: mon.moneda,
      conciliacion: mapa.conciliacion != null ? SI(r[mapa.conciliacion]) : false,
      destino,
      destinoDebe:  dDebe,
      destinoHaber: dHaber,
      destinoDebeNom:  col(mapa.destinoDebeNom)  || null,
      destinoHaberNom: col(mapa.destinoHaberNom) || null,
      destinoSoloPorCuenta,
      padre:        col(mapa.padre) || null,
      tipoArchivo:  col(mapa.tipo),
      categoria:    col(mapa.categoria),
      naturaleza:   col(mapa.naturaleza),
      tercero:      mapa.tercero   != null ? SI(r[mapa.tercero])   : null,
      imputable:    mapa.imputable != null ? SI(r[mapa.imputable]) : null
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
  // ── La denominación de destino tiene que ser la de esa cuenta ────────────
  // Es la única validación que caza un código de destino BIEN FORMADO pero
  // equivocado: apunta a una cuenta que existe, así que la prueba de
  // "existe en el archivo" lo deja pasar, y el asiento de destino termina
  // cargando a otra cuenta real sin que nadie lo note.
  const porCodigo = new Map(filas.map(f => [f.codigo, f.nombre]))
  const desalineados = []   // el código apunta a OTRA cuenta: error
  const recortados = []     // el nombre está truncado o con un typo: solo aviso
  for (const f of filas) {
    for (const [lado, cod, nom] of [['Debe', f.destinoDebe, f.destinoDebeNom],
                                    ['Haber', f.destinoHaber, f.destinoHaberNom]]) {
      if (!cod || !nom || !porCodigo.has(cod)) continue
      const real = porCodigo.get(cod)
      const a = norm(real), b = norm(nom)
      if (a === b) continue
      // Un nombre cortado o con un dedazo sigue nombrando a la misma cuenta;
      // lo que delata un código equivocado es que no se parezcan en nada.
      const corto = a.startsWith(b) || b.startsWith(a)
      if (corto) recortados.push({ de: f.codigo, lado, cod, dice: nom, real })
      else desalineados.push({ de: f.codigo, lado, cod, dice: nom, real })
    }
  }
  if (recortados.length) {
    obs.push({ tipo: 'aviso',
      msg: `${recortados.length} denominación(es) de destino están escritas a medias respecto del nombre real de esa cuenta (ej. ${recortados[0].cod}: el archivo pone "${recortados[0].dice}" y la cuenta se llama "${recortados[0].real}"). El código apunta bien; solo conviene corregir el texto.` })
  }
  if (desalineados.length) {
    const agr = new Map()
    for (const d of desalineados) agr.set(d.cod, (agr.get(d.cod) || 0) + 1)
    const top = [...agr.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([c, n]) => `${c} (${n} cuenta${n > 1 ? 's' : ''})`).join(', ')
    obs.push({ tipo: 'error',
      msg: `${desalineados.length} cuenta(s) de destino tienen un código que NO corresponde a la denominación escrita al lado. Ej.: ${desalineados[0].de} manda el ${desalineados[0].lado} a ${desalineados[0].cod}, que el archivo nombra "${desalineados[0].dice}" pero en realidad es "${desalineados[0].real}". Los más repetidos: ${top}. Corrige los códigos antes de importar: existen, así que ninguna otra validación los detiene.` })
  }
  const sinNombreDestino = conDestino.filter(f => (f.destinoDebe && !f.destinoDebeNom) || (f.destinoHaber && !f.destinoHaberNom)).length
  if (sinNombreDestino && (_tieneNomDestino(filas))) {
    obs.push({ tipo: 'aviso',
      msg: `${sinNombreDestino} cuenta(s) traen el código de destino sin su denominación al lado, así que ese código no se pudo contrastar.` })
  }
  if (conDestino.length) {
    obs.push({ tipo: 'info', msg: `${conDestino.length} cuenta(s) con asiento de destino, ${conDestino.length - sinPar.length} con sus dos contrapartidas completas.` })
  }

  const soloPorCuenta = filas.filter(f => f.destinoSoloPorCuenta).length
  if (soloPorCuenta && mapa.destino != null) {
    obs.push({ tipo: 'aviso',
      msg: `${soloPorCuenta} cuenta(s) traen cuenta de destino pero dejaron vacía la columna que lo activa. Se toman como que sí aplican destino, porque la cuenta está declarada; si alguna no debía espejarse, bórrale la cuenta de destino.` })
  }

  const sinMoneda = filas.filter(f => !f.moneda).length
  if (sinMoneda) {
    obs.push({ tipo: 'info',
      msg: `${sinMoneda} cuenta(s) no declaran moneda y quedan en soles. Es lo normal: la columna Moneda solo se llena en las cuentas que de verdad se llevan en dos monedas.` })
  }

  // ── Huérfanas: una cuenta de 7 dígitos debería colgar de la de 5 ──────────
  const codigos = new Set(filas.map(f => f.codigo))
  const huerfanas = filas.filter(f => f.codigo.length > 2 && !f.padre
    && !codigos.has(f.codigo.slice(0, f.codigo.length - 1)))
  if (huerfanas.length) {
    obs.push({ tipo: 'aviso',
      msg: `${huerfanas.length} cuenta(s) no tienen en el archivo su cuenta de agrupación inmediata (ej. ${huerfanas.slice(0, 3).map(f => f.codigo).join(', ')}). El importador las cuelga del ancestro más cercano que sí exista, para que el árbol no quede colgando.` })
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

/**
 * Carga el plan YA SANEADO desde el modo revisión, en vez de leer un Excel.
 *
 * Es la misma estructura que deja leerArchivoPlan, así que de acá para abajo
 * (simular, aplicar) el importador no se entera de dónde vino. La diferencia
 * que importa es que estas filas ya pasaron por las validaciones del visor:
 * no hay duplicados, ni destinos rotos, ni niveles faltantes.
 */
export function cargarDesdeRevision(filasRevision, etiqueta = 'plan revisado') {
  if (!filasRevision?.length) throw new Error('La revisión está vacía.')

  const filas = filasRevision.map((r, i) => ({
    linea: r.fila ?? i + 2,
    codigo: String(r.codigo).trim(),
    nombre: String(r.nombre || '').trim(),
    moneda: r.moneda || null,
    conciliacion: false,
    destino: !!(r.cuenta_destino_debe || r.cuenta_destino_haber),
    destinoDebe:  r.cuenta_destino_debe  || null,
    destinoHaber: r.cuenta_destino_haber || null,
    destinoDebeNom:  r.denominacion_debe  || null,
    destinoHaberNom: r.denominacion_haber || null,
    // La jerarquía va declarada, no deducida: es lo que se saneó en el visor.
    padre: r.codigo_padre || null,
    nivel: r.nivel || String(r.codigo).trim().length,
    tipoArchivo: r.tipo || '',
    categoria: r.categoria_elemento || '',
    naturaleza: '',
    tercero: null,
    imputable: null
  }))

  // Con el padre declarado no debería quedar ninguna huérfana, pero se calcula
  // igual: si quedara una, el importador crea su agrupación como siempre.
  const codigos = new Set(filas.map(f => f.codigo))
  const huerfanas = filas.filter(f => f.codigo.length > 2 && !f.padre && !codigos.has(f.codigo.slice(0, -1)))

  const mn = filas.filter(f => f.moneda === 'PEN'), me = filas.filter(f => f.moneda === 'USD')
  const bme = new Map(me.map(f => [baseBimoneda(f.nombre), f]))
  let pares = 0
  for (const f of mn) { const g = bme.get(baseBimoneda(f.nombre)); if (g) { f.parUsd = g.codigo; pares++ } }

  _archivo = {
    filas, huerfanas, pares, nombreArchivo: etiqueta, desdeRevision: true,
    observaciones: [{ tipo: 'info',
      msg: `${filas.length} cuentas que vienen del modo revisión, ya saneadas. ` +
           'La jerarquía se toma de la columna Padre, no del largo del código.' }]
  }
  _sim = null
  return _archivo
}

// ════════════════════════════════════════════════════════════════════════════
// 2 · SIMULACIÓN — la comparativa contra lo que hay hoy
// ════════════════════════════════════════════════════════════════════════════

async function _cuentasDe(empresaId) {
  // Se piden primero las columnas de destino; si el SQL 209 todavía no corrió
  // la consulta falla y se reintenta sin ellas, para no bloquear el importador.
  // fromSinFiltro, NO supabase.from: el from() normal le suma el filtro de la
  // empresa ACTIVA del switch. Importando a varias empresas a la vez, una que
  // no esté marcada en el switch devolvía 0 cuentas y la simulación decía que
  // estaba vacía — con lo que todo salía como "se crean" y nada como "se van".
  let { data, error } = await fromSinFiltro('plan_cuentas')
    .select('id, codigo, nombre, moneda, activo, empresa_id, aplica_destino, cuenta_destino_debe, cuenta_destino_haber')
    .eq('empresa_id', empresaId)
  if (error) {
    console.warn('plan_cuentas sin columnas de destino (falta el SQL 209):', error.message)
    const r = await fromSinFiltro('plan_cuentas')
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
    const { data, error } = await fromSinFiltro('journal_entry_lines')
      .select('account_id').in('account_id', ids.slice(i, i + 300))
    if (error) { console.warn('movimientos:', error.message); continue }
    for (const l of (data || [])) con.add(l.account_id)
  }
  return con
}

/** Cuentas que el motor de asientos tiene configuradas (config_cuentas). */
async function _cuentasDelMotor(empresaId) {
  try {
    const { data, error } = await fromSinFiltro('config_cuentas')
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
/**
 * Clasifica una cuenta. El elemento del PCGE da el valor por DEFECTO, pero si
 * el archivo del contador declara Tipo, Categoría o Naturaleza, manda el
 * archivo: deducir del elemento invierte el signo de las contra-cuentas
 * (19x deterioro, 29x desvalorización, 36x y 39x depreciación acumulada son
 * ACREEDORAS dentro de elementos deudores) y eso descuadra el Balance de
 * Comprobación y los estados financieros.
 *
 * `codigos` es el conjunto de códigos del archivo: con él el padre se busca
 * recortando un dígito a la vez, para que el árbol encadene 2→3→4→5→6 en vez
 * de saltar siempre al de 5 o al de 2 dígitos.
 */
function _clasificar(codigo, nombre, fila = null, codigos = null) {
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
  let [tipo, categoria, naturaleza] = porElemento[el] || ['Otro', 'Balance', 'deudor']

  // Lo que diga el archivo pisa a lo deducido.
  if (fila?.tipoArchivo)  tipo = fila.tipoArchivo
  if (fila?.categoria)    categoria = fila.categoria
  if (fila?.naturaleza) {
    const n = norm(fila.naturaleza)
    if (n.startsWith('ACREED') || n === 'HABER') naturaleza = 'acreedor'
    else if (n.startsWith('DEUD') || n === 'DEBE') naturaleza = 'deudor'
    else naturaleza = fila.naturaleza.toLowerCase()
  }

  // Padre: el ancestro más cercano que exista de verdad en el archivo.
  let padre = fila?.padre || null
  if (!padre && codigo.length > 2) {
    if (codigos) {
      for (let n = codigo.length - 1; n >= 2; n--) {
        const cand = codigo.slice(0, n)
        if (codigos.has(cand)) { padre = cand; break }
      }
    } else {
      padre = codigo.slice(0, codigo.length - 1)
    }
  }

  return {
    tipo, categoria_balance: categoria, naturaleza_saldo: naturaleza,
    nivel: Math.min(codigo.length, 9),
    codigo_padre: padre,
    grupo_reporte: tipo, subgrupo: codigo.slice(0, 2), subgrupo_fino: codigo.slice(0, Math.min(4, codigo.length))
  }
}

/** Todos los códigos del archivo cargado, para resolver padres. */
const _codigosArchivo = () => new Set((_archivo?.filas || []).map(f => f.codigo))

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
        // Se crea la cadena completa de agrupaciones que falte, no solo la de
        // 5 dígitos: con un plan de 2 a 6 dígitos el árbol se corta en cualquier
        // nivel y una cuenta sin padre no aparece en los reportes jerárquicos.
        const delArchivo = _codigosArchivo()
        const yaHay = new Set([...aCrear.map(f => f.codigo), ...emp.existentes || []])
        for (const h of _archivo.huerfanas) {
          for (let n = h.codigo.length - 1; n >= 2; n--) {
            const padre = h.codigo.slice(0, n)
            if (delArchivo.has(padre) || yaHay.has(padre)) break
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
          saldo_debe: 0, saldo_haber: 0, activo: true,
          ..._clasificar(f.codigo, f.nombre, f, _codigosArchivo())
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

  // Las 5 primeras columnas son la estructura; las 4 de destino son el espejo
  // a la clase 9; las 4 últimas son las que el sistema necesita para trabajar
  // solo (validar el tercero del PLE, abrir el conciliador, bloquear el
  // asiento contra una agrupación y no invertir el signo de las contra-cuentas).
  const COLS = [
    'Código', 'Nivel', 'Padre', 'Nombre de la cuenta', 'Moneda', 'Tipo', 'Categoría de elemento',
    'Diario para destinos', 'Código al Debe', 'Denominación al Debe',
    'Código al Haber', 'Denominación al Haber',
    'Naturaleza', 'Imputable', 'Requiere tercero', 'Permitir conciliación'
  ]
  const F = (...v) => Object.fromEntries(COLS.map((c, i) => [c, v[i] ?? '']))

  // Los 9 elementos del PCGE van SIEMPRE: son el nivel 1 del árbol y de ellos
  // cuelgan las cuentas de 2 dígitos. Sin ellos el plan no tiene raíz.
  const ELEMENTOS = [
    ['1', 'ACTIVO DISPONIBLE Y EXIGIBLE'],
    ['2', 'ACTIVO REALIZABLE'],
    ['3', 'ACTIVO INMOVILIZADO'],
    ['4', 'PASIVO'],
    ['5', 'PATRIMONIO'],
    ['6', 'GASTOS POR NATURALEZA'],
    ['7', 'INGRESOS POR NATURALEZA'],
    ['8', 'SALDOS INTERMEDIARIOS DE GESTIÓN Y DETERMINACIÓN DEL RESULTADO DEL EJERCICIO'],
    ['9', 'GASTOS POR CATEGORÍA']
  ]
  const ejemplo = [
    ...ELEMENTOS.map(([c, n]) => F(c, 1, '', n, '', '', 'Balance',
      '', '', '', '', '', '', 'No', 'No', 'No')),
    F('10',     2, '1',     'EFECTIVO Y EQUIVALENTES DE EFECTIVO', '',    'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'No', 'No', 'No'),
    F('101',    3, '10',    'CAJA',                                 '',    'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'No', 'No', 'No'),
    F('1011',   4, '101',   'CAJA',                                 '',    'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'No', 'No', 'No'),
    F('10111',  5, '1011',  'CAJA',                                 '',    'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'No', 'No', 'No'),
    F('101111', 6, '10111', 'CAJA M.N.',                            'PEN', 'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'Sí', 'No', 'Sí'),
    F('101112', 6, '10111', 'CAJA M.E.',                            'USD', 'Banco y efectivo', 'Balance',
      '', '', '', '', '', 'Deudora',   'Sí', 'No', 'Sí'),
    F('391311', 6, '39131', 'DEPRECIACIÓN ACUMULADA - EDIFICACIONES', '',  'Depreciación', 'Balance',
      '', '', '', '', '', 'Acreedora', 'Sí', 'No', 'No'),
    F('621111', 6, '62111', 'SUELDOS Y SALARIOS',                   '',    'Gastos', 'Naturaleza y Función',
      'Destinos de cuentas de gasto', '911101', 'SUELDOS', '791111', 'CARGAS IMPUTABLES A CUENTAS DE COSTOS Y GASTOS',
      'Deudora', 'Sí', 'No', 'No')
  ]
  const ws = XLSX.utils.json_to_sheet(ejemplo, { header: COLS })
  ws['!cols'] = [{ wch: 11 }, { wch: 7 }, { wch: 10 }, { wch: 50 }, { wch: 8 }, { wch: 19 }, { wch: 21 },
                 { wch: 28 }, { wch: 14 }, { wch: 34 }, { wch: 14 }, { wch: 34 },
                 { wch: 12 }, { wch: 11 }, { wch: 16 }, { wch: 20 }]
  XLSX.utils.book_append_sheet(wb, ws, 'PLAN')

  const ins = [
    ['PLANTILLA DEL PLAN DE CUENTAS'],
    [''],
    ['Llena la hoja PLAN con todas las cuentas, una fila por cuenta, incluidas las de agrupación.'],
    ['La primera fila son los encabezados: no la borres ni cambies su orden.'],
    [''],
    ['LA JERARQUÍA: LOS 9 ELEMENTOS Y LA COLUMNA PADRE'],
    ['El plan arranca en los 9 elementos del PCGE, que van como cuentas de UN dígito:'],
    ['1 ACTIVO DISPONIBLE Y EXIGIBLE · 2 ACTIVO REALIZABLE · 3 ACTIVO INMOVILIZADO · 4 PASIVO · 5 PATRIMONIO'],
    ['6 GASTOS POR NATURALEZA · 7 INGRESOS POR NATURALEZA · 8 SALDOS INTERMEDIARIOS DE GESTIÓN Y DETERMINACIÓN DEL RESULTADO DEL EJERCICIO · 9 GASTOS POR CATEGORÍA'],
    [''],
    ['De ahí baja un nivel por vez y CADA cuenta dice de quién cuelga en la columna Padre:'],
    ['1 → 10 → 101 → 1011 → 10111 → 101111'],
    [''],
    ['No puede faltar un nivel en el medio. Si existen 68 y 6891 pero no existe 689, ese tramo'],
    ['queda sin agrupación y nadie suma su subtotal: hay que crear 689.'],
    [''],
    ['COLUMNA', 'OBLIGATORIA', 'QUÉ VA', 'PARA QUÉ LA USA EL SISTEMA'],

    ['Código', 'Sí', 'Solo dígitos, de 1 a 9. Los 9 elementos son de 1 dígito; de ahí para abajo, un dígito por nivel.',
     'Arma el árbol del plan y el orden de todos los reportes.'],
    ['Nivel', 'No', 'Cuántos dígitos tiene el código. Si se deja vacío se deduce solo.',
     'Permite plegar y desplegar el árbol por nivel.'],
    ['Padre', 'Sí, salvo los elementos', 'El código de la cuenta de la que cuelga, un nivel más arriba. Solo las de 1 dígito van sin padre.',
     'Es la jerarquía REAL. No se deduce del código: la clase 9 usa correlativo de 2 dígitos (9111 + 01 = 911101) y ahí el prefijo no sirve como padre.'],
    ['Nombre de la cuenta', 'Sí', 'Cómo se llama. Si la misma cuenta se lleva en dos monedas, termina el nombre en M.N. o M.E.',
     'Es lo que se ve en los selectores y en el Libro Diario.'],
    ['Moneda', 'No', 'PEN o USD. Llénala SOLO en las cuentas que de verdad se llevan en dos monedas (normalmente elementos 1 y 4). El resto se asume PEN.',
     'Empareja la cara MN con la ME para que el motor mande cada documento a la cuenta de su moneda sin preguntar.'],
    ['Tipo', 'No', 'Banco y efectivo · Por cobrar · Por pagar · Activos circulantes · Activos fijos · Depreciación · Capital · Gastos · Costo de ingresos · Ingreso · Otro ingreso · Prepagos · Pasivos circulantes · Fuera de balance.',
     'Agrupa las cuentas en el Balance y el Estado de Resultados.'],
    ['Categoría de elemento', 'No', 'Balance · Naturaleza · Función · Naturaleza y Función · Ninguno.',
     'Decide en qué libro y en qué columna del PLE entra cada cuenta.'],

    [''],
    ['ASIENTO DE DESTINO (el espejo de la clase 9)'],
    ['Diario para destinos', 'No', 'El nombre del diario, o simplemente Sí. Vacío = esta cuenta no se espeja.',
     'Enciende el asiento de destino automático para esa cuenta.'],
    ['Código al Debe', 'No', 'El código EXACTO de la cuenta de clase 9 que recibe el cargo.',
     'Es la cuenta que se carga en el asiento de destino.'],
    ['Denominación al Debe', 'No', 'El nombre de esa misma cuenta, copiado tal cual del plan.',
     'CONTROL: el importador compara el nombre contra el código. Si no coinciden, avisa. Es lo único que caza un código bien escrito pero equivocado — ese código existe, así que ninguna otra revisión lo detiene.'],
    ['Código al Haber', 'No', 'Normalmente la 79 de cargas imputables.',
     'Es la cuenta que se abona en el asiento de destino.'],
    ['Denominación al Haber', 'No', 'El nombre de esa cuenta, copiado tal cual.',
     'Mismo control que la denominación al Debe.'],

    [''],
    ['LAS QUE HACEN QUE EL SISTEMA TRABAJE SOLO'],
    ['Naturaleza', 'Recomendada', 'Deudora o Acreedora.',
     'No se puede deducir del elemento: las contra-cuentas (19x deterioro, 29x desvalorización, 36x y 39x depreciación y amortización acumuladas) son ACREEDORAS dentro de elementos deudores. Sin esta columna el Balance de Comprobación las suma con el signo cambiado.'],
    ['Imputable', 'Recomendada', 'Sí en las cuentas que reciben asientos; No en las de agrupación.',
     'Deducirlo por el largo del código falla en cuanto el plan mezcla niveles. Sin esto alguien puede asentar contra una cuenta de agrupación y el reporte jerárquico deja de cuadrar con sus propias líneas.'],
    ['Requiere tercero', 'Recomendada', 'Sí en cuentas por cobrar y por pagar; No en el resto.',
     'El PLE de los libros 5.1, 8.1 y 14.1 exige RUC y razón social en las líneas de esas cuentas. Con esta columna el sistema bloquea el asiento incompleto al grabarlo, en vez de que SUNAT rechace el archivo al declarar.'],
    ['Permitir conciliación', 'No', 'Sí en bancos, caja y cuentas por cobrar y pagar.',
     'Define qué cuentas entran al conciliador bancario de Tesorería.'],


    [''],
    ['SI TU ARCHIVO USA OTROS NOMBRES DE COLUMNA'],
    ['No hay problema: al cargarlo, el importador muestra qué columna entendió como qué,'],
    ['y puedes corregir el emparejado a mano antes de continuar.'],
    [''],
    ['LO QUE EL IMPORTADOR REVISA ANTES DE ESCRIBIR NADA'],
    ['· Que estén los 9 elementos de 1 dígito y que cada cuenta de 2 dígitos cuelgue del suyo'],
    ['· Que entre una cuenta y su padre no falte ningún nivel'],
    ['· Códigos repetidos'],
    ['· Códigos con caracteres que no son dígitos'],
    ['· Códigos que invaden el espacio de otro grupo (el correlativo se desbordó)'],
    ['· Cuentas de destino que no existen en el propio archivo'],
    ['· Códigos de destino cuya denominación no corresponde a esa cuenta'],
    ['· Cuentas que marcan destino sin decir a qué cuenta va el Debe y el Haber'],
    ['· Moneda de la columna que contradice el sufijo del nombre'],
    ['· Pares M.N./M.E. incompletos'],
    ['· Cuentas en uso por el motor de asientos que el archivo ya no trae'],
    [''],
    ['NADA SE BORRA. Una cuenta que el archivo ya no trae se DESACTIVA, nunca se elimina:'],
    ['borrarla rompería los asientos que la referencian y no habría vuelta atrás.']
  ]
  const wsi = XLSX.utils.aoa_to_sheet(ins)
  wsi['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 68 }, { wch: 92 }]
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
          <h4 id="ip-p1-tit">1 · El archivo</h4>
          <div id="ip-origen">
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
    const { invalidarCacheLibros } = await import('./libros-tributarios.js?v=67').catch(() => ({}))
    invalidarCacheLibros?.()
  } catch (e) {
    console.error('aplicar plan:', e)
    document.getElementById('ip-informe').innerHTML = `<p style="color:var(--color-danger);">${esc(e.message)}</p>`
    showToast('No se pudo completar: ' + e.message, 'danger', 8000)
  } finally { btn.disabled = false }
}

/**
 * @param {object} [opts]
 * @param {{filas:Array, etiqueta:string}} [opts.revision] abre el importador con
 *        el plan ya saneado cargado, saltándose el paso de elegir archivo.
 */
export function abrirImportadorPlanCuentas(opts = {}) {
  _modal()
  window.openModal('modal-importar-plan')

  if (!opts.revision) return
  try {
    const r = cargarDesdeRevision(opts.revision.filas, opts.revision.etiqueta)
    // El plan ya está: se esconde lo de elegir archivo, pero NO el paso entero,
    // porque el resumen de lo cargado vive adentro.
    const orig = document.getElementById('ip-origen'); if (orig) orig.style.display = 'none'
    const tit = document.getElementById('ip-p1-tit')
    if (tit) tit.textContent = `1 · ${opts.revision.etiqueta || 'Plan revisado'}`
    const caja = document.getElementById('ip-lectura')
    if (caja) caja.innerHTML = `
      <div class="ip-res">
        <div class="ip-kpi"><b>${r.filas.length}</b><span>cuentas saneadas</span></div>
        <div class="ip-kpi"><b>${r.pares}</b><span>pares MN/ME</span></div>
        <div class="ip-kpi"><b>0</b><span>observaciones</span></div>
      </div>
      <div class="ip-obs"><div class="i">ℹ ${esc(r.observaciones[0].msg)}</div></div>`
    document.getElementById('ip-p2')?.classList.remove('off')
  } catch (e) {
    const caja = document.getElementById('ip-lectura')
    if (caja) caja.innerHTML = `<p style="color:var(--color-danger);">${esc(e.message)}</p>`
  }
}
window.abrirImportadorPlanCuentas = abrirImportadorPlanCuentas
