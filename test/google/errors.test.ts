import { describe, expect, it } from 'vitest';
import { SealError } from '../../src/crypto/seal.js';
import {
  describeError,
  isReauth,
  levelCopy,
  ReauthRequired,
  ScopeMissing,
} from '../../src/google/errors.js';

const url = new URL('https://google-mcp.example.com');
const REAUTH =
  'Your Google access was revoked or expired. Sign in again at https://google-mcp.example.com.';
const APPROVE = 'Approve the new permissions at https://google-mcp.example.com.';

const gaxios = (status: number, data: unknown, extra: object = {}) =>
  Object.assign(new Error('Request failed https://secret.example/?q=hunter2'), {
    response: { status, data },
    config: {
      url: 'https://www.googleapis.com/gmail?q=hunter2',
      headers: { Authorization: 'Bearer ya29.secret' },
    },
    ...extra,
  });

describe('describeError', () => {
  it('maps invalid_grant to the exact reauth copy', () => {
    const e = gaxios(400, {
      error: 'invalid_grant',
      error_description: 'Token has been expired or revoked.',
    });
    expect(describeError(e, url)).toBe(REAUTH);
    expect(isReauth(e)).toBe(true);
  });

  it('maps invalid_client and unauthorized_client to a server-misconfigured message', () => {
    for (const error of ['invalid_client', 'unauthorized_client']) {
      const e = gaxios(401, { error, error_description: 'Unauthorized' });
      expect(describeError(e, url)).toBe(
        'Google sign-in is misconfigured on the server; tell the owner.',
      );
      expect(isReauth(e)).toBe(false);
    }
  });

  it('maps a 401 to the reauth copy', () => {
    expect(describeError(gaxios(401, { error: { message: 'x' } }), url)).toBe(REAUTH);
  });

  it('maps scope-insufficient errors to the approve copy', () => {
    const reason = gaxios(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } });
    const detail = gaxios(403, {
      error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] },
    });
    expect(describeError(reason, url)).toBe(APPROVE);
    expect(describeError(detail, url)).toBe(APPROVE);
    expect(isReauth(reason)).toBe(false);
  });

  describe('isReauth', () => {
    it('is true for ReauthRequired', () => {
      expect(isReauth(new ReauthRequired())).toBe(true);
    });

    it('is true for a bare 401 and for invalid_grant', () => {
      expect(isReauth(gaxios(401, { error: { message: 'x' } }))).toBe(true);
      expect(isReauth(gaxios(400, { error: 'invalid_grant' }))).toBe(true);
    });

    it('is false for other failures', () => {
      expect(isReauth(gaxios(500, {}))).toBe(false);
      expect(isReauth(gaxios(403, {}))).toBe(false);
      expect(isReauth(new Error('boom'))).toBe(false);
      expect(isReauth(new ScopeMissing())).toBe(false);
    });
  });

  it('maps the typed errors', () => {
    expect(describeError(new ReauthRequired(), url)).toBe(REAUTH);
    expect(describeError(new ScopeMissing(), url)).toBe(APPROVE);
    expect(describeError(new SealError('Unknown encryption key id'), url)).toBe(REAUTH);
  });

  it('maps 404, 429 and 5xx, and everything else', () => {
    expect(describeError(gaxios(404, {}), url)).toBe('Not found.');
    const busy = 'Google is rate-limiting or unavailable; try again shortly.';
    expect(describeError(gaxios(429, {}), url)).toBe(busy);
    expect(describeError(gaxios(503, {}), url)).toBe(busy);
    expect(describeError(gaxios(403, { error: { errors: [{ reason: 'forbidden' }] } }), url)).toBe(
      'Google error 403.',
    );
    expect(describeError(gaxios(400, {}), url)).toBe('Google error 400.');
  });

  describe('writes', () => {
    const WRITE =
      "Google didn't answer clearly; this change may or may not have gone through. Check before trying again.";
    const BUSY = 'Google is rate-limiting or unavailable; try again shortly.';
    const sent = (method: string, status?: number) =>
      Object.assign(new Error('Request failed'), {
        ...(status === undefined ? {} : { response: { status, data: {} } }),
        config: { url: 'https://www.googleapis.com/gmail', method },
      });

    it('POST 503 -> write copy', () => {
      expect(describeError(sent('POST', 503), url)).toBe(WRITE);
    });

    it('POST with no response -> write copy', () => {
      expect(describeError(sent('POST'), url)).toBe(WRITE);
      expect(describeError(sent('patch'), url)).toBe(WRITE);
    });

    it('GET 503 -> rate-limit copy', () => {
      expect(describeError(sent('GET', 503), url)).toBe(BUSY);
    });

    it('POST 429 -> rate-limit copy', () => {
      expect(describeError(sent('POST', 429), url)).toBe(BUSY);
    });

    it('a token refresh POST that fails keeps the pre-write copy', () => {
      const refresh = (status?: number) =>
        Object.assign(new Error('Request failed'), {
          ...(status === undefined ? {} : { response: { status, data: {} } }),
          config: { url: new URL('https://oauth2.googleapis.com/token'), method: 'POST' },
        });
      expect(describeError(refresh(503), url)).toBe(BUSY);
      expect(describeError(refresh(), url)).toBe('Google error.');
      const asString = Object.assign(refresh(500), {
        config: { url: 'https://oauth2.googleapis.com/token', method: 'POST' },
      });
      expect(describeError(asString, url)).toBe(BUSY);
    });

    it('GET with no response stays a plain Google error', () => {
      expect(describeError(sent('GET'), url)).toBe('Google error.');
    });
  });

  it('levelCopy names both levels', () => {
    expect(levelCopy('read', 'modify')).toBe(
      "This token's level (read) can't do this; it needs modify.",
    );
  });

  it('never leaks the URL, headers, body or query text', () => {
    const out = [
      gaxios(400, { error: 'invalid_grant', refresh: '1//refresh-secret' }),
      gaxios(500, { error: { message: 'ya29.leak hunter2' } }),
      gaxios(418, { error: { message: 'ya29.leak hunter2' } }),
      new Error('ya29.leak 1//refresh-secret'),
    ].map((e) => describeError(e, url));
    for (const text of out) {
      expect(text).not.toMatch(
        /ya29\.|1\/\/refresh-secret|hunter2|secret\.example|Bearer|googleapis/,
      );
    }
  });
});
