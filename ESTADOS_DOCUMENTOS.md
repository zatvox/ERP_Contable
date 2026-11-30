# Estados de documentos de Venta y sus cambios (2026-11-28)

## Factura / Boleta — `ventas.estado_despacho`
| Estado | Cuándo |
|---|---|
| `pendiente` | Falta despachar todo lo que se debe (vendido − lo que sacaron sus NC). |
| `parcial` | Hay guía(s) vigente(s) pero falta despachar una parte. |
| `despachado` | Las guías vigentes cubren todo lo que se debe. También: NC total sin reingreso de stock (la mercadería salió y no volvió). |
| `anulada_nc` | «Sin despacho (NC)»: sus NC dejaron en 0 lo que había que despachar y no queda mercadería afuera. |

Lo calcula `_recalcularEstadoDespachoVenta` al emitir/editar/anular una guía y al emitir una NC.

## Guía de despacho — `guias_despacho_venta.estado`
| Estado | Cuándo | Stock |
|---|---|---|
| `emitida` | Guía vigente. | Salió (kardex salida). |
| `anulada` | Se anuló la guía (error, no se usó). | Vuelve a su lote/zona. |
| `revertida` | Su factura fue neutralizada por una NC que devolvió **toda** la mercadería de esa guía. | Volvió por la NC (kardex entrada de la NC); la guía no mueve stock otra vez. |

## Casos — qué pasa al emitir una NC
| Caso | Guía | Factura |
|---|---|---|
| NC total (01, 02, 06) + guía emitida + devolución completa | `emitida → revertida` | `anulada_nc` |
| NC total + guía emitida **sin** reingreso de stock | sigue `emitida` | `despachado` |
| NC total **sin** guía en el ERP → modal: «No salió» (NC ≤ 2 días de la factura) | — | `anulada_nc` (`nc_despacho_decision = no_despachado`) |
| NC total sin guía → modal: «Sí salió y volvió» (NC > 2 días) → se escribe el N° real | se registra ya `revertida`, sin kardex | `anulada_nc` (`guia_revertida`) |
| NC total sin guía → modal: «Dejar pendiente» | — | `pendiente` (`pendiente`) |
| NC devolución por ítem (07) que cubre toda la guía | `emitida → revertida` | se recalcula (`parcial`/`despachado`/`anulada_nc`) |
| NC devolución por ítem que cubre **parte** de la guía | sigue `emitida` | baja lo que se debe del ítem → se recalcula |
| NC descuento / rebaja (04, 05, 08, 09, 10) | sin cambio | sin cambio |
| Anular una guía | `emitida → anulada` | se recalcula (vuelve a `pendiente`/`parcial`) |

Las guías `anulada` y `revertida` no cuentan como despachado. La NC nunca anula la factura (sigue vigente y «revertida por NC»); solo la comunicación de baja la anula.

Código: `assets/js/ventas/despacho-nc.js`, `guias-despacho-lista.js`, `notas.js`. SQL: 32, 34, 186.
