import express from 'express';
import type { Config } from './config.js';
import type { GoogleAccess } from './google/oauth.js';
import { mcpRouter, startHttp } from './mcp/transport.js';
import type { Store } from './store/store.js';
import type { ToolFactory } from './tools.js';
import { webRouter } from './web/routes.js';

export { startHttp };

export type AppDeps = {
  store: Store;
  google: Pick<GoogleAccess, 'authUrl' | 'exchange' | 'revoke' | 'drop' | 'clientFor'>;
  config: Config;
  buildTools: ToolFactory;
  log?: (line: string) => void;
};

export function createApp(deps: AppDeps): express.Express {
  const { store, google, config } = deps;
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Before everything, contentless: a probe cannot present a token.
  app.get('/healthz', (_req, res) => {
    res.type('text/plain').send('ok');
  });

  app.use(
    mcpRouter({
      store,
      google,
      config,
      buildTools: deps.buildTools,
      log: deps.log ?? ((line) => console.error(line)),
    }),
  );

  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use(
    webRouter({
      store,
      google,
      keys: config.encryptionKeys,
      sessionSecret: config.sessionSecret,
      publicUrl: config.publicUrl,
      ownerEmail: config.ownerEmail,
    }),
  );
  return app;
}
