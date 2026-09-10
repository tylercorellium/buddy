import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerDeleteSnapshotTool(server: McpServer) {
  server.registerTool(
    'delete-snapshot',
    {
      title: 'Delete Snapshot',
      description: 'Delete a snapshot from a device instance.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        snapshotId: z.string().describe('The ID of the snapshot to delete.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ instanceId, snapshotId }: { instanceId: string; snapshotId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.snapshots.delete({ instanceId, snapshotId });
        return toolSuccess({ success: true, snapshotId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
