import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

// Helper for LLM agents: Returns the canonical sequence of tool calls and prompts for a MATRIX assessment

/**
 * Returns a structured sequence of prompts for the correct sequencing of creating a MATRIX assessment.
 * Each step includes the tool name, a prompt, required parameters, and sequencing notes.
 *
 * This is intended for LLM/agent consumption to orchestrate the full MATRIX assessment flow.
 */
export function getMatrixAssessmentPromptSequence() {
  return [
    {
      tool: 'list-devices',
      prompt: 'List all available devices to find the instance ID for the device you want to assess.',
      parameters: {},
      notes:
        'If no device exists, use the create-device tool. For a MATRIX assessment the device must be ROOTED and have at least 4 cores, and neither can be changed after creation: call list-supported-firmwares and pick an entry with rooted: true (on Android that is the "<rev> userdebug" build, not "<rev> user"), pass BOTH its osbuild AND patches: ["jailbroken"] to create-device, plus cores: 4 and ram: 4096. The userdebug osbuild alone does NOT root the device: create-assessment then fails with an opaque HTTP 500 whose server-side cause is "Device is non-rooted". An unrooted or under-provisioned device installs the app fine and then fails once monitoring starts, with no error text naming the cause.',
    },
    {
      tool: 'get-device-status',
      prompt: 'Check if the device is running. If not, start the device.',
      parameters: { instanceId: '<device-instance-id>' },
      notes:
        'You must have a running device before proceeding. Note that this tool returns a bare status string (e.g. "on"), and "on" does NOT mean the in-guest agent is ready: agent-backed calls in that window fail with 500/502/503/504. Use get-app-install-status as the real readiness gate (next steps) and retry those statuses rather than treating them as failures.',
    },
    {
      tool: 'unlock-device',
      prompt: 'Unlock the device if it is not already unlocked.',
      parameters: { instanceId: '<device-instance-id>' },
      notes:
        'iOS only in practice. On Android this returns an "unimplemented type/operation" error, which is expected and not a failure of your flow: continue to the next step. Do not retry it and do not abort the assessment because of it.',
    },
    {
      tool: 'get-app-install-status',
      prompt: 'Poll until the app subsystem is ready to upload and install apps.',
      parameters: { instanceId: '<device-instance-id>' },
      notes:
        'This is the real readiness gate, and on a freshly created device it can take several minutes after the device reports "on". Poll it (e.g. every 15s for up to 5 minutes) and treat 500/502/503/504 as "not ready yet". Every agent-backed step below (upload-file, install-app, run-app, send-input) fails until this succeeds.',
    },
    {
      tool: 'upload-file',
      prompt: 'Upload the app (IPA or APK) to the device.',
      parameters: { instanceId: '<device-instance-id>', devicePath: '<path-on-device>', localPath: '<local-app-path>' },
      notes:
        'The device must be running and the app subsystem ready. Pick devicePath by platform: on Android use /data/local/tmp/<name>.apk, because /tmp is not writable in the Android guest and an upload there fails with an ofstream/failbit error. On iOS use /tmp/<name>.ipa. Allow a generous timeout: a 20+ MB app can take minutes, and a short client timeout aborts a transfer that was succeeding.',
    },
    {
      tool: 'install-app',
      prompt: 'Install the uploaded app on the device.',
      parameters: { instanceId: '<device-instance-id>', path: '<path-on-device>' },
      notes: 'The app must already be uploaded to the device.',
    },
    {
      tool: 'list-apps',
      prompt: 'List all apps on the device to retrieve the bundle ID of the installed app.',
      parameters: { instanceId: '<device-instance-id>' },
      notes:
        'You need the bundle ID for the assessment. The response is { success: true, apps: [ { bundleId, ... } ] } — read apps[].bundleId (camelCase "Id"). Use this to confirm the install actually landed: install-app can return success while the app is not yet listed, so poll here until the bundle ID appears before creating the assessment.',
    },
    {
      tool: 'run-app',
      prompt: 'Launch the app on the device so it is running before the assessment is created.',
      parameters: { instanceId: '<device-instance-id>', bundleId: '<app-bundle-id>' },
      notes:
        'Required, not optional. MATRIX instruments a running process: if the app is not launched, monitoring has nothing to attach to. Give the app a few seconds to come up before continuing.',
    },
    {
      tool: 'create-image',
      prompt: 'Upload a wordlist for the assessment if a custom wordlist is needed.',
      parameters: {
        type: 'mast-wordlist',
        encoding: 'plain',
        name: '<wordlist-name>',
        file: '<local-wordlist-path>',
        instance: '<device-instance-id>',
      },
      notes: 'Optional. Only needed if using a custom wordlist.',
    },
    {
      tool: 'create-assessment',
      prompt: 'Create a new MATRIX assessment for the device and app.',
      parameters: {
        instanceId: '<device-instance-id>',
        bundleId: '<app-bundle-id>',
        wordlistId: '<wordlist-id-optional>',
      },
      notes:
        'Device must be running and unlocked. Use list-apps to get bundleId. Use create-image to get wordlistId if needed.',
    },
    {
      tool: 'list-assessments',
      prompt: 'List all assessments for the device to retrieve the assessment ID.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'Use after creating the assessment to get the assessmentId.',
    },
    {
      tool: 'start-assessment-monitoring',
      prompt: 'Start monitoring the assessment.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'Assessment must be created before monitoring.',
    },
    {
      tool: 'send-input',
      prompt: 'Drive the app while monitoring is active: tap, swipe, and type through the flows you want assessed.',
      parameters: { instanceId: '<device-instance-id>', events: '<array-of-input-events>' },
      notes:
        'This is the step that produces the assessment findings, and skipping it is the most common reason a report comes back empty. MATRIX only observes what the app actually does, so between start- and stop-assessment-monitoring you must exercise it (log in, navigate, submit a form). An idle app yields an idle report. Allow real time to pass: the events have their own durations and waits, so the elapsed wall-clock time is at least their sum.',
    },
    {
      tool: 'stop-assessment-monitoring',
      prompt: 'Stop monitoring the assessment after user/device interaction is complete.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'You must stop monitoring before running the MATRIX test.',
    },
    {
      tool: 'run-matrix-test',
      prompt: 'Run the MATRIX test on the assessment.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'Assessment monitoring must be stopped before running the test.',
    },
    {
      tool: 'download-matrix-test-results',
      prompt: 'Download the results of the MATRIX test.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'The MATRIX test must be completed before downloading results.',
    },
  ];
}

/**
 * Registers the matrix-assessment-help tool with the MCP server.
 * This tool returns the canonical step-by-step prompt sequence for creating a MATRIX assessment.
 */
export function registerHelperTool(server: McpServer) {
  server.registerTool(
    'matrix-assessment-help',
    {
      title: 'MATRIX Assessment Help',
      description: `
        Returns the canonical, step-by-step sequence of tool calls and prompts for orchestrating a MATRIX assessment in Corellium MCP.
        Use this tool FIRST to understand the correct order, required parameters, and dependencies for the full assessment flow.
        The output is a structured array of steps, each with the tool name, prompt, required parameters, and sequencing notes.
      `,
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(getMatrixAssessmentPromptSequence(), null, 2),
          },
        ],
      };
    },
  );
}
