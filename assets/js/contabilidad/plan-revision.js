// ============================================================================
// contabilidad/plan-revision.js — MODO REVISIÓN DEL PLAN DE CUENTAS
// (2026-12-29)
// ----------------------------------------------------------------------------
// Paso previo obligatorio antes de que un plan de cuentas se vuelva oficial.
// El Excel entra a plan_cuentas_revision (SQL 236), se sanea acá como si fuera
// una hoja de cálculo, y recién cuando NO QUEDA NINGUNA OBSERVACIÓN se habilita
// aplicarlo a plan_cuentas con el importador.
//
// POR QUÉ UNA TABLA APARTE
//   plan_cuentas tiene índice único (empresa_id, codigo). Un código repetido no
//   puede entrar: una de las dos filas se perdería en silencio y nunca se vería
//   para corregirla. Acá el código NO es único, a propósito.
//
// REGLAS DURAS
//   1. NO TOCA plan_cuentas. Mientras hay observaciones, el plan oficial sigue
//      intacto. Lo único que escribe es plan_cuentas_revision.
//   2. TODA EDICIÓN PIDE CONFIRMACIÓN y pasa antes por las validaciones del
//      campo. Si la validación falla, no se guarda.
//   3. NO SE PUEDE CONCILIAR CON OBSERVACIONES ABIERTAS. El botón de aplicar
//      queda bloqueado y dice cuántas faltan.
//   4. EL ÁRBOL SE ARMA POR codigo_padre, no por el largo del código. Es lo que
//      permite que la clase 9 (correlativo de 2 y 3 dígitos) cuelgue bien.
// ============================================================================
import { supabase, empresaTrabajoCtx, fromSinFiltro } from '../supabase-client.js?v=67'
import { empresasDisponibles } from '../empresa.js?v=67'
import { showToast } from '../helpers.js?v=67'
import { mostrarCarga, actualizarCarga, ocultarCarga } from '../animaciones/index.js?v=67'
import { mapearColumnas, abrirImportadorPlanCuentas } from './importar-plan.js?v=67'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const norm = s => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

let _filas = []          // lo que hay hoy en revisión, para la empresa elegida
let _empresaId = null
let _obs = []            // observaciones recalculadas
// El botón de nivel dice hasta dónde abrir por defecto; las flechas mandan
// sobre eso. Por eso hacen falta DOS conjuntos: lo que se cerró a mano aunque
// el nivel lo abriría, y lo que se abrió a mano aunque el nivel lo cerraría.
// Con uno solo, la flecha de una cuenta por debajo del nivel elegido no podía
// abrirse nunca.
/**
 * Los 9 elementos del PCGE. El plan tiene que traerlos como cuentas de 1 dígito
 * para que el árbol tenga su nivel 1 y las cuentas de 2 dígitos se agrupen.
 * Acá solo se usan para explicar la observación: las filas las trae el archivo,
 * el sistema no las inventa.
 */
export const ELEMENTOS_PCGE = {
  '1': 'ACTIVO DISPONIBLE Y EXIGIBLE',
  '2': 'ACTIVO REALIZABLE',
  '3': 'ACTIVO INMOVILIZADO',
  '4': 'PASIVO',
  '5': 'PATRIMONIO',
  '6': 'GASTOS POR NATURALEZA',
  '7': 'INGRESOS POR NATURALEZA',
  '8': 'SALDOS INTERMEDIARIOS DE GESTIÓN Y DETERMINACIÓN DEL RESULTADO DEL EJERCICIO',
  '9': 'GASTOS POR CATEGORÍA'
}

/**
 * Las clases de dos dígitos del PCGE. Solo se usan para rotular las carpetas
 * que el árbol crea cuando el plan no trae la cuenta de agrupación — el plan
 * viejo tiene la 10411 pero no la 10, así que sin esto se leería "grupo 10".
 */
export const CLASES_PCGE = {
  '10': 'EFECTIVO Y EQUIVALENTES DE EFECTIVO',
  '11': 'INVERSIONES FINANCIERAS',
  '12': 'CUENTAS POR COBRAR COMERCIALES - TERCEROS',
  '13': 'CUENTAS POR COBRAR COMERCIALES - RELACIONADAS',
  '14': 'CUENTAS POR COBRAR AL PERSONAL, A LOS ACCIONISTAS (SOCIOS) Y DIRECTORES',
  '16': 'CUENTAS POR COBRAR DIVERSAS - TERCEROS',
  '17': 'CUENTAS POR COBRAR DIVERSAS - RELACIONADAS',
  '18': 'SERVICIOS Y OTROS CONTRATADOS POR ANTICIPADO',
  '19': 'ESTIMACIÓN DE CUENTAS DE COBRANZA DUDOSA',
  '20': 'MERCADERÍAS',
  '21': 'PRODUCTOS TERMINADOS',
  '22': 'SUBPRODUCTOS, DESECHOS Y DESPERDICIOS',
  '23': 'PRODUCTOS EN PROCESO',
  '24': 'MATERIAS PRIMAS',
  '25': 'MATERIALES AUXILIARES, SUMINISTROS Y REPUESTOS',
  '26': 'ENVASES Y EMBALAJES',
  '27': 'ACTIVOS NO CORRIENTES MANTENIDOS PARA LA VENTA',
  '28': 'EXISTENCIAS POR RECIBIR',
  '29': 'DESVALORIZACIÓN DE EXISTENCIAS',
  '30': 'INVERSIONES MOBILIARIAS',
  '31': 'INVERSIONES INMOBILIARIAS',
  '32': 'ACTIVOS ADQUIRIDOS EN ARRENDAMIENTO FINANCIERO',
  '33': 'PROPIEDAD, PLANTA Y EQUIPO',
  '34': 'INTANGIBLES',
  '35': 'ACTIVOS BIOLÓGICOS',
  '36': 'DESVALORIZACIÓN DE ACTIVO INMOVILIZADO',
  '37': 'ACTIVO DIFERIDO',
  '38': 'OTROS ACTIVOS',
  '39': 'DEPRECIACIÓN, AMORTIZACIÓN Y AGOTAMIENTO ACUMULADOS',
  '40': 'TRIBUTOS, CONTRAPRESTACIONES Y APORTES AL SISTEMA DE PENSIONES Y DE SALUD POR PAGAR',
  '41': 'REMUNERACIONES Y PARTICIPACIONES POR PAGAR',
  '42': 'CUENTAS POR PAGAR COMERCIALES - TERCEROS',
  '43': 'CUENTAS POR PAGAR COMERCIALES - RELACIONADAS',
  '44': 'CUENTAS POR PAGAR A LOS ACCIONISTAS (SOCIOS), DIRECTORES Y GERENTES',
  '45': 'OBLIGACIONES FINANCIERAS',
  '46': 'CUENTAS POR PAGAR DIVERSAS - TERCEROS',
  '47': 'CUENTAS POR PAGAR DIVERSAS - RELACIONADAS',
  '48': 'PROVISIONES',
  '49': 'PASIVO DIFERIDO',
  '50': 'CAPITAL',
  '51': 'ACCIONES DE INVERSIÓN',
  '52': 'CAPITAL ADICIONAL',
  '56': 'RESULTADOS NO REALIZADOS',
  '57': 'EXCEDENTE DE REVALUACIÓN',
  '58': 'RESERVAS',
  '59': 'RESULTADOS ACUMULADOS',
  '60': 'COMPRAS',
  '61': 'VARIACIÓN DE INVENTARIOS',
  '62': 'GASTOS DE PERSONAL, DIRECTORES Y GERENTES',
  '63': 'GASTOS DE SERVICIOS PRESTADOS POR TERCEROS',
  '64': 'GASTOS POR TRIBUTOS',
  '65': 'OTROS GASTOS DE GESTIÓN',
  '66': 'PÉRDIDA POR MEDICIÓN DE ACTIVOS NO FINANCIEROS AL VALOR RAZONABLE',
  '67': 'GASTOS FINANCIEROS',
  '68': 'VALUACIÓN Y DETERIORO DE ACTIVOS Y PROVISIONES',
  '69': 'COSTO DE VENTAS',
  '70': 'VENTAS',
  '71': 'VARIACIÓN DE LA PRODUCCIÓN ALMACENADA',
  '72': 'PRODUCCIÓN DE ACTIVO INMOVILIZADO',
  '73': 'DESCUENTOS, REBAJAS Y BONIFICACIONES OBTENIDOS',
  '74': 'DESCUENTOS, REBAJAS Y BONIFICACIONES CONCEDIDOS',
  '75': 'OTROS INGRESOS DE GESTIÓN',
  '76': 'GANANCIA POR MEDICIÓN DE ACTIVOS NO FINANCIEROS AL VALOR RAZONABLE',
  '77': 'INGRESOS FINANCIEROS',
  '78': 'CARGAS CUBIERTAS POR PROVISIONES',
  '79': 'CARGAS IMPUTABLES A CUENTAS DE COSTOS Y GASTOS',
  '80': 'MARGEN COMERCIAL',
  '81': 'PRODUCCIÓN DEL EJERCICIO',
  '82': 'VALOR AGREGADO',
  '83': 'EXCEDENTE BRUTO (INSUFICIENCIA BRUTA) DE EXPLOTACIÓN',
  '84': 'RESULTADO DE EXPLOTACIÓN',
  '85': 'RESULTADO ANTES DE PARTICIPACIONES E IMPUESTOS',
  '87': 'PARTICIPACIONES DE LOS TRABAJADORES',
  '88': 'IMPUESTO A LA RENTA',
  '89': 'DETERMINACIÓN DEL RESULTADO DEL EJERCICIO'
}

let _colapsados = new Set()
let _abiertos = new Set()
// Filtro por ELEMENTO del PCGE (el primer dígito del código): vacío = todos.
// Oculta ramas enteras — marcar 1 y 2 deja el árbol completo del activo
// disponible y del realizable, y esconde del 3 al 9 con todas sus cuentas.
// No confundir con el chip "mostrar hasta el nivel N" de la barra, que regula
// la profundidad a la que se abre el árbol, no qué ramas existen.
let _elemFiltro = new Set()
let _ro = false          // modo solo lectura: el plan oficial

/** ¿Esta cuenta muestra a sus hijos? */
function _expandido(id, nivel, nivelApertura) {
  if (_abiertos.has(id)) return true
  if (_colapsados.has(id)) return false
  return nivel < nivelApertura
}

// ════════════════════════════════════════════════════════════════════════════
// 1 · LAS VALIDACIONES
// ────────────────────────────────────────────────────────────────────────────
// Cada una devuelve observaciones {tipo, gravedad, codigo, id, msg, campo}.
// gravedad 'bloquea' impide conciliar; 'avisa' no.
// ════════════════════════════════════════════════════════════════════════════

export const REGLAS = [
  { id:'codigo_vacio',       etiqueta:'Código vacío o no numérico',          gravedad:'bloquea' },
  { id:'nombre_vacio',       etiqueta:'Cuenta sin nombre',                   gravedad:'bloquea' },
  { id:'codigo_duplicado',   etiqueta:'Código repetido',                     gravedad:'bloquea' },
  { id:'invade_grupo',       etiqueta:'El código invade otro grupo',         gravedad:'bloquea' },
  { id:'padre_inexistente',  etiqueta:'El padre no existe en el plan',       gravedad:'bloquea' },
  { id:'sin_padre',          etiqueta:'Cuenta sin padre',                    gravedad:'bloquea' },
  { id:'falta_elemento',     etiqueta:'Falta el elemento de 1 dígito',       gravedad:'bloquea' },
  { id:'salto_de_nivel',     etiqueta:'Falta el nivel intermedio',           gravedad:'bloquea' },
  { id:'destino_inexistente',etiqueta:'Cuenta de destino que no existe',     gravedad:'bloquea' },
  { id:'destino_desalineado',etiqueta:'El destino apunta a otra cuenta',     gravedad:'bloquea' },
  { id:'debe_sin_haber',     etiqueta:'Tiene Debe pero no Haber',            gravedad:'bloquea' },
  { id:'haber_sin_debe',     etiqueta:'Tiene Haber pero no Debe',            gravedad:'bloquea' },
  { id:'nivel_incoherente',  etiqueta:'El nivel no coincide con el código',  gravedad:'avisa'   },
  { id:'destino_sin_nombre', etiqueta:'Destino sin denominación al lado',    gravedad:'avisa'   },
  { id:'nombre_recortado',   etiqueta:'Denominación de destino a medias',    gravedad:'avisa'   }
]
const GRAVEDAD = Object.fromEntries(REGLAS.map(r => [r.id, r.gravedad]))
const ETIQUETA = Object.fromEntries(REGLAS.map(r => [r.id, r.etiqueta]))

/**
 * Recalcula todas las observaciones sobre las filas en memoria.
 * Es puro: no toca la base. Se vuelve a correr después de cada edición, así el
 * contador de pendientes siempre dice la verdad.
 */
export function detectarObservaciones(filas) {
  const obs = []
  const add = (f, tipo, msg, campo = null) =>
    obs.push({ id: f.id, codigo: f.codigo, nombre: f.nombre, tipo, campo,
               gravedad: GRAVEDAD[tipo], msg })

  const porCodigo = new Map()
  for (const f of filas) {
    if (!porCodigo.has(f.codigo)) porCodigo.set(f.codigo, [])
    porCodigo.get(f.codigo).push(f)
  }
  const existe = c => porCodigo.has(c)
  const nombreDe = c => porCodigo.get(c)?.[0]?.nombre || null

  for (const f of filas) {
    if (f.resuelto) continue

    // ── estructura mínima ──────────────────────────────────────────────────
    if (!f.codigo || !/^\d+$/.test(f.codigo)) {
      add(f, 'codigo_vacio', `El código "${f.codigo || '(vacío)'}" no es un número.`, 'codigo'); continue
    }
    if (!f.nombre) add(f, 'nombre_vacio', `${f.codigo} no tiene nombre.`, 'nombre')

    // ── duplicados ─────────────────────────────────────────────────────────
    const mismas = porCodigo.get(f.codigo)
    if (mismas.length > 1) {
      const otras = mismas.filter(x => x.id !== f.id)
      add(f, 'codigo_duplicado',
        `El código ${f.codigo} está ${mismas.length} veces: "${f.nombre}" (padre ${f.codigo_padre || '—'}) y ` +
        otras.map(o => `"${o.nombre}" (padre ${o.codigo_padre || '—'})`).join(', ') +
        '. Dos cuentas con el mismo código son indistinguibles en el Libro Diario y en el PLE: una necesita código nuevo.',
        'codigo')
    }

    // ── jerarquía ──────────────────────────────────────────────────────────
    // Un padre declarado que no existe se marca siempre, aunque la cuenta sea
    // de 2 dígitos: si 66 elementos son raíz y 11 dicen colgar de un elemento
    // que no está en el plan, el árbol trata igual a cuentas del mismo nivel.
    // La regla es la misma en todos los niveles: toda cuenta que no sea un
    // elemento declara un padre, ese padre existe, y está exactamente un nivel
    // más arriba. Las de 2 dígitos no son la excepción: su padre es el elemento.
    if (f.codigo.length > 1 && !f.codigo_padre) {
      if (f.codigo.length === 2) {
        const el = f.codigo[0]
        add(f, 'falta_elemento',
          `${f.codigo} no cuelga de ningún elemento. Debería colgar de ${el} ` +
          `("${ELEMENTOS_PCGE[el] || 'elemento ' + el}"), que tiene que estar en el plan como cuenta de 1 dígito.`,
          'codigo_padre')
      } else {
        add(f, 'sin_padre', `${f.codigo} no declara de qué cuenta cuelga.`, 'codigo_padre')
      }
    } else if (f.codigo_padre && !existe(f.codigo_padre)) {
      if (f.codigo_padre.length === 1) {
        add(f, 'falta_elemento',
          `${f.codigo} cuelga del elemento ${f.codigo_padre} ` +
          `("${ELEMENTOS_PCGE[f.codigo_padre] || 'elemento ' + f.codigo_padre}"), que no está en el plan. ` +
          'Los 9 elementos tienen que venir como cuentas de 1 dígito.', 'codigo_padre')
      } else {
        add(f, 'padre_inexistente',
          `${f.codigo} cuelga de ${f.codigo_padre}, que no está en el plan.`, 'codigo_padre')
      }
    } else if (f.codigo_padre) {
      // Entre una cuenta y su padre no puede faltar un nivel: si falta, el
      // grupo intermedio no existe y nadie suma los subtotales de ese tramo.
      const nPadre = porCodigo.get(f.codigo_padre)[0].nivel || f.codigo_padre.length
      const nHijo = f.nivel || f.codigo.length
      if (nHijo - nPadre > 1) {
        // Dos casos distintos con el mismo síntoma: o el nivel intermedio no
        // existe y hay que crearlo, o existe y lo que está mal es el padre
        // declarado. Decirlo mal manda a crear una cuenta que ya está.
        const medio = f.codigo.slice(0, nPadre + 1)
        if (existe(medio)) {
          add(f, 'salto_de_nivel',
            `${f.codigo} (nivel ${nHijo}) cuelga de ${f.codigo_padre} (nivel ${nPadre}) salteándose un nivel. ` +
            `${medio} ("${nombreDe(medio)}") ya está en el plan: el padre de ${f.codigo} debería ser ${medio}.`,
            'codigo_padre')
        } else {
          add(f, 'salto_de_nivel',
            `${f.codigo} (nivel ${nHijo}) cuelga de ${f.codigo_padre} (nivel ${nPadre}): falta el nivel ${nPadre + 1} ` +
            `en el medio. Hay que crear ${medio} para que el tramo tenga su agrupación y su subtotal.`,
            'codigo_padre')
        }
      }
      if (f.codigo.length > 2 && !f.codigo.startsWith(f.codigo_padre)) {
        // El código dice una cosa y el padre otra. Solo molesta cuando el
        // prefijo que sugiere el código EXISTE como cuenta: ahí el código está
        // ocupando un lugar que ya es de otro grupo. Si no existe, es una
        // convención de correlativo largo (la clase 9) y es válida.
        const invadido = f.codigo.slice(0, f.codigo_padre.length)
        if (existe(invadido)) {
          add(f, 'invade_grupo',
            `${f.codigo} cuelga de ${f.codigo_padre} pero su código cae dentro de ${invadido} ` +
            `("${nombreDe(invadido)}"), que es otra cuenta. El correlativo se desbordó: necesita código nuevo.`,
            'codigo')
        }
      }
    }
    if (f.nivel && Number(f.nivel) !== f.codigo.length) {
      add(f, 'nivel_incoherente',
        `${f.codigo} tiene ${f.codigo.length} dígitos pero su nivel dice ${f.nivel}.`, 'nivel')
    }

    // ── asiento de destino ─────────────────────────────────────────────────
    const tieneD = !!f.cuenta_destino_debe, tieneH = !!f.cuenta_destino_haber
    if (tieneD && !tieneH) add(f, 'debe_sin_haber',
      `${f.codigo} manda el Debe a ${f.cuenta_destino_debe} pero no dice a qué cuenta va el Haber. ` +
      'Sin los dos lados el asiento de destino no se puede armar.', 'cuenta_destino_haber')
    if (tieneH && !tieneD) add(f, 'haber_sin_debe',
      `${f.codigo} manda el Haber a ${f.cuenta_destino_haber} pero no dice a qué cuenta va el Debe.`,
      'cuenta_destino_debe')

    for (const [lado, cod, den, campo] of [
      ['Debe',  f.cuenta_destino_debe,  f.denominacion_debe,  'cuenta_destino_debe'],
      ['Haber', f.cuenta_destino_haber, f.denominacion_haber, 'cuenta_destino_haber']
    ]) {
      if (!cod) continue
      if (!existe(cod)) {
        add(f, 'destino_inexistente',
          `${f.codigo} manda el ${lado} a ${cod}, que no está en el plan.`, campo); continue
      }
      if (!den) { add(f, 'destino_sin_nombre',
        `${f.codigo}: el ${lado} va a ${cod} pero no trae la denominación al lado, así que no se puede contrastar.`,
        campo); continue }
      const real = nombreDe(cod), a = norm(real), b = norm(den)
      if (a === b) continue
      if (a.startsWith(b) || b.startsWith(a)) {
        add(f, 'nombre_recortado',
          `${f.codigo}: el ${lado} va a ${cod} y el archivo lo nombra "${den}", pero la cuenta se llama "${real}". ` +
          'El código apunta bien; solo falta completar el texto.', campo)
      } else {
        // Antes de dar por malo el nombre, conviene mirar si EXISTE otra cuenta
        // que sí se llame así. Si está en el mismo grupo, lo más probable es
        // que el equivocado sea el código: tomar el nombre real dejaría el
        // asiento apuntando a una cuenta que no tiene nada que ver.
        const gemela = filas.find(x => x.codigo !== cod && norm(x.nombre) === b &&
                                       x.codigo.slice(0, 3) === cod.slice(0, 3))
        add(f, 'destino_desalineado',
          `${f.codigo} manda el ${lado} a ${cod}, que el archivo nombra "${den}" pero en realidad es "${real}". ` +
          (gemela
            ? `OJO: la cuenta que sí se llama "${den}" es la ${gemela.codigo}, del mismo grupo. ` +
              `Lo más probable es que el código equivocado sea ${cod} y no el nombre — ahí corregí el código, no el texto.`
            : 'El código existe, así que ninguna otra revisión lo detiene: hay que confirmar cuál de los dos está bien.'),
          campo)
      }
    }
  }
  return obs
}

export const bloqueantes = obs => obs.filter(o => o.gravedad === 'bloquea')

// ════════════════════════════════════════════════════════════════════════════
// 2 · CARGA DEL ARCHIVO A LA TABLA DE REVISIÓN
// ════════════════════════════════════════════════════════════════════════════

/**
 * Lee el Excel COMPLETO, duplicados incluidos. A diferencia del importador, acá
 * no se descarta ninguna fila: lo que no se ve no se puede corregir.
 */
export async function leerExcelCompleto(file) {
  const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' })
  if (!aoa.length) throw new Error('La hoja está vacía.')

  const mapa = mapearColumnas(aoa[0])
  // "Nivel" y "Padre" pueden no estar en los alias del importador
  const enc = aoa[0].map(h => String(h || '').trim().toLowerCase())
  if (mapa.nivel == null) mapa.nivel = enc.indexOf('nivel') >= 0 ? enc.indexOf('nivel') : null
  if (mapa.padre == null) mapa.padre = enc.indexOf('padre') >= 0 ? enc.indexOf('padre') : null
  if (mapa.codigo == null || mapa.nombre == null) {
    const e = new Error('No reconozco las columnas de Código y Nombre.')
    e.encabezados = aoa[0]; throw e
  }

  const col = (r, i) => (i != null ? String(r[i] ?? '').trim() : '')
  const filas = []
  aoa.slice(1).forEach((r, i) => {
    const codigo = col(r, mapa.codigo), nombre = col(r, mapa.nombre)
    if (!codigo && !nombre) return
    const nv = col(r, mapa.nivel)
    filas.push({
      fila: i + 2, codigo, nombre,
      nivel: nv ? Number(nv) : (codigo ? codigo.length : null),
      codigo_padre: col(r, mapa.padre) || null,
      moneda: col(r, mapa.moneda) || null,
      tipo: col(r, mapa.tipo) || null,
      categoria_elemento: col(r, mapa.categoria) || null,
      diario_destino: col(r, mapa.destino) || null,
      cuenta_destino_debe: col(r, mapa.destinoDebe) || null,
      denominacion_debe: col(r, mapa.destinoDebeNom) || null,
      cuenta_destino_haber: col(r, mapa.destinoHaber) || null,
      denominacion_haber: col(r, mapa.destinoHaberNom) || null
    })
  })
  if (!filas.length) throw new Error('No se encontró ninguna fila con datos.')
  return { filas, nombreArchivo: file.name }
}

/** Reemplaza por completo la revisión de una empresa con el archivo nuevo. */
export async function cargarARevision(file, empresaId) {
  const { filas, nombreArchivo } = await leerExcelCompleto(file)
  await mostrarCarga({ titulo: 'Cargando a revisión', subtitulo: nombreArchivo, total: filas.length + 1 })
  try {
    const { error: eDel } = await supabase.from('plan_cuentas_revision').delete().eq('empresa_id', empresaId)
    if (eDel) throw new Error('Al limpiar la revisión anterior: ' + eDel.message)

    let hechos = 0
    for (let i = 0; i < filas.length; i += 300) {
      const lote = filas.slice(i, i + 300).map(f => ({ ...f, empresa_id: empresaId, origen_archivo: nombreArchivo }))
      const { error } = await supabase.from('plan_cuentas_revision').insert(lote)
      if (error) throw new Error('Al cargar: ' + error.message)
      hechos += lote.length; actualizarCarga(hechos, `${hechos} de ${filas.length}`)
    }

    // Se cuenta lo que quedó de verdad. Si alguien cargó otro archivo en la
    // misma empresa mientras corría esto, los dos quedan mezclados y el plan
    // en revisión no sería el que se acaba de subir: mejor avisarlo.
    const { count } = await supabase.from('plan_cuentas_revision')
      .select('*', { count: 'exact', head: true }).eq('empresa_id', empresaId)
    if (count != null && count !== filas.length) {
      throw new Error(
        `Se subieron ${filas.length} cuentas pero la revisión quedó con ${count}. ` +
        'Probablemente se cargó otro archivo a la vez en esta misma empresa. ' +
        'Volvé a cargar el archivo para dejar la revisión con un solo plan.')
    }
    return filas.length
  } finally { ocultarCarga() }
}

/**
 * El plan OFICIAL con la misma forma que una fila de revisión, para que el
 * mismo árbol sirva para los dos modos. Lee con fromSinFiltro porque el visor
 * elige la empresa por su cuenta: el filtro del switch la dejaría en cero.
 */
export async function cargarPlanOficial(empresaId) {
  const todo = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await fromSinFiltro('plan_cuentas')
      .select('id, codigo, nombre, nivel, codigo_padre, moneda, tipo, activo, aplica_destino, cuenta_destino_debe, cuenta_destino_haber')
      .eq('empresa_id', empresaId).order('id').range(desde, desde + 999)
    if (error) throw new Error(error.message)
    todo.push(...(data || []))
    if (!data || data.length < 1000) break
    if (desde > 100000) break
  }
  return todo.map(f => ({
    ...f,
    nivel: f.nivel || String(f.codigo).length,
    categoria_elemento: null, diario_destino: null,
    denominacion_debe: null, denominacion_haber: null, fila: null
  }))
}

export async function cargarRevision(empresaId) {
  // PostgREST devuelve 1000 filas como máximo por pedido, así que hay que
  // paginar. Se ordena por id y NO por `fila`: si el mismo archivo se cargó
  // dos veces, `fila` se repite y el orden entre páginas deja de ser estable,
  // con lo que algunas filas salen dos veces y otras no salen nunca.
  const todo = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase.from('plan_cuentas_revision')
      .select('*').eq('empresa_id', empresaId).order('id').range(desde, desde + 999)
    if (error) throw new Error(error.message)
    todo.push(...(data || []))
    if (!data || data.length < 1000) break
    if (desde > 100000) break           // cinturón: nunca un bucle infinito
  }
  return todo
}

// ════════════════════════════════════════════════════════════════════════════
// 3 · EL ÁRBOL — por codigo_padre, no por el largo del código
// ════════════════════════════════════════════════════════════════════════════

export function armarArbol(filas) {
  const nodos = new Map()
  for (const f of filas) {
    // Con duplicados hay dos nodos con el mismo código: se indexa por id para
    // que cada uno conserve su propia rama.
    nodos.set(f.id, { f, hijos: [], cuentas: 0, obs: 0 })
  }
  const porCodigo = new Map()
  for (const n of nodos.values()) if (!porCodigo.has(n.f.codigo)) porCodigo.set(n.f.codigo, n)

  // Una carpeta, no una cuenta: existe solo para agrupar. El plan viejo tiene
  // la 10411 pero no la 1041, la 104 ni la 10, así que sin esto el árbol sale
  // plano y los chips de nivel no agrupan nada. No se edita, no se borra, no
  // se exporta y no suma al conteo de cuentas.
  const virtual = (codigo) => {
    if (porCodigo.has(codigo)) return porCodigo.get(codigo)
    const n = {
      f: { id: 'v:' + codigo, codigo, nivel: codigo.length, virtual: true,
           nombre: ELEMENTOS_PCGE[codigo] || CLASES_PCGE[codigo] || '' },
      hijos: [], cuentas: 0, obs: 0
    }
    nodos.set(n.f.id, n); porCodigo.set(codigo, n)
    return n
  }

  // El padre declarado manda. Si no viene, el ancestro más cercano que exista
  // de verdad. Si tampoco hay, el prefijo inmediato como carpeta.
  const padreDe = (f) => {
    const c = String(f.codigo || '')
    if (f.codigo_padre) {
      const d = porCodigo.get(f.codigo_padre)
      if (d) return d
    }
    for (let k = c.length - 1; k >= 1; k--) {
      const a = porCodigo.get(c.slice(0, k))
      if (a) return a
    }
    return c.length > 1 ? virtual(c.slice(0, c.length - 1)) : null
  }

  // Se recorre por cola porque enlazar un nodo puede crear carpetas nuevas,
  // que a su vez necesitan la suya. Termina solo: cada carpeta es más corta
  // que su hijo y el código más corto tiene un dígito.
  const cola = [...nodos.values()]
  const raices = []
  while (cola.length) {
    const n = cola.shift()
    if (n.enlazado) continue
    n.enlazado = true
    const antes = nodos.size
    const p = padreDe(n.f)
    if (nodos.size > antes) cola.push(...[...nodos.values()].filter(x => !x.enlazado))
    if (p && p !== n) p.hijos.push(n); else raices.push(n)
  }

  const orden = (a, b) => a.f.codigo.localeCompare(b.f.codigo, 'es', { numeric: true })
  const contar = n => {
    n.hijos.sort(orden)
    n.cuentas = 0
    for (const h of n.hijos) { contar(h); n.cuentas += h.cuentas + (h.f.virtual ? 0 : 1) }
    return n
  }
  raices.sort(orden); raices.forEach(contar)
  return raices
}

/** Reparte el conteo de observaciones por rama, para el subtotal de cada nivel. */
function marcarObs(raices, obs) {
  const porId = new Map()
  for (const o of obs) porId.set(o.id, (porId.get(o.id) || 0) + 1)
  const rec = n => {
    n.propias = porId.get(n.f.id) || 0
    n.obs = n.propias
    for (const h of n.hijos) n.obs += rec(h)
    return n.obs
  }
  raices.forEach(rec)
  return raices
}

export const MAX_NIVEL = 7

// ════════════════════════════════════════════════════════════════════════════
// 4 · EDICIÓN — validar, confirmar, recién entonces guardar
// ════════════════════════════════════════════════════════════════════════════

/** Campos editables, con la validación propia de cada uno. */
export const CAMPOS_EDIT = {
  codigo:               { etiqueta:'Código',           ancho:110 },
  nombre:               { etiqueta:'Nombre',           ancho:280 },
  codigo_padre:         { etiqueta:'Padre',            ancho:110 },
  moneda:               { etiqueta:'Moneda',           ancho:80  },
  cuenta_destino_debe:  { etiqueta:'Destino Debe',     ancho:110 },
  cuenta_destino_haber: { etiqueta:'Destino Haber',    ancho:110 }
}

/**
 * Valida un valor antes de guardarlo. Devuelve {ok, error, aviso, derivados}.
 * `derivados` son campos que se actualizan solos para que la fila quede
 * coherente (el nivel con el código, la denominación con la cuenta de destino).
 */
export function validarCampo(campo, valor, fila, filas) {
  const v = String(valor ?? '').trim()
  const porCodigo = new Map()
  for (const f of filas) if (!porCodigo.has(f.codigo)) porCodigo.set(f.codigo, f)
  const derivados = {}

  if (campo === 'codigo') {
    if (!v) return { ok:false, error:'El código no puede quedar vacío.' }
    if (!/^\d+$/.test(v)) return { ok:false, error:'El código solo puede tener dígitos.' }
    if (v.length < 2 || v.length > 9) return { ok:false, error:'El código debe tener entre 2 y 9 dígitos.' }
    const choca = filas.filter(f => f.id !== fila.id && f.codigo === v)
    if (choca.length) return { ok:false,
      error:`Ya existe ${v} ("${choca[0].nombre}"). Dos cuentas no pueden compartir código.` }
    derivados.nivel = v.length
    // Las cuentas que apuntaban a esta hay que arrastrarlas: se avisa, no se
    // hace solo, para que la decisión sea visible.
    const refs = filas.filter(f => f.id !== fila.id &&
      (f.codigo_padre === fila.codigo || f.cuenta_destino_debe === fila.codigo || f.cuenta_destino_haber === fila.codigo))
    if (refs.length) return { ok:true, derivados,
      aviso:`${refs.length} cuenta(s) referencian a ${fila.codigo} como padre o como destino. ` +
            'Se van a reapuntar al código nuevo.', reapuntar: refs.map(r => r.id) }
    return { ok:true, derivados }
  }

  if (campo === 'nombre') {
    if (!v) return { ok:false, error:'El nombre no puede quedar vacío.' }
    return { ok:true, derivados }
  }

  if (campo === 'codigo_padre') {
    if (!v) {
      if (fila.codigo.length > 2) return { ok:false,
        error:'Solo las cuentas de 2 dígitos pueden quedar sin padre.' }
      return { ok:true, derivados }
    }
    const p = porCodigo.get(v)
    if (!p) return { ok:false, error:`${v} no existe en el plan.` }
    if (v === fila.codigo) return { ok:false, error:'Una cuenta no puede ser su propio padre.' }
    if (v.length >= fila.codigo.length) return { ok:false,
      error:`${v} tiene ${v.length} dígitos y ${fila.codigo} tiene ${fila.codigo.length}: el padre siempre es más corto.` }
    // Ciclo: subir por la cadena y ver si volvemos a la propia cuenta
    let cur = p, saltos = 0
    while (cur && saltos++ < 12) {
      if (cur.codigo === fila.codigo) return { ok:false, error:'Eso haría un círculo en el árbol.' }
      cur = cur.codigo_padre ? porCodigo.get(cur.codigo_padre) : null
    }
    if (!fila.codigo.startsWith(v)) {
      const invadido = fila.codigo.slice(0, v.length)
      if (porCodigo.has(invadido)) return { ok:true, derivados,
        aviso:`El código ${fila.codigo} cae dentro de ${invadido} ("${porCodigo.get(invadido).nombre}"). ` +
              'Va a quedar colgado de otro grupo del que sugiere su número.' }
    }
    return { ok:true, derivados }
  }

  if (campo === 'moneda') {
    const m = v.toUpperCase()
    if (m && !['PEN','USD'].includes(m)) return { ok:false, error:'La moneda solo puede ser PEN o USD.' }
    derivados.moneda = m || null
    return { ok:true, derivados,
      aviso: m ? null : 'Sin moneda la cuenta se registra en soles, que es el valor por defecto.' }
  }

  if (campo === 'cuenta_destino_debe' || campo === 'cuenta_destino_haber') {
    const lado = campo.endsWith('debe') ? 'debe' : 'haber'
    if (!v) { derivados['denominacion_' + lado] = null; return { ok:true, derivados } }
    const d = porCodigo.get(v)
    if (!d) return { ok:false, error:`${v} no existe en el plan. La cuenta de destino tiene que ser una cuenta real.` }
    if (d.codigo === fila.codigo) return { ok:false, error:'Una cuenta no puede ser su propio destino.' }
    // La denominación se copia sola: así nunca vuelve a desalinearse
    derivados['denominacion_' + lado] = d.nombre
    const otro = lado === 'debe' ? fila.cuenta_destino_haber : fila.cuenta_destino_debe
    return { ok:true, derivados,
      aviso: otro ? null : `Falta todavía el destino del ${lado === 'debe' ? 'Haber' : 'Debe'} para que el asiento cuadre.` }
  }

  return { ok:false, error:'Ese campo no es editable.' }
}

/** Guarda un cambio ya validado y confirmado. */
export async function guardarCampo(filaId, campo, valor, derivados = {}, reapuntar = []) {
  const parche = { [campo]: valor === '' ? null : valor, ...derivados }
  const { error } = await supabase.from('plan_cuentas_revision').update(parche).eq('id', filaId)
  if (error) throw new Error(error.message)

  if (reapuntar.length) {
    const vieja = _filas.find(f => f.id === filaId)?.codigo
    for (const id of reapuntar) {
      const f = _filas.find(x => x.id === id); if (!f) continue
      const p = {}
      if (f.codigo_padre === vieja)         p.codigo_padre = valor
      if (f.cuenta_destino_debe === vieja)  p.cuenta_destino_debe = valor
      if (f.cuenta_destino_haber === vieja) p.cuenta_destino_haber = valor
      if (Object.keys(p).length) await supabase.from('plan_cuentas_revision').update(p).eq('id', id)
    }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// 4b · ALTAS — crear las cuentas de agrupación que falten
// ════════════════════════════════════════════════════════════════════════════

/**
 * Inserta una cuenta nueva en la revisión. El padre se deduce del ancestro más
 * cercano que exista, pero se puede forzar. No ordena nada: el árbol se arma
 * por código, así que la cuenta cae sola en su lugar.
 */
export async function crearCuenta({ codigo, nombre, codigo_padre = null, empresaId, fila = null, nota = null }) {
  const cod = String(codigo).trim()
  if (!/^\d+$/.test(cod)) throw new Error('El código solo puede tener dígitos.')
  if (!String(nombre || '').trim()) throw new Error('La cuenta necesita un nombre.')

  const filas = await cargarRevision(empresaId)
  if (filas.some(f => f.codigo === cod)) throw new Error(`${cod} ya existe en la revisión.`)

  let padre = codigo_padre
  if (padre == null && cod.length > 1) {
    const S = new Set(filas.map(f => f.codigo))
    for (let n = cod.length - 1; n >= 1; n--) if (S.has(cod.slice(0, n))) { padre = cod.slice(0, n); break }
  }

  // `fila` solo sirve para ubicar el origen en el Excel. Se le da la de la
  // primera cuenta que va a colgar de esta, para que en cualquier listado por
  // fila quede junto a las suyas y no al final de todo.
  if (fila == null) {
    const hijos = filas.filter(f => f.codigo.startsWith(cod) && f.codigo !== cod && f.fila != null)
    fila = hijos.length ? Math.min(...hijos.map(f => f.fila)) : null
  }

  const { error } = await supabase.from('plan_cuentas_revision').insert([{
    empresa_id: empresaId, codigo: cod, nivel: cod.length, codigo_padre: padre,
    nombre: String(nombre).trim(), fila,
    nota: nota || 'Creada desde el modo revisión.'
  }])
  if (error) throw new Error(error.message)
  return { codigo: cod, codigo_padre: padre }
}

/**
 * Crea los elementos del PCGE que falten y reapunta a ellos las cuentas de 2
 * dígitos. Es la única alta que el sistema hace por su cuenta, porque los 9
 * elementos no son criterio contable de nadie: están fijados por la norma.
 */
export async function crearElementosFaltantes(empresaId) {
  const filas = await cargarRevision(empresaId)
  const S = new Set(filas.map(f => f.codigo))

  // Qué elementos hacen falta: los primeros dígitos de las cuentas de 2 que no
  // están como cuenta de 1 dígito.
  const necesarios = [...new Set(filas.filter(f => f.codigo.length === 2).map(f => f.codigo[0]))]
    .filter(d => !S.has(d)).sort()
  if (!necesarios.length) return { creados: [], reapuntadas: 0 }

  const nuevos = necesarios.map(d => {
    const hijos = filas.filter(f => f.codigo.length === 2 && f.codigo[0] === d && f.fila != null)
    return {
      empresa_id: empresaId, codigo: d, nivel: 1, codigo_padre: null,
      nombre: ELEMENTOS_PCGE[d] || `ELEMENTO ${d}`,
      categoria_elemento: Number(d) <= 5 ? 'Balance' : 'Resultado',
      fila: hijos.length ? Math.min(...hijos.map(f => f.fila)) : null,
      nota: 'Elemento del PCGE agregado desde el modo revisión: no venía en el archivo.'
    }
  })
  const { error } = await supabase.from('plan_cuentas_revision').insert(nuevos)
  if (error) throw new Error('Al crear los elementos: ' + error.message)

  // Reapuntar las de 2 dígitos que no tenían padre o lo tenían mal
  let reapuntadas = 0
  for (const d of necesarios) {
    const ids = filas.filter(f => f.codigo.length === 2 && f.codigo[0] === d && f.codigo_padre !== d).map(f => f.id)
    for (let i = 0; i < ids.length; i += 200) {
      const { error: e2 } = await supabase.from('plan_cuentas_revision')
        .update({ codigo_padre: d }).in('id', ids.slice(i, i + 200))
      if (e2) throw new Error('Al reapuntar las cuentas de 2 dígitos: ' + e2.message)
    }
    reapuntadas += ids.length
  }
  return { creados: necesarios, reapuntadas }
}

/**
 * Reapunta las cuentas que se saltean un nivel cuyo nivel intermedio SÍ existe.
 * Solo esas: si el intermedio no está, hay que crearlo primero y eso es una
 * decisión con nombre y criterio, no un automatismo.
 */
export async function reapuntarSaltosDeNivel(empresaId) {
  const filas = await cargarRevision(empresaId)
  const porCodigo = new Map()
  for (const f of filas) if (!porCodigo.has(f.codigo)) porCodigo.set(f.codigo, f)

  const cambios = []
  for (const f of filas) {
    if (!f.codigo_padre || !porCodigo.has(f.codigo_padre)) continue
    const nPadre = porCodigo.get(f.codigo_padre).nivel || f.codigo_padre.length
    const nHijo = f.nivel || f.codigo.length
    if (nHijo - nPadre <= 1) continue
    const medio = f.codigo.slice(0, nPadre + 1)
    if (porCodigo.has(medio)) cambios.push({ id: f.id, codigo: f.codigo, de: f.codigo_padre, a: medio })
  }
  for (const c of cambios) {
    const { error } = await supabase.from('plan_cuentas_revision')
      .update({ codigo_padre: c.a }).eq('id', c.id)
    if (error) throw new Error(`Al reapuntar ${c.codigo}: ${error.message}`)
  }
  return cambios
}

// ════════════════════════════════════════════════════════════════════════════
// 4c · BAJAS Y ARREGLOS EN BLOQUE
// ════════════════════════════════════════════════════════════════════════════

/**
 * Qué se rompe si se borra esta cuenta. Se consulta ANTES de borrar para que
 * la confirmación diga qué queda colgando, en vez de descubrirlo después.
 */
export function impactoDeBorrar(fila, filas) {
  return {
    hijos:   filas.filter(f => f.id !== fila.id && f.codigo_padre === fila.codigo),
    destino: filas.filter(f => f.id !== fila.id &&
      (f.cuenta_destino_debe === fila.codigo || f.cuenta_destino_haber === fila.codigo))
  }
}

/**
 * Borra una cuenta de la REVISIÓN. Acá sí se borra de verdad, al revés que en
 * plan_cuentas: la revisión es un borrador, y una cuenta que no debería existir
 * tiene que poder desaparecer. El plan oficial no se toca.
 */
export async function eliminarCuenta(filaId, empresaId) {
  const filas = await cargarRevision(empresaId)
  const fila = filas.find(f => f.id === filaId)
  if (!fila) throw new Error('Esa cuenta ya no está en la revisión.')

  const imp = impactoDeBorrar(fila, filas)
  if (imp.hijos.length) {
    throw new Error(
      `${fila.codigo} tiene ${imp.hijos.length} cuenta(s) colgando (${imp.hijos.slice(0, 3).map(f => f.codigo).join(', ')}` +
      `${imp.hijos.length > 3 ? '…' : ''}). Primero hay que reapuntarlas o borrarlas.`)
  }
  const { error } = await supabase.from('plan_cuentas_revision').delete().eq('id', filaId)
  if (error) throw new Error(error.message)

  // Las que la usaban como destino quedan apuntando al vacío: se limpia el
  // destino para que la observación diga "falta el destino" y no "apunta a una
  // cuenta que no existe", que mandaría a buscar un código ya borrado.
  for (const f of imp.destino) {
    const parche = {}
    if (f.cuenta_destino_debe === fila.codigo)  { parche.cuenta_destino_debe = null;  parche.denominacion_debe = null }
    if (f.cuenta_destino_haber === fila.codigo) { parche.cuenta_destino_haber = null; parche.denominacion_haber = null }
    await supabase.from('plan_cuentas_revision').update(parche).eq('id', f.id)
  }
  return { codigo: fila.codigo, destinoLimpiado: imp.destino.length }
}

/**
 * Copia el nombre real de la cuenta de destino sobre la denominación escrita a
 * medias. SOLO donde el código apunta bien y el texto es un recorte del nombre
 * real: si no se parecen, el código puede estar mal y eso lo decide una persona.
 */
export async function corregirDenominacionesDestino(empresaId) {
  const filas = await cargarRevision(empresaId)
  const porCodigo = new Map()
  for (const f of filas) if (!porCodigo.has(f.codigo)) porCodigo.set(f.codigo, f)

  const cambios = []
  for (const f of filas) {
    const parche = {}
    for (const [cod, den, campo] of [
      [f.cuenta_destino_debe,  f.denominacion_debe,  'denominacion_debe'],
      [f.cuenta_destino_haber, f.denominacion_haber, 'denominacion_haber']
    ]) {
      if (!cod || !den || !porCodigo.has(cod)) continue
      const real = porCodigo.get(cod).nombre
      const a = norm(real), b = norm(den)
      if (a === b) continue
      if (a.startsWith(b) || b.startsWith(a)) parche[campo] = real
    }
    if (Object.keys(parche).length) cambios.push({ id: f.id, codigo: f.codigo, parche })
  }
  for (let i = 0; i < cambios.length; i++) {
    const { error } = await supabase.from('plan_cuentas_revision')
      .update(cambios[i].parche).eq('id', cambios[i].id)
    if (error) throw new Error(`Al corregir ${cambios[i].codigo}: ${error.message}`)
  }
  return cambios.length
}

/**
 * Baja la revisión como Excel con la MISMA estructura que la plantilla del
 * importador, así el archivo que sale de acá se puede volver a cargar tal cual
 * en otra empresa (o mandárselo al contador) sin tocar una sola columna.
 *
 * Las columnas que la revisión no guarda (Naturaleza, Requiere tercero,
 * Permitir conciliación) salen vacías a propósito: vacías el importador las
 * deduce, inventadas acá quedarían como si el contador las hubiera declarado.
 * Imputable sí se calcula, porque se sabe mirando si la cuenta tiene hijos.
 */
export async function exportarRevisionExcel(empresaId, etiqueta = '') {
  const filas = await cargarRevision(empresaId)
  if (!filas.length) throw new Error('No hay nada en revisión para exportar.')
  return exportarPlanExcelDesde(filas, etiqueta)
}

/** Mismo Excel, a partir de filas ya cargadas (sirve para el plan oficial). */
export async function exportarPlanExcelDesde(filas, etiqueta = '') {
  if (!filas?.length) throw new Error('No hay cuentas para exportar.')

  const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm')
  const conHijos = new Set(filas.map(f => f.codigo_padre).filter(Boolean))

  const COLS = [
    'Código', 'Nivel', 'Padre', 'Nombre de la cuenta', 'Moneda', 'Tipo', 'Categoría de elemento',
    'Diario para destinos', 'Código al Debe', 'Denominación al Debe',
    'Código al Haber', 'Denominación al Haber',
    'Naturaleza', 'Imputable', 'Requiere tercero', 'Permitir conciliación'
  ]
  const orden = (a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true })
  const datos = [...filas].sort(orden).map(f => ({
    'Código': f.codigo,
    'Nivel': f.nivel || String(f.codigo).length,
    'Padre': f.codigo_padre || '',
    'Nombre de la cuenta': f.nombre || '',
    'Moneda': f.moneda || '',
    'Tipo': f.tipo || '',
    'Categoría de elemento': f.categoria_elemento || '',
    'Diario para destinos': f.diario_destino || '',
    'Código al Debe': f.cuenta_destino_debe || '',
    'Denominación al Debe': f.denominacion_debe || '',
    'Código al Haber': f.cuenta_destino_haber || '',
    'Denominación al Haber': f.denominacion_haber || '',
    'Naturaleza': '',
    'Imputable': conHijos.has(f.codigo) ? 'No' : 'Sí',
    'Requiere tercero': '',
    'Permitir conciliación': ''
  }))

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(datos, { header: COLS })
  ws['!cols'] = [{ wch: 11 }, { wch: 7 }, { wch: 10 }, { wch: 50 }, { wch: 8 }, { wch: 19 }, { wch: 21 },
                 { wch: 28 }, { wch: 14 }, { wch: 34 }, { wch: 14 }, { wch: 34 },
                 { wch: 12 }, { wch: 11 }, { wch: 16 }, { wch: 20 }]
  ws['!freeze'] = { xSplit: 0, ySplit: 1 }
  XLSX.utils.book_append_sheet(wb, ws, 'PLAN')

  const obs = detectarObservaciones(filas)
  const info = [
    ['PLAN DE CUENTAS — EXPORTADO DEL MODO REVISIÓN'],
    [''],
    ['Empresa en revisión', etiqueta || `empresa ${empresaId}`],
    ['Fecha', new Date().toISOString().slice(0, 16).replace('T', ' ')],
    ['Cuentas', filas.length],
    ['Observaciones pendientes', obs.length],
    ['  de ellas, que bloquean', bloqueantes(obs).length],
    [''],
    ['Este archivo tiene la MISMA estructura que la plantilla del importador,'],
    ['así que se puede cargar tal cual en otra empresa desde «Cargar Excel a revisión».'],
    [''],
    ['Naturaleza, Requiere tercero y Permitir conciliación van vacías: la revisión no las'],
    ['guarda todavía. Vacías, el importador las deduce del elemento. Si tu contador las'],
    ['completa en este archivo, el importador las respeta.']
  ]
  const wsi = XLSX.utils.aoa_to_sheet(info)
  wsi['!cols'] = [{ wch: 34 }, { wch: 46 }]
  XLSX.utils.book_append_sheet(wb, wsi, 'INFO')

  const slug = String(etiqueta || 'plan').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'plan'
  XLSX.writeFile(wb, `PLAN_DE_CUENTAS_${slug}_${new Date().toISOString().slice(0, 10)}.xlsx`)
  return filas.length
}

// ════════════════════════════════════════════════════════════════════════════
// 5 · LA PANTALLA
// ════════════════════════════════════════════════════════════════════════════

const _CSS = `
/* El encabezado de la card es la barra de trabajo del editor. Una sola línea:
   contexto (empresa, nivel) a la izquierda, estado y acciones a la derecha. */
#pr-head{display:flex;align-items:center;gap:14px;flex:1;min-width:0;flex-wrap:wrap}
#pr-head .pr-sel{flex:0 0 auto;width:auto;min-width:110px;max-width:190px;
  background:var(--bg-tertiary,#222a3a);color:inherit;border:1px solid var(--border-color,#2a3344);
  border-radius:7px;padding:5px 9px;font-size:calc(12.5px * var(--font-scale,1));font-weight:600}
.pr-grupo{display:flex;align-items:center;gap:7px}
.pr-grupo > .pr-lbl{font-size:calc(11px * var(--font-scale,1));color:var(--text-secondary,#8b97ad);
  text-transform:uppercase;letter-spacing:.4px;white-space:nowrap}
.pr-niveles{display:flex;gap:2px;background:var(--bg-tertiary,#222a3a);padding:2px;border-radius:8px}
.pr-niveles button{min-width:26px;padding:3px 7px;border-radius:6px;border:0;background:transparent;
  color:var(--text-secondary,#8b97ad);cursor:pointer;font-size:calc(12px * var(--font-scale,1));
  font-weight:600;line-height:1.5;transition:background .12s,color .12s}
.pr-niveles button:hover{color:var(--text-primary,#e6ebf5)}
.pr-niveles button.on{background:var(--primary-color,#3b82f6);color:#fff}
.pr-estado{display:flex;gap:7px;align-items:center;margin-left:auto}
.pr-cuenta{font-size:calc(11.5px * var(--font-scale,1));color:var(--text-secondary,#8b97ad);white-space:nowrap}
.pr-pill{padding:3px 10px;border-radius:999px;font-size:calc(11px * var(--font-scale,1));
  font-weight:600;white-space:nowrap}
.pr-pill.ok{background:#14532d;color:#bbf7d0}
.pr-pill.mal{background:#7f1d1d;color:#fecaca}
.pr-pill.avisa{background:#78350f;color:#fde68a}

/* La tabla toma todo el ancho de la card: el margen lateral se lo quedaba el
   contenedor, no la tabla. */
.pc-revision #pc-salida{padding:0 !important}
.pr-wrap{max-height:66vh;overflow:auto;border:1px solid var(--border-color,#2a3344);border-radius:9px;
  display:flex;align-items:flex-start;gap:0}
.pr-wrap > .pr-tabla{flex:1;min-width:0}

/* Franja de filtro por elemento PCGE, pegada al borde izquierdo. Se queda
   fija al hacer scroll: con 3.800 cuentas, tener que volver arriba para
   cambiar de rama sería peor que no tener el filtro. */
.pr-lado{position:sticky;top:0;left:0;z-index:3;display:flex;flex-direction:column;gap:3px;
  padding:7px 5px;background:var(--bg-tertiary,#1b2232);
  border-right:1px solid var(--border-color,#2a3344);align-self:stretch}
.pr-lado-tit{font-size:calc(8.5px * var(--font-scale,1));letter-spacing:.09em;text-align:center;
  color:var(--text-secondary,#7d89a1);margin-bottom:2px;font-weight:700}
.pr-lado button{width:30px;height:25px;border-radius:7px;border:1px solid transparent;
  background:var(--bg-secondary,#232b3d);color:var(--text-secondary,#9aa6bd);cursor:pointer;
  font-size:calc(12px * var(--font-scale,1));font-weight:700;line-height:1;
  transition:background .12s,color .12s,border-color .12s}
.pr-lado button:hover{color:var(--text-primary,#e6ebf5);border-color:var(--border-color,#3a4558)}
.pr-lado button.on{background:var(--primary-color,#3b82f6);color:#fff;border-color:transparent;
  box-shadow:0 1px 5px rgba(59,130,246,.42)}
.pr-lado .pr-lado-x{margin-top:4px;height:23px;font-size:calc(10.5px * var(--font-scale,1));
  color:var(--text-secondary,#7d89a1)}
.pr-lado .pr-lado-x:hover{color:#e8897e;border-color:rgba(232,137,126,.4)}
.pr-lado .pr-lado-x.activo{color:#e8897e;border-color:rgba(232,137,126,.55)}
/* Cuando hay filtro, el contador dice "856 de 3.952": se resalta para que no
   parezca que el plan encogió. */
.pr-cuenta.filtrado{color:var(--primary-color,#3b82f6);font-weight:700}
.pr-tabla{width:100%;border-collapse:collapse;font-size:calc(11.5px * var(--font-scale,1))}
/* El ERP fija la altura de fila con body.densidad-normal th/td (0,2,1). El
   árbol necesita más filas a la vista que una tabla operativa, así que le gana
   con body .pr-tabla (0,3,1) — acotado a esta tabla, sin tocar el resto. */
body .pr-tabla thead th{position:sticky;top:0;background:var(--bg-secondary,#1b2231);z-index:2;
  text-align:left;padding:6px 7px;border-bottom:1px solid var(--border-color,#2a3344);font-weight:600;
  font-size:calc(10px * var(--font-scale,1));text-transform:uppercase;letter-spacing:.3px;
  color:var(--text-secondary,#8b97ad);white-space:nowrap;line-height:1.4}
body .pr-tabla tbody td{padding:3px 7px;border-bottom:1px solid rgba(255,255,255,.035);
  vertical-align:middle;line-height:1.45;font-size:calc(11.5px * var(--font-scale,1))}
.pr-tabla tr.pr-n1 > td{font-weight:700}
.pr-tabla tr.pr-n2 > td{font-weight:600}
.pr-tabla tr.pr-mal{background:rgba(220,38,38,.10)}
.pr-tabla tr.pr-avisa{background:rgba(245,158,11,.08)}
.pr-tabla tr:hover{background:rgba(255,255,255,.045)}
.pr-cod{font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}
.pr-tog{cursor:pointer;user-select:none;display:inline-block;width:13px;opacity:.5}
.pr-tabla tbody tr.pr-virtual td{opacity:.62}
.pr-vlbl{font-style:italic;opacity:.75}
.pr-tog:hover{opacity:1}
.pr-sub{opacity:.55;font-size:calc(10.5px * var(--font-scale,1));white-space:nowrap}
.pr-edit{cursor:text;border-bottom:1px dashed transparent;padding:0 3px;border-radius:3px}
.pr-edit:hover{border-bottom-color:var(--primary-color,#3b82f6);background:rgba(59,130,246,.10)}
.pr-edit input{width:100%;background:var(--bg-primary,#0f1522);color:inherit;
  border:1px solid var(--primary-color,#3b82f6);border-radius:4px;padding:1px 5px;font:inherit}
.pr-chip{display:inline-block;padding:0 5px;border-radius:4px;font-size:calc(9.5px * var(--font-scale,1));
  margin-left:5px;background:#7f1d1d;color:#fecaca;cursor:help;font-weight:700}
.pr-chip.avisa{background:#78350f;color:#fde68a}
.pr-del{opacity:0;cursor:pointer;color:#f87171;padding:0 5px;border-radius:4px;font-weight:700;
  transition:opacity .12s}
.pr-tabla tr:hover .pr-del{opacity:.7}
.pr-del:hover{opacity:1 !important;background:rgba(220,38,38,.18)}

.pr-obs{padding:9px 0 0;max-height:26vh;overflow:auto}
.pr-obs .it{padding:5px 9px;border-left:3px solid #dc2626;background:rgba(220,38,38,.07);
  margin-bottom:4px;border-radius:0 5px 5px 0;cursor:pointer;font-size:calc(11.5px * var(--font-scale,1))}
.pr-obs .it.avisa{border-left-color:#f59e0b;background:rgba(245,158,11,.07)}
.pr-obs .it:hover{background:rgba(255,255,255,.07)}
.pr-obs .it b{font-family:ui-monospace,Menlo,Consolas,monospace}
.pr-obs-tit{display:flex;align-items:center;gap:8px;margin-bottom:4px;font-weight:600;
  font-size:calc(12px * var(--font-scale,1))}
.pr-conf{background:var(--bg-secondary,#1b2231);border:1px solid var(--primary-color,#3b82f6);
  border-radius:8px;padding:10px 13px;margin:8px 0}
.pr-conf .ac{display:flex;gap:8px;margin-top:9px}
.pr-foco{outline:2px solid var(--primary-color,#3b82f6);outline-offset:-2px}
`

function _pill(obs) {
  const b = bloqueantes(obs).length, a = obs.length - b
  if (!obs.length) return '<span class="pr-pill ok">✓ sin observaciones</span>'
  return (b ? `<span class="pr-pill mal">${b} que bloquean</span>` : '') +
         (a ? `<span class="pr-pill avisa">${a} aviso${a > 1 ? 's' : ''}</span>` : '')
}

function _filaHTML(n, obsPorId, nivelVisible, abierto) {
  const f = n.f
  const o = obsPorId.get(f.id) || []
  const bloquea = o.some(x => x.gravedad === 'bloquea')
  const clase = bloquea ? 'pr-mal' : (o.length ? 'pr-avisa' : '')
  const sangria = (Math.max(0, (f.nivel || f.codigo.length) - 1)) * 13
  const tog = n.hijos.length
    ? `<span class="pr-tog" data-tog="${f.id}" title="${abierto ? 'Plegar' : 'Desplegar'} ${n.hijos.length} cuenta(s)">${abierto ? '▾' : '▸'}</span>`
    : '<span class="pr-tog"></span>'
  const chips = o.length
    ? `<span class="pr-chip ${bloquea ? '' : 'avisa'}" title="${esc(o.map(x => x.msg).join(' · '))}">${o.length}</span>` : ''
  // En solo lectura la celda es texto: sin data-ed no hay dónde hacer clic, así
  // que no depende de que el handler se porte bien — no existe el gancho.
  // Una carpeta virtual no tiene nada que editar: no existe en la base.
  const ed = (campo, val) => (_ro || f.virtual)
    ? esc(val || '—')
    : `<span class="pr-edit" data-ed="${f.id}" data-campo="${campo}">${esc(val || '—')}</span>`

  return `<tr data-id="${f.id}" data-nivel="${f.nivel || f.codigo.length}" class="${clase} pr-n${f.nivel || f.codigo.length}${f.virtual ? ' pr-virtual' : ''}"
            style="${nivelVisible ? '' : 'display:none'}">
    <td style="padding-left:${7 + sangria}px" class="pr-cod">${tog} ${ed('codigo', f.codigo)}${chips}</td>
    <td>${f.virtual && !f.nombre ? '<span class="pr-vlbl">grupo ' + esc(f.codigo) + '</span>' : ed('nombre', f.nombre)}</td>
    <td class="pr-cod">${ed('codigo_padre', f.codigo_padre)}</td>
    <td>${ed('moneda', f.moneda)}</td>
    <td class="pr-cod">${ed('cuenta_destino_debe', f.cuenta_destino_debe)}</td>
    <td class="pr-cod">${ed('cuenta_destino_haber', f.cuenta_destino_haber)}</td>
    <td class="pr-sub">${n.cuentas ? n.cuentas + ' ctas' : ''}${n.obs ? ' · ' + n.obs + ' obs' : ''}</td>
    <td style="width:28px">${(_ro || f.virtual) ? '' : `<span class="pr-del" data-del="${f.id}" title="Quitar ${esc(f.codigo)} de la revisión">✕</span>`}</td>
  </tr>`
}

/** Dibuja el árbol entero, respetando el nivel máximo visible y los colapsados. */
function _pintar(cont, raices, obs, nivelApertura) {
  const obsPorId = new Map()
  for (const o of obs) {
    if (!obsPorId.has(o.id)) obsPorId.set(o.id, [])
    obsPorId.get(o.id).push(o)
  }
  const out = []
  const filtrando = _elemFiltro.size > 0
  const rec = (n, visible, enRama) => {
    const niv = n.f.nivel || n.f.codigo.length
    const abierto = _expandido(n.f.id, niv, nivelApertura)
    // El elemento se hereda de la raíz de la rama: así una cuenta cuelga o no
    // según el elemento al que pertenece, sin volver a mirar su código.
    const elem = enRama ?? String(n.f.codigo || '').charAt(0)
    const pasa = !filtrando || _elemFiltro.has(elem)
    out.push(_filaHTML(n, obsPorId, visible && pasa, abierto))
    for (const h of n.hijos) rec(h, visible && abierto && pasa, elem)
  }
  raices.forEach(r => rec(r, true, null))
  cont.innerHTML = out.join('')
  // Cuántas cuentas reales quedaron a la vista (las carpetas virtuales no
  // cuentan: no existen en el plan).
  return out.filter(h => !h.includes('display:none') && !h.includes('pr-virtual')).length
}

function _panelObs(cont, obs) {
  if (!obs.length) {
    cont.innerHTML = '<p class="reporte-vacio">Sin observaciones. El plan se puede conciliar.</p>'; return
  }
  const orden = [...obs].sort((a, b) =>
    (a.gravedad === b.gravedad ? 0 : a.gravedad === 'bloquea' ? -1 : 1) ||
    a.codigo.localeCompare(b.codigo, 'es', { numeric: true }))
  const porTipo = new Map()
  for (const o of orden) {
    if (!porTipo.has(o.tipo)) porTipo.set(o.tipo, [])
    porTipo.get(o.tipo).push(o)
  }
  // Algunas observaciones se pueden resolver en bloque, pero solo donde la
  // respuesta no es criterio de nadie: los 9 elementos los fija la norma.
  const ACCION = {
    falta_elemento: { id: 'pr-crear-elementos', texto: '✚ Crear los elementos que faltan' },
    salto_de_nivel:   { id: 'pr-reapuntar', texto: '↳ Reapuntar las que ya tienen su nivel' },
    nombre_recortado: { id: 'pr-nombres',   texto: '✎ Tomar el nombre real de la cuenta' }
  }
  cont.innerHTML = [...porTipo.entries()].map(([tipo, lista]) => `
    <div style="margin-bottom:9px">
      <div class="pr-obs-tit">
        <span>${esc(ETIQUETA[tipo] || tipo)}</span><span class="pr-sub">${lista.length}</span>
        ${ACCION[tipo] ? `<button class="btn btn-small" id="${ACCION[tipo].id}">${ACCION[tipo].texto}</button>` : ''}
      </div>
      ${lista.slice(0, 40).map(o => `
        <div class="it ${o.gravedad === 'bloquea' ? '' : 'avisa'}" data-ir="${o.id}">
          <b>${esc(o.codigo)}</b> ${esc(o.msg)}
        </div>`).join('')}
      ${lista.length > 40 ? `<div class="pr-sub">… y ${lista.length - 40} más del mismo tipo</div>` : ''}
    </div>`).join('')
}

/**
 * Pide confirmación antes de guardar. Es un paso aparte a propósito: el usuario
 * ve qué campo cambia, de qué a qué, y qué se va a arrastrar con el cambio.
 */
function _confirmar({ fila, campo, antes, despues, aviso, reapuntar }) {
  return new Promise(resolve => {
    const d = document.createElement('div')
    d.className = 'pr-conf'
    d.innerHTML = `
      <div><strong>${esc(CAMPOS_EDIT[campo].etiqueta)}</strong> de la cuenta
        <span class="pr-cod">${esc(fila.codigo)}</span> — ${esc(fila.nombre)}</div>
      <div style="margin-top:6px">
        <span style="opacity:.6;text-decoration:line-through">${esc(antes || '(vacío)')}</span>
        &nbsp;→&nbsp; <strong>${esc(despues || '(vacío)')}</strong>
      </div>
      ${aviso ? `<div style="margin-top:6px;color:#fbbf24">⚠ ${esc(aviso)}</div>` : ''}
      ${reapuntar?.length ? `<div style="margin-top:4px" class="pr-sub">Se reapuntan ${reapuntar.length} referencia(s).</div>` : ''}
      <div class="ac">
        <button class="btn btn-small btn-primary" data-ok>Confirmar cambio</button>
        <button class="btn btn-small" data-no>Cancelar</button>
      </div>`
    const host = document.getElementById('pr-confirm')
    host.innerHTML = ''; host.appendChild(d)
    d.querySelector('[data-ok]').addEventListener('click', () => { host.innerHTML = ''; resolve(true) })
    d.querySelector('[data-no]').addEventListener('click', () => { host.innerHTML = ''; resolve(false) })
    d.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
}

/**
 * El mismo árbol, dos modos.
 *   soloLectura = false → revisión: edita, borra, valida y concilia.
 *   soloLectura = true  → plan oficial: se ve igual, pero nada se toca.
 * No son dos pantallas parecidas: es la misma, con las acciones apagadas. Así
 * no hay forma de que una mejore y la otra se quede atrás.
 */
export async function renderRevisionPlan(host, cabecera = null, { soloLectura = false, extras = [] } = {}) {
  if (!document.getElementById('pr-css')) {
    const st = document.createElement('style'); st.id = 'pr-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  _ro = !!soloLectura
  const empresas = empresasDisponibles() || []
  _empresaId = _empresaId || empresaTrabajoCtx() || empresas[0]?.id

  // La barra va en el encabezado de la card cuando hay dónde ponerla; si no,
  // encabeza la propia salida. Así el editor funciona igual suelto.
  const cab = cabecera || host
  cab.innerHTML = `
    <select id="pr-emp" class="pr-sel" title="Empresa cuyo plan se está revisando">${empresas.map(e =>
      `<option value="${e.id}" ${e.id === _empresaId ? 'selected' : ''}>${esc(e.nombre_comercial || e.codigo)}</option>`).join('')}</select>
    <div class="pr-grupo">
      <span class="pr-lbl">Nivel</span>
      <div class="pr-niveles" id="pr-niv">${[1,2,3,4,5,6,7].map(n =>
        `<button type="button" data-n="${n}" class="${n === 7 ? 'on' : ''}"
           title="Abrir el árbol hasta el nivel ${n}. Las flechas de cada cuenta mandan sobre esto.">${n}</button>`).join('')}</div>
    </div>
    <div class="pr-estado" id="pr-estado"></div>
    ${_ro ? '' : `<button class="btn btn-small" id="pr-nueva" title="Crear una cuenta que falta en el plan">+ Nueva cuenta</button>`}
    <div class="col-menu" id="pr-menu">
      <button type="button" class="card-menu-btn" id="pr-menu-btn" title="Más acciones">⋮</button>
      <div class="col-menu-dropdown" id="pr-menu-dd">
        ${_ro ? '' : `<label id="pr-cargar" style="cursor:pointer">📥 Cargar Excel a revisión</label>`}
        <label id="pr-exportar" style="cursor:pointer">📊 Descargar Excel del plan</label>
        ${extras.map(x => `<label data-extra="${x.id}" style="cursor:pointer">${x.label}</label>`).join('')}
        <label id="pr-recargar" style="cursor:pointer">↻ ${_ro ? 'Recargar' : 'Revalidar'}</label>
      </div>
    </div>`

  host.innerHTML = `
    <div id="pr-confirm"></div>
    <div class="pr-wrap">
      <div class="pr-lado" id="pr-lado">
        <span class="pr-lado-tit">ELEM</span>
        ${[1,2,3,4,5,6,7,8,9].map(n => `<button type="button" data-ef="${n}"
            title="${esc(ELEMENTOS_PCGE[String(n)] || ('Elemento ' + n))}">${n}</button>`).join('')}
        <button type="button" class="pr-lado-x" id="pr-lado-limpiar" title="Mostrar todos los elementos">✕</button>
      </div>
      <table class="pr-tabla">
        <thead><tr>
          <th style="min-width:170px">Código</th><th style="width:100%">Nombre</th>
          <th>Padre</th><th>Moneda</th><th>Destino Debe</th><th>Destino Haber</th><th>Cuelgan</th><th></th>
        </tr></thead>
        <tbody id="pr-body"><tr><td colspan="8" class="reporte-vacio">Cargando…</td></tr></tbody>
      </table>
    </div>
    ${_ro ? '' : `<div style="padding:11px 0 0;font-weight:600;border-top:1px solid var(--border-color,#2a3344);margin-top:11px">Observaciones</div>`}
    <div class="pr-obs" id="pr-obsp"${_ro ? ' style="display:none"' : ''}></div>
    <input type="file" id="pr-file" accept=".xlsx,.xls" style="display:none">`

  const body = host.querySelector('#pr-body')
  const estado = cab.querySelector('#pr-estado')
  const obsp = host.querySelector('#pr-obsp')

  // El menú ⋮ se cierra al hacer clic afuera: un solo listener por página,
  // como el resto de los menús del sistema.
  const menu = cab.querySelector('#pr-menu')
  cab.querySelector('#pr-menu-btn').addEventListener('click', ev => {
    ev.stopPropagation(); menu.classList.toggle('open')
  })
  if (!window._prMenuListener) {
    window._prMenuListener = true
    document.addEventListener('click', ev => {
      const m = document.getElementById('pr-menu')
      if (m && !m.contains(ev.target)) m.classList.remove('open')
    })
  }
  let nivelApertura = 7

  const refrescar = async (releer = true) => {
    if (releer) {
      body.innerHTML = '<tr><td colspan="8" class="reporte-vacio">Cargando…</td></tr>'
      _filas = soloLectura ? await cargarPlanOficial(_empresaId) : await cargarRevision(_empresaId)
    }
    if (!_filas.length) {
      body.innerHTML = `<tr><td colspan="8" class="reporte-vacio">${soloLectura
        ? 'Esta empresa todavía no tiene plan de cuentas. Entrá al modo revisión para cargarlo.'
        : 'No hay ningún plan en revisión para esta empresa. Cargá el Excel para empezar.'}</td></tr>`
      estado.innerHTML = ''; obsp.innerHTML = ''; return
    }
    // En el plan oficial no se validan observaciones: lo que está aplicado ya
    // pasó por la revisión, y marcar en rojo cuentas que no se pueden tocar acá
    // sería señalar un problema sin dar la herramienta para arreglarlo.
    _obs = soloLectura ? [] : detectarObservaciones(_filas)
    const raices = marcarObs(armarArbol(_filas), _obs)
    const visibles = _pintar(body, raices, _obs, nivelApertura)
    const filtrado = _elemFiltro.size > 0
    const cuenta = filtrado
      ? `${visibles.toLocaleString('es-PE')} de ${_filas.length.toLocaleString('es-PE')} cuentas`
      : `${_filas.length.toLocaleString('es-PE')} cuentas`
    if (!soloLectura) _panelObs(obsp, _obs)

    const inactivas = soloLectura ? _filas.filter(f => f.activo === false).length : 0
    const b = bloqueantes(_obs).length
    estado.innerHTML = soloLectura
      ? `<span class="pr-cuenta${filtrado ? ' filtrado' : ''}">${cuenta}${
            inactivas ? ' · ' + inactivas + ' inactivas' : ''}</span>
         <span class="pr-pill ok">Solo lectura</span>`
      : `<span class="pr-cuenta${filtrado ? ' filtrado' : ''}">${cuenta}</span>${_pill(_obs)}
      <button class="btn btn-small ${b ? '' : 'btn-primary'}" id="pr-conciliar" ${b ? 'disabled' : ''}
        title="${b ? 'Quedan ' + b + ' observación(es) que bloquean' : 'Aplicar el plan al sistema'}">
        ${b ? '🔒 Bloqueado' : '✓ Conciliar y aplicar'}</button>`
  }

  // ── cambiar de empresa ───────────────────────────────────────────────────
  cab.querySelector('#pr-emp').addEventListener('change', e => {
    _empresaId = Number(e.target.value); _colapsados.clear(); _abiertos.clear(); refrescar()
  })

  // ── nivel máximo visible ─────────────────────────────────────────────────
  // Filtro por elemento PCGE (franja izquierda). Multiselect: cada botón
  // alterna su rama completa.
  const lado = host.querySelector('#pr-lado')
  const pintarLado = () => {
    lado?.querySelectorAll('[data-ef]').forEach(b =>
      b.classList.toggle('on', _elemFiltro.has(b.dataset.ef)))
    lado?.querySelector('#pr-lado-limpiar')?.classList.toggle('activo', _elemFiltro.size > 0)
  }
  lado?.querySelectorAll('[data-ef]').forEach(b => b.addEventListener('click', () => {
    const e = b.dataset.ef
    if (_elemFiltro.has(e)) _elemFiltro.delete(e); else _elemFiltro.add(e)
    pintarLado(); refrescar(false)
  }))
  lado?.querySelector('#pr-lado-limpiar')?.addEventListener('click', () => {
    _elemFiltro.clear(); pintarLado(); refrescar(false)
  })
  pintarLado()

  cab.querySelectorAll('#pr-niv button').forEach(b => b.addEventListener('click', () => {
    cab.querySelectorAll('#pr-niv button').forEach(x => x.classList.remove('on'))
    b.classList.add('on'); nivelApertura = Number(b.dataset.n)
    // El botón de nivel reinicia lo que se abrió o cerró a mano: es "volver a
    // empezar desde este nivel", no un filtro que se suma a lo anterior.
    _colapsados.clear(); _abiertos.clear(); refrescar(false)
  }))

  cab.querySelector('#pr-recargar').addEventListener('click', () => { menu.classList.remove('open'); refrescar(true) })

  // ── bajar el plan como Excel, con la estructura de la plantilla ──────────
  cab.querySelector('#pr-exportar').addEventListener('click', async () => {
    menu.classList.remove('open')
    if (!_filas.length) { showToast('No hay nada en revisión para exportar', 'info'); return }
    const e = (empresas.find(x => x.id === _empresaId) || {})
    try {
      const n = _ro
        ? await exportarPlanExcelDesde(_filas, e.nombre_comercial || e.codigo || '')
        : await exportarRevisionExcel(_empresaId, e.nombre_comercial || e.codigo || '')
      showToast(`${n} cuentas exportadas`, 'success')
    } catch (err) { showToast('No se pudo exportar: ' + err.message, 'danger') }
  })

  // ── cargar el Excel ──────────────────────────────────────────────────────
  const file = host.querySelector('#pr-file')
  for (const x of extras) {
    cab.querySelector(`[data-extra="${x.id}"]`)?.addEventListener('click', () => {
      menu.classList.remove('open'); x.accion()
    })
  }
  cab.querySelector('#pr-cargar')?.addEventListener('click', () => { menu.classList.remove('open'); file.click() })
  file.addEventListener('change', async ev => {
    const f = ev.target.files?.[0]; if (!f) return
    ev.target.value = ''
    if (_filas.length && !confirm(
      `Ya hay ${_filas.length} cuentas en revisión para esta empresa.\n\n` +
      'Cargar el archivo nuevo las reemplaza por completo, incluidas las correcciones hechas acá.\n\n¿Continuar?')) return
    try {
      const n = await cargarARevision(f, _empresaId)
      showToast(`${n} cuentas cargadas a revisión`, 'success')
      _colapsados.clear(); _abiertos.clear(); await refrescar()
    } catch (e) { showToast('No se pudo cargar: ' + e.message, 'danger') }
  })

  // ── plegar / desplegar y edición ─────────────────────────────────────────
  body.addEventListener('click', async ev => {
    // ── borrar una cuenta ──────────────────────────────────────────────────
    const del = ev.target.closest('[data-del]')
    if (del) {
      const id = Number(del.dataset.del)
      const fila = _filas.find(f => f.id === id); if (!fila) return
      const imp = impactoDeBorrar(fila, _filas)
      if (imp.hijos.length) {
        showToast(`${fila.codigo} tiene ${imp.hijos.length} cuenta(s) colgando. Reapuntalas o borralas primero.`, 'danger')
        return
      }
      const extra = imp.destino.length
        ? `\n\n${imp.destino.length} cuenta(s) la usan como destino; se les va a vaciar ese campo:\n` +
          imp.destino.slice(0, 6).map(f => '  ' + f.codigo).join('\n') + (imp.destino.length > 6 ? '\n  …' : '')
        : ''
      if (!confirm(`Quitar de la revisión:\n\n  ${fila.codigo} — ${fila.nombre}${extra}\n\n` +
                   'Esto no toca el plan oficial, solo la revisión. ¿Continuar?')) return
      try {
        const r = await eliminarCuenta(id, _empresaId)
        showToast(`${r.codigo} eliminada${r.destinoLimpiado ? ` · ${r.destinoLimpiado} destino(s) vaciados` : ''}`, 'success')
        _colapsados.delete(id); _abiertos.delete(id)
        await refrescar()
      } catch (e) { showToast('No se pudo eliminar: ' + e.message, 'danger') }
      return
    }

    const tog = ev.target.closest('[data-tog]')
    if (tog) {
      const id = Number(tog.dataset.tog)
      const fila = _filas.find(f => f.id === id)
      const niv = fila ? (fila.nivel || fila.codigo.length) : 99
      if (_expandido(id, niv, nivelApertura)) { _abiertos.delete(id); _colapsados.add(id) }
      else                                    { _colapsados.delete(id); _abiertos.add(id) }
      return refrescar(false)
    }
    const celda = ev.target.closest('[data-ed]')
    if (!celda || celda.querySelector('input')) return

    const id = Number(celda.dataset.ed), campo = celda.dataset.campo
    const fila = _filas.find(f => f.id === id); if (!fila) return
    const antes = fila[campo] || ''
    const previo = celda.innerHTML
    celda.innerHTML = `<input value="${esc(antes)}">`
    const inp = celda.querySelector('input'); inp.focus(); inp.select()

    const cerrar = () => { celda.innerHTML = previo }
    const aplicar = async () => {
      const valor = inp.value.trim()
      if (valor === String(antes)) return cerrar()
      const v = validarCampo(campo, valor, fila, _filas)
      if (!v.ok) { showToast(v.error, 'danger'); inp.focus(); return }
      cerrar()
      const sigue = await _confirmar({ fila, campo, antes, despues: valor, aviso: v.aviso, reapuntar: v.reapuntar })
      if (!sigue) return
      try {
        await guardarCampo(id, campo, valor, v.derivados || {}, v.reapuntar || [])
        showToast('Cambio guardado', 'success')
        await refrescar()
      } catch (e) { showToast('No se pudo guardar: ' + e.message, 'danger') }
    }
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); aplicar() }
      if (e.key === 'Escape') cerrar()
    })
    inp.addEventListener('blur', () => setTimeout(cerrar, 150))
  })

  // ── crear una cuenta a mano ──────────────────────────────────────────────
  cab.querySelector('#pr-nueva')?.addEventListener('click', async () => {
    const codigo = prompt('Código de la cuenta nueva (solo dígitos):')
    if (!codigo) return
    const nombre = prompt(`Nombre de la cuenta ${codigo.trim()}:`)
    if (!nombre) return
    try {
      const r = await crearCuenta({ codigo, nombre, empresaId: _empresaId })
      showToast(`${r.codigo} creada${r.codigo_padre ? ', colgando de ' + r.codigo_padre : ''}`, 'success')
      await refrescar()
    } catch (e) { showToast('No se pudo crear: ' + e.message, 'danger') }
  })

  // ── crear los elementos que faltan ───────────────────────────────────────
  obsp.addEventListener('click', async ev => {
    if (!ev.target.closest('#pr-crear-elementos')) return
    const faltan = [...new Set(_filas.filter(f => f.codigo.length === 2).map(f => f.codigo[0]))]
      .filter(d => !_filas.some(f => f.codigo === d)).sort()
    if (!faltan.length) { showToast('No falta ningún elemento', 'info'); return }
    const lista = faltan.map(d => `  ${d} — ${ELEMENTOS_PCGE[d] || 'elemento ' + d}`).join('\n')
    const cuantas = _filas.filter(f => f.codigo.length === 2 && faltan.includes(f.codigo[0])).length
    if (!confirm(
      `Se van a crear ${faltan.length} cuenta(s) de nivel 1:\n\n${lista}\n\n` +
      `Y ${cuantas} cuenta(s) de 2 dígitos van a pasar a colgar de su elemento.\n\n¿Continuar?`)) return
    try {
      const r = await crearElementosFaltantes(_empresaId)
      showToast(`${r.creados.length} elemento(s) creados · ${r.reapuntadas} cuenta(s) reapuntadas`, 'success')
      _colapsados.clear(); _abiertos.clear()
      await refrescar()
    } catch (e) { showToast('No se pudo: ' + e.message, 'danger') }
  })

  // ── reapuntar los saltos de nivel resolubles ─────────────────────────────
  obsp.addEventListener('click', async ev => {
    if (!ev.target.closest('#pr-reapuntar')) return
    // Se arma la lista antes de tocar nada, para que la confirmación diga
    // exactamente qué cuenta cambia de padre y a cuál.
    const porCodigo = new Map()
    for (const f of _filas) if (!porCodigo.has(f.codigo)) porCodigo.set(f.codigo, f)
    const previo = []
    for (const f of _filas) {
      if (!f.codigo_padre || !porCodigo.has(f.codigo_padre)) continue
      const nP = porCodigo.get(f.codigo_padre).nivel || f.codigo_padre.length
      const nH = f.nivel || f.codigo.length
      if (nH - nP <= 1) continue
      const medio = f.codigo.slice(0, nP + 1)
      if (porCodigo.has(medio)) previo.push(`  ${f.codigo}: ${f.codigo_padre} → ${medio}`)
    }
    if (!previo.length) {
      showToast('Ningún salto se puede resolver solo: falta crear los niveles intermedios', 'info'); return
    }
    const muestra = previo.slice(0, 15).join('\n') + (previo.length > 15 ? `\n  … y ${previo.length - 15} más` : '')
    if (!confirm(`${previo.length} cuenta(s) van a cambiar de padre:\n\n${muestra}\n\n¿Continuar?`)) return
    try {
      const r = await reapuntarSaltosDeNivel(_empresaId)
      showToast(`${r.length} cuenta(s) reapuntadas`, 'success')
      await refrescar()
    } catch (e) { showToast('No se pudo: ' + e.message, 'danger') }
  })

  // ── tomar el nombre real en los destinos escritos a medias ──────────────
  obsp.addEventListener('click', async ev => {
    if (!ev.target.closest('#pr-nombres')) return
    const cuantos = _obs.filter(o => o.tipo === 'nombre_recortado').length
    if (!confirm(
      `${cuantos} denominación(es) de destino se van a reemplazar por el nombre real de esa cuenta.\n\n` +
      'Solo se tocan las que ya apuntan al código correcto y tienen el texto a medias. ' +
      'Las que apuntan a otra cuenta quedan como están, porque ahí puede estar mal el código.\n\n¿Continuar?')) return
    try {
      const n = await corregirDenominacionesDestino(_empresaId)
      showToast(`${n} denominación(es) corregidas`, 'success')
      await refrescar()
    } catch (e) { showToast('No se pudo: ' + e.message, 'danger') }
  })

  // ── click en una observación: ir a su fila ───────────────────────────────
  obsp.addEventListener('click', ev => {
    const it = ev.target.closest('[data-ir]'); if (!it) return
    const tr = body.querySelector(`tr[data-id="${it.dataset.ir}"]`)
    if (!tr) { showToast('Esa cuenta está oculta por el nivel elegido', 'info'); return }
    tr.scrollIntoView({ block: 'center', behavior: 'smooth' })
    tr.classList.add('pr-foco'); setTimeout(() => tr.classList.remove('pr-foco'), 1600)
  })

  // ── conciliar ────────────────────────────────────────────────────────────
  estado.addEventListener('click', async ev => {
    if (!ev.target.closest('#pr-conciliar')) return

    // Se revalida contra la BASE, no contra lo que hay en memoria: entre que se
    // pintó la pantalla y se apretó el botón alguien pudo tocar la revisión.
    let filas, obs
    try {
      filas = await cargarRevision(_empresaId)
      obs = detectarObservaciones(filas)
    } catch (e) { showToast('No se pudo revalidar: ' + e.message, 'danger'); return }

    const b = bloqueantes(obs).length
    if (b) {
      showToast(`Quedan ${b} observación(es) que bloquean. Se recargó la lista.`, 'danger')
      _filas = filas; await refrescar(false); return
    }
    _abrirAplicar(filas, empresas)
  })

  /**
   * Pregunta a qué empresas se aplica y recién entonces abre el importador.
   * El plan saneado es uno solo (el de la empresa en revisión), pero se puede
   * aplicar a varias: es el mismo plan contable para todas las empresas del
   * tenant. Por eso es multiselect y no un sí/no.
   */
  function _abrirAplicar(filas, lista) {
    const prev = document.getElementById('pr-aplicar'); if (prev) prev.remove()
    const nom = e => e.nombre_comercial || e.codigo
    const enRevision = lista.find(e => e.id === _empresaId)

    const caja = document.createElement('div')
    caja.className = 'pr-conf'; caja.id = 'pr-aplicar'
    caja.innerHTML = `
      <div><strong>Aplicar el plan de cuentas</strong></div>
      <div style="margin-top:6px">
        ${filas.length.toLocaleString('es-PE')} cuentas saneadas, revisadas sobre
        <strong>${esc(nom(enRevision) || '—')}</strong>. ¿A qué empresas se aplican?
      </div>
      <div style="display:flex;gap:14px;flex-wrap:wrap;margin:10px 0 2px">
        ${lista.map(e => `
          <label style="display:flex;gap:6px;align-items:center;cursor:pointer">
            <input type="checkbox" class="pr-emp-chk" value="${e.id}" ${e.id === _empresaId ? 'checked' : ''}>
            ${esc(nom(e))}</label>`).join('')}
      </div>
      <div class="pr-sub" style="margin-top:6px">
        El importador muestra primero la comparativa contra lo que hay hoy en cada empresa y
        avisa si alguna cuenta en uso por el motor de asientos va a desaparecer. Nada se aplica
        hasta que lo confirmes ahí.
      </div>
      <div class="ac">
        <button class="btn btn-small btn-primary" data-ir>Ver la comparativa</button>
        <button class="btn btn-small" data-no>Cancelar</button>
      </div>`
    const slot = document.getElementById('pr-confirm')
    slot.innerHTML = ''; slot.appendChild(caja)
    caja.scrollIntoView({ block: 'nearest', behavior: 'smooth' })

    caja.querySelector('[data-no]').addEventListener('click', () => caja.remove())
    caja.querySelector('[data-ir]').addEventListener('click', async () => {
      const ids = [...caja.querySelectorAll('.pr-emp-chk:checked')].map(c => Number(c.value))
      if (!ids.length) { showToast('Elegí al menos una empresa', 'danger'); return }
      caja.remove()
      try {
        // Se usa el import ESTÁTICO de arriba, no uno dinámico: un import con
        // otra versión en la URL crea una segunda instancia del módulo, con su
        // propio _archivo. El modal quedaba leyendo el de la instancia vacía y
        // avisaba "Primero carga el archivo" con el plan ya cargado al lado.
        abrirImportadorPlanCuentas({
          revision: { filas, etiqueta: `Plan revisado en ${nom(enRevision) || 'revisión'}` }
        })
        // Deja marcadas las empresas elegidas acá, para no pedirlas dos veces.
        setTimeout(() => {
          document.querySelectorAll('#modal-importar-plan .ip-chk').forEach(c => {
            c.checked = ids.includes(Number(c.value))
          })
        }, 60)
      } catch (e) { showToast('No se pudo abrir el importador: ' + e.message, 'danger') }
    })
  }

  await refrescar()
}

/** Para que el importador sepa si puede aplicar. */
export async function revisionConciliada(empresaId) {
  const filas = await cargarRevision(empresaId)
  if (!filas.length) return { hay: false, bloquean: 0 }
  return { hay: true, bloquean: bloqueantes(detectarObservaciones(filas)).length, total: filas.length }
}
