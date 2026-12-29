import { E } from '../shared/ayuda.js?v=42'
const T = t => `.module-nav .tab-btn[data-tab="${t}"]`
export default [
  E('com.oc', T('ordenes'), 'Órdenes de compra (OC)', 'Lo que pides al proveedor antes de recibir: productos, cantidades y precio acordado.', ['La OC no mueve stock ni deuda; es el compromiso. Al recibir la mercadería registras la **compra** y la **guía**.'], { q: true }),
  E('com.compras', T('compras'), 'Compras', 'Facturas y comprobantes de proveedores. Genera la deuda (CxP) y, con la guía, el stock.', ['Tipos: **Mercadería**, **Servicio/Gasto** y **Anticipo a proveedor**. Si el proveedor es de 4ta categoría se calcula la retención automáticamente.'], { q: true }),
  E('com.guias', T('guias'), 'Guía de remisión', 'Ingreso físico de la mercadería comprada. Al procesarla entra al kardex y al stock.', ['El **kardex** es la fuente de verdad del stock: toda entrada o salida deja su movimiento.'], { q: true }),
  E('com.prov', T('proveedores'), 'Proveedores', 'Tu lista de proveedores con datos tributarios, moneda y condiciones de pago.', null, { q: true }),
  E('com.reportes', T('reportes'), 'Reportes de compras', 'Evolución, por proveedor, por producto, estado de pago e historial por carpeta de importación.', null, { q: true }),
  E('com.f.buscador', '#bo-toggle-compras', 'Filtros, agrupar y favoritos',
    'Un solo campo reemplaza los filtros sueltos: escribe para buscar y abre ▼ para filtrar, agrupar o guardar la vista.',
    ['• Por defecto ves **solo las vigentes**; para ver anuladas marca «Solo anulados» (o ambas).',
     '• **📅 Emitidas entre**: limita por fecha de emisión.',
     '• **Agrupar por**: cada grupo muestra **base, IGV y total por moneda** — útil para cuadrar el crédito fiscal del periodo. Al agrupar se quita la paginación para que los subtotales cuadren.',
     '• Las notas de crédito suman en **negativo**, igual que en la columna Total.',
     '• **⭐ Favoritos**: guarda la vista que repites cada mes.'], { q: true }),
  E('com.b.recalc', '#btnRecalcularTotalesCompra', 'Recalcular desde el detalle', 'Vuelve a sumar el total de la compra a partir de las líneas de productos.', ['Úsalo si cambiaste cantidades o precios y el total no coincide con el comprobante.']),
  // ── Modales internos (Nueva compra / OC) ──
  E('com.m.tipocomp', '#modal-nueva-compra-mercaderia #nqTipoComprobante', 'Tipo de comprobante', 'Factura, boleta, recibo por honorarios u otro: define si hay crédito fiscal de IGV.', null, { q: true }),
  E('com.m.numero', '#modal-nueva-compra-mercaderia #nqNumeroComprobante', 'N° de comprobante', 'Serie-correlativo tal como figura en el documento del proveedor. El sistema avisa si ya existe (duplicado).', null, { q: true }),
  E('com.m.proveedor', '#modal-nueva-compra-mercaderia #nqProveedor', 'Proveedor', 'Busca por nombre o RUC. Si está sujeto a detracción/retención, se aplicará al pagar.', null, { q: true }),
  E('com.m.venc', '#modal-nueva-compra-mercaderia #nqFechaVencimiento', 'Fecha de vencimiento', 'Cuándo debes pagar: alimenta Cuentas por Pagar y el flujo de caja proyectado.', null, { q: true }),
  E('com.m.os', '#csOS', 'Orden de servicio (estampado)', 'Liga esta factura de servicio a una OS para que su costo entre al costo de la tela.', ['Indica **metros facturados** y **precio por metro** (sin IGV); el subtotal se calcula solo.'], { q: true }),
  E('com.m.cuenta', '#csCuentaGasto', 'Cuenta de gasto', 'Cuenta contable donde se registra el gasto de este servicio.', null, { q: true }),
  E('com.m.ret4ta', '#csRetencion4ta', 'Retención de 4ta categoría', 'Solo para recibos por honorarios: monto retenido que no se paga al proveedor sino a SUNAT.', null, { q: true }),
  E('com.m.ocimport', '#modal-nueva-oc #ocIncoterm', 'Incoterm', 'Condición de entrega pactada (FOB, CIF, EXW…): define quién paga flete y seguro y entra al costeo.', null, { q: true }),
  E('com.m.ocanticipo', '#modal-nueva-oc #ocAnticipoPct', 'Anticipo (%)', 'Porcentaje que se paga al proveedor antes del embarque; el plazo corre desde que lo pagas.', null, { q: true }),
]
