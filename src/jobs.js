// Tarea diaria: corre con cron (ej. 20:00 hora de México):  node src/jobs.js
import { pathToFileURL } from 'node:url';
import { money, sendWhatsApp } from './whatsapp.js';
const LOCAL = "AT TIME ZONE 'America/Mexico_City'";

export async function dailyMessages(db, businessId) {
  const out = [];
  const brs = (await db.query("SELECT 1 FROM business_modules WHERE business_id=$1 AND module='branches' AND enabled", [businessId])).length
    ? await db.query('SELECT id, name FROM branches WHERE business_id=$1 AND active ORDER BY is_main DESC, name', [businessId]) : [];
  const perBranch = brs.length > 1;   // con varias sedes, el total esconde faltantes locales: avisamos por sucursal
  if (perBranch) {
    const low = await db.query('SELECT b.name branch, p.name, bi.stock FROM branch_inventory bi JOIN products p ON p.id=bi.product_id JOIN branches b ON b.id=bi.branch_id WHERE bi.business_id=$1 AND b.active AND p.active AND bi.stock<=p.min_stock ORDER BY b.name, bi.stock, p.name', [businessId]);
    const by = new Map(); for (const r of low) { if (!by.has(r.branch)) by.set(r.branch, []); by.get(r.branch).push(`${r.name} (${r.stock})`); }
    if (by.size) out.push({ kind: 'low_stock', body: '⚠️ Se te acaba: ' + [...by].map(([b, xs]) => `${b}: ${xs.slice(0, 6).join(', ')}`).join(' · ') + '.' });
  } else {
    const low = await db.query('SELECT name, stock FROM products WHERE business_id=$1 AND active AND stock<=min_stock ORDER BY stock, name LIMIT 10', [businessId]);
    if (low.length) out.push({ kind: 'low_stock', body: '⚠️ Se te acaba: ' + low.map((p) => `${p.name} (${p.stock})`).join(', ') + '.' });
  }
  const bills = await db.query(
    `SELECT s.name supplier, (b.amount - COALESCE(SUM(p.amount),0))::float8 balance, to_char(b.due_date,'DD/MM') due, (b.due_date < current_date) overdue
     FROM supplier_bills b JOIN suppliers s ON s.id=b.supplier_id LEFT JOIN supplier_payments p ON p.bill_id=b.id
     WHERE b.business_id=$1 GROUP BY b.id, s.name HAVING b.amount - COALESCE(SUM(p.amount),0) > 0 AND b.due_date <= current_date + 3 ORDER BY b.due_date`, [businessId]);
  if (bills.length) out.push({ kind: 'bills_due', body: '💸 Por pagar: ' + bills.map((b) => `${b.supplier} ${money(b.balance)} (${b.overdue ? 'venció' : 'vence'} ${b.due})`).join('; ') + '.' });
  const [cut] = await db.query(`SELECT count(*) FILTER (WHERE voided_at IS NULL)::int n, COALESCE(sum(total-returned),0)::float8 total FROM sales WHERE business_id=$1 AND (created_at ${LOCAL})::date = (now() ${LOCAL})::date`, [businessId]);
  let split = '';
  if (perBranch) {
    const rows = await db.query(`SELECT b.name, COALESCE(sum(s.total - s.returned),0)::float8 total FROM branches b LEFT JOIN sales s ON s.branch_id=b.id AND (s.created_at ${LOCAL})::date = (now() ${LOCAL})::date WHERE b.business_id=$1 AND b.active GROUP BY b.id ORDER BY b.is_main DESC, b.name`, [businessId]);
    split = ' (' + rows.map((r) => `${r.name} ${money(r.total)}`).join(' · ') + ')';
  }
  out.push({ kind: 'daily_cut', body: `📊 Corte de hoy: vendiste ${money(cut.total)} en ${cut.n} venta(s)${split}.` });
  return out;
}

// Limpieza de tablas que crecen sin parar (C5.9). Devuelve cuántas filas borró de cada una.
export async function cleanup(db, { outboxDays = 30, notifDays = 90 } = {}) {
  const n = async (sql, p = []) => (await db.query(sql + ' RETURNING 1', p)).length;
  return {
    outbox_events: await n("DELETE FROM outbox_events WHERE (processed_at IS NOT NULL OR dead) AND created_at < now() - make_interval(days => $1::int)", [outboxDays]),
    notification_log: await n('DELETE FROM notification_log WHERE created_at < now() - make_interval(days => $1::int)', [notifDays]),
    auth_throttle: await n("DELETE FROM auth_throttle WHERE updated_at < now() - interval '2 days' AND (locked_until IS NULL OR locked_until < now())"),
  };
}

export async function runDaily(db, send = sendWhatsApp) {
  const bizs = await db.query(`SELECT b.id, (SELECT phone FROM users WHERE business_id=b.id AND role='owner' AND active AND phone IS NOT NULL LIMIT 1) phone
    FROM businesses b JOIN business_modules m ON m.business_id=b.id AND m.module='whatsapp' AND m.enabled`);
  let sent = 0;
  for (const b of bizs) {
    if (!b.phone) continue;
    for (const m of await dailyMessages(db, b.id)) {
      const res = await send({ to: b.phone, body: m.body });
      await db.query('INSERT INTO notification_log(business_id,kind,to_phone,body,status,provider_id) VALUES($1,$2,$3,$4,$5,$6)', [b.id, m.kind, b.phone, m.body, res.status, res.providerId || null]);
      sent++;
    }
  }
  return sent;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { openDb } = await import('./db.js');
  const db = await openDb();
  console.log('Avisos generados:', await runDaily(db));
  console.log('Limpieza:', await cleanup(db));
  await db.close();
}
