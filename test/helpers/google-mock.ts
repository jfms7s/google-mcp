// msw handlers for Google's token, revoke and signing-cert endpoints.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

export const CLIENT_ID = 'client-id.apps.googleusercontent.com';
const KID = 'test-key';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }) as string;

const b64 = (v: object | Buffer): string =>
  (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');

/** An RS256 ID token signed with the key the mocked certs endpoint serves. */
export function idToken(claims: {
  sub?: string | undefined;
  email?: string | undefined;
  aud?: string;
  email_verified?: boolean;
}): string {
  const iat = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const body = b64({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    email_verified: true,
    iat,
    exp: iat + 3600,
    ...claims,
  });
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey);
  return `${head}.${body}.${b64(sig)}`;
}

export type TokenReply = { status?: number; body: Record<string, unknown> };

export const mock = {
  tokenCalls: [] as URLSearchParams[],
  revokeCalls: 0,
  /** Queue of replies for the token endpoint; the last one repeats. */
  token: [] as TokenReply[],
  revokeStatus: 200,
  reset(): void {
    this.tokenCalls = [];
    this.revokeCalls = 0;
    this.token = [];
    this.revokeStatus = 200;
  },
};

export const googleServer = setupServer(
  http.post('https://oauth2.googleapis.com/token', async ({ request }) => {
    mock.tokenCalls.push(new URLSearchParams(await request.text()));
    const reply = mock.token.length > 1 ? mock.token.shift()! : mock.token[0]!;
    return HttpResponse.json(reply.body, { status: reply.status ?? 200 });
  }),
  http.post('https://oauth2.googleapis.com/revoke', () => {
    mock.revokeCalls += 1;
    return HttpResponse.json({}, { status: mock.revokeStatus });
  }),
  http.get('https://www.googleapis.com/oauth2/v1/certs', () =>
    HttpResponse.json({ [KID]: PUBLIC_PEM }),
  ),
  http.get('https://www.googleapis.com/oauth2/v3/certs', () => HttpResponse.json({ keys: [] })),
);
