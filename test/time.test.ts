import { describe, expect, it } from 'vitest';
import { toRfc3339 } from '../src/time.js';

describe('toRfc3339', () => {
  it('keeps the instant of offset input, normalised to UTC', () => {
    expect(toRfc3339('2026-11-11T10:00:00Z', 'Europe/Lisbon')).toBe('2026-11-11T10:00:00.000Z');
    expect(toRfc3339('2026-11-11T10:00:00+02:00', 'Europe/Lisbon')).toBe(
      '2026-11-11T08:00:00.000Z',
    );
  });

  it('accepts offsets without a colon or minutes', () => {
    expect(toRfc3339('2026-11-11T10:00:00+0200', 'UTC')).toBe('2026-11-11T08:00:00.000Z');
    expect(toRfc3339('2026-11-11T10:00:00+02', 'UTC')).toBe('2026-11-11T08:00:00.000Z');
    expect(toRfc3339('2026-11-11T10:00:00-0530', 'UTC')).toBe('2026-11-11T15:30:00.000Z');
  });

  it('normalises space separator, missing seconds and lowercase z', () => {
    expect(toRfc3339('2026-11-11 10:00:00Z', 'UTC')).toBe('2026-11-11T10:00:00.000Z');
    expect(toRfc3339('2026-11-11T10:00Z', 'UTC')).toBe('2026-11-11T10:00:00.000Z');
    expect(toRfc3339('2026-11-11T10:00z', 'UTC')).toBe('2026-11-11T10:00:00.000Z');
    expect(toRfc3339('2026-07-15T09:30', 'Europe/Lisbon')).toBe('2026-07-15T08:30:00.000Z');
  });

  it('rejects impossible dates even with an offset', () => {
    expect(() => toRfc3339('2026-02-30T10:00:00Z', 'UTC')).toThrow('Invalid time');
    expect(() => toRfc3339('2026-11-11T25:00:00Z', 'UTC')).toThrow('Invalid time');
  });

  it('caps the echoed input at 80 characters', () => {
    expect(() => toRfc3339('x'.repeat(200), 'UTC')).toThrow(`"${'x'.repeat(80)}…"`);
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
