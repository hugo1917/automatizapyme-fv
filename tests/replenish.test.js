import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../src/replenish.js';
import { boot } from './helpers.js';

// 10 casos calculados A MANO (promedio = ventas de 28 días / 28; pedir si existencias <= promedio×plazo + mínimo;
// meta = promedio×(plazo + cobertura) + mínimo; cantidad = faltante redondeado hacia arriba al paquete).
const CASES = [
  { n: 'Coca: 6/día, quedan 14, paquete 24', i: { sold28: 168, stock: 14, min: 6, leadDays: 2, coverDays: 7, pack: 24 }, e: { daysLeft: 2.3, needs: true, qty: 48 } },
  { n: 'Sobra stock', i: { sold28: 56, stock: 30, min: 4, leadDays: 3, coverDays: 7, pack: 1 }, e: { daysLeft: 15, needs: false, qty: 0 } },
  { n: 'Justo en el punto de pedido', i: { sold28: 84, stock: 9, min: 3, leadDays: 2, coverDays: 7, pack: 12 }, e: { daysLeft: 3, needs: true, qty: 24 } },
  { n: 'Sin ventas: no reponer', i: { sold28: 0, stock: 5, min: 2, leadDays: 2, coverDays: 7, pack: 1 }, e: { daysLeft: null, needs: false, qty: 0 } },
  { n: 'Agotado, 10/día', i: { sold28: 280, stock: 0, min: 10, leadDays: 1, coverDays: 7, pack: 1 }, e: { daysLeft: 0, needs: true, qty: 90 } },
  { n: 'Proveedor lento (5 días)', i: { sold28: 28, stock: 3, min: 2, leadDays: 5, coverDays: 7, pack: 6 }, e: { daysLeft: 3, needs: true, qty: 12 } },
  { n: 'Holgado', i: { sold28: 112, stock: 40, min: 8, leadDays: 2, coverDays: 7, pack: 10 }, e: { daysLeft: 10, needs: false, qty: 0 } },
  { n: 'Promedio con decimales', i: { sold28: 42, stock: 6, min: 3, leadDays: 2, coverDays: 7, pack: 1 }, e: { daysLeft: 4, needs: true, qty: 11 } },
  { n: 'Venta lenta, cobertura 14', i: { sold28: 14, stock: 1, min: 1, leadDays: 4, coverDays: 14, pack: 4 }, e: { daysLeft: 2, needs: true, qty: 12 } },
  { n: 'Apenas arriba del punto de pedido', i: { sold28: 200, stock: 20, min: 5, leadDays: 2, coverDays: 7, pack: 1 }, e: { daysLeft: 2.8, needs: false, qty: 0 } },
];

test('la reposición coincide con el cálculo manual en al menos el 90% de los casos', () => {
  const ok = CASES.filter(({ i, e }) => { const r = analyze(i); return r.daysLeft === e.daysLeft && r.needs === e.needs && r.qty === e.qty; });
  console.log(`   coincidencias: ${ok.length}/${CASES.length}`);
  assert.ok(ok.length / CASES.length >= 0.9);
  assert.equal(ok.length, CASES.length, 'en la práctica deben coincidir todos');
});

test('la explicación está en lenguaje simple', () => {
  const { why } = analyze({ ...CASES[0].i, supplier: 'Bebidas del Golfo' });
  assert.match(why, /Vendes cerca de 6 al día y te alcanza para 2.3 días/);
  assert.match(why, /Bebidas del Golfo tarda 2 día\(s\)/);
  assert.match(why, /pedir 48 pieza\(s\)/);
});

let t, wh, owner;
before(async () => { t = await boot(); wh = await t.login('warehouse'); owner = await t.login('owner'); });
after(() => t.close());

test('integración: ventas reales de 4 semanas → sugerencia, pedido y enlace de WhatsApp', async () => {
  const B = t.ids.business, S = t.ids.suppliers[1];                      // Abarrotes Veracruz: plazo 2 días
  const [{ id: pid }] = await t.db.query("INSERT INTO products(business_id,created_by,name,price,cost,stock,min_stock) VALUES($1,$2,'Producto prueba',10,7,0,3) RETURNING id", [B, t.ids.users.owner]);
  await t.db.query('INSERT INTO branch_inventory(business_id,branch_id,product_id,stock) VALUES($1,$2,$3,9)', [B, t.ids.branches.main, pid]);   // el trigger deja products.stock = 9
  await t.db.query('INSERT INTO product_suppliers(product_id,supplier_id,pack_size,unit_cost,preferred,business_id) VALUES($1,$2,12,7,true,$3)', [pid, S, B]);
  for (const day of [3, 10, 17, 24]) {                                   // 4 semanas × 21 piezas = 84 → 3 por día
    const [{ id: sid }] = await t.db.query("INSERT INTO sales(business_id,user_id,total,created_at,branch_id) VALUES($1,$2,210,now() - $3::int * interval '1 day',$4) RETURNING id", [B, t.ids.users.owner, day, t.ids.branches.main]);
    await t.db.query("INSERT INTO sale_items(sale_id,product_id,name,qty,price,cost,business_id) VALUES($1,$2,'Producto prueba',21,10,7,$3)", [sid, pid, B]);
  }
  const rep = (await t.call(wh, 'GET', '/replenishment')).body;
  const item = rep.items.find((i) => i.product_id === pid);
  assert.equal(item.daysLeft, 3); assert.equal(item.qty, 24); assert.equal(item.needs, true);   // = caso 3 hecho a mano
  const group = rep.orders.find((o) => o.supplier_id === S);
  assert.ok(group.items.some((i) => i.product_id === pid && i.qty === 24));

  const po = await t.call(wh, 'POST', '/purchase-orders', { supplier_id: S });
  assert.equal(po.status, 201);
  const line = po.body.items.find((i) => i.product_id === pid);
  assert.equal(line.qty, 24); assert.equal(line.subtotal, 168);
  const sent = (await t.call(wh, 'POST', `/purchase-orders/${po.body.id}/send`)).body;
  assert.match(sent.url, /^https:\/\/wa\.me\/522291230002\?text=/);
  assert.match(decodeURIComponent(sent.url), /24 × Producto prueba/);
  const pdf = await t.call(wh, 'GET', `/purchase-orders/${po.body.id}/pdf`);
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');

  const before = (await t.db.query('SELECT stock FROM products WHERE id=$1', [pid]))[0].stock;
  assert.equal((await t.call(wh, 'POST', `/purchase-orders/${po.body.id}/receive`, {})).status, 200);
  assert.equal((await t.db.query('SELECT stock FROM products WHERE id=$1', [pid]))[0].stock, before + 24);
  assert.equal((await t.call(wh, 'POST', `/purchase-orders/${po.body.id}/receive`, {})).status, 409);
});

test('recibir un pedido con fecha crea la cuenta por pagar', async () => {
  const made = await t.call(owner, 'POST', '/purchase-orders', { supplier_id: t.ids.suppliers[0] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const po = made.body;
  const due = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const r = await t.call(owner, 'POST', `/purchase-orders/${po.id}/receive`, { due_date: due });
  assert.equal(r.body.bill_created, true);
  const bills = (await t.call(owner, 'GET', '/bills')).body;
  assert.ok(bills.some((b) => b.due_date === due && b.balance === po.total));
});
