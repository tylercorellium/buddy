import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerLockDeviceTool(server: McpServer) {
  server.registerTool(
    'lock-device',
    {
      title: 'Lock Device',
      description: 'Lock a device screen.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to lock.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/system/lock`;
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
          content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
