# Entrega C · Analítica (F5, U2, U3)

## Qué incluye
- **Tablero** (`/analytics/dashboard`): ventas, utilidad, margen, tickets, ticket promedio, clientes nuevos y que regresan, pedidos en línea, comparado con el periodo anterior de igual duración; ventas por día y por hora; productos que más utilidad dejan; comparación por sucursal; inventario a costo, por cobrar y por pagar vencido; metas del mes. Exporta a Excel y PDF.
- **Metas por sucursal** (`/analytics/goals`): ventas y margen por mes.
- **Pronóstico** (`/forecast`): próxima semana por producto y sucursal, con intervalo del 80 %, días de cobertura y una frase que explica el resultado. Crea un pedido de compra desde el pronóstico (`/forecast/purchase-order`).
- **Baja rotación y precios** (`/pricing/*`): dinero detenido con acción sugerida; precios sugeridos por costo que subió, margen bajo o elasticidad. Nada se aplica solo; "Aplicar" deja bitácora (`price.apply`).

## Cómo se garantiza que las cifras cuadren
Tabla `fact_sales_line` (un renglón por partida vendida). Se alimenta con los eventos `sale.created` y `sale.returned`, y cada consulta del tablero se "pone al día" sola (`catchUp`), así que nunca va detrás de Reportes. El neto de cada venta es exactamente `total − devuelto`. `npm run analytics:backfill` la reconstruye completa (es seguro repetirlo).

## Pronóstico
Escalera de métodos: promedio por día de la semana → producto ocasional (Croston-SBA) → suavizado con ritmo semanal → + efecto de quincena. Cada método debe ganarle al **promedio simple de 28 días** en una prueba retrospectiva de las últimas 4 semanas; si no, se usa el simple y se avisa. Con menos de 28 días o 8 ventas se muestra "Estimación simple: pocos datos". Si el método avanzado pierde 2 semanas seguidas contra el simple, el producto vuelve al simple. Se reentrena cada noche (`npm run forecast` lo hace a mano). Prueba de aceptación: 200 series sintéticas, gana en ≥70 % y nunca pierde más de 2 % en error total.

## Precios (todas son sugerencias)
1. **Subió el costo**: el último pedido recibido cuesta ≥3 % más → precio que conserva el margen.
2. **Margen bajo**: margen < meta (20 % por omisión, editable) → precio que alcanza la meta.
3. **Elasticidad**: solo con ≥8 semanas y ≥3 precios distintos, intervalo de confianza que excluye cero y demanda poco sensible → +5 %. Sin variación de precio, no se sugiere nada.

## Permisos
Tablero, pronóstico y precios son del dueño (necesitan el módulo Reportes). Cambiar la meta de margen requiere `modules.manage`.

## Pruebas
`tests/analitica.test.js` (10): cuadre con ventas, idempotencia y devoluciones, aislamiento entre negocios, metas, 100 mil renglones en < 1 s, 200 series sintéticas, poca historia, pronóstico real, baja rotación, reglas de precio.
