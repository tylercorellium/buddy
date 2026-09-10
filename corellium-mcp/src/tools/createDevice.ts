import type { CreateInstanceBody } from '@corellium/sdk';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateDeviceTool(server: McpServer) {
  server.registerTool(
    'create-device',
    {
      title: 'Create Device',
      description: `
      Create a new device.

      # Agent Notes
      - Creating a device is asynchronous. This tool returns as soon as the instance
        record exists; the device is not usable yet. Poll 'get-device-status' until it
        reports "on", and then poll 'get-app-install-status' until it succeeds — a device
        reports "on" well before its in-guest agent accepts traffic, and agent calls made
        in that window fail with 500/502/503/504. Treat those statuses as "not ready yet"
        and retry; do not treat them as the operation failing.
      - Choosing 'osbuild' is a real decision on Android, not a formality. Each Android
        version publishes "<rev> user" and "<rev> userdebug", and
        'list-supported-firmwares' reports which is rootable as a "rooted" boolean per
        entry. Pick a "userdebug" entry for any device you intend to assess.
      - Rooting takes BOTH: a "userdebug" 'osbuild' AND 'patches: ["jailbroken"]'. Despite
        the iOS-sounding name, 'jailbroken' is what MATRIX's root check reads on Android
        too, and it is persisted (the instance reports it back). Either one alone yields a
        device MATRIX refuses at 'create-assessment' with an opaque HTTP 500 whose
        server-side cause is "Device is non-rooted". Verified by A/B on one tenant: the
        userdebug build with no patches failed the root check; adding 'jailbroken' passed
        it. A top-level 'rooted' on create is accepted but NOT persisted, so it is not a
        substitute.
      - 'cores' and 'ram' are only honored on flavors with dynamic hardware, and only
        within the flavor's own min/max; otherwise the flavor default applies. MATRIX
        needs at least 4 cores, which is above the default for common Android flavors, so
        request cores explicitly for an assessment target.
      `,
      inputSchema: z.object({
        project: z.string().describe("The project to create the device in. Get project IDs from 'list-projects'."),
        name: z.string().describe('A name for the device. Use something you can find again.'),
        flavor: z.string().describe("The device flavor, from 'list-supported-devices' (e.g. ranchu, iphone12)."),
        os: z.string().describe("The OS version, from 'list-supported-devices' (e.g. 9.0.0)."),
        osbuild: z
          .string()
          .optional()
          .describe(
            'The OS build, from \'list-supported-firmwares\'. Optional; the default build for the OS is used when omitted. On Android this selects the image: a "userdebug" build can be rooted, a "user" build cannot. Necessary but NOT sufficient for MATRIX — pair it with patches: ["jailbroken"].',
          ),
        origFwPackageUrl: z
          .string()
          .optional()
          .describe(
            "The firmware package URL, from 'list-supported-firmwares'. Optional; omit to let the server resolve it from flavor/os/osbuild.",
          ),
        patches: z
          .array(z.string())
          .optional()
          .describe(
            'Patches to apply, e.g. ["jailbroken"]. Required for a MATRIX target, on Android as well as iOS: MATRIX\'s root check reads this, and a "userdebug" osbuild alone does not satisfy it. Omitting it makes create-assessment fail with an opaque HTTP 500 ("Device is non-rooted" server-side).',
          ),
        cores: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Virtual CPU cores. Only honored on flavors with dynamic hardware, and clamped to that flavor's min/max; otherwise the flavor default is used. MATRIX assessments require at least 4.",
          ),
        ram: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Memory in MB. Same dynamic-hardware constraint as cores. Pair 4096 with 4 cores for MATRIX.'),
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
        project,
        name,
        flavor,
        os,
        osbuild,
        origFwPackageUrl,
        patches,
        cores,
        ram,
      }: {
        project: string;
        name: string;
        flavor: string;
        os: string;
        osbuild?: string;
        origFwPackageUrl?: string;
        patches?: string[];
        cores?: number;
        ram?: number;
      },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const bootOptions =
          cores === undefined && ram === undefined
            ? undefined
            : { ...(cores === undefined ? {} : { cores }), ...(ram === undefined ? {} : { ram }) };
        const createInstanceBody: CreateInstanceBody = {
          projectId: project,
          name,
          flavor,
          osVersion: os,
          ...(osbuild === undefined ? {} : { osBuild: osbuild }),
          ...(origFwPackageUrl === undefined ? {} : { fwPackage: origFwPackageUrl }),
          ...(patches === undefined || patches.length === 0 ? {} : { patches }),
          ...(bootOptions === undefined ? {} : { bootOptions }),
        };
        const instance = await client.instances.create(createInstanceBody);
        return toolSuccess(instance);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
