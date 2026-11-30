// Reglas del pedido en línea. Todo cambio de estado (y su efecto en inventario, cupones, ventas y puntos) ocurre
// dentro de UNA transacción: o pasa completo o no pasa nada.
import { randomBytes } from 'node:crypto';
import { lockStock, moveStock } from './inventory.js';
import { emit } from './outbox.js';
import { applyCoupon, redeemCoupon, earnPoints, allocate, round2, loyaltyEnabled } from './loyalty.js';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code: code || (status === 404 ? 'not_found' : status === 409 ? 'conflict' : 'bad_request') });

export const NEXT = { new: ['confirmed', 'cancelled'], confirmed: ['preparing', 'ready', 'cancelled'], preparing: ['ready', 'cancelled'], ready: ['delivered', 'cancelled'] };
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // sin 0/O/1/I para dictarlo por teléfono

export const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export function normPhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 13 && d.startsWith('521')) d = d.slice(3); else if (d.length === 12 && d.startsWith('52')) d = d.slice(2);
  return /^\d{10}$/.test(d) ? d : null;
}

async function newCode(t, biz) {
  for (let i = 0; i < 8; i++) {
    let c = ''; for (const x of randomBytes(5)) c += ALPHA[x % ALPHA.length];
    if (!(await t.query('SELECT 1 FROM orders WHERE business_id=$1 AND code=$2', [biz, c])).length) return c;
  }
  throw fail(500, 'No se pudo generar el código del pedido.');
}

// Un cliente por teléfono y negocio. Cada cambio de consentimiento deja evidencia en consent_log; el consentimiento
// solo cambia cuando la persona lo marca (no en pedidos o ventas capturados por el personal).
export async function upsertCustomer(t, biz, c) {
  await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [biz + ':' + c.phone]);
  const logC = (id, kind, value) => t.query('INSERT INTO consent_log(business_id,customer_id,kind,value,source) VALUES($1,$2,$3,$4,$5)', [biz, id, kind, value, c.consentSource || 'web']);
  const [x] = await t.query("SELECT id, consent_orders, consent_marketing FROM customers WHERE business_id=$1 AND erased_at IS NULL AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 10) = $2 ORDER BY created_at LIMIT 1", [biz, c.phone]);
  if (x) {
    if (c.consentOrders !== undefined) {
      const [co, cm] = [!!c.consentOrders, !!c.consentMarketing];
      if (co !== x.consent_orders) await logC(x.id, 'orders', co);
      if (cm !== x.consent_marketing) await logC(x.id, 'marketing', cm);
      await t.query('UPDATE customers SET consent_at = CASE WHEN consent_orders <> $2 OR consent_marketing <> $3 THEN now() ELSE consent_at END, consent_orders=$2, consent_marketing=$3 WHERE id=$1', [x.id, co, cm]);
    }
    return x.id;
  }
  const [n] = await t.query('INSERT INTO customers(business_id,name,phone,source,consent_orders,consent_marketing,consent_at) VALUES($1,$2,$3,$4,$5,$6,now()) RETURNING id',
    [biz, c.name, c.phone, c.source, !!c.consentOrders, !!c.consentMarketing]);
  if (c.consentOrders) await logC(n.id, 'orders', true);
  if (c.consentMarketing) await logC(n.id, 'marketing', true);
  return n.id;
}
export const ensureCustomer = (t, biz, { phone, name }) => upsertCustomer(t, biz, { phone, name, source: 'manual' });

// Precios del servidor (nunca los del cliente). Con checkStock, además valida existencias de la sucursal.
export async function priceLines(t, { biz, branchId, items, onlyOnline, checkStock }) {
  const merged = new Map();
  for (const i of items || []) {
    const qty = Number(i?.qty), pid = String(i?.product_id || '').toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(pid) || !Number.isInteger(qty) || qty < 1 || qty > 50) throw fail(400, 'Revisa tu pedido: cada producto debe llevar una cantidad entre 1 y 50.');
    merged.set(pid, (merged.get(pid) || 0) + qty);
  }
  if (!merged.size || merged.size > 30) throw fail(400, 'Tu pedido debe tener entre 1 y 30 productos distintos.');
  const pids = [...merged.keys()].sort();
  const rows = await t.query(
    `SELECT p.id, p.name, p.price::float8 price, p.cost::float8 cost, COALESCE(bi.stock,0)::int stock
     FROM products p LEFT JOIN branch_inventory bi ON bi.product_id=p.id AND bi.branch_id=$3
     WHERE p.business_id=$1 AND ($4::boolean IS NOT TRUE OR (p.online AND p.active)) AND p.id = ANY($2::uuid[])`, [biz, pids, branchId || null, !!onlyOnline]);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  let total = 0;
  for (const pid of pids) {
    const p = by[pid];
    if (!p) throw fail(404, 'Uno de los productos ya no está disponible.');
    if (checkStock && merged.get(pid) > p.stock) throw fail(409, `Ya no alcanza ${p.name}: quedan ${p.stock}. Ajusta tu pedido.`);
    total += p.price * merged.get(pid);
  }
  return { pids, merged, by, total: round2(total) };
}
export const quote = async (t, o) => (await priceLines(t, { ...o, checkStock: false })).total;

export async function createOrder(t, o) {
  const { biz, branchId, customer, note, source, clientKey, autoConfirm, actor, onlyOnline, couponCode } = o;
  const { pids, merged, by, total: subtotal } = await priceLines(t, { biz, branchId, items: o.items, onlyOnline, checkStock: true });
  const customerId = await upsertCustomer(t, biz, { ...customer, source: source === 'web' ? 'online' : source });
  let discount = 0, coupon = null;
  if (couponCode) ({ coupon, discount } = await applyCoupon(t, { biz, code: couponCode, customerId, hasPhone: true, subtotal }));
  const total = round2(subtotal - discount), per = allocate(pids.map((pid) => by[pid].price * merged.get(pid)), discount);
  const code = await newCode(t, biz), token = randomBytes(16).toString('base64url');
  const [ord] = await t.query(
    `INSERT INTO orders(business_id,branch_id,customer_id,code,public_token,source,customer_name,customer_phone,note,total,client_key,discount,coupon_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id,code,public_token,total::float8 total,discount::float8 discount,branch_id,status`,
    [biz, branchId, customerId, code, token, source, customer.name, customer.phone, note || null, total, clientKey || null, discount, coupon?.id || null]);
  for (const [i, pid] of pids.entries()) await t.query('INSERT INTO order_items(business_id,order_id,product_id,name,qty,price,cost,discount) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [biz, ord.id, pid, by[pid].name, merged.get(pid), by[pid].price, by[pid].cost, per[i]]);
  if (coupon) await redeemCoupon(t, { biz, couponId: coupon.id, customerId, orderId: ord.id, amount: discount });   // se aparta; si se cancela, se libera
  await t.query("INSERT INTO order_events(business_id,order_id,status,user_id) VALUES($1,$2,'new',$3)", [biz, ord.id, actor?.id || null]);
  await emit(t, biz, 'order.created', { order_id: ord.id, code, branch_id: branchId, total, source });
  if (autoConfirm) { await confirmOrder(t, biz, ord, actor); ord.status = 'confirmed'; }
  return ord;
}

// Confirmar = apartar de verdad: descuenta de la sucursal del pedido. Si algo no alcanza, no se confirma.
async function confirmOrder(t, biz, ord, actor) {
  const items = await t.query('SELECT product_id, name, qty FROM order_items WHERE order_id=$1 ORDER BY product_id', [ord.id]);
  for (const i of items) {
    const stock = await lockStock(t, biz, ord.branch_id, i.product_id);
    if (i.qty > stock) throw fail(409, `No alcanza ${i.name}: hay ${stock} y el pedido pide ${i.qty}.`);
  }
  for (const i of items) await moveStock(t, { biz, branchId: ord.branch_id, productId: i.product_id, delta: -i.qty, kind: 'online_order', refType: 'order', refId: ord.id, userId: actor?.id || null });
  await t.query("UPDATE orders SET status='confirmed', stock_discounted=true, updated_at=now() WHERE id=$1", [ord.id]);
  await t.query("INSERT INTO order_events(business_id,order_id,status,user_id) VALUES($1,$2,'confirmed',$3)", [biz, ord.id, actor?.id || null]);
  await emit(t, biz, 'order.status_changed', { order_id: ord.id, status: 'confirmed' });
}

export async function changeStatus(t, { biz, orderId, to, actor, reason, nowIso, canSee }) {
  const [o] = await t.query('SELECT id,branch_id,status,total::float8 total,stock_discounted,customer_id,discount::float8 discount,coupon_id FROM orders WHERE id=$1 AND business_id=$2 FOR UPDATE', [orderId, biz]);
  if (!o) throw fail(404, 'No encontré ese pedido.');
  if (canSee && !(await canSee(o))) throw fail(403, 'Ese pedido es de otra sucursal.', 'forbidden');
  if (!(NEXT[o.status] || []).includes(to)) throw fail(409, o.status === to ? 'El pedido ya está en ese estado.' : `Un pedido “${o.status}” no puede pasar a “${to}”.`);
  if (to === 'confirmed') { await confirmOrder(t, biz, o, actor); return { status: 'confirmed' }; }
  if (to === 'cancelled') {
    if (o.stock_discounted) {
      const items = await t.query('SELECT product_id, qty FROM order_items WHERE order_id=$1 ORDER BY product_id', [o.id]);
      for (const i of items) { await lockStock(t, biz, o.branch_id, i.product_id); await moveStock(t, { biz, branchId: o.branch_id, productId: i.product_id, delta: i.qty, kind: 'online_order_void', refType: 'order', refId: o.id, userId: actor?.id || null }); }
    }
    await t.query('UPDATE coupon_redemptions SET reverted_at=now() WHERE order_id=$1 AND reverted_at IS NULL', [o.id]);   // el cupón vuelve a estar disponible
    await t.query("UPDATE orders SET status='cancelled', stock_discounted=false, cancel_reason=$2, updated_at=now() WHERE id=$1", [o.id, reason ? clean(reason, 200) : null]);
  } else {
    if (to === 'delivered') {   // aquí nace la venta: el stock ya se descontó al confirmar
      const items = await t.query('SELECT product_id,name,qty,price::float8 price,cost::float8 cost,discount::float8 discount FROM order_items WHERE order_id=$1', [o.id]);
      const [s] = await t.query("INSERT INTO sales(business_id,user_id,total,payment_type,created_at,branch_id,order_id,customer_id,discount,coupon_id) VALUES($1,$2,$3,'cash',$4,$5,$6,$7,$8,$9) RETURNING id", [biz, actor.id, o.total, nowIso, o.branch_id, o.id, o.customer_id, o.discount, o.coupon_id]);
      for (const i of items) await t.query('INSERT INTO sale_items(business_id,sale_id,product_id,name,qty,price,cost,discount) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [biz, s.id, i.product_id, i.name, i.qty, i.price, i.cost, i.discount]);
      await t.query('UPDATE coupon_redemptions SET sale_id=$2 WHERE order_id=$1 AND reverted_at IS NULL', [o.id, s.id]);
      if (o.customer_id && (await loyaltyEnabled(t, biz))) await earnPoints(t, { biz, customerId: o.customer_id, saleId: s.id, total: o.total, userId: actor.id });
      await emit(t, biz, 'sale.created', { sale_id: s.id, branch_id: o.branch_id, total: o.total, discount: o.discount, payment: 'cash', source: 'online', customer_id: o.customer_id, items: items.map((i) => ({ product_id: i.product_id, qty: i.qty, price: i.price, cost: i.cost })) });
    }
    await t.query('UPDATE orders SET status=$2, updated_at=now() WHERE id=$1', [o.id, to]);
  }
  await t.query('INSERT INTO order_events(business_id,order_id,status,user_id,note) VALUES($1,$2,$3,$4,$5)', [biz, o.id, to, actor?.id || null, reason ? clean(reason, 200) : null]);
  await emit(t, biz, 'order.status_changed', { order_id: o.id, status: to });
  return { status: to };
}
