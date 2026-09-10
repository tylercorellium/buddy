import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerPauseDeviceTool(server: McpServer) {
  server.registerTool(
    'pause-device',
    {
      title: 'Pause Device',
      description: 'Pause a running device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to pause.'),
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
        await client.instances.pause({ instanceId });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
