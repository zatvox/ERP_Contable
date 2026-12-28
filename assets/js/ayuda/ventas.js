import { E } from '../shared/ayuda.js?v=34'
const T = t => `.module-nav .tab-btn[data-tab="${t}"]`
export default [
  E('ven.packing', T('packing'), 'Packing (PK)', 'La lista de empaque: qué lotes y cuántos kilos/conos se van a un cliente antes de facturar.', ['El PK reserva la mercadería. De un PK se emite la **factura** y luego la **guía de despacho**. Puedes importar PK en lote con la plantilla de ejemplo.'], { q: true }),
  E('ven.cpe', T('ventas'), 'Ventas (CPE)', 'Comprobantes de pago electrónicos: facturas, boletas y notas.', ['Al guardar, el sistema genera el asiento contable y la cuenta por cobrar. Una venta **anulada** deja de generar deuda.', 'Elige **Mercadería** o **Anticipo de cliente** según lo que estés facturando.'], { q: true }),
  E('ven.guias', T('guias-despacho'), 'Guías de despacho', 'Documentos de traslado de la mercadería vendida.', ['Si una factura no tiene guía, la **campanita** te lo recuerda. Una guía parcial indica que falta despachar el resto.'], { q: true }),
  E('ven.cot', '.tab-btn[data-tab="cotizaciones"]', 'Cotizaciones', 'Ofertas a clientes con precio y validez. Al aceptarse se convierten en venta o PK.', ['Si cotizas por debajo del precio de lista, el sistema genera un aviso para gerencia.'], { q: true }),
  E('ven.cli', T('clientes'), 'Clientes', 'Tu cartera: datos tributarios, condiciones de pago y contactos.', ['Al escribir un RUC o DNI el sistema consulta los datos automáticamente.'], { q: true }),
  E('ven.reportes', T('reportes'), 'Reportes de ventas', 'Evolución, por cliente, por producto, margen, vendedor, rentabilidad por lote y estado de despacho.', ['**Rentabilidad por lote** sigue cada lote desde su costo hasta su venta para ver cuánto ganaste realmente.'], { q: true }),
  E('ven.f.periodo', '#ventaPeriodo, #evPeriodo', 'Período contable', 'Mes contable al que pertenece el comprobante. Define en qué libro de ventas e IGV se declara.', null, { q: true }),
  E('ven.f.moneda', '#ventaMoneda, #evMoneda, #cotMoneda', 'Moneda', 'Moneda del comprobante. Si es dólares se usa el tipo de cambio de la fecha.', null, { q: true }),
  E('ven.b.tc', '#btnAutoTC', 'Consultar tipo de cambio', 'Trae el tipo de cambio oficial de la fecha del comprobante.', null),
  E('ven.b.nuevaguia', 'button', 'Nueva guía de despacho', 'Crea la guía de una venta ya facturada.', null, { txt: '+ Nueva Guía de Despacho' }),
  // ── Modales internos (Nueva venta) ──
  E('ven.m.tipoventa', '#modal-nueva-venta #ventaTipoComp', 'Tipo de comprobante', 'Factura, boleta o nota de venta: define la serie y si lleva IGV.', ['• **Factura/Boleta** se declaran en el libro de ventas y generan IGV.', '• **Nota de venta (NV)** es un documento interno, sin IGV.'], { q: true }),
  E('ven.m.cliente', '#modal-nueva-venta #ventaContactId', 'Cliente', 'Busca por nombre o RUC/DNI; si no existe lo puedes crear desde el mismo buscador.', ['El cliente define a quién se le cobra y la dirección de entrega por defecto.'], { q: true }),
  E('ven.m.vence', '#modal-nueva-venta #ventaFechaVencimiento', 'Fecha de vencimiento', 'Fecha límite de pago: se usa para marcar la deuda como vencida en Cobranzas.', null, { q: true }),
  E('ven.m.tc', '#modal-nueva-venta #ventaTipoCambio', 'Tipo de cambio', 'Solo aplica si la venta es en dólares. Usa el T.C. venta SUNAT de la fecha de emisión.', ['Con **🔎 Consultar** se trae el oficial. Cambiarlo recalcula los importes en soles.'], { q: true }),
  E('ven.m.vendedor', '#modal-nueva-venta #ventaVendedor', 'Vendedor', 'Quién hizo la venta: alimenta el reporte de ventas por vendedor y comisiones.', null, { q: true }),
]
