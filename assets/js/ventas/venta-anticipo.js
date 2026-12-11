import { fechaDMY } from '../helpers.js?v=25'
// ============================================================================
// ventas/venta-anticipo.js — parte de ventas.js (reorganizado 2026-09-25, sin cambios de lógica)
// Mapa completo de funciones: Claude outputs/glosario_funciones_erp.md
// ============================================================================
import { S } from './state.js?v=25'
import { getCurrentUser } from '../auth-supabase.js?v=25'
import { addVenta, getVentas, addDetalleVenta, addCuentaCobrar, updateCuentaCobrar, generarNumeroVenta, getTodosVentasAnticiposAplicados, addVentaAnticipoAplicado } from '../supabase-data.js?v=25'
import { showToast } from '../helpers.js?v=25'
import { estaAnulado } from '../anulacion.js?v=25'
import { _esc } from './init.js?v=25'
import { renderVentas } from './ventas-lista.js?v=25'

// ============================================================================
// VENTA — TIPO DE VENTA (Mercadería / Anticipo de Cliente) — espejo exacto de
// cambiarTipoCompra/guardarCompraAnticipo en compras.js. Ver ambos casos en
// 55_anticipos_proveedor_cliente.sql y el TODO CONTABILIDAD ahí documentado.
// ============================================================================

/** Alterna qué sección del modal unificado de Nueva Venta se ve, según el
 * Tipo elegido. Nunca se mezclan productos reales y glosa de anticipo en un
 * mismo comprobante (mismo criterio confirmado con Luis 2026-09-07 para
 * Compras). */
window.cambiarTipoVenta = function (tipo) {
  S._tipoVentaActual = tipo

  const cuerpos = { mercaderia: 'tvBodyMercaderia', anticipo: 'tvBodyAnticipo' }
  Object.entries(cuerpos).forEach(([t, id]) => {
    const el = document.getElementById(id)
    if (el) el.style.display = (t === tipo) ? '' : 'none'
  })

  const botones = { mercaderia: 'tvBtnMercaderia', anticipo: 'tvBtnAnticipo' }
  Object.entries(botones).forEach(([t, id]) => {
    document.getElementById(id)?.classList.toggle('on', t === tipo)
  })

  // El cronograma de cuotas solo aplica a Mercadería (un anticipo se cobra
  // completo, no se financia en cuotas — igual que Servicio en Compras). Los
  // anticipos disponibles del cliente no tienen sentido si esta MISMA venta
  // es un anticipo (no se puede aplicar un anticipo a otro anticipo).
  const cronoWrap = document.getElementById('tvCronogramaWrap')
  if (cronoWrap) cronoWrap.style.display = (tipo === 'mercaderia') ? '' : 'none'

  const titulo = { mercaderia: 'Nueva Venta — Comprobante Electrónico', anticipo: 'Nueva Venta — Anticipo de Cliente' }
  const tituloEl = document.getElementById('nvTituloModal')
  if (tituloEl) tituloEl.textContent = titulo[tipo] || 'Nueva Venta'

  _cargarAnticiposDisponiblesCliente()

  // La vista previa de apuntes contables lee un juego de importes distinto
  // según el tipo: sin este aviso se queda mostrando el del tipo anterior.
  _atvManual = null
  window.dispatchEvent(new CustomEvent('zv-tipo-venta-cambiado', { detail: { tipo } }))
}

/** Despacha el guardado al flujo correcto según el Tipo de Venta elegido. */
window.guardarVentaUnificada = function () {
  if (S._tipoVentaActual === 'anticipo') return window.guardarVentaAnticipo()
  return window.guardarNuevaVenta()
}

// ── Importes del anticipo, con IGV y Total editables ────────────────────────
// Mismo patrón que Compra de Servicio (_csManual): el sistema calcula, pero si
// el usuario escribe en IGV o en Total manda lo que escribió y el otro campo
// se deduce. Hace falta porque el comprobante que emite el facturador puede
// diferir en céntimos por redondeo, y el registro tiene que cuadrar con el
// papel, no con la aritmética.
let _atvManual = null   // null | 'igv' | 'total'
const _r2 = x => Math.round(((parseFloat(x) || 0) + Number.EPSILON) * 100) / 100

export function montosAnticipoVenta() {
  const subtotal = _r2(document.getElementById('atvSubtotal')?.value)
  const igvPct   = parseFloat(document.getElementById('atvIGV')?.value || 0)
  const igvAuto  = _r2(subtotal * igvPct / 100)
  let igv = igvAuto, total
  if (_atvManual === 'igv') {
    igv = _r2(document.getElementById('atvIGVMonto')?.value); total = _r2(subtotal + igv)
  } else if (_atvManual === 'total') {
    total = _r2(document.getElementById('atvTotal')?.value);  igv = _r2(total - subtotal)
  } else {
    total = _r2(subtotal + igv)
  }
  return { subtotal, igvPct, igv, total, igvAuto, ajustado: !!_atvManual }
}

/** fuente = campo que el usuario está escribiendo; no se reescribe para no mover el cursor. */
window.calcularVentaAnticipo = function (fuente) {
  const M = montosAnticipoVenta()
  const igvEl = document.getElementById('atvIGVMonto'), totalEl = document.getElementById('atvTotal')
  if (igvEl   && fuente !== 'igv')   igvEl.value   = M.igv.toFixed(2)
  if (totalEl && fuente !== 'total') totalEl.value = M.total.toFixed(2)

  const res = document.getElementById('atvResumen')
  if (res) {
    res.textContent = M.subtotal
      ? `Base ${M.subtotal.toFixed(2)} · IGV ${M.igv.toFixed(2)}${
          M.ajustado ? ` (ajustado; calculado ${M.igvAuto.toFixed(2)})` : ''} · Total ${M.total.toFixed(2)}`
      : 'Ingresa el subtotal para ver el desglose.'
    res.style.color = M.ajustado ? 'var(--color-warning, #e8a33d)' : 'var(--text-secondary)'
  }
  const bt = document.getElementById('atvBtnRecalc')
  if (bt) bt.style.display = M.ajustado ? '' : 'none'
  if (M.igv < 0 && res) {
    res.textContent += ' — el total no puede ser menor que el subtotal'
    res.style.color = 'var(--color-danger, #c0392b)'
  }

  // Avisa a la vista previa de apuntes contables, que no ve estos campos por
  // teclado porque los pinta este mismo código.
  window.dispatchEvent(new CustomEvent('zv-anticipo-venta-montos'))
}

/** El usuario cambió el subtotal o el % de IGV: se vuelve al cálculo automático. */
window._atvCambio = function () { _atvManual = null; window.calcularVentaAnticipo() }
/** El usuario escribió a mano en IGV o en Total: ese campo manda. */
window._atvEditar = function (campo) { _atvManual = campo; window.calcularVentaAnticipo(campo) }
/** Al abrir el modal se arranca siempre en automático. */
export function reiniciarMontosAnticipoVenta() { _atvManual = null }

// ============================================================================
// VENTA — ANTICIPO DE CLIENTE (Art. 5° Reglamento de Comprobantes de Pago: el
// cobro anticipado, total o parcial, obliga a emitir el comprobante ANTES de
// que exista mercadería que despachar). Se registra como una venta más (para
// el Registro de Ventas/IGV/CxC de SUNAT), pero con tipo_venta='anticipo'
// para que NUNCA aparezca en el selector de Nueva Guía de Despacho (ver
// _cargarVentasPendientesDespacho) ni mueva stock. Más adelante se aplica
// contra la factura real desde "Anticipos disponibles" (ver
// _cargarAnticiposDisponiblesCliente / _aplicarAnticiposVentaSeleccionados).
// Decisión confirmada con Luis 2026-09-07, espejo de guardarCompraAnticipo.
// ============================================================================

window.guardarVentaAnticipo = async function () {
  const btn = document.getElementById('btnGuardarNuevaVenta')
  if (btn?.disabled) return
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...' }
  try {
    const user = await getCurrentUser()
    if (!user) { showToast('Usuario no autenticado', 'danger'); return }

    const contactId    = parseInt(document.getElementById('ventaContactId')?.value || 0)
    const tipoComp     = document.getElementById('ventaTipoComp')?.value || '01'
    const serie        = document.getElementById('ventaSerie')?.value?.trim() || (tipoComp === '01' ? 'F001' : 'B001')
    const fechaEmision = document.getElementById('ventaFechaEmision')?.value
    const moneda       = document.getElementById('ventaMoneda')?.value || 'PEN'
    const tipoCambio   = moneda === 'USD'
      ? (parseFloat(document.getElementById('ventaTipoCambio')?.value || 0) || 1)
      : 1
    const _perEl       = document.getElementById('ventaPeriodo')
    const periodo      = (_perEl?.readOnly && fechaEmision) ? fechaEmision.slice(0, 7) : _perEl?.value   // candado cerrado → mes de la emisión
    const vendedorId   = parseInt(document.getElementById('ventaVendedor')?.value || 0) || null
    const descripcion  = document.getElementById('atvDescripcion')?.value?.trim() || 'ANTICIPO'
    const refPedido    = document.getElementById('atvReferenciaPedido')?.value?.trim() || ''
    const igvPct       = parseFloat(document.getElementById('atvIGV')?.value || 0)
    const subtotal     = parseFloat(document.getElementById('atvSubtotal')?.value || 0)

    if (!contactId)    { showToast('Selecciona un cliente', 'warning'); return }
    if (!fechaEmision) { showToast('Ingresa la fecha de emisión', 'warning'); return }
    if (!descripcion)  { showToast('Ingresa la descripción del anticipo', 'warning'); return }
    if (!subtotal || subtotal <= 0) { showToast('Ingresa un subtotal válido', 'warning'); return }

    // Se toman los montos tal como quedaron en pantalla: si el usuario ajustó
    // el IGV o el Total para cuadrar el redondeo, se guarda SU número, no el
    // recalculado. Volver a calcular aquí borraría el ajuste en silencio.
    const _M = montosAnticipoVenta()
    const igvMonto = _M.igv
    const total    = _M.total
    if (total <= 0)   { showToast('El total del anticipo debe ser mayor que 0', 'warning'); return }
    if (igvMonto < 0) { showToast('El IGV no puede ser negativo: revisa el total', 'warning'); return }

    const correlativoInput = document.getElementById('ventaCorrelativo')?.value?.trim()
    const correlativo = correlativoInput
      ? parseInt(correlativoInput, 10)
      : await generarNumeroVenta(tipoComp, serie)
    if (!correlativo || isNaN(correlativo) || correlativo <= 0) {
      showToast('El N° de comprobante debe ser un número válido', 'warning')
      return
    }

    const numeroTentativo = `${serie}-${String(correlativo).padStart(8, '0')}`
    const yaExiste = (await getVentas() || []).some(v => v.numero === numeroTentativo)
    if (yaExiste) {
      showToast(`Ya existe el comprobante ${numeroTentativo}. Usa otro número.`, 'danger')
      return
    }

    const descripcionFinal = refPedido ? `${descripcion} [Pedido: ${refPedido}]` : descripcion

    const venta = await addVenta({
      numero:            numeroTentativo,
      tipo_comprobante:  tipoComp,
      serie,
      correlativo,
      contact_id:        contactId,
      fecha_emision:     fechaEmision,
      fecha_vencimiento: fechaEmision,
      periodo_contable:  periodo || fechaEmision.slice(0, 7),
      moneda,
      tipo_cambio:       tipoCambio,
      tipo_venta:        'anticipo',
      base_imponible:    igvPct > 0 ? parseFloat(subtotal.toFixed(2)) : 0,
      igv:               parseFloat(igvMonto.toFixed(2)),
      total:             parseFloat(total.toFixed(2)),
      estado:            'emitida',
      estado_pago:       'pendiente',
      // estado_despacho NO se fija aquí: queda en su default 'pendiente' (la
      // columna tiene un CHECK que solo acepta pendiente/parcial/despachado).
      // Un anticipo nunca se despacha — se excluye del selector de Nueva
      // Guía de Despacho por tipo_venta='anticipo', igual que tipo_compra=
      // 'anticipo' se excluye del selector de Nueva Guía de Ingreso.
      cpe_estado:        'no_enviado',
      vendedor_id:       vendedorId,
      descripcion:       descripcionFinal,
      observaciones:     null,
      termino_pago_id:   null,
      cronograma_personalizado: false,
      created_by:        user.db_id
    })

    if (!venta?.id) throw new Error('No se pudo crear el anticipo')

    // TODO CONTABILIDAD (detrás de ASIENTOS_AUTO_VENTAS_ACTIVO o el flag que
    // se defina cuando se active el módulo): Debe 12 Cuentas por Cobrar
    // Comerciales (o Bancos si se cobró de inmediato) / Haber "1222 Anticipos
    // de Clientes" (cuenta a crear — hoy NO existe equivalente de 281111 en
    // el plan de cuentas del lado Ventas) + 40111 IGV por pagar. Ver detalle
    // completo en 55_anticipos_proveedor_cliente.sql.
    await addDetalleVenta({
      venta_id:          venta.id,
      item_id:           null,
      descripcion:       descripcionFinal,
      unidad_medida:     'UND',
      cantidad:          1,
      cantidad_unidades: 0,
      precio_unitario:   subtotal,
      subtotal,
      tipo_base:         igvPct > 0 ? 'gravada' : 'exonerada',
      igv_porcentaje:    igvPct,
      igv_monto:         igvMonto,
      total_linea:       total
    })

    if (tipoComp === '01' || tipoComp === '03') {
      try {
        const cxc = await addCuentaCobrar({
          contact_id:         contactId,
          venta_id:           venta.id,
          tipo_comprobante:   tipoComp,
          serie,
          numero_comprobante: correlativo,
          fecha_emision:      fechaEmision,
          fecha_vencimiento:  fechaEmision,
          moneda,
          tipo_cambio:        tipoCambio,
          monto_total:        parseFloat(total.toFixed(2)),
          monto_cobrado:      0,
          estado:             'pendiente',
          termino_pago_id:    null,
          cronograma_personalizado: false
        })
        if (!cxc?.id) console.warn('Anticipo creado pero no se pudo generar su CxC')
      } catch (eCxC) {
        console.warn('Anticipo creado pero CxC falló:', eCxC.message)
      }
    }

    showToast('Anticipo de cliente registrado. Podrás aplicarlo al registrar la factura real de mercadería.', 'success')
    window.closeModal('modal-nueva-venta')
    await renderVentas(true)
  } catch (e) {
    console.error('guardarVentaAnticipo:', e)
    showToast('Error: ' + e.message, 'danger')
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '💾 Guardar Venta' }
  }
}

// ============================================================================
// APLICAR ANTICIPO DE CLIENTE — al elegir cliente en el modal de Nueva Venta
// (tipo Mercadería), se buscan sus facturas tipo_venta='anticipo' con saldo
// sin aplicar y se ofrecen para descontar del total de ESTA factura. La
// aplicación es un DESCUENTO APARTE en la CxC recién creada
// (monto_anticipo_aplicado, mismo patrón que monto_notas_credito) — nunca una
// línea dentro de detalle_ventas, para no ensuciar la tabla de productos real
// que usan Guía de Despacho/kardex/reportes. Espejo exacto del bloque
// "APLICAR ANTICIPO A PROVEEDOR" de compras.js.
// ============================================================================

/** Recalcula saldo disponible = ventas.total del anticipo - lo ya aplicado en ventas_anticipos_aplicados. */
async function _obtenerAnticiposVentaDisponibles(contactId) {
  if (!contactId) return []
  const [ventas, aplicaciones] = await Promise.all([getVentas(), getTodosVentasAnticiposAplicados()])
  const aplicadoPorAnticipo = new Map()
  for (const a of (aplicaciones || [])) {
    aplicadoPorAnticipo.set(a.venta_anticipo_id, (aplicadoPorAnticipo.get(a.venta_anticipo_id) || 0) + (parseFloat(a.monto_aplicado) || 0))
  }
  return (ventas || [])
    .filter(v => v.contact_id === contactId && v.tipo_venta === 'anticipo' && !estaAnulado(v))
    .map(v => {
      const aplicado = aplicadoPorAnticipo.get(v.id) || 0
      const saldo = parseFloat((parseFloat(v.total || 0) - aplicado).toFixed(2))
      // base_imponible e igv viajan para que la vista previa del asiento pueda
      // separar el IGV del anticipo con SU tasa original, que puede no ser la
      // de la factura que lo cancela.
      return { id: v.id, referencia: v.serie ? `${v.serie}-${String(v.correlativo || v.numero || '').padStart(8, '0')}` : (v.numero || ''),
               fecha: v.fecha_emision, moneda: v.moneda || 'PEN', saldo,
               base_imponible: parseFloat(v.base_imponible) || 0, igv: parseFloat(v.igv) || 0 }
    })
    .filter(a => a.saldo > 0.01)
    .sort((a, b) => new Date(a.fecha || 0) - new Date(b.fecha || 0))
}

/** Total actual del formulario, según el Tipo de Venta elegido — sirve para prellenar el monto a aplicar. */
function _totalActualFormularioVenta() {
  if (S._tipoVentaActual === 'anticipo') return 0 // no aplica: un anticipo no recibe otro anticipo
  return S._ventaLineas.reduce((s, l) => s + (parseFloat(l.total_linea) || 0), 0)
}

export async function _cargarAnticiposDisponiblesCliente() {
  const wrap = document.getElementById('tvAnticiposDisponibles')
  const lista = document.getElementById('tvAnticiposLista')
  if (!wrap || !lista) return

  const contactId = parseInt(document.getElementById('ventaContactId')?.value || 0)
  if (!contactId || S._tipoVentaActual === 'anticipo') {
    wrap.style.display = 'none'
    lista.innerHTML = ''
    S._anticiposVentaDisponiblesCache = []
    return
  }

  try {
    S._anticiposVentaDisponiblesCache = await _obtenerAnticiposVentaDisponibles(contactId)
  } catch (e) {
    console.error('Error cargando anticipos disponibles del cliente:', e)
    S._anticiposVentaDisponiblesCache = []
  }

  if (S._anticiposVentaDisponiblesCache.length === 0) {
    wrap.style.display = 'none'
    lista.innerHTML = ''
    return
  }

  wrap.style.display = ''
  // Tabla estándar del ERP (wrapper con borde + thead bg-secondary). El
  // checkbox lleva width:auto: el estilo global de inputs (width:100%) lo
  // estiraba hasta ocupar media fila y aplastaba el texto (2026-10-02).
  const monedaVenta = document.getElementById('ventaMoneda')?.value || 'PEN'
  const fmt = n => (+n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  lista.innerHTML = `
    <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; margin:0;">
        <thead><tr style="background:var(--bg-secondary);">
          <th style="width:44px; padding:8px 10px;"></th>
          <th style="text-align:left; padding:8px 10px; font-size:0.78rem;">Anticipo</th>
          <th style="text-align:left; padding:8px 10px; font-size:0.78rem;">Fecha</th>
          <th style="text-align:right; padding:8px 10px; font-size:0.78rem;">Saldo disponible</th>
          <th style="text-align:right; padding:8px 10px; font-size:0.78rem; width:170px;">Monto a aplicar</th>
        </tr></thead>
        <tbody>
          ${S._anticiposVentaDisponiblesCache.map(a => `
          <tr style="border-top:1px solid var(--border-color); cursor:pointer;" onclick="if (event.target.tagName !== 'INPUT') { const c = document.getElementById('tvAntSel-${a.id}'); c.checked = !c.checked; window._toggleAnticipoVentaAplicar(${a.id}) }">
            <td style="padding:8px 10px; text-align:center;">
              <input type="checkbox" id="tvAntSel-${a.id}" onchange="window._toggleAnticipoVentaAplicar(${a.id})"
                     style="width:18px; height:18px; margin:0; cursor:pointer; accent-color:var(--color-info);">
            </td>
            <td style="padding:8px 10px;"><strong>${_esc(a.referencia || '—')}</strong>
              <div style="font-size:0.75rem; color:var(--text-secondary);">Factura de anticipo</div></td>
            <td style="padding:8px 10px; white-space:nowrap;">${_esc(fechaDMY(a.fecha, ''))}</td>
            <td style="padding:8px 10px; text-align:right; white-space:nowrap; font-weight:600;">${_esc(a.moneda)} ${fmt(a.saldo)}
              ${a.moneda !== monedaVenta ? `<div style="font-size:0.72rem; color:var(--color-warning); font-weight:400;">Moneda distinta a la venta (${_esc(monedaVenta)})</div>` : ''}</td>
            <td style="padding:8px 10px;">
              <input type="number" id="tvAntMonto-${a.id}" step="0.01" min="0" max="${a.saldo}" value="${a.saldo.toFixed(2)}" disabled
                     style="width:100%; text-align:right;">
            </td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`
}

window._toggleAnticipoVentaAplicar = function (anticipoId) {
  const chk = document.getElementById(`tvAntSel-${anticipoId}`)
  const input = document.getElementById(`tvAntMonto-${anticipoId}`)
  if (!input) return
  input.disabled = !chk?.checked
  if (chk?.checked) {
    const a = S._anticiposVentaDisponiblesCache.find(x => x.id === anticipoId)
    const totalActual = _totalActualFormularioVenta()
    if (a) input.value = Math.min(a.saldo, totalActual > 0 ? totalActual : a.saldo).toFixed(2)
  }
  // La vista previa de apuntes tiene que mostrar la cancelación del anticipo
  // ANTES de guardar: es justo el asiento que nadie revisa después.
  window.dispatchEvent(new CustomEvent('zv-anticipos-venta-aplicados'))
}

/* Puente global: apuntes-previo.js no importa este módulo (se carga por
   página), así que la vista previa lo consulta por window. */
/**
 * Los anticipos marcados ahora mismo en el modal, con la forma que espera el
 * motor de asientos. Se lee del DOM y no de la base porque esta venta todavía
 * no existe: es la vista previa.
 */
export function anticiposMarcadosEnModal() {
  if (S._tipoVentaActual === 'anticipo') return []
  return (S._anticiposVentaDisponiblesCache || []).flatMap(a => {
    if (!document.getElementById(`tvAntSel-${a.id}`)?.checked) return []
    const monto = parseFloat(document.getElementById(`tvAntMonto-${a.id}`)?.value || 0) || 0
    if (monto <= 0) return []
    const base = parseFloat(a.base_imponible) || 0
    const igv  = parseFloat(a.igv) || 0
    return [{
      venta_anticipo_id: a.id,
      monto_aplicado: monto,
      moneda: a.moneda,
      numero_anticipo: a.referencia || `anticipo #${a.id}`,
      igv_pct_origen: base > 0 ? Math.round(igv / base * 10000) / 100 : 0
    }]
  })
}
window.__anticiposMarcadosVenta = anticiposMarcadosEnModal

/** Aplica los anticipos marcados en el modal contra la CxC recién creada de
 * `ventaDestino`. Se llama después de crear la CxC en guardarNuevaVenta (solo
 * tipo Mercadería; Anticipo nunca llama esto). */
export async function _aplicarAnticiposVentaSeleccionados(ventaDestino, cxcDestino, userId) {
  if (!ventaDestino?.id || !S._anticiposVentaDisponiblesCache.length) return

  let totalAplicado = 0
  for (const a of S._anticiposVentaDisponiblesCache) {
    const chk = document.getElementById(`tvAntSel-${a.id}`)
    if (!chk?.checked) continue
    const monto = parseFloat(document.getElementById(`tvAntMonto-${a.id}`)?.value || 0)
    if (!monto || monto <= 0) continue
    if (monto > a.saldo + 0.01) {
      showToast(`El monto a aplicar del anticipo ${a.referencia} supera su saldo disponible — se omitió`, 'warning')
      continue
    }

    const guardado = await addVentaAnticipoAplicado({
      venta_anticipo_id: a.id,
      venta_destino_id:  ventaDestino.id,
      monto_aplicado:    monto,
      moneda:            ventaDestino.moneda || 'PEN',
      tipo_cambio:       parseFloat(ventaDestino.tipo_cambio) || 1,
      created_by:        userId
    })
    if (!guardado?.id) {
      showToast(`No se pudo aplicar el anticipo ${a.referencia} — revísalo manualmente en Cuentas por Cobrar`, 'warning')
      continue
    }
    totalAplicado += monto
  }

  if (totalAplicado <= 0) return
  if (!cxcDestino?.id) {
    showToast('Anticipo(s) aplicado(s), pero esta venta no generó Cuenta por Cobrar (no es factura/boleta) — revísalo manualmente', 'warning')
    return
  }

  // TODO CONTABILIDAD (cuando se active el módulo): este es el momento de
  // generar el asiento de reclasificación Debe "1222 Anticipos de Clientes" /
  // Haber 70 Ventas, por `totalAplicado` — NO un asiento de "cobro" nuevo, es
  // solo mover el saldo de una cuenta transitoria a la definitiva. Ver
  // 55_anticipos_proveedor_cliente.sql.
  const nuevoAplicado = parseFloat((parseFloat(cxcDestino.monto_anticipo_aplicado || 0) + totalAplicado).toFixed(2))
  const saldoRestante = parseFloat(cxcDestino.monto_total || 0) - parseFloat(cxcDestino.monto_cobrado || 0) - parseFloat(cxcDestino.monto_notas_credito || 0) - nuevoAplicado
  const nuevoEstado = saldoRestante <= 0.01 ? 'pagado' : (nuevoAplicado > 0 ? 'parcial' : 'pendiente')
  await updateCuentaCobrar(cxcDestino.id, { monto_anticipo_aplicado: nuevoAplicado, estado: nuevoEstado })
  showToast(`Anticipo aplicado: -${(ventaDestino.moneda || 'PEN')} ${totalAplicado.toFixed(2)}`, 'success')
}
