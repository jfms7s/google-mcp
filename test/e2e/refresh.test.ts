// The real refresh path: a person with only a sealed refresh token, a real GoogleAccess,
// the real Gmail tools, driven through the MCP SDK, with msw standing in for Google.
import { randomBytes } from 'node:crypto';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVICE_SCOPES } from '../../src/access.js';
import { seal } from '../../src/crypto/seal.js';
import { describeError } from '../../src/google/errors.js';
import { GoogleAccess } from '../../src/google/oauth.js';
import { buildTools } from '../../src/tools.js';
import type { Person, TokenRow } from '../../src/store/store.js';
import { connect } from '../helpers/sdk.js';
import { googleServer, mock } from '../helpers/google-mock.js';

const PUBLIC = new URL('https://mcp.example.com/');
const keys = { active: 'k1', keys: new Map([['k1', randomBytes(32)]]) };
const access = new GoogleAccess({
  clientId: 'id',
  clientSecret: 'secret',
  redirectUri: 'https://mcp.example.com/auth/callback',
  keys,
});
const person: Person = {
  id: 1,
  googleSub: 'sub1',
  email: 'a@example.com',
  sealedRefreshToken: seal('1//refresh', 'person:sub1', keys),
  scopes: [SERVICE_SCOPES.gmail.read!],
  createdAt: new Date(),
  lastSeenAt: null,
} as Person;
const token = { id: 1, personId: 1, name: 't', level: 'read' } as TokenRow;

let labelsAuth: string | null;

beforeAll(() => googleServer.listen({ onUnhandledRequest: 'error' }));
afterAll(() => googleServer.close());
beforeEach(() => {
  labelsAuth = null;
  googleServer.use(
    http.get('https://gmail.googleapis.com/gmail/v1/users/me/labels', ({ request }) => {
      labelsAuth = request.headers.get('authorization');
      return HttpResponse.json({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] });
    }),
  );
});
afterEach(() => {
  googleServer.resetHandlers();
  mock.reset();
  access.drop(person.id);
});

async function callLabels() {
  const tools = buildTools({
    person,
    token,
    auth: access.clientFor(person),
    publicUrl: PUBLIC,
  });
  const client = await connect(
    tools,
    () => undefined,
    (error) => describeError(error, PUBLIC),
  );
  const result = await client.callTool({ name: 'gmail_list_labels', arguments: {} });
  await client.close();
  return result as { isError?: boolean; content: { text: string }[] };
}

describe('refresh path', () => {
  it('refreshes from the sealed token and calls Gmail with the new bearer', async () => {
    mock.token = [{ body: { access_token: 'ya29.fresh', expires_in: 3600 } }];
    const result = await callLabels();
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain('INBOX');
    expect(mock.tokenCalls[0]!.get('refresh_token')).toBe('1//refresh');
    expect(labelsAuth).toBe('Bearer ya29.fresh');
  });

  it('turns invalid_grant into the reauth copy', async () => {
    mock.token = [{ status: 400, body: { error: 'invalid_grant' } }];
    const result = await callLabels();
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      'Your Google access was revoked or expired. Sign in again at https://mcp.example.com.',
    );
    expect(labelsAuth).toBeNull();
  });
});
