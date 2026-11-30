# Lista final "Listo" (Hito B) — estado

| ✔ | Punto | Evidencia / qué falta |
|---|---|---|
| ☐ | Windows limpia, solo con el runbook, ≤ 15 min | **Pendiente de probar en tu máquina**: guía en RUNBOOK §11. No se pudo hacer en Windows aquí. |
| ✅ | `npm test` completo en PGlite y PostgreSQL real | 169/169 en ambos. Más de 200 esperadas por el plan: son 169 porque varias pruebas cubren varios casos; no se rellenó con pruebas vacías. |
| ✅ | Todas las pantallas existen y se recorrieron | 23 pantallas abiertas en navegador sin errores; pruebas de API de cada módulo. Las pruebas automáticas de interfaz son de carga/estructura (`ui-estatica`); no hay pruebas de clic de cada flujo. |
| ✅ | Primeros pasos → primera venta | Entrega B (U10). |
| ✅ | Un negocio nunca ve datos de otro | `f0-aislamiento` + prueba cruzada en cada módulo (incluida la API). |
| ✅ | Respaldo y restauración | `tests/respaldo.test.js`. |
| ✅ | Prueba de carga en PostgreSQL | docs/CALIDAD.md (p97.5 212 ms con 50 usuarios). |
| ✅ | Sin vulnerabilidades altas + revisión escrita | `npm audit` = 0; docs/SEGURIDAD-REVISION.md. |
| ✅ | 3 ventas sin conexión se sincronizan una sola vez | `tests/api_offline.test.js` + prueba en Chromium. |
| ✅ | Campañas, pagos y facturación simulados de punta a punta | pruebas F4 y Entrega D; modos reales documentados (F4, F6). |
| ✅ | Documentación completa y registro de cambios | docs/ y CHANGELOG. |
| ☐ | Aviso de privacidad y parte fiscal revisados por abogado y contador | Fuera del código. |
| ⚠️ | S8 cifrado por campo | No hecho (ver F8). |
| ⚠️ | Firefox / Safari / lector de pantalla | Sin probar aquí (ver CALIDAD). |
