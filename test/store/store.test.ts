import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '../../src/store/store.js';

const stores: Store[] = [];
const open = (path = ':memory:', now?: () => Date): Store => {
  const s = openStore(path, now);
  stores.push(s);
  return s;
};
afterEach(() => {
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      // already closed
    }
  }
});

const person = (over: Partial<Parameters<Store['upsertPerson']>[0]> = {}) => ({
  googleSub: 'sub-1',
  email: 'Ana@Example.com',
  sealedRefreshToken: 'v1.k1.a.b',
  scopes: ['openid', 'email'],
  ...over,
});

describe('store', () => {
  it('allowEmail is case-insensitive and idempotent', () => {
    const s = open();
    s.allowEmail('Ana@Example.com');
    s.allowEmail('ana@example.COM');
    expect(s.isAllowed('ANA@example.com')).toBe(true);
    expect(s.listAllowed()).toHaveLength(1);
    expect(s.disallowEmail('ana@EXAMPLE.com')).toBe(true);
    expect(s.disallowEmail('ana@example.com')).toBe(false);
    expect(s.isAllowed('ana@example.com')).toBe(false);
  });

  it('upsertPerson by google_sub replaces refresh token and scopes, keeps id and tokens', () => {
    const s = open();
    const first = s.upsertPerson(person());
    expect(first.email).toBe('ana@example.com');
    expect(first.scopes).toEqual(['openid', 'email']);
    const tok = s.createToken(first.id, 'laptop', 'read', 'hash-1');
    const second = s.upsertPerson(person({ sealedRefreshToken: 'v1.k1.c.d', scopes: ['openid'] }));
    expect(second.id).toBe(first.id);
    expect(second.sealedRefreshToken).toBe('v1.k1.c.d');
    expect(second.scopes).toEqual(['openid']);
    expect(s.listTokens(first.id).map((t) => t.id)).toEqual([tok.id]);
    expect(s.findActiveToken('hash-1')?.person.sealedRefreshToken).toBe('v1.k1.c.d');
    expect(s.getPerson(first.id)).toEqual(second);
    expect(s.getPersonByEmail('ANA@example.com')).toEqual(second);
  });

  it('deletePerson cascades tokens', () => {
    const s = open();
    const p = s.upsertPerson(person());
    s.createToken(p.id, 'a', 'read', 'h');
    s.deletePerson(p.id);
    expect(s.getPerson(p.id)).toBeUndefined();
    expect(s.listTokens(p.id)).toEqual([]);
    expect(s.findActiveToken('h')).toBeUndefined();
  });

  it('findActiveToken ignores revoked tokens', () => {
    const s = open();
    const p = s.upsertPerson(person());
    const t = s.createToken(p.id, 'a', 'modify', 'h');
    expect(s.findActiveToken('h')?.token.level).toBe('modify');
    expect(s.revokeToken(p.id, t.id)).toBe(true);
    expect(s.findActiveToken('h')).toBeUndefined();
    expect(s.listTokens(p.id)[0]?.revokedAt).toBeInstanceOf(Date);
    expect(s.revokeToken(p.id, t.id)).toBe(false);
  });

  it("revokeToken refuses another person's token", () => {
    const s = open();
    const a = s.upsertPerson(person());
    const b = s.upsertPerson(person({ googleSub: 'sub-2', email: 'bo@example.com' }));
    const t = s.createToken(a.id, 'a', 'read', 'h');
    expect(s.revokeToken(b.id, t.id)).toBe(false);
    expect(s.findActiveToken('h')).toBeDefined();
  });

  it('listTokens returns newest first', () => {
    const s = open();
    const p = s.upsertPerson(person());
    s.createToken(p.id, 'old', 'read', 'h1');
    s.createToken(p.id, 'new', 'delete', 'h2');
    expect(s.listTokens(p.id).map((t) => t.name)).toEqual(['new', 'old']);
  });

  it('touch updates both timestamps', () => {
    let t = new Date('2026-01-01T00:00:00Z');
    const s = open(':memory:', () => t);
    const p = s.upsertPerson(person());
    const tok = s.createToken(p.id, 'a', 'read', 'h');
    expect(tok.lastUsedAt).toBeNull();
    expect(p.lastSeenAt).toBeNull();
    t = new Date('2026-02-02T03:04:05Z');
    s.touch(tok.id);
    expect(s.listTokens(p.id)[0]?.lastUsedAt).toEqual(t);
    expect(s.getPerson(p.id)?.lastSeenAt).toEqual(t);
  });

  it('listAllowed joins the person when signed in', () => {
    const s = open();
    s.allowEmail('ana@example.com');
    s.allowEmail('bo@example.com');
    const p = s.upsertPerson(person());
    expect(s.listAllowed()).toEqual([
      {
        email: 'ana@example.com',
        addedAt: expect.any(Date),
        person: { id: p.id, lastSeenAt: null },
      },
      { email: 'bo@example.com', addedAt: expect.any(Date), person: null },
    ]);
  });

  it('reopening a file db keeps data and user_version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gmcp-store-'));
    try {
      const path = join(dir, 'db.sqlite');
      const s = openStore(path);
      s.allowEmail('ana@example.com');
      s.close();
      const again = open(path);
      expect(again.isAllowed('ana@example.com')).toBe(true);
      again.close();
      const raw = new Database(path, { readonly: true });
      expect(raw.pragma('user_version', { simple: true })).toBe(1);
      raw.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
