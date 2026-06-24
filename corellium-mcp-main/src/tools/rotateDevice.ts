import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerRotateDeviceTool(server: McpServer) {
  server.registerTool(
    'rotate-device',
    {
      title: 'Rotate Device',
      description: 'Rotate the device to a specified orientation.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to rotate.'),
        orientation: z.number().int().min(0).max(3).describe('Rotation: 0=portrait, 1=landscape-left, 2=portrait-upside-down, 3=landscape-right.'),
      },
    },
    async ({ instanceId, orientation }: { instanceId: string; orientation: number }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/rotate`;
        const response = await axios.post(url, { orientation }, {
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
