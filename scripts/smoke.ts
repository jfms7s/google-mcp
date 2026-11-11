// Live smoke test against a running google-mcp. Never part of CI.
// Needs GOOGLE_MCP_URL (the server's base URL) and GOOGLE_MCP_TOKEN (a personal token).
// Prints counts only, never the content of any mail, event or file.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UNTRUSTED_LINE } from '../src/render.js';

type Json = Record<string, unknown>;

const url = process.env.GOOGLE_MCP_URL;
const token = process.env.GOOGLE_MCP_TOKEN;
if (!url || !token) {
  console.error('Set GOOGLE_MCP_URL and GOOGLE_MCP_TOKEN.');
  process.exit(2);
}

const client = new Client({ name: 'google-mcp-smoke', version: '0.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL('/mcp', url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
);

/** Calls one tool and returns its parsed JSON, or undefined if it failed. */
async function call(name: string, args: Json): Promise<Json | undefined> {
  const result = await client.callTool({ name, arguments: args });
  const first = (result.content as { type: string; text?: string }[])[0];
  if (result.isError || first?.type !== 'text' || first.text === undefined) return undefined;
  try {
    return JSON.parse(first.text.replace(`${UNTRUSTED_LINE}\n`, '')) as Json;
  } catch {
    return undefined;
  }
}

const count = (result: Json | undefined, key: string): string => {
  const rows = result?.[key];
  return Array.isArray(rows) ? `${rows.length} ${key}` : 'ERR';
};

const whoami = await call('google_whoami', {});
const approved = (whoami?.approved ?? {}) as Record<string, boolean>;
const lines = [
  `google_whoami          ${
    whoami
      ? `level ${String(whoami.token_level)}, approved: ${
          Object.keys(approved)
            .filter((s) => approved[s])
            .join(', ') || 'none'
        }`
      : 'ERR'
  }`,
  `gmail_search           ${count(await call('gmail_search', { query: 'newer_than:1d', page_size: 1 }), 'messages')}`,
  `calendar_list_events   ${count(await call('calendar_list_events', { page_size: 1 }), 'events')}`,
  `drive_search           ${count(await call('drive_search', { q: 'trashed = false', page_size: 1 }), 'files')}`,
];
for (const line of lines) console.log(line);
await client.close();
process.exit(lines.some((l) => l.endsWith('ERR')) ? 1 : 0);
