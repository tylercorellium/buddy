import type { McpServer } from '@modelcontextprotocol/server';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';
import { type PaginationArgs, paginationInputSchema } from './pagination';

export function registerListProjectsTool(server: McpServer) {
  server.registerTool(
    'list-projects',
    {
      title: 'List Projects',
      description:
        'List projects. Returns a paginated envelope ({ results, count, total, limit, offset, hasMore }); pass limit/offset to page.',
      inputSchema: paginationInputSchema,
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, offset }: PaginationArgs, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const projects = await client.projects.list({ limit, offset });
        return toolSuccess(projects);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
