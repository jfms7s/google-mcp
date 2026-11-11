import type { ToolDefinition } from './mcp/types.js';
import type { Level } from './store/store.js';

export type { Level };

export const LEVELS = ['read', 'modify', 'delete'] as const;

export type Service = 'gmail' | 'calendar' | 'drive';

/** Whether a token at level `have` may use a tool that needs level `need`. */
export function levelCovers(have: Level, need: Level): boolean {
  return LEVELS.indexOf(have) >= LEVELS.indexOf(need);
}

const API = 'https://www.googleapis.com/auth/';

/** Every Google API scope this server asks for (besides openid and email). */
export const SCOPE = {
  gmailReadonly: `${API}gmail.readonly`,
  calendarReadonly: `${API}calendar.readonly`,
  driveReadonly: `${API}drive.readonly`,
  gmailModify: `${API}gmail.modify`,
  gmailCompose: `${API}gmail.compose`,
  calendarEvents: `${API}calendar.events`,
  drive: `${API}drive`,
} as const;

/**
 * What each service needs per level: every group needs at least one granted scope.
 * `delete` has no entries, so delete tokens stay impossible.
 */
export const SERVICE_NEEDS: Record<
  Service,
  Partial<Record<Level, readonly (readonly string[])[]>>
> = {
  gmail: {
    read: [[SCOPE.gmailReadonly, SCOPE.gmailModify]],
    modify: [[SCOPE.gmailModify]],
  },
  calendar: {
    read: [[SCOPE.calendarReadonly]],
    modify: [[SCOPE.calendarReadonly], [SCOPE.calendarEvents]],
  },
  drive: {
    read: [[SCOPE.driveReadonly, SCOPE.drive]],
    modify: [[SCOPE.drive]],
  },
};

export const REQUESTED_SCOPES: readonly string[] = [
  'openid',
  'email',
  SCOPE.gmailReadonly,
  SCOPE.calendarReadonly,
  SCOPE.driveReadonly,
  SCOPE.gmailModify,
  SCOPE.gmailCompose,
  SCOPE.calendarEvents,
  SCOPE.drive,
];

/** Whether the person's granted scopes cover everything `service` needs at `level`. */
export function serviceApproved(scopes: string[], service: Service, level: Level): boolean {
  const groups = SERVICE_NEEDS[service][level];
  return groups !== undefined && groups.every((group) => group.some((s) => scopes.includes(s)));
}

/** Per service, whether read and modify are approved. */
export function approvals(scopes: string[]): Record<Service, { read: boolean; modify: boolean }> {
  const one = (service: Service) => ({
    read: serviceApproved(scopes, service, 'read'),
    modify: serviceApproved(scopes, service, 'modify'),
  });
  return { gmail: one('gmail'), calendar: one('calendar'), drive: one('drive') };
}

/** The highest level a token can be created at given the granted scopes. */
export function maxCreatableLevel(scopes: string[]): Level | undefined {
  const services = Object.keys(SERVICE_NEEDS) as Service[];
  return [...LEVELS]
    .reverse()
    .find((level) => services.some((service) => serviceApproved(scopes, service, level)));
}

/** Drops the tools whose level a token at `level` doesn't cover. */
export function filterByLevel(tools: ToolDefinition[], level: Level): ToolDefinition[] {
  return tools.filter((tool) => levelCovers(level, tool.level));
}
