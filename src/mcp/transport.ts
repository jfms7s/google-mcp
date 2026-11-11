import { performance } from 'node:perf_hooks';
import type { Server } from 'node:http';
import { OAuth2Client } from 'google-auth-library';
import express from 'express';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { filterByLevel, levelCovers, serviceApproved } from '../access.js';
import type { Config } from '../config.js';
import { hashToken } from '../crypto/tokens.js';
import { SealError } from '../crypto/seal.js';
import { approveCopy, describeError, isReauth, levelCopy, reauthCopy } from '../google/errors.js';
import type { GoogleAccess } from '../google/oauth.js';
import type { Person, Store, TokenRow } from '../store/store.js';
import type { ToolFactory } from '../tools.js';
import { createServer } from './server.js';

export type McpDeps = {
  store: Store;
  google: Pick<GoogleAccess, 'clientFor' | 'drop'>;
  config: Pick<Config, 'publicUrl'>;
  buildTools: ToolFactory;
  log: (line: string) => void;
};

const BODY_LIMIT = '8mb';

const rpcError = (code: number, message: string) => ({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});

/** Body-parser errors (they carry a `type`) become JSON-RPC errors; anything else stays generic. */
export const bodyErrorToJsonRpc: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error);
  const type = (error as { type?: unknown } | null)?.type;
  if (type === 'entity.too.large')
    res.status(413).json(rpcError(-32000, 'Request body too large.'));
  else if (typeof type === 'string') res.status(400).json(rpcError(-32700, 'Parse error.'));
  else res.status(500).json(rpcError(-32603, 'Internal error.'));
};

function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer\s+(.+)$/i.exec(header?.trim() ?? '')?.[1];
}

/** Whether the body is a single JSON-RPC `tools/call` message. */
export function isToolCall(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    (body as { method?: unknown }).method === 'tools/call'
  );
}

/** The tool a JSON-RPC body calls, `list` for tools/list, or `other`. Never its arguments. */
function toolLabel(body: unknown): string {
  const message = (Array.isArray(body) ? body[0] : body) as
    { method?: unknown; params?: { name?: unknown } } | null | undefined;
  if (message?.method === 'tools/list') return 'list';
  if (message?.method === 'tools/call' && typeof message.params?.name === 'string') {
    return message.params.name.replace(/[^\w.-]/g, '_').slice(0, 64);
  }
  return 'other';
}

export function mcpRouter(deps: McpDeps): express.Router {
  const { store, google, config, log } = deps;
  const router = express.Router();

  // Runs before the body is parsed, so an unauthenticated caller can't make us read 8 MB.
  const authenticate = (req: Request, res: Response, next: NextFunction): void => {
    const raw = bearerToken(req.headers.authorization);
    const found = raw === undefined ? undefined : store.findActiveToken(hashToken(raw));
    if (!found) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    res.locals['found'] = found;
    res.locals['started'] = performance.now();
    next();
  };

  const handle = async (req: Request, res: Response): Promise<void> => {
    const started = res.locals['started'] as number;
    const { token, person } = res.locals['found'] as { token: TokenRow; person: Person };
    store.touch(token.id);

    const label = toolLabel(req.body);
    let failed = false;
    const live: { server?: McpServer; transport?: StreamableHTTPServerTransport } = {};
    let gone = false;
    res.on('close', () => {
      gone = true;
      void live.transport?.close();
      void live.server?.close();
      log(
        `google-mcp: person=${person.id} tool=${label} outcome=${failed || res.statusCode >= 400 ? 'error' : 'ok'} ms=${Math.round(performance.now() - started)}`,
      );
    });

    try {
      // A grant that can't be unsealed must not take the whole account down: listing
      // tools and whoami still work, everything else says to sign in again.
      let sealBroken = false;
      let auth: OAuth2Client;
      try {
        auth = google.clientFor(person);
      } catch (error) {
        if (!(error instanceof SealError)) throw error;
        sealBroken = true;
        auth = new OAuth2Client();
      }
      const built = deps.buildTools({ person, token, auth, publicUrl: config.publicUrl });
      // A call gets every tool so one above the token's level is refused with the level
      // copy rather than "unknown tool"; anything else (tools/list) sees only what it may use.
      const tools = isToolCall(req.body) ? built : filterByLevel(built, token.level);
      const server = (live.server = createServer(
        tools,
        (tool) => {
          let message: string | undefined;
          if (!levelCovers(token.level, tool.level)) message = levelCopy(token.level, tool.level);
          else if (tool.service !== 'account') {
            if (sealBroken) message = reauthCopy(config.publicUrl);
            else if (!serviceApproved(person.scopes, tool.service, tool.level)) {
              message = approveCopy(config.publicUrl);
            }
          }
          if (message !== undefined) failed = true;
          return message;
        },
        (error) => {
          failed = true;
          if (isReauth(error)) google.drop(person.id);
          return describeError(error, config.publicUrl);
        },
      ));
      if (gone) return;
      const transport = (live.transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      }));
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      failed = true;
      // Message only: the error object and request may carry the bearer.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`google-mcp: request failed: ${message}`);
      if (!res.headersSent) res.status(500).json(rpcError(-32603, 'Internal error.'));
    }
  };

  router.post('/mcp', authenticate, express.json({ limit: BODY_LIMIT }), (req, res) => {
    void handle(req, res);
  });

  // Stateless: nothing to stream to (GET) or end (DELETE).
  router.all('/mcp', (_req, res) => {
    res.status(405).set('Allow', 'POST').json(rpcError(-32000, 'Method not allowed.'));
  });

  router.use('/mcp', bodyErrorToJsonRpc);
  return router;
}

export type HttpHandle = { port: number; close(): Promise<void> };

export async function startHttp(app: express.Express, port: number): Promise<HttpHandle> {
  const listener: Server = app.listen(port);
  await new Promise<void>((resolve, reject) => {
    listener.once('listening', resolve);
    listener.once('error', reject);
  });
  const addr = listener.address();
  return {
    port: typeof addr === 'object' && addr !== null ? addr.port : port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        listener.close((error) => (error ? reject(error) : resolve()));
        listener.closeIdleConnections();
      }),
  };
}
