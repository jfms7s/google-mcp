import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REQUESTED_SCOPES } from '../../src/access.js';
import type { Keyring } from '../../src/config.js';
import { seal } from '../../src/crypto/seal.js';
import { describeError } from '../../src/google/errors.js';
import { GoogleAccess, NoRefreshToken } from '../../src/google/oauth.js';
import type { Person } from '../../src/store/store.js';
import { CLIENT_ID, googleServer, idToken, mock } from '../helpers/google-mock.js';

const keys: Keyring = { active: 'k1', keys: new Map([['k1', randomBytes(32)]]) };
const access = (now?: () => number) =>
  new GoogleAccess({
    clientId: CLIENT_ID,
    clientSecret: 'secret',
    redirectUri: 'https://google-mcp.example.com/oauth/google/callback',
    keys,
    ...(now ? { now } : {}),
  });

const REFRESH = '1//refresh-secret';
const person = (id = 1): Person => ({
  id,
  googleSub: 'sub-1',
  email: 'a@example.com',
  sealedRefreshToken: seal(REFRESH, 'person:sub-1', keys),
  scopes: [...REQUESTED_SCOPES],
  createdAt: new Date(),
  lastSeenAt: null,
});

const GRANTED = REQUESTED_SCOPES.join(' ');
const okToken = (extra: Record<string, unknown> = {}) => ({
  body: {
    access_token: 'ya29.one',
    expires_in: 3600,
    token_type: 'Bearer',
    refresh_token: REFRESH,
    scope: GRANTED,
    id_token: idToken({ sub: 'sub-1', email: 'a@example.com' }),
    ...extra,
  },
});

beforeAll(() => googleServer.listen({ onUnhandledFrame: 'error' }));
afterAll(() => googleServer.close());
beforeEach(() => mock.reset());
afterEach(() => googleServer.resetHandlers());

describe('authUrl', () => {
  it('carries offline, consent, include_granted_scopes and exactly REQUESTED_SCOPES', () => {
    const u = new URL(access().authUrl('state-1'));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('include_granted_scopes')).toBe('true');
    expect(u.searchParams.get('state')).toBe('state-1');
    expect(u.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(u.searchParams.get('scope')!.split(' ')).toEqual([...REQUESTED_SCOPES]);
  });
});

describe('exchange', () => {
  it('returns scopes split from the token response', async () => {
    mock.token = [okToken()];
    const r = await access().exchange('code');
    expect(r).toEqual({
      refreshToken: REFRESH,
      sub: 'sub-1',
      email: 'a@example.com',
      emailVerified: true,
      scopes: [...REQUESTED_SCOPES],
    });
    expect(mock.tokenCalls[0]!.get('code')).toBe('code');
  });

  it('reports a partial grant without Drive', async () => {
    const partial = REQUESTED_SCOPES.filter((s) => !s.includes('drive'));
    mock.token = [okToken({ scope: partial.join(' ') })];
    expect((await access().exchange('code')).scopes).toEqual(partial);
  });

  it('throws NoRefreshToken', async () => {
    mock.token = [okToken({ refresh_token: undefined })];
    await expect(access().exchange('code')).rejects.toBeInstanceOf(NoRefreshToken);
  });

  it('rejects an ID token for another audience', async () => {
    mock.token = [
      okToken({ id_token: idToken({ sub: 'sub-1', email: 'a@example.com', aud: 'other-client' }) }),
    ];
    const error = await access()
      .exchange('code')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Google ID token verification failed');
  });
});

describe('exchange validation', () => {
  it('refuses a token response without an ID token', async () => {
    mock.token = [okToken({ id_token: undefined })];
    await expect(access().exchange('code')).rejects.toThrow('Google returned no ID token');
  });

  it('refuses an ID token without sub', async () => {
    mock.token = [okToken({ id_token: idToken({ sub: undefined, email: 'a@example.com' }) })];
    await expect(access().exchange('code')).rejects.toThrow('Google ID token lacks sub or email');
  });

  it('refuses an ID token without email', async () => {
    mock.token = [okToken({ id_token: idToken({ sub: 'sub-1', email: undefined }) })];
    await expect(access().exchange('code')).rejects.toThrow('Google ID token lacks sub or email');
  });

  it('reports an unverified email as unverified', async () => {
    mock.token = [
      okToken({
        id_token: idToken({ sub: 'sub-1', email: 'a@example.com', email_verified: false }),
      }),
    ];
    expect((await access().exchange('code')).emailVerified).toBe(false);
  });

  it('drops empty scope entries and returns no scopes when none are granted', async () => {
    mock.token = [okToken({ scope: 'scope-a  scope-b ' })];
    expect((await access().exchange('code')).scopes).toEqual(['scope-a', 'scope-b']);
    mock.token = [okToken({ scope: undefined })];
    expect((await access().exchange('code')).scopes).toEqual([]);
  });
});

describe('clientFor', () => {
  it('builds a new client when the sealed refresh token changed', () => {
    const a = access();
    const before = person();
    const first = a.clientFor(before);
    const after = { ...before, sealedRefreshToken: seal('1//new-refresh', 'person:sub-1', keys) };
    const second = a.clientFor(after);
    expect(second).not.toBe(first);
    expect(second.credentials.refresh_token).toBe('1//new-refresh');
  });

  it('keeps a client idle for exactly an hour', () => {
    let now = 1_000_000;
    const a = access(() => now);
    const p = person();
    const first = a.clientFor(p);
    now += 60 * 60 * 1000;
    expect(a.clientFor(p)).toBe(first);
  });

  it('reuses one access token for two calls', async () => {
    mock.token = [okToken()];
    const a = access();
    const p = person();
    const t1 = await a.clientFor(p).getAccessToken();
    const t2 = await a.clientFor(p).getAccessToken();
    expect(t1.token).toBe('ya29.one');
    expect(t2.token).toBe('ya29.one');
    expect(mock.tokenCalls).toHaveLength(1);
    expect(mock.tokenCalls[0]!.get('refresh_token')).toBe(REFRESH);
  });

  it('drop forces a fresh refresh', async () => {
    mock.token = [okToken(), okToken({ access_token: 'ya29.two' })];
    const a = access();
    const p = person();
    await a.clientFor(p).getAccessToken();
    a.drop(1);
    expect((await a.clientFor(p).getAccessToken()).token).toBe('ya29.two');
    expect(mock.tokenCalls).toHaveLength(2);
  });

  it('forgets a client idle for over an hour', async () => {
    mock.token = [okToken()];
    let now = 1_000_000;
    const a = access(() => now);
    const p = person();
    const first = a.clientFor(p);
    now += 61 * 60 * 1000;
    expect(a.clientFor(p)).not.toBe(first);
  });

  it('retries a 503 from the token endpoint', async () => {
    mock.token = [{ status: 503, body: {} }, okToken()];
    expect((await access().clientFor(person()).getAccessToken()).token).toBe('ya29.one');
    expect(mock.tokenCalls).toHaveLength(2);
  });

  it('retries API calls made through the client', async () => {
    mock.token = [okToken()];
    let calls = 0;
    googleServer.use(
      http.get('https://www.googleapis.com/probe', () =>
        ++calls === 1 ? HttpResponse.json({}, { status: 429 }) : HttpResponse.json({ ok: true }),
      ),
    );
    const res = await access()
      .clientFor(person())
      .request({ url: 'https://www.googleapis.com/probe' });
    expect(res.data).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('a POST that gets 503 is sent exactly once', async () => {
    mock.token = [okToken()];
    let calls = 0;
    googleServer.use(
      http.post('https://www.googleapis.com/probe', () => {
        calls += 1;
        return HttpResponse.json({}, { status: 503 });
      }),
    );
    const error = await access()
      .clientFor(person())
      .request({ url: 'https://www.googleapis.com/probe', method: 'POST', data: { a: 1 } })
      .catch((e: unknown) => e);
    expect(calls).toBe(1);
    expect(describeError(error, new URL('https://google-mcp.example.com'))).toBe(
      "Google didn't answer clearly; this change may or may not have gone through. Check before trying again.",
    );
  });
});

describe('errors from a real refresh', () => {
  const publicUrl = new URL('https://google-mcp.example.com');

  it('maps invalid_grant to the exact reauth copy without leaking', async () => {
    mock.token = [{ status: 400, body: { error: 'invalid_grant', error_description: 'Bad' } }];
    const error = await access()
      .clientFor(person())
      .getAccessToken()
      .catch((e: unknown) => e);
    const text = describeError(error, publicUrl);
    expect(text).toBe(
      'Your Google access was revoked or expired. Sign in again at https://google-mcp.example.com.',
    );
    expect(text).not.toContain(REFRESH);
  });

  it('a refresh that keeps getting 503 is not described as a write', async () => {
    mock.token = [{ status: 503, body: {} }];
    const error = await access()
      .clientFor(person())
      .getAccessToken()
      .catch((e: unknown) => e);
    const text = describeError(error, publicUrl);
    expect(text).not.toContain('may or may not have gone through');
    expect(text).toBe('Google is rate-limiting or unavailable; try again shortly.');
  });

  it('maps scope-insufficient to the approve copy', async () => {
    mock.token = [okToken()];
    googleServer.use(
      http.get('https://www.googleapis.com/gmail/v1/users/me/profile', () =>
        HttpResponse.json(
          {
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          },
          { status: 403 },
        ),
      ),
    );
    const error = await access()
      .clientFor(person())
      .request({ url: 'https://www.googleapis.com/gmail/v1/users/me/profile' })
      .catch((e: unknown) => e);
    expect(describeError(error, publicUrl)).toBe(
      'Approve the new permissions at https://google-mcp.example.com.',
    );
  });

  it('describeError output never contains "ya29." or the refresh token', async () => {
    mock.token = [okToken()];
    googleServer.use(
      http.get('https://www.googleapis.com/boom', () =>
        HttpResponse.json({ error: { message: `ya29.one ${REFRESH}` } }, { status: 500 }),
      ),
    );
    const error = await access()
      .clientFor(person())
      .request({ url: 'https://www.googleapis.com/boom', retryConfig: { retry: 0 } })
      .catch((e: unknown) => e);
    const text = describeError(error, publicUrl);
    expect(text).toBe('Google is rate-limiting or unavailable; try again shortly.');
    expect(text).not.toContain('ya29.');
    expect(text).not.toContain(REFRESH);
  });
});

describe('raw errors are redacted', () => {
  it('a failed refresh does not carry the refresh token', async () => {
    mock.token = [{ status: 400, body: { error: 'invalid_grant' } }];
    const error = await access()
      .clientFor(person())
      .getAccessToken()
      .catch((e: unknown) => e);
    expect(inspect(error, { depth: 10 })).not.toContain(REFRESH);
  });

  it('a failed API GET does not carry the query text', async () => {
    mock.token = [okToken()];
    googleServer.use(
      http.get('https://www.googleapis.com/gmail/v1/users/me/messages', () =>
        HttpResponse.json({ error: { code: 404 } }, { status: 404 }),
      ),
    );
    const error = await access()
      .clientFor(person())
      .request({ url: 'https://www.googleapis.com/gmail/v1/users/me/messages?q=secret-query' })
      .catch((e: unknown) => e);
    expect(inspect(error, { depth: 10 })).not.toContain('secret-query');
  });

  it('a failed exchange does not carry the code', async () => {
    mock.token = [{ status: 400, body: { error: 'invalid_grant' } }];
    const error = await access()
      .exchange('auth-code-secret')
      .catch((e: unknown) => e);
    expect(inspect(error, { depth: 10 })).not.toContain('auth-code-secret');
  });
});

describe('revoke', () => {
  it('revokes the token', async () => {
    await access().revoke(REFRESH);
    expect(mock.revokeCalls).toBe(1);
  });

  it('does not throw when Google says 400 already revoked', async () => {
    mock.revokeStatus = 400;
    await expect(access().revoke(REFRESH)).resolves.toBeUndefined();
  });

  it('throws a token-free error on other failures', async () => {
    mock.revokeStatus = 403;
    const error = await access()
      .revoke(REFRESH)
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe('Google token revocation failed with status 403');
  });
});
