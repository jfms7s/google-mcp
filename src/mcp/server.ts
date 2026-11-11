import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toolText } from '../render.js';
import type { ToolDefinition } from './types.js';

// Read at runtime rather than imported: package.json sits outside rootDir
// ("src"), so a JSON import would nest the build output under dist/src. The
// relative path resolves from both src/mcp (tests) and dist/mcp (the image).
const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };

export function createServer(
  tools: ToolDefinition[],
  blocked: (tool: ToolDefinition) => string | undefined,
  describeError: (error: unknown) => string,
): McpServer {
  const server = new McpServer({ name: 'google-mcp', version });

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => {
        try {
          const message = blocked(tool);
          if (message !== undefined) {
            return { content: [{ type: 'text' as const, text: message }], isError: true };
          }
          // Rendering is inside the try: a response that cannot be rendered is a tool error, not a crash.
          const text = toolText(await tool.handler(args), tool.untrusted);
          return { content: [{ type: 'text' as const, text }] };
        } catch (error) {
          return {
            content: [{ type: 'text' as const, text: describeError(error) }],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}
