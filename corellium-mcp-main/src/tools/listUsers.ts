import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import axios from 'axios';

export function registerListUsersTool(server: McpServer) {
  server.registerTool(
    'list-users',
    {
      title: 'List Users',
      description: 'Lists all users. Requires administrator privileges.',
      inputSchema: {},
    },
    async (_args, extra) => {
      try {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const response = await axios.get(`${apiHost}/api/v1/users`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        return { content: [{ type: 'text', text: JSON.stringify(response.data) }] };
      } catch (error: any) {
        return { content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
      }
    }
  );
}
