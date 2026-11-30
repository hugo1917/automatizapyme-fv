# Costos de operación

**En host local el costo recurrente es casi cero:** tu computadora, luz e internet. Lo que sí puede costar:

| Concepto | Quién lo cobra | Nota |
|---|---|---|
| WhatsApp Business (plantillas de promoción y avisos) | Meta, por conversación/mensaje | Depende del país y la categoría; **precios vigentes se consultan en Meta al momento de contratar**. En modo simulado no cuesta. |
| Pagos con link | Proveedor elegido (Mercado Pago, Stripe, Conekta) | Comisión por transacción; consultar tarifa vigente. |
| Timbrado de facturas (PAC) | El PAC | Paquetes de folios; consultar. Mientras sea simulado, $0 y **sin validez fiscal**. |
| Dominio / túnel con HTTPS para tienda pública | Cloudflare Tunnel (gratis para uso básico), dominio ≈ pago anual | Opcional. |
| Respaldo externo | USB o disco externo | Único gasto casi seguro. |

**Cuando se vaya a producción en la nube** (50, 500 o 5,000 negocios) el costo depende de proveedor y región; se entrega aparte con precios del día de la cotización. Como referencia de dimensionamiento medido: una sola instancia con PostgreSQL local atendió 246 ventas/s con latencia p97.5 de 324 ms (docs/CALIDAD.md).
