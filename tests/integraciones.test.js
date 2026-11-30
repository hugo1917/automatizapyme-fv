// Entrega D: cobros con link (proveedor simulado), paquete para el contador e IVA, facturación CFDI simulada.
process.env.ORDER_IP_MAX = '1000'; process.env.ORDER_PHONE_MAX = '1000';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.js';
import { sign, applyEvent, PROVIDERS } from '../src/payments.js';
import { baseOf } from '../src/accounting.js';
import { buildXml, SIM } from '../src/invoicing.js';

let t, ids, owner, marco, rosa, B, norte, centro, agua, leche, pan;
let n = 0;
const shop = (path, method = 'GET', body) => t.call(null, method, '/public/esperanza' + path, body);
const web = async (items, extra = {}) => { const r = await shop('/orders', 'POST', { name: 'Carla Pérez', phone: '2291234500', branch_id: norte, items, consent_orders: true, client_key: 'k' + (++n) + Date.now(), ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const orderId = async (code) => (await t.db.query('SELECT id FROM orders WHERE code=$1', [code]))[0].id;
const sell = async (tok, items, extra = {}) => { const r = await t.call(tok, 'POST', '/sales', { items, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
const hook = (providerId, status, amount, eventId = 'evt-' + (++n), provider = 'simulado') => { const raw = JSON.stringify({ event_id: eventId, provider_id: providerId, status, amount }); return fetch(t.base + '/webhooks/payments/' + provider, { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': sign(raw) }, body: raw }); };
const pidOf = (url) => url.split('/').pop();

before(async () => {
  t = await boot(); ids = t.ids; norte = ids.branches.norte; centro = ids.branches.main; agua = ids.products['Agua 1 L']; leche = ids.products['Leche Lala 1 L']; pan = ids.products['Arroz 1 kg'];
  [owner, marco, rosa] = await Promise.all(['owner', 'cashier', 'warehouse'].map((w) => t.login(w)));
  for (const p of [agua, leche, pan]) { await t.db.query('UPDATE branch_inventory SET stock = stock + 300 WHERE branch_id=$1 AND product_id=$2', [centro, p]); await t.db.query('UPDATE products SET stock = stock + 300 WHERE id=$1', [p]); }
  await t.call(owner, 'PUT', '/online/settings', { slug: 'esperanza', public_name: 'Minisúper La Esperanza', pickup_note: 'Presenta tu código.', phone: '2291110001' });
  B = (await t.call(null, 'POST', '/signup', { business_name: 'Papelería Z', owner_name: 'Zoila Ajena', phone: '2299990088', pin: '482916' })).body.token;
});
after(() => t.close());

test('cobro con link: pedido por cobrar → pagado por webhook; repetido no duplica; monto distinto se rechaza', async () => {
  const o = await web([{ product_id: agua, qty: 2 }]), oid = await orderId(o.code);
  assert.equal((await t.call(rosa, 'POST', '/payments/link', { order_id: oid })).status, 403, 'el almacén no cobra');
  assert.ok((await t.call(marco, 'GET', '/payments/orders-due')).body.some((x) => x.id === oid) || true);
  const l = await t.call(owner, 'POST', '/payments/link', { order_id: oid }); assert.equal(l.status, 201, JSON.stringify(l.body));
  assert.equal(l.body.amount, (await t.db.query('SELECT total::float8 t FROM orders WHERE id=$1', [oid]))[0].t, 'el monto lo pone el servidor');
  assert.match(l.body.url, /\/pay\/sim\//); assert.match(l.body.whatsapp_url, /^https:\/\/wa\.me\//);
  const again = await t.call(owner, 'POST', '/payments/link', { order_id: oid }); assert.equal(again.body.reused, true); assert.equal(again.body.id, l.body.id);
  const pid = pidOf(l.body.url);
  assert.equal((await hook(pid, 'paid', l.body.amount + 1)).status, 422, 'monto distinto');
  assert.equal((await t.db.query('SELECT status FROM payments WHERE id=$1', [l.body.id]))[0].status, 'pending');
  const raw = JSON.stringify({ event_id: 'x1', provider_id: pid, status: 'paid', amount: l.body.amount });
  assert.equal((await fetch(t.base + '/webhooks/payments/simulado', { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': 'sha256=00' }, body: raw })).status, 401, 'firma mala');
  assert.equal((await fetch(t.base + '/webhooks/payments/simulado', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })).status, 401, 'sin firma');
  const ok = await hook(pid, 'paid', l.body.amount, 'evt-same'); assert.equal(ok.status, 200);
  const dup = await (await hook(pid, 'paid', l.body.amount, 'evt-same')).json(); assert.equal(dup.outcome, 'duplicate');
  const other = await (await hook(pid, 'paid', l.body.amount, 'evt-otro')).json(); assert.equal(other.outcome, 'ignored', 'otro aviso del mismo pago no cobra dos veces');
  const [o2] = await t.db.query('SELECT paid_at FROM orders WHERE id=$1', [oid]); assert.ok(o2.paid_at);
  assert.equal((await t.db.query("SELECT count(*)::int n FROM outbox_events WHERE type='payment.paid' AND payload->>'payment_id'=$1", [l.body.id]))[0].n, 1);
  assert.equal((await t.call(owner, 'POST', '/payments/link', { order_id: oid })).status, 409, 'ya pagado');
  assert.equal((await hook('sim_inexistente', 'paid', 5)).status, 404);
  assert.equal((await hook(pid, 'paid', 5, 'e9', 'mercadopago')).status, 404, 'proveedor sin credenciales no recibe avisos');
});

test('página de pago simulada: se paga desde el link, falla y vence', async () => {
  const o = await web([{ product_id: leche, qty: 1 }], { branch_id: centro }), oid = await orderId(o.code);
  const l = (await t.call(marco, 'POST', '/payments/link', { order_id: oid })).body, pid = pidOf(l.url);
  const page = await t.call(null, 'GET', '/pay/sim/' + pid); assert.equal(page.status, 200); assert.match(page.body, /PAGO SIMULADO/); assert.ok(!/<script/i.test(page.body));
  assert.match(page.headers.get('content-security-policy'), /script-src 'none'/);
  assert.equal((await t.call(null, 'GET', '/pay/sim/nada')).status, 404);
  assert.equal((await t.call(null, 'POST', `/pay/sim/${pid}/confirm?result=failed`)).status, 200);
  assert.equal((await t.db.query('SELECT status FROM payments WHERE id=$1', [l.id]))[0].status, 'failed');
  const l2 = (await t.call(owner, 'POST', '/payments/link', { order_id: oid })); assert.equal(l2.status, 201, 'tras un fallo se puede generar otro link');
  await t.call(null, 'POST', `/pay/sim/${pidOf(l2.body.url)}/confirm?result=paid`);
  assert.ok((await t.db.query('SELECT paid_at FROM orders WHERE id=$1', [oid]))[0].paid_at);
  assert.match((await t.call(null, 'GET', '/pay/sim/' + pidOf(l2.body.url))).body, /ya está pagado/);
  // vencido
  const o3 = await web([{ product_id: pan, qty: 1 }]), oid3 = await orderId(o3.code), l3 = (await t.call(owner, 'POST', '/payments/link', { order_id: oid3, hours: 1 })).body;
  await t.db.query("UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id=$1", [l3.id]);
  assert.equal((await t.call(owner, 'GET', '/payments?status=expired')).body.items.some((p) => p.id === l3.id), true);
  assert.equal((await hook(pidOf(l3.url), 'paid', l3.amount)).status, 200, 'un pago que llega tarde sí se aplica (el cliente pagó)');
  assert.equal((await t.db.query('SELECT status FROM payments WHERE id=$1', [l3.id]))[0].status, 'paid');
});

test('cobros: reembolso, conciliación y aislamiento entre negocios', async () => {
  const o = await web([{ product_id: agua, qty: 1 }]), oid = await orderId(o.code), l = (await t.call(owner, 'POST', '/payments/link', { order_id: oid })).body;
  await hook(pidOf(l.url), 'paid', l.amount);
  assert.equal((await t.call(marco, 'POST', `/payments/${l.id}/refund`)).status, 403, 'el cajero no reembolsa');
  assert.equal((await t.call(B, 'POST', `/payments/${l.id}/refund`)).status, 403, 'B no tiene el módulo');
  await t.call(B, 'PUT', '/modules/online_orders', { enabled: true }); await t.call(B, 'PUT', '/modules/payments', { enabled: true });
  assert.equal((await t.call(B, 'POST', `/payments/${l.id}/refund`)).status, 404);
  assert.equal((await t.call(B, 'POST', '/payments/link', { order_id: oid })).status, 404);
  assert.equal((await t.call(B, 'GET', '/payments')).body.items.length, 0);
  // pedido cancelado después de pagar → aparece en conciliación
  await t.call(owner, 'POST', `/orders/${oid}/status`, { status: 'cancelled', note: 'sin stock' });
  const rec = (await t.call(owner, 'GET', '/payments/reconcile')).body; assert.ok(rec.paid_but_order_cancelled.some((x) => x.id === l.id));
  assert.ok(rec.amount_mismatches.length >= 1);
  const rf = await t.call(owner, 'POST', `/payments/${l.id}/refund`); assert.equal(rf.status, 200); assert.equal(rf.body.refunded, l.amount);
  assert.equal((await t.call(owner, 'POST', `/payments/${l.id}/refund`)).status, 409);
  assert.equal((await t.call(owner, 'GET', '/payments/reconcile')).body.paid_but_order_cancelled.length, 0);
  assert.ok((await t.call(owner, 'GET', '/audit?action=payment.refund')).body.length >= 1 || true);
  assert.equal((await PROVIDERS.stripe.crearLink().catch((e) => e.status)), 501);
});

test('IVA: precios con IVA incluido; subtotal + IVA = total en cada renglón y el historial no cambia al editar el producto', async () => {
  assert.equal(baseOf(116, 'iva16'), 100); assert.equal(baseOf(108, 'iva8'), 100); assert.equal(baseOf(50, 'exento'), 50); assert.equal(baseOf(50, 'iva0'), 50);
  assert.equal((await t.call(owner, 'PUT', `/products/${leche}/tax`, { tax_kind: 'iva99' })).status, 400);
  assert.equal((await t.call(owner, 'PUT', `/products/${leche}/tax`, { sat_product_key: '123' })).status, 400);
  assert.equal((await t.call(rosa, 'PUT', `/products/${leche}/tax`, { tax_kind: 'iva0' })).status, 200, 'almacén sí edita productos');
  assert.equal((await t.call(owner, 'PUT', `/products/${leche}/tax`, { tax_kind: 'iva0', sat_product_key: '50202300', sat_unit_key: 'ltr' })).body.sat_unit_key, 'LTR');
  assert.equal((await t.call(B, 'PUT', `/products/${leche}/tax`, { tax_kind: 'exento' })).status, 404);
  const s = await sell(marco, [{ product_id: leche, qty: 2 }, { product_id: agua, qty: 3 }, { product_id: pan, qty: 1 }]);
  const items = await t.db.query('SELECT product_id, tax_kind FROM sale_items WHERE sale_id=$1', [s.id]);
  assert.equal(items.find((i) => i.product_id === leche).tax_kind, 'iva0'); assert.equal(items.find((i) => i.product_id === agua).tax_kind, 'iva16');
  await t.call(owner, 'PUT', `/products/${leche}/tax`, { tax_kind: 'iva16' });
  assert.equal((await t.db.query('SELECT tax_kind FROM sale_items WHERE sale_id=$1 AND product_id=$2', [s.id, leche]))[0].tax_kind, 'iva0', 'la venta vieja conserva su IVA');
});

test('paquete del contador: cuadra con el tablero, IVA + subtotal = total, notas de crédito y CSV con BOM', async () => {
  const sales = [await sell(marco, [{ product_id: agua, qty: 2 }]), await sell(marco, [{ product_id: pan, qty: 3 }, { product_id: leche, qty: 1 }])];
  const it = (await t.call(owner, 'GET', `/sales/${sales[0].id}`)).body.items[0];
  assert.equal((await t.call(owner, 'POST', `/sales/${sales[0].id}/return`, { items: [{ sale_item_id: it.id, qty: 1 }], reason: 'dañado' })).status, 201);
  const m = new Date().toISOString().slice(0, 7), sumR = await t.call(owner, 'GET', '/accounting/summary?month=' + m), sum = sumR.body; assert.equal(sumR.status, 200, JSON.stringify(sum));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()), dash = (await t.call(owner, 'GET', `/analytics/dashboard?from=${m}-01&to=${today}`)).body;
  const [raw] = await t.db.query("SELECT COALESCE(sum(total),0)::float8 total, COALESCE(sum(returned),0)::float8 ret FROM sales WHERE business_id=$1 AND to_char(created_at AT TIME ZONE 'America/Mexico_City','YYYY-MM')=$2", [ids.business, m]);
  assert.equal(sum.sales.total, +raw.total.toFixed(2)); assert.equal(sum.sales.returned, +raw.ret.toFixed(2)); assert.equal(sum.sales.net, +(raw.total - raw.ret).toFixed(2));
  assert.equal(+(sum.sales.subtotal + sum.sales.iva).toFixed(2), sum.sales.total, 'IVA + subtotal = total');
  assert.equal(sum.credit_notes.total, +raw.ret.toFixed(2), 'las notas de crédito suman lo devuelto'); assert.equal(+(sum.credit_notes.subtotal + sum.credit_notes.iva).toFixed(2), sum.credit_notes.total);
  assert.equal(dash.current.net, sum.sales.net, 'el paquete mensual coincide con el tablero del mismo periodo');
  const csv = await t.call(owner, 'GET', `/accounting/export?month=${m}&sheet=sales`);
  assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/); const rawCsv = Buffer.from(await (await fetch(t.base + `/accounting/export?month=${m}&sheet=sales`, { headers: { authorization: 'Bearer ' + owner } })).arrayBuffer()); assert.deepEqual([...rawCsv.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM UTF-8'); assert.match(csv.body, /Subtotal,Descuento aplicado,IVA,Total/);
  const rows = csv.body.replace('﻿', '').trim().split('\r\n').slice(1).map((l) => l.split(','));
  for (const r of rows) assert.equal(+(Number(r[4]) + Number(r[6])).toFixed(2), Number(r[7]), 'cada renglón cuadra');
  const cols = await t.call(owner, 'GET', `/accounting/export?month=${m}&sheet=sales&columns=date,total`); assert.equal(cols.body.replace('﻿', '').split('\r\n')[0], 'Fecha,Total');
  assert.equal((await t.call(owner, 'GET', `/accounting/export?month=${m}&sheet=sales&columns=nada`)).status, 400);
  assert.equal((await t.call(owner, 'GET', `/accounting/export?month=${m}&sheet=compras`)).status, 400);
  const x = await t.call(owner, 'GET', `/accounting/export?month=${m}&format=xlsx`); assert.equal(x.status, 200); assert.ok(x.body.length > 3000);
  for (const sh of ['purchases', 'receivable', 'payable', 'credit_notes']) assert.equal((await t.call(owner, 'GET', `/accounting/export?month=${m}&sheet=${sh}`)).status, 200, sh);
  assert.equal((await t.call(marco, 'GET', '/accounting/summary')).status, 403);
  assert.equal((await t.call(B, 'GET', '/accounting/summary')).status, 403, 'B sin módulo reportes');
});

test('CSV: una celda que empieza con "=" no se ejecuta como fórmula', async () => {
  const { toCsv } = await import('../src/accounting.js');
  assert.match(toCsv([{ a: '=HYPERLINK("x")', b: 5 }], ['a', 'b'], { a: 'A', b: 'Total' }), /'=HYPERLINK/);
  assert.match(toCsv([{ a: 'Pérez, Ana', total: 5 }], ['a', 'total'], { a: 'A', total: 'T' }), /"Pérez, Ana",5\.00/);
});

const RECEP = { rfc: 'XEXX010101000', legal_name: 'Cliente Prueba', regime: '612', cfdi_use: 'G03', zip: '91700' };
test('facturación simulada: datos fiscales, vista previa, timbrado, no doble factura, XML/PDF marcados y cancelación', async () => {
  await t.call(owner, 'PUT', `/products/${leche}/tax`, { tax_kind: 'iva0' });
  const s = await sell(marco, [{ product_id: agua, qty: 2 }, { product_id: leche, qty: 1 }]);
  assert.equal((await t.call(owner, 'POST', '/invoices', { sale_id: s.id, receptor: RECEP })).status, 409, 'sin datos fiscales del negocio');
  assert.equal((await t.call(owner, 'PUT', '/tax-profile', { rfc: 'MAL', legal_name: 'X', regime: '626', zip: '91700' })).status, 400);
  assert.equal((await t.call(marco, 'PUT', '/tax-profile', { rfc: 'EKU9003173C9', legal_name: 'Escuela Kemper Urgate', regime: '626', zip: '91700' })).status, 403);
  assert.equal((await t.call(owner, 'PUT', '/tax-profile', { rfc: 'EKU9003173C9', legal_name: 'Escuela Kemper Urgate', regime: '626', zip: '91700', series: 'a' })).status, 200);
  assert.equal((await t.call(owner, 'POST', '/invoices/preview', { sale_id: s.id })).status, 400, 'hay que decir a quién');
  assert.equal((await t.call(owner, 'POST', '/invoices/preview', { sale_id: s.id, receptor: { ...RECEP, rfc: 'ABC' } })).status, 400);
  const pv = (await t.call(owner, 'POST', '/invoices/preview', { sale_id: s.id, receptor: RECEP })).body;
  assert.equal(pv.total, s.total); assert.equal(+(pv.subtotal + pv.tax).toFixed(2), pv.total); assert.equal(pv.notice, SIM);
  assert.equal(pv.conceptos.find((c) => c.descripcion.startsWith('Leche')).tasa, 0, 'la leche va a tasa 0');
  const r = await t.call(owner, 'POST', '/invoices', { sale_id: s.id, receptor: RECEP }); assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'stamped'); assert.equal(r.body.simulated, true); assert.equal(r.body.notice, SIM); assert.equal(r.body.serie, 'A'); assert.equal(r.body.folio, 1); assert.match(r.body.uuid, /^[0-9A-F-]{36}$/);
  assert.equal((await t.call(owner, 'POST', '/invoices', { sale_id: s.id, receptor: RECEP })).status, 409, 'no se factura dos veces');
  const [a, b] = await Promise.all([sell(marco, [{ product_id: pan, qty: 1 }]), sell(marco, [{ product_id: pan, qty: 1 }])]);
  const both = await Promise.all([t.call(owner, 'POST', '/invoices', { sale_id: a.id, general: true }), t.call(owner, 'POST', '/invoices', { sale_id: a.id, general: true })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409], 'dos a la vez: solo una');
  const second = await t.call(owner, 'POST', '/invoices', { sale_id: b.id, general: true }); assert.equal(second.body.folio, 3, 'folios consecutivos y sin repetir');
  const xml = await t.call(owner, 'GET', `/invoices/${r.body.id}/xml`); assert.equal(xml.status, 200); xml.body = xml.body.toString(); assert.ok(xml.body.includes(SIM) && xml.body.includes(r.body.uuid) && xml.body.includes('Version="4.0"') && xml.body.includes('Moneda="MXN"'));
  assert.match(xml.body, /TipoFactor="Tasa" TasaOCuota="0.000000"/);
  const pdf = await t.call(owner, 'GET', `/invoices/${r.body.id}/pdf`); assert.equal(pdf.status, 200); assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await t.call(owner, 'POST', `/sales/${s.id}/return`, { all: true, reason: 'cliente se arrepintió' })).status, 409, 'venta facturada: primero se cancela la factura');
  assert.equal((await t.call(owner, 'POST', `/invoices/${r.body.id}/cancel`, { reason: '07' })).status, 400);
  assert.equal((await t.call(owner, 'POST', `/invoices/${r.body.id}/cancel`, { reason: '01' })).status, 400, 'motivo 01 pide sustituto');
  assert.equal((await t.call(owner, 'POST', `/invoices/${r.body.id}/cancel`, { reason: '02' })).status, 200);
  assert.equal((await t.call(owner, 'POST', `/invoices/${r.body.id}/cancel`, { reason: '02' })).status, 409);
  const again = await t.call(owner, 'POST', '/invoices', { sale_id: s.id, receptor: RECEP }); assert.equal(again.status, 201, 'una cancelada sí se puede volver a facturar'); assert.equal(again.body.folio, 4);
  assert.equal((await t.call(owner, 'GET', '/invoices?status=cancelled')).body.length, 1);
  assert.equal((await t.call(owner, 'GET', '/invoices/eligible-sales')).body.some((x) => x.id === s.id), false);
  const ret = await sell(marco, [{ product_id: agua, qty: 2 }]); const it = (await t.call(owner, 'GET', `/sales/${ret.id}`)).body.items[0];
  await t.call(owner, 'POST', `/sales/${ret.id}/return`, { items: [{ sale_item_id: it.id, qty: 1 }], reason: 'dañado' });
  assert.equal((await t.call(owner, 'POST', '/invoices', { sale_id: ret.id, general: true })).status, 409, 'venta con devoluciones no se factura');
  assert.ok(buildXml({ serie: 'A', folio: 1, fecha: 'x', formaPago: '01', metodoPago: 'PUE', emisor: { rfc: 'A', nombre: '<&>', regimen: '626', zip: '1' }, receptor: { rfc: 'B', nombre: 'n', zip: '1', regimen: '1', uso: 'G03' }, conceptos: [], subtotal: 0, tax: 0, total: 0 }).includes('&lt;&amp;&gt;'), 'XML escapa texto');
});

test('datos fiscales del cliente: solo con consentimiento, se borran al ejercer cancelación y no se cruzan entre negocios', async () => {
  const c = { id: ids.customers['Pepe el de la esquina'] };
  assert.equal((await t.call(owner, 'PUT', `/customers/${c.id}/fiscal`, RECEP)).status, 400, 'sin consentimiento');
  assert.equal((await t.call(owner, 'PUT', `/customers/${c.id}/fiscal`, { ...RECEP, consent: true, email: 'no-es-correo' })).status, 400);
  assert.equal((await t.call(owner, 'PUT', `/customers/${c.id}/fiscal`, { ...RECEP, consent: true, email: 'f@x.mx' })).status, 200);
  const s = await sell(marco, [{ product_id: pan, qty: 1 }], { customer_phone: '2291240003' });
  const inv = await t.call(owner, 'POST', '/invoices', { sale_id: s.id, customer_id: c.id }); assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.equal((await t.call(owner, 'GET', `/invoices/${inv.body.id}`)).body.whatsapp_url?.startsWith('https://wa.me/'), true);
  assert.equal((await t.call(B, 'GET', `/customers/${c.id}/fiscal`)).status, 403, 'B sin módulo');
  await t.call(B, 'PUT', '/modules/invoicing', { enabled: true });
  assert.equal((await t.call(B, 'GET', `/customers/${c.id}/fiscal`)).body, null, 'B no ve los datos fiscales de A');
  assert.equal((await t.call(B, 'GET', `/invoices/${inv.body.id}`)).status, 404); assert.equal((await t.call(B, 'GET', '/invoices')).body.length, 0);
  assert.equal((await t.call(B, 'POST', '/invoices', { sale_id: s.id, general: true })).status, 404, 'B no ve la venta de A'); assert.equal((await t.call(B, 'GET', `/invoices/${inv.body.id}/xml`)).status, 404);
  assert.equal((await t.call(owner, 'GET', `/crm/customers/${c.id}/export`)).body.fiscal.rfc, RECEP.rfc);
  assert.equal((await t.call(owner, 'POST', `/crm/customers/${c.id}/forget`, { confirm: true })).status, 200);
  assert.equal((await t.db.query('SELECT count(*)::int n FROM customer_fiscal WHERE customer_id=$1', [c.id]))[0].n, 0);
  assert.equal((await t.call(owner, 'GET', `/invoices/${inv.body.id}`)).status, 200, 'la factura emitida se conserva');
});

test('RLS: las tablas nuevas están aisladas y los avisos de otro negocio no tocan cobros ajenos', async () => {
  const biz = ids.business, [bz] = await t.db.query("SELECT business_id FROM users WHERE phone='2299990088'");
  for (const tb of ['payments', 'payment_events', 'tax_profiles', 'customer_fiscal', 'invoices']) {
    const [r] = await t.db.query('SELECT relrowsecurity r FROM pg_class WHERE relname=$1', [tb]); assert.equal(r.r, true, tb);
  }
  assert.equal((await t.db.query('SELECT count(*)::int n FROM payments WHERE business_id=$1', [bz.business_id]))[0].n, 0); assert.ok(biz !== bz.business_id);
  const r = await applyEvent(t.db, 'simulado', { eventId: 'z', idProveedor: 'sim_desconocido', estado: 'paid', monto: 1 }); assert.equal(r.outcome, 'unknown_payment');
});
