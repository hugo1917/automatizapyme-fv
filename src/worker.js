// Consumidor de eventos. Cada tipo de evento tiene su manejador:
//   order.created / order.status_changed -> avisos por WhatsApp (negocio y cliente)       (F2)
//   sale.created / stock.adjusted        -> ingesta al almacén analítico                   (F5a, pendiente)
import { runOnce } from './outbox.js';
import { runCampaigns } from './marketing.js';
import { cleanup } from './jobs.js';
import { log } from './obs.js';
import { tenantContext } from './db.js';
import { money, sendWhatsApp } from './whatsapp.js';
import { factHandlers } from './analytics.js';
import { nightlyForecast } from './forecast.js';
import { expirePayments } from './payments.js';

export function makeHandlers({ send = sendWhatsApp } = {}) {
  const scoped = (evt, fn) => tenantContext.run({ businessId: evt.business_id }, fn);   // el worker también respeta el aislamiento
  const waOn = async (db, biz) => (await db.query("SELECT 1 FROM business_modules WHERE business_id=$1 AND module='whatsapp' AND enabled", [biz])).length > 0;
  const deliver = async (db, biz, kind, to, body) => {
    const res = await send({ to, body });
    await db.query('INSERT INTO notification_log(business_id,kind,to_phone,body,status,provider_id) VALUES($1,$2,$3,$4,$5,$6)', [biz, kind, to, body, res.status, res.providerId || null]);
  };
  const ORDER = `SELECT o.code, o.total::float8 total, o.customer_name, o.customer_phone, o.cancel_reason, b.name branch, c.consent_orders,
      COALESCE(s.public_name, bz.name) shop, s.pickup_note,
      (SELECT string_agg(i.qty || ' × ' || i.name, ', ' ORDER BY i.name) FROM order_items i WHERE i.order_id = o.id) items
    FROM orders o JOIN branches b ON b.id = o.branch_id JOIN businesses bz ON bz.id = o.business_id
    LEFT JOIN online_settings s ON s.business_id = o.business_id LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = $1`;
  return {
    ...factHandlers(scoped),
    'sale.needs_review': (evt, db) => scoped(evt, async () => {   // nunca se pierde en silencio: se avisa al dueño
      if (!(await waOn(db, evt.business_id))) return;
      const owners = await db.query("SELECT phone FROM users WHERE business_id=$1 AND role='owner' AND active AND phone IS NOT NULL", [evt.business_id]);
      for (const u of owners) await deliver(db, evt.business_id, 'sale_review', u.phone, `⚠️ Una venta hecha sin internet necesita revisión: ${evt.payload.note}. Entra a Ventas para marcarla como revisada.`);
    }),
    'order.created': (evt, db) => scoped(evt, async () => {
      if (!(await waOn(db, evt.business_id))) return;
      const [o] = await db.query(ORDER, [evt.payload.order_id]);
      if (!o) return;
      const owners = await db.query("SELECT phone FROM users WHERE business_id=$1 AND role='owner' AND active AND phone IS NOT NULL", [evt.business_id]);
      for (const u of owners) await deliver(db, evt.business_id, 'order_new', u.phone, `🛍️ Nuevo pedido ${o.code} (${o.branch}): ${o.items}. Total ${money(o.total)}. Cliente: ${o.customer_name}, ${o.customer_phone}.`);
    }),
    'order.status_changed': (evt, db) => scoped(evt, async () => {
      if (!(await waOn(db, evt.business_id))) return;
      const [o] = await db.query(ORDER, [evt.payload.order_id]);
      if (!o || !o.consent_orders) return;   // solo avisamos a quien lo aceptó
      const texts = {
        confirmed: `✅ ${o.shop}: tu pedido ${o.code} fue confirmado. Te avisamos cuando esté listo para recoger en ${o.branch}.`,
        ready: `🎉 ${o.shop}: tu pedido ${o.code} está listo para recoger en ${o.branch}. ${o.pickup_note || ''}`.trim(),
        cancelled: `${o.shop}: tu pedido ${o.code} fue cancelado.${o.cancel_reason ? ' Motivo: ' + o.cancel_reason : ''}`,
      };
      if (texts[evt.payload.status]) await deliver(db, evt.business_id, 'order_status', o.customer_phone, texts[evt.payload.status]);
    }),
    '*': async (evt) => { log('debug', 'outbox_event', { type: evt.type, business_id: evt.business_id, id: evt.id }); },
  };
}
export const handlers = makeHandlers();

export function startWorker(db, { intervalMs = 2000, handlers: h = handlers } = {}) {
  let busy = false, tick = 0;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await runOnce(db, h); if (++tick % 5 === 0) await runCampaigns(db); if (tick % 1800 === 1) { await cleanup(db); await nightlyForecast(db); await expirePayments(db); } } catch (e) { log('error', 'worker_error', { err: e.message }); } finally { busy = false; }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
