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
    expect(verify('', secret)).toBeUndefined();
  });

  it('a value without a dot is not verified even when it is a bare signature', () => {
    const mac = sign('', secret).slice(1);
    expect(verify(mac, secret)).toBeUndefined();
  });

  it('a dot at position zero verifies the empty value', () => {
    expect(verify(sign('', secret), secret)).toBe('');
  });
});
