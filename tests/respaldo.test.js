// Q5: respaldar → destruir datos → restaurar → los totales coinciden (con los scripts reales npm run backup / restore).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedMinisuper } from '../db/seed.js';

const totals = async (db) => (await db.query(`SELECT (SELECT count(*)::int FROM sales) ventas, (SELECT coalesce(sum(total),0)::float8 FROM sales) total_ventas,
  (SELECT coalesce(sum(stock),0)::int FROM branch_inventory) stock, (SELECT count(*)::int FROM products) productos, (SELECT count(*)::int FROM users) usuarios, (SELECT count(*)::int FROM audit_log) bitacora`))[0];

test('respaldo y restauración: los totales coinciden y existe respaldo de seguridad', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ap-rst-')), env = { ...process.env, DATA_DIR: dir, BACKUP_DIR: join(dir, 'backups'), PORT: '59123', DATABASE_URL: '' };
  delete env.DATABASE_URL;
  try {
    let db = await openDb({ dataDir: join(dir, 'pg') }); await migrate(db); await seedMinisuper(db);
    const antes = await totals(db); assert.ok(antes.ventas > 0 && antes.productos > 0, 'hay datos de prueba');
    await db.close();
    const b = spawnSync('node', ['scripts/backup.mjs'], { env, encoding: 'utf8' }); assert.equal(b.status, 0, b.stderr + b.stdout);
    assert.ok(readdirSync(join(dir, 'backups')).some((f) => /\.tar\.gz$/.test(f)), 'se creó el archivo de respaldo');
    db = await openDb({ dataDir: join(dir, 'pg') });
    await db.query('TRUNCATE sales CASCADE'); await db.query('UPDATE branch_inventory SET stock = 0');
    assert.equal((await totals(db)).ventas, 0, 'los datos se perdieron'); await db.close();
    const r = spawnSync('node', ['scripts/restore.mjs'], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(readdirSync(join(dir, 'backups')).some((f) => f.includes('antes-de-restaurar')), 'guardó un respaldo de seguridad antes de reemplazar');
    db = await openDb({ dataDir: join(dir, 'pg') }); const despues = await totals(db); await db.close();
    assert.deepEqual(despues, antes, 'los totales después de restaurar son idénticos');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
