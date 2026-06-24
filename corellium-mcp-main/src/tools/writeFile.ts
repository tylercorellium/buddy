import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerWriteFileTool(server: McpServer) {
  server.registerTool(
    'write-file',
    {
      title: 'Write File',
      description: 'Write or overwrite a file on the device filesystem.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
        devicePath: z.string().describe('Path on the device to write to (e.g. /tmp/config.json).'),
        content: z.string().describe('Content to write to the file.'),
      },
    },
    async ({ instanceId, devicePath, content }: { instanceId: string; devicePath: string; content: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/file/device/${encodeURIComponent(devicePath)}`;
        const response = await axios.put(url, content, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/octet-stream',
          },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data ?? { success: true }) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
