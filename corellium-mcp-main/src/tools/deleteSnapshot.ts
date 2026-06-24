import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerDeleteSnapshotTool(server: McpServer) {
  server.registerTool(
    'delete-snapshot',
    {
      title: 'Delete Snapshot',
      description: 'Delete a snapshot from a device instance.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        snapshotId: z.string().describe('The ID of the snapshot to delete.'),
      },
    },
    async ({ instanceId, snapshotId }: { instanceId: string; snapshotId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/snapshots/${snapshotId}`;
        const response = await axios.delete(url, {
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
