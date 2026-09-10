import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateProjectTool(server: McpServer) {
  server.registerTool(
    'create-project',
    {
      title: 'Create Project',
      description: 'Create a new project',
      inputSchema: z.object({
        name: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ name }: { name: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const project = await client.projects.create({ name });
        return toolSuccess(project);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
