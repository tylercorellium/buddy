import type { McpServer } from '@modelcontextprotocol/server';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';
import { type PaginationArgs, paginationInputSchema } from './pagination';

export function registerListTeamsTool(server: McpServer) {
  server.registerTool(
    'list-teams',
    {
      title: 'List Teams',
      description:
        'Lists teams in the organization. Returns a paginated envelope ({ results, count, total, limit, offset, hasMore }); pass limit/offset to page.',
      inputSchema: paginationInputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, offset }: PaginationArgs, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const teams = await client.teams.list({ limit, offset });
        return toolSuccess(teams);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
