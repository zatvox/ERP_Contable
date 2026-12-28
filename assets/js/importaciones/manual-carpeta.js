// ============================================================================
// Manual paso a paso — registrar una carpeta de importación completa
// ============================================================================
// Por qué existe: el flujo tiene muchos pasos y el orden importa (un ajuste sin
// pagar no llega al costeo, una guía sin vincular deja el lote sin costo). La
// meta es que el usuario haga su propio troubleshooting sin preguntarle a nadie:
// cada paso dice QUÉ hacer, DÓNDE está el botón, QUÉ desbloquea y QUÉ suele
// fallar ahí.
//
// El contenido sigue el ciclo real de JHIRO: OC → PI + anticipo 20% → embarque
// y saldo 80% → nacionalización y contingencias → liquidación del agente y cierre.

const PASOS = [
  {
    n: 1, ico: '📄', tit: 'Orden de compra → Proforma Invoice (PI)',
    donde: 'Compras → Órdenes de compra → «Generar Proforma (PI)»',
    que: 'La carpeta NACE de la PI, no al revés. Desde la carpeta 10 en adelante el flujo oficial es OC → PI → CI: no se registra el CI al crear la carpeta.',
    desbloquea: 'Con la PI confirmada, la carpeta ya se puede abrir y aparece en «+ Nueva carpeta».',
    ojo: 'Si creaste la carpeta desde un CI que no tenía PI y después generas la PI, verifica que la carpeta quedó enlazada a ella.'
  },
  {
    n: 2, ico: '🗂️', tit: 'Abrir la carpeta desde la PI',
    donde: 'Importaciones → «+ Nueva carpeta»',
    que: 'Eliges la PI y la carpeta hereda proveedor, incoterm, moneda y mercadería. No vuelvas a teclear lo que ya está en la PI.',
    desbloquea: 'La línea de tiempo de 9 pasos y la hoja de costeo.',
    ojo: 'Una PI puede partirse en VARIOS CI (caso carpetas 12 y 13). El anticipo se pagó por el total de la PI, pero el saldo se separa por CI.'
  },
  {
    n: 3, ico: '💵', tit: 'Pagar el anticipo (20 %)',
    donde: 'Hoja de costeo → «Ver pagos» → «+ Registrar pago» → documento «Anticipo (PI)»',
    que: 'Todo pago necesita cuenta de origen, fecha y T.C. El T.C. se trae solo de la fecha; no lo escribas a mano.',
    desbloquea: 'El paso «PI y anticipo» de la línea de tiempo queda en verde.',
    ojo: 'El anticipo se paga contra la PI pero al final forma parte del Commercial Invoice. Pagos históricos se registran sin descontar de Bancos.'
  },
  {
    n: 4, ico: '🚢', tit: 'Registrar el CI, el B/L y el saldo (80 %)',
    donde: 'Hoja de costeo → «+ Nueva» (CI) · tile B/L → «Registrar B/L»',
    que: 'Unos 25-30 días después del anticipo parten los contenedores; el tránsito es de 35-60 días. Con el CI, B/L, packing list, seguro, certificado de origen y test report se calcula el saldo.',
    desbloquea: 'La fecha de llegada del B/L, que es la que manda para estimar cuándo pagar los tributos.',
    ojo: 'El saldo se paga 15-20 días ANTES de que llegue al Callao. Si falta la fecha de llegada (ETA) del B/L, la línea de tiempo te lo avisa en rojo.'
  },
  {
    n: 5, ico: '🏛️', tit: 'DAM y tributos',
    donde: 'Tile DAM → «Ver / editar la DAM»; pago en «Ver pagos» → «Tributos DAM»',
    que: 'Los tributos de la DAM los paga la empresa directo (banco o SUNAT virtual). La percepción se paga APARTE, con otra liquidación, aunque en el banco a veces vaya en el mismo cheque.',
    desbloquea: 'Al registrar el pago, los tributos pasan SOLOS al costeo. No hace falta adjuntar el voucher para que eso ocurra.',
    ojo: 'Son dos obligaciones distintas: «Tributos DAM» y «Percepción DAM». Si pagaste todo junto, igual regístralas por separado.'
  },
  {
    n: 6, ico: '⚖️', tit: 'Contingencias: ajuste de valor, boletín químico, estadía',
    donde: 'Tile DAM → menú ⋯ → «⚖ Ajustar valor»',
    que: 'Un ajuste NO cambia la DAM original: se registra como adicional y la hoja muestra «DAM original» y «Ajuste de valor» en columnas separadas. Un ajuste puede ser solo de tributos, solo de percepción, o de ambos.',
    desbloquea: 'Nada, hasta que esté pagado Y enviado al costeo. Son DOS acciones distintas.',
    ojo: 'ESTE ES EL PASO QUE MÁS SE ATASCA. El estado del ajuste sale de sus pagos: no se elige a mano, por eso «Pagada» está deshabilitado. Y una vez pagado hay que pulsar «➡ Enviar al costeo» — si no, sus tributos y su percepción NO suman en la hoja. La carpeta te avisa con «Ajuste pagado sin enviar al costeo».'
  },
  {
    n: 7, ico: '🚚', tit: 'Guía de ingreso al almacén',
    donde: 'Hoja de costeo → «🔗 Vincular / registrar guía» → «🚚 Datos de traslado»',
    que: 'Es el traslado del Callao a tu almacén. Primero se vincula la guía a la carpeta; después se llenan transportista, placa, conductor, contenedor y precinto.',
    desbloquea: 'Que el costo final de la carpeta llegue al LOTE. Sin guía vinculada, el lote queda sin costeo.',
    ojo: 'Si falta un campo obligatorio, la guía queda pendiente pero NO bloquea. El modal te dice si las guías suman lo mismo que el CI: si suman de más, hay guías repetidas.'
  },
  {
    n: 8, ico: '🧾', tit: 'Gastos de cadena local y liquidación del agente',
    donde: 'Hoja de costeo → sección 4 «+ Nuevo gasto» · tile «Liquidación del agente»',
    que: 'El agente aduanero paga los gastos locales y de origen (incluido el B/L) y entrega los comprobantes como sustento. La cuadrilla y la comisión del agente interno son compras tipo SERVICIO con RH.',
    desbloquea: 'El costo comercial completo.',
    ojo: 'Ley del ERP: todo comprobante o gasto, venga de donde venga, aparece en Compras y en CxP. Nunca se registra dos veces.'
  },
  {
    n: 9, ico: '✅', tit: 'Cerrar la carpeta',
    donde: 'Hoja de costeo → revisar «Alertas e incongruencias» → cerrar',
    que: 'Al cerrar se fija el factor de distribución y el costo definitivo por kilo. Quedan dos costos: el CONTABLE (NIC 2) y el COMERCIAL o de gestión (absolutamente todo lo pagado para que llegue al almacén).',
    desbloquea: 'El costeo definitivo del lote.',
    ojo: 'Una carpeta CERRADA ya no deja editar ni eliminar sus líneas de costo. Si tienes que corregir algo, reábrela, corrige y vuelve a cerrarla.'
  }
]

const SINTOMAS = [
  ['Un ajuste de valor se queda en «Pendiente de pago» y no puedo cambiarlo',
   'El estado sale de los pagos, no se elige. Registra el pago del ajuste (y el de su percepción si tiene) en «Ver pagos». Al abrir ese panel el sistema recalcula los estados.'],
  ['Pagué el ajuste pero sus montos no aparecen en la hoja de costeo',
   'Falta el segundo paso: abrir el ajuste y pulsar «➡ Enviar al costeo». La carpeta lo avisa en «Alertas e incongruencias».'],
  ['Las guías suman más kilos que el CI',
   'Hay guías o líneas repetidas. Revisa la lista de guías del modal: si ves la misma guía varias veces con la misma hora de creación, se guardó más de una vez.'],
  ['No me aparecen los botones de editar o eliminar una línea de costo',
   'La carpeta está cerrada o anulada. Esos botones solo se pintan con la carpeta abierta.'],
  ['Un costo se registró dos o tres veces',
   'Era doble clic al guardar. Ya está bloqueado, pero las líneas viejas hay que borrarlas a mano.'],
  ['El lote entró al almacén pero no tiene costo',
   'Falta vincular la guía de ingreso a la carpeta (paso 7). El costo viaja carpeta → guía → lote.']
]

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function _asegurarModal() {
  if (document.getElementById('modal-manual-carpeta')) return
  document.body.insertAdjacentHTML('beforeend', `
  <div id="modal-manual-carpeta" class="modal">
    <div class="modal-content" style="width:min(94vw, 980px); max-width:min(94vw, 980px); max-height:90vh; overflow-y:auto;">
      <div class="modal-header">
        <h3 class="modal-title">📖 Cómo registrar una carpeta de importación, paso a paso</h3>
        <button class="modal-close" onclick="window.closeModal('modal-manual-carpeta')">&times;</button>
      </div>
      <div style="padding:16px 20px 0;">
        <div style="padding:12px 14px; background:var(--bg-secondary); border-radius:var(--radius-md); border-left:3px solid var(--color-info); font-size:.88rem; line-height:1.6; margin-bottom:18px;">
          <div style="font-size:.72rem; text-transform:uppercase; letter-spacing:.4px; color:var(--text-secondary);">La idea</div>
          <div style="margin-top:2px;">Cada paso deja listo el siguiente. Si algo no cuadra en la hoja de costeo, casi siempre es un paso que quedó a medias — abajo está la lista de síntomas y su causa.</div>
          <div style="margin-top:8px; padding-top:8px; border-top:1px solid var(--border-color);">
            <strong>No hace falta memorizar esto.</strong> La <strong>Línea de tiempo</strong> de la derecha de la hoja de costeo va marcando los 9 pasos: lo verde está hecho, lo naranja necesita atención, y «👉 Sigue:» te dice exactamente qué toca ahora. El <strong>?</strong> de cada etapa te trae de vuelta acá, al paso que la explica. El manual dice <em>cómo</em>; la línea de tiempo dice <em>dónde estás</em>.
          </div>
        </div>

        <div style="display:grid; gap:12px;">
          ${PASOS.map(p => `
          <details data-paso="${p.n}" style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden;" ${p.n === 1 ? 'open' : ''}>
            <summary style="cursor:pointer; padding:11px 14px; background:var(--bg-secondary); font-weight:600; font-size:.92rem; display:flex; align-items:center; gap:10px;">
              <span style="display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; border-radius:50%; background:var(--color-primary); color:#fff; font-size:.76rem; flex-shrink:0;">${p.n}</span>
              <span>${p.ico} ${esc(p.tit)}</span>
            </summary>
            <div style="padding:12px 14px; font-size:.88rem; line-height:1.65; display:grid; gap:9px;">
              <div><strong style="color:var(--text-secondary); font-size:.74rem; text-transform:uppercase; letter-spacing:.3px;">Dónde</strong><br>${esc(p.donde)}</div>
              <div><strong style="color:var(--text-secondary); font-size:.74rem; text-transform:uppercase; letter-spacing:.3px;">Qué hace</strong><br>${esc(p.que)}</div>
              <div><strong style="color:var(--text-secondary); font-size:.74rem; text-transform:uppercase; letter-spacing:.3px;">Qué desbloquea</strong><br>${esc(p.desbloquea)}</div>
              <div style="padding:9px 11px; background:rgba(245,158,11,.10); border-left:3px solid var(--color-warning,#f59e0b); border-radius:6px;">
                <strong style="font-size:.74rem; text-transform:uppercase; letter-spacing:.3px; color:var(--color-warning,#f59e0b);">Ojo</strong><br>${esc(p.ojo)}</div>
            </div>
          </details>`).join('')}
        </div>

        <h4 style="margin:22px 0 10px; font-size:1rem;">🔎 Si algo no cuadra</h4>
        <div style="border:1px solid var(--border-color); border-radius:var(--radius-md); overflow:hidden; overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; margin:0;">
            <thead><tr style="background:var(--bg-secondary);">
              <th style="text-align:left; padding:8px 10px; font-size:.78rem; width:42%;">Síntoma</th>
              <th style="text-align:left; padding:8px 10px; font-size:.78rem;">Qué revisar</th>
            </tr></thead>
            <tbody>${SINTOMAS.map(([s, q]) => `<tr style="border-top:1px solid var(--border-color);">
              <td style="padding:9px 10px; font-size:.85rem;"><strong>${esc(s)}</strong></td>
              <td style="padding:9px 10px; font-size:.85rem; line-height:1.55;">${esc(q)}</td></tr>`).join('')}</tbody>
          </table>
        </div>
        <p style="font-size:.8rem; color:var(--text-secondary); margin:14px 0 0; line-height:1.6;">
          ¿Encontraste algo que no está acá, o que el sistema debería avisarte solo? Repórtalo con el botón 🐞 de la esquina: llega directo al módulo de Soporte.
        </p>
      </div>
      <div class="modal-footer">
        <button class="btn btn-primary" onclick="window.closeModal('modal-manual-carpeta')">Entendido</button>
      </div>
    </div>
  </div>`)
}

/** @param {number} [paso] abre ese paso desplegado y se desplaza hasta él
 *  (lo usa el «?» de cada etapa de la línea de tiempo). */
window.abrirManualCarpeta = function (paso) {
  _asegurarModal()
  window.openModal('modal-manual-carpeta')
  const host = document.getElementById('modal-manual-carpeta')
  host.querySelectorAll('details[data-paso]').forEach(d => { d.open = Number(d.dataset.paso) === Number(paso) })
  if (!paso) { const p1 = host.querySelector('details[data-paso="1"]'); if (p1) p1.open = true; host.querySelector('.modal-content')?.scrollTo({ top: 0 }); return }
  const el = host.querySelector(`details[data-paso="${Number(paso)}"]`)
  if (el) setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60)
}
