# Manual del dueño

Guía sin tecnicismos. Para instalar y respaldar: `docs/RUNBOOK-LOCAL.md`.

## 0. Cómo moverte por la app
- **Computadora:** el menú de la izquierda tiene 6 grupos; toca un grupo para abrirlo. **Ctrl + K** (o 🔍) abre un buscador: escribe lo que quieres hacer ("factura", "deudas", "puntos") y Enter.
- **Celular:** abajo están las opciones más usadas; **Más** abre todas, ordenadas por grupo y con buscador.

## 1. Primeros pasos (la primera vez)
1. **Crea tu cuenta** ("Crear mi cuenta") y **guarda el código de recuperación**: sin él no puedes recuperar tu PIN.
2. Abre **Primeros pasos**: se marca solo conforme avanzas — agregar productos (o importarlos desde Excel/CSV), invitar a tu equipo, encender módulos, configurar la tienda y hacer una venta de prueba.
3. En **Ajustes → Módulos** enciende solo lo que vayas a usar. Apagar un módulo no borra nada.

## 2. Un día normal
- **Mañana:** abre la app; si trabajas con sucursales, elige la tuya arriba. En **Me queda** ves lo que se acaba.
- **Mostrador (Vender):** toca los productos, elige "De contado" o "Fiado", cobra. Si se va el internet, **sigue vendiendo**: arriba/abajo verás "Sin internet · N ventas por enviar" y se envían solas al volver.
- **Pedidos en línea:** en **Pedidos** confirma, prepara y marca entregado. Con **Cobros** mandas un link de pago.
- **Clientes y Lealtad:** quién te compra, puntos y cupones. **Campañas:** mensajes de WhatsApp a un grupo de clientes (solo a quienes dieron permiso).
- **Cierre:** **Tablero** (ventas, utilidad, metas), **Pronóstico** (qué pedir) y **Precios** (qué liquidar). **Compras** genera el pedido al proveedor.

## 3. Cada mes
- **Ajustes → Paquete para el contador:** descarga el Excel/CSV del mes.
- **Ventas por revisar:** si hay (vendidas sin internet cuando ya no alcanzaba el inventario), cuenta lo que hay, ajusta y marca "Ya la revisé".
- **Bitácora:** revisa quién cambió precios o inventario.

## 4. Seguridad diaria
Respalda a diario y copia el respaldo a otra computadora o USB. Da de baja de inmediato a quien salga del equipo. Más en `docs/SEGURIDAD-Y-PRIVACIDAD.md`.

## 5. Cuando algo falla
| Síntoma | Qué hacer |
|---|---|
| "No hay conexión con el servidor" | Revisa que la ventana de AutomatizaPyme siga abierta; si no, vuelve a encenderla. Las ventas hechas se guardan y se envían solas. |
| Olvidé mi PIN | Usa el código de recuperación en la pantalla de entrada. |
| "Demasiados intentos" | Espera los minutos que indica. |
| Un cliente dice que pagó y el pedido no aparece pagado | **Cobros → Conciliación**. |
| La app se ve vacía o rara tras actualizar | Recarga con Ctrl + F5. |
| No arranca | `npm run doctor` dice qué falta. |
| Perdí datos | `npm run restore` (RUNBOOK §5). |

## 6. Pagos y facturas (aviso)
Mientras no contrates un proveedor de pagos ni un PAC, los cobros son **de prueba** y las facturas dicen **"SIMULADO · SIN VALIDEZ FISCAL"**. No las entregues a un cliente como facturas reales.
