import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerDeleteImageTool(server: McpServer) {
  server.registerTool(
    'delete-image',
    {
      title: 'Delete Image',
      description: 'Delete the image identified by the given image ID.',
      inputSchema: z.object({
        imageId: z.string().describe('The image ID to delete. Must be a valid image ID.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ imageId }: { imageId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        await client.images.delete({ imageId });
        return toolSuccess({ success: true, message: 'Image deleted successfully' });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerGetInstallFirmwareStatusTool(server: McpServer) {
  server.registerTool(
    'get-install-firmware-status',
    {
      title: 'Get Install Firmware Status',
      description: 'Get the status of a firmware install task by its task ID.',
      inputSchema: z.object({
        taskId: z.string().describe('The task ID of the firmware install job. Must be a valid task ID.'),
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId }: { taskId: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const status = await client.images.getInstallFirmwareStatus({ taskId });
        return toolSuccess(status);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerInstallFirmwareTool(server: McpServer) {
  server.registerTool(
    'install-firmware',
    {
      title: 'Install Firmware',
      description: 'Install firmware from a previously uploaded firmware (fw) type image.',
      inputSchema: z.object({
        imageId: z.string().describe("Identifier of a previously uploaded 'fw' type image."),
        filename: z.string().optional().describe('Filename for the image in the firmware service.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ imageId, filename }: { imageId: string; filename?: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const result = await client.images.installFirmware({ imageId, filename });
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function registerListImagesTool(server: McpServer) {
  server.registerTool(
    'list-images',
    {
      title: 'List Images',
      description: 'List images. Returns a paginated envelope; pass limit/offset to page.',
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Maximum number of results to return (server default applies if omitted).'),
        offset: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Number of results to skip, for paging past the first page.'),
        project: z.string().optional().describe('Filter results to a single project.'),
      }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, offset, project }: { limit?: number; offset?: number; project?: string }, ctx) => {
      try {
        const client = getClientFromExtra(ctx);
        const images = await client.images.list({ limit, offset, projectId: project });
        return toolSuccess(images);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
