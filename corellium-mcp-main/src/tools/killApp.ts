import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerKillAppTool(server: McpServer) {
  server.registerTool(
    'kill-app',
    {
      title: 'Kill App',
      description: 'Kill a running app on a device by its bundle ID.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        bundleId: z.string().describe('The bundle ID of the app to kill.'),
      },
    },
    async ({ instanceId, bundleId }: { instanceId: string; bundleId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.app.kill(bundleId);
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
