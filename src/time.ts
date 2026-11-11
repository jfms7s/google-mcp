import { fromZonedTime } from 'date-fns-tz';
import { InvalidInput } from './google/errors.js';

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const MAX_ECHO = 80;

/** Whether the input carries its own offset, so converting it needs no time zone. */
export function hasOffset(input: string): boolean {
  const match = ISO.exec(input.trim());
  return Boolean(match?.[7]);
}

/**
 * Turns ISO 8601 input into a UTC ISO string Google accepts. Input with an offset
 * or `Z` keeps its instant; input without one is read in `timeZone`, and a bare
 * date means midnight there. Impossible dates and times are rejected.
 */
export function toRfc3339(input: string, timeZone: string): string {
  const shown = input.length > MAX_ECHO ? `${input.slice(0, MAX_ECHO)}…` : input;
  const fail = (): never => {
    throw new InvalidInput(`Invalid time "${shown}"; use ISO 8601.`);
  };
  const match = ISO.exec(input.trim());
  if (!match) return fail();
  const [, y, mo, d, hh = '00', mi = '00', ss = '00', off] = match;
  const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (day.getUTCMonth() !== Number(mo) - 1 || day.getUTCDate() !== Number(d)) return fail();
  if (Number(hh) > 23 || Number(mi) > 59 || Number(ss.split('.')[0]) > 59) return fail();
  const local = `${y}-${mo}-${d}T${hh}:${mi}:${ss.includes('.') || ss.length > 2 ? ss : ss.padStart(2, '0')}`;
  let date: Date;
  if (off) {
    const digits = off.toUpperCase() === 'Z' ? '' : off.replace(':', '');
    const normalised =
      digits === '' ? 'Z' : `${digits.slice(0, 3)}:${digits.length > 3 ? digits.slice(3) : '00'}`;
    date = new Date(`${local}${normalised}`);
  } else {
    date = fromZonedTime(local, timeZone);
  }
  if (Number.isNaN(date.getTime())) return fail();
  return date.toISOString();
}
