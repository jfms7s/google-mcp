import { sign, verify } from '../crypto/signed.js';

export const SESSION_COOKIE = 'gmcp_session';
export const STATE_COOKIE = 'gmcp_state';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const STATE_TTL_MS = 10 * 60 * 1000;

export type Session = { personId: number; sub: string; expires: number };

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

// The Google sub is part of the payload so a reused person id can't inherit a session.
export function issueSession(
  person: { id: number; googleSub: string },
  secret: Buffer,
  now: number,
): string {
  return sign(`${person.id}.${person.googleSub}.${now + SESSION_TTL_MS}`, secret);
}

export function readSession(
  cookie: string | undefined,
  secret: Buffer,
  now: number,
): Session | undefined {
  if (!cookie) return undefined;
  const value = verify(cookie, secret);
  const match = value && /^(\d+)\.([^.]+)\.(\d+)$/.exec(value);
  if (!match) return undefined;
  const expires = Number(match[3]);
  if (expires <= now) return undefined;
  return { personId: Number(match[1]), sub: match[2]!, expires };
}

export function csrfToken(session: Session, secret: Buffer): string {
  return sign(`csrf.${session.personId}.${session.sub}.${session.expires}`, secret);
}

export function csrfValid(given: unknown, session: Session, secret: Buffer): boolean {
  return (
    typeof given === 'string' &&
    verify(given, secret) === `csrf.${session.personId}.${session.sub}.${session.expires}`
  );
}
