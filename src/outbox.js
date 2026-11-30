// Outbox transaccional: el evento se guarda en la MISMA transacción que la operación (no se pierde ni se duplica
// si la operación falla). Los workers lo consumen con reintentos y "dead letter".
import { inc } from './obs.js';

export const emit = (t, businessId, type, payload = {}) =>
  t.query('INSERT INTO outbox_events(business_id,type,payload) VALUES($1,$2,$3::jsonb)', [businessId, type, JSON.stringify(payload)]);

// La CTE MATERIALIZED se evalúa una sola vez, así que LIMIT se respeta aunque haya varios procesos reclamando.
export const claim = (db, { limit = 20, leaseSec = 60 } = {}) => db.query(
  `WITH picked AS MATERIALIZED (
     SELECT id FROM outbox_events
     WHERE processed_at IS NULL AND NOT dead AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until < now())
     ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
   UPDATE outbox_events e SET locked_until = now() + make_interval(secs => $2::int), attempts = e.attempts + 1
   FROM picked WHERE e.id = picked.id
   RETURNING e.id, e.business_id, e.type, e.payload, e.attempts`, [limit, leaseSec]);

const done = (db, id) => db.query('UPDATE outbox_events SET processed_at = now(), locked_until = NULL WHERE id=$1', [id]);
async function fail(db, evt, err, maxAttempts) {
  const dead = evt.attempts >= maxAttempts, wait = Math.min(3600, 30 * 2 ** (evt.attempts - 1));
  await db.query('UPDATE outbox_events SET last_error=$2, locked_until=NULL, dead=$3, next_attempt_at = now() + make_interval(secs => $4::int) WHERE id=$1',
    [evt.id, String(err?.message || err).slice(0, 500), dead, wait]);
}
export async function runOnce(db, handlers, { maxAttempts = 8, ...opts } = {}) {
  const events = await claim(db, opts);
  for (const e of events) {
    try { await (handlers[e.type] || handlers['*'])?.(e, db); await done(db, e.id); inc('outbox_processed_total', { type: e.type }); }
    catch (err) { await fail(db, e, err, maxAttempts); inc('outbox_failed_total', { type: e.type }); }
  }
  return events.length;
}
export async function stats(db) {
  const [r] = await db.query(`SELECT count(*) FILTER (WHERE processed_at IS NULL AND NOT dead)::int pending, count(*) FILTER (WHERE dead)::int dead,
    COALESCE(EXTRACT(epoch FROM now() - min(created_at) FILTER (WHERE processed_at IS NULL AND NOT dead)), 0)::float8 oldest FROM outbox_events`);
  return r;
}
