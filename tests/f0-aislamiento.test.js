import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { tenantContext, verifyIsolation } from '../src/db.js';

let t, A, B, bizA, bizB, pidA, supA, custA;
const asTenant = (id, fn) => tenantContext.run({ businessId: id }, fn);

before(async () => {
  t = await boot();
  bizA = t.ids.business; pidA = t.ids.products['Coca-Cola 600 ml']; supA = t.ids.suppliers[0]; custA = t.ids.customers['Doña Chela'];
  A = await t.login('owner');
  const r = await t.call(null, 'POST', '/signup', { business_name: 'Papelería B', owner_name: 'Beto Ruiz', phone: '2299990001', pin: '482916' });
  assert.equal(r.status, 201);
  B = r.body.token;
  bizB = (await t.db.query("SELECT business_id FROM users WHERE phone='2299990001'"))[0].business_id;
  assert.equal((await t.call(B, 'POST', '/products', { name: 'Cuaderno', price: 30, cost: 20, stock: 10 })).status, 201);
});
after(() => t.close());

test('el rol de la app no puede saltarse RLS (verificación de arranque)', async () => {
  assert.equal(await verifyIsolation(t.db), true);
});

test('RLS en base de datos: B no ve, no inserta y no modifica datos de A', async () => {
  const mine = await asTenant(bizB, () => t.db.query('SELECT name FROM products'));
  assert.deepEqual(mine.map((p) => p.name), ['Cuaderno'], 'un SELECT sin WHERE solo devuelve lo de B');
  assert.equal((await asTenant(bizB, () => t.db.query('SELECT id FROM products WHERE id=$1', [pidA]))).length, 0);
  await assert.rejects(() => asTenant(bizB, () => t.db.query("INSERT INTO products(business_id,created_by,name,price) VALUES($1,$2,'intruso',1)", [bizA, t.ids.users.owner])), /row-level security|policy/i);
  await asTenant(bizB, () => t.db.query("UPDATE products SET price = 1 WHERE id=$1", [pidA]));
  await asTenant(bizB, () => t.db.query('DELETE FROM sales'));
  assert.equal((await t.db.query('SELECT price::float8 p FROM products WHERE id=$1', [pidA]))[0].p, 18, 'el precio de A no cambió');
  assert.ok((await t.db.query('SELECT count(*)::int n FROM sales WHERE business_id=$1', [bizA]))[0].n > 100, 'las ventas de A siguen ahí');
  const none = await asTenant('00000000-0000-0000-0000-000000000000', () => t.db.query('SELECT count(*)::int n FROM sale_items'));
  assert.equal(none[0].n, 0, 'un negocio inexistente no ve nada');
});

test('toda tabla con business_id tiene RLS activa (si se agrega una sin RLS, esta prueba falla)', async () => {
  const bad = await t.db.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity
      AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema='public' AND k.table_name=c.relname AND k.column_name='business_id')`);
  assert.deepEqual(bad, []);
  assert.equal((await t.db.query("SELECT relrowsecurity FROM pg_class WHERE relname='businesses'"))[0].relrowsecurity, true);
});

test('toda ruta de negocio pasa por el guard (que activa el aislamiento)', () => {
  const PUBLICAS = new Set(['/auth/login', '/auth/recover', '/signup', '/config', '/healthz', '/readyz', '/metrics', '/webhooks/whatsapp', '/webhooks/payments/:provider', '/v1/openapi.json', '/docs']);
  const sinGuard = (t.app.router || t.app._router).stack.filter((l) => l.route)
    .filter((l) => !PUBLICAS.has(l.route.path) && !l.route.stack.some((s) => s.handle.isGuard)).map((l) => l.route.path);
  assert.deepEqual(sinGuard, []);
});

test('por la API, B no puede ver ni tocar nada de A', async () => {
  const prods = (await t.call(B, 'GET', '/products')).body;
  assert.deepEqual(prods.map((p) => p.name), ['Cuaderno']);
  assert.equal((await t.call(B, 'PATCH', `/products/${pidA}`, { price: 1 })).status, 404);
  assert.equal((await t.call(B, 'POST', `/products/${pidA}/adjust`, { delta: 5, reason: 'x' })).status, 404);
  assert.equal((await t.call(B, 'POST', '/sales', { items: [{ product_id: pidA, qty: 1 }] })).status, 404);
  for (const m of ['credit', 'team', 'suppliers', 'purchasing', 'payables', 'reports']) assert.equal((await t.call(B, 'PUT', `/modules/${m}`, { enabled: true })).status, 200, m);
  assert.equal((await t.call(B, 'POST', `/customers/${custA}/payments`, { amount: 10 })).status, 404);
  assert.equal((await t.call(B, 'GET', '/customers')).body.length, 0);
  assert.deepEqual((await t.call(B, 'GET', '/users')).body.map((u) => u.name), ['Beto Ruiz']);
  assert.equal((await t.call(B, 'PUT', `/suppliers/${supA}/products`, { items: [] })).status, 404);
  assert.equal((await t.call(B, 'POST', '/purchase-orders', { supplier_id: supA })).status, 404);
  assert.equal((await t.call(B, 'POST', '/bills', { supplier_id: supA, amount: 10, due_date: '2030-01-01' })).status, 404);
  assert.deepEqual((await t.call(B, 'GET', '/reports/profit')).body, []);
  assert.equal((await t.call(B, 'GET', '/bills')).body.length, 0);
  const aunA = (await t.call(A, 'GET', '/products')).body.length;
  assert.equal(aunA, 16, 'A conserva sus 16 productos');
});

test('los datos de B quedan etiquetados con su negocio (ventas, auditoría, eventos)', async () => {
  const pid = (await t.call(B, 'GET', '/products')).body[0].id;
  const s = await t.call(B, 'POST', '/sales', { items: [{ product_id: pid, qty: 2 }] });
  assert.equal(s.status, 201);
  const row = (await t.db.query('SELECT business_id FROM sale_items WHERE sale_id=$1', [s.body.id]))[0];
  assert.equal(row.business_id, bizB);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM audit_log WHERE business_id=$1 AND action='sale.create'", [bizB]))[0].n, 1);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM outbox_events WHERE business_id=$1 AND type='sale.created'", [bizB]))[0].n, 1);
});
