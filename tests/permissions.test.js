import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';

let t, owner, cashier, warehouse;
before(async () => { t = await boot(); [owner, cashier, warehouse] = await Promise.all([t.login('owner'), t.login('cashier'), t.login('warehouse')]); });
after(() => t.close());

test('sin sesión o con token falsificado: 401', async () => {
  assert.equal((await t.call(null, 'GET', '/products')).status, 401);
  const forged = Buffer.from(JSON.stringify({ uid: t.ids.users.owner, exp: Date.now() + 1e6 })).toString('base64url') + '.firmafalsa';
  assert.equal((await t.call(forged, 'GET', '/products')).status, 401);
});

test('el cajero NO recibe costos; el dueño y el almacén sí', async () => {
  const c = (await t.call(cashier, 'GET', '/products')).body;
  assert.ok(c.length > 0);
  assert.ok(c.every((p) => !('cost' in p)), 'ningún producto del cajero trae costo');
  assert.ok((await t.call(owner, 'GET', '/products')).body.every((p) => typeof p.cost === 'number'));
  assert.ok((await t.call(warehouse, 'GET', '/products')).body.every((p) => typeof p.cost === 'number'));
});

test('el cajero NO puede ver utilidad, reportes, compras, cuentas por pagar ni exportar', async () => {
  const pid = t.ids.products['Coca-Cola 600 ml'];
  for (const [m, p, b] of [
    ['GET', '/reports/profit'], ['GET', '/reports/trends'], ['GET', '/reports/by-employee'], ['GET', '/export/profit'],
    ['GET', '/replenishment'], ['POST', '/purchase-orders', { supplier_id: t.ids.suppliers[0] }], ['GET', '/bills'],
    ['GET', '/suppliers'], ['POST', `/products/${pid}/adjust`, { delta: 5, reason: 'x' }], ['PATCH', `/products/${pid}`, { price: 1 }],
    ['PUT', '/modules/reports', { enabled: false }], ['GET', '/users'], ['POST', `/customers/${t.ids.customers['Doña Chela']}/payments`, { amount: 10 }],
  ]) {
    const r = await t.call(cashier, m, p, b);
    assert.equal(r.status, 403, `${m} ${p} debía ser 403 y fue ${r.status}`);
    assert.equal(r.body.error, 'forbidden');
  }
});

test('el cajero SÍ vende y consulta clientes (solo nombre y saldo)', async () => {
  const pid = t.ids.products['Agua 1 L'];
  assert.equal((await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 2 }] })).status, 201);
  const cs = (await t.call(cashier, 'GET', '/customers')).body;
  assert.deepEqual(Object.keys(cs[0]).sort(), ['balance', 'id', 'name']);
});

test('el almacén ajusta inventario y ve reposición, pero no vende, no cambia precios ni ve utilidad', async () => {
  const pid = t.ids.products['Azúcar 1 kg'];
  assert.equal((await t.call(warehouse, 'POST', `/products/${pid}/adjust`, { delta: 2, reason: 'conteo físico' })).status, 200);
  assert.equal((await t.call(warehouse, 'GET', '/replenishment')).status, 200);
  assert.equal((await t.call(warehouse, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] })).status, 403);
  assert.equal((await t.call(warehouse, 'PATCH', `/products/${pid}`, { price: 99 })).status, 403);
  assert.equal((await t.call(warehouse, 'GET', '/reports/profit')).status, 403);
});

test('auditoría: venta, ajuste y cambio de precio quedan con quién y antes/después', async () => {
  const pid = t.ids.products['Jabón Zote'];
  await t.call(owner, 'PATCH', `/products/${pid}`, { price: 21 });
  await t.call(warehouse, 'POST', `/products/${pid}/adjust`, { delta: -1, reason: 'se rompió' });
  const sale = (await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] })).body;
  const q = (action) => t.db.query('SELECT user_id,detail FROM audit_log WHERE action=$1 AND entity_id=$2', [action, action === 'sale.create' ? sale.id : pid]);
  const [price] = await q('product.update');
  assert.equal(price.user_id, t.ids.users.owner);
  assert.equal(price.detail.before.price, 19); assert.equal(price.detail.after.price, 21);
  const [adj] = await q('stock.adjust');
  assert.equal(adj.user_id, t.ids.users.warehouse); assert.equal(adj.detail.reason, 'se rompió');
  assert.equal((await q('sale.create'))[0].user_id, t.ids.users.cashier);
});

test('las ventas validan stock y toman el precio del servidor, no del cliente', async () => {
  const pid = t.ids.products['Cloro 1 L'];
  const r = await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 999 }] });
  assert.equal(r.status, 409); assert.match(r.body.message, /Solo te quedan/);
  const ok = await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 1, price: 0.01 }] });
  assert.equal(ok.body.total, 20);
});
