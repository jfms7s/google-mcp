import type { OAuth2Client } from 'google-auth-library';
import { approvals } from './access.js';
import { calendarTools } from './google/calendar-tools.js';
import { calendarWriteTools } from './google/calendar-write-tools.js';
import { driveTools } from './google/drive-tools.js';
import { driveWriteTools } from './google/drive-write-tools.js';
import { gmailTools } from './google/gmail-tools.js';
import { gmailWriteTools } from './google/gmail-write-tools.js';
import { defineTool, type ToolDefinition } from './mcp/types.js';
import type { Person, TokenRow } from './store/store.js';

export type ToolContext = {
  person: Person;
  token: TokenRow;
  auth: OAuth2Client;
  publicUrl: URL;
};

export type ToolFactory = (ctx: ToolContext) => ToolDefinition[];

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
      approved: approvals(person.scopes),
      manage_url: publicUrl.href.replace(/\/$/, ''),
    }),
  }),
];

export const buildTools: ToolFactory = (ctx) => [
  ...accountTools(ctx),
  ...gmailTools(ctx),
  ...gmailWriteTools(ctx),
  ...calendarTools(ctx),
  ...calendarWriteTools(ctx),
  ...driveTools(ctx),
  ...driveWriteTools(ctx),
];
