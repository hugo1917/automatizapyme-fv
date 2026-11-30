// Entrega B: devoluciones, importar, historial de compras, vínculos, bitácora, primeros pasos, desactivar, limpieza.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { refundFor, lineNet } from '../src/returns.js';
import { parseCsv, readRows, norm } from '../src/operacion.js';
import { cleanup, dailyMessages } from '../src/jobs.js';

let t, ids, owner, marco, rosa;
before(async () => { t = await boot(); ids = t.ids; [owner, marco, rosa] = await Promise.all(['owner', 'cashier', 'warehouse'].map((w) => t.login(w))); });
after(() => t.close());
const stockOf = async (pid) => (await t.db.query('SELECT stock FROM products WHERE id=$1', [pid]))[0].stock;
const prods = async () => (await t.call(owner, 'GET', '/products')).body;
const sell = async (tok, items, extra = {}) => { const r = await t.call(tok, 'POST', '/sales', { items, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };

test('reembolso proporcional: nunca sobra ni falta un centavo', () => {
  const net = lineNet(10, 3, 1);   // 29
  const a = refundFor(net, 3, 0, 1), b = refundFor(net, 3, 1, 1), c = refundFor(net, 3, 2, 1);
  assert.equal(Math.round((a + b + c) * 100), Math.round(net * 100));
  assert.equal(refundFor(net, 3, 0, 3), net);
});

test('devolución parcial y total: regresa stock, ajusta reportes y solo el dueño puede', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 6);
  const before = await stockOf(p.id);
  const s = await sell(marco, [{ product_id: p.id, qty: 4 }]);
  assert.equal(await stockOf(p.id), before - 4);
  assert.equal((await t.call(marco, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'x y z' })).status, 403, 'el cajero no devuelve');
  assert.equal((await t.call(rosa, 'GET', '/sales')).status, 403);
  const d = (await t.call(owner, 'GET', `/sales/${s.id}`)).body;
  assert.equal(d.items.length, 1); const it = d.items[0];
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/return`, { items: [{ sale_item_id: it.id, qty: 1 }], reason: '' })).status, 400, 'pide motivo');
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/return`, { items: [{ sale_item_id: it.id, qty: 5 }], reason: 'se pasó' })).status, 409);
  const r1 = await t.call(owner, 'POST', `/sales/${s.id}/return`, { items: [{ sale_item_id: it.id, qty: 1 }], reason: 'llegó dañado' });
  assert.equal(r1.status, 201); assert.equal(r1.body.refund_total, p.price); assert.equal(r1.body.full, false);
  assert.equal(await stockOf(p.id), before - 3);
  let row = (await t.call(owner, 'GET', '/sales?limit=5')).body.find((x) => x.id === s.id);
  assert.equal(row.returned, p.price); assert.equal(row.voided_at, null);
  const r2 = await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'cancelar el resto' });
  assert.equal(r2.status, 201); assert.equal(r2.body.full, true); assert.equal(r2.body.refund_total, +(p.price * 3).toFixed(2));
  assert.equal(await stockOf(p.id), before);
  row = (await t.call(owner, 'GET', '/sales?limit=5')).body.find((x) => x.id === s.id); assert.ok(row.voided_at); assert.equal(row.returned, s.total);
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'otra vez' })).status, 409, 'ya estaba devuelta');
  const mv = await t.db.query("SELECT kind, qty_delta FROM inventory_movements WHERE ref_id=$1 ORDER BY id", [s.id]); assert.deepEqual(mv.map((x) => x.kind), ['sale', 'return', 'return']);
  const a = await t.db.query("SELECT detail FROM audit_log WHERE entity_id=$1 AND action='sale.return'", [s.id]); assert.equal(a.length, 2); assert.equal(a[0].detail.reason, 'llegó dañado');
});

test('la venta devuelta sale de los reportes', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 3);
  const rep = async () => (await t.call(owner, 'GET', '/reports/by-employee')).body.find((x) => x.employee.startsWith('Marco') || x.employee) ;
  const tot = async () => (await t.call(owner, 'GET', '/reports/trends?period=week')).body.reduce((a, x) => a + x.total, 0);
  const before = await tot();
  const s = await sell(owner, [{ product_id: p.id, qty: 2 }]);
  assert.equal(+(await tot()).toFixed(2), +(before + s.total).toFixed(2));
  await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'prueba de reportes' });
  assert.equal(+(await tot()).toFixed(2), +before.toFixed(2));
  const profit = (await t.call(owner, 'GET', '/reports/profit')).body; assert.ok(profit.every((x) => x.units >= 0));
});

test('devolución de venta con cupón y puntos: revierte cupón (solo si es total) y puntos', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 3 && x.price >= 20);
  const code = (await t.db.query("SELECT code FROM coupons WHERE business_id=$1 AND active AND code='VUELVE10'", [ids.business]))[0]?.code;
  if (!code) return;
  const phone = '2299990001';
  const s = await sell(owner, [{ product_id: p.id, qty: 2 }], { customer_phone: phone, coupon_code: code });
  const cust = (await t.db.query("SELECT id FROM customers WHERE phone=$1 AND business_id=$2", [phone, ids.business]))[0].id;
  const pts = async () => (await t.db.query('SELECT COALESCE(sum(points),0)::int b FROM loyalty_ledger WHERE customer_id=$1', [cust]))[0].b;
  const earned = await pts(), d = (await t.call(owner, 'GET', `/sales/${s.id}`)).body;
  const r1 = await t.call(owner, 'POST', `/sales/${s.id}/return`, { items: [{ sale_item_id: d.items[0].id, qty: 1 }], reason: 'una pieza' });
  assert.equal(r1.body.coupon_reverted, false); assert.ok(earned === 0 || r1.body.points_reverted > 0 || earned < 2);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM coupon_redemptions WHERE sale_id=$1 AND reverted_at IS NULL', [s.id]))[0].n, 1);
  const r2 = await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'el resto' });
  assert.equal(r2.body.coupon_reverted, true);
  assert.equal(await pts(), 0, 'todos los puntos ganados por esa venta se revirtieron');
});

test('venta a fiado devuelta baja la deuda; ventas de pedidos en línea no se devuelven aquí', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 3);
  const [c] = await t.call(owner, 'GET', '/customers').then((r) => r.body.filter((x) => x.id));
  const bal = async () => (await t.call(owner, 'GET', '/customers')).body.find((x) => x.id === c.id).balance;
  const b0 = await bal();
  const s = await sell(owner, [{ product_id: p.id, qty: 1 }], { payment: 'credit', customer_id: c.id });
  assert.equal(+(await bal()).toFixed(2), +(b0 + s.total).toFixed(2));
  const r = await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'se arrepintió' });
  assert.equal(r.body.credit_applied, s.total); assert.equal(r.body.cash_to_return, 0);
  assert.equal(+(await bal()).toFixed(2), +b0.toFixed(2));
  const ord = (await t.db.query("SELECT s.id FROM sales s WHERE s.order_id IS NOT NULL LIMIT 1"))[0];
  if (ord) assert.equal((await t.call(owner, 'POST', `/sales/${ord.id}/return`, { all: true, reason: 'prueba' })).status, 409);
});

test('devoluciones simultáneas de la misma venta: solo una gana, el stock vuelve una vez', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 3), before = await stockOf(p.id);
  const s = await sell(owner, [{ product_id: p.id, qty: 2 }]);
  const rs = await Promise.all([1, 2, 3].map(() => t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'doble clic' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
  assert.equal(await stockOf(p.id), before);
});

test('productos desactivados: no se venden, no salen en la tienda ni en la reposición, y se pueden reactivar', async () => {
  const p = (await prods()).find((x) => x.stock >= 3);
  assert.equal((await t.call(owner, 'PATCH', `/products/${p.id}`, { active: false })).status, 200);
  assert.equal((await t.call(owner, 'POST', '/sales', { items: [{ product_id: p.id, qty: 1 }] })).status, 409);
  assert.equal((await t.call(owner, 'GET', '/products')).body.find((x) => x.id === p.id).active, false);
  const rep = (await t.call(owner, 'GET', '/replenishment')).body; assert.ok(!rep.items.some((i) => i.product_id === p.id));
  assert.equal((await t.call(owner, 'PATCH', `/products/${p.id}`, { active: true })).status, 200);
  await sell(owner, [{ product_id: p.id, qty: 1 }]);
});

test('importar: vista previa, errores por fila, crear/omitir/actualizar y stock inicial', async () => {
  assert.deepEqual(parseCsv('a;b\r\n"x;y";2\r\n'), [['a', 'b'], ['x;y', '2']]);
  assert.deepEqual(parseCsv('﻿a,b\n"he said ""hi""",2'), [['a', 'b'], ['he said "hi"', '2']]);
  assert.equal(readRows([['Foo']]).errors.length, 1);
  const csv = 'Producto;Precio de venta;Costo;Existencias;Minimo\nAlcohol 1L;55,50;40;12;3\nAlcohol 1L;60;40;1;1\n;10;5;1;1\nPila AA;-3;1;1;1\nCable USB;80;50;2,5;1\n';
  const prev = (await t.call(owner, 'POST', '/products/import', { csv })).body;
  assert.equal(prev.dry_run, true); assert.deepEqual(prev.summary, { total: 5, create: 1, update: 0, skip: 0, error: 4 });
  assert.match(prev.rows[1].errors.join(), /Repetido/); assert.equal(prev.rows[0].price, 55.5);
  assert.equal((await t.call(owner, 'POST', '/products/import', { csv, dry_run: false })).status, 409, 'con errores no importa a ciegas');
  const ok = await t.call(owner, 'POST', '/products/import', { csv, dry_run: false, ignore_errors: true });
  assert.equal(ok.status, 201);
  const alc = (await prods()).find((x) => x.name === 'Alcohol 1L'); assert.equal(alc.stock, 12); assert.equal(alc.price, 55.5); assert.equal(alc.cost, 40); assert.equal(alc.min_stock, 3);
  const again = (await t.call(owner, 'POST', '/products/import', { csv: 'Nombre,Precio\nalcohol 1l,70\n', dry_run: false })).body.summary; assert.equal(again.skip, 1);
  assert.equal((await prods()).find((x) => x.name === 'Alcohol 1L').price, 55.5, 'por omisión no pisa precios');
  await t.call(owner, 'POST', '/products/import', { csv: 'Nombre,Precio\nAlcohol 1L,70\n', dry_run: false, mode: 'update' });
  const up = (await prods()).find((x) => x.name === 'Alcohol 1L'); assert.equal(up.price, 70); assert.equal(up.stock, 12, 'actualizar no toca existencias');
  assert.equal((await t.call(marco, 'POST', '/products/import', { csv })).status, 403);
  assert.ok((await t.call(owner, 'GET', '/products/import/template')).body.includes('Nombre,Precio'));
  assert.equal(norm('  ÁRBOL  Grande '), 'arbol grande');
  const ExcelJS = (await import('exceljs')).default, wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('P');
  ws.addRow(['Nombre', 'Precio', 'Existencias']); ws.addRow(['Excel Prod', 33, 7]);
  const b64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  assert.equal((await t.call(owner, 'POST', '/products/import', { xlsx_base64: b64, dry_run: false })).status, 201);
  assert.equal((await prods()).find((x) => x.name === 'Excel Prod').stock, 7);
});

test('historial de pedidos de compra, vínculos con proveedores y bitácora con antes y después', async () => {
  const sup = (await t.call(owner, 'GET', '/suppliers')).body[0], ps = (await prods());
  const list = (await t.call(owner, 'GET', `/suppliers/${sup.id}/products`)).body; assert.ok(list.length >= ps.filter((p) => p.active).length - 1);
  const free = list.find((x) => !x.linked);
  if (free) {
    assert.equal((await t.call(owner, 'PUT', `/suppliers/${sup.id}/products`, { items: [{ product_id: free.product_id, pack_size: 6, unit_cost: 9, preferred: true }] })).status, 200);
    assert.equal((await t.call(owner, 'GET', `/suppliers/${sup.id}/products`)).body.find((x) => x.product_id === free.product_id).pack_size, 6);
    assert.equal((await t.call(owner, 'DELETE', `/suppliers/${sup.id}/products/${free.product_id}`)).status, 200);
    assert.equal((await t.call(owner, 'DELETE', `/suppliers/${sup.id}/products/${free.product_id}`)).status, 404);
  }
  const rep = (await t.call(owner, 'GET', '/replenishment')).body.orders[0];
  if (rep) { await t.call(owner, 'POST', '/purchase-orders', { supplier_id: rep.supplier_id }); const h = (await t.call(owner, 'GET', '/purchase-orders')).body; assert.ok(h.length >= 1); assert.ok(h[0].lines.length >= 1); assert.equal((await t.call(owner, 'GET', '/purchase-orders?status=received')).status, 200); }
  assert.equal((await t.call(marco, 'GET', '/purchase-orders')).status, 403);
  const p = ps[0], old = p.price;
  await t.call(owner, 'PATCH', `/products/${p.id}`, { price: old + 5 });
  const a = (await t.call(owner, 'GET', `/audit?action=product.update&limit=5`)).body;
  const row = a.rows.find((x) => x.entity_id === p.id); assert.equal(row.detail.before.price, old); assert.equal(row.detail.after.price, old + 5); assert.equal(row.entity_name, p.name); assert.ok(row.user_name);
  assert.ok(a.actions.includes('product.update'));
  const me = (await t.db.query("SELECT id FROM users WHERE phone='2291110001'"))[0].id;
  assert.ok((await t.call(owner, 'GET', `/audit?user_id=${me}&from=2000-01-01&to=2999-01-01`)).body.rows.length > 0);
  assert.equal((await t.call(owner, 'GET', '/audit?from=2999-01-01')).body.rows.length, 0);
  assert.equal((await t.call(marco, 'GET', '/audit')).status, 403); assert.equal((await t.call(rosa, 'GET', '/audit/export')).status, 403);
  const x = await t.call(owner, 'GET', '/audit/export'); assert.equal(x.status, 200); assert.ok(x.body.length > 1000);
});

test('primeros pasos se marcan solos', async () => {
  const o = (await t.call(owner, 'GET', '/onboarding')).body; assert.equal(o.steps.length, 5);
  assert.ok(o.steps.find((s) => s.key === 'products').done && o.steps.find((s) => s.key === 'sale').done);
  assert.equal((await t.call(marco, 'GET', '/onboarding')).status, 403);
  const n = (await t.call(null, 'POST', '/signup', { business_name: 'Nueva Tienda', owner_name: 'Dueño Nuevo', phone: '2297777001', pin: '738291' })).body.token;
  const o2 = (await t.call(n, 'GET', '/onboarding')).body; assert.equal(o2.steps.find((s) => s.key === 'products').done, false); assert.equal(o2.done, false);
  await t.call(n, 'POST', '/products', { name: 'Cosa', price: 5, stock: 3 });
  assert.equal((await t.call(n, 'GET', '/onboarding')).body.steps.find((s) => s.key === 'products').done, true);
});

test('limpieza: borra lo viejo y procesado, conserva lo reciente y lo pendiente', async () => {
  await t.db.query("INSERT INTO outbox_events(business_id,type,created_at,processed_at) VALUES($1,'x.viejo', now() - interval '40 days', now() - interval '40 days'),($1,'x.reciente', now(), now()),($1,'x.pendiente', now() - interval '40 days', NULL)", [ids.business]);
  await t.db.query("INSERT INTO auth_throttle(key,failures,updated_at) VALUES('old:1',1, now() - interval '5 days'),('new:1',1, now())");
  const r = await cleanup(t.db);
  assert.ok(r.outbox_events >= 1 && r.auth_throttle >= 1);
  const left = (await t.db.query("SELECT type FROM outbox_events WHERE type LIKE 'x.%'")).map((x) => x.type).sort(); assert.deepEqual(left, ['x.pendiente', 'x.reciente']);
  assert.equal((await t.db.query("SELECT key FROM auth_throttle WHERE key LIKE '%:1'")).map((x) => x.key).join(), 'new:1');
});

test('reposición y avisos por sucursal', async () => {
  const br = (await t.call(owner, 'GET', '/me')).body.branches;
  if (br.length > 1) {
    const all = (await t.call(owner, 'GET', '/replenishment')).body.items, one = (await t.call(owner, 'GET', `/replenishment?branch_id=${br[1].id}`)).body.items;
    assert.equal(all.length, one.length);
    assert.ok(all.some((a) => one.find((o) => o.product_id === a.product_id).stock !== a.stock), 'las existencias son las de la sucursal');
    const msgs = await dailyMessages(t.db, ids.business);
    assert.match(msgs.find((m) => m.kind === 'daily_cut').body, new RegExp(br[0].name));
  }
});
