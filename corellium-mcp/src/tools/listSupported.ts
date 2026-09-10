import type { Model, ModelFirmware } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra, getTenantKey } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

// Response caches. Entries are keyed by tenant (token+host hash) AND the request
// argument, so different arguments never serve each other's data and one user's
// cache is never served to another in HTTP multi-user mode.
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
const deviceCache = new Map<string, { data: ReturnType<typeof filterSupportedDevices>; at: number }>();
const firmwareCache = new Map<string, { data: ReturnType<typeof mapFirmwaresForDevice>; at: number }>();

// Drop entries older than the TTL so the maps don't grow without bound.
function pruneExpired(cache: Map<string, { at: number }>, now: number): void {
  if (cache.size <= 100) return;
  for (const [key, entry] of cache) {
    if (now - entry.at >= CACHE_DURATION_MS) cache.delete(key);
  }
}

export function registerListSupportedDevicesTool(server: McpServer) {
  server.registerTool(
    'list-supported-devices',
    {
      title: 'List Supported Devices',
      description: `
        List the supported devices for a category (without firmware details).
        The type argument is required and must be "ios" or "android"; only devices of that type are returned.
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
      inputSchema: z.object({
        type: z.enum(['ios', 'android']).describe('Device category to list: "ios" or "android".'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ type }: { type: string }, ctx) => {
      try {
        const now = Date.now();
        const cacheKey = `${getTenantKey(ctx)}:${type}`;
        const cached = deviceCache.get(cacheKey);
        if (cached && now - cached.at < CACHE_DURATION_MS) {
          return toolSuccess(cached.data);
        }
        const client = getClientFromExtra(ctx);
        const models = await client.models.list();
        const devices = filterSupportedDevices(type, models);
        deviceCache.set(cacheKey, { data: devices, at: now });
        pruneExpired(deviceCache, now);
        return toolSuccess(devices);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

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
        - rooted: Whether a device created from this firmware is rooted. On Android this
          distinguishes the two builds each version publishes: "<rev> userdebug" is rooted,
          "<rev> user" is not. Null on iOS, where rooting is not a property of the firmware
          choice.

        # Agent Notes
        - Pass the 'osbuild' of your chosen entry to 'create-device'. If you skip it, the
          server picks a default build for the OS, and that default is not guaranteed to be
          the rooted one.
        - A MATRIX assessment requires a rooted device. Filter for rooted: true before
          creating a device you intend to assess. Rooting is a property of the firmware
          build chosen at create time and cannot be added to a device afterwards, so
          picking the wrong build means recreating the device.
      `,
      inputSchema: z.object({
        device: z.string().describe('Device flavor (e.g. "ranchu", "iphone17a") or model (e.g. "iPhone18,4").'),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ device }: { device: string }, ctx) => {
      try {
        const now = Date.now();
        const cacheKey = `${getTenantKey(ctx)}:${device}`;
        const cached = firmwareCache.get(cacheKey);
        if (cached && now - cached.at < CACHE_DURATION_MS) {
          return toolSuccess(cached.data);
        }
        const client = getClientFromExtra(ctx);
        const models = await client.models.list();
        const matched = findModel(models, device);
        let firmwaresForDevice: ReturnType<typeof mapFirmwaresForDevice> = [];
        if (matched) {
          // The software endpoint is keyed by the model's `model` field (e.g.
          // "iPhone18,3", or "ranchu" for Android), never the caller's raw
          // argument or the flavor — an iOS flavor like "iphone17" 404s here.
          const firmwares = await client.models.getSoftware({ model: matched.model });
          firmwaresForDevice = mapFirmwaresForDevice(matched, firmwares);
        }
        firmwareCache.set(cacheKey, { data: firmwaresForDevice, at: now });
        pruneExpired(firmwareCache, now);
        return toolSuccess(firmwaresForDevice);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

// Resolve a device argument (flavor or model) to a single model. A flavor is
// unique, so an exact flavor match is preferred; a model may be shared across
// flavors (e.g. every Android flavor reports model "ranchu"), so it is only a
// fallback when no flavor matches. The caller then queries the software
// endpoint by the matched model's `model` field.
function findModel(models: Model[], device: string): Model | undefined {
  return models.find((m) => m.flavor === device) ?? models.find((m) => m.model === device);
}

// Returns device info without firmware details
function filterSupportedDevices(type = 'ios', models: Model[]) {
  return models
    .filter((model) => model.type === type)
    .map((model) => {
      return {
        name: model.description ?? model.flavor,
        description: model.description ?? '',
        flavor: model.flavor,
        type: model.type,
        model: model.model,
        boardConfig: model.boardConfig ?? undefined,
        platform: model.platform ?? undefined,
        cpid: model.cpid ?? undefined,
        bdid: model.bdid ?? undefined,
        ipsw: undefined,
      };
    });
}

// Returns firmware info for a given device
function mapFirmwaresForDevice(device: Model, firmwares: ModelFirmware[]) {
  return firmwares.map((firmware) => ({
    type: device.type,
    os: firmware.osVersion,
    osbuild: firmware.osBuild,
    origFwPackageUrl: firmware.origUrl,
    filename: firmware.filename,
    url: firmware.url,
    releasedate: firmware.releaseDate,
    rooted: firmware.rooted ?? isRootedFirmware(device, firmware),
  }));
}

/*
 * Whether a device built from this firmware is rooted.
 *
 * Older API responses may omit `rooted`, so it is derived as a fallback rather than left
 * null. It is the only signal that distinguishes the two builds each Android version
 * publishes, and a caller choosing blind gets an unrooted device on which MATRIX cannot run.
 *
 * Android publishes "<rev> user" and "<rev> userdebug" per version; userdebug is the
 * rooted one, and the suffix appears in both the OS build and the image filename.
 *
 * Returns null for iOS rather than false, matching what the API reports: iOS images carry
 * no rooting marker, and jailbreak state there is not a property of the firmware choice.
 * Reporting false would assert "this build is not rooted", which is a different and
 * unsupported claim from "rooting does not apply here". Verified against /v1/supported:
 * all 20 ranchu entries agree with the API's own `rooted` value.
 */
function isRootedFirmware(device: Model, firmware: ModelFirmware): boolean | null {
  if (device.type !== 'android') return null;
  return /userdebug/i.test(`${firmware.osBuild ?? ''} ${firmware.filename ?? ''}`);
}
