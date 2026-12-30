// ============================================================================
// observaciones-carpeta.js — Conclusiones y alertas de la carpeta (motor de reglas)
// Todo se CALCULA en vivo desde los datos registrados (d = datos de la hoja):
// cada importe/nombre es un enlace (.ob-ref) que abre el modal donde se origina.
// carpeta_observaciones guarda solo: notas manuales y el estado «resuelta» por regla (codigo).
// ============================================================================
import { supabase, esperarContextoEmpresa } from '../supabase-client.js?v=48'
import { showToast } from '../helpers.js?v=48'
import { limiteDeposito } from '../shared/detraccion.js?v=48'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const num = v => Number(v) || 0
const SEV = {
  critica: ['🔴', 'Crítica', '#ef4444'], alerta: ['🟠', 'Revisar', '#f59e0b'],
  info: ['🔵', 'Nota', '#3b82f6'], ok: ['🟢', 'Registrado', '#10b981']
}
const ORDEN = ['critica', 'alerta', 'info', 'ok']
let _filas = [], _carpetaId = null, _notaAbierta = false

const fmt = (v, d = 2) => num(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
const usd = v => `US$ ${fmt(v)}`
const pen = v => `S/ ${fmt(v)}`
const kg = v => `${fmt(v, 1)} kg`
const fch = s => s ? String(s).slice(0, 10).split('-').reverse().join('/') : '—'
const dias = (a, b) => Math.round((new Date(String(b).slice(0, 10)) - new Date(String(a).slice(0, 10))) / 86400000)
/** Enlace clicable al origen del dato. js = código que abre el modal. */
const ref = (txt, js, tit) => `<a class="ob-ref" href="javascript:void(0)" title="${esc(tit || 'Ver el origen de este dato')}" onclick="${js}">${esc(txt)}</a>`

export async function cargarObservaciones(carpetaId) {
  _carpetaId = carpetaId; _filas = []
  if (!carpetaId) return
  try {
    await esperarContextoEmpresa?.()
    const { data, error } = await supabase.from('carpeta_observaciones').select('*').eq('carpeta_id', carpetaId).order('id')
    if (!error) _filas = data || []
  } catch (e) { /* sin tabla: las reglas igual se calculan, solo no se guarda «resuelta» */ }
}

// ── Reglas ──────────────────────────────────────────────────────────────────
function _reglas(d) {
  const R = []
  const add = (codigo, sev, cat, tit, det) => R.push({ codigo, sev, cat, tit, det })
  if (!d) return R
  const { dam, ci, pi, bls = [], pagos = [], apps = [], costos = [], lotesC = [], guias = [], remisiones = [], docs = {}, liq, abonosAg = [], lineas = [] } = d
  const bl0 = bls[0]
  const rDAM = t => dam ? ref(t, `window.editarDAM('${dam.id}')`, 'Abrir la DAM') : esc(t)
  const rBL = t => bl0 ? ref(t, `window.abrirBL(${bl0.id})`, 'Abrir el B/L') : esc(t)
  const rCI = t => ref(t, 'window.verCI()', 'Abrir el Commercial Invoice')
  const rPagos = t => ref(t, 'window.abrirPagosProveedor()', 'Abrir pagos al proveedor')
  const rAd = t => ref(t, 'window.abrirAdjuntosCarpeta()', 'Documentos de la carpeta')
  const rLiq = t => ref(t, 'window.abrirLiquidacionAgente()', 'Abrir liquidación del agente')
  const rGuia = t => ref(t, 'window.abrirGuiaCarpeta()', 'Abrir guía de ingreso')
  const rCosto = (c, t) => ref(t, `window.verLineaCosto(${c.id})`, 'Abrir la línea de costo')
  const hoy = new Date().toISOString().slice(0, 10)

  // ---- ALERTAS ----
  if (dam) {
    // Plazo de pago de tributos
    if (dam.ultimo_dia_pago) {
      const fp = dam.fecha_pago ? String(dam.fecha_pago).slice(0, 10) : null
      const n = dias(dam.ultimo_dia_pago, fp || hoy)
      if (fp && n > 0) add('dam_pago_tarde', 'alerta', 'Aduanas', 'Tributos pagados fuera de plazo',
        `Último día de pago ${rDAM(fch(dam.ultimo_dia_pago))}; cancelación ${rPagos(fch(fp))} (${n} día${n > 1 ? 's' : ''} después). Verifica intereses o multa en la liquidación SUNAT.`)
      else if (!fp && n > 0) add('dam_pago_vencido', 'critica', 'Aduanas', 'Tributos vencidos sin pagar',
        `El plazo venció el ${rDAM(fch(dam.ultimo_dia_pago))} (${n} días). Registra el pago o revisa intereses.`)
      else if (!fp && n >= -3) add('dam_pago_proximo', 'alerta', 'Aduanas', 'Tributos por vencer',
        `Último día de pago ${rDAM(fch(dam.ultimo_dia_pago))} (${-n === 0 ? 'hoy' : `en ${-n} día${-n > 1 ? 's' : ''}`}).`)
    } else add('dam_sin_plazo', 'info', 'Aduanas', 'Falta el último día de pago de tributos',
      `Regístralo en la ${rDAM('DAM ' + (dam.numero_dam || ''))} para vigilar el vencimiento.`)

    const ob = window.hcObligacion?.('dam_tributos', dam.id)
    if (ob && ob.estado !== 'pagado') add('dam_trib_pend', 'alerta', 'Pagos', 'Tributos de la DAM pendientes de pago',
      `Tributos ${rDAM(usd(num(dam.ad_valorem_usd) + num(dam.imp_usd) + num(dam.igv_usd)))} sin pago aplicado. ${ref('Pagar', `window.pagarDocumento('dam_tributos','${dam.id}')`, 'Registrar el pago')}`)

    if (dam.estado === 'pagado' && num(dam.ad_valorem_usd) > 0 && !costos.some(k => !k.anulado && k.concepto_codigo === 'ad_valorem' && !/adicional/i.test(k.concepto || '')))
      add('trib_sin_costeo', 'critica', 'Costos', 'Tributos de la DAM sin enviar al costeo',
        `El ad valorem ${rDAM(usd(dam.ad_valorem_usd))} no está en el costeo: el factor de distribución y el costo al lote quedan subvaluados. ${ref('Enviar', 'window.enviarDAMCosteoCarpeta()', 'Crear las líneas de tributos en el costeo')}`)
    // Pagos a Aduanas: voucher faltante, ajustes por pagar y boletín químico (antes lo avisaba el panel de la Etapa 3)
    const vc = d.vouchers || { dam: {}, aut: {}, doc: {} }
    const sinV = []
    if (dam.estado === 'pagado' && !vc.dam?.[dam.id]) sinV.push(['Tributos de la DAM', 'dam', dam.id])
    for (const a of (d.ajustes || [])) if (a.estado === 'pagada' && !vc.aut?.[a.id]) sinV.push(['Ajuste de valor ' + (a.numero || ''), 'autoliquidacion', a.id])
    for (const c of costos.filter(k => !k.anulado && k.concepto_codigo === 'boletin_quimico' && k.documento_id)) if (!vc.doc?.[c.documento_id]) sinV.push(['Boletín químico', 'documento_importacion', c.documento_id])
    if (sinV.length) add('voucher_falta', 'alerta', 'Pagos', `Falta el voucher de ${sinV.length} pago${sinV.length > 1 ? 's' : ''} a Aduanas`,
      sinV.map(([t, e, id]) => `${esc(t)} ${ref('Subir voucher', `window.subirVoucherPago('${e}', ${id})`, 'Adjuntar el voucher del pago')}`).join(' · '))
    const tribAj = a => num(a.ad_valorem_usd) + num(a.ipm_usd) + num(a.igv_usd) + num(a.intereses_usd)
    const menos = (d.apps || []).filter(x => ['ajuste_valor', 'ajuste_percepcion'].includes(x.doc_tipo) && /\[cierra: pagado/.test(x.concepto || ''))
    if (menos.length) add('ajuste_pagado_menos', 'alerta', 'Aduanas', `Ajuste pagado por menos que la orden (${menos.length})`,
      menos.map(x => `${esc(String(x.concepto).replace(/\s*\[cierra:[^\]]*\]/, ''))}: ${esc((String(x.concepto).match(/\[cierra: (pagado[^\]]*)\]/) || [])[1] || '')}`).join('<br>') + ' · Confirma con el agente si queda saldo por cobrar.')
    // Un ajuste PAGADO que no se envió al costeo no suma sus tributos ni su
    // percepción a la hoja: los números salen cortos y nada lo avisaba. Solo
    // aparecía en la línea «Sigue:», que muestra UN paso y suele estar ocupada
    // por otro. Era el INC-0001 de la carpeta 7.
    const ajSinCosteo = (d.ajustes || []).filter(a => a.estado === 'pagada' && !a.enviada_costeo)
    if (ajSinCosteo.length) add('ajuste_sin_costeo', 'alerta', 'Aduanas', `Ajuste pagado sin enviar al costeo (${ajSinCosteo.length})`,
      ajSinCosteo.map(a => `Liquidación ${esc(a.numero || a.liquidacion_percepcion || '—')}: sus tributos y su percepción todavía NO están en la hoja de costeo `
        + ref('Ver ajuste', `window.abrirAjusteValor(${a.id})`, 'Abrir el ajuste y pulsar «➡ Enviar al costeo»')).join('<br>'))

    const ajPend = (d.ajustes || []).filter(a => a.estado === 'pendiente')
    if (ajPend.length) add('ajuste_por_pagar', 'alerta', 'Aduanas', `Ajuste de valor por pagar (${ajPend.length})`,
      ajPend.map(a => a.numero ? `Liquidación ${esc(a.numero)} · ${usd(tribAj(a))} por pagar en el banco ${ref('Ver ajuste', `window.abrirAjusteValor(${a.id})`, 'Abrir el ajuste de valor')}`
        : `Notificación ${esc(a.numero_notificacion || '')}: falta registrar la liquidación de cobranza ${ref('Ver ajuste', `window.abrirAjusteValor(${a.id})`, 'Abrir el ajuste de valor')}`).join(' · '))
    if (/naranja|rojo/i.test(dam.canal_aduanero || '') && !costos.some(k => !k.anulado && k.concepto_codigo === 'boletin_quimico')) add('boletin_confirmar', 'info', 'Aduanas', '¿Aduanas solicitó boletín químico?',
      `Confirma si te lo cobraron. Si sí: ${ref('Registrar boletín', 'window.abrirBoletinQuimico()', 'Registrar la liquidación del boletín')}. Si no, marca este aviso como revisado.`)
    if (!dam.fecha_levante) add('dam_sin_levante', 'alerta', 'Aduanas', 'Levante sin fecha',
      `Falta la fecha de levante en la ${rDAM('DAM')}. Sin ella no se aplica el costo al lote.`)
    if (!num(dam.tipo_cambio)) add('dam_sin_tc', 'alerta', 'Aduanas', 'DAM sin tipo de cambio', `Registra el T.C. SUNAT en la ${rDAM('DAM')}.`)

    if (dam.tlc_aplica && num(dam.ad_valorem_usd) > 0) add('dam_tlc_adv', 'critica', 'Aduanas', 'Ad valorem liquidado pese a TLC',
      `La ${rDAM('DAM')} marca TLC aplicable pero liquida ad valorem ${rDAM(usd(dam.ad_valorem_usd))}. Revisa el certificado de origen y solicita devolución si corresponde.`)

    const cif = num(dam.valor_fob) + num(dam.flete_maritimo) + num(dam.seguro_maritimo)
    if (num(dam.valor_cif) && Math.abs(cif - num(dam.valor_cif)) > 0.5) add('dam_cif_no_suma', 'critica', 'Aduanas', 'CIF de la DAM no suma',
      `FOB ${rDAM(usd(dam.valor_fob))} + flete ${usd(dam.flete_maritimo)} + seguro ${usd(dam.seguro_maritimo)} = ${usd(cif)} ≠ CIF ${rDAM(usd(dam.valor_cif))}.`)
    // FOB de la DAM = total del CI y la DAM suma flete/seguro: solo es doble conteo si el CI YA incluye flete/seguro (incoterm tipo C/D).
    // Con incoterm FOB/EXW/FCA/FAS es lo correcto: CIF aduana = FOB (CI) + flete + seguro.
    if (ci && num(dam.flete_maritimo) + num(dam.seguro_maritimo) > 0 && Math.abs(num(dam.valor_fob) - num(ci.valor_total_final_ci)) < 1) {
      const inc = [d.carpeta?.incoterm, ci.terminos_delivery, pi?.incoterm].find(x => x && String(x).trim()) || ''
      const cTerm = /\b(cif|cfr|c\s*&\s*f|cip|cpt|dap|dat|ddp)\b/i.test(inc), fTerm = /\b(fob|exw|fca|fas)\b/i.test(inc)
      if (cTerm) add('dam_fob_igual_ci', 'critica', 'Aduanas', 'Posible doble conteo de flete/seguro en el valor en aduana',
        `El incoterm es ${esc(inc)} (flete/seguro ya incluidos en el CI), pero el FOB de la ${rDAM('DAM')} (${rDAM(usd(dam.valor_fob))}) es igual al total del ${rCI('CI ' + (ci.invoice_number || ''))} (${rCI(usd(ci.valor_total_final_ci))}) y además suma flete ${usd(dam.flete_maritimo)} y seguro ${usd(dam.seguro_maritimo)}. Se pagaron tributos de más: confirma con el agente.`)
      else if (!fTerm) add('dam_fob_igual_ci', 'info', 'Aduanas', 'No se pudo validar el valor en aduana (falta incoterm)',
        `El FOB de la ${rDAM('DAM')} es igual al total del ${rCI('CI ' + (ci.invoice_number || ''))} y suma flete/seguro. Registra el incoterm de la carpeta (FOB = correcto; CIF/CFR = doble conteo).`)
    }

    const pb = bls.reduce((s, b) => s + num(b.peso_bruto), 0)
    if (pb && num(dam.peso_bruto_kg) && Math.abs(pb - num(dam.peso_bruto_kg)) / pb > 0.005) add('peso_bl_dam', 'alerta', 'Documentos', 'Peso bruto distinto entre B/L y DAM',
      `B/L ${rBL(kg(pb))} vs DAM ${rDAM(kg(dam.peso_bruto_kg))} (diferencia ${kg(Math.abs(pb - num(dam.peso_bruto_kg)))}).`)

    const norm = x => String(x || '').replace(/[\s\-]/g, '').toLowerCase()
    if (dam.doc_transporte && bl0?.nro_bill_lading && norm(dam.doc_transporte) !== norm(bl0.nro_bill_lading))
      add('doc_transp_bl', 'alerta', 'Documentos', 'Doc. de transporte de la DAM distinto al B/L', `DAM 7.8: ${rDAM(dam.doc_transporte)} · B/L: ${rBL(bl0.nro_bill_lading)}.`)

    const pts = [['PI', pi?.puerto_embarque], ['B/L', bl0?.puerto_embarque], ['DAM', dam.puerto_origen]].filter(p => p[1] && String(p[1]).trim())
    if (new Set(pts.map(p => String(p[1]).trim().toLowerCase())).size > 1) add('puerto_origen', 'alerta', 'Documentos', 'Puerto de origen no coincide',
      pts.map(p => `${p[0]}: ${p[0] === 'B/L' ? rBL(p[1]) : p[0] === 'DAM' ? rDAM(p[1]) : esc(p[1])}`).join(' · '))
  }

  if (bl0 && bl0.fecha_eta && bl0.fecha_llegada && dias(bl0.fecha_eta, bl0.fecha_llegada) > 3)
    add('eta_retraso', 'info', 'Embarque', 'Llegada posterior a la ETA', `ETA ${rBL(fch(bl0.fecha_eta))} · llegada ${rBL(fch(bl0.fecha_llegada))} (${dias(bl0.fecha_eta, bl0.fecha_llegada)} días).`)

  // Anticipo vs % de la PI
  const antic = apps.filter(a => a.doc_tipo === 'oc_anticipo').reduce((s, a) => s + num(a.monto_doc), 0)
  const topeAnt = num(pi?.total_oc) * num(pi?.anticipo_porcentaje) / 100
  if (antic && topeAnt && antic - topeAnt > 1) add('anticipo_excede', 'info', 'Pagos', 'Anticipo mayor al % de la PI',
    `Pagado ${rPagos(usd(antic))} vs ${fmt(pi.anticipo_porcentaje, 0)}% de la PI = ${usd(topeAnt)} (+${usd(antic - topeAnt)}).`)

  // Incoterm / flete
  if (pi?.incoterm && /fob/i.test(pi.incoterm) && bl0 && (num(bl0.flete_prepago_usd) > 0 || num(bl0.flete_prepago_cny) > 0))
    add('incoterm_flete', 'info', 'Documentos', 'Incoterm FOB con flete prepagado en el B/L',
      `La PI dice ${esc(pi.incoterm)} pero el ${rBL('B/L')} registra flete prepagado ${rBL(usd(bl0.flete_prepago_usd))}. Aclara el incoterm real con el proveedor.`)

  // Costos: intereses/recargos y provisionales
  for (const c of costos) {
    if (/inter|mora|recargo|late/i.test(c.concepto || c.concepto_codigo || '')) add('costo_int_' + c.id, 'info', 'Costos', 'Recargo / interés cargado',
      `${rCosto(c, c.concepto || 'Interés')}: ${rCosto(c, c.moneda === 'PEN' ? pen(c.monto_moneda) : usd(c.monto_moneda))}.`)
    if (c.es_provisional) add('costo_prov_' + c.id, 'info', 'Costos', 'Costo provisional sin sustentar',
      `${rCosto(c, c.concepto || 'Costo')} por ${rCosto(c, c.moneda === 'PEN' ? pen(c.monto_moneda) : usd(c.monto_moneda))} sigue como provisional.`)
  }

  // Lotes / guía / liquidación
  if (!guias.length) add('sin_guia', d.dam?.fecha_levante ? 'alerta' : 'info', 'Ingreso', 'Sin guía de ingreso vinculada', `Vincula la guía de ingreso: ${rGuia('abrir guías')}.`)
  // Guías sin datos de traslado (ya se recibió la mercadería pero falta la guía de remisión del puerto al almacén)
  const sinTras = guias.filter(g => !remisiones.some(r => r.guia_ingreso_id === g.id))
  if (sinTras.length) add('guia_sin_traslado', 'alerta', 'Ingreso', `Guía de ingreso sin datos de traslado (${sinTras.length})`,
    `Completa transportista, placa y contenedor: ${rGuia('abrir guías')}.`)
  const trasPend = remisiones.filter(r => r.estado === 'pendiente')
  if (trasPend.length) add('traslado_pendiente', 'info', 'Ingreso', `Traslado en estado pendiente (${trasPend.length})`,
    `Falta transportista o placa en ${rGuia(trasPend.map(r => r.numero_guia).filter(Boolean).join(', ') || 'la guía')}.`)
  // Guías parciales: lo recibido no cubre el CI
  // RECIBIDO = lo que dicen las guías de ingreso. Antes se sumaba lotes.cantidad,
  // que es el stock que QUEDA: en cuanto se vendía la mercadería el aviso decía
  // que faltaba recibirla. Con los lotes de la carpeta 7 ya vendidos daba
  // «recibido 2,408 de 21,114» mientras la guía mostraba los 21,114 completos.
  const kgCI = num(ci?.cantidad_total_neto)
  const kgRecibido = (d.guiasDet || []).length
    ? (d.guiasDet || []).reduce((t, x) => t + num(x.cantidad), 0)
    : lotesC.reduce((t, l) => t + num(l.cantidad || 0), 0)   // respaldo si aún no cargó el detalle
  if (guias.length && kgCI && kgRecibido && kgRecibido < kgCI * 0.995) add('guias_parciales', 'info', 'Ingreso', 'Guías parciales: falta recibir parte del CI',
    `Recibido ${rGuia(kg(kgRecibido))} de ${rCI(kg(kgCI))} (faltan ${kg(kgCI - kgRecibido)}).`)
  // Comprobante ya en Compras pero sin Cuenta por Pagar (ej. RH): un solo registro → se completa con un clic
  const sinCxp = Object.values(docs || {}).filter(x => x.compra_id && !x.cxp_id && ['01', '02'].includes(x.tipo_comprobante || '01'))
  for (const x of sinCxp) add('gasto_sin_cxp_' + x.id, 'alerta', 'Costos', 'Comprobante en Compras sin Cuenta por Pagar',
    `${esc([x.serie, x.numero].filter(Boolean).join('-'))}: ${ref('crear la CxP ahora', `window.completarCxpGasto(${x.id})`, 'Crea la CxP (por el neto si es RH)')}.`)
  // Detracciones (SPOT) por depositar: factura de servicio con detracción sin depósito acreditado (SQL 157). Plazo aprox.: 5.º día hábil del mes siguiente.
  const hoyISO = new Date().toISOString().slice(0, 10)
  for (const x of Object.values(docs || {}).filter(x => x.compra_id && x.detraccion_estado === 'pendiente')) {
    const lim = limiteDeposito(x.fecha_emision), venc = lim && hoyISO > lim
    add('detraccion_pend_' + x.id, venc ? 'alerta' : 'info', 'Costos', venc ? 'Detracción vencida sin depositar' : 'Detracción por depositar',
      `${esc([x.serie, x.numero].filter(Boolean).join('-'))}: S/ ${num(x.detraccion_monto).toLocaleString('en-US')}${lim ? ` · límite aprox. ${lim} (o al pagar la factura)` : ''}. ${ref('registrar / ver', `window.abrirModalDetraccion(${x.compra_id})`, 'Registrar la constancia o editar la detracción')} · sin el depósito a tiempo se pierde el crédito fiscal del IGV (verifica con el contador).`)
  }
  // Líneas marcadas «sin sustento»: el gasto está pero falta encontrar/subir su comprobante
  const sinSust = Object.values(docs || {}).filter(x => x.sustentado === false)
  if (sinSust.length) add('gasto_por_revisar', 'alerta', 'Costos', `Gastos por revisar: falta el comprobante (${sinSust.length})`,
    `${sinSust.map(x => esc([x.serie, x.numero].filter(Boolean).join('-') || 'sin N°')).join(', ')} — suma al costo pero no tiene documento. Súbelo o regulariza la línea.`)
  // Facturas de gasto cargadas en el costeo sin pasar por Compras/CxP
  const sinCompra = Object.values(docs || {}).filter(x => !x.compra_id && !['voucher_bancario', 'dam', 'autoliquidacion'].includes(x.tipo) && x.serie && x.numero
    && costos.some(c => c.documento_id === x.id && ['despacho', 'nacionalizacion'].includes(c.grupo)))
  if (sinCompra.length) add('gasto_sin_compra', 'alerta', 'Costos', `Facturas de gasto sin registrar en Compras (${sinCompra.length})`,
    `Usa 🧾 Registrar gasto en cada línea para que lleguen a Compras y Cuentas por Pagar.`)
  // FOB/EXW/FCA: flete y seguro los factura un tercero
  if (/fob|exw|fca|fas/i.test(pi?.incoterm || '')) {
    const tiene = rx => costos.some(c => rx.test(c.concepto_codigo || '') && !c.anulado)
    if (!tiene(/flete/) || !tiene(/seguro/)) add('fob_sin_flete_seguro', 'alerta', 'Costos', `Incoterm ${esc(pi.incoterm)} sin ${!tiene(/flete/) ? 'flete' : ''}${!tiene(/flete/) && !tiene(/seguro/) ? ' ni ' : ''}${!tiene(/seguro/) ? 'seguro' : ''} registrado`,
      `Con ${esc(pi.incoterm)} el flete y el seguro se pagan aparte: regístralos en ${rPagos('pagos al proveedor')} o en el costeo para no subvaluar el costo.`)
  }
  const sinCosto = lotesC.filter(l => num(l.costo_real) <= 0)
  if (lotesC.length && sinCosto.length) add('lotes_sin_costo', 'alerta', 'Costos', 'Lotes sin costo real aplicado',
    `${ref(sinCosto.length + ' de ' + lotesC.length + ' lotes', 'window.abrirCostosLote()', 'Revisar y aplicar costos al lote')} siguen con costo provisional.`)
  if (!liq && costos.some(c => c.liquidacion_agente_id == null && /agente|aduana/i.test(c.grupo || c.concepto || ''))) add('sin_liq', 'info', 'Costos', 'Sin liquidación del agente', `Registra la ${rLiq('liquidación del agente')}.`)

  // ---- CONCLUSIONES (lo registrado) ----
  if (ci) add('ok_ci', 'ok', 'Registro', 'Compra y CI',
    `${rCI('CI ' + (ci.invoice_number || ''))} · ${lineas.length} línea${lineas.length === 1 ? '' : 's'} · ${rCI(kg(ci.cantidad_total_neto))} · total ${rCI(usd(ci.valor_total_final_ci))}.`)
  if (bl0) add('ok_bl', 'ok', 'Registro', 'Embarque (B/L)',
    `${rBL('B/L ' + (bl0.nro_bill_lading || ''))}${bl0.naviera ? ' (' + esc(bl0.naviera) + ')' : ''} · ${bl0.bultos ? rBL(bl0.bultos + ' bultos') + ' · ' : ''}${rBL(kg(bl0.peso_bruto))} brutos · embarque ${rBL(fch(bl0.fecha))} · llegada ${rBL(fch(bl0.fecha_llegada))}.`)
  if (dam) add('ok_dam', 'ok', 'Registro', 'DAM',
    `${rDAM('DAM ' + (dam.numero_dam || ''))}${dam.canal_aduanero ? ' · canal ' + esc(dam.canal_aduanero) : ''} · numerada ${rDAM(fch(dam.fecha_dam))} · CIF ${rDAM(usd(dam.valor_cif))} · tributos ${rDAM(usd(num(dam.ad_valorem_usd) + num(dam.imp_usd) + num(dam.igv_usd)))}${dam.fecha_pago ? ' pagados el ' + rPagos(fch(dam.fecha_pago)) : ''}${num(dam.percepcion) ? ' · percepción ' + rDAM(pen(dam.percepcion)) : ''}.`)
  const porTipo = t => apps.filter(a => a.doc_tipo === t).reduce((s, a) => s + num(a.monto_doc), 0)
  if (porTipo('oc_anticipo') || porTipo('ci_saldo')) add('ok_pagos', 'ok', 'Registro', 'Pagos al proveedor',
    `Anticipo ${rPagos(usd(porTipo('oc_anticipo')))} + saldo ${rPagos(usd(porTipo('ci_saldo')))} = ${rPagos(usd(porTipo('oc_anticipo') + porTipo('ci_saldo')))}. ${pagos.filter(p => p.es_historico).length ? 'Pagos históricos (sin movimiento en Bancos).' : ''}`)
  if (liq) add('ok_liq', 'ok', 'Registro', 'Liquidación del agente',
    `${rLiq('Liquidación ' + (liq.numero || ''))} · ${abonosAg.length} abono${abonosAg.length === 1 ? '' : 's'} registrados · estado ${esc(liq.estado || '—')}.`)
  if (guias.length) add('ok_guia', 'ok', 'Registro', 'Guía de ingreso', `${rGuia('Guía ' + (guias[0].numero_guia || ''))} del ${rGuia(fch(guias[0].fecha_guia))}.`)
  if (lotesC.length) add('ok_lotes', 'ok', 'Registro', 'Lotes y costo',
    `${ref(lotesC.length + ' lotes', 'window.abrirCostosLote()', 'Costo por lote')} · ${lotesC.length - sinCosto.length} con costo real aplicado.`)
  return R
}

function _todas(d) {
  const estado = {}; for (const f of _filas) if (f.codigo) estado[f.codigo] = f
  const reglas = _reglas(d).map(r => ({ ...r, resuelta: !!estado[r.codigo]?.resuelta, key: 'r:' + r.codigo }))
  const notas = _filas.filter(f => !f.codigo && f.origen === 'manual').map(f => ({ key: 'n:' + f.id, id: f.id, sev: f.severidad, cat: f.categoria || 'Nota', tit: esc(f.titulo), det: esc(f.detalle || ''), resuelta: f.resuelta, nota: true }))
  return [...reglas, ...notas]
}

/** Conteo de avisos vivos por gravedad (para el contador junto al selector de carpeta). */
export function resumenObservaciones(d) {
  const v = _todas(d || window.hcUltimo?.d).filter(f => !f.resuelta && f.sev !== 'ok')
  return { critica: v.filter(f => f.sev === 'critica').length, alerta: v.filter(f => f.sev === 'alerta').length, info: v.filter(f => f.sev === 'info').length }
}

/** HTML del bloque. d = datos de la hoja (window.hcUltimo.d). */
export function observacionesHtml(d) {
  const todas = _todas(d || window.hcUltimo?.d)
  const vivas = todas.filter(f => !f.resuelta)
  const cuenta = s => vivas.filter(f => f.sev === s && s !== 'ok').length
  const chips = ORDEN.filter(s => s !== 'ok').map(s => cuenta(s) ? `<span class="ob-chip" style="--c:${SEV[s][2]}">${SEV[s][0]} ${cuenta(s)} ${SEV[s][1]}</span>` : '').join('')
  const fila = f => `<div class="ob-fila ${f.resuelta ? 'ob-resuelta' : ''}" style="--c:${(SEV[f.sev] || SEV.info)[2]}">
      <div class="ob-ico">${(SEV[f.sev] || SEV.info)[0]}</div>
      <div class="ob-cuerpo"><div class="ob-tit">${f.tit} ${f.cat ? `<small>${esc(f.cat)}</small>` : ''}</div><div class="ob-det">${f.det || ''}</div></div>
      <div class="ob-acc">${f.sev === 'ok' ? '' : `<button type="button" class="btn btn-secondary btn-small" title="${f.resuelta ? 'Reabrir' : 'Marcar como revisada'}" onclick="${f.nota ? `window.obResolverNota(${f.id}, ${!f.resuelta})` : `window.obResolverRegla('${f.key.slice(2)}', ${!f.resuelta})`}">${f.resuelta ? '↩' : '✓'}</button>`}</div></div>`
  // Una línea por tipo: reglas «xxx_<id>» (un aviso por ítem) se juntan en «Título (N)»
  const agrupar = arr => {
    const g = new Map(), out = []
    for (const f of arr) {
      const m = !f.nota && /^r:(.+)_\d+$/.exec(f.key || '')
      if (!m) { out.push(f); continue }
      const k = m[1] + '|' + f.sev + '|' + f.resuelta
      if (!g.has(k)) { const c = { ...f, n: 0, dets: [] }; g.set(k, c); out.push(c) }
      const c = g.get(k); c.n++; c.dets.push(f.det)
    }
    return out.map(f => f.n > 1 ? { ...f, tit: `${f.tit} (${f.n})`, det: f.dets.filter(Boolean).slice(0, 4).join('<br>') + (f.n > 4 ? `<br>… y ${f.n - 4} más` : ''), key: f.key } : f)
  }
  const todasAg = agrupar(todas)
  const prior = todasAg.filter(f => f.sev === 'critica' || f.sev === 'alerta'), infos = todasAg.filter(f => f.sev === 'info'), oks = todasAg.filter(f => f.sev === 'ok')
  const nCrit = prior.filter(f => f.sev === 'critica' && !f.resuelta).length
  const sec = (tit, arr, cerrado) => arr.length ? `<details class="ob-sec" ${cerrado ? '' : 'open'}><summary>${tit} <small>(${arr.length})</small></summary>${arr.map(fila).join('')}</details>` : ''
  const form = _notaAbierta ? `<div class="ob-nota-form">
      <input id="obNotaTit" class="form-control" placeholder="Título de la nota">
      <input id="obNotaDet" class="form-control" placeholder="Detalle (opcional)">
      <select id="obNotaSev" class="form-control"><option value="info">🔵 Nota</option><option value="alerta">🟠 Revisar</option><option value="critica">🔴 Crítica</option></select>
      <button type="button" class="btn btn-primary btn-small" onclick="window.obGuardarNota()">Guardar</button>
      <button type="button" class="btn btn-secondary btn-small" onclick="window.obAgregar()">Cancelar</button></div>` : ''
  return `<div class="cr-wrap ob-wrap"><div class="cr-head">Conclusiones y alertas <span>· ${vivas.filter(f => f.sev !== 'ok').length} por revisar · calculadas con lo registrado</span> ${chips}
      <button type="button" class="btn btn-secondary btn-small" style="margin-left:auto;" onclick="window.obAgregar()">+ Nota</button></div>${form}
    ${sec('Alertas e incongruencias', prior, nCrit === 0) || '<div class="dm-nota">Sin alertas: los datos registrados no muestran incongruencias.</div>'}${sec('Avisos informativos 🔵', infos, true)}${sec('Lo que se registró (conclusiones)', oks, true)}</div>`
}


/** Para IMPRIMIR (PDF/Excel): las observaciones de la hoja en TEXTO PLANO, agrupadas igual que en pantalla. */
export function observacionesDatos(d) {
  const plano = h => String(h ?? '').replace(/<br\s*\/?>/gi, ' · ').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
  const g = new Map(), out = []
  for (const f of _todas(d)) {
    const k = !f.nota && f.key && /^r:(.+)_\d+$/.exec(f.key)
    if (!k) { out.push({ sev: f.sev, cat: f.cat || '', tit: plano(f.tit), det: plano(f.det), resuelta: !!f.resuelta, nota: !!f.nota }); continue }
    const kk = k[1] + '|' + f.sev + '|' + f.resuelta
    if (!g.has(kk)) { const c = { sev: f.sev, cat: f.cat || '', tit: plano(f.tit), resuelta: !!f.resuelta, nota: false, n: 0, dets: [] }; g.set(kk, c); out.push(c) }
    const c = g.get(kk); c.n++; c.dets.push(plano(f.det))
  }
  return out.map(f => f.n > 1 ? { sev: f.sev, cat: f.cat, tit: `${f.tit} (${f.n})`, det: f.dets.filter(Boolean).slice(0, 4).join(' · ') + (f.n > 4 ? ` · … y ${f.n - 4} más` : ''), resuelta: f.resuelta, nota: false } : (f.dets ? { sev: f.sev, cat: f.cat, tit: f.tit, det: f.dets[0] || '', resuelta: f.resuelta, nota: false } : f))
}

const _repintar = async () => { await cargarObservaciones(_carpetaId); window.renderHojaCosteo?.() }
window.obResolverRegla = async (codigo, resuelta) => {
  const ex = _filas.find(f => f.codigo === codigo)
  const r = ex ? await supabase.from('carpeta_observaciones').update({ resuelta }).eq('id', ex.id)
    : await supabase.from('carpeta_observaciones').insert({ carpeta_id: _carpetaId, codigo, titulo: codigo, origen: 'regla', resuelta, severidad: 'info' })
  if (r.error) return showToast('No se pudo guardar (¿ejecutaste el SQL 120?): ' + r.error.message, 'danger')
  _repintar()
}
window.obResolverNota = async (id, resuelta) => {
  const { error } = await supabase.from('carpeta_observaciones').update({ resuelta }).eq('id', id)
  if (error) return showToast('No se pudo actualizar la nota', 'danger')
  _repintar()
}
window.obAgregar = () => { _notaAbierta = !_notaAbierta; window.renderHojaCosteo?.() }
window.obGuardarNota = async () => {
  const titulo = document.getElementById('obNotaTit')?.value.trim(); if (!titulo) return showToast('Escribe un título', 'warning')
  const { error } = await supabase.from('carpeta_observaciones').insert({ carpeta_id: _carpetaId, titulo, detalle: document.getElementById('obNotaDet')?.value || '', severidad: document.getElementById('obNotaSev')?.value || 'info', origen: 'manual', orden: 500 })
  if (error) return showToast('No se pudo guardar: ' + error.message, 'danger')
  _notaAbierta = false; _repintar()
}
