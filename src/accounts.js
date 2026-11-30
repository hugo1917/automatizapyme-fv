// Reglas de cuentas compartidas por el alta (web y terminal), el cambio de PIN y la recuperación del dueño.
import { randomInt } from 'node:crypto';
import { hashPin } from './auth.js';

export const weakPin = (p) => /^(\d)\1+$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);
// PIN nuevo (alta, cambio, restablecimiento y recuperación): de 6 a 8 números que no sean obvios.
export const pinError = (pin) => (/^\d{6,8}$/.test(String(pin || '')) && !weakPin(String(pin))) ? null : 'Elige un PIN de 6 a 8 números que no sea obvio (evita 123456 o 111111).';

// Código de recuperación: 12 caracteres sin letras confundibles (sin O, 0, I, 1, L), p. ej. K7TQ-M2XD-9HFA.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newRecoveryCode = () => { const c = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`; };
export const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function signupError(b) {
  const business = String(b.business_name || '').trim(), owner = String(b.owner_name || '').trim(), phone = String(b.phone || '').replace(/\D/g, '');
  const email = b.email ? String(b.email).trim().toLowerCase() : null;
  if (business.length < 2 || business.length > 80) return 'Escribe el nombre de tu negocio (de 2 a 80 letras).';
  if (owner.length < 2 || owner.length > 80) return 'Escribe tu nombre.';
  if (!/^\d{10}$/.test(phone)) return 'Escribe tu teléfono a 10 dígitos.';
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'El correo no parece válido.';
  return pinError(b.pin);
}

// Crea el negocio, su sucursal principal y a la persona dueña. Devuelve el código de recuperación (solo se muestra esta vez).
export async function createBusiness(db, b) {
  const business = String(b.business_name).trim(), owner = String(b.owner_name).trim(), phone = String(b.phone).replace(/\D/g, '');
  const email = b.email ? String(b.email).trim().toLowerCase() : null, code = newRecoveryCode();
  const user = await db.tx(async (t) => {
    const [bz] = await t.query('INSERT INTO businesses(name) VALUES($1) RETURNING id', [business]);
    await t.query("INSERT INTO branches(business_id,name,is_main) VALUES($1,'Sucursal principal',true)", [bz.id]);
    const [usr] = await t.query("INSERT INTO users(name,role,phone,email,pin_hash,recovery_hash,business_id) VALUES($1,'owner',$2,$3,$4,$5,$6) RETURNING id, session_version", [owner, phone, email, hashPin(b.pin), hashPin(normCode(code)), bz.id]);
    await t.query('INSERT INTO audit_log(business_id,user_id,action,entity,entity_id,detail) VALUES($1,$2,$3,$4,$5,$6::jsonb)', [bz.id, usr.id, 'business.signup', 'business', bz.id, '{}']);
    return usr;
  });
  return { user, recovery_code: code };
}
