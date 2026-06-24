import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

export function registerListAppsTool(server: McpServer) {
  server.registerTool(
    'list-apps',
    {
      title: 'List Apps',
      description:
        'List all apps on the device.',
      inputSchema: {
        instanceId: z
          .string()
          .describe('The instance ID of the device to list apps on. Must be a valid instance ID.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        const apps = await device.app.list();
        return {
          content: [{ type: 'text', text: JSON.stringify(apps) }],
        };
      } catch (error: any) {
        return {
          content: [{ type: 'text', text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
