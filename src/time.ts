import { fromZonedTime } from 'date-fns-tz';
import { InvalidInput } from './google/errors.js';

const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/i;

/**
 * Turns ISO 8601 input into something Google accepts. Input with an offset or `Z`
 * passes through; input without one is read in `timeZone`, and a bare date means
 * midnight there.
 */
export function toRfc3339(input: string, timeZone: string): string {
  const fail = (): never => {
    throw new InvalidInput(`Invalid time "${input}"; use ISO 8601.`);
  };
  const match = ISO.exec(input.trim());
  if (!match) return fail();
  const value = input.trim();
  if (match[1]) {
    if (Number.isNaN(Date.parse(value))) fail();
    return value;
  }
  const local = value.includes(' ') || value.includes('T') ? value : `${value}T00:00:00`;
  const date = fromZonedTime(local.replace(' ', 'T'), timeZone);
  if (Number.isNaN(date.getTime())) return fail();
  return date.toISOString();
}
