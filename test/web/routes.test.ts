import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { REQUESTED_SCOPES, SCOPE } from '../../src/access.js';
import type { Keyring } from '../../src/config.js';
import { hashToken } from '../../src/crypto/tokens.js';
import { unseal } from '../../src/crypto/seal.js';
import { SESSION_COOKIE, SESSION_TTL_MS, issueSession } from '../../src/web/session.js';
import type { Exchanged, GoogleAccess } from '../../src/google/oauth.js';
import { openStore, type Store } from '../../src/store/store.js';
import { webRouter } from '../../src/web/routes.js';

const OWNER = 'owner@example.com';
const ALL_SCOPES = [...REQUESTED_SCOPES];
const PHASE1_SCOPES = [
  'openid',
  'email',
  SCOPE.gmailReadonly,
  SCOPE.calendarReadonly,
  SCOPE.driveReadonly,
];

const keys: Keyring = { active: 'k1', keys: new Map([['k1', randomBytes(32)]]) };
const sessionSecret = randomBytes(32);

const exchanged = (over: Partial<Exchanged> = {}): Exchanged => ({
  refreshToken: 'refresh-1',
  sub: 'sub-1',
  email: 'ann@example.com',
  emailVerified: true,
  scopes: ALL_SCOPES,
  ...over,
});

let store: Store;
let server: Server;
let base: string;
let google: {
  authUrl: Mock<GoogleAccess['authUrl']>;
  exchange: Mock<GoogleAccess['exchange']>;
  revoke: Mock<GoogleAccess['revoke']>;
  drop: Mock<GoogleAccess['drop']>;
};

beforeEach(async () => {
  store = openStore(':memory:');
  store.allowEmail(OWNER);
  store.allowEmail('ann@example.com');
  google = {
    authUrl: vi.fn((state: string) => `https://accounts.example/auth?state=${state}`),
    exchange: vi.fn(async () => exchanged()),
    revoke: vi.fn(async () => undefined),
    drop: vi.fn(),
  };
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    webRouter({
      store,
      google,
      keys,
      sessionSecret,
      publicUrl: new URL('https://mcp.example.com'),
      ownerEmail: OWNER,
    }),
  );
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  store.close();
});

/** A browser stand-in: keeps cookies, never follows redirects. */
class Browser {
  jar = new Map<string, string>();

  async req(path: string, init: { method?: string; form?: Record<string, string> } = {}) {
    const res = await fetch(base + path, {
      method: init.method ?? (init.form ? 'POST' : 'GET'),
      redirect: 'manual',
      headers: {
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: init.form ? new URLSearchParams(init.form).toString() : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value === '' || /expires=Thu, 01 Jan 1970/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return { res, text: await res.text() };
  }

  async signIn() {
    const start = await this.req('/auth/google');
    const state = new URL(start.res.headers.get('location')!).searchParams.get('state')!;
    return this.req(`/auth/callback?code=c&state=${state}`);
  }

  async csrf(): Promise<string> {
    const { text } = await this.req('/');
    return /name="csrf" value="([^"]+)"/.exec(text)![1]!;
  }

  async createToken(name = 'laptop', level = 'read') {
    return this.req('/tokens', { form: { csrf: await this.csrf(), name, level } });
  }
}

describe('sign-in', () => {
  it('sets a signed state cookie and redirects to Google', async () => {
    const b = new Browser();
    const { res } = await b.req('/auth/google');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^https:\/\/accounts\.example\/auth\?state=/);
    const set = res.headers.getSetCookie().find((c) => c.startsWith('gmcp_state='))!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Secure/i);
  });

  it('callback with wrong state → 400', async () => {
    const b = new Browser();
    await b.req('/auth/google');
    const { res } = await b.req('/auth/callback?code=c&state=nope');
    expect(res.status).toBe(400);
    expect(google.exchange).not.toHaveBeenCalled();
  });

  it('callback without a state cookie → 400', async () => {
    const { res } = await new Browser().req('/auth/callback?code=c&state=x');
    expect(res.status).toBe(400);
  });

  it('a failing exchange shows the generic page, not the error text', async () => {
    google.exchange.mockRejectedValue(new Error('secret detail'));
    const b = new Browser();
    const { res, text } = await b.signIn();
    expect(res.status).toBe(400);
    expect(text).toContain('Sign-in failed, try again.');
    expect(text).not.toContain('secret detail');
  });

  it('not-invited email: 403 copy, revoke called, no person row', async () => {
    google.exchange.mockResolvedValue(exchanged({ email: 'eve@example.com', sub: 'sub-eve' }));
    const { res, text } = await new Browser().signIn();
    expect(res.status).toBe(403);
    expect(text).toContain('This Google account isn&#39;t invited. Ask the owner to add it.');
    expect(google.revoke).toHaveBeenCalledWith('refresh-1');
    expect(store.getPersonByEmail('eve@example.com')).toBeUndefined();
  });

  it('unverified email treated as not invited', async () => {
    google.exchange.mockResolvedValue(exchanged({ emailVerified: false }));
    const { res } = await new Browser().signIn();
    expect(res.status).toBe(403);
    expect(google.revoke).toHaveBeenCalled();
    expect(store.getPersonByEmail('ann@example.com')).toBeUndefined();
  });

  it('invited email with mixed case signs in', async () => {
    google.exchange.mockResolvedValue(exchanged({ email: 'Ann@Example.COM' }));
    const b = new Browser();
    const { res } = await b.signIn();
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    const person = store.getPersonByEmail('ann@example.com')!;
    expect(person.email).toBe('ann@example.com');
    expect(unseal(person.sealedRefreshToken, 'person:sub-1', keys)).toBe('refresh-1');
    expect(google.drop).toHaveBeenCalledWith(person.id);
    expect((await b.req('/')).text).toContain('ann@example.com');
  });

  it('second sign-in keeps existing tokens working', async () => {
    const b = new Browser();
    await b.signIn();
    const created = await b.createToken();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec(created.text)![0];
    google.exchange.mockResolvedValue(exchanged({ refreshToken: 'refresh-2' }));
    await new Browser().signIn();
    const found = store.findActiveToken(hashToken(token));
    expect(found).toBeDefined();
    expect(unseal(found!.person.sealedRefreshToken, 'person:sub-1', keys)).toBe('refresh-2');
    expect(google.revoke).not.toHaveBeenCalled();
  });

  it('same email under a different Google account → 409, new token revoked, no 500', async () => {
    await new Browser().signIn();
    google.exchange.mockResolvedValue(exchanged({ sub: 'sub-other', refreshToken: 'refresh-x' }));
    const { res, text } = await new Browser().signIn();
    expect(res.status).toBe(409);
    expect(text).toContain(
      'This email is already linked to another Google account. Ask the owner.',
    );
    expect(google.revoke).toHaveBeenCalledWith('refresh-x');
    expect(store.getPersonByEmail('ann@example.com')!.googleSub).toBe('sub-1');
  });

  it('a non-email constraint error is a generic 500, not the 409', async () => {
    vi.spyOn(store, 'upsertPerson').mockImplementation(() => {
      throw Object.assign(new Error('UNIQUE constraint failed: people.google_sub'), {
        code: 'SQLITE_CONSTRAINT_UNIQUE',
      });
    });
    const { res, text } = await new Browser().signIn();
    expect(res.status).toBe(500);
    expect(text).not.toContain('already linked');
    expect(text).not.toContain('google_sub');
  });

  it("a deleted person's session and csrf don't work for the next person with the same id", async () => {
    const a = new Browser();
    await a.signIn();
    const staleCsrf = await a.csrf();
    const idA = store.getPersonByEmail('ann@example.com')!.id;
    store.deletePerson(idA);
    store.allowEmail('bob@example.com');
    google.exchange.mockResolvedValue(
      exchanged({ email: 'bob@example.com', sub: 'sub-bob', refreshToken: 'refresh-bob' }),
    );
    await new Browser().signIn();
    expect(store.getPersonByEmail('bob@example.com')!.id).not.toBe(idA);
    // Same id even if the store reused it: force the case by hand.
    store.deletePerson(store.getPersonByEmail('bob@example.com')!.id);
    const person = store.upsertPerson({
      googleSub: 'sub-bob',
      email: 'bob@example.com',
      sealedRefreshToken: 'x',
      scopes: ALL_SCOPES,
    });
    expect(person.id).not.toBe(idA);
    expect((await a.req('/')).text).toContain('Sign in with Google');
    const { res } = await a.req('/tokens', { form: { csrf: staleCsrf, name: 'x', level: 'read' } });
    expect(res.status).toBe(303);
    expect(store.listTokens(person.id)).toHaveLength(0);
  });

  it('a session cookie past its expiry counts as signed out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const b = new Browser();
      await b.signIn();
      expect((await b.req('/')).text).toContain('ann@example.com');
      vi.setSystemTime(Date.now() + SESSION_TTL_MS + 1000);
      expect((await b.req('/')).text).toContain('Sign in with Google');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a session naming the right person id but another Google sub counts as signed out', async () => {
    const b = new Browser();
    await b.signIn();
    const person = store.getPersonByEmail('ann@example.com')!;
    expect((await b.req('/')).text).toContain('ann@example.com');
    b.jar.set(
      SESSION_COOKIE,
      issueSession({ id: person.id, googleSub: 'sub-someone-else' }, sessionSecret, Date.now()),
    );
    expect((await b.req('/')).text).toContain('Sign in with Google');
    b.jar.set(
      SESSION_COOKIE,
      issueSession({ id: person.id, googleSub: person.googleSub }, sessionSecret, Date.now()),
    );
    expect((await b.req('/')).text).toContain('ann@example.com');
  });

  it('callback with a valid state but no code (or an empty one) → 400, no exchange', async () => {
    const b = new Browser();
    const start = await b.req('/auth/google');
    const state = new URL(start.res.headers.get('location')!).searchParams.get('state')!;
    const noCode = await b.req(`/auth/callback?state=${state}`);
    expect(noCode.res.status).toBe(400);
    const start2 = await b.req('/auth/google');
    const state2 = new URL(start2.res.headers.get('location')!).searchParams.get('state')!;
    const emptyCode = await b.req(`/auth/callback?code=&state=${state2}`);
    expect(emptyCode.res.status).toBe(400);
    expect(google.exchange).not.toHaveBeenCalled();
  });

  it('partial grant shows Drive "not approved" and an approve link', async () => {
    google.exchange.mockResolvedValue(
      exchanged({
        scopes: ALL_SCOPES.filter((s) => s !== SCOPE.driveReadonly && s !== SCOPE.drive),
      }),
    );
    const b = new Browser();
    await b.signIn();
    const { text } = await b.req('/');
    expect(text).toContain('Drive: not approved');
    expect(text).toContain('Gmail: read ✓, modify ✓');
    expect(text).toContain('href="/auth/google">Approve the new permissions');
  });

  it('phase 1 grant shows "Approve the new permissions" linking /auth/google and keeps modify disabled', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: PHASE1_SCOPES }));
    const b = new Browser();
    await b.signIn();
    const { text } = await b.req('/');
    expect(text).toContain('Gmail: read ✓');
    expect(text).toContain(
      'This server can now draft, send and label mail, change events and change Drive files. Approve the new permissions to create modify tokens.',
    );
    expect(text).toContain('href="/auth/google">Approve the new permissions');
    expect(text).not.toContain('Re-approve');
    expect(text).toContain('<option value="modify" disabled>');
    expect(text).toContain(
      'read: only reads. modify: also drafts, sends, labels, changes events and files. Sending mail and inviting people always asks the client to confirm first.',
    );
  });

  it('re-consent with all scopes enables modify, old read token still finds its person', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: PHASE1_SCOPES }));
    const b = new Browser();
    await b.signIn();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec((await b.createToken()).text)![0];
    google.exchange.mockResolvedValue(exchanged({ refreshToken: 'refresh-2' }));
    const again = new Browser();
    await again.signIn();
    expect((await again.req('/')).text).toContain('<option value="modify">');
    const found = store.findActiveToken(hashToken(token));
    expect(found).toBeDefined();
    expect(found!.person.scopes).toEqual(ALL_SCOPES);
  });

  it('refuses POST /tokens level=modify on a phase 1 grant', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: PHASE1_SCOPES }));
    const b = new Browser();
    await b.signIn();
    const { res, text } = await b.createToken('x', 'modify');
    expect(res.status).toBe(400);
    expect(text).toContain('That level is not available for your Google approvals.');
  });

  it('full grant has no approve link', async () => {
    const b = new Browser();
    await b.signIn();
    const { text } = await b.req('/');
    expect(text).not.toContain('Approve the new permissions');
    expect(text).toContain('Drive: read ✓, modify ✓');
  });

  it('a session whose person is gone counts as signed out', async () => {
    const b = new Browser();
    await b.signIn();
    store.deletePerson(store.getPersonByEmail('ann@example.com')!.id);
    expect((await b.req('/')).text).toContain('Sign in with Google');
  });
});

describe('tokens', () => {
  it('create token shows it once; listing never shows it again; hash stored', async () => {
    const b = new Browser();
    await b.signIn();
    const { res, text } = await b.createToken('laptop');
    expect(res.status).toBe(200);
    expect(text).toContain('Copy it now; it won&#39;t be shown again.');
    const token = /gmcp_[A-Za-z0-9_-]{43}/.exec(text)![0];
    expect(store.findActiveToken(hashToken(token))?.token.name).toBe('laptop');
    const listing = (await b.req('/')).text;
    expect(listing).toContain('laptop');
    expect(listing).not.toContain(token);
  });

  it('refuses a level above the maximum', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: PHASE1_SCOPES }));
    const b = new Browser();
    await b.signIn();
    const { res } = await b.createToken('x', 'modify');
    expect(res.status).toBe(400);
    expect(store.listTokens(store.getPersonByEmail('ann@example.com')!.id)).toHaveLength(0);
  });

  it('refuses bad names', async () => {
    const b = new Browser();
    await b.signIn();
    expect((await b.createToken('')).res.status).toBe(400);
    expect((await b.createToken('x'.repeat(65))).res.status).toBe(400);
  });

  it('accepts a name of exactly 64 characters', async () => {
    const b = new Browser();
    await b.signIn();
    const { res } = await b.createToken('x'.repeat(64));
    expect(res.status).toBe(200);
  });

  it('refuses an unknown level', async () => {
    const b = new Browser();
    await b.signIn();
    const { res } = await b.createToken('x', 'admin');
    expect(res.status).toBe(400);
    expect(store.listTokens(store.getPersonByEmail('ann@example.com')!.id)).toHaveLength(0);
  });

  it('refuses any level when the person has approved no Gmail, Calendar or Drive access', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: ['openid', 'email'] }));
    const b = new Browser();
    await b.signIn();
    const { res, text } = await b.createToken('x', 'read');
    expect(res.status).toBe(400);
    expect(text).toContain('That level is not available for your Google approvals.');
    expect(store.listTokens(store.getPersonByEmail('ann@example.com')!.id)).toHaveLength(0);
  });

  it('the level select disables levels above the maximum', async () => {
    google.exchange.mockResolvedValue(exchanged({ scopes: PHASE1_SCOPES }));
    const b = new Browser();
    await b.signIn();
    const { text } = await b.req('/');
    expect(text).toContain('<option value="read">');
    expect(text).toContain('<option value="modify" disabled>');
    expect(text).toContain('<option value="delete" disabled>');
  });

  it('POST without csrf → 403', async () => {
    const b = new Browser();
    await b.signIn();
    const { res } = await b.req('/tokens', { form: { name: 'x', level: 'read' } });
    expect(res.status).toBe(403);
    const bad = await b.req('/tokens', { form: { csrf: 'nope', name: 'x', level: 'read' } });
    expect(bad.res.status).toBe(403);
  });

  it('revokes own token', async () => {
    const b = new Browser();
    await b.signIn();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec((await b.createToken()).text)![0];
    const id = store.findActiveToken(hashToken(token))!.token.id;
    const { res } = await b.req(`/tokens/${id}/revoke`, { form: { csrf: await b.csrf() } });
    expect(res.status).toBe(303);
    expect(store.findActiveToken(hashToken(token))).toBeUndefined();
  });

  it("revoke other person's token id → no effect", async () => {
    const ann = new Browser();
    await ann.signIn();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec((await ann.createToken()).text)![0];
    const id = store.findActiveToken(hashToken(token))!.token.id;

    store.allowEmail('bob@example.com');
    google.exchange.mockResolvedValue(
      exchanged({ email: 'bob@example.com', sub: 'sub-bob', refreshToken: 'refresh-bob' }),
    );
    const bob = new Browser();
    await bob.signIn();
    await bob.req(`/tokens/${id}/revoke`, { form: { csrf: await bob.csrf() } });
    expect(store.findActiveToken(hashToken(token))).toBeDefined();
  });

  it('interpolated token name "<script>" is escaped', async () => {
    const b = new Browser();
    await b.signIn();
    await b.createToken('<script>alert(1)</script>');
    const { text } = await b.req('/');
    expect(text).not.toContain('<script>');
    expect(text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('privacy', () => {
  it('serves the privacy page signed out, with no cookies set', async () => {
    const { res, text } = await new Browser().req('/privacy');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(text).toContain('Privacy');
    expect(text).toContain('Limited Use');
    expect(text).toContain('Disconnect Google');
  });

  it('the signed-out home page links to it', async () => {
    expect((await new Browser().req('/')).text).toContain('href="/privacy"');
  });
});

describe('account', () => {
  it('logout clears the session', async () => {
    const b = new Browser();
    await b.signIn();
    await b.req('/logout', { form: { csrf: await b.csrf() } });
    expect((await b.req('/')).text).toContain('Sign in with Google');
    expect(store.getPersonByEmail('ann@example.com')).toBeDefined();
  });

  it('disconnect revokes at Google, deletes the person and drops the cache', async () => {
    const b = new Browser();
    await b.signIn();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec((await b.createToken()).text)![0];
    const id = store.getPersonByEmail('ann@example.com')!.id;
    google.drop.mockClear();
    await b.req('/disconnect', { form: { csrf: await b.csrf() } });
    expect(google.revoke).toHaveBeenCalledWith('refresh-1');
    expect(google.drop).toHaveBeenCalledWith(id);
    expect(store.getPersonByEmail('ann@example.com')).toBeUndefined();
    expect(store.findActiveToken(hashToken(token))).toBeUndefined();
    expect((await b.req('/')).text).toContain('Sign in with Google');
  });

  it('disconnect still deletes when Google revoke fails', async () => {
    const b = new Browser();
    await b.signIn();
    google.revoke.mockRejectedValue(new Error('boom'));
    await b.req('/disconnect', { form: { csrf: await b.csrf() } });
    expect(store.getPersonByEmail('ann@example.com')).toBeUndefined();
  });
});

describe('admin', () => {
  const ownerBrowser = async () => {
    google.exchange.mockResolvedValue(
      exchanged({ email: OWNER, sub: 'sub-owner', refreshToken: 'refresh-owner' }),
    );
    const b = new Browser();
    await b.signIn();
    return b;
  };

  it('/admin as non-owner → 404', async () => {
    const b = new Browser();
    await b.signIn();
    expect((await b.req('/admin')).res.status).toBe(404);
    expect(
      (await b.req('/admin/remove', { form: { csrf: await b.csrf(), email: OWNER } })).res.status,
    ).toBe(404);
    expect((await b.req('/')).text).not.toContain('Allow-list');
  });

  it('/admin signed out → 404', async () => {
    expect((await new Browser().req('/admin')).res.status).toBe(404);
  });

  it('owner sees the list and an Allow-list link, and can add an email', async () => {
    const o = await ownerBrowser();
    expect((await o.req('/')).text).toContain('href="/admin">Allow-list');
    const { res, text } = await o.req('/admin');
    expect(res.status).toBe(200);
    expect(text).toContain('ann@example.com');
    await o.req('/admin/allow', { form: { csrf: await o.csrf(), email: 'Cy@Example.com' } });
    expect(store.isAllowed('cy@example.com')).toBe(true);
    const bad = await o.req('/admin/allow', { form: { csrf: await o.csrf(), email: 'nope' } });
    expect(bad.res.status).toBe(400);
  });

  it('admin POST without csrf → 403', async () => {
    const o = await ownerBrowser();
    const { res } = await o.req('/admin/allow', { form: { email: 'cy@example.com' } });
    expect(res.status).toBe(403);
    expect(store.isAllowed('cy@example.com')).toBe(false);
  });

  it('admin remove deletes person, revokes at Google, drops cache, kills their bearer', async () => {
    const ann = new Browser();
    await ann.signIn();
    const token = /gmcp_[A-Za-z0-9_-]+/.exec((await ann.createToken()).text)![0];
    const annId = store.getPersonByEmail('ann@example.com')!.id;

    const o = await ownerBrowser();
    google.revoke.mockClear();
    google.drop.mockClear();
    await o.req('/admin/remove', { form: { csrf: await o.csrf(), email: 'ann@example.com' } });
    expect(google.revoke).toHaveBeenCalledWith('refresh-1');
    expect(google.drop).toHaveBeenCalledWith(annId);
    expect(store.getPersonByEmail('ann@example.com')).toBeUndefined();
    expect(store.findActiveToken(hashToken(token))).toBeUndefined();
    expect(store.isAllowed('ann@example.com')).toBe(false);
  });

  it('removing an email that never signed in just disallows it', async () => {
    const o = await ownerBrowser();
    await o.req('/admin/remove', { form: { csrf: await o.csrf(), email: 'ann@example.com' } });
    expect(store.isAllowed('ann@example.com')).toBe(false);
    expect(google.revoke).not.toHaveBeenCalled();
  });

  it('the owner row shows even when the allow-list table lacks it', async () => {
    const o = await ownerBrowser();
    store.disallowEmail(OWNER);
    const { text } = await o.req('/admin');
    expect(text).toContain(OWNER);
    expect(text).toContain('owner');
  });

  it('a non-numeric token id redirects without touching the store', async () => {
    const b = new Browser();
    await b.signIn();
    const spy = vi.spyOn(store, 'revokeToken');
    const { res } = await b.req('/tokens/abc/revoke', { form: { csrf: await b.csrf() } });
    expect(res.status).toBe(303);
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['0', '-1', '1.5'])('revoking token id %s does not touch the store', async (id) => {
    const b = new Browser();
    await b.signIn();
    const spy = vi.spyOn(store, 'revokeToken');
    const { res } = await b.req(`/tokens/${id}/revoke`, { form: { csrf: await b.csrf() } });
    expect(res.status).toBe(303);
    expect(spy).not.toHaveBeenCalled();
  });

  it("owner can't remove self", async () => {
    const o = await ownerBrowser();
    const { res } = await o.req('/admin/remove', { form: { csrf: await o.csrf(), email: OWNER } });
    expect(res.status).toBe(400);
    expect(store.isAllowed(OWNER)).toBe(true);
    expect(store.getPersonByEmail(OWNER)).toBeDefined();
    expect(google.revoke).not.toHaveBeenCalled();
  });
});
