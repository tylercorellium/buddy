import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerListProjectDevicesTool(server: McpServer) {
  server.registerTool(
    'list-project-devices',
    {
      title: 'List Project Devices',
      description: 'Lists all devices belonging to a specific project.',
      inputSchema: {
        projectId: z.string().describe('The project ID to list devices for.'),
      },
    },
    async ({ projectId }: { projectId: string }, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.get(`${apiHost}/api/v1/projects/${projectId}/instances`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
