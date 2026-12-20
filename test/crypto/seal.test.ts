import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Keyring } from '../../src/config.js';
import { SealError, seal, unseal } from '../../src/crypto/seal.js';

const ring = (active = 'k1', ids = ['k1']): Keyring => ({
  active,
  keys: new Map(ids.map((id) => [id, randomBytes(32)])),
});
const AAD = 'person:123';

describe('seal', () => {
  it('round-trips', () => {
    const keys = ring();
    const sealed = seal('refresh-token', AAD, keys);
    expect(sealed).toMatch(/^v1\.k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(unseal(sealed, AAD, keys)).toBe('refresh-token');
  });

  it('two seals of the same text differ', () => {
    const keys = ring();
    expect(seal('x', AAD, keys)).not.toBe(seal('x', AAD, keys));
  });

  it('unseal with a retired key still works when the key is in the ring but not active', () => {
    const keys = ring('k1', ['k1', 'k2']);
    const sealed = seal('x', AAD, keys);
    const rotated: Keyring = { active: 'k2', keys: keys.keys };
    expect(unseal(sealed, AAD, rotated)).toBe('x');
  });

  it('unknown key id throws SealError', () => {
    const sealed = seal('x', AAD, ring('k1'));
    expect(() => unseal(sealed, AAD, ring('k2'))).toThrow(SealError);
  });

  it('flipped ciphertext byte throws', () => {
    const keys = ring();
    const parts = seal('some longer plaintext', AAD, keys).split('.');
    const ct = Buffer.from(parts[3]!, 'base64url');
    ct[0] = ct[0]! ^ 1;
    parts[3] = ct.toString('base64url');
    expect(() => unseal(parts.join('.'), AAD, keys)).toThrow(SealError);
  });

  it('wrong aad throws', () => {
    const keys = ring();
    expect(() => unseal(seal('x', AAD, keys), 'person:456', keys)).toThrow(SealError);
  });

  it('throws SealError on malformed input', () => {
    expect(() => unseal('garbage', AAD, ring())).toThrow(SealError);
  });

  it('SealError message contains no plaintext or key', () => {
    const keys = ring();
    const secret = 'super-secret-plaintext';
    const sealed = seal(secret, AAD, keys);
    let message = '';
    try {
      unseal(sealed, 'person:other', keys);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(keys.keys.get('k1')!.toString('base64'));
    expect(message).not.toContain(keys.keys.get('k1')!.toString('hex'));
  });

  it('seal refuses when the active key is not in the keyring', () => {
    const keys: Keyring = { active: 'k9', keys: new Map([['k1', randomBytes(32)]]) };
    expect(() => seal('x', AAD, keys)).toThrow('Active encryption key is not in the keyring');
  });

  describe('malformed sealed values', () => {
    const keys = ring();
    const [v, kid, iv, body] = seal('some text', AAD, keys).split('.') as [
      string,
      string,
      string,
      string,
    ];
    const tag16 = Buffer.alloc(16).toString('base64url');
    const cases: Record<string, string> = {
      'three parts': [v, kid, iv].join('.'),
      'five parts': [v, kid, iv, body, 'extra'].join('.'),
      'wrong version': ['v2', kid, iv, body].join('.'),
      'short iv': [v, kid, Buffer.alloc(11).toString('base64url'), body].join('.'),
      'long iv': [v, kid, Buffer.alloc(13).toString('base64url'), body].join('.'),
      'body shorter than the tag': [v, kid, iv, Buffer.alloc(15).toString('base64url')].join('.'),
      'empty body': [v, kid, iv, ''].join('.'),
    };
    it.each(Object.entries(cases))('%s is a malformed value', (_name, sealed) => {
      expect(() => unseal(sealed, AAD, keys)).toThrow(new SealError('Malformed sealed value'));
    });

    it('a body of exactly the tag length gets as far as authentication', () => {
      expect(() => unseal([v, kid, iv, tag16].join('.'), AAD, keys)).toThrow(
        new SealError('Sealed value failed authentication'),
      );
    });

    it('an unknown key id is reported as such', () => {
      expect(() => unseal([v, 'zz', iv, body].join('.'), AAD, keys)).toThrow(
        new SealError('Unknown encryption key id'),
      );
    });
  });
});
