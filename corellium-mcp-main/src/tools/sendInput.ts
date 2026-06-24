import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerSendInputTool(server: McpServer) {
  server.registerTool(
    'send-input',
    {
      title: 'Send Input',
      description: 'Send input events to a device (touch, keyboard, or button events).',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to send input to.'),
        events: z.array(z.record(z.unknown())).describe('Array of input events. Each event can be a touch event ({buttons:["finger"], position:[[x,y]], wait:0}), keyboard event ({text:"hello"}), or button event ({buttons:["homeButton"]}).'),
      },
    },
    async ({ instanceId, events }: { instanceId: string; events: Record<string, unknown>[] }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/input`;
        const response = await axios.post(url, events, {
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
