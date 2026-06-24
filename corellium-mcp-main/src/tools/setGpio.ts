import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerSetGpioTool(server: McpServer) {
  server.registerTool(
    'set-gpio',
    {
      title: 'Set GPIO',
      description: 'Sets GPIO pin values on a device.',
      inputSchema: {
        instanceId: z.string(),
        gpios: z.record(z.number()).describe('Object mapping GPIO pin names to values (e.g. { "1": 1, "2": 0 })'),
      },
    },
    async ({ instanceId, gpios }: { instanceId: string; gpios: Record<string, number> }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/gpios`;
        const response = await axios.put(url, { gpios }, {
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
