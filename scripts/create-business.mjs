// Crea un negocio real sin abrir el navegador:
//   npm run create-business -- "Mi Tienda" "Nombre del dueño" 2291234567 738291
// Con la base local, cierra AutomatizaPyme antes. Muestra el código de recuperación UNA vez.
import { PG_DIR, serverRunning } from './_lib.mjs';
import { openDb } from '../src/db.js'; import { migrate } from '../src/migrate.js'; import { createBusiness, signupError } from '../src/accounts.js';
const [business_name, owner_name, phone, pin] = process.argv.slice(2);
const b = { business_name, owner_name, phone, pin }, bad = signupError(b);
if (bad) { console.error(bad + '\nUso: npm run create-business -- "Negocio" "Dueño" teléfono PIN'); process.exit(1); }
if (!process.env.DATABASE_URL && await serverRunning()) { console.error('Cierra AutomatizaPyme primero (la base local solo admite un programa a la vez).'); process.exit(1); }
const db = await openDb({ dataDir: process.env.DATABASE_URL ? undefined : PG_DIR }); await migrate(db);
try { const { recovery_code } = await createBusiness(db, b); console.log(`Negocio creado. Entra con ${phone} y tu PIN.\nCÓDIGO DE RECUPERACIÓN (guárdalo, no se vuelve a mostrar): ${recovery_code}`); }
catch (e) { console.error(e.code === '23505' ? 'Ese teléfono ya tiene una cuenta.' : e.message); process.exitCode = 1; }
await db.close();
