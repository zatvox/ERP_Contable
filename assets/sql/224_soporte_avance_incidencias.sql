-- ============================================================================
-- 224 · Avance de las incidencias de Cristian (23/12)
-- ============================================================================
-- Pone al día estado + solución de lo trabajado hoy, y deja un comentario en
-- cada una para que Cristian vea qué cambió. Requiere SQL 221 y 222.
-- Idempotente: no duplica comentarios ya escritos.
-- ============================================================================

begin;

-- ── Resueltas: listas para probar y verificar ───────────────────────────────

update public.soporte_incidencias set
  estado = 'resuelta',
  solucion = E'Dos defectos encadenados, ambos corregidos:\n\n'
    '1) guia-carpeta-modal.js mandaba `created_by` en el INSERT y guias_remision NO tiene esa columna '
    '(el SQL 110 nunca la creó). Postgres devolvía 42703 y el alta fallaba entera. Solo rompía al registrar '
    'por primera vez: la rama de UPDATE no manda ese campo, por eso editar una guía ya creada sí funcionaba.\n\n'
    '2) El error real nunca se mostraba: ultimoErrorInsert() expone la propiedad `mensaje`, pero el código leía '
    '`.message` → undefined → caía al texto de respaldo «¿corriste el SQL 110?», que era falso. Había 32 llamadas '
    'mal escritas contra 30 correctas. Se arregló en el origen (supabase-client.js ahora expone `message` como '
    'alias de `mensaje`), así que las 32 muestran el error de verdad sin tocarlas una por una.\n\n'
    'ADEMÁS: se agregó botón «✕ Eliminar traslado» en el modal, que aparece solo cuando la guía ya tiene datos '
    'guardados. Borra únicamente transportista/placa/conductor — la guía de ingreso, sus lotes y el stock no se tocan. '
    'Así se puede probar, corregir y rehacer sin dejar basura.\n\n'
    'CÓMO PROBARLO: Carpetas de Importación → Carpeta 8 → «Vincular / registrar guía» → guía T001-18282 → '
    '«Datos de traslado» → llenar y Guardar. Debe guardar sin error y aparecer el botón de eliminar.'
where codigo = 'INC-0002' and estado = 'nueva';

update public.soporte_incidencias set
  estado = 'resuelta',
  solucion = E'La línea de percepción del ajuste SÍ se creaba (enviarAjusteCosteo en dam-modal.js), el problema era '
    'cómo se mostraba. Dos correcciones en hoja-costeo.js:\n\n'
    '1) `esAdic` solo reconocía como «adicional» lo que llevara esa palabra en el concepto o el código '
    'ad_valorem_adic. El concepto de la percepción del ajuste es «Percepción IGV del ajuste …», así que no '
    'matcheaba y se mezclaba con la percepción original de la DAM. Ahora también reconoce /del ajuste/.\n\n'
    '2) La fila de percepción tenía guiones FIJOS en las columnas «DAM original $» y «Ajuste de valor $», al revés '
    'que el resto de tributos. Ahora desglosa igual que los demás. Se corrigió también en el PDF y en el Excel '
    '(costeo-imprimir.js), que repetían el mismo guión fijo.\n\n'
    'EFECTO EXTRA: al clasificar bien la percepción del ajuste vuelve a funcionar el respaldo de hoja-costeo.js:246. '
    'Antes, si la percepción del ajuste entraba al ledger y la de la DAM no, la percepción ORIGINAL desaparecía de '
    'la hoja. No estaba reportado todavía.\n\n'
    'CÓMO PROBARLO: abrir la hoja de costeo de las carpetas 6 y 7 → sección «3.- Tributos de despacho». La fila '
    'Percepción IGV debe mostrar el monto de la DAM y el del ajuste en columnas separadas. Si sigue sin aparecer, '
    'revisar que el ajuste esté en estado «pagada» y se haya pulsado «➡ Enviar al costeo».'
where codigo = 'INC-0001' and estado = 'nueva';

-- ── En desarrollo: la causa está tapada, falta limpiar lo ya creado ─────────

update public.soporte_incidencias set
  estado = 'desarrollo',
  solucion = E'CAUSA TAPADA: el botón que creaba las líneas (#lcBtnGuardar en costos-ledger.js) no tenía bloqueo de '
    'doble clic — tres clics, tres líneas. El barrido encontró el mismo hueco en TODO el ERP y se protegieron '
    '31 botones de guardar con conCarga: 18 en HTML (incluidos guardarCompraUnificada, guardarVentaUnificada y '
    'guardarGuiaIngresoCompra, los de más tráfico) y 13 en JS (casi todo el módulo de importaciones). '
    'No se pueden crear más duplicados.\n\n'
    'FALTA: (a) borrar las 2 líneas de más que ya existen en la carpeta 6; (b) resolver por qué no aparecen los '
    'botones Editar y Eliminar — costos-ledger.js:417-421 solo los pinta si la carpeta NO está cerrada ni anulada, '
    'así que hay que ver el estado real de la carpeta 6 en BD. Si está cerrada, se reabre, se corrige y se vuelve '
    'a cerrar.'
where codigo = 'INC-0005' and estado = 'nueva';

update public.soporte_incidencias set
  estado = 'analisis',
  solucion = E'Se preparó el SQL 223 (solo lectura) para distinguir las dos hipótesis: ~5 guías repetidas de la misma '
    'compra, o líneas repetidas dentro de una guía. Busca el mismo exceso en TODAS las carpetas, no solo la 7, '
    'porque el doble clic que probablemente lo causó no distingue carpetas. El bloque 4 compara las guías contra '
    'el KARDEX, que es lo que decide si el stock quedó inflado de verdad o si solo se ve mal en pantalla.\n\n'
    'Relacionada con INC-0005: misma causa probable (doble clic al guardar).\n\n'
    'PENDIENTE: correr el 223 y decidir la limpieza con esos datos.'
where codigo = 'INC-0006' and estado = 'nueva';

-- ── Comentarios para Cristian (no internos: los tiene que ver) ──────────────

insert into public.soporte_comentarios (incidencia_id, texto, autor_nombre, es_interno)
select i.id, v.texto, 'Luis', false
from (values
  ('INC-0002', 'Arreglado. El mensaje que te salía («¿corriste el SQL 110?») era falso: el SQL sí estaba corrido. El fallo venía de otro lado y ya está corregido. Además agregué un botón para borrar los datos del traslado, por si necesitas rehacerlos. Pruébalo en la carpeta 8 con la guía T001-18282 y avísame.'),
  ('INC-0001', 'Arreglado. La percepción del ajuste ahora aparece en su propia columna «Ajuste de valor», igual que el resto de tributos — también en el PDF y el Excel. Revisa las carpetas 6 y 7 y confírmame.'),
  ('INC-0005', 'Ya no se pueden crear más duplicados: el botón de guardar no aceptaba doble clic y eso se corrigió en todo el sistema. Falta borrar las 2 líneas de más que quedaron en la carpeta 6; para eso necesito revisar si la carpeta está cerrada, que es por lo que no te aparecen los botones de editar y eliminar.'),
  ('INC-0006', 'Muy probablemente es la misma causa que la Comisión de Aduanas triplicada: la guía se guardó varias veces de un doble clic. Estoy corriendo un diagnóstico para confirmarlo y ver si el stock también quedó inflado o si solo se ve mal en pantalla.')
) as v(codigo, texto)
join public.soporte_incidencias i on i.codigo = v.codigo
where not exists (
  select 1 from public.soporte_comentarios c where c.incidencia_id = i.id and c.texto = v.texto);

commit;

select codigo, estado, severidad, left(titulo, 55) as titulo,
       case when solucion is null then '—' else left(solucion, 40) || '…' end as solucion
  from public.soporte_incidencias
 order by case estado when 'resuelta' then 0 when 'desarrollo' then 1 when 'analisis' then 2 else 3 end, codigo;
