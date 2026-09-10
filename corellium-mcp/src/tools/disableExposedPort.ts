import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerDisableExposedPortTool(server: McpServer) {
  server.registerTool(
    'disable-exposed-port',
    {
      title: 'Disable Exposed Port',
      description: 'Disable exposed port forwarding on the device instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.instances.disableExposePort({ instanceId });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
