import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetAppInstallStatusTool(server: McpServer) {
  server.registerTool(
    'get-app-install-status',
    {
      title: 'Get App Install Status',
      description: `
      Check if App subsystem is ready

      Checks to see if the app subsystem is ready to upload and install apps.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.agent.apps.getReady({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
