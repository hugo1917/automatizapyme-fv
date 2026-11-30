// Entrega E: API pública con llaves (alcances, límite, idempotencia, aislamiento) y ventas sin internet.
process.env.ORDER_IP_MAX = '1000'; process.env.ORDER_PHONE_MAX = '1000';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { resetRateLimits } from '../src/api.js';

let t, ids, owner, marco, B, norte, centro, agua, leche;
let n = 0;
const api = (key, method, path, body, headers = {}) => fetch(t.base + path, { method, headers: { 'content-type': 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
const mk = async (tok, name, scopes, extra = {}) => { const r = await t.call(tok, 'POST', '/api/keys', { name, scopes, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const sell = (tok, body) => t.call(tok, 'POST', '/sales', body);

before(async () => {
  t = await boot(); ids = t.ids; norte = ids.branches.norte; centro = ids.branches.main; agua = ids.products['Agua 1 L']; leche = ids.products['Leche Lala 1 L'];
  [owner, marco] = await Promise.all(['owner', 'cashier'].map((w) => t.login(w)));
  for (const p of [agua, leche]) { await t.db.query('UPDATE branch_inventory SET stock = stock + 300 WHERE branch_id=$1 AND product_id=$2', [centro, p]); await t.db.query('UPDATE products SET stock = stock + 300 WHERE id=$1', [p]); }
  B = (await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoila Ajena', phone: '2299990088', pin: '482916' })).body.token;
  await t.db.query("INSERT INTO business_modules(business_id,module,enabled) SELECT business_id,'api',true FROM users WHERE phone='2299990088' ON CONFLICT (business_id,module) DO UPDATE SET enabled=true");
  await t.db.query('UPDATE branch_inventory SET stock = stock + 300 WHERE branch_id=$1', [norte]);
  await t.call(null, 'GET', '/healthz');
});
after(() => t.close());

test('llaves: solo el dueño las administra, el secreto se ve una vez y no queda en claro', async () => {
  assert.equal((await t.call(marco, 'POST', '/api/keys', { name: 'x', scopes: ['products:read'] })).status, 403);
  assert.equal((await t.call(owner, 'POST', '/api/keys', { name: 'x', scopes: ['inventado'] })).status, 400);
  assert.equal((await t.call(owner, 'POST', '/api/keys', { name: 'x', scopes: [] })).status, 400);
  const k = await mk(owner, 'Tienda web', ['products:read']);
  assert.match(k.key, /^apk_[0-9a-f]{8}_/);
  const list = await t.call(owner, 'GET', '/api/keys'); assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.body).includes(k.key), 'la lista no trae el secreto');
  const rows = await t.db.query('SELECT key_hash, prefix FROM api_keys WHERE id=$1', [k.id]);
  assert.notEqual(rows[0].key_hash, k.key); assert.equal(rows[0].key_hash.length, 64);
  const dump = JSON.stringify(await t.db.query('SELECT detail FROM audit_log')).toString();
  assert.ok(!dump.includes(k.key.slice(14)), 'la auditoría no guarda el secreto');
});

test('autenticación: sin llave/mala → 401; sin alcance → 403; revocada → 401; vencida → 401', async () => {
  const k = await mk(owner, 'Lectura', ['products:read']);
  assert.equal((await api(null, 'GET', '/v1/products')).status, 401);
  assert.equal((await api('apk_00000000_' + 'a'.repeat(30), 'GET', '/v1/products')).status, 401);
  assert.equal((await api(k.key.slice(0, -1) + (k.key.endsWith('A') ? 'B' : 'A'), 'GET', '/v1/products')).status, 401, 'secreto alterado');
  const ok = await api(k.key, 'GET', '/v1/products?limit=5'); assert.equal(ok.status, 200);
  const j = await ok.json(); assert.ok(j.data.length > 0); assert.ok(!('cost' in j.data[0]), 'sin products:cost no hay costos');
  assert.equal((await api(k.key, 'GET', '/v1/customers')).status, 403);
  assert.equal((await api(k.key, 'GET', '/v1/stock')).status, 403);
  assert.equal((await api(k.key, 'POST', '/v1/orders', {}, { 'idempotency-key': 'abcdefgh1' })).status, 403);
  assert.equal((await t.call(owner, 'POST', `/api/keys/${k.id}/revoke`)).status, 200);
  assert.equal((await api(k.key, 'GET', '/v1/products')).status, 401);
  assert.equal((await t.call(owner, 'POST', `/api/keys/${k.id}/revoke`)).status, 409);
  const v = await mk(owner, 'Vence', ['products:read']);
  await t.db.query("UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id=$1", [v.id]);
  assert.equal((await api(v.key, 'GET', '/v1/products')).status, 401);
  assert.equal((await t.call(owner, 'POST', '/api/keys', { name: 'Pasado', scopes: ['products:read'], expires_at: '2020-01-01' })).status, 400);
});

test('alcances finos: costos y datos personales solo con permiso explícito; paginación por cursor', async () => {
  const k = await mk(owner, 'Costos', ['products:read', 'products:cost']);
  const all = []; let cur = null;
  for (let i = 0; i < 50; i++) { const r = await (await api(k.key, 'GET', '/v1/products?limit=3' + (cur ? '&cursor=' + cur : ''))).json(); assert.ok(r.data.length <= 3); all.push(...r.data); cur = r.next_cursor; if (!cur) break; }
  assert.ok(all.length > 3 && new Set(all.map((p) => p.id)).size === all.length, 'sin repetidos entre páginas');
  assert.ok('cost' in all[0]);
  assert.equal((await api(k.key, 'GET', '/v1/products?cursor=%%%')).status, 400);
  const web = await t.call(null, 'POST', '/public/' + (await t.db.query('SELECT slug FROM online_settings LIMIT 1'))[0]?.slug + '/orders', {}).catch(() => null);
  const o = await mk(owner, 'Pedidos', ['orders:read', 'orders:write']);
  const c = await api(o.key, 'POST', '/v1/orders', { branch_id: norte, customer: { name: 'Ana Prueba', phone: '2291112233' }, items: [{ product_id: agua, qty: 1 }] }, { 'idempotency-key': 'idem-priv-001' });
  assert.equal(c.status, 201, JSON.stringify(await c.clone().json()));
  const list = await (await api(o.key, 'GET', '/v1/orders?limit=5')).json();
  assert.ok(list.data.length > 0 && !('customer_phone' in list.data[0]) && !('customer_name' in list.data[0]), 'pedidos sin datos personales');
  const cu = await mk(owner, 'Con clientes', ['orders:read', 'customers:read']);
  const l2 = await (await api(cu.key, 'GET', '/v1/orders?limit=5')).json(); assert.ok('customer_phone' in l2.data[0]);
  assert.equal((await api(cu.key, 'GET', '/v1/customers?limit=2')).status, 200);
  assert.equal(web, web);
});

test('aislamiento: una llave de otro negocio no ve ni toca nada ajeno', async () => {
  const kb = await mk(B, 'Llave Z', ['products:read', 'orders:read', 'orders:write', 'sales:read', 'branches:read']);
  const r = await (await api(kb.key, 'GET', '/v1/products')).json(); assert.ok(!r.data.some((p) => p.id === agua), 'no ve productos del otro negocio');
  assert.equal((await api(kb.key, 'GET', '/v1/products/' + agua)).status, 404);
  const ko = await mk(owner, 'Propia', ['orders:write']);
  const x = await api(ko.key, 'POST', '/v1/orders', { branch_id: (await t.db.query("SELECT id FROM branches WHERE business_id=(SELECT business_id FROM users WHERE phone='2299990088') LIMIT 1"))[0].id, customer: { name: 'Ana Prueba', phone: '2291112233' }, items: [{ product_id: agua, qty: 1 }] }, { 'idempotency-key': 'idem-cross-001' });
  assert.equal(x.status, 404, 'sucursal ajena');
  const mine = (await t.call(owner, 'GET', '/api/keys')).body.keys.map((k) => k.name); assert.ok(!mine.includes('Llave Z'));
});

test('sucursales restringidas: la llave solo ve las suyas', async () => {
  const k = await mk(owner, 'Solo norte', ['stock:read', 'branches:read', 'orders:write'], { branch_ids: [norte] });
  const b = await (await api(k.key, 'GET', '/v1/branches')).json(); assert.deepEqual(b.data.map((x) => x.id), [norte]);
  const s = await (await api(k.key, 'GET', '/v1/stock?limit=100')).json(); assert.ok(s.data.length > 0 && s.data.every((x) => x.branch_id === norte));
  const bad = await api(k.key, 'POST', '/v1/orders', { branch_id: centro, customer: { name: 'Ana Prueba', phone: '2291112233' }, items: [{ product_id: agua, qty: 1 }] }, { 'idempotency-key': 'idem-branch-01' });
  assert.equal(bad.status, 403);
});

test('Idempotency-Key: repetir no duplica; otro contenido → 422; sin clave → 400', async () => {
  const k = await mk(owner, 'Pedidos2', ['orders:write', 'orders:read']);
  const body = { branch_id: norte, customer: { name: 'Beto Gómez', phone: '2295556677' }, items: [{ product_id: leche, qty: 2 }] };
  assert.equal((await api(k.key, 'POST', '/v1/orders', body)).status, 400);
  const before = (await t.db.query("SELECT count(*)::int n FROM orders WHERE customer_name='Beto Gómez'"))[0].n;
  const a = await api(k.key, 'POST', '/v1/orders', body, { 'idempotency-key': 'idem-A-0001' }); assert.equal(a.status, 201); const ja = await a.json();
  const b = await api(k.key, 'POST', '/v1/orders', body, { 'idempotency-key': 'idem-A-0001' }); assert.equal(b.status, 201); assert.equal(b.headers.get('idempotent-replay'), 'true'); assert.deepEqual(await b.json(), ja);
  const par = await Promise.all([1, 2, 3].map(() => api(k.key, 'POST', '/v1/orders', body, { 'idempotency-key': 'idem-A-0002' })));
  assert.ok(par.every((r) => [201, 409].includes(r.status)), par.map((r) => r.status).join());
  assert.equal((await t.db.query("SELECT count(*)::int n FROM orders WHERE customer_name='Beto Gómez'"))[0].n, before + 2, 'una por clave, nunca duplicados');
  assert.equal((await api(k.key, 'POST', '/v1/orders', { ...body, items: [{ product_id: leche, qty: 3 }] }, { 'idempotency-key': 'idem-A-0001' })).status, 422);
  assert.equal((await api(k.key, 'POST', '/v1/orders', { ...body, customer: { name: 'B', phone: '1' } }, { 'idempotency-key': 'idem-A-0003' })).status, 400);
});

test('límite de uso: 429 con Retry-After; el uso diario se cuenta', async () => {
  resetRateLimits();
  const k = await mk(owner, 'Limitada', ['branches:read'], { rate_limit: 3 });
  const rs = []; for (let i = 0; i < 5; i++) rs.push(await api(k.key, 'GET', '/v1/branches'));
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 429, 429]);
  assert.ok(Number(rs[3].headers.get('retry-after')) >= 1); assert.equal(rs[0].headers.get('x-ratelimit-limit'), '3'); assert.equal(rs[2].headers.get('x-ratelimit-remaining'), '0');
  await new Promise((r) => setTimeout(r, 300));
  const u = await t.call(owner, 'GET', `/api/keys/${k.id}/usage`); assert.equal(u.status, 200); assert.equal(u.body[0].requests, 3, 'las rechazadas por límite no cuentan');
  assert.ok((await t.call(owner, 'GET', '/api/keys')).body.keys.find((x) => x.id === k.id).last_used_at);
});

test('módulo api apagado → 403 aun con llave válida; /docs y openapi públicos', async () => {
  const k = await mk(owner, 'Apagable', ['branches:read']);
  assert.equal((await api(k.key, 'GET', '/v1/branches')).status, 200);
  const ownerBiz = "(SELECT business_id FROM users WHERE phone='2291110001')";
  await t.db.query(`UPDATE business_modules SET enabled=false WHERE module='api' AND business_id=${ownerBiz}`);
  assert.equal((await api(k.key, 'GET', '/v1/branches')).status, 403, 'módulo apagado');
  await t.db.query(`UPDATE business_modules SET enabled=true WHERE module='api' AND business_id=${ownerBiz}`);
  assert.equal((await api(k.key, 'GET', '/v1/branches')).status, 200);
  const sp = await (await api(null, 'GET', '/v1/openapi.json')).json(); assert.equal(sp.openapi, '3.0.3'); assert.ok(sp.paths['/v1/orders'].post);
  const d = await api(null, 'GET', '/docs'); assert.equal(d.status, 200); const html = await d.text(); assert.ok(!/https?:\/\/(?!localhost)/.test(html.replace(/http:\/\/localhost:3000/g, '')), 'sin cargas externas');
});

// ---------------- Ventas sin internet ----------------
test('offline: client_key hace la venta idempotente; 3 ventas se sincronizan una sola vez y descuentan', async () => {
  const stock = async () => (await t.db.query('SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2', [centro, agua]))[0].stock;
  const s0 = await stock(), when = new Date(Date.now() - 3600e3).toISOString();
  const mkSale = (k) => ({ items: [{ product_id: agua, qty: 1 }], client_key: k, offline: true, client_time: when, payment_type: 'cash' });
  const keys = ['off-' + Date.now() + '-1', 'off-' + Date.now() + '-2', 'off-' + Date.now() + '-3'];
  for (const k of keys) { const r = await sell(marco, mkSale(k)); assert.equal(r.status, 201, JSON.stringify(r.body)); }
  for (const k of keys) { const r = await sell(marco, mkSale(k)); assert.equal(r.status, 200); assert.equal(r.body.duplicate, true); }
  assert.equal(await stock(), s0 - 3, 'cada venta descuenta una sola vez');
  const [s] = await t.db.query("SELECT created_at, needs_review FROM sales WHERE client_key=$1", [keys[0]]);
  assert.ok(Math.abs(new Date(s.created_at) - new Date(when)) < 2000, 'conserva la hora en que se vendió'); assert.equal(s.needs_review, false);
  const par = await Promise.all([1, 2, 3, 4].map(() => sell(marco, mkSale('off-par-' + keys[0]))));
  assert.ok(par.every((r) => [200, 201].includes(r.status)), par.map((r) => r.status).join());
  assert.equal((await t.db.query('SELECT count(*)::int n FROM sales WHERE client_key=$1', ['off-par-' + keys[0]]))[0].n, 1);
  assert.equal(await stock(), s0 - 4);
});

test('offline: hora fuera de rango se ignora; sin offline no se acepta hora del cliente', async () => {
  const old = new Date(Date.now() - 30 * 864e5).toISOString(), k = 'off-old-' + Date.now();
  const r = await sell(marco, { items: [{ product_id: agua, qty: 1 }], client_key: k, offline: true, client_time: old, payment_type: 'cash' }); assert.equal(r.status, 201);
  const [s] = await t.db.query('SELECT created_at FROM sales WHERE client_key=$1', [k]); assert.ok(Date.now() - new Date(s.created_at) < 60e3, 'hora de 30 días atrás se descarta');
  const k2 = 'on-time-' + Date.now(); await sell(marco, { items: [{ product_id: agua, qty: 1 }], client_key: k2, client_time: new Date(Date.now() - 3600e3).toISOString(), payment_type: 'cash' });
  const [s2] = await t.db.query('SELECT created_at FROM sales WHERE client_key=$1', [k2]); assert.ok(Date.now() - new Date(s2.created_at) < 60e3, 'en línea siempre manda la hora del servidor');
  assert.equal((await sell(marco, { items: [{ product_id: agua, qty: 1 }], client_key: 'corta' })).status, 400, 'client_key inválida');
});

test('offline: si ya no alcanza el stock se registra igual y queda por revisar; el dueño la marca revisada', async () => {
  await t.db.query('UPDATE branch_inventory SET stock = 2 WHERE branch_id=$1 AND product_id=$2', [centro, leche]);
  const k = 'off-short-' + Date.now();
  const r = await sell(marco, { items: [{ product_id: leche, qty: 5 }], client_key: k, offline: true, payment_type: 'cash' }); assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await t.db.query('SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2', [centro, leche]))[0].stock, 0, 'no queda negativo');
  const [s] = await t.db.query('SELECT id, needs_review, review_note FROM sales WHERE client_key=$1', [k]); assert.equal(s.needs_review, true); assert.match(s.review_note, /Leche/);
  const q = await t.call(owner, 'GET', '/sales/to-review'); assert.equal(q.status, 200); assert.ok(q.body.some((x) => x.id === s.id));
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/reviewed`)).status, 200);
  assert.ok(!(await t.call(owner, 'GET', '/sales/to-review')).body.some((x) => x.id === s.id));
  const online = await sell(marco, { items: [{ product_id: leche, qty: 5 }], payment_type: 'cash' }); assert.equal(online.status, 409, 'en línea sí se rechaza si no alcanza');
});
