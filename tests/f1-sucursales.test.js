import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { boot } from './helpers.js';
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { hashPin } from '../src/auth.js';

// ---------- Migración 003 sobre datos reales de Nivel 2: no se pierde nada ----------
test('migración F1: todo el stock y las ventas pasan a "Sucursal principal" sin perder nada', async () => {
  const db = await openDb();
  await migrate(db, { max: '002' });
  const [{ id: B }] = await db.query("INSERT INTO businesses(name) VALUES('Tienda vieja') RETURNING id");
  const [{ id: O }] = await db.query("INSERT INTO users(name,role,phone,pin_hash,business_id) VALUES('Dueño','owner','2291000009',$1,$2) RETURNING id", [hashPin('482916'), B]);
  const [{ id: C }] = await db.query("INSERT INTO users(name,role,phone,pin_hash,business_id) VALUES('Cajero','cashier','2291000008',$1,$2) RETURNING id", [hashPin('482916'), B]);
  const P = [];
  for (const [name, stock] of [['Galletas', 10], ['Refresco', 0], ['Pan', 7]])
    P.push((await db.query('INSERT INTO products(business_id,created_by,name,price,cost,stock,min_stock) VALUES($1,$2,$3,10,6,$4,2) RETURNING id', [B, O, name, stock]))[0].id);
  for (let i = 0; i < 4; i++) {
    const [{ id: s }] = await db.query('INSERT INTO sales(business_id,user_id,total) VALUES($1,$2,20) RETURNING id', [B, O]);
    await db.query("INSERT INTO sale_items(business_id,sale_id,product_id,name,qty,price,cost) VALUES($1,$2,$3,'Galletas',2,10,6)", [B, s, P[0]]);
  }
  const antes = {
    stock: (await db.query('SELECT id, stock FROM products ORDER BY id')),
    ventas: (await db.query('SELECT count(*)::int n, sum(total)::float8 t FROM sales'))[0],
  };
  await migrate(db);

  const [main] = await db.query('SELECT id,name FROM branches WHERE business_id=$1 AND is_main', [B]);
  assert.equal(main.name, 'Sucursal principal');
  assert.deepEqual(await db.query('SELECT id, stock FROM products ORDER BY id'), antes.stock, 'products.stock intacto');
  const bi = await db.query('SELECT product_id, stock FROM branch_inventory WHERE branch_id=$1 ORDER BY product_id', [main.id]);
  assert.deepEqual(bi.map((r) => r.stock).sort(), [0, 10, 7].sort(), 'cada producto con su stock en la principal');
  assert.equal((await db.query("SELECT COALESCE(sum(qty_delta),0)::int n FROM inventory_movements WHERE kind='initial'"))[0].n, 17, 'el libro suma lo mismo');
  assert.deepEqual((await db.query('SELECT count(*)::int n, sum(total)::float8 t FROM sales WHERE branch_id=$1', [main.id]))[0], antes.ventas, 'todas las ventas pasan a la principal');
  assert.equal((await db.query('SELECT count(*)::int n FROM user_branches WHERE user_id=$1 AND branch_id=$2', [C, main.id]))[0].n, 1, 'el cajero queda asignado a la principal');
  await db.query('UPDATE branch_inventory SET stock = stock + 5 WHERE branch_id=$1 AND product_id=$2', [main.id, P[1]]);
  assert.equal((await db.query('SELECT stock FROM products WHERE id=$1', [P[1]]))[0].stock, 5, 'el trigger mantiene el consolidado');

  const srv = await new Promise((r) => { const s = createApp(db, { secret: 's' }).listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port, J = { 'content-type': 'application/json' };
  const { token } = await (await fetch(base + '/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ login: '2291000009', pin: '482916' }) })).json();
  const venta = await fetch(base + '/sales', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + token }, body: JSON.stringify({ items: [{ product_id: P[0], qty: 3 }] }) });
  assert.equal(venta.status, 201);
  assert.equal((await db.query('SELECT stock FROM products WHERE id=$1', [P[0]]))[0].stock, 7);
  assert.equal((await db.query('SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2', [main.id, P[0]]))[0].stock, 7);
  srv.close(); await db.close();
});

// ---------- Con el negocio de ejemplo (3 sucursales) ----------
let t, ids, owner, marco, ana, rosa;
const stockOf = async (br, pid) => (await t.db.query('SELECT COALESCE((SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2),0)::int s', [br, pid]))[0].s;
const totalOf = async (pid) => (await t.db.query('SELECT stock FROM products WHERE id=$1', [pid]))[0].stock;
const conteo = async () => (await t.db.query('SELECT (SELECT count(*) FROM transfers)::int tr, (SELECT count(*) FROM inventory_movements)::int mv, (SELECT count(*) FROM outbox_events)::int ob'))[0];

before(async () => {
  t = await boot(); ids = t.ids;
  [owner, marco, ana, rosa] = await Promise.all(['owner', 'cashier', 'cashier2', 'warehouse'].map((w) => t.login(w)));
});
after(() => t.close());

test('traspaso: sale de una sucursal y entra a otra, y el total consolidado no cambia', async () => {
  const { main: c, norte: n } = ids.branches, pid = ids.products['Agua 1 L'];
  const [c0, n0, tot0] = [await stockOf(c, pid), await stockOf(n, pid), await totalOf(pid)];
  const r = await t.call(rosa, 'POST', '/transfers', { from_branch_id: c, to_branch_id: n, items: [{ product_id: pid, qty: 5 }], note: 'reposición' });
  assert.equal(r.status, 201);
  assert.equal(await stockOf(c, pid), c0 - 5); assert.equal(await stockOf(n, pid), n0 + 5); assert.equal(await totalOf(pid), tot0);
  const mv = await t.db.query('SELECT kind, qty_delta, branch_id FROM inventory_movements WHERE ref_id=$1 ORDER BY kind', [r.body.id]);
  assert.deepEqual(mv.map((m) => [m.kind, m.qty_delta]), [['transfer_in', 5], ['transfer_out', -5]]);
  const hist = (await t.call(owner, 'GET', '/transfers')).body;
  assert.equal(hist[0].from_name, 'Centro'); assert.equal(hist[0].to_name, 'Norte'); assert.deepEqual(hist[0].items, [{ product: 'Agua 1 L', qty: 5 }]);
});

test('traspaso ATÓMICO: si un producto no alcanza, no cambia nada (ni stock, ni movimientos, ni eventos)', async () => {
  const { main: c, norte: n } = ids.branches, agua = ids.products['Agua 1 L'], cloro = ids.products['Cloro 1 L'];
  const antes = { a: [await stockOf(c, agua), await stockOf(n, agua)], k: [await stockOf(c, cloro), await stockOf(n, cloro)], c: await conteo() };
  const r = await t.call(owner, 'POST', '/transfers', { from_branch_id: c, to_branch_id: n, items: [{ product_id: agua, qty: 1 }, { product_id: cloro, qty: 999 }] });
  assert.equal(r.status, 409); assert.match(r.body.message, /En Centro solo hay \d+ de Cloro 1 L/);
  assert.deepEqual([await stockOf(c, agua), await stockOf(n, agua)], antes.a, 'el producto que SÍ alcanzaba tampoco se movió');
  assert.deepEqual([await stockOf(c, cloro), await stockOf(n, cloro)], antes.k);
  assert.deepEqual(await conteo(), antes.c);
});

test('traspaso: dos simultáneos sobre stock justo → solo uno pasa y nunca queda stock negativo', async () => {
  const { main: c, norte: n } = ids.branches, pid = ids.products['Atún en lata'];
  const antes = await stockOf(n, pid);                       // 6
  const pedir = Math.floor(antes / 2) + 1;                   // cada uno pide más de la mitad
  const res = await Promise.all([1, 2].map(() => t.call(owner, 'POST', '/transfers', { from_branch_id: n, to_branch_id: c, items: [{ product_id: pid, qty: pedir }] })));
  assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await stockOf(n, pid), antes - pedir);
  assert.ok((await t.db.query('SELECT count(*)::int n FROM branch_inventory WHERE stock < 0'))[0].n === 0);
});

test('traspaso: valida origen/destino, cantidades y permisos', async () => {
  const { main: c, norte: n } = ids.branches, pid = ids.products['Agua 1 L'];
  const base = { from_branch_id: c, to_branch_id: n, items: [{ product_id: pid, qty: 1 }] };
  assert.equal((await t.call(owner, 'POST', '/transfers', { ...base, to_branch_id: c })).status, 400, 'mismo origen y destino');
  assert.equal((await t.call(owner, 'POST', '/transfers', { ...base, items: [{ product_id: pid, qty: 0 }] })).status, 400);
  assert.equal((await t.call(owner, 'POST', '/transfers', { ...base, items: [] })).status, 400);
  assert.equal((await t.call(marco, 'POST', '/transfers', base)).status, 403, 'el cajero no hace traspasos');
  assert.equal((await t.call(marco, 'GET', '/transfers')).status, 403);
  // un almacenista de solo Norte no puede sacar de Centro, pero sí de Norte
  const lalo = (await t.call(owner, 'POST', '/users', { name: 'Lalo Soto', role: 'warehouse', pin: '5555', phone: '2291118801', branch_ids: [n] })).body;
  const tk = (await t.call(null, 'POST', '/auth/login', { login: '2291118801', pin: '5555' })).body.token;
  assert.equal((await t.call(tk, 'POST', '/transfers', base)).status, 403);
  assert.equal((await t.call(tk, 'POST', '/transfers', { from_branch_id: n, to_branch_id: c, items: [{ product_id: pid, qty: 1 }] })).status, 201);
  assert.deepEqual((await t.call(tk, 'GET', '/branches')).body.map((b) => b.name), ['Norte']);
  assert.equal((await t.call(tk, 'GET', '/inventory/matrix')).body.branches.length, 1);
  assert.equal((await t.call(owner, 'PUT', `/users/${lalo.id}/branches`, { branch_ids: [c, n] })).status, 200);
  assert.equal((await t.call(tk, 'GET', '/branches')).body.length, 2);
  assert.equal((await t.call(owner, 'PUT', `/users/${lalo.id}/branches`, { branch_ids: [randomUUID()] })).status, 404);
});

test('permisos por sucursal: cada quien vende y ve solo lo suyo; el dueño ve el consolidado', async () => {
  const { main: c, norte: n } = ids.branches, pid = ids.products['Agua 1 L'];
  assert.deepEqual((await t.call(marco, 'GET', '/branches')).body.map((b) => b.name), ['Centro']);
  assert.deepEqual((await t.call(ana, 'GET', '/branches')).body.map((b) => b.name), ['Norte']);
  assert.equal((await t.call(owner, 'GET', '/branches')).body.length, 3);
  const ve = async (tk, q = '') => (await t.call(tk, 'GET', '/products' + q)).body.find((p) => p.id === pid).stock;
  assert.equal(await ve(marco), await stockOf(c, pid)); assert.equal(await ve(ana), await stockOf(n, pid));
  assert.equal(await ve(owner), await totalOf(pid), 'dueño sin filtro: consolidado');
  assert.equal(await ve(owner, '?branch_id=' + n), await stockOf(n, pid), 'dueño con filtro: esa sucursal');
  assert.equal((await t.call(ana, 'GET', '/products?branch_id=' + c)).status, 403, 'Ana no puede mirar Centro');

  const [c0, n0] = [await stockOf(c, pid), await stockOf(n, pid)];
  assert.equal((await t.call(ana, 'POST', '/sales', { branch_id: c, items: [{ product_id: pid, qty: 1 }] })).status, 403);
  const v = await t.call(ana, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] });
  assert.equal(v.status, 201);
  assert.equal(await stockOf(n, pid), n0 - 1); assert.equal(await stockOf(c, pid), c0, 'Centro no se tocó');
  assert.equal((await t.db.query('SELECT branch_id FROM sales WHERE id=$1', [v.body.id]))[0].branch_id, n);
  assert.equal((await t.call(ana, 'GET', '/inventory/matrix')).status, 403);
  assert.equal((await t.call(ana, 'GET', '/branches/compare')).status, 403);
});

test('ajuste de inventario y productos nuevos: se hacen en la sucursal elegida', async () => {
  const { main: c, boca: b } = ids.branches, pid = ids.products['Jabón Zote'];
  const [c0, b0] = [await stockOf(c, pid), await stockOf(b, pid)];
  assert.equal((await t.call(rosa, 'POST', `/products/${pid}/adjust`, { branch_id: b, delta: 4, reason: 'conteo' })).body.stock, b0 + 4);
  assert.equal(await stockOf(c, pid), c0);
  const nuevo = await t.call(owner, 'POST', '/products', { name: 'Servilletas', price: 15, cost: 9, stock: 12, branch_id: b });
  assert.equal(nuevo.status, 201); assert.equal(nuevo.body.stock, 12);
  assert.equal(await stockOf(b, nuevo.body.id), 12); assert.equal(await totalOf(nuevo.body.id), 12);
});

test('compras: el pedido se recibe en la sucursal que se eligió al crearlo', async () => {
  const { boca: b } = ids.branches;
  const po = await t.call(owner, 'POST', '/purchase-orders', { supplier_id: ids.suppliers[0], branch_id: b });
  assert.equal(po.status, 201);
  const pid = po.body.items[0].product_id, antes = await stockOf(b, pid);
  assert.equal((await t.call(owner, 'POST', `/purchase-orders/${po.body.id}/receive`, {})).status, 200);
  assert.equal(await stockOf(b, pid), antes + po.body.items[0].qty);
});

test('sucursales: alta, nombres únicos y reglas para desactivar', async () => {
  const { main: c, norte: n } = ids.branches;
  const nueva = await t.call(owner, 'POST', '/branches', { name: 'Sur' });
  assert.equal(nueva.status, 201);
  assert.equal((await t.call(owner, 'POST', '/branches', { name: 'sur' })).status, 409, 'nombre repetido (sin importar mayúsculas)');
  assert.equal((await t.call(owner, 'POST', '/branches', { name: 'x' })).status, 400);
  assert.equal((await t.call(marco, 'POST', '/branches', { name: 'Intrusa' })).status, 403);
  assert.equal((await t.call(owner, 'PATCH', `/branches/${c}`, { active: false })).status, 409, 'la principal no se desactiva');
  assert.equal((await t.call(owner, 'PATCH', `/branches/${n}`, { active: false })).status, 409, 'con existencias no se desactiva');
  assert.equal((await t.call(owner, 'PATCH', `/branches/${nueva.body.id}`, { name: 'Sur 2' })).body.name, 'Sur 2');
  assert.equal((await t.call(owner, 'PATCH', `/branches/${nueva.body.id}`, { active: false })).status, 200);
  assert.ok(!(await t.call(owner, 'GET', '/branches')).body.some((x) => x.name === 'Sur 2'));
});

test('comparativo: las cifras por sucursal cuadran con la base', async () => {
  const r = (await t.call(owner, 'GET', '/branches/compare?period=month')).body;
  assert.deepEqual(r.map((x) => x.branch).sort(), ['Boca del Río', 'Centro', 'Norte']);
  for (const x of r) {
    const [db] = await t.db.query("SELECT COALESCE(sum(total),0)::float8 total, count(*)::int n FROM sales WHERE branch_id=$1 AND created_at >= now() - interval '30 days'", [x.branch_id]);
    assert.equal(x.sales, db.n); assert.ok(Math.abs(x.total - db.total) < 0.01, x.branch);
    assert.ok(Math.abs(x.avg_ticket - (db.n ? db.total / db.n : 0)) < 0.01);
  }
  assert.ok(Math.abs(r.reduce((a, x) => a + x.share_pct, 0) - 100) < 0.5, 'las participaciones suman 100%');
  const norte = r.find((x) => x.branch === 'Norte');
  assert.ok(norte.transfers_in >= 5, 'cuenta lo que entró por traspasos');
  assert.equal((await t.call(owner, 'GET', '/export/branches')).status, 200, 'se puede exportar a Excel');
});

test('matriz de inventario: producto por sucursal con total', async () => {
  const m = (await t.call(rosa, 'GET', '/inventory/matrix')).body;
  assert.equal(m.branches.length, 3);
  const agua = m.rows.find((x) => x.name === 'Agua 1 L');
  assert.equal(agua.total, await totalOf(ids.products['Agua 1 L']));
  assert.equal(Object.values(agua.by_branch).reduce((a, b) => a + b, 0), agua.total);
});

test('módulo apagado: todo opera en la principal, los datos quedan y al encender vuelven', async () => {
  const { norte: n, main: c } = ids.branches, pid = ids.products['Sopa Maruchan'];
  const n0 = await stockOf(n, pid), c0 = await stockOf(c, pid);
  assert.equal((await t.call(owner, 'PUT', '/modules/branches', { enabled: false })).status, 200);
  try {
    const bloqueado = await t.call(owner, 'GET', '/branches');
    assert.equal(bloqueado.status, 403); assert.equal(bloqueado.body.error, 'module_disabled');
    assert.equal((await t.call(rosa, 'POST', '/transfers', { from_branch_id: c, to_branch_id: n, items: [{ product_id: pid, qty: 1 }] })).body.error, 'module_disabled');
    assert.equal((await t.call(ana, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] })).status, 201);
    assert.equal(await stockOf(c, pid), c0 - 1, 'sin el módulo, la venta de Ana sale de la principal');
    assert.equal(await stockOf(n, pid), n0, 'Norte intacta');
    const consolidado = (await t.call(ana, 'GET', '/products')).body.find((p) => p.id === pid).stock;
    assert.equal(consolidado, await totalOf(pid));
  } finally { await t.call(owner, 'PUT', '/modules/branches', { enabled: true }); }
  assert.equal((await t.call(owner, 'GET', '/branches')).body.length, 3);
  assert.equal(await stockOf(n, pid), n0);
});

test('invariantes del inventario: consolidado = suma de sucursales = suma del libro, y nunca negativo', async () => {
  const malConsolidado = await t.db.query('SELECT p.name FROM products p WHERE p.stock <> COALESCE((SELECT sum(stock) FROM branch_inventory WHERE product_id=p.id),0)');
  assert.deepEqual(malConsolidado, []);
  const malLibro = await t.db.query(`SELECT bi.branch_id FROM branch_inventory bi
    LEFT JOIN (SELECT branch_id, product_id, sum(qty_delta) s FROM inventory_movements GROUP BY 1,2) m USING (branch_id, product_id)
    WHERE bi.stock <> COALESCE(m.s, 0)`);
  assert.deepEqual(malLibro, []);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM branch_inventory WHERE stock < 0'))[0].n, 0);
});

test('aislamiento: otro negocio no ve ni toca sucursales, traspasos ni inventario de este', async () => {
  const r = await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoe Luna', phone: '2298887766', pin: '913572' });
  const B = r.body.token;
  assert.equal((await t.call(B, 'PUT', '/modules/branches', { enabled: true })).status, 200);
  const suyas = (await t.call(B, 'GET', '/branches')).body;
  assert.deepEqual(suyas.map((b) => b.name), ['Sucursal principal']);
  const prod = (await t.call(B, 'POST', '/products', { name: 'Lápiz', price: 5, cost: 2, stock: 3 })).body;
  const { main: c, norte: n } = ids.branches;
  assert.equal((await t.call(B, 'POST', '/transfers', { from_branch_id: c, to_branch_id: n, items: [{ product_id: prod.id, qty: 1 }] })).status, 403, 'origen ajeno');
  assert.equal((await t.call(B, 'POST', '/transfers', { from_branch_id: suyas[0].id, to_branch_id: n, items: [{ product_id: prod.id, qty: 1 }] })).status, 404, 'destino ajeno');
  assert.equal((await t.call(B, 'POST', '/sales', { branch_id: c, items: [{ product_id: prod.id, qty: 1 }] })).status, 403);
  assert.equal((await t.call(B, 'GET', '/transfers')).body.length, 0);
  assert.equal((await t.call(B, 'PATCH', `/branches/${n}`, { name: 'Hackeada' })).status, 404);
  assert.equal((await t.call(B, 'GET', '/inventory/matrix')).body.rows.length, 1, 'solo su producto');
  assert.equal((await t.db.query('SELECT name FROM branches WHERE id=$1', [n]))[0].name, 'Norte');
});
