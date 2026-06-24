import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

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
      notes: 'If no device exists, use the create-device tool.'
    },
    {
      tool: 'get-device-status',
      prompt: 'Check if the device is running. If not, start the device.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'You must have a running device before proceeding.'
    },
    {
      tool: 'unlock-device',
      prompt: 'Unlock the device if it is not already unlocked.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'Device must be unlocked before creating an assessment.'
    },
    {
      tool: 'get-app-install-status',
      prompt: 'Check if the app subsystem is ready to upload and install apps.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'App subsystem must be ready before uploading or installing an app.'
    },
    {
      tool: 'upload-file',
      prompt: 'Upload the app (IPA or APK) to the device.',
      parameters: { instanceId: '<device-instance-id>', devicePath: '<path-on-device>', localPath: '<local-app-path>' },
      notes: 'The device must be running and app subsystem ready.'
    },
    {
      tool: 'install-app',
      prompt: 'Install the uploaded app on the device.',
      parameters: { instanceId: '<device-instance-id>', path: '<path-on-device>' },
      notes: 'The app must already be uploaded to the device.'
    },
    {
      tool: 'list-apps',
      prompt: 'List all apps on the device to retrieve the bundle ID of the installed app.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'You need the bundle ID for the assessment.'
    },
    {
      tool: 'create-image',
      prompt: 'Upload a wordlist for the assessment if a custom wordlist is needed.',
      parameters: { type: 'mast-wordlist', encoding: 'plain', name: '<wordlist-name>', file: '<local-wordlist-path>', instance: '<device-instance-id>' },
      notes: 'Optional. Only needed if using a custom wordlist.'
    },
    {
      tool: 'create-assessment',
      prompt: 'Create a new MATRIX assessment for the device and app.',
      parameters: { instanceId: '<device-instance-id>', bundleId: '<app-bundle-id>', wordlistId: '<wordlist-id-optional>' },
      notes: 'Device must be running and unlocked. Use list-apps to get bundleId. Use create-image to get wordlistId if needed.'
    },
    {
      tool: 'list-assessments',
      prompt: 'List all assessments for the device to retrieve the assessment ID.',
      parameters: { instanceId: '<device-instance-id>' },
      notes: 'Use after creating the assessment to get the assessmentId.'
    },
    {
      tool: 'start-assessment-monitoring',
      prompt: 'Start monitoring the assessment.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'Assessment must be created before monitoring.'
    },
    {
      tool: 'stop-assessment-monitoring',
      prompt: 'Stop monitoring the assessment after user/device interaction is complete.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'You must stop monitoring before running the MATRIX test.'
    },
    {
      tool: 'run-matrix-test',
      prompt: 'Run the MATRIX test on the assessment.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'Assessment monitoring must be stopped before running the test.'
    },
    {
      tool: 'download-matrix-test-results',
      prompt: 'Download the results of the MATRIX test.',
      parameters: { instanceId: '<device-instance-id>', assessmentId: '<assessment-id>' },
      notes: 'The MATRIX test must be completed before downloading results.'
    }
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
      inputSchema: {},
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
    }
  );
}
