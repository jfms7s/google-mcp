#!/usr/bin/env node
import { createApp, startHttp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { GoogleAccess } from './google/oauth.js';
import { openStore } from './store/store.js';
import { buildTools } from './tools.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = openStore(config.dbPath);
  store.allowEmail(config.ownerEmail);

  const google = new GoogleAccess({
    clientId: config.google.clientId,
    clientSecret: config.google.clientSecret,
    redirectUri: `${config.publicUrl.href.replace(/\/$/, '')}/auth/callback`,
    keys: config.encryptionKeys,
  });

  const http = await startHttp(createApp({ store, google, config, buildTools }), config.port);
  console.error(`google-mcp: listening on port ${http.port}`);

  // PID 1 in a container gets no default signal disposition: without these
  // handlers SIGTERM is ignored and every rollout waits out the grace period.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      const forceExit = setTimeout(() => process.exit(0), 5000);
      forceExit.unref();
      void http.close().then(
        () => {
          store.close();
          process.exit(0);
        },
        (error: unknown) => {
          console.error(error);
          process.exit(1);
        },
      );
    });
  }
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`google-mcp: ${error.message}`);
    process.exit(2);
  }
  console.error(`google-mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
