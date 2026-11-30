// Baja rotación y sugerencias de precio (F5c). Todo es una SUGERENCIA: nunca se aplica solo; "Aplicar" deja bitácora.
import { round2 } from './loyalty.js';
import { catchUp, todayMx } from './analytics.js';

export const DEFAULT_MARGIN = 20;
const priceUp = (cost, margin) => Math.ceil(cost / (1 - margin / 100));   // sube al peso entero: precios limpios

// Regresión log-log con intervalo de confianza del 95% sobre la pendiente (elasticidad).
export function elasticity(points) {   // [{price, qty}] semanales
  const pts = points.filter((p) => p.price > 0 && p.qty > 0), n = pts.length;
  const distinct = new Set(pts.map((p) => round2(p.price))).size;
  if (n < 8 || distinct < 3) return { ok: false, reason: 'pocas semanas o poca variación de precio', n, distinct };
  const x = pts.map((p) => Math.log(p.price)), y = pts.map((p) => Math.log(p.qty)), mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n;
  const sxx = x.reduce((a, v) => a + (v - mx) ** 2, 0), sxy = x.reduce((a, v, i) => a + (v - mx) * (y[i] - my), 0);
  if (sxx < 1e-9) return { ok: false, reason: 'el precio casi no cambió', n, distinct };
  const b = sxy / sxx, a = my - b * mx, sse = y.reduce((s, v, i) => s + (v - (a + b * x[i])) ** 2, 0), se = Math.sqrt(sse / (n - 2) / sxx);
  const T = { 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228, 11: 2.201, 12: 2.179 }, t = n - 2 <= 12 ? T[n - 2] || 2.5 : n - 2 <= 30 ? 2.05 : 1.97;
  return { ok: true, n, distinct, elasticity: b, lo: b - t * se, hi: b + t * se, significant: b - t * se > 0 === false && b + t * se < 0 };
}

export async function slowMovers(db, biz, { days = 60, now = new Date() } = {}) {
  await catchUp(db, biz);
  const today = todayMx(now);
  const rows = await db.query(`SELECT p.id product_id, p.name, p.cost::float8 cost, p.price::float8 price, COALESCE(sum(bi.stock),0)::int stock,
      (SELECT max(l.sale_date) FROM fact_sales_line l WHERE l.product_id=p.id AND l.business_id=p.business_id) last_sale,
      (SELECT COALESCE(sum(l.qty),0)::int FROM fact_sales_line l WHERE l.product_id=p.id AND l.business_id=p.business_id AND l.sale_date > $2::date - $3::int) sold
    FROM products p JOIN branch_inventory bi ON bi.product_id=p.id WHERE p.business_id=$1 AND p.active GROUP BY p.id HAVING COALESCE(sum(bi.stock),0) > 0`, [biz, today, days]);
  const out = [];
  for (const r of rows) {
    const idle = r.last_sale ? Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(new Date(r.last_sale).toISOString().slice(0, 10) + 'T00:00:00Z')) / 864e5) : null;
    const weeks = days / 7, rate = r.sold / weeks, cover = rate > 0 ? r.stock / rate : null;   // semanas de cobertura
    if (!(r.sold === 0 || (cover !== null && cover > 26))) continue;
    const capital = round2(r.stock * r.cost);
    const action = r.sold === 0 ? (r.cost > 0 && r.price * 0.85 > r.cost ? 'Liquidar con 15% de descuento o ponerlo en una promoción' : 'Liquidar al costo o regalarlo con una compra') : 'Hacer una promoción y no volver a pedir hasta que baje';
    out.push({ product_id: r.product_id, name: r.name, stock: r.stock, cost: r.cost, capital, days_idle: idle, sold_last: r.sold, weeks_cover: cover === null ? null : Math.round(cover), action });
  }
  out.sort((a, b) => b.capital - a.capital);
  return { days, total_capital: round2(out.reduce((s, r) => s + r.capital, 0)), items: out };
}

export async function priceSuggestions(db, biz, { now = new Date() } = {}) {
  await catchUp(db, biz);
  const [cfg] = await db.query('SELECT target_margin::float8 m FROM analytics_settings WHERE business_id=$1', [biz]), target = cfg?.m ?? DEFAULT_MARGIN;
  const prods = await db.query(`SELECT p.id, p.name, p.price::float8 price, p.cost::float8 cost,
      (SELECT i.unit_cost::float8 FROM purchase_order_items i JOIN purchase_orders o ON o.id=i.purchase_order_id WHERE i.product_id=p.id AND o.status='received' AND i.unit_cost>0 ORDER BY o.created_at DESC LIMIT 1) last_cost
    FROM products p WHERE p.business_id=$1 AND p.active`, [biz]);
  const weekly = await db.query(`SELECT product_id, date_trunc('week', sale_date)::date wk, sum(qty)::float8 qty, (sum(net)/NULLIF(sum(qty),0))::float8 price
    FROM fact_sales_line WHERE business_id=$1 AND product_id IS NOT NULL AND sale_date >= $2::date - 182 GROUP BY 1,2`, [biz, todayMx(now)]);
  const byP = new Map(); for (const w of weekly) { if (!byP.has(w.product_id)) byP.set(w.product_id, []); byP.get(w.product_id).push({ price: w.price, qty: w.qty }); }
  const out = [];
  for (const p of prods) {
    const margin = p.price > 0 ? ((p.price - p.cost) / p.price) * 100 : 0, cost = Math.max(p.cost, p.last_cost || 0);
    // 1) Subió el costo
    if (p.last_cost && p.last_cost > p.cost * 1.03 && p.cost > 0) {
      const keep = Math.max(target, Math.min(margin, 60)), sug = priceUp(p.last_cost, keep);
      if (sug > p.price) { out.push({ product_id: p.id, name: p.name, rule: 'cost_rise', evidence: 'Alta', current: p.price, suggested: sug, reason: `Tu último pedido te costó $${p.last_cost.toFixed(2)} y antes $${p.cost.toFixed(2)}. Con $${sug} conservas un margen de ${Math.round(keep)}%.` }); continue; }
    }
    // 2) Margen bajo
    if (cost > 0 && margin < target) {
      const sug = priceUp(cost, target);
      out.push({ product_id: p.id, name: p.name, rule: 'low_margin', evidence: 'Alta', current: p.price, suggested: sug, reason: `Hoy ganas ${Math.round(margin)}% y tu meta es ${target}%. Con $${sug} llegas a tu meta.` }); continue;
    }
    // 3) Elasticidad: solo con variación real de precio
    const e = elasticity(byP.get(p.id) || []);
    if (e.ok && e.significant && e.hi > -1 && cost > 0) {
      const sug = Math.ceil(p.price * 1.05);
      out.push({ product_id: p.id, name: p.name, rule: 'elasticity', evidence: 'Media', current: p.price, suggested: sug, reason: `Cuando cambiaste el precio, las ventas casi no se movieron (elasticidad ${e.elasticity.toFixed(2)}, rango ${e.lo.toFixed(2)} a ${e.hi.toFixed(2)}). Un 5% más no debería espantar clientes.`, elasticity: e.elasticity });
    }
  }
  return { target_margin: target, items: out };
}

export function mountPricing(app, { db, h, guard, E, id, aud, now }) {
  const clock = () => (now ? now() : new Date());
  const read = () => guard('reports.read', 'reports');
  app.get('/pricing/slow', read(), h(async (req, res) => res.json(await slowMovers(db, req.u.business_id, { days: Math.min(365, Math.max(14, Number(req.query.days) || 60)), now: clock() }))));
  app.get('/pricing/suggestions', read(), h(async (req, res) => res.json(await priceSuggestions(db, req.u.business_id, { now: clock() }))));
  app.get('/pricing/settings', read(), h(async (req, res) => { const [c] = await db.query('SELECT target_margin::float8 target_margin FROM analytics_settings WHERE business_id=$1', [req.u.business_id]); res.json({ target_margin: c?.target_margin ?? DEFAULT_MARGIN }); }));
  app.put('/pricing/settings', guard('modules.manage'), h(async (req, res) => {
    const m = Number(req.body?.target_margin); if (!(m > 0 && m < 90)) throw E(400, 'La meta de margen debe estar entre 1 y 89%.', 'validation');
    await db.query('INSERT INTO analytics_settings(business_id,target_margin) VALUES($1,$2) ON CONFLICT (business_id) DO UPDATE SET target_margin=$2', [req.u.business_id, m]);
    res.json({ target_margin: m });
  }));
  app.post('/pricing/apply', guard('products.write'), h(async (req, res) => {
    const pid = id(req.body?.product_id), price = Number(req.body?.price);
    if (!(price > 0)) throw E(400, 'El precio debe ser mayor que cero.', 'validation');
    const out = await db.tx(async (t) => {
      const [o] = await t.query('SELECT price::float8 price FROM products WHERE id=$1 AND business_id=$2 FOR UPDATE', [pid, req.u.business_id]); if (!o) throw E(404, 'No encontré ese producto.', 'not_found');
      await t.query('UPDATE products SET price=$2, updated_at=now() WHERE id=$1', [pid, price]);
      await aud(t, req.u, 'price.apply', 'product', pid, { from: o.price, to: price, rule: String(req.body?.rule || '').slice(0, 30) });
      return { from: o.price, to: price };
    });
    res.json(out);
  }));
}
