import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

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
      inputSchema: {
        instanceId: z
          .string()
          .describe('The instance ID of the device to install the app on. Must be a valid instance ID.'),
        path: z
          .string()
          .describe('The path to the app to install. Must be a valid path on the device. E.g. /tmp/app.ipa'),
      },
    },
    async ({ instanceId, path }: { instanceId: string; path: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      const device = await corellium.device(instanceId);
      try {
        await device.app.install({ path: path });
        return {
          content: [{ type: 'text', text: JSON.stringify('App uploaded successfully') }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ type: 'text', text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
