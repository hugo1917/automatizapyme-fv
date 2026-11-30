import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { hashPin } from '../src/auth.js';

test('migración Nivel 1 → Nivel 2: no se pierde ningún dato y todo sigue funcionando', async () => {
  const db = await openDb();
  await migrate(db, { max: '000' });                       // base del Nivel 1
  const U = [randomUUID(), randomUUID()], P = [], S = [];
  await db.query("INSERT INTO users(id,email,phone) VALUES($1,'tienda1@mail.com','2291000001'),($2,NULL,'2291000002')", U);
  for (let i = 0; i < 6; i++) {
    const id = randomUUID(); P.push(id);
    await db.query('INSERT INTO products(id,user_id,name,price,cost,stock,min_stock) VALUES($1,$2,$3,$4,$5,$6,3)', [id, U[i % 2], 'Producto ' + i, 10 + i, 6 + i, 20 + i]);
  }
  for (let i = 0; i < 8; i++) {
    const sid = randomUUID(); S.push(sid);
    await db.query('INSERT INTO sales(id,user_id,total) VALUES($1,$2,$3)', [sid, U[i % 2], (10 + (i % 2)) * 2]);
    await db.query("INSERT INTO sale_items(sale_id,product_id,name,qty,price) VALUES($1,$2,'x',2,$3)", [sid, P[i % 2], 10 + (i % 2)]);
  }
  const snap = async () => ({
    users: (await db.query('SELECT count(*)::int n FROM users'))[0].n,
    products: (await db.query('SELECT count(*)::int n, SUM(stock)::int stock, SUM(price)::float8 price FROM products'))[0],
    sales: (await db.query('SELECT count(*)::int n, SUM(total)::float8 total FROM sales'))[0],
    items: (await db.query('SELECT count(*)::int n, SUM(qty)::int qty FROM sale_items'))[0],
    ids: (await db.query('SELECT id FROM products ORDER BY id')).map((r) => r.id),
  });
  const antes = await snap();
  await migrate(db);                                       // 001
  assert.deepEqual(await snap(), antes, 'mismos conteos, sumas e ids');

  const owners = await db.query("SELECT role,business_id FROM users");
  assert.ok(owners.every((u) => u.role === 'owner' && u.business_id));
  assert.equal(new Set(owners.map((u) => u.business_id)).size, 2, 'un negocio por usuario');
  assert.equal((await db.query('SELECT count(*)::int n FROM products p JOIN users u ON u.id=p.created_by AND u.business_id=p.business_id'))[0].n, 6, 'cada producto quedó en el negocio de su dueño');
  assert.equal((await db.query('SELECT count(*)::int n FROM sale_items WHERE cost > 0'))[0].n, 8, 'costo histórico recuperado para la utilidad');
  assert.equal((await db.query('SELECT count(*)::int n FROM sales WHERE payment_type=\'cash\''))[0].n, 8);
  await migrate(db);                                       // idempotente
  assert.deepEqual(await snap(), antes);

  // el dueño migrado, con PIN nuevo, usa la API del Nivel 2 con sus datos de siempre
  await db.query('UPDATE users SET pin_hash=$1 WHERE phone=$2', [hashPin('1234'), '2291000001']);
  const srv = await new Promise((r) => { const s = createApp(db, { secret: 's' }).listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const { token } = await (await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: '2291000001', pin: '1234' }) })).json();
  const prods = await (await fetch(base + '/products', { headers: { authorization: 'Bearer ' + token } })).json();
  assert.equal(prods.length, 3);
  assert.ok(prods.every((p) => p.cost > 0));
  srv.close(); await db.close();
});
