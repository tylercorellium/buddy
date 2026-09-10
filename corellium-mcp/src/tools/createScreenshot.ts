import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V3GetInstanceScreenshotFormatEnum } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { toolError } from '../utils/toolResult';

export function registerCreateScreenshotTool(server: McpServer) {
  server.registerTool(
    'create-screenshot',
    {
      title: 'Retrieve a screenshot from a Corellium instance',
      description: `
        Captures a screenshot from a Corellium device instance and saves it to a temporary file, returning the file path.

        - This tool is used to capture a screenshot of the device screen.
        - This tool can be used in coordination with the AI agents OCR capabilities to extract text or bounding boxes from the screenshot.
        `,
      inputSchema: z.object({
        instanceId: z.string().describe("The UUID of the device instance. Use the 'list-instances' tool to find it."),
        format: z
          .enum(['png', 'jpg'])
          .default('png')
          .describe("The desired image format for the screenshot. Allowed values: 'png', 'jpg'. Default is 'png'."),
        scale: z
          .number()
          .int()
          .optional()
          .default(1)
          .describe('The scale of the screenshot (e.g., a value of 2 means half size). Defaults to 1 (full size).'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      {
        instanceId,
        format,
        scale,
      }: {
        instanceId: string;
        format: 'png' | 'jpg';
        scale?: number;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const blob = await client.instances.getScreenshot({
          instanceId,
          format: format === 'jpg' ? V3GetInstanceScreenshotFormatEnum.Jpeg : V3GetInstanceScreenshotFormatEnum.Png,
          scale,
        });
        const buffer = Buffer.from(await blob.arrayBuffer());
        const base64Image = buffer.toString('base64');
        const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png';

        // The image is always returned inline as base64. In stdio (local) mode
        // also write it to a temp file and report the path; skip the write over
        // HTTP, where a server-side path is meaningless to a remote caller.
        const content: Array<{ type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }> = [
          { type: 'image', data: base64Image, mimeType },
        ];
        if (!isHttpRequest(ctx)) {
          const tempFileName = `screenshot_${instanceId}_${randomUUID()}.${format}`;
          const tempFilePath = join(tmpdir(), tempFileName);
          await fs.writeFile(tempFilePath, buffer);
          content.push({ type: 'text', text: `Screenshot saved to temporary file: ${tempFilePath}` });
        }
        return { content };
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
