# Cambios

## 3.7.0 · Navegación reorganizada
- Se acabó la barra larga con desplazamiento: en escritorio hay un **menú lateral** con 6 grupos que se abren y cierran (Mostrador, Inventario, Compras y proveedores, Clientes y marketing, Análisis, Mi negocio); recuerda cuáles dejaste abiertos.
- En celular hay una **barra inferior** con lo más usado y un botón **Más** que abre todas las opciones agrupadas.
- **Buscador de opciones** (botón 🔍 o Ctrl + K): escribe "factura", "puntos" o "deudas" y Enter para ir.
- Una prueba automática garantiza que toda pestaña nueva tenga grupo (ninguna opción se pierde).

## 3.6.0 · Nuevo aspecto y movimiento
- Tema visual nuevo (`public/tema.css`): fondo con degradados suaves, barras de cristal, botones y tarjetas con relieve, logo en degradado.
- Movimiento (`public/js/motion.js`): indicador que se desliza en el menú, entrada escalonada de cada pantalla, ondas al tocar botones, cifras del Tablero que suben, gráficas que se dibujan, ventana emergente con rebote y confeti al vender.
- Todo el movimiento se apaga si el sistema pide "reducir movimiento". Sin cambios en la lógica; axe sigue en 0.

## 3.5.0 · Entrega F — Endurecimiento y entrega final
- Interfaz separada en `public/js/*.js`, **CSP estricta en el panel**, pantalla en la dirección (`#/…`), esqueleto de carga con reintento, tablas sin desbordes, impresión, contraste y foco (axe: 0 violaciones), favicon.
- `npm audit` en 0 (body-parser, qs, uuid) y versiones fijas; `setup --rotate` para cambiar `APP_SECRET`.
- Pruebas: respaldo/restauración automatizada y estructura de la interfaz (169 en total). Carga medida: 50 usuarios, p97.5 ≈ 212 ms.
- Documentación final: F8, revisión de seguridad, seguridad y privacidad, arquitectura, calidad, costos, manual del dueño, lista Hito B.

## 3.4.0 · Entrega E — API y modo sin internet
- API pública `/v1` con llaves (`apk_…`, solo se guarda el hash), alcances finos, sucursales y vencimiento opcionales, límite por minuto, `Idempotency-Key` para crear pedidos, OpenAPI 3 y `/docs`.
- Ajustes → API: crear llave (se muestra una vez), revocar y ver uso. Módulo `api`.
- Ventas sin internet: PWA (manifest + service worker), cola en IndexedDB con `client_key`, envío automático, ventas que ya no alcanzan quedan "por revisar".
- Corrección: el módulo de Campañas, Cobros y Facturación ahora aparece en Ajustes → Módulos.
- Migración 011.

## 3.3.0 · Entrega D — Integraciones
- Cobros con link (proveedor simulado + adaptadores esqueleto), webhook firmado e idempotente, conciliación.
- IVA por producto y paquete mensual para el contador (CSV con BOM y XLSX).
- Facturación CFDI 4.0 simulada con datos fiscales, XML/PDF marcados, cancelación.
- Migración 010; módulos `payments` e `invoicing`.

## 3.2.0 · Entrega C — Analítica
- Tablero con comparativos, metas por sucursal y exportación.
- Pronóstico semanal por producto/sucursal con intervalo, cobertura y pedido desde pronóstico.
- Baja rotación y precios sugeridos (nunca automáticos).
- Tabla de hechos `fact_sales_line`, migración 009, `npm run forecast`, `npm run analytics:backfill`.

## 3.1.0 · Entrega B (operación completa)
- **Devoluciones y cancelación de ventas** (solo dueño): parcial o total, regresa el inventario a la sucursal de la venta, ajusta fiado, puntos y cupón, y sale de los reportes. Pestaña **Ventas**. Migración `008`.
- **Importar productos** desde Excel o CSV con vista previa, errores por fila y plantilla descargable.
- **Historial de pedidos de compra** y **vínculo producto–proveedor** desde la pantalla.
- **Bitácora** con filtros (persona, acción, fechas), "antes y después" de precios y exportación a Excel.
- **Desactivar productos** sin perder historial (no se venden, no salen en la tienda ni en la reposición).
- **Limpieza programada** de `outbox_events`, `notification_log` y `auth_throttle` (el servidor la corre cada hora; también en `npm run jobs`).
- **Por sucursal**: reposición sugerida (`?branch_id=`) y avisos nocturnos con faltantes y corte por sucursal.
- **Primeros pasos**: lista guiada que se marca sola.
- Pruebas: 123 → 135.

## 3.0.0 · Entrega A (F4 terminada y kit local)
- **Campañas de WhatsApp (F4)**: plantillas, asistente de 4 pasos, grupo de control, medición "¿Regresaron?", tope diario y días entre mensajes. Pestaña **Campañas** (solo dueño).
- **Corrección**: al reclamar mensajes de la fila con `LIMIT`, PostgreSQL podía devolver más filas de las pedidas (saltaba el tope diario y retrasaba la cola de eventos). Ahora se reclaman exactamente las pedidas, también con varios procesos a la vez.
- **Cuentas**: cambiar PIN, cerrar sesiones en otros dispositivos, código de recuperación del dueño (`Olvidé mi PIN`), restablecer el PIN de alguien del equipo. Sesiones revocables (`session_version`, migración `007`).
- **PIN**: 6 a 8 números no obvios al crear cuenta y al cambiarlo.
- **Kit local para Windows**: scripts `npm` compatibles con PowerShell, `Iniciar-AutomatizaPyme.ps1`, `Respaldar-AutomatizaPyme.ps1`, `.env.example`, `HOST`, `DATA_DIR`, `BACKUP_DIR`, HTTPS opcional, cierre ordenado de la base.
- Pruebas: 89 → 123.
