-- ============================================================================
-- 227 · INC-0005 — habilitado el borrado de la comisión triplicada
-- ============================================================================
-- Solo registro del módulo de Soporte. Requiere 221 y 222. Idempotente.
-- No corrige datos: las 3 líneas las decide Luis desde la UI.
-- ============================================================================

begin;

update public.soporte_incidencias set
  estado = 'resuelta',
  solucion = coalesce(solucion, '') || E'\n\n— 24/12 · POR QUÉ NO APARECÍAN EDITAR NI ELIMINAR —\n'
    'La hipótesis de «carpeta cerrada» era FALSA: se verificó en BD y las 9 carpetas (5 a 13) están abiertas.\n\n'
    'La causa real estaba en liquidacion-agente-modal.js: los botones ✏️ y ✕ solo se pintaban con\n'
    '    d.costoIds.length === 1\n'
    'Un documento_importacion puede tener VARIAS líneas en importacion_costos, y la comisión tenía 3. '
    'Resultado: la fila no se podía borrar precisamente PORQUE estaba duplicada. Lo mismo bloqueaba la edición por '
    'doble clic en las celdas, y laFilaEliminar() cortaba con «elimínalo desde el ledger».\n\n'
    'SOLUCIÓN — ahora el modal soporta documentos con N líneas:\n'
    '  · Badge «⚠ N líneas» en la glosa, visible de entrada.\n'
    '  · 🔎 despliega las líneas: cada una con su fecha de registro, concepto, base, IGV y total.\n'
    '  · Cada línea tiene su ✏️ (abrir en el modal de gasto) y su ✕ (borrar SOLO esa línea del costeo; '
    '    el documento y la compra no se tocan).\n'
    '  · El ✕ de la fila borra la glosa COMPLETA con sus N líneas, avisando cuántas son.\n\n'
    'QUÉ SE ENCONTRÓ EN LA CARPETA 6 (verificado en vivo):\n'
    '  · línea 1 — registrada 21/12/2026 — $ 199.37 + IGV 35.89 = $ 235.26\n'
    '  · línea 2 — registrada 21/12/2026 — $ 199.37 + IGV 35.89 = $ 235.26   ← idéntica a la 1\n'
    '  · línea 3 — registrada 22/12/2026 — $ 250.00 + IGV 0.00  = $ 250.00   ← la corregida\n\n'
    'No fue un triple clic: las dos del 21/12 son el duplicado y la del 22/12 es la corrección posterior, sin IGV, '
    'coherente con que el agente es NO DOMICILIADO. Por eso tampoco fue al Registro de Compras.\n\n'
    'PENDIENTE DEL USUARIO: borrar las líneas 1 y 2 con el ✕ de cada subfila y dejar solo la de $ 250.00. '
    'No se tocaron los datos desde acá: la decisión de cuál se queda es suya.'
where codigo = 'INC-0005';

insert into public.soporte_comentarios (incidencia_id, texto, autor_nombre, es_interno)
select i.id, v.texto, 'Luis', false
from (values
  ('INC-0005', 'Ya se puede borrar. El problema era que los botones de editar y eliminar solo aparecían cuando la glosa tenía UNA línea de costo, y esta tenía 3 — o sea que no se podía arreglar justo por estar duplicada. Ahora sale un aviso «⚠ 3 líneas» y con la lupa 🔎 las ves una por una, cada una con su botón para borrarla. Son dos del 21/12 por $235.26 (iguales) y una del 22/12 por $250.00 sin IGV, que es la buena por ser agente no domiciliado.')
) as v(codigo, texto)
join public.soporte_incidencias i on i.codigo = v.codigo
where not exists (select 1 from public.soporte_comentarios c where c.incidencia_id = i.id and c.texto = v.texto);

commit;

select codigo, estado, severidad, left(titulo, 58) as titulo
  from public.soporte_incidencias
 order by case estado when 'nueva' then 0 when 'analisis' then 1 when 'desarrollo' then 2 when 'resuelta' then 3 else 4 end, codigo;
