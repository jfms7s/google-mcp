import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sign } from '../../src/crypto/signed.js';
import { SESSION_TTL_MS, issueSession, parseCookies, readSession } from '../../src/web/session.js';

const secret = randomBytes(32);
const NOW = 1_700_000_000_000;

describe('parseCookies', () => {
  it('returns nothing for a missing header', () => {
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('')).toEqual({});
  });

  it('keeps the first value when a name repeats', () => {
    expect(parseCookies('gmcp_session=first; gmcp_session=second')).toEqual({
      gmcp_session: 'first',
    });
  });

  it('skips parts without = and parts with an empty name', () => {
    expect(parseCookies('junk; =orphan; a=1')).toEqual({ a: '1' });
  });

  it('trims spaces around names and values', () => {
    expect(parseCookies('  a  =  1  ;   b=2 ')).toEqual({ a: '1', b: '2' });
  });

  it('splits only on the first = and decodes the value', () => {
    expect(parseCookies('a=b=c; d=%20x')).toEqual({ a: 'b=c', d: ' x' });
  });

  it('treats a malformed escape as absent', () => {
    expect(parseCookies('a=%E0%A4%A; b=2')).toEqual({ b: '2' });
  });
});

describe('readSession', () => {
  const person = { id: 12, googleSub: 'sub-1' };

  it('reads back an issued session', () => {
    const cookie = issueSession(person, secret, NOW);
    expect(readSession(cookie, secret, NOW)).toEqual({
      personId: 12,
      sub: 'sub-1',
      expires: NOW + SESSION_TTL_MS,
    });
  });

  it('refuses a missing cookie and a bad signature without throwing', () => {
    expect(readSession(undefined, secret, NOW)).toBeUndefined();
    expect(readSession('', secret, NOW)).toBeUndefined();
    expect(readSession('12.sub-1.99999999999999.bogus', secret, NOW)).toBeUndefined();
    expect(readSession(issueSession(person, secret, NOW), randomBytes(32), NOW)).toBeUndefined();
  });

  it('refuses a signed value that is not a session', () => {
    expect(readSession(sign('hello', secret), secret, NOW)).toBeUndefined();
  });

  it('is valid until the expiry instant, and not at it', () => {
    const cookie = issueSession(person, secret, NOW);
    const expires = NOW + SESSION_TTL_MS;
    expect(readSession(cookie, secret, expires - 1)).toBeDefined();
    expect(readSession(cookie, secret, expires)).toBeUndefined();
    expect(readSession(cookie, secret, expires + 1)).toBeUndefined();
  });

  it.each([
    ['a prefix before the id', 'x12.sub-1.99999999999999'],
    ['a suffix after the expiry', '12.sub-1.99999999999999x'],
    ['an extra dotted part', '12.sub.1.99999999999999'],
    ['a non-numeric id', 'ab.sub-1.99999999999999'],
    ['a non-numeric expiry', '12.sub-1.soon'],
    ['an empty sub', '12..99999999999999'],
  ])('refuses %s even when correctly signed', (_name, value) => {
    expect(readSession(sign(value, secret), secret, NOW)).toBeUndefined();
  });

  it('reads multi-digit ids and expiries', () => {
    expect(readSession(sign('1234.s.99999999999999', secret), secret, NOW)).toEqual({
      personId: 1234,
      sub: 's',
      expires: 99999999999999,
    });
  });
});
