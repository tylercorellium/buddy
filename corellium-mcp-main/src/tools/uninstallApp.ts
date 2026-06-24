import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerUninstallAppTool(server: McpServer) {
  server.registerTool(
    'uninstall-app',
    {
      title: 'Uninstall App',
      description: 'Uninstall an app from a device by its bundle ID.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        bundleId: z.string().describe('The bundle ID of the app to uninstall.'),
      },
    },
    async ({ instanceId, bundleId }: { instanceId: string; bundleId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const device = await corellium.device(instanceId);
        await device.app.uninstall(bundleId);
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
