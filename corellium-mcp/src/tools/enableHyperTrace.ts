import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerEnableHyperTraceTool(server: McpServer) {
  server.registerTool(
    'enable-hypertrace',
    {
      title: 'Enable HyperTrace',
      description: 'Enables HyperTrace (kernel-level btrace) on the device.',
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
        await client.hyperTrace.start({ instanceId });
        return toolSuccess({ success: true, instanceId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
