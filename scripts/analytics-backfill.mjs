// Reconstruye la tabla de hechos del tablero desde las ventas. Es seguro repetirlo.
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { backfill } from '../src/analytics.js';
try { process.loadEnvFile?.('.env'); } catch {}
const db = await openDb(); await migrate(db);
for (const b of await db.query('SELECT id, name FROM businesses')) console.log(`${b.name}: ${await backfill(db, b.id)} renglones`);
await db.close?.(); process.exit(0);
