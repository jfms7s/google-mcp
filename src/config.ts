import { z } from 'zod';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export type Keyring = { active: string; keys: Map<string, Buffer> };

export type Config = {
  port: number;
  publicUrl: URL;
  ownerEmail: string;
  google: { clientId: string; clientSecret: string };
  encryptionKeys: Keyring;
  sessionSecret: Buffer;
  dbPath: string;
};

const KEY_ID = /^[a-z0-9]{1,16}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64(value: string): Buffer | undefined {
  return BASE64.test(value) ? Buffer.from(value, 'base64') : undefined;
}

// Every message below names the variable (and, for keys, the key id) and never
// the value: config errors end up in logs.
const required = (name: string) =>
  z.string({ error: `${name} is required` }).min(1, `${name} is required`);

const port = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v === '') return 3000;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      ctx.addIssue({
        code: 'custom',
        message: 'GOOGLE_MCP_PORT must be an integer from 1 to 65535',
      });
      return z.NEVER;
    }
    return n;
  });

const publicUrl = required('GOOGLE_MCP_PUBLIC_URL').transform((v, ctx) => {
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'GOOGLE_MCP_PUBLIC_URL must be an absolute URL' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')) {
    ctx.addIssue({
      code: 'custom',
      message: 'GOOGLE_MCP_PUBLIC_URL must use https (http is only allowed for localhost)',
    });
    return z.NEVER;
  }
  return url;
});

const ownerEmail = required('GOOGLE_MCP_OWNER_EMAIL').transform((v) => v.trim().toLowerCase());

const encryptionKeys = required('GOOGLE_MCP_ENCRYPTION_KEYS').transform((v, ctx): Keyring => {
  const keys = new Map<string, Buffer>();
  let active = '';
  for (const entry of v.split(',')) {
    const sep = entry.indexOf(':');
    const id = sep === -1 ? '' : entry.slice(0, sep).trim();
    if (!KEY_ID.test(id)) {
      ctx.addIssue({
        code: 'custom',
        message:
          'GOOGLE_MCP_ENCRYPTION_KEYS entries must look like id:base64 with id matching [a-z0-9]{1,16}',
      });
      return z.NEVER;
    }
    if (keys.has(id)) {
      ctx.addIssue({
        code: 'custom',
        message: `GOOGLE_MCP_ENCRYPTION_KEYS has key id "${id}" twice`,
      });
      return z.NEVER;
    }
    const key = decodeBase64(entry.slice(sep + 1).trim());
    if (key?.length !== 32) {
      ctx.addIssue({
        code: 'custom',
        message: `GOOGLE_MCP_ENCRYPTION_KEYS key "${id}" must be base64 that decodes to 32 bytes`,
      });
      return z.NEVER;
    }
    if (keys.size === 0) active = id;
    keys.set(id, key);
  }
  return { active, keys };
});

const sessionSecret = required('GOOGLE_MCP_SESSION_SECRET').transform((v, ctx) => {
  const secret = decodeBase64(v.trim());
  if (!secret || secret.length < 32) {
    ctx.addIssue({
      code: 'custom',
      message: 'GOOGLE_MCP_SESSION_SECRET must be base64 that decodes to at least 32 bytes',
    });
    return z.NEVER;
  }
  return secret;
});

const schema = z.object({
  GOOGLE_MCP_PORT: port,
  GOOGLE_MCP_PUBLIC_URL: publicUrl,
  GOOGLE_MCP_OWNER_EMAIL: ownerEmail,
  GOOGLE_CLIENT_ID: required('GOOGLE_CLIENT_ID'),
  GOOGLE_CLIENT_SECRET: required('GOOGLE_CLIENT_SECRET'),
  GOOGLE_MCP_ENCRYPTION_KEYS: encryptionKeys,
  GOOGLE_MCP_SESSION_SECRET: sessionSecret,
  GOOGLE_MCP_DB_PATH: z.string().min(1).default('/data/google-mcp.db'),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid configuration: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  const e = parsed.data;
  return {
    port: e.GOOGLE_MCP_PORT,
    publicUrl: e.GOOGLE_MCP_PUBLIC_URL,
    ownerEmail: e.GOOGLE_MCP_OWNER_EMAIL,
    google: { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET },
    encryptionKeys: e.GOOGLE_MCP_ENCRYPTION_KEYS,
    sessionSecret: e.GOOGLE_MCP_SESSION_SECRET,
    dbPath: e.GOOGLE_MCP_DB_PATH,
  };
}
