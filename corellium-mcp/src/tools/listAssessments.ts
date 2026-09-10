import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';
import { type PaginationArgs, paginationSchema } from './pagination';

export function registerListAssessmentsTool(server: McpServer) {
  server.registerTool(
    'list-assessments',
    {
      title: 'List Assessments',
      description: `
      List all assessments for a device. Returns a paginated envelope ({ results, count, total, limit, offset, hasMore }); pass limit/offset to page (the server default is 100).
      The device ID is the ID of the device to list assessments for. You can find the device ID by calling the 'list-devices' tool.
      `,
      inputSchema: z.object({
        instanceId: z
          .string()
          .describe('The instance ID of the device to list assessments for. Must be a valid instance ID.'),
        ...paginationSchema,
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, limit, offset }: { instanceId: string } & PaginationArgs, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        // The MATRIX proxy path carries its own instance segment; for this
        // tool the proxied instance and the listing target are the same device.
        const assessments = await client.matrix.assessments.list({
          instanceId,
          targetInstanceId: instanceId,
          limit,
          offset,
        });
        return toolSuccess(assessments);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
