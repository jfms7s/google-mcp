import { describe, expect, it } from 'vitest';
import { hashToken, newPersonalToken } from '../../src/crypto/tokens.js';

describe('personal tokens', () => {
  it('matches the gmcp_ format', () => {
    expect(newPersonalToken().token).toMatch(/^gmcp_[A-Za-z0-9_-]{43}$/);
  });

  it('hashToken(token) === hash, as SHA-256 hex', () => {
    const { token, hash } = newPersonalToken();
    expect(hashToken(token)).toBe(hash);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('two tokens differ', () => {
    expect(newPersonalToken().token).not.toBe(newPersonalToken().token);
  });
});
