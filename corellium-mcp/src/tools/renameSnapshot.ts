import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerRenameSnapshotTool(server: McpServer) {
  server.registerTool(
    'rename-snapshot',
    {
      title: 'Rename Snapshot',
      description: 'Rename an existing snapshot.',
      inputSchema: z.object({
        snapshotId: z.string().describe('The ID of the snapshot to rename.'),
        name: z.string().describe('New name for the snapshot.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ snapshotId, name }: { snapshotId: string; name: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const snapshot = await client.snapshots.updateById({ snapshotId, name });
        return toolSuccess(snapshot);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
