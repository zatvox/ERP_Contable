// ============================================================================
// contabilidad/validaciones.js — El portero del módulo contable (2026-12-04)
// ----------------------------------------------------------------------------
// Filosofía: en contabilidad es MUCHO más barato no registrar algo que
// registrarlo mal. Un asiento equivocado se arrastra al Mayor, al Balance, al
// IGV del mes y a la declaración. Por eso aquí se revisa todo ANTES, y a la
// menor duda se frena.
//
// Dos niveles:
//   · ERROR  → bloquea. No se genera el asiento. Punto.
//   · AVISO  → no bloquea, pero se muestra. Es lo que el contador debe mirar.
//
// Cada regla tiene un CÓDIGO estable (V01, V02…) para poder rastrearla en
// soporte: "me sale V14" dice exactamente qué pasó.
// ============================================================================

export const ERROR = 'error'
export const AVISO = 'aviso'

const n  = x => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return isNaN(v) ? 0 : v }
const r2 = x => Math.round((n(x) + Number.EPSILON) * 100) / 100
const hoyISO = () => new Date().toISOString().slice(0, 10)

const H = (codigo, nivel, mensaje, extra = {}) => ({ codigo, nivel, mensaje, ...extra })

// Rangos razonables del T.C. del sol frente al dólar. Fuera de esto, casi
// siempre es un dedazo (poner 35 en vez de 3.5) o un campo sin llenar.
const TC_MIN = 2.0
const TC_MAX = 6.0

// Familias PCGE que SIEMPRE deben llevar a quién se le debe o quién nos debe.
const EXIGEN_CONTACTO = ['12', '13', '14', '16', '17', '42', '43', '44', '46', '47']

// ════════════════════════════════════════════════════════════════════════════
// 1. VALIDACIONES DEL DOCUMENTO (antes de armar ninguna línea)
// ════════════════════════════════════════════════════════════════════════════
export function validarDocumento(origenTipo, doc = {}, ctx = {}) {
  const out = []
  const { estadoPeriodo = null, empresaId = null, periodoCerradoBloquea = true } = ctx

  // ── Identidad ────────────────────────────────────────────────────────────
  if (!empresaId)        out.push(H('V01', ERROR, 'No hay empresa activa: no se sabe en qué contabilidad registrar el documento.'))
  if (!doc.fecha)        out.push(H('V02', ERROR, 'El documento no tiene fecha. Sin fecha no hay período contable.'))
  if (doc.anulado === true) out.push(H('V03', AVISO, 'El documento está anulado: su asiento se reversa, no se genera.'))

  // ── Fecha ────────────────────────────────────────────────────────────────
  if (doc.fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(doc.fecha)))
      out.push(H('V04', ERROR, `La fecha "${doc.fecha}" no tiene formato válido (AAAA-MM-DD).`))
    else {
      if (doc.fecha > hoyISO())
        out.push(H('V05', AVISO, 'La fecha del documento es futura. Revísala antes de contabilizar.'))
      const ano = parseInt(String(doc.fecha).slice(0, 4), 10)
      if (ano < 2015 || ano > new Date().getFullYear() + 1)
        out.push(H('V06', ERROR, `El año ${ano} está fuera de rango: casi seguro es un error de tipeo.`))
    }
  }

  // ── Período ──────────────────────────────────────────────────────────────
  if (estadoPeriodo === 'cerrado' && periodoCerradoBloquea)
    out.push(H('V07', ERROR, `El período ${String(doc.fecha || '').slice(0, 7)} está CERRADO. Reábrelo desde Contabilidad → Períodos indicando el motivo.`))
  if (estadoPeriodo === 'reabierto')
    out.push(H('V08', AVISO, 'El período está reabierto para corrección. Recuerda volver a cerrarlo cuando termines.'))

  // ── Moneda y tipo de cambio ──────────────────────────────────────────────
  const moneda = String(doc.moneda || 'PEN').toUpperCase()
  if (!['PEN', 'USD', 'EUR'].includes(moneda))
    out.push(H('V09', ERROR, `Moneda "${doc.moneda}" no reconocida. El ERP trabaja en PEN y USD.`))
  if (moneda === 'EUR')
    out.push(H('V10', AVISO, 'Documento en euros: el motor contable solo convierte USD. Revísalo a mano.'))

  if (moneda !== 'PEN') {
    const tc = n(doc.tipo_cambio)
    if (!tc)                       out.push(H('V11', ERROR, 'Documento en moneda extranjera SIN tipo de cambio. No se puede expresar en soles.'))
    else if (tc === 1)             out.push(H('V12', ERROR, 'El tipo de cambio es 1 en un documento en dólares: el asiento quedaría con importes falsos.'))
    else if (tc < TC_MIN || tc > TC_MAX)
      out.push(H('V13', ERROR, `Tipo de cambio ${tc} fuera de rango razonable (${TC_MIN}–${TC_MAX}). Verifica que no sea un dedazo.`))
    else if (String(tc).split('.')[1]?.length > 4)
      out.push(H('V14', AVISO, `El T.C. ${tc} tiene más de 4 decimales; SUNAT publica 3.`))
  } else if (n(doc.tipo_cambio) && n(doc.tipo_cambio) !== 1) {
    out.push(H('V15', AVISO, 'Documento en soles con tipo de cambio distinto de 1: se guarda como referencia, no afecta el asiento.'))
  }

  // ── Importes ─────────────────────────────────────────────────────────────
  const base = n(doc.base_imponible), igv = n(doc.igv), total = n(doc.total ?? doc.monto)
  const llevaImportes = !['guia_despacho', 'guia_ingreso'].includes(origenTipo)

  if (llevaImportes) {
    if (total <= 0 && base <= 0)
      out.push(H('V16', ERROR, 'El documento no tiene importe. No hay nada que contabilizar.'))
    if (total < 0 || base < 0 || igv < 0)
      out.push(H('V17', ERROR, 'Hay importes negativos. Una nota de crédito se registra como tal, no con signo negativo.'))
    if (base > 0 && total > 0 && Math.abs(r2(base + igv) - r2(total)) > 0.05)
      out.push(H('V18', ERROR, `Base ${r2(base)} + IGV ${r2(igv)} = ${r2(base + igv)} no cuadra con el total ${r2(total)}. Corrige el documento antes de contabilizar.`))
    if (base > 0 && igv > 0) {
      const tasa = r2((igv / base) * 100)
      if (Math.abs(tasa - 18) > 0.6)
        out.push(H('V19', AVISO, `El IGV representa ${tasa}% de la base, no 18%. Puede ser correcto (parte exonerada o inafecta), pero revísalo.`))
    }
    if (base > 0 && igv === 0)
      out.push(H('V20', AVISO, 'El documento no tiene IGV. Si es exonerado o inafecto está bien; si no, falta el impuesto.'))
  }

  // ── Terceros ─────────────────────────────────────────────────────────────
  if (!doc.contact_id && ['venta', 'compra', 'cobro', 'pago_proveedor'].includes(origenTipo))
    out.push(H('V21', ERROR, 'El documento no tiene cliente/proveedor. Las cuentas por cobrar y por pagar exigen saber de quién son.'))

  // ── Reglas por tipo de documento ─────────────────────────────────────────
  const td = String(doc.tipo_documento || '')
  if (origenTipo === 'venta') {
    if (!doc.serie) out.push(H('V22', AVISO, 'La venta no tiene serie: se usará la cuenta por cobrar general en vez de la de su serie.'))
    if (!['01', '03', '07', '08'].includes(td))
      out.push(H('V23', AVISO, `Tipo de comprobante "${td}" poco habitual en ventas (01 factura, 03 boleta, 07 NC, 08 ND).`))
    if (['07', '08'].includes(td) && !doc.doc_referencia_serie && !doc.doc_referencia_tipo)
      out.push(H('V24', ERROR, 'Una nota de crédito o débito debe decir qué documento modifica.'))
  }
  if (origenTipo === 'compra') {
    if (td === '03')
      out.push(H('V25', AVISO, 'Boleta de venta en compras: no da derecho a crédito fiscal, el IGV va al gasto.'))
    if (td === '02' && n(doc.retencion_4ta ?? doc.retencion) === 0 && base > 0)
      out.push(H('V26', AVISO, 'Recibo por honorarios sin retención de 4ta. Solo correcto si el prestador está suspendido o no supera el mínimo.'))
    if (n(doc.detraccion_monto) > 0 && !doc.detraccion_estado)
      out.push(H('V27', AVISO, 'La compra tiene detracción sin estado. El crédito fiscal recién se usa desde que se acredita el depósito.'))
  }
  if (['cobro', 'pago_proveedor'].includes(origenTipo)) {
    if (n(doc.monto) <= 0) out.push(H('V28', ERROR, 'El movimiento no tiene importe.'))
    if (!doc.medio_pago)   out.push(H('V29', AVISO, 'No se indicó el medio de pago: se asumirá banco por defecto.'))
  }
  if (['guia_despacho', 'guia_ingreso'].includes(origenTipo) && n(doc.costo_total ?? doc.valor_total) <= 0)
    out.push(H('V30', AVISO, 'La guía aún no está valorizada: no genera asiento de costo hasta que tenga costo.'))

  return out
}

// ════════════════════════════════════════════════════════════════════════════
// 2. VALIDACIONES DE LAS LÍNEAS (una vez armado el asiento)
// ════════════════════════════════════════════════════════════════════════════
/**
 * @param lineas  [{cuenta_codigo, debe, haber, descripcion, contact_id, moneda_original}]
 * @param ctx     { cuentas: Map(codigo → fila de plan_cuentas), doc, empresaId }
 */
export function validarLineas(lineas = [], ctx = {}) {
  const out = []
  const cuentas = ctx.cuentas instanceof Map ? ctx.cuentas : new Map()
  const doc = ctx.doc || {}
  const monedaDoc = String(doc.moneda || 'PEN').toUpperCase()

  if (!lineas.length) {
    out.push(H('V31', AVISO, 'El documento no genera movimiento contable con la configuración actual.'))
    return out
  }
  if (lineas.length < 2)
    out.push(H('V32', ERROR, 'Un asiento necesita al menos dos líneas: toda anotación tiene contrapartida.'))

  let td = 0, th = 0
  const vistas = new Set()

  lineas.forEach((l, i) => {
    const num = i + 1
    const cod = String(l.cuenta_codigo || '').trim()
    const debe = n(l.debe), haber = n(l.haber)
    td += debe; th += haber

    if (!cod) { out.push(H('V33', ERROR, `Línea ${num}: sin cuenta contable.`)); return }

    const cta = cuentas.get(cod)
    if (!cta)                 out.push(H('V34', ERROR, `Línea ${num}: la cuenta ${cod} no existe en el plan de esta empresa.`))
    else {
      if (cta.activo === false) out.push(H('V35', ERROR, `Línea ${num}: la cuenta ${cod} (${cta.nombre}) está inactiva.`))
      if (cta.es_padre)         out.push(H('V36', ERROR, `Línea ${num}: ${cod} (${cta.nombre}) es una cuenta de agrupación; los movimientos van en la cuenta de último nivel.`))

      // Moneda de la cuenta vs moneda del documento
      const monCta = String(cta.moneda || 'PEN').toUpperCase()
      if (monCta !== 'PEN' && monCta !== monedaDoc)
        out.push(H('V37', AVISO, `Línea ${num}: la cuenta ${cod} está marcada en ${monCta} y el documento es en ${monedaDoc}.`))
      const nom = String(cta.nombre || '').toUpperCase()
      if (monedaDoc === 'USD' && /\bPEN\b|\bMN\b|SOLES/.test(nom))
        out.push(H('V38', ERROR, `Línea ${num}: documento en dólares apuntando a "${cta.nombre}", que es la cuenta en soles. Revisa la configuración bimoneda.`))
      if (monedaDoc === 'PEN' && /\bUSD\b|\bME\b|DOLAR/.test(nom))
        out.push(H('V39', ERROR, `Línea ${num}: documento en soles apuntando a "${cta.nombre}", que es la cuenta en dólares.`))

      // Cuentas de terceros sin tercero
      if (EXIGEN_CONTACTO.includes(cod.slice(0, 2)) && !l.contact_id)
        out.push(H('V40', AVISO, `Línea ${num}: ${cod} es una cuenta de terceros y no tiene cliente/proveedor asignado; el reporte de CxC/CxP no podrá agruparla.`))
    }

    if (debe > 0 && haber > 0) out.push(H('V41', ERROR, `Línea ${num}: tiene importe en el debe Y en el haber a la vez.`))
    if (debe === 0 && haber === 0) out.push(H('V42', ERROR, `Línea ${num}: importe en cero.`))
    if (debe < 0 || haber < 0) out.push(H('V43', ERROR, `Línea ${num}: importes negativos. La contrapartida se expresa cambiando de columna, no con signo.`))
    if (!l.descripcion) out.push(H('V44', AVISO, `Línea ${num}: sin glosa. El contador agradece saber qué es cada movimiento.`))

    // Moneda extranjera: el importe original debe estar y cuadrar con el T.C.
    if (l.moneda_original === 'USD') {
      const orig = n(l.importe_original), tc = n(l.tipo_cambio)
      if (!orig) out.push(H('V45', AVISO, `Línea ${num}: en dólares pero sin el importe original guardado.`))
      if (!tc)   out.push(H('V46', AVISO, `Línea ${num}: en dólares pero sin el T.C. aplicado.`))
      if (orig && tc) {
        const esperado = r2(orig * tc)
        const real = r2(debe || haber)
        if (Math.abs(esperado - real) > 0.05)
          out.push(H('V47', ERROR, `Línea ${num}: US$ ${orig} × ${tc} = ${esperado}, pero la línea dice ${real}.`))
      }
    }

    const k = `${cod}|${debe}|${haber}|${l.descripcion || ''}`
    if (vistas.has(k)) out.push(H('V48', AVISO, `Línea ${num}: idéntica a otra del mismo asiento. ¿Está duplicada?`))
    vistas.add(k)
  })

  // ── Partida doble ────────────────────────────────────────────────────────
  const dif = r2(td - th)
  if (Math.abs(dif) >= 0.01) {
    if (Math.abs(dif) <= 0.05)
      out.push(H('V49', ERROR, `El asiento descuadra por ${dif} (céntimos de redondeo). Configura la cuenta de redondeo para que el motor la ajuste sola.`))
    else
      out.push(H('V50', ERROR, `El asiento NO cuadra: debe ${r2(td)} ≠ haber ${r2(th)} (diferencia ${dif}).`))
  }
  if (r2(td) === 0 && r2(th) === 0)
    out.push(H('V51', ERROR, 'El asiento quedó en cero por ambos lados.'))

  return out
}

// ════════════════════════════════════════════════════════════════════════════
// 3. Resumen
// ════════════════════════════════════════════════════════════════════════════
export function resumirHallazgos(lista = []) {
  const errores = lista.filter(h => h.nivel === ERROR)
  const avisos  = lista.filter(h => h.nivel === AVISO)
  // Un mismo código repetido 20 veces (una por línea) satura la pantalla.
  const compactar = arr => {
    const m = new Map()
    for (const h of arr) {
      if (!m.has(h.codigo)) m.set(h.codigo, { ...h, veces: 1 })
      else m.get(h.codigo).veces++
    }
    return [...m.values()]
  }
  return {
    bloquea: errores.length > 0,
    errores: compactar(errores),
    avisos:  compactar(avisos),
    totalErrores: errores.length,
    totalAvisos:  avisos.length
  }
}
