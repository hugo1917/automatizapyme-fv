# F2 · Pedidos en línea

## Cómo funciona
**Para el negocio:** Ajustes → enciende **Pedidos en línea** → **Crear mi tienda**. Elige el enlace (por ejemplo `tuservidor.com/t/tacos-el-guero`), compártelo por WhatsApp o redes y listo. Los pedidos llegan a la pestaña **Pedidos**.

**Para el cliente:** abre el enlace, elige sucursal, agrega productos, escribe nombre y teléfono y envía. Recibe un código y un enlace de seguimiento. Paga **al recoger** en la sucursal (sin entrega a domicilio).

## Estados e inventario
`Nuevo → Confirmado → Preparando → Listo → Entregado` (o `Cancelado` antes de entregar).
- **Confirmar** descuenta el inventario de la sucursal del pedido. Si algo ya no alcanza, no se confirma y el mensaje dice qué falta.
- **Cancelar** un pedido confirmado devuelve el stock, una sola vez. Un pedido entregado no se cancela.
- **Entregar** crea la venta (y solo una), con su costo para la utilidad; cuenta en reportes y en el comparativo de sucursales.
- **Confirmación automática** (opcional): el pedido se confirma al recibirlo. Si no alcanza, se rechaza sin guardar nada.
- Dos pedidos por las últimas piezas: solo uno se queda; nunca hay stock negativo.

## Pedidos por WhatsApp
El botón **Pedir por WhatsApp** de la tienda abre un mensaje ya escrito para el negocio. El personal lo captura en **Pedidos → + Pedido por WhatsApp** (en su sucursal, aun con productos ocultos en la tienda).

## Seguridad y abuso
- La página pública tiene una política de seguridad estricta (sin scripts ni estilos en línea) y todo texto se escapa; el nombre del negocio no puede inyectar código.
- Los precios y totales los calcula el servidor; el cliente no puede cambiarlos.
- El catálogo público nunca muestra costos ni existencias exactas (tope de 20 por producto).
- Límites: 20 pedidos por hora por conexión y 6 por teléfono (`ORDER_IP_MAX`, `ORDER_PHONE_MAX`), trampa para bots, cantidades de 1 a 50, hasta 30 productos, cuerpo máximo de 100 KB.
- Reintentos seguros: la misma clave devuelve el mismo pedido; nada se duplica ni se descuenta dos veces.
- El enlace de seguimiento usa un código aleatorio de 128 bits y no muestra datos personales.
- El aislamiento por negocio (RLS) se aplica también en las rutas públicas y en el worker.

## Clientes (base del CRM)
Cada pedido crea o reutiliza **un cliente por teléfono y negocio**, con su historial (`GET /customers/:id/orders`). El consentimiento para avisos y para promociones se guarda por separado, con fecha, y solo lo cambia la propia persona. Los perfiles, la segmentación y las campañas llegan en F3 y F4.

## Avisos por WhatsApp
Con el módulo **WhatsApp** encendido: al dueño le llega cada pedido nuevo; al cliente, solo si marcó la casilla, le llegan "confirmado", "listo para recoger" y "cancelado". **Importante:** Meta solo permite mensajes de texto libre dentro de las 24 horas posteriores a que el cliente te escribió; fuera de esa ventana exige **plantillas aprobadas**. Los avisos están implementados y probados con un envío simulado, no contra Meta.

## API
| Ruta | Quién | Para qué |
|---|---|---|
| `GET /t/:slug`, `GET /privacidad/:slug` | Público | Tienda y aviso de privacidad (borrador: que lo revise un abogado) |
| `GET /public/:slug/catalog` | Público | Productos, precios y disponibilidad por sucursal |
| `POST /public/:slug/orders` | Público | Crear pedido |
| `GET /public/:slug/orders/:token` | Público | Estado de un pedido |
| `GET/PUT /online/settings` | Dueño | Enlace, pausa, confirmación automática, nombre y avisos |
| `GET /orders`, `GET /orders/:id` | Dueño, cajero, almacén | Pedidos (cada quien, los de sus sucursales) |
| `POST /orders`, `POST /orders/:id/status` | Dueño, cajero, almacén | Capturar y cambiar de estado |
| `PATCH /products/:id` | Dueño, almacén | Acepta `online` (mostrar en tienda) y `image_url` (https) |

## Actualizar tu despliegue
1. `git add .`, `git commit -m "F2: pedidos en línea"`, `git push`. Render despliega y aplica la migración `004` sola.
2. Como dueño: **Ajustes** → enciende **Pedidos en línea** → **Crear mi tienda**.
3. En **Me queda → Editar** puedes ocultar productos de la tienda y poner la foto con un enlace https.
4. Comparte el enlace.

## Límites conocidos
- Sin pagos en línea (llegan en F6) ni entrega a domicilio (fuera de alcance).
- Las fotos se ponen con un enlace https; todavía no se pueden subir archivos.
- El panel se actualiza solo cada 20 segundos; no hay sonido ni notificaciones push.
- El cliente no puede cancelar solo: llama al negocio desde el seguimiento.
- Los avisos de pedidos nuevos van al dueño, no a cada sucursal.
- Los clientes de la tienda también aparecen en la lista de **Fiado**, con saldo cero.
- Probado en PostgreSQL 16 real (incluidos pedidos simultáneos y reintentos en paralelo) y con un usuario sin superpoderes como el de Neon. No probado en el propio Neon.
