import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerUpdateDeviceTool(server: McpServer) {
  server.registerTool(
    'update-device',
    {
      title: 'Update Device',
      description: 'Update device properties such as name or boot options.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to update.'),
        name: z.string().optional().describe('New name for the device.'),
        bootOptions: z.record(z.unknown()).optional().describe('Boot options object (e.g. { wifiMac, ssid0, modelId }).'),
      },
    },
    async ({ instanceId, name, bootOptions }: { instanceId: string; name?: string; bootOptions?: Record<string, unknown> }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const body: Record<string, unknown> = {};
        if (name !== undefined) body.name = name;
        if (bootOptions !== undefined) body.bootOptions = bootOptions;

        const url = `${apiHost}/api/v1/instances/${instanceId}`;
        const response = await axios.patch(url, body, {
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
