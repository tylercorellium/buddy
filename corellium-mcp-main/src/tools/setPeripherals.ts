import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerSetPeripheralsTool(server: McpServer) {
  server.registerTool(
    'set-peripherals',
    {
      title: 'Set Peripherals',
      description: 'Sets the peripheral configuration for a device.',
      inputSchema: {
        instanceId: z.string(),
        peripherals: z.record(z.unknown()).describe('Peripheral configuration object'),
      },
    },
    async ({ instanceId, peripherals }: { instanceId: string; peripherals: Record<string, unknown> }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/peripherals`;
        const response = await axios.put(url, peripherals, {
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
