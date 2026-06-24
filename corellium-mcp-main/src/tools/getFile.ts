import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerGetFileTool(server: McpServer) {
  server.registerTool(
    'get-file',
    {
      title: 'Get File',
      description: 'Read a file from the device filesystem.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        devicePath: z.string().describe('Path to the file on the device (e.g. /etc/hosts).'),
      },
    },
    async ({ instanceId, devicePath }: { instanceId: string; devicePath: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/file/device/${encodeURIComponent(devicePath)}`;
        const response = await axios.get(url, {
          responseType: 'text',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: String(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
