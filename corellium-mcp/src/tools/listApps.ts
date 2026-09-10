import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerListAppsTool(server: McpServer) {
  server.registerTool(
    'list-apps',
    {
      title: 'List Apps',
      description: `List all apps on the device.

      # Agent Notes
      - Response shape is { success: true, apps: [ { bundleId, ... } ] }. Read
        apps[].bundleId — camelCase "Id".
      - Use this to confirm an install actually landed. 'install-app' can report success
        before the app is registered, so poll here until the expected bundle ID appears
        rather than assuming the install completed.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to list apps on. Must be a valid instance ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const apps = await client.agent.apps.list({ instanceId });
        return toolSuccess(apps);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
