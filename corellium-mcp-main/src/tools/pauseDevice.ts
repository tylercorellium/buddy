import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerPauseDeviceTool(server: McpServer) {
  server.registerTool(
    'pause-device',
    {
      title: 'Pause Device',
      description: 'Pause a running device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to pause.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.pause();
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
