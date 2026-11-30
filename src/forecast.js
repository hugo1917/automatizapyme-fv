// Pronóstico de demanda por producto y sucursal (F5b). Motor puro en JavaScript: sin dependencias, sin Python.
// Regla de oro: NUNCA peor que el promedio simple. Cada método debe ganarle en una prueba retrospectiva de las
// últimas 4 semanas; si no gana, se usa el promedio simple y se dice. Para cambiar de motor basta con reemplazar
// `chooseAndForecast` (misma entrada y salida).
import { round2 } from './loyalty.js';
import { catchUp, todayMx } from './analytics.js';

const sum = (a) => a.reduce((x, y) => x + y, 0), mean = (a) => (a.length ? sum(a) / a.length : 0);
const clamp0 = (a) => a.map((x) => Math.max(0, x));
const dowOf = (start, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).getUTCDay();
const dayOfMonth = (start, i) => new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).getUTCDate();
const isPayday = (start, i) => { const d = dayOfMonth(start, i); return d === 1 || d === 2 || d === 15 || d === 16 || d === 30 || d === 31 || d === 14; };
export const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

// ---------- Métodos: (historia, horizonte, {start}) → pronóstico diario ----------
export const METHODS = {
  mean28: (y, h) => Array(h).fill(mean(y.slice(-28))),   // el "promedio simple" contra el que se mide todo
  dow: (y, h, { start }) => {
    const n = y.length, last = y.slice(-56), off = n - last.length, base = mean(last);
    return Array.from({ length: h }, (_, k) => { const d = dowOf(start, n + k), same = last.filter((_, j) => dowOf(start, off + j) === d); return same.length ? mean(same) : base; });
  },
  croston_sba: (y, h) => {   // demanda intermitente (Syntetos-Boylan)
    const a = 0.1; let z = null, p = null, q = 1;
    for (const v of y) { if (v > 0) { if (z === null) { z = v; p = q; } else { z += a * (v - z); p += a * (q - p); } q = 1; } else q++; }
    return Array(h).fill(z === null ? 0 : (1 - a / 2) * (z / p));
  },
  ets_week: (y, h, { start }) => {   // Holt-Winters aditivo con estacionalidad semanal, sin tendencia (más estable con poca historia)
    const n = y.length; if (n < 21) return METHODS.dow(y, h, { start });
    const a = 0.2, g = 0.15, seas = Array(7).fill(0), cnt = Array(7).fill(0), m0 = mean(y.slice(0, 14));
    for (let i = 0; i < 14; i++) { seas[dowOf(start, i)] += y[i] - m0; cnt[dowOf(start, i)]++; }
    for (let d = 0; d < 7; d++) seas[d] = cnt[d] ? seas[d] / cnt[d] : 0;
    let level = m0;
    for (let i = 14; i < n; i++) { const d = dowOf(start, i), prev = level; level = a * (y[i] - seas[d]) + (1 - a) * level; seas[d] = g * (y[i] - level) + (1 - g) * seas[d]; void prev; }
    return clamp0(Array.from({ length: h }, (_, k) => level + seas[dowOf(start, n + k)]));
  },
  ets_payday: (y, h, { start }) => {   // lo anterior + efecto de quincena (solo se usa si mejora en la prueba)
    const base = METHODS.ets_week(y, h, { start }), n = y.length;
    const pd = y.filter((_, i) => isPayday(start, i)), np = y.filter((_, i) => !isPayday(start, i));
    const f = pd.length >= 8 && mean(np) > 0 ? Math.min(1.5, Math.max(0.8, mean(pd) / mean(np))) : 1;
    return base.map((v, k) => (isPayday(start, n + k) ? v * f : v));
  },
};
export const LABELS = { mean28: 'Promedio simple', dow: 'Promedio por día de la semana', croston_sba: 'Producto de venta ocasional', ets_week: 'Suavizado con ritmo semanal', ets_payday: 'Ritmo semanal y quincenas' };

const wape = (act, fc) => { const s = sum(act); return s > 0 ? sum(act.map((a, i) => Math.abs(a - fc[i]))) / s : null; };
// Prueba retrospectiva rodante: últimos `k` periodos de 7 días.
export function backtest(y, method, start, k = 4) {
  const act = [], fc = [];
  for (let w = k; w >= 1; w--) {
    const cut = y.length - 7 * w; if (cut < 14) continue;
    act.push(...y.slice(cut, cut + 7)); fc.push(...METHODS[method](y.slice(0, cut), 7, { start }));
  }
  return act.length ? wape(act, fc) : null;
}
// Errores de los totales semanales (real − pronóstico) con origen diario: de aquí sale el intervalo del 80%.
export function weeklyResiduals(y, method, start, maxOrigins = 28) {
  const res = [];
  for (let cut = y.length - 7; cut >= Math.max(14, y.length - 7 - maxOrigins); cut--) res.push(sum(y.slice(cut, cut + 7)) - sum(METHODS[method](y.slice(0, cut), 7, { start })));
  return res;
}
const quant = (a, q) => { const s = [...a].sort((x, y) => x - y), i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

// Elige método (con la escalera del plan) y pronostica 7 días. `y` termina AYER; `start` es la fecha de y[0].
export function chooseAndForecast(y, { start, forceSimple = false } = {}) {
  const n = y.length, sales = y.filter((v) => v > 0).length, zeros = n ? y.filter((v) => v === 0).length / n : 1;
  let candidates, note = null, cheap = false;
  if (n < 28 || sales < 8) { candidates = ['dow']; cheap = true; note = 'Estimación simple: pocos datos'; }
  else if (zeros >= 0.6) candidates = ['croston_sba'];
  else if (n <= 90) candidates = ['dow', 'ets_week'];
  else candidates = ['dow', 'ets_week', 'ets_payday'];
  const baseW = backtest(y, 'mean28', start);
  let method = cheap ? 'dow' : 'mean28', wapeSel = baseW;
  if (!cheap && !forceSimple) {
    for (const c of candidates) { const w = backtest(y, c, start); if (w !== null && baseW !== null && w < baseW && (wapeSel === baseW || w < wapeSel)) { method = c; wapeSel = w; } }
    if (method === 'mean28') note = 'Promedio simple: los otros métodos no lo superaron en la prueba';
  }
  if (forceSimple) { method = 'mean28'; note = 'Volvimos al promedio simple: el método avanzado perdió dos semanas seguidas'; }
  const ctx = { start }, daily = clamp0(METHODS[method](y, 7, ctx)), total = sum(daily), baseTotal = sum(METHODS.mean28(y, 7, ctx));
  const res = n >= 21 ? weeklyResiduals(y, method, start) : [];
  let p10 = total, p90 = total;
  if (res.length >= 6) { p10 = total + quant(res, 0.1); p90 = total + quant(res, 0.9); }
  else { const w = 1.28 * Math.sqrt(Math.max(total, 1)) + 1; p10 = total - w; p90 = total + w; }
  p10 = Math.max(0, Math.min(p10, total)); p90 = Math.max(p90, total);
  const cover = res.length ? res.filter((e) => total + e >= p10 && total + e <= p90).length / res.length : null;
  const last4 = n >= 28 ? mean([0, 1, 2, 3].map((w) => sum(y.slice(n - 7 * (w + 1), n - 7 * w)))) : null;
  let peak = null;
  if (n >= 28) { const byD = Array.from({ length: 7 }, (_, d) => mean(y.slice(-56).filter((_, j) => dowOf(start, n - Math.min(56, n) + j) === d))), m = mean(byD); if (m > 0) { const d = byD.indexOf(Math.max(...byD)); if (byD[d] / m >= 1.25) peak = { day: DAYS[d], ratio: round2(byD[d] / m) }; } }
  const half = Math.max(round2(total - p10), round2(p90 - total));
  const explanation = `Esperamos vender ${Math.round(total)} ±${Math.ceil(half)} piezas la próxima semana` + (last4 !== null ? `: las últimas 4 semanas promediaron ${Math.round(last4)}` : '') + (peak ? ` y los ${peak.day} venden ${peak.ratio} veces más que un día normal` : '') + '.';
  return { method, label: LABELS[method], daily: daily.map((v) => round2(v)), total: round2(total), base_total: round2(baseTotal), p10: round2(p10), p90: round2(p90), wape: wapeSel, wape_base: baseW, coverage_80: cover, note, explanation };
}

// ---------- Generador de series sintéticas (para la prueba de aceptación) ----------
export function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function syntheticSeries(seed, days, { intermittent = false } = {}) {
  const r = mulberry32(seed), pois = (l) => { let L = Math.exp(-l), k = 0, p = 1; do { k++; p *= r(); } while (p > L && k < 200); return k - 1; };
  const base = intermittent ? 0.4 + r() * 0.6 : 6 + r() * 30, amp = 0.3 + r() * 0.5, trend = (r() * 2 - 1) * 0.005, ph = Math.floor(r() * 7);
  return Array.from({ length: days }, (_, i) => {
    const season = 1 + amp * Math.sin((2 * Math.PI * ((i + ph) % 7)) / 7), lam = Math.max(0.05, base * season * (1 + trend * (i / 7)));
    return intermittent ? (r() < 0.25 ? pois(lam * 3) : 0) : pois(lam);
  });
}

// ---------- Corrida sobre los datos del negocio ----------
export async function runForecast(db, biz, { now = new Date(), maxHistory = 120 } = {}) {
  await catchUp(db, biz);
  const today = todayMx(now), yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
  const winStart = new Date(Date.parse(today + 'T00:00:00Z') - maxHistory * 864e5).toISOString().slice(0, 10);
  const rows = await db.query(`SELECT l.branch_id, l.product_id, to_char(l.sale_date,'YYYY-MM-DD') d, sum(l.qty)::int q FROM fact_sales_line l JOIN products p ON p.id=l.product_id AND p.active
    WHERE l.business_id=$1 AND l.sale_date >= $2::date AND l.sale_date <= $3::date AND l.product_id IS NOT NULL GROUP BY 1,2,3`, [biz, winStart, yesterday]);
  const by = new Map();
  for (const r of rows) { const k = r.branch_id + '|' + r.product_id; if (!by.has(k)) by.set(k, { branch_id: r.branch_id, product_id: r.product_id, days: new Map() }); by.get(k).days.set(r.d, r.q); }
  const ninety = new Date(Date.parse(today + 'T00:00:00Z') - 90 * 864e5).toISOString().slice(0, 10);
  const run = (await db.query('INSERT INTO forecast_runs(business_id,series) VALUES($1,0) RETURNING id', [biz]))[0].id;
  let count = 0, wNum = 0, wBase = 0, wDen = 0;
  await db.tx(async (t) => {
    for (const s of by.values()) {
      const ds = [...s.days.keys()].sort(); if (ds[ds.length - 1] < ninety) continue;   // sin ventas en 90 días: no se pronostica
      const start = ds[0], n = Math.round((Date.parse(yesterday + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 864e5) + 1;
      const y = Array.from({ length: n }, (_, i) => s.days.get(new Date(Date.parse(start + 'T00:00:00Z') + i * 864e5).toISOString().slice(0, 10)) || 0);
      // Monitoreo: ¿el método avanzado perdió contra el simple las 2 últimas semanas?
      const acc = await t.query('SELECT err_method::float8 em, err_base::float8 eb FROM forecast_accuracy_weekly WHERE branch_id=$1 AND product_id=$2 AND method NOT IN (\'mean28\',\'dow\') ORDER BY week_start DESC LIMIT 2', [s.branch_id, s.product_id]);
      const force = acc.length === 2 && acc.every((a) => a.em > a.eb);
      // Cierra la precisión de la corrida anterior si esa semana ya terminó
      const [old] = await t.query('SELECT week_start, method, total::float8 total, base_total::float8 base_total FROM forecasts WHERE branch_id=$1 AND product_id=$2', [s.branch_id, s.product_id]);
      if (old && Date.parse(old.week_start.toISOString ? old.week_start.toISOString().slice(0, 10) : old.week_start) + 7 * 864e5 <= Date.parse(today + 'T00:00:00Z')) {
        const ws = old.week_start.toISOString ? old.week_start.toISOString().slice(0, 10) : old.week_start;
        const [{ a }] = await t.query("SELECT COALESCE(sum(qty),0)::float8 a FROM fact_sales_line WHERE business_id=$1 AND branch_id=$2 AND product_id=$3 AND sale_date >= $4::date AND sale_date < $4::date + 7", [biz, s.branch_id, s.product_id, ws]);
        await t.query('INSERT INTO forecast_accuracy_weekly(business_id,branch_id,product_id,week_start,method,err_method,err_base,actual) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING', [biz, s.branch_id, s.product_id, ws, old.method, Math.abs(a - old.total), Math.abs(a - old.base_total), a]);
      }
      const f = chooseAndForecast(y, { start, forceSimple: force });
      const dates = Array.from({ length: 7 }, (_, k) => new Date(Date.parse(today + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10));
      await t.query(`INSERT INTO forecasts(business_id,branch_id,product_id,run_id,method,history_days,wape,wape_base,coverage_80,week_start,daily,total,base_total,p10,p90,note,explanation)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17)
        ON CONFLICT (branch_id,product_id) DO UPDATE SET run_id=$4, method=$5, history_days=$6, wape=$7, wape_base=$8, coverage_80=$9, week_start=$10, daily=$11::jsonb, total=$12, base_total=$13, p10=$14, p90=$15, note=$16, explanation=$17`,
        [biz, s.branch_id, s.product_id, run, f.method, n, f.wape, f.wape_base, f.coverage_80 === null ? null : round2(f.coverage_80 * 100), today, JSON.stringify(dates.map((d, i) => ({ date: d, yhat: f.daily[i] }))), f.total, f.base_total, f.p10, f.p90, f.note, f.explanation]);
      count++; const tot = sum(y.slice(-28)); if (f.wape !== null && f.wape_base !== null) { wNum += f.wape * tot; wBase += f.wape_base * tot; wDen += tot; }
    }
  });
  await db.query('UPDATE forecast_runs SET series=$2, wape=$3, wape_base=$4 WHERE id=$1', [run, count, wDen ? wNum / wDen : null, wDen ? wBase / wDen : null]);
  return { run_id: run, series: count };
}

export function mountForecast(app, { db, h, guard, E, id, aud, modOn, now }) {
  const g = () => guard('reports.read', 'reports');
  const clock = () => (now ? now() : new Date());
  app.post('/forecast/run', g(), h(async (req, res) => res.json(await runForecast(db, req.u.business_id, { now: clock() }))));
  app.get('/forecast', g(), h(async (req, res) => {
    const biz = req.u.business_id, branch = req.query.branch_id ? id(req.query.branch_id) : null;
    if (!(await db.query('SELECT 1 FROM forecasts WHERE business_id=$1 LIMIT 1', [biz])).length) await runForecast(db, biz, { now: clock() });
    const rows = await db.query(`SELECT f.product_id, p.name, f.branch_id, b.name branch, f.method, f.history_days, f.week_start, f.daily, f.total::float8 total, f.p10::float8 p10, f.p90::float8 p90, f.note, f.explanation,
        f.wape::float8 wape, f.wape_base::float8 wape_base, COALESCE(bi.stock,0)::int stock, p.min_stock,
        (SELECT trained_at FROM forecast_runs WHERE id=f.run_id) trained_at
      FROM forecasts f JOIN products p ON p.id=f.product_id JOIN branches b ON b.id=f.branch_id LEFT JOIN branch_inventory bi ON bi.branch_id=f.branch_id AND bi.product_id=f.product_id
      WHERE f.business_id=$1 AND ($2::uuid IS NULL OR f.branch_id=$2) AND p.active ORDER BY f.total DESC`, [biz, branch]);
    const LABEL = LABELS;
    const merged = new Map();   // sin filtro de sucursal: se suman las sucursales por producto
    for (const r of rows) {
      const cur = merged.get(r.product_id);
      if (!cur || branch) { merged.set(branch ? r.product_id + r.branch_id : r.product_id, { ...r, label: LABEL[r.method], days_left: r.total > 0 ? Math.floor(r.stock / (r.total / 7)) : null }); continue; }
      cur.total = round2(cur.total + r.total); cur.p10 = round2(cur.p10 + r.p10); cur.p90 = round2(cur.p90 + r.p90); cur.stock += r.stock;
      cur.daily = cur.daily.map((d, i) => ({ date: d.date, yhat: round2(d.yhat + r.daily[i].yhat) })); cur.branch = 'Todas'; cur.days_left = cur.total > 0 ? Math.floor(cur.stock / (cur.total / 7)) : null;
      cur.explanation = `Esperamos vender ${Math.round(cur.total)} ±${Math.ceil(Math.max(cur.total - cur.p10, cur.p90 - cur.total))} piezas la próxima semana (todas las sucursales).`;
    }
    res.json({ trained_at: rows[0]?.trained_at || null, items: [...merged.values()] });
  }));
  // Pedido de compra a partir del pronóstico: cubre plazo del proveedor + 7 días, redondeado al paquete
  app.post('/forecast/purchase-order', g(), h(async (req, res) => {
    if (!(await modOn(req.u.business_id, 'purchasing'))) throw E(403, 'Compras está apagado. Enciéndelo en Ajustes.', 'module_disabled');
    const biz = req.u.business_id, sid = id(req.body?.supplier_id), branch = req.body?.branch_id ? id(req.body.branch_id) : (await db.query('SELECT id FROM branches WHERE business_id=$1 AND is_main', [biz]))[0].id;
    const [sup] = await db.query('SELECT lead_days FROM suppliers WHERE id=$1 AND business_id=$2 AND active', [sid, biz]); if (!sup) throw E(404, 'No encontré a ese proveedor.', 'not_found');
    const rows = await db.query(`SELECT f.product_id, f.total::float8 total, COALESCE(bi.stock,0)::int stock, p.min_stock, ps.pack_size, ps.unit_cost::float8 unit_cost
      FROM forecasts f JOIN products p ON p.id=f.product_id AND p.active JOIN product_suppliers ps ON ps.product_id=f.product_id AND ps.supplier_id=$3
      LEFT JOIN branch_inventory bi ON bi.branch_id=f.branch_id AND bi.product_id=f.product_id WHERE f.business_id=$1 AND f.branch_id=$2`, [biz, branch, sid]);
    const lines = rows.map((r) => { const need = (r.total / 7) * (sup.lead_days + 7) + r.min_stock - r.stock, pack = r.pack_size || 1; return { product_id: r.product_id, qty: need > 0 ? Math.ceil(need / pack) * pack : 0, unit_cost: r.unit_cost || 0 }; }).filter((l) => l.qty > 0);
    if (!lines.length) throw E(409, 'Con el pronóstico actual no hace falta pedirle a este proveedor.', 'conflict');
    const oid = await db.tx(async (t) => {
      const [o] = await t.query('INSERT INTO purchase_orders(business_id,supplier_id,created_by,branch_id) VALUES($1,$2,$3,$4) RETURNING id', [biz, sid, req.u.id, branch]);
      for (const l of lines) await t.query('INSERT INTO purchase_order_items(purchase_order_id,product_id,qty,unit_cost) VALUES($1,$2,$3,$4)', [o.id, l.product_id, l.qty, l.unit_cost]);
      await aud(t, req.u, 'po.create', 'purchase_order', o.id, { items: lines.length, from: 'forecast' });
      return o.id;
    });
    res.status(201).json({ id: oid, items: lines.length });
  }));
}

// Reentrena a quien lleve más de 20 horas sin corrida (se llama cada ~hora desde el worker).
export async function nightlyForecast(db, { now = new Date() } = {}) {
  const biz = await db.query(`SELECT b.id FROM businesses b WHERE EXISTS (SELECT 1 FROM fact_sales_line l WHERE l.business_id=b.id)
    AND NOT EXISTS (SELECT 1 FROM forecast_runs r WHERE r.business_id=b.id AND r.trained_at > now() - interval '20 hours')`);
  for (const b of biz) await runForecast(db, b.id, { now });
  return biz.length;
}
