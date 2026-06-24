import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

export function registerUnlockDeviceTool(server: McpServer) {
  server.registerTool(
    'unlock-device',
    {
      title: 'Unlock Device',
      description: 'Unlock a device',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to unlock. Must be a valid instance ID.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.unlock();
      return {
          content: [{ type: 'text', text: JSON.stringify({ success: true }) }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ success: false, type: 'text', text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
