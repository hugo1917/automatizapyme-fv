# Entrega D · Integraciones (F6, U4, U5)

> **Regla de honestidad.** Todo esto funciona con un **proveedor simulado**. Para cobrar o facturar de verdad hace falta contratar un proveedor de pagos y un PAC, y que **tu contador revise** la configuración fiscal. Los comprobantes salen marcados **"SIMULADO · SIN VALIDEZ FISCAL"**.

## 1. Cobros con link (módulo `payments`, depende de `online_orders`)
- En **Cobros**, el dueño o el cajero (de su sucursal) pulsa **Cobrar con link** sobre un pedido. El monto lo pone el servidor, nunca el cliente. Se copia el link o se manda por WhatsApp (`wa.me`).
- Proveedor `simulado` (por omisión, `PAYMENTS_PROVIDER=simulado`): el link abre una página local `/pay/sim/<id>` con "Pagar" y "Simular que falla". Esa página "avisa" al sistema por el **mismo camino** que un proveedor real: aviso firmado (HMAC-SHA256, cabecera `x-signature`) → verificación → aplicación.
- Webhook `POST /webhooks/payments/:provider`: firma verificada (si falla, 401); **idempotente** (mismo `event_id` dos veces = una sola vez); **monto validado** contra el cobro (distinto → 422, el cobro sigue pendiente y queda en conciliación); un segundo aviso "pagado" del mismo cobro se ignora.
- Estados: pendiente, pagado, falló, vencido, reembolsado. Un solo cobro vigente por pedido (índice único). Un link vencido se marca solo; si el cliente paga tarde, el pago se acepta.
- **Nunca se guardan datos de tarjeta.**
- Conciliación (dueño): cobros sin pedido, pedidos cancelados que ya se cobraron, pedidos pagados sin cobro y avisos con monto distinto.
- Contrato de proveedor (`src/payments.js`): `crearLink` · `consultarEstado` · `verificarWebhook` (+ `reembolsar`). `mercadopago`, `stripe` y `conekta` son **esqueletos**: responden 501 hasta que pongas tus credenciales (`MERCADOPAGO_ACCESS_TOKEN`, `STRIPE_SECRET_KEY`, `CONEKTA_API_KEY`) y completes el adaptador. Secreto del webhook: `PAYMENTS_WEBHOOK_SECRET` (si no, se deriva de `APP_SECRET`). `PUBLIC_URL` fija la dirección de los links.

## 2. IVA y paquete para el contador
- Cada producto tiene IVA: 16 %, 8 %, 0 % o exento (por omisión 16 %) y claves del SAT opcionales. **Los precios del negocio ya incluyen IVA**: subtotal = total ÷ (1 + tasa); IVA = total − subtotal, así que **subtotal + IVA = total en cada renglón**. La partida de venta guarda el IVA vigente al vender: cambiarlo después no reescribe el historial (las ventas anteriores a esta versión quedan en 16 %).
- `GET /accounting/export?month=YYYY-MM`: `format=xlsx` (todas las hojas) o `format=csv&sheet=sales|purchases|receivable|payable|credit_notes`. CSV en **UTF-8 con BOM**. `columns=` elige y ordena columnas (en xlsx: `columns_sales=`…). Las celdas que empiezan con `= + - @` se neutralizan.
- Hojas: **Ventas** (con descuento, forma de pago, devuelto y neto), **Compras** (pedidos recibidos), **Por cobrar** (saldo al cierre), **Por pagar**, **Notas de crédito** (devoluciones del mes con su IVA).
- Cuadre: el neto de Ventas coincide con el Tablero del mismo periodo; las notas de crédito suman lo devuelto. `GET /accounting/summary` da los totales.
- **No se afirma compatibilidad con ningún software contable**: el formato exacto lo define tu contador.
- Límites: la fecha de una compra es la del pedido (aún no se guarda la fecha de recepción) y los costos se tratan con IVA incluido, igual que los precios.

## 3. Facturación CFDI 4.0 simulada (módulo `invoicing`, solo dueño)
- Datos fiscales del negocio (`/tax-profile`: RFC, razón social, régimen, CP, serie y folio). Del cliente (`/customers/:id/fiscal`): solo si él los entrega y **con consentimiento** explícito; se borran con el derecho de cancelación (la factura ya emitida conserva lo que la ley exige) y salen en el derecho de acceso.
- Flujo: **Facturar una venta** → a quién (público en general o datos nuevos) → **vista previa** → **timbrar** → XML y PDF (con marca de agua) → opcional WhatsApp → cancelación con motivo (01 exige UUID de la factura que sustituye).
- Reglas: una venta no se factura dos veces (índice único; dos intentos a la vez → solo uno gana); una factura cancelada sí puede rehacerse; ventas con devoluciones no se facturan, y una venta facturada no admite devolución hasta cancelar su factura. Folios consecutivos por serie.
- Contrato del PAC (`src/invoicing.js`): `timbrar(comprobante)` → `{uuid, xml}` · `cancelar(uuid, motivo, sustituto?)`. `PAC_PROVIDER=real` es un esqueleto (501).
- **Qué NO se hace:** timbrar de verdad, guardar el certificado de sello digital (CSD), calcular plazos fiscales ni prometer validez ante el SAT. El IVA por partida se redondea para que cuadre al centavo con el total de la venta; un PAC real puede exigir otro redondeo.

## 4. Pruebas
`tests/integraciones.test.js` (9): cobro por webhook (repetido, monto distinto, firma), página simulada (pago, falla, vencido, CSP), reembolso/conciliación/aislamiento, IVA, paquete del contador contra el tablero, CSV, facturación de punta a punta, datos fiscales con consentimiento y borrado, RLS de las tablas nuevas.
