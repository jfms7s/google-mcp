// Drives tools through the MCP SDK, the path production uses: the SDK parses
// the raw zod shape before a handler sees anything.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../../src/mcp/server.js';

/** An MCP client connected in memory to a server built from the given arguments. */
export async function connect(...args: Parameters<typeof createServer>): Promise<Client> {
  const server = createServer(...args);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([client.connect(ct), server.connect(st)]);
  return client;
}
