// ============================================================================
// contabilidad/motor-asientos.js — C1 (2026-12-03)
// EL MOTOR: convierte un documento del ERP en un asiento contable.
// ----------------------------------------------------------------------------
// Tres ideas que lo gobiernan:
//
//  1) IDEMPOTENCIA — "un documento, un asiento vivo".
//     Si editas la factura, NO se crea un segundo asiento: se reversa el
//     anterior (queda como 'reversado', nunca se borra: eso es la auditoría) y
//     se crea el nuevo. El índice ux_journal_origen_vivo (SQL 195) lo garantiza
//     también a nivel de base de datos, por si alguien se salta el código.
//
//  2) PREVISUALIZACIÓN — las mismas líneas, con o sin guardar.
//     construirLineas() es una función PURA: recibe el documento en memoria y
//     devuelve las líneas. Por eso el tab "Apuntes contables" puede mostrar
//     exactamente lo que se va a contabilizar ANTES de guardar.
//
//  3) PERÍODO CERRADO = CANDADO. Si el mes está cerrado no se toca nada:
//     ni crear, ni reversar, ni regenerar. Se reabre con motivo (C1 → Períodos).
//
// Todo importe se contabiliza en SOLES. Una línea en USD guarda además su
// importe original y el T.C. usado (importe_original / moneda_original / tipo_cambio).
// ============================================================================
import { supabase, empresaTrabajoCtx, fromSinFiltro } from '../supabase-client.js?v=67'
import { crearAsientoContable, reversarAsiento, getJournalEntryLines } from '../supabase-data.js?v=67'
import { cuentasDe, cuentaDeSerieVenta, configContableLista } from './cuentas-config.js?v=67'
import { validarDocumento, validarLineas, resumirHallazgos, ERROR, AVISO } from './validaciones.js?v=67'

const n  = x => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return isNaN(v) ? 0 : v }
const r2 = x => Math.round((n(x) + Number.EPSILON) * 100) / 100

export function periodoDe(fecha) { return String(fecha || '').slice(0, 7) }

// ════════════════════════════════════════════════════════════════════════════
// 1. PERÍODOS — el candado
// ════════════════════════════════════════════════════════════════════════════

/** 'abierto' | 'cerrado' | 'reabierto' | 'inexistente' */
export async function estadoPeriodo(fecha, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  const per = periodoDe(fecha)
  if (!emp || !per) return 'inexistente'
  const { data } = await supabase.from('periodos_contables')
    .select('estado').eq('empresa_id', emp).eq('periodo', per).limit(1)
  return data?.length ? data[0].estado : 'inexistente'
}

/**
 * Deja el período listo para recibir asientos. Si no existe lo crea abierto
 * (el usuario no debería tener que "abrir enero" a mano cada año).
 * Si está cerrado, lanza — con un mensaje que dice qué hacer.
 */
export async function asegurarPeriodoAbierto(fecha, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  const per = periodoDe(fecha)
  const est = await estadoPeriodo(fecha, emp)
  if (est === 'cerrado') {
    throw new Error(`El período ${per} está CERRADO. Para corregirlo: Contabilidad → Períodos → Reabrir, indicando el motivo.`)
  }
  if (est === 'inexistente') {
    await supabase.from('periodos_contables').insert({
      empresa_id: emp, periodo: per,
      ano: parseInt(per.slice(0, 4), 10), mes: parseInt(per.slice(5, 7), 10),
      estado: 'abierto'
    })
  }
  return true
}

// ════════════════════════════════════════════════════════════════════════════
// 2. CONSTRUCTORES DE LÍNEAS — funciones puras (no tocan la base de datos)
// ════════════════════════════════════════════════════════════════════════════
// Cada una recibe: (doc, C) donde C = { clave: 'codigo' } ya resuelto.
// Devuelve { lineas, avisos }.  Un aviso NO bloquea: informa al usuario.

/** Convierte un importe de la moneda del documento a soles. */
function _linea(cuenta, debe, haber, desc, doc, extra = {}) {
  const tc  = n(doc.tipo_cambio) || 1
  // extra.enSoles: el importe YA viene en soles y no debe reconvertirse.
  // Necesario en cobros/pagos de documentos en moneda extranjera, donde NO
  // todas las líneas usan el mismo T.C.: el banco entra al T.C. del cobro, la
  // cuenta por cobrar se cancela al T.C. de emisión, y la brecha entre ambos
  // es precisamente la diferencia de cambio (NIC 21 p.28).
  const usd = !extra.enSoles && String(doc.moneda || 'PEN').toUpperCase() === 'USD'
  return {
    cuenta_codigo: cuenta,
    debe:  r2(usd ? n(debe)  * tc : n(debe)),
    haber: r2(usd ? n(haber) * tc : n(haber)),
    descripcion: desc,
    contact_id: doc.contact_id || null,
    referencia_doc: extra.referencia ?? _ref(doc),
    fecha_vencimiento: extra.fecha_vencimiento ?? doc.fecha_vencimiento ?? null,
    ...(usd ? {
      importe_original: r2(n(debe) || n(haber)),
      moneda_original: 'USD',
      tipo_cambio: tc
    } : {})
  }
}

const _ref = d => [d.serie, d.numero_comprobante ?? d.correlativo ?? d.numero].filter(Boolean).join('-')

/** VENTA / NOTA DE CRÉDITO / NOTA DE DÉBITO (tipo_documento SUNAT 01,03,07,08) */
function lineasVenta(doc, C) {
  const avisos = []
  const esNC = String(doc.tipo_documento) === '07'
  // Un ANTICIPO DE CLIENTE no es una venta todavía: es plata recibida por algo
  // que aún no se entregó. No puede tocar la 70x (ingreso) porque el ingreso
  // no está devengado — pero sí lleva IGV, porque el art. 5° del Reglamento de
  // Comprobantes obliga a emitir el comprobante al cobrar.
  const esAnticipo = String(doc.tipo_venta || '').toLowerCase() === 'anticipo'
  const base = n(doc.base_imponible ?? (n(doc.total) - n(doc.igv)))
  const igv  = n(doc.igv)
  const tot  = n(doc.total) || r2(base + igv)
  const cxc  = C.cxc_serie || C.cxc_cliente

  if (!cxc)                 avisos.push('Falta configurar la cuenta por cobrar de ventas.')
  if (esAnticipo) {
    if (!C.anticipo_cliente) avisos.push('Falta configurar la cuenta de anticipos de clientes.')
  } else if (!C.ventas_mercaderia) {
    avisos.push('Falta configurar la cuenta de ingreso por ventas.')
  }
  if (igv > 0 && !C.igv_ventas) avisos.push('Falta configurar la cuenta de IGV de ventas.')
  if (C.cxc_serie && C.cxc_serie !== C.cxc_cliente) avisos.push(`La serie ${doc.serie} usa su propia cuenta (${C.cxc_serie}).`)

  const d = esNC ? 'haber' : 'debe'    // en una NC todo se invierte
  const h = esNC ? 'debe'  : 'haber'
  const L = []
  const push = (cta, lado, imp, txt) => { if (cta && n(imp) > 0) L.push(_linea(cta, lado === 'debe' ? imp : 0, lado === 'haber' ? imp : 0, txt, doc)) }

  push(cxc, d, tot, `${esAnticipo ? 'Anticipo' : esNC ? 'NC' : 'Venta'} ${_ref(doc)}`)
  push(esAnticipo ? C.anticipo_cliente
       : esNC ? (C.devolucion_ventas || C.ventas_mercaderia)
       : C.ventas_mercaderia,
       h, base,
       esAnticipo ? 'Anticipo recibido de cliente'
       : esNC ? 'Devolución sobre ventas' : 'Venta de mercadería')
  push(C.igv_ventas, h, igv, 'IGV de ventas')

  // ── CANCELACIÓN POR ANTICIPO ──────────────────────────────────────────────
  // La factura real se asienta completa arriba; acá se descuenta lo que ya se
  // había cobrado por adelantado. Se cancela el anticipo contra la cuenta por
  // cobrar, y se REVIERTE el IGV que ya se declaró al emitirlo: si no, el
  // mismo IGV se pagaría dos veces por una sola operación.
  if (!esAnticipo && !esNC && Array.isArray(doc._anticipos_aplicados) && doc._anticipos_aplicados.length) {
    if (!C.anticipo_cliente) {
      avisos.push('Esta factura aplica anticipos pero falta la cuenta de anticipos de clientes.')
    } else {
      for (const a of doc._anticipos_aplicados) {
        const aplicado = n(a.monto_aplicado)
        if (aplicado <= 0) continue
        // El importe aplicado viene CON IGV (es lo que se cobró). Se separa
        // con la misma tasa del anticipo original, no con la de esta factura.
        const pct = n(a.igv_pct_origen)
        const baseAnt = pct > 0 ? r2(aplicado / (1 + pct / 100)) : aplicado
        const igvAnt  = r2(aplicado - baseAnt)
        const refAnt  = a.numero_anticipo || `anticipo #${a.venta_anticipo_id}`

        push(C.anticipo_cliente, 'debe', baseAnt, `Cancelación de ${refAnt}`)
        push(C.igv_ventas,       'debe', igvAnt,  `Reversión IGV de ${refAnt}`)
        push(cxc,                'haber', aplicado, `Aplicación de ${refAnt}`)
      }
      avisos.push(`Esta factura cancela ${doc._anticipos_aplicados.length} anticipo(s) ya cobrado(s); el saldo por cobrar baja en esa medida.`)
    }
  }

  return { lineas: L, avisos }
}

/** COMPRA de bien, de servicio o recibo por honorarios (tipo_documento '02') */
function lineasCompra(doc, C) {
  const avisos = []
  const esRH  = String(doc.tipo_documento) === '02'
  const esNC  = String(doc.tipo_documento) === '07'
  const base  = n(doc.base_imponible ?? (n(doc.total) - n(doc.igv)))
  const igv   = n(doc.igv)
  const tot   = n(doc.total) || r2(base + igv)
  const L = []
  const push = (cta, lado, imp, txt) => { if (cta && n(imp) > 0) L.push(_linea(cta, lado === 'debe' ? imp : 0, lado === 'haber' ? imp : 0, txt, doc)) }
  const d = esNC ? 'haber' : 'debe'
  const h = esNC ? 'debe'  : 'haber'

  if (esRH) {
    // Recibo por honorarios: el gasto es el bruto; se retiene 8% de renta 4ta.
    const ret  = n(doc.retencion_4ta ?? (n(doc.retencion) || 0))
    const neto = r2(base - ret)
    if (!C.honorarios_rh) avisos.push('Falta configurar la cuenta de honorarios (RH).')
    if (ret > 0 && !C.retencion_4ta) avisos.push('Falta configurar la cuenta de retención de 4ta categoría.')
    push(C.honorarios_rh, 'debe', base, `Honorarios ${_ref(doc)}`)
    push(C.retencion_4ta, 'haber', ret, 'Retención renta 4ta categoría (8%)')
    push(C.rh_por_pagar || C.cxp_proveedor, 'haber', neto, 'Honorarios por pagar (neto)')
    if (n(doc.detraccion_monto) > 0) avisos.push(`Detracción de S/ ${n(doc.detraccion_monto).toFixed(2)}: no cambia el asiento, solo condiciona el crédito fiscal.`)
    return { lineas: L, avisos }
  }

  const esServicio = !!doc.es_servicio || String(doc.tipo_compra || '').toLowerCase().includes('servicio')
  const ctaGasto   = doc.cuenta_gasto || (esServicio ? C.servicios_terceros : C.compras_mercaderia)
  if (!ctaGasto)        avisos.push('Falta configurar la cuenta de compras / servicios.')
  if (!C.cxp_proveedor) avisos.push('Falta configurar la cuenta por pagar del proveedor.')
  if (igv > 0 && !C.igv_compras) avisos.push('Falta configurar la cuenta de IGV de compras.')

  push(ctaGasto, d, base, esNC ? 'Nota de crédito de compra' : (esServicio ? 'Servicios de terceros' : 'Compra de mercadería'))
  push(C.igv_compras, d, igv, 'IGV crédito fiscal')
  push(C.cxp_proveedor, h, tot, `${esNC ? 'NC compra' : 'Compra'} ${_ref(doc)}`)

  if (n(doc.percepcion_monto) > 0) {
    push(C.percepcion_igv, 'debe', n(doc.percepcion_monto), 'Percepción IGV por aplicar')
    push(C.cxp_proveedor, 'haber', n(doc.percepcion_monto), 'Percepción cobrada por el proveedor')
  }
  if (n(doc.detraccion_monto) > 0) avisos.push(`Detracción de S/ ${n(doc.detraccion_monto).toFixed(2)}: la cuenta por pagar queda por el total; el depósito se registra aparte.`)
  if (!esServicio) avisos.push('El ingreso a almacén (existencias / variación de existencias) se contabiliza con la guía de ingreso, no aquí.')
  return { lineas: L, avisos }
}

/** COBRO DE CLIENTE (incluye retención de IGV y diferencia de cambio) */
function lineasCobro(doc, C) {
  const avisos = []
  const L = []
  const monto = n(doc.monto)
  const ret   = n(doc.monto_retencion)
  const ctaBanco = doc.cuenta_banco || (String(doc.medio_pago || '').toLowerCase() === 'efectivo' ? C.caja : C.banco_default)
  if (!ctaBanco)  avisos.push('Falta configurar el banco / caja por defecto.')
  if (!C.cxc_cliente) avisos.push('Falta configurar la cuenta por cobrar.')

  const push = (cta, lado, imp, txt) => { if (cta && n(imp) > 0) L.push(_linea(cta, lado === 'debe' ? imp : 0, lado === 'haber' ? imp : 0, txt, doc)) }

  // El residuo al liquidar: (recibido x T.C. real) - aplicado. Positivo = entró
  // de más (ganancia), negativo = entró de menos (pérdida). OJO: el banco NO
  // recibe 'monto' sino lo que realmente entró (monto + dif); 'monto' es lo que
  // se aplica a la factura. Ponerlos iguales y sumar la diferencia aparte
  // descuadraba el asiento por el importe de la diferencia.
  const esME    = String(doc.moneda || 'PEN').toUpperCase() !== 'PEN'
  const tcCobro = n(doc.tipo_cambio) || 1
  const tcEmis  = n(doc.tc_emision) || tcCobro

  const pushSoles = (cta, lado, imp, txt) => {
    if (cta && Math.abs(n(imp)) > 0.004) {
      L.push(_linea(cta, lado === 'debe' ? Math.abs(imp) : 0, lado === 'haber' ? Math.abs(imp) : 0,
                    txt, doc, { enSoles: true }))
    }
  }

  if (esME) {
    // FACTURA EN MONEDA EXTRANJERA — dos T.C. en el mismo asiento.
    // La CxC nació a tcEmis; se liquida con dinero valorizado a tcCobro.
    // La brecha es diferencia de cambio real (NIC 21 p.28 / art. 61 LIR).
    const bancoPEN = r2(monto * tcCobro)
    const cxcPEN   = r2((monto + ret) * tcEmis)
    const retPEN   = r2(ret * tcCobro)
    const difPEN   = r2(bancoPEN + retPEN - cxcPEN)   // + ganancia / - pérdida

    pushSoles(ctaBanco, 'debe', bancoPEN, `Cobro ${_ref(doc)}`)
    pushSoles(C.retencion_igv_cliente, 'debe', retPEN, 'Retención de IGV del cliente')
    pushSoles(C.cxc_cliente, 'haber', cxcPEN, 'Cancelación de cuenta por cobrar')
    if (difPEN !== 0) {
      // El signo lo decide el T.C. de emisión, que el modal no conoce al
      // guardar: por eso aquí NO se respeta cuenta_ajuste, se deriva del signo.
      const cta = difPEN > 0 ? C.dif_cambio_ganancia : C.dif_cambio_perdida
      pushSoles(cta, difPEN > 0 ? 'haber' : 'debe', difPEN, 'Diferencia de cambio')
      if (!cta) avisos.push('Hay diferencia de cambio pero falta la cuenta destino: el asiento no cuadraría.')
    }
    if (!n(doc.tc_emision)) {
      avisos.push('No se pudo leer el T.C. de emisión de la factura: se usó el del cobro, así que no se reconoció diferencia de cambio.')
    }
    if (ret > 0 && !C.retencion_igv_cliente) avisos.push('Falta la cuenta de retenciones de IGV: el asiento no cuadraría contra la CxC.')
    return { lineas: L, avisos }
  }

  // FACTURA EN SOLES — la partida está en la moneda funcional, así que no hay
  // exposición cambiaria. Si el cliente pagó en otra moneda, el residuo es
  // redondeo de conversión (759911 / 659311), no diferencia de cambio.
  const dif  = n(doc.diferencia_cambio)
  const real = r2(monto + dif)

  push(ctaBanco, 'debe', real, `Cobro ${_ref(doc)}`)
  push(C.retencion_igv_cliente, 'debe', ret, 'Retención de IGV del cliente')
  push(C.cxc_cliente, 'haber', r2(monto + ret), 'Cancelación de cuenta por cobrar')
  if (ret > 0 && !C.retencion_igv_cliente) avisos.push('Falta la cuenta de retenciones de IGV: el asiento no cuadraría contra la CxC.')

  if (dif !== 0) {
    const cta = doc.cuenta_ajuste || (dif > 0 ? C.dif_cambio_ganancia : C.dif_cambio_perdida)
    const esRedondeo = String(doc.cuenta_ajuste || '').startsWith('75') || String(doc.cuenta_ajuste || '').startsWith('65')
    push(cta, dif > 0 ? 'haber' : 'debe', Math.abs(dif),
         esRedondeo ? 'Redondeo de conversión' : 'Diferencia de cambio')
    if (!cta) avisos.push('Hay diferencia al liquidar pero falta la cuenta destino: el asiento no cuadraría.')
  }
  return { lineas: L, avisos }
}

/** PAGO A PROVEEDOR */
function lineasPago(doc, C) {
  const avisos = []
  const L = []
  const monto = n(doc.monto)
  const ctaBanco = doc.cuenta_banco || (String(doc.medio_pago || '').toLowerCase() === 'efectivo' ? C.caja : C.banco_default)
  if (!ctaBanco) avisos.push('Falta configurar el banco / caja por defecto.')
  const push = (cta, lado, imp, txt) => { if (cta && n(imp) > 0) L.push(_linea(cta, lado === 'debe' ? imp : 0, lado === 'haber' ? imp : 0, txt, doc)) }
  // Espejo de lineasCobro, PERO el signo se invierte: aquí el dinero SALE.
  // Convención única en todo el motor: diferencia_cambio > 0 = GANANCIA.
  // En un cobro ganar es recibir de más (monto + dif); en un pago ganar es
  // entregar de menos (monto - dif).
  const esME    = String(doc.moneda || 'PEN').toUpperCase() !== 'PEN'
  const tcPago  = n(doc.tipo_cambio) || 1
  const tcEmis  = n(doc.tc_emision) || tcPago

  const pushSoles = (cta, lado, imp, txt) => {
    if (cta && Math.abs(n(imp)) > 0.004) {
      L.push(_linea(cta, lado === 'debe' ? Math.abs(imp) : 0, lado === 'haber' ? Math.abs(imp) : 0,
                    txt, doc, { enSoles: true }))
    }
  }

  if (esME) {
    // FACTURA DE COMPRA EN MONEDA EXTRANJERA — dos T.C. en el mismo asiento.
    // La CxP nació a tcEmis; se cancela con dinero valorizado a tcPago.
    // Si el dólar subió, se entregan más soles por la misma deuda → PÉRDIDA.
    const bancoPEN = r2(monto * tcPago)
    const cxpPEN   = r2(monto * tcEmis)
    const difPEN   = r2(cxpPEN - bancoPEN)   // + ganancia (salió menos) / - pérdida

    pushSoles(C.cxp_proveedor, 'debe', cxpPEN, `Pago ${_ref(doc)}`)
    pushSoles(ctaBanco, 'haber', bancoPEN, 'Salida de banco / caja')
    if (difPEN !== 0) {
      const cta = difPEN > 0 ? C.dif_cambio_ganancia : C.dif_cambio_perdida
      pushSoles(cta, difPEN > 0 ? 'haber' : 'debe', difPEN, 'Diferencia de cambio')
      if (!cta) avisos.push('Hay diferencia de cambio pero falta la cuenta destino: el asiento no cuadraría.')
    }
    if (!n(doc.tc_emision)) {
      avisos.push('No se pudo leer el T.C. de emisión de la factura: se usó el del pago, así que no se reconoció diferencia de cambio.')
    }
    if (String(doc.medio_pago || '').toLowerCase() === 'detraccion') avisos.push('Pago de detracción: sale de tu banco a la cuenta de detracciones del proveedor.')
    return { lineas: L, avisos }
  }

  // FACTURA EN SOLES — sin exposición cambiaria; el residuo es redondeo.
  const dif  = n(doc.diferencia_cambio)
  const real = r2(monto - dif)
  push(C.cxp_proveedor, 'debe', monto, `Pago ${_ref(doc)}`)
  push(ctaBanco, 'haber', real, 'Salida de banco / caja')
  if (dif !== 0) {
    const cta = doc.cuenta_ajuste || (dif > 0 ? C.dif_cambio_ganancia : C.dif_cambio_perdida)
    const esRedondeo = String(doc.cuenta_ajuste || '').startsWith('75') || String(doc.cuenta_ajuste || '').startsWith('65')
    push(cta, dif > 0 ? 'haber' : 'debe', Math.abs(dif),
         esRedondeo ? 'Redondeo de conversión' : 'Diferencia de cambio')
    if (!cta) avisos.push('Hay diferencia al liquidar pero falta la cuenta destino: el asiento no cuadraría.')
  }
  if (String(doc.medio_pago || '').toLowerCase() === 'detraccion') avisos.push('Pago de detracción: sale de tu banco a la cuenta de detracciones del proveedor.')
  return { lineas: L, avisos }
}

/** GUÍA DE DESPACHO — el costo de ventas (sale del lote, no del precio) */
function lineasGuiaDespacho(doc, C) {
  const avisos = []
  const costo = n(doc.costo_total)
  if (doc._costo_provisional) avisos.push('Algún lote tiene costo provisional: al cerrarse el costeo habrá que regenerar este asiento.')
  const L = []
  if (costo <= 0) avisos.push('La guía no tiene costo valorizado: no genera asiento de costo de ventas.')
  if (costo > 0 && (!C.costo_ventas || !C.salida_existencias)) avisos.push('Faltan las cuentas de costo de ventas / existencias.')
  if (costo > 0 && C.costo_ventas && C.salida_existencias) {
    L.push(_linea(C.costo_ventas, costo, 0, `Costo de ventas ${_ref(doc)}`, doc))
    L.push(_linea(C.salida_existencias, 0, costo, 'Salida de existencias', doc))
  }
  return { lineas: L, avisos }
}

/** GUÍA DE INGRESO — la mercadería entra al almacén */
function lineasGuiaIngreso(doc, C) {
  const avisos = []
  if (doc._costo_provisional) avisos.push('Algún lote tiene costo provisional: al cerrarse el costeo habrá que regenerar este asiento.')
  const valor = n(doc.valor_total ?? doc.costo_total)
  const L = []
  if (valor > 0 && (!C.existencias || !C.variacion_existencias)) avisos.push('Faltan las cuentas de existencias / variación de existencias.')
  if (valor > 0 && C.existencias && C.variacion_existencias) {
    L.push(_linea(C.existencias, valor, 0, `Ingreso a almacén ${_ref(doc)}`, doc))
    L.push(_linea(C.variacion_existencias, 0, valor, 'Variación de existencias', doc))
  }
  return { lineas: L, avisos }
}

/** GASTO DE TESORERÍA */
function lineasGasto(doc, C) {
  const avisos = []
  const L = []
  const base = n(doc.base_imponible ?? (n(doc.monto) - n(doc.igv)))
  const igv  = n(doc.igv)
  const tot  = n(doc.monto) || r2(base + igv)
  const ctaGasto = doc.cuenta_gasto || C.gastos_varios
  const ctaPago  = doc.cuenta_banco || (String(doc.origen_fondo || '').includes('caja') ? C.caja_chica || C.caja : C.banco_default)
  if (!ctaGasto) avisos.push('Falta configurar la cuenta de gastos diversos.')
  const push = (cta, lado, imp, txt) => { if (cta && n(imp) > 0) L.push(_linea(cta, lado === 'debe' ? imp : 0, lado === 'haber' ? imp : 0, txt, doc)) }
  push(ctaGasto, 'debe', base, doc.concepto || 'Gasto')
  push(C.igv_compras, 'debe', igv, 'IGV crédito fiscal')
  push(ctaPago, 'haber', tot, 'Salida de banco / caja')
  return { lineas: L, avisos }
}

// Mapa origen → (constructor, módulo de config, claves que necesita)
const MODELOS = {
  venta:          { fn: lineasVenta,         modulo: 'ventas',    claves: ['cxc_cliente','ventas_mercaderia','igv_ventas','devolucion_ventas','anticipo_cliente'] },
  compra:         { fn: lineasCompra,        modulo: 'compras',   claves: ['cxp_proveedor','compras_mercaderia','igv_compras','servicios_terceros','honorarios_rh','rh_por_pagar','retencion_4ta','percepcion_igv'] },
  cobro:          { fn: lineasCobro,         modulo: 'cobranzas', claves: ['banco_default','caja','cxc_cliente','retencion_igv_cliente','dif_cambio_ganancia','dif_cambio_perdida'], extraModulo: 'ventas', extraClaves: ['cxc_cliente'] },
  pago_proveedor: { fn: lineasPago,          modulo: 'cobranzas', claves: ['banco_default','caja','dif_cambio_ganancia','dif_cambio_perdida'], extraModulo: 'compras', extraClaves: ['cxp_proveedor'] },
  guia_despacho:  { fn: lineasGuiaDespacho,  modulo: 'ventas',    claves: ['costo_ventas','salida_existencias'] },
  guia_ingreso:   { fn: lineasGuiaIngreso,   modulo: 'compras',   claves: ['existencias','variacion_existencias'] },
  gasto:          { fn: lineasGasto,         modulo: 'tesoreria', claves: ['gastos_varios','caja_chica','transferencia_transito'], extraModulo: 'cobranzas', extraClaves: ['banco_default','caja'] }
}

export const TIPOS_SOPORTADOS = Object.keys(MODELOS)

/** Qué cuentas de configuración alimenta cada tipo de documento (para auditar). */
export function clavesDeModelo(origenTipo) {
  const m = MODELOS[origenTipo]
  if (!m) return []
  const out = m.claves.map(k => ({ modulo: m.modulo, clave: k }))
  if (m.extraModulo) out.push(...m.extraClaves.map(k => ({ modulo: m.extraModulo, clave: k })))
  return out
}
export const ETIQUETA_TIPO = {
  venta: 'Factura / boleta de venta', compra: 'Factura de compra', cobro: 'Cobro de cliente',
  pago_proveedor: 'Pago a proveedor', guia_despacho: 'Guía de despacho (costo de ventas)',
  guia_ingreso: 'Guía de ingreso (almacén)', gasto: 'Gasto de tesorería'
}

/** Resuelve todas las cuentas que necesita un tipo de documento. */
async function _cuentasPara(origenTipo, doc, empresaId) {
  const m = MODELOS[origenTipo]
  if (!m) return {}
  const moneda = String(doc?.moneda || 'PEN').toUpperCase()
  const C = await cuentasDe(m.modulo, m.claves, empresaId, moneda)
  if (m.extraModulo) Object.assign(C, await cuentasDe(m.extraModulo, m.extraClaves, empresaId, moneda))
  if (origenTipo === 'venta' && doc?.serie) C.cxc_serie = await cuentaDeSerieVenta(doc.serie, empresaId, moneda)
  return C
}

/** Plan de cuentas de la empresa como Map(codigo → fila), con marca de padre. */
// El plan NO se trae entero: solo las cuentas que las líneas usan.
//
// El motor valida las líneas que él mismo generó, y esas salen de
// config_cuentas: ~45 códigos contando las variantes en dólares. Traer las
// 3.800 del plan para validar 3 líneas era el 99% de trabajo desperdiciado —
// y con 11 documentos colgaba el navegador.
//
// Filtrar por longitud de código (6-7 dígitos = hoja) parecía la alternativa,
// pero ahorra poco (en el PCGE la mayoría del plan ya son hojas) y se rompe en
// silencio el día que alguien cree una imputable de otra longitud: el motor
// diría "la cuenta no existe" cuando sí existe.
const _cacheMapa = new Map()
export function invalidarMapaCuentas(empresaId = null) {
  if (empresaId) _cacheMapa.delete(Number(empresaId)); else _cacheMapa.clear()
}

async function _mapaCuentas(empresaId, codigos = null) {
  const emp = Number(empresaId ?? empresaTrabajoCtx())
  if (!emp) return new Map()

  const cache = _cacheMapa.get(emp) || new Map()
  const pedidos = [...new Set((codigos || []).map(c => String(c)).filter(Boolean))]
  const faltan = pedidos.filter(c => !cache.has(c))

  // Sin lista de códigos no hay nada que acotar: se trae el plan entero,
  // paginado (PostgREST corta en 1.000).
  if (!codigos) {
    const filas = []
    for (let desde = 0; ; desde += 1000) {
      const { data, error } = await fromSinFiltro('plan_cuentas')
        .select('codigo,nombre,moneda,activo,nivel,codigo_padre,naturaleza_saldo,grupo_reporte')
        .eq('empresa_id', emp).order('id').range(desde, desde + 999)
      if (error) break
      filas.push(...(data || []))
      if (!data || data.length < 1000) break
      if (desde > 100000) break
    }
    const padres = new Set(filas.map(f => f.codigo_padre).filter(Boolean))
    const m = new Map()
    for (const f of filas) m.set(String(f.codigo), { ...f, es_padre: padres.has(f.codigo) })
    _cacheMapa.set(emp, m)
    return m
  }

  if (faltan.length) {
    const { data } = await fromSinFiltro('plan_cuentas')
      .select('codigo,nombre,moneda,activo,nivel,codigo_padre,naturaleza_saldo,grupo_reporte')
      .eq('empresa_id', emp).in('codigo', faltan)

    // es_padre sin leer el plan entero: se pregunta cuáles de estos códigos
    // aparecen como padre de alguien. Una consulta, y solo devuelve los que sí.
    const { data: hijos } = await fromSinFiltro('plan_cuentas')
      .select('codigo_padre').eq('empresa_id', emp).in('codigo_padre', faltan)
    const padres = new Set((hijos || []).map(h => h.codigo_padre))

    for (const f of (data || [])) {
      cache.set(String(f.codigo), { ...f, es_padre: padres.has(f.codigo) })
    }
    // Los que no volvieron no existen: se marcan para no repreguntar por cada
    // documento de la corrida.
    for (const c of faltan) if (!cache.has(c)) cache.set(c, null)
    _cacheMapa.set(emp, cache)
  }

  // validarLineas espera un Map donde "no está" significa "no existe".
  const out = new Map()
  for (const c of pedidos) { const v = cache.get(c); if (v) out.set(c, v) }
  return out
}

// ════════════════════════════════════════════════════════════════════════════
// 3. PREVISUALIZAR (sin guardar nada) — lo que consume el tab de Apuntes
// ════════════════════════════════════════════════════════════════════════════
export async function previsualizarAsiento({ origenTipo, doc, empresaId = null }) {
  const emp = empresaId ?? doc?.empresa_id ?? empresaTrabajoCtx()
  const m = MODELOS[origenTipo]
  if (!m) return { lineas: [], avisos: [`Este tipo de documento (${origenTipo}) todavía no tiene modelo contable.`], totalDebe: 0, totalHaber: 0, cuadra: false, soportado: false }

  doc = await _enriquecerDoc(origenTipo, doc, emp)
  const C = await _cuentasPara(origenTipo, doc, emp)
  const { lineas, avisos } = m.fn(doc || {}, C)

  // ── AJUSTE DE CÉNTIMOS POR REDONDEO (2027-01-02) ────────────────────────
  // Convertir base e IGV por separado y redondear cada uno a 2 decimales deja
  // a veces 1 céntimo de descuadre frente al total: 1,760.00 × 3.388 más
  // 316.80 × 3.388 no siempre da (1,760.00 + 316.80) × 3.388. El asiento era
  // rechazado entero por [V49] y el documento quedaba sin contabilizar.
  // Hasta 5 céntimos se cierra contra la cuenta de redondeo ya configurada
  // (759911 ingreso / 659311 gasto). Más que eso NO es redondeo: es un error
  // real y debe seguir rechazándose.
  const _difCent = r2(r2(lineas.reduce((a, l) => a + n(l.debe), 0)) -
                      r2(lineas.reduce((a, l) => a + n(l.haber), 0)))
  if (_difCent !== 0 && Math.abs(_difCent) <= 0.05) {
    // Sobra debe → se compensa con un haber (ingreso), y al revés.
    const ctaRed = _difCent > 0 ? (C.redondeo_ingreso || '759911') : (C.redondeo_gasto || '659311')
    lineas.push(_linea(ctaRed,
      _difCent > 0 ? 0 : Math.abs(_difCent),
      _difCent > 0 ? Math.abs(_difCent) : 0,
      'Ajuste por redondeo de conversión', doc, { enSoles: true }))
    avisos.push(`Se ajustaron ${Math.abs(_difCent).toFixed(2)} de redondeo contra la cuenta ${ctaRed}.`)
  }

  const totalDebe  = r2(lineas.reduce((a, l) => a + n(l.debe), 0))
  const totalHaber = r2(lineas.reduce((a, l) => a + n(l.haber), 0))

  const est = doc?.fecha ? await estadoPeriodo(doc.fecha, emp) : 'inexistente'

  // ── El portero: documento primero, líneas después ──────────────────────
  // Solo las cuentas que estas líneas tocan, no el plan entero.
  const mapa = await _mapaCuentas(emp, lineas.map(l => l.cuenta_codigo))
  const hallazgos = [
    ...validarDocumento(origenTipo, doc || {}, { estadoPeriodo: est, empresaId: emp }),
    ...validarLineas(lineas, { cuentas: mapa, doc: doc || {}, empresaId: emp }),
    // Los avisos que vienen del constructor (falta configurar X) entran como avisos.
    ...avisos.map(a => ({ codigo: 'C00', nivel: AVISO, mensaje: a }))
  ]
  const resumen = resumirHallazgos(hallazgos)

  return {
    lineas, avisos, totalDebe, totalHaber,
    hallazgos, ...resumen,
    diferencia: r2(totalDebe - totalHaber),
    cuadra: Math.abs(totalDebe - totalHaber) < 0.01 && lineas.length > 0,
    soportado: true, periodo: periodoDe(doc?.fecha), estadoPeriodo: est, empresaId: emp,
    cuentas: mapa
  }
}

// ════════════════════════════════════════════════════════════════════════════
// 4. ASIENTO REAL de un documento
// ════════════════════════════════════════════════════════════════════════════
export async function asientoDeDocumento(origenTipo, origenId, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  if (!origenId) return null
  let q = supabase.from('journal_entries').select('*')
    .eq('origen_tipo', origenTipo).eq('origen_id', origenId).neq('status', 'reversado')
  if (emp) q = q.eq('empresa_id', emp)
  const { data } = await q.limit(1)
  if (!data?.length) return null
  const asiento = data[0]
  const { data: lineas } = await supabase.from('journal_entry_lines')
    .select('*, plan_cuentas(codigo, nombre)').eq('journal_entry_id', asiento.id).order('id')
  return { ...asiento, lineas: lineas || [] }
}

/** Historial completo (incluye los reversados) — pestaña de auditoría. */
export async function historialAsientos(origenTipo, origenId, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  let q = supabase.from('journal_entries').select('*')
    .eq('origen_tipo', origenTipo).eq('origen_id', origenId).order('id')
  if (emp) q = q.eq('empresa_id', emp)
  const { data } = await q
  return data || []
}

// ════════════════════════════════════════════════════════════════════════════
// 5. APLICAR — reversa el anterior y crea el nuevo (idempotente)
// ════════════════════════════════════════════════════════════════════════════
export async function aplicarAsiento({ origenTipo, origenId, doc, empresaId = null, userId = null, glosa = null, motivo = 'Regeneración' }) {
  const emp = empresaId ?? doc?.empresa_id ?? empresaTrabajoCtx()
  if (!origenId) throw new Error('aplicarAsiento: falta el id del documento origen')

  const prev = await previsualizarAsiento({ origenTipo, doc, empresaId: emp })
  if (!prev.soportado)      return { ok: false, motivo: 'sin_modelo', detalle: prev.avisos[0] }
  if (prev.lineas.length === 0) return { ok: false, motivo: 'sin_lineas', detalle: 'El documento no genera movimiento contable.' }
  // El portero manda: con un solo ERROR no se graba nada.
  if (prev.bloquea) {
    return { ok: false, motivo: 'validacion',
             detalle: prev.errores.map(e => `[${e.codigo}] ${e.mensaje}`).join(' · '),
             hallazgos: prev.hallazgos }
  }
  if (!prev.cuadra)         return { ok: false, motivo: 'descuadre', detalle: `Debe ${prev.totalDebe} ≠ Haber ${prev.totalHaber}. No se graba un asiento descuadrado.` }

  await asegurarPeriodoAbierto(doc.fecha, emp)

  // 1) Reversar el asiento vivo anterior (si lo hay). Nunca se borra.
  const vivo = await asientoDeDocumento(origenTipo, origenId, emp)
  if (vivo) await reversarAsiento(vivo.id, userId, motivo)

  // 2) Crear el nuevo
  const glosaFinal = (glosa || await glosaDe(origenTipo, origenId, emp) || '').trim()
  const entry = await crearAsientoContable({
    fecha: doc.fecha,
    descripcion: glosaFinal || `${ETIQUETA_TIPO[origenTipo] || origenTipo} ${_ref(doc)}`.trim(),
    documento_referencia: _ref(doc),
    periodo_contable: periodoDe(doc.fecha),
    tipo_movimiento: origenTipo,
    tipo_documento: doc.tipo_documento || null,
    contact_id: doc.contact_id || null,
    created_by: userId,
    lineas: prev.lineas,
    tipo_cambio: n(doc.tipo_cambio) || 1,
    empresa_id: emp,
    origen_tipo: origenTipo,
    origen_id: origenId,
    serie_comprobante: doc.serie || null,
    correlativo_comprobante: doc.numero_comprobante ?? doc.correlativo ?? null,
    generado_automatico: true
  })
  return { ok: true, asiento: entry, regenerado: !!vivo, avisos: prev.avisos }
}

/** Quita el asiento de un documento (anulación / eliminación): lo reversa. */
export async function quitarAsiento({ origenTipo, origenId, empresaId = null, userId = null, motivo = 'Documento anulado' }) {
  const emp = empresaId ?? empresaTrabajoCtx()
  const vivo = await asientoDeDocumento(origenTipo, origenId, emp)
  if (!vivo) return { ok: true, nada: true }
  const est = await estadoPeriodo(vivo.fecha, emp)
  if (est === 'cerrado') throw new Error(`El asiento ${vivo.numero_asiento} está en el período ${vivo.periodo_contable}, que está CERRADO. Reábrelo para poder anularlo.`)
  await reversarAsiento(vivo.id, userId, motivo)
  return { ok: true, reversado: vivo.numero_asiento }
}

// ════════════════════════════════════════════════════════════════════════════
// 6. GLOSAS DEL DOCUMENTO (las escribe el usuario en el tab de Apuntes)
// ════════════════════════════════════════════════════════════════════════════
export async function glosaDe(origenTipo, origenId, empresaId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  if (!origenId || !emp) return null
  const { data } = await supabase.from('glosas_contables').select('glosa')
    .eq('empresa_id', emp).eq('origen_tipo', origenTipo).eq('origen_id', origenId).limit(1)
  return data?.length ? data[0].glosa : null
}

export async function guardarGlosa(origenTipo, origenId, glosa, empresaId = null, userId = null) {
  const emp = empresaId ?? empresaTrabajoCtx()
  if (!origenId || !emp) return false
  const txt = String(glosa || '').trim()
  if (!txt) {
    await supabase.from('glosas_contables').delete()
      .eq('empresa_id', emp).eq('origen_tipo', origenTipo).eq('origen_id', origenId)
    return true
  }
  const { error } = await supabase.from('glosas_contables').upsert({
    empresa_id: emp, origen_tipo: origenTipo, origen_id: origenId,
    glosa: txt, created_by: userId, updated_at: new Date().toISOString()
  }, { onConflict: 'empresa_id,origen_tipo,origen_id' })
  if (error) { console.error('guardarGlosa:', error); return false }
  return true
}

// ════════════════════════════════════════════════════════════════════════════
// 7. REGENERACIÓN MASIVA — "Generar / regenerar asientos"
// ════════════════════════════════════════════════════════════════════════════
// Tablas reales y su columna de fecha. OJO: cada módulo nombró su fecha a su
// manera (fecha_emision, fecha_guia, fecha). Por eso existe el normalizador.
const FUENTES = {
  venta:          { tabla: 'ventas',               fecha: 'fecha_emision' },
  compra:         { tabla: 'compras',              fecha: 'fecha_emision' },
  cobro:          { tabla: 'cobros',               fecha: 'fecha' },
  pago_proveedor: { tabla: 'pagos_proveedores',    fecha: 'fecha' },
  guia_despacho:  { tabla: 'guias_despacho_venta', fecha: 'fecha_guia' },
  guia_ingreso:   { tabla: 'guias_ingreso_compra', fecha: 'fecha_guia' },
  gasto:          { tabla: 'gastos',               fecha: 'fecha' }
}

// ── NORMALIZADOR ────────────────────────────────────────────────────────────
// Traduce la fila real de cada tabla al "documento canónico" que entienden los
// constructores de líneas. Es la pieza que evita tener siete motores distintos:
// un solo lenguaje contable, siete dialectos de base de datos.
//   fecha · serie · numero_comprobante · tipo_documento · contact_id · moneda
//   tipo_cambio · base_imponible · igv · total · anulado
/**
 * El costo de una guía no está en su cabecera: las tablas guias_despacho_venta
 * y guias_ingreso_compra no tienen columna de importe. Vive en el lote, y hay
 * que armarlo sumando cantidad × costo_unitario de cada línea.
 *
 * Por eso el motor omitía TODAS las guías con "no genera movimiento contable":
 * leía doc.costo_total, un campo que nunca existió. Sin este asiento la
 * mercadería sale del almacén pero el costo de ventas nunca se reconoce, así
 * que el margen no se puede medir.
 *
 * Se usa el costo que haya, provisional o definitivo: la mercadería ya salió y
 * el costo pertenece a ese período. Si después el costeo cambia, se regenera
 * el asiento — el motor ya reversa y rehace por documento.
 */
// Caché de la cuenta contable de cada banco (bancos.cuenta_contable_codigo).
// Sin esto todo cobro/pago caía en banco_default y las cuentas 104x por banco
// nunca se movían: el Mayor no distinguía BCP soles de BCP dólares.
const _ctaBancoCache = new Map()
export function invalidarCacheBancos() { _ctaBancoCache.clear() }

async function _cuentaDeBanco(bancoId) {
  if (!bancoId) return null
  const k = String(bancoId)
  if (_ctaBancoCache.has(k)) return _ctaBancoCache.get(k)
  const { data } = await fromSinFiltro('bancos')
    .select('cuenta_contable_codigo').eq('id', bancoId).maybeSingle()
  const cta = data?.cuenta_contable_codigo || null
  _ctaBancoCache.set(k, cta)
  return cta
}

async function _enriquecerDoc(origenTipo, doc, empresaId) {
  if (!doc) return doc

  // Cobros y pagos: la cuenta del banco elegido manda sobre banco_default.
  // EXCEPTO en efectivo: el modal deja el último banco seleccionado en
  // banco_id aunque el dinero no pase por el banco, y sin este filtro el
  // asiento cargaba 104x en vez de la caja (detectado 2027-01-02, cobro #903).
  const _efectivo = String(doc.medio_pago || '').toLowerCase() === 'efectivo'
  if ((origenTipo === 'cobro' || origenTipo === 'pago_proveedor') &&
      !doc.cuenta_banco && doc.banco_id && !_efectivo) {
    const cta = await _cuentaDeBanco(doc.banco_id)
    if (cta) doc = { ...doc, cuenta_banco: cta }
  }

  // T.C. con el que nació la cuenta por cobrar / pagar. Sin este dato el
  // asiento cancelaría la partida al T.C. del cobro y la diferencia de cambio
  // nunca aparecería. Solo hace falta cuando el documento está en ME.
  if ((origenTipo === 'cobro' || origenTipo === 'pago_proveedor') &&
      !doc.tc_emision && String(doc.moneda || 'PEN').toUpperCase() !== 'PEN') {
    const tabla = origenTipo === 'cobro' ? 'cuentas_cobrar' : 'cuentas_pagar'
    const fk    = origenTipo === 'cobro' ? doc.cxc_id : doc.cxp_id
    if (fk) {
      const { data } = await fromSinFiltro(tabla)
        .select('tipo_cambio').eq('id', fk).maybeSingle()
      if (n(data?.tipo_cambio) > 0) doc = { ...doc, tc_emision: n(data.tipo_cambio) }
    }
  }

  if (origenTipo !== 'guia_despacho' && origenTipo !== 'guia_ingreso') return doc
  if (n(doc.costo_total) > 0 || n(doc.valor_total) > 0) return doc   // ya viene

  const tabla = origenTipo === 'guia_despacho'
    ? 'detalle_guias_despacho_venta' : 'detalle_guias_ingreso_compra'
  const { data: det } = await fromSinFiltro(tabla)
    .select('cantidad, lote_id').eq('guia_id', doc.id)
  if (!det?.length) return doc

  const ids = [...new Set(det.map(d => d.lote_id).filter(Boolean))]
  if (!ids.length) return doc
  const { data: lotes } = await fromSinFiltro('lotes')
    .select('id, costo_unitario, costo_estado').in('id', ids)
  const porId = new Map((lotes || []).map(l => [l.id, l]))

  let costo = 0, provisional = false
  for (const d of det) {
    const l = porId.get(d.lote_id)
    if (!l) continue
    costo += n(d.cantidad) * n(l.costo_unitario)
    if (String(l.costo_estado || '').toLowerCase() !== 'definitivo') provisional = true
  }
  costo = r2(costo)
  return { ...doc, costo_total: costo, valor_total: costo, _costo_provisional: provisional }
}

export function normalizarDoc(origenTipo, f) {
  if (!f) return null
  const base = { ...f, _tabla: FUENTES[origenTipo]?.tabla }
  switch (origenTipo) {
    case 'venta': return { ...base,
      fecha: f.fecha_emision, numero_comprobante: f.correlativo || f.numero,
      tipo_documento: f.tipo_comprobante, anulado: f.estado === 'anulada' }
    case 'compra': return { ...base,
      fecha: f.fecha_emision, numero_comprobante: f.numero,
      tipo_documento: f.tipo_comprobante,
      moneda: f.currency || f.moneda || 'PEN',
      base_imponible: n(f.base_imponible_gravada) + n(f.base_imponible_no_gravada) +
                      n(f.monto_exonerado) + n(f.monto_no_gravado),
      igv: n(f.igv_gravado),
      es_servicio: String(f.tipo_compra || '').toLowerCase() === 'servicio',
      anulado: f.comprobante_anulado === true }
    case 'cobro':
    case 'pago_proveedor': return { ...base,
      numero_comprobante: f.referencia || f.numero_operacion || String(f.id) }
    case 'guia_despacho':
    case 'guia_ingreso': return { ...base,
      fecha: f.fecha_guia, numero_comprobante: f.numero_guia }
    case 'gasto': return { ...base,
      numero_comprobante: f.numero_recibo, concepto: f.detalle,
      base_imponible: n(f.monto), igv: 0, anulado: f.anulado === true }
    default: return base
  }
}

// ════════════════════════════════════════════════════════════════════════════
// PUNTO DE ENTRADA ÚNICO para los módulos
// ════════════════════════════════════════════════════════════════════════════
// Todo módulo que quiera contabilizar un documento llama SOLO a esto. Tres
// garantías que hacen que se pueda enchufar en código de producción:
//
//   1. NUNCA LANZA. Si algo falla, devuelve { ok:false, detalle } y escribe en
//      consola. Un problema contable jamás debe tumbar el guardado de una
//      factura: el documento es el hecho real, el asiento es su reflejo.
//   2. Respeta el interruptor: con el flag apagado no hace absolutamente nada.
//   3. Es idempotente: llamarlo dos veces deja un solo asiento vivo.
export async function contabilizarDocumento({ origenTipo, origenId, doc = null, empresaId = null, userId = null, activo = true }) {
  if (!activo) return { ok: false, motivo: 'apagado' }
  try {
    const documento = doc ? normalizarDoc(origenTipo, doc) : await leerDocumento(origenTipo, origenId, empresaId)
    if (!documento) return { ok: false, motivo: 'sin_documento', detalle: 'No se encontró el documento.' }
    return await aplicarAsiento({ origenTipo, origenId, doc: documento, empresaId, userId })
  } catch (e) {
    console.error(`contabilizarDocumento(${origenTipo} ${origenId}):`, e)
    return { ok: false, motivo: 'error', detalle: e.message }
  }
}

/** Espejo del anterior para anulaciones. Tampoco lanza. */
export async function descontabilizarDocumento({ origenTipo, origenId, empresaId = null, userId = null, motivo = 'Documento anulado', activo = true }) {
  if (!activo) return { ok: false, motivo: 'apagado' }
  try { return await quitarAsiento({ origenTipo, origenId, empresaId, userId, motivo }) }
  catch (e) {
    console.error(`descontabilizarDocumento(${origenTipo} ${origenId}):`, e)
    return { ok: false, motivo: 'error', detalle: e.message }
  }
}

/** Lee un documento de su propia tabla (lo usa el tab de apuntes del detalle). */
export async function leerDocumento(origenTipo, origenId, empresaId = null) {
  const fuente = FUENTES[origenTipo]
  if (!fuente || !origenId) return null
  const emp = empresaId ?? empresaTrabajoCtx()
  let q = supabase.from(fuente.tabla).select('*').eq('id', origenId)
  if (emp) q = q.eq('empresa_id', emp)
  const { data } = await q.limit(1)
  if (!data?.length) return null
  const doc = normalizarDoc(origenTipo, data[0])
  if (origenTipo === 'venta') doc._anticipos_aplicados = await anticiposAplicadosDeVenta(origenId)
  return doc
}

/**
 * Anticipos que esta factura cancela, con el dato que el asiento necesita:
 * cuánto se aplicó y a qué tasa de IGV se emitió el anticipo original. La
 * tasa se saca del propio anticipo, no de la factura, porque pueden diferir
 * (un anticipo de 2025 al 18% aplicado a una factura exonerada, por ejemplo).
 *
 * Nunca lanza: si la tabla no existe o falla, devuelve lista vacía y el
 * asiento sale sin la cancelación, con el aviso correspondiente arriba.
 */
export async function anticiposAplicadosDeVenta(ventaId) {
  try {
    const { data, error } = await supabase
      .from('ventas_anticipos_aplicados')
      .select('venta_anticipo_id, monto_aplicado, moneda, tipo_cambio')
      .eq('venta_destino_id', ventaId)
    if (error) throw new Error(error.message)
    const filas = data || []
    if (!filas.length) return []

    const ids = [...new Set(filas.map(f => f.venta_anticipo_id))]
    const { data: ant } = await supabase.from('ventas')
      .select('id, numero, serie, correlativo, base_imponible, igv, total').in('id', ids)
    const porId = new Map((ant || []).map(a => [a.id, a]))

    return filas.map(f => {
      const a = porId.get(f.venta_anticipo_id)
      const base = n(a?.base_imponible), igv = n(a?.igv)
      return {
        ...f,
        numero_anticipo: a?.numero || (a ? `${a.serie}-${a.correlativo}` : null),
        igv_pct_origen: base > 0 ? r2(igv / base * 100) : 0
      }
    })
  } catch (e) {
    console.warn('anticipos aplicados:', e.message)
    return []
  }
}

/**
 * Recorre los documentos de un rango y deja cada uno con su asiento al día.
 * Devuelve el detalle para que la pantalla muestre qué pasó con cada documento
 * (es un reporte, no un "listo": el usuario tiene que poder auditarlo).
 */
export async function regenerarAsientos({ desde, hasta, tipos = TIPOS_SOPORTADOS, empresaId = null, userId = null, soloFaltantes = false, onProgreso = null }) {
  const emp = empresaId ?? empresaTrabajoCtx()
  const { lista, faltan } = await configContableLista(emp)
  if (!lista) {
    return { ok: false, motivo: 'config_incompleta',
             detalle: `Faltan cuentas obligatorias por configurar: ${faltan.map(f => `${f.modulo}/${f.clave}`).join(', ')}` }
  }

  const resultados = []
  for (const tipo of tipos) {
    const fuente = FUENTES[tipo]
    if (!fuente) continue
    let q = supabase.from(fuente.tabla).select('*').gte(fuente.fecha, desde).lte(fuente.fecha, hasta)
    if (emp) q = q.eq('empresa_id', emp)
    const { data, error } = await q
    if (error) { resultados.push({ tipo, id: null, estado: 'error', detalle: error.message }); continue }

    for (const fila of data || []) {
      const doc = normalizarDoc(tipo, fila)
      if (doc.anulado === true || /anulad/i.test(String(fila.estado || ''))) {
        try {
          const r = await quitarAsiento({ origenTipo: tipo, origenId: doc.id, empresaId: emp, userId })
          if (!r.nada) resultados.push({ tipo, id: doc.id, ref: _ref(doc), estado: 'reversado', detalle: r.reversado })
        } catch (e) { resultados.push({ tipo, id: doc.id, ref: _ref(doc), estado: 'error', detalle: e.message }) }
        continue
      }
      if (soloFaltantes && await asientoDeDocumento(tipo, doc.id, emp)) {
        resultados.push({ tipo, id: doc.id, ref: _ref(doc), estado: 'omitido', detalle: 'Ya tenía asiento' })
        continue
      }
      try {
        const r = await aplicarAsiento({ origenTipo: tipo, origenId: doc.id, doc, empresaId: emp, userId })
        resultados.push({
          tipo, id: doc.id, ref: _ref(doc),
          estado: r.ok ? (r.regenerado ? 'regenerado' : 'creado') : 'omitido',
          detalle: r.ok ? (r.asiento?.numero_asiento || '') : r.detalle
        })
      } catch (e) {
        resultados.push({ tipo, id: doc.id, ref: _ref(doc), estado: 'error', detalle: e.message })
      }
      if (onProgreso) onProgreso(resultados.length)
    }
  }
  const cuenta = k => resultados.filter(r => r.estado === k).length
  return {
    ok: true, resultados,
    resumen: { creados: cuenta('creado'), regenerados: cuenta('regenerado'),
               reversados: cuenta('reversado'), omitidos: cuenta('omitido'), errores: cuenta('error') }
  }
}
