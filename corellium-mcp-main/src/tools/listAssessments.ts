import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerListAssessmentsTool(server: McpServer) {
  server.registerTool(
    'list-assessments',
    {
      title: 'List Assessments',
      description: `
      List all assessments for a device.
      The device ID is the ID of the device to list assessments for. You can find the device ID by calling the 'list-devices' tool.
      `,
      inputSchema: {
        instanceId: z.string().describe('The instance ID of the device to list assessments for. Must be a valid instance ID.'),
      },
    },
    async ({ instanceId }: { instanceId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/assessments`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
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
