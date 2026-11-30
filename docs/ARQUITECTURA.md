# Arquitectura final (Nivel 3, local)

```
 Navegador / celular (PWA)                      Otros programas
  public/index.html + public/js/*.js            (tienda web, hojas…)
  IndexedDB: cola de ventas sin internet              │ llave apk_…
            │  HTTP(S) + sesión (Bearer)              ▼
            ▼                                   /v1  (api.js)
 ┌────────────────────────── Node 22 · Express 5 ───────────────────────────┐
 │ app.js (núcleo: ventas, inventario, usuarios)   online.js (tienda pública)│
 │ crm · loyalty · marketing · payments · accounting · invoicing             │
 │ analytics · forecast · pricing · operacion · returns · api                │
 │ guard(permiso, módulo) → tenantContext{businessId}                        │
 └───────────────┬───────────────────────────────────────┬──────────────────┘
                 │ SQL parametrizado + RLS                │ outbox_events
                 ▼                                         ▼
     PGlite (por omisión, en ./data/pg)         worker.js (en el mismo proceso
     o PostgreSQL (DATABASE_URL)                 o aparte): avisos WhatsApp,
                                                 pronóstico nocturno, limpieza,
                                                 vencimiento de cobros
```

## Decisiones tomadas
| # | Decisión | Por qué |
|---|---|---|
| D-1 | Pronóstico en Node (escalera de métodos, sin Python) | un solo runtime, instalación de 15 min |
| D-2 | PGlite por omisión + PostgreSQL opcional | cero instalación para empezar; PostgreSQL para varias cajas |
| D-3 | Modularizar la interfaz en `public/js/`, **sin React/Vite** | sin compilación, menor riesgo, mismo resultado visual |
| D-4 | Un negocio = un `business_id` con RLS en todas las tablas | aislamiento verificado por pruebas |
| D-5 | Cola de eventos transaccional (outbox) | nada se pierde si falla un envío |
| D-6 | Precios con IVA incluido; `tax_kind` fijado en cada partida | reportes y facturas coherentes |
| D-7 | Pagos y facturación **simulados** con adaptadores reales esqueleto | se prueba de punta a punta sin cuentas reales |
| D-8 | Ventas sin internet con `client_key` idempotente | un reintento nunca duplica ni descuenta dos veces |

## Mapa de archivos
`src/` (servidor, un archivo por módulo) · `db/migrations/001…011` · `public/` (panel, `sw.js`, `manifest`) · `scripts/` (respaldo, restauración, demo, doctor, pronóstico…) · `tests/` (169 pruebas) · `docs/`.
