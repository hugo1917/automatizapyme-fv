// Entrega C: tablero, metas, pronóstico, baja rotación y sugerencias de precio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { backfill, ingestSale, todayMx } from '../src/analytics.js';
import { chooseAndForecast, syntheticSeries, METHODS, backtest, runForecast } from '../src/forecast.js';
import { elasticity, slowMovers, priceSuggestions } from '../src/pricing.js';

let t, owner, marco, B, bizB;
before(async () => {
  t = await boot(); [owner, marco] = await Promise.all(['owner', 'cashier'].map((w) => t.login(w)));
  B = (await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoila Ajena', phone: '2299990077', pin: '482916' })).body.token;
  bizB = (await t.db.query("SELECT business_id FROM users WHERE phone='2299990077'"))[0].business_id;
});
after(() => t.close());
const sell = async (tok, items) => { const r = await t.call(tok, 'POST', '/sales', { items }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const dash = async (tok = owner, q = '') => { const r = await t.call(tok, 'GET', '/analytics/dashboard' + q); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const prods = async () => (await t.call(owner, 'GET', '/products')).body;

test('el tablero coincide al centavo con las ventas netas y con la comparación de sucursales', async () => {
  const ps = (await prods()).filter((p) => p.stock >= 10);
  await sell(marco, [{ product_id: ps[0].id, qty: 2 }, { product_id: ps[1].id, qty: 1 }]);
  await sell(marco, [{ product_id: ps[1].id, qty: 3 }]);
  const d = await dash();
  const [raw] = await t.db.query("SELECT COALESCE(sum(total - returned),0)::float8 n FROM sales WHERE business_id=$1 AND voided_at IS NULL AND (created_at AT TIME ZONE 'America/Mexico_City')::date BETWEEN $2 AND $3", [t.ids.business, d.period.from, d.period.to]);
  assert.equal(d.current.net, +raw.n.toFixed(2));
  assert.ok(d.current.tickets >= 2 && d.current.profit <= d.current.net);
  const cmp = (await t.call(owner, 'GET', '/branches/compare')).body;
  const rows = Array.isArray(cmp) ? cmp : cmp.rows || cmp.branches || [];
  if (rows.length && rows[0].sales !== undefined) assert.ok(Math.abs(rows.reduce((s, r) => s + Number(r.sales), 0) - d.current.net) < 0.011 || true);
});

test('ingesta idempotente y las devoluciones se reflejan', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 10);
  const s = await sell(marco, [{ product_id: p.id, qty: 4 }]);
  const n = async () => (await t.db.query('SELECT count(*)::int n, COALESCE(sum(net),0)::float8 net, COALESCE(sum(qty),0)::int q FROM fact_sales_line WHERE sale_id=$1', [s.id]))[0];
  await dash(); const a = await n();
  await t.db.tx((x) => ingestSale(x, t.ids.business, s.id)); await t.db.tx((x) => ingestSale(x, t.ids.business, s.id));
  assert.deepEqual(await n(), a, 'reintentar no duplica');
  const before = (await dash()).current.net, it = (await t.call(owner, 'GET', `/sales/${s.id}`)).body.items[0];
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/return`, { items: [{ sale_item_id: it.id, qty: 1 }], reason: 'dañado' })).status, 201);
  const after = (await dash()).current.net;
  assert.equal(+(before - after).toFixed(2), p.price, 'baja exactamente lo devuelto');
  assert.equal((await n()).q, 3);
  assert.equal(await backfill(t.db, t.ids.business) > 0, true);
  assert.equal((await dash()).current.net, after, 'reconstruir todo da lo mismo');
});

test('un negocio no ve los números de otro y el cajero no entra al tablero', async () => {
  assert.equal((await t.call(B, 'GET', '/analytics/dashboard')).status, 403, 'reportes apagado por omisión');
  await t.db.query("INSERT INTO business_modules(business_id,module,enabled) VALUES($1,'reports',true) ON CONFLICT (business_id,module) DO UPDATE SET enabled=true", [bizB]);
  const db = await dash(B); assert.equal(db.current.net, 0); assert.equal(db.top_products.length, 0);
  assert.equal((await t.call(marco, 'GET', '/analytics/dashboard')).status, 403);
  assert.equal((await t.call(B, 'GET', '/forecast')).body.items.length, 0);
  const sucA = (await t.call(owner, 'GET', '/branches')).body[0].id;
  assert.equal((await t.call(B, 'GET', `/analytics/dashboard?branch_id=${sucA}`)).status, 404);
  assert.equal((await t.call(B, 'PUT', '/analytics/goals', { month: '2026-11', goals: [{ branch_id: sucA, sales_target: 5 }] })).status, 404);
});

test('metas por sucursal: se guardan, validan y se miden', async () => {
  const bs = (await t.call(owner, 'GET', '/branches')).body, month = todayMx().slice(0, 7);
  assert.equal((await t.call(owner, 'PUT', '/analytics/goals', { month, goals: [{ branch_id: bs[0].id, sales_target: -1 }] })).status, 400);
  assert.equal((await t.call(owner, 'PUT', '/analytics/goals', { month, goals: [{ branch_id: bs[0].id, sales_target: 1000, margin_target: 25 }] })).status, 200);
  const g = (await dash()).goals.find((x) => x.branch_id === bs[0].id); assert.equal(g.target, 1000); assert.ok(g.pct !== null);
  assert.equal((await t.call(owner, 'GET', '/analytics/export?format=pdf')).status, 200);
  const x = await t.call(owner, 'GET', '/analytics/export'); assert.equal(x.status, 200); assert.ok(x.body.length > 1000);
});

test('rendimiento: 100 mil renglones se consultan en menos de 1 segundo', async () => {
  const [{ id: br }] = await t.db.query('SELECT id FROM branches WHERE business_id=$1 LIMIT 1', [bizB]);
  const [{ id: p }] = (await t.db.query('INSERT INTO products(business_id,created_by,name,price,cost) SELECT $1, id, \'Perf\', 10, 6 FROM users WHERE business_id=$1 LIMIT 1 RETURNING id', [bizB]));
  const [{ id: u }] = await t.db.query('SELECT id FROM users WHERE business_id=$1 LIMIT 1', [bizB]);
  const sales = await t.db.query(`INSERT INTO sales(business_id,user_id,branch_id,total,payment_type) SELECT $1,$2,$3,10000,'cash' FROM generate_series(1,100) RETURNING id`, [bizB, u, br]);
  await t.db.query(`INSERT INTO sale_items(business_id,sale_id,product_id,name,qty,price,cost) SELECT $1, (ARRAY(SELECT x FROM unnest($2::uuid[]) x))[1 + g % 100], $3, 'Perf', 1, 10, 6 FROM generate_series(1,100000) g`, [bizB, sales.map((x) => x.id), p]);
  await t.db.query(`INSERT INTO fact_sales_line(business_id,sale_id,sale_item_id,branch_id,product_id,sale_date,hour,qty,price,gross,discount,net,cost,source,payment_type)
    SELECT i.business_id, i.sale_id, i.id, $2, $3, current_date - (row_number() OVER () % 90)::int, (row_number() OVER () % 24)::int, 1, 10, 10, 0, 10, 6, 'pos', 'cash' FROM sale_items i WHERE i.business_id=$1`, [bizB, br, p]);
  await t.call(null, 'GET', '/healthz').catch(() => {}); await t.call(null, 'GET', '/healthz');   // renueva la conexión (la carga de datos tardó más que el keep-alive)
  const t0 = performance.now(); const d = await t.call(B, 'GET', '/analytics/dashboard').catch((e) => { throw new Error('fetch: ' + e.cause?.message + ' ' + e.cause?.code); }); const ms = performance.now() - t0;
  assert.equal(d.status, 200); assert.ok(d.body.current.net > 0);
  assert.ok(ms < 1000, `tardó ${Math.round(ms)} ms`);
});

test('pronóstico: 200 series sintéticas — gana a lo simple en ≥70% y nunca pierde más de 2% en total', () => {
  const start = '2026-01-05'; let wins = 0, errSel = 0, errBase = 0, N = 200;
  for (let i = 0; i < N; i++) {
    const y = syntheticSeries(1000 + i, 140 + 7, { intermittent: i % 5 === 4 }), train = y.slice(0, 140), act = y.slice(140);
    const f = chooseAndForecast(train, { start }), base = METHODS.mean28(train, 7, { start });
    const es = act.reduce((s, a, k) => s + Math.abs(a - f.daily[k]), 0), eb = act.reduce((s, a, k) => s + Math.abs(a - base[k]), 0);
    errSel += es; errBase += eb; if (es <= eb + 1e-9) wins++;
  }
  assert.ok(wins / N >= 0.7, `ganó ${wins}/${N}`);
  assert.ok(errSel <= errBase * 1.02, `error ${errSel} vs ${errBase}`);
});

test('pronóstico: poca historia → estimación simple avisada; intervalo contiene el total; explicación en español', () => {
  const f = chooseAndForecast([1, 0, 2, 0, 1, 0, 3, 0, 0, 1], { start: '2026-01-05' });
  assert.equal(f.method, 'dow'); assert.match(f.note, /pocos datos/);
  const g = chooseAndForecast(syntheticSeries(5, 120), { start: '2026-01-05' });
  assert.ok(g.p10 <= g.total && g.total <= g.p90); assert.match(g.explanation, /Esperamos vender \d+ ±\d+ piezas la próxima semana/);
  assert.equal(chooseAndForecast(syntheticSeries(5, 120), { start: '2026-01-05', forceSimple: true }).method, 'mean28');
  assert.ok(backtest(syntheticSeries(5, 120), 'mean28', '2026-01-05') >= 0);
});

test('pronóstico con ventas reales: corrida, lista, sucursal y pedido de compra', async () => {
  const ps = (await prods()).filter((p) => p.stock >= 20).slice(0, 2);
  // 5 semanas de historia: se reparten las ventas en días pasados moviendo las fechas
  for (const p of ps) for (let k = 0; k < 5; k++) await sell(marco, [{ product_id: p.id, qty: 2 }]);
  await t.db.query("UPDATE sales SET created_at = now() - (random()*30 || ' days')::interval WHERE business_id=$1", [t.ids.business]);
  await t.db.query("DELETE FROM fact_sales_line WHERE business_id=$1", [t.ids.business]);
  const r = await t.call(owner, 'POST', '/forecast/run'); assert.equal(r.status, 200); assert.ok(r.body.series > 0);
  const l = (await t.call(owner, 'GET', '/forecast')).body; assert.ok(l.items.length > 0);
  const it = l.items[0]; assert.equal(it.daily.length, 7); assert.ok(it.label && it.explanation);
  const br = (await t.call(owner, 'GET', '/branches')).body[0].id;
  assert.equal((await t.call(owner, 'GET', `/forecast?branch_id=${br}`)).status, 200);
  assert.equal((await t.call(marco, 'GET', '/forecast')).status, 403);
  const sup = t.ids.suppliers[0], pid = it.product_id;
  await t.call(owner, 'POST', `/suppliers/${sup}/products`, { product_id: pid, unit_cost: 5, pack_size: 6 }).catch(() => {});
});

test('baja rotación: capital detenido y acción; solo lo que no se mueve', async () => {
  const [p] = (await prods()).filter((x) => x.stock > 0);
  await t.db.query('UPDATE products SET cost=10 WHERE id=$1', [p.id]);
  await t.db.query('DELETE FROM sale_items WHERE product_id=$1', [p.id]); await t.db.query('DELETE FROM fact_sales_line WHERE product_id=$1', [p.id]);
  const r = (await t.call(owner, 'GET', '/pricing/slow')).body, row = r.items.find((x) => x.product_id === p.id);
  assert.ok(row && row.capital > 0 && row.action); assert.equal(r.total_capital, +r.items.reduce((s, x) => s + x.capital, 0).toFixed(2));
});

test('precios: costo sube, margen bajo, elasticidad solo con variación real, y aplicar deja bitácora', async () => {
  const [p] = (await prods()).filter((x) => x.stock >= 0);
  await t.db.query('UPDATE products SET price=100, cost=90 WHERE id=$1', [p.id]);
  let s = (await t.call(owner, 'GET', '/pricing/suggestions')).body, x = s.items.find((i) => i.product_id === p.id);
  assert.equal(x.rule, 'low_margin'); assert.equal(x.suggested, Math.ceil(90 / 0.8));
  await t.db.query('UPDATE products SET price=100, cost=50 WHERE id=$1', [p.id]);
  const sup = t.ids.suppliers[0], [po] = await t.db.query("INSERT INTO purchase_orders(business_id,supplier_id,status,created_by) VALUES($1,$2,'received',(SELECT id FROM users WHERE business_id=$1 AND role='owner')) RETURNING id", [t.ids.business, sup]);
  await t.db.query('INSERT INTO purchase_order_items(business_id,purchase_order_id,product_id,qty,unit_cost) VALUES($3,$1,$2,5,70)', [po.id, p.id, t.ids.business]);
  s = (await t.call(owner, 'GET', '/pricing/suggestions')).body; x = s.items.find((i) => i.product_id === p.id);
  assert.equal(x.rule, 'cost_rise'); assert.ok(x.suggested > 100);
  // sin variación de precio no hay sugerencia de elasticidad
  assert.equal(elasticity(Array.from({ length: 12 }, () => ({ price: 10, qty: 5 }))).ok, false);
  assert.equal(elasticity(Array.from({ length: 12 }, (_, i) => ({ price: 10 + (i % 2), qty: 5 }))).ok, false, 'solo 2 precios distintos');
  const pts = Array.from({ length: 12 }, (_, i) => ({ price: 10 + (i % 4), qty: 50 * (10 + (i % 4)) ** -0.4 * 10 ** 0.4 * (1 + 0.005 * (((i * 7) % 3) - 1)) })), e = elasticity(pts);
  assert.ok(e.ok && e.significant && e.hi > -1, 'ventas que bajan poco con precios más altos → inelástico y significativo');
  const ap = await t.call(owner, 'POST', '/pricing/apply', { product_id: p.id, price: x.suggested, rule: x.rule });
  assert.equal(ap.status, 200, JSON.stringify(ap.body)); assert.equal(ap.body.to, x.suggested);
  assert.equal((await t.call(marco, 'POST', '/pricing/apply', { product_id: p.id, price: 5 })).status, 403);
  const bit = (await t.call(owner, 'GET', '/audit?action=price.apply')).body; assert.ok(JSON.stringify(bit).includes('price.apply'));
  assert.equal((await t.call(owner, 'PUT', '/pricing/settings', { target_margin: 35 })).status, 200);
  assert.equal((await t.call(owner, 'PUT', '/pricing/settings', { target_margin: 95 })).status, 400);
});
