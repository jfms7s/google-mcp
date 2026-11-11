import { describe, expect, it } from 'vitest';
import {
  filterByLevel,
  levelCovers,
  LEVELS,
  maxCreatableLevel,
  REQUESTED_SCOPES,
  serviceApproved,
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
    ]);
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
