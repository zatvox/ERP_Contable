# Carga masiva del tenant demo (ANDINA + DELTA)

> Estado al 28-dic-2026. El tenant "cliente prueba" tiene 2 empresas:
> **IMPORTADORA ANDINA** (distribución, mercadería) y **SERVICIOS DELTA** (servicios).

## ANDINA — mercadería

Orden de carga. **Respétalo**: cada paso depende del anterior.

| # | Archivo | Dónde | Qué hace |
|---|---|---|---|
| 0 | *(maestros)* | Inventario → Productos → ⚙️ · Ventas/Compras → Contactos → ⚙️ | Productos y contactos. Sin esto, todo lo demás falla. |
| 1 | `demo_andina_01_ordenes_compra.xlsx` | Compras → Órdenes de Compra → ⚙️ | 10 OC. No crea compra ni mueve stock. |
| 2 | `demo_andina_02_compras.xlsx` | Compras → Compras → Importar | 10 facturas + 10 cuentas por pagar. |
| 3 | `demo_andina_03_guias_ingreso.xlsx` | Compras → Guías de Ingreso → Importar | 10 guías. **Mueve stock**: 17 lotes, kardex. |
| 4 | `demo_andina_04_cotizaciones.xlsx` | Ventas → Packing → Importar | 10 cotizaciones COT-0001..0010. |
| 5 | `demo_andina_05_ventas.xlsx` | Ventas → Ventas → Importar | 9 facturas + 1 boleta + 10 cuentas por cobrar. |
| 6 | `demo_andina_06_guias_despacho.xlsx` | Ventas → Guías de Despacho → Importar | 10 guías. **Descuenta stock**. |

## Lo que debe quedar (verificado el 28-dic-2026)

- 10 OC · 10 compras · 10 guías de ingreso · 10 cotizaciones · 10 ventas · 10 guías de despacho
- 17 lotes · 33 movimientos de kardex (17 entradas + 16 salidas)
- Stock: 42,100 recibido − 16,590 despachado = **25,510**
- 10 cuentas por cobrar · 10 cuentas por pagar · total vendido S/ 71,473.78
- Las 10 ventas en estado **despachado**

## Reglas que conviene tener presentes

- **Las OC y las cotizaciones NO son bloqueantes.** Una compra se registra con OC o sin ella; una venta, con cotización o sin ella. Una empresa que no usa órdenes de compra simplemente se salta los pasos 1 y 4.
- **Siempre simula primero.** Todos los importadores traen "Sólo simular" marcado por defecto. Fue lo que atajó dos errores en esta carga.
- **Todo o nada por documento**: si una línea falla, no entra ninguna línea de ese documento.
- **Compras**: el N° es el de la factura DEL PROVEEDOR. Se guarda partido en `serie` + `numero`, y entero en `referencia`. Las guías de ingreso lo buscan por cualquiera de las tres formas.
- **Cotizaciones**: `estado = cotizacion` y número `COT-0001`. No consumen serie de PK; reciben su N° de packing recién al confirmarlas.
- **Almacén y zona**: desde hoy se aceptan por **código** (`ALM-01`, `Z1`) o por **nombre** (`SJL2`, `Zona A`). Antes sólo por nombre, que es justo lo que la pantalla no te muestra.

## Pendiente de este tenant

- **SERVICIOS DELTA** sin poblar. Al ser de servicios no lleva guías (no mueve stock): su ciclo es OC → compra de servicio → venta de servicio.
- **Cobros, pagos, letras y conciliación**: no hay importadores. Son los siguientes a construir.

---

## ANDINA — bloque en DÓLARES

| # | Archivo | Dónde |
|---|---|---|
| 7 | `demo_andina_07_oc_usd.xlsx` | Compras → Órdenes de Compra → ⚙️ |
| 8 | `demo_andina_08_compra_usd.xlsx` | Compras → Compras → Importar |
| 9 | `demo_andina_09_guia_ingreso_usd.xlsx` | Compras → Guías de Ingreso → Importar |
| 10 | `demo_andina_10_cotizacion_usd.xlsx` | Ventas → Packing → Importar |
| 11 | `demo_andina_11_venta_usd.xlsx` | Ventas → Ventas → Importar |
| 12 | `demo_andina_12_guia_despacho_usd.xlsx` | Ventas → Guías de Despacho → Importar |

Tipo de cambio 3.782. El lote guarda el costo convertido y conserva su moneda
y T.C. originales. Así las cuentas por cobrar y por pagar quedan en dos
monedas, que es lo que hace realista la cobranza.

## DELTA — servicios

**Cambia la empresa de trabajo a DELTA antes de importar.**

| # | Archivo | Dónde |
|---|---|---|
| 1 | `demo_delta_01_ordenes_compra.xlsx` | Compras → Órdenes de Compra → ⚙️ |
| 2 | `demo_delta_02_compras.xlsx` | Compras → Compras → Importar |
| 3 | `demo_delta_03_cotizaciones.xlsx` | Ventas → Packing → Importar |
| 4 | `demo_delta_04_ventas.xlsx` | Ventas → Ventas → Importar |

**DELTA no lleva guías**: un servicio no se recibe ni se despacha de un
almacén. En sus ventas, `numero_lote` y `zona_origen` van vacíos.

## Estado verificado (28-dic-2026)

| | ANDINA | DELTA |
|---|---|---|
| Órdenes de compra | 11 (10 PEN + 1 USD) | 6 |
| Compras | 11 | 6 |
| Guías de ingreso | 11 | — |
| Cotizaciones | 11 | 7 |
| Ventas | 11 (10 PEN + 1 USD) | 7 |
| Guías de despacho | 11 | — |
| Cuentas por cobrar / pagar | 11 / 11 | 7 / 6 |

Cuentas bancarias creadas: ANDINA (BCP soles, BCP dólares, Detracciones BN) ·
DELTA (Interbank soles).

## Almacenes y zonas: estructura básica

El tenant demo quedó con la estructura **mínima**, no con la de Jhiro:

- `ALM-01` *Almacén Principal* → **una** zona interna `Z1` *Zona Principal*
- `PARTNERS` (virtual) → `CUSTOMERS` y `VENDORS`

`CUSTOMERS` y `VENDORS` son **estructurales**: el código las busca por código y
sin ellas el kardex no tiene origen externo. No las borres.

> Ojo para el futuro: al crear una empresa nueva, el ERP **clona la estructura
> de la primera empresa del tenant**. Por eso el demo había heredado las zonas
> personalizadas de Jhiro (90, Zona A, Zona B).

## Pendiente

- **Cobros, pagos, letras y refinanciación**: importadores no construidos.
- **Estado de cuenta bancario y conciliación**: no construidos.
