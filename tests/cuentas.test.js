// Cuentas: cambio de PIN, cierre de sesiones, código de recuperación y restablecer PIN del equipo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { pinError, newRecoveryCode, normCode } from '../src/accounts.js';

let t, tok, phone = '2298000001', team;
before(async () => { t = await boot({ seed: false }); });
after(() => t.close());
const login = (p, pin) => t.call(null, 'POST', '/auth/login', { login: p, pin });

test('PIN: 6 a 8 números y nada obvio', () => {
  for (const p of ['123456', '111111', '12345', '123456789', 'abcdef', '', null, '000000', '654321']) assert.ok(pinError(p), String(p));
  for (const p of ['738291', '90417263']) assert.equal(pinError(p), null);
});

test('código de recuperación: formato y normalización', () => {
  const c = newRecoveryCode(); assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/); assert.doesNotMatch(c, /[O0I1L]/);
  assert.equal(normCode(' ' + c.toLowerCase().replace(/-/g, ' ') + ' '), normCode(c));
});

test('registro devuelve token y código; /me indica que ya hay código', async () => {
  const r = await t.call(null, 'POST', '/signup', { business_name: 'Tienda Cuentas', owner_name: 'Dueña', phone, pin: '738291' });
  assert.equal(r.status, 201); tok = r.body.token; assert.match(r.body.recovery_code, /^[A-Z2-9-]{14}$/);
  global.__code = r.body.recovery_code;
  assert.equal((await t.call(tok, 'GET', '/me')).body.user.recovery_set, true);
  assert.equal((await t.call(null, 'POST', '/signup', { business_name: 'Otra', owner_name: 'X', phone: '2298000002', pin: '123456' })).status, 400, 'PIN débil');
});

test('cambiar PIN: exige el actual, rechaza débiles/iguales, cierra otras sesiones y entrega token nuevo', async () => {
  const otra = (await login(phone, '738291')).body.token;
  assert.equal((await t.call(tok, 'POST', '/me/pin', { current_pin: '000999', new_pin: '504938' })).status, 403);
  assert.equal((await t.call(tok, 'POST', '/me/pin', { current_pin: '738291', new_pin: '123456' })).status, 400);
  assert.equal((await t.call(tok, 'POST', '/me/pin', { current_pin: '738291', new_pin: '738291' })).status, 400);
  const r = await t.call(tok, 'POST', '/me/pin', { current_pin: '738291', new_pin: '504938' });
  assert.equal(r.status, 200);
  assert.equal((await t.call(otra, 'GET', '/me')).status, 401, 'la otra sesión se cerró');
  assert.equal((await t.call(tok, 'GET', '/me')).status, 401, 'el token anterior ya no sirve');
  tok = r.body.token; assert.equal((await t.call(tok, 'GET', '/me')).status, 200);
  assert.equal((await login(phone, '738291')).status, 401); assert.equal((await login(phone, '504938')).status, 200);
});

test('cerrar todas las sesiones conserva la actual', async () => {
  const otra = (await login(phone, '504938')).body.token;
  const r = await t.call(tok, 'POST', '/me/sessions/revoke'); assert.equal(r.status, 200);
  assert.equal((await t.call(otra, 'GET', '/me')).status, 401);
  tok = r.body.token; assert.equal((await t.call(tok, 'GET', '/me')).status, 200);
});

test('intentos fallidos al cambiar PIN se bloquean', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await t.call(tok, 'POST', '/me/pin', { current_pin: '999000', new_pin: '615243' })).status, 403);
  assert.equal((await t.call(tok, 'POST', '/me/pin', { current_pin: '504938', new_pin: '615243' })).status, 429);
  await t.db.query("DELETE FROM auth_throttle WHERE key LIKE 'pin:%'");
});

test('recuperación: código malo = mismo error, código bueno cambia PIN, se gasta y cierra sesiones', async () => {
  const code = global.__code;
  const mal = await t.call(null, 'POST', '/auth/recover', { login: phone, code: 'AAAA-BBBB-CCCC', new_pin: '615243' });
  const noUser = await t.call(null, 'POST', '/auth/recover', { login: '2290000000', code, new_pin: '615243' });
  assert.equal(mal.status, 403); assert.deepEqual(mal.body.message, noUser.body.message);
  assert.equal((await t.call(null, 'POST', '/auth/recover', { login: phone, code, new_pin: '123456' })).status, 400);
  const r = await t.call(null, 'POST', '/auth/recover', { login: phone, code: code.toLowerCase().replace(/-/g, ' '), new_pin: '615243' });
  assert.equal(r.status, 200); assert.notEqual(r.body.recovery_code, code);
  assert.equal((await t.call(tok, 'GET', '/me')).status, 401, 'sesiones anteriores cerradas');
  assert.equal((await login(phone, '615243')).status, 200);
  assert.equal((await t.call(null, 'POST', '/auth/recover', { login: phone, code, new_pin: '829174' })).status, 403, 'el código viejo ya no sirve');
  tok = r.body.token; global.__code = r.body.recovery_code;
});

test('recuperación: se bloquea tras varios intentos', async () => {
  for (let i = 0; i < 5; i++) await t.call(null, 'POST', '/auth/recover', { login: phone, code: 'ZZZZ-ZZZZ-ZZZZ', new_pin: '829174' });
  const r = await t.call(null, 'POST', '/auth/recover', { login: phone, code: global.__code, new_pin: '829174' });
  assert.equal(r.status, 429);
  await t.db.query("DELETE FROM auth_throttle WHERE key LIKE 'recover%'");
});

test('código nuevo desde Mi cuenta: pide PIN', async () => {
  assert.equal((await t.call(tok, 'POST', '/me/recovery-code', { pin: '000999' })).status, 403);
  const r = await t.call(tok, 'POST', '/me/recovery-code', { pin: '615243' }); assert.equal(r.status, 200);
  const v = await t.call(null, 'POST', '/auth/recover', { login: phone, code: global.__code, new_pin: '829174' });
  assert.equal(v.status, 403, 'el anterior se invalidó');
  tok = (await login(phone, '615243')).body.token; global.__code = r.body.recovery_code;
});

test('dueño restablece el PIN de su equipo; otros roles y otros negocios no', async () => {
  for (const m of ['team']) await t.call(tok, 'PUT', '/modules/' + m, { enabled: true });
  const mk = await t.call(tok, 'POST', '/users', { name: 'Cajero Uno', phone: '2298111111', pin: '482915', role: 'cashier' });
  assert.ok(mk.status < 300, JSON.stringify(mk.body)); team = mk.body.id;
  const ct = (await login('2298111111', '482915')).body.token; assert.ok(ct);
  assert.equal((await t.call(ct, 'PUT', `/users/${team}/pin`, { pin: '917364' })).status, 403);
  assert.equal((await t.call(tok, 'PUT', `/users/${team}/pin`, { pin: '123456' })).status, 400);
  assert.equal((await t.call(tok, 'PUT', `/users/${team}/pin`, { pin: '917364' })).status, 200);
  assert.equal((await t.call(ct, 'GET', '/me')).status, 401, 'su sesión se cerró');
  assert.equal((await login('2298111111', '917364')).status, 200);
  const ow = (await t.db.query("SELECT id FROM users WHERE phone=$1", [phone]))[0].id;
  assert.equal((await t.call(tok, 'PUT', `/users/${ow}/pin`, { pin: '917364' })).status, 404, 'al dueño no se le restablece por aquí');
  const sg = await t.call(null, 'POST', '/signup', { business_name: 'Ajena', owner_name: 'Zoila Ajena', phone: '2298000009', pin: '738291' }); const o2 = sg.body.token;
  await t.call(o2, 'PUT', '/modules/team', { enabled: true });
  const aj = await t.call(o2, 'PUT', `/users/${team}/pin`, { pin: '829174' });
  assert.equal(aj.status, 404);
  assert.equal((await login('2298111111', '917364')).status, 200, 'sigue igual');
});
