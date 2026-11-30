# F0 · Cimientos y seguridad base

## Qué cambia
- **Aislamiento por negocio con RLS.** Cada petición de un negocio corre con `SET LOCAL ROLE app_runtime` y `app.business_id` fijado: PostgreSQL filtra por negocio aunque el código olvide un `WHERE`. Una prueba falla si alguna tabla con `business_id` queda sin RLS, y otra si alguna ruta de negocio no pasa por el guard.
- **Alta de negocios** (`POST /signup`): PIN de 6 a 8 números no obvios, teléfono único, máximo 5 altas por hora por conexión.
- **Límite de intentos de login:** 5 fallos por usuario (30 por conexión) bloquean 15 minutos. Se guarda en la base, así que sirve con varias instancias. El mensaje es igual exista o no el usuario.
- **Sin cuentas de ejemplo por omisión.** Los botones de demo solo aparecen si el servidor corre con `SEED_DEMO=1` o `ALLOW_DEMO=1`. `node db/disable-demo.js` desactiva las cuentas de ejemplo.
- **Cola de eventos (outbox).** Ventas, ajustes, cambios de precio y abonos guardan su evento en la misma transacción. Un worker los consume con reintentos con espera, "dead letter" y un "lease" para que nadie los procese dos veces. Hoy solo registra; en F2 y F5 cada tipo tendrá su manejador.
- **Observabilidad:** logs JSON con `request_id`, `/healthz`, `/readyz`, `/metrics` (con `METRICS_TOKEN`), encabezados de seguridad y errores sin detalles internos.
- **Diseño claro** (`public/styles.css`): tokens y componentes compartidos, y pantalla de crear cuenta.
- **CI** en GitHub Actions: pruebas con PostgreSQL en proceso y con PostgreSQL real, y revisión de dependencias.

## Variables de entorno
| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Base PostgreSQL (obligatoria en producción) |
| `APP_SECRET` | Firma de sesiones (obligatoria en producción) |
| `NODE_ENV=production` | Activa HSTS y exige RLS al arrancar |
| `METRICS_TOKEN` | Habilita `/metrics` con `Authorization: Bearer <token>` |
| `WORKER_INLINE=0` | No correr el worker dentro del servidor (si lo corres aparte) |
| `SEED_DEMO=1` | Solo local: carga el minisúper de ejemplo y muestra los botones demo |
| `LOG_LEVEL` | `info` (por omisión), `debug` o `silent` |
| `DB_POOL_MAX` | Conexiones máximas (10 por omisión) |

## Actualizar tu despliegue (Render + Neon)
1. En tu PC: `git add .`, `git commit -m "F0: aislamiento, alta, cola y observabilidad"`, `git push`. Render despliega solo.
2. Al arrancar se aplica la migración `002`, que crea el rol `app_runtime`. Si el log dice `permission denied`, ejecuta esto una vez en el **SQL Editor** de Neon y vuelve a desplegar:
   `CREATE ROLE app_runtime NOLOGIN NOBYPASSRLS; GRANT app_runtime TO neondb_owner;`
3. En producción el servidor **no arranca** si RLS no está activo (falla cerrado). Si pasa, el log explica la causa.
4. En Render → Settings → **Health Check Path**: `/readyz`.
5. Desactiva las cuentas de ejemplo (PowerShell, en tu PC):
   `$env:DATABASE_URL="postgresql://..."` y luego `node db/disable-demo.js`.

## Alertas recomendadas (Grafana Cloud, Better Stack o UptimeRobot)
- `/readyz` falla más de 2 minutos.
- Más del 2% de respuestas 5xx en 5 minutos (`http_requests_total`).
- Latencia p95 mayor a 1.5 s (`http_request_duration_seconds`).
- `outbox_oldest_pending_seconds` mayor a 300 o `outbox_dead` mayor a 0.
- Aumento brusco de `login_failures_total`.

## Límites conocidos
- Las rutas sin negocio (login, alta, worker, tareas diarias) corren como dueño de la base: están enumeradas y probadas, y toda ruta de negocio pasa por el guard.
- Cada consulta de un negocio es una transacción corta (más viajes a la base). Si pesa, se pasa a una transacción por petición.
- Sin Content-Security-Policy todavía: la interfaz usa scripts en línea y se resuelve al migrar a React (F1).
- Probado en PostgreSQL 16 real, incluido un usuario sin superpoderes como el de Neon. **No** probado en el propio Neon.
