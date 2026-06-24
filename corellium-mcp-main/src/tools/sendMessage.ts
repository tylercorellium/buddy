import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerSendMessageTool(server: McpServer) {
  server.registerTool(
    'send-message',
    {
      title: 'Send Message',
      description: 'Send a text message to a device.',
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to send a message to.'),
        text: z.string().describe('The message text to send to the device.'),
      },
    },
    async ({ instanceId, text }: { instanceId: string; text: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/message`;
        const response = await axios.post(url, { text }, {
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
