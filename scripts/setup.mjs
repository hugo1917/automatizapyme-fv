// Primera configuración: node scripts/setup.mjs   (npm run setup)
// Crea .env con un secreto propio. No toca nada si ya existe.
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
if (process.argv.includes('--rotate')) {   // S7: cambia APP_SECRET (cierra todas las sesiones; no toca datos)
  if (!existsSync('.env')) { console.log('No hay .env: ejecuta primero  npm run setup'); process.exit(1); }
  const nuevo = randomBytes(32).toString('hex'), cur = readFileSync('.env', 'utf8');
  writeFileSync('.env', /^APP_SECRET=.*$/m.test(cur) ? cur.replace(/^APP_SECRET=.*$/m, 'APP_SECRET=' + nuevo) : cur + `\nAPP_SECRET=${nuevo}\n`);
  console.log('Listo: APP_SECRET nuevo. Reinicia el servidor; todos tendrán que volver a entrar.'); process.exit(0);
}
if (existsSync('.env')) { console.log('.env ya existe: no lo cambié.'); process.exit(0); }
const base = existsSync('.env.example') ? readFileSync('.env.example', 'utf8') : '';
const secret = randomBytes(32).toString('hex');
const out = /^APP_SECRET=.*$/m.test(base) ? base.replace(/^APP_SECRET=.*$/m, 'APP_SECRET=' + secret) : base + `\nAPP_SECRET=${secret}\n`;
writeFileSync('.env', out);
console.log('Listo: creé .env con un secreto nuevo. Ahora ejecuta:  npm start   (o  npm run demo  para probar con datos de ejemplo)');
