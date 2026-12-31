import { describe, expect, it, vi } from 'vitest';
import { confirmed, confirmInput } from '../src/confirm.js';

const PREVIEW = { to: ['a@example.com'], subject: 'Hi' };

function gate(needed: boolean, confirm: unknown) {
  const run = vi.fn(async () => ({ sent: true }));
  const result = confirmed({
    needed,
    confirm: confirm as boolean | undefined,
    preview: () => PREVIEW,
    run,
  });
  return { run, result };
}

describe('confirmed', () => {
  it('needed=false runs', async () => {
    const { run, result } = gate(false, undefined);
    expect(await result).toEqual({ sent: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['undefined', undefined],
    ['false', false],
    ['"true"', 'true'],
  ])('confirm %s returns preview and run not called', async (_label, confirm) => {
    const { run, result } = gate(true, confirm);
    expect(await result).toEqual({ preview: PREVIEW, requires: 'confirm: true' });
    expect(run).not.toHaveBeenCalled();
  });

  it('confirm true runs and returns run result', async () => {
    const { run, result } = gate(true, true);
    expect(await result).toEqual({ sent: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('awaits an async preview', async () => {
    const run = vi.fn(async () => 1);
    const result = await confirmed({
      needed: true,
      confirm: undefined,
      preview: async () => PREVIEW,
      run,
    });
    expect(result).toEqual({ preview: PREVIEW, requires: 'confirm: true' });
  });
});

describe('confirmInput', () => {
  it('accepts true, false and omitted, and rejects a string', () => {
    expect(confirmInput.safeParse(true).success).toBe(true);
    expect(confirmInput.safeParse(false).success).toBe(true);
    expect(confirmInput.safeParse(undefined).success).toBe(true);
    expect(confirmInput.safeParse('true').success).toBe(false);
  });

  it('carries the description', () => {
    expect(confirmInput.description).toBe(
      'Must be true to carry it out; without it the tool only returns a preview of what would go out (long text may be shortened and binary content given only as its size)',
    );
  });
});
