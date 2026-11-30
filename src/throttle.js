// Límite de intentos persistido en la base (sirve con varias instancias, sin Redis).
export async function lockedMinutes(db, key) {
  const [r] = await db.query('SELECT locked_until FROM auth_throttle WHERE key=$1 AND locked_until > now()', [key]);
  return r ? Math.max(1, Math.ceil((new Date(r.locked_until) - Date.now()) / 60000)) : 0;
}
export async function hit(db, key, { max, windowMin, lockMin }) {
  const [r] = await db.query(
    `INSERT INTO auth_throttle(key, failures, updated_at) VALUES($1, 1, now())
     ON CONFLICT (key) DO UPDATE SET
       failures = CASE WHEN auth_throttle.updated_at < now() - make_interval(mins => $2::int) THEN 1 ELSE auth_throttle.failures + 1 END,
       updated_at = now()
     RETURNING failures`, [key, windowMin]);
  if (r.failures >= max) await db.query('UPDATE auth_throttle SET locked_until = now() + make_interval(mins => $2::int) WHERE key=$1', [key, lockMin]);
  return r.failures;
}
export const clear = (db, key) => db.query('DELETE FROM auth_throttle WHERE key=$1', [key]);
