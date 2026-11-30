// Reglas de CRM y lealtad: segmentos explicables, cupones, reparto de descuentos y puntos/sellos.
import { money } from './whatsapp.js';

const fail = (status, message, code) => Object.assign(new Error(message), { status, code: code || 'bad_request' });
export const round2 = (n) => Math.round(n * 100) / 100;
const TZ = "'America/Mexico_City'";

// ---------- Segmentos (reglas simples y visibles, no una caja negra) ----------
export const RULES = { newDays: 30, frequentCount: 3, frequentWindowDays: 60, atRiskMinDays: 21, atRiskFactor: 2, lostDays: 120 };
export const SEGMENTS = { new: 'Nuevos', frequent: 'Frecuentes', occasional: 'Ocasionales', at_risk: 'En riesgo de perderse', lost: 'Perdidos', prospect: 'Sin compras' };
export function segment(s, r = RULES) {
  const d = (n) => `${n} día${n === 1 ? '' : 's'}`;
  if (!s.purchases) return { key: 'prospect', why: 'Todavía no tiene compras.' };
  if (s.lastDays > r.lostDays) return { key: 'lost', why: `Su última compra fue hace ${d(s.lastDays)}.` };
  if (s.purchases >= 2 && s.lastDays > Math.max(r.atRiskMinDays, r.atRiskFactor * s.avgGap)) {
    return { key: 'at_risk', why: `Suele comprar cada ${Math.round(s.avgGap)} días y ya van ${d(s.lastDays)} sin venir.` };
  }
  if (s.firstDays <= r.newDays && s.purchases <= 2) return { key: 'new', why: `Su primera compra fue hace ${d(s.firstDays)}.` };
  if (s.recent60 >= r.frequentCount) return { key: 'frequent', why: `Compró ${s.recent60} veces en los últimos ${r.frequentWindowDays} días.` };
  return { key: 'occasional', why: `Compra de vez en cuando: ${s.purchases} compra${s.purchases === 1 ? '' : 's'}, la última hace ${d(s.lastDays)}.` };
}

// Reparte un descuento entre los renglones de una venta, centavo por centavo (la suma siempre es exacta).
export function allocate(amounts, discount) {
  const c = amounts.map((a) => Math.round(a * 100)), T = c.reduce((a, b) => a + b, 0), D = Math.min(Math.round(discount * 100), T);
  if (!(D > 0)) return c.map(() => 0);
  const base = c.map((x) => Math.floor((D * x) / T));
  let rest = D - base.reduce((a, b) => a + b, 0);
  const order = c.map((_, i) => i).sort((i, j) => ((D * c[j]) % T) - ((D * c[i]) % T) || c[j] - c[i]);
  for (const i of order) { if (rest <= 0) break; if (base[i] < c[i]) { base[i]++; rest--; } }
  return base.map((x) => x / 100);
}

// ---------- Puntos / sellos ----------
export const DEFAULTS = { mode: 'points', pesos_per_point: 10, min_purchase: 0, reward_cost: 100, reward_value: 50, reward_days: 30 };
export async function loyaltyEnabled(t, biz) {
  return (await t.query("SELECT 1 FROM business_modules WHERE business_id=$1 AND module='loyalty' AND enabled", [biz])).length > 0;
}
export async function settings(t, biz) {
  const [s] = await t.query('SELECT mode, pesos_per_point::float8 pesos_per_point, min_purchase::float8 min_purchase, reward_cost, reward_value::float8 reward_value, reward_days FROM loyalty_settings WHERE business_id=$1', [biz]);
  return s ? { configured: true, ...s } : { configured: false, ...DEFAULTS };
}
export const pointsBalance = async (t, cid) => (await t.query('SELECT COALESCE(SUM(points),0)::int b FROM loyalty_ledger WHERE customer_id=$1', [cid]))[0].b;
export async function earnPoints(t, { biz, customerId, saleId, total, userId }) {
  const s = await settings(t, biz);
  const pts = s.mode === 'stamps' ? (total >= s.min_purchase ? 1 : 0) : Math.floor(total / s.pesos_per_point);
  if (pts <= 0) return 0;
  await t.query("INSERT INTO loyalty_ledger(business_id,customer_id,kind,points,sale_id,user_id) VALUES($1,$2,'earn',$3,$4,$5)", [biz, customerId, pts, saleId, userId || null]);
  return pts;
}

// ---------- Cupones ----------
// Valida y calcula el descuento. Con lock bloquea el cupón: dos ventas simultáneas no pueden gastar el mismo último uso.
export async function applyCoupon(t, { biz, code, customerId, hasPhone, subtotal, lock = true }) {
  const [cp] = await t.query(
    `SELECT id, code, kind, value::float8 value, min_purchase::float8 min_purchase, max_uses, per_customer, customer_id,
            (valid_from IS NOT NULL AND valid_from > (now() AT TIME ZONE ${TZ})::date) not_yet,
            (valid_to IS NOT NULL AND valid_to < (now() AT TIME ZONE ${TZ})::date) expired
     FROM coupons WHERE business_id=$1 AND upper(code)=upper($2) AND active ${lock ? 'FOR UPDATE' : ''}`, [biz, String(code).trim()]);
  if (!cp) throw fail(400, 'Ese cupón no existe o ya no está activo.', 'coupon_invalid');
  if (cp.not_yet) throw fail(400, 'Ese cupón todavía no es válido.', 'coupon_invalid');
  if (cp.expired) throw fail(400, 'Ese cupón ya venció.', 'coupon_invalid');
  if (!hasPhone) throw fail(400, 'Para usar un cupón necesitamos el teléfono del cliente.', 'coupon_invalid');
  if (cp.customer_id && cp.customer_id !== customerId) throw fail(400, 'Ese cupón es para otra persona.', 'coupon_invalid');
  if (subtotal < cp.min_purchase) throw fail(400, `Ese cupón aplica en compras de al menos ${money(cp.min_purchase)}.`, 'coupon_invalid');
  const [u] = await t.query('SELECT count(*)::int total, count(*) FILTER (WHERE customer_id = $2)::int mine FROM coupon_redemptions WHERE coupon_id=$1 AND reverted_at IS NULL', [cp.id, customerId]);
  if (cp.max_uses && u.total >= cp.max_uses) throw fail(400, 'Ese cupón ya alcanzó su límite de usos.', 'coupon_invalid');
  if (customerId && u.mine >= cp.per_customer) throw fail(400, 'Ya usaste ese cupón.', 'coupon_invalid');
  const discount = cp.kind === 'percent' ? round2((subtotal * cp.value) / 100) : Math.min(cp.value, subtotal);
  return { coupon: { id: cp.id, code: cp.code, kind: cp.kind, value: cp.value }, discount: round2(Math.min(discount, subtotal)) };
}
export const redeemCoupon = (t, { biz, couponId, customerId, saleId = null, orderId = null, amount }) =>
  t.query('INSERT INTO coupon_redemptions(business_id,coupon_id,customer_id,sale_id,order_id,amount) VALUES($1,$2,$3,$4,$5,$6)', [biz, couponId, customerId, saleId, orderId, amount]);
