import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerUnpauseDeviceTool(server: McpServer) {
  server.registerTool(
    'unpause-device',
    {
      title: 'Unpause Device',
      description: 'Resume a paused device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to unpause.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.post(`${apiHost}/api/v1/instances/${instanceId}/unpause`, {}, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data ?? { success: true }) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
