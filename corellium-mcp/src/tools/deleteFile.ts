import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerDeleteFileTool(server: McpServer) {
  server.registerTool(
    'delete-file',
    {
      title: 'Delete File',
      description: 'Delete a file from the device filesystem.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        devicePath: z.string().describe('Path to the file on the device to delete.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, devicePath }: { instanceId: string; devicePath: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.files.delete({ instanceId, filePath: devicePath });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
