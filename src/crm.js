// CRM (clientes, segmentos, consentimientos, derechos ARCO), lealtad (puntos o sellos) y cupones.
import { randomBytes } from 'node:crypto';
import { normPhone, clean } from './orders.js';
import { segment, RULES, SEGMENTS, settings, pointsBalance, round2 } from './loyalty.js';

const TZ = "'America/Mexico_City'";
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const statsSql = (extra = '') => `
  SELECT c.id, c.name, c.phone, c.email, c.source, c.consent_orders, c.consent_marketing, c.consent_at, c.created_at,
    COUNT(s.id)::int purchases, COALESCE(SUM(s.total - s.returned),0)::float8 spent,
    to_char(MIN(s.created_at AT TIME ZONE ${TZ}),'YYYY-MM-DD') first_purchase, to_char(MAX(s.created_at AT TIME ZONE ${TZ}),'YYYY-MM-DD') last_purchase,
    ((now() AT TIME ZONE ${TZ})::date - (MIN(s.created_at) AT TIME ZONE ${TZ})::date)::int first_days,
    ((now() AT TIME ZONE ${TZ})::date - (MAX(s.created_at) AT TIME ZONE ${TZ})::date)::int last_days,
    ((MAX(s.created_at) AT TIME ZONE ${TZ})::date - (MIN(s.created_at) AT TIME ZONE ${TZ})::date)::float8 / NULLIF(COUNT(s.id) - 1, 0) avg_gap,
    COUNT(s.id) FILTER (WHERE s.created_at >= now() - interval '${RULES.frequentWindowDays} days')::int recent60,
    COALESCE((SELECT sum(l.points) FROM loyalty_ledger l WHERE l.customer_id = c.id), 0)::int points
  FROM customers c LEFT JOIN sales s ON s.customer_id = c.id AND s.voided_at IS NULL
  WHERE c.business_id = $1 AND c.erased_at IS NULL ${extra} GROUP BY c.id`;
const view = (r) => {
  const seg = segment({ purchases: r.purchases, firstDays: r.first_days, lastDays: r.last_days, recent60: r.recent60, avgGap: r.avg_gap });
  return { ...r, avg_ticket: r.purchases ? round2(r.spent / r.purchases) : 0, segment: seg.key, segment_label: SEGMENTS[seg.key], why: seg.why };
};

export function mountCrm(app, d) {
  const { db, h, guard, E, id, modOn, aud } = d;
  const biz = (req) => req.u.business_id;
  const code = async (t, b, prefix) => {
    for (let i = 0; i < 8; i++) {
      let c = prefix; for (const x of randomBytes(5)) c += ALPHA[x % ALPHA.length];
      if (!(await t.query('SELECT 1 FROM coupons WHERE business_id=$1 AND upper(code)=$2', [b, c])).length) return c;
    }
    throw E(500, 'No se pudo generar el código.');
  };

  // ---------- CRM ----------
  app.get('/crm/summary', guard('crm.read', 'crm'), h(async (req, res) => {
    const rows = (await db.query(statsSql(), [biz(req)])).map(view), counts = Object.fromEntries(Object.keys(SEGMENTS).map((k) => [k, 0]));
    for (const r of rows) counts[r.segment]++;
    res.json({ customers: rows.length, segments: Object.entries(SEGMENTS).map(([key, label]) => ({ key, label, count: counts[key] })),
      with_marketing_consent: rows.filter((r) => r.consent_marketing).length, points_outstanding: rows.reduce((a, r) => a + r.points, 0), rules: RULES });
  }));
  app.get('/crm/customers', guard('crm.read', 'crm'), h(async (req, res) => {
    const q = clean(req.query.q, 40), seg = String(req.query.segment || ''), limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200), offset = Math.max(parseInt(req.query.offset) || 0, 0);
    let rows = (await db.query(statsSql(q ? "AND (position(lower($2) in lower(c.name)) > 0 OR position($2 in COALESCE(c.phone,'')) > 0)" : ''), q ? [biz(req), q] : [biz(req)])).map(view);
    if (seg) rows = rows.filter((r) => r.segment === seg);
    rows.sort((a, b) => (b.last_purchase || '').localeCompare(a.last_purchase || '') || a.name.localeCompare(b.name));
    res.json({ total: rows.length, customers: rows.slice(offset, offset + limit) });
  }));
  app.get('/crm/customers/:id', guard('crm.read', 'crm'), h(async (req, res) => {
    const cid = id(req.params.id), b = biz(req);
    const [row] = await db.query(statsSql('AND c.id=$2'), [b, cid]);
    if (!row) throw E(404, 'No encontré a ese cliente.', 'not_found');
    const c = view(row);
    [c.notes] = (await db.query('SELECT notes FROM customers WHERE id=$1', [cid])).map((x) => x.notes);
    c.recent_purchases = await db.query('SELECT s.id, s.created_at, s.total::float8 total, s.discount::float8 discount, s.payment_type, br.name branch FROM sales s JOIN branches br ON br.id=s.branch_id WHERE s.customer_id=$1 ORDER BY s.created_at DESC LIMIT 10', [cid]);
    c.orders = await db.query('SELECT code, status, total::float8 total, created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 10', [cid]);
    c.consents = await db.query('SELECT kind, value, source, note, created_at FROM consent_log WHERE customer_id=$1 ORDER BY id DESC LIMIT 20', [cid]);
    if (await modOn(b, 'loyalty')) {
      c.loyalty = { balance: c.points, settings: await settings(db, b),
        ledger: await db.query('SELECT kind, points, note, created_at FROM loyalty_ledger WHERE customer_id=$1 ORDER BY id DESC LIMIT 10', [cid]),
        coupons: await db.query("SELECT code, kind, value::float8 value, to_char(valid_to,'YYYY-MM-DD') valid_to, active, (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id=coupons.id AND r.reverted_at IS NULL)::int uses FROM coupons WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 10", [cid]) };
    }
    res.json(c);
  }));
  app.patch('/crm/customers/:id', guard('crm.write', 'crm'), h(async (req, res) => {
    const cid = id(req.params.id), b = req.body || {};
    const name = b.name === undefined ? null : clean(b.name, 80), email = b.email === undefined ? null : clean(b.email, 120), notes = b.notes === undefined ? null : clean(b.notes, 500);
    if (name !== null && name.length < 2) throw E(400, 'Escribe el nombre del cliente.');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw E(400, 'El correo no parece válido.');
    const [r] = await db.query('UPDATE customers SET name=COALESCE($1,name), email=COALESCE($2,email), notes=COALESCE($3,notes) WHERE id=$4 AND business_id=$5 AND erased_at IS NULL RETURNING id,name,email', [name, email, notes, cid, biz(req)]);
    if (!r) throw E(404, 'No encontré a ese cliente.', 'not_found');
    res.json(r);
  }));
  // Permisos del cliente: quitarlos siempre se puede; registrar que aceptó exige dejar constancia de cómo lo dio.
  app.post('/crm/customers/:id/consent', guard('crm.write', 'crm'), h(async (req, res) => {
    const cid = id(req.params.id), kind = req.body?.kind, value = req.body?.value === true, note = clean(req.body?.note, 200);
    if (!['orders', 'marketing'].includes(kind)) throw E(400, 'Elige qué permiso cambias: avisos de pedidos o promociones.');
    if (value && note.length < 5) throw E(400, 'Para registrar que la persona aceptó, escribe cómo lo dio (por ejemplo: “lo aceptó en mostrador el 12/10”).');
    await db.tx(async (t) => {
      const [c] = await t.query('SELECT consent_orders, consent_marketing FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL FOR UPDATE', [cid, biz(req)]);
      if (!c) throw E(404, 'No encontré a ese cliente.', 'not_found');
      const col = kind === 'orders' ? 'consent_orders' : 'consent_marketing';
      if (c[col] === value) throw E(409, 'Ya estaba así.', 'conflict');
      await t.query(`UPDATE customers SET ${col}=$2, consent_at=now() WHERE id=$1`, [cid, value]);
      await t.query("INSERT INTO consent_log(business_id,customer_id,kind,value,source,user_id,note) VALUES($1,$2,$3,$4,'staff',$5,$6)", [biz(req), cid, kind, value, req.u.id, note || null]);
      await aud(t, req.u, 'crm.consent', 'customer', cid, { kind, value });
    });
    res.json({ ok: true });
  }));
  // Derecho de ACCESO: todo lo que hay de la persona.
  app.get('/crm/customers/:id/export', guard('crm.read', 'crm'), h(async (req, res) => {
    const cid = id(req.params.id), b = biz(req);
    const [c] = await db.query('SELECT id,name,phone,email,notes,source,consent_orders,consent_marketing,consent_at,created_at FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL', [cid, b]);
    if (!c) throw E(404, 'No encontré a ese cliente.', 'not_found');
    res.setHeader('Content-Disposition', 'attachment; filename="datos-cliente.json"');
    res.json({ exported_at: new Date().toISOString(), customer: c,
      consents: await db.query('SELECT kind,value,source,note,created_at FROM consent_log WHERE customer_id=$1 ORDER BY id', [cid]),
      purchases: await db.query('SELECT id,created_at,total::float8 total,discount::float8 discount,payment_type FROM sales WHERE customer_id=$1 ORDER BY created_at', [cid]),
      fiscal: (await db.query('SELECT rfc,legal_name,regime,cfdi_use,zip,email,consent_at FROM customer_fiscal WHERE customer_id=$1', [cid]))[0] || null,
      orders: await db.query('SELECT code,status,source,total::float8 total,note,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at', [cid]),
      loyalty: await db.query('SELECT kind,points,note,created_at FROM loyalty_ledger WHERE customer_id=$1 ORDER BY id', [cid]),
      coupons: await db.query('SELECT code,kind,value::float8 value,active,created_at FROM coupons WHERE customer_id=$1', [cid]),
      receivable: await db.query('SELECT kind,amount::float8 amount,created_at FROM receivable_entries WHERE customer_id=$1 ORDER BY created_at', [cid]) });
  }));
  // Derecho de CANCELACIÓN: se borran los datos personales; las ventas se conservan sin nombre (son registros contables).
  app.post('/crm/customers/:id/forget', guard('crm.write', 'crm'), h(async (req, res) => {
    const cid = id(req.params.id);
    if (req.body?.confirm !== true) throw E(400, 'Confirma que quieres eliminar los datos de esta persona. No se puede deshacer.');
    await db.tx(async (t) => {
      const [c] = await t.query('SELECT id FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL FOR UPDATE', [cid, biz(req)]);
      if (!c) throw E(404, 'No encontré a ese cliente.', 'not_found');
      const [{ bal }] = await t.query("SELECT COALESCE(SUM(CASE kind WHEN 'charge' THEN amount ELSE -amount END),0)::float8 bal FROM receivable_entries WHERE customer_id=$1", [cid]);
      if (bal > 0) throw E(409, `Tiene un saldo pendiente de $${bal.toFixed(2)}. Cóbralo antes de eliminar sus datos.`, 'conflict');
      await t.query("UPDATE customers SET name='Cliente eliminado', phone=NULL, email=NULL, notes=NULL, consent_orders=false, consent_marketing=false, active=false, erased_at=now() WHERE id=$1", [cid]);
      await t.query('DELETE FROM customer_fiscal WHERE customer_id=$1', [cid]);   // datos fiscales: se borran (las facturas ya emitidas conservan lo que la ley exige)
      await t.query("UPDATE orders SET customer_name='Cliente eliminado', customer_phone='0000000000', note=NULL WHERE customer_id=$1", [cid]);
      await t.query("UPDATE coupons SET active=false WHERE customer_id=$1", [cid]);
      await t.query("UPDATE campaign_messages SET status = CASE WHEN status IN ('queued','sending') THEN 'skipped' ELSE status END, error = CASE WHEN status IN ('queued','sending') THEN 'Cliente eliminado' ELSE error END, phone='0000000000', params='[]' WHERE customer_id=$1", [cid]);
      for (const kind of ['orders', 'marketing']) await t.query("INSERT INTO consent_log(business_id,customer_id,kind,value,source,user_id,note) VALUES($1,$2,$3,false,'staff',$4,'Eliminación de datos (ARCO)')", [biz(req), cid, kind, req.u.id]);
      await aud(t, req.u, 'crm.forget', 'customer', cid, {});
    });
    res.json({ ok: true });
  }));
  // Mostrador: el cajero ve nombre, puntos y cupones personales (nunca el gasto ni el historial).
  app.get('/crm/lookup', guard('crm.lookup', 'crm'), h(async (req, res) => {
    const phone = normPhone(req.query.phone), b = biz(req);
    if (!phone) throw E(400, 'Escribe el teléfono a 10 dígitos.');
    const [c] = await db.query("SELECT id, name FROM customers WHERE business_id=$1 AND erased_at IS NULL AND right(regexp_replace(COALESCE(phone,''),'\\D','','g'),10)=$2 LIMIT 1", [b, phone]);
    if (!c) return res.json({ found: false });
    const out = { found: true, id: c.id, name: c.name };
    if (await modOn(b, 'loyalty')) {
      const s = await settings(db, b);
      out.points = await pointsBalance(db, c.id); out.unit = s.mode === 'stamps' ? 'sellos' : 'puntos'; out.reward = { cost: s.reward_cost, value: s.reward_value, ready: out.points >= s.reward_cost };
      out.coupons = await db.query(`SELECT code, kind, value::float8 value, to_char(valid_to,'YYYY-MM-DD') valid_to FROM coupons cp WHERE customer_id=$1 AND active AND (valid_to IS NULL OR valid_to >= (now() AT TIME ZONE ${TZ})::date)
        AND (max_uses IS NULL OR max_uses > (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id=cp.id AND r.reverted_at IS NULL)) ORDER BY created_at DESC`, [c.id]);
    }
    res.json(out);
  }));

  // ---------- Lealtad ----------
  app.get('/loyalty/settings', guard('loyalty.use', 'loyalty'), h(async (req, res) => res.json(await settings(db, biz(req)))));
  app.put('/loyalty/settings', guard('loyalty.manage', 'loyalty'), h(async (req, res) => {
    const b = req.body || {}, mode = b.mode === 'stamps' ? 'stamps' : 'points';
    const n = (v, lo, hi, msg) => { const x = Number(v); if (!(x >= lo && x <= hi)) throw E(400, msg); return x; };
    const ppp = n(b.pesos_per_point, 1, 10000, 'Los pesos por punto deben ir de 1 a 10,000.'), minp = n(b.min_purchase ?? 0, 0, 100000, 'La compra mínima no es válida.');
    const cost = Math.round(n(b.reward_cost, 1, 10000, 'Los puntos o sellos para el premio deben ir de 1 a 10,000.')), val = n(b.reward_value, 1, 10000, 'El valor del premio debe ir de $1 a $10,000.');
    const days = Math.round(n(b.reward_days, 1, 365, 'Los días de vigencia del premio deben ir de 1 a 365.'));
    await db.tx(async (t) => {
      await t.query(`INSERT INTO loyalty_settings(business_id,mode,pesos_per_point,min_purchase,reward_cost,reward_value,reward_days) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (business_id) DO UPDATE SET mode=$2,pesos_per_point=$3,min_purchase=$4,reward_cost=$5,reward_value=$6,reward_days=$7,updated_at=now()`, [biz(req), mode, ppp, minp, cost, val, days]);
      await aud(t, req.u, 'loyalty.settings', 'business', biz(req), { mode, ppp, cost, val });
    });
    res.json({ ok: true });
  }));
  // Canjear = restar puntos y entregar un cupón personal. El cliente se bloquea mientras tanto: no se canjea dos veces el mismo saldo.
  app.post('/loyalty/redeem', guard('loyalty.use', 'loyalty'), h(async (req, res) => {
    const cid = id(req.body?.customer_id), b = biz(req);
    const out = await db.tx(async (t) => {
      const [c] = await t.query('SELECT id FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL FOR UPDATE', [cid, b]);
      if (!c) throw E(404, 'No encontré a ese cliente.', 'not_found');
      const s = await settings(t, b), bal = await pointsBalance(t, cid), unit = s.mode === 'stamps' ? 'sello(s)' : 'punto(s)';
      if (bal < s.reward_cost) throw E(409, `Le faltan ${s.reward_cost - bal} ${unit}: tiene ${bal} de ${s.reward_cost}.`, 'conflict');
      const [cp] = await t.query(`INSERT INTO coupons(business_id,code,kind,value,max_uses,per_customer,valid_to,customer_id,source,note) VALUES($1,$2,'amount',$3,1,1,(now() AT TIME ZONE ${TZ})::date + $4::int,$5,'loyalty','Canje de lealtad') RETURNING id, code, value::float8 value, to_char(valid_to,'YYYY-MM-DD') valid_to`,
        [b, await code(t, b, 'PREMIO-'), s.reward_value, s.reward_days, cid]);
      await t.query("INSERT INTO loyalty_ledger(business_id,customer_id,kind,points,coupon_id,note,user_id) VALUES($1,$2,'redeem',$3,$4,'Canje por cupón',$5)", [b, cid, -s.reward_cost, cp.id, req.u.id]);
      await aud(t, req.u, 'loyalty.redeem', 'customer', cid, { coupon: cp.code, cost: s.reward_cost });
      return { coupon: cp, balance: bal - s.reward_cost };
    });
    res.status(201).json(out);
  }));
  app.post('/loyalty/adjust', guard('loyalty.manage', 'loyalty'), h(async (req, res) => {   // correcciones o cortesías
    const cid = id(req.body?.customer_id), pts = Math.round(Number(req.body?.points)), note = clean(req.body?.note, 120);
    if (!Number.isFinite(pts) || pts === 0 || Math.abs(pts) > 10000) throw E(400, 'Escribe cuántos puntos sumas o restas.');
    if (note.length < 3) throw E(400, 'Escribe el motivo del ajuste.');
    const out = await db.tx(async (t) => {
      if (!(await t.query('SELECT 1 FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL FOR UPDATE', [cid, biz(req)])).length) throw E(404, 'No encontré a ese cliente.', 'not_found');
      const bal = await pointsBalance(t, cid);
      if (bal + pts < 0) throw E(409, `Solo tiene ${bal}; no puedes restar ${-pts}.`, 'conflict');
      await t.query("INSERT INTO loyalty_ledger(business_id,customer_id,kind,points,note,user_id) VALUES($1,$2,'adjust',$3,$4,$5)", [biz(req), cid, pts, note, req.u.id]);
      await aud(t, req.u, 'loyalty.adjust', 'customer', cid, { points: pts, note });
      return { balance: bal + pts };
    });
    res.json(out);
  }));

  // ---------- Cupones ----------
  app.get('/coupons', guard('loyalty.manage', 'loyalty'), h(async (req, res) => res.json(await db.query(
    `SELECT c.id, c.code, c.kind, c.value::float8 value, c.min_purchase::float8 min_purchase, c.max_uses, c.per_customer, to_char(c.valid_from,'YYYY-MM-DD') valid_from, to_char(c.valid_to,'YYYY-MM-DD') valid_to,
            c.active, c.source, c.note, cu.name customer_name, (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id=c.id AND r.reverted_at IS NULL)::int uses
     FROM coupons c LEFT JOIN customers cu ON cu.id=c.customer_id WHERE c.business_id=$1 ORDER BY c.created_at DESC LIMIT 200`, [biz(req)]))));
  app.post('/coupons', guard('loyalty.manage', 'loyalty'), h(async (req, res) => {
    const b = req.body || {}, kind = b.kind, value = Number(b.value), c0 = b.code ? String(b.code).trim().toUpperCase() : null;
    if (c0 && !/^[A-Z0-9-]{4,20}$/.test(c0)) throw E(400, 'El código debe tener de 4 a 20 letras, números o guiones.');
    if (!['percent', 'amount'].includes(kind)) throw E(400, 'Elige si el cupón es un porcentaje o un monto.');
    if (!(value > 0) || (kind === 'percent' && value > 100)) throw E(400, kind === 'percent' ? 'El porcentaje debe ir de 1 a 100.' : 'El monto debe ser mayor a 0.');
    const minp = Number(b.min_purchase ?? 0), per = Math.round(Number(b.per_customer ?? 1)), maxu = b.max_uses ? Math.round(Number(b.max_uses)) : null;
    if (!(minp >= 0) || !(per >= 1) || (maxu !== null && !(maxu >= 1))) throw E(400, 'Revisa la compra mínima y los límites de uso.');
    for (const k of ['valid_from', 'valid_to']) if (b[k] && !DATE.test(b[k])) throw E(400, 'Las fechas deben ir como AAAA-MM-DD.');
    if (b.valid_from && b.valid_to && b.valid_to < b.valid_from) throw E(400, 'La fecha final no puede ser antes de la inicial.');
    try {
      const out = await db.tx(async (t) => {
        if (b.customer_id && !(await t.query('SELECT 1 FROM customers WHERE id=$1 AND business_id=$2 AND erased_at IS NULL', [id(b.customer_id), biz(req)])).length) throw E(404, 'No encontré a ese cliente.', 'not_found');
        const [cp] = await t.query('INSERT INTO coupons(business_id,code,kind,value,min_purchase,max_uses,per_customer,valid_from,valid_to,customer_id,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, code',
          [biz(req), c0 || await code(t, biz(req), ''), kind, value, minp, maxu, per, b.valid_from || null, b.valid_to || null, b.customer_id || null, clean(b.note, 120) || null]);
        await aud(t, req.u, 'coupon.create', 'coupon', cp.id, { code: cp.code, kind, value });
        return cp;
      });
      res.status(201).json(out);
    } catch (e) { if (e.code === '23505') throw E(409, 'Ya existe un cupón con ese código.', 'conflict'); throw e; }
  }));
  app.patch('/coupons/:id', guard('loyalty.manage', 'loyalty'), h(async (req, res) => {
    if (typeof req.body?.active !== 'boolean') throw E(400, 'Indica si el cupón queda activo o no.');
    const [r] = await db.query('UPDATE coupons SET active=$1 WHERE id=$2 AND business_id=$3 RETURNING id, code, active', [req.body.active, id(req.params.id), biz(req)]);
    if (!r) throw E(404, 'No encontré ese cupón.', 'not_found');
    res.json(r);
  }));
}

export { statsSql, view };
