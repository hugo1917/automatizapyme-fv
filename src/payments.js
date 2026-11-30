// Cobros con link (F6.1). Proveedor "simulado" incluido; los reales (Mercado Pago, Stripe, Conekta) son adaptadores
// esqueleto que exigen TUS credenciales y tu cuenta. Nunca se guardan datos de tarjeta: el cliente paga en la página del proveedor.
import { createHmac, createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { tenantContext } from './db.js';
import { emit } from './outbox.js';
import { waLink, money } from './whatsapp.js';

const CSP = "default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const webhookSecret = () => process.env.PAYMENTS_WEBHOOK_SECRET || createHash('sha256').update('payments:' + (process.env.APP_SECRET || 'dev-local')).digest('hex');
export const sign = (raw, secret = webhookSecret()) => 'sha256=' + createHmac('sha256', secret).update(raw || '').digest('hex');
const sameSig = (a, b) => !!a && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const needsCreds = (name, vars) => async () => { const e = new Error(`${name} necesita tus credenciales (${vars}) y una cuenta con ellos. Mientras tanto usa el proveedor simulado.`); e.status = 501; e.code = 'provider_unconfigured'; throw e; };
// Contrato de cada proveedor: crearLink · consultarEstado · verificarWebhook (+ reembolsar)
export const PROVIDERS = {
  simulado: {
    label: 'Simulado (sin dinero real)', configured: () => true,
    async crearLink({ monto, referencia }, { baseUrl }) { const id = 'sim_' + randomBytes(12).toString('hex'); return { idProveedor: id, url: `${baseUrl}/pay/sim/${id}`, referencia, monto }; },
    async consultarEstado(id, { stateOf }) { return { idProveedor: id, estado: await stateOf(id) }; },
    verificarWebhook({ raw, headers }) {
      if (!sameSig(headers['x-signature'], sign(raw))) { const e = new Error('Firma inválida.'); e.status = 401; throw e; }
      let b; try { b = JSON.parse(raw); } catch { const e = new Error('Aviso mal formado.'); e.status = 400; throw e; }
      if (!b.event_id || !b.provider_id || !['paid', 'failed', 'expired'].includes(b.status)) { const e = new Error('Aviso incompleto.'); e.status = 400; throw e; }
      return { eventId: String(b.event_id), idProveedor: String(b.provider_id), estado: b.status, monto: Number(b.amount) };
    },
    async reembolsar() { return { ok: true }; },
  },
  mercadopago: { label: 'Mercado Pago', configured: () => !!process.env.MERCADOPAGO_ACCESS_TOKEN, crearLink: needsCreds('Mercado Pago', 'MERCADOPAGO_ACCESS_TOKEN'), consultarEstado: needsCreds('Mercado Pago', 'MERCADOPAGO_ACCESS_TOKEN'), verificarWebhook: needsCreds('Mercado Pago', 'MERCADOPAGO_ACCESS_TOKEN') },
  stripe: { label: 'Stripe', configured: () => !!process.env.STRIPE_SECRET_KEY, crearLink: needsCreds('Stripe', 'STRIPE_SECRET_KEY'), consultarEstado: needsCreds('Stripe', 'STRIPE_SECRET_KEY'), verificarWebhook: needsCreds('Stripe', 'STRIPE_SECRET_KEY') },
  conekta: { label: 'Conekta', configured: () => !!process.env.CONEKTA_API_KEY, crearLink: needsCreds('Conekta', 'CONEKTA_API_KEY'), consultarEstado: needsCreds('Conekta', 'CONEKTA_API_KEY'), verificarWebhook: needsCreds('Conekta', 'CONEKTA_API_KEY') },
};
export const activeProvider = () => { const n = process.env.PAYMENTS_PROVIDER || 'simulado'; return { name: n, impl: PROVIDERS[n] }; };

// Aplica un aviso del proveedor. Idempotente, valida el monto contra lo que se cobró y no se fía de nada del aviso salvo estado y monto.
export async function applyEvent(db, provider, ev) {
  const [p] = await db.query('SELECT id, business_id FROM payments WHERE provider=$1 AND provider_id=$2', [provider, ev.idProveedor]);
  if (!p) return { outcome: 'unknown_payment' };
  return tenantContext.run({ businessId: p.business_id }, () => db.tx(async (t) => {
    const [seen] = await t.query('INSERT INTO payment_events(business_id,provider,event_id,payment_id,status,amount,outcome) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (provider,event_id) DO NOTHING RETURNING id', [p.business_id, provider, ev.eventId, p.id, ev.estado, Number.isFinite(ev.monto) ? ev.monto : null, 'applied']);
    if (!seen) return { outcome: 'duplicate' };
    const setOutcome = (o) => t.query('UPDATE payment_events SET outcome=$2 WHERE id=$1', [seen.id, o]);
    const [pay] = await t.query('SELECT id, order_id, status, amount::float8 amount FROM payments WHERE id=$1 FOR UPDATE', [p.id]);
    if (ev.estado === 'paid') {
      if (!(Math.abs(ev.monto - pay.amount) < 0.005)) { await setOutcome('rejected_amount'); return { outcome: 'rejected_amount' }; }
      if (pay.status !== 'pending' && pay.status !== 'expired') { await setOutcome('ignored'); return { outcome: 'ignored' }; }
      await t.query("UPDATE payments SET status='paid', paid_at=now() WHERE id=$1", [pay.id]);
      if (pay.order_id) await t.query('UPDATE orders SET paid_at=now(), updated_at=now() WHERE id=$1 AND paid_at IS NULL', [pay.order_id]);
      await emit(t, p.business_id, 'payment.paid', { payment_id: pay.id, order_id: pay.order_id, amount: pay.amount });
      return { outcome: 'applied', status: 'paid' };
    }
    if (pay.status !== 'pending') { await setOutcome('ignored'); return { outcome: 'ignored' }; }
    await t.query('UPDATE payments SET status=$2 WHERE id=$1', [pay.id, ev.estado]);
    return { outcome: 'applied', status: ev.estado };
  }));
}
export const expirePayments = (db) => db.query("UPDATE payments SET status='expired' WHERE status='pending' AND expires_at < now() RETURNING 1").then((r) => r.length);

export function mountPayments(app, { db, h, guard, E, id, aud, modOn }) {
  const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const biz = (req) => req.u.business_id;
  const PUB = (req, res, next) => (activeProvider().name === 'simulado' ? next() : res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><p>No disponible.</p>'));
  const payGuard = Object.assign(async (req, res, next) => {
    try {
      const [p] = await db.query("SELECT p.business_id FROM payments p WHERE p.provider='simulado' AND p.provider_id=$1", [String(req.params.pid || '').slice(0, 80)]);
      if (!p) return res.status(404).type('html').send('<!doctype html><html lang="es-MX"><meta charset="utf-8"><title>No encontrado</title><link rel="stylesheet" href="/styles.css"><main class="auth"><h2>Este cobro no existe</h2></main></html>');
      req.payBiz = p.business_id; res.setHeader('Content-Security-Policy', CSP); res.setHeader('Cache-Control', 'no-store');
      return tenantContext.run({ businessId: p.business_id }, next);
    } catch (e) { next(e); }
  }, { isGuard: true });
  const page = (body) => `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pago</title><link rel="stylesheet" href="/styles.css"></head><body><main class="auth">${body}</main></body></html>`;
  const guardOrder = async (req, orderId) => {
    const [o] = await db.query('SELECT id, code, branch_id, status, total::float8 total, paid_at, customer_name, customer_phone FROM orders WHERE id=$1 AND business_id=$2', [orderId, biz(req)]);
    if (!o) throw E(404, 'No encontré ese pedido.', 'not_found');
    if (req.u.role !== 'owner' && (await modOn(biz(req), 'branches'))) {
      const ok = await db.query('SELECT 1 FROM user_branches WHERE user_id=$1 AND branch_id=$2', [req.u.id, o.branch_id]);
      if (!ok.length) throw E(404, 'No encontré ese pedido.', 'not_found');
    }
    return o;
  };
  const view = (p) => ({ id: p.id, order_id: p.order_id, order_code: p.order_code, provider: p.provider, amount: p.amount, status: p.status, url: p.url, expires_at: p.expires_at, paid_at: p.paid_at, created_at: p.created_at, reference: p.reference });
  const LIST = `SELECT p.id, p.order_id, o.code order_code, o.customer_name, p.provider, p.amount::float8 amount, p.status, p.url, p.expires_at, p.paid_at, p.created_at, p.reference FROM payments p LEFT JOIN orders o ON o.id=p.order_id WHERE p.business_id=$1`;

  app.get('/payments', guard('payments.charge', 'payments'), h(async (req, res) => {
    await expirePayments(db);
    const st = ['pending', 'paid', 'failed', 'expired', 'refunded'].includes(req.query.status) ? req.query.status : null;
    res.json({ provider: activeProvider().name, simulated: activeProvider().name === 'simulado', items: await db.query(LIST + ' AND ($2::text IS NULL OR p.status=$2) ORDER BY p.created_at DESC LIMIT 200', [biz(req), st]) });
  }));
  // Pedidos que todavía no se cobran por link
  app.get('/payments/orders-due', guard('payments.charge', 'payments'), h(async (req, res) => {
    await expirePayments(db);
    const rows = await db.query(`SELECT o.id, o.code, o.customer_name, o.total::float8 total, o.status, b.name branch FROM orders o JOIN branches b ON b.id=o.branch_id
      WHERE o.business_id=$1 AND o.status <> 'cancelled' AND o.paid_at IS NULL AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status IN ('pending','paid'))
      AND ($2::boolean OR o.branch_id IN (SELECT branch_id FROM user_branches WHERE user_id=$3)) ORDER BY o.created_at DESC LIMIT 100`, [biz(req), req.u.role === 'owner' || !(await modOn(biz(req), 'branches')), req.u.id]);
    res.json(rows);
  }));
  app.post('/payments/link', guard('payments.charge', 'payments'), h(async (req, res) => {
    const { name, impl } = activeProvider(); if (!impl) throw E(500, 'El proveedor de pagos configurado no existe.', 'provider_unknown');
    const hours = Math.min(168, Math.max(1, Number(req.body?.hours) || 48)), order = await guardOrder(req, id(req.body?.order_id));
    await expirePayments(db);
    if (order.status === 'cancelled') throw E(409, 'Ese pedido está cancelado.', 'conflict');
    if (order.paid_at) throw E(409, 'Ese pedido ya está pagado.', 'conflict');
    if (!(order.total > 0)) throw E(409, 'Ese pedido no tiene nada que cobrar.', 'conflict');
    const [open] = await db.query("SELECT p.*, p.amount::float8 amount FROM payments p WHERE p.order_id=$1 AND p.status='pending'", [order.id]);
    const wa = (url) => waLink(order.customer_phone, `Hola ${order.customer_name}, aquí puedes pagar tu pedido ${order.code} (${money(order.total)}): ${url}`);
    if (open) return res.json({ ...view({ ...open, order_code: order.code }), reused: true, whatsapp_url: wa(open.url) });
    const expires = new Date(Date.now() + hours * 3600e3), link = await impl.crearLink({ monto: order.total, moneda: 'MXN', referencia: order.code, descripcion: `Pedido ${order.code}`, vence: expires }, { baseUrl: baseUrl(req) });
    const out = await db.tx(async (t) => {
      const [p] = await t.query(`INSERT INTO payments(business_id,order_id,provider,provider_id,amount,reference,description,url,expires_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, status, url, expires_at, created_at`,
        [biz(req), order.id, name, link.idProveedor, order.total, order.code, `Pedido ${order.code}`, link.url, expires, req.u.id]);
      await aud(t, req.u, 'payment.link', 'payment', p.id, { order: order.code, amount: order.total });
      return p;
    });
    res.status(201).json({ id: out.id, order_id: order.id, order_code: order.code, provider: name, amount: order.total, status: out.status, url: out.url, expires_at: out.expires_at, whatsapp_url: wa(out.url) });
  }));
  app.post('/payments/:id/cancel', guard('payments.charge', 'payments'), h(async (req, res) => {
    const r = await db.query("UPDATE payments SET status='expired', expires_at=LEAST(expires_at, now()) WHERE id=$1 AND business_id=$2 AND status='pending' RETURNING id", [id(req.params.id), biz(req)]);
    if (!r.length) throw E(409, 'Solo se puede cancelar un cobro que sigue pendiente.', 'conflict');
    res.json({ ok: true });
  }));
  app.post('/payments/:id/refund', guard('payments.refund', 'payments'), h(async (req, res) => {
    const { impl } = activeProvider(), pid = id(req.params.id);
    const out = await db.tx(async (t) => {
      const [p] = await t.query('SELECT id, provider_id, provider, order_id, amount::float8 amount, status FROM payments WHERE id=$1 AND business_id=$2 FOR UPDATE', [pid, biz(req)]);
      if (!p) throw E(404, 'No encontré ese cobro.', 'not_found');
      if (p.status !== 'paid') throw E(409, 'Solo se reembolsa un cobro pagado.', 'conflict');
      if (!impl?.reembolsar) throw E(501, 'Este proveedor no permite reembolsar desde aquí. Hazlo en su panel.', 'provider_unconfigured');
      await impl.reembolsar(p.provider_id);
      await t.query("UPDATE payments SET status='refunded', refunded_at=now() WHERE id=$1", [pid]);
      if (p.order_id) await t.query('UPDATE orders SET paid_at=NULL WHERE id=$1', [p.order_id]);
      await aud(t, req.u, 'payment.refund', 'payment', pid, { amount: p.amount });
      return p;
    });
    res.json({ ok: true, refunded: out.amount });
  }));
  // Conciliación: lo que no cuadra entre cobros y pedidos
  app.get('/payments/reconcile', guard('payments.refund', 'payments'), h(async (req, res) => {
    await expirePayments(db);
    const b = biz(req);
    res.json({
      paid_without_order: await db.query("SELECT id, amount::float8 amount, paid_at, reference FROM payments WHERE business_id=$1 AND status='paid' AND order_id IS NULL", [b]),
      paid_but_order_cancelled: await db.query("SELECT p.id, p.amount::float8 amount, p.paid_at, o.code FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.business_id=$1 AND p.status='paid' AND o.status='cancelled'", [b]),
      orders_paid_without_payment: await db.query("SELECT o.id, o.code, o.total::float8 total FROM orders o WHERE o.business_id=$1 AND o.paid_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid')", [b]),
      amount_mismatches: await db.query("SELECT e.id, e.payment_id, e.amount::float8 received, p.amount::float8 expected, e.created_at FROM payment_events e JOIN payments p ON p.id=e.payment_id WHERE e.business_id=$1 AND e.outcome='rejected_amount' ORDER BY e.created_at DESC LIMIT 50", [b]),
      pending_expired_today: await db.query("SELECT id, amount::float8 amount, reference FROM payments WHERE business_id=$1 AND status='expired' AND expires_at > now() - interval '1 day'", [b]),
    });
  }));

  // ---- Webhook de proveedores (sin sesión: se autentica por firma) ----
  app.post('/webhooks/payments/:provider', h(async (req, res) => {
    const name = String(req.params.provider), impl = PROVIDERS[name];
    if (!impl || !impl.configured()) return res.sendStatus(404);
    let ev; try { ev = await impl.verificarWebhook({ raw: req.raw?.toString() || '', headers: req.headers, body: req.body }); } catch (e) { return res.status(e.status || 400).json({ error: 'webhook', message: e.message }); }
    const r = await applyEvent(db, name, ev);
    if (r.outcome === 'unknown_payment') return res.status(404).json({ error: 'unknown_payment' });
    if (r.outcome === 'rejected_amount') return res.status(422).json({ error: 'amount_mismatch', message: 'El monto del aviso no coincide con el cobro.' });
    res.json({ ok: true, outcome: r.outcome });
  }));

  // ---- Página para "pagar" con el proveedor simulado ----
  app.get('/pay/sim/:pid', PUB, payGuard, h(async (req, res) => {
    await expirePayments(db);
    const [p] = await db.query("SELECT p.amount::float8 amount, p.status, p.reference, p.description, b.name biz FROM payments p JOIN businesses b ON b.id=p.business_id WHERE p.provider='simulado' AND p.provider_id=$1", [req.params.pid]);
    const open = p.status === 'pending';
    res.type('html').send(page(`<h2>${esc(p.biz)}</h2><p class="mu">${esc(p.description || p.reference)}</p><div class="card"><div style="font-size:30px;font-weight:700">${esc(money(p.amount))}</div><p><span class="chip l">PAGO SIMULADO · no se cobra nada</span></p>`
      + (open ? `<form method="post" action="/pay/sim/${esc(req.params.pid)}/confirm?result=paid"><button class="w">Pagar (simulado)</button></form><form method="post" action="/pay/sim/${esc(req.params.pid)}/confirm?result=failed"><button class="s w">Simular que falla</button></form>`
        : `<p><b>Este cobro ya está ${esc({ paid: 'pagado', failed: 'rechazado', expired: 'vencido', refunded: 'reembolsado' }[p.status] || p.status)}.</b></p>`) + '</div>'));
  }));
  app.post('/pay/sim/:pid/confirm', PUB, payGuard, h(async (req, res) => {
    const result = req.query.result === 'failed' ? 'failed' : 'paid';
    const [p] = await db.query("SELECT amount::float8 amount FROM payments WHERE provider='simulado' AND provider_id=$1", [req.params.pid]);
    // el proveedor simulado "avisa" por el mismo camino que uno real: aviso firmado → verificación → aplicación
    const raw = JSON.stringify({ event_id: 'evt_' + randomBytes(10).toString('hex'), provider_id: req.params.pid, status: result, amount: p.amount });
    const ev = PROVIDERS.simulado.verificarWebhook({ raw, headers: { 'x-signature': sign(raw) } });
    const r = await applyEvent(db, 'simulado', ev);
    const ok = r.outcome === 'applied' && result === 'paid';
    res.type('html').send(page(`<h2>${ok ? '¡Pago recibido!' : result === 'failed' && r.outcome === 'applied' ? 'El pago no se completó' : 'Este cobro ya no está pendiente'}</h2><p class="mu">Es una simulación: no se movió dinero.</p>`));
  }));
}
