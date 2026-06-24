import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

export function registerGetDeviceStatusTool(server: McpServer) {
  server.registerTool(
    'get-device-status',
    {
      title: 'Get Device Status',
      description:
        'Get the status of the device.',
      inputSchema: {
        instanceId: z
          .string()
          .describe('The instance ID of the device to get the status of. Must be a valid instance ID.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        const status = await device.get();
        return {
          content: [{ type: 'text', text: JSON.stringify(status.state) }],
        };
      } catch (error: any) {
        return {
          content: [{ type: 'text', text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
