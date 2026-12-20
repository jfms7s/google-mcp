import type { OAuth2Client } from 'google-auth-library';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCOPE } from '../../src/access.js';
import { createApp, startHttp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { seal } from '../../src/crypto/seal.js';
import { newPersonalToken } from '../../src/crypto/tokens.js';
import { GoogleAccess } from '../../src/google/oauth.js';
import { defineTool } from '../../src/mcp/types.js';
import { openStore, type Level, type Person, type Store } from '../../src/store/store.js';
import { isToolCall } from '../../src/mcp/transport.js';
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

/** Names of the demo tools whose handlers ran, in order. */
let called: string[] = [];
const gmailTool = defineTool({
  name: 'gmail_demo',
  description: 'demo',
  inputSchema: {},
  annotations: { readOnlyHint: true },
  service: 'gmail',
  level: 'read',
  untrusted: false,
  handler: async () => {
    called.push('gmail_demo');
    return { ok: true };
  },
});
const modifyTool = defineTool({
  name: 'gmail_modify_demo',
  description: 'demo',
  inputSchema: {},
  annotations: { readOnlyHint: false },
  service: 'gmail',
  level: 'modify',
  untrusted: false,
  handler: async () => {
    called.push('gmail_modify_demo');
    return { ok: true };
  },
});
const failingTool = defineTool({
  name: 'gmail_fail_demo',
  description: 'demo',
  inputSchema: {},
  annotations: { readOnlyHint: true },
  service: 'gmail',
  level: 'read',
  untrusted: false,
  handler: async () => {
    throw Object.assign(new Error('Request failed'), { response: { status: failStatus } });
  },
});
let failStatus = 401;
const factory: ToolFactory = (ctx) => [...accountTools(ctx), gmailTool, modifyTool, failingTool];

let store: Store;
let close: () => Promise<void>;
let base: string;
let logs: string[];
const google = {
  clientFor: vi.fn<(person: Person) => OAuth2Client>(() => ({}) as OAuth2Client),
  drop: vi.fn(),
  authUrl: vi.fn(() => ''),
  exchange: vi.fn(),
  revoke: vi.fn(),
};

function addPerson(
  scopes: string[],
  level: Level = 'read',
  sub = 'sub-1',
  sealedRefreshToken = 'sealed',
) {
  const person = store.upsertPerson({
    googleSub: sub,
    email: `${sub}@example.com`,
    sealedRefreshToken,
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
  called = [];
  const app = createApp({ store, google, config, buildTools: factory, log: (l) => logs.push(l) });
  const handle = await startHttp(app, 0);
  base = `http://127.0.0.1:${handle.port}`;
  close = handle.close;
});

afterEach(async () => {
  await close();
  store.close();
});

const ALL = [SCOPE.gmailReadonly, SCOPE.calendarReadonly, SCOPE.driveReadonly];

describe('/mcp', () => {
  it('no bearer -> 401', async () => {
    const r = await post();
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'unauthorized' });
  });

  describe('Authorization header shapes', () => {
    it.each([
      ['Bearer', (t: string) => `Bearer ${t}`, 200],
      ['a lowercase scheme', (t: string) => `bearer ${t}`, 200],
      ['two spaces after the scheme', (t: string) => `Bearer  ${t}`, 200],
      ['a tab after the scheme', (t: string) => `Bearer\t${t}`, 200],
      ['text before the scheme', (t: string) => `xBearer ${t}`, 401],
      ['a different scheme', (t: string) => `Basic ${t}`, 401],
      ['no scheme', (t: string) => t, 401],
      ['a scheme with no token', () => 'Bearer ', 401],
    ])('%s -> %i', async (_name, header, status) => {
      const { token } = addPerson(ALL);
      expect((await post({ authorization: header(token) })).status).toBe(status);
    });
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

  it('whoami reports read and modify per service', async () => {
    const { token } = addPerson([SCOPE.gmailReadonly, 'email']);
    const c = await client(token);
    const r = await c.callTool({ name: 'google_whoami', arguments: {} });
    expect(JSON.parse(text(r))).toEqual({
      email: 'sub-1@example.com',
      token_name: 'laptop',
      token_level: 'read',
      approved: {
        gmail: { read: true, modify: false },
        calendar: { read: false, modify: false },
        drive: { read: false, modify: false },
      },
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

  describe('body size', () => {
    const MB = 1024 * 1024;
    const call = (bytes: number, headers: Record<string, string> = {}) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'gmail_demo', arguments: { pad: 'x'.repeat(bytes) } },
        }),
      });

    it('9 MB body without a bearer -> 401, not 413', async () => {
      const r = await call(9 * MB);
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: 'unauthorized' });
    });

    it('9 MB body with a bearer -> JSON-RPC 413', async () => {
      const { token } = addPerson(ALL);
      const r = await call(9 * MB, { authorization: `Bearer ${token}` });
      expect(r.status).toBe(413);
      expect(((await r.json()) as { error: { code: number } }).error.code).toBe(-32000);
      expect(called).toEqual([]);
    });

    it('6 MB body with a bearer reaches the tool', async () => {
      const { token } = addPerson(ALL);
      const r = await call(6 * MB, { authorization: `Bearer ${token}` });
      expect(r.status).toBe(200);
      await r.text();
      expect(called).toEqual(['gmail_demo']);
    });
  });

  describe('token level', () => {
    const LEVEL = "This token's level (read) can't do this; it needs modify.";

    it('read token calling gmail_modify_demo gets the level copy and the handler is not called', async () => {
      const { token } = addPerson([...ALL, SCOPE.gmailModify]);
      const c = await client(token);
      const r = await c.callTool({ name: 'gmail_modify_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(LEVEL);
      expect(called).toEqual([]);
      await c.close();
      expect(logs.some((l) => /tool=gmail_modify_demo outcome=error /.test(l))).toBe(true);
    });

    it('modify token on a phase 1 grant gets the approve copy for gmail_modify_demo and gmail_demo still works', async () => {
      const { token } = addPerson(ALL, 'modify');
      const c = await client(token);
      const names = (await c.listTools()).tools.map((t) => t.name);
      expect(names).toContain('gmail_modify_demo');
      const r = await c.callTool({ name: 'gmail_modify_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe('Approve the new permissions at https://mcp.example.com.');
      const ok = await c.callTool({ name: 'gmail_demo', arguments: {} });
      expect(ok.isError).toBeFalsy();
      expect(called).toEqual(['gmail_demo']);
      await c.close();
    });

    it('modify token with gmail.modify approved runs gmail_modify_demo', async () => {
      const { token } = addPerson([...ALL, SCOPE.gmailModify], 'modify');
      const c = await client(token);
      const r = await c.callTool({ name: 'gmail_modify_demo', arguments: {} });
      expect(r.isError).toBeFalsy();
      expect(called).toEqual(['gmail_modify_demo']);
      await c.close();
    });
  });

  describe('isToolCall', () => {
    it('is true only for a single tools/call message', () => {
      expect(isToolCall({ jsonrpc: '2.0', id: 1, method: 'tools/call' })).toBe(true);
      expect(isToolCall({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toBe(false);
      expect(isToolCall([{ jsonrpc: '2.0', id: 1, method: 'tools/call' }])).toBe(false);
      expect(isToolCall(null)).toBe(false);
      expect(isToolCall('tools/call')).toBe(false);
    });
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

  it('a call refused by blocked logs outcome=error', async () => {
    const { token } = addPerson(['openid', 'email']);
    const c = await client(token);
    await c.callTool({ name: 'gmail_demo', arguments: {} });
    await c.close();
    expect(logs.some((l) => /tool=gmail_demo outcome=error /.test(l))).toBe(true);
  });

  it('keeps two people apart', async () => {
    const a = addPerson(ALL, 'read', 'sub-a');
    const b = addPerson(ALL, 'read', 'sub-b');
    google.clientFor.mockClear();
    const ca = await client(a.token);
    const cb = await client(b.token);
    const who = async (c: Client) =>
      (
        JSON.parse(text(await c.callTool({ name: 'google_whoami', arguments: {} }))) as {
          email: string;
        }
      ).email;
    expect(await who(ca)).toBe('sub-a@example.com');
    expect(await who(cb)).toBe('sub-b@example.com');
    await ca.close();
    await cb.close();
    const ids = google.clientFor.mock.calls.map(([p]) => (p as { id: number }).id);
    expect(ids.filter((id) => id === a.person.id).length).toBeGreaterThan(0);
    expect(ids.filter((id) => id === b.person.id).length).toBeGreaterThan(0);
    expect(
      google.clientFor.mock.calls.every(([p]) => [a.person.id, b.person.id].includes(p.id)),
    ).toBe(true);
  });

  describe('dropping the cached client', () => {
    it('drops it when a tool fails with a bare 401', async () => {
      failStatus = 401;
      const { token, person } = addPerson(ALL);
      const c = await client(token);
      google.drop.mockClear();
      const r = await c.callTool({ name: 'gmail_fail_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(
        'Your Google access was revoked or expired. Sign in again at https://mcp.example.com.',
      );
      expect(google.drop).toHaveBeenCalledWith(person.id);
      await c.close();
    });

    it('keeps it when a tool fails with a 500', async () => {
      failStatus = 500;
      const { token } = addPerson(ALL);
      const c = await client(token);
      google.drop.mockClear();
      const r = await c.callTool({ name: 'gmail_fail_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(google.drop).not.toHaveBeenCalled();
      await c.close();
    });
  });

  describe('a grant sealed under a removed key', () => {
    const real = new GoogleAccess({
      clientId: 'id',
      clientSecret: 'secret',
      redirectUri: 'https://mcp.example.com/auth/callback',
      keys: { active: 'k1', keys: new Map([['k1', randomBytes(32)]]) },
    });
    const gone = { active: 'k0', keys: new Map([['k0', randomBytes(32)]]) };

    it('still lists tools and answers whoami, and tells other tools to sign in again', async () => {
      google.clientFor.mockImplementation((p: Person) => real.clientFor(p));
      const { token } = addPerson(ALL, 'read', 'sub-1', seal('1//rt', 'person:sub-1', gone));
      const c = await client(token);
      expect((await c.listTools()).tools.map((t) => t.name)).toContain('gmail_demo');
      const who = await c.callTool({ name: 'google_whoami', arguments: {} });
      expect(who.isError).toBeFalsy();
      expect(JSON.parse(text(who))).toMatchObject({ email: 'sub-1@example.com' });
      const r = await c.callTool({ name: 'gmail_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(
        'Your Google access was revoked or expired. Sign in again at https://mcp.example.com.',
      );
      await c.close();
      google.clientFor.mockImplementation(() => ({}) as OAuth2Client);
    });

    it('level refusal wins over a broken seal', async () => {
      google.clientFor.mockImplementation((p: Person) => real.clientFor(p));
      const { token } = addPerson(ALL, 'read', 'sub-1', seal('1//rt', 'person:sub-1', gone));
      const c = await client(token);
      const r = await c.callTool({ name: 'gmail_modify_demo', arguments: {} });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe("This token's level (read) can't do this; it needs modify.");
      await c.close();
      google.clientFor.mockImplementation(() => ({}) as OAuth2Client);
    });
  });
});
