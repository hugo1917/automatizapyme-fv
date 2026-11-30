# Manual de seguridad y privacidad

> Borrador técnico. El aviso de privacidad y el tratamiento de datos deben revisarlos **un abogado** antes de usar datos reales de clientes (S9).

## Qué datos se guardan
| Dato | De quién | Para qué | Dónde |
|---|---|---|---|
| Nombre, teléfono, PIN (solo su hash), rol | Tu equipo | Entrar y permisos | tabla de usuarios |
| Nombre, teléfono, correo (opcional), notas, permisos de avisos y promociones | Clientes | Pedidos, lealtad, avisos | CRM |
| Historial de compras, puntos | Clientes | Lealtad, segmentos | ventas y lealtad |
| RFC, razón social, régimen, CP, uso de CFDI | Clientes que piden factura | Facturar | datos fiscales |
| Movimientos de inventario, ventas, costos | El negocio | Operar | base de datos |
| Bitácora de acciones | Tu equipo | Control interno | auditoría |
| Llaves de API | El negocio | Integraciones | solo su hash |

Todo vive **en tu computadora** (carpeta `data\` o tu PostgreSQL). Solo salen datos hacia WhatsApp/Meta (si lo activas y con permiso del cliente) y hacia el proveedor de pagos o el PAC si los activas.

## Cuánto tiempo
- Datos de clientes: mientras haya relación; se borran a petición (Cancelación).
- Ventas: se conservan sin nombre tras una cancelación (son registros contables; el SAT pide conservar 5 años).
- Eventos técnicos de la cola: 30 días; registro de avisos enviados: 90 días; contadores de intentos de acceso: 2 días (limpieza nocturna).
- Respaldos: los últimos 14.

## Derechos ARCO (LFPDPPP) — Clientes → perfil
- **Acceso:** el dueño descarga todo lo que hay de la persona (incluye datos fiscales).
- **Rectificación:** se edita el perfil.
- **Cancelación:** borra nombre, teléfono, correo, notas, permisos y datos fiscales; las ventas quedan anónimas. No procede si tiene saldo de fiado pendiente.
- **Oposición:** quitar el permiso de promociones (siempre disponible; "BAJA" por WhatsApp lo registra solo).

## Cómo se protege
PIN con hash `scrypt`; bloqueo tras varios intentos; aislamiento por negocio en la base (RLS); permisos por rol y sucursal; CSP en el panel; HTTPS opcional; llaves de API con alcances; bitácora. Revisión completa: `docs/SEGURIDAD-REVISION.md`.

## Lo que tienes que hacer tú
1. Activa **BitLocker** (o cifrado de disco) en la computadora que guarda los datos.
2. Respalda a diario y **copia los respaldos a otra computadora o USB**; guárdalos bajo llave.
3. No compartas el PIN ni el código de recuperación; cada persona con su cuenta.
4. Da de baja de inmediato a quien salga del equipo (Equipo → desactivar) y revoca sus llaves de API.
5. Si cambias de computadora: respalda, copia `data\` y `.env`, instala y restaura.

## Si pasa un incidente (pérdida, robo de equipo, sospecha de acceso)
1. **Contener:** apaga el servidor; si fue robo de equipo, cambia los PIN desde otra instalación restaurada y revoca llaves/tokens de WhatsApp y del proveedor de pagos.
2. **Rotar** `APP_SECRET` (RUNBOOK §10).
3. **Evaluar:** revisa la Bitácora (¿quién, cuándo, qué?) y `npm run doctor`.
4. **Avisar:** si hubo acceso a datos personales, la ley exige informar a los titulares afectados sin demora; consulta a tu abogado.
5. **Restaurar** desde un respaldo anterior al incidente si hubo alteración de datos.
