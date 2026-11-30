# Entrega B · Operación completa

## Devoluciones (pestaña Ventas, solo dueño)
- Abre una venta → marca cuántas piezas se devuelven (o "Devolver todo") y escribe el motivo.
- **Inventario:** las piezas regresan a la sucursal donde se vendió (movimiento `return`).
- **Dinero:** el reembolso es proporcional al precio **ya con descuento**; la última pieza lleva el residuo (nunca sobra ni falta un centavo).
- **Fiado:** baja la deuda hasta donde alcance; si el cliente ya había pagado, el resto es dinero a regresarle (`cash_to_return`).
- **Puntos:** se revierte la parte proporcional de lo ganado. **Cupón:** vuelve a estar disponible solo si la devolución es total.
- **Reportes, CRM y avisos** descuentan lo devuelto; una venta devuelta por completo ya no cuenta como compra.
- Las ventas que nacieron de un **pedido en línea** se cancelan desde Pedidos.
- Dos devoluciones simultáneas de la misma venta: solo una gana.
- Todo queda en la bitácora (`sale.return`).

## Importar productos
Inventario → *Importar desde Excel o CSV*. Columnas aceptadas (sin importar acentos o mayúsculas): Nombre, Precio, Costo, Existencias, Mínimo. CSV con `,` o `;`. Máximo 2,000 filas. Vista previa antes de guardar; los errores se listan por fila. Por omisión no pisa productos existentes (se detectan por nombre); "Actualizar" cambia precio, costo y mínimo pero **nunca las existencias**.

## Bitácora
Quién, qué, sobre qué y el antes/después (precio, ajuste de inventario). Filtros por persona, acción y fechas; exporta a Excel.

## Otros
- **Desactivar producto:** Editar → "¿Lo sigues vendiendo?" = No.
- **Limpieza automática:** eventos procesados con más de 30 días, avisos con más de 90 y bloqueos de acceso viejos.
- **Reposición por sucursal:** `GET /replenishment?branch_id=…`; en la pantalla Compras sigue la sucursal elegida arriba.
- **Primeros pasos:** aparece en Vender y Ajustes hasta completarse.
