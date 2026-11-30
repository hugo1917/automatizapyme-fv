process.env.ORDER_IP_MAX = '1000'; process.env.ORDER_PHONE_MAX = '1000'; process.env.COUPON_IP_MAX = '1000';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { segment, allocate } from '../src/loyalty.js';

// ---------- Reglas puras (casos calculados a mano) ----------
test('segmentos: cada caso cae donde las reglas dicen y explica por qué', () => {
  const C = [
    [{ purchases: 0 }, 'prospect'],
    [{ purchases: 1, firstDays: 5, lastDays: 5, recent60: 1, avgGap: null }, 'new'],
    [{ purchases: 2, firstDays: 20, lastDays: 2, recent60: 2, avgGap: 18 }, 'new'],
    [{ purchases: 4, firstDays: 40, lastDays: 3, recent60: 4, avgGap: 12.3 }, 'frequent'],
    [{ purchases: 4, firstDays: 112, lastDays: 70, recent60: 0, avgGap: 14 }, 'at_risk'],       // 70 > máx(21, 2×14)
    [{ purchases: 3, firstDays: 66, lastDays: 3, recent60: 2, avgGap: 31.5 }, 'occasional'],
    [{ purchases: 2, firstDays: 170, lastDays: 150, recent60: 0, avgGap: 20 }, 'lost'],
    [{ purchases: 1, firstDays: 50, lastDays: 50, recent60: 1, avgGap: null }, 'occasional'],   // una compra y no es nuevo ni tiene "frecuencia"
    [{ purchases: 3, firstDays: 30, lastDays: 25, recent60: 3, avgGap: 2.5 }, 'at_risk'],       // 25 > máx(21, 5): compraba seguido y desapareció
    [{ purchases: 2, firstDays: 25, lastDays: 21, recent60: 2, avgGap: 4 }, 'new'],             // 21 no es MÁS de 21
    [{ purchases: 5, firstDays: 100, lastDays: 20, recent60: 3, avgGap: 20 }, 'frequent'],      // 20 no supera máx(21, 40)
    [{ purchases: 6, firstDays: 300, lastDays: 121, recent60: 0, avgGap: 40 }, 'lost'],
    [{ purchases: 2, firstDays: 120, lastDays: 120, recent60: 0, avgGap: 0 }, 'at_risk'],       // 120 no es MÁS de 120
  ];
  for (const [s, esperado] of C) assert.equal(segment(s).key, esperado, JSON.stringify(s));
  assert.match(segment(C[4][0]).why, /cada 14 días.*70 días/);
  assert.match(segment(C[6][0]).why, /150 días/);
  assert.match(segment({ purchases: 1, firstDays: 1, lastDays: 1, recent60: 1, avgGap: null }).why, /hace 1 día\b/);
});

test('descuento repartido: siempre suma exacto al centavo y nunca pasa del renglón', () => {
  assert.deepEqual(allocate([100], 10), [10]);
  assert.deepEqual(allocate([100, 50], 15), [10, 5]);
  const tres = allocate([10, 10, 10], 10);
  assert.equal(Math.round(tres.reduce((a, b) => a + b, 0) * 100), 1000); assert.deepEqual([...tres].sort(), [3.33, 3.33, 3.34]);
  assert.deepEqual(allocate([0.01], 0.01), [0.01]);
  assert.deepEqual(allocate([20, 30], 999), [20, 30], 'un descuento mayor al total se limita al total');
  assert.deepEqual(allocate([20, 30], 0), [0, 0]);
  let n = 7; const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 300; k++) {
    const am = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => Math.round(rnd() * 50000) / 100), tot = Math.round(am.reduce((a, b) => a + b, 0) * 100);
    const d = Math.min(Math.round(rnd() * tot) / 100, tot / 100), out = allocate(am, d);
    assert.equal(Math.round(out.reduce((a, b) => a + b, 0) * 100), Math.round(d * 100), JSON.stringify([am, d]));
    out.forEach((x, i) => assert.ok(x >= 0 && x <= am[i] + 1e-9));
  }
});

// ---------- Con el negocio de ejemplo ----------
let t, ids, owner, marco, rosa, centro, P, P2, Q;
const mx = (n) => Math.round(n * 100) / 100;
const pos = (phone, qty, extra = {}, prod = P, tok = marco) => t.call(tok, 'POST', '/sales', { customer_phone: phone, items: [{ product_id: prod, qty }], ...extra });
const mkCoupon = async (body) => (await t.call(owner, 'POST', '/coupons', body));
const balanceOf = async (cid) => (await t.db.query('SELECT COALESCE(sum(points),0)::int b FROM loyalty_ledger WHERE customer_id=$1', [cid]))[0].b;
const custByPhone = async (p) => (await t.db.query('SELECT * FROM customers WHERE phone=$1 AND erased_at IS NULL', [p]))[0];
const shopOrder = (items, extra = {}) => t.call(null, 'POST', '/public/esperanza/orders', { name: 'Cliente Web', phone: '2299990201', branch_id: centro, items, consent_orders: true, client_key: 'k3-' + Math.random().toString(36).slice(2) + Date.now(), ...extra });
const st = (oid, status) => t.call(owner, 'POST', `/orders/${oid}/status`, { status });

before(async () => {
  t = await boot(); ids = t.ids; centro = ids.branches.main;
  [owner, marco, rosa] = await Promise.all(['owner', 'cashier', 'warehouse'].map((w) => t.login(w)));
  const mk = async (name, price, cost) => (await t.call(owner, 'POST', '/products', { name, price, cost, stock: 500 })).body.id;
  [P, P2, Q] = [await mk('Producto Cupón', 100, 60), await mk('Producto Utilidad', 100, 60), await mk('Producto Online', 40, 25)];
});
after(() => t.close());

test('CRM: segmentos del negocio de ejemplo, filtros y búsqueda (solo el dueño)', async () => {
  const s = (await t.call(owner, 'GET', '/crm/summary')).body, c = Object.fromEntries(s.segments.map((x) => [x.key, x.count]));
  assert.deepEqual(c, { new: 1, frequent: 2, occasional: 1, at_risk: 1, lost: 1, prospect: 4 });
  assert.equal(s.customers, 10); assert.equal(s.with_marketing_consent, 3); assert.ok(s.points_outstanding > 0); assert.equal(s.rules.lostDays, 120);
  const lista = (await t.call(owner, 'GET', '/crm/customers?segment=at_risk')).body;
  assert.equal(lista.total, 1); assert.equal(lista.customers[0].name, 'Marta Ríos'); assert.match(lista.customers[0].why, /cada 14 días/); assert.equal(lista.customers[0].segment_label, 'En riesgo de perderse');
  assert.deepEqual((await t.call(owner, 'GET', '/crm/customers?q=2291250003')).body.customers.map((x) => x.name), ['Marta Ríos'], 'busca por teléfono');
  assert.deepEqual((await t.call(owner, 'GET', '/crm/customers?q=carla')).body.customers.map((x) => x.name), ['Carla Mendoza'], 'y por nombre');
  const todos = (await t.call(owner, 'GET', '/crm/customers?limit=3')).body;
  assert.equal(todos.customers.length, 3); assert.equal(todos.total, 10);
  assert.equal((await t.call(marco, 'GET', '/crm/summary')).status, 403); assert.equal((await t.call(rosa, 'GET', '/crm/customers')).status, 403);
});

test('CRM: perfil con frecuencia, ticket promedio, puntos, permisos e historial', async () => {
  const p = (await t.call(owner, 'GET', '/crm/customers/' + ids.crm['Carla Mendoza'])).body;
  assert.equal(p.purchases, 6); assert.equal(p.spent, 552); assert.equal(p.avg_ticket, 92); assert.equal(p.segment, 'frequent');
  assert.ok(Math.abs(p.avg_gap - 8.4) < 0.7, 'compra cada ~8 días: ' + p.avg_gap);
  assert.equal(p.points, 53); assert.equal(p.loyalty.balance, 53); assert.equal(p.recent_purchases.length, 6);
  assert.deepEqual(p.consents.map((c) => c.kind).sort(), ['marketing', 'orders']); assert.ok(p.consents.every((c) => c.source === 'web' && c.value));
  assert.equal((await t.call(marco, 'GET', '/crm/customers/' + ids.crm['Carla Mendoza'])).status, 403);
  assert.equal((await t.call(owner, 'PATCH', '/crm/customers/' + ids.crm['Carla Mendoza'], { notes: 'Prefiere pan sin sal', email: 'carla@correo.mx' })).status, 200);
  assert.equal((await t.call(owner, 'PATCH', '/crm/customers/' + ids.crm['Carla Mendoza'], { email: 'malo' })).status, 400);
  assert.equal((await t.call(owner, 'GET', '/crm/customers/' + ids.crm['Carla Mendoza'])).body.notes, 'Prefiere pan sin sal');
});

test('mostrador: el cajero consulta por teléfono y ve nombre y puntos, nunca gasto ni historial', async () => {
  const r = await t.call(marco, 'GET', '/crm/lookup?phone=' + encodeURIComponent('+52 229 125 0001'));
  assert.equal(r.status, 200); assert.equal(r.body.found, true); assert.equal(r.body.name, 'Carla Mendoza'); assert.equal(r.body.points, 53);
  assert.deepEqual(r.body.reward, { cost: 100, value: 50, ready: false });
  for (const k of ['spent', 'purchases', 'recent_purchases', 'consents', 'email']) assert.ok(!(k in r.body), k);
  assert.deepEqual((await t.call(marco, 'GET', '/crm/lookup?phone=2290000000')).body, { found: false });
  assert.equal((await t.call(marco, 'GET', '/crm/lookup?phone=123')).status, 400);
  assert.equal((await t.call(rosa, 'GET', '/crm/lookup?phone=2291250001')).status, 403);
});

test('mostrador: vender con el teléfono crea al cliente y acumula puntos', async () => {
  const a = await pos('2299990101', 2, { customer_name: 'Beto Nuevo' });
  assert.equal(a.status, 201); assert.equal(a.body.points_earned, 20); assert.equal(a.body.points_balance, 20);   // $200 → 1 punto por cada $10
  const c = await custByPhone('2299990101');
  assert.equal(c.name, 'Beto Nuevo'); assert.equal(c.source, 'manual'); assert.equal(c.consent_marketing, false, 'el mostrador no da permisos por el cliente');
  assert.equal((await t.db.query('SELECT customer_id FROM sales WHERE id=$1', [a.body.id]))[0].customer_id, c.id);
  assert.equal((await pos('2299990101', 1)).body.points_balance, 30);
  assert.equal((await pos('123', 1)).status, 400);
  assert.equal((await t.call(marco, 'POST', '/sales', { items: [{ product_id: P, qty: 1 }] })).body.points_earned, 0, 'sin cliente no hay puntos');
  const p = (await t.call(owner, 'GET', '/crm/customers/' + c.id)).body;
  assert.equal(p.purchases, 2); assert.equal(p.spent, 300); assert.equal(p.segment, 'new');
});

test('cupón en el mostrador: descuenta, se reparte, cuadra la utilidad y los puntos van sobre lo cobrado', async () => {
  assert.equal((await mkCoupon({ code: 'prueba20', kind: 'percent', value: 20, min_purchase: 50, valid_to: '2099-12-31' })).status, 201);
  const cmp = async () => (await t.call(owner, 'GET', '/branches/compare?period=day')).body.find((x) => x.branch === 'Centro');
  const c0 = await cmp();
  const r = await pos('2299990102', 2, { coupon_code: 'PRUEBA20' }, P2);
  assert.equal(r.status, 201); assert.equal(r.body.discount, 40); assert.equal(r.body.total, 160); assert.equal(r.body.points_earned, 16);
  const [s] = await t.db.query('SELECT total::float8 total, discount::float8 discount FROM sales WHERE id=$1', [r.body.id]);
  assert.deepEqual([s.total, s.discount], [160, 40]);
  assert.equal((await t.db.query('SELECT sum(discount)::float8 d FROM sale_items WHERE sale_id=$1', [r.body.id]))[0].d, 40);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM coupon_redemptions WHERE sale_id=$1 AND amount=40', [r.body.id]))[0].n, 1);
  const fila = (await t.call(owner, 'GET', '/reports/profit')).body.find((x) => x.name === 'Producto Utilidad');
  assert.deepEqual([fila.revenue, fila.cost, fila.profit], [160, 120, 40], 'el descuento sale de la utilidad');
  const c1 = await cmp();
  assert.equal(mx(c1.total - c0.total), 160); assert.equal(mx(c1.profit - c0.profit), 40);
  assert.equal((await pos('2299990102', 1, { coupon_code: 'PRUEBA20' })).body.message, 'Ya usaste ese cupón.');
  assert.equal((await pos('2299990103', 1, { coupon_code: 'prueba20' })).status, 201, 'otra persona sí puede; el código no distingue mayúsculas');
});

test('cupones: cada regla de rechazo dice claramente por qué', async () => {
  await mkCoupon({ code: 'MIN500', kind: 'amount', value: 30, min_purchase: 500 });
  await mkCoupon({ code: 'VIEJO2020', kind: 'amount', value: 30, valid_to: '2020-01-01' });
  await mkCoupon({ code: 'FUTURO2099', kind: 'amount', value: 30, valid_from: '2099-01-01' });
  await mkCoupon({ code: 'APAGADO1', kind: 'amount', value: 30 });
  const apagado = (await t.call(owner, 'GET', '/coupons')).body.find((c) => c.code === 'APAGADO1');
  await t.call(owner, 'PATCH', '/coupons/' + apagado.id, { active: false });
  await mkCoupon({ code: 'SOLOCARLA', kind: 'amount', value: 10, customer_id: ids.crm['Carla Mendoza'] });
  const intento = async (code, phone = '2299990104', qty = 1) => (await pos(phone, qty, { coupon_code: code })).body.message;
  assert.match(await intento('NOEXISTE'), /no existe o ya no está activo/);
  assert.match(await intento('APAGADO1'), /no existe o ya no está activo/);
  assert.match(await intento('MIN500'), /al menos \$500\.00/);
  assert.match(await intento('VIEJO2020'), /ya venció/);
  assert.match(await intento('FUTURO2099'), /todavía no es válido/);
  assert.match(await intento('SOLOCARLA'), /para otra persona/);
  assert.match((await t.call(marco, 'POST', '/sales', { items: [{ product_id: P, qty: 1 }], coupon_code: 'PRUEBA20' })).body.message, /necesitamos el teléfono/);
  assert.equal((await pos('2291250001', 1, { coupon_code: 'SOLOCARLA' })).body.discount, 10, 'a su dueña sí le aplica');
  const gratis = await mkCoupon({ code: 'GRATIS500', kind: 'amount', value: 500 });
  const g = await pos('2299990105', 1, { coupon_code: 'GRATIS500' });
  assert.equal(g.status, 201); assert.equal(g.body.discount, 100, 'el descuento nunca pasa del total'); assert.equal(g.body.total, 0);
  assert.equal(g.body.points_earned, 0);
  assert.ok(gratis.body.id);
});

test('cupón con fiado: lo que se fía es lo realmente cobrado', async () => {
  await mkCoupon({ code: 'FIADO10', kind: 'percent', value: 10 });
  const chela = ids.customers['Doña Chela'], bal = async () => (await t.call(owner, 'GET', '/customers')).body.find((c) => c.id === chela).balance;
  const b0 = await bal();
  const r = await t.call(marco, 'POST', '/sales', { payment: 'credit', customer_id: chela, coupon_code: 'FIADO10', items: [{ product_id: P, qty: 2 }] });
  assert.equal(r.status, 201); assert.equal(r.body.total, 180); assert.equal(r.body.discount, 20);
  assert.equal(mx(await bal() - b0), 180);
});

test('cupones simultáneos: el último uso o el uso por persona se gasta una sola vez', async () => {
  await mkCoupon({ code: 'ULTIMO1', kind: 'amount', value: 5, max_uses: 1 });
  const a = await Promise.all(['2299990111', '2299990112'].map((p) => pos(p, 1, { coupon_code: 'ULTIMO1' })));
  assert.deepEqual(a.map((r) => r.status).sort(), [201, 400]); assert.match(a.find((r) => r.status === 400).body.message, /límite de usos/);
  await mkCoupon({ code: 'UNAVEZ', kind: 'amount', value: 5 });
  const b = await Promise.all([1, 2].map(() => pos('2299990113', 1, { coupon_code: 'UNAVEZ' })));
  assert.deepEqual(b.map((r) => r.status).sort(), [201, 400]);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM coupon_redemptions r JOIN coupons c ON c.id=r.coupon_id WHERE c.code IN ('ULTIMO1','UNAVEZ') AND r.reverted_at IS NULL"))[0].n, 2);
});

test('lealtad: ajustes válidos, puntos o sellos, y el cajero solo consulta', async () => {
  const bueno = { mode: 'points', pesos_per_point: 10, min_purchase: 0, reward_cost: 100, reward_value: 50, reward_days: 30 };
  for (const mal of [{ pesos_per_point: 0 }, { reward_cost: 0 }, { reward_value: 0 }, { reward_days: 400 }]) assert.equal((await t.call(owner, 'PUT', '/loyalty/settings', { ...bueno, ...mal })).status, 400);
  assert.equal((await t.call(marco, 'PUT', '/loyalty/settings', bueno)).status, 403);
  assert.equal((await t.call(marco, 'GET', '/loyalty/settings')).body.reward_cost, 100);
  assert.equal((await t.call(owner, 'PUT', '/loyalty/settings', { ...bueno, mode: 'stamps', min_purchase: 150, reward_cost: 3 })).status, 200);
  try {
    assert.equal((await pos('2299990121', 1)).body.points_earned, 0, '$100 no llega al mínimo de $150');
    assert.equal((await pos('2299990121', 2)).body.points_earned, 1, '$200 da un sello');
    assert.equal((await pos('2299990121', 3)).body.points_balance, 2);
    const c = await custByPhone('2299990121');
    assert.match((await t.call(owner, 'POST', '/loyalty/redeem', { customer_id: c.id })).body.message, /Le faltan 1 sello\(s\): tiene 2 de 3/);
    assert.equal((await t.call(marco, 'GET', '/crm/lookup?phone=2299990121')).body.unit, 'sellos');
  } finally { await t.call(owner, 'PUT', '/loyalty/settings', bueno); }
});

test('canje: restar puntos entrega un cupón personal que solo esa persona puede usar, una vez', async () => {
  const phone = '2299990131'; await pos(phone, 1); const c = await custByPhone(phone);
  assert.equal((await t.call(owner, 'POST', '/loyalty/adjust', { customer_id: c.id, points: 140, note: 'Cortesía de apertura' })).body.balance, 150);
  assert.equal((await t.call(owner, 'POST', '/loyalty/adjust', { customer_id: c.id, points: -999, note: 'x y z' })).status, 409);
  assert.equal((await t.call(marco, 'POST', '/loyalty/adjust', { customer_id: c.id, points: 5, note: 'no debe' })).status, 403);
  const r = await t.call(marco, 'POST', '/loyalty/redeem', { customer_id: c.id });
  assert.equal(r.status, 201); assert.match(r.body.coupon.code, /^PREMIO-[A-Z2-9]{5}$/); assert.equal(r.body.coupon.value, 50); assert.equal(r.body.balance, 50);
  assert.match((await t.call(marco, 'POST', '/loyalty/redeem', { customer_id: c.id })).body.message, /Le faltan 50 punto\(s\): tiene 50 de 100/);
  assert.equal((await t.call(marco, 'GET', '/crm/lookup?phone=' + phone)).body.coupons[0].code, r.body.coupon.code);
  assert.match((await pos('2299990132', 1, { coupon_code: r.body.coupon.code })).body.message, /para otra persona/);
  const uso = await pos(phone, 1, { coupon_code: r.body.coupon.code });
  assert.equal(uso.body.discount, 50); assert.equal(uso.body.total, 50);
  assert.match((await pos(phone, 1, { coupon_code: r.body.coupon.code })).body.message, /límite de usos|Ya usaste/);
  assert.deepEqual((await t.call(marco, 'GET', '/crm/lookup?phone=' + phone)).body.coupons, [], 'ya no le queda cupón disponible');
});

test('canje simultáneo: el mismo saldo no se canjea dos veces y nunca queda negativo', async () => {
  const phone = '2299990141'; await pos(phone, 1); const c = await custByPhone(phone);
  await t.call(owner, 'POST', '/loyalty/adjust', { customer_id: c.id, points: 90, note: 'Ajuste de prueba' });   // 10 + 90 = 100 exactos
  assert.equal(await balanceOf(c.id), 100);
  const r = await Promise.all([1, 2].map(() => t.call(owner, 'POST', '/loyalty/redeem', { customer_id: c.id })));
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
  assert.equal(await balanceOf(c.id), 0);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM coupons WHERE customer_id=$1 AND source='loyalty'", [c.id]))[0].n, 1);
});

test('tienda en línea: vista previa y uso del cupón, reserva al pedir y liberación al cancelar', async () => {
  const check = (body) => t.call(null, 'POST', '/public/esperanza/coupon', body);
  assert.equal((await t.call(null, 'GET', '/public/esperanza/catalog')).body.business.coupons, true);
  const items = [{ product_id: Q, qty: 3 }];                                                             // 3 × $40 = $120
  const ok = await check({ code: 'bienvenida10', phone: '2299990201', items });
  assert.equal(ok.status, 200); assert.equal(ok.body.discount, 12); assert.equal(ok.body.total, 108); assert.equal(ok.body.code, 'BIENVENIDA10');
  assert.match((await check({ code: 'NOEXISTE', phone: '2299990201', items })).body.message, /no existe/);
  assert.match((await check({ code: 'BIENVENIDA10', phone: '2299990201', items: [{ product_id: Q, qty: 1 }] })).body.message, /al menos \$100\.00/);
  assert.equal((await check({ code: 'BIENVENIDA10', phone: '12', items })).status, 400);

  const a = await shopOrder(items, { coupon_code: 'bienvenida10' });
  assert.equal(a.status, 201); assert.equal(a.body.total, 108);
  const oa = (await t.db.query('SELECT id, discount::float8 d, customer_id FROM orders WHERE code=$1', [a.body.code]))[0];
  assert.equal(oa.d, 12);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM coupon_redemptions WHERE order_id=$1 AND reverted_at IS NULL', [oa.id]))[0].n, 1, 'el cupón queda apartado');
  assert.match((await shopOrder(items, { coupon_code: 'BIENVENIDA10' })).body.message, /Ya usaste/);
  assert.equal((await st(oa.id, 'cancelled')).status, 200);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM coupon_redemptions WHERE order_id=$1 AND reverted_at IS NOT NULL', [oa.id]))[0].n, 1);
  assert.equal((await check({ code: 'BIENVENIDA10', phone: '2299990201', items })).status, 200, 'cancelar libera el cupón');

  const b = await shopOrder(items, { coupon_code: 'BIENVENIDA10' }), ob = (await t.db.query('SELECT id FROM orders WHERE code=$1', [b.body.code]))[0];
  const pts0 = await balanceOf(oa.customer_id);
  for (const s of ['confirmed', 'ready', 'delivered']) assert.equal((await st(ob.id, s)).status, 200);
  const [v] = await t.db.query('SELECT id, total::float8 total, discount::float8 discount, customer_id, coupon_id FROM sales WHERE order_id=$1', [ob.id]);
  assert.deepEqual([v.total, v.discount, v.customer_id], [108, 12, oa.customer_id]); assert.ok(v.coupon_id);
  assert.equal((await t.db.query('SELECT sum(discount)::float8 d FROM sale_items WHERE sale_id=$1', [v.id]))[0].d, 12);
  assert.equal((await t.db.query('SELECT sale_id FROM coupon_redemptions WHERE order_id=$1 AND reverted_at IS NULL', [ob.id]))[0].sale_id, v.id);
  assert.equal(await balanceOf(oa.customer_id) - pts0, 10, 'ganó puntos sobre los $108 cobrados');
  const perfil = (await t.call(owner, 'GET', '/crm/customers/' + oa.customer_id)).body;
  assert.equal(perfil.purchases, 1); assert.equal(perfil.spent, 108);

  const w = await t.call(marco, 'POST', '/orders', { customer_name: 'Doña Lupe', customer_phone: '2299990202', items: [{ product_id: Q, qty: 8 }], coupon_code: 'VERANO50', confirm: true });   // $320 ≥ mínimo de $300
  assert.equal(w.status, 201); assert.equal(w.body.total, 270);
  assert.equal((await t.db.query('SELECT discount::float8 d FROM orders WHERE id=$1', [w.body.id]))[0].d, 50);
});

test('tienda: el límite de intentos con cupones frena la fuerza bruta', async () => {
  process.env.COUPON_IP_MAX = '3'; await t.db.query('DELETE FROM auth_throttle');
  try {
    for (let i = 0; i < 3; i++) assert.equal((await t.call(null, 'POST', '/public/esperanza/coupon', { code: 'ADIVINO' + i, phone: '2299990299', items: [{ product_id: Q, qty: 1 }] })).status, 400);
    const bloq = await t.call(null, 'POST', '/public/esperanza/coupon', { code: 'ADIVINO9', phone: '2299990299', items: [{ product_id: Q, qty: 1 }] });
    assert.equal(bloq.status, 429); assert.match(bloq.body.message, /Demasiados intentos con cupones/);
  } finally { process.env.COUPON_IP_MAX = '1000'; await t.db.query('DELETE FROM auth_throttle'); }
});

test('consentimientos: cada cambio deja evidencia; aceptar por el cliente exige dejar constancia', async () => {
  const phone = '2299990301';
  await shopOrder([{ product_id: Q, qty: 1 }], { phone, consent_orders: true, consent_marketing: true });
  const c = await custByPhone(phone);
  assert.deepEqual((await t.db.query("SELECT kind, value, source FROM consent_log WHERE customer_id=$1 ORDER BY kind", [c.id])).map((x) => [x.kind, x.value, x.source]), [['marketing', true, 'web'], ['orders', true, 'web']]);
  await shopOrder([{ product_id: Q, qty: 1 }], { phone, consent_orders: true, consent_marketing: false });
  assert.deepEqual((await t.db.query("SELECT kind, value FROM consent_log WHERE customer_id=$1 AND kind='marketing' ORDER BY id", [c.id])).map((x) => x.value), [true, false], 'quitar el permiso también queda registrado');
  const url = `/crm/customers/${c.id}/consent`;
  assert.equal((await t.call(owner, 'POST', url, { kind: 'marketing', value: true })).status, 400, 'aceptar sin constancia no se permite');
  assert.equal((await t.call(owner, 'POST', url, { kind: 'marketing', value: true, note: 'Lo aceptó en mostrador' })).status, 200);
  assert.equal((await t.call(owner, 'POST', url, { kind: 'marketing', value: true, note: 'Lo aceptó en mostrador' })).status, 409, 'ya estaba así');
  assert.equal((await t.call(owner, 'POST', url, { kind: 'marketing', value: false })).status, 200, 'revocar no pide constancia');
  assert.equal((await t.call(owner, 'POST', url, { kind: 'otro', value: true, note: 'xxxxxx' })).status, 400);
  assert.equal((await t.call(marco, 'POST', url, { kind: 'marketing', value: false })).status, 403);
  const staff = await t.db.query("SELECT user_id, note FROM consent_log WHERE customer_id=$1 AND source='staff' ORDER BY id", [c.id]);
  assert.equal(staff.length, 2); assert.equal(staff[0].user_id, ids.users.owner); assert.equal(staff[0].note, 'Lo aceptó en mostrador');
  assert.equal((await t.db.query('SELECT consent_marketing m FROM customers WHERE id=$1', [c.id]))[0].m, false);
  const venta = await pos(phone, 1);
  assert.equal(venta.status, 201);
  assert.equal((await t.db.query('SELECT consent_orders o FROM customers WHERE id=$1', [c.id]))[0].o, true, 'vender en mostrador no toca los permisos');
});

test('derecho de acceso: el dueño descarga todo lo que hay de una persona', async () => {
  const r = await t.call(owner, 'GET', `/crm/customers/${ids.crm['Carla Mendoza']}/export`);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /attachment/);
  const n = async (tb) => (await t.db.query(`SELECT count(*)::int n FROM ${tb} WHERE customer_id=$1`, [ids.crm['Carla Mendoza']]))[0].n;
  assert.equal(r.body.customer.name, 'Carla Mendoza'); assert.equal(r.body.purchases.length, await n('sales')); assert.equal(r.body.loyalty.length, await n('loyalty_ledger')); assert.equal(r.body.consents.length, 2);
  assert.ok(r.body.purchases.length >= 6, 'trae todo su historial');
  for (const k of ['orders', 'coupons', 'receivable', 'exported_at']) assert.ok(k in r.body, k);
  assert.equal((await t.call(marco, 'GET', `/crm/customers/${ids.crm['Carla Mendoza']}/export`)).status, 403);
});

test('derecho de cancelación: se borran los datos personales, se conservan las ventas y no hay saldo pendiente', async () => {
  assert.equal((await t.call(owner, 'POST', `/crm/customers/${ids.customers['Doña Chela']}/forget`, { confirm: true })).status, 409, 'con saldo de fiado no se elimina');
  const phone = '2299990401', web = await shopOrder([{ product_id: Q, qty: 1 }], { phone, name: 'Persona Borrable', note: 'Dejar en la puerta', consent_marketing: true });
  const c = await custByPhone(phone); await mkCoupon({ code: 'PERSONAL9', kind: 'amount', value: 5, customer_id: c.id });
  const ventas0 = (await t.db.query('SELECT count(*)::int n FROM sales WHERE customer_id=$1', [c.id]))[0].n;
  await pos(phone, 1);
  const url = `/crm/customers/${c.id}/forget`;
  assert.equal((await t.call(owner, 'POST', url, {})).status, 400, 'pide confirmar');
  assert.equal((await t.call(marco, 'POST', url, { confirm: true })).status, 403);
  const antes = (await t.call(owner, 'GET', '/crm/summary')).body.customers;
  assert.equal((await t.call(owner, 'POST', url, { confirm: true })).status, 200);
  const [x] = await t.db.query('SELECT name, phone, email, consent_orders, consent_marketing, erased_at FROM customers WHERE id=$1', [c.id]);
  assert.deepEqual([x.name, x.phone, x.email, x.consent_orders, x.consent_marketing], ['Cliente eliminado', null, null, false, false]); assert.ok(x.erased_at);
  const [o] = await t.db.query('SELECT customer_name, customer_phone, note FROM orders WHERE code=$1', [web.body.code]);
  assert.deepEqual([o.customer_name, o.customer_phone, o.note], ['Cliente eliminado', '0000000000', null]);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM sales WHERE customer_id=$1', [c.id]))[0].n, ventas0 + 1, 'las ventas se conservan');
  assert.equal((await t.db.query("SELECT active FROM coupons WHERE code='PERSONAL9'"))[0].active, false);
  assert.ok((await t.db.query("SELECT count(*)::int n FROM consent_log WHERE customer_id=$1 AND value=false AND note LIKE '%ARCO%'", [c.id]))[0].n >= 2);
  assert.equal((await t.call(owner, 'GET', '/crm/summary')).body.customers, antes - 1);
  assert.equal((await t.call(owner, 'GET', '/crm/customers/' + c.id)).status, 404); assert.equal((await t.call(owner, 'GET', `/crm/customers/${c.id}/export`)).status, 404);
  assert.deepEqual((await t.call(marco, 'GET', '/crm/lookup?phone=' + phone)).body, { found: false });
  assert.equal((await t.call(owner, 'POST', '/loyalty/redeem', { customer_id: c.id })).status, 404);
  assert.equal((await t.call(owner, 'POST', url, { confirm: true })).status, 404, 'no se borra dos veces');
  await shopOrder([{ product_id: Q, qty: 1 }], { phone, name: 'Persona Nueva' });
  const nuevo = await custByPhone(phone);
  assert.notEqual(nuevo.id, c.id, 'el mismo teléfono empieza como cliente nuevo, sin historial'); assert.equal(nuevo.name, 'Persona Nueva');
});

test('permisos: el cajero cobra y canjea, pero no administra; el almacén no toca clientes', async () => {
  const carla = ids.crm['Carla Mendoza'];
  for (const [m, p, b] of [['GET', '/coupons'], ['POST', '/coupons', { kind: 'amount', value: 5 }], ['PUT', '/loyalty/settings', {}], ['POST', '/loyalty/adjust', { customer_id: carla, points: 1, note: 'abc' }],
    ['GET', '/crm/customers'], ['POST', `/crm/customers/${carla}/forget`, { confirm: true }]]) assert.equal((await t.call(marco, m, p, b)).status, 403, m + ' ' + p);
  for (const [m, p, b] of [['GET', '/crm/lookup?phone=2291250001'], ['POST', '/loyalty/redeem', { customer_id: carla }], ['GET', '/loyalty/settings'], ['POST', '/sales', { customer_phone: '2299990501', items: [{ product_id: P, qty: 1 }] }]])
    assert.equal((await t.call(rosa, m, p, b)).status, 403, 'almacén ' + p);
  assert.equal((await t.call(null, 'GET', '/crm/summary')).status, 401);
});

test('módulos: lealtad depende de clientes; apagar uno bloquea sus rutas sin borrar nada', async () => {
  const carla = ids.crm['Carla Mendoza'], pts = await balanceOf(carla);
  const dep = await t.call(owner, 'PUT', '/modules/crm', { enabled: false });
  assert.equal(dep.status, 409); assert.equal(dep.body.error, 'dependency');
  assert.equal((await t.call(owner, 'PUT', '/modules/loyalty', { enabled: false })).status, 200);
  assert.equal((await t.call(owner, 'PUT', '/modules/campaigns', { enabled: false })).status, 200);   // también depende de Clientes
  try {
    assert.equal((await t.call(owner, 'GET', '/coupons')).body.error, 'module_disabled');
    assert.equal((await pos('2291250001', 1, { coupon_code: 'PRUEBA20' })).body.error, 'module_disabled');
    const sinPuntos = await pos('2291250001', 2);
    assert.equal(sinPuntos.status, 201); assert.equal(sinPuntos.body.points_earned, 0); assert.equal(await balanceOf(carla), pts, 'sin el módulo no se acumulan puntos');
    assert.equal((await t.call(null, 'GET', '/public/esperanza/catalog')).body.business.coupons, false);
    assert.equal((await shopOrder([{ product_id: Q, qty: 1 }], { coupon_code: 'PRUEBA20' })).status, 400);
    assert.equal((await t.call(owner, 'PUT', '/modules/crm', { enabled: false })).status, 200);
    assert.equal((await t.call(owner, 'GET', '/crm/summary')).body.error, 'module_disabled');
    assert.equal((await t.call(marco, 'GET', '/crm/lookup?phone=2291250001')).body.error, 'module_disabled');
    assert.equal((await pos('2291250001', 1)).body.error, 'module_disabled');
    assert.equal((await t.call(marco, 'POST', '/sales', { items: [{ product_id: P, qty: 1 }] })).status, 201, 'vender sin cliente sigue igual');
  } finally { await t.call(owner, 'PUT', '/modules/crm', { enabled: true }); await t.call(owner, 'PUT', '/modules/loyalty', { enabled: true }); await t.call(owner, 'PUT', '/modules/campaigns', { enabled: true }); }
  assert.equal((await t.call(owner, 'GET', '/crm/customers/' + carla)).body.points, pts, 'los datos siguen ahí');
});

test('aislamiento: otro negocio no ve ni usa clientes, puntos ni cupones de éste', async () => {
  const sign = await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoe Luna', phone: '2298887722', pin: '913572' });
  const B = sign.body.token, carla = ids.crm['Carla Mendoza'], bal0 = await balanceOf(carla), ventas0 = (await t.db.query('SELECT count(*)::int n FROM sales WHERE customer_id=$1', [carla]))[0].n;
  for (const m of ['crm', 'loyalty']) assert.equal((await t.call(B, 'PUT', `/modules/${m}`, { enabled: true })).status, 200);
  assert.equal((await t.call(B, 'GET', '/crm/summary')).body.customers, 0);
  for (const [m, p, b] of [['GET', `/crm/customers/${carla}`], ['GET', `/crm/customers/${carla}/export`], ['POST', `/crm/customers/${carla}/forget`, { confirm: true }],
    ['POST', `/crm/customers/${carla}/consent`, { kind: 'marketing', value: false }], ['POST', '/loyalty/redeem', { customer_id: carla }], ['POST', '/loyalty/adjust', { customer_id: carla, points: 5, note: 'robo' }], ['PATCH', `/crm/customers/${carla}`, { name: 'Hackeada' }]])
    assert.equal((await t.call(B, m, p, b)).status, 404, m + ' ' + p);
  assert.deepEqual((await t.call(B, 'GET', '/coupons')).body, []);
  assert.equal((await t.call(B, 'GET', '/crm/lookup?phone=2291250001')).body.found, false);
  assert.equal((await t.call(B, 'POST', '/coupons', { code: 'PRUEBA20', kind: 'percent', value: 5 })).status, 201, 'el mismo código existe de forma independiente en cada negocio');
  const prodB = (await t.call(B, 'POST', '/products', { name: 'Lápiz', price: 10, cost: 4, stock: 10 })).body.id;
  const uso = await t.call(B, 'POST', '/sales', { customer_phone: '2291250001', coupon_code: 'VERANO50', items: [{ product_id: prodB, qty: 1 }] });
  assert.match(uso.body.message, /no existe/, 'no puede usar un cupón de otro negocio');
  assert.equal((await t.call(B, 'POST', '/sales', { customer_phone: '2291250001', items: [{ product_id: prodB, qty: 1 }] })).body.points_earned, 1, 'es otra persona en este negocio');
  assert.equal(await balanceOf(carla), bal0, 'los puntos de Carla no cambiaron');
  assert.equal((await t.db.query('SELECT count(*)::int n FROM sales WHERE customer_id=$1', [carla]))[0].n, ventas0, 'ni su historial');
  assert.equal((await t.db.query('SELECT count(*)::int n FROM customers WHERE phone=$1', ['2291250001']))[0].n, 2, 'el mismo teléfono es un cliente distinto en cada negocio');
});

test('invariantes: ventas, descuentos, puntos y cupones siempre cuadran', async () => {
  assert.deepEqual(await t.db.query(`SELECT s.id FROM sales s JOIN (SELECT sale_id, sum(qty*price) g, sum(discount) d FROM sale_items GROUP BY sale_id) i ON i.sale_id=s.id
    WHERE abs(s.total - (i.g - i.d)) > 0.01 OR abs(s.discount - i.d) > 0.01`), [], 'total = renglones − descuento, y el descuento se reparte completo');
  assert.deepEqual(await t.db.query(`SELECT s.id FROM sales s JOIN receivable_entries r ON r.sale_id=s.id WHERE r.kind='charge' AND abs(r.amount - s.total) > 0.01`), [], 'lo fiado es lo cobrado');
  assert.deepEqual(await t.db.query(`SELECT customer_id FROM loyalty_ledger GROUP BY customer_id HAVING sum(points) < 0`), [], 'nadie tiene saldo negativo');
  assert.deepEqual(await t.db.query(`SELECT c.code FROM coupons c WHERE c.max_uses IS NOT NULL AND (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id=c.id AND r.reverted_at IS NULL) > c.max_uses`), [], 'ningún cupón pasa de su límite');
  assert.deepEqual(await t.db.query(`SELECT coupon_id FROM coupon_redemptions WHERE reverted_at IS NULL AND customer_id IS NOT NULL GROUP BY coupon_id, customer_id HAVING count(*) > (SELECT per_customer FROM coupons WHERE id=coupon_id)`), [], 'ni por persona');
  assert.equal((await t.db.query('SELECT count(*)::int n FROM coupon_redemptions WHERE sale_id IS NULL AND order_id IS NULL'))[0].n, 0);
  assert.deepEqual(await t.db.query('SELECT p.name FROM products p WHERE p.stock <> COALESCE((SELECT sum(stock) FROM branch_inventory WHERE product_id=p.id),0)'), [], 'el inventario sigue cuadrando');
});
