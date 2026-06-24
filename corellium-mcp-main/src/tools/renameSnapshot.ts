import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerRenameSnapshotTool(server: McpServer) {
  server.registerTool(
    'rename-snapshot',
    {
      title: 'Rename Snapshot',
      description: 'Rename an existing snapshot.',
      inputSchema: {
        snapshotId: z.string().describe('The ID of the snapshot to rename.'),
        name: z.string().describe('New name for the snapshot.'),
      },
    },
    async ({ snapshotId, name }: { snapshotId: string; name: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/snapshots/${snapshotId}`;
        const response = await axios.patch(url, { name }, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(response.data) }],
        };
      } catch (error: any) {
        console.error(error);
        return {
          content: [{ success: false, type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
