import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerCreateSnapshotTool(server: McpServer) {
  server.registerTool(
    'create-snapshot',
    {
      title: 'Create Snapshot',
      description: 'Create a new snapshot of a device instance.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        name: z.string().describe('Name for the snapshot.'),
      },
    },
    async ({ instanceId, name }: { instanceId: string; name: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/snapshots`;
        const response = await axios.post(url, { name }, {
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
