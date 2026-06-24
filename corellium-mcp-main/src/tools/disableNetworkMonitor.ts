import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerDisableNetworkMonitorTool(server: McpServer) {
  server.registerTool(
    'disable-network-monitor',
    {
      title: 'Disable Network Monitor',
      description: 'Disables SSL split (MITM network monitoring) on the device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/sslsplit/disable`;
        const response = await axios.post(url, {}, {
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
