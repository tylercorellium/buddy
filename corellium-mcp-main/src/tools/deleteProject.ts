import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

export function registerDeleteProjectTool(server: McpServer) {
  server.registerTool(
    'delete-project',
    {
      title: 'Delete Project',
      description: 'Delete a project',
      inputSchema: {
        project: z.string(),
      },
    },
    async ({ project }: { project: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      const p = await corellium.project(project);
      await p.delete();
      return {
        content: [{ type: 'text', text: JSON.stringify(p) }],
      };
    }
  );
}
