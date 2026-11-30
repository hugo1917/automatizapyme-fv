// Tienda en línea: páginas y API públicas (por enlace propio) + gestión de pedidos para el personal.
// Las rutas públicas NO usan sesión: resuelven el negocio por su enlace y activan igualmente el aislamiento (RLS).
import { readFileSync } from 'node:fs';
import { tenantContext } from './db.js';
import { createOrder, changeStatus, clean, normPhone, quote } from './orders.js';
import { applyCoupon, round2 } from './loyalty.js';
import { lockedMinutes, hit } from './throttle.js';
import { inc } from './obs.js';

const TEMPLATE = readFileSync(new URL('./views/tienda.html', import.meta.url), 'utf8');
const RESERVED = new Set(['admin', 'api', 'public', 'privacidad', 'static', 'assets', 'login', 'signup', 'config', 'healthz', 'readyz', 'metrics', 'tienda', 'pedido', 'pedidos', 'webhooks']);
const STATUSES = ['new', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'];
const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const ipMax = () => Number(process.env.ORDER_IP_MAX || 20), phoneMax = () => Number(process.env.ORDER_PHONE_MAX || 6);
const slugify = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export function mountOnline(app, d) {
  const { db, h, guard, E, id, modOn, branchRows, resolveBranch, aud, now } = d;

  const shopGuard = (page) => Object.assign(async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').toLowerCase();
      const [s] = await db.query('SELECT s.*, b.name business_name FROM online_settings s JOIN businesses b ON b.id = s.business_id WHERE s.slug=$1', [slug]);
      if (!s || !(await modOn(s.business_id, 'online_orders'))) throw E(404, 'Esta tienda no existe o no está disponible.', 'not_found');
      req.shop = s;
      return tenantContext.run({ businessId: s.business_id }, next);
    } catch (e) {
      if (page && e.status === 404) return res.status(404).type('html').send('<!doctype html><html lang="es-MX"><meta charset="utf-8"><title>No encontrada</title><link rel="stylesheet" href="/styles.css"><main class="auth"><h2>Esta tienda no existe</h2><p class="mu">Revisa el enlace que te compartieron.</p></main></html>');
      next(e);
    }
  }, { isGuard: true });
  const apiShop = shopGuard(false), pageShop = shopGuard(true);
  const shopName = (s) => s.public_name || s.business_name;
  const secure = (res) => { res.setHeader('Content-Security-Policy', CSP); res.setHeader('Cache-Control', 'no-store'); };

  // ---------- Páginas públicas ----------
  app.get('/t/:slug', pageShop, (req, res) => {
    secure(res);
    const s = req.shop, desc = s.description || `Haz tu pedido en ${shopName(s)} y recógelo en sucursal.`;
    res.type('html').send(TEMPLATE.replaceAll('{{TITLE}}', escH(shopName(s))).replaceAll('{{DESC}}', escH(desc)));
  });
  app.get('/privacidad/:slug', pageShop, (req, res) => {
    secure(res);
    const s = req.shop, n = escH(shopName(s)), tel = s.phone ? escH(s.phone) : 'el teléfono que aparece en la tienda';
    res.type('html').send(`<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Aviso de privacidad · ${n}</title><link rel="stylesheet" href="/styles.css"></head><body><main>
<h2>Aviso de privacidad</h2><p class="mu">Borrador orientativo: el negocio debe revisarlo con un abogado.</p>
<div class="card"><h3>Quién es el responsable</h3><p>${n}, a través de esta tienda en línea. Para cualquier duda o solicitud, comunícate al ${tel}.</p>
<h3>Qué datos recibimos</h3><p>Tu nombre, tu teléfono y lo que pides. No pedimos datos bancarios: el pago se hace al recoger.</p>
<h3>Para qué los usamos</h3><p>Para preparar tu pedido y avisarte de su estado. Si lo aceptas con la casilla correspondiente, también para enviarte promociones. Puedes retirar ese permiso cuando quieras.</p>
<h3>Tus derechos</h3><p>Puedes pedir acceso, rectificación, cancelación u oposición al tratamiento de tus datos (derechos ARCO) comunicándote con el negocio.</p></div></main></body></html>`);
  });

  // ---------- API pública ----------
  app.get('/public/:slug/catalog', apiShop, h(async (req, res) => {
    const s = req.shop, biz = s.business_id, bOn = await modOn(biz, 'branches');
    const branches = await db.query('SELECT id,name FROM branches WHERE business_id=$1 AND active AND (is_main OR $2::boolean) ORDER BY is_main DESC, name', [biz, bOn]);
    const want = String(req.query.branch_id || '').toLowerCase(), branch = branches.find((b) => b.id === want) || branches[0];
    const products = await db.query(
      'SELECT p.id,p.name,p.price::float8 price,p.image_url,LEAST(COALESCE(bi.stock,0),20)::int max_qty FROM products p LEFT JOIN branch_inventory bi ON bi.product_id=p.id AND bi.branch_id=$2 WHERE p.business_id=$1 AND p.online AND p.active ORDER BY p.name',
      [biz, branch.id]);   // nunca costos ni existencias exactas: solo hasta 20 por línea
    res.json({ business: { name: shopName(s), description: s.description, pickup_note: s.pickup_note, phone: s.phone, accepting: s.accepting, coupons: await modOn(biz, 'loyalty') }, branches, branch_id: branch.id, products });
  }));

  // Antes de entrar al negocio (fuera de RLS): límite de pedidos por conexión y por teléfono.
  const orderPre = async (req, res, next) => {
    try {
      const phone = normPhone((req.body || {}).phone), slug = String(req.params.slug || '').toLowerCase();
      const keys = [['order-ip:' + req.ip, ipMax()], ['order-phone:' + slug + ':' + (phone || 'x'), phoneMax()]];
      for (const [k] of keys) if (await lockedMinutes(db, k)) throw E(429, 'Hiciste varios pedidos seguidos. Intenta de nuevo en unos minutos.', 'throttled');
      for (const [k, max] of keys) await hit(db, k, { max, windowMin: 60, lockMin: 60 });
      next();
    } catch (e) { next(e); }
  };
  const orderView = (o) => ({ code: o.code, token: o.public_token, status: o.status, total: o.total });
  const byKey = async (biz, key) => (await db.query('SELECT code,public_token,status,total::float8 total FROM orders WHERE business_id=$1 AND client_key=$2', [biz, key]))[0];


  // Vista previa del descuento de un cupón. Los intentos se limitan fuera del negocio: no puede adivinarse un código a fuerza bruta.
  const couponPre = async (req, res, next) => {
    try {
      const k = 'coupon-ip:' + req.ip;
      if (await lockedMinutes(db, k)) throw E(429, 'Demasiados intentos con cupones. Intenta de nuevo más tarde.', 'throttled');
      await hit(db, k, { max: Number(process.env.COUPON_IP_MAX || 30), windowMin: 60, lockMin: 60 });
      next();
    } catch (e) { next(e); }
  };
  app.post('/public/:slug/coupon', couponPre, apiShop, h(async (req, res) => {
    const biz = req.shop.business_id, b = req.body || {}, phone = normPhone(b.phone);
    if (!(await modOn(biz, 'loyalty'))) throw E(400, 'Los cupones no están disponibles en esta tienda.', 'coupon_invalid');
    if (!phone) throw E(400, 'Escribe tu teléfono a 10 dígitos para validar el cupón.');
    const out = await db.tx(async (t) => {
      const subtotal = await quote(t, { biz, items: b.items, onlyOnline: true });
      const [c] = await t.query("SELECT id FROM customers WHERE business_id=$1 AND erased_at IS NULL AND right(regexp_replace(COALESCE(phone,''),'\\D','','g'),10)=$2 LIMIT 1", [biz, phone]);
      const r = await applyCoupon(t, { biz, code: clean(b.code, 30), customerId: c?.id || null, hasPhone: true, subtotal, lock: false });
      return { ok: true, code: r.coupon.code, discount: r.discount, total: round2(subtotal - r.discount) };
    });
    res.json(out);
  }));

  app.post('/public/:slug/orders', orderPre, apiShop, h(async (req, res) => {
    const s = req.shop, biz = s.business_id, b = req.body || {};
    if (b.website) return res.status(201).json({ code: 'GRACIAS', status: 'new', total: 0 });   // trampa para bots: finge éxito y no crea nada
    if (!s.accepting) throw E(409, 'Por ahora esta tienda no está recibiendo pedidos.', 'closed');
    const name = clean(b.name, 80), phone = normPhone(b.phone), note = clean(b.note, 300);
    if (name.length < 2) throw E(400, 'Escribe tu nombre.');
    if (!phone) throw E(400, 'Escribe tu teléfono a 10 dígitos.');
    const couponCode = clean(b.coupon_code, 30);
    if (couponCode && !(await modOn(biz, 'loyalty'))) throw E(400, 'Los cupones no están disponibles en esta tienda.', 'coupon_invalid');
    const clientKey = b.client_key ? String(b.client_key) : null;
    if (clientKey && !/^[A-Za-z0-9_-]{8,64}$/.test(clientKey)) throw E(400, 'Algo salió mal con tu pedido. Recarga la página e intenta de nuevo.');
    if (clientKey) { const x = await byKey(biz, clientKey); if (x) return res.status(200).json(orderView(x)); }   // reintento: mismo pedido, nada se duplica
    const bOn = await modOn(biz, 'branches');
    const branches = await db.query('SELECT id FROM branches WHERE business_id=$1 AND active AND (is_main OR $2::boolean)', [biz, bOn]);
    let branchId = String(b.branch_id || '').toLowerCase();
    if (!branchId && branches.length === 1) branchId = branches[0].id;
    if (!branches.some((x) => x.id === branchId)) throw E(400, 'Elige la sucursal donde recogerás tu pedido.');
    try {
      const ord = await db.tx((t) => createOrder(t, { biz, branchId, items: b.items, note, source: 'web', clientKey, autoConfirm: s.auto_confirm, actor: null, onlyOnline: true, couponCode,
        customer: { name, phone, consentOrders: b.consent_orders === true, consentMarketing: b.consent_marketing === true } }));
      inc('orders_created_total', { source: 'web' });
      res.status(201).json(orderView(ord));
    } catch (e) {
      if (e.code === '23505' && clientKey) { const x = await byKey(biz, clientKey); if (x) return res.status(200).json(orderView(x)); }
      throw e;
    }
  }));

  app.get('/public/:slug/orders/:token', apiShop, h(async (req, res) => {
    const s = req.shop;
    const [o] = await db.query('SELECT o.id,o.code,o.status,o.total::float8 total,o.discount::float8 discount,o.cancel_reason,b.name branch FROM orders o JOIN branches b ON b.id=o.branch_id WHERE o.business_id=$1 AND o.public_token=$2', [s.business_id, String(req.params.token).slice(0, 64)]);
    if (!o) throw E(404, 'No encontramos ese pedido.', 'not_found');
    const items = await db.query('SELECT name,qty,price::float8 price FROM order_items WHERE order_id=$1 ORDER BY name', [o.id]);
    const timeline = await db.query('SELECT status, created_at FROM order_events WHERE order_id=$1 ORDER BY id', [o.id]);
    res.json({ code: o.code, status: o.status, total: o.total, discount: o.discount, branch: o.branch, cancel_reason: o.cancel_reason, items, timeline, pickup_note: s.pickup_note, phone: s.phone });   // sin datos personales
  }));

  // ---------- Configuración (dueño) ----------
  app.get('/online/settings', guard('online.manage', 'online_orders'), h(async (req, res) => {
    const [s] = await db.query('SELECT slug,accepting,auto_confirm,public_name,description,pickup_note,phone FROM online_settings WHERE business_id=$1', [req.u.business_id]);
    const [b] = await db.query('SELECT name FROM businesses WHERE id=$1', [req.u.business_id]);
    res.json(s ? { configured: true, ...s, path: '/t/' + s.slug } : { configured: false, suggested_slug: slugify(b.name), accepting: true, auto_confirm: false });
  }));
  app.put('/online/settings', guard('online.manage', 'online_orders'), h(async (req, res) => {
    const b = req.body || {}, slug = String(b.slug || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(slug) || RESERVED.has(slug)) throw E(400, 'El enlace debe tener de 3 a 40 letras minúsculas, números o guiones (por ejemplo: tacos-el-guero).');
    const phone = b.phone ? normPhone(b.phone) : null;
    if (b.phone && !phone) throw E(400, 'El WhatsApp debe tener 10 dígitos.');
    const accepting = b.accepting !== false, autoConfirm = b.auto_confirm === true;
    try {
      await db.tx(async (t) => {
        await t.query(`INSERT INTO online_settings(business_id,slug,accepting,auto_confirm,public_name,description,pickup_note,phone) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (business_id) DO UPDATE SET slug=$2,accepting=$3,auto_confirm=$4,public_name=$5,description=$6,pickup_note=$7,phone=$8,updated_at=now()`,
          [req.u.business_id, slug, accepting, autoConfirm, clean(b.public_name, 80) || null, clean(b.description, 300) || null, clean(b.pickup_note, 200) || null, phone]);
        await aud(t, req.u, 'online.settings', 'business', req.u.business_id, { slug, accepting, auto_confirm: autoConfirm });
      });
    } catch (e) { if (e.code === '23505') throw E(409, 'Ese enlace ya lo usa otro negocio. Prueba con otro.', 'conflict'); throw e; }
    res.json({ ok: true, path: '/t/' + slug });
  }));

  // ---------- Gestión de pedidos (personal) ----------
  const visibleBranches = async (u) => (u.role === 'owner' || !(await modOn(u.business_id, 'branches')) ? null : (await branchRows(u)).map((x) => x.id));
  const LIST = `SELECT o.id,o.code,o.status,o.source,o.total::float8 total,o.discount::float8 discount,o.customer_name,o.customer_phone,o.note,o.created_at,o.branch_id,b.name branch_name,o.cancel_reason,
      (SELECT json_agg(json_build_object('product', i.name, 'qty', i.qty) ORDER BY i.name) FROM order_items i WHERE i.order_id=o.id) items
    FROM orders o JOIN branches b ON b.id=o.branch_id`;
  app.get('/orders', guard('orders.read', 'online_orders'), h(async (req, res) => {
    const vis = await visibleBranches(req.u), st = String(req.query.status || '').split(',').filter((x) => STATUSES.includes(x));
    res.json(await db.query(`${LIST} WHERE o.business_id=$1 AND ($2::text[] IS NULL OR o.status = ANY($2)) AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3)) ORDER BY o.created_at DESC LIMIT 100`,
      [req.u.business_id, st.length ? st : null, vis]));
  }));
  app.get('/orders/:id', guard('orders.read', 'online_orders'), h(async (req, res) => {
    const vis = await visibleBranches(req.u);
    const [o] = await db.query(`${LIST} WHERE o.business_id=$1 AND o.id=$2 AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3))`, [req.u.business_id, id(req.params.id), vis]);
    if (!o) throw E(404, 'No encontré ese pedido.', 'not_found');
    o.events = await db.query('SELECT e.status, e.created_at, u.name by_name, e.note FROM order_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.order_id=$1 ORDER BY e.id', [o.id]);
    res.json(o);
  }));
  app.post('/orders', guard('orders.write', 'online_orders'), h(async (req, res) => {   // pedidos que llegan por WhatsApp o mostrador
    const b = req.body || {}, biz = req.u.business_id, name = clean(b.customer_name, 80), phone = normPhone(b.customer_phone);
    if (name.length < 2) throw E(400, 'Escribe el nombre del cliente.');
    if (!phone) throw E(400, 'Escribe el teléfono del cliente a 10 dígitos.');
    const branchId = await resolveBranch(req.u, b.branch_id), source = b.source === 'manual' ? 'manual' : 'whatsapp';
    const couponCode = clean(b.coupon_code, 30);
    if (couponCode && !(await modOn(biz, 'loyalty'))) throw E(403, 'Los cupones están apagados. El dueño puede encenderlos en Ajustes.', 'module_disabled');
    const ord = await db.tx(async (t) => {
      const o = await createOrder(t, { biz, branchId, items: b.items, customer: { name, phone }, note: clean(b.note, 300), source, clientKey: null, autoConfirm: b.confirm === true, actor: req.u, onlyOnline: false, couponCode });
      await aud(t, req.u, 'order.create', 'order', o.id, { source });
      return o;
    });
    res.status(201).json({ id: ord.id, code: ord.code, status: ord.status, total: ord.total });
  }));
  app.post('/orders/:id/status', guard('orders.write', 'online_orders'), h(async (req, res) => {
    const to = String(req.body?.status || ''), oid = id(req.params.id), vis = await visibleBranches(req.u), biz = req.u.business_id;
    const out = await db.tx(async (t) => {
      const r = await changeStatus(t, { biz, orderId: oid, to, actor: req.u, reason: req.body?.note, nowIso: now().toISOString(), canSee: async (o) => !vis || vis.includes(o.branch_id) });
      await aud(t, req.u, 'order.status', 'order', oid, { to });
      return r;
    });
    res.json(out);
  }));
  app.get('/customers/:id/orders', guard('orders.read', 'online_orders'), h(async (req, res) => {
    const vis = await visibleBranches(req.u);
    const rows = await db.query(`${LIST} WHERE o.business_id=$1 AND o.customer_id=$2 AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3)) ORDER BY o.created_at DESC LIMIT 100`, [req.u.business_id, id(req.params.id), vis]);
    res.json({ orders: rows, count: rows.length, spent: rows.filter((o) => o.status === 'delivered').reduce((a, o) => a + o.total, 0) });
  }));
}
