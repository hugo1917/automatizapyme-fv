# Entrega F — Endurecimiento y entrega final (v3.5.0)

## Interfaz (U11)
| Código | Qué se hizo |
|---|---|
| U11.1 | El script único de `index.html` (≈300 líneas) se separó en `public/js/*.js`: un archivo por área (`vender`, `inventario`, `compras`, `fiado`, `reportes`, `equipo-ajustes`, `sucursales`, `pedidos`, `clientes`, `main`) más los de cada entrega (`campanas`, `cuenta`, `operacion`, `charts`, `analitica`, `integraciones`, `apikeys`, `offline`, `ruta`). **Son scripts clásicos que comparten funciones (sin compilar), no módulos ES**: las pantallas se llaman entre sí y convertirlas a `import/export` obligaba a reescribir casi todo sin ganar nada visible. |
| U11.2 | La pantalla vive en la dirección (`#/clientes`): recargar la conserva y Atrás/Adelante funcionan. |
| U11.3 | Esqueleto "Cargando…" al abrir cada pantalla; si la carga falla aparece un mensaje con **Reintentar**. |
| U11.4 | Las tablas tienen desplazamiento propio; sin desbordes horizontales a 360 px en ninguna de las 23 pantallas. |
| U11.5 | Gráficas SVG propias (Entrega C). |
| U11.6 | **CSP en el panel**: `script-src 'self'`, sin `unsafe-inline` en scripts, `object-src 'none'`, `frame-ancestors 'none'`. Los *estilos* en línea se conservan (`style-src 'unsafe-inline'`) porque los colores dinámicos y anchos se escriben con atributos `style`; el riesgo que cubre la CSP (ejecutar scripts inyectados) queda cerrado. |
| U11.7 | Auditoría automática con axe-core (WCAG 2 A/AA): **0 violaciones** en el panel (login, Vender, Me queda, Pedidos, Clientes, Tablero, Ventas, Ajustes) y en la tienda pública, tras corregir contrastes. Foco visible en todo y Vender se opera con teclado. |
| U11.8 | Logo, ícono (192/512), favicon, `theme-color` y manifest. |
| U11.9 | Hoja de estilos de impresión (sin menú, botones ni avisos; tarjetas sin sombra). |

## Seguridad
- **S1** (PIN y recuperación): hechos en la Entrega A.
- **S2** CSP en el panel: arriba.
- **S3** Revisión de rutas: `docs/SEGURIDAD-REVISION.md`.
- **S4** `npm audit`: **0 vulnerabilidades** (se actualizaron `body-parser` y `qs`; `uuid` de `exceljs` se fuerza a ≥ 11.1.1 con `overrides`). Versiones **fijas** en `package.json` y `package-lock.json`; usa `npm ci` para instalar exactamente lo probado.
- **S5** La prueba `f0-aislamiento` exige guardia en toda ruta de negocio; las rutas públicas están en una lista explícita (se agregaron `/webhooks/payments/:provider`, `/v1/openapi.json`, `/docs`).
- **S6** HTTPS local: el servidor ya lee `HTTPS_KEY` y `HTTPS_CERT`; el procedimiento con `mkcert` está en `docs/RUNBOOK-LOCAL.md` §9.
- **S7** Rotación de `APP_SECRET`: `docs/RUNBOOK-LOCAL.md` §10.
- **S8** Cifrado de campos: **no se hizo** (ver "Pendiente").
- **S9** Revisión legal: fuera del código.

## Calidad
Resultados medidos en `docs/CALIDAD.md`. Suite: **169 pruebas** en PGlite y en PostgreSQL 16.

## Pendiente (decisiones para ti)
1. **S8 – cifrado por campo** de teléfono, correo y datos fiscales. Teléfono y correo se usan para entrar, buscar y evitar duplicados; cifrarlos obliga a guardar además un índice ciego (HMAC) y cambia las búsquedas. Es un trabajo L por separado. Mientras tanto, la protección es: base en tu equipo, disco cifrado (BitLocker) y respaldos guardados cifrados.
2. **S9** aviso de privacidad y parte fiscal con abogado y contador.
3. **Firefox y Safari (iPhone)** no se pudieron abrir en el entorno donde se construyó: hay que revisarlos a mano con la lista de `docs/CALIDAD.md`.
