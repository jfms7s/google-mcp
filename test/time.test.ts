import { describe, expect, it } from 'vitest';
import { toRfc3339 } from '../src/time.js';

describe('toRfc3339', () => {
  it('keeps offsets', () => {
    expect(toRfc3339('2026-11-11T10:00:00Z', 'Europe/Lisbon')).toBe('2026-11-11T10:00:00Z');
    expect(toRfc3339('2026-11-11T10:00:00+02:00', 'Europe/Lisbon')).toBe(
      '2026-11-11T10:00:00+02:00',
    );
  });

  it('reads offsetless input in Europe/Lisbon (WET and WEST dates)', () => {
    expect(toRfc3339('2026-01-15T09:30:00', 'Europe/Lisbon')).toBe('2026-01-15T09:30:00.000Z');
    expect(toRfc3339('2026-07-15T09:30:00', 'Europe/Lisbon')).toBe('2026-07-15T08:30:00.000Z');
  });

  it('reads a date alone as midnight in the zone', () => {
    expect(toRfc3339('2026-07-15', 'Europe/Lisbon')).toBe('2026-07-14T23:00:00.000Z');
  });

  it('rejects "next tuesday"', () => {
    expect(() => toRfc3339('next tuesday', 'Europe/Lisbon')).toThrow(
      'Invalid time "next tuesday"; use ISO 8601.',
    );
  });

  it('rejects impossible dates', () => {
    expect(() => toRfc3339('2026-13-45', 'Europe/Lisbon')).toThrow('Invalid time');
  });
});
