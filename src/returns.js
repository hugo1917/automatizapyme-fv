// Devoluciones y cancelación de ventas (C5.1). Solo el dueño (permiso sales.refund).
// Una devolución regresa las piezas al inventario de la sucursal donde se vendió, revierte puntos (proporcional)
// y el cupón (solo si se devuelve TODO), baja el fiado si la venta fue a crédito y queda en auditoría.
import { round2 } from './loyalty.js';
import { moveStock, lockStock } from './inventory.js';
import { emit } from './outbox.js';

export const lineNet = (price, qty, discount) => round2(price * qty - discount);   // lo que realmente pagó el cliente por esa línea
// Reembolso acumulado proporcional: la última pieza se lleva el residuo para que nunca sobre ni falte un centavo.
export const refundFor = (net, qty, alreadyReturned, nowReturning) => round2(net * (alreadyReturned + nowReturning) / qty) - round2(net * alreadyReturned / qty);

export function mountReturns(app, { db, h, guard, E, id, aud }) {
  const g = () => guard('sales.refund');
  app.get('/sales', g(), h(async (req, res) => {
    const q = req.query, lim = Math.min(Number(q.limit) || 50, 200), params = [req.u.business_id], w = [];
    if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) { params.push(q.from); w.push(`s.created_at >= $${params.length}::date`); }
    if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) { params.push(q.to); w.push(`s.created_at < ($${params.length}::date + 1)`); }
    if (q.branch_id) { params.push(id(q.branch_id)); w.push(`s.branch_id = $${params.length}`); }
    if (q.user_id) { params.push(id(q.user_id)); w.push(`s.user_id = $${params.length}`); }
    res.json(await db.query(`SELECT s.id, s.created_at, s.total::float8 total, s.returned::float8 returned, s.voided_at, s.payment_type, s.discount::float8 discount, s.needs_review, s.review_note, s.reviewed_at,
        u.name seller, b.name branch, (SELECT count(*) FROM sale_items i WHERE i.sale_id=s.id)::int items
      FROM sales s LEFT JOIN users u ON u.id=s.user_id JOIN branches b ON b.id=s.branch_id WHERE s.business_id=$1 ${w.map((x) => 'AND ' + x).join(' ')}
      ORDER BY s.created_at DESC LIMIT ${lim}`, params));
  }));
  // Ventas hechas sin internet que al sincronizar ya no alcanzaron el inventario: el dueño las revisa
  app.get('/sales/to-review', g(), h(async (req, res) => res.json(await db.query(`SELECT s.id, s.created_at, s.total::float8 total, s.review_note, b.name branch FROM sales s JOIN branches b ON b.id=s.branch_id
    WHERE s.business_id=$1 AND s.needs_review AND s.reviewed_at IS NULL ORDER BY s.created_at DESC LIMIT 100`, [req.u.business_id]))));
  app.post('/sales/:id/reviewed', g(), h(async (req, res) => {
    const sid = id(req.params.id), r = await db.tx(async (t) => {
      const [x] = await t.query('UPDATE sales SET reviewed_at=now() WHERE id=$1 AND business_id=$2 AND needs_review AND reviewed_at IS NULL RETURNING id', [sid, req.u.business_id]);
      if (!x) throw E(409, 'Esa venta no está pendiente de revisión.', 'conflict');
      await aud(t, req.u, 'sale.reviewed', 'sale', sid, {}); return x;
    });
    res.json({ ok: true, id: r.id });
  }));
  const load = async (q, biz, sid) => {
    const [s] = await q.query(`SELECT s.id, s.created_at, s.total::float8 total, s.returned::float8 returned, s.voided_at, s.payment_type, s.discount::float8 discount, s.branch_id, s.customer_id, s.order_id, s.coupon_id,
        u.name seller, b.name branch, c.name customer FROM sales s LEFT JOIN users u ON u.id=s.user_id JOIN branches b ON b.id=s.branch_id LEFT JOIN customers c ON c.id=s.customer_id WHERE s.id=$1 AND s.business_id=$2`, [sid, biz]);
    if (!s) throw E(404, 'No encontré esa venta.', 'not_found');
    return s;
  };
  app.get('/sales/:id', g(), h(async (req, res) => {
    const s = await load(db, req.u.business_id, id(req.params.id));
    const items = await db.query('SELECT id, product_id, name, qty, returned_qty, price::float8 price, discount::float8 discount FROM sale_items WHERE sale_id=$1 ORDER BY name', [s.id]);
    const returns = await db.query('SELECT r.id, r.created_at, r.reason, r.amount::float8 amount, r.is_full AS full, u.name by_name FROM sale_returns r LEFT JOIN users u ON u.id=r.user_id WHERE r.sale_id=$1 ORDER BY r.created_at', [s.id]);
    res.json({ ...s, items, returns });
  }));

  app.post('/sales/:id/return', g(), h(async (req, res) => {
    const sid = id(req.params.id), biz = req.u.business_id, reason = String(req.body?.reason || '').trim().slice(0, 200);
    if (reason.length < 3) throw E(400, 'Escribe el motivo de la devolución (por ejemplo: producto en mal estado).');
    const out = await db.tx(async (t) => {
      const [lock] = await t.query('SELECT id FROM sales WHERE id=$1 AND business_id=$2 FOR UPDATE', [sid, biz]);
      if (!lock) throw E(404, 'No encontré esa venta.', 'not_found');
      const s = await load(t, biz, sid);
      if ((await t.query("SELECT 1 FROM invoices WHERE sale_id=$1 AND status='stamped'", [sid])).length) throw E(409, 'Esta venta ya tiene una factura. Cancela la factura (Facturación) antes de hacer la devolución.', 'conflict');
      if (s.order_id) throw E(409, 'Esta venta salió de un pedido en línea: cancela el pedido desde Pedidos.', 'conflict');
      const items = await t.query('SELECT id, product_id, name, qty, returned_qty, price::float8 price, discount::float8 discount FROM sale_items WHERE sale_id=$1 ORDER BY id FOR UPDATE', [sid]);
      let want;
      if (req.body?.all) want = items.filter((i) => i.qty > i.returned_qty).map((i) => ({ item: i, qty: i.qty - i.returned_qty }));
      else {
        if (!Array.isArray(req.body?.items) || !req.body.items.length) throw E(400, 'Elige qué piezas se devuelven.');
        const seen = new Set(); want = [];
        for (const x of req.body.items) {
          const item = items.find((i) => i.id === String(x.sale_item_id).toLowerCase()), qty = Number(x.qty);
          if (!item) throw E(404, 'Uno de los productos no es de esta venta.', 'not_found');
          if (seen.has(item.id)) throw E(400, 'Un producto aparece dos veces.');
          seen.add(item.id);
          if (!Number.isInteger(qty) || qty < 1) throw E(400, 'La cantidad a devolver debe ser un entero mayor a 0.');
          if (qty > item.qty - item.returned_qty) throw E(409, `De ${item.name} solo quedan ${item.qty - item.returned_qty} por devolver.`, 'conflict');
          want.push({ item, qty });
        }
      }
      if (!want.length) throw E(409, 'Esta venta ya se devolvió completa.', 'conflict');
      let amount = 0; const lines = [];
      for (const { item, qty } of want) {
        const a = refundFor(lineNet(item.price, item.qty, item.discount), item.qty, item.returned_qty, qty);
        amount = round2(amount + a); lines.push({ item, qty, amount: a });
      }
      const fullNow = items.every((i) => i.qty - i.returned_qty - (want.find((x) => x.item.id === i.id)?.qty || 0) === 0);
      const [r] = await t.query('INSERT INTO sale_returns(business_id,sale_id,branch_id,user_id,reason,amount,is_full) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id', [biz, sid, s.branch_id, req.u.id, reason, amount, fullNow]);
      for (const l of lines) {
        await t.query('INSERT INTO sale_return_items(business_id,return_id,sale_item_id,product_id,qty,amount) VALUES($1,$2,$3,$4,$5,$6)', [biz, r.id, l.item.id, l.item.product_id, l.qty, l.amount]);
        await t.query('UPDATE sale_items SET returned_qty = returned_qty + $2 WHERE id=$1', [l.item.id, l.qty]);
        if (l.item.product_id) { await lockStock(t, biz, s.branch_id, l.item.product_id); await moveStock(t, { biz, branchId: s.branch_id, productId: l.item.product_id, delta: l.qty, kind: 'return', refType: 'sale', refId: sid, userId: req.u.id }); }
      }
      const newReturned = round2(s.returned + amount);
      await t.query('UPDATE sales SET returned=$2, voided_at = CASE WHEN $3 THEN now() ELSE voided_at END WHERE id=$1', [sid, newReturned, fullNow]);
      // Fiado: baja la deuda hasta donde alcance; si el cliente ya había pagado, el resto es dinero que se le regresa.
      let credit = 0;
      if (s.payment_type === 'credit' && s.customer_id) {
        const [{ b }] = await t.query("SELECT COALESCE(SUM(CASE kind WHEN 'charge' THEN amount ELSE -amount END),0)::float8 b FROM receivable_entries WHERE customer_id=$1", [s.customer_id]);
        credit = round2(Math.min(amount, Math.max(0, b)));
        if (credit > 0) await t.query("INSERT INTO receivable_entries(business_id,customer_id,kind,amount,sale_id,created_by) VALUES($1,$2,'refund',$3,$4,$5)", [biz, s.customer_id, credit, sid, req.u.id]);
        await t.query('UPDATE sale_returns SET credit_applied=$2 WHERE id=$1', [r.id, credit]);
      }
      // Puntos: se revierte la parte proporcional de lo ganado (nunca más de lo ganado).
      let pointsBack = 0;
      if (s.customer_id) {
        const [{ earned, back }] = await t.query("SELECT COALESCE(sum(points) FILTER (WHERE kind='earn'),0)::int earned, COALESCE(-sum(points) FILTER (WHERE kind='adjust' AND points<0),0)::int back FROM loyalty_ledger WHERE sale_id=$1", [sid]);
        const target = fullNow ? earned : Math.round(earned * newReturned / s.total);
        pointsBack = Math.max(0, target - back);
        if (pointsBack > 0) await t.query("INSERT INTO loyalty_ledger(business_id,customer_id,kind,points,sale_id,note,user_id) VALUES($1,$2,'adjust',$3,$4,'Devolución',$5)", [biz, s.customer_id, -pointsBack, sid, req.u.id]);
      }
      let couponBack = false;
      if (fullNow && s.coupon_id) { couponBack = (await t.query('UPDATE coupon_redemptions SET reverted_at=now() WHERE sale_id=$1 AND reverted_at IS NULL RETURNING id', [sid])).length > 0; }
      await aud(t, req.u, 'sale.return', 'sale', sid, { return_id: r.id, amount, full: fullNow, reason, items: lines.map((l) => ({ name: l.item.name, qty: l.qty })), points_reverted: pointsBack, coupon_reverted: couponBack, credit_applied: credit });
      await emit(t, biz, 'sale.returned', { sale_id: sid, return_id: r.id, branch_id: s.branch_id, amount, full: fullNow });
      return { return_id: r.id, refund_total: amount, full: fullNow, credit_applied: credit, cash_to_return: round2(amount - credit), points_reverted: pointsBack, coupon_reverted: couponBack };
    });
    res.status(201).json(out);
  }));
}
