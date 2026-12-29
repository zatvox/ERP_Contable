// ============================================================================
// CONFIG-MODULO.JS - Preferencias de vista/parámetros por módulo + apariencia
// ============================================================================
// Dos capas:
//   1. GLOBAL ('apariencia'): densidad, tamaño de fuente, color de acento,
//      formato de fecha/número, moneda, filas por página. Se aplica a TODAS
//      las pantallas vía clases en <body> y variables CSS.
//   2. POR MÓDULO: parámetros de negocio propios (IGV por defecto, series,
//      umbrales, etc.).
//
// Todo vive en localStorage: son preferencias de UI del navegador, no datos
// del negocio. Los cambios de apariencia se aplican EN CALIENTE; los
// parámetros de negocio se leen al abrir cada modal/listado.
// ============================================================================

import { ESTILOS_CARGA, estiloActual, estiloPorId } from './animaciones/index.js?v=39'

const DEFAULTS = {
  apariencia: {
    tema:              'auto',      // 'auto' | 'claro' | 'oscuro'
    paleta:            'clasica',   // 'clasica' (azul marino, predeterminada) | 'genko' (latón + neutros)
    densidad:          'normal',    // 'compacta' | 'normal' | 'comoda'
    tamanoFuente:      100,         // %
    colorAcento:       '#14213d',
    rayado:            true,        // filas alternas (zebra)
    bordesTabla:       true,
    sidebarColapsado:  false,
    formatoFecha:      'dd/mm/aaaa',
    decimales:         2,
    monedaDefault:     'PEN',
    comprobanteCeros:  false,       // N° de comprobante con 8 dígitos (00000448)
    filasPorPagina:    50,
    animaciones:       true,
    mostrarKpis:       true
  },
  inventario: {
    stockCritico:       5,
    tablaCompacta:      false,
    alertaVencimiento:  30,
    mostrarCostos:      true,
    ordenProductos:     'nombre'
  },
  compras: {
    igvDefault:         18,
    // Tipos de IGV de los selectores de Compras (editables en Configuración).
    // % aplicado = igv + ipm. 2026 (Ley 32387): 18% = IGV 15.5 + IPM 2.5.
    tiposIGV: [
      { etiqueta: '18%',                                              igv: 15.5, ipm: 2.5, incluido: false, activo: true },
      { etiqueta: '18% (incluido)',                                   igv: 15.5, ipm: 2.5, incluido: true,  activo: true },
      { etiqueta: '10.5% — MYPE restaurantes/hoteles (8% IGV + 2.5% IPM)', igv: 8, ipm: 2.5, incluido: false, activo: true },
      { etiqueta: '0% — Exonerado / No gravada (exterior)',           igv: 0,    ipm: 0,   incluido: false, activo: true }
    ],
    // La mayoría de las compras son importadas: USD por defecto. El campo de
    // Tipo de Cambio aparece de entrada y solo se oculta al elegir PEN.
    monedaDefault:      'USD',
    itemsPorPagina:     50,
    tablaCompacta:      false,
    serieFacturaCompra: '',
    crearCxPAuto:       true,
    diasCreditoDefault: 30
  },
  ventas: {
    monedaDefault:      'PEN',
    serieFactura:       'F001',
    serieBoleta:        'B001',
    // Series de Notas de Crédito/Débito: SUNAT (RS 097-2012) exige que la
    // serie inicie con la misma letra que el comprobante que modifican — 'F'
    // si afectan una Factura, 'B' si afectan una Boleta. Se mantienen
    // separadas para poder elegir la correcta según venta.tipo_comprobante.
    serieNotaCredito:       'FC01', // NC sobre Factura
    serieNotaDebito:        'FD01', // ND sobre Factura
    serieNotaCreditoBoleta: 'BC01', // NC sobre Boleta
    serieNotaDebitoBoleta:  'BD01', // ND sobre Boleta
    itemsPorPagina:     50,
    tablaCompacta:      false,
    igvDefault:         18,
    crearCxCAuto:       true,
    diasCreditoDefault: 30,
    avisarStockInsuf:   true,
    // Control de correlativos (2026-12-19): desde qué periodo se buscan huecos
    // en la numeración. Antes de agosto-2026 la data venía de la migración y
    // tiene saltos que no se van a regularizar, así que avisar por esos sería
    // ruido permanente.
    correlativosDesde:  '2026-08',
    avisarCorrelativos: true
  },
  cobranzas: {
    retencionIgvPct:    3,
    detraccionPct:      12,
    diasAlertaVenc:     7,
    tramosAntiguedad:   '30,60,90',
    monedaDefault:      'PEN',
    autoMovBanco:       true,     // crea movimiento bancario al cobrar/pagar
    tablaCompacta:      false,
    // Cuentas contables que usan los asientos de cobros, pagos y letras
    // (2026-10-07). Deben existir en el plan de cuentas.
    ctaCxcMN:           '12111',
    ctaCxcME:           '12112',
    ctaCxpMN:           '42111',
    ctaCxpME:           '42122',
    ctaLetrasCobrar:    '12131',
    ctaLetrasPagar:     '42131',
    ctaBancoDefault:    '10411',
    ctaGastosBancarios: '679218',
    ctaComisionRenov:   '679214',
    ctaInteresCobrado:  '772110',
    ctaInteresPagado:   '679220',
    ctaDifGanancia:     '776111',
    ctaDifPerdida:      '6761111',
    ctaRetencionIgv:    '401141',
    // Ajuste por redondeo en cobranzas (2026-11-10, SQL 154): diferencias de
    // céntimos hasta la tolerancia. Sobrante → otros ingresos; faltante → otros gastos.
    ctaRedondeoIngreso: '7599',
    ctaRedondeoGasto:   '6599',
    tolRedondeoPEN:     1.00,
    tolRedondeoUSD:     0.30,
    tasaMoratoriaAnual: 0,
    empresaNombre:      'JHIRO PERU S.A.C.',
    empresaRuc:         '20600842995',
    empresaDireccion:   'Av. Santa Rosa Lt. 15 Mz. S Urb. San Gabriel — San Juan de Lurigancho, Lima',
    empresaEmail:       'gerencia@jhiroperu.com',
    empresaTelefono:    '979050317',
    empresaWeb:         'https://jhiroperu.com',
    textoPieEstadoCuenta: 'La línea de crédito será renovada a finales de julio y fines de diciembre de cada año, por lo tanto las cuentas deben estar en cero... ¡Gracias por su apoyo y confianza!',
    ctaInteresRefin:    '772110'
  },
  bancos: {
    monedaDefault:      'PEN',
    alertaSaldoBajo:    1000,
    autoConciliar:      false,
    tablaCompacta:      false,
    mostrarSaldoProy:   true
  },
  contabilidad: {
    monedaDefault:      'PEN',
    cuentaIgvVentas:    '40111',
    cuentaIgvCompras:   '40111',
    cuentaRetencion:    '40114',
    decimalesAsiento:   2,
    bloquearPeriodo:    true,
    tablaCompacta:      false
  },
  dashboard: {
    vista:              'financiero',  // 'financiero' | 'comercial'
    periodo:            'mes',         // 'mes' | 'trimestre' | 'anio'
    autoRefrescar:      0,             // minutos, 0 = manual
    mostrarGraficos:    true
  },
  perfil: {
    paginaInicio:       'dashboard.html',
    notificaciones:     true
  }
}

function _key(modulo) { return `jhiro_config_${modulo}` }

export function getModuloConfig(modulo) {
  const base = DEFAULTS[modulo] || {}
  try {
    const raw = localStorage.getItem(_key(modulo))
    return { ...base, ...(raw ? JSON.parse(raw) : {}) }
  } catch (e) {
    console.warn('Config inválida en localStorage, usando valores por defecto:', e)
    return { ...base }
  }
}

export function guardarModuloConfig(modulo, data) {
  const actual = getModuloConfig(modulo)
  const nuevo = { ...actual, ...data }
  localStorage.setItem(_key(modulo), JSON.stringify(nuevo))
  return nuevo
}

export function restaurarDefaults(modulo) {
  localStorage.removeItem(_key(modulo))
  return { ...(DEFAULTS[modulo] || {}) }
}

export function getApariencia() { return getModuloConfig('apariencia') }

// ============================================================================
// APLICAR APARIENCIA GLOBAL (en caliente)
// ============================================================================

export function aplicarApariencia() {
  const a = getApariencia()
  const b = document.body
  if (!b) return

  b.classList.remove('densidad-compacta', 'densidad-normal', 'densidad-comoda')
  b.classList.add(`densidad-${a.densidad || 'normal'}`)
  b.classList.toggle('tabla-compacta', a.densidad === 'compacta')
  b.classList.toggle('tabla-rayada', !!a.rayado)
  b.classList.toggle('tabla-sin-bordes', !a.bordesTabla)
  b.classList.toggle('sin-animaciones', !a.animaciones)
  b.classList.toggle('ocultar-kpis', !a.mostrarKpis)

  const root = document.documentElement
  root.style.setProperty('--font-scale', `${(a.tamanoFuente || 100) / 100}`)
  // La paleta clásica (azul marino) es la PREDETERMINADA del ERP.
  // El latón es un tema opcional que el usuario elige a propósito.
  const laton = a.paleta === 'genko'
  const clasica = !laton
  b.classList.toggle('paleta-laton', laton)
  if (!clasica) {
    root.style.removeProperty('--color-primary')
    root.style.removeProperty('--color-primary-light')
  }
  if (clasica && a.colorAcento) {
    root.style.setProperty('--color-primary', a.colorAcento)
    root.style.setProperty('--color-primary-light', _oscurecer(a.colorAcento, 0.25))
  }

  if (a.tema === 'claro')       b.classList.remove('dark-mode')
  else if (a.tema === 'oscuro') b.classList.add('dark-mode')
  // 'auto' respeta lo que guardó el botón 🌙/☀️ (erp_theme) — no se toca.
}

function _oscurecer(hex, factor) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '')
  if (!m) return hex
  const c = [1, 2, 3].map(i => Math.max(0, Math.round(parseInt(m[i], 16) * (1 - factor))))
  return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')
}

/** Llamar una vez en el DOMContentLoaded de cada módulo. */
export function aplicarPreferenciasVista(modulo) {
  aplicarApariencia()
  const config = getModuloConfig(modulo)
  if (config.tablaCompacta) document.body.classList.add('tabla-compacta')
}

// ============================================================================
// DEFINICIÓN DE CAMPOS POR MÓDULO
// ============================================================================

const SEP = (titulo) => ({ tipo: 'separador', label: titulo })

const CAMPOS_APARIENCIA = [
  SEP('Tema y densidad'),
  { key: 'tema',         label: 'Tema de color', tipo: 'select', opciones: [{ value: 'auto', label: 'Automático (usa el botón 🌙/☀️)' }, { value: 'claro', label: 'Siempre claro' }, { value: 'oscuro', label: 'Siempre oscuro' }] },
  { key: 'paleta',       label: 'Paleta de colores', tipo: 'select', opciones: [{ value: 'clasica', label: 'Clásica — azul marino' }, { value: 'genko', label: 'Genko — latón + neutros (la del landing)' }], hint: 'La clásica es la predeterminada. El color de cada empresa sigue pintando cintillo y monograma.' },
  { key: 'densidad',     label: 'Densidad de las tablas', tipo: 'select', opciones: [{ value: 'compacta', label: 'Compacta' }, { value: 'normal', label: 'Normal' }, { value: 'comoda', label: 'Cómoda' }] },
  { key: 'tamanoFuente', label: 'Tamaño de letra (%)', tipo: 'range', min: 85, max: 125, step: 5 },
  { key: 'colorAcento',  label: 'Color de acento', tipo: 'color', hint: 'Solo aplica con la paleta Clásica.' },
  SEP('Tablas'),
  { key: 'rayado',       label: 'Filas alternas (zebra)', tipo: 'checkbox' },
  { key: 'bordesTabla',  label: 'Mostrar bordes de tabla', tipo: 'checkbox' },
  { key: 'filasPorPagina', label: 'Filas por página (listados)', tipo: 'select', opciones: [10, 25, 50, 100, 200] },
  SEP('Formatos'),
  { key: 'formatoFecha', label: 'Formato de fecha', tipo: 'select', opciones: ['dd/mm/aaaa', 'aaaa-mm-dd', 'dd-mmm-aaaa'] },
  { key: 'decimales',    label: 'Decimales en montos', tipo: 'select', opciones: [0, 2, 3, 4] },
  { key: 'monedaDefault', label: 'Moneda por defecto', tipo: 'select', opciones: ['PEN', 'USD'] },
  { key: 'comprobanteCeros', label: 'N° de comprobante con 8 dígitos (FFFI-00000448)', tipo: 'checkbox', hint: 'Apagado: FFFI-448. Solo cambia cómo se ve; en la base se guarda sin ceros. Recarga la página para aplicarlo.' },
  SEP('Comportamiento'),
  { key: 'animaciones',  label: 'Animaciones y transiciones', tipo: 'checkbox' },
  { key: 'mostrarKpis',  label: 'Mostrar tarjetas KPI en los módulos', tipo: 'checkbox' }
]

const CAMPOS_POR_MODULO = {
  apariencia: CAMPOS_APARIENCIA,
  inventario: [
    SEP('Stock'),
    { key: 'stockCritico',      label: 'Umbral de stock crítico', tipo: 'number', hint: 'Productos por debajo de este número se marcan en rojo en "Resumen Stock".' },
    { key: 'alertaVencimiento', label: 'Avisar lotes por vencer (días antes)', tipo: 'number' },
    { key: 'mostrarCostos',     label: 'Mostrar costos unitarios en los listados', tipo: 'checkbox' },
    SEP('Presentación'),
    { key: 'ordenProductos',    label: 'Orden por defecto de productos', tipo: 'select', opciones: [{ value: 'nombre', label: 'Nombre' }, { value: 'sku', label: 'SKU' }, { value: 'stock', label: 'Stock (mayor primero)' }] },
    { key: 'tablaCompacta',     label: 'Tablas compactas en este módulo', tipo: 'checkbox' }
  ],
  compras: [
    SEP('Documentos'),
    { key: 'igvDefault',         label: 'IGV % por defecto', tipo: 'number', hint: 'Precargado al agregar una línea nueva (sigue siendo editable). Debe existir en la lista de tipos de IGV.' },
    { key: 'tiposIGV',           label: 'Tipos de IGV', tipo: 'lista-igv' },
    { key: '_tabla10',           label: 'Tipos de comprobante (Tabla 10 SUNAT)', tipo: 'tabla10' },
    SEP('Plan de cuentas'),
    { key: '_cuentasGasto',      label: 'Cuentas de gasto', tipo: 'cuentas-gasto' },
    { key: 'monedaDefault',      label: 'Moneda por defecto', tipo: 'select', opciones: ['PEN', 'USD'] },
    { key: 'serieFacturaCompra', label: 'Serie sugerida al registrar factura', tipo: 'text' },
    SEP('Cuentas por pagar'),
    { key: 'crearCxPAuto',       label: 'Crear Cuenta por Pagar al registrar factura (01)', tipo: 'checkbox', hint: 'Recomendado dejarlo activo: mantiene simétrico CxC/CxP.' },
    { key: 'diasCreditoDefault', label: 'Días de crédito por defecto', tipo: 'number' },
    SEP('Presentación'),
    { key: 'itemsPorPagina',     label: 'Compras por página', tipo: 'select', opciones: [10, 25, 50, 100] },
    { key: 'tablaCompacta',      label: 'Tablas compactas en este módulo', tipo: 'checkbox' }
  ],
  ventas: [
    SEP('Comprobantes'),
    { key: 'serieFactura',       label: 'Serie de Factura por defecto', tipo: 'text' },
    { key: 'serieBoleta',        label: 'Serie de Boleta por defecto', tipo: 'text' },
    { key: 'serieNotaCredito',   label: 'Serie de Nota de Crédito', tipo: 'text', hint: 'Las notas llevan su propia serie correlativa, distinta de la factura.' },
    { key: 'serieNotaDebito',    label: 'Serie de Nota de Débito', tipo: 'text' },
    { key: 'igvDefault',         label: 'IGV % por defecto', tipo: 'number' },
    { key: 'monedaDefault',      label: 'Moneda por defecto', tipo: 'select', opciones: ['PEN', 'USD'] },
    SEP('Cuentas por cobrar y stock'),
    { key: 'crearCxCAuto',       label: 'Crear Cuenta por Cobrar al emitir factura (01)', tipo: 'checkbox' },
    { key: 'diasCreditoDefault', label: 'Días de crédito por defecto', tipo: 'number' },
    { key: 'avisarStockInsuf',   label: 'Avisar si no hay stock suficiente al agregar línea', tipo: 'checkbox' },
    SEP('Control de correlativos'),
    { key: 'avisarCorrelativos', label: 'Avisar si faltan correlativos', tipo: 'checkbox', hint: 'Muestra un aviso leve arriba de la lista de ventas cuando hay huecos en la numeración de una serie.' },
    { key: 'correlativosDesde',  label: 'Revisar desde el periodo', tipo: 'text', hint: 'Formato AAAA-MM. Los comprobantes anteriores se ignoran (la data migrada tiene saltos antiguos). Por defecto 2026-08.' },
    SEP('Presentación'),
    { key: 'itemsPorPagina',     label: 'Registros por página', tipo: 'select', opciones: [10, 25, 50, 100] },
    { key: 'tablaCompacta',      label: 'Tablas compactas en este módulo', tipo: 'checkbox' }
  ],
  cobranzas: [
    SEP('Retenciones y detracciones'),
    { key: 'retencionIgvPct',  label: 'Retención de IGV (%)', tipo: 'number', hint: 'Régimen de Retenciones SUNAT. Estándar: 3%.' },
    { key: 'detraccionPct',    label: 'Detracción por defecto (%)', tipo: 'number', hint: 'Informativo por ahora; se usará al implementar detracciones.' },
    SEP('Vencimientos'),
    { key: 'diasAlertaVenc',   label: 'Avisar documentos por vencer (días antes)', tipo: 'number' },
    { key: 'tramosAntiguedad', label: 'Tramos de antigüedad (días)', tipo: 'text', hint: 'Separados por coma. Ej: 30,60,90' },
    SEP('Integración'),
    { key: 'autoMovBanco',     label: 'Registrar movimiento bancario al cobrar/pagar', tipo: 'checkbox', hint: 'Crea automáticamente el ingreso/egreso en la cuenta bancaria elegida y actualiza su saldo.' },
    { key: 'monedaDefault',    label: 'Moneda por defecto', tipo: 'select', opciones: ['PEN', 'USD'] },
    { key: 'tablaCompacta',    label: 'Tablas compactas en este módulo', tipo: 'checkbox' },
    SEP('Cuentas contables (asientos de cobros, pagos y letras)'),
    { key: 'ctaCxcMN',           label: 'Facturas por cobrar PEN', tipo: 'text' },
    { key: 'ctaCxcME',           label: 'Facturas por cobrar USD', tipo: 'text' },
    { key: 'ctaCxpMN',           label: 'Facturas por pagar PEN', tipo: 'text' },
    { key: 'ctaCxpME',           label: 'Facturas por pagar USD', tipo: 'text' },
    { key: 'ctaLetrasCobrar',    label: 'Letras por cobrar', tipo: 'text' },
    { key: 'ctaLetrasPagar',     label: 'Letras por pagar', tipo: 'text' },
    { key: 'ctaBancoDefault',    label: 'Banco por defecto (si la cuenta bancaria no tiene cuenta contable)', tipo: 'text' },
    { key: 'ctaGastosBancarios', label: 'Gastos bancarios (portes, comisiones de cobranza)', tipo: 'text', hint: 'Plan actual: 679218 COMISIONES BANCARIAS.' },
    { key: 'ctaComisionRenov',   label: 'Comisión por renovación / canje de letra', tipo: 'text', hint: 'Plan actual: 679214 COMISION POR CANJE DE LETRA.' },
    { key: 'ctaInteresCobrado',  label: 'Intereses / mora COBRADOS en letras (ingreso)', tipo: 'text', hint: 'Plan actual: 772110 INTERESES POR LETRAS.' },
    { key: 'ctaInteresPagado',   label: 'Intereses / mora PAGADOS en letras (gasto)', tipo: 'text', hint: 'Plan actual: 679220 INTERESES MORATORIOS.' },
    { key: 'ctaDifGanancia',     label: 'Diferencia de cambio — ganancia', tipo: 'text' },
    { key: 'ctaDifPerdida',      label: 'Diferencia de cambio — pérdida', tipo: 'text' },
    { key: 'ctaRetencionIgv',    label: 'Retenciones de IGV', tipo: 'text' },
    { key: 'ctaInteresRefin',    label: 'Interés de refinanciación (al unificar/renovar letras)', tipo: 'text', hint: 'Plan actual: 772110. Se abona cuando el interés se suma a las nuevas letras.' },
    SEP('Ajuste por redondeo (cobro masivo / recibo)'),
    { key: 'tolRedondeoPEN',     label: 'Tolerancia de redondeo en S/', tipo: 'number', hint: 'Diferencias de hasta este monto (sobrante o faltante) se pueden cerrar como ajuste. Mayor: saldo a favor o saldo pendiente.' },
    { key: 'tolRedondeoUSD',     label: 'Tolerancia de redondeo en US$', tipo: 'number' },
    { key: 'ctaRedondeoIngreso', label: 'Cuenta del sobrante por redondeo (ingreso)', tipo: 'text', hint: 'Por defecto 7599 Otros ingresos de gestión. Ajústala a tu plan de cuentas.' },
    { key: 'ctaRedondeoGasto',   label: 'Cuenta del faltante por redondeo (gasto)', tipo: 'text', hint: 'Por defecto 6599 Otros gastos de gestión.' },
    SEP('Letras — interés moratorio'),
    { key: 'tasaMoratoriaAnual', label: 'Tasa moratoria anual (%) para sugerir el interés', tipo: 'number', hint: 'Interés sugerido = saldo × tasa/360 × días de atraso. 0 = no sugiere (lo escribes a mano).' },
    SEP('Estado de cuenta del cliente (cabecera y pie del PDF/PNG)'),
    { key: 'empresaNombre',   label: 'Razón social', tipo: 'text' },
    { key: 'empresaRuc',      label: 'RUC', tipo: 'text' },
    { key: 'empresaDireccion', label: 'Dirección', tipo: 'text' },
    { key: 'empresaEmail',    label: 'Email', tipo: 'text' },
    { key: 'empresaTelefono', label: 'Teléfono', tipo: 'text' },
    { key: 'empresaWeb',      label: 'Sitio web', tipo: 'text' },
    { key: 'textoPieEstadoCuenta', label: 'Texto del pie (línea de crédito)', tipo: 'text' }
  ],
  bancos: [
    SEP('Cuentas'),
    { key: 'monedaDefault',   label: 'Moneda por defecto de nuevas cuentas', tipo: 'select', opciones: ['PEN', 'USD'] },
    { key: 'alertaSaldoBajo', label: 'Alertar cuando el saldo baje de', tipo: 'number' },
    { key: 'mostrarSaldoProy', label: 'Mostrar saldo proyectado (saldo − CxP + CxC)', tipo: 'checkbox' },
    SEP('Conciliación'),
    { key: 'autoConciliar',   label: 'Marcar como reconciliado al registrar el movimiento', tipo: 'checkbox' },
    { key: 'tablaCompacta',   label: 'Tablas compactas en este módulo', tipo: 'checkbox' }
  ],
  contabilidad: [
    SEP('Cuentas por defecto (PCGE)'),
    { key: 'cuentaIgvVentas',  label: 'Cuenta IGV ventas', tipo: 'text' },
    { key: 'cuentaIgvCompras', label: 'Cuenta IGV compras', tipo: 'text' },
    { key: 'cuentaRetencion',  label: 'Cuenta de retenciones IGV', tipo: 'text' },
    SEP('Asientos y períodos'),
    { key: 'decimalesAsiento', label: 'Decimales en asientos', tipo: 'select', opciones: [2, 3, 4] },
    { key: 'bloquearPeriodo',  label: 'Impedir registrar en períodos cerrados', tipo: 'checkbox' },
    { key: 'monedaDefault',    label: 'Moneda funcional', tipo: 'select', opciones: ['PEN', 'USD'] },
    { key: 'tablaCompacta',    label: 'Tablas compactas en este módulo', tipo: 'checkbox' }
  ],
  dashboard: [
    SEP('Vista'),
    { key: 'vista',          label: 'Vista por defecto', tipo: 'select', opciones: [{ value: 'financiero', label: 'Financiero / Contable' }, { value: 'comercial', label: 'Ventas / Inventario' }] },
    { key: 'periodo',        label: 'Período por defecto', tipo: 'select', opciones: [{ value: 'mes', label: 'Mes actual' }, { value: 'trimestre', label: 'Trimestre' }, { value: 'anio', label: 'Año' }] },
    { key: 'mostrarGraficos', label: 'Mostrar gráficos', tipo: 'checkbox' },
    { key: 'autoRefrescar',  label: 'Auto-refrescar cada (min, 0 = manual)', tipo: 'number' }
  ],
  perfil: [
    { key: 'paginaInicio',   label: 'Página de inicio al entrar', tipo: 'select', opciones: [
      { value: 'dashboard.html', label: 'Dashboard' }, { value: 'inventario.html', label: 'Inventario' },
      { value: 'compras.html', label: 'Compras' }, { value: 'ventas.html', label: 'Ventas' },
      { value: 'cobranzas.html', label: 'Cobranza y pagos' }, 
      { value: 'contabilidad.html', label: 'Contabilidad' } ] },
    { key: 'notificaciones', label: 'Mostrar avisos emergentes (toasts)', tipo: 'checkbox' }
  ]
}


// ----------------------------------------------------------------------------
// Lista editable "Tipos de IGV" (Compras). % aplicado = IGV + IPM.
// ----------------------------------------------------------------------------
function _filaIgvHtml(t = {}) {
  const tot = (parseFloat(t.igv) || 0) + (parseFloat(t.ipm) || 0)
  return `<tr>
    <td><input type="text" class="igv-et" value="${_esCfg(t.etiqueta ?? '')}" placeholder="Ej: 18%" style="width:100%; min-width:220px;"></td>
    <td><input type="number" class="igv-igv" value="${t.igv ?? 0}" min="0" max="100" step="any" style="width:76px;" oninput="window._cfgIgvTotal(this)"></td>
    <td><input type="number" class="igv-ipm" value="${t.ipm ?? 0}" min="0" max="100" step="any" style="width:76px;" oninput="window._cfgIgvTotal(this)"></td>
    <td class="igv-tot" style="text-align:right; font-weight:600; white-space:nowrap;">${Math.round(tot * 10000) / 10000}%</td>
    <td style="text-align:center;"><input type="checkbox" class="igv-inc" ${t.incluido ? 'checked' : ''}></td>
    <td style="text-align:center;"><input type="checkbox" class="igv-act" ${t.activo !== false ? 'checked' : ''}></td>
    <td><button type="button" class="btn btn-small btn-danger" onclick="this.closest('tr').remove()" title="Quitar">✕</button></td>
  </tr>`
}

function _listaIgvHtml(id, lista) {
  const filas = (Array.isArray(lista) ? lista : []).map(_filaIgvHtml).join('')
  return `
    <div class="cfg-fila" style="display:block;">
      <div class="cfg-fila-texto" style="margin-bottom:8px;">
        <label>Tipos de IGV</label>
        <div class="cfg-hint">Son las opciones que aparecen en "IGV (%)" en Nueva compra, OC, servicios, anticipos, edición de compras y gastos de importación. Si SUNAT cambia una tasa, edita la fila (o agrega una nueva y desactiva la anterior: <strong>recomendado</strong>, así queda claro desde cuándo rige). El % aplicado es IGV + IPM. Los documentos ya registrados no cambian. Pulsa <strong>Guardar</strong> al terminar.</div>
      </div>
      <div style="overflow-x:auto;">
        <table id="${id}" style="width:100%;">
          <thead><tr><th>Nombre en la lista</th><th>IGV %</th><th>IPM %</th><th style="text-align:right;">% aplicado</th><th title="El precio unitario ya incluye el IGV">IGV incluido</th><th>Activo</th><th></th></tr></thead>
          <tbody>${filas}</tbody>
        </table>
      </div>
      <button type="button" class="btn btn-secondary btn-small" style="margin-top:8px;" onclick="window._cfgIgvAgregar('${id}')">+ Agregar tipo</button>
    </div>`
}

window._cfgIgvAgregar = function (id) {
  const tb = document.querySelector(`#${id} tbody`)
  if (tb) tb.insertAdjacentHTML('beforeend', _filaIgvHtml({ etiqueta: '', igv: 0, ipm: 0, incluido: false, activo: true }))
}
window._cfgIgvTotal = function (el) {
  const tr = el.closest('tr')
  const t = (parseFloat(tr.querySelector('.igv-igv').value) || 0) + (parseFloat(tr.querySelector('.igv-ipm').value) || 0)
  tr.querySelector('.igv-tot').textContent = Math.round(t * 10000) / 10000 + '%'
}

/** Lee y valida la lista del formulario. Devuelve { lista } o { error }. */
function _leerListaIGV(id) {
  const filas = [...document.querySelectorAll(`#${id} tbody tr`)]
  const lista = filas.map(tr => ({
    etiqueta: tr.querySelector('.igv-et').value.trim(),
    igv: parseFloat(tr.querySelector('.igv-igv').value) || 0,
    ipm: parseFloat(tr.querySelector('.igv-ipm').value) || 0,
    incluido: tr.querySelector('.igv-inc').checked,
    activo: tr.querySelector('.igv-act').checked
  }))
  if (lista.some(t => !t.etiqueta)) return { error: 'Cada tipo de IGV necesita un nombre.' }
  if (lista.some(t => t.igv < 0 || t.ipm < 0 || t.igv + t.ipm > 100)) return { error: 'IGV e IPM deben estar entre 0 y 100 (suma máxima 100).' }
  if (!lista.some(t => t.activo && !t.incluido)) return { error: 'Debe quedar al menos un tipo de IGV activo (sin "incluido").' }
  // Mismo % y mismo «incluido» SÍ se permite (ej. «Exonerado 0%» e «Inafecto 0%»): solo no pueden repetir nombre.
  const nombres = lista.filter(t => t.activo).map(t => t.etiqueta.toLowerCase())
  if (new Set(nombres).size !== nombres.length) return { error: 'Hay dos tipos activos con el mismo nombre: cámbiale el nombre a uno (ej. «0% — Inafecto»).' }
  return { lista }
}

// ============================================================================
// RENDER — formulario de Configuración
// ============================================================================

function _campoHtml(modulo, campo, valorActual) {
  if (campo.tipo === 'separador') {
    return `<div class="cfg-separador">${campo.label}</div>`
  }
  const id = `cfg-${modulo}-${campo.key}`
  if (campo.tipo === 'lista-igv') return _listaIgvHtml(id, valorActual)
  if (campo.tipo === 'tabla10') return `<div class="cfg-fila" style="display:block;"><div class="cfg-fila-texto" style="margin-bottom:8px;"><label>${campo.label}</label><div class="cfg-hint">Catálogo 10 de SUNAT. Alimenta el selector "Tipo de Comprobante" de Compras y los libros tributarios. <strong>Modal</strong> marca los que pueden elegirse al registrar: las notas de crédito y débito van sin marcar a propósito, porque nacen desde el documento que corrigen. Tiene su propio botón de guardar.</div></div><div id="${id}">Cargando…</div></div>`
  if (campo.tipo === 'cuentas-gasto') return `<div class="cfg-fila" style="display:block;"><div class="cfg-fila-texto" style="margin-bottom:8px;"><label>${campo.label}</label><div class="cfg-hint">Alimenta el selector "Cuenta de gasto" de Compras de servicio. Crea aquí cuentas nuevas respetando el plan contable.</div></div><div id="${id}">Cargando…</div></div>`
  let input = ''
  if (campo.tipo === 'select') {
    input = `<select id="${id}">${campo.opciones.map(o => {
      const val = typeof o === 'object' ? o.value : o
      const lab = typeof o === 'object' ? o.label : o
      return `<option value="${val}" ${String(val) === String(valorActual) ? 'selected' : ''}>${lab}</option>`
    }).join('')}</select>`
  } else if (campo.tipo === 'checkbox') {
    input = `<label class="switch"><input type="checkbox" id="${id}" ${valorActual ? 'checked' : ''}><span class="switch-slider"></span></label>`
  } else if (campo.tipo === 'number') {
    input = `<input type="number" id="${id}" value="${valorActual ?? 0}" min="0" step="any" style="max-width:120px;">`
  } else if (campo.tipo === 'range') {
    input = `<div style="display:flex; align-items:center; gap:8px;">
      <input type="range" id="${id}" value="${valorActual ?? campo.min}" min="${campo.min}" max="${campo.max}" step="${campo.step || 1}" style="width:140px;">
      <output id="${id}-out" style="min-width:42px; font-variant-numeric:tabular-nums;">${valorActual}%</output></div>`
  } else if (campo.tipo === 'color') {
    input = `<input type="color" id="${id}" value="${valorActual || '#14213d'}" style="width:56px; height:32px; padding:2px;">`
  } else {
    input = `<input type="text" id="${id}" value="${valorActual ?? ''}" style="max-width:220px;">`
  }

  return `
    <div class="cfg-fila">
      <div class="cfg-fila-texto">
        <label>${campo.label}</label>
        ${campo.hint ? `<div class="cfg-hint">${campo.hint}</div>` : ''}
      </div>
      <div>${input}</div>
    </div>`
}

/**
 * Renderiza el tab de Configuración de un módulo.
 * Siempre incluye, además de los campos del módulo, la sección global de
 * Apariencia (para que se pueda ajustar el diseño desde cualquier pantalla).
 */
/** Escape local: este archivo arma HTML con nombres del catálogo. */
function _esCfg(t) {
  return String(t ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

export function renderConfiguracionTab(modulo, containerId, opciones = {}) {
  const container = document.getElementById(containerId)
  if (!container) return
  const campos = CAMPOS_POR_MODULO[modulo] || []
  const config = getModuloConfig(modulo)
  const incluirApariencia = opciones.incluirApariencia !== false && modulo !== 'apariencia'
  const aparienciaCfg = getApariencia()

  container.innerHTML = `
    <div class="cfg-grid">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">⚙️ Parámetros de ${_titulo(modulo)}</h3>
          <button class="btn btn-secondary btn-small" id="btnResetConfig-${modulo}">Restaurar valores</button>
        </div>
        <div class="cfg-body">
          ${campos.length ? campos.map(c => _campoHtml(modulo, c, config[c.key])).join('')
                          : '<p style="color:var(--text-secondary);">Este módulo no tiene parámetros propios.</p>'}
          <div class="cfg-acciones">
            <button class="btn btn-primary btn-small" id="btnGuardarConfig-${modulo}">Guardar</button>
            <span id="config-guardado-msg-${modulo}" class="cfg-ok">✓ Guardado</span>
          </div>
        </div>
      </div>

      ${incluirApariencia ? `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🎨 Apariencia (todo el sistema)</h3>
          <button class="btn btn-secondary btn-small" id="btnResetConfig-apariencia">Restaurar valores</button>
        </div>
        <div class="cfg-body">
          ${CAMPOS_APARIENCIA.map(c => _campoHtml('apariencia', c, aparienciaCfg[c.key])).join('')}
          <div class="cfg-acciones">
            <button class="btn btn-primary btn-small" id="btnGuardarConfig-apariencia">Guardar apariencia</button>
            <span id="config-guardado-msg-apariencia" class="cfg-ok">✓ Aplicado</span>
          </div>
        </div>
      </div>` : ''}
    </div>

    <!-- Las cuatro tarjetas de abajo van en rejilla de 2 columnas: cada una es
         corta, y una debajo de otra alargaban la página sin necesidad. -->
    <div class="cfg-grid2">
    <div class="card">
      <div class="card-header"><h3 class="card-title">🤝 CRM y catálogo web</h3></div>
      <div class="cfg-body">
        <div class="cfg-fila">
          <div class="cfg-fila-texto">
            <label>Configuración del CRM</label>
            <div class="cfg-hint">WhatsApp, precios públicos, IGV, semáforo de stock, cuentas bancarias y qué artículos se publican. El CRM es una página aparte que lee el stock real del ERP.</div>
          </div>
          <a class="btn btn-secondary btn-small" href="crm/panel.html#config" target="_blank" rel="noopener">Abrir configuración</a>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">🎬 Animación de carga (este navegador)</h3></div>
      <div class="cfg-body">
        <div class="cfg-fila">
          <div class="cfg-fila-texto">
            <label>Estilo: <strong>${_esCfg(estiloPorId(estiloActual()).nombre)}</strong></label>
            <div class="cfg-hint">Es lo que tapa la pantalla mientras corre un proceso largo — una importación masiva, por ejemplo — con el logo y el color de la empresa de trabajo. Hay ${ESTILOS_CARGA.length} estilos: ${ESTILOS_CARGA.map(e => _esCfg(e.nombre)).join(', ')}. La velocidad no se elige: la calcula el sistema según cuánto pese la carga.</div>
          </div>
          <button class="btn btn-secondary btn-small" onclick="window.abrirCatalogoAnimaciones()">Ver catálogo</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">🔌 APIs externas (todo el sistema)</h3></div>
      <div class="cfg-body">
        <div class="cfg-fila">
          <div class="cfg-fila-texto">
            <label>Consultas RUC/DNI/T.C. este mes (Decolecta)</label>
            <div class="cfg-hint">Decolecta es la fuente principal; si falla o se acaba la cuota, cae automáticamente a APIs.pe. Los T.C. ya consultados se guardan (tabla tipos_cambio) y no vuelven a consumir. Decolecta no expone un endpoint de cuota oficial — este conteo lo lleva el ERP.</div>
          </div>
          <div style="display:flex; flex-direction:column; align-items:flex-end; gap:6px;">
            <div id="decolecta-usage-${modulo}" style="min-width:180px; text-align:right; color:var(--text-secondary);">Cargando…</div>
            <button class="btn btn-secondary btn-small" onclick="import('./assets/js/shared/decolecta-historial.js?v=39').then(m => m.abrirHistorialDecolecta())">📜 Historial de consultas</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">🧹 Datos y caché</h3></div>
      <div class="cfg-body">
        <div class="cfg-fila">
          <div class="cfg-fila-texto">
            <label>Limpiar caché de reportes</label>
            <div class="cfg-hint">Fuerza a releer todo desde Supabase. Útil si ves cifras desactualizadas.</div>
          </div>
          <div><button class="btn btn-warning btn-small" id="btnLimpiarCache-${modulo}">Limpiar ahora</button></div>
        </div>
        <div class="cfg-fila">
          <div class="cfg-fila-texto">
            <label>Estado del caché</label>
            <div class="cfg-hint" id="cache-stats-${modulo}">—</div>
          </div>
        </div>
      </div>
    </div>
    </div>`

  _bindConfig(modulo, campos, opciones.onGuardar)
  campos.filter(c => c.tipo === 'cuentas-gasto').forEach(c =>
    import('./compras/cuenta-gasto-nueva.js?v=39').then(m => m.montarCuentasGastoConfig(`cfg-${modulo}-${c.key}`)).catch(e => console.warn('cuentas de gasto:', e)))
  campos.filter(c => c.tipo === 'tabla10').forEach(c =>
    import('./shared/tabla10-config.js?v=39').then(m => m.montarTabla10Config(`cfg-${modulo}-${c.key}`)).catch(e => console.warn('tabla 10:', e)))
  if (incluirApariencia) _bindConfig('apariencia', CAMPOS_APARIENCIA, () => aplicarApariencia())

  const btnCache = document.getElementById(`btnLimpiarCache-${modulo}`)
  if (btnCache) {
    btnCache.addEventListener('click', async () => {
      const { invalidarTodo } = await import('./data-cache.js?v=39')
      invalidarTodo()
      btnCache.textContent = '✓ Caché limpio'
      setTimeout(() => { btnCache.textContent = 'Limpiar ahora' }, 2000)
    })
  }
  import('./data-cache.js?v=39').then(({ estadisticasCache }) => {
    const el = document.getElementById(`cache-stats-${modulo}`)
    if (el) {
      const s = estadisticasCache()
      el.textContent = `${s.enMemoria} datasets en memoria · ${s.ratio}% de aciertos (${s.hits} hits / ${s.miss} consultas)`
    }
  }).catch(() => {})

  import('./supabase-data.js?v=39').then(({ getDecolectaUsoMesActual }) => getDecolectaUsoMesActual()).then(u => {
    const el = document.getElementById(`decolecta-usage-${modulo}`)
    if (!el) return
    const color = u.porcentaje >= 90 ? 'var(--color-danger)' : (u.porcentaje >= 70 ? 'var(--color-warning)' : 'var(--color-success)')
    const f = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('es-PE', { day: '2-digit', month: 'short' }) : ''
    el.innerHTML = `<strong style="color:${color};">${u.usadas} / ${u.limite}</strong> usadas · ${u.restantes} restantes`
      + (u.desde ? `<br><small>Ciclo ${f(u.desde)} – ${f(u.hasta)}${u.ahorradas ? ` · ${u.ahorradas} sin gastar (caché/contactos)` : ''}</small>` : ` (${u.periodo})`)
  }).catch(e => {
    const el = document.getElementById(`decolecta-usage-${modulo}`)
    if (el) el.textContent = 'No se pudo cargar el consumo.'
    console.warn('getDecolectaUsoMesActual:', e)
  })
}

function _bindConfig(modulo, campos, onGuardar) {
  campos.filter(c => c.tipo === 'range').forEach(c => {
    const el = document.getElementById(`cfg-${modulo}-${c.key}`)
    const out = document.getElementById(`cfg-${modulo}-${c.key}-out`)
    if (el && out) el.addEventListener('input', () => { out.textContent = el.value + '%' })
  })

  const btn = document.getElementById(`btnGuardarConfig-${modulo}`)
  if (btn) {
    btn.addEventListener('click', () => {
      const data = {}
      let errorLista = null
      campos.forEach(c => {
        if (c.tipo === 'separador') return
        if (c.tipo === 'cuentas-gasto' || c.tipo === 'tabla10') return
        if (c.tipo === 'lista-igv') {
          const r = _leerListaIGV(`cfg-${modulo}-${c.key}`)
          if (r.error) errorLista = r.error; else data[c.key] = r.lista
          return
        }
        const el = document.getElementById(`cfg-${modulo}-${c.key}`)
        if (!el) return
        if (c.tipo === 'checkbox') data[c.key] = el.checked
        else if (c.tipo === 'number' || c.tipo === 'range') data[c.key] = parseFloat(el.value) || 0
        else if (c.tipo === 'select') data[c.key] = isNaN(parseFloat(el.value)) ? el.value : parseFloat(el.value)
        else data[c.key] = el.value
      })
      if (errorLista) { alert(errorLista); return }
      guardarModuloConfig(modulo, data)
      if (data.tiposIGV) window.dispatchEvent(new CustomEvent('zv-igv-tipos-cambiado'))
      aplicarApariencia()
      const msg = document.getElementById(`config-guardado-msg-${modulo}`)
      if (msg) { msg.style.display = 'inline'; setTimeout(() => { msg.style.display = 'none' }, 2500) }
      if (typeof onGuardar === 'function') onGuardar(data)
    })
  }

  const reset = document.getElementById(`btnResetConfig-${modulo}`)
  if (reset) {
    reset.addEventListener('click', () => {
      if (!confirm(`¿Restaurar los valores por defecto de ${_titulo(modulo)}?`)) return
      restaurarDefaults(modulo)
      aplicarApariencia()
      location.reload()
    })
  }
}

function _titulo(m) {
  return ({ apariencia: 'Apariencia', inventario: 'Inventario', compras: 'Compras', ventas: 'Ventas',
            cobranzas: 'Cobranza y pagos', bancos: 'Bancos', contabilidad: 'Contabilidad',
            dashboard: 'Dashboard', perfil: 'Perfil' })[m] || m
}

// Aplica apariencia lo antes posible en cualquier página que importe este módulo.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', aplicarApariencia)
} else {
  aplicarApariencia()
}
