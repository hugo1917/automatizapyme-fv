import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import https from 'node:https';
import { openDb, verifyIsolation } from './db.js';
import { migrate } from './migrate.js';
import { createApp } from './app.js';
import { startWorker } from './worker.js';
import { log } from './obs.js';
import { seedMinisuper, DEMO_LOGINS } from '../db/seed.js';

const prod = () => process.env.NODE_ENV === 'production';
try { process.loadEnvFile?.('.env'); } catch { /* sin .env: se usan los valores por omisión */ }
const DATA_DIR = process.env.DATA_DIR || './data';
if (!process.env.DATABASE_URL) mkdirSync(DATA_DIR, { recursive: true });
const db = await openDb({ dataDir: process.env.DATABASE_URL ? undefined : join(DATA_DIR, 'pg') });
await migrate(db);

if (process.env.SEED_DEMO && !(await db.query('SELECT 1 FROM businesses LIMIT 1')).length) {
  if (prod() && process.env.ALLOW_DEMO_IN_PROD !== '1') log('warn', 'seed_demo_ignorado_en_produccion');
  else { await seedMinisuper(db); console.log('Datos de ejemplo cargados. Accesos:', DEMO_LOGINS); }
}

// Seguridad: el aislamiento por negocio debe funcionar; en producción, si no, no arrancamos.
if (!(await verifyIsolation(db))) {
  const msg = 'El aislamiento por negocio (RLS) no está activo: revisa que el rol app_runtime exista y que el usuario de la base pueda usarlo.';
  if (prod()) throw new Error(msg);
  log('warn', 'rls_no_verificado', { msg });
}

if (prod() && (process.env.WHATSAPP_TOKEN || process.env.WHATSAPP_PHONE_ID) && !process.env.WHATSAPP_APP_SECRET) throw new Error('Falta WHATSAPP_APP_SECRET: sin él cualquiera podría mandar bajas o estados falsos al webhook de WhatsApp.');
const secret = process.env.APP_SECRET;
if (!secret && prod()) throw new Error('Falta APP_SECRET.');
if (process.env.WORKER_INLINE !== '0') startWorker(db);
const port = Number(process.env.PORT || 3000), host = process.env.HOST || '0.0.0.0';
const app = createApp(db, { secret: secret || 'dev-secret-change-me' });
const server = process.env.HTTPS_KEY && process.env.HTTPS_CERT
  ? https.createServer({ key: readFileSync(process.env.HTTPS_KEY), cert: readFileSync(process.env.HTTPS_CERT) }, app)
  : app;
server.listen(port, host, () => console.log(`AutomatizaPyme listo en ${process.env.HTTPS_KEY ? 'https' : 'http'}://localhost:${port} (escuchando en ${host})`));
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `El puerto ${port} ya está en uso. Cierra la otra ventana de AutomatizaPyme o cambia PORT en .env.` : e.message); process.exit(1); });
const stop = async () => { try { await db.close(); } finally { process.exit(0); } };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
