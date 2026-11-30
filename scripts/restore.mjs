// Restaurar un respaldo: node scripts/restore.mjs [archivo.tar.gz]   (sin argumento usa el más reciente)
// Antes de reemplazar guarda un respaldo de seguridad de lo que hay ahora.
import { spawnSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { BACKUP_DIR, DATA_DIR, PG_DIR, existsSync, mkdirSync, rmSync, join, resolve, listBackups, serverRunning, stamp } from './_lib.mjs';
import { backup } from './backup.mjs';

try {
  if (await serverRunning()) throw new Error('AutomatizaPyme está encendido. Ciérralo (Ctrl+C) antes de restaurar.');
  const arg = process.argv[2];
  const normales = listBackups().filter((f) => !f.includes('antes-de-restaurar'));
  const file = arg ? resolve(arg) : (normales.length ? join(BACKUP_DIR, normales.at(-1)) : null);
  if (!file || !existsSync(file)) throw new Error('No encontré el respaldo. Indica el archivo: npm run restore -- backups\\automatizapyme-AAAAMMDD-HHMMSS.tar.gz');
  if (existsSync(PG_DIR)) { const s = await backup({ prefix: 'automatizapyme-antes-de-restaurar' }); console.log('Respaldo de seguridad:', s.file); }
  const tmp = join(DATA_DIR, 'restaurando'); rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
  const r = spawnSync('tar', ['-xzf', file, '-C', tmp], { stdio: 'inherit' });
  if (r.status !== 0 || !existsSync(join(tmp, 'pg'))) { rmSync(tmp, { recursive: true, force: true }); throw new Error('El archivo no parece un respaldo válido de AutomatizaPyme. No cambié nada.'); }
  rmSync(PG_DIR, { recursive: true, force: true }); renameSync(join(tmp, 'pg'), PG_DIR); rmSync(tmp, { recursive: true, force: true });
  console.log('Restaurado desde', file);
} catch (e) { console.error(e.message); process.exit(1); }
