import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { z, ZodRawShape } from 'zod';
import type { Level, Service } from '../access.js';

export interface ToolDefinition<Shape extends ZodRawShape = ZodRawShape> {
  name: string;
  description: string;
  inputSchema: Shape;
  /** Required so no tool ships without saying whether it reads or changes data. */
  annotations: ToolAnnotations;
  /** The Google service whose scope the tool needs, or `account` for tools that need none. */
  service: Service | 'account';
  /** The lowest token level that may see and call this tool. */
  level: Level;
  /** True when the output carries content written by other people. */
  untrusted: boolean;
  handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<unknown>;
}

export function defineTool<Shape extends ZodRawShape>(
  definition: ToolDefinition<Shape>,
): ToolDefinition {
  return definition as unknown as ToolDefinition;
}
