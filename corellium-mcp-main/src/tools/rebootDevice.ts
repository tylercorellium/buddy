import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerRebootDeviceTool(server: McpServer) {
  server.registerTool(
    'reboot-device',
    {
      title: 'Reboot Device',
      description: 'Reboot a device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to reboot.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.reboot();
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: true }) }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
