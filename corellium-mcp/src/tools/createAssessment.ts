import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { getClientFromExtra } from '../utils/getClientFromExtra';
import { toolError, toolSuccess } from '../utils/toolResult';

export function registerCreateAssessmentTool(server: McpServer) {
  server.registerTool(
    'create-assessment',
    {
      title: 'Create Assessment',
      description: `
      Create a new assessment (a MATRIX report). A device must be created before an assessment can be created.

      # Agent Notes
      - The device must be ROOTED, and that takes TWO arguments to 'create-device': a
        "<rev> userdebug" 'osbuild' AND 'patches: ["jailbroken"]'. Either alone is not
        enough. Rooting is fixed at creation and cannot be added later, so a wrong device
        must be recreated. Against an unrooted device this call returns an opaque HTTP 500
        whose server-side cause is "Device is non-rooted"; retrying cannot help.
      - The device must have at least 4 cores and adequate memory (4096 MB pairs with 4
        cores). This is above the default for common Android flavors, so cores must be
        requested explicitly at creation time via 'create-device'.
      - The app must be installed AND launched ('run-app') before creating the assessment.
      - The device must be in a running state and unlocked before an assessment can be created.
      - You can get the device status by calling the 'get-device-status' tool.
      - You can unlock the device by calling the 'unlock-device' tool.
      - The bundle ID is the bundle ID of the app to assess. You can find the bundle ID by calling the 'list-apps' tool.
      - After creating an assessment, you can start monitoring it by calling the 'start-assessment-monitoring' tool.
      - When monitoring an assessment, you can interact with the device to record the user's actions.
      - When you are done, you can stop monitoring the assessment by calling the 'stop-assessment-monitoring' tool.
      - After stopping monitoring, you can get the results of the assessment by calling the 'run-assessment-tests' tool.
      `,
      inputSchema: z.object({
        instanceId: z.string().describe('The instance ID of the device to assess. Must be a valid instance ID.'),
        bundleId: z
          .string()
          .describe('The bundle to use for the assessment. Must be a valid bundle ID. E.g. `com.android.egg`.'),
        wordlistId: z
          .string()
          .optional()
          .describe('The wordlist to use for the assessment. If not provided, no wordlist will be used.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (
      { instanceId, bundleId, wordlistId }: { instanceId: string; bundleId: string; wordlistId?: string },
      ctx,
    ) => {
      try {
        const client = getClientFromExtra(ctx);
        const assessment = await client.matrix.assessments.create({
          instanceId,
          createAssessmentInput: { instanceId, bundleId, wordlistId },
        });
        return toolSuccess(assessment);
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
