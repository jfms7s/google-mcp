import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (value: string, secret: Buffer) => createHmac('sha256', secret).update(value).digest();

export function sign(value: string, secret: Buffer): string {
  return `${value}.${mac(value, secret).toString('base64url')}`;
}

export function verify(signed: string, secret: Buffer): string | undefined {
  const dot = signed.lastIndexOf('.');
  if (dot < 0) return undefined;
  const value = signed.slice(0, dot);
  const given = Buffer.from(signed.slice(dot + 1), 'base64url');
  const expected = mac(value, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  return value;
}
