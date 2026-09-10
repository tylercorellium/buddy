import { openAsBlob } from 'node:fs';
import type { CreateImageBody } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { httpFilesystemDisabledError, toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateImageTool(server: McpServer) {
  server.registerTool(
    'create-image',
    {
      title: 'Create Image',
      description: `Create a new image (kernel, ramdisk, etc.) in Corellium.
      ⚠️ Note: This tool is NOT for uploading application files (such as IPA or APK files).
      To upload an app (e.g., "Upload my Cafe app"), use the upload-file tool instead.

      Use this tool to create a new image in Corellium, such as a kernel, ramdisk, device tree, or wordlist for MATRIX assessments.
      Allowed image types: mast-wordlist, fwbinary, kernel, devicetree, ramdisk, loaderfile, sepfw, seprom, bootrom, llb, iboot, ibootdata, fwpackage, partition, backup.

      - Wordlists must be associated with a device and be plain text files of type "mast-wordlist".
      - Wordlists must be named without spaces or special characters.
      - Must use the full path to the file on the local machine.
      - If the instance is required and not specified, prompt the user for the instance ID.
      `,
      inputSchema: z.object({
        type: z
          .string()
          .describe(
            'Image type (required). Allowed image types are `mast-wordlist`, `fwbinary`, `kernel`, `devicetree`, `ramdisk`, `loaderfile`, `sepfw`, `seprom`, `bootrom`, `llb`, `iboot`, `ibootdata`, `fwpackage`, `partition`, and `backup`.',
          ),
        encoding: z.string().describe('How the file is stored (allowed: plain)'),
        name: z.string().describe('Image name'),
        file: z
          .string()
          .describe('Local path to the file to upload. Must be the full path to the file on the local machine.'),
        encapsulated: z
          .boolean()
          .optional()
          .default(false)
          .describe('Set to false if the uploaded file is not encapsulated inside an outer zipfile'),
        project: z.string().optional().describe('Project ID'),
        instance: z.string().describe('Instance ID'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      {
        type,
        encoding,
        name,
        file,
        encapsulated,
        project,
        instance,
      }: {
        type: string;
        encoding: string;
        name: string;
        file: string;
        encapsulated?: boolean;
        project?: string;
        instance?: string;
      },
      ctx,
    ) => {
      // `file` is read from the server filesystem; over HTTP that is a remote
      // read primitive. Only expose it to the single local user in stdio mode.
      if (isHttpRequest(ctx)) {
        return httpFilesystemDisabledError('create-image');
      }
      try {
        const client = getClientFromExtra(ctx);
        const createImageBody: CreateImageBody = {
          type: type as CreateImageBody['type'],
          encoding: encoding as CreateImageBody['encoding'],
          name,
          encapsulated,
          ...(project === undefined ? {} : { projectId: project }),
          ...(instance === undefined ? {} : { instanceId: instance }),
        };
        const created = await client.images.create({ ...createImageBody });
        const image = await client.images.uploadData({
          imageId: created.id,
          file: await openAsBlob(file),
        });
        return toolSuccess(image);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
