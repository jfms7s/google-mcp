import type { OAuth2Client } from 'google-auth-library';
import { serviceApproved, type Service } from './access.js';
import { calendarTools } from './google/calendar-tools.js';
import { driveTools } from './google/drive-tools.js';
import { gmailTools } from './google/gmail-tools.js';
import { defineTool, type ToolDefinition } from './mcp/types.js';
import type { Person, TokenRow } from './store/store.js';

export type ToolContext = {
  person: Person;
  token: TokenRow;
  auth: OAuth2Client;
  publicUrl: URL;
};

export type ToolFactory = (ctx: ToolContext) => ToolDefinition[];

const SERVICES: Service[] = ['gmail', 'calendar', 'drive'];

export const accountTools: ToolFactory = ({ person, token, publicUrl }) => [
  defineTool({
    name: 'google_whoami',
    description:
      'Shows which Google account this token acts for, its level, which Google services are approved, and where to manage access.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    service: 'account',
    level: 'read',
    untrusted: false,
    handler: async () => ({
      email: person.email,
      token_name: token.name,
      token_level: token.level,
      approved: Object.fromEntries(
        SERVICES.map((s) => [s, serviceApproved(person.scopes, s, 'read')]),
      ),
      manage_url: publicUrl.href.replace(/\/$/, ''),
    }),
  }),
];

export const buildTools: ToolFactory = (ctx) => [
  ...accountTools(ctx),
  ...gmailTools(ctx),
  ...calendarTools(ctx),
  ...driveTools(ctx),
];
