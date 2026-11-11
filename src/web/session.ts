import { sign, verify } from '../crypto/signed.js';

export const SESSION_COOKIE = 'gmcp_session';
export const STATE_COOKIE = 'gmcp_state';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const STATE_TTL_MS = 10 * 60 * 1000;

export type Session = { personId: number; expires: number };

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === '' || name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // A malformed value is as good as absent.
    }
  }
  return out;
}

export function issueSession(personId: number, secret: Buffer, now: number): string {
  return sign(`${personId}.${now + SESSION_TTL_MS}`, secret);
}

export function readSession(
  cookie: string | undefined,
  secret: Buffer,
  now: number,
): Session | undefined {
  if (!cookie) return undefined;
  const value = verify(cookie, secret);
  const match = value && /^(\d+)\.(\d+)$/.exec(value);
  if (!match) return undefined;
  const expires = Number(match[2]);
  if (expires <= now) return undefined;
  return { personId: Number(match[1]), expires };
}

export function csrfToken(session: Session, secret: Buffer): string {
  return sign(`csrf.${session.personId}.${session.expires}`, secret);
}

export function csrfValid(given: unknown, session: Session, secret: Buffer): boolean {
  return (
    typeof given === 'string' &&
    verify(given, secret) === `csrf.${session.personId}.${session.expires}`
  );
}
