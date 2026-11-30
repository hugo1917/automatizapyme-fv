// Borra la base local y vuelve a cargar los datos de ejemplo. Pide confirmación: node scripts/reset-demo.mjs --si
import { DATA_DIR, PG_DIR, existsSync, rmSync, serverRunning } from './_lib.mjs';
if (await serverRunning()) { console.error('Cierra AutomatizaPyme primero (Ctrl+C).'); process.exit(1); }
if (process.argv[2] !== '--si') { console.error(`Esto BORRA toda la base en ${DATA_DIR}. Haz un respaldo antes (npm run backup). Si estás seguro:  npm run reset-demo -- --si`); process.exit(1); }
if (existsSync(PG_DIR)) rmSync(PG_DIR, { recursive: true, force: true });
const { openDb } = await import('../src/db.js'); const { migrate } = await import('../src/migrate.js'); const { seedMinisuper, DEMO_LOGINS } = await import('../db/seed.js');
const db = await openDb({ dataDir: PG_DIR }); await migrate(db); await seedMinisuper(db); await db.close();
console.log('Base reiniciada con datos de ejemplo. Accesos:', DEMO_LOGINS);
