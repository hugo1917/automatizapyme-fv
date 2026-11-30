import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { setLogSink } from '../src/obs.js';
import { disableDemo } from '../db/disable-demo.js';
import { DEMO_LOGINS } from '../db/seed.js';

let t;
before(async () => { t = await boot(); });
after(() => t.close());
const reset = () => t.db.query('DELETE FROM auth_throttle');
const login = (login, pin) => t.call(null, 'POST', '/auth/login', { login, pin });

test('login: 5 fallos bloquean 15 minutos, aunque después llegue el PIN correcto', async () => {
  await reset();
  const { login: tel, pin } = DEMO_LOGINS.cashier;
  for (let i = 0; i < 5; i++) assert.equal((await login(tel, '9999')).status, 401);
  const bloqueado = await login(tel, pin);
  assert.equal(bloqueado.status, 429); assert.match(bloqueado.body.message, /Demasiados intentos.*minuto/);
  await t.db.query("UPDATE auth_throttle SET locked_until = now() - interval '1 minute', updated_at = now() - interval '20 minutes'");
  assert.equal((await login(tel, pin)).status, 200, 'pasado el castigo vuelve a entrar');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM auth_throttle WHERE key LIKE 'login:%'"))[0].n, 0, 'el éxito limpia el contador');
});

test('login: un usuario inexistente recibe el mismo mensaje (no revela quién tiene cuenta)', async () => {
  await reset();
  const a = await login('0000000000', '123456'), b = await login(DEMO_LOGINS.owner.login, '000000');
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.equal(a.body.message, b.body.message);
});

test('alta de negocio: valida datos, evita PIN obvios y duplicados', async () => {
  await reset();
  const ok = { business_name: 'Tacos El Güero', owner_name: 'Memo Cruz', phone: '2291234567', pin: '735192' };
  for (const [campo, valor, re] of [['pin', '123456', /PIN/], ['pin', '111111', /PIN/], ['pin', '1234', /PIN/], ['phone', '123', /10 dígitos/], ['business_name', 'A', /negocio/], ['owner_name', '', /nombre/]]) {
    const r = await t.call(null, 'POST', '/signup', { ...ok, [campo]: valor });
    assert.equal(r.status, 400, campo + '=' + valor); assert.match(r.body.message, re);
  }
  const nuevo = await t.call(null, 'POST', '/signup', ok);
  assert.equal(nuevo.status, 201);
  assert.equal((await t.call(null, 'POST', '/signup', ok)).status, 409);
  const me = (await t.call(nuevo.body.token, 'GET', '/me')).body;
  assert.equal(me.user.role, 'owner'); assert.deepEqual(me.modules, [], 'empieza sin módulos extra');
  assert.deepEqual((await t.call(nuevo.body.token, 'GET', '/products')).body, [], 'empieza vacío, sin datos de ejemplo');
  assert.equal((await login('2291234567', '735192')).status, 200);
});

test('alta de negocio: máximo 5 por hora desde la misma conexión', async () => {
  await reset();
  for (let i = 0; i < 5; i++) assert.equal((await t.call(null, 'POST', '/signup', { business_name: 'Negocio ' + i, owner_name: 'Dueño ' + i, phone: '229555000' + i, pin: '73519' + i })).status, 201);
  assert.equal((await t.call(null, 'POST', '/signup', { business_name: 'Otro', owner_name: 'Otro', phone: '2295559999', pin: '735192' })).status, 429);
});

test('cola de eventos: la venta guarda su evento en la misma transacción; si falla, no queda evento', async () => {
  await t.db.query('DELETE FROM outbox_events');
  const tok = await t.login('cashier');
  const pid = t.ids.products['Agua 1 L'];
  assert.equal((await t.call(tok, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] })).status, 201);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM outbox_events'))[0].n, 1);
  assert.equal((await t.call(tok, 'POST', '/sales', { items: [{ product_id: pid, qty: 9999 }] })).status, 409);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM outbox_events'))[0].n, 1, 'la venta rechazada no dejó evento');
});

test('cola de eventos: se procesa una vez, reintenta con espera y termina en dead letter', async () => {
  const { runOnce, claim } = await import('../src/outbox.js');
  await t.db.query('DELETE FROM outbox_events');
  const tok = await t.login('cashier'), pid = t.ids.products['Agua 1 L'];
  await t.call(tok, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] });
  const vistos = [];
  assert.equal(await runOnce(t.db, { 'sale.created': async (e) => { vistos.push(e.payload.total); } }), 1);
  assert.deepEqual(vistos, [12]);
  assert.equal(await runOnce(t.db, { '*': async () => { throw new Error('no debe repetirse'); } }), 0, 'ya procesado');

  await t.call(tok, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] });
  const roto = { 'sale.created': async () => { throw new Error('boom'); } };
  for (let intento = 1; intento <= 3; intento++) {
    assert.equal(await runOnce(t.db, roto, { maxAttempts: 3 }), 1, 'intento ' + intento);
    assert.equal(await runOnce(t.db, roto, { maxAttempts: 3 }), 0, 'en espera tras fallar');
    await t.db.query('UPDATE outbox_events SET next_attempt_at = now() WHERE NOT dead AND processed_at IS NULL');
  }
  const [ev] = await t.db.query('SELECT dead, attempts, last_error, processed_at FROM outbox_events WHERE last_error IS NOT NULL');
  assert.equal(ev.dead, true); assert.equal(ev.attempts, 3); assert.equal(ev.last_error, 'boom'); assert.equal(ev.processed_at, null);

  await t.call(tok, 'POST', '/sales', { items: [{ product_id: pid, qty: 1 }] });
  assert.equal((await claim(t.db)).length, 1);
  assert.equal((await claim(t.db)).length, 0, 'un evento con "lease" no se entrega dos veces');
});

test('observabilidad: salud, métricas protegidas, request id y logs JSON sin datos sensibles', async () => {
  assert.equal((await t.call(null, 'GET', '/healthz')).status, 200);
  assert.equal((await t.call(null, 'GET', '/readyz')).status, 200);
  const echo = await t.call(null, 'GET', '/healthz', null, { 'x-request-id': 'abc-123' });
  assert.equal(echo.headers.get('x-request-id'), 'abc-123');
  assert.equal(echo.headers.get('x-content-type-options'), 'nosniff'); assert.equal(echo.headers.get('x-frame-options'), 'DENY');

  assert.equal((await t.call(null, 'GET', '/metrics')).status, 404, 'sin METRICS_TOKEN no existe');
  process.env.METRICS_TOKEN = 'tok';
  try {
    assert.equal((await t.call('mal', 'GET', '/metrics')).status, 401);
    const m = await t.call('tok', 'GET', '/metrics');
    assert.equal(m.status, 200); assert.match(m.body, /http_requests_total\{/); assert.match(m.body, /outbox_pending \d+/); assert.match(m.body, /http_request_duration_seconds_bucket/);
  } finally { delete process.env.METRICS_TOKEN; }

  const lineas = []; setLogSink((l) => lineas.push(l)); process.env.LOG_LEVEL = 'info';
  try { await login(DEMO_LOGINS.cashier.login, '8765'); await t.call(null, 'GET', '/healthz'); await new Promise((r) => setTimeout(r, 50)); }
  finally { process.env.LOG_LEVEL = 'silent'; setLogSink(null); }
  const logs = lineas.map((l) => JSON.parse(l));
  assert.ok(logs.some((l) => l.msg === 'request' && l.route === '/auth/login' && l.status === 401 && l.request_id));
  assert.ok(!lineas.join('').includes('8765'), 'el PIN nunca aparece en los logs');
});

test('errores: datos mal formados no filtran detalles internos', async () => {
  const r = await fetch(t.base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{malo' });
  assert.equal(r.status, 400); assert.match((await r.json()).message, /formato/);
});

test('modo demo: oculto por omisión y las cuentas de ejemplo se pueden desactivar', async () => {
  assert.equal((await t.call(null, 'GET', '/config')).body.demo, false);
  process.env.SEED_DEMO = '1';
  try { assert.equal((await t.call(null, 'GET', '/config')).body.demo, true); } finally { delete process.env.SEED_DEMO; }
  await reset();
  assert.equal((await login(DEMO_LOGINS.owner.login, DEMO_LOGINS.owner.pin)).status, 200);
  assert.equal(await disableDemo(t.db), 4);
  assert.equal((await login(DEMO_LOGINS.owner.login, DEMO_LOGINS.owner.pin)).status, 401);
});
