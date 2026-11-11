import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Keyring } from '../config.js';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

// Messages are fixed strings: they must never carry plaintext, keys or sealed input.
export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealError';
  }
}

export function seal(plaintext: string, aad: string, keys: Keyring): string {
  const key = keys.keys.get(keys.active);
  if (!key) throw new SealError('Active encryption key is not in the keyring');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const body = Buffer.concat([ciphertext, cipher.getAuthTag()]);
  return [VERSION, keys.active, iv.toString('base64url'), body.toString('base64url')].join('.');
}

export function unseal(sealed: string, aad: string, keys: Keyring): string {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SealError('Malformed sealed value');
  const [, keyId, ivPart, bodyPart] = parts as [string, string, string, string];
  const key = keys.keys.get(keyId);
  if (!key) throw new SealError('Unknown encryption key id');
  const iv = Buffer.from(ivPart, 'base64url');
  const body = Buffer.from(bodyPart, 'base64url');
  if (iv.length !== IV_BYTES || body.length < TAG_BYTES) {
    throw new SealError('Malformed sealed value');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    return Buffer.concat([
      decipher.update(body.subarray(0, body.length - TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new SealError('Sealed value failed authentication');
  }
}
