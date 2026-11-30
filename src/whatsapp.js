import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
export const money = (n) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n);
export function normalizePhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 10 ? '52' + d : d;
}
export const waLink = (phone, text) => `https://wa.me/${normalizePhone(phone)}?text=${encodeURIComponent(text)}`;
export const orderText = (bizName, supplier, items, total) =>
  `Hola ${supplier.contact_name || supplier.name}, te comparto el pedido de ${bizName}:\n` +
  items.map((i) => `• ${i.qty} × ${i.name}`).join('\n') + `\nTotal estimado: ${money(total)}\nGracias.`;

// Envío por WhatsApp Business Cloud API. Sin credenciales, no envía: el mensaje queda en la bandeja.
// Producción: los avisos iniciados por el negocio fuera de la ventana de 24 h deben ser plantillas aprobadas por Meta.
export async function sendWhatsApp({ to, body }, env = process.env, fetchImpl = fetch) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_ID) return { status: 'queued' };
  const res = await fetchImpl(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizePhone(to), type: 'text', text: { body } }),
  });
  const j = await res.json().catch(() => ({}));
  return res.ok ? { status: 'sent', providerId: j.messages?.[0]?.id } : { status: 'failed' };
}

export function validSignature(raw, header, secret) {
  if (!secret) return true;
  const e = 'sha256=' + createHmac('sha256', secret).update(raw || '').digest('hex');
  return !!header && header.length === e.length && timingSafeEqual(Buffer.from(header), Buffer.from(e));
}

// Escribirle primero a un cliente exige una PLANTILLA aprobada por Meta (el texto libre solo vale dentro de las 24 h de su último mensaje).
export const isConfigured = (env = process.env) => !!(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID);
export const simulating = (env = process.env) => env.WHATSAPP_SIMULATE === '1' && !isConfigured(env);   // pruebas y demos: no sale ningún mensaje real
export async function sendTemplate({ to, name, language = 'es_MX', params = [] }, env = process.env, fetchImpl = fetch) {
  if (simulating(env)) return { status: 'sent', providerId: 'sim-' + randomUUID() };
  if (!isConfigured(env)) return { status: 'unconfigured' };
  const res = await fetchImpl(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizePhone(to), type: 'template',
      template: { name, language: { code: language }, components: params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : [] } }),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok) return { status: 'sent', providerId: j.messages?.[0]?.id };
  const code = j.error?.code;
  if (res.status === 429 || [130429, 131048, 131056].includes(code)) return { status: 'rate_limited', error: j.error?.message };   // WhatsApp pide ir más despacio
  return { status: 'failed', error: `${code || res.status}: ${j.error?.message || 'No se pudo enviar'}`.slice(0, 200) };
}
