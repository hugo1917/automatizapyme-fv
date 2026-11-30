# Guía de operación local (Windows)

## 1. Instalar (una vez)
1. Instala **Node.js LTS** desde https://nodejs.org (acepta las opciones por omisión).
2. Descomprime el proyecto, por ejemplo en `C:\AutomatizaPyme`.
3. Abre **PowerShell** en esa carpeta (Shift + clic derecho en la carpeta → "Abrir ventana de PowerShell aquí").
4. Si Windows bloquea el script: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` y responde `S`.
5. Ejecuta `.\Iniciar-AutomatizaPyme.ps1`. Instala lo necesario, crea `.env` con un secreto propio y arranca.

Abre **http://localhost:3000**. Para entrar desde un celular en la misma red usa la dirección que imprime el script (por ejemplo `http://192.168.1.20:3000`).

## 2. Primeros pasos
1. `npm run create-business -- "Mi Tienda" "Tu nombre" 2291234567 TuPIN` (con el servidor apagado) **o** el botón "Crear mi cuenta" en la pantalla de entrada.
2. **Guarda el código de recuperación** que aparece una sola vez. Sin él, si olvidas tu PIN no hay forma de volver a entrar.
3. En **Ajustes** enciende solo los módulos que vas a usar.
4. Da de alta a tu equipo en **Equipo**.

## 3. Uso diario
- Encender: `.\Iniciar-AutomatizaPyme.ps1`. Apagar: `Ctrl + C` en esa ventana (no cierres la ventana con la X mientras se guarda).
- Respaldo: apaga el servidor y ejecuta `.\Respaldar-AutomatizaPyme.ps1`. Guarda los últimos 14 en `backups\`. **Copia esa carpeta a una USB o a otra computadora**: un respaldo en el mismo disco no te protege si el disco falla.
- Revisión: `npm run doctor`.

## 4. Actualizar
1. Apaga el servidor y haz un respaldo.
2. Descomprime la versión nueva **encima** de la carpeta (no borres `data`, `backups` ni `.env`).
3. `npm install` y enciende. Las migraciones se aplican solas.

## 5. Volver atrás
`npm run restore` restaura el respaldo más reciente (antes guarda uno de seguridad llamado `automatizapyme-antes-de-restaurar-…`). Para uno específico: `npm run restore -- backups\automatizapyme-20260101-200000.tar.gz`. Si además cambiaste de versión, vuelve a poner la carpeta anterior.

## 6. Que arranque con Windows (opcional)
Programador de tareas → Crear tarea básica → "Al iniciar sesión" → Acción: programa `powershell.exe`, argumentos `-ExecutionPolicy Bypass -File "C:\AutomatizaPyme\Iniciar-AutomatizaPyme.ps1"`. Para respaldos nocturnos, otra tarea diaria con `Respaldar-AutomatizaPyme.ps1` (apaga el servidor antes, o programa un horario en que esté apagado).

## 7. Problemas frecuentes
| Síntoma | Qué hacer |
|---|---|
| "No se puede cargar el archivo … porque la ejecución de scripts está deshabilitada" | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `EADDRINUSE` / "El puerto 3000 ya está en uso" | Hay otra ventana de AutomatizaPyme abierta. Ciérrala o cambia `PORT` en `.env` |
| El celular no abre la dirección | Misma red Wi-Fi; `HOST=0.0.0.0` en `.env`; permite Node.js en el Firewall de Windows (aviso al primer arranque) |
| La dirección IP cambió | Normal en Wi-Fi; revisa la que imprime el script o reserva una IP fija en tu router |
| "Falta APP_SECRET" | Ejecuta `npm run setup` |
| "el respaldo … está encendido" | Apaga AutomatizaPyme antes de respaldar o restaurar |
| Olvidé mi PIN | Pantalla de entrada → **Olvidé mi PIN** (necesitas el código de recuperación). Un empleado: el dueño usa **Equipo → Restablecer PIN** |
| Las campañas no envían | Fuera de 9:00–20:59, tope diario alcanzado, plantilla no aprobada o WhatsApp sin conectar; el detalle de la campaña lo explica |
| Quiero empezar de cero | Respalda, apaga y borra la carpeta `data` (pierdes todo) |

## 8. HTTPS y acceso desde fuera
En la red local, `http://` funciona. Para recibir webhooks de WhatsApp o abrir la tienda a clientes por internet necesitas una dirección pública con HTTPS (un túnel como Cloudflare Tunnel o ngrok, o un dominio con certificado). Si tienes certificado: `HTTPS_KEY` y `HTTPS_CERT` en `.env`. No expongas el puerto de tu PC directamente a internet sin HTTPS.

## 9. Seguridad básica
- No uses `npm run demo` con datos reales ni dejes las cuentas de ejemplo activas.
- No compartas `.env` ni subas `data` o `backups` a repositorios públicos.
- Cambia los PIN iniciales del equipo desde **Mi cuenta**.

## 9. HTTPS local con certificado de confianza (opcional, S6)
Sirve para que el celular pueda instalar la app y guardar ventas sin internet (un service worker exige HTTPS fuera de `localhost`).
1. Instala **mkcert** (`winget install FiloSottile.mkcert` o `choco install mkcert`) y ejecuta `mkcert -install` una vez.
2. En la carpeta del proyecto: `mkdir certs; mkcert -key-file certs\key.pem -cert-file certs\cert.pem localhost 127.0.0.1 192.168.1.20` (cambia la IP por la de tu PC).
3. En `.env`: `HTTPS_KEY=certs/key.pem` y `HTTPS_CERT=certs/cert.pem`. Reinicia y abre `https://localhost:3000`.
4. Para que el **celular** confíe, instala en él el certificado raíz (`mkcert -CAROOT` muestra dónde está `rootCA.pem`). Sin eso verá una advertencia.
No expongas el puerto a internet directamente; para eso usa un túnel o un dominio con certificado público.

## 10. Rotar `APP_SECRET` (S7)
Cuándo: sospechas que se filtró, o se fue alguien con acceso al `.env`.
1. Apaga el servidor y haz un respaldo.
2. Ejecuta `node scripts/setup.mjs --rotate` (genera uno nuevo en `.env`) o pon tú una cadena larga al azar de 32+ caracteres.
3. Enciende. **Efecto:** todas las sesiones abiertas se cierran (hay que volver a entrar con teléfono y PIN). **Los datos no cambian.** Los PIN y las llaves de API se guardan como hash independiente: siguen sirviendo.
4. Si usas `PAYMENTS_WEBHOOK_SECRET` derivado de `APP_SECRET` (no lo definiste), actualiza ese secreto también en tu proveedor.

## 11. Probar tu instalación en 15 minutos (Windows limpia)
Instalar Node (3 min) → descomprimir → `.\Iniciar-AutomatizaPyme.ps1` (3 min con descarga) → abrir `http://localhost:3000` → "Crear mi cuenta" → guardar el código de recuperación → Ajustes: encender módulos → "Primeros pasos". `npm run doctor` confirma que todo está en orden.
