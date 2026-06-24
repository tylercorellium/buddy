import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerDeleteDeviceTool(server: McpServer) {
  server.registerTool(
    'delete-device',
    {
      title: 'Delete Device',
      description: 'Delete a device',
      inputSchema: {
        instanceId: z.string(),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      const d = await corellium.device(instanceId);
      await d.delete();
      return {
        content: [{ type: 'text', text: JSON.stringify(d) }],
      };
    }
  );
}
