import { z } from 'zod';

/** The `confirm` input every outward-facing tool takes. */
export const confirmInput = z
  .boolean()
  .optional()
  .describe(
    'Must be true to carry it out; without it the tool only returns a preview of what would go out (long text may be shortened and binary content given only as its size)',
  );

export type Preview = { preview: object; requires: 'confirm: true' };

/**
 * Gates an outward-facing action. When it isn't `needed` it runs at once; otherwise
 * anything but `confirm === true` returns the preview and never calls `run`.
 */
export async function confirmed<T>(args: {
  needed: boolean;
  confirm: boolean | undefined;
  preview: () => object | Promise<object>;
  run: () => Promise<T>;
}): Promise<T | Preview> {
  if (!args.needed || args.confirm === true) return args.run();
  return { preview: await args.preview(), requires: 'confirm: true' };
}
