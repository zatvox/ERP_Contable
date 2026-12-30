// ============================================================================
// Genko · recetas de preguntas gerenciales (sin IA, sin tokens)
// ============================================================================
// Mismas fuentes y fórmulas que el Dashboard. Diferencia a propósito: las
// monedas NO se suman entre sí (S/ y US$ van separados).
import { supabase } from '../supabase-client.js?v=48'
import * as datos from '../supabase-data.js?v=48'
import { estaAnulado } from '../anulacion.js?v=48'
import { signoDocumento } from '../notas.js?v=48'
import { getModuloConfig } from '../config-modulo.js?v=48'
import { esc } from './formato.js?v=48'

const n2 = v => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const f = v => parseFloat(v) || 0
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const dia = s => s ? s.slice(0, 10).split('-').reverse().join('/') : '—'
const mas = (iso, d) => new Date(Date.parse(iso + 'T12:00:00Z') + d * 864e5).toISOString().slice(0, 10)
const SIM = { PEN: 'S/', USD: 'US$' }
const mon = x => x.moneda || 'PEN'
const url = (pag, p) => `${pag}.html${p ? '?' + new URLSearchParams(p) : ''}`
const abrir = (href, t) => `<div class="gk-enlaces"><a class="gk-enlace" href="${esc(href)}" target="_blank" rel="noopener"><em>${esc(t)}</em> ↗</a></div>`
const R = (html, chips = []) => ({ html, chips })
const fila = (a, b, sub) => `<div class="gk-fila gk-sub"><span>${esc(a)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><span>${b}</span></div>`
const caja = (titulo, total, filas = '') => `<div class="gk-dato"><div class="gk-fila"><span>${esc(titulo)}</span><b>${total}</b></div>${filas}</div>`
const pie = t => `<p><small>${esc(t || 'Empresa activa · al ' + dia(hoy()) + ' · monedas sin convertir.')}</small></p>`

// Suma por moneda → { PEN: x, USD: y }
const porMoneda = (lista, valor) => lista.reduce((o, x) => (o[mon(x)] = (o[mon(x)] || 0) + valor(x), o), {})
const texto = o => Object.keys(o).sort().map(m => `${SIM[m] || m} ${n2(o[m])}`).join(' · ') || 'S/ 0.00'

const saldoCxC = c => f(c.monto_total) + f(c.monto_notas_debito) - f(c.monto_notas_credito) - f(c.monto_cobrado) - f(c.monto_retenido) - f(c.monto_anticipo_aplicado)
const saldoCxP = c => f(c.monto_total) + f(c.monto_notas_debito) - f(c.monto_notas_credito) - f(c.monto_pagado) - f(c.monto_anticipo_aplicado)
const cxcAbiertas = async () => (await datos.getCuentasCobrar()).filter(c => !['cobrado', 'anulado'].includes(c.estado) && saldoCxC(c) > 0.01)
const cxpAbiertas = async () => (await datos.getCuentasPagar()).filter(c => !['pagado', 'anulado'].includes(c.estado) && saldoCxP(c) > 0.01)
const vencido = c => c.fecha_vencimiento && c.fecha_vencimiento < hoy()
const nombres = async () => { const m = new Map((await datos.getContacts()).map(c => [c.id, c.nombre || c.razon_social || `Contacto ${c.id}`])); return id => m.get(id) || 'Sin nombre' }

// Agrupa por contacto y moneda, de mayor a menor
function ranking(lista, valor, nom, max = 6) {
  const g = {}
  for (const x of lista) { const k = x.contact_id + '|' + mon(x); (g[k] ||= { id: x.contact_id, m: mon(x), v: 0, n: 0 }); g[k].v += valor(x); g[k].n++ }
  return Object.keys(porMoneda(lista, valor)).sort().map(m => {
    const filas = Object.values(g).filter(x => x.m === m).sort((a, b) => b.v - a.v)
    return caja(m === 'USD' ? 'En dólares' : 'En soles', `${SIM[m] || m} ${n2(filas.reduce((s, x) => s + x.v, 0))}`,
      filas.slice(0, max).map(x => fila(nom(x.id), `${SIM[m] || m} ${n2(x.v)}`, `${x.n} doc.`)).join('') + (filas.length > max ? `<small>y ${filas.length - max} más</small>` : ''))
  }).join('')
}

// ── Cobranzas y pagos ───────────────────────────────────────────────────────
async function porCobrar(soloVencido) {
  const [todas, nom] = await Promise.all([cxcAbiertas(), nombres()])
  const lista = soloVencido ? todas.filter(vencido) : todas
  const titulo = soloVencido ? 'Cobranza vencida' : 'Por cobrar'
  return R(`<h3>${titulo}</h3><p><b>${texto(porMoneda(lista, saldoCxC))}</b> en ${lista.length} documento(s)${soloVencido ? '' : `<br>Vencido: ${texto(porMoneda(todas.filter(vencido), saldoCxC))}`}</p>${ranking(lista, saldoCxC, nom)}${pie()}${abrir('cobranzas.html', 'Abrir Cobranzas')}`,
    [chip(soloVencido ? '¿Cuánto me deben?' : '¿Quién está vencido?'), chip('Vencimientos de la semana')])
}

async function deudaDe(id, nombre) {
  const lista = (await cxcAbiertas()).filter(c => c.contact_id === id).sort((a, b) => String(a.fecha_vencimiento).localeCompare(String(b.fecha_vencimiento)))
  if (!lista.length) return R(`<p><b>${esc(nombre)}</b> no tiene saldo por cobrar en la empresa activa.</p>`)
  return R(`<h3>${esc(nombre)}</h3><p>Debe <b>${texto(porMoneda(lista, saldoCxC))}</b></p>${caja(`${lista.length} documento(s)`, '', lista.slice(0, 10).map(c => fila(c.numero_comprobante || 'Sin número', `${SIM[mon(c)] || mon(c)} ${n2(saldoCxC(c))}`, `${vencido(c) ? '⚠ venció' : 'vence'} ${dia(c.fecha_vencimiento)}`)).join(''))}${pie()}${abrir('cobranzas.html', 'Abrir Cobranzas')}`)
}

// ── Confirmar el dato exacto ANTES de consultar ─────────────────────────────
const nombreDe = x => x.nombre || x.razon_social || `Contacto ${x.id}`
const docDe = x => x.nro_documento ? `${x.tipo_documento || (String(x.nro_documento).length === 11 ? 'RUC' : 'DOC')} ${x.nro_documento}` : 'sin documento'
const palabrasDe = v => norm(v).replace(/[^a-z0-9/#]+/g, ' ').split(' ').filter(w => w.length > 1 && !['el', 'la', 'de', 'del', 'al', 'hoy', 'cliente'].includes(w))

async function conCliente(quien, seguir) {
  const ws = palabrasDe(quien), contactos = await datos.getContacts()
  const c = ws.length ? contactos.filter(x => ws.every(p => norm(`${nombreDe(x)} ${x.nro_documento || ''}`).includes(p))) : []
  if (!c.length) return R('<p>No encontré ese contacto. Escribe parte del nombre o su RUC/DNI, por ejemplo: <b>cuánto me debe Pérez</b>.</p>')
  return R(`<p>Antes de consultar, confirma el contacto${c.length > 1 ? ` (<b>${c.length}</b> coincidencias)` : ''}:</p>${c.length > 8 ? '<p><small>Si no está, escribe más del nombre o el RUC.</small></p>' : ''}`,
    c.slice(0, 8).map(x => ({ t: `${nombreDe(x)} · ${docDe(x)}`, ancho: true, fn: () => seguir(x) })))
}

async function conItem(quien, seguir) {
  const items = await datos.getItems(), ws = _aux.palabras(quien)
  const c = ws.length ? items.filter(i => _aux.coincide(i, ws)) : []
  if (!c.length) return R('<p>No encontré ese producto. Escribe título, fibra y color, o su SKU.</p>')
  return R(`<p>Antes de consultar, confirma el producto${c.length > 1 ? ` (<b>${c.length}</b> coincidencias)` : ''}:</p>`,
    c.slice(0, 8).map(i => ({ t: `(${i.sku}) ${i.nombre}`, ancho: true, fn: () => seguir(i) })))
}

const deudaCliente = quien => conCliente(quien, x => deudaDe(x.id, `${nombreDe(x)} · ${docDe(x)}`))

async function ventasCliente(x, p) {
  const r = rango(p), l = (await ventasDe(r)).filter(v => v.contact_id === x.id)
  const filas = l.slice().sort((a, b) => String(b.fecha_emision).localeCompare(String(a.fecha_emision))).slice(0, 10)
    .map(v => fila(v.numero || 'Sin número', `${SIM[mon(v)] || mon(v)} ${n2(neto(v))}`, dia(v.fecha_emision))).join('')
  return R(`<h3>Ventas a ${esc(nombreDe(x))}</h3><p>${esc(docDe(x))} · ${PERIODOS[p]}<br><b>${texto(porMoneda(l, neto))}</b> en ${l.length} comprobante(s)</p>${filas ? caja('Comprobantes', '', filas) : ''}${pie(`Del ${dia(r[0])} al ${dia(r[1])} · con IGV.`)}${abrir('ventas.html', 'Abrir Ventas')}`,
    [...otrosPeriodos(p, q => ventasCliente(x, q)), { t: 'Su margen', fn: () => margen({ p, cliente: x }) }, { t: 'Cuánto me debe', fn: () => deudaDe(x.id, `${nombreDe(x)} · ${docDe(x)}`) }])
}

async function ventasItem(i, p) {
  const r = rango(p), [l, det] = await Promise.all([ventasDe(r), datos.getDetalleVentas()])
  const v = new Map(l.map(x => [x.id, x])), lineas = det.filter(d => d.item_id === i.id && v.has(d.venta_id))
    .map(d => ({ moneda: mon(v.get(d.venta_id)), cant: f(d.cantidad) * signoDocumento(v.get(d.venta_id).tipo_comprobante), monto: f(d.total_linea || d.subtotal) * signoDocumento(v.get(d.venta_id).tipo_comprobante) }))
  return R(`<h3>Ventas de (${esc(i.sku)}) ${esc(i.nombre)}</h3><p>${PERIODOS[p]}: <b>${n2(lineas.reduce((a, x) => a + x.cant, 0))} ${esc(i.unidad_medida || '')}</b> · ${texto(porMoneda(lineas, x => x.monto))}</p>${pie(`Del ${dia(r[0])} al ${dia(r[1])}.`)}${abrir(url('inventario', { gkTab: 'productos', gkQ: i.sku }), 'Ver el producto')}`,
    [...otrosPeriodos(p, q => ventasItem(i, q)), { t: 'Su margen', fn: () => margen({ p, item: i }) }])
}

// ── Margen bruto ────────────────────────────────────────────────────────────
// Contable (principal): base sin IGV − cantidad × costo del lote vendido (S/), igual que Ventas → Reportes.
// Comercial: misma regla que Stock por zona (importación: costo_comercial × T.C.; local: con IGV).
const POR = { producto: 'por producto', cliente: 'por cliente', documento: 'por comprobante' }
async function margen(o) {
  const { p = 'mes', base = 'contable', vista = null, cliente = null, item = null } = o
  const r = rango(p)
  const [todas, det, lotes, compras, items, nom] = await Promise.all([ventasDe(r), datos.getDetalleVentas(), datos.getLotes(), datos.getCompras(), datos.getItems(), nombres()])
  const lote = new Map(lotes.map(x => [x.id, x])), compra = new Map(compras.map(x => [x.id, x])), prod = new Map(items.map(x => [x.id, x]))
  const esNc = x => signoDocumento(x.tipo_comprobante) < 0
  const notas = todas.filter(x => esNc(x) && (!cliente || x.contact_id === cliente.id))
  const venta = new Map(todas.filter(x => !esNc(x) && (!cliente || x.contact_id === cliente.id)).map(x => [x.id, x]))
  let sinCosto = 0, sinComercial = 0
  const lineas = []
  for (const d of det) {
    const v = venta.get(d.venta_id)
    if (!v || (item && d.item_id !== item.id)) continue
    const cant = f(d.cantidad), l = lote.get(d.lote_id)
    const ingreso = f(d.subtotal || cant * f(d.precio_unitario)) * (mon(v) === 'USD' ? f(v.tipo_cambio) || 1 : 1)
    let cu = f(d.costo_unitario) || f(l?.costo_unitario)
    if (base === 'comercial' && l) {
      const cont = f(l.costo_unitario) || cu, co = compra.get(l.compra_id)
      if (l.carpeta_importacion_id || l.costo_carpeta_id || co?.tipo_compra === 'importacion') {
        if (f(l.costo_comercial) > 0) cu = f(l.costo_comercial) * (f(l.tipo_cambio) || f(co?.tipo_cambio) || 1)
        else { cu = cont; sinComercial++ }
      } else {
        const bi = f(co?.subtotal) || f(co?.base_imponible_gravada) + f(co?.base_imponible_no_gravada)
        cu = cont * (bi > 0 && f(co?.total) > 0 ? f(co.total) / bi : 1)
      }
    }
    if (!cu) { sinCosto++; continue }
    lineas.push({ v, d, ingreso, costo: cant * cu })
  }
  const suma = l => l.reduce((a, x) => ({ i: a.i + x.ingreso, c: a.c + x.costo }), { i: 0, c: 0 })
  const pct = t => t.i ? n2((t.i - t.c) / t.i * 100) + '%' : '—'
  const t = suma(lineas)
  const quien = cliente ? ` · ${nombreDe(cliente)}` : item ? ` · (${item.sku}) ${item.nombre}` : ''
  let detalle = ''
  if (vista) {
    const g = new Map()
    for (const x of lineas) {
      const k = vista === 'producto' ? x.d.item_id : vista === 'cliente' ? x.v.contact_id : x.v.id
      if (!g.has(k)) g.set(k, [])
      g.get(k).push(x)
    }
    const etiqueta = (k, l) => vista === 'producto' ? (prod.get(k) ? `(${prod.get(k).sku}) ${prod.get(k).nombre}` : `Ítem ${k}`) : vista === 'cliente' ? nom(k) : l[0].v.numero || `Venta ${k}`
    const filas = [...g].map(([k, l]) => ({ k, l, t: suma(l) })).sort((a, b) => (b.t.i - b.t.c) - (a.t.i - a.t.c))
    detalle = caja(`Detalle ${POR[vista]}`, '', filas.slice(0, 12).map(x => fila(etiqueta(x.k, x.l), `S/ ${n2(x.t.i - x.t.c)}`, `${pct(x.t)} · venta S/ ${n2(x.t.i)}`)).join('') + (filas.length > 12 ? `<small>y ${filas.length - 12} más en Ventas → Reportes</small>` : ''))
  }
  const avisos = [
    sinCosto ? `${sinCosto} línea(s) sin costo quedaron fuera del cálculo.` : '',
    sinComercial ? `${sinComercial} línea(s) importadas sin costo comercial usan el contable.` : '',
    notas.length ? `${notas.length} nota(s) de crédito por ${texto(porMoneda(notas, x => Math.abs(f(x.total))))} no están descontadas.` : ''
  ].filter(Boolean).map(a => `<p class="gk-aviso">⚠ ${esc(a)}</p>`).join('')
  const explica = base === 'contable'
    ? '<p><b>Sugerencia:</b> mira también el <b>costo comercial</b> (de gestión). Suma todo lo pagado para traer la mercadería (IGV, IPM, percepción y financieros), así que da un margen más prudente para fijar precios. El contable (NIC 2) solo incluye lo que forma parte del inventario.</p>'
    : '<p><small>Costo comercial: importados, el de la carpeta × T.C. del lote; locales, costo con IGV. Como la venta va sin IGV y este costo lo incluye, tómalo como un piso conservador.</small></p>'
  const ir = cambio => () => margen({ ...o, ...cambio })
  const chips = [
    { t: base === 'contable' ? 'Ver con costo comercial' : 'Ver con costo contable', fn: ir({ base: base === 'contable' ? 'comercial' : 'contable' }) },
    ...Object.keys(POR).filter(k => k !== vista && !(k === 'producto' && item) && !(k === 'cliente' && cliente)).map(k => ({ t: `Detalle ${POR[k]}`, fn: ir({ vista: k }) })),
    ...otrosPeriodos(p, q => margen({ ...o, p: q }))
  ]
  const cuerpo = lineas.length
    ? caja(`Margen bruto (costo ${base})`, `S/ ${n2(t.i - t.c)}`, fila('Venta sin IGV', `S/ ${n2(t.i)}`) + fila(`Costo ${base}`, `S/ ${n2(t.c)}`) + fila('% de margen', pct(t)))
    : '<p>No hay ventas con costo en el período. Prueba otro período.</p>'
  return R(`<h3>Margen ${PERIODOS[p]}${esc(quien)}</h3>${cuerpo}${detalle}${avisos}${lineas.length ? explica : ''}${pie(`Del ${dia(r[0])} al ${dia(r[1])} · en soles (ventas en US$ al T.C. de cada venta).`)}${abrir('ventas.html', 'Abrir Ventas → Reportes')}`, chips)
}

async function porPagar() {
  const [lista, nom] = await Promise.all([cxpAbiertas(), nombres()])
  return R(`<h3>Por pagar</h3><p><b>${texto(porMoneda(lista, saldoCxP))}</b> en ${lista.length} documento(s)<br>Vencido: ${texto(porMoneda(lista.filter(vencido), saldoCxP))}</p>${ranking(lista, saldoCxP, nom)}${pie()}${abrir('cobranzas.html', 'Abrir Cobranza y pagos')}`,
    [chip('Vencimientos de la semana'), chip('Saldo en bancos')])
}

async function vencimientos() {
  const [cc, cp, nom] = await Promise.all([cxcAbiertas(), cxpAbiertas(), nombres()])
  const desde = hoy(), hasta = mas(desde, 7)
  const sem = l => l.filter(c => c.fecha_vencimiento >= desde && c.fecha_vencimiento <= hasta).sort((a, b) => a.fecha_vencimiento.localeCompare(b.fecha_vencimiento))
  const bloque = (t, l, s) => caja(t, texto(porMoneda(l, s)), l.slice(0, 8).map(c => fila(nom(c.contact_id), `${SIM[mon(c)] || mon(c)} ${n2(s(c))}`, dia(c.fecha_vencimiento))).join(''))
  return R(`<h3>Vence del ${dia(desde)} al ${dia(hasta)}</h3>${bloque('Me pagan', sem(cc), saldoCxC)}${bloque('Debo pagar', sem(cp), saldoCxP)}${pie()}${abrir('cobranzas.html', 'Abrir Cobranza y pagos')}`, [chip('¿Quién está vencido?')])
}

async function bancos() {
  const l = await datos.getBancos(), saldo = b => f(b.saldo_actual ?? b.saldo_inicial)
  const bloques = Object.keys(porMoneda(l, saldo)).sort().map(m => caja(m === 'USD' ? 'Dólares' : 'Soles', `${SIM[m] || m} ${n2(porMoneda(l, saldo)[m])}`,
    l.filter(b => mon(b) === m).sort((a, b) => saldo(b) - saldo(a)).map(b => fila(b.nombre, `${saldo(b) < 0 ? '⚠ ' : ''}${SIM[m] || m} ${n2(saldo(b))}`)).join(''))).join('')
  return R(`<h3>Saldo en bancos y cajas</h3><p><b>${texto(porMoneda(l, saldo))}</b></p>${bloques}${pie('Saldo registrado en el ERP (no es el extracto del banco).')}${abrir(url('bancos', { gkTab: 'cuentas-banco' }), 'Abrir Bancos')}`, [chip('¿Cuánto debo?')])
}

// ── Períodos ────────────────────────────────────────────────────────────────
const PERIODOS = { hoy: 'hoy', ayer: 'ayer', semana: 'últimos 7 días', mes: 'este mes', anterior: 'mes pasado', anio: 'este año' }
function rango(p) {
  const h = hoy(), mes = h.slice(0, 7)
  if (p === 'hoy') return [h, h]
  if (p === 'ayer') return [mas(h, -1), mas(h, -1)]
  if (p === 'semana') return [mas(h, -6), h]
  if (p === 'anterior') { const fin = mas(mes + '-01', -1); return [fin.slice(0, 7) + '-01', fin] }
  if (p === 'anio') return [h.slice(0, 4) + '-01-01', h]
  return [mes + '-01', h]
}
const periodoEn = t => /\bhoy\b|del dia/.test(t) ? 'hoy' : /\bayer\b/.test(t) ? 'ayer' : /semana/.test(t) ? 'semana' : /mes pasado|mes anterior/.test(t) ? 'anterior' : /\bano\b|anual/.test(t) ? 'anio' : 'mes'
const otrosPeriodos = (p, fn) => ['hoy', 'semana', 'mes', 'anterior', 'anio'].filter(x => x !== p).map(x => ({ t: PERIODOS[x], fn: () => fn(x) }))
const enRango = (fecha, [a, b]) => { const d = String(fecha || '').slice(0, 10); return d >= a && d <= b }

async function movimientos(tipo, p) {
  const cobro = tipo === 'cobros'
  const [todos, nom] = await Promise.all([cobro ? datos.getCobros() : datos.getPagosProveedores(), nombres()])
  const r = rango(p), l = todos.filter(x => enRango(x.fecha, r))
  return R(`<h3>${cobro ? 'Cobrado' : 'Pagado'} ${PERIODOS[p]}</h3><p><b>${texto(porMoneda(l, x => f(x.monto)))}</b> en ${l.length} ${cobro ? 'cobro(s)' : 'pago(s)'}</p>${pie(`Del ${dia(r[0])} al ${dia(r[1])}.`)}${abrir('cobranzas.html', 'Abrir Cobranza y pagos')}`, otrosPeriodos(p, x => movimientos(tipo, x)))
}

const ventasDe = async r => (await datos.getVentas()).filter(v => v.estado !== 'anulada' && !estaAnulado(v) && enRango(v.fecha_emision, r))
const neto = v => f(v.total) * signoDocumento(v.tipo_comprobante)

async function ventas(p) {
  const r = rango(p), l = await ventasDe(r)
  return R(`<h3>Ventas ${PERIODOS[p]}</h3><p><b>${texto(porMoneda(l, neto))}</b> en ${l.length} comprobante(s)</p>${pie(`Del ${dia(r[0])} al ${dia(r[1])} · con IGV · notas de crédito restadas · sin anuladas.`)}${abrir('ventas.html', 'Abrir Ventas')}`,
    [...otrosPeriodos(p, ventas), chip('Mejores clientes'), chip('Productos más vendidos')])
}

async function topClientes(p) {
  const r = rango(p), [l, nom] = await Promise.all([ventasDe(r), nombres()])
  return R(`<h3>Mejores clientes, ${PERIODOS[p]}</h3>${l.length ? ranking(l, neto, nom) : '<p>Sin ventas en el período.</p>'}${pie(`Del ${dia(r[0])} al ${dia(r[1])}.`)}${abrir('ventas.html', 'Abrir Ventas')}`, otrosPeriodos(p, topClientes))
}

async function topProductos(p) {
  const r = rango(p)
  const [l, det, items] = await Promise.all([ventasDe(r), datos.getDetalleVentas(), datos.getItems()])
  const moneda = new Map(l.map(v => [v.id, mon(v)])), nom = new Map(items.map(i => [i.id, i.nombre])), g = {}
  for (const d of det) { const m = moneda.get(d.venta_id); if (!m) continue; const k = d.item_id + '|' + m; (g[k] ||= { id: d.item_id, m, v: 0, c: 0 }); g[k].v += f(d.total_linea || d.subtotal); g[k].c += f(d.cantidad) }
  const bloques = [...new Set(Object.values(g).map(x => x.m))].sort().map(m => caja(m === 'USD' ? 'En dólares' : 'En soles', '',
    Object.values(g).filter(x => x.m === m).sort((a, b) => b.v - a.v).slice(0, 8).map(x => fila(nom.get(x.id) || `Ítem ${x.id}`, `${SIM[m] || m} ${n2(x.v)}`, `cantidad ${n2(x.c)}`)).join(''))).join('')
  return R(`<h3>Productos más vendidos, ${PERIODOS[p]}</h3>${bloques || '<p>Sin ventas en el período.</p>'}${pie(`Del ${dia(r[0])} al ${dia(r[1])}.`)}${abrir('ventas.html', 'Abrir Ventas')}`, otrosPeriodos(p, topProductos))
}

// ── Inventario ──────────────────────────────────────────────────────────────
async function stockPorItem() {
  const [su, lotes, items] = await Promise.all([datos.getStockUbicaciones(), datos.getLotes(), datos.getItems()])
  const lote = new Map(lotes.map(l => [l.id, l])), s = {}
  for (const x of su) { const l = lote.get(x.lote_id); if (!l) continue; (s[l.item_id] ||= { cant: 0, valor: 0 }); s[l.item_id].cant += f(x.cantidad); s[l.item_id].valor += f(x.cantidad) * f(l.costo_unitario) }
  return { s, items: new Map(items.map(i => [i.id, i])) }
}

async function stockBajo() {
  const { s, items } = await stockPorItem(), umbral = f(getModuloConfig('inventario').stockCritico) || 5
  const l = Object.entries(s).map(([id, x]) => ({ i: items.get(+id), ...x })).filter(x => x.i && x.cant > 0.001 && x.cant <= umbral).sort((a, b) => a.cant - b.cant)
  return R(`<h3>Stock bajo</h3>${l.length ? caja(`${l.length} producto(s) con ${umbral} o menos`, '', l.slice(0, 12).map(x => fila(x.i.nombre, `${n2(x.cant)} ${esc(x.i.unidad_medida || '')}`, x.i.sku)).join('')) : `<p>Ningún producto con ${umbral} o menos.</p>`}${pie('Umbral configurado en Inventario; no incluye productos en cero.')}${abrir(url('inventario', { gkTab: 'resumen' }), 'Abrir Resumen Stock')}`)
}

async function sinRotacion(dias = 90) {
  const [{ s, items }, v, det] = await Promise.all([stockPorItem(), datos.getVentas(), datos.getDetalleVentas()])
  const fecha = new Map(v.filter(x => x.estado !== 'anulada' && !estaAnulado(x)).map(x => [x.id, String(x.fecha_emision).slice(0, 10)])), ult = {}
  for (const d of det) { const fe = fecha.get(d.venta_id); if (fe && !(ult[d.item_id] >= fe)) ult[d.item_id] = fe }
  const corte = mas(hoy(), -dias)
  const l = Object.entries(s).map(([id, x]) => ({ i: items.get(+id), u: ult[id], ...x })).filter(x => x.i && x.cant > 0.001 && !(x.u >= corte)).sort((a, b) => b.valor - a.valor)
  return R(`<h3>Sin venta en ${dias} días</h3><p><b>${l.length}</b> producto(s) con stock, valor <b>S/ ${n2(l.reduce((a, x) => a + x.valor, 0))}</b></p>${caja('Los de mayor valor', '', l.slice(0, 10).map(x => fila(x.i.nombre, `S/ ${n2(x.valor)}`, x.u ? 'última venta ' + dia(x.u) : 'sin ventas registradas')).join(''))}${pie('Valor al costo vigente. Un producto recién ingresado también aparece.')}${abrir(url('inventario', { gkTab: 'resumen' }), 'Abrir Resumen Stock')}`,
    [30, 90, 180].filter(d => d !== dias).map(d => ({ t: `${d} días`, fn: () => sinRotacion(d) })))
}

// ── Importaciones ───────────────────────────────────────────────────────────
async function carpetas() {
  const [c, bl, nom] = await Promise.all([supabase.from('carpetas_importacion').select('*').order('id', { ascending: false }), supabase.from('bill_of_ladings').select('*'), nombres()])
  if (c.error) throw new Error(c.error.message)
  const l = (c.data || []).filter(x => x.estado !== 'anulada' && x.estado !== 'cerrada' && !x.cerrada_at)
  const filas = l.map(x => {
    const b = (bl.data || []).find(y => y.carpeta_importacion_id === x.id)
    const llega = b?.fecha_llegada ? 'llegó ' + dia(b.fecha_llegada) : b?.fecha_eta ? 'ETA ' + dia(b.fecha_eta) : 'sin ETA'
    return `<div class="gk-dato"><div class="gk-fila"><span>${esc(x.descripcion || x.numero_carpeta)}</span></div><small>${esc(nom(x.proveedor_id))} · ${esc(x.estado || '')} · ${llega}${f(x.cif_total_usd) ? ' · CIF US$ ' + n2(x.cif_total_usd) : ''}</small>${abrir(url('costeo-importaciones', { carpeta: x.id }), 'Ver carpeta ' + x.numero_carpeta)}</div>`
  }).join('')
  return R(`<h3>Importaciones abiertas (${l.length})</h3>${filas || '<p>No hay carpetas abiertas.</p>'}${pie('Lo pendiente de pago se ve en la línea de tiempo de cada carpeta.')}`)
}

// ── Resumen del día ─────────────────────────────────────────────────────────
async function resumen() {
  const h = rango('hoy'), m = rango('mes')
  const [vh, vm, cob, pag, cc, cp, bk] = await Promise.all([ventasDe(h), ventasDe(m), datos.getCobros(), datos.getPagosProveedores(), cxcAbiertas(), cxpAbiertas(), datos.getBancos()])
  const t = (l, v) => texto(porMoneda(l, v)), monto = x => f(x.monto)
  const linea = (a, b) => fila(a, b)
  return R(`<h3>Resumen al ${dia(hoy())}</h3>${caja('Hoy', '', linea('Ventas', t(vh, neto)) + linea('Cobrado', t(cob.filter(x => enRango(x.fecha, h)), monto)) + linea('Pagado', t(pag.filter(x => enRango(x.fecha, h)), monto)))}
    ${caja('Este mes', '', linea('Ventas', t(vm, neto)) + linea('Cobrado', t(cob.filter(x => enRango(x.fecha, m)), monto)))}
    ${caja('Posición', '', linea('En bancos', t(bk, b => f(b.saldo_actual ?? b.saldo_inicial))) + linea('Por cobrar', t(cc, saldoCxC)) + linea('· vencido', t(cc.filter(vencido), saldoCxC)) + linea('Por pagar', t(cp, saldoCxP)) + linea('· vencido', t(cp.filter(vencido), saldoCxP)))}${pie()}${abrir('dashboard.html', 'Abrir Dashboard')}`,
    [chip('¿Quién está vencido?'), chip('Vencimientos de la semana'), chip('Stock valorizado')])
}

// ── Reconocer la pregunta ───────────────────────────────────────────────────
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
// Un chip vuelve a pasar por el reconocedor (o por consultas, si es de stock)
let _todo = null, _aux = null
export const conectar = (fn, aux) => { _todo = fn; _aux = aux }
const chip = t => ({ t, fn: () => _todo(t) })

export function receta(pregunta) {
  const t = norm(pregunta).replace(/[¿?¡!.,]/g, ' ').replace(/\s+/g, ' ').trim()
  if (/resumen (del dia|de hoy|gerencial|diario)|como vamos/.test(t)) return resumen
  if (/\b(como (se|hago|registro|puedo|anulo|creo)|por que|error|registrar|anular|no (me )?(sale|aparece|deja))\b/.test(t)) return null
  const producto = /\b\d{1,3}\/\d+\b/.test(t), p = periodoEn(t)
  if (/margen|utilidad|ganancia|rentabil|cuanto (gane|ganamos)/.test(t)) {
    // Con cliente o producto en la frase, lo interpreta la IA y aquí se confirma
    if (producto || /\b(a|al|con|de)\s+(?!este|esta|la|el|los|las|hoy|ayer|ventas?|gestion|ganancia)[a-z]{3,}/.test(t.replace(/margen de (ganancia|utilidad)/, 'margen'))) return null
    return () => margen({ p, base: /comercial|gestion/.test(t) ? 'comercial' : 'contable', vista: /por producto/.test(t) ? 'producto' : /por cliente/.test(t) ? 'cliente' : null })
  }
  if (/mejores clientes|top clientes|quien(es)? (me )?(mas )?compra/.test(t)) return () => topClientes(p)
  if (/mas vendid|top productos|que se vende mas/.test(t)) return () => topProductos(p)
  if (/stock (bajo|critico|minimo)|por agotar|se (esta )?(acaba|agota)/.test(t)) return stockBajo
  if (/rotacion|no se vende|sin (vender|venta|movimiento)|estancad|parado/.test(t)) return () => sinRotacion(90)
  if (/(carpetas?|importacion(es)?)\b.*(estado|abiert|etapa|van|curso|pendiente|llega)|(estado|etapa).*(carpeta|importacion)|cuando llega/.test(t)) return carpetas
  if (/vencimientos|que vence|vence (esta|la) semana/.test(t)) return vencimientos
  if (/vencid|moros/.test(t)) return () => porCobrar(true)
  if (/me deben|por cobrar|cartera|deuda de (los |mis )?clientes/.test(t)) return () => porCobrar(false)
  const cli = t.match(/(?:cuanto (?:me )?debe\b|deuda de\b)\s*(?:el cliente |la cliente )?(.*)/)
  if (cli && !/banco|proveedor/.test(cli[1])) return () => deudaCliente(cli[1])
  if (/cuanto (le )?(debo|debemos)|por pagar|deuda con proveedores|que debo/.test(t)) return porPagar
  if (/\bbancos?\b|cuentas bancarias|saldo (en|de) caja|cuanta plata (hay|tengo)|disponible/.test(t)) return bancos
  if (/cuanto (se )?(he |hemos )?cobr|cobrado|cobranza (de |del )?(hoy|ayer|semana|mes)/.test(t)) return () => movimientos('cobros', p)
  if (/cuanto (se )?(he |hemos )?pag(ue|amos|ado|o)\b|pagos (de |del )?(hoy|ayer|semana|mes)/.test(t)) return () => movimientos('pagos', p)
  const vc = t.match(/(?:cuanto (?:le )?(?:vendi|vendimos|he vendido|hemos vendido) a|ventas (?:a|al)) (?!la semana|la fecha)(.+)/)
  if (vc) { const quien = vc[1].replace(/\b(hoy|ayer|esta semana|este mes|el mes pasado|este ano)\b/g, ''); return () => conCliente(quien, x => ventasCliente(x, p)) }
  if (!producto && /cuanto (se )?(he |hemos )?(vend|vendi)|ventas (de |del |de la |este )?(hoy|ayer|semana|mes|ano|dia)|vendimos|como van las ventas/.test(t)) return () => ventas(p)
  return null
}

const DIRECTAS = { resumen, por_cobrar: () => porCobrar(false), vencido: () => porCobrar(true), por_pagar: porPagar, vencimientos, bancos, stock_bajo: stockBajo, carpetas }
export function ejecutarPlan(plan) {
  const p = PERIODOS[plan.periodo] ? plan.periodo : 'mes', base = plan.costo === 'comercial' ? 'comercial' : 'contable'
  const vista = POR[plan.detalle] ? plan.detalle : null, cli = String(plan.cliente || ''), prod = String(plan.producto || '')
  switch (plan.intencion) {
    case 'deuda_cliente': return deudaCliente(cli)
    case 'ventas': return cli ? conCliente(cli, x => ventasCliente(x, p)) : prod ? conItem(prod, i => ventasItem(i, p)) : ventas(p)
    case 'margen': return cli ? conCliente(cli, x => margen({ p, base, vista, cliente: x })) : prod ? conItem(prod, i => margen({ p, base, vista, item: i })) : margen({ p, base, vista })
    case 'cobros': return movimientos('cobros', p)
    case 'pagos': return movimientos('pagos', p)
    case 'top_clientes': return topClientes(p)
    case 'top_productos': return topProductos(p)
    case 'sin_rotacion': return sinRotacion(90)
    default: return DIRECTAS[plan.intencion]?.() ?? null
  }
}
