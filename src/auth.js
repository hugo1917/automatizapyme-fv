import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
export const hashPin = (pin) => { const s = randomBytes(8).toString('hex'); return s + ':' + scryptSync(String(pin), s, 32).toString('hex'); };
export function checkPin(pin, stored) {
  if (!stored) return false;
  const [s, h] = stored.split(':');
  return timingSafeEqual(scryptSync(String(pin), s, 32), Buffer.from(h, 'hex'));
}
export const makeTokens = (secret) => ({
  sign(payload) {
    const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return b + '.' + createHmac('sha256', secret).update(b).digest('base64url');
  },
  verify(t) {
    const [b, s] = String(t || '').split('.');
    if (!b || !s) return null;
    const e = createHmac('sha256', secret).update(b).digest('base64url');
    if (s.length !== e.length || !timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
    const p = JSON.parse(Buffer.from(b, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  },
});
