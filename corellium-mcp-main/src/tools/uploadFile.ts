import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'fs';
import axios from 'axios';
import { getAuthFromExtra } from '../utils/getClientFromExtra';
import path from 'path';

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
      `,
      inputSchema: {
        instanceId: z
          .string()
          .describe('The instance ID of the device to upload the file to. Must be a valid instance ID.'),
        devicePath: z
          .string()
          .describe('The file path on the device to upload the file to. Must be a valid path. E.g. /tmp/app.ipa'),
        localPath: z
          .string()
          .describe(
            'The local path of the file to upload. Must be a valid full path to the file on the local machine. E.g. /Users/user/Downloads/app.ipa'
          ),
      },
    },
    async ({ instanceId, devicePath, localPath }: { instanceId: string; devicePath: string; localPath: string }, extra) => {
      try {
        // Validate that the local file exists and is a file
        if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                success: false,
                error: `Local file does not exist or is not a file: ${localPath}`,
              }),
            }],
          };
        }

        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/instances/${instanceId}/agent/v1/file/device/${encodeURIComponent(devicePath)}`;

        await axios.put(url, fs.createReadStream(localPath), {
          headers: {
            'Content-Type': 'application/octet-stream',
            Authorization: `Bearer ${apiKey}`,
          },
        });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: `File uploaded successfully to ${devicePath} on instance ${instanceId}`,
              devicePath,
              instanceId,
              fileName: path.basename(localPath),
            }),
          }],
        };
      } catch (error: any) {
        // Extract error details if available
        let errorMsg = error.message;
        if (error.response) {
          errorMsg = `HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`;
        }
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: false,
              error: `Failed to upload file: ${errorMsg}`,
            }),
          }],
        };
      }
    }
  );
}
