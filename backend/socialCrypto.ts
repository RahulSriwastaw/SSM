import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

function key() {
  const value = process.env.SOCIAL_TOKEN_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('Set SOCIAL_TOKEN_KEY to a random 32-byte hex key on the server.');
  return Buffer.from(value, 'hex');
}
export function socialEncryptionReady() { try { key(); return true; } catch { return false; } }
export function encryptSocialToken(token: string, owner: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(owner));
  return Buffer.concat([iv, cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
export function decryptSocialToken(value: string, owner: string) {
  const data = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(owner)); cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString('utf8');
}
// Signs short-lived OAuth state (owner + nonce) so a public provider-redirect callback can
// recover who started the connection without any session cookie or bearer token.
export function signSocialState(payload: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', key()).update(body).digest('hex')}`;
}
export function verifySocialState(token: string): Record<string, unknown> | null {
  const [body, mac] = String(token).split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', key()).update(body).digest('hex');
  if (Buffer.byteLength(mac) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString());
    return parsed && typeof parsed.expires === 'number' && parsed.expires > Date.now() ? parsed : null;
  } catch { return null; }
}
