import { E } from '../shared/ayuda.js?v=34'
const T = t => `.module-nav .tab-btn[data-tab="${t}"]`
export default [
  E('cob.cxc', T('cxc'), 'Cuentas por Cobrar', 'Lo que tus clientes te deben: una fila por comprobante, con saldo, vencimiento y estado.',
    ['• **Saldo** = total del comprobante − cobros − retenciones − notas de crédito.', '• Las filas en rojo suave están **vencidas**.', '• Un comprobante anulado no genera deuda (sale tachado).', '## Cómo cobrar', 'Usa **+ Registrar Cobro** para un comprobante o **Cobro masivo** si un solo depósito paga varios comprobantes.'], { q: true }),
  E('cob.cobros', T('cobros'), 'Cobros registrados', 'Historial de cada cobro: fecha, medio, cuenta de destino y comprobantes que pagó.', ['Aquí puedes revisar o adjuntar el voucher de un cobro. Un cobro masivo aparece marcado con su lote.'], { q: true }),
  E('cob.letras', T('letras'), 'Letras', 'Letras de cambio por cobrar o por pagar: se generan desde un comprobante con término de pago en cuotas.', ['Puedes **unificar** varias letras o **refinanciar** una. Al pagarla, se registra como cobro (o pago) como cualquier otro.'], { q: true }),
  E('cob.recibos', T('recibos'), 'Recibos de cobranza', 'Los recibos físicos de cobranza numerados, para cuadrar con el cobrador.', ['Escribe el N° del recibo y presiona **Enter** para ligarlo al cobro.'], { q: true }),
  E('cob.ret', T('retenciones'), 'Retenciones de IGV', 'IGV que tus clientes te retuvieron al pagar. Se descuenta de tu IGV del periodo.', ['• **Registrar comprobante de retención (CRE)**: carga el comprobante que te entregó el cliente.', '• **Aplicar deducción a IGV del periodo**: toma las retenciones del periodo y las descuenta en el cálculo de IGV.', 'Sin el comprobante, la retención queda pendiente de sustento.'], { q: true }),
  E('cob.cxp', T('cxp'), 'Cuentas por Pagar', 'Lo que tú debes a proveedores: una fila por compra con saldo y vencimiento.', ['Si el proveedor está sujeto a **detracción**, el filtro 🧾 Detracción te muestra cuáles faltan depositar. **+ Registrar Pago** abre el pago al proveedor.'], { q: true }),
  E('cob.pagos', T('pagos-prov'), 'Pagos registrados', 'Historial de los pagos hechos a proveedores, con su cuenta y comprobante.', null, { q: true }),
  E('cob.reportes', T('reportes'), 'Reportes de cobranza y pagos', 'Antigüedad de deudas, estado de cuenta, flujo proyectado y más.', ['• **Antigüedad CxC/CxP**: agrupa las deudas por días de atraso.', '• **Flujo proyectado**: cuánto entra y sale en las próximas semanas según vencimientos.', '• **Estado de cuenta**: el detalle de un cliente o proveedor.'], { q: true }),
  // Los <select> sueltos de filtro ya no existen: CxC y CxP usan el buscador
  // estilo Odoo, así que la ayuda apunta al botón ▼ que abre su panel.
  E('cob.f.buscador', '#bo-toggle-cxc, #bo-toggle-cxp, #bo-toggle-cobros', 'Filtros, agrupar y favoritos',
    'Un solo campo reemplaza los filtros sueltos: escribe para buscar y abre ▼ para filtrar, agrupar o guardar la vista.',
    ['• **Filtros**: los del mismo bloque se suman con «o» (Pendiente o Parcial); los de bloques distintos con «y» (Pendiente **y** en dólares).',
     '• **📅 Emitidas entre**: limita por fecha de **emisión**, no de vencimiento.',
     '• **Agrupar por**: el orden en que haces clic es el orden de anidamiento. El subtotal de cada grupo va **por moneda**: soles y dólares no se suman.',
     '• **⭐ Favoritos**: guarda la combinación que usas siempre (ej. «Detracciones por depositar») y vuelve a ella en un clic. Se guardan en este navegador.',
     '• **🧾 Detracción** (solo CxP): ve cuáles faltan depositar al proveedor o a SUNAT.'], { q: true }),
  E('cob.b.masivo', 'button', 'Cobro masivo', 'Un solo depósito que paga varios comprobantes: repártelo y queda todo conciliado.', ['Elige el cliente, ingresa el monto depositado y el sistema aplica el pago a los comprobantes pendientes. Queda un **lote** para rastrearlo.'], { txt: 'Cobro masivo' }),
  E('cob.b.cobro', 'button', 'Registrar cobro', 'Registra que un cliente pagó (total o parcial) un comprobante.', ['Indica fecha, medio de pago, cuenta de destino y moneda. Si cobras en otra moneda, el sistema usa el **tipo de cambio** (botón «Del día»).'], { txt: '+ Registrar Cobro' }),
  E('cob.b.pago', 'button', 'Registrar pago', 'Registra un pago a proveedor y descuenta su saldo.', ['Si el proveedor tiene detracción, esa parte se paga/deposita aparte; el sistema lo avisa.'], { txt: '+ Registrar Pago' }),
  E('cob.b.csv', 'button', 'Exportar CSV', 'Descarga lo que ves en la tabla (con los filtros aplicados) para abrirlo en Excel.', null, { txt: '⬇ CSV' }),
  // ── Modales internos (cobro / pago) ──
  E('cob.m.cxc', '#modal-registrar-cobro #cobroSelectCxC', 'Cuenta por cobrar', 'El comprobante que estás cobrando. Muestra su saldo pendiente.', null, { q: true }),
  E('cob.m.medio', '#modal-registrar-cobro #cobroMedioPago', 'Medio de pago', 'Efectivo, transferencia, Yape, etc. Si no es efectivo, elige el banco destino.', null, { q: true }),
  E('cob.m.ref', '#modal-registrar-cobro #cobroReferencia', 'N° de operación', 'Número del voucher o transferencia: sirve para conciliar con el banco y evitar cobros duplicados.', null, { q: true }),
  E('cob.m.moneda', '#modal-registrar-cobro #cobroMonedaCobro', 'Moneda del cobro', 'Si cobras en una moneda distinta a la factura, se convierte con el T. Cambio.', ['**Importe recibido** = lo que entró al banco; **Se aplica a la factura** = lo que descuenta de la deuda.'], { q: true }),
  E('cob.m.recibo', '#modal-registrar-cobro #cobroNumeroRecibo', 'N° de recibo de cobranza', 'Número del recibo físico que entregó el cobrador, para cuadrar su rendición.', null, { q: true }),
  E('cob.m.cxp', '#modal-registrar-pago #pagoSelectCompra', 'Cuenta por pagar', 'La compra que estás pagando. Muestra el saldo pendiente.', null, { q: true }),
  E('cob.m.pmoneda', '#modal-registrar-pago #pagoMoneda', 'Moneda del pago', 'Si pagas en otra moneda a la de la compra, se convierte con el T. Cambio.', ['**Importe pagado** = lo que sale del banco; **Se aplica a la factura** = lo que baja la deuda.'], { q: true }),
]
