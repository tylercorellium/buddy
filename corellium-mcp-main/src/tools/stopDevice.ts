import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerStopDeviceTool(server: McpServer) {
  server.registerTool(
    'stop-device',
    {
      title: 'Stop Device',
      description: 'Stop a running device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to stop.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.stop();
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
