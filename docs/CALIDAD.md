# Calidad: resultados medidos

## Suite automática (Q1, Q2)
`npm test` → **169 pruebas, 0 fallas**, en PGlite y en PostgreSQL 16 real (`TEST_PG=postgresql://…`). Pasa con `postgres` (superusuario) y con un rol sin superusuario (`CREATEDB CREATEROLE`). Si el rol `app_runtime` ya lo creó otro usuario, ejecuta `GRANT app_runtime TO tu_rol WITH ADMIN OPTION;`.

## Carga (Q4) — PostgreSQL 16 local, 50 usuarios simultáneos
Herramienta: `autocannon`. Venta de 1 pieza (`POST /sales`), servidor y base en la misma máquina.

| Escenario | Duración | Resultado |
|---|---|---|
| 50 conexiones golpeando **el mismo producto** sin pausa | 5 min | 73,961 ventas, **0 errores**, 246 ventas/s; latencia p50 192 ms, p97.5 324 ms, p99 358 ms |
| 50 conexiones repartidas en 5 productos | 1 min | 0 errores; p50 136 ms, p90 176 ms, **p97.5 212 ms** |

**Meta del plan: p95 < 300 ms → cumple** (≈ 175–210 ms). Es una carga mucho más dura que 50 cajeros reales (que venden una vez cada varios segundos). En el escenario del mismo producto la fila de inventario es un cuello de botella natural (las ventas del mismo producto se ponen en fila para no descontar de más). Esta prueba **no** es válida con PGlite.

Otras metas: el tablero con 12 meses de datos responde en menos de 1 s (prueba `analitica.test.js`); la tienda pública responde en tiempo de catálogo sin consultas pesadas.

## Respaldo y restauración (Q5)
Prueba automática `tests/respaldo.test.js`: crea datos, ejecuta `scripts/backup.mjs`, destruye las ventas y el inventario, ejecuta `scripts/restore.mjs` y compara ventas, importe total, existencias, productos, usuarios y bitácora: **idénticos**. Además verifica que se guardó el respaldo "antes-de-restaurar".

## Navegadores y accesibilidad (Q6, Q7)
- Chromium (360 px y 430 px): 23 pantallas recorridas, sin errores de consola ni de CSP, sin desbordes.
- axe-core WCAG 2 A/AA: 0 violaciones (panel y tienda).
- Teclado: se llega a un producto con Tab y se agrega con Enter.
- **Firefox, Edge y Safari (iPhone): sin probar** (no disponibles donde se construyó). Hazlo a mano:
  1. Entrar, abrir Vender, agregar un producto y cobrar.
  2. Abrir la tienda (`/t/tu-tienda`) y hacer un pedido.
  3. Recargar en otra pestaña (`#/ventas` debe conservarse).
  4. Chrome/Edge: apagar el Wi-Fi, vender, reconectar (la venta sube sola). **Safari en iPhone solo registra el service worker con HTTPS.**
- Lector de pantalla (NVDA/VoiceOver) en Vender y Tienda: **sin probar**; la estructura pasa axe, pero conviene una pasada humana.
