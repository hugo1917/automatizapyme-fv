# Revisión de seguridad (S3) — contra la lista OWASP Top 10 (2021)

Alcance: las ~155 rutas de `src/`. Método: lectura del código + pruebas automáticas (`tests/f0-aislamiento`, `f0-seguridad`, `api_offline`, `integraciones`) + `npm audit` + prueba de CSP en navegador.

| OWASP | Qué se revisó | Resultado |
|---|---|---|
| **A01 Control de acceso** | Toda ruta de negocio pasa por `guard(permiso, módulo)`; una prueba falla si aparece una ruta sin guardia que no esté en la lista de públicas. Aislamiento por negocio con **RLS** en PostgreSQL (rol `app_runtime`); prueba cruzada entre dos negocios en cada módulo. Permisos por sucursal. API: alcances por llave. | ✅ Sin hallazgos. |
| **A02 Fallas criptográficas** | PIN con `scrypt` + sal; comparaciones con `timingSafeEqual`; sesiones firmadas con HMAC (`APP_SECRET`); llaves de API y códigos de recuperación guardados como hash; firma HMAC en webhooks de pagos y WhatsApp. HTTPS opcional. | ⚠️ Teléfono, correo y datos fiscales se guardan **en claro** en la base (S8 pendiente). |
| **A03 Inyección** | Todas las consultas usan parámetros (`$1…`); los pocos fragmentos de SQL dinámico son constantes del código. Salida HTML escapada (`esc`) en el panel y la tienda; XML del CFDI escapado; CSV con protección contra fórmulas. CSP sin scripts en línea. | ✅ |
| **A04 Diseño inseguro** | Idempotencia en ventas, pedidos de API y webhooks; montos de cobro los fija el servidor; límites de intentos en login, PIN, cupones y altas. | ✅ |
| **A05 Configuración** | `production` exige `APP_SECRET` y RLS activo; cabeceras `nosniff`, `Referrer-Policy`, CSP en panel, tienda, página de cobro y `/docs`; `x-powered-by` desactivado. Cuerpo JSON ≤ 100 kb. | ✅ |
| **A06 Componentes vulnerables** | `npm audit` = 0; versiones fijas. | ✅ (repetir antes de cada entrega) |
| **A07 Autenticación** | Bloqueo por intentos (por usuario y por IP), cambio de PIN pidiendo el actual, cierre de sesión en todos los dispositivos, recuperación del dueño. Llaves de API revocables y con vencimiento. | ✅ |
| **A08 Integridad** | Webhooks firmados; la factura timbrada bloquea devoluciones; migraciones versionadas y con prueba de RLS en cada tabla con `business_id`. | ✅ |
| **A09 Registro y monitoreo** | Bitácora de acciones sensibles (precios, ajustes, llaves, revisión de ventas); `request_id` en cada error; el secreto de las llaves nunca se registra (prueba). | ✅ |
| **A10 SSRF** | El servidor solo llama a hosts fijos (Meta, proveedores de pago configurados); no hay URLs que el usuario controle para peticiones salientes. | ✅ |

## Riesgos aceptados / pendientes
1. **S8** datos personales en claro dentro de la base (mitigar con BitLocker y respaldos cifrados).
2. Límite de uso de la API **por proceso** (no compartido entre procesos).
3. `style-src 'unsafe-inline'` en el panel (solo estilos).
4. Si `HOST=0.0.0.0` y no hay HTTPS, el tráfico de la red local va sin cifrar: usar HTTPS (RUNBOOK §9) o `HOST=127.0.0.1`.
5. PGlite: una sola operación a la vez; para varias cajas, PostgreSQL instalado.
