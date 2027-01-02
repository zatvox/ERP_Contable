// ============================================================================
// comandos/corregir-unidades.js — Corregir las UNIDADES de una guía de ingreso
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
// EL CASO QUE LO ORIGINÓ (guía EG07-1057, BENJI, 05/08/2026)
//   26 lotes de TAFETA BOLSILLERO, cada uno = 1 rollo. La recepción grabó el
//   TOTAL de la factura (26) en la línea de CADA lote → 26 × 26 = 676 unidades
//   donde debían ser 26. Como esos lotes ya tuvieron ventas,
//   `_planRevertirGuiaIngreso` se bloquea y no se puede arreglar desde
//   "Editar líneas".
//
// POR QUÉ NO SE TOCA NINGÚN IMPORTE (verificado en el esquema, 2026-12-19)
//   `detalle_ventas` NO tiene columna de unidades: tiene cantidad (kg/metros),
//   precio_unitario y costo_unitario, y este último está documentado como
//   "costo en PEN/kg". O sea el dinero se calcula SIEMPRE sobre kg, nunca
//   sobre rollos. Corregir unidades no cambia ni una venta, ni un margen, ni
//   un asiento contable. Esto es lo que hace que la corrección sea segura.
//
// QUÉ SE CORRIGE Y QUÉ SE DERIVA SOLO
//   Se escribe:  kardex.cantidad_unidades_entrada / _salida / saldo_unidades
//                detalle_guias_ingreso_compra.cantidad_unidades
//                detalle_guias_despacho_venta.cantidad_unidades
//   Se deriva:   stock_ubicaciones  → es VISTA del kardex
//                lotes.cantidad_unidades → trigger lotes_cantidad_desde_kardex
//   NO se toca:  detalle_ventas, asientos, CxC/CxP — no dependen de unidades.
//
// DE DÓNDE SALE EL NÚMERO CORRECTO
//   Unidades de ENTRADA de un lote, en este orden:
//     1) cuántos bultos reales tiene (`lote_bultos` con peso > 0) — misma
//        fuente que `_sincronizarCantidadDesdeBultos` al recibir la guía;
//     2) el valor que el usuario tipee en "Unidades por lote";
//     3) patrón detectado: si TODOS los lotes de la guía tienen las mismas
//        unidades y ese número coincide con la cantidad de lotes, es el bug
//        clásico de "se grabó el total de la factura en cada línea" → 1 c/u.
//   Si no aplica ninguno, el lote se omite en vez de inventar un número.
//
//   OJO (verificado 2026-12-19 contra la guía EG07-1057): esos 26 lotes NO
//   tienen filas en `lote_bultos`, al contrario de lo que suponía el handoff.
//   Por eso existen los caminos 2 y 3.
//   Unidades de SALIDA = SIEMPRE recalculadas en proporción al peso con el
//   peso/unidad ya corregido, y topadas para que el saldo nunca quede
//   negativo. NO se toman de la guía de despacho: verificado contra
//   EG07-1057, esas guías arrastran exactamente el mismo número mal (26),
//   porque se armaron leyendo el lote ya corrupto. Confiar en ellas
//   propagaba el bug y dejaba los saldos en −25. La guía de despacho se
//   corrige también, no se usa como fuente.
import { supabase } from '../supabase-client.js?v=67'
import { registrarAuditoria } from '../auditoria-log.js?v=67'

const n2 = v => (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })

// ── FASE 1 · DIAGNÓSTICO (solo lectura) ────────────────────────────────────
export async function diagnosticarUnidadesGuia(numeroGuia, unidadesPorLote = '') {
  const lineas = []
  const push = (tipo, texto) => lineas.push({ tipo, texto })
  const guiaTxt = String(numeroGuia || '').trim()
  if (!guiaTxt) { push('error', '✗ Indica el N° de guía de ingreso.'); return { lineas, propuesta: null } }

  push('info', `$ diagnosticar-unidades "${guiaTxt}"`)
  push('info', 'Modo SOLO LECTURA: no se escribe nada todavía.')

  // 1 · La guía
  const { data: guias, error: eG } = await supabase
    .from('guias_ingreso_compra').select('*').eq('numero_guia', guiaTxt).limit(5)
  if (eG) { push('error', '✗ Error leyendo la guía: ' + eG.message); return { lineas, propuesta: null } }
  if (!guias?.length) {
    // Las consultas van filtradas por la empresa de trabajo (supabase-client):
    // una guía de BENJI no se ve desde JHIRO. Decirlo evita media hora de
    // buscar un bug que no existe.
    const { nombreEmpresa } = await import('../empresa.js?v=67').catch(() => ({}))
    const emp = (await import('../supabase-client.js?v=67')).empresaTrabajoCtx?.()
    push('error', `✗ No existe ninguna guía de ingreso "${guiaTxt}" en la empresa de trabajo actual${emp ? ` (${nombreEmpresa?.(emp) || 'id ' + emp})` : ''}.`)
    push('info', 'Si la guía es de otra empresa, cámbiala arriba a la derecha y vuelve a ejecutar.')
    return { lineas, propuesta: null }
  }
  if (guias.length > 1) {
    // Los N° de documento se repiten entre empresas: hay que desambiguar.
    push('error', `✗ Hay ${guias.length} guías con ese número (empresas distintas). Afina el número.`)
    return { lineas, propuesta: null }
  }
  const guia = guias[0]
  push('ok', `✓ Guía ${guia.numero_guia} · ${guia.fecha || 's/f'} · empresa ${guia.empresa_id}`)

  // 2 · Líneas de la guía → lotes involucrados
  const { data: det } = await supabase
    .from('detalle_guias_ingreso_compra').select('*').eq('guia_id', guia.id)
  const loteIds = [...new Set((det || []).map(d => d.lote_id).filter(Boolean))]
  if (!loteIds.length) { push('error', '✗ La guía no tiene líneas con lote.'); return { lineas, propuesta: null } }
  push('info', `· ${loteIds.length} lote(s) en la guía.`)

  // 3 · Lotes, bultos y kardex
  const [{ data: lotes }, { data: bultos }, { data: kardex }] = await Promise.all([
    supabase.from('lotes').select('*').in('id', loteIds),
    supabase.from('lote_bultos').select('*').in('lote_id', loteIds),
    supabase.from('kardex').select('*').in('lote_id', loteIds).order('fecha', { ascending: true }).order('id', { ascending: true })
  ])
  const loteMap = Object.fromEntries((lotes || []).map(l => [l.id, l]))
  const bultosPorLote = {}
  for (const b of (bultos || [])) {
    if ((parseFloat(b.peso) || 0) > 0) bultosPorLote[b.lote_id] = (bultosPorLote[b.lote_id] || 0) + 1
  }
  // Unidades de las guías de despacho, por lote: la verdad de cuántos rollos salieron.
  const { data: despachos } = await supabase
    .from('detalle_guias_despacho_venta').select('id, lote_id, cantidad, cantidad_unidades').in('lote_id', loteIds)
  const despPorLote = {}
  for (const d of (despachos || [])) (despPorLote[d.lote_id] ||= []).push(d)

  // Camino 3: patrón "total de la factura repetido en cada línea".
  const udManual = parseFloat(unidadesPorLote) || 0
  const udEntradaPorLote = {}
  for (const k of (kardex || [])) {
    if ((parseFloat(k.cantidad_entrada) || 0) > 0) {
      udEntradaPorLote[k.lote_id] = (udEntradaPorLote[k.lote_id] || 0) + (parseFloat(k.cantidad_unidades_entrada) || 0)
    }
  }
  const valores = Object.values(udEntradaPorLote)
  const patronTotalRepetido = !udManual &&
    valores.length === loteIds.length &&
    valores.every(v => v === loteIds.length) &&
    loteIds.length > 1
  if (!Object.keys(bultosPorLote).length) {
    push('info', '· Ningún lote tiene bultos registrados (lote_bultos vacío): no se puede contar unidades por ahí.')
    if (udManual) push('info', `· Se usará el valor que indicaste: ${udManual} unidad(es) por lote.`)
    else if (patronTotalRepetido) push('info', `· Patrón detectado: los ${loteIds.length} lotes tienen ${loteIds.length} unidades cada uno = el total de la factura repetido en cada línea. Se propone 1 unidad por lote.`)
    else push('error', '✗ Sin bultos, sin patrón reconocible y sin "Unidades por lote": indica cuántas unidades tiene cada lote y vuelve a ejecutar.')
  }

  const cambios = []       // filas de kardex a escribir
  const cambiosDet = []    // líneas de detalle_guias_ingreso_compra a escribir
  let conProblema = 0

  for (const loteId of loteIds) {
    const lote = loteMap[loteId]
    const nombre = lote?.numero_lote || ('lote ' + loteId)
    const filas = (kardex || []).filter(k => k.lote_id === loteId)
    if (!filas.length) { push('error', `  ✗ ${nombre}: sin movimientos de kardex.`); continue }

    const entradas = filas.filter(k => (parseFloat(k.cantidad_entrada) || 0) > 0)
    const udCorrectas = bultosPorLote[loteId] || udManual || (patronTotalRepetido ? 1 : 0)
    if (!udCorrectas) {
      push('error', `  ✗ ${nombre}: no se puede deducir cuántas unidades son. Se omite.`)
      continue
    }
    const kgEntrada = entradas.reduce((a, k) => a + (parseFloat(k.cantidad_entrada) || 0), 0)
    const pesoPorUnidad = udCorrectas > 0 ? kgEntrada / udCorrectas : 0

    // 3a · entradas
    let udEntradaAhora = 0
    for (const k of entradas) udEntradaAhora += parseFloat(k.cantidad_unidades_entrada) || 0

    // 3b+3c · saldo_unidades corrido en orden cronológico. La salida se
    // calcula en proporción al peso con el peso/unidad YA corregido, y se
    // topa al saldo disponible: un lote no puede entregar más rollos de los
    // que tiene, y un saldo negativo sería otro dato malo, no una corrección.
    let saldo = 0
    const filasLote = []
    for (const k of filas) {
      const kgE = parseFloat(k.cantidad_entrada) || 0
      const kgS = parseFloat(k.cantidad_salida) || 0
      const udE = kgE > 0
        ? (entradas.length === 1 ? udCorrectas : Math.round(udCorrectas * (kgE / (kgEntrada || 1))))
        : 0
      let udS = 0
      if (kgS > 0 && pesoPorUnidad > 0) {
        udS = Math.min(Math.max(1, Math.round(kgS / pesoPorUnidad)), saldo + udE)
      }
      saldo = saldo + udE - udS
      filasLote.push({ k, udE, udS, saldo })
    }

    const cambiaAlgo = filasLote.some(f =>
      (parseFloat(f.k.cantidad_unidades_entrada) || 0) !== f.udE ||
      (parseFloat(f.k.cantidad_unidades_salida) || 0) !== f.udS ||
      (parseFloat(f.k.saldo_unidades) || 0) !== f.saldo)

    // Las líneas de guía se revisan SIEMPRE, no solo cuando el kardex está
    // mal. Antes esto vivía después de un `continue` que se disparaba con el
    // kardex ya correcto: tras la corrección parcial del 21/12 (kardex OK,
    // líneas de ingreso sin aplicar por el nombre de columna equivocado) el
    // comando decía "ya está correcto" y no proponía lo que faltaba.
    const detLote = []
    // La columna es `cantidad_unidades` (SQL 17 + 24), NO `unidades`.
    for (const d of (det || []).filter(x => x.lote_id === loteId)) {
      if ((parseFloat(d.cantidad_unidades) || 0) !== udCorrectas) {
        detLote.push({ tabla: 'detalle_guias_ingreso_compra', campo: 'cantidad_unidades', id: d.id, lote: nombre, antes: parseFloat(d.cantidad_unidades) || 0, despues: udCorrectas })
      }
    }
    // La guía de despacho arrastra el mismo número mal: se corrige con las
    // unidades que acabamos de calcular para la salida de ese mismo peso.
    for (const d of (despPorLote[loteId] || [])) {
      const kg = parseFloat(d.cantidad) || 0
      const fila = filasLote.find(f => Math.abs((parseFloat(f.k.cantidad_salida) || 0) - kg) < 0.01 && f.udS > 0)
      if (fila && (parseFloat(d.cantidad_unidades) || 0) !== fila.udS) {
        detLote.push({ tabla: 'detalle_guias_despacho_venta', campo: 'cantidad_unidades', id: d.id, lote: nombre, antes: parseFloat(d.cantidad_unidades) || 0, despues: fila.udS })
      }
    }

    if (!cambiaAlgo && !detLote.length) { push('ok', `  ✓ ${nombre}: ya está correcto (${udCorrectas} ud).`); continue }
    conProblema++

    if (cambiaAlgo) {
      push('info', `  · ${nombre}: ${n2(kgEntrada)} kg · ${udEntradaAhora} ud grabadas → ${udCorrectas} ud reales (${n2(pesoPorUnidad)} por unidad)`)
      for (const f of filasLote) {
        const antesE = parseFloat(f.k.cantidad_unidades_entrada) || 0
        const antesS = parseFloat(f.k.cantidad_unidades_salida) || 0
        const antesSaldo = parseFloat(f.k.saldo_unidades) || 0
        if (antesE === f.udE && antesS === f.udS && antesSaldo === f.saldo) continue
        push(f.saldo < 0 ? 'error' : 'info',
          `      kardex #${f.k.id} ${f.k.fecha || ''} ${f.k.tipo_movimiento || ''} · ` +
          `entrada ${antesE}→${f.udE} · salida ${antesS}→${f.udS} · saldo ${antesSaldo}→${f.saldo}` +
          (f.saldo < 0 ? '   ⚠ SALDO NEGATIVO' : ''))
        cambios.push({
          id: f.k.id, lote: nombre,
          antes:   { cantidad_unidades_entrada: antesE, cantidad_unidades_salida: antesS, saldo_unidades: antesSaldo },
          despues: { cantidad_unidades_entrada: f.udE, cantidad_unidades_salida: f.udS, saldo_unidades: f.saldo }
        })
      }
    } else {
      push('info', `  · ${nombre}: kardex ya correcto (${udCorrectas} ud); falta(n) ${detLote.length} línea(s) de guía.`)
    }
    for (const d of detLote) {
      push('info', `      ${d.tabla} #${d.id} · unidades ${d.antes}→${d.despues}`)
      cambiosDet.push(d)
    }
  }

  const negativos = cambios.filter(c => c.despues.saldo_unidades < 0).length
  push('info', '─'.repeat(60))
  if (!cambios.length && !cambiosDet.length) {
    push('ok', '✓ No hay nada que corregir en esta guía.')
    return { lineas, propuesta: null }
  }
  push(negativos ? 'error' : 'ok',
    `${negativos ? '✗' : '✓'} ${conProblema} lote(s) con unidades mal, ${cambios.length} fila(s) de kardex y ${cambiosDet.length} línea(s) de guías (ingreso y despacho) a corregir.` +
    (negativos ? ` ⚠ ${negativos} quedarían en saldo NEGATIVO: revisa antes de aplicar.` : ''))
  push('info', 'Ningún importe de venta, costo ni asiento cambia: el dinero se calcula por kg, no por unidad.')

  return {
    lineas,
    propuesta: { guia: guia.numero_guia, guiaId: guia.id, cambios, cambiosDet, negativos }
  }
}

// ── FASE 2 · APLICAR (escribe; exige doble confirmación en la UI) ──────────
export async function aplicarCorreccionUnidades(propuesta) {
  const lineas = []
  const push = (tipo, texto) => lineas.push({ tipo, texto })
  if (!propuesta?.cambios) { push('error', '✗ Sin propuesta que aplicar.'); return lineas }

  push('info', `$ aplicar-correccion-unidades "${propuesta.guia}"`)
  let ok = 0, fallo = 0

  for (const c of propuesta.cambios) {
    const { error } = await supabase.from('kardex').update(c.despues).eq('id', c.id)
    if (error) { fallo++; push('error', `  ✗ kardex #${c.id} (${c.lote}): ${error.message}`) } else ok++
  }
  for (const d of propuesta.cambiosDet) {
    const { error } = await supabase.from(d.tabla).update({ [d.campo]: d.despues }).eq('id', d.id)
    if (error) { fallo++; push('error', `  ✗ ${d.tabla} #${d.id} (${d.lote}): ${error.message}`) } else ok++
  }

  // kardex no tiene trigger de auditoría (es su propio historial), así que la
  // corrección deja su rastro acá, resumida en UNA entrada legible.
  const auditado = await registrarAuditoria({
    tabla: 'kardex',
    registroId: propuesta.guiaId,
    accion: 'UPDATE',
    antes:   { guia: propuesta.guia, filas: propuesta.cambios.map(c => ({ kardex_id: c.id, lote: c.lote, ...c.antes })) },
    despues: { guia: propuesta.guia, filas: propuesta.cambios.map(c => ({ kardex_id: c.id, lote: c.lote, ...c.despues })),
               detalle_guia: propuesta.cambiosDet },
    origen: 'comando:corregir-unidades'
  })

  push(fallo ? 'error' : 'ok', `${fallo ? '✗' : '✓'} ${ok} escritura(s) aplicada(s)${fallo ? `, ${fallo} con error` : ''}.`)
  push(auditado ? 'ok' : 'error', auditado
    ? '✓ Registrado en Configuración → 🗂️ Auditoría.'
    : '✗ No se pudo escribir en el log de auditoría (¿falta correr el SQL 219?).')
  push('info', 'lotes.cantidad_unidades y stock_ubicaciones se recalculan solos desde el kardex. Revisa el Resumen de Stock.')
  return lineas
}
