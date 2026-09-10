import type { McpServer } from '@modelcontextprotocol/server';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';
import { z } from 'zod';

export function registerListUsersTool(server: McpServer) {
  server.registerTool(
    'list-users',
    {
      title: 'List Users',
      description: 'Lists all users. Requires administrator privileges.',
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (_args, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const teams = await client.teams.list();
        // Every user in the domain is a member of the implicit "all-users" team.
        const allUsers = teams.results.find((team) => team.id === 'all-users')?.users ?? [];
        return toolSuccess(allUsers);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
