import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerListProjectsTool(server: McpServer) {
  server.registerTool(
    'list-projects',
    {
      title: 'List Projects',
      description: 'List all projects',
      // Empty inputSchema so the MCP SDK invokes the handler as (args, extra).
      // Without it, a param-less tool is called as (extra), so the handler's
      // `extra` is undefined and per-request auth context is lost.
      inputSchema: {},
    },
    async (_args, extra) => {
      const corellium = getClientFromExtra(extra);
      const projects = await corellium.projects.list();
      return {
        content: [{ type: 'text', text: JSON.stringify(projects) }],
      };
    }
  );
}
