import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerListRolesTool(server: McpServer) {
  server.registerTool(
    'list-roles',
    {
      title: 'List Roles',
      description: 'Lists all available roles that can be assigned to users on projects.',
      inputSchema: {},
    },
    async (_args, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.get(`${apiHost}/api/v1/roles`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
