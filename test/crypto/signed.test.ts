import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sign, verify } from '../../src/crypto/signed.js';

describe('signed values', () => {
  const secret = randomBytes(32);

  it('verify(sign(v)) === v', () => {
    expect(verify(sign('abc.def', secret), secret)).toBe('abc.def');
  });

  it('tampered value → undefined', () => {
    const [value, sig] = [sign('abc', secret).slice(0, 3), sign('abc', secret).slice(4)];
    expect(verify(`abd.${sig}`, secret)).toBeUndefined();
    expect(value).toBe('abc');
  });

  it('other secret → undefined', () => {
    expect(verify(sign('abc', secret), randomBytes(32))).toBeUndefined();
  });

  it('malformed → undefined', () => {
    expect(verify('nodot', secret)).toBeUndefined();
    expect(verify('abc.', secret)).toBeUndefined();
  });
});
