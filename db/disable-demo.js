// Desactiva los accesos de ejemplo del minisúper (úsalo antes de dar acceso a negocios reales):
//   node db/disable-demo.js
import { pathToFileURL } from 'node:url';
import { DEMO_LOGINS } from './seed.js';

export async function disableDemo(db) {
  const phones = Object.values(DEMO_LOGINS).map((d) => d.login);
  return (await db.query('UPDATE users SET active=false WHERE phone = ANY($1::text[]) RETURNING id', [phones])).length;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { openDb } = await import('../src/db.js');
  const db = await openDb();
  console.log('Cuentas de ejemplo desactivadas:', await disableDemo(db));
  await db.close();
}
