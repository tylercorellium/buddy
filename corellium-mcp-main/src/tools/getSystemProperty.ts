import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerGetSystemPropertyTool(server: McpServer) {
  server.registerTool(
    'get-system-property',
    {
      title: 'Get System Property',
      description: 'Gets an Android system property value from the device.',
      inputSchema: {
        instanceId: z.string(),
        property: z.string().describe('Android system property name (e.g. ro.build.version.release)'),
      },
    },
    async ({ instanceId, property }: { instanceId: string; property: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/system/getprop`;
        const response = await axios.post(url, { property }, {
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
