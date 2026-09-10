import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerListProfilesTool(server: McpServer) {
  server.registerTool(
    'list-profiles',
    {
      title: 'List Profiles',
      description: 'Lists installed MDM/configuration profiles on an iOS device.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the iOS device.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId }: { instanceId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const profiles = await client.agent.profiles.list({ instanceId });
        return toolSuccess(profiles);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
