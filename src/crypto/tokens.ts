import { createHash, randomBytes } from 'node:crypto';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newPersonalToken(): { token: string; hash: string } {
  const token = `gmcp_${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashToken(token) };
}
