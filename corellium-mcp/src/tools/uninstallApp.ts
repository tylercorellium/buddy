import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerUninstallAppTool(server: McpServer) {
  server.registerTool(
    'uninstall-app',
    {
      title: 'Uninstall App',
      description: 'Uninstall an app from a device by its bundle ID.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        bundleId: z.string().describe('The bundle ID of the app to uninstall.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, bundleId }: { instanceId: string; bundleId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.apps.uninstall({ instanceId, bundleId });
        return toolSuccess({ success: true });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
