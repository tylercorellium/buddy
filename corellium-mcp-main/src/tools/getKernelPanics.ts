import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerGetKernelPanicsTool(server: McpServer) {
  server.registerTool(
    'get-kernel-panics',
    {
      title: 'Get Kernel Panics',
      description: 'Returns kernel panic logs from the device.',
      inputSchema: {
        instanceId: z.string(),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/panics`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(response.data) }],
        };
      } catch (error: any) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }],
        };
      }
    }
  );
}
