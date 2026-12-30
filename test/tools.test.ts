import { describe, expect, it } from 'vitest';
import { LEVELS } from '../src/access.js';
import { buildTools, type ToolContext } from '../src/tools.js';
import type { Person, TokenRow } from '../src/store/store.js';

const ctx: ToolContext = {
  person: { id: 1, email: 'a@example.com', scopes: [] } as unknown as Person,
  token: { id: 1, personId: 1, name: 't', level: 'modify' } as TokenRow,
  auth: {} as ToolContext['auth'],
  publicUrl: new URL('https://mcp.example.com/'),
};
const tools = buildTools(ctx);

/** The tools whose action reaches other people, and so take `confirm`. */
const OUTWARD = [
  'calendar_create_event',
  'calendar_respond_event',
  'calendar_update_event',
  'drive_create_folder',
  'drive_move',
  'drive_rename',
  'drive_update_content',
  'drive_upload',
  'gmail_forward',
  'gmail_reply',
  'gmail_send',
  'gmail_send_draft',
];

describe('tool registry', () => {
  it('has unique names with a known prefix', () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^(google|gmail|calendar|drive)_/);
  });

  it('marks every read tool read-only and gives every other tool a write level', () => {
    for (const tool of tools) {
      if (tool.level === 'read') {
        expect(tool.annotations.readOnlyHint, tool.name).toBe(true);
      } else {
        expect(LEVELS.indexOf(tool.level), tool.name).toBeGreaterThanOrEqual(
          LEVELS.indexOf('modify'),
        );
        expect(tool.annotations.readOnlyHint, tool.name).toBe(false);
      }
    }
  });

  it('gives exactly the outward tools a confirm input', () => {
    const withConfirm = tools.filter((t) => 'confirm' in t.inputSchema).map((t) => t.name);
    expect(withConfirm.sort()).toEqual(OUTWARD);
  });

  it('flags exactly the content-replacing tools destructive', () => {
    const destructive = tools.filter((t) => t.annotations.destructiveHint).map((t) => t.name);
    expect(destructive.sort()).toEqual(['drive_update_content', 'gmail_update_draft']);
  });

  it('flags the label, read-state, archive, rename and move tools idempotent', () => {
    for (const name of [
      'gmail_modify_labels',
      'gmail_mark_read',
      'gmail_archive',
      'drive_rename',
      'drive_move',
    ]) {
      expect(tools.find((t) => t.name === name)?.annotations.idempotentHint, name).toBe(true);
    }
  });

  it('has no tool that deletes or trashes', () => {
    for (const tool of tools) expect(tool.name).not.toMatch(/delete|trash/);
  });
});
