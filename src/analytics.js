// Analítica (F5): tabla de hechos de venta por renglón, tablero ejecutivo y metas por sucursal.
// Los hechos se alimentan de los eventos sale.created / sale.returned (idempotente: reconstruye la venta completa),
// y cada consulta del tablero se "pone al día" sola, así que las cifras nunca van detrás de Reportes.
import { round2 } from './loyalty.js';

const TZ = "'America/Mexico_City'";
const FACT_SELECT = `
  SELECT s.business_id, s.id sale_id, i.id sale_item_id, s.branch_id, i.product_id, s.customer_id,
    (s.created_at AT TIME ZONE ${TZ})::date sale_date, EXTRACT(hour FROM s.created_at AT TIME ZONE ${TZ})::smallint AS hour,
    (i.qty - i.returned_qty) qty, i.price,
    ((i.qty - i.returned_qty) * i.price) gross,
    ((i.qty - i.returned_qty) * i.price) - (round(i.price * i.qty - i.discount, 2) - COALESCE(r.refunded, 0)) discount,
    round(i.price * i.qty - i.discount, 2) - COALESCE(r.refunded, 0) net,
    ((i.qty - i.returned_qty) * i.cost) cost,
    CASE WHEN s.order_id IS NOT NULL THEN 'online' ELSE 'pos' END source, s.payment_type
  FROM sales s JOIN sale_items i ON i.sale_id = s.id
  LEFT JOIN (SELECT sale_item_id, sum(amount) refunded FROM sale_return_items GROUP BY sale_item_id) r ON r.sale_item_id = i.id
  WHERE i.qty - i.returned_qty > 0`;
const INSERT_COLS = 'business_id,sale_id,sale_item_id,branch_id,product_id,customer_id,sale_date,hour,qty,price,gross,discount,net,cost,source,payment_type';

// Reconstruye los renglones de UNA venta (la vuelve a calcular completa, así un reintento no duplica nada).
export async function ingestSale(t, biz, saleId) {
  await t.query('DELETE FROM fact_sales_line WHERE sale_id=$1 AND business_id=$2', [saleId, biz]);
  await t.query(`INSERT INTO fact_sales_line(${INSERT_COLS}) ${FACT_SELECT} AND s.id=$1 AND s.business_id=$2`, [saleId, biz]);
}
// Reconstruye todo el historial del negocio desde las tablas operativas.
export async function backfill(db, biz) {
  await db.tx(async (t) => {
    await t.query('DELETE FROM fact_sales_line WHERE business_id=$1', [biz]);
    await t.query(`INSERT INTO fact_sales_line(${INSERT_COLS}) ${FACT_SELECT} AND s.business_id=$1`, [biz]);
  });
  return (await db.query('SELECT count(*)::int n FROM fact_sales_line WHERE business_id=$1', [biz]))[0].n;
}
// Pone al día lo que falte o haya cambiado (ventas nuevas, devoluciones) sin recorrer todo.
export async function catchUp(db, biz) {
  const stale = await db.query(`SELECT s.id FROM sales s
    LEFT JOIN (SELECT sale_id, sum(net) n FROM fact_sales_line WHERE business_id=$1 GROUP BY sale_id) f ON f.sale_id = s.id
    WHERE s.business_id=$1 AND s.voided_at IS NULL AND COALESCE(f.n, -1) <> s.total - s.returned`, [biz]);
  const gone = await db.query('DELETE FROM fact_sales_line f USING sales s WHERE f.sale_id=s.id AND f.business_id=$1 AND s.voided_at IS NOT NULL RETURNING 1', [biz]);
  if (stale.length) await db.tx(async (t) => { for (const s of stale) await ingestSale(t, biz, s.id); });
  return stale.length + gone.length;
}
export const factHandlers = (scoped) => ({
  'sale.created': (e, db) => scoped(e, () => db.tx((t) => ingestSale(t, e.business_id, e.payload.sale_id))),
  'sale.returned': (e, db) => scoped(e, () => db.tx((t) => ingestSale(t, e.business_id, e.payload.sale_id))),
});

const D = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
export const todayMx = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(now);

export async function totals(db, biz, from, to, branch) {
  const [m] = await db.query(`SELECT COALESCE(sum(net),0)::float8 net, COALESCE(sum(cost),0)::float8 cost, COALESCE(sum(gross),0)::float8 gross,
      count(DISTINCT sale_id)::int tickets,
      COALESCE(sum(net) FILTER (WHERE source='online'),0)::float8 online_net, count(DISTINCT sale_id) FILTER (WHERE source='online')::int online_tickets
    FROM fact_sales_line WHERE business_id=$1 AND sale_date BETWEEN $2 AND $3 AND ($4::uuid IS NULL OR branch_id=$4)`, [biz, from, to, branch]);
  const [c] = await db.query(`SELECT count(*) FILTER (WHERE first_d BETWEEN $2 AND $3)::int new_customers,
      count(*) FILTER (WHERE first_d < $2)::int recurring_customers
    FROM (SELECT customer_id, min(sale_date) first_d FROM fact_sales_line WHERE business_id=$1 AND customer_id IS NOT NULL GROUP BY customer_id) f
    WHERE EXISTS (SELECT 1 FROM fact_sales_line x WHERE x.business_id=$1 AND x.customer_id=f.customer_id AND x.sale_date BETWEEN $2 AND $3)`, [biz, from, to]);
  const profit = round2(m.net - m.cost);
  return { net: round2(m.net), cost: round2(m.cost), profit, margin_pct: m.net ? round2((profit / m.net) * 100) : 0, tickets: m.tickets, avg_ticket: m.tickets ? round2(m.net / m.tickets) : 0,
    new_customers: c.new_customers, recurring_customers: c.recurring_customers, online_tickets: m.online_tickets, online_share_pct: m.net ? round2((m.online_net / m.net) * 100) : 0 };
}
const delta = (a, b) => (b ? round2(((a - b) / Math.abs(b)) * 100) : null);

export async function dashboard(db, biz, q = {}, now = new Date()) {
  await catchUp(db, biz);
  const today = todayMx(now), to = D.test(q.to || '') ? q.to : today, from = D.test(q.from || '') ? q.from : addDays(to, -29);
  const len = daysBetween(from, to), pTo = addDays(from, -1), pFrom = addDays(pTo, -(len - 1)), branch = q.branch_id || null;
  const cur = await totals(db, biz, from, to, branch), prev = await totals(db, biz, pFrom, pTo, branch);
  const cmp = {}; for (const k of ['net', 'profit', 'tickets', 'avg_ticket', 'new_customers', 'online_tickets']) cmp[k] = delta(cur[k], prev[k]);
  cmp.margin_points = round2(cur.margin_pct - prev.margin_pct);
  const [inv] = await db.query(`SELECT COALESCE(sum(bi.stock * p.cost),0)::float8 value, count(*) FILTER (WHERE bi.stock <= p.min_stock AND p.active)::int low
    FROM branch_inventory bi JOIN products p ON p.id=bi.product_id WHERE bi.business_id=$1 AND ($2::uuid IS NULL OR bi.branch_id=$2)`, [biz, branch]);
  const [ar] = await db.query("SELECT COALESCE(sum(CASE kind WHEN 'charge' THEN amount ELSE -amount END),0)::float8 v FROM receivable_entries WHERE business_id=$1", [biz]);
  const ap = await db.query(`SELECT COALESCE(sum(b.amount - COALESCE(p.paid,0)) FILTER (WHERE b.due_date < $2::date),0)::float8 overdue, COALESCE(sum(b.amount - COALESCE(p.paid,0)),0)::float8 total
    FROM supplier_bills b LEFT JOIN (SELECT bill_id, sum(amount) paid FROM supplier_payments GROUP BY bill_id) p ON p.bill_id=b.id WHERE b.business_id=$1 AND b.amount - COALESCE(p.paid,0) > 0`, [biz, today]);
  const f = `FROM fact_sales_line WHERE business_id=$1 AND sale_date BETWEEN $2 AND $3 AND ($4::uuid IS NULL OR branch_id=$4)`, args = [biz, from, to, branch];
  const by_day = await db.query(`SELECT to_char(sale_date,'YYYY-MM-DD') d, sum(net)::float8 net ${f} GROUP BY 1 ORDER BY 1`, args);
  const by_hour = await db.query(`SELECT "hour", sum(net)::float8 net ${f} GROUP BY 1 ORDER BY 1`, args);
  const top = await db.query(`SELECT p.name, sum(l.qty)::int units, sum(l.net - l.cost)::float8 profit FROM fact_sales_line l JOIN products p ON p.id=l.product_id WHERE l.business_id=$1 AND l.sale_date BETWEEN $2 AND $3 AND ($4::uuid IS NULL OR l.branch_id=$4) GROUP BY p.name ORDER BY profit DESC LIMIT 10`, args);
  const by_branch = await db.query(`SELECT b.name branch, COALESCE(sum(l.net),0)::float8 net FROM branches b LEFT JOIN fact_sales_line l ON l.branch_id=b.id AND l.sale_date BETWEEN $2 AND $3 WHERE b.business_id=$1 AND b.active GROUP BY b.id ORDER BY net DESC`, [biz, from, to]);
  const month = today.slice(0, 7) + '-01';
  const goals = await db.query(`SELECT b.id branch_id, b.name branch, COALESCE(g.sales_target,0)::float8 target, COALESCE(sum(l.net),0)::float8 achieved
    FROM branches b LEFT JOIN branch_goals g ON g.branch_id=b.id AND g.month=$2::date
    LEFT JOIN fact_sales_line l ON l.branch_id=b.id AND l.sale_date >= $2::date AND l.sale_date <= $3::date WHERE b.business_id=$1 AND b.active GROUP BY b.id, g.sales_target ORDER BY b.name`, [biz, month, today]);
  return { period: { from, to, days: len, prev_from: pFrom, prev_to: pTo }, current: cur, previous: prev, change: cmp,
    inventory_value: round2(inv.value), low_stock: inv.low, receivable: round2(ar.v), payable_overdue: round2(ap[0].overdue), payable_total: round2(ap[0].total),
    by_day, by_hour, top_products: top, by_branch, goals: goals.map((g) => ({ ...g, pct: g.target ? round2((g.achieved / g.target) * 100) : null })), goals_month: month };
}

export function mountAnalytics(app, { db, h, guard, E, id, aud, toXlsx, toPdf, now }) {
  const g = () => guard('reports.read', 'reports');
  const clock = () => (now ? now() : new Date());
  app.get('/analytics/dashboard', g(), h(async (req, res) => {
    const branch = req.query.branch_id ? id(req.query.branch_id) : null;
    if (branch && !(await db.query('SELECT 1 FROM branches WHERE id=$1 AND business_id=$2', [branch, req.u.business_id])).length) throw E(404, 'No encontré esa sucursal.', 'not_found');
    res.json(await dashboard(db, req.u.business_id, { ...req.query, branch_id: branch }, clock()));
  }));
  app.get('/analytics/export', g(), h(async (req, res) => {
    const branch = req.query.branch_id ? id(req.query.branch_id) : null, d = await dashboard(db, req.u.business_id, { ...req.query, branch_id: branch }, clock()), c = d.current, p = d.previous;
    const rows = [['Ventas netas', c.net, p.net], ['Utilidad', c.profit, p.profit], ['Margen %', c.margin_pct, p.margin_pct], ['Tickets', c.tickets, p.tickets], ['Ticket promedio', c.avg_ticket, p.avg_ticket],
      ['Clientes nuevos', c.new_customers, p.new_customers], ['Clientes que regresan', c.recurring_customers, p.recurring_customers], ['Pedidos en línea', c.online_tickets, p.online_tickets], ['Peso de lo online %', c.online_share_pct, p.online_share_pct]]
      .map(([metric, actual, anterior]) => ({ metric, actual, anterior }));
    rows.push({ metric: 'Inventario en costo', actual: d.inventory_value, anterior: '' }, { metric: 'Por agotarse', actual: d.low_stock, anterior: '' }, { metric: 'Por cobrar', actual: d.receivable, anterior: '' }, { metric: 'Por pagar vencido', actual: d.payable_overdue, anterior: '' });
    for (const x of d.by_day) rows.push({ metric: 'Ventas ' + x.d, actual: x.net, anterior: '' });
    if (req.query.format === 'pdf') return res.type('application/pdf').send(await toPdf(`Tablero ${d.period.from} a ${d.period.to}`, rows));
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await toXlsx('tablero', rows)));
  }));
  app.get('/analytics/goals', g(), h(async (req, res) => {
    const month = D.test(req.query.month || '') ? req.query.month.slice(0, 7) + '-01' : todayMx(clock()).slice(0, 7) + '-01';
    res.json({ month, goals: await db.query(`SELECT b.id branch_id, b.name branch, COALESCE(g.sales_target,0)::float8 sales_target, g.margin_target::float8 margin_target
      FROM branches b LEFT JOIN branch_goals g ON g.branch_id=b.id AND g.month=$2::date WHERE b.business_id=$1 AND b.active ORDER BY b.name`, [req.u.business_id, month]) });
  }));
  app.put('/analytics/goals', g(), h(async (req, res) => {
    const month = String(req.body?.month || '').slice(0, 7) + '-01', list = req.body?.goals;
    if (!D.test(month) || !Array.isArray(list)) throw E(400, 'Manda el mes y la lista de metas.');
    await db.tx(async (t) => {
      for (const x of list) {
        const target = Number(x.sales_target), mt = x.margin_target === null || x.margin_target === undefined || x.margin_target === '' ? null : Number(x.margin_target);
        if (!(target >= 0) || (mt !== null && !(mt >= 0 && mt <= 100))) throw E(400, 'La meta de ventas debe ser 0 o más y el margen de 0 a 100.');
        if (!(await t.query('SELECT 1 FROM branches WHERE id=$1 AND business_id=$2', [id(x.branch_id), req.u.business_id])).length) throw E(404, 'Una sucursal no existe.', 'not_found');
        await t.query('INSERT INTO branch_goals(business_id,branch_id,month,sales_target,margin_target) VALUES($1,$2,$3,$4,$5) ON CONFLICT (branch_id,month) DO UPDATE SET sales_target=$4, margin_target=$5', [req.u.business_id, x.branch_id, month, target, mt]);
      }
      await aud(t, req.u, 'goals.set', 'branch', null, { month, count: list.length });
    });
    res.json({ ok: true, month });
  }));
}
