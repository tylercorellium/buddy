import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerInstallAppTool(server: McpServer) {
  server.registerTool(
    'install-app',
    {
      title: 'Install App',
      description: `Install an app on the device.
      The app must already be uploaded to the device. E.g. using the upload-file tool.
      Path must be a valid path on the device. E.g. /tmp/app.ipa
      The app must be a valid IPA file.
      The app must be a valid APK file.
      `,
      inputSchema: z.object({
        instanceId: z
          .string()
          .describe('The instance ID of the device to install the app on. Must be a valid instance ID.'),
        path: z
          .string()
          .describe('The path to the app to install. Must be a valid path on the device. E.g. /tmp/app.ipa'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, path }: { instanceId: string; path: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.agent.apps.install({ instanceId, path });
        return toolSuccess({ success: true, message: 'App installed successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
