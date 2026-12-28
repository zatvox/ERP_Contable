-- ============================================================================
-- 226 · Avance de incidencias — 24/12/2026
-- ============================================================================
-- Solo registro y actualización del módulo de Soporte. Requiere 221 y 222.
-- Idempotente: no duplica comentarios.
-- ============================================================================

begin;

-- INC-0006 · RESUELTA: no había guías duplicadas. El 225 (bloque A) no devolvió
-- ninguna carpeta con exceso, y en vivo la carpeta 7 cuadra exacto.
update public.soporte_incidencias set
  estado = 'resuelta',
  solucion = E'NO ERA DUPLICACIÓN DE GUÍAS. Diagnóstico con el SQL 225: el bloque A (carpetas donde las guías exceden al CI) '
    'no devolvió ninguna fila, y en vivo la carpeta 7 muestra «Las 1 guía(s) suman 21,114 = CI/compra 21,114. Ingreso completo».\n\n'
    'CAUSA REAL: _cargarCompra() en guia-carpeta-modal.js filtraba las compras anuladas con `!x.anulado`, pero esa columna '
    'NO existe — en `compras` se llama `comprobante_anulado`. Leer x.anulado daba siempre undefined, así que el filtro no '
    'filtraba nada y podía elegirse la compra equivocada como «la compra del CI». Las guías se cargan por compra_id, así que '
    'con la compra equivocada se sumaban guías ajenas (105,568) contra el CI correcto (21,114) — de ahí el ≈5x.\n\n'
    'Corregido el 23/12 junto con INC-0002.\n\n'
    'Los bloques C y D del 225 (lotes en varias guías, carpetas 9 y 11) son correctos: son ingresos legítimos en varios '
    'contenedores. Lo confirma que el bloque A no los marcó — sus totales cuadran con el CI.'
where codigo = 'INC-0006';

-- INC-0001 · RESUELTA: faltaba la última pieza (el ajuste solo-percepción).
update public.soporte_incidencias set
  estado = 'resuelta',
  solucion = coalesce(solucion, '') || E'\n\n— 24/12 · POR QUÉ LA CARPETA 7 SEGUÍA SIN MOSTRARLO —\n'
    'Ese ajuste es de PURA diferencia de percepción: ad valorem, IGV e IPM en 0, solo S/602. Y obligacionesCarpeta() '
    'crea la obligación «ajuste_valor» solo `if (t > 0)`. Como no existía, _sincronizarDocs() hacía `if (!o) continue` y '
    'saltaba el ajuste entero: se quedaba «Pendiente de pago» para siempre aunque su percepción estuviera pagada. Y como '
    'enviarAjusteCosteo() exige estado «pagada», su percepción nunca llegaba al costeo.\n\n'
    'TRES CORRECCIONES:\n'
    '  1. El estado se deriva de las obligaciones que EXISTAN (una o dos), no asumiendo que siempre hay ajuste_valor.\n'
    '  2. _sincronizarDocs() ahora corre también al ABRIR «Ver pagos». Antes solo corría al guardar o borrar un pago, así '
    '     que un estado mal calculado quedaba congelado sin forma de repararlo desde la UI.\n'
    '  3. enviarAjusteCosteo() ya no exige T.C. cuando todas las líneas están en soles.\n\n'
    'Verificado en vivo: el chip de la carpeta 7 pasó de «3 ajustes · 1 por pagar» a «3 ajustes».\n\n'
    'FALTA (del usuario): abrir el ajuste 118-150338-26 y pulsar «➡ Enviar al costeo». Ahora la carpeta lo avisa sola con '
    'la alerta «Ajuste pagado sin enviar al costeo».'
where codigo = 'INC-0001';

-- Nueva incidencia encontrada al revisar: la validación de guías parciales.
insert into public.soporte_incidencias
  (titulo, descripcion, modulo, tipo, severidad, estado, origen, referencia,
   reportado_por_nombre, reportado_en, solucion)
select
  'El aviso de «guías parciales» contaba el stock que queda, no lo recibido',
  E'Reportado por Luis el 24/12: el aviso decía «Recibido 2,408.2 kg de 21,113.6 kg (faltan 18,705.4 kg)», pero al abrir '
  'la guía de ingreso mostraba los 21,114 kg completos.\n\n'
  'CAUSA: observaciones-carpeta.js sumaba lotes.cantidad, que es el stock que QUEDA (el trigger de la migración 57 la '
  'recalcula desde el kardex). Con la mercadería ya vendida el total «recibido» se desplomaba. Los subtotales nuevos de la '
  'tabla lo dejan a la vista: 21,114 ingresó − 18,705 vendido = 2,408, que era exactamente el número del aviso.\n'
  'El respaldo `?? l.cantidad_inicial` era código muerto: esa columna no existe en `lotes`.\n\n'
  'SOLUCIÓN: lo recibido ahora sale del detalle de las guías de ingreso (detalle_guias_ingreso_compra.cantidad), que es lo '
  'que de verdad entró. El aviso falso desapareció en la carpeta 7.',
  'costeo', 'bug', 'media', 'resuelta', 'manual', 'Carpeta 7',
  'Luis', timestamptz '2026-12-24 10:28:00-05',
  'Corregido en hoja-costeo.js (se agrega guiasDet al paquete de datos) y observaciones-carpeta.js.'
where not exists (select 1 from public.soporte_incidencias s
                   where s.titulo = 'El aviso de «guías parciales» contaba el stock que queda, no lo recibido');

-- Comentarios para Cristian
insert into public.soporte_comentarios (incidencia_id, texto, autor_nombre, es_interno)
select i.id, v.texto, 'Luis', false
from (values
  ('INC-0006', 'Revisado a fondo: no había guías duplicadas. El problema era que el sistema estaba tomando la compra equivocada para esa carpeta, y sumaba guías que no eran. Ya está corregido — la carpeta 7 ahora cuadra exacto: 21,114 de guías = 21,114 del CI.'),
  ('INC-0001', 'Encontré lo que faltaba. Ese ajuste es solo de percepción (sin ad valorem ni IGV), y el sistema no sabía calcular su estado en ese caso, así que se quedaba «Pendiente» para siempre. Ya está. Solo falta que entres al ajuste 118-150338-26 y pulses «Enviar al costeo» — ahora la carpeta te lo avisa sola si se te pasa.')
) as v(codigo, texto)
join public.soporte_incidencias i on i.codigo = v.codigo
where not exists (select 1 from public.soporte_comentarios c where c.incidencia_id = i.id and c.texto = v.texto);

commit;

select codigo, estado, severidad, left(titulo, 58) as titulo
  from public.soporte_incidencias
 order by case estado when 'nueva' then 0 when 'analisis' then 1 when 'desarrollo' then 2 when 'resuelta' then 3 else 4 end, codigo;
