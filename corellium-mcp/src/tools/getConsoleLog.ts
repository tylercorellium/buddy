import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetConsoleLogTool(server: McpServer) {
  server.registerTool(
    'get-console-log',
    {
      title: 'Get Console Log',
      description: 'Returns the serial console log output from the device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const log = await client.instances.getConsoleLog({ instanceId });
        return toolSuccess(log);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
