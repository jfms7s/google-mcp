import { describe, expect, it } from 'vitest';
import {
  filterByLevel,
  levelCovers,
  LEVELS,
  maxCreatableLevel,
  REQUESTED_SCOPES,
  SCOPE,
  serviceApproved,
  approvals,
} from '../src/access.js';
import { defineTool } from '../src/mcp/types.js';

const READ = 'https://www.googleapis.com/auth/gmail.readonly';

describe('access', () => {
  it('REQUESTED_SCOPES equals the exact Global Constraints list', () => {
    expect(REQUESTED_SCOPES).toEqual([
      'openid',
      'email',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/drive',
    ]);
  });

  it('gmail.modify alone approves gmail read and modify', () => {
    const scopes = [SCOPE.gmailModify];
    expect(serviceApproved(scopes, 'gmail', 'read')).toBe(true);
    expect(serviceApproved(scopes, 'gmail', 'modify')).toBe(true);
  });

  it('drive alone approves drive read and modify', () => {
    const scopes = [SCOPE.drive];
    expect(serviceApproved(scopes, 'drive', 'read')).toBe(true);
    expect(serviceApproved(scopes, 'drive', 'modify')).toBe(true);
  });

  it('calendar.events without calendar.readonly approves neither calendar level', () => {
    const scopes = [SCOPE.calendarEvents];
    expect(serviceApproved(scopes, 'calendar', 'read')).toBe(false);
    expect(serviceApproved(scopes, 'calendar', 'modify')).toBe(false);
  });

  it('phase 1 grant: read approved, modify not, maxCreatableLevel read', () => {
    const scopes = [
      'openid',
      'email',
      SCOPE.gmailReadonly,
      SCOPE.calendarReadonly,
      SCOPE.driveReadonly,
    ];
    expect(approvals(scopes)).toEqual({
      gmail: { read: true, modify: false },
      calendar: { read: true, modify: false },
      drive: { read: true, modify: false },
    });
    expect(maxCreatableLevel(scopes)).toBe('read');
  });

  it('full phase 2 grant: maxCreatableLevel modify, never delete', () => {
    const scopes = [...REQUESTED_SCOPES];
    expect(approvals(scopes)).toEqual({
      gmail: { read: true, modify: true },
      calendar: { read: true, modify: true },
      drive: { read: true, modify: true },
    });
    expect(maxCreatableLevel(scopes)).toBe('modify');
    expect(serviceApproved(scopes, 'gmail', 'delete')).toBe(false);
  });

  it('levelCovers matrix', () => {
    const expected = {
      read: [true, false, false],
      modify: [true, true, false],
      delete: [true, true, true],
    };
    for (const have of LEVELS) {
      LEVELS.forEach((need, i) => {
        expect(levelCovers(have, need), `${have} vs ${need}`).toBe(expected[have][i]);
      });
    }
  });

  it('serviceApproved false when the drive scope is missing', () => {
    const scopes = ['openid', 'email', READ];
    expect(serviceApproved(scopes, 'gmail', 'read')).toBe(true);
    expect(serviceApproved(scopes, 'drive', 'read')).toBe(false);
    expect(serviceApproved(scopes, 'drive', 'modify')).toBe(false);
  });

  it('maxCreatableLevel undefined with only openid email', () => {
    expect(maxCreatableLevel(['openid', 'email'])).toBeUndefined();
    expect(maxCreatableLevel(['openid', 'email', READ])).toBe('read');
  });

  it('filterByLevel(read) hides modify tools', () => {
    const make = (name: string, level: 'read' | 'modify' | 'delete') =>
      defineTool({
        name,
        description: name,
        inputSchema: {},
        annotations: {},
        service: 'gmail',
        level,
        untrusted: false,
        handler: async () => ({}),
      });
    const tools = [make('a', 'read'), make('b', 'modify'), make('c', 'delete')];
    expect(filterByLevel(tools, 'read').map((t) => t.name)).toEqual(['a']);
    expect(filterByLevel(tools, 'modify').map((t) => t.name)).toEqual(['a', 'b']);
  });
});
