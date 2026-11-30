// Proceso aparte para eventos y campañas (usa WORKER_INLINE=0 en el servidor). Requiere PostgreSQL externo (DATABASE_URL).
import { openDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { startWorker } from '../src/worker.js';
try { process.loadEnvFile?.('.env'); } catch {}
if (!process.env.DATABASE_URL) { console.error('El worker separado necesita DATABASE_URL (PostgreSQL). Con la base local integrada déjalo dentro del servidor (WORKER_INLINE=1).'); process.exit(1); }
const db = await openDb(); await migrate(db); startWorker(db); console.log('Worker en marcha.');
