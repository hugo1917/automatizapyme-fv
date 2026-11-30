// F4 · Campañas por WhatsApp: 22 pruebas del plan (C4) + las del reclamo con LIMIT (C1).
process.env.WHATSAPP_SIMULATE = '1';   // las campañas piden WhatsApp conectado o en modo simulado; no sale ningún mensaje real
process.env.ORDER_IP_MAX = '1000'; process.env.ORDER_PHONE_MAX = '1000'; process.env.COUPON_IP_MAX = '1000';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { boot } from './helpers.js';
import { checkTemplate, firstName, param, metaName, renderBody, isStop, inHoldout, runCampaigns, claimMessages, VARIABLES } from '../src/marketing.js';
import { claim, emit, runOnce } from '../src/outbox.js';

const AM = () => new Date('2030-06-10T16:00:00Z');       // 10:00 en México (dentro del horario)
const NIGHT = () => new Date('2030-06-11T03:00:00Z');    // 21:00 en México (ya fuera del horario)
const EARLY = () => new Date('2030-06-10T14:59:00Z');    // 08:59 en México (todavía fuera)
const BODY = 'Hola {{1}}, en {{2}} tenemos promociones para ti. Responde BAJA para no recibir más mensajes.';
const SHOP = 'Minisúper La Esperanza';

let t, ids, owner, marco, rosa, wid = 0, seq = 0, phoneSeq = 0;
const outTests = [], stubTest = async (m) => { outTests.push(m); return { status: 'sent', providerId: 'wamid.test' + outTests.length }; };
const textLog = [], stubText = async (m) => { textLog.push(m); return { status: 'sent' }; };

// Un remitente falso: guarda cada envío y puede simular fallas.
const sender = (log, behave) => async (m) => { log.push(m); const r = behave ? await behave(m, log.length) : null; return r || { status: 'sent', providerId: 'wamid.' + (++wid) }; };
const counts = async (cid) => Object.fromEntries((await t.db.query('SELECT status, count(*)::int n FROM campaign_messages WHERE campaign_id=$1 GROUP BY status', [cid])).map((r) => [r.status, r.n]));
const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, (msg || '') + ' → ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
const post = (tok, path, body) => t.call(tok, 'POST', path, body || {});

async function newBiz(name) {
  const phone = '2297' + String(100000 + ++seq);
  const r = await t.call(null, 'POST', '/signup', { business_name: name, owner_name: 'Dueño ' + name, phone, pin: '738291' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tok = r.body.token;
  for (const m of ['crm', 'whatsapp', 'campaigns']) assert.equal((await t.call(tok, 'PUT', '/modules/' + m, { enabled: true })).status, 200, m);
  const [u] = await t.db.query('SELECT id, business_id FROM users WHERE phone=$1', [phone]);
  const [br] = await t.db.query('SELECT id FROM branches WHERE business_id=$1', [u.business_id]);
  const tpl = ok(await post(tok, '/whatsapp/templates', { name: 'Promo', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] })).id;
  ok(await t.call(tok, 'PATCH', '/whatsapp/templates/' + tpl, { status: 'approved' }));
  return { tok, biz: u.business_id, uid: u.id, branch: br.id, tpl, name };
}
// Clientes nuevos con permiso de promociones (sin compras → segmento "Sin compras"). Quita el permiso a los anteriores para no mezclar pruebas.
async function addCustomers(B, n, tag) {
  await t.db.query('UPDATE customers SET consent_marketing=false WHERE business_id=$1', [B.biz]);
  const off = phoneSeq; phoneSeq += n;
  return t.db.query("INSERT INTO customers(business_id,name,phone,consent_marketing,consent_at) SELECT $1, $2 || ' ' || g, '55' || lpad((g + $3::int)::text, 8, '0'), true, now() FROM generate_series(1,$4::int) g RETURNING id, phone, name", [B.biz, tag, off, n]);
}
async function launchNew(B, n, { tag = 'Cli', holdout = 0, schedule } = {}) {
  const custs = await addCustomers(B, n, tag);
  const c = ok(await post(B.tok, '/campaigns', { name: 'Campaña ' + tag, template_id: B.tpl, segments: ['prospect'], holdout_pct: holdout, frequency_days: 0 }));
  const l = ok(await post(B.tok, `/campaigns/${c.id}/launch`, schedule ? { schedule_at: schedule } : {}), 'lanzar');
  return { cid: c.id, custs, launch: l };
}
const sendAll = async (batch = 500, now = AM, log = [], behave) => { let total = 0, n; do { n = await runCampaigns(t.db, { send: sender(log, behave), now, batch }); total += n; } while (n > 0); return { total, log }; };

before(async () => {
  t = await boot({ appOptions: { sendTemplate: stubTest, sendText: stubText } }); ids = t.ids;
  [owner, marco, rosa] = await Promise.all(['owner', 'cashier', 'warehouse'].map((w) => t.login(w)));
});
after(() => t.close());

// ---------- 1 a 4 · Reglas puras ----------
test('1. plantillas: promoción con BAJA, huecos en orden, máximo 4 variables y mínimo 10 letras', () => {
  const bueno = { body: BODY, variables: ['customer_name', 'shop_name'], category: 'marketing' };
  assert.doesNotThrow(() => checkTemplate(bueno));
  assert.throws(() => checkTemplate({ ...bueno, body: 'Hola {{1}}, en {{2}} hay ofertas nuevas para ti.' }), /cómo darse de baja/);
  assert.doesNotThrow(() => checkTemplate({ ...bueno, category: 'utility', body: 'Hola {{1}}, tu pedido en {{2}} ya está listo.' }), 'un aviso no necesita la baja');
  assert.throws(() => checkTemplate({ ...bueno, body: 'Hola {{2}}, en {{1}} tenemos ofertas. Responde BAJA para no recibir más.' }), /en orden/);
  assert.throws(() => checkTemplate({ ...bueno, body: 'Hola {{1}}, en tenemos ofertas. Responde BAJA para no recibir más.' }), /en orden/, 'faltan huecos para las variables');
  assert.throws(() => checkTemplate({ ...bueno, variables: ['customer_name'] }), /en orden/, 'sobran huecos');
  const cinco = { body: 'a {{1}} b {{2}} c {{3}} d {{4}} e {{5}} BAJA', variables: ['customer_name', 'shop_name', 'coupon_code', 'coupon_value', 'customer_name'], category: 'marketing' };
  assert.throws(() => checkTemplate(cinco), /hasta 4/);
  assert.doesNotThrow(() => checkTemplate({ body: 'a {{1}} b {{2}} c {{3}} d {{4}} BAJA', variables: VARIABLES, category: 'marketing' }));
  assert.throws(() => checkTemplate({ ...bueno, variables: ['customer_name', 'telefono'] }), /Las variables pueden ser/);
  assert.throws(() => checkTemplate({ body: 'Hola BAJA', variables: [], category: 'marketing' }), /entre 10 y 1,024/);
  assert.throws(() => checkTemplate({ body: 'x'.repeat(1025), variables: [], category: 'utility' }), /entre 10 y 1,024/);
  assert.throws(() => checkTemplate({ ...bueno, category: 'otra' }), /promoción o de aviso/);
});

test('2. textos: nombre de pila, variables sin saltos de línea y nombre técnico de la plantilla', () => {
  assert.equal(firstName('  maría DE la luz '), 'María'); assert.equal(firstName(''), 'cliente'); assert.equal(firstName(null), 'cliente');
  assert.equal(param('Hola\n\n  mundo\t  ¿qué tal?'), 'Hola mundo ¿qué tal?');
  assert.equal(param('x'.repeat(100)).length, 60);
  assert.equal(param(undefined), '');
  assert.equal(metaName('abcdef12-3456-7890-abcd-ef1234567890', 'Te extrañamos ¡ya!'), 'ap_abcdef12_te_extranamos_ya');
  assert.equal(metaName('abcdef12-3456', '***'), 'ap_abcdef12_plantilla');
  assert.ok(metaName('abcdef12-3456', 'a'.repeat(100)).length <= 3 + 8 + 1 + 40);
  assert.equal(renderBody(BODY, ['Carla', 'La Esperanza']), 'Hola Carla, en La Esperanza tenemos promociones para ti. Responde BAJA para no recibir más mensajes.');
});

test('3. bajas: entiende "ya no me escriban" sin confundirlo con "cancelar mi pedido" ni "el precio es alto"', () => {
  for (const s of ['BAJA', 'baja', 'Stop', 'ya no me escriban', 'no me manden más mensajes', 'darme de baja', 'Dar de baja', 'unsubscribe', 'ALTO', 'ya no', 'No me molesten por favor', 'cancelar suscripción']) assert.equal(isStop(s), true, s);
  for (const s of ['quiero cancelar mi pedido', 'el precio es alto', 'gracias', 'sí me interesa', '¿cuánto cuesta?', '', null, 'Hola, ¿tienen huevo hoy? Me gustaría pasar por la tarde a recoger lo que pedí']) assert.equal(isStop(s), false, String(s));
});

test('4. grupo de control: estable y con la proporción pedida (10 % de 2,000 ≈ 200)', () => {
  const pers = Array.from({ length: 2000 }, (_, i) => 'cliente-' + i), camp = 'camp-1';
  const a = pers.filter((p) => inHoldout(p, camp, 10)), b = pers.filter((p) => inHoldout(p, camp, 10));
  assert.deepEqual(a, b, 'la misma persona cae siempre en el mismo grupo');
  assert.ok(a.length >= 170 && a.length <= 230, 'cayeron ' + a.length);
  assert.equal(pers.filter((p) => inHoldout(p, camp, 0)).length, 0);
  const mitad = pers.filter((p) => inHoldout(p, camp, 50)).length; assert.ok(mitad > 900 && mitad < 1100, 'mitad: ' + mitad);
  assert.notDeepEqual(a, pers.filter((p) => inHoldout(p, 'camp-2', 10)), 'otra campaña, otra muestra');
});

// ---------- 5 y 6 · Plantillas ----------
test('5. plantillas: crear, repetir nombre (409), aprobar, cambiar el texto la regresa a borrador, solo el dueño', async () => {
  const c = await post(owner, '/whatsapp/templates', { name: 'Aviso de oferta', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] });
  assert.equal(c.status, 201); const tid = c.body.id; assert.match(c.body.meta_name, /^ap_[0-9a-f]{8}_aviso_de_oferta$/);
  assert.equal((await post(owner, '/whatsapp/templates', { name: 'Aviso de oferta', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] })).status, 409);
  assert.equal((await post(owner, '/whatsapp/templates', { name: 'x', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] })).status, 400, 'nombre muy corto');
  assert.equal((await post(owner, '/whatsapp/templates', { name: 'Sin baja', category: 'marketing', body: 'Hola {{1}}, en {{2}} hay ofertas para ti hoy.', variables: ['customer_name', 'shop_name'] })).status, 400);
  const lista = (await t.call(owner, 'GET', '/whatsapp/templates')).body;
  assert.equal(lista.find((x) => x.id === tid).status, 'draft');
  assert.equal((await t.call(owner, 'PATCH', `/whatsapp/templates/${tid}`, { status: 'approved' })).body.status, 'approved');
  assert.equal((await t.call(owner, 'PATCH', `/whatsapp/templates/${tid}`, { status: 'inventado' })).status, 400);
  const edit = await t.call(owner, 'PATCH', `/whatsapp/templates/${tid}`, { body: 'Hola {{1}}, en {{2}} hay novedades. Responde BAJA para no recibir más mensajes.' });
  assert.equal(edit.body.status, 'draft', 'si cambia el texto, Meta tiene que volver a aprobarla');
  assert.equal((await t.call(owner, 'PATCH', `/whatsapp/templates/${tid}`, { body: 'sin baja y sin huecos pero largo' })).status, 400);
  for (const [tok, quien] of [[marco, 'cajero'], [rosa, 'almacén']]) {
    assert.equal((await t.call(tok, 'GET', '/whatsapp/templates')).status, 403, quien);
    assert.equal((await post(tok, '/whatsapp/templates', { name: 'Intento', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] })).status, 403, quien);
    assert.equal((await t.call(tok, 'PATCH', `/whatsapp/templates/${tid}`, { status: 'approved' })).status, 403, quien);
  }
  assert.equal((await t.call(null, 'GET', '/whatsapp/templates')).status, 401);
});

test('6. prueba de plantilla: llega al teléfono del dueño y, sin WhatsApp conectado, avisa claro', async () => {
  const r = await post(owner, `/whatsapp/templates/${ids.marketing.template}/test`);
  assert.equal(r.status, 200); assert.equal(r.body.to, '2291110001');
  const m = outTests.at(-1);
  assert.equal(m.to, '2291110001'); assert.equal(m.language, 'es_MX'); assert.match(m.name, /^ap_[0-9a-f]{8}_te_extranamos$/);
  assert.deepEqual(m.params, ['Lupita', SHOP, 'EJEMPLO10', '10%']);
  assert.equal((await post(owner, `/whatsapp/templates/00000000-0000-4000-8000-000000000000/test`)).status, 404);
  const prev = process.env.WHATSAPP_SIMULATE; delete process.env.WHATSAPP_SIMULATE;
  try { const sin = await post(owner, `/whatsapp/templates/${ids.marketing.template}/test`); assert.equal(sin.status, 409); assert.match(sin.body.message, /no está conectado/); }
  finally { process.env.WHATSAPP_SIMULATE = prev; }
});

// ---------- 7 a 10 · Vista previa, lanzamiento, envío y frecuencia (negocio de ejemplo) ----------
let camp1;
const SEGS = ['frequent', 'at_risk'];
const mkCamp = (body = {}) => post(owner, '/campaigns', { name: 'Vuelve ' + (++seq), template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: SEGS, holdout_pct: 0, ...body });

test('7. vista previa: cuenta solo a quien aceptó promociones, explica las exclusiones y muestra el mensaje real', async () => {
  await t.db.query("INSERT INTO customers(business_id,name,phone,consent_marketing,consent_at) VALUES($1,'Sin Teléfono',NULL,true,now())", [ids.business]);
  const todos = ['frequent', 'at_risk', 'new', 'lost', 'occasional', 'prospect'];
  const p = ok(await post(owner, '/campaigns/preview', { template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: todos, holdout_pct: 0, frequency_days: 7 }));
  assert.equal(p.eligible, 3, 'Carla, Pablo y Marta aceptaron promociones y tienen teléfono');
  assert.equal(p.excluded.no_phone, 1); assert.equal(p.excluded.recent, 0);
  assert.equal(p.in_segments, p.eligible + p.excluded.no_consent + p.excluded.no_phone + p.excluded.recent);
  assert.ok(p.excluded.no_consent >= 6, 'Luis, Jorge, Elena, Rosa y los clientes de fiado no aceptaron: ' + p.excluded.no_consent);
  assert.equal(p.will_send, 3); assert.equal(p.holdout, 0); assert.equal(p.days_needed, 1); assert.equal(p.daily_cap, 250);
  assert.equal(p.samples.length, 3);
  for (const s of p.samples) {
    assert.match(s.text, new RegExp(`^Hola ${firstName(s.name)}, en ${SHOP} te extrañamos\\. Usa el cupón VUELVE10 y llévate 10% de descuento`));
    assert.match(s.text, /Responde BAJA/); assert.doesNotMatch(s.text, /\{\{/);
  }
  const solo = ok(await post(owner, '/campaigns/preview', { template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: ['at_risk'], holdout_pct: 0 }));
  assert.equal(solo.eligible, 1); assert.match(solo.samples[0].text, /^Hola Marta,/);
  assert.equal((await post(owner, '/campaigns/preview', { template_id: ids.marketing.template, segments: ['frequent'] })).status, 400, 'la plantilla menciona un cupón: hay que elegir cuál');
  assert.equal((await post(owner, '/campaigns/preview', { template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: ['inventado'] })).status, 400);
  assert.equal((await post(owner, '/campaigns/preview', { template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: ['frequent'], holdout_pct: 80 })).status, 400);
});

test('8. lanzar: exige plantilla aprobada y WhatsApp conectado, congela la audiencia y no se lanza dos veces', async () => {
  const borrador = ok(await post(owner, '/whatsapp/templates', { name: 'En borrador', category: 'marketing', body: BODY, variables: ['customer_name', 'shop_name'] })).id;
  const cb = ok(await post(owner, '/campaigns', { name: 'Con borrador', template_id: borrador, segments: SEGS, holdout_pct: 0 }));
  const noAprobada = await post(owner, `/campaigns/${cb.id}/launch`); assert.equal(noAprobada.status, 409); assert.match(noAprobada.body.message, /no está aprobada/);
  camp1 = ok(await mkCamp());
  const prev = process.env.WHATSAPP_SIMULATE; delete process.env.WHATSAPP_SIMULATE;
  try { const sin = await post(owner, `/campaigns/${camp1.id}/launch`); assert.equal(sin.status, 409); assert.match(sin.body.message, /no está conectado/); }
  finally { process.env.WHATSAPP_SIMULATE = prev; }
  assert.equal((await t.call(owner, 'GET', `/campaigns/${camp1.id}`)).body.status, 'draft', 'si no se pudo lanzar, sigue en borrador');
  assert.equal((await post(owner, `/campaigns/${camp1.id}/launch`, { schedule_at: '2001-01-01T10:00:00Z' })).status, 400, 'la fecha debe ser futura');
  const l = ok(await post(owner, `/campaigns/${camp1.id}/launch`)); assert.deepEqual(l, { audience: 3, holdout: 0, will_send: 3, status: 'sending' });
  const rows = await t.db.query('SELECT customer_id, phone, params, status FROM campaign_messages WHERE campaign_id=$1', [camp1.id]);
  assert.equal(rows.length, 3); assert.ok(rows.every((r) => r.status === 'queued' && /^\d{10}$/.test(r.phone)));
  const dosVeces = await post(owner, `/campaigns/${camp1.id}/launch`); assert.equal(dosVeces.status, 409); assert.match(dosVeces.body.message, /ya se lanzó/);
  await t.db.query("UPDATE customers SET consent_marketing=false WHERE name='Pablo Núñez'");   // cambia el CRM después de lanzar…
  assert.equal((await t.db.query('SELECT count(*)::int n FROM campaign_messages WHERE campaign_id=$1', [camp1.id]))[0].n, 3, '…y la audiencia congelada no cambia');
  await t.db.query("UPDATE customers SET consent_marketing=true WHERE name='Pablo Núñez'");
  const sinCupon = await post(owner, '/campaigns', { name: 'Sin cupón', template_id: ids.marketing.template, segments: SEGS }); assert.equal(sinCupon.status, 400);
  assert.equal((await post(owner, `/campaigns/${camp1.id}/launch`).then(() => post(marco, `/campaigns/${camp1.id}/launch`))).status, 403, 'el cajero no lanza campañas');
});

test('9. envío: solo de 9:00 a 20:59, una sola vez, con la plantilla y los datos correctos', async () => {
  const log = [];
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: NIGHT }), 0, '21:00 ya es tarde');
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: EARLY }), 0, '8:59 todavía es temprano');
  assert.equal(log.length, 0); assert.deepEqual(await counts(camp1.id), { queued: 3 });
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 3);
  assert.equal(log.length, 3);
  const [tpl] = await t.db.query('SELECT meta_name FROM whatsapp_templates WHERE id=$1', [ids.marketing.template]);
  for (const m of log) { assert.equal(m.name, tpl.meta_name); assert.equal(m.language, 'es_MX'); assert.equal(m.params.length, 4); assert.equal(m.params[1], SHOP); assert.equal(m.params[2], 'VUELVE10'); assert.equal(m.params[3], '10%'); }
  const carla = log.find((m) => m.to === '2291250001'); assert.deepEqual(carla.params, ['Carla', SHOP, 'VUELVE10', '10%']);
  assert.deepEqual(log.map((m) => m.params[0]).sort(), ['Carla', 'Marta', 'Pablo']);
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 0, 'una segunda ronda no repite a nadie');
  assert.equal(log.length, 3);
  const [c] = await t.db.query('SELECT status, finished_at FROM campaigns WHERE id=$1', [camp1.id]); assert.equal(c.status, 'done'); assert.ok(c.finished_at);
  const m = await t.db.query('SELECT status, provider_id, sent_at FROM campaign_messages WHERE campaign_id=$1', [camp1.id]);
  assert.ok(m.every((x) => x.status === 'sent' && x.provider_id && x.sent_at));
  const det = (await t.call(owner, 'GET', `/campaigns/${camp1.id}`)).body; assert.equal(det.stats.sent, 3); assert.equal(det.stats.pending, 0);
});

test('10. frecuencia: a quien ya se le escribió hace poco no se le vuelve a escribir', async () => {
  const body = { template_id: ids.marketing.template, coupon_id: ids.marketing.coupon, segments: SEGS, holdout_pct: 0 };
  const p = ok(await post(owner, '/campaigns/preview', { ...body, frequency_days: 7 })); assert.equal(p.eligible, 0); assert.equal(p.excluded.recent, 3);
  const c = ok(await mkCamp({ frequency_days: 7 })); const l = await post(owner, `/campaigns/${c.id}/launch`); assert.equal(l.status, 409); assert.match(l.body.message, /No hay a quién/);
  assert.equal(ok(await post(owner, '/campaigns/preview', { ...body, frequency_days: 0 })).eligible, 3, 'con 0 días no hay límite');
  await t.db.query("UPDATE campaign_messages SET created_at = now() - interval '8 days' WHERE campaign_id=$1", [camp1.id]);
  assert.equal(ok(await post(owner, '/campaigns/preview', { ...body, frequency_days: 7 })).eligible, 3, 'pasaron más de 7 días');
  await t.db.query("UPDATE campaign_messages SET created_at = now() WHERE campaign_id=$1", [camp1.id]);
  assert.equal(ok(await t.call(owner, 'PUT', '/campaigns/settings', { daily_cap: 250, frequency_days: 7 })).frequency_days, 7);
  assert.equal((await t.call(owner, 'PUT', '/campaigns/settings', { daily_cap: 0, frequency_days: 7 })).status, 400);
  assert.equal((await t.call(owner, 'PUT', '/campaigns/settings', { daily_cap: 250, frequency_days: 400 })).status, 400);
});

// ---------- 11 a 17 · Campañas en un negocio nuevo (cada prueba arma su propia audiencia) ----------
let M, CAP;
test('11. campaña grande: el grupo de control no recibe nada y cada persona recibe exactamente un mensaje', async () => {
  CAP = await newBiz('Tienda Grande');
  ok(await t.call(CAP.tok, 'PUT', '/campaigns/settings', { daily_cap: 100000, frequency_days: 0 }));
  const { cid, custs, launch } = await launchNew(CAP, 400, { tag: 'Masivo', holdout: 10 });
  assert.equal(launch.audience, 400); assert.equal(launch.holdout + launch.will_send, 400);
  assert.ok(launch.holdout >= 20 && launch.holdout <= 60, 'grupo de control: ' + launch.holdout);
  const { total, log } = await sendAll(150);
  assert.equal(total, launch.will_send);
  const c = await counts(cid); assert.deepEqual(c, { sent: launch.will_send, holdout: launch.holdout });
  const hold = await t.db.query("SELECT customer_id, phone, provider_id, sent_at FROM campaign_messages WHERE campaign_id=$1 AND status='holdout'", [cid]);
  assert.ok(hold.every((h) => !h.provider_id && !h.sent_at), 'el control no se tocó');
  const phonesHold = new Set(hold.map((h) => h.phone)); assert.ok(log.every((m) => !phonesHold.has(m.to)), 'a nadie del control se le mandó nada');
  assert.equal(new Set(log.map((m) => m.to)).size, log.length, 'nadie recibió dos');
  const uno = await t.db.query('SELECT customer_id FROM campaign_messages WHERE campaign_id=$1 GROUP BY customer_id HAVING count(*) <> 1', [cid]); assert.deepEqual(uno, []);
  assert.equal(custs.length, 400);
});

test('12. tope diario: manda hasta el tope y sigue al día siguiente sin repetir a nadie', async () => {
  M = await newBiz('Tienda Mediana');
  ok(await t.call(M.tok, 'PUT', '/campaigns/settings', { daily_cap: 5, frequency_days: 0 }));
  const { cid } = await launchNew(M, 20, { tag: 'Tope' });
  const log = [];
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM, batch: 20 }), 5, 'pidió 20 y el tope es 5: manda exactamente 5');
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM, batch: 20 }), 0, 'mismo día: ya no hay lugar');
  const [c] = await t.db.query('SELECT status, note FROM campaigns WHERE id=$1', [cid]); assert.equal(c.status, 'sending'); assert.match(c.note, /tope diario/);
  assert.deepEqual(await counts(cid), { sent: 5, queued: 15 });
  for (const quedan of [10, 5, 0]) {
    await t.db.query("UPDATE campaign_messages SET sent_at = sent_at - interval '1 day' WHERE campaign_id=$1 AND sent_at IS NOT NULL", [cid]);   // "pasó un día"
    assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM, batch: 20 }), 5);
    assert.equal((await counts(cid)).queued || 0, quedan);
  }
  assert.equal(log.length, 20); assert.equal(new Set(log.map((m) => m.to)).size, 20, 'nadie se repitió');
  assert.equal((await t.db.query('SELECT status FROM campaigns WHERE id=$1', [cid]))[0].status, 'done');
  ok(await t.call(M.tok, 'PUT', '/campaigns/settings', { daily_cap: 250, frequency_days: 0 }));
});

test('13. permiso retirado, datos eliminados o plantilla pausada entre lanzar y enviar: no se les escribe', async () => {
  const { cid, custs } = await launchNew(M, 3, { tag: 'Cambio' });
  await t.db.query('UPDATE customers SET consent_marketing=false WHERE id=$1', [custs[0].id]);
  await t.db.query('UPDATE customers SET erased_at=now() WHERE id=$1', [custs[1].id]);
  const log = []; assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 1);
  assert.deepEqual(log.map((m) => m.to), [custs[2].phone]);
  const m = Object.fromEntries((await t.db.query('SELECT customer_id, status, error FROM campaign_messages WHERE campaign_id=$1', [cid])).map((r) => [r.customer_id, r]));
  assert.equal(m[custs[0].id].status, 'skipped'); assert.equal(m[custs[0].id].error, 'Retiró su permiso');
  assert.equal(m[custs[1].id].status, 'skipped'); assert.equal(m[custs[1].id].error, 'Cliente eliminado');
  const otra = await launchNew(M, 2, { tag: 'Pausa' });
  await t.db.query("UPDATE whatsapp_templates SET status='paused' WHERE id=$1", [M.tpl]);
  try { const l2 = []; assert.equal(await runCampaigns(t.db, { send: sender(l2), now: AM }), 0); assert.equal(l2.length, 0); }
  finally { await t.db.query("UPDATE whatsapp_templates SET status='approved' WHERE id=$1", [M.tpl]); }
  assert.deepEqual(await counts(otra.cid), { skipped: 2 });
  assert.equal((await t.db.query("SELECT error FROM campaign_messages WHERE campaign_id=$1 LIMIT 1", [otra.cid]))[0].error, 'La plantilla ya no está aprobada');
});

test('14. WhatsApp pide ir despacio, no está conectado o falla un envío: nada se pierde ni se duplica', async () => {
  const { cid, custs } = await launchNew(M, 6, { tag: 'Falla' });
  const log = [];
  const n = await runCampaigns(t.db, { send: sender(log, (m, i) => { if (i === 3) throw new Error('boom'); if (i === 4) return { status: 'rate_limited', error: 'slow down' }; }), now: AM, batch: 20 });
  assert.equal(n, 2, 'dos salieron antes de la falla'); assert.equal(log.length, 4);
  assert.deepEqual(await counts(cid), { sent: 2, failed: 1, queued: 3 }, 'el que no alcanzó a enviarse vuelve a la fila');
  const [c] = await t.db.query("SELECT resume_at, note, status FROM campaigns WHERE id=$1", [cid]); assert.ok(new Date(c.resume_at) > new Date()); assert.match(c.note, /más despacio/); assert.equal(c.status, 'sending');
  assert.equal(await runCampaigns(t.db, { send: sender(log, () => { throw new Error('no debía llamarse'); }), now: AM }), 0, 'en pausa: no se manda nada');
  await t.db.query("UPDATE campaigns SET resume_at = now() - interval '1 minute' WHERE id=$1", [cid]);
  const sinConexion = []; assert.equal(await runCampaigns(t.db, { send: sender(sinConexion, () => ({ status: 'unconfigured' })), now: AM }), 0);
  assert.equal(sinConexion.length, 1, 'se detiene en el primero'); assert.deepEqual(await counts(cid), { sent: 2, failed: 1, queued: 3 });
  const [c2] = await t.db.query("SELECT note FROM campaigns WHERE id=$1", [cid]); assert.match(c2.note, /no está conectado/);
  await t.db.query("UPDATE campaigns SET resume_at = now() - interval '1 minute' WHERE id=$1", [cid]);
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 3);
  assert.deepEqual(await counts(cid), { sent: 5, failed: 1 });
  const f = await t.db.query("SELECT error FROM campaign_messages WHERE campaign_id=$1 AND status='failed'", [cid]); assert.equal(f[0].error, 'boom', 'el fallido no se reintenta');
  const veces = {}; for (const m of log) veces[m.to] = (veces[m.to] || 0) + 1;
  assert.ok(custs.every((x) => (veces[x.phone] || 0) >= 1 && (veces[x.phone] || 0) <= 2), 'a lo más un reintento, y solo del que WhatsApp pidió esperar');
  assert.equal((await t.db.query("SELECT count(*)::int n FROM campaign_messages WHERE campaign_id=$1 AND status IN ('sent','delivered','read')", [cid]))[0].n, 5);
});

test('15. "máximo una vez": lo dudoso no se reintenta y varios envíos a la vez no duplican', async () => {
  const a = await launchNew(M, 3, { tag: 'Duda' });
  const [uno] = await t.db.query("SELECT id FROM campaign_messages WHERE campaign_id=$1 ORDER BY id LIMIT 1", [a.cid]);
  await t.db.query("UPDATE campaign_messages SET status='sending', locked_until = now() - interval '1 minute' WHERE id=$1", [uno.id]);   // el servidor se cayó a medio envío
  const log = []; await runCampaigns(t.db, { send: sender(log), now: AM });
  assert.equal(log.length, 2, 'lo dudoso no se vuelve a mandar');
  const d = (await t.db.query('SELECT status, error FROM campaign_messages WHERE id=$1', [uno.id]))[0]; assert.equal(d.status, 'failed'); assert.equal(d.error, 'Sin confirmación del envío');
  const b = await launchNew(M, 12, { tag: 'Juntos' });
  const log2 = [], lento = sender(log2, async () => { await new Promise((r) => setTimeout(r, 5)); });
  const rondas = await Promise.all([1, 2, 3].map(() => runCampaigns(t.db, { send: lento, now: AM, batch: 4 })));
  let resto = 0, n; do { n = await runCampaigns(t.db, { send: lento, now: AM, batch: 4 }); resto += n; } while (n);
  assert.equal(rondas.reduce((x, y) => x + y, 0) + resto, 12);
  assert.equal(log2.length, 12); assert.equal(new Set(log2.map((m) => m.to)).size, 12, 'ninguna persona recibió dos');
  assert.deepEqual(await counts(b.cid), { sent: 12 });
});

test('16. cancelar y programar', async () => {
  const futuro = new Date(Date.now() + 3600e3).toISOString();
  const p = await launchNew(M, 3, { tag: 'Programada', schedule: futuro });
  assert.equal(p.launch.status, 'scheduled'); assert.deepEqual(await counts(p.cid), { queued: 3 });
  const log = []; assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 0, 'todavía no es la hora');
  assert.equal((await t.db.query('SELECT status FROM campaigns WHERE id=$1', [p.cid]))[0].status, 'scheduled');
  await t.db.query("UPDATE campaigns SET scheduled_at = now() - interval '1 minute' WHERE id=$1", [p.cid]);
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 3, 'llegó la hora: se envía');
  const c = await launchNew(M, 3, { tag: 'Cancelada' });
  const r = ok(await post(M.tok, `/campaigns/${c.cid}/cancel`)); assert.deepEqual(r, { cancelled: true, not_sent: 3 });
  assert.deepEqual(await counts(c.cid), { skipped: 3 });
  assert.equal(await runCampaigns(t.db, { send: sender(log, () => { throw new Error('no debía enviar'); }), now: AM }), 0);
  assert.equal((await post(M.tok, `/campaigns/${c.cid}/cancel`)).status, 409, 'ya estaba cancelada');
  const borr = ok(await post(M.tok, '/campaigns', { name: 'Borrador', template_id: M.tpl, segments: ['prospect'] }));
  assert.equal(ok(await post(M.tok, `/campaigns/${borr.id}/cancel`)).not_sent, 0);
  assert.equal((await post(M.tok, `/campaigns/${borr.id}/launch`)).status, 409, 'una cancelada no se lanza');
});

test('17. módulo apagado: las campañas en curso se detienen y siguen al encenderlo', async () => {
  const { cid } = await launchNew(M, 3, { tag: 'Apagado' });
  assert.equal((await t.call(M.tok, 'PUT', '/modules/campaigns', { enabled: false })).status, 200);
  const log = []; assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 0);
  assert.equal(log.length, 0); assert.deepEqual(await counts(cid), { queued: 3 });
  assert.equal((await t.call(M.tok, 'GET', '/campaigns')).status, 403, 'y la API también se apaga');
  assert.equal((await t.call(M.tok, 'PUT', '/modules/campaigns', { enabled: true })).status, 200);
  assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 3);
});

// ---------- 18 y 19 · Webhook ----------
const hook = (body, headers) => t.call(null, 'POST', '/webhooks/whatsapp', body, headers);
const change = (value, field = 'messages') => ({ entry: [{ changes: [{ field, value }] }] });
const msgByPhone = async (cid, phone) => (await t.db.query('SELECT * FROM campaign_messages WHERE campaign_id=$1 AND phone=$2', [cid, phone]))[0];

test('18. webhook: entregas y lecturas (sin retroceder de "leído" a "entregado"), fallas y estado de la plantilla', async () => {
  const ms = await t.db.query('SELECT id, provider_id FROM campaign_messages WHERE campaign_id=$1 ORDER BY id', [camp1.id]);
  const [a, b, c] = ms;
  assert.equal((await hook(change({ statuses: [{ id: a.provider_id, status: 'delivered' }] }))).status, 200);
  let r = (await t.db.query('SELECT status, delivered_at FROM campaign_messages WHERE id=$1', [a.id]))[0]; assert.equal(r.status, 'delivered'); assert.ok(r.delivered_at);
  await hook(change({ statuses: [{ id: a.provider_id, status: 'read' }] }));
  r = (await t.db.query('SELECT status, read_at FROM campaign_messages WHERE id=$1', [a.id]))[0]; assert.equal(r.status, 'read'); assert.ok(r.read_at);
  await hook(change({ statuses: [{ id: a.provider_id, status: 'delivered' }] }));
  assert.equal((await t.db.query('SELECT status FROM campaign_messages WHERE id=$1', [a.id]))[0].status, 'read', 'una entrega tardía no baja el estado');
  await hook(change({ statuses: [{ id: b.provider_id, status: 'read' }] }));   // llega "leído" sin haber llegado "entregado"
  r = (await t.db.query('SELECT status, delivered_at FROM campaign_messages WHERE id=$1', [b.id]))[0]; assert.equal(r.status, 'read'); assert.ok(r.delivered_at);
  await hook(change({ statuses: [{ id: c.provider_id, status: 'failed', errors: [{ title: 'Número sin WhatsApp' }] }] }));
  r = (await t.db.query('SELECT status, error FROM campaign_messages WHERE id=$1', [c.id]))[0]; assert.equal(r.status, 'failed'); assert.equal(r.error, 'Número sin WhatsApp');
  await hook(change({ statuses: [{ id: a.provider_id, status: 'failed' }] }));
  assert.equal((await t.db.query('SELECT status FROM campaign_messages WHERE id=$1', [a.id]))[0].status, 'read', 'una falla no pisa un mensaje ya leído');
  const [tpl] = await t.db.query('SELECT meta_name FROM whatsapp_templates WHERE id=$1', [ids.marketing.template]);
  await hook(change({ event: 'REJECTED', message_template_name: tpl.meta_name, reason: 'INVALID_FORMAT' }, 'message_template_status_update'));
  let tp = (await t.db.query('SELECT status, reject_reason FROM whatsapp_templates WHERE id=$1', [ids.marketing.template]))[0]; assert.deepEqual(tp, { status: 'rejected', reject_reason: 'INVALID_FORMAT' });
  await hook(change({ event: 'PAUSED', message_template_name: tpl.meta_name }, 'message_template_status_update'));
  assert.equal((await t.db.query('SELECT status FROM whatsapp_templates WHERE id=$1', [ids.marketing.template]))[0].status, 'paused');
  await hook(change({ event: 'APPROVED', message_template_name: tpl.meta_name }, 'message_template_status_update'));
  tp = (await t.db.query('SELECT status, reject_reason FROM whatsapp_templates WHERE id=$1', [ids.marketing.template]))[0]; assert.deepEqual(tp, { status: 'approved', reject_reason: null });
  assert.equal((await hook(change({ event: 'APPROVED', message_template_name: 'no_existe' }, 'message_template_status_update'))).status, 200);
  assert.equal((await hook({})).status, 200);
});

test('19. webhook sin la firma de Meta no se acepta (podría quitar permisos o falsear estados)', async () => {
  const sec = 'secreto-de-prueba'; process.env.WHATSAPP_APP_SECRET = sec;
  try {
    const [m] = await t.db.query('SELECT provider_id FROM campaign_messages WHERE campaign_id=$1 AND error IS NULL ORDER BY id LIMIT 1', [camp1.id]);
    const body = change({ statuses: [{ id: m.provider_id, status: 'failed', errors: [{ title: 'falsa' }] }] });
    assert.equal((await hook(body)).status, 401, 'sin firma');
    assert.equal((await hook(body, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status, 401, 'firma falsa');
    assert.equal((await hook(body, { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'otro').update(JSON.stringify(body)).digest('hex') })).status, 401, 'firma de otro secreto');
    assert.equal((await t.db.query('SELECT error FROM campaign_messages WHERE provider_id=$1', [m.provider_id]))[0].error, null, 'no cambió nada');
    const baja = change({ messages: [{ from: '522291250001', text: { body: 'BAJA' }, context: { id: m.provider_id } }] });
    assert.equal((await hook(baja)).status, 401);
    assert.equal((await t.db.query("SELECT consent_marketing FROM customers WHERE phone='2291250001' AND business_id=$1", [ids.business]))[0].consent_marketing, true, 'una baja falsa no quita permisos');
    const firma = 'sha256=' + createHmac('sha256', sec).update(JSON.stringify(body)).digest('hex');
    assert.equal((await hook(body, { 'x-hub-signature-256': firma })).status, 200, 'con la firma correcta sí');
  } finally { delete process.env.WHATSAPP_APP_SECRET; }
});

// ---------- 20 a 22 ----------
test('20. bajas por WhatsApp: solo en los negocios que le escribieron; otro negocio con el mismo teléfono no se toca', async () => {
  await t.db.query("INSERT INTO customers(business_id,name,phone,consent_marketing,consent_at) VALUES($1,'Carla en otro negocio','2291250001',true,now())", [M.biz]);
  const carla = (await t.db.query("SELECT id FROM customers WHERE business_id=$1 AND phone='2291250001'", [ids.business]))[0].id;
  const msg = await msgByPhone(camp1.id, '2291250001');
  textLog.length = 0;
  await hook(change({ messages: [{ from: '522291250001', text: { body: 'quiero cancelar mi pedido' }, context: { id: msg.provider_id } }] }));
  assert.equal((await t.db.query('SELECT consent_marketing FROM customers WHERE id=$1', [carla]))[0].consent_marketing, true, 'cancelar un pedido no es pedir la baja');
  assert.ok((await msgByPhone(camp1.id, '2291250001')).replied_at, 'pero sí cuenta como respuesta');
  await hook(change({ messages: [{ from: '5212291259999', text: { body: 'BAJA' } }] }));   // número que nunca recibió nada
  await hook(change({ messages: [{ from: '522291250001', text: { body: 'Ya no me escriban por favor' }, context: { id: msg.provider_id } }] }));
  assert.equal((await t.db.query('SELECT consent_marketing FROM customers WHERE id=$1', [carla]))[0].consent_marketing, false);
  const log = (await t.db.query("SELECT value, source, note FROM consent_log WHERE customer_id=$1 ORDER BY id DESC LIMIT 1", [carla]))[0]; assert.deepEqual({ ...log }, { value: false, source: 'whatsapp', note: 'Respondió pidiendo la baja' });
  assert.equal((await t.db.query("SELECT consent_marketing FROM customers WHERE business_id=$1 AND phone='2291250001'", [M.biz]))[0].consent_marketing, true, 'el otro negocio no le escribió: no se toca');
  assert.equal(textLog.length, 1); assert.equal(textLog[0].to, '2291250001'); assert.match(textLog[0].body, new RegExp('ya no recibirás promociones de ' + SHOP));
  await hook(change({ messages: [{ from: '522291250001', text: { body: 'BAJA' }, context: { id: msg.provider_id } }] }));
  assert.equal(textLog.length, 1, 'una segunda baja no repite el aviso');
  await t.db.query('UPDATE customers SET consent_marketing=true WHERE id=$1', [carla]);
});

test('21. medición: regresaron, contra el control, con cupón, bajas y respuestas', async () => {
  const D = await newBiz('Tienda Medida');
  const custs = await addCustomers(D, 4, 'Med');
  const [coupon] = await t.db.query("INSERT INTO coupons(business_id,code,kind,value,per_customer) VALUES($1,'MED10','percent',10,1) RETURNING id", [D.biz]);
  const c = ok(await post(D.tok, '/campaigns', { name: 'Medida', template_id: D.tpl, segments: ['prospect'], coupon_id: coupon.id, holdout_pct: 0, frequency_days: 0 }));
  ok(await post(D.tok, `/campaigns/${c.id}/launch`));
  const [a1, a2, c1, c2] = custs;
  await t.db.query("UPDATE campaign_messages SET status='holdout' WHERE campaign_id=$1 AND customer_id = ANY($2::uuid[])", [c.id, [c1.id, c2.id]]);
  const log = []; assert.equal(await runCampaigns(t.db, { send: sender(log), now: AM }), 2);
  const [{ started_at }] = await t.db.query('SELECT started_at FROM campaigns WHERE id=$1', [c.id]);
  const venta = async (cust, dias) => { const [s] = await t.db.query("INSERT INTO sales(id,business_id,user_id,total,created_at,branch_id,customer_id) VALUES(gen_random_uuid(),$1,$2,100,$3::timestamptz + make_interval(days => $4::int),$5,$6) RETURNING id", [D.biz, D.uid, started_at, dias, D.branch, cust.id]); return s.id; };
  const s1 = await venta(a1, 2); await venta(a2, 3);
  await venta(c1, 9);   // compró, pero fuera de la ventana de 7 días: no cuenta
  await t.db.query("INSERT INTO coupon_redemptions(business_id,coupon_id,customer_id,sale_id,amount,created_at) VALUES($1,$2,$3,$4,10,$5::timestamptz + interval '2 days')", [D.biz, coupon.id, a1.id, s1, started_at]);
  const msg = await msgByPhone(c.id, a2.phone);
  await hook(change({ statuses: [{ id: msg.provider_id, status: 'delivered' }, { id: (await msgByPhone(c.id, a1.phone)).provider_id, status: 'read' }] }));
  await hook(change({ messages: [{ from: '52' + a2.phone, text: { body: 'baja' }, context: { id: msg.provider_id } }] }));
  const d = ok(await t.call(D.tok, 'GET', `/campaigns/${c.id}`)); const s = d.stats;
  assert.deepEqual({ n: s.messaged.n, returned: s.messaged.returned, rate: s.messaged.rate }, { n: 2, returned: 2, rate: 100 });
  assert.deepEqual({ n: s.control.n, returned: s.control.returned, rate: s.control.rate }, { n: 2, returned: 0, rate: 0 });
  assert.equal(s.lift_points, 100); assert.equal(s.reliable, false, 'con 2 y 2 personas la diferencia puede ser casualidad');
  assert.equal(s.window_closed, false); assert.equal(s.attribution_days, 7);
  assert.deepEqual({ uses: s.coupon.uses, discount: s.coupon.discount }, { uses: 1, discount: 10 });
  assert.equal(s.opt_outs, 1); assert.equal(s.replied, 1); assert.equal(s.sent, 2); assert.equal(s.holdout, 2); assert.equal(s.total, 2, 'el control no cuenta como enviado');
  assert.equal(s.delivered, 2); assert.equal(s.read, 1);
  assert.equal((await t.db.query("SELECT consent_marketing FROM customers WHERE id=$1", [a2.id]))[0].consent_marketing, false);
  await t.db.query("UPDATE campaigns SET started_at = started_at - interval '10 days' WHERE id=$1", [c.id]);
  await t.db.query("UPDATE sales SET created_at = created_at - interval '10 days' WHERE business_id=$1", [D.biz]);
  assert.equal(ok(await t.call(D.tok, 'GET', `/campaigns/${c.id}`)).stats.window_closed, true);
  const lista = ok(await t.call(D.tok, 'GET', '/campaigns')); assert.equal(lista[0].sent, 2); assert.equal(lista[0].coupon, 'MED10');
});

test('22. aislamiento entre negocios e invariantes (nadie recibe sin permiso, el control no se toca, nada se manda dos veces)', async () => {
  assert.deepEqual((await t.call(CAP.tok, 'GET', '/whatsapp/templates')).body.map((x) => x.id).filter((i) => i === ids.marketing.template), []);
  const mine = (await t.call(CAP.tok, 'GET', '/campaigns')).body; assert.ok(mine.every((c) => c.id !== camp1.id));
  assert.equal((await t.call(CAP.tok, 'GET', `/campaigns/${camp1.id}`)).status, 404);
  assert.equal((await t.call(CAP.tok, 'GET', `/campaigns/${camp1.id}/preview`)).status, 404);
  assert.equal((await post(CAP.tok, `/campaigns/${camp1.id}/launch`)).status, 404);
  assert.equal((await post(CAP.tok, `/campaigns/${camp1.id}/cancel`)).status, 404);
  assert.equal((await t.call(CAP.tok, 'PATCH', `/whatsapp/templates/${ids.marketing.template}`, { status: 'rejected' })).status, 404);
  assert.equal((await post(CAP.tok, `/whatsapp/templates/${ids.marketing.template}/test`)).status, 404);
  assert.equal((await post(CAP.tok, '/campaigns', { name: 'Robo', template_id: ids.marketing.template, segments: ['prospect'] })).status, 404, 'no usa plantillas ajenas');
  assert.equal((await post(CAP.tok, '/campaigns', { name: 'Robo 2', template_id: CAP.tpl, coupon_id: ids.marketing.coupon, segments: ['prospect'] })).status, 404, 'no usa cupones ajenos');
  assert.equal((await t.call(CAP.tok, 'GET', '/campaigns/settings')).body.daily_cap, 100000, 'cada negocio tiene sus propios ajustes');
  assert.equal((await t.call(owner, 'GET', '/campaigns/settings')).body.daily_cap, 250);
  // Invariantes sobre TODO lo que pasó en este archivo
  assert.deepEqual(await t.db.query('SELECT campaign_id, customer_id FROM campaign_messages GROUP BY 1,2 HAVING count(*) > 1'), [], 'nadie recibe dos veces en una campaña');
  assert.deepEqual(await t.db.query("SELECT id FROM campaign_messages WHERE status='holdout' AND (sent_at IS NOT NULL OR provider_id IS NOT NULL)"), [], 'el control no se toca');
  assert.deepEqual(await t.db.query("SELECT m.id FROM campaign_messages m JOIN customers c ON c.id=m.customer_id WHERE m.status IN ('sent','delivered','read') AND c.erased_at IS NOT NULL AND c.erased_at < m.sent_at"), [], 'nadie eliminado recibe');
  assert.deepEqual(await t.db.query("SELECT m.id FROM campaign_messages m JOIN campaigns c ON c.id=m.campaign_id WHERE m.business_id <> c.business_id"), [], 'cada mensaje pertenece al negocio de su campaña');
  assert.deepEqual(await t.db.query("SELECT m.id FROM campaign_messages m JOIN customers c ON c.id=m.customer_id WHERE m.business_id <> c.business_id"), []);
});

// ---------- C1 · El reclamo respeta LIMIT ----------
test('C1. reclamar mensajes: pide 5 de 20 y recibe exactamente 5; tres procesos a la vez no se pisan', async () => {
  const { cid } = await launchNew(M, 20, { tag: 'Reclamo' });
  const cinco = await claimMessages(t.db, cid, 5); assert.equal(cinco.length, 5);
  assert.deepEqual(await counts(cid), { queued: 15, sending: 5 });
  await t.db.query("UPDATE campaign_messages SET status='queued', locked_until=NULL WHERE campaign_id=$1", [cid]);
  const lotes = await Promise.all([1, 2, 3].map(() => claimMessages(t.db, cid, 5)));
  const todos = lotes.flat().map((r) => r.id);
  assert.ok(lotes.every((l) => l.length === 5), lotes.map((l) => l.length).join());
  assert.equal(new Set(todos).size, 15, 'ningún mensaje se entregó dos veces');
  assert.deepEqual(await counts(cid), { queued: 5, sending: 15 });
  assert.equal((await claimMessages(t.db, cid, 0)).length, 0);
  await t.db.query("UPDATE campaign_messages SET status='skipped', locked_until=NULL WHERE campaign_id=$1", [cid]);
});

test('C1. cola de eventos: LIMIT se respeta y tres procesos a la vez no se llevan el mismo evento', async () => {
  await runOnce(t.db, { '*': async () => {} }, { limit: 10000 });   // vacía lo que hubiera
  await t.db.tx(async (tx) => { for (let i = 0; i < 20; i++) await emit(tx, ids.business, 'prueba.claim', { i }); });
  const cinco = await claim(t.db, { limit: 5 }); assert.equal(cinco.length, 5);
  assert.ok(cinco.every((e) => e.attempts === 1));
  const lotes = await Promise.all([1, 2, 3].map(() => claim(t.db, { limit: 5 })));
  assert.ok(lotes.every((l) => l.length === 5), lotes.map((l) => l.length).join());
  assert.equal(new Set([...cinco, ...lotes.flat()].map((e) => e.id)).size, 20);
  assert.equal((await claim(t.db, { limit: 5 })).length, 0, 'ya no queda nada libre');
  assert.equal((await claim(t.db, { limit: 5, leaseSec: 60 })).length, 0);
  await t.db.query("UPDATE outbox_events SET processed_at=now() WHERE type='prueba.claim'");
});
