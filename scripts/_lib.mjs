// Utilidades comunes de los scripts (compatibles con Windows, macOS y Linux).
import { existsSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
try { process.loadEnvFile?.('.env'); } catch { /* sin .env */ }
export const DATA_DIR = resolve(process.env.DATA_DIR || './data');
export const BACKUP_DIR = resolve(process.env.BACKUP_DIR || './backups');
export const PG_DIR = join(DATA_DIR, 'pg');
export const PORT = Number(process.env.PORT || 3000);
export const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export async function serverRunning() {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}
export const listBackups = () => !existsSync(BACKUP_DIR) ? [] : readdirSync(BACKUP_DIR).filter((f) => /^automatizapyme-.*\.tar\.gz$/.test(f)).sort();
export { existsSync, mkdirSync, rmSync, statSync, join, resolve };
