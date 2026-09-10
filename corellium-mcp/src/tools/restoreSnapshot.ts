import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerRestoreSnapshotTool(server: McpServer) {
  server.registerTool(
    'restore-snapshot',
    {
      title: 'Restore Snapshot',
      description: 'Restore a device instance to a previously saved snapshot.',
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device.'),
        snapshotId: z.string().describe('The ID of the snapshot to restore.'),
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
        await client.snapshots.restore({ instanceId, snapshotId });
        return toolSuccess({ success: true, snapshotId });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
