// Respaldo de la base local: node scripts/backup.mjs   (npm run backup)
// Guarda ./backups/automatizapyme-AAAAMMDD-HHMMSS.tar.gz y conserva los últimos 14.
import { spawnSync } from 'node:child_process';
import { BACKUP_DIR, DATA_DIR, PG_DIR, existsSync, mkdirSync, rmSync, join, listBackups, serverRunning, stamp, statSync } from './_lib.mjs';

export async function backup({ force = false, prefix = 'automatizapyme' } = {}) {
  if (process.env.DATABASE_URL) throw new Error('Usas PostgreSQL externo (DATABASE_URL): respáldalo con pg_dump, por ejemplo  pg_dump "$env:DATABASE_URL" -Fc -f respaldo.dump');
  if (!existsSync(PG_DIR)) throw new Error(`No encontré la base en ${PG_DIR}. ¿Ya iniciaste AutomatizaPyme alguna vez?`);
  if (!force && await serverRunning()) throw new Error('AutomatizaPyme está encendido. Ciérralo (Ctrl+C) antes de respaldar para que el respaldo quede completo, o usa Respaldar-AutomatizaPyme.ps1 que lo hace solo.');
  mkdirSync(BACKUP_DIR, { recursive: true });
  const file = join(BACKUP_DIR, `${prefix}-${stamp()}.tar.gz`);
  const r = spawnSync('tar', ['-czf', file, '-C', DATA_DIR, 'pg'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('No pude crear el respaldo (¿existe el comando tar? viene en Windows 10/11).');
  const all = listBackups();
  for (const old of all.slice(0, Math.max(0, all.length - 14))) rmSync(join(BACKUP_DIR, old), { force: true });
  return { file, mb: +(statSync(file).size / 1048576).toFixed(2), kept: Math.min(all.length, 14) };
}
if (import.meta.url.endsWith(process.argv[1]?.replace(/\\/g, '/').split('/').pop() || '#')) {
  try { const r = await backup(); console.log(`Respaldo listo: ${r.file} (${r.mb} MB). Respaldos guardados: ${r.kept}.`); }
  catch (e) { console.error(e.message); process.exit(1); }
}
