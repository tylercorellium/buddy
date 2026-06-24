import { z } from 'zod';
import axios from 'axios';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthFromExtra } from '../utils/getClientFromExtra';

import type { SupportedDevice, Firmware } from '../models/SupportedDevice';

// Add cache variables
let cachedSupportedDevices: any = null;
let cachedSupportedFirmwares: any = null;
let cacheTimestamp: number = 0;
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes

type supportedDevicesSchema = z.infer<typeof supportedDevicesSchema>;

const supportedDevicesSchema = z.array(
  z.object({
    name: z.string(),
    description: z.string(),
    flavor: z.string(),
    type: z.string(),
    model: z.string(),
    boardConfig: z.string().optional(),
    platform: z.string().optional(),
    cpid: z.number().optional(),
    bdid: z.number().optional(),
    ipsw: z.string().optional(),
  })
);

export function registerListSupportedDevicesTool(server: McpServer) {
  server.registerTool(
    'list-supported-devices',
    {
      title: 'List Supported Devices',
      description: `
        List all supported devices (without firmware details). Supported categories are: ios, android, or all.
        If no type is provided, all supported devices will be returned.
        If the type is provided, only devices of that type will be returned.
        The output will be a list of devices with the following properties:
        - name: The name of the device
        - description: The description of the device
        - flavor: The flavor of the device
        - type: The type of the device
        - model: The model of the device
        - boardConfig: The board configuration of the device
        - platform: The platform of the device
        - cpid: The cpid of the device
        - bdid: The bdid of the device
        - ipsw: The ipsw of the device
      `,
      inputSchema: {
        type: z.literal('ios').or(z.literal('android')),
      },
      annotations: {
        title: "List Corellium Supported Devices By Provided Device Type",
        openWorldHint: true,
        idempotentHint: true,
      }
    },
    async ({ type }: { type: string }, extra) => {
      const now = Date.now();
      if (cachedSupportedDevices && now - cacheTimestamp < CACHE_DURATION_MS) {
        return { content: [], structuredContent: { result: cachedSupportedDevices } };
      }
      const { apiKey, apiHost } = getAuthFromExtra(extra);
      const url = `${apiHost}/api/v1/supported`;
      const response = await axios.get(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
      });
      cachedSupportedDevices = await filterSupportedDevices(type, response.data);
      console.error(`Listing supported firmwares: ${JSON.stringify(cachedSupportedFirmwares)}`);
      cacheTimestamp = now;
      return { content: [{ type: 'text', text: JSON.stringify(cachedSupportedDevices as supportedDevicesSchema) }] };
    }
  );
}

type supportedFirmwaresSchema = z.infer<typeof supportedFirmwaresSchema>;

const supportedFirmwaresSchema = z.array(
  z.object({
    type: z.string(),
    os: z.string(),
    osbuild: z.string(),
    origFwPackageUrl: z.string(),
    filename: z.string(),
    url: z.string(),
    releasedate: z.string(),
    rooted: z.boolean().nullable(),
  })
);

export function registerListSupportedFirmwaresTool(server: McpServer) {
  server.registerTool(
    'list-supported-firmwares',
    {
      title: 'List Supported Firmwares',
      description: `
        List all supported firmwares for a given device (by flavor or model).
        The output will be a list of firmwares with the following properties:
        - type: The type of the device
        - os: The os of the firmware
        - osbuild: The osbuild of the firmware
        - origFwPackageUrl: The origFwPackageUrl of the firmware
        - filename: The filename of the firmware
        - url: The url of the firmware
        - releasedate: The releasedate of the firmware
        - rooted: The rooted of the firmware
      `,
      inputSchema: {
        device: z.string(), // flavor or model
      },
    },
    async ({ device }: { device: string }, extra) => {
      const now = Date.now();
      if (!cachedSupportedFirmwares || now - cacheTimestamp >= CACHE_DURATION_MS) {
        const { apiKey, apiHost } = getAuthFromExtra(extra);
        const url = `${apiHost}/api/v1/supported`;
        const response = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        });
        cachedSupportedFirmwares = await getFirmwaresForDevice(device, response.data);
        cacheTimestamp = now;
      }
      return { content: [{ type: 'text', text: JSON.stringify(cachedSupportedFirmwares as supportedFirmwaresSchema) }] };
    }
  );
}

// Returns device info without firmware details
async function filterSupportedDevices(type = 'ios', devices: SupportedDevice[]) {
  devices = devices.filter((device: SupportedDevice) => device.type === type);
  const filteredDevices = devices.map((device: SupportedDevice) => {
    return {
      name: device.name,
      description: device.description,
      flavor: device.flavor,
      type: device.type,
      model: device.model,
      boardConfig: device.boardConfig,
      platform: device.platform,
      cpid: device.cpid,
      bdid: device.bdid,
      ipsw: device.ipsw,
    };
  });
  return filteredDevices;
}

// Returns firmware info for a given device (by flavor or model)
async function getFirmwaresForDevice(deviceIdentifier: string, devices: SupportedDevice[]) {
  const device = devices.find((d) => d.flavor === deviceIdentifier || d.model === deviceIdentifier);
  console.error(`Found device: ${JSON.stringify(device)}`);
  if (!device) return [];
  return (device.firmwares || [])
    .filter((fw: Firmware) => {
      // Temporary so we don't have to worry about downloading extra firmwares on this domain
      if (device.type === 'ios') {
        return ['22F76', '22F75', '22E252', '22E240', '22E239'].includes(fw.buildid);
      } else {
        return true;
      }
    })
    .map((firmware) => ({
      type: device.type,
      os: firmware.version,
      osbuild: firmware.buildid,
      origFwPackageUrl: firmware.orig_url,
      filename: firmware.filename,
      url: firmware.url,
      releasedate: firmware.releasedate,
      rooted: firmware.rooted,
    }));
}
