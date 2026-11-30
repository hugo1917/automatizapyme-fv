// Reentrena el pronóstico de todos los negocios (o de uno: npm run forecast -- <business_id>) y muestra el resumen.
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { runForecast } from '../src/forecast.js';
try { process.loadEnvFile?.('.env'); } catch {}
const db = await openDb(); await migrate(db);
const only = process.argv[2], list = await db.query('SELECT id, name FROM businesses' + (only ? ' WHERE id=$1' : ''), only ? [only] : []);
for (const b of list) { const r = await runForecast(db, b.id); console.log(`${b.name}: ${r.series} series pronosticadas (corrida ${r.run_id})`); }
await db.close?.(); process.exit(0);
