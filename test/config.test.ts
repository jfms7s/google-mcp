import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const b64 = (n: number) => randomBytes(n).toString('base64');

function baseEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    GOOGLE_MCP_PUBLIC_URL: 'https://google-mcp.example.com',
    GOOGLE_MCP_OWNER_EMAIL: 'Owner@Example.com',
    GOOGLE_CLIENT_ID: 'client-id',
    GOOGLE_CLIENT_SECRET: 'client-secret',
    GOOGLE_MCP_ENCRYPTION_KEYS: `k1:${b64(32)},k0:${b64(32)}`,
    GOOGLE_MCP_SESSION_SECRET: b64(32),
    ...overrides,
  };
}

describe('loadConfig', () => {
  it('loads a full env', () => {
    const k1 = randomBytes(32);
    const k0 = randomBytes(32);
    const secret = randomBytes(48);
    const cfg = loadConfig(
      baseEnv({
        GOOGLE_MCP_PORT: '8080',
        GOOGLE_MCP_PUBLIC_URL: 'https://google-mcp.example.com/',
        GOOGLE_MCP_ENCRYPTION_KEYS: `k1:${k1.toString('base64')},k0:${k0.toString('base64')}`,
        GOOGLE_MCP_SESSION_SECRET: secret.toString('base64'),
        GOOGLE_MCP_DB_PATH: '/tmp/x.db',
      }),
    );
    expect(cfg.port).toBe(8080);
    expect(cfg.publicUrl).toBeInstanceOf(URL);
    expect(cfg.publicUrl.href).toBe('https://google-mcp.example.com/');
    expect(cfg.ownerEmail).toBe('owner@example.com');
    expect(cfg.google).toEqual({ clientId: 'client-id', clientSecret: 'client-secret' });
    expect(cfg.encryptionKeys.active).toBe('k1');
    expect([...cfg.encryptionKeys.keys.keys()]).toEqual(['k1', 'k0']);
    expect(cfg.encryptionKeys.keys.get('k1')?.equals(k1)).toBe(true);
    expect(cfg.encryptionKeys.keys.get('k0')?.equals(k0)).toBe(true);
    expect(cfg.sessionSecret.equals(secret)).toBe(true);
    expect(cfg.dbPath).toBe('/tmp/x.db');
  });

  it('applies defaults for port and db path', () => {
    const cfg = loadConfig(baseEnv());
    expect(cfg.port).toBe(3000);
    expect(cfg.dbPath).toBe('/data/google-mcp.db');
  });

  it('rejects http public URL unless localhost', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_PUBLIC_URL: 'http://example.com' }))).toThrow(
      ConfigError,
    );
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_PUBLIC_URL: 'http://example.com' }))).toThrow(
      /GOOGLE_MCP_PUBLIC_URL/,
    );
    expect(
      loadConfig(baseEnv({ GOOGLE_MCP_PUBLIC_URL: 'http://localhost:3000' })).publicUrl.hostname,
    ).toBe('localhost');
  });

  it("rejects a key that isn't 32 bytes", () => {
    const short = b64(16);
    let message = '';
    try {
      loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: `k1:${b64(32)},bad:${short}` }));
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toContain('bad');
    expect(message).toContain('GOOGLE_MCP_ENCRYPTION_KEYS');
    expect(message).not.toContain(short);
  });

  it('rejects an invalid key id', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: `K_1:${b64(32)}` }))).toThrow(
      ConfigError,
    );
  });

  it('rejects missing GOOGLE_CLIENT_SECRET', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_CLIENT_SECRET: undefined }))).toThrow(ConfigError);
    expect(() => loadConfig(baseEnv({ GOOGLE_CLIENT_SECRET: undefined }))).toThrow(
      /GOOGLE_CLIENT_SECRET/,
    );
  });

  it('rejects a session secret under 32 bytes', () => {
    const short = b64(16);
    let message = '';
    try {
      loadConfig(baseEnv({ GOOGLE_MCP_SESSION_SECRET: short }));
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toContain('GOOGLE_MCP_SESSION_SECRET');
    expect(message).not.toContain(short);
  });

  it.each(['0', '65536', '1.5', 'abc', '-1', '1e2x'])('rejects port %s', (port) => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_PORT: port }))).toThrow(
      'GOOGLE_MCP_PORT must be an integer from 1 to 65535',
    );
  });

  it('accepts the port bounds and treats an empty port as the default', () => {
    expect(loadConfig(baseEnv({ GOOGLE_MCP_PORT: '1' })).port).toBe(1);
    expect(loadConfig(baseEnv({ GOOGLE_MCP_PORT: '65535' })).port).toBe(65535);
    expect(loadConfig(baseEnv({ GOOGLE_MCP_PORT: '' })).port).toBe(3000);
  });

  it('rejects a non-http scheme even on localhost, and a non-URL', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_PUBLIC_URL: 'ftp://localhost' }))).toThrow(
      /must use https/,
    );
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_PUBLIC_URL: 'not a url' }))).toThrow(
      /must be an absolute URL/,
    );
  });

  it('rejects a key entry without a colon', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: b64(32) }))).toThrow(
      /entries must look like id:base64/,
    );
  });

  it('rejects a short key entry without a colon as malformed, not as a bad key', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: 'k1' }))).toThrow(
      /entries must look like id:base64/,
    );
  });

  it('rejects a duplicate key id', () => {
    expect(() =>
      loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: `k1:${b64(32)},k1:${b64(32)}` })),
    ).toThrow('GOOGLE_MCP_ENCRYPTION_KEYS has key id "k1" twice');
  });

  it('rejects a key that is not base64', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: 'k1:not base64!' }))).toThrow(
      /key "k1" must be base64/,
    );
  });

  it('trims spaces around key ids and key values', () => {
    const k1 = randomBytes(32);
    const cfg = loadConfig(
      baseEnv({ GOOGLE_MCP_ENCRYPTION_KEYS: ` k1 : ${k1.toString('base64')} ` }),
    );
    expect(cfg.encryptionKeys.active).toBe('k1');
    expect(cfg.encryptionKeys.keys.get('k1')?.equals(k1)).toBe(true);
  });

  it('accepts a session secret of exactly 32 bytes and rejects 31', () => {
    expect(loadConfig(baseEnv({ GOOGLE_MCP_SESSION_SECRET: b64(32) })).sessionSecret).toHaveLength(
      32,
    );
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_SESSION_SECRET: b64(31) }))).toThrow(
      /at least 32 bytes/,
    );
  });

  it('rejects a session secret that is not base64 and trims a padded one', () => {
    expect(() => loadConfig(baseEnv({ GOOGLE_MCP_SESSION_SECRET: '***' }))).toThrow(
      /GOOGLE_MCP_SESSION_SECRET must be base64/,
    );
    const secret = randomBytes(32);
    const cfg = loadConfig(
      baseEnv({ GOOGLE_MCP_SESSION_SECRET: ` ${secret.toString('base64')} ` }),
    );
    expect(cfg.sessionSecret.equals(secret)).toBe(true);
  });

  it('trims and lowercases the owner email', () => {
    expect(loadConfig(baseEnv({ GOOGLE_MCP_OWNER_EMAIL: '  Me@Example.COM ' })).ownerEmail).toBe(
      'me@example.com',
    );
  });
});
