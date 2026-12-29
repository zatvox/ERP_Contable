// ============================================================================
// compras/cuenta-gasto-nueva.js — Crear una CUENTA DE GASTO (clase 6) sin salir de Compras
// ============================================================================
// Entradas:
//   · selector "Cuenta de gasto" del modal de servicio → opción "+ Nueva cuenta de gasto"
//   · Compras → Configuración → "Cuentas de gasto" → botón "Nueva cuenta de gasto"
//
// REGLAS (PCGE Perú / buenas prácticas, acordadas con Luis 2026-11-23):
//   · La cuenta CUELGA de un grupo oficial (632 Asesoría, 635 Alquileres…): el
//     código debe empezar con el código del grupo; el sistema sugiere el
//     siguiente libre siguiendo el patrón de las cuentas hermanas (misma longitud).
//   · Hereda de una cuenta hermana: tipo, categoría, nivel, subgrupo, naturaleza
//     deudora (así los reportes la clasifican igual que sus vecinas).
//   · SOLO PEN: los libros se llevan en soles; el gasto en USD se convierte con
//     el T.C. del día. Los pares PEN/USD son para cuentas monetarias (caja, bancos, CxP).
//   · BLOQUEADO crear en 60 (compras), 61 (variación de existencias) y 69 (costo de
//     ventas): las alimentan inventario y costeo; crearlas a mano descuadra el costo.
//   · 609 (costos vinculados a compras: flete, seguro, derechos) se permite con aviso:
//     normalmente va al costo del inventario vía costeo de importaciones (NIC 2).
//   · El plan de cuentas es POR EMPRESA desde el SQL 195 (C0): la cuenta nueva
//     nace SOLO en la empresa de trabajo del switch. Se desactiva, no se borra.
//     La RLS `mx_tenant_iso` exige `empresa_id` dentro de las empresas del
//     usuario: una fila sin empresa_id es RECHAZADA por la base. Por eso aquí
//     la empresa se sella explícitamente y, si no hay, ni se intenta guardar.
//
// NOTA PARA LA SESIÓN DE CONTABILIDAD: estas cuentas nacen con saldo 0; el mapeo
// concepto→cuenta de los asientos de compra de servicio sale del código elegido
// en csCuentaGasto.
// ============================================================================

import { getAccountsDeEmpresa } from '../supabase-data.js?v=37'
import { insert, ultimoErrorInsert, empresaTrabajoCtx } from '../supabase-client.js?v=37'
import { nombreEmpresa } from '../empresa.js?v=37'
import { showToast } from '../helpers.js?v=37'
import { refrescarBuscador } from '../buscador-select.js?v=37'
import { _escCompras as esc } from './buscadores.js?v=37'

// Grupos oficiales (PCGE) ofrecidos. Los de 60/61/69 NO están (bloqueados).
// ── Catálogo de grupos del PCGE (3 dígitos), por elemento ──────────────────
// 2026-12-11: antes solo estaban los de la clase 6. Un comprobante no siempre
// va a gasto, así que ahora se puede crear la cuenta en cualquier elemento.
// `aviso` sale como nota al elegir el grupo; `bloqueado` lo deja fuera de la
// lista porque esas cuentas las alimenta otro módulo y crearlas a mano
// descuadra el costo.
const ELEMENTOS = [
  ['1', 'Activo disponible y exigible'],
  ['2', 'Activo realizable'],
  ['3', 'Activo inmovilizado'],
  ['4', 'Pasivo'],
  ['5', 'Patrimonio'],
  ['6', 'Gastos por naturaleza'],
  ['7', 'Ingresos'],
  ['8', 'Saldos intermediarios de gestión'],
  ['9', 'Contabilidad analítica de explotación']
]

const GRUPOS = [
  // ── Elemento 1 · Activo disponible y exigible ────────────────────────────
  { cod: '101', nombre: 'Caja' },
  { cod: '104', nombre: 'Cuentas corrientes en instituciones financieras' },
  { cod: '105', nombre: 'Organismos financieros — cuentas transitorias' },
  { cod: '106', nombre: 'Depósitos en instituciones financieras' },
  { cod: '107', nombre: 'Fondos sujetos a restricción (detracciones, garantías)' },
  { cod: '121', nombre: 'Facturas, boletas y otros comprobantes por cobrar' },
  { cod: '122', nombre: 'Anticipos de clientes' },
  { cod: '123', nombre: 'Letras por cobrar' },
  { cod: '141', nombre: 'Cuentas por cobrar al personal' },
  { cod: '142', nombre: 'Cuentas por cobrar a accionistas y directores' },
  { cod: '161', nombre: 'Préstamos a terceros' },
  { cod: '162', nombre: 'Reclamaciones a terceros' },
  { cod: '167', nombre: 'Tributos por acreditar (IGV e Impuesto a la Renta)' },
  { cod: '168', nombre: 'Otras cuentas por cobrar diversas' },
  { cod: '181', nombre: 'Servicios y otros contratados por anticipado' },
  { cod: '191', nombre: 'Estimación de cuentas de cobranza dudosa' },
  // ── Elemento 2 · Activo realizable ───────────────────────────────────────
  { cod: '201', nombre: 'Mercaderías', bloqueado: 'El stock de mercadería lo mueven Inventario y el costeo. Crear la cuenta a mano descuadra el costo.' },
  { cod: '251', nombre: 'Materiales auxiliares' },
  { cod: '252', nombre: 'Suministros (combustibles, repuestos, envases)' },
  { cod: '281', nombre: 'Mercaderías por recibir / existencias en tránsito' },
  // ── Elemento 3 · Activo inmovilizado ─────────────────────────────────────
  { cod: '331', nombre: 'Terrenos' },
  { cod: '332', nombre: 'Edificaciones' },
  { cod: '333', nombre: 'Maquinaria y equipo de explotación' },
  { cod: '334', nombre: 'Unidades de transporte' },
  { cod: '335', nombre: 'Muebles y enseres' },
  { cod: '336', nombre: 'Equipos diversos (cómputo, comunicación)' },
  { cod: '337', nombre: 'Herramientas y unidades de reemplazo' },
  { cod: '343', nombre: 'Programas de computadora (software)' },
  { cod: '349', nombre: 'Otros activos intangibles' },
  { cod: '373', nombre: 'Intereses diferidos (letras, financiamiento)' },
  { cod: '391', nombre: 'Depreciación acumulada' },
  // ── Elemento 4 · Pasivo ──────────────────────────────────────────────────
  { cod: '401', nombre: 'Gobierno central (IGV, Renta, ITAN)' },
  { cod: '403', nombre: 'Instituciones públicas (EsSalud, ONP, SENATI)' },
  { cod: '411', nombre: 'Remuneraciones por pagar' },
  { cod: '413', nombre: 'Participaciones de los trabajadores por pagar' },
  { cod: '415', nombre: 'Beneficios sociales de los trabajadores por pagar (CTS)' },
  { cod: '417', nombre: 'Administradoras de fondos de pensiones (AFP)' },
  { cod: '421', nombre: 'Facturas, boletas y otros comprobantes por pagar' },
  { cod: '422', nombre: 'Anticipos a proveedores' },
  { cod: '423', nombre: 'Letras por pagar' },
  { cod: '424', nombre: 'Honorarios por pagar' },
  { cod: '441', nombre: 'Accionistas — préstamos' },
  { cod: '451', nombre: 'Préstamos de instituciones financieras' },
  { cod: '452', nombre: 'Contratos de arrendamiento financiero' },
  { cod: '455', nombre: 'Costos de financiación por pagar' },
  { cod: '465', nombre: 'Pasivos por compra de activo inmovilizado' },
  { cod: '469', nombre: 'Otras cuentas por pagar diversas' },
  { cod: '471', nombre: 'Anticipos recibidos' },
  { cod: '489', nombre: 'Otras provisiones' },
  // ── Elemento 5 · Patrimonio ──────────────────────────────────────────────
  { cod: '501', nombre: 'Capital social' },
  { cod: '522', nombre: 'Capital adicional — aportes de socios' },
  { cod: '582', nombre: 'Reserva legal' },
  { cod: '591', nombre: 'Utilidades no distribuidas' },
  { cod: '592', nombre: 'Pérdidas acumuladas' },
  // ── Elemento 6 · Gastos por naturaleza ───────────────────────────────────
  { cod: '601', nombre: 'Compras de mercaderías', bloqueado: 'Las compras de mercadería las registra el módulo de Compras con su costeo.' },
  { cod: '609', nombre: 'Costos vinculados con las compras', aviso: 'Flete, seguro y derechos de aduana de una compra de mercadería son costo del inventario (NIC 2), no gasto: normalmente se cargan por el costeo de importaciones. Crea aquí solo si tu contador lo indica.' },
  { cod: '611', nombre: 'Variación de existencias', bloqueado: 'La variación de existencias la calcula el costeo de inventario.' },
  { cod: '621', nombre: 'Remuneraciones' },
  { cod: '622', nombre: 'Otras remuneraciones' },
  { cod: '627', nombre: 'Seguridad, previsión social y otras contribuciones' },
  { cod: '629', nombre: 'Beneficios sociales de los trabajadores (CTS)' },
  { cod: '631', nombre: 'Transporte, correos y gastos de viaje' },
  { cod: '632', nombre: 'Asesoría y consultoría' },
  { cod: '633', nombre: 'Producción encargada a terceros' },
  { cod: '634', nombre: 'Mantenimiento y reparaciones' },
  { cod: '635', nombre: 'Alquileres' },
  { cod: '636', nombre: 'Servicios básicos (luz, agua, internet, teléfono)' },
  { cod: '637', nombre: 'Publicidad, publicaciones y relaciones públicas' },
  { cod: '638', nombre: 'Servicios de contratistas' },
  { cod: '639', nombre: 'Otros servicios prestados por terceros' },
  { cod: '641', nombre: 'Tributos — gobierno central' },
  { cod: '643', nombre: 'Tributos — gobierno local' },
  { cod: '651', nombre: 'Seguros' },
  { cod: '652', nombre: 'Regalías' },
  { cod: '653', nombre: 'Suscripciones' },
  { cod: '654', nombre: 'Licencias y derechos de vigencia' },
  { cod: '655', nombre: 'Costo neto de enajenación de activos / activos menores' },
  { cod: '656', nombre: 'Suministros' },
  { cod: '658', nombre: 'Gestión medioambiental' },
  { cod: '659', nombre: 'Otras cargas de gestión' },
  { cod: '671', nombre: 'Gastos en operaciones de endeudamiento y otros' },
  { cod: '673', nombre: 'Intereses por préstamos y otras obligaciones' },
  { cod: '675', nombre: 'Descuentos concedidos por pronto pago' },
  { cod: '676', nombre: 'Diferencia de cambio — pérdida' },
  { cod: '679', nombre: 'Otros gastos financieros (comisiones bancarias)' },
  { cod: '681', nombre: 'Depreciación del ejercicio' },
  { cod: '684', nombre: 'Valuación de activos — estimación de cobranza dudosa' },
  { cod: '686', nombre: 'Otras provisiones de gestión' },
  { cod: '691', nombre: 'Costo de ventas — mercaderías', bloqueado: 'El costo de ventas lo genera la guía de despacho con el costo del lote.' },
  // ── Elemento 7 · Ingresos ────────────────────────────────────────────────
  { cod: '701', nombre: 'Venta de mercaderías' },
  { cod: '704', nombre: 'Prestación de servicios' },
  { cod: '707', nombre: 'Descuentos, rebajas y bonificaciones concedidos' },
  { cod: '731', nombre: 'Descuentos y bonificaciones obtenidos' },
  { cod: '751', nombre: 'Servicios en beneficio del personal' },
  { cod: '754', nombre: 'Alquileres ganados' },
  { cod: '755', nombre: 'Recuperación de cuentas de cobranza dudosa' },
  { cod: '759', nombre: 'Otros ingresos de gestión' },
  { cod: '772', nombre: 'Rendimientos ganados (intereses por letras)' },
  { cod: '775', nombre: 'Descuentos obtenidos por pronto pago' },
  { cod: '776', nombre: 'Diferencia de cambio — ganancia' },
  { cod: '779', nombre: 'Otros ingresos financieros' },
  // ── Elemento 8 · Saldos intermediarios ───────────────────────────────────
  { cod: '881', nombre: 'Impuesto a la renta — corriente' },
  { cod: '882', nombre: 'Impuesto a la renta — diferido' },
  // ── Elemento 9 · Contabilidad analítica ──────────────────────────────────
  { cod: '911', nombre: 'Costos por distribuir' },
  { cod: '921', nombre: 'Costo de servicios' },
  { cod: '941', nombre: 'Gastos de administración' },
  { cod: '951', nombre: 'Gastos de ventas' },
  { cod: '971', nombre: 'Gastos financieros' }
].filter(g => !g.bloqueado)

/** Naturaleza y clasificación que corresponde al elemento del código. */
const POR_ELEMENTO = {
  '1': ['Activo', 'Balance', 'deudor'], '2': ['Activo', 'Balance', 'deudor'],
  '3': ['Activo', 'Balance', 'deudor'], '4': ['Pasivo', 'Balance', 'acreedor'],
  '5': ['Patrimonio', 'Balance', 'acreedor'], '6': ['Gastos', 'Resultado', 'deudor'],
  '7': ['Ingresos', 'Resultado', 'acreedor'], '8': ['Resultado', 'Resultado', 'acreedor'],
  '9': ['Orden', 'Orden', 'deudor']
}
const nombreElemento = c => (ELEMENTOS.find(e => e[0] === String(c)[0]) || [, ''])[1]

const norm = t => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim()
const esClase6 = a => String(a.codigo || '').trim().startsWith('6')

function _masFrecuente(arr, def) {
  const c = {}; arr.forEach(x => { c[x] = (c[x] || 0) + 1 })
  const k = Object.entries(c).sort((a, b) => b[1] - a[1])[0]
  return k ? Number(k[0]) : def
}

/** Propone el siguiente código libre bajo `grupo`, con la longitud de las cuentas hermanas. */
export function sugerirCodigoCuentaGasto(grupo, cuentas) {
  const codigos = cuentas.map(a => String(a.codigo).trim())
  const hijas = codigos.filter(c => c.startsWith(grupo) && c !== grupo)
  const largo = hijas.length ? _masFrecuente(hijas.map(c => c.length), 6)
                             : _masFrecuente(codigos.filter(c => c.startsWith('6') && c.length >= 6).map(c => c.length), 6)
  const mismas = hijas.filter(c => c.length === largo).map(c => BigInt(c))
  let n = mismas.length ? mismas.reduce((m, x) => (x > m ? x : m)) + 1n : BigInt(grupo + '1'.repeat(Math.max(largo - grupo.length, 1)))
  const usados = new Set(codigos)
  while (usados.has(String(n))) n += 1n
  const cod = String(n)
  return cod.startsWith(grupo) && cod.length === largo ? cod : ''   // '' = se agotó la serie: escribir a mano
}

/**
 * Fila a insertar.
 *
 * Se clona la cuenta HERMANA más cercana (misma subcuenta, si no mismo grupo)
 * para heredar las convenciones del plan de la empresa. Pero la naturaleza y
 * el tipo salen del ELEMENTO del código, no de la hermana: antes todo se
 * forzaba a 'deudor' porque solo se creaban cuentas de la clase 6, y ahora
 * una cuenta en 4xx tiene que nacer acreedora o el balance sale al revés.
 */
function _filaNueva({ grupo, codigo, nombre, empresaId }, cuentas) {
  const g = GRUPOS.find(x => x.cod === grupo)
  const el = String(codigo)[0]
  const [tipo, categoria, naturaleza] = POR_ELEMENTO[el] || ['Otro', 'Balance', 'deudor']

  // Hermana: primero del mismo grupo de 3, luego de la misma clase de 2.
  const delElemento = cuentas.filter(a => String(a.codigo).trim()[0] === el)
  const hermana = delElemento.find(a => String(a.codigo).trim().startsWith(grupo)) ||
                  delElemento.find(a => String(a.codigo).trim().startsWith(grupo.slice(0, 2))) || null
  const mismoGrupo = !!hermana && String(hermana.codigo).trim().startsWith(grupo)
  const padreExiste = cuentas.some(a => String(a.codigo).trim() === grupo)

  return {
    codigo, nombre,
    tipo:              hermana?.tipo ?? tipo,
    categoria_balance: hermana?.categoria_balance ?? categoria,
    nivel:             hermana?.nivel ?? Math.min(String(codigo).length, 9),
    codigo_padre: padreExiste ? grupo : (mismoGrupo && hermana?.codigo_padre ? hermana.codigo_padre : grupo),
    moneda: 'PEN',
    permite_conciliacion: false,
    grupo_reporte:  hermana?.grupo_reporte ?? tipo,
    subgrupo:       hermana?.subgrupo ?? String(codigo).slice(0, 2),
    subgrupo_fino:  mismoGrupo ? hermana.subgrupo_fino : (g?.nombre || ''),
    naturaleza_saldo: naturaleza,
    saldo_debe: 0, saldo_haber: 0, activo: true,
    empresa_id: empresaId
  }
}

const $ = id => document.getElementById(id)

function _asegurarModal() {
  if ($('modal-cuenta-gasto')) return
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-cuenta-gasto" class="modal" style="z-index:2500;">
    <div class="modal-content" style="width:min(96vw, 560px); max-width:min(96vw, 560px);">
      <div class="modal-header">
        <h3 class="modal-title">➕ Nueva cuenta contable</h3>
        <button class="modal-close" onclick="closeModal('modal-cuenta-gasto')">&times;</button>
      </div>
      <div style="padding:14px 20px;">
        <div class="form-group">
          <label>Grupo del plan contable *</label>
          <select id="cgGrupo" onchange="window._cgGrupoCambio()">
            <option value="">— Elige el grupo —</option>
            ${ELEMENTOS.map(([el, nom]) => {
              const dentro = GRUPOS.filter(g => g.cod[0] === el)
              return dentro.length ? `<optgroup label="Elemento ${el} · ${esc(nom)}">${
                dentro.map(g => `<option value="${g.cod}">${g.cod} · ${esc(g.nombre)}</option>`).join('')}</optgroup>` : ''
            }).join('')}
          </select>
          <small style="color:var(--text-secondary);">La cuenta nueva cuelga de este grupo. No aparecen 201, 601, 611 ni 691: esas las mueven Inventario y el costeo, y crearlas a mano descuadra el costo.</small>
        </div>
        <div id="cgAviso" class="dm-nota" style="display:none; margin-bottom:10px;"></div>
        <div class="form-group">
          <label>Nombre de la cuenta *</label>
          <input type="text" id="cgNombre" maxlength="120" placeholder="Ej: SERVICIO DE VIGILANCIA" oninput="window._cgResumen()">
        </div>
        <div class="form-group">
          <label>Código *</label>
          <div style="display:flex; gap:8px; align-items:center;">
            <input type="text" id="cgCodigo" inputmode="numeric" maxlength="9" style="max-width:160px;" oninput="window._cgResumen()">
            <button type="button" class="btn btn-secondary btn-small" onclick="window._cgGrupoCambio()" title="Volver al código sugerido">↻ Sugerido</button>
          </div>
        </div>
        <div id="cgResumen" class="dm-nota" style="font-size:0.85rem;"></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-cuenta-gasto')">Cancelar</button>
        <button class="btn btn-primary" id="cgBtnGuardar" onclick="window._cgGuardar()">Crear cuenta</button>
      </div>
    </div>
  </div>`)
}

let _cuentas = []
let _alCrear = null
let _empresaId = null

window.abrirModalCuentaGasto = async function (opciones = {}) {
  _alCrear = opciones.alCrear || null
  _asegurarModal()
  _empresaId = empresaTrabajoCtx()
  _cuentas = await getAccountsDeEmpresa(_empresaId) || []
  $('cgGrupo').value = ''; $('cgNombre').value = ''; $('cgCodigo').value = ''; $('cgAviso').style.display = 'none'
  window._cgResumen()
  window.openModal('modal-cuenta-gasto')
}

window._cgGrupoCambio = function () {
  const grupo = $('cgGrupo').value
  const g = GRUPOS.find(x => x.cod === grupo)
  const av = $('cgAviso')
  av.style.display = g?.aviso ? '' : 'none'; av.textContent = g?.aviso || ''
  $('cgCodigo').value = grupo ? sugerirCodigoCuentaGasto(grupo, _cuentas) : ''
  window._cgResumen()
}

window._cgResumen = function () {
  const grupo = $('cgGrupo').value, cod = $('cgCodigo').value.trim(), nom = $('cgNombre').value.trim()
  const g = GRUPOS.find(x => x.cod === grupo)
  $('cgResumen').innerHTML = g
    ? (() => {
        const el = String(cod || g.cod)[0]
        const [tipo, , nat] = POR_ELEMENTO[el] || ['Otro', '', 'deudor']
        return `Se creará <strong>${esc(cod || '—')}</strong> · ${esc(nom || '—')}<br>
          Cuenta de <strong>${esc(tipo)}</strong>, naturaleza <strong>${nat === 'deudor' ? 'deudora' : 'acreedora'}</strong>,
          en <strong>PEN</strong>, dentro de <strong>${g.cod} ${esc(g.nombre)}</strong>
          (elemento ${el} · ${esc(nombreElemento(cod || g.cod))}).<br>
          Se crea <strong>solo en ${esc(_empresaId ? nombreEmpresa(_empresaId) : 'la empresa de trabajo')}</strong>: desde el SQL 195 cada empresa tiene su propio plan de cuentas.`
      })()
    : 'Elige el grupo para ver el código sugerido.'
}

function _validar() {
  const grupo = $('cgGrupo').value, cod = $('cgCodigo').value.trim(), nombre = $('cgNombre').value.trim().replace(/\s+/g, ' ')
  if (!grupo) return { error: 'Elige el grupo del plan contable.' }
  if (nombre.length < 3) return { error: 'Escribe el nombre de la cuenta.' }
  if (!/^\d+$/.test(cod)) return { error: 'El código solo lleva dígitos.' }
  if (!cod.startsWith(grupo) || cod === grupo) return { error: `El código debe empezar con ${grupo} y tener más dígitos (ej. ${sugerirCodigoCuentaGasto(grupo, _cuentas) || grupo + '101'}).` }
  if (cod.length > 9) return { error: 'El código es demasiado largo (máximo 9 dígitos).' }
  if (_cuentas.some(a => String(a.codigo).trim() === cod)) return { error: `Ya existe una cuenta con el código ${cod}.` }
  const dup = _cuentas.find(a => String(a.codigo).trim().startsWith(grupo) && norm(a.nombre) === norm(nombre))
  if (dup) return { error: `Ya existe "${dup.nombre}" (${dup.codigo}) en ese grupo: úsala en vez de crear otra.` }
  return { grupo, cod, nombre }
}

window._cgGuardar = async function () {
  const v = _validar()
  if (v.error) { showToast(v.error, 'warning'); return }
  const btn = $('cgBtnGuardar'); if (btn.disabled) return
  btn.disabled = true
  try {
    // Sin empresa de trabajo la fila saldría con empresa_id NULL y la RLS la
    // rechaza con un mensaje que nadie entiende. Mejor pararlo aquí.
    const empresaId = _empresaId ?? empresaTrabajoCtx()
    if (!empresaId) {
      showToast('Elige primero una empresa de trabajo en el switch: el plan de cuentas es por empresa.', 'warning', 7000)
      return
    }
    const fila = _filaNueva({ grupo: v.grupo, codigo: v.cod, nombre: v.nombre, empresaId }, _cuentas)
    const creada = await insert('plan_cuentas', fila)
    if (!creada) {
      const e = ultimoErrorInsert?.()
      showToast('No se pudo crear la cuenta' + (e?.mensaje ? ': ' + e.mensaje : ' (¿código duplicado?)'), 'danger', 8000)
      return
    }
    window.closeModal('modal-cuenta-gasto')
    showToast(`Cuenta ${v.cod} creada`, 'success')
    // Refresca el selector del modal de servicio y deja la cuenta elegida
    const { cargarCuentasGastoSelect } = await import('./formularios.js?v=37')
    await cargarCuentasGastoSelect()
    const sel = $('csCuentaGasto')
    if (sel) { sel.value = v.cod; refrescarBuscador(sel) }
    window.dispatchEvent(new CustomEvent('zv-cuenta-gasto-creada', { detail: { codigo: v.cod } }))
    if (typeof _alCrear === 'function') _alCrear(creada)
  } catch (e) {
    console.error('Error creando cuenta de gasto:', e)
    showToast(e.message || 'Error al crear la cuenta', 'danger')
  } finally { btn.disabled = false }
}

// ----------------------------------------------------------------------------
// Sección de Configuración de Compras: guía + lista + botón
// ----------------------------------------------------------------------------
export async function montarCuentasGastoConfig(contenedorId) {
  const cont = $(contenedorId); if (!cont) return
  const pintar = async () => {
    // 2026-12-18: antes solo listaba la clase 6. Ahora muestra el plan
    // completo, igual que el selector de cuenta del modal de servicio, con un
    // filtro por elemento para no perderse entre cientos de cuentas.
    // getAccountsDeEmpresa y no getAccounts: desde el SQL 195 el plan es por
    // empresa, y esta lista tiene que mostrar el de la empresa de trabajo.
    const todas = (await getAccountsDeEmpresa() || [])
      .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), 'es', { numeric: true }))
    const el = $(contenedorId + '-el')?.value || ''
    const cuentas = el ? todas.filter(a => String(a.codigo).trim()[0] === el) : todas
    const q = norm($(contenedorId + '-q')?.value || '')
    const vis = q ? cuentas.filter(a => norm(a.codigo + ' ' + a.nombre).includes(q)) : cuentas
    cont.innerHTML = `
      <div class="dm-nota" style="margin-bottom:8px;">
        <strong>Cómo elegir bien:</strong> esta es la lista completa del plan de la empresa de trabajo. Los servicios facturados por terceros van en <strong>63</strong> (632 asesoría, 634 mantenimiento, 635 alquileres, 636 servicios básicos…).
        Flete, seguro y aduana de una <em>compra de mercadería</em> son <strong>costo del inventario</strong> (609/costeo), no gasto 63.
        Un gasto es deducible si cumple causalidad y tiene comprobante a tu nombre; pagos desde S/ 2,000 (o US$ 500) deben hacerse por medio bancarizado.
        Los libros van en soles (cuentas nuevas solo PEN). Valida con tu contador los casos dudosos.
      </div>
      <div style="display:flex; gap:8px; align-items:center; margin-bottom:8px; flex-wrap:wrap;">
        <input type="text" id="${contenedorId}-q" value="${esc($(contenedorId + '-q')?.value || '')}" placeholder="Buscar cuenta o código…" style="max-width:260px;">
        <select id="${contenedorId}-el" style="max-width:230px;">
          <option value="">Todos los elementos</option>
          ${ELEMENTOS.map(([c, n]) => `<option value="${c}" ${el === c ? 'selected' : ''}>${c} · ${esc(n)}</option>`).join('')}
        </select>
        <button type="button" class="btn btn-primary btn-small" id="${contenedorId}-nueva">➕ Nueva cuenta contable</button>
        <small style="color:var(--text-secondary);">${vis.length} de ${todas.length} cuentas del plan</small>
      </div>
      <div style="max-height:320px; overflow:auto;">
        <table style="width:100%;"><thead><tr><th>Código</th><th>Nombre</th><th>Elemento</th><th>Grupo</th><th>Estado</th></tr></thead>
        <tbody>${vis.map(a => `<tr${a.activo === false ? ' style="opacity:.55;"' : ''}><td><strong>${esc(a.codigo)}</strong></td><td>${esc(a.nombre)}</td><td>${esc(nombreElemento(a.codigo))}</td><td>${esc(a.subgrupo_fino || a.subgrupo || '')}</td><td>${a.activo === false ? 'Inactiva' : 'Activa'}</td></tr>`).join('') || '<tr><td colspan="5">Sin resultados</td></tr>'}</tbody></table>
      </div>`
    $(contenedorId + '-nueva').onclick = () => window.abrirModalCuentaGasto({ alCrear: pintar })
    const qi = $(contenedorId + '-q'); qi.oninput = () => { const pos = qi.selectionStart; pintar().then(() => { const n = $(contenedorId + '-q'); n.focus(); n.setSelectionRange(pos, pos) }) }
    const eli = $(contenedorId + '-el'); if (eli) eli.onchange = () => pintar()
  }
  await pintar()
}
