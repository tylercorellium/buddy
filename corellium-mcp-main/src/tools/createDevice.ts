import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getClientFromExtra } from '../utils/getClientFromExtra';

export function registerCreateDeviceTool(server: McpServer) {
  server.registerTool(
    'create-device',
    {
      title: 'Create Device',
      description: `
      Create a new device.
      The project is the ID of the project to create the device in. You can find the project ID by calling the 'list-projects' tool.
      The name is the name of the device to create.
      The flavor is the flavor of the device to create. You can find the flavor by calling the 'list-supported-devices' tool.
      The os is the OS of the device to create. You can find the OS by calling the 'list-supported-devices' tool.
      The osbuild is the OS build of the device to create. You can find the OS build by calling the 'list-supported-firmwares' tool.
      The origFwPackageUrl is the URL of the original firmware package to use for the device. You can find the URL by calling the 'list-supported-firmwares' tool.
      The fwPackageUrl is the URL of the firmware package to use for the device. You can find the URL by calling the 'list-supported-firmwares' tool.
      You can get the device status by calling the 'get-device-status' tool.
      `,
      inputSchema: {
        project: z.string(),
        name: z.string(),
        flavor: z.string(),
        os: z.string(),
        osbuild: z.string(),
        origFwPackageUrl: z.string(),
      },
    },
    async ({
      project,
      name,
      flavor,
      os,
      osbuild,
      origFwPackageUrl,
    }: {
      project: string;
      name: string;
      flavor: string;
      os: string;
      osbuild: string;
      origFwPackageUrl: string;
    }, extra) => {
      const corellium = getClientFromExtra(extra);
      const device = await corellium.devices.create({
        project: project,
        name: name,
        flavor: flavor,
        os: os,
        osbuild: osbuild,
        fwpackage: origFwPackageUrl,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(device) }],
      };
    }
  );
}
