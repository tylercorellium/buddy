import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerGetConsoleLogTool(server: McpServer) {
  server.registerTool(
    'get-console-log',
    {
      title: 'Get Console Log',
      description: 'Returns the serial console log output from the device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/consoleLog`;
        const response = await axios.get(url, {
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
