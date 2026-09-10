import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { capText, type ToolResult, toolError } from '../utils/toolResult';

export function registerGetFileTool(server: McpServer) {
  server.registerTool(
    'get-file',
    {
      title: 'Get File',
      description: 'Read a file from the device filesystem.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        devicePath: z.string().describe('Path to the file on the device (e.g. /etc/hosts).'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, devicePath }: { instanceId: string; devicePath: string }, ctx): Promise<ToolResult> => {
      try {
        const client = getClientFromExtra(ctx);
        const blob = await client.agent.files.get({ instanceId, filePath: devicePath });
        return { content: [{ type: 'text', text: capText(await blob.text()) }] };
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
