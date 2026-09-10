import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerWriteFileTool(server: McpServer) {
  server.registerTool(
    'write-file',
    {
      title: 'Write File',
      description: 'Write or overwrite a file on the device filesystem.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        devicePath: z.string().describe('Path on the device to write to (e.g. /tmp/config.json).'),
        content: z.string().describe('Content to write to the file.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, devicePath, content }: { instanceId: string; devicePath: string; content: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.files.upload({
          instanceId,
          filePath: devicePath,
          body: new Blob([content]),
        });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
