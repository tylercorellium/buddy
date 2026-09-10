import fs from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, isHttpRequest } from '../utils/getClientFromExtra';
import { httpFilesystemDisabledError, toolError, toolSuccess } from '../utils/toolResult';

export function registerUploadFileTool(server: McpServer) {
  server.registerTool(
    'upload-file',
    {
      title: 'Upload File',
      description: `Upload a file to a device.

      ⚠️ Note: This tool is intended for uploading application files (such as IPA or APK files) or other files directly to a device.
      Do NOT use this tool to upload images like kernel, ramdisk, device tree, or wordlists for MATRIX assessments—instead, use the create-image tool for those.
      The localPath must be the full path to the file on the local machine. The devicePath must be a valid path on the device (e.g. /tmp/app.ipa). This tool validates the local file and provides detailed error feedback.
      The device must be in a running state before a file can be uploaded.
      You can get the device status by calling the 'get-device-status' tool.
      The app subsystem must be ready before a file can be uploaded.
      You can check if the app subsystem is ready by calling the 'get-app-install-status' tool.

      # Agent Notes
      - Choose devicePath by platform. On Android use /data/local/tmp/<name>.apk: /tmp is
        NOT writable in the Android guest, and uploading there fails with an
        ofstream/failbit error that reads like a transport problem rather than a bad path.
        On iOS use /tmp/<name>.ipa.
      - Allow a generous timeout. A 20+ MB app can take minutes; a short client timeout
        aborts a transfer that was progressing normally and the retry starts over.
      - "Running" is not the same as "agent ready" — a device can report "on" minutes
        before this tool will succeed. Poll 'get-app-install-status' first and retry
        500/502/503/504 rather than failing.
      `,
      inputSchema: z.object({
        instanceId: z
          .string()
          .describe('The instance ID of the device to upload the file to. Must be a valid instance ID.'),
        devicePath: z
          .string()
          .describe('The file path on the device to upload the file to. Must be a valid path. E.g. /tmp/app.ipa'),
        localPath: z
          .string()
          .describe(
            'The local path of the file to upload. Must be a valid full path to the file on the local machine. E.g. /path/to/app.ipa',
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, devicePath, localPath }: { instanceId: string; devicePath: string; localPath: string },
      ctx,
    ) => {
      // localPath is read from the server filesystem; over HTTP that is a remote
      // read primitive. Only expose it to the single local user in stdio mode.
      if (isHttpRequest(ctx)) {
        return httpFilesystemDisabledError('upload-file');
      }
      try {
        // Validate that the local file exists and is a file
        if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
          return toolError(new Error(`Local file does not exist or is not a file: ${localPath}`));
        }

        const client = getClientFromExtra(ctx);
        await client.agent.files.upload({
          instanceId,
          filePath: devicePath,
          body: await fs.openAsBlob(localPath),
        });
        return toolSuccess({
          success: true,
          message: `File uploaded successfully to ${devicePath} on instance ${instanceId}`,
          devicePath,
          instanceId,
          fileName: path.basename(localPath),
        });
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
