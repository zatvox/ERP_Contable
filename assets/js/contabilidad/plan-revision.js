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
import { supabase, empresaTrabajoCtx } from '../supabase-client.js?v=37'
import { empresasDisponibles } from '../empresa.js?v=37'
import { showToast } from '../helpers.js?v=37'
import { mostrarCarga, actualizarCarga, ocultarCarga } from '../animaciones/index.js?v=37'
import { mapearColumnas } from './importar-plan.js?v=37'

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
let _colapsados = new Set()
let _abiertos = new Set()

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
    if (f.codigo_padre && !existe(f.codigo_padre)) {
      add(f, 'padre_inexistente',
        `${f.codigo} cuelga de ${f.codigo_padre}, que no está en el plan. ` +
        'O se agrega esa cuenta, o esta queda como raíz dejando el padre vacío.', 'codigo_padre')
    } else if (f.codigo.length > 2) {
      if (!f.codigo_padre) {
        add(f, 'sin_padre', `${f.codigo} no declara de qué cuenta cuelga.`, 'codigo_padre')
      } else if (!f.codigo.startsWith(f.codigo_padre)) {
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
        add(f, 'destino_desalineado',
          `${f.codigo} manda el ${lado} a ${cod}, que el archivo nombra "${den}" pero en realidad es "${real}". ` +
          'El código existe, así que ninguna otra revisión lo detiene: hay que confirmar cuál de los dos está bien.',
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

  const raices = []
  for (const n of nodos.values()) {
    const p = n.f.codigo_padre ? porCodigo.get(n.f.codigo_padre) : null
    if (p && p !== n) p.hijos.push(n); else raices.push(n)
  }
  const orden = (a, b) => a.f.codigo.localeCompare(b.f.codigo, 'es', { numeric: true })
  const contar = n => {
    n.hijos.sort(orden)
    n.cuentas = n.hijos.length
    for (const h of n.hijos) { contar(h); n.cuentas += h.cuentas }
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
// 5 · LA PANTALLA
// ════════════════════════════════════════════════════════════════════════════

const _CSS = `
.pr-barra{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--border,#2a3344)}
.pr-niveles{display:flex;gap:4px}
.pr-niveles button{min-width:30px;padding:3px 8px;border-radius:6px;border:1px solid var(--border,#2a3344);
  background:transparent;color:inherit;cursor:pointer;font-size:calc(12px * var(--font-scale,1))}
.pr-niveles button.on{background:var(--accent,#3b82f6);color:#fff;border-color:transparent}
.pr-estado{margin-left:auto;display:flex;gap:8px;align-items:center}
.pr-pill{padding:3px 10px;border-radius:999px;font-size:calc(11px * var(--font-scale,1));font-weight:600}
.pr-pill.ok{background:#14532d;color:#bbf7d0}
.pr-pill.mal{background:#7f1d1d;color:#fecaca}
.pr-pill.avisa{background:#78350f;color:#fde68a}
.pr-wrap{max-height:62vh;overflow:auto;padding:0 14px}
.pr-tabla{width:100%;border-collapse:collapse;font-size:calc(12px * var(--font-scale,1))}
.pr-tabla th{position:sticky;top:0;background:var(--bg-2,#1b2231);z-index:2;text-align:left;
  padding:7px 8px;border-bottom:1px solid var(--border,#2a3344);font-weight:600}
.pr-tabla td{padding:4px 8px;border-bottom:1px solid rgba(255,255,255,.04);vertical-align:middle}
.pr-tabla tr.pr-n2{font-weight:700}
.pr-tabla tr.pr-mal{background:rgba(220,38,38,.10)}
.pr-tabla tr.pr-avisa{background:rgba(245,158,11,.08)}
.pr-tabla tr:hover{background:rgba(255,255,255,.04)}
.pr-cod{font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}
.pr-tog{cursor:pointer;user-select:none;display:inline-block;width:14px;opacity:.65}
.pr-sub{opacity:.6;font-size:calc(11px * var(--font-scale,1));white-space:nowrap}
.pr-edit{cursor:text;border-bottom:1px dashed transparent;padding:1px 3px;border-radius:3px}
.pr-edit:hover{border-bottom-color:var(--accent,#3b82f6);background:rgba(59,130,246,.10)}
.pr-edit input{width:100%;background:var(--bg-1,#0f1522);color:inherit;border:1px solid var(--accent,#3b82f6);
  border-radius:4px;padding:2px 5px;font:inherit}
.pr-chip{display:inline-block;padding:1px 6px;border-radius:4px;font-size:calc(10px * var(--font-scale,1));
  margin-left:5px;background:#7f1d1d;color:#fecaca;cursor:help}
.pr-chip.avisa{background:#78350f;color:#fde68a}
.pr-obs{padding:10px 14px;max-height:30vh;overflow:auto}
.pr-obs .it{padding:6px 9px;border-left:3px solid #dc2626;background:rgba(220,38,38,.07);
  margin-bottom:5px;border-radius:0 5px 5px 0;cursor:pointer}
.pr-obs .it.avisa{border-left-color:#f59e0b;background:rgba(245,158,11,.07)}
.pr-obs .it:hover{background:rgba(255,255,255,.07)}
.pr-obs .it b{font-family:ui-monospace,Menlo,Consolas,monospace}
.pr-conf{background:var(--bg-2,#1b2231);border:1px solid var(--accent,#3b82f6);border-radius:8px;
  padding:11px 13px;margin:8px 0}
.pr-conf .ac{display:flex;gap:8px;margin-top:9px}
.pr-foco{outline:2px solid var(--accent,#3b82f6);outline-offset:-2px}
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
  const sangria = (Math.max(0, (f.nivel || f.codigo.length) - 2)) * 15
  const tog = n.hijos.length
    ? `<span class="pr-tog" data-tog="${f.id}" title="${abierto ? 'Plegar' : 'Desplegar'} ${n.hijos.length} cuenta(s)">${abierto ? '▾' : '▸'}</span>`
    : '<span class="pr-tog"></span>'
  const chips = o.length
    ? `<span class="pr-chip ${bloquea ? '' : 'avisa'}" title="${esc(o.map(x => x.msg).join(' · '))}">${o.length}</span>` : ''
  const ed = (campo, val) =>
    `<span class="pr-edit" data-ed="${f.id}" data-campo="${campo}">${esc(val || '—')}</span>`

  return `<tr data-id="${f.id}" data-nivel="${f.nivel || f.codigo.length}" class="${clase} pr-n${f.nivel || f.codigo.length}"
            style="${nivelVisible ? '' : 'display:none'}">
    <td style="padding-left:${6 + sangria}px" class="pr-cod">${tog} ${ed('codigo', f.codigo)}${chips}</td>
    <td>${ed('nombre', f.nombre)}</td>
    <td class="pr-cod">${ed('codigo_padre', f.codigo_padre)}</td>
    <td>${ed('moneda', f.moneda)}</td>
    <td class="pr-cod">${ed('cuenta_destino_debe', f.cuenta_destino_debe)}</td>
    <td class="pr-cod">${ed('cuenta_destino_haber', f.cuenta_destino_haber)}</td>
    <td class="pr-sub">${n.cuentas ? n.cuentas + ' ctas' : ''}${n.obs ? ' · ' + n.obs + ' obs' : ''}</td>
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
  const rec = (n, visible) => {
    const niv = n.f.nivel || n.f.codigo.length
    const abierto = _expandido(n.f.id, niv, nivelApertura)
    // Una fila se ve si su padre está abierto. El nivel ya no la oculta por su
    // cuenta: decide el estado inicial de las flechas, nada más.
    out.push(_filaHTML(n, obsPorId, visible, abierto))
    for (const h of n.hijos) rec(h, visible && abierto)
  }
  raices.forEach(r => rec(r, true))
  cont.innerHTML = out.join('')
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
  cont.innerHTML = [...porTipo.entries()].map(([tipo, lista]) => `
    <div style="margin-bottom:9px">
      <div style="font-weight:600;margin-bottom:4px">
        ${esc(ETIQUETA[tipo] || tipo)} <span class="pr-sub">· ${lista.length}</span>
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

export async function renderRevisionPlan(host) {
  if (!document.getElementById('pr-css')) {
    const st = document.createElement('style'); st.id = 'pr-css'; st.textContent = _CSS; document.head.appendChild(st)
  }
  const empresas = empresasDisponibles() || []
  _empresaId = _empresaId || empresaTrabajoCtx() || empresas[0]?.id

  host.innerHTML = `
    <div class="pr-barra">
      <div><label class="pr-sub">Empresa</label><br>
        <select id="pr-emp">${empresas.map(e =>
          `<option value="${e.id}" ${e.id === _empresaId ? 'selected' : ''}>${esc(e.nombre_comercial || e.codigo)}</option>`).join('')}</select>
      </div>
      <div><label class="pr-sub">Mostrar hasta el nivel</label><br>
        <div class="pr-niveles" id="pr-niv">${[1,2,3,4,5,6,7].map(n =>
          `<button type="button" data-n="${n}" class="${n === 7 ? 'on' : ''}"
             title="Abrir el árbol hasta el nivel ${n}. Las flechas de cada cuenta mandan sobre esto.">${n}</button>`).join('')}</div>
      </div>
      <button class="btn btn-small" id="pr-cargar">📥 Cargar Excel a revisión</button>
      <button class="btn btn-small" id="pr-recargar">↻ Revalidar</button>
      <div class="pr-estado" id="pr-estado"></div>
    </div>
    <div id="pr-confirm" style="padding:0 14px"></div>
    <div class="pr-wrap">
      <table class="pr-tabla">
        <thead><tr>
          <th style="min-width:190px">Código</th><th style="min-width:240px">Nombre</th>
          <th>Padre</th><th>Moneda</th><th>Destino Debe</th><th>Destino Haber</th><th>Cuelgan</th>
        </tr></thead>
        <tbody id="pr-body"><tr><td colspan="7" class="reporte-vacio">Cargando…</td></tr></tbody>
      </table>
    </div>
    <div style="padding:10px 14px 0;font-weight:600;border-top:1px solid var(--border,#2a3344)">Observaciones</div>
    <div class="pr-obs" id="pr-obsp"></div>
    <input type="file" id="pr-file" accept=".xlsx,.xls" style="display:none">`

  const body = host.querySelector('#pr-body')
  const estado = host.querySelector('#pr-estado')
  const obsp = host.querySelector('#pr-obsp')
  let nivelApertura = 7

  const refrescar = async (releer = true) => {
    if (releer) {
      body.innerHTML = '<tr><td colspan="7" class="reporte-vacio">Cargando…</td></tr>'
      _filas = await cargarRevision(_empresaId)
    }
    if (!_filas.length) {
      body.innerHTML = '<tr><td colspan="7" class="reporte-vacio">No hay ningún plan en revisión para esta empresa. Cargá el Excel para empezar.</td></tr>'
      estado.innerHTML = ''; obsp.innerHTML = ''; return
    }
    _obs = detectarObservaciones(_filas)
    const raices = marcarObs(armarArbol(_filas), _obs)
    _pintar(body, raices, _obs, nivelApertura)
    _panelObs(obsp, _obs)
    const b = bloqueantes(_obs).length
    estado.innerHTML = `<span class="pr-sub">${_filas.length} cuentas</span> ${_pill(_obs)}
      <button class="btn btn-small ${b ? '' : 'btn-primary'}" id="pr-conciliar" ${b ? 'disabled' : ''}
        title="${b ? 'Quedan ' + b + ' observación(es) que bloquean' : 'Aplicar el plan al sistema'}">
        ${b ? '🔒 Bloqueado' : '✓ Conciliar y aplicar'}</button>`
  }

  // ── cambiar de empresa ───────────────────────────────────────────────────
  host.querySelector('#pr-emp').addEventListener('change', e => {
    _empresaId = Number(e.target.value); _colapsados.clear(); _abiertos.clear(); refrescar()
  })

  // ── nivel máximo visible ─────────────────────────────────────────────────
  host.querySelectorAll('#pr-niv button').forEach(b => b.addEventListener('click', () => {
    host.querySelectorAll('#pr-niv button').forEach(x => x.classList.remove('on'))
    b.classList.add('on'); nivelApertura = Number(b.dataset.n)
    // El botón de nivel reinicia lo que se abrió o cerró a mano: es "volver a
    // empezar desde este nivel", no un filtro que se suma a lo anterior.
    _colapsados.clear(); _abiertos.clear(); refrescar(false)
  }))

  host.querySelector('#pr-recargar').addEventListener('click', () => refrescar(true))

  // ── cargar el Excel ──────────────────────────────────────────────────────
  const file = host.querySelector('#pr-file')
  host.querySelector('#pr-cargar').addEventListener('click', () => file.click())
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

  // ── click en una observación: ir a su fila ───────────────────────────────
  obsp.addEventListener('click', ev => {
    const it = ev.target.closest('[data-ir]'); if (!it) return
    const tr = body.querySelector(`tr[data-id="${it.dataset.ir}"]`)
    if (!tr) { showToast('Esa cuenta está oculta por el nivel elegido', 'info'); return }
    tr.scrollIntoView({ block: 'center', behavior: 'smooth' })
    tr.classList.add('pr-foco'); setTimeout(() => tr.classList.remove('pr-foco'), 1600)
  })

  // ── conciliar ────────────────────────────────────────────────────────────
  estado.addEventListener('click', ev => {
    if (!ev.target.closest('#pr-conciliar')) return
    const b = bloqueantes(_obs).length
    if (b) { showToast(`Quedan ${b} observación(es) que bloquean`, 'danger'); return }
    showToast('Plan conciliado. Abrí «Importar plan» para aplicarlo al sistema.', 'success')
  })

  await refrescar()
}

/** Para que el importador sepa si puede aplicar. */
export async function revisionConciliada(empresaId) {
  const filas = await cargarRevision(empresaId)
  if (!filas.length) return { hay: false, bloquean: 0 }
  return { hay: true, bloquean: bloqueantes(detectarObservaciones(filas)).length, total: filas.length }
}
