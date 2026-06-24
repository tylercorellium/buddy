import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerRunAppTool(server: McpServer) {
  server.registerTool(
    'run-app',
    {
      title: 'Run App',
      description: 'Launch an app on a device by its bundle ID.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to run the app on.'),
        bundleId: z.string().describe('The bundle ID of the app to run (e.g. com.example.app).'),
      },
    },
    async ({ instanceId, bundleId }: { instanceId: string; bundleId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.app.run(bundleId);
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
