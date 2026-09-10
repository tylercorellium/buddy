import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerDisableCoreTraceTool(server: McpServer) {
  server.registerTool(
    'disable-coretrace',
    {
      title: 'Disable CoreTrace',
      description: 'Disables CoreTrace (syscall/strace) on the device.',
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
        await client.coreTrace.stop({ instanceId });
        return toolSuccess({ success: true, instanceId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
