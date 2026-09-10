import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerGetImageMetadataTool(server: McpServer) {
  server.registerTool(
    'get-image-metadata',
    {
      title: 'Get Image Metadata',
      description: 'Get the metadata of the image.',
      inputSchema: z.object({
        imageId: z.string().describe('The ID of the image to get the metadata of. Must be a valid image ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ imageId }: { imageId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const image = await client.images.get({ imageId });
        return toolSuccess(image);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
