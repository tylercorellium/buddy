import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateSnapshotTool(server: McpServer) {
  server.registerTool(
    'create-snapshot',
    {
      title: 'Create Snapshot',
      description: 'Create a new snapshot of a device instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        name: z.string().describe('Name for the snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ instanceId, name }: { instanceId: string; name: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const snapshot = await client.snapshots.create({ instanceId, name });
        return toolSuccess(snapshot);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
