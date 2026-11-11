import type { ToolDefinition } from './mcp/types.js';
import type { Level } from './store/store.js';

export type { Level };

export const LEVELS = ['read', 'modify', 'delete'] as const;

export type Service = 'gmail' | 'calendar' | 'drive';

/** Whether a token at level `have` may use a tool that needs level `need`. */
export function levelCovers(have: Level, need: Level): boolean {
  return LEVELS.indexOf(have) >= LEVELS.indexOf(need);
}

/** The Google scope each service needs per level. Phase 1 fills only `read`. */
export const SERVICE_SCOPES: Record<Service, Partial<Record<Level, string>>> = {
  gmail: { read: 'https://www.googleapis.com/auth/gmail.readonly' },
  calendar: { read: 'https://www.googleapis.com/auth/calendar.readonly' },
  drive: { read: 'https://www.googleapis.com/auth/drive.readonly' },
};

export const REQUESTED_SCOPES: readonly string[] = [
  'openid',
  'email',
  SERVICE_SCOPES.gmail.read!,
  SERVICE_SCOPES.calendar.read!,
  SERVICE_SCOPES.drive.read!,
];

/** Whether the person's granted scopes include the one `service` needs at `level`. */
export function serviceApproved(scopes: string[], service: Service, level: Level): boolean {
  const needed = SERVICE_SCOPES[service][level];
  return needed !== undefined && scopes.includes(needed);
}

/** The highest level a token can be created at given the granted scopes. */
export function maxCreatableLevel(scopes: string[]): Level | undefined {
  const services = Object.keys(SERVICE_SCOPES) as Service[];
  return [...LEVELS]
    .reverse()
    .find((level) => services.some((service) => serviceApproved(scopes, service, level)));
}

/** Drops the tools whose level a token at `level` doesn't cover. */
export function filterByLevel(tools: ToolDefinition[], level: Level): ToolDefinition[] {
  return tools.filter((tool) => levelCovers(level, tool.level));
}
