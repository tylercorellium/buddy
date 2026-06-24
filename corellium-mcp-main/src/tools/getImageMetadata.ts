import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { z } from 'zod';

export function registerGetImageMetadataTool(server: McpServer) {
  server.registerTool(
    'get-image-metadata',
    {
      title: 'Get Image Metadata',
      description:
        'Get the metadata of the image.',
      inputSchema: {
        imageId: z
          .string()
          .describe('The ID of the image to get the metadata of. Must be a valid image ID.'),
      },
    },
    async ({ imageId }: { imageId: string }, extra) => {
      const corellium = getClientFromExtra(extra);
      try {
        const image = await corellium.image.get(imageId);
        return {
          content: [{ type: 'text', text: JSON.stringify(image) }],
        };
      } catch (error: any) {
        return {
          content: [{ type: 'text', text: JSON.stringify(error.message) }],
        };
      }
    }
  );
}
