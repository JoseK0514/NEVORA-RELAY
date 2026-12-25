// Password/PIN hashing, opaque tokens and the provider secret store.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const N = 16384;
const SEP = '$';

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(secret, salt, 32, { N, r: 8, p: 1 });
  return ['scrypt', String(N), salt.toString('base64url'), key.toString('base64url')].join(SEP);
}

export async function verifySecret(secret: string, stored: string | null): Promise<boolean> {
  // Always do the work so a missing account and a wrong password take the same time.
  const parts = (stored ?? ['scrypt', String(N), 'A'.repeat(22), 'A'.repeat(43)].join(SEP)).split(SEP);
  const salt = Buffer.from(parts[2] ?? '', 'base64url');
  const expected = Buffer.from(parts[3] ?? '', 'base64url');
  const key = await scrypt(secret, salt, expected.length || 32, { N: Number(parts[1]) || N, r: 8, p: 1 });
  return stored !== null && key.length === expected.length && timingSafeEqual(key, expected);
}

/** Opaque bearer tokens are stored only as SHA-256 hashes. */
export function newToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

/** Human-enterable single-use code such as K7M2-9QXD-4TRW (60 bits). */
export function newCode(): string {
  const bytes = randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += CODE_ALPHABET[(bytes[i] as number) % 32];
    if (i === 3 || i === 7) out += '-';
  }
  return out;
}

/** Kept on paper for years, so longer than a code that is used the same day: K7M2-9QXD-4TRW-B6HN (80 bits). */
export function newRecoveryCode(): string {
  return `${newCode()}-${newCode().slice(0, 4)}`;
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** AES-256-GCM secret store for provider credentials. The key lives outside the database. */
function storeKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new Error('RELAY_SECRET_STORE_KEY must be 32 bytes, base64 encoded.');
  return key;
}

export function sealSecret(storeKeyB64: string, plaintext: string): string {
  const key = storeKey(storeKeyB64);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), body.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

export function openSecret(storeKeyB64: string, sealed: string): string {
  const [v, iv, body, tag] = sealed.split('.');
  if (v !== 'v1' || !iv || !body || !tag) throw new Error('Unreadable stored secret.');
  const decipher = createDecipheriv('aes-256-gcm', storeKey(storeKeyB64), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}
