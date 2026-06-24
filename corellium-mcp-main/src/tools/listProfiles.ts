import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerListProfilesTool(server: McpServer) {
  server.registerTool(
    'list-profiles',
    {
      title: 'List Profiles',
      description: 'Lists installed MDM/configuration profiles on an iOS device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the iOS device.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/profile/profiles`;
        const response = await axios.get(url, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
