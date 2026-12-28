-- ============================================================================
-- 222 · Carga de las incidencias reportadas por Cristian en el grupo de WhatsApp
-- ============================================================================
-- Fecha: 2026-12-23
-- Fuente: grupo «Jhiro - Zatvox ERP», creado por Cristian Hermano el 22/12/2026:
--   "este grupo es para informar los percances que encuentro con el sistema
--    Zatvox ERP y brindarle una solucion para poder avanzar con el sistema"
--
-- Requiere el SQL 221. Idempotente: si ya existe una incidencia con el mismo
-- título no la duplica, así que se puede correr dos veces sin miedo.
-- ============================================================================

begin;

insert into public.soporte_incidencias
  (titulo, descripcion, modulo, tipo, severidad, estado, origen, referencia,
   reportado_por_nombre, reportado_en)
select v.titulo, v.descripcion, v.modulo, v.tipo, v.severidad, 'nueva', 'whatsapp', v.referencia,
       'Cristian Hermano', v.reportado_en
from (values
  (
    'No se puede guardar los datos del traslado (transportista, placa, conductor)',
    E'Reportado en el grupo el 22/12 3:21 p.m. como «Carpeta 8 - Error al ingresar», y a las 4:42 p.m.: «No permite registar placa, conductor y transporte como puedes ver».\n\n'
    'En la sección «3 · DATOS DEL TRASLADO» de la guía de ingreso al almacén, al guardar sale el aviso rojo:\n'
    '    "No se pudo guardar (¿corriste el SQL 110?)"\n\n'
    'DIAGNÓSTICO: el aviso MIENTE. El SQL 110 sí estaba corrido — verificado contra la base el 23/12: las 12 columnas '
    'que crea (transportista_nombre, placa, conductor, etc.) existen todas en guias_remision.\n\n'
    'La causa real son dos defectos encadenados:\n\n'
    '(a) guia-carpeta-modal.js mandaba created_by en el INSERT, y guias_remision NO tiene esa columna (el SQL 110 nunca '
    '    la creó). Postgres respondía 42703 «column guias_remision.created_by does not exist». Solo rompía el ALTA: la '
    '    rama de UPDATE no manda ese campo, por eso editar una guía ya registrada sí funcionaba.\n\n'
    '(b) El error real nunca se veía: el objeto de ultimoErrorInsert() usa la propiedad `mensaje` (español), pero el '
    '    código leía `.message`, que daba undefined y caía al texto de respaldo «¿corriste el SQL 110?». Había 32 '
    '    llamadas con `.message` contra 30 con `.mensaje`, casi todas en Importaciones — o sea que CUALQUIER fallo de '
    '    ese módulo venía mostrando un mensaje equivocado que culpaba a un SQL ya corrido.\n\n'
    'SOLUCIÓN APLICADA (23/12):\n'
    '  · guia-carpeta-modal.js: se quitó created_by del insert.\n'
    '  · supabase-client.js: ultimoErrorInsert()/ultimoErrorUpdate() ahora exponen `message` como alias de `mensaje`, '
    '    así las 32 llamadas mal escritas muestran el error de verdad sin tocar una por una.\n\n'
    'Datos que Cristian intentaba guardar: LOGISTIC TRAVEL ILO S.A.C. · RUC 20532620580 · placa Z1Y940 · '
    'conductor ORIHUELA MARQUINA MIGUEL ANGEL · licencia Q10685599 · contenedor WHSU5069520 · precinto WHLIV618668 · '
    'peso bruto 25,987.50 · guía T001-18282.',
    'costeo', 'bug', 'bloqueante', 'Carpeta 8', timestamptz '2026-12-22 15:21:00-05'
  ),
  (
    'Comisión de Aduanas triplicada en carpeta 6 y no se puede editar ni borrar',
    E'Reportado el 22/12 9:13 p.m.: «En la carpeta 6 elimina ese Comision de Aduanas como ves se triplico y por mas que quiero editar y borrar no puedo. Eliminalo de raiz para volver a ingresar».\n\n'
    'DIAGNÓSTICO — son dos defectos distintos:\n\n'
    '(a) POR QUÉ SE TRIPLICÓ: assets/js/importaciones/costos-ledger.js:727 tiene\n'
    '    <button id="lcBtnGuardar" onclick="window.guardarLineaCosto()">\n'
    '    sin bloqueo de doble clic. Tres clics = tres líneas. Mismo defecto que se corrigió el 22/12 en Ajuste de Inventario.\n'
    '    Barrido del ERP: había 21 botones de guardar con el mismo hueco, incluidos guardarCompraUnificada y guardarVentaUnificada.\n\n'
    '(b) POR QUÉ NO PUEDE EDITAR NI BORRAR: costos-ledger.js:417-421 solo pinta Editar y Eliminar si la carpeta NO está '
    '    cerrada ni anulada. Falta verificar el estado real de la carpeta 6 en BD.',
    'costeo', 'bug', 'bloqueante', 'Carpeta 6', timestamptz '2026-12-22 21:13:00-05'
  ),
  (
    'La sumatoria de guías de la carpeta 7 da 105,586 kg cuando el CI dice 21,114',
    E'Reportado el 22/12 2:55 p.m. — primer mensaje del grupo: «Carpeta 7 - Importacion 21/1 indigo. Se reporta que hay sumatoria de guias por 105,586kg cuando debe ser solo 21,114. Se requiere revision o solucion».\n\n'
    'El aviso del modal dice: «Las guías suman 105,568 y el CI/compra dice 21,114: exceden en 84,454».\n\n'
    'DIAGNÓSTICO PRELIMINAR: 105,568 / 21,114 ≈ 5. El cálculo vive en '
    'assets/js/importaciones/guia-carpeta-modal.js:139 y suma detalle_guias_ingreso_compra.cantidad de todas las guías '
    'de la compra; no hay join que multiplique filas, así que lo más probable es que la misma guía (o sus líneas) esté '
    'registrada ~5 veces en BD — consistente con el defecto de doble clic de la otra incidencia.\n\n'
    'PENDIENTE: contar en BD las guías de esa compra y sus líneas antes de tocar código.\n'
    'CI: INVOICE-0098100104 · HILADO 100% ALGODON NE 21/1 PEINADO COMPACTADO INDIGO · 21,114 KG · $ 103,013.25.',
    'costeo', 'bug', 'alta', 'Carpeta 7', timestamptz '2026-12-22 14:55:00-05'
  ),
  (
    'El Ajuste de Valor de Percepción no aparece en la Hoja de costeo (carpetas 6 y 7)',
    E'Reportado el 22/12 9:16 p.m. («En la carpeta 6 no esta sumando el Ajuste de Valor de Percepcion») y 9:29 p.m. '
    '(«En la carpeta 7 tampoco jala el ajuste de valor de percepcion. No eafecta al costeo pero seria importante que aparezca»).\n\n'
    'DIAGNÓSTICO: enviarAjusteCosteo() en dam-modal.js:778 SÍ crea la línea de percepción del ajuste. El problema es '
    'cómo se muestra: hoja-costeo.js:905 saca la percepción de la tabla principal y la pinta como un único número, y en '
    'la línea 1094 el objeto percep solo lleva {usd, pen} — no tiene desglose «ajuste», a diferencia del resto de '
    'tributos que sí traen columna «Ajuste de valor $». Además esAdic (hoja-costeo.js:41) solo marca como adicional lo '
    'que contiene «adicional» en el concepto o tiene código ad_valorem_adic; el concepto de la percepción del ajuste es '
    '«Percepción IGV del ajuste …», así que no matchea y se mezcla con la percepción original.\n\n'
    'Segunda causa posible si tampoco suma: que el ajuste nunca se haya enviado al costeo (requiere estado «pagada» y '
    'pulsar «➡ Enviar al costeo»).',
    'costeo', 'bug', 'media', 'Carpetas 6 y 7', timestamptz '2026-12-22 21:16:00-05'
  ),
  (
    'El sistema obliga a cuadrar al T.C. del día en vez del importe realmente pagado',
    E'Reportado el 22/12 9:00 p.m.: «Se verifica que se pago 35 soles por una diferencia de ajuste de valor, pero el '
    'sistema pide cuadrar a 34.50 por TC del dia» · «Lo guardare como 34.50 pero la realidad es que fue 35» · '
    '«deberia haber manera de editar eso».\n\n'
    'Luis respondió: «Si hay q mejorar, por eso necesito q alguien lo use».\n\n'
    'IMPACTO: hoy se está guardando un dato falso (34.50) para que el sistema deje grabar. El importe efectivamente '
    'pagado debe mandar sobre el calculado por T.C., y la diferencia debería ir a diferencia de cambio.\n\n'
    'PENDIENTE DE DECISIÓN: dónde se registra el diferencial y contra qué cuenta.',
    'costeo', 'mejora', 'alta', 'Ajuste de valor', timestamptz '2026-12-22 21:00:00-05'
  ),
  (
    'N° de operación: el voucher y el correlativo de oficina no coinciden',
    E'Reportado el 22/12 4:42-4:47 p.m.: «Lorena tiene su propio correlativo ref. al estado de cuenta de BCP» · '
    '«si ven este vaucher el numero de OP seria 0814273 pero segun oficina es otro numero de OP» · '
    '«Segun Lorena en caja efectivo existe otro correlativo referente a los registros» · '
    '«Tengo que hacer estas correcciones al momento, por que buscar operaciones pasadas es un parto con estos 2 sistemas».\n\n'
    'Luis respondió: «Como q otro número, tiene q ser el mismo si o si» y «ver q número está q sube pq una semana aprox '
    'estuvo registrando 6 dígitos nomás del nro de op».\n\n'
    'PENDIENTE: (1) auditar los N° de operación de 6 dígitos ya cargados y normalizarlos a 7; '
    '(2) decidir si hace falta un segundo campo para el correlativo interno de caja, o si se unifica al del voucher.',
    'cobranzas', 'consulta', 'media', 'Caja / BCP', timestamptz '2026-12-22 16:42:00-05'
  ),
  (
    'Pagos de impuestos sin VEP: no debe usarse caja efectivo',
    E'Del 22/12 5:12-5:18 p.m. Cristian explicó cómo registra los pagos de ajustes e impuestos que no son VEP: '
    'cuenta de origen = BCP SOLES JHIRO (de ahí sale el cheque), método de pago = CHEQUE, N° de operación = el del cheque. '
    'Luis confirmó: «si esta bien» y añadió «No uses caja efectivo, solo de los bancos».\n\n'
    'NO ES UN BUG: queda como mejora para que el sistema valide la regla en vez de confiar en que se recuerde — '
    'bloquear caja efectivo como origen en pagos de tributos.',
    'cobranzas', 'mejora', 'baja', 'Pago de tributos', timestamptz '2026-12-22 17:18:00-05'
  )
) as v(titulo, descripcion, modulo, tipo, severidad, referencia, reportado_en)
where not exists (
  select 1 from public.soporte_incidencias s where s.titulo = v.titulo
);

commit;

-- Verificación
select codigo, severidad, estado, modulo, referencia, left(titulo, 62) as titulo
  from public.soporte_incidencias
 order by case severidad when 'bloqueante' then 0 when 'alta' then 1 when 'media' then 2 else 3 end, codigo;
