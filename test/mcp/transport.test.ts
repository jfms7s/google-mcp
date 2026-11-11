import type { OAuth2Client } from 'google-auth-library';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICE_SCOPES } from '../../src/access.js';
import { createApp, startHttp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { newPersonalToken } from '../../src/crypto/tokens.js';
import { defineTool } from '../../src/mcp/types.js';
import { openStore, type Level, type Store } from '../../src/store/store.js';
import { accountTools, type ToolFactory } from '../../src/tools.js';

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

const gmailTool = defineTool({
  name: 'gmail_demo',
  description: 'demo',
  inputSchema: {},
  annotations: { readOnlyHint: true },
  service: 'gmail',
  level: 'read',
  untrusted: false,
  handler: async () => ({ ok: true }),
});
const modifyTool = defineTool({
  name: 'gmail_modify_demo',
  description: 'demo',
  inputSchema: {},
  annotations: { readOnlyHint: false },
  service: 'gmail',
  level: 'modify',
  untrusted: false,
  handler: async () => ({ ok: true }),
});
const factory: ToolFactory = (ctx) => [...accountTools(ctx), gmailTool, modifyTool];

let store: Store;
let close: () => Promise<void>;
let base: string;
let logs: string[];
const google = {
  clientFor: vi.fn(() => ({}) as OAuth2Client),
  drop: vi.fn(),
  authUrl: vi.fn(() => ''),
  exchange: vi.fn(),
  revoke: vi.fn(),
};

function addPerson(scopes: string[], level: Level = 'read', sub = 'sub-1') {
  const person = store.upsertPerson({
    googleSub: sub,
    email: `${sub}@example.com`,
    sealedRefreshToken: 'sealed',
    scopes,
  });
  const { token, hash } = newPersonalToken();
  const row = store.createToken(person.id, 'laptop', level, hash);
  return { person, token, row };
}

async function client(token: string): Promise<Client> {
  const c = new Client({ name: 't', version: '0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return c;
}

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const post = (headers: Record<string, string> = {}) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });

beforeEach(async () => {
  store = openStore(':memory:');
  logs = [];
  const app = createApp({ store, google, config, buildTools: factory, log: (l) => logs.push(l) });
  const handle = await startHttp(app, 0);
  base = `http://127.0.0.1:${handle.port}`;
  close = handle.close;
});

afterEach(async () => {
  await close();
  store.close();
});

const ALL = [SERVICE_SCOPES.gmail.read!, SERVICE_SCOPES.calendar.read!, SERVICE_SCOPES.drive.read!];

describe('/mcp', () => {
  it('no bearer -> 401', async () => {
    const r = await post();
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'unauthorized' });
  });

  it('revoked token -> 401', async () => {
    const { token, row, person } = addPerson(ALL);
    store.revokeToken(person.id, row.id);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('token of a removed person -> 401', async () => {
    const { token, person } = addPerson(ALL);
    store.deletePerson(person.id);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('read token lists google_whoami and no modify tools', async () => {
    const { token } = addPerson(ALL);
    const c = await client(token);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toContain('google_whoami');
    expect(names).toContain('gmail_demo');
    expect(names).not.toContain('gmail_modify_demo');
    await c.close();
  });

  it('tool for an unapproved service returns approve copy', async () => {
    const { token } = addPerson(['openid', 'email']);
    const c = await client(token);
    const r = await c.callTool({ name: 'gmail_demo', arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe('Approve the new permissions at https://mcp.example.com.');
    await c.close();
  });

  it('whoami reports level and approvals', async () => {
    const { token } = addPerson([SERVICE_SCOPES.gmail.read!, 'email']);
    const c = await client(token);
    const r = await c.callTool({ name: 'google_whoami', arguments: {} });
    expect(JSON.parse(text(r))).toEqual({
      email: 'sub-1@example.com',
      token_name: 'laptop',
      token_level: 'read',
      approved: { gmail: true, calendar: false, drive: false },
      manage_url: 'https://mcp.example.com',
    });
    await c.close();
  });

  it('touch updates last used', async () => {
    const { token, row } = addPerson(ALL);
    expect(store.listTokens(row.personId)[0]!.lastUsedAt).toBeNull();
    const c = await client(token);
    await c.listTools();
    await c.close();
    expect(store.listTokens(row.personId)[0]!.lastUsedAt).not.toBeNull();
  });

  it('GET /mcp -> 405', async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
  });

  it('oversized body -> JSON-RPC 413', async () => {
    const { token } = addPerson(ALL);
    const r = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ pad: 'x'.repeat(1_100_000) }),
    });
    expect(r.status).toBe(413);
    expect(((await r.json()) as { error: { code: number } }).error.code).toBe(-32000);
  });

  it('/healthz -> 200 ok without auth', async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('ok');
  });

  it('log line contains no bearer', async () => {
    const { token } = addPerson(ALL);
    const c = await client(token);
    await c.callTool({ name: 'google_whoami', arguments: {} });
    await c.close();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain('gmcp_');
    expect(
      logs.some((l) => /^google-mcp: person=\d+ tool=google_whoami outcome=ok ms=\d+$/.test(l)),
    ).toBe(true);
  });
});
