import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetPeripheralsTool(server: McpServer) {
  server.registerTool(
    'get-peripherals',
    {
      title: 'Get Peripherals',
      description: 'Gets the peripheral configuration for a device.',
      inputSchema: z.object({
        instanceId: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.instances.getPeripherals({ instanceId });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
