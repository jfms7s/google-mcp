import { OAuth2Client } from 'google-auth-library';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { describeError } from '../../src/google/errors.js';
import { gmailWriteTools } from '../../src/google/gmail-write-tools.js';
import { GOOGLE_RETRY, redactGoogleError } from '../../src/google/oauth.js';
import type { ToolContext } from '../../src/tools.js';
import { connect } from '../helpers/sdk.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TRASH_COPY = "Trash and spam are delete actions; they aren't available.";
const NEITHER = 'Give message_ids or thread_ids.';

const server = setupServer();
// Any request without a handler fails the test, so "no write was made" is proven.
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());

function auth(): OAuth2Client {
  const client = new OAuth2Client({
    transporterOptions: {
      ...structuredClone(GOOGLE_RETRY),
      errorRedactor: redactGoogleError,
    },
  });
  client.setCredentials({ access_token: 'ya29.test', expiry_date: Date.now() + 3_600_000 });
  return client;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const ctx = {
    person: { email: 'me@example.com' },
    token: {},
    auth: auth(),
    publicUrl: new URL('https://google-mcp.example.com'),
  } as unknown as ToolContext;
  const client = await connect(
    gmailWriteTools(ctx),
    () => undefined,
    (e) => describeError(e, new URL('https://google-mcp.example.com')),
  );
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  const text = result.content[0]!.text;
  return { text, isError: result.isError === true };
}

const LABELS = {
  labels: [
    { id: 'INBOX', name: 'INBOX' },
    { id: 'Label_12', name: 'Receipts' },
    { id: 'TRASH', name: 'TRASH' },
    { id: 'SPAM', name: 'SPAM' },
  ],
};

interface Seen {
  batch: unknown[];
  threads: { id: string; body: unknown }[];
  lists: number;
  inFlight: number;
  maxInFlight: number;
}

function mock(): Seen {
  const seen: Seen = { batch: [], threads: [], lists: 0, inFlight: 0, maxInFlight: 0 };
  server.use(
    http.get(`${API}/labels`, () => {
      seen.lists += 1;
      return HttpResponse.json(LABELS);
    }),
    http.post(`${API}/messages/batchModify`, async ({ request }) => {
      seen.batch.push(await request.json());
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/threads/:id/modify`, async ({ request, params }) => {
      seen.inFlight += 1;
      seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight);
      seen.threads.push({ id: String(params.id), body: await request.json() });
      await new Promise((r) => setTimeout(r, 10));
      seen.inFlight -= 1;
      return HttpResponse.json({ id: params.id });
    }),
  );
  return seen;
}

describe('gmail_modify_labels', () => {
  it('label name resolves case-insensitively to its id in batchModify', async () => {
    const seen = mock();
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ['m1', 'm2'],
      add: ['receipts'],
      remove: ['INBOX'],
    });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual({ modified: 2 });
    expect(seen.lists).toBe(1);
    expect(seen.batch).toEqual([
      { ids: ['m1', 'm2'], addLabelIds: ['Label_12'], removeLabelIds: ['INBOX'] },
    ]);
  });

  it('a label id works as given', async () => {
    const seen = mock();
    await call('gmail_modify_labels', { message_ids: ['m1'], add: ['Label_12'] });
    expect(seen.batch).toEqual([{ ids: ['m1'], addLabelIds: ['Label_12'], removeLabelIds: [] }]);
  });

  it('unknown label refused with no write', async () => {
    const seen = mock();
    const name = 'x'.repeat(150);
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ['m1'],
      add: [name],
    });
    expect(isError).toBe(true);
    expect(text).toBe(`Unknown label "${'x'.repeat(100)}".`);
    expect(seen.batch).toEqual([]);
  });

  it.each([
    ['adding TRASH by id', { add: ['TRASH'] }],
    ['adding trash by name', { add: ['trash'] }],
    ['removing SPAM', { remove: ['SPAM'] }],
    ['removing spam by name', { remove: ['Spam'] }],
  ])('%s is refused with no write', async (_l, labels) => {
    const seen = mock();
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ['m1'],
      ...labels,
    });
    expect(isError).toBe(true);
    expect(text).toBe(TRASH_COPY);
    expect(seen.batch).toEqual([]);
    expect(seen.threads).toEqual([]);
  });

  it('101 message ids refused', async () => {
    const seen = mock();
    const ids = Array.from({ length: 101 }, (_, i) => `m${i}`);
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ids,
      add: ['Label_12'],
    });
    expect(isError).toBe(true);
    expect(text).toBe('Give at most 100 message_ids per call.');
    expect(seen.batch).toEqual([]);
  });

  it('26 thread ids refused', async () => {
    const seen = mock();
    const ids = Array.from({ length: 26 }, (_, i) => `t${i}`);
    const { text, isError } = await call('gmail_modify_labels', {
      thread_ids: ids,
      add: ['Label_12'],
    });
    expect(isError).toBe(true);
    expect(text).toBe('Give at most 25 thread_ids per call.');
    expect(seen.threads).toEqual([]);
  });

  it('thread_ids call threads.modify per thread, at most 5 at once', async () => {
    const seen = mock();
    const ids = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const { text } = await call('gmail_modify_labels', { thread_ids: ids, add: ['Receipts'] });
    expect(JSON.parse(text)).toEqual({ modified: 12 });
    expect(seen.threads.map((t) => t.id).sort()).toEqual([...ids].sort());
    expect(seen.threads[0]!.body).toEqual({ addLabelIds: ['Label_12'], removeLabelIds: [] });
    expect(seen.maxInFlight).toBeLessThanOrEqual(5);
    expect(seen.batch).toEqual([]);
  });

  it('a failing thread stops new calls, waits for those in flight and says what changed', async () => {
    const seen = mock();
    // The successful calls are held until t2's 500 has been delivered, so exactly the five
    // calls that start first are in flight when the failure lands, whatever the scheduling.
    let release!: () => void;
    const failed = new Promise<void>((r) => (release = r));
    server.events.on('response:mocked', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/threads/t2/modify')) setImmediate(release);
    });
    server.use(
      http.post(`${API}/threads/:id/modify`, async ({ params }) => {
        seen.threads.push({ id: String(params.id), body: null });
        if (params.id === 't2') return new HttpResponse(null, { status: 500 });
        await failed;
        return HttpResponse.json({ id: params.id });
      }),
    );
    const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
    const { text, isError } = await call('gmail_modify_labels', {
      thread_ids: ids,
      add: ['Label_12'],
    });
    expect(isError).toBe(true);
    expect(text).toBe(
      "Google didn't answer clearly; this change may or may not have gone through. Check before trying again. 4 of 8 threads were changed before it stopped; changing labels again is safe.",
    );
    // Only the first five were ever requested; none after the failure.
    expect(seen.threads.map((t) => t.id).sort()).toEqual(['t0', 't1', 't2', 't3', 't4']);
  });

  it('repeated ids are sent and counted once', async () => {
    const seen = mock();
    const messages = await call('gmail_archive', { message_ids: ['m1', 'm1', 'm2'] });
    expect(JSON.parse(messages.text)).toEqual({ modified: 2 });
    expect(seen.batch).toEqual([{ ids: ['m1', 'm2'], addLabelIds: [], removeLabelIds: ['INBOX'] }]);
    const threads = await call('gmail_archive', { thread_ids: ['t1', 't1'] });
    expect(JSON.parse(threads.text)).toEqual({ modified: 1 });
    expect(seen.threads.map((t) => t.id)).toEqual(['t1']);
  });

  it('a label named something else whose id is TRASH is refused after resolution', async () => {
    const seen = mock();
    server.use(
      http.get(`${API}/labels`, () =>
        HttpResponse.json({ labels: [{ id: 'TRASH', name: 'Bin' }] }),
      ),
    );
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ['m1'],
      add: ['bin'],
    });
    expect(isError).toBe(true);
    expect(text).toBe(TRASH_COPY);
    expect(seen.batch).toEqual([]);
  });

  it.each([
    ['both', { message_ids: ['m1'], thread_ids: ['t1'] }],
    ['neither', {}],
    ['empty lists', { message_ids: [] }],
  ])('%s targets refused', async (_l, target) => {
    const seen = mock();
    const { text, isError } = await call('gmail_modify_labels', { ...target, add: ['Label_12'] });
    expect(isError).toBe(true);
    expect(text).toBe(NEITHER);
    expect(seen.batch).toEqual([]);
  });

  it('no labels to change is refused', async () => {
    const seen = mock();
    const { text, isError } = await call('gmail_modify_labels', {
      message_ids: ['m1'],
      add: [],
    });
    expect(isError).toBe(true);
    expect(text).toBe('Give at least one label to add or remove.');
    expect(seen.batch).toEqual([]);
  });
});

describe('gmail_mark_read and gmail_archive', () => {
  it('mark_read false adds UNREAD', async () => {
    const seen = mock();
    await call('gmail_mark_read', { message_ids: ['m1'], read: false });
    expect(seen.batch).toEqual([{ ids: ['m1'], addLabelIds: ['UNREAD'], removeLabelIds: [] }]);
  });

  it('mark_read true removes UNREAD', async () => {
    const seen = mock();
    await call('gmail_mark_read', { thread_ids: ['t1'], read: true });
    expect(seen.threads).toEqual([
      { id: 't1', body: { addLabelIds: [], removeLabelIds: ['UNREAD'] } },
    ]);
  });

  it('archive removes INBOX', async () => {
    const seen = mock();
    const { text } = await call('gmail_archive', { message_ids: ['m1'] });
    expect(JSON.parse(text)).toEqual({ modified: 1 });
    expect(seen.batch).toEqual([{ ids: ['m1'], addLabelIds: [], removeLabelIds: ['INBOX'] }]);
  });

  it('the three tools are modify-level, idempotent, trusted and need no confirm', () => {
    const ctx = { person: { email: 'me@example.com' }, auth: auth() } as unknown as ToolContext;
    const tools = gmailWriteTools(ctx).filter((t) =>
      ['gmail_modify_labels', 'gmail_mark_read', 'gmail_archive'].includes(t.name),
    );
    expect(tools.map((t) => t.name).sort()).toEqual([
      'gmail_archive',
      'gmail_mark_read',
      'gmail_modify_labels',
    ]);
    for (const t of tools) {
      expect(t.level).toBe('modify');
      expect(t.service).toBe('gmail');
      expect(t.untrusted).toBe(false);
      expect(t.annotations).toMatchObject({
        readOnlyHint: false,
        openWorldHint: true,
        idempotentHint: true,
      });
      expect(Object.keys(t.inputSchema)).not.toContain('confirm');
    }
  });
});
