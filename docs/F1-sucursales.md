# F1 · Multisucursal

## Cómo funciona
- **Inventario por sucursal.** Cada sucursal tiene su propio saldo por producto y un libro de movimientos (venta, ajuste, compra, traspaso, inicial). `products.stock` es el total consolidado y lo mantiene un trigger de la base, así que nunca se desfasa de la suma por sucursal.
- **Módulo "Sucursales".** Se enciende en Ajustes. Si se apaga, todo opera en la sucursal principal y no se borra nada; al encenderlo vuelve cada cosa a su lugar.
- **Permisos por sucursal.** El dueño ve todas. El cajero y el almacenista solo ven y operan las sucursales que se les asignen (Equipo → Sucursales). Ver el stock, vender o ajustar en una sucursal ajena responde 403.
- **Traspasos atómicos.** Salen de una sucursal y entran a otra en una sola transacción. Si un producto no alcanza, no se mueve ninguno. Los bloqueos se toman en orden fijo, así que dos traspasos simultáneos no se atoran y nunca queda stock negativo.
- **Comparativo.** Reportes → Comparar sucursales: ventas, ticket promedio, utilidad, inventario en costo, productos por agotarse y piezas que entraron o salieron por traspaso. Se exporta a Excel y PDF.

## Qué cambia para quien ya usa la app
- La migración `003` crea "Sucursal principal" en cada negocio y pasa ahí todo el stock, las ventas y los pedidos existentes. El stock total queda idéntico.
- Los cajeros y almacenistas existentes quedan asignados a la principal.
- No hay variables de entorno nuevas.

## API nueva
| Ruta | Quién | Para qué |
|---|---|---|
| `GET /branches` | Todos | Sucursales a las que tengo acceso |
| `POST /branches`, `PATCH /branches/:id` | Dueño | Crear, renombrar y desactivar (la principal y las que tienen existencias no se desactivan) |
| `PUT /users/:id/branches` | Dueño | Asignar sucursales a una persona |
| `POST /transfers`, `GET /transfers` | Dueño y almacén | Traspasos |
| `GET /inventory/matrix` | Dueño y almacén | Producto por sucursal, con total |
| `GET /branches/compare?period=day\|week\|month` | Dueño | Comparativo |
| `GET /products?branch_id=` | Todos | Existencias de una sucursal. El dueño sin filtro ve el consolidado |
| `POST /sales`, `POST /products/:id/adjust`, `POST /products`, `POST /purchase-orders` | Según rol | Aceptan `branch_id` (por omisión, la primera sucursal de la persona) |

## Actualizar tu despliegue
1. `git add .`, `git commit -m "F1: multisucursal"`, `git push`. Render despliega y aplica la migración sola.
2. Entra como dueño → **Ajustes** → enciende **Sucursales**.
3. **Sucursales** → agrega las sedes. **Equipo** → asigna a cada persona sus sucursales.
4. Mueve mercancía con **Traspasos**.

## Límites conocidos
- La reposición sugerida y el aviso nocturno por WhatsApp siguen siendo del total consolidado; pasan a ser por sucursal en la analítica (F5).
- El traspaso es inmediato (aprobado así). No hay estado "en tránsito" con confirmación de recibido.
- En la pantalla de traspaso se listan hasta 40 productos con existencias.
- El comparativo es la versión 1: sin metas ni cumplimiento por sucursal (F5).
- Probado en PostgreSQL 16 real, incluidos traspasos simultáneos y un usuario sin superpoderes como el de Neon. No probado en el propio Neon.
