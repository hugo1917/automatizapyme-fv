process.env.LOG_LEVEL = 'silent';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createApp } from '../src/app.js';
import { seedMinisuper, DEMO_LOGINS } from '../db/seed.js';

// Por omisión usa PGlite (PostgreSQL en proceso). Con TEST_PG=postgresql://usuario:clave@host:5432/postgres
// crea una base temporal en un PostgreSQL real por cada prueba.
async function openTestDb() {
  if (!process.env.TEST_PG) { const db = await openDb({ url: undefined }); return { db, drop: () => db.close() }; }
  const { default: pg } = await import('pg');
  const name = 't_' + randomUUID().replace(/-/g, '').slice(0, 12);
  const admin = async (sql) => { const c = new pg.Client({ connectionString: process.env.TEST_PG }); await c.connect(); await c.query(sql); await c.end(); };
  await admin(`CREATE DATABASE ${name}`);
  const u = new URL(process.env.TEST_PG); u.pathname = '/' + name;
  const db = await openDb({ url: u.toString() });
  return { db, drop: async () => { await db.close(); await admin(`DROP DATABASE ${name} WITH (FORCE)`); } };
}

export async function boot({ seed = true, appOptions = {} } = {}) {
  const { db, drop } = await openTestDb();
  await migrate(db);
  const ids = seed ? await seedMinisuper(db) : null;
  const app = createApp(db, { secret: 'test-secret', ...appOptions });
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const call = async (token, method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : type.includes('text') ? await r.text() : Buffer.from(await r.arrayBuffer()) };
  };
  const login = async (who) => (await call(null, 'POST', '/auth/login', DEMO_LOGINS[who])).body.token;
  return { db, app, ids, call, login, base, close: async () => { srv.close(); await drop(); } };
}
