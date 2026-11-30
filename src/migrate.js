import { readdirSync, readFileSync } from 'node:fs';
const dir = new URL('../db/migrations/', import.meta.url);
export async function migrate(db, { max } = {}) {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (max && f.slice(0, 3) > max) break;
    if ((await db.query('SELECT 1 FROM schema_migrations WHERE name=$1', [f])).length) continue;
    await db.exec(readFileSync(new URL(f, dir), 'utf8'));
    await db.query('INSERT INTO schema_migrations(name) VALUES($1)', [f]);
  }
}
