// The anti-goal "a read token changes anything": with the real tools, a read token
// calling every modify tool gets the level copy and nothing reaches Google.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuth2Client } from 'google-auth-library';
import { randomBytes } from 'node:crypto';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REQUESTED_SCOPES } from '../../src/access.js';
import { createApp, startHttp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { newPersonalToken } from '../../src/crypto/tokens.js';
import { openStore, type Store } from '../../src/store/store.js';
import { buildTools, type ToolContext } from '../../src/tools.js';

const PUBLIC = new URL('https://mcp.example.com/');
const config: Config = {
  port: 0,
  publicUrl: PUBLIC,
  ownerEmail: 'owner@example.com',
  google: { clientId: 'id', clientSecret: 'secret' },
  encryptionKeys: { active: 'k1', keys: new Map([['k1', randomBytes(32)]]) },
  sessionSecret: randomBytes(32),
  dbPath: ':memory:',
};
const LEVEL = "This token's level (read) can't do this; it needs modify.";

/** Minimal arguments that pass each modify tool's schema. */
const MINIMAL: Record<string, Record<string, unknown>> = {
  gmail_create_draft: { subject: 's', body: 'b' },
  gmail_update_draft: { draft_id: 'd1', body: 'b' },
  gmail_send: { to: ['x@example.com'], subject: 's', body: 'b' },
  gmail_send_draft: { draft_id: 'd1' },
  gmail_reply: { message_id: 'm1', body: 'b' },
  gmail_forward: { message_id: 'm1', to: ['x@example.com'] },
  gmail_modify_labels: { message_ids: ['m1'], add: ['STARRED'] },
  gmail_mark_read: { message_ids: ['m1'], read: true },
  gmail_archive: { message_ids: ['m1'] },
  calendar_create_event: { summary: 's', start: '2026-12-01T10:00:00' },
  calendar_update_event: { event_id: 'e1', summary: 's' },
  calendar_respond_event: { event_id: 'e1', response: 'accepted' },
  drive_create_folder: { name: 'n' },
  drive_upload: { name: 'n', content: 'c' },
  drive_rename: { file_id: 'f1', name: 'n' },
  drive_move: { file_id: 'f1', folder_id: 'f2' },
  drive_update_content: { file_id: 'f1', content: 'c' },
};

// The test client keeps the real fetch (taken before msw patches it), so only calls made
// by the app under test, which is everything that could reach Google, go through msw.
const loopbackFetch = globalThis.fetch;
const msw = setupServer();
let store: Store;
let close: () => Promise<void>;
let base: string;
let token: string;

beforeAll(() => msw.listen({ onUnhandledRequest: 'error' }));
afterAll(() => msw.close());
beforeEach(async () => {
  store = openStore(':memory:');
  const person = store.upsertPerson({
    googleSub: 'sub-1',
    email: 'a@example.com',
    sealedRefreshToken: 'sealed',
    scopes: [...REQUESTED_SCOPES],
  });
  const made = newPersonalToken();
  store.createToken(person.id, 'laptop', 'read', made.hash);
  token = made.token;
  const google = {
    clientFor: vi.fn(() => ({}) as OAuth2Client),
    drop: vi.fn(),
    authUrl: vi.fn(() => ''),
    exchange: vi.fn(),
    revoke: vi.fn(),
  };
  const app = createApp({ store, google, config, buildTools, log: () => {} });
  const handle = await startHttp(app, 0);
  base = `http://127.0.0.1:${handle.port}`;
  close = handle.close;
});
afterEach(async () => {
  await close();
  store.close();
});

describe('a read token on a full phase 2 grant', () => {
  const stub = {
    person: { id: 1, email: 'a@example.com', scopes: [] },
    token: { level: 'read' },
    auth: {},
    publicUrl: PUBLIC,
  } as unknown as ToolContext;
  const modifyTools = buildTools(stub).filter((t) => t.level !== 'read');

  it('has minimal arguments for every modify tool', () => {
    expect(Object.keys(MINIMAL).sort()).toEqual(modifyTools.map((t) => t.name).sort());
  });

  it('is refused every modify tool with the level copy and no Google request', async () => {
    const requests: string[] = [];
    msw.events.on('request:start', ({ request }) => requests.push(request.url));
    const client = new Client({ name: 't', version: '0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        fetch: loopbackFetch,
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    for (const tool of modifyTools) {
      const args = {
        ...MINIMAL[tool.name],
        ...('confirm' in tool.inputSchema ? { confirm: true } : {}),
      };
      const result = await client.callTool({ name: tool.name, arguments: args });
      const content = result.content as { text: string }[];
      expect(result.isError, tool.name).toBe(true);
      expect(content[0]!.text, tool.name).toBe(LEVEL);
    }
    await client.close();
    expect(requests).toEqual([]);
  });
});
