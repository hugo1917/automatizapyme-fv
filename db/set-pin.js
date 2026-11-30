// Uso: node db/set-pin.js <correo o teléfono> <pin>   (para usuarios migrados del Nivel 1)
import { openDb } from '../src/db.js';
import { hashPin } from '../src/auth.js';
const [login, pin] = process.argv.slice(2);
if (!login || !/^\d{4,8}$/.test(pin || '')) { console.error('Uso: node db/set-pin.js <correo|teléfono> <pin de 4 a 8 dígitos>'); process.exit(1); }
const db = await openDb();
const r = await db.query('UPDATE users SET pin_hash=$1 WHERE email=$2 OR phone=$2 RETURNING id', [hashPin(pin), login]);
console.log(r.length ? 'PIN actualizado.' : 'No encontré ese usuario.');
await db.close();
