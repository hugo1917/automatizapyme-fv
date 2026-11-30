# AutomatizaPyme

Sistema para pequeños negocios (inventario, ventas, fiado, proveedores, tienda en línea, clientes, lealtad y campañas de WhatsApp). Corre **en tu propia computadora** (Windows, macOS o Linux), sin servicios en la nube. Cada acción común es **una sola llamada**, para que la interfaz mantenga la regla de 3 toques.

| Fase | Qué incluye | Documento |
|---|---|---|
| F0 | Aislamiento por negocio, alta de cuentas, cola de eventos, observabilidad, CI | `docs/F0-cimientos.md` |
| F1 | Multisucursal, traspasos, permisos por sucursal | `docs/F1-sucursales.md` |
| F2 | Tienda en línea y pedidos para recoger | `docs/F2-pedidos-en-linea.md` |
| F3 | CRM, segmentos, lealtad, cupones, derechos ARCO | `docs/F3-crm-lealtad.md` |
| F4 | Campañas de WhatsApp con medición; cuentas, PIN y recuperación | `docs/F4-campanas.md` |
| B | Devoluciones, importar productos, bitácora, historial de compras, primeros pasos | `docs/B-operacion.md` |
| C | Tablero, pronóstico de demanda, baja rotación y precios sugeridos | `docs/F5-analitica.md` |
| D | Cobros con link, paquete para el contador y facturación CFDI simulada | `docs/F6-integraciones.md` |
| E | API pública con llaves y ventas sin internet (PWA) | `docs/F7-api.md` |
| F | Interfaz modular con CSP, seguridad, calidad y entrega final | `docs/F8-endurecimiento.md`, `docs/SEGURIDAD-REVISION.md`, `docs/CALIDAD.md` |

Más: `docs/MANUAL-DUENO.md` (guía no técnica), `docs/SEGURIDAD-Y-PRIVACIDAD.md`, `docs/ARQUITECTURA.md`, `docs/COSTOS.md`, `docs/HITO-B-LISTA.md`.

Instalación y operación diaria en Windows: **`docs/RUNBOOK-LOCAL.md`**. Cambios por versión: `CHANGELOG.md`.

## Inicio rápido
Necesitas [Node.js](https://nodejs.org) 20 o más nuevo (LTS). En PowerShell, dentro de la carpeta del proyecto:
```powershell
.\Iniciar-AutomatizaPyme.ps1     # instala, crea .env y arranca (la primera vez tarda un poco)
```
o, a mano:
```bash
npm install
npm run setup            # crea .env con un secreto propio
npm start                # http://localhost:3000
npm run demo             # prueba con el minisúper de ejemplo (base aparte en ./data-demo)
npm test                 # 169 pruebas sobre PostgreSQL real en memoria (PGlite)
```
Accesos del modo demo (teléfono / PIN): dueña `2291110001`/`1111`, cajero `2291110002`/`2222`, cajera `2291110003`/`3333`, almacén `2291110004`/`4444`. **Nunca uses el modo demo con un negocio real.**

## Comandos
| Comando | Para qué |
|---|---|
| `npm start` | Arranca el servidor (lee `.env`) |
| `npm run dev` | Igual, y se reinicia al cambiar el código |
| `npm run demo` | Datos de ejemplo en `./data-demo` |
| `npm run setup` | Crea `.env` (no sobrescribe) |
| `npm run doctor` | Revisa Node, dependencias, `.env`, respaldos y puerto |
| `npm run backup` | Respaldo en `./backups` (conserva los últimos 14); con el servidor apagado |
| `npm run restore` | Restaura el respaldo más reciente (antes guarda uno de seguridad) |
| `npm run reset-demo -- --si` | Borra la base local y recarga los ejemplos |
| `npm run create-business -- "Tienda" "Dueño" 2291234567 738291` | Crea un negocio sin abrir el navegador |
| `npm run worker` | Proceso aparte para eventos/campañas (solo con PostgreSQL externo) |
| `npm run jobs` | Avisos diarios (programar a las 20:00) |

Todas las opciones están en `.env.example`: `PORT`, `HOST` (`0.0.0.0` = otros dispositivos de tu red; `127.0.0.1` = solo esta PC), `DATA_DIR`, `BACKUP_DIR`, `DATABASE_URL`, `WORKER_INLINE`, `HTTPS_KEY`/`HTTPS_CERT`, `WHATSAPP_*`.

## Interfaz web
El servidor sirve su propia interfaz en **http://localhost:3000**. Cada rol ve solo sus pestañas y los módulos apagados no aparecen hasta que el dueño los enciende en **Ajustes**. Archivos: `public/index.html` (panel), `public/campanas.js` (Campañas), `public/cuenta.js` (Mi cuenta y recuperación), `public/styles.css`. Sin dependencias ni paso de compilación.

## PostgreSQL propio (opcional)
Por omisión la base es PGlite (PostgreSQL embebido) en `./data/pg`. Para usar tu propio PostgreSQL 14+, define `DATABASE_URL` en `.env`; las migraciones se aplican solas al arrancar. Para probar contra PostgreSQL real: `TEST_PG=postgresql://usuario:clave@host:5432/postgres npm test`.

## WhatsApp
Con `WHATSAPP_SIMULATE=1` nada sale de verdad (pruebas). Para enviar de verdad: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN` y `WHATSAPP_APP_SECRET`, y apunta el webhook de Meta a `/webhooks/whatsapp` (necesita una dirección pública con HTTPS). Las promociones solo se envían con plantillas aprobadas por Meta; ver `docs/F4-campanas.md`.

## Modelo de datos
```mermaid
erDiagram
  businesses ||--o{ users : tiene
  businesses ||--o{ business_modules : activa
  businesses ||--o{ products : tiene
  businesses ||--o{ suppliers : tiene
  businesses ||--o{ customers : tiene
  users ||--o{ sales : vende
  sales ||--|{ sale_items : contiene
  products ||--o{ sale_items : se_vende_en
  products ||--o{ product_suppliers : lo_surte
  suppliers ||--o{ product_suppliers : surte
  suppliers ||--o{ purchase_orders : recibe
  purchase_orders ||--|{ purchase_order_items : contiene
  customers ||--o{ receivable_entries : cargos_y_abonos
  sales ||--o| receivable_entries : fiado
  suppliers ||--o{ supplier_bills : cobra
  supplier_bills ||--o{ supplier_payments : se_paga_con
  businesses ||--o{ audit_log : registra
  businesses ||--o{ notification_log : avisa
```
Tablas nuevas del Nivel 2: `businesses`, `business_modules`, `suppliers`, `product_suppliers`, `purchase_orders(+_items)`, `customers`, `receivable_entries`, `supplier_bills`, `supplier_payments`, `audit_log`, `notification_log`. Columnas nuevas: `users(name, pin_hash, role, active, business_id)`, `products.business_id`, `sales(business_id, payment_type, customer_id)` y `sale_items.cost`.

**Migración sin pérdida** (`db/migrations/001_nivel2.sql`): conserva los ids originales. Cada usuario del Nivel 1 se vuelve dueño de su negocio, los productos y ventas se asignan a ese negocio y el costo histórico se copia a `sale_items.cost`. Es idempotente y está dentro de una transacción. La prueba `migration.test.js` verifica conteos, sumas e ids antes y después.

## Roles y permisos
```mermaid
flowchart LR
  D[Dueño] --> T[Todo: módulos, equipo, precios, utilidad, reportes, cuentas, exportar]
  A[Encargado de almacén] --> I[Inventario y ajustes]
  A --> C[Proveedores, reposición y compras]
  A --> K[Ve costos]
  J[Cajero] --> V[Vender contado o fiado]
  J --> X[Consultar existencias sin costo]
  J --> L[Consultar clientes: nombre y saldo]
```
| Acción | Dueño | Almacén | Cajero |
|---|:-:|:-:|:-:|
| Vender (contado y fiado) | ✅ | ❌ | ✅ |
| Ver existencias | ✅ | ✅ | ✅ (sin costos) |
| Ajustar inventario / editar productos | ✅ | ✅ | ❌ |
| Cambiar precios | ✅ | ❌ | ❌ |
| Proveedores, reposición, pedidos | ✅ | ✅ | ❌ |
| Clientes y abonos | ✅ | ❌ | solo consulta |
| Cuentas por pagar | ✅ | ❌ | ❌ |
| Utilidad, reportes, exportar | ✅ | ❌ | ❌ |
| Equipo y módulos | ✅ | ❌ | ❌ |

La matriz vive en `src/permissions.js` y se aplica en el servidor en cada petición. El rol se lee de la base y no del token, así que desactivar o cambiar a alguien surte efecto de inmediato.

## Reposición (días restantes)
- Promedio diario = piezas vendidas en 28 días ÷ 28.
- Días restantes = existencias ÷ promedio diario.
- Se pide cuando existencias ≤ promedio × plazo del proveedor + mínimo.
- Meta = promedio × (plazo + 7 días de cobertura) + mínimo. Se pide lo que falta, redondeado al paquete del proveedor.

## Criterios de aceptación → pruebas
| Criterio | Prueba |
|---|---|
| El cajero no ve costos ni utilidad | `permissions.test.js` |
| Orden sugerida = cálculo manual (≥ 90%) | `replenish.test.js` (10/10) |
| El abono actualiza el saldo al instante | `negocio.test.js` |
| Apagar y encender módulos sin perder datos | `negocio.test.js` |
| Migración sin pérdida | `migration.test.js` |
| Auditoría de ventas, ajustes y precios | `permissions.test.js` |
