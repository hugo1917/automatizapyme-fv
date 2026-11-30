# Entrega E — API y modo sin internet

## 1. API pública (`/v1`)
**Crear una llave:** Ajustes → Módulos → enciende **API**; luego Ajustes → *API para conectar otras herramientas* → **Crear llave**. Se muestra **una sola vez**. En la base solo se guarda su hash SHA-256 y un prefijo visible; nada de la llave queda en la bitácora.

**Usarla:**
```
curl -H "Authorization: Bearer apk_xxxxxxxx_..." "http://localhost:3000/v1/products?limit=20"
```
| Alcance | Permite |
|---|---|
| `products:read` | catálogo y precios |
| `products:cost` | además, costos |
| `stock:read` | existencias por sucursal |
| `orders:read` / `orders:write` | ver / crear pedidos (sin datos del cliente salvo `customers:read`) |
| `sales:read` | ventas sin costos ni utilidad |
| `branches:read` | sucursales |
| `customers:read` | datos personales de clientes |

- Llave sin el alcance → **403**; revocada o vencida → **401**; módulo `api` apagado → **403**.
- Límite por llave (60/min por omisión): cabeceras `X-RateLimit-*`; al pasarse, **429** con `Retry-After`. El contador está en memoria de un proceso.
- Listas con `limit` (1–100) y `cursor` (`next_cursor`).
- `POST /v1/orders` exige `Idempotency-Key`: repetir devuelve el mismo pedido (`Idempotent-Replay: true`); la misma clave con otro contenido → 422.
- Una llave puede limitarse a ciertas sucursales y vencer en una fecha.
- Especificación: `/v1/openapi.json`. Guía: `/docs` (sin cargar nada de internet).
- Errores: `{"error":"código","message":"texto","request_id":"…"}`.

## 2. Ventas sin internet
Requiere abrir la app en **localhost o HTTPS** (un service worker no funciona en otro origen; plan §9.5). Se puede "instalar" desde el navegador (PWA).

- Cada venta lleva `client_key`. Si el servidor ya la tiene responde 200 con `duplicate: true` y **no** vuelve a descontar.
- Sin red, la venta se guarda en IndexedDB, se descuenta en pantalla y aparece la barra "Sin internet · N ventas por enviar". Se envían solas al volver la conexión (evento `online` y cada 30 s) o con **Enviar ahora**.
- La hora de la venta se respeta solo si viene marcada `offline` y es de hasta 7 días atrás.
- Si al sincronizar ya no alcanza el inventario, la venta se registra igual con lo que había y queda **por revisar** (aviso por WhatsApp al dueño si ese módulo está encendido). Ventas → tarjeta "Ventas por revisar" → *Ya la revisé*.
- Una venta rechazada por el servidor (por ejemplo, producto dado de baja) queda en "Ver" para descartarla manualmente.
- Para poder vender sin red hay que haber abierto **Vender** con internet al menos una vez en esa sesión. Al salir de la sesión se borra la copia local de productos; las ventas pendientes se conservan.

## 3. Límites conocidos
- El límite de uso no se comparte entre procesos.
- El cajero ve su propia cola; si cambia de usuario en el mismo equipo, las ventas de otro usuario esperan a que ese usuario entre.
- Cupones y puntos no se calculan sin red; se aplican al sincronizar si el servidor los acepta.
