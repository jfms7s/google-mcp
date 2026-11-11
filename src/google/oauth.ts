import { OAuth2Client } from 'google-auth-library';
import type { Keyring } from '../config.js';
import { REQUESTED_SCOPES } from '../access.js';
import { unseal } from '../crypto/seal.js';
import type { Person } from '../store/store.js';

export class NoRefreshToken extends Error {
  constructor() {
    super('Google returned no refresh token');
    this.name = 'NoRefreshToken';
  }
}

export type GoogleAccessOptions = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  keys: Keyring;
  now?: () => number;
};

export type Exchanged = {
  refreshToken: string;
  sub: string;
  email: string;
  emailVerified: boolean;
  scopes: string[];
};

/**
 * Retries for every request the clients make, including the Google API clients
 * built on them: 3 retries, exponential back-off, on 429 and 5xx.
 */
export const GOOGLE_RETRY = {
  retry: true,
  retryConfig: {
    retry: 3,
    retryDelayMultiplier: 2,
    statusCodesToRetry: [
      [429, 429],
      [500, 599],
    ],
    // Safe methods only: a re-sent write could act twice.
    httpMethodsToRetry: ['GET', 'HEAD', 'OPTIONS'],
  },
};

type RedactableResponse = {
  status?: number;
  statusText?: string;
  data?: unknown;
  config?: RedactableConfig;
};
type Redactable = { config?: RedactableConfig; response?: RedactableResponse };
type RedactableConfig = { data?: unknown; body?: unknown; headers?: unknown; url?: URL | string };

function scrub(config: RedactableConfig | undefined): void {
  if (!config) return;
  // Form bodies carry refresh tokens and authorization codes.
  delete config.data;
  delete config.body;
  // Authorization headers carry access tokens.
  delete config.headers;
  // Query strings carry search text and tokens.
  if (config.url instanceof URL) {
    config.url.search = '';
    config.url.hash = '';
  } else if (typeof config.url === 'string') {
    config.url = config.url.split(/[?#]/)[0]!;
  }
}

/**
 * gaxios's default redactor misses refresh tokens, codes and query text, and a
 * raw error is easy to log by accident. Runs on the final error only, after retries.
 */
export function redactGoogleError<T>(error: T): T {
  const e = error as Redactable;
  scrub(e.config);
  if (e.response) {
    scrub(e.response.config);
    // The fetch Response keeps the full request URL in its internals, so keep only
    // what describeError needs.
    const { status, statusText, data, config } = e.response;
    e.response = { status, statusText, data, config };
  }
  return error;
}

// Decrypted refresh tokens stay in memory only while someone is using them.
const IDLE_EVICT_MS = 60 * 60 * 1000;

type Cached = { client: OAuth2Client; sealed: string; lastUsed: number };

export class GoogleAccess {
  readonly #opts: GoogleAccessOptions;
  readonly #now: () => number;
  readonly #cache = new Map<number, Cached>();

  constructor(opts: GoogleAccessOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
  }

  #newClient(): OAuth2Client {
    return new OAuth2Client({
      clientId: this.#opts.clientId,
      clientSecret: this.#opts.clientSecret,
      redirectUri: this.#opts.redirectUri,
      transporterOptions: { ...structuredClone(GOOGLE_RETRY), errorRedactor: redactGoogleError },
    });
  }

  authUrl(state: string): string {
    return this.#newClient().generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: [...REQUESTED_SCOPES],
      state,
    });
  }

  async exchange(code: string): Promise<Exchanged> {
    const client = this.#newClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) throw new NoRefreshToken();
    if (!tokens.id_token) throw new Error('Google returned no ID token');
    let payload;
    try {
      const ticket = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: this.#opts.clientId,
      });
      payload = ticket.getPayload();
    } catch {
      // The library's messages embed the token; ours must not.
      throw new Error('Google ID token verification failed');
    }
    if (!payload?.sub || !payload.email) throw new Error('Google ID token lacks sub or email');
    return {
      refreshToken: tokens.refresh_token,
      sub: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified === true,
      scopes: (tokens.scope ?? '').split(' ').filter((s) => s !== ''),
    };
  }

  async revoke(refreshToken: string): Promise<void> {
    try {
      await this.#newClient().revokeToken(refreshToken);
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      // 400 means Google already considers it revoked.
      if (status === 400) return;
      // The request URL carries the token, so the library's error must not escape.
      throw new Error(`Google token revocation failed${status ? ` with status ${status}` : ''}`);
    }
  }

  clientFor(person: Person): OAuth2Client {
    const now = this.#now();
    for (const [id, entry] of this.#cache) {
      if (now - entry.lastUsed > IDLE_EVICT_MS) this.#cache.delete(id);
    }
    const hit = this.#cache.get(person.id);
    if (hit && hit.sealed === person.sealedRefreshToken) {
      hit.lastUsed = now;
      return hit.client;
    }
    const refreshToken = unseal(
      person.sealedRefreshToken,
      `person:${person.googleSub}`,
      this.#opts.keys,
    );
    const client = this.#newClient();
    client.setCredentials({ refresh_token: refreshToken });
    this.#cache.set(person.id, { client, sealed: person.sealedRefreshToken, lastUsed: now });
    return client;
  }

  drop(personId: number): void {
    this.#cache.delete(personId);
  }
}
