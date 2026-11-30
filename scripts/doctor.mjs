// Revisa que todo esté listo: node scripts/doctor.mjs   (npm run doctor)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { BACKUP_DIR, PG_DIR, PORT, listBackups, serverRunning } from './_lib.mjs';
const rows = []; const add = (ok, what, fix = '') => rows.push([ok ? 'OK ' : 'XX ', what, ok ? '' : fix]);
add(Number(process.versions.node.split('.')[0]) >= 20, `Node ${process.versions.node}`, 'Instala Node 20 o más nuevo (nodejs.org, versión LTS).');
add(existsSync('node_modules/express'), 'Dependencias instaladas', 'Ejecuta: npm install');
add(existsSync('.env'), 'Archivo .env', 'Ejecuta: npm run setup');
add(!!process.env.APP_SECRET || !existsSync('.env'), 'APP_SECRET definido', 'Ejecuta npm run setup o agrégalo a .env');
add(process.env.DATABASE_URL ? true : existsSync(PG_DIR) || true, process.env.DATABASE_URL ? 'Base: PostgreSQL externo' : `Base local: ${existsSync(PG_DIR) ? PG_DIR : 'se creará al iniciar'}`);
const tar = spawnSync('tar', ['--version']); add(tar.status === 0, 'Comando tar (respaldos)', 'Viene en Windows 10/11; actualiza Windows.');
const running = await serverRunning();
add(true, running ? `AutomatizaPyme encendido en el puerto ${PORT}` : `Puerto ${PORT} libre (AutomatizaPyme apagado)`);
const b = listBackups(); add(b.length > 0, b.length ? `Respaldos: ${b.length} (último ${b.at(-1)})` : 'Todavía no hay respaldos', 'Ejecuta: npm run backup');
if (process.env.WHATSAPP_SIMULATE === '1') add(true, 'WhatsApp en modo simulado (no sale ningún mensaje real)');
for (const r of rows) console.log(r.join(' ').trim());
process.exit(rows.some((r) => r[0] === 'XX ') ? 1 : 0);
