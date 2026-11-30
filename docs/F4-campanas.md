# F4 · Campañas de WhatsApp

Para escribirle por WhatsApp a quienes ya aceptaron promociones (por ejemplo, clientes en riesgo de perderse) **y medir si funcionó**. Pestaña **📣 Campañas** (solo dueño; módulo `campaigns`, que necesita `crm` y `whatsapp`).

## Cómo se usa
1. **Plantillas.** WhatsApp solo deja escribir primero con mensajes aprobados por Meta. Crea la plantilla (`+ Plantilla`), envíala a aprobar en tu cuenta de WhatsApp Business con el *nombre técnico* que muestra la pantalla y, cuando Meta la apruebe, pulsa **Marcar como aprobada**. Con **Enviarme una prueba** recibes el mensaje en el teléfono del dueño.
2. **Nueva campaña** (4 pasos): qué enviar → a quién (segmentos + grupo de control, 10 % por omisión) → revisar (cuántas personas, por qué se excluyó a otras y 3 mensajes reales de ejemplo) → enviar ahora o programar.
3. **Detalle y medición.** Enviados, entregados, leídos, respondieron, pidieron baja, fallidos; **¿Regresaron?** compara a quien recibió el mensaje contra el grupo de control durante 7 días; uso del cupón.

## Reglas que el sistema hace cumplir
| Regla | Dónde |
|---|---|
| Solo se escribe a quien aceptó promociones; se vuelve a revisar justo antes de cada envío | `runCampaigns` |
| Las promociones deben incluir cómo darse de baja ("Responde BAJA") | `checkTemplate` |
| Quien responde BAJA / "ya no me escriban" queda sin permiso y recibe una confirmación; "cancelar mi pedido" no cuenta | `isStop`, `processWebhook` |
| Horario de 9:00 a 20:59 (hora de México) | `runCampaigns` |
| Tope diario (250 por omisión) y días mínimos entre mensajes (7) | Ajustes de campañas |
| Grupo de control estable (misma persona, mismo grupo) y nunca se le escribe | `inHoldout` |
| "Máximo una vez": si el servidor se cae a medio envío, ese mensaje se marca fallido y **no** se reintenta | `runCampaigns` |
| La audiencia se congela al lanzar; si alguien retira su permiso o se elimina, se omite | `launch` |
| El webhook de Meta exige firma válida (`WHATSAPP_APP_SECRET`) | `validSignature` |
| Cada negocio solo ve sus plantillas, campañas y ajustes (RLS) | pruebas 20 y 22 |

## Cómo leer la medición
- La **diferencia contra el control** es lo que importa: mucha gente regresa sin que le escribas.
- Con menos de 30 personas en cada grupo el sistema avisa que puede ser casualidad.
- Mientras no pasen 7 días se marca **Medición parcial**.
- Es una estimación, no una prueba: una compra puede tener otras causas.

## Límites conocidos
- Sin WhatsApp Business conectado, todo funciona en modo simulado (`WHATSAPP_SIMULATE=1`), pero no sale ningún mensaje real.
- Los estados de entrega y las bajas llegan por webhook: requieren una dirección pública con HTTPS. En una PC de casa o negocio se puede usar un túnel; sin él, las campañas se envían pero no se registran entregas ni bajas automáticas.
- Meta puede rechazar o pausar plantillas; el estado se actualiza por el mismo webhook, o a mano.

## Pruebas
`tests/f4-campanas.test.js` (22 casos + 2 de reclamo de la fila) y `tests/cuentas.test.js`.
