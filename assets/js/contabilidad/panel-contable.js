// ============================================================================
// contabilidad/panel-contable.js — pantallas de C0 y C1 (2026-12-03)
//   · Cuentas por módulo    (Configuración)  → C0
//   · Cuentas por serie     (Configuración)  → C0
//   · Generar / regenerar asientos (Asientos)→ C1
//   · Cierre y reapertura asistida (Períodos)→ C1
// ============================================================================
import { supabase, empresaTrabajoCtx } from '../supabase-client.js?v=23'
import { getAccountsDeEmpresa } from '../supabase-data.js?v=23'
import { getCurrentUser } from '../auth-supabase.js?v=23'
import { showToast } from '../helpers.js?v=23'
// ESTÁNDAR del ERP para elegir de un catálogo: panel desplegable con búsqueda
// en vivo y selección única (claude/estandar_buscador_vivo_2026-11-11.md).
import { crearBuscador } from '../shared/buscador-vivo.js?v=23'
import { estadoConfigCuentas, guardarCuentaConfig, guardarCuentaSerie, invalidarCacheCuentas } from './cuentas-config.js?v=23'
import { regenerarAsientos, TIPOS_SOPORTADOS, ETIQUETA_TIPO, periodoDe } from './motor-asientos.js?v=23'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
const nf  = x => (parseFloat(x) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const hoy = () => new Date().toISOString().slice(0, 10)

const MODULOS = {
  ventas: '🧾 Ventas', compras: '📦 Compras', cobranzas: '💰 Cobranzas y bancos',
  tesoreria: '🏦 Tesorería', importaciones: '🚢 Importaciones', rrhh: '👥 RRHH', inventario: '📊 Inventario'
}
const SEMAFORO = {
  ok:             ['#1e8e4e', '✓ Correcta'],
  sin_configurar: ['#b8860b', '○ Sin configurar'],
  no_existe:      ['#c0392b', '✗ No existe en el plan'],
  inactiva:       ['#c0392b', '✗ Cuenta inactiva']
}

let _cuentasCache = null
async function _opcionesCuentas() {
  if (_cuentasCache) return _cuentasCache
  const cuentas = await getAccountsDeEmpresa()
  _cuentasCache = (cuentas || [])
    .filter(c => c.activo !== false)
    .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)))
  return _cuentasCache
}
/** Catálogo para el buscador: el código manda, el nombre acompaña. */
function _opsCuentas(cuentas) {
  return cuentas.map(c => ({
    v: String(c.codigo),
    l: `${c.codigo} — ${c.nombre}`,
    sub: [c.tipo, c.grupo_reporte].filter(Boolean).join(' · ')
  }))
}

/** Monta el buscador estándar en cada celda que lo pide. */
function _montarBuscadores(host, cuentas, onElegir) {
  const ops = _opsCuentas(cuentas)
  host.querySelectorAll('[data-bv-cuenta]').forEach(celda => {
    const id = celda.dataset.id
    crearBuscador(celda, {
      opciones: ops,
      valor: celda.dataset.valor || '',
      placeholder: celda.dataset.placeholder || 'Elegir cuenta…',
      // flotante: la tarjeta del módulo recorta (overflow hidden) y sin esto el
      // panel quedaría cortado a la mitad.
      flotante: true,
      onChange: (v) => onElegir(id, v)
    })
  })
}

// ════════════════════════════════════════════════════════════════════════════
// 1. CUENTAS POR MÓDULO
// ════════════════════════════════════════════════════════════════════════════
const _CSS_CFG = `
.cfg-barra{display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:0 14px 10px}
.cfg-buscar{flex:1;min-width:220px;padding:6px 10px;border-radius:8px;
  border:1px solid var(--border-color,#ccc);background:transparent;color:inherit}
.cfg-mod{margin:0 14px 8px;border:1px solid rgba(127,127,127,.18);border-radius:10px;overflow:hidden}
.cfg-mod-cab{display:flex;align-items:center;gap:10px;padding:8px 12px;cursor:pointer;
  background:rgba(127,127,127,.09);user-select:none}
.cfg-mod-cab:hover{background:rgba(127,127,127,.15)}
.cfg-mod-cab .cfg-flecha{font-size:calc(11px * var(--font-scale, 1));opacity:.7;width:12px}
.cfg-mod-cab .cfg-nom{font-weight:600;flex:1}
.cfg-pill{font-size:calc(11px * var(--font-scale, 1));padding:1px 8px;border-radius:999px;background:rgba(127,127,127,.2)}
.cfg-pill.mal{background:rgba(192,57,43,.22);color:#e8897e}
.cfg-pill.bien{background:rgba(30,142,78,.2);color:#6fcf97}
.cfg-mod-cuerpo{padding:0 4px 6px}
.cfg-mod.cerrado .cfg-mod-cuerpo{display:none}
.cfg-vacio{padding:10px 14px;color:var(--text-secondary,#888);font-size:calc(12.5px * (1 + (var(--font-scale, 1) - 1) * .5))}
.cfg-oblig{color:#c0392b;cursor:help}
.ap-tabla .bv{width:100%;max-width:420px}
.ap-tabla .bv-btn{width:100%}
tr.cfg-oculta{display:none}
mark{background:rgba(255,214,0,.35);color:inherit;border-radius:3px;padding:0 1px}
`

/** Resalta el texto buscado sin romper el HTML de alrededor. */
function _marcar(texto, q) {
  const t = esc(texto)
  if (!q) return t
  const i = t.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return t
  return t.slice(0, i) + '<mark>' + t.slice(i, i + q.length) + '</mark>' + t.slice(i + q.length)
}

export async function renderCuentasPorModulo(hostId = 'conta-cuentas-modulo') {
  const host = document.getElementById(hostId)
  if (!host) return
  if (!document.getElementById('cfg-css')) {
    const st = document.createElement('style'); st.id = 'cfg-css'; st.textContent = _CSS_CFG; document.head.appendChild(st)
  }
  host.innerHTML = '<div class="card"><p class="reporte-vacio">Cargando cuentas por módulo…</p></div>'

  try {
    const [filas, cuentas] = await Promise.all([estadoConfigCuentas(), _opcionesCuentas()])
    if (!filas.length) {
      host.innerHTML = `<div class="card"><p class="reporte-vacio">Todavía no hay cuentas configuradas para esta empresa. Corre el SQL 195.</p></div>`
      return
    }
    const faltan = filas.filter(f => f.obligatoria && f.estado !== 'ok').length
    const porModulo = {}
    for (const f of filas) (porModulo[f.modulo] ||= []).push(f)

    // Los módulos con algo mal arrancan abiertos: es donde hay que mirar.
    const malPorModulo = m => (porModulo[m] || []).filter(f => f.estado !== 'ok').length

    host.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Cuentas por defecto de cada módulo</h3>
          <span class="ap-estado ${faltan ? 'ap-e-falta' : 'ap-e-real'}">
            ${faltan ? `⚠ ${faltan} obligatoria(s) por configurar` : '✓ Configuración completa'}</span>
        </div>
        <p class="ap-hint" style="padding:0 14px">
          Aquí decides a qué cuenta manda cada módulo al registrar un documento. Es por empresa:
          lo que cambies aquí no afecta a las demás. Si una cuenta no existe en el plan de esta
          empresa, el motor no genera el asiento (prefiere avisarte a inventar una cuenta).
        </p>
        <div class="cfg-barra">
          <input type="search" class="cfg-buscar" id="cfg-q"
                 placeholder="Buscar concepto, clave, código o nombre de cuenta…">
          <button class="btn btn-small" id="cfg-todo">Expandir todo</button>
          <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="cfg-solo-mal"> Solo con problema</label>
          <span class="ap-nom" id="cfg-conteo"></span>
        </div>
        ${Object.entries(porModulo).map(([mod, items]) => {
          const mal = malPorModulo(mod)
          return `
          <div class="cfg-mod ${mal ? '' : 'cerrado'}" data-mod="${esc(mod)}">
            <div class="cfg-mod-cab">
              <span class="cfg-flecha">${mal ? '▾' : '▸'}</span>
              <span class="cfg-nom">${MODULOS[mod] || mod}</span>
              <span class="cfg-pill">${items.length}</span>
              ${mal ? `<span class="cfg-pill mal">${mal} por revisar</span>`
                    : `<span class="cfg-pill bien">✓</span>`}
            </div>
            <div class="cfg-mod-cuerpo">
              <table class="ap-tabla" style="width:100%">
                <thead><tr>
                  <th style="width:38%">Concepto</th>
                  <th>Cuenta contable</th>
                  <th style="width:16%">Estado</th>
                </tr></thead>
                <tbody>${items.map(f => `
                  <tr data-busca="${esc([f.etiqueta, f.modulo + '/' + f.clave, f.cuenta_codigo || '', f.cuenta_nombre || ''].join(' ').toLowerCase())}"
                      data-mal="${f.estado !== 'ok' ? '1' : '0'}">
                    <td><strong class="cfg-etq">${esc(f.etiqueta)}</strong>${f.obligatoria ? ' <span class="cfg-oblig" title="Obligatoria para generar asientos">*</span>' : ''}
                        <br><span class="ap-nom cfg-clave">${esc(f.modulo)}/${esc(f.clave)}</span></td>
                    <td><div data-bv-cuenta data-id="${f.id}" data-valor="${esc(f.cuenta_codigo || '')}"
                             data-placeholder="Sin configurar"></div></td>
                    <td><span style="color:${SEMAFORO[f.estado]?.[0]};font-size:calc(12px * var(--font-scale, 1))">${SEMAFORO[f.estado]?.[1] || f.estado}</span></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>`}).join('')}
        <div class="cfg-vacio" id="cfg-sin-resultados" hidden>Ningún concepto coincide con la búsqueda.</div>
        <div style="padding:6px 14px 14px"><button class="btn btn-primary btn-small" id="cfgc-guardar">💾 Guardar cambios</button></div>
      </div>`

    // ── Plegar / desplegar por módulo ──────────────────────────────────
    host.querySelectorAll('.cfg-mod-cab').forEach(cab => cab.addEventListener('click', () => {
      const caja = cab.closest('.cfg-mod')
      caja.classList.toggle('cerrado')
      cab.querySelector('.cfg-flecha').textContent = caja.classList.contains('cerrado') ? '▸' : '▾'
    }))

    host.querySelector('#cfg-todo')?.addEventListener('click', e => {
      const abrir = e.currentTarget.textContent.includes('Expandir')
      host.querySelectorAll('.cfg-mod').forEach(c => {
        c.classList.toggle('cerrado', !abrir)
        c.querySelector('.cfg-flecha').textContent = abrir ? '▾' : '▸'
      })
      e.currentTarget.textContent = abrir ? 'Colapsar todo' : 'Expandir todo'
    })

    // ── Buscador en vivo ───────────────────────────────────────────────
    // Filtra por concepto, clave técnica, código y nombre de cuenta. Al buscar
    // se abren solos los módulos que tienen coincidencias y se esconden los que
    // no: así la pantalla queda solo con lo que importa.
    const q      = host.querySelector('#cfg-q')
    const soloMal = host.querySelector('#cfg-solo-mal')
    const conteo = host.querySelector('#cfg-conteo')

    const filtrar = () => {
      const txt = (q.value || '').trim().toLowerCase()
      const mal = soloMal.checked
      let visibles = 0

      host.querySelectorAll('.cfg-mod').forEach(caja => {
        let enModulo = 0
        caja.querySelectorAll('tbody tr').forEach(tr => {
          const coincide = (!txt || tr.dataset.busca.includes(txt)) && (!mal || tr.dataset.mal === '1')
          tr.classList.toggle('cfg-oculta', !coincide)
          if (coincide) enModulo++
          // Resaltado del texto buscado
          const etq = tr.querySelector('.cfg-etq'), cla = tr.querySelector('.cfg-clave')
          if (etq) etq.innerHTML = _marcar(etq.textContent, txt)
          if (cla) cla.innerHTML = _marcar(cla.textContent, txt)
        })
        caja.hidden = enModulo === 0
        caja.querySelector('.cfg-pill').textContent = enModulo
        if ((txt || mal) && enModulo > 0) {
          caja.classList.remove('cerrado')
          caja.querySelector('.cfg-flecha').textContent = '▾'
        }
        visibles += enModulo
      })

      host.querySelector('#cfg-sin-resultados').hidden = visibles > 0
      conteo.textContent = (txt || mal) ? `${visibles} concepto(s)` : ''
    }

    q.addEventListener('input', filtrar)
    soloMal.addEventListener('change', filtrar)

    // ── Guardar ────────────────────────────────────────────────────────
    const cambios = new Map()
    _montarBuscadores(host, cuentas, (id, v) => {
      cambios.set(id, v)
      const btn = host.querySelector('#cfgc-guardar')
      if (btn) btn.textContent = `💾 Guardar ${cambios.size} cambio(s)`
    })

    host.querySelector('#cfgc-guardar')?.addEventListener('click', async (e) => {
      if (!cambios.size) { showToast('No hay cambios', 'info'); return }
      e.currentTarget.disabled = true
      try {
        for (const [id, cod] of cambios) await guardarCuentaConfig(Number(id), cod)
        invalidarCacheCuentas()
        showToast(`${cambios.size} cuenta(s) actualizada(s)`, 'success')
        await renderCuentasPorModulo(hostId)
      } catch (err) { showToast(err.message, 'error'); e.currentTarget.disabled = false }
    })
  } catch (e) {
    console.error('renderCuentasPorModulo:', e)
    host.innerHTML = `<div class="card"><p class="reporte-vacio">Error: ${esc(e.message)}</p></div>`
  }
}

// ════════════════════════════════════════════════════════════════════════════
// 2. CUENTAS POR SERIE DE VENTA  (FFFI → 1212..01, NV01 → 1212..02)
// ════════════════════════════════════════════════════════════════════════════
export async function renderCuentasPorSerie(hostId = 'conta-cuentas-serie') {
  const host = document.getElementById(hostId)
  if (!host) return
  const emp = empresaTrabajoCtx()
  host.innerHTML = '<div class="card"><p class="reporte-vacio">Cargando series…</p></div>'

  try {
    let q = supabase.from('series_documentos').select('*').eq('activo', true).order('tipo_documento').order('serie')
    if (emp) q = q.eq('empresa_id', emp)
    const { data: series, error } = await q
    if (error) throw new Error(error.message)
    const cuentas = await _opcionesCuentas()

    host.innerHTML = `
      <div class="card">
        <div class="card-header"><h3 class="card-title">Cuenta contable por serie de venta</h3></div>
        <p class="ap-hint" style="padding:0 14px">
          Cada serie puede apuntar a su propia cuenta por cobrar (ej. <strong>FFFI → 1212..01</strong>,
          <strong>NV01 → 1212..02</strong>). Así el Libro Mayor ya viene separado por serie y el reporte
          sale con un filtro simple, sin cruzar tablas. Si la dejas vacía, usa la cuenta general
          configurada en Ventas → Cuentas por cobrar.
        </p>
        <table class="ap-tabla" style="margin:0 14px 14px;width:calc(100% - 28px)">
          <thead><tr><th style="width:10%">Tipo</th><th style="width:12%">Serie</th>
            <th style="width:30%">Descripción</th><th>Cuenta por cobrar</th></tr></thead>
          <tbody>${(series || []).map(s => `
            <tr>
              <td>${esc(s.tipo_documento)}</td>
              <td><strong>${esc(s.serie)}</strong></td>
              <td><span class="ap-nom">${esc(s.descripcion || '')}</span></td>
              <td><div data-bv-cuenta data-id="${s.id}" data-valor="${esc(s.cuenta_contable || '')}"
                       data-placeholder="(usa la cuenta general)"></div></td>
            </tr>`).join('')}
          </tbody>
        </table>
        <div style="padding:0 14px 14px"><button class="btn btn-primary btn-small" id="cfgs-guardar">💾 Guardar series</button></div>
      </div>`

    const cambios = new Map()
    _montarBuscadores(host, cuentas, (id, v) => {
      cambios.set(id, v)
      const btn = host.querySelector('#cfgs-guardar')
      if (btn) btn.textContent = `💾 Guardar ${cambios.size} serie(s)`
    })

    host.querySelector('#cfgs-guardar')?.addEventListener('click', async (e) => {
      if (!cambios.size) { showToast('No hay cambios', 'info'); return }
      e.currentTarget.disabled = true
      try {
        for (const [id, cod] of cambios) await guardarCuentaSerie(Number(id), cod)
        showToast('Series actualizadas', 'success')
        await renderCuentasPorSerie(hostId)
      } catch (err) { showToast(err.message, 'error'); e.currentTarget.disabled = false }
    })
  } catch (e) {
    console.error('renderCuentasPorSerie:', e)
    host.innerHTML = `<div class="card"><p class="reporte-vacio">Error: ${esc(e.message)}</p></div>`
  }
}

// ════════════════════════════════════════════════════════════════════════════
// 3. GENERAR / REGENERAR ASIENTOS
// ════════════════════════════════════════════════════════════════════════════
export async function renderGeneradorAsientos(hostId = 'conta-generador') {
  const host = document.getElementById(hostId)
  if (!host) return
  const ini = hoy().slice(0, 8) + '01'

  host.innerHTML = `
    <div class="card" style="margin-bottom:14px">
      <div class="card-header"><h3 class="card-title">⚙ Generar / regenerar asientos</h3></div>
      <p class="ap-hint" style="padding:0 14px">
        Recorre los documentos del rango y deja cada uno con su asiento al día. Si un documento ya
        tenía asiento y cambió, el anterior se <strong>reversa</strong> (queda en el historial, nunca se borra)
        y se crea el nuevo. Los documentos anulados quedan reversados. Los meses cerrados no se tocan.
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:0 14px 10px">
        <div><label class="ap-nom">Desde</label><br><input type="date" id="gen-desde" value="${ini}"></div>
        <div><label class="ap-nom">Hasta</label><br><input type="date" id="gen-hasta" value="${hoy()}"></div>
        <div><label class="ap-nom">&nbsp;</label><br>
          <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="gen-solo-faltantes" checked> Solo los que no tienen asiento</label></div>
        <button class="btn btn-primary btn-small" id="gen-run">▶ Procesar</button>
      </div>
      <div style="padding:0 14px 10px;display:flex;gap:12px;flex-wrap:wrap">
        ${TIPOS_SOPORTADOS.map(t => `<label style="font-size:calc(12px * var(--font-scale, 1))">
          <input type="checkbox" class="gen-tipo" value="${t}" checked> ${esc(ETIQUETA_TIPO[t] || t)}</label>`).join('')}
      </div>
      <div id="gen-salida" style="padding:0 14px 14px"></div>
    </div>`

  host.querySelector('#gen-run')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget
    const salida = host.querySelector('#gen-salida')
    const tipos = [...host.querySelectorAll('.gen-tipo:checked')].map(c => c.value)
    if (!tipos.length) { showToast('Elige al menos un tipo de documento', 'warning'); return }

    btn.disabled = true; btn.textContent = 'Procesando…'
    salida.innerHTML = '<p class="reporte-vacio">Procesando documentos…</p>'
    try {
      const user = await getCurrentUser()
      const r = await regenerarAsientos({
        desde: host.querySelector('#gen-desde').value,
        hasta: host.querySelector('#gen-hasta').value,
        tipos, userId: user?.id || null,
        soloFaltantes: host.querySelector('#gen-solo-faltantes').checked,
        onProgreso: (k) => { btn.textContent = `Procesando… (${k})` }
      })
      if (!r.ok) { salida.innerHTML = `<div class="ap-avisos ap-avisos-rojo">${esc(r.detalle)}</div>`; return }

      const s = r.resumen
      const conError = r.resultados.filter(x => x.estado === 'error')
      salida.innerHTML = `
        <div class="ap-avisos" style="background:rgba(30,142,78,.1);border-color:rgba(30,142,78,.4)">
          <strong>Listo:</strong> ${s.creados} creados · ${s.regenerados} regenerados ·
          ${s.reversados} reversados · ${s.omitidos} omitidos · ${s.errores} con error.
        </div>
        ${conError.length ? `<table class="ap-tabla"><thead><tr><th>Documento</th><th>Problema</th></tr></thead>
          <tbody>${conError.slice(0, 50).map(x => `<tr><td>${esc(ETIQUETA_TIPO[x.tipo] || x.tipo)} ${esc(x.ref || x.id)}</td>
            <td style="color:#c0392b">${esc(x.detalle)}</td></tr>`).join('')}</tbody></table>` : ''}
        <details style="margin-top:10px"><summary class="ap-nom" style="cursor:pointer">Ver detalle completo (${r.resultados.length})</summary>
          <table class="ap-tabla"><tbody>${r.resultados.map(x => `<tr>
            <td>${esc(ETIQUETA_TIPO[x.tipo] || x.tipo)} ${esc(x.ref || x.id)}</td>
            <td>${esc(x.estado)}</td><td><span class="ap-nom">${esc(x.detalle || '')}</span></td></tr>`).join('')}
          </tbody></table></details>`
    } catch (err) {
      console.error('regenerar:', err)
      salida.innerHTML = `<div class="ap-avisos ap-avisos-rojo">${esc(err.message)}</div>`
    } finally { btn.disabled = false; btn.textContent = '▶ Procesar' }
  })
}

// ════════════════════════════════════════════════════════════════════════════
// 4. CIERRE Y REAPERTURA ASISTIDA
// ════════════════════════════════════════════════════════════════════════════
const MOTIVOS = {
  igv_ventas:        'El IGV de ventas no coincide con lo declarado',
  igv_compras:       'El IGV de compras / crédito fiscal no coincide',
  renta:             'El pago a cuenta de renta está mal',
  detraccion:        'Una detracción quedó mal registrada',
  cuenta_errada:     'Un movimiento se cargó a la cuenta equivocada',
  importe_errado:    'Un importe está equivocado',
  documento_faltante:'Falta registrar un documento del mes',
  otro:              'Otro motivo'
}

export async function renderPanelPeriodos(hostId = 'conta-reapertura') {
  const host = document.getElementById(hostId)
  if (!host) return
  const emp = empresaTrabajoCtx()
  const perAct = periodoDe(hoy())

  host.innerHTML = `
    <div class="card" style="margin-top:14px">
      <div class="card-header"><h3 class="card-title">🔒 Cerrar y reabrir un período</h3></div>
      <p class="ap-hint" style="padding:0 14px">
        <strong>Cerrar un mes</strong> = ya lo concilié, lo comparé con SUNAT y lo declaré: nadie puede
        tocarlo más (ni el sistema). Antes de cerrar, el ERP revisa que no queden asientos descuadrados
        ni borradores. <strong>Reabrir</strong> siempre exige un motivo, y el asistente de abajo te ayuda
        a encontrar el importe equivocado antes de corregirlo.
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:0 14px 12px">
        <div><label class="ap-nom">Período (AAAA-MM)</label><br>
          <input type="month" id="per-periodo" value="${perAct}"></div>
        <label style="font-size:calc(12px * var(--font-scale, 1))"><input type="checkbox" id="per-declarado"> Ya fue declarado a SUNAT</label>
        <button class="btn btn-primary btn-small" id="per-cerrar">🔒 Cerrar período</button>
        <button class="btn btn-small" id="per-asistente">🔎 Necesito reabrirlo</button>
      </div>
      <div id="per-salida" style="padding:0 14px 14px"></div>
    </div>`

  const salida = host.querySelector('#per-salida')

  host.querySelector('#per-cerrar')?.addEventListener('click', async (e) => {
    const periodo = host.querySelector('#per-periodo').value
    if (!periodo) return
    e.currentTarget.disabled = true
    try {
      const user = await getCurrentUser()
      const { data, error } = await supabase.rpc('fn_periodo_cerrar', {
        p_empresa: emp, p_periodo: periodo, p_user_id: user?.id || null,
        p_declarado: host.querySelector('#per-declarado').checked, p_notas: null
      })
      if (error) throw new Error(error.message)
      salida.innerHTML = data?.ok
        ? `<div class="ap-avisos" style="background:rgba(30,142,78,.1);border-color:rgba(30,142,78,.4)">Período <strong>${esc(periodo)}</strong> cerrado. Desde ahora está bloqueado.</div>`
        : `<div class="ap-avisos ap-avisos-rojo">${esc(data?.detalle || 'No se pudo cerrar')}</div>`
    } catch (err) { salida.innerHTML = `<div class="ap-avisos ap-avisos-rojo">${esc(err.message)}</div>` }
    finally { e.currentTarget.disabled = false }
  })

  host.querySelector('#per-asistente')?.addEventListener('click', () => {
    const periodo = host.querySelector('#per-periodo').value
    salida.innerHTML = `
      <div class="ap-avisos">
        <strong>Paso 1 · ¿Qué está mal?</strong> Elige el motivo y el sistema abrirá las cuentas
        relacionadas de ${esc(periodo)} para que compares contra tu declaración.
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-top:10px">
        <div><label class="ap-nom">Motivo</label><br>
          <select id="rea-motivo">${Object.entries(MOTIVOS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
        <button class="btn btn-small" id="rea-explorar">Ver las cuentas de ese motivo</button>
      </div>
      <div id="rea-paso2" style="margin-top:12px"></div>`

    host.querySelector('#rea-explorar')?.addEventListener('click', async (e) => {
      const motivo = host.querySelector('#rea-motivo').value
      const paso2  = host.querySelector('#rea-paso2')
      e.currentTarget.disabled = true
      paso2.innerHTML = '<p class="reporte-vacio">Explorando cuentas…</p>'
      try {
        const { data: prefijos } = await supabase.rpc('fn_prefijos_por_motivo', { p_motivo: motivo })
        const { data: filas, error } = await supabase.rpc('fn_explorar_cuentas_periodo', {
          p_empresa: emp, p_periodo: periodo, p_prefijos: prefijos || null
        })
        if (error) throw new Error(error.message)

        paso2.innerHTML = `
          <div class="ap-avisos"><strong>Paso 2 · Señala el importe que no cuadra.</strong>
            Esto es lo que el sistema tiene registrado en ${esc(periodo)}.</div>
          <table class="ap-tabla"><thead><tr>
            <th>Cuenta</th><th class="ap-num">Movs.</th><th class="ap-num">Debe</th>
            <th class="ap-num">Haber</th><th class="ap-num">Saldo</th><th></th></tr></thead>
            <tbody>${(filas || []).map(f => `<tr>
              <td><strong>${esc(f.cuenta_codigo)}</strong><br><span class="ap-nom">${esc(f.cuenta_nombre)}</span></td>
              <td class="ap-num">${f.movimientos}</td>
              <td class="ap-num">${nf(f.total_debe)}</td>
              <td class="ap-num">${nf(f.total_haber)}</td>
              <td class="ap-num"><strong>${nf(f.saldo)}</strong></td>
              <td><button class="btn btn-small rea-elegir" data-cta="${esc(f.cuenta_codigo)}"
                    data-saldo="${Math.abs(f.saldo)}">Es esta</button></td></tr>`).join('')}
            </tbody></table>
          ${!filas?.length ? '<p class="reporte-vacio">No hay movimientos de esas cuentas en el período.</p>' : ''}
          <div id="rea-paso3" style="margin-top:12px"></div>`

        paso2.querySelectorAll('.rea-elegir').forEach(b => b.addEventListener('click', () => {
          const cta = b.dataset.cta, sis = parseFloat(b.dataset.saldo) || 0
          host.querySelector('#rea-paso3').innerHTML = `
            <div class="ap-avisos"><strong>Paso 3 · ¿Cuál debería ser el importe correcto?</strong>
              El sistema tiene <strong>${nf(sis)}</strong> en la cuenta ${esc(cta)}.</div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-top:10px">
              <div><label class="ap-nom">Importe declarado / correcto</label><br>
                <input type="number" step="0.01" id="rea-declarado" placeholder="0.00"></div>
              <div style="flex:1;min-width:240px"><label class="ap-nom">Explica qué pasó (queda en el expediente)</label><br>
                <input type="text" id="rea-detalle" style="width:100%" placeholder="Ej.: faltó registrar la NC FFFI-000120"></div>
              <button class="btn btn-primary btn-small" id="rea-confirmar">🔓 Reabrir período</button>
            </div>
            <div id="rea-dif" class="ap-hint" style="margin-top:6px"></div>`

          const pintarDif = () => {
            const d = parseFloat(host.querySelector('#rea-declarado').value) || 0
            const dif = Math.round((sis - d) * 100) / 100
            host.querySelector('#rea-dif').innerHTML = d
              ? `Diferencia: <strong style="color:${Math.abs(dif) < 0.01 ? '#1e8e4e' : '#c0392b'}">${nf(dif)}</strong> — ${
                  Math.abs(dif) < 0.01 ? 'coinciden, quizá el error está en otra cuenta.'
                  : `habría que ${dif > 0 ? 'disminuir' : 'aumentar'} ${nf(Math.abs(dif))} en ${esc(cta)}.`}` : ''
          }
          host.querySelector('#rea-declarado')?.addEventListener('input', pintarDif)

          host.querySelector('#rea-confirmar')?.addEventListener('click', async (ev) => {
            const detalle = host.querySelector('#rea-detalle').value.trim()
            if (!detalle) { showToast('Explica el motivo: queda en el expediente de auditoría', 'warning'); return }
            ev.currentTarget.disabled = true
            try {
              const user = await getCurrentUser()
              const { data, error } = await supabase.rpc('fn_periodo_reabrir', {
                p_empresa: emp, p_periodo: periodo,
                p_motivo_tipo: host.querySelector('#rea-motivo').value, p_motivo_detalle: detalle,
                p_user_id: user?.id || null,
                p_importe_declarado: parseFloat(host.querySelector('#rea-declarado').value) || null,
                p_importe_sistema: sis, p_cuentas: cta
              })
              if (error) throw new Error(error.message)
              salida.innerHTML = data?.ok
                ? `<div class="ap-avisos" style="background:rgba(30,142,78,.1);border-color:rgba(30,142,78,.4)">
                     Período <strong>${esc(periodo)}</strong> reabierto. Corrige el documento y vuelve a
                     <strong>Generar / regenerar asientos</strong>; después ciérralo otra vez.</div>`
                : `<div class="ap-avisos ap-avisos-rojo">${esc(data?.detalle || 'No se pudo reabrir')}</div>`
            } catch (err) { showToast(err.message, 'error'); ev.currentTarget.disabled = false }
          })
        }))
      } catch (err) { paso2.innerHTML = `<div class="ap-avisos ap-avisos-rojo">${esc(err.message)}</div>` }
      finally { e.currentTarget.disabled = false }
    })
  })
}
