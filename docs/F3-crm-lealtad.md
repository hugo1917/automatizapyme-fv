# F3 · CRM y lealtad

## Cómo funciona
Se enciende en **Ajustes**: primero **Clientes (CRM)** y después **Lealtad y cupones** (necesita el CRM).

**Clientes.** Cada compra con teléfono (en mostrador, por la tienda o por WhatsApp) se liga a un cliente, uno por teléfono y negocio. En **Clientes** el dueño ve cuántas veces compró, cuánto ha gastado, su ticket promedio, cada cuántos días compra y en qué segmento está, con la explicación.

**En el mostrador.** En Vender, el cajero escribe el teléfono del cliente (opcional), busca si ya existe y ve su nombre, sus puntos y sus cupones. Nunca ve cuánto ha gastado ni su historial. Si el cliente ya juntó para un premio, el cajero pulsa **Canjear** y el cupón queda listo para aplicarse.

**Lealtad.** Dos formas, a elegir: *puntos* (1 por cada $X de compra) o *sellos* (uno por compra de cierta cantidad). Al juntar lo necesario se canjea un **cupón personal** de un monto, con vigencia. Los puntos se calculan sobre lo realmente cobrado (ya con descuento).

**Cupones.** Porcentaje o monto, con compra mínima, vigencia, máximo de usos en total y por persona, y opcionalmente para una sola persona. Se usan en el mostrador, en la tienda en línea y en pedidos por WhatsApp. Siempre piden el teléfono, para poder aplicar el límite por persona.

## Segmentos (reglas visibles)
| Segmento | Regla |
|---|---|
| Sin compras | Todavía no tiene ninguna |
| Perdido | Su última compra fue hace más de 120 días |
| En riesgo | Compró 2 veces o más y lleva sin venir más de 21 días y más del doble de su frecuencia habitual |
| Nuevo | Primera compra hace 30 días o menos, y 1 o 2 compras |
| Frecuente | 3 compras o más en los últimos 60 días |
| Ocasional | El resto |

Se evalúan en ese orden. Cada cliente trae su explicación ("suele comprar cada 14 días y ya van 70 sin venir").

## Descuentos y utilidad
El descuento se reparte entre los renglones de la venta, centavo por centavo, así que ingresos y utilidad por producto y por sucursal siempre cuadran. En el fiado, lo que se cobra al cliente es el total ya con descuento. Un cupón usado en un pedido en línea se aparta al pedir; si el pedido se cancela, el cupón vuelve a estar disponible.

## Privacidad (LFPDPPP)
- Cada permiso (avisos de pedidos y promociones) queda en una bitácora con fecha y medio. Quitarlo siempre se puede; registrar que alguien aceptó en mostrador exige dejar constancia de cómo lo dio.
- **Acceso:** el dueño descarga todo lo que hay de una persona.
- **Cancelación:** se borran nombre, teléfono, correo, notas y permisos; las ventas se conservan sin nombre (son registros contables). No se elimina a quien tiene saldo de fiado pendiente.
- **Oposición:** revocar el permiso de promociones.
- El aviso de privacidad de la tienda es un borrador: debe revisarlo un abogado.

## API
| Ruta | Quién | Para qué |
|---|---|---|
| `GET /crm/summary`, `GET /crm/customers`, `GET /crm/customers/:id` | Dueño | Segmentos, lista y perfil |
| `PATCH /crm/customers/:id`, `POST …/consent` | Dueño | Datos y permisos |
| `GET …/export`, `POST …/forget` | Dueño | Derechos de acceso y cancelación |
| `GET /crm/lookup?phone=` | Dueño, cajero | Nombre, puntos y cupones del cliente |
| `GET/PUT /loyalty/settings` | Cajero lee, dueño cambia | Programa |
| `POST /loyalty/redeem` | Dueño, cajero | Canjear un premio |
| `POST /loyalty/adjust` | Dueño | Correcciones o cortesías |
| `GET/POST /coupons`, `PATCH /coupons/:id` | Dueño | Cupones |
| `POST /sales` | Según rol | Acepta `customer_phone`, `customer_name` y `coupon_code` |
| `POST /public/:slug/coupon` | Público | Vista previa del descuento (limitada por conexión) |

## Actualizar tu despliegue
1. `git add .`, `git commit -m "F3: CRM y lealtad"`, `git push`. Render aplica la migración `005` sola.
2. Como dueño: **Ajustes** → enciende **Clientes (CRM)** y luego **Lealtad y cupones**.
3. En **Lealtad** configura el programa y crea tus cupones.

## Límites conocidos
- Los segmentos se calculan al momento de consultar: bien para miles de clientes; con muchos más pasará a la analítica (F5).
- Aún no hay campañas por WhatsApp (F4): el permiso de promociones ya se guarda para usarlo allí.
- Los puntos no caducan y una venta usa un solo cupón.
- Las ventas del mostrador no se pueden cancelar, así que no hay reversa de puntos.
- Los clientes que ya existían (fiado) quedan sin compras ligadas hasta que vuelvan a comprar con su teléfono.
- Probado en PostgreSQL 16 real (incluidos canjes y cupones simultáneos) y con un usuario sin superpoderes como el de Neon. No probado en el propio Neon.
