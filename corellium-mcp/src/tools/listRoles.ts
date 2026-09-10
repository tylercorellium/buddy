import type { McpServer } from '@modelcontextprotocol/server';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';
import { type PaginationArgs, paginationInputSchema } from './pagination';

export function registerListRolesTool(server: McpServer) {
  server.registerTool(
    'list-roles',
    {
      title: 'List Roles',
      description:
        'Lists roles that can be assigned to users on projects. Returns a paginated envelope ({ results, count, total, limit, offset, hasMore }); pass limit/offset to page.',
      inputSchema: paginationInputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, offset }: PaginationArgs, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const roles = await client.roles.list({ limit, offset });
        return toolSuccess(roles);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
