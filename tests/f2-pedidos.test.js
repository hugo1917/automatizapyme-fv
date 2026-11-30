process.env.ORDER_IP_MAX = '1000'; process.env.ORDER_PHONE_MAX = '1000';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { runOnce } from '../src/outbox.js';
import { makeHandlers } from '../src/worker.js';

let t, ids, owner, marco, ana, rosa, norte, centro, boca, agua, atun, cloro;
const shop = (path = '', method = 'GET', body) => t.call(null, method, '/public/esperanza' + path, body);
const stockOf = async (br, pid) => (await t.db.query('SELECT COALESCE((SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2),0)::int s', [br, pid]))[0].s;
const totalOf = async (pid) => (await t.db.query('SELECT stock FROM products WHERE id=$1', [pid]))[0].stock;
const st = (tok, oid, status, note) => t.call(tok, 'POST', `/orders/${oid}/status`, { status, note });
const orderRow = async (code) => (await t.db.query('SELECT * FROM orders WHERE code=$1', [code]))[0];
const setShop = (over = {}) => t.call(owner, 'PUT', '/online/settings', { slug: 'esperanza', public_name: 'Minisúper La Esperanza', pickup_note: 'Presenta tu código.', phone: '2291110001', ...over });
let n = 0;
const web = (items, extra = {}) => shop('/orders', 'POST', { name: 'Carla Pérez', phone: '2291234500', branch_id: norte, items, consent_orders: true, client_key: 'key-test-' + (++n) + '-' + Date.now(), ...extra });

before(async () => {
  t = await boot(); ids = t.ids;
  ({ main: centro, norte, boca } = ids.branches); agua = ids.products['Agua 1 L']; atun = ids.products['Atún en lata']; cloro = ids.products['Cloro 1 L'];
  [owner, marco, ana, rosa] = await Promise.all(['owner', 'cashier', 'cashier2', 'warehouse'].map((w) => t.login(w)));
});
after(() => t.close());

test('catálogo público: precios y disponibilidad por sucursal, sin costos ni existencias exactas', async () => {
  const r = await shop('/catalog');
  assert.equal(r.status, 200);
  assert.equal(r.body.business.name, 'Minisúper La Esperanza'); assert.equal(r.body.branches.length, 3); assert.equal(r.body.products.length, 16);
  assert.ok(r.body.products.every((p) => !('cost' in p) && !('stock' in p) && p.max_qty <= 20));
  assert.equal(r.body.products.find((p) => p.id === agua).max_qty, 20, 'Centro tiene 24: se muestra tope de 20');
  assert.equal((await shop('/catalog?branch_id=' + norte)).body.products.find((p) => p.id === agua).max_qty, await stockOf(norte, agua));
  assert.equal((await t.call(null, 'GET', '/public/no-existe/catalog')).status, 404);
  await t.call(owner, 'PATCH', `/products/${cloro}`, { online: false });
  assert.ok(!(await shop('/catalog')).body.products.some((p) => p.id === cloro), 'un producto oculto no sale');
  await t.call(owner, 'PATCH', `/products/${cloro}`, { online: true });
  assert.equal((await t.call(owner, 'PATCH', `/products/${cloro}`, { image_url: 'http://malo' })).status, 400, 'la foto debe ser https');
  assert.equal((await t.call(owner, 'PATCH', `/products/${cloro}`, { image_url: 'https://ejemplo.com/cloro.jpg' })).status, 200);
});

test('páginas públicas: CSP, texto escapado (sin XSS) y tienda inexistente', async () => {
  const p = await t.call(null, 'GET', '/t/esperanza');
  assert.equal(p.status, 200); assert.match(p.headers.get('content-type'), /html/);
  assert.match(p.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(p.body, /<title>Minisúper La Esperanza<\/title>/);
  assert.equal((await setShop({ public_name: '<img src=x onerror=alert(1)>' })).status, 200);
  const x = await t.call(null, 'GET', '/t/esperanza');
  assert.ok(!x.body.includes('<img src=x') && x.body.includes('&lt;img src=x'), 'el nombre se escapa');
  assert.ok((await t.call(null, 'GET', '/privacidad/esperanza')).body.includes('&lt;img'));
  await setShop();
  const nf = await t.call(null, 'GET', '/t/no-existe');
  assert.equal(nf.status, 404); assert.match(nf.body, /no existe/);
  assert.match((await t.call(null, 'GET', '/privacidad/esperanza')).body, /Aviso de privacidad[\s\S]*ARCO/);
});

test('pedido web: precio del servidor, sin descontar aún, cliente enlazado y evento emitido', async () => {
  const antes = await stockOf(norte, agua);
  const r = await web([{ product_id: agua, qty: 2, price: 0.01 }]);
  assert.equal(r.status, 201); assert.match(r.body.code, /^[A-Z2-9]{5}$/); assert.equal(r.body.status, 'new'); assert.equal(r.body.total, 24, 'ignora el precio que manda el cliente');
  assert.equal(await stockOf(norte, agua), antes, 'un pedido nuevo todavía no descuenta');
  const o = await orderRow(r.body.code);
  assert.equal(o.stock_discounted, false); assert.equal(o.branch_id, norte);
  assert.equal((await t.db.query('SELECT cost::float8 c FROM order_items WHERE order_id=$1', [o.id]))[0].c, 8, 'guarda el costo para la utilidad');
  const [c] = await t.db.query('SELECT * FROM customers WHERE id=$1', [o.customer_id]);
  assert.equal(c.phone, '2291234500'); assert.equal(c.source, 'online'); assert.equal(c.consent_orders, true); assert.equal(c.consent_marketing, false);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM outbox_events WHERE type='order.created' AND payload->>'order_id'=$1", [o.id]))[0].n, 1);
  const track = (await shop('/orders/' + r.body.token)).body;
  assert.equal(track.status, 'new'); assert.equal(track.branch, 'Norte'); assert.ok(!JSON.stringify(track).includes('2291234500'), 'el seguimiento no muestra datos personales');
  assert.equal((await shop('/orders/token-que-no-existe')).status, 404);
});

test('pedido completo: confirmar descuenta, entregar crea UNA venta, y no se descuenta dos veces', async () => {
  const r = await web([{ product_id: agua, qty: 2 }, { product_id: atun, qty: 1 }]);
  const o = await orderRow(r.body.code);
  const [a0, u0, tot0] = [await stockOf(norte, agua), await stockOf(norte, atun), await totalOf(agua)];
  const cmp0 = (await t.call(owner, 'GET', '/branches/compare?period=day')).body.find((x) => x.branch === 'Norte');
  assert.equal((await st(ana, o.id, 'confirmed')).status, 200);
  assert.equal(await stockOf(norte, agua), a0 - 2); assert.equal(await stockOf(norte, atun), u0 - 1); assert.equal(await totalOf(agua), tot0 - 2);
  assert.deepEqual((await t.db.query("SELECT kind, qty_delta FROM inventory_movements WHERE ref_id=$1 AND product_id=$2", [o.id, agua])).map((m) => [m.kind, m.qty_delta]), [['online_order', -2]]);
  assert.equal((await st(ana, o.id, 'confirmed')).status, 409, 'no se confirma dos veces');
  assert.equal((await st(ana, o.id, 'delivered')).status, 409, 'no se salta pasos');
  assert.equal((await st(ana, o.id, 'preparing')).status, 200); assert.equal((await st(ana, o.id, 'ready')).status, 200);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM sales WHERE order_id=$1', [o.id]))[0].n, 0, 'aún no es venta');
  assert.equal((await st(ana, o.id, 'delivered')).status, 200);
  const [venta] = await t.db.query('SELECT total::float8 total, branch_id, user_id FROM sales WHERE order_id=$1', [o.id]);
  assert.equal(venta.total, 2 * 12 + 22); assert.equal(venta.branch_id, norte); assert.equal(venta.user_id, ids.users.cashier2);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM sale_items WHERE sale_id=(SELECT id FROM sales WHERE order_id=$1)', [o.id]))[0].n, 2);
  assert.equal(await stockOf(norte, agua), a0 - 2, 'entregar no vuelve a descontar');
  const cmp1 = (await t.call(owner, 'GET', '/branches/compare?period=day')).body.find((x) => x.branch === 'Norte');
  assert.ok(Math.abs(cmp1.total - cmp0.total - 46) < 0.01, 'la venta en línea cuenta en el comparativo');
  assert.equal((await st(ana, o.id, 'delivered')).status, 409);
  const t2 = (await shop('/orders/' + r.body.token)).body;
  assert.deepEqual(t2.timeline.map((x) => x.status), ['new', 'confirmed', 'preparing', 'ready', 'delivered']);
});

test('cancelar: antes de confirmar no toca el stock; después, lo devuelve una sola vez; entregado no se cancela', async () => {
  const [a0, tot0] = [await stockOf(norte, agua), await totalOf(agua)];
  const r1 = await web([{ product_id: agua, qty: 1 }]), o1 = await orderRow(r1.body.code);
  assert.equal((await st(owner, o1.id, 'cancelled', 'Cliente ya no lo quiere')).status, 200);
  assert.equal(await stockOf(norte, agua), a0);
  const r2 = await web([{ product_id: agua, qty: 3 }]), o2 = await orderRow(r2.body.code);
  await st(owner, o2.id, 'confirmed');
  assert.equal(await stockOf(norte, agua), a0 - 3);
  assert.equal((await st(owner, o2.id, 'cancelled', 'Se acabó el producto')).status, 200);
  assert.equal(await stockOf(norte, agua), a0, 'se devolvió'); assert.equal(await totalOf(agua), tot0);
  assert.deepEqual((await t.db.query('SELECT kind, qty_delta FROM inventory_movements WHERE ref_id=$1 ORDER BY id', [o2.id])).map((m) => [m.kind, m.qty_delta]), [['online_order', -3], ['online_order_void', 3]]);
  assert.equal((await st(owner, o2.id, 'cancelled')).status, 409, 'no se devuelve dos veces');
  const tr = (await shop('/orders/' + r2.body.token)).body;
  assert.equal(tr.status, 'cancelled'); assert.equal(tr.cancel_reason, 'Se acabó el producto');
  const r3 = await web([{ product_id: agua, qty: 1 }]), o3 = await orderRow(r3.body.code);
  for (const s of ['confirmed', 'ready', 'delivered']) await st(owner, o3.id, s);
  assert.equal((await st(owner, o3.id, 'cancelled')).status, 409, 'un pedido entregado no se cancela');
});

test('si al confirmar no alcanza, el pedido queda sin cambios y se avisa con claridad', async () => {
  const r = await web([{ product_id: cloro, qty: 1 }], { branch_id: boca }), o = await orderRow(r.body.code);
  await t.db.query('UPDATE branch_inventory SET stock = 0 WHERE branch_id=$1 AND product_id=$2', [boca, cloro]);   // alguien lo vendió mientras tanto
  const c = await st(owner, o.id, 'confirmed');
  assert.equal(c.status, 409); assert.match(c.body.message, /No alcanza Cloro 1 L: hay 0/);
  assert.equal((await orderRow(r.body.code)).status, 'new');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM inventory_movements WHERE ref_id=$1", [o.id]))[0].n, 0);
  await t.db.query('UPDATE branch_inventory SET stock = 1 WHERE branch_id=$1 AND product_id=$2', [boca, cloro]);
  await st(owner, o.id, 'cancelled');
});

test('confirmación automática: descuenta al instante; sin stock se rechaza sin guardar nada', async () => {
  await setShop({ auto_confirm: true });
  try {
    const a0 = await stockOf(norte, agua);
    const r = await web([{ product_id: agua, qty: 2 }]);
    assert.equal(r.status, 201); assert.equal(r.body.status, 'confirmed');
    assert.equal(await stockOf(norte, agua), a0 - 2);
    const [pedidos0, mov0] = [(await t.db.query('SELECT count(*)::int n FROM orders'))[0].n, (await t.db.query('SELECT count(*)::int n FROM inventory_movements'))[0].n];
    const no = await web([{ product_id: agua, qty: 40 }]);
    assert.equal(no.status, 409); assert.match(no.body.message, /Ya no alcanza Agua 1 L/);
    assert.equal((await t.db.query('SELECT count(*)::int n FROM orders'))[0].n, pedidos0);
    assert.equal((await t.db.query('SELECT count(*)::int n FROM inventory_movements'))[0].n, mov0);
  } finally { await setShop(); }
});

test('dos pedidos simultáneos por las últimas piezas: solo uno se queda y nunca hay stock negativo', async () => {
  await setShop({ auto_confirm: true });
  try {
    const stock = await stockOf(boca, atun);                     // 3
    const pide = Math.floor(stock / 2) + 1;
    const res = await Promise.all([1, 2].map((i) => web([{ product_id: atun, qty: pide }], { branch_id: boca, phone: '229123450' + i })));
    assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await stockOf(boca, atun), stock - pide);
    assert.equal((await t.db.query('SELECT count(*)::int n FROM branch_inventory WHERE stock < 0'))[0].n, 0);
  } finally { await setShop(); }
});

test('reintentos: la misma clave devuelve el mismo pedido (no se duplica ni se descuenta dos veces)', async () => {
  await setShop({ auto_confirm: true });
  try {
    const a0 = await stockOf(norte, agua), body = { name: 'Beto Ruiz', phone: '2291234501', branch_id: norte, items: [{ product_id: agua, qty: 1 }], client_key: 'clave-unica-123456' };
    const [r1, r2] = await Promise.all([shop('/orders', 'POST', body), shop('/orders', 'POST', body)]);
    assert.equal(r1.body.code, r2.body.code); assert.ok([r1.status, r2.status].includes(201));
    const r3 = await shop('/orders', 'POST', body);
    assert.equal(r3.status, 200); assert.equal(r3.body.code, r1.body.code);
    assert.equal((await t.db.query("SELECT count(*)::int n FROM orders WHERE client_key='clave-unica-123456'"))[0].n, 1);
    assert.equal(await stockOf(norte, agua), a0 - 1, 'descontó una sola vez');
  } finally { await setShop(); }
});

test('anti-abuso: trampa para bots, datos inválidos, tienda cerrada, límites y cuerpo enorme', async () => {
  const pedidos = async () => (await t.db.query('SELECT count(*)::int n FROM orders'))[0].n, clientes = async () => (await t.db.query('SELECT count(*)::int n FROM customers'))[0].n;
  const [p0, c0] = [await pedidos(), await clientes()];
  const bot = await web([{ product_id: agua, qty: 1 }], { website: 'http://spam.example', name: 'Bot Spam', phone: '2299999999' });
  assert.equal(bot.status, 201); assert.equal(await pedidos(), p0); assert.equal(await clientes(), c0, 'el bot no deja pedido ni cliente');
  const item = [{ product_id: agua, qty: 1 }];
  for (const [extra, re] of [[{ phone: '123' }, /10 dígitos/], [{ name: 'A' }, /nombre/], [{ items: [] }, /1 y 30|entre/], [{ branch_id: null }, /sucursal/], [{ client_key: 'x' }, /Recarga/]]) {
    const r = await web(extra.items ? extra.items : item, extra.items ? {} : extra);
    assert.equal(r.status, 400, JSON.stringify(extra)); assert.match(r.body.message, re);
  }
  assert.equal((await web([{ product_id: agua, qty: 0 }])).status, 400);
  assert.equal((await web([{ product_id: agua, qty: 51 }])).status, 400);
  assert.equal((await web([{ product_id: 'no-es-uuid', qty: 1 }])).status, 400);
  assert.equal((await web(item, { branch_id: '00000000-0000-0000-0000-000000000000' })).status, 400);
  assert.equal((await web(item, { note: 'x'.repeat(120000) })).status, 413);
  await setShop({ accepting: false });
  const cerrada = await web(item);
  assert.equal(cerrada.status, 409); assert.equal(cerrada.body.error, 'closed'); assert.equal((await shop('/catalog')).body.business.accepting, false);
  await setShop();
  assert.equal(await pedidos(), p0, 'ninguno de los intentos inválidos guardó algo');

  process.env.ORDER_IP_MAX = '3'; await t.db.query('DELETE FROM auth_throttle');
  try {
    for (let i = 0; i < 3; i++) assert.notEqual((await web(item)).status, 429);
    const bloq = await web(item);
    assert.equal(bloq.status, 429); assert.match(bloq.body.message, /varios pedidos/);
  } finally { process.env.ORDER_IP_MAX = '1000'; await t.db.query('DELETE FROM auth_throttle'); }
  process.env.ORDER_PHONE_MAX = '2';
  try {
    for (let i = 0; i < 2; i++) assert.notEqual((await web(item, { phone: '2297770001' })).status, 429);
    assert.equal((await web(item, { phone: '2297770001' })).status, 429);
    assert.notEqual((await web(item, { phone: '2297770002' })).status, 429, 'otro teléfono no se bloquea');
  } finally { process.env.ORDER_PHONE_MAX = '1000'; await t.db.query('DELETE FROM auth_throttle'); }
});

test('sin el módulo de sucursales, la tienda solo ofrece la principal', async () => {
  await t.call(owner, 'PUT', '/modules/branches', { enabled: false });
  try {
    const c = await shop('/catalog');
    assert.deepEqual(c.body.branches.map((b) => b.name), ['Centro']);
    assert.equal((await web([{ product_id: agua, qty: 1 }], { branch_id: norte })).status, 400, 'Norte no se puede elegir');
    const ok = await web([{ product_id: agua, qty: 1 }], { branch_id: centro });
    assert.equal(ok.status, 201); assert.equal((await orderRow(ok.body.code)).branch_id, centro);
  } finally { await t.call(owner, 'PUT', '/modules/branches', { enabled: true }); }
  assert.equal((await shop('/catalog')).body.branches.length, 3);
});

test('permisos: cada sucursal ve y gestiona sus pedidos; solo el dueño configura la tienda', async () => {
  const rC = await web([{ product_id: agua, qty: 1 }], { branch_id: centro, name: 'Cliente Centro', phone: '2291110099' }), oC = await orderRow(rC.body.code);
  const rN = await web([{ product_id: agua, qty: 1 }], { branch_id: norte, name: 'Cliente Norte', phone: '2291110098' }), oN = await orderRow(rN.body.code);
  const ver = async (tok) => (await t.call(tok, 'GET', '/orders?status=new')).body.map((o) => o.code);
  assert.ok((await ver(marco)).includes(rC.body.code) && !(await ver(marco)).includes(rN.body.code), 'Marco solo ve Centro');
  assert.ok((await ver(ana)).includes(rN.body.code) && !(await ver(ana)).includes(rC.body.code), 'Ana solo ve Norte');
  const todo = await ver(owner); assert.ok(todo.includes(rC.body.code) && todo.includes(rN.body.code));
  const rosaVe = await ver(rosa); assert.ok(rosaVe.includes(rC.body.code) && rosaVe.includes(rN.body.code), 'Rosa trabaja en las tres');
  assert.equal((await st(marco, oN.id, 'confirmed')).status, 403, 'Marco no toca pedidos de Norte');
  assert.equal((await t.call(marco, 'GET', '/orders/' + oN.id)).status, 404);
  assert.equal((await st(marco, oC.id, 'confirmed')).status, 200);
  assert.equal((await t.call(marco, 'GET', '/online/settings')).status, 403); assert.equal((await t.call(ana, 'PUT', '/online/settings', { slug: 'otra-cosa' })).status, 403);
  assert.equal((await t.call(null, 'GET', '/orders')).status, 401);
  const det = (await t.call(owner, 'GET', '/orders/' + oC.id)).body;
  assert.deepEqual(det.events.map((e) => e.status), ['new', 'confirmed']); assert.equal(det.events[1].by_name, 'Marco Díaz');
  await st(owner, oC.id, 'cancelled'); await st(owner, oN.id, 'cancelled');
});

test('pedidos por WhatsApp o mostrador: los captura el personal, en su sucursal, aun con productos ocultos', async () => {
  await t.call(owner, 'PATCH', `/products/${cloro}`, { online: false });
  try {
    assert.equal((await web([{ product_id: cloro, qty: 1 }], { branch_id: centro })).status, 404, 'el público no puede pedir un oculto');
    const c0 = await stockOf(centro, cloro);
    const r = await t.call(marco, 'POST', '/orders', { customer_name: 'Doña Rosa', customer_phone: '+52 229 555 0101', items: [{ product_id: cloro, qty: 2 }], source: 'whatsapp', confirm: true });
    assert.equal(r.status, 201); assert.equal(r.body.status, 'confirmed');
    const o = (await t.db.query('SELECT branch_id, source, stock_discounted, customer_phone FROM orders WHERE id=$1', [r.body.id]))[0];
    assert.equal(o.branch_id, centro); assert.equal(o.source, 'whatsapp'); assert.equal(o.customer_phone, '2295550101');
    assert.equal(await stockOf(centro, cloro), c0 - 2);
    assert.equal((await t.call(marco, 'POST', '/orders', { customer_name: 'X Y', customer_phone: '2295550101', branch_id: norte, items: [{ product_id: cloro, qty: 1 }] })).status, 403);
    assert.equal((await t.call(owner, 'POST', `/orders/${r.body.id}/status`, { status: 'cancelled' })).status, 200);
  } finally { await t.call(owner, 'PATCH', `/products/${cloro}`, { online: true }); }
});

test('base del CRM: un cliente por teléfono, con su historial y su consentimiento al día', async () => {
  const tel = '2291235555';
  const a = await web([{ product_id: agua, qty: 1 }], { phone: '+52 ' + tel.slice(0, 3) + ' ' + tel.slice(3, 6) + ' ' + tel.slice(6), name: 'Ana Gómez', consent_orders: true, consent_marketing: false });
  const b = await web([{ product_id: agua, qty: 2 }], { phone: tel, name: 'Ana G.', consent_orders: true, consent_marketing: true });
  const [oa, ob] = [await orderRow(a.body.code), await orderRow(b.body.code)];
  assert.equal(oa.customer_id, ob.customer_id, 'mismo teléfono = mismo cliente aunque lo escriba distinto');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM customers WHERE phone=$1", [tel]))[0].n, 1);
  const [c] = await t.db.query('SELECT consent_marketing, consent_at FROM customers WHERE id=$1', [oa.customer_id]);
  assert.equal(c.consent_marketing, true, 'quedó el último consentimiento'); assert.ok(c.consent_at);
  await st(owner, oa.id, 'confirmed'); await st(owner, oa.id, 'ready'); await st(owner, oa.id, 'delivered');
  const h = (await t.call(owner, 'GET', `/customers/${oa.customer_id}/orders`)).body;
  assert.equal(h.count, 2); assert.equal(h.spent, 12, 'solo suma lo entregado');
  await t.call(marco, 'POST', '/orders', { customer_name: 'Ana Gómez', customer_phone: tel, items: [{ product_id: agua, qty: 1 }] });
  assert.equal((await t.db.query('SELECT consent_marketing m FROM customers WHERE id=$1', [oa.customer_id]))[0].m, true, 'el personal no cambia el consentimiento');
  await st(owner, ob.id, 'cancelled');
});

test('avisos por WhatsApp: al negocio cuando llega un pedido y al cliente solo si lo aceptó', async () => {
  const enviados = [], handlers = makeHandlers({ send: async (m) => { enviados.push(m); return { status: 'sent', providerId: 'w' + enviados.length }; } });
  await t.db.query('DELETE FROM outbox_events');
  const a = await web([{ product_id: agua, qty: 1 }], { phone: '2291236001', consent_orders: true }), oa = await orderRow(a.body.code);
  await runOnce(t.db, handlers);
  assert.equal(enviados.length, 1); assert.equal(enviados[0].to, '2291110001'); assert.match(enviados[0].body, new RegExp(a.body.code));
  assert.match(enviados[0].body, /1 × Agua 1 L.*Norte|Norte.*1 × Agua 1 L/);
  await st(owner, oa.id, 'confirmed'); await runOnce(t.db, handlers);
  assert.equal(enviados.at(-1).to, '2291236001'); assert.match(enviados.at(-1).body, /confirmado/);
  const n1 = enviados.length;
  await st(owner, oa.id, 'preparing'); await runOnce(t.db, handlers);
  assert.equal(enviados.length, n1, '"preparando" no manda mensaje');
  await st(owner, oa.id, 'ready'); await runOnce(t.db, handlers);
  assert.match(enviados.at(-1).body, /listo para recoger en Norte.*Presenta tu código/);
  const b = await web([{ product_id: agua, qty: 1 }], { phone: '2291236002', consent_orders: false }), ob = await orderRow(b.body.code);
  await runOnce(t.db, handlers);
  const n2 = enviados.length;
  await st(owner, ob.id, 'cancelled', 'Se acabó'); await runOnce(t.db, handlers);
  assert.equal(enviados.length, n2, 'sin consentimiento no se le escribe al cliente');
  await st(owner, oa.id, 'cancelled', 'Cliente no llegó'); await runOnce(t.db, handlers);
  assert.match(enviados.at(-1).body, /cancelado\. Motivo: Cliente no llegó/);
  assert.ok((await t.db.query("SELECT count(*)::int n FROM notification_log WHERE kind IN ('order_new','order_status')"))[0].n >= 5);
  await t.call(owner, 'PUT', '/modules/campaigns', { enabled: false });   // Campañas depende de WhatsApp: se apaga primero
  await t.call(owner, 'PUT', '/modules/whatsapp', { enabled: false });
  try { const n3 = enviados.length; await web([{ product_id: agua, qty: 1 }], { phone: '2291236003' }); await runOnce(t.db, handlers); assert.equal(enviados.length, n3, 'con WhatsApp apagado no se envía nada'); }
  finally { await t.call(owner, 'PUT', '/modules/whatsapp', { enabled: true }); await t.call(owner, 'PUT', '/modules/campaigns', { enabled: true }); }
});

test('configuración de la tienda: enlace válido y único, WhatsApp de 10 dígitos', async () => {
  const s = (await t.call(owner, 'GET', '/online/settings')).body;
  assert.equal(s.configured, true); assert.equal(s.slug, 'esperanza'); assert.equal(s.path, '/t/esperanza');
  for (const slug of ['ab', 'Con Espacios', 'admin', 'x'.repeat(41), '-empieza']) assert.equal((await setShop({ slug })).status, 400, slug);
  assert.equal((await setShop({ phone: '123456789' })).status, 400);
  assert.equal((await setShop({ slug: 'tienda-nueva-9' })).status, 200);
  assert.equal((await t.call(null, 'GET', '/public/esperanza/catalog')).status, 404, 'el enlace anterior ya no existe');
  assert.equal((await t.call(null, 'GET', '/public/tienda-nueva-9/catalog')).status, 200);
  assert.equal((await setShop()).status, 200);
});

test('módulo apagado: la tienda desaparece y los pedidos quedan guardados', async () => {
  const antes = (await t.db.query('SELECT count(*)::int n FROM orders'))[0].n;
  await t.call(owner, 'PUT', '/modules/payments', { enabled: false });   // Cobros depende de Pedidos: se apaga primero
  assert.equal((await t.call(owner, 'PUT', '/modules/online_orders', { enabled: false })).status, 200);
  try {
    assert.equal((await shop('/catalog')).status, 404); assert.equal((await t.call(null, 'GET', '/t/esperanza')).status, 404);
    assert.equal((await t.call(owner, 'GET', '/orders')).body.error, 'module_disabled');
    assert.equal((await web([{ product_id: agua, qty: 1 }])).status, 404);
  } finally { await t.call(owner, 'PUT', '/modules/online_orders', { enabled: true }); await t.call(owner, 'PUT', '/modules/payments', { enabled: true }); }
  assert.equal((await t.db.query('SELECT count(*)::int n FROM orders'))[0].n, antes);
  assert.equal((await shop('/catalog')).status, 200);
});

test('aislamiento: otra tienda no ve ni toca los pedidos, clientes ni productos de ésta', async () => {
  const sign = await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoe Luna', phone: '2298887711', pin: '913572' });
  const B = sign.body.token;
  assert.equal((await t.call(B, 'PUT', '/modules/online_orders', { enabled: true })).status, 200);
  assert.equal((await t.call(B, 'PUT', '/online/settings', { slug: 'esperanza' })).status, 409, 'el enlace ya está tomado');
  assert.equal((await t.call(B, 'PUT', '/online/settings', { slug: 'papeleria-z', phone: '2298887711' })).status, 200);
  const prodB = (await t.call(B, 'POST', '/products', { name: 'Lápiz', price: 5, cost: 2, stock: 20 })).body;
  const cat = (await t.call(null, 'GET', '/public/papeleria-z/catalog')).body;
  assert.deepEqual(cat.products.map((p) => p.name), ['Lápiz'], 'su catálogo solo tiene sus productos');
  const rA = await web([{ product_id: agua, qty: 1 }]), oA = await orderRow(rA.body.code);
  assert.equal((await t.call(null, 'GET', `/public/papeleria-z/orders/${rA.body.token}`)).status, 404, 'el seguimiento de A no se ve desde la tienda de B');
  assert.equal((await t.call(null, 'POST', '/public/papeleria-z/orders', { name: 'Intruso', phone: '2291112233', items: [{ product_id: agua, qty: 1 }], client_key: 'clave-intruso-1' })).status, 404, 'no puede pedir productos de A');
  const ok = await t.call(null, 'POST', '/public/papeleria-z/orders', { name: 'Cliente Z', phone: '2291112244', items: [{ product_id: prodB.id, qty: 2 }], client_key: 'clave-z-0001' });
  assert.equal(ok.status, 201);
  assert.deepEqual((await t.call(B, 'GET', '/orders')).body.map((o) => o.code), [ok.body.code], 'B solo ve su pedido');
  assert.equal((await t.call(B, 'GET', '/orders/' + oA.id)).status, 404);
  assert.equal((await t.call(B, 'POST', `/orders/${oA.id}/status`, { status: 'confirmed' })).status, 404, 'ni cambiarle el estado');
  assert.equal((await t.call(B, 'GET', `/customers/${oA.customer_id}/orders`)).body.count, 0);
  assert.equal((await orderRow(rA.body.code)).status, 'new');
  const mismo = await t.call(null, 'POST', '/public/papeleria-z/orders', { name: 'Carla Pérez', phone: '2291234500', items: [{ product_id: prodB.id, qty: 1 }], client_key: 'clave-z-0002' });
  assert.equal(mismo.status, 201);
  const cids = await t.db.query("SELECT business_id FROM customers WHERE phone='2291234500'");
  assert.equal(new Set(cids.map((c) => c.business_id)).size, 2, 'el mismo teléfono es un cliente distinto en cada negocio');
});

test('invariantes: el inventario sigue cuadrando después de todos los pedidos', async () => {
  assert.deepEqual(await t.db.query('SELECT p.name FROM products p WHERE p.stock <> COALESCE((SELECT sum(stock) FROM branch_inventory WHERE product_id=p.id),0)'), []);
  assert.deepEqual(await t.db.query(`SELECT bi.branch_id FROM branch_inventory bi LEFT JOIN (SELECT branch_id, product_id, sum(qty_delta) s FROM inventory_movements GROUP BY 1,2) m USING (branch_id, product_id) WHERE bi.stock <> COALESCE(m.s,0)`), []);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM branch_inventory WHERE stock < 0'))[0].n, 0);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM orders WHERE status='delivered' AND NOT EXISTS (SELECT 1 FROM sales WHERE order_id=orders.id)"))[0].n, 0, 'todo entregado tiene su venta');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM orders WHERE status IN ('new','cancelled') AND stock_discounted")) [0].n, 0, 'nuevo o cancelado nunca tienen stock descontado');
});
