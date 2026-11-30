import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { runDaily, dailyMessages } from '../src/jobs.js';

let t, owner, cashier;
before(async () => { t = await boot(); owner = await t.login('owner'); cashier = await t.login('cashier'); });
after(() => t.close());

test('fiado: el abono actualiza el saldo al instante y no se puede abonar de más', async () => {
  const c = (await t.call(owner, 'POST', '/customers', { name: 'Cliente de prueba' })).body;
  const pid = t.ids.products['Coca-Cola 600 ml'];
  const sale = await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 5 }], payment: 'credit', customer_id: c.id });   // 5 × $18 = $90
  assert.equal(sale.status, 201);
  const get = async () => (await t.call(owner, 'GET', '/customers')).body.find((x) => x.id === c.id).balance;
  assert.equal(await get(), 90);
  const pay = await t.call(owner, 'POST', `/customers/${c.id}/payments`, { amount: 40 });
  assert.equal(pay.body.balance, 50);            // el saldo nuevo viene en la MISMA respuesta
  assert.equal(await get(), 50);                 // y la consulta siguiente coincide
  const over = await t.call(owner, 'POST', `/customers/${c.id}/payments`, { amount: 80 });
  assert.equal(over.status, 409); assert.equal(await get(), 50);
  assert.equal((await t.call(owner, 'POST', `/customers/${c.id}/payments`, { amount: 50 })).body.balance, 0);
});

test('fiado: exige cliente y respeta el módulo', async () => {
  const pid = t.ids.products['Agua 1 L'];
  assert.equal((await t.call(cashier, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }], payment: 'credit' })).status, 400);
});

test('módulos: apagar bloquea las rutas pero NO borra datos; encender los recupera', async () => {
  const count = async (tb) => (await t.db.query(`SELECT count(*)::int n FROM ${tb}`))[0].n;
  const before = { entries: await count('receivable_entries'), customers: await count('customers') };
  assert.equal((await t.call(owner, 'PUT', '/modules/credit', { enabled: false })).status, 200);
  const blocked = await t.call(owner, 'GET', '/customers');
  assert.equal(blocked.status, 403); assert.equal(blocked.body.error, 'module_disabled');
  const credit = await t.call(cashier, 'POST', '/sales', { items: [{ product_id: t.ids.products['Agua 1 L'], qty: 1 }], payment: 'credit', customer_id: t.ids.customers['Doña Chela'] });
  assert.equal(credit.body.error, 'module_disabled');
  assert.equal((await t.call(cashier, 'POST', '/sales', { items: [{ product_id: t.ids.products['Agua 1 L'], qty: 1 }] })).status, 201);   // vender de contado sigue igual
  assert.deepEqual({ entries: await count('receivable_entries'), customers: await count('customers') }, before);
  assert.equal((await t.call(owner, 'PUT', '/modules/credit', { enabled: true })).status, 200);
  const chela = (await t.call(owner, 'GET', '/customers')).body.find((x) => x.name === 'Doña Chela');
  assert.equal(chela.balance, 240);              // 340 - 100 de abono, intacto
});

test('módulos: respeta dependencias y solo el dueño los cambia', async () => {
  const r = await t.call(owner, 'PUT', '/modules/suppliers', { enabled: false });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'dependency');
  assert.equal((await t.call(cashier, 'PUT', '/modules/credit', { enabled: false })).status, 403);
});

test('equipo: el dueño da de alta y baja a empleados; el empleado desactivado ya no entra', async () => {
  const u = (await t.call(owner, 'POST', '/users', { name: 'Luis Nuevo', role: 'cashier', pin: '5555', phone: '2291119999' })).body;
  const tok = (await t.call(null, 'POST', '/auth/login', { login: '2291119999', pin: '5555' })).body.token;
  assert.equal((await t.call(tok, 'GET', '/products')).status, 200);
  await t.call(owner, 'PATCH', `/users/${u.id}`, { active: false });
  assert.equal((await t.call(tok, 'GET', '/products')).status, 401);
  assert.equal((await t.call(null, 'POST', '/auth/login', { login: '2291119999', pin: '5555' })).status, 401);
});

test('reportes: utilidad, ventas por empleado, baja rotación y tendencias; exporta a Excel y PDF', async () => {
  const profit = (await t.call(owner, 'GET', '/reports/profit')).body;
  assert.ok(profit.length > 5 && profit.every((r) => Math.abs(r.profit - (r.revenue - r.cost)) < 0.01));
  const emp = (await t.call(owner, 'GET', '/reports/by-employee')).body.map((e) => e.employee);
  assert.ok(emp.includes('Marco Díaz') && emp.includes('Ana Torres'));
  assert.ok((await t.call(owner, 'GET', '/reports/slow')).body.some((p) => p.name === 'Cloro 1 L'));
  assert.ok((await t.call(owner, 'GET', '/reports/trends?period=week')).body.length >= 7);
  assert.ok((await t.call(owner, 'GET', '/reports/trends?period=month')).body.length >= 4);
  const xlsx = await t.call(owner, 'GET', '/export/profit');
  assert.equal(xlsx.body.subarray(0, 2).toString(), 'PK');                       // un .xlsx es un zip
  assert.equal((await t.call(owner, 'GET', '/export/profit?format=pdf')).body.subarray(0, 4).toString(), '%PDF');
});

test('avisos: productos por agotarse, cuentas por vencer y corte diario por WhatsApp', async () => {
  const msgs = await dailyMessages(t.db, t.ids.business);
  assert.deepEqual(msgs.map((m) => m.kind), ['low_stock', 'bills_due', 'daily_cut']);
  assert.match(msgs[0].body, /Azúcar 1 kg/);
  assert.match(msgs[1].body, /Lácteos y Pan del Puerto.*venció/);
  const sent = []; const n = await runDaily(t.db, async (m) => { sent.push(m); return { status: 'sent', providerId: 'wamid.' + sent.length }; });
  assert.equal(n, 3); assert.equal(sent[0].to, '2291110001');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM notification_log WHERE status='sent'"))[0].n, 3);
  // el webhook actualiza el estado del mensaje
  await t.call(null, 'POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.1', status: 'delivered' }] } }] }] });
  assert.equal((await t.db.query("SELECT status FROM notification_log WHERE provider_id='wamid.1'"))[0].status, 'delivered');
});
