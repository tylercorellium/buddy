import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateUserTool(server: McpServer) {
  server.registerTool(
    'create-user',
    {
      title: 'Create User',
      description: 'Creates a new user account. Requires administrator privileges.',
      inputSchema: z.object({
        email: z.string().email().describe('Email address for the new user.'),
        name: z.string().describe('Display name for the new user.'),
        password: z.string().describe('Initial password for the new user.'),
        administrator: z.boolean().optional().default(false).describe('Grant administrator privileges.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      {
        email,
        name,
        password,
        administrator,
      }: { email: string; name: string; password: string; administrator?: boolean },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const user = await client.users.create({ name, label: name, email, password, administrator });
        return toolSuccess(user);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
